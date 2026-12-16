// The IDE's Git panel, for the project folder (or the worktree picked for it):
// branch + worktree pickers, fetch/pull/push, commit, staged and unstaged changes,
// and recent history. Comparing branches, whole commits and the full history open as
// editor tabs (ide-changes), never inside this panel. Every diff opens as a tab.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { exec, watchFolder, theme, shared, setShared, openOverlay, notify, checking, nextCommand, spaces } from "herdr";
import { SCM, TURNS, activeSpace, project, ensureProject, openInEditor, fileTint, sh, UI, panelHeader, sectionHeader, listRow, button, chip, field, hairline, emptyState, tint } from "./common.js";

const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];
const BASES = "ide.git.base"; // { [repo toplevel]: branch }
const MENU = { mod: "ide-sync", kind: "popup", width: 340, height: 452 };
// Pull / push / fetch variants, by command name (ide-sync, the palette and keys send these).
const SYNC = {
  fetch: { label: "Fetch", steps: () => [["fetch", "--all", "--prune"]] },
  pull: { label: "Pull", steps: () => [["pull", "--ff-only"]] },
  "pull-rebase": { label: "Pull (rebase)", steps: () => [["pull", "--rebase"]] },
  "pull-merge": { label: "Pull (merge)", steps: () => [["pull", "--no-rebase"]] },
  push: { label: "Push", steps: (s) => [s.upstream ? ["push"] : ["push", "-u", "origin", "HEAD"]] },
  "push-force": { label: "Force push", steps: (s) => [s.upstream ? ["push", "--force-with-lease"] : ["push", "-u", "origin", "HEAD"]] },
  sync: { label: "Sync", steps: (s) => (s.upstream ? [["pull", "--rebase"], ["push"]] : [["push", "-u", "origin", "HEAD"]]) },
};
const MAX = 1500;

const keyOf = (p) => (p ? `${p.on ?? ""}|${p.path}` : null);

const letter = (xy) => (xy === "??" ? "U" : xy.includes("U") || xy === "AA" || xy === "DD" ? "!" : xy.includes("D") ? "D" : xy.includes("A") ? "A" : xy.includes("R") ? "R" : "M");

function numstat(text) {
  const out = {};
  for (const entry of text.split("\0")) {
    const [a, d, ...parts] = entry.split("\t");
    if (!parts.length) continue;
    out[parts.join("\t")] = { add: Number(a) || 0, del: Number(d) || 0 };
  }
  return out;
}

export default class Git extends View {
  init(_props, cx) {
    this.state = null; this.sections = { turns: true, staged: true, changes: true, compare: true, history: false };
    this.commits = []; this.commitFiles = {}; this.expanded = new Set();
    this.message = "";
    this.input = InputState.new({ placeholder: "Commit message (⏎ to commit)" });
    this.input.on("change", (_e, cx) => { const had = Boolean(this.message.trim()); this.message = this.input.value(); if (had !== Boolean(this.message.trim())) cx.notify(); });
    this.input.on("submit", (_e, cx) => this.commit(cx, false));
    if (checking()) return;
    cx.timer.every(300, (cx) => this.tick(cx));
    cx.timer.every(8000, (cx) => this.refresh(cx));
    cx.timer.every(300000, (cx) => this.backgroundFetch(cx));
    // File events only mark the panel stale; one refresh per 1.5s at most.
    cx.timer.every(1500, (cx) => { if (this.stale) { this.stale = false; this.refresh(cx); } });
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "focus") this.input.focus();
        else if (c === "commit") this.commit(cx, false);
        else if (SYNC[c]) this.sync(c, cx);
        cx.notify();
      }
    });
  }

  tick(cx) {
    const space = activeSpace();
    if (space && !project(space)) { ensureProject(space); return; }
    const p = project();
    const key = keyOf(p);
    if (key !== this.key) {
      this.key = key; this.p = p; this.top = null; this.state = null; this.historyLoaded = false; this.commits = []; this.commitFiles = {}; this.expanded = new Set(); this.error = null;
      this.watching?.cancel?.(); this.watching = null;
      this.refresh(cx);
      cx.notify();
    }
  }

  // Porcelain paths are relative to the repo top, so once it's known every command runs there.
  git(args, opts = {}) { return exec("git", opts.write ? args : [...READ, ...args], { cwd: this.top ?? this.p.path, on: this.p.on, timeout: opts.timeout ?? 30000 }); }

  watch(cx) {
    if (!this.p || this.p.on || this.watching) return;
    const key = this.key, root = this.p.path;
    cx.spawn(async (cx) => {
      try {
        while (this.key === key) {
          this.watching = watchFolder(root);
          await this.watching;
          this.watching = null;
          if (this.key === key) this.stale = true;
        }
      } catch { this.watching = null; }
    });
  }

  refresh(cx) {
    if (!this.p) return;
    if (this.loading || this.busy) { this.again = true; return; }
    this.again = false;
    const key = this.key;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const top = await this.git(["rev-parse", "--show-toplevel"]);
        if (this.key !== key) return;
        if (top.code !== 0) { this.state = { repo: false }; this.publish(key); return; }
        const s = { repo: true, top: top.stdout.trim() };
        this.top = s.top;
        const [status, head, branch, staged, unstaged] = await Promise.all([
          this.git(["status", "--porcelain=v1", "-z", "--untracked-files=all", "--branch"]),
          this.git(["rev-parse", "--verify", "-q", "HEAD"]),
          this.git(["rev-parse", "--abbrev-ref", "HEAD"]),
          this.git(["diff", "--cached", "--numstat", "-z", "--no-renames"]),
          this.git(["diff", "--numstat", "-z", "--no-renames"]),
        ]);
        s.hasHead = head.code === 0;
        s.branch = branch.code === 0 ? branch.stdout.trim() : ((await this.git(["symbolic-ref", "--short", "-q", "HEAD"])).stdout.trim() || "(no branch)");
        if (s.branch === "HEAD") s.branch = `detached @ ${head.stdout.trim().slice(0, 7)}`;
        const stagedStat = numstat(staged.stdout), unstagedStat = numstat(unstaged.stdout);
        s.staged = []; s.changes = []; s.ahead = 0; s.behind = 0; s.upstream = null;
        const entries = status.stdout.split("\0");
        for (let i = 0; i < entries.length; i++) {
          const e = entries[i];
          if (!e) continue;
          if (e.startsWith("## ")) {
            const m = /\.\.\.(\S+)(?: \[(.*)\])?/.exec(e);
            if (m) { s.upstream = m[1]; s.ahead = +(/ahead (\d+)/.exec(m[2] ?? "")?.[1] ?? 0); s.behind = +(/behind (\d+)/.exec(m[2] ?? "")?.[1] ?? 0); }
            continue;
          }
          const xy = e.slice(0, 2), path = e.slice(3);
          if (xy[0] === "R" || xy[0] === "C") i++; // skip the rename source
          const conflict = xy.includes("U") || xy === "AA" || xy === "DD";
          if (xy === "??") { s.changes.push({ path, mark: "U", fresh: true, ...(unstagedStat[path] ?? {}) }); continue; }
          if (conflict) { s.changes.push({ path, mark: "!", conflict: true }); continue; }
          if (xy[0] !== " ") s.staged.push({ path, mark: letter(xy[0] + " "), ...(stagedStat[path] ?? {}) });
          if (xy[1] !== " ") s.changes.push({ path, mark: letter(" " + xy[1]), ...(unstagedStat[path] ?? {}) });
        }
        s.staged = s.staged.slice(0, MAX); s.changes = s.changes.slice(0, MAX);
        s.base = shared(BASES)?.[s.top] ?? null; // the last branch compared against, if any
        if (this.key !== key) return;
        this.state = s; this.error = null;
        this.publish(key);
        this.watch(cx);
        if (this.sections.history) await this.loadHistory(key);
      } catch (e) { if (this.key === key) this.error = String(e.message ?? e); }
      finally { this.loading = false; if (this.again) this.refresh(cx); cx.notify(); }
    });
  }

  async defaultBase(current) {
    const origin = await this.git(["symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD"]);
    if (origin.code === 0 && origin.stdout.trim()) {
      const b = origin.stdout.trim();
      if (b.replace(/^origin\//, "") !== current) return b;
    }
    for (const b of ["main", "master", "develop", "dev"]) {
      if (b === current) continue;
      const r = await this.git(["rev-parse", "--verify", "-q", b]);
      if (r.code === 0) return b;
    }
    return null;
  }

  async loadHistory(key) {
    const r = await this.git(["log", "-n", "80", "--format=%H%x1f%h%x1f%s%x1f%an%x1f%ar%x1f%D%x1e"]);
    this.historyLoaded = true;
    if (this.key !== key || r.code !== 0) { if (this.key === key) this.commits = []; return; }
    this.commits = r.stdout.split("\x1e").map((l) => l.trim()).filter(Boolean).map((l) => {
      const [sha, short, subject, author, when, refs] = l.split("\x1f");
      return { sha, short, subject, author, when, refs };
    });
  }

  publish(key) {
    const s = this.state;
    const value = s?.repo ? { branch: s.branch, count: s.staged.length + s.changes.length, ahead: s.ahead, behind: s.behind, upstream: s.upstream, base: s.base, top: s.top } : null;
    const all = shared(SCM) ?? {}, next = { ...all };
    for (const sp of spaces()) if (keyOf(project(sp)) === key) next[sp.id] = value;
    if (JSON.stringify(next) !== JSON.stringify(all)) setShared(SCM, next);
  }

  // ---------- actions ----------

  act(cx, label, steps, after, loud = false) {
    if (this.busy || !this.p) return;
    this.busy = label; this.note = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        for (const args of steps) {
          const r = await this.git(args, { write: true, timeout: 120000 });
          if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
        }
        after?.();
      } catch (e) {
        this.note = `${label} failed: ${String(e.message ?? e).split("\n").slice(-3).join(" ")}`;
        if (loud) notify({ title: `${label} failed`, body: String(e.message ?? e).split("\n").slice(-3).join("\n"), level: "error" });
      }
      finally { this.busy = null; this.again = false; this.refresh(cx); cx.notify(); }
    });
  }

  fetch(cx) { if (this.state?.repo && !this.busy) this.act(cx, "Fetch", [["fetch", "--all", "--prune"]]); }
  backgroundFetch(cx) {
    if (!this.state?.repo || this.busy || this.fetching) return;
    this.fetching = true;
    cx.spawn(async (cx) => {
      try { await this.git(["fetch", "--all", "--prune", "--quiet"], { write: true, timeout: 120000 }); } catch {}
      finally { this.fetching = false; this.stale = true; }
    });
  }
  pull(cx) { this.sync("pull", cx); }
  push(cx) { this.sync("push", cx); }
  sync(name, cx) {
    const s = this.state, op = SYNC[name];
    if (!s?.repo || !op) return;
    if (this.busy) { notify({ title: `${op.label}: wait for ${this.busy} to finish`, level: "warning", timeout: 2500 }); return; }
    this.act(cx, op.label, op.steps(s), () => notify({ title: `${op.label} done`, body: s.upstream ? `${s.branch} ⇄ ${s.upstream}` : s.branch, level: "success", timeout: 2500 }), true);
  }

  stage(paths, cx) { this.act(cx, "Stage", [["add", "-A", "--", ...paths]]); }
  unstage(paths, cx) { this.act(cx, "Unstage", [this.state.hasHead ? ["restore", "--staged", "--", ...paths] : ["rm", "--cached", "-q", "--", ...paths]]); }
  discard(f) {
    openOverlay({ mod: "ide-fileops", kind: "dialog", width: 420, props: { mode: "discard", root: this.state.top, on: this.p.on, rel: f.path, isNew: Boolean(f.fresh) || !this.state.hasHead, hasHead: this.state.hasHead } });
  }

  commit(cx, amend) {
    const s = this.state, message = this.message.trim();
    if (!s?.repo || this.busy || (!message && !amend)) return;
    const steps = s.staged.length ? [] : [["add", "-A"]];
    steps.push(amend ? (message ? ["commit", "--amend", "-m", message] : ["commit", "--amend", "--no-edit"]) : ["commit", "-m", message]);
    this.act(cx, "Commit", steps, () => { this.message = ""; this.input.set_value(""); });
  }

  openDiff(f, ref, cx, preview = true) {
    openInEditor({ kind: "diff", path: `${this.state.top}/${f.path}`, on: this.p.on, root: this.state.top, rel: f.path, ref, preview });
  }

  // ---------- agent turns (recorded by ide-tabs) ----------

  // Puts files back the way they were when the agent started; files it created go.
  revertTurn(turn, file, cx) {
    if (!file && this.confirmTurn !== turn.id) { this.confirmTurn = turn.id; cx.notify(); return; }
    this.confirmTurn = null;
    const files = file ? [file] : turn.files;
    cx.spawn(async (cx) => {
      const failed = [];
      for (const f of files) {
        const r = f.mark === "A"
          ? await exec("rm", ["-f", "--", `${turn.top}/${f.path}`], { on: turn.on }).catch((e) => ({ code: 1, stderr: String(e) }))
          : await exec("git", ["--literal-pathspecs", "restore", `--source=${turn.before}`, "--worktree", "--", f.path], { cwd: turn.top, on: turn.on }).catch((e) => ({ code: 1, stderr: String(e) }));
        if (r.code !== 0) failed.push(`${f.path}: ${(r.stderr || "").trim()}`);
      }
      this.note = failed.length ? `Revert failed: ${failed.join("; ")}` : null;
      if (!failed.length) notify({ title: file ? `Reverted ${file.path}` : `Reverted ${files.length} file${files.length === 1 ? "" : "s"}`, body: `to before ${turn.agent}'s turn`, level: "success", timeout: 2500 });
      this.stale = true;
      cx.notify();
    });
  }

  turnRows(t, s) {
    const turns = (shared(TURNS)?.[activeSpace()?.id] ?? []).filter((x) => x.top === s.top);
    if (!turns.length) return [];
    const ago = (at) => { const m = Math.round((Date.now() - at) / 60000); return m < 1 ? "just now" : m < 60 ? `${m}m ago` : `${Math.round(m / 60)}h ago`; };
    const rows = [this.section("turns", "Agent turns", turns.length, t)];
    if (!this.sections.turns) return rows;
    for (const turn of turns.slice(0, 10)) {
      const open = this.expanded.has(turn.id), add = turn.files.reduce((n, f) => n + (f.add ?? 0), 0), del = turn.files.reduce((n, f) => n + (f.del ?? 0), 0);
      const rid = `tu-${turn.id}`, lit = this.hover === rid || this.confirmTurn === turn.id;
      rows.push(listRow(t, rid, { h: UI.h.row2 }).pl(6).gap(8)
        .on_hover((h, cx) => this.setHover(rid, h, cx))
        .on_click((_e, cx) => { open ? this.expanded.delete(turn.id) : this.expanded.add(turn.id); cx.notify(); })
        .child(svg(`mods/files/chevron-${open ? "down" : "right"}.svg`).size(10).flex_none().text_color(t.dim))
        .child(h_flex().size(22).flex_none().items_center().justify_center().rounded(6).bg(t.selected).child(svg("mods/ide-explorer/icons/bot.svg").size(13).text_color(t.accent)))
        .child(v_flex().flex_1().min_w(0).gap(1)
          .child(div().truncate().text_size(12).font_medium().child(`${turn.agent} · ${turn.tab}`))
          .child(h_flex().gap(6).text_size(10.5).text_color(t.dim).child(div().child(`${turn.files.length} file${turn.files.length === 1 ? "" : "s"} · ${ago(turn.at)}`))
            .child(div().text_color(t.ansi2).child(`+${add}`)).child(div().text_color(t.ansi1).child(`−${del}`))))
        .when(lit, (e) => e.child(this.icon(`tu-rev-${turn.id}`, "mods/ide-explorer/icons/discard.svg", this.confirmTurn === turn.id ? "Click again: revert every file of this turn" : "Revert this whole turn", (cx) => this.revertTurn(turn, null, cx), t,
          this.confirmTurn === turn.id ? div().text_color(t.ansi1).child("confirm") : null))));
      if (open) for (const f of turn.files) rows.push(this.fileRow(f, `tf-${turn.id}-${f.path}`, t,
        (e) => openInEditor({ kind: "diff", path: `${turn.top}/${f.path}`, on: turn.on, root: turn.top, rel: f.path, ref: `turn:${turn.before}..${turn.after}`, preview: e.click_count < 2 }),
        [this.icon(`tf-rev-${turn.id}-${f.path}`, "mods/ide-explorer/icons/discard.svg", "Revert this file to before the turn", (cx) => this.revertTurn(turn, f, cx), t)], 1));
    }
    return rows;
  }

  // ---------- view ----------

  icon(id, path, tip, action, t, extra) {
    return h_flex().id(id).h(24).min_w(24).px(5).gap(3).flex_none().items_center().justify_center().rounded(6).cursor_pointer().text_color(t.dim).text_size(11).font_medium().hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); action(cx); }).child(svg(path).size(13)).when(Boolean(extra), (e) => e.child(extra));
  }

  section(key, title, count, t, actions = []) {
    const open = this.sections[key];
    return sectionHeader(t, `gs-${key}`, title, open, { count, actions })
      .on_click((_e, cx) => { this.sections[key] = !open; if (key === "history" && !open && !this.commits.length) { const k = this.key; cx.spawn(async (cx) => { await this.loadHistory(k); cx.notify(); }); } cx.notify(); })
      ;
  }

  setHover(id, h, cx) {
    const next = h ? id : this.hover === id ? null : this.hover;
    if (next !== this.hover) { this.hover = next; cx.notify(); }
  }

  fileRow(f, id, t, onClick, buttons = [], depth = 0) {
    const name = f.path.split("/").pop(), dir = f.path.slice(0, -name.length).replace(/\/$/, "");
    const color = f.mark === "U" || f.mark === "A" ? t.ansi2 : f.mark === "D" || f.mark === "!" ? t.ansi1 : f.mark === "R" ? t.ansi4 : t.blocked;
    const hovered = this.hover === id;
    return listRow(t, id, { indent: 14 + depth * 14 })
      .on_hover((h, cx) => this.setHover(id, h, cx))
      .on_click((e, cx) => onClick(e, cx))
      .child(div().size(7).flex_none().rounded(2).bg(fileTint(name, t)))
      .child(div().flex_none().max_w(170).truncate().text_color(f.mark === "D" ? t.dim : t.foreground).when(f.mark === "D", (e) => e.line_through()).child(name))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(dir))
      .when(hovered, (e) => e.children(buttons))
      .when(!hovered && Boolean(f.add), (e) => e.child(div().text_size(10.5).text_color(t.ansi2).child(`+${f.add}`)))
      .when(!hovered && Boolean(f.del), (e) => e.child(div().text_size(10.5).text_color(t.ansi1).child(`−${f.del}`)))
      .child(div().w(14).flex_none().text_size(10.5).font_semibold().text_color(color).text_center().child(f.mark));
  }

  render() {
    const t = theme(), s = this.state, p = project();
    const head = panelHeader(t, "Git", { id: "g-head", actions: !s?.repo ? [] : [
        this.icon("g-fetch", "mods/ide-explorer/icons/fetch.svg", "Fetch all remotes", (cx) => this.fetch(cx), t),
        this.icon("g-pull", "mods/ide-explorer/icons/pull.svg", `Pull (fast-forward only)${s.behind ? ` · ${s.behind} behind` : ""}`, (cx) => this.pull(cx), t, s.behind ? div().child(String(s.behind)) : null),
        this.icon("g-push", "mods/ide-explorer/icons/push.svg", s.upstream ? `Push to ${s.upstream}${s.ahead ? ` · ${s.ahead} ahead` : ""}` : "Publish branch to origin", (cx) => this.push(cx), t, s.ahead ? div().child(String(s.ahead)) : !s.upstream ? div().child("publish") : null),
        this.icon("g-sync-menu", "mods/ide-explorer/icons/more.svg", "Pull, push and fetch options…", () => openOverlay(MENU), t)] });
    if (!p) return v_flex().size_full().bg(t.chrome).text_color(t.dim).child(head).child(emptyState(t, { icon: "mods/workspace-chrome/git-branch.svg", title: "No project folder" }));
    if (s && !s.repo) return v_flex().size_full().bg(t.chrome).text_color(t.dim).text_size(12.5).child(head)
      .child(v_flex().items_center().child(emptyState(t, { icon: "mods/workspace-chrome/git-branch.svg", title: `${p.name} is not a git repository` }))
        .child(button(t, "g-init", "Initialize repository", { variant: "primary" }).on_click((_e, cx) => this.act(cx, "Init", [["init"]]))));
    if (!s) return v_flex().size_full().bg(t.chrome).text_color(t.dim).child(head).child(div().px(14).py(8).text_size(12).child(this.error ?? "Reading repository…"));

    const picker = (id) => h_flex().id(id).h(UI.h.control).px(9).gap(6).items_center().rounded(UI.radius.md).bg(t.raised).border_1().border_color(t.border).shadow_xs().cursor_pointer().hover((x) => x.bg(t.hover));
    const pickers = h_flex().px(UI.pad).pb(8).gap(6).flex_none().items_center().text_size(12.5)
      .child(picker("g-branch").min_w(0).flex_1()
        .tooltip("Switch or create a branch").on_click(() => openOverlay({ mod: "ide-branches", kind: "popup", width: 460, height: 520, props: { mode: "switch" } }))
        .child(svg("mods/workspace-chrome/git-branch.svg").size(13).flex_none().text_color(t.accent))
        .child(div().min_w(0).flex_1().truncate().font_medium().child(s.branch))
        .child(svg("mods/files/chevron-down.svg").size(10).flex_none().text_color(t.dim)))
      .child(picker("g-worktree").flex_none()
        .tooltip("Switch worktree (stays in this space)").on_click(() => openOverlay({ mod: "ide-worktrees", kind: "popup", width: 520, height: 460 }))
        .child(svg("mods/ide-explorer/icons/worktree.svg").size(13).text_color(t.muted)).child(div().text_size(12).text_color(t.muted).child("worktree")));

    const syncBtn = (id, label, tip, name, primary) => button(t, id, label, { variant: primary ? "primary" : "secondary", grow: true })
      .tooltip(tip).on_click((_e, cx) => this.sync(name, cx));
    const syncBar = !s.upstream
      ? h_flex().px(UI.pad).pb(8).gap(6).flex_none().child(syncBtn("g-publish", "Publish branch", "Push this branch to origin and track it", "push", true))
      : s.ahead || s.behind
        ? h_flex().px(UI.pad).pb(8).gap(6).flex_none()
          .when(Boolean(s.behind), (e) => e.child(syncBtn("g-bar-pull", `↓ Pull ${s.behind}`, `Fast-forward from ${s.upstream} (other pulls: ⋯)`, "pull", !s.ahead)))
          .when(Boolean(s.ahead), (e) => e.child(syncBtn("g-bar-push", `↑ Push ${s.ahead}`, `Push to ${s.upstream}`, "push", !s.behind)))
          .when(Boolean(s.ahead && s.behind), (e) => e.child(syncBtn("g-bar-sync", "⇅ Sync", `Pull with rebase, then push to ${s.upstream}`, "sync", true)))
        : null;

    const canCommit = Boolean(this.message.trim()) && !this.busy && (s.staged.length || s.changes.length);
    const commitBox = v_flex().px(UI.pad).pb(UI.pad).gap(8).flex_none()
      .child(field(t, "g-msg", { h: 32 })
        .on_key_down((e, cx) => { if (e.key === "enter" && (e.modifiers?.platform || e.modifiers?.control)) { this.commit(cx, false); cx.stop_propagation(); } })
        .child(Input.new(this.input).flex_1().h_full().text_size(12.5).text_color(t.foreground)))
      .child(h_flex().gap(6)
        .child(button(t, "g-commit", this.busy ? `${this.busy}…` : s.staged.length ? `Commit ${s.staged.length} staged` : s.changes.length ? `Commit all (${s.changes.length})` : "Nothing to commit",
          { variant: canCommit ? "solid" : "secondary", disabled: !canCommit, grow: true, icon: "mods/ide-explorer/icons/commit.svg" })
          .on_click((_e, cx) => this.commit(cx, false)))
        .child(button(t, "g-amend", "Amend", { variant: "ghost" })
          .tooltip("Amend the last commit (with this message, or keep its message)").on_click((_e, cx) => this.commit(cx, true))));

    const rows = this.turnRows(t, s);
    if (s.staged.length) {
      rows.push(this.section("staged", "Staged", s.staged.length, t, [this.icon("g-unstage-all", "mods/workspace-chrome/minus.svg", "Unstage all", (cx) => this.unstage(s.staged.map((f) => f.path), cx), t)]));
      if (this.sections.staged) for (const f of s.staged) rows.push(this.fileRow(f, `st-${f.path}`, t, (e, cx) => this.openDiff(f, "", cx, e.click_count < 2), [
        this.icon(`st-open-${f.path}`, "mods/ide-explorer/icons/open-file.svg", "Open file", () => openInEditor({ path: `${s.top}/${f.path}`, on: p.on, rel: f.path }), t),
        this.icon(`st-un-${f.path}`, "mods/workspace-chrome/minus.svg", "Unstage", (cx) => this.unstage([f.path], cx), t),
      ]));
    }
    rows.push(this.section("changes", "Changes", s.changes.length, t, s.changes.length ? [this.icon("g-stage-all", "mods/workspace-chrome/plus.svg", "Stage all", (cx) => this.stage(s.changes.map((f) => f.path), cx), t)] : []));
    if (this.sections.changes) {
      for (const f of s.changes) rows.push(this.fileRow(f, `ch-${f.path}`, t, (e, cx) => this.openDiff(f, "", cx, e.click_count < 2), [
        this.icon(`ch-open-${f.path}`, "mods/ide-explorer/icons/open-file.svg", "Open file", () => openInEditor({ path: `${s.top}/${f.path}`, on: p.on, rel: f.path }), t),
        !f.conflict && !(p.on && f.fresh) && this.icon(`ch-dis-${f.path}`, "mods/ide-explorer/icons/discard.svg", "Discard changes", () => this.discard(f), t),
        this.icon(`ch-st-${f.path}`, "mods/workspace-chrome/plus.svg", "Stage", (cx) => this.stage([f.path], cx), t),
      ].filter(Boolean)));
      if (!s.changes.length) rows.push(h_flex().mx(UI.inset).pl(30).h(UI.h.row).gap(6).items_center().text_size(12).text_color(t.dim).child(svg("mods/ide-explorer/icons/check.svg").size(12).text_color(t.ansi2)).child("Working tree clean"));
    }
    // Compare: nothing runs until asked; results open as an editor tab.
    rows.push(this.section("compare", "Compare", null, t));
    if (this.sections.compare) {
      const action = (id, icon, label, hint, run) => listRow(t, id, { indent: 14 }).gap(8)
        .tooltip(hint).on_click((_e, cx) => run(cx))
        .child(svg(icon).size(13).flex_none().text_color(t.accent))
        .child(div().flex_1().min_w(0).truncate().text_size(12).child(label));
      rows.push(action("g-cmp-pick", "mods/ide-explorer/icons/compare.svg", "Compare with a branch…", "Your working tree (uncommitted included) against a branch you pick, in an editor tab",
        () => openOverlay({ mod: "ide-branches", kind: "popup", width: 460, height: 520, props: { mode: "compare" } })));
      rows.push(action("g-cmp-quick", "mods/workspace-chrome/git-compare.svg", s.base ? `Compare with ${s.base}` : "Compare with the default branch", "Open the comparison in an editor tab",
        (cx) => cx.spawn(async () => {
          const against = s.base ?? (await this.defaultBase(s.branch));
          if (!against) { notify({ title: "No default branch found", body: "Pick one with Compare with a branch…", level: "warning" }); return; }
          openInEditor({ kind: "changes", path: s.top, on: p.on, root: s.top, ref: `compare:${against}...` });
        })));
      rows.push(action("g-log", "mods/ide-explorer/icons/history.svg", "Open full history", "Every commit, filterable, in an editor tab",
        () => openInEditor({ kind: "changes", path: s.top, on: p.on, root: s.top, ref: "log:" })));
    }
    rows.push(this.section("history", "History", null, t, [
      this.icon("g-log-tab", "mods/ide-explorer/icons/history.svg", "Open full history in a tab", () => openInEditor({ kind: "changes", path: s.top, on: p.on, root: s.top, ref: "log:" }), t),
    ]));
    if (this.sections.history) {
      for (const c of this.commits) {
        rows.push(listRow(t, `c-${c.sha}`, { h: UI.h.row2, indent: 6 }).gap(8)
          .tooltip(`${c.short} · ${c.author} · ${c.when}${c.refs ? `\n${c.refs}` : ""}\nClick: open the commit in a tab · right-click: copy hash`)
          .on_click(() => openInEditor({ kind: "changes", path: s.top, on: p.on, root: s.top, ref: `commit:${c.sha}` }))
          .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(c.sha); notify({ title: "Copied commit hash", body: c.short, timeout: 1500 }); })
          .child(svg("mods/ide-explorer/icons/commit.svg").size(12).flex_none().text_color(t.dim))
          .child(v_flex().flex_1().min_w(0)
            .child(h_flex().gap(6).min_w(0)
              .child(div().flex_1().min_w(0).truncate().text_size(12).child(c.subject))
              .when(Boolean(c.refs), (e) => e.child(chip(t, c.refs.replace(/HEAD -> /, "")).max_w(110))))
            .child(div().truncate().text_size(10.5).text_color(t.dim).child(`${c.short} · ${c.author} · ${c.when}`))));
      }
      if (!this.commits.length) rows.push(div().mx(UI.inset).pl(30).py(4).text_size(12).text_color(t.dim).child(this.historyLoaded ? (s.hasHead ? "No history" : "No commits yet") : "Loading…"));
    }

    return v_flex().id("ide-git").size_full().min_h(0).bg(t.chrome).text_color(t.foreground).text_size(12.5)
      .child(head).child(pickers).when(Boolean(syncBar), (e) => e.child(syncBar)).child(commitBox)
      .when(Boolean(this.note || this.error), (e) => e.child(div().mx(UI.pad).mb(8).px(10).py(6).rounded(UI.radius.md).bg(tint(t.ansi1, 0.08)).text_size(11.5).text_color(t.ansi1).child(this.note || this.error)))
      .child(v_flex().id("g-list").flex_1().min_h(0).overflow_y_scrollbar().pt(2).pb(12).border_t(1).border_color(hairline(t)).children(rows));
  }
}
