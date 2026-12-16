// Git pages in an editor tab. Props: { uid, path (a folder inside the repo), on, ref }.
//   compare:<base>...<head>  what <head> changed since it left <base>; head "" is your
//                            working tree, uncommitted and untracked files included
//   commit:<sha>             one commit: message, author, and every file's diff
//   log: / log:<path>        history (of one file), filterable; a click opens the commit
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, v_virtual_list, VirtualListScrollHandle, ScrollHandle, Scrollbar, InputState, Input } from "gpui-base";
import { props, theme, exec, shared, setShared, openOverlay, notify, settings, checking, run } from "herdr";
import { openInEditor, fileTint, paper, FILETABS, diffView, setDiffView, FULL, pairRows, UI, alpha, tint, hairline, sectionHeader, listRow, chip, emptyState } from "./common.js";

const PICK = "ide.compare.pick"; // { uid, side: "base" | "head", branch, at } from the branch picker
const BASES = "ide.git.base";    // { [repo top]: branch } the last base compared against
const READ = ["--no-optional-locks"];
const DIFF = ["--no-ext-diff", "--no-textconv", "--no-color", "-M"];
const ROW = 22, FOLD_AT = 800, MAX_ROWS = 40000;
const LOCKS = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|go\.sum|poetry\.lock|composer\.lock|Gemfile\.lock|bun\.lockb?|uv\.lock)$/;
const MARK = { A: "ansi2", D: "ansi1", R: "ansi4", M: "blocked" };

const unquote = (s) => (s.startsWith('"') ? s.slice(1, -1).replace(/\\(.)/g, "$1") : s);

// A whole `git diff` → files, each with its rows ({ kind: "@" | "+" | "-" | " " | "\\", a, b, text }).
function parseDiff(text) {
  const files = [];
  let f = null, old = 0, next = 0;
  for (const line of text.split("\n")) {
    if (line.startsWith("diff --git ")) {
      const m = /^diff --git "?a\/(.*?)"? "?b\/(.*?)"?$/.exec(line);
      f = { path: m ? m[2] : line.slice(11), from: null, mark: "M", add: 0, del: 0, rows: [], binary: false, inHunk: false };
      files.push(f);
      continue;
    }
    if (!f) continue;
    if (!f.inHunk && !line.startsWith("@@")) {
      if (line.startsWith("new file mode")) f.mark = "A";
      else if (line.startsWith("deleted file mode")) f.mark = "D";
      else if (line.startsWith("rename from ")) { f.mark = "R"; f.from = unquote(line.slice(12)); }
      else if (line.startsWith("rename to ")) f.path = unquote(line.slice(10));
      else if (line.startsWith("Binary files") || line.startsWith("GIT binary patch")) f.binary = true;
      else if (line.startsWith("+++ ") && line !== "+++ /dev/null") f.path = unquote(line.slice(4)).replace(/^b\//, "");
      else if (line.startsWith("--- ") && line !== "--- /dev/null" && f.mark === "D") f.path = unquote(line.slice(4)).replace(/^a\//, "");
      continue;
    }
    const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (m) { f.inHunk = true; old = +m[1]; next = +m[2]; f.rows.push({ kind: "@", text: line }); continue; }
    const k = line[0];
    if (k === "+") { f.add++; f.rows.push({ kind: k, b: next++, text: line.slice(1) }); }
    else if (k === "-") { f.del++; f.rows.push({ kind: k, a: old++, text: line.slice(1) }); }
    else if (k === " ") f.rows.push({ kind: k, a: old++, b: next++, text: line.slice(1) });
    else if (k === "\\") f.rows.push({ kind: "\\", text: line });
  }
  return files;
}

const parseLog = (out) => out.split("\n").filter(Boolean).map((l) => {
  const [sha, short, author, when, subject, refs] = l.split("\x1f");
  return { sha, short, author, when, subject: subject ?? "", refs: (refs ?? "").replace(/HEAD -> /, "") };
});

export default class Changes extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.uid = p.uid; this.on = p.on ?? null; this.cwd = p.path; this.ref = p.ref || "log:";
    this.files = []; this.commits = []; this.meta = {}; this.folded = new Set(); this.cache = null;
    this.showCommits = true; this.filter = ""; this.hover = null;
    this.scroll = VirtualListScrollHandle.new(); this.side = ScrollHandle.new(); this.current = null;
    this.input = InputState.new({ placeholder: "Filter by message, author or hash…" });
    this.input.on("change", (_e, cx) => { this.filter = this.input.value().trim().toLowerCase(); cx.notify(); });
    this.pickAt = shared(PICK)?.at;
    if (checking()) return;
    this.load(cx);
    cx.timer.every(400, (cx) => this.tick(cx));
  }

  mode() { return this.ref.split(":")[0]; }
  ctx() { return this.full ? FULL : []; }
  git(args, opts = {}) { return exec("git", [...READ, ...args], { cwd: this.top ?? this.cwd, on: this.on, timeout: 120000, ...opts }); }
  range() {
    const r = this.ref.slice(8), i = r.indexOf("...");
    return i < 0 ? [r, ""] : [r.slice(0, i), r.slice(i + 3)];
  }
  label() {
    const m = this.mode();
    if (m === "compare") { const [base, head] = this.range(); return `${head || "working tree"} ↔ ${base}`; }
    if (m === "commit") return `@${this.ref.slice(7, 14)}`;
    const path = this.ref.slice(4);
    return path ? `History: ${path.split("/").pop()}` : "History";
  }

  // The branch picker reports a new base or head for this tab.
  tick(cx) {
    if (this.mode() !== "log" && !this.loading && diffView().full !== this.full) this.load(cx);
    else if (this.cache && diffView().split !== this.cacheSplit) cx.notify();
    const pick = shared(PICK);
    if (!pick || pick.at === this.pickAt) return;
    this.pickAt = pick.at;
    if (pick.uid !== this.uid) return;
    const [base, head] = this.range();
    const next = pick.side === "base" ? [pick.branch, head] : [base, pick.branch];
    if (pick.side === "base" && this.top) setShared(BASES, { ...(shared(BASES) ?? {}), [this.top]: pick.branch });
    this.setRef(`compare:${next[0]}...${next[1]}`, cx);
  }

  setRef(ref, cx) {
    this.ref = ref;
    const reg = shared(FILETABS) ?? {}, e = reg[this.uid];
    if (e) { setShared(FILETABS, { ...reg, [this.uid]: { ...e, ref } }); run("tab.rename", { id: e.tab, name: this.label() }); }
    this.load(cx);
  }

  load(cx) {
    const gen = (this.gen = (this.gen ?? 0) + 1);
    this.loading = true; this.error = null; this.full = diffView().full;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        if (!this.top) {
          const r = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: this.cwd, on: this.on });
          if (r.code !== 0) throw new Error((r.stderr || "Not a git repository").trim());
          this.top = r.stdout.trim();
        }
        const m = this.mode();
        const got = m === "compare" ? await this.loadCompare() : m === "commit" ? await this.loadCommit() : await this.loadLog();
        if (gen !== this.gen) return;
        this.files = got.files; this.commits = got.commits; this.meta = got.meta; this.cache = null; this.current = null;
        // Fold what would drown the page: lockfiles, huge files, and everything past the row budget.
        this.folded = new Set();
        let budget = MAX_ROWS;
        this.files.forEach((f, i) => {
          if (LOCKS.test(f.path) || f.rows.length > FOLD_AT || f.rows.length > budget) this.folded.add(i);
          else budget -= f.rows.length;
        });
      } catch (e) { if (gen === this.gen) this.error = String(e.message ?? e); }
      finally { if (gen === this.gen) { this.loading = false; cx.notify(); } }
    });
  }

  async loadCompare() {
    const [base, head] = this.range();
    if (!base) return { files: [], commits: [], meta: { base, head } };
    const tip = head || "HEAD";
    const mb = await this.git(["merge-base", base, tip]);
    if (mb.code !== 0) throw new Error(`${base} and ${head || "your working tree"} share no history, or a branch is missing`);
    const at = mb.stdout.trim();
    const [d, log, counts, untracked] = await Promise.all([
      this.git(["diff", ...DIFF, ...this.ctx(), at, ...(head ? [head] : [])], { timeout: 180000 }),
      this.git(["log", "--format=%H%x1f%h%x1f%an%x1f%ar%x1f%s%x1f%D", "-n", "300", `${base}..${tip}`]),
      this.git(["rev-list", "--left-right", "--count", `${base}...${tip}`]),
      head ? null : this.git(["ls-files", "--others", "--exclude-standard", "-z"]),
    ]);
    if (d.code !== 0) throw new Error((d.stderr || "git diff failed").trim());
    const files = await this.complete(parseDiff(d.stdout), [at, ...(head ? [head] : [])]);
    let text = "";
    const fresh = untracked ? untracked.stdout.split("\0").filter(Boolean) : [];
    for (const path of fresh.slice(0, 50)) text += "\n" + (await this.git(["diff", "--no-index", ...DIFF, ...this.ctx(), "--", "/dev/null", path])).stdout;
    const [behind, ahead] = counts.stdout.trim().split(/\s+/).map(Number);
    return { files: [...files, ...parseDiff(text)], commits: parseLog(log.stdout), meta: { base, head, ahead: ahead || 0, behind: behind || 0, untracked: fresh.length } };
  }

  // Herdr cuts a program's output at a few MB, so a big diff (full-file context, a huge
  // branch) can lose its last files. Fetch any file that's missing on its own; the last
  // parsed file may be cut short, so it is fetched again too.
  async complete(files, range) {
    const r = await this.git(["diff", "--name-status", "-z", "-M", ...range]);
    if (r.code !== 0) return files;
    const want = [];
    const parts = r.stdout.split("\0").filter(Boolean);
    for (let i = 0; i < parts.length;) {
      const status = parts[i++];
      if (/^[RC]/.test(status)) { want.push({ from: parts[i], path: parts[i + 1] }); i += 2; } else want.push({ path: parts[i++] });
    }
    if (files.length >= want.length) return files;
    const kept = files.slice(0, -1), have = new Set(kept.map((f) => f.path));
    for (const w of want) {
      if (have.has(w.path)) continue;
      const one = await this.git(["diff", ...DIFF, ...this.ctx(), ...range, "--", ...(w.from ? [w.from, w.path] : [w.path])], { timeout: 60000 });
      kept.push(...parseDiff(one.stdout));
    }
    return kept;
  }

  async loadCommit() {
    const sha = this.ref.slice(7);
    const info = await this.git(["show", "-s", "--date=format:%Y-%m-%d %H:%M", "--format=%H%x1f%h%x1f%an%x1f%ae%x1f%ad%x1f%ar%x1f%P%x1f%D%x1f%B", sha]);
    if (info.code !== 0) throw new Error((info.stderr || "Unknown commit").trim());
    const [full, short, author, email, date, ago, parents, refs, ...rest] = info.stdout.split("\x1f");
    const message = rest.join("\x1f").trim(), ps = parents.trim().split(/\s+/).filter(Boolean);
    const d = ps.length ? await this.git(["diff", ...DIFF, ...this.ctx(), ps[0], full], { timeout: 180000 }) : await this.git(["show", "--format=", ...DIFF, ...this.ctx(), full], { timeout: 180000 });
    return {
      files: ps.length ? await this.complete(parseDiff(d.stdout), [ps[0], full]) : parseDiff(d.stdout), commits: [],
      meta: { sha: full, short, author, email, date, ago, parents: ps, refs: refs.trim().replace(/HEAD -> /, ""), subject: message.split("\n")[0], body: message.split("\n").slice(1).join("\n").trim() },
    };
  }

  async loadLog() {
    const path = this.ref.slice(4);
    const r = await this.git(["log", "--format=%H%x1f%h%x1f%an%x1f%ar%x1f%s%x1f%D", "-n", "2000", ...(path ? ["--follow", "--", path] : [])]);
    if (r.code !== 0) throw new Error((r.stderr || "No history").trim());
    return { files: [], commits: parseLog(r.stdout), meta: { path } };
  }

  setHover(id, h, cx) {
    const next = h ? id : this.hover === id ? null : this.hover;
    if (next !== this.hover) { this.hover = next; cx.notify(); }
  }

  openCommit(c) { openInEditor({ kind: "changes", path: this.top, on: this.on, root: this.top, ref: `commit:${c.sha}` }); }
  pickBranch(side) { openOverlay({ mod: "ide-branches", kind: "popup", width: 460, height: 520, props: { mode: "pick", uid: this.uid, side } }); }

  // The diff as fixed-height rows for the virtual list.
  items() {
    const split = diffView().split;
    if (this.cache && this.cacheSplit === split) return this.cache;
    const out = [];
    this.files.forEach((f, i) => {
      out.push({ key: `f${i}`, type: "file", f, i });
      if (this.folded.has(i)) return;
      if (f.binary) out.push({ key: `n${i}`, type: "note", text: "Binary file" });
      else if (!f.rows.length) out.push({ key: `n${i}`, type: "note", text: f.mark === "R" ? `Renamed from ${f.from}` : "No content changes" });
      if (split) pairRows(f.rows).forEach((p, k) => out.push(p.kind === "pair" ? { key: `p${i}-${k}`, type: "pair", p } : { key: `r${i}-${k}`, type: "row", r: p.row }));
      else f.rows.forEach((r, k) => out.push({ key: `r${i}-${k}`, type: "row", r }));
    });
    let wide = 0;
    for (const f of this.files) for (const r of f.rows) if (r.kind !== "@" && r.text.length > wide) wide = r.text.length;
    this.half = 70 + Math.min(wide, 80) * 7.6; // longer lines clip in side by side
    this.width = split ? 2 * this.half : 130 + Math.min(wide, 400) * 7.6;
    this.cacheSplit = split;
    return (this.cache = out);
  }

  toggle(i, cx) {
    this.folded.has(i) ? this.folded.delete(i) : this.folded.add(i);
    this.cache = null;
    cx.notify();
  }

  jump(i, cx) {
    if (i < 0 || i >= this.files.length) return;
    if (this.folded.has(i)) { this.folded.delete(i); this.cache = null; }
    const items = this.items(), at = items.findIndex((x) => x.key === `f${i}`);
    // scroll_to_item brings a row to the NEAR edge: going down, that is the bottom, which
    // left the file's header at the foot of the view under the previous file. Rows are
    // ROW high, so aim one screen further down to land the header at the top.
    if (at >= 0) {
      const rows = Math.max(1, Math.floor((this.scroll.viewport_size()?.height ?? 0) / ROW));
      this.scroll.scroll_to_item(at < this.topRow() ? at : Math.min(items.length - 1, at + rows - 1));
    }
    this.current = i;
    this.side.scroll_to_item(i + 1); // child 0 is the FILES CHANGED header
    cx.notify();
  }

  // The first row fully on screen at the top of the diff.
  topRow() { return Math.floor(((this.scroll.offset()?.y ?? 0) + ROW - 1) / ROW); }

  // The file whose rows are at the top of the diff now.
  fileAtTop() {
    const items = this.items();
    for (let k = Math.min(this.topRow(), items.length - 1); k >= 0; k--) if (items[k].type === "file") return items[k].i;
    return 0;
  }

  // Previous / next changed file, from wherever the diff is scrolled to.
  step(d, cx) {
    if (!this.files.length) return;
    const here = this.fileAtTop();
    this.jump(Math.max(0, Math.min(this.files.length - 1, here + d)), cx);
  }

  row(it, t) {
    if (it.type === "file") {
      const f = it.f, folded = this.folded.has(it.i), name = f.path.split("/").pop();
      // A card head, kept exactly ROW high (the scroll math counts rows): rounded on top over its
      // open rows, a small rounded pill when folded.
      return div().id(it.key).w_full().h(ROW).flex_none().pt(folded ? 1 : 2).pb(folded ? 1 : 0).cursor_pointer()
        .font_family(settings().ui_font ?? "Geist").text_size(12)
        .child(h_flex().size_full().pl(8).pr(12).gap(6).items_center().bg(t.raised).border_color(hairline(t))
          .when(folded, (e) => e.rounded(UI.radius.md).border_1())
          .when(!folded, (e) => e.rounded_t(8).border_t(1).border_x(1).border_b(1))
          .hover((x) => x.bg(t.hover))
          .child(svg(`mods/files/chevron-${folded ? "right" : "down"}.svg`).size(10).flex_none().text_color(t.dim))
          .child(div().w(12).flex_none().font_semibold().text_color(t[MARK[f.mark] ?? "dim"]).child(f.mark))
          .child(div().size(7).flex_none().rounded(2).bg(fileTint(name, t)))
          .child(div().flex_none().font_semibold().child(name))
          .child(div().text_color(t.dim).child(f.mark === "R" && f.from ? `${f.path.slice(0, -name.length)} ← ${f.from}` : f.path.slice(0, -name.length)))
          .child(div().font_medium().text_color(t.ansi2).child(`+${f.add}`))
          .child(div().font_medium().text_color(t.ansi1).child(`−${f.del}`))
          .when(folded, (e) => e.child(div().text_color(t.dim).child(LOCKS.test(f.path) ? "· lockfile, folded" : f.rows.length > FOLD_AT ? `· ${f.rows.length} lines, folded` : "· folded"))));
    }
    if (it.type === "pair") return this.pairRow(it, t);
    if (it.type === "note") return h_flex().id(it.key).w_full().h(ROW).flex_none().pl(44).items_center().italic().text_size(12).text_color(t.dim).font_family(settings().ui_font ?? "Geist").child(it.text);
    const r = it.r;
    if (r.kind === "@") return h_flex().id(it.key).w_full().h(ROW).flex_none().px(12).items_center().bg(alpha(t.accent, 0.07)).border_y(1).border_color(alpha(t.accent, 0.12)).text_color(t.dim).child(div().whitespace_nowrap().child(r.text));
    const num = (n) => div().w(44).flex_none().text_right().pr(8).text_color(t.dim).child(n === undefined ? "" : String(n));
    return h_flex().id(it.key).w_full().h(ROW).flex_none().items_center()
      .when(r.kind === "+", (e) => e.bg(alpha(t.ansi2, 0.12))).when(r.kind === "-", (e) => e.bg(alpha(t.ansi1, 0.12)))
      .child(num(r.a)).child(num(r.b))
      .child(div().w(16).flex_none().text_color(r.kind === "+" ? t.ansi2 : r.kind === "-" ? t.ansi1 : t.dim).child(r.kind === "+" || r.kind === "-" ? r.kind : ""))
      .child(div().whitespace_nowrap().when(r.kind === "\\", (e) => e.italic().text_color(t.dim)).child(r.text || " "));
  }

  // One side-by-side row: old on the left, new on the right; an empty side is hatched grey.
  pairRow(it, t) {
    const side = (r, n, color, id) => h_flex().id(id).flex_1().min_w(this.half).h_full().items_center().overflow_hidden()
      .when(!r, (e) => e.bg(t.hover))
      .when(Boolean(r) && r.kind !== " ", (e) => e.bg(alpha(color, 0.12)))
      .child(div().w(44).flex_none().text_right().pr(8).text_color(t.dim).child(r ? String(n) : ""))
      .child(div().w(14).flex_none().text_color(color).child(r && r.kind !== " " ? r.kind : ""))
      .child(div().whitespace_nowrap().child(r ? r.text || " " : ""));
    const { l, r } = it.p;
    return h_flex().id(it.key).w_full().h(ROW).flex_none()
      .child(side(l, l?.a, t.ansi1, `${it.key}l`))
      .child(div().w(1).h_full().flex_none().bg(hairline(t)))
      .child(side(r, r?.b, t.ansi2, `${it.key}r`));
  }

  // Inline | Side by side, and Changes | Full file: one setting for every diff.
  viewToggles(t) {
    const v = diffView();
    const seg = (id, options, current, pick) => h_flex().flex_none().p(2).gap(2).items_center().rounded(UI.radius.md).bg(alpha(t.muted, 0.1)).text_size(UI.text.sm)
      .children(options.map(([value, label, tip]) => div().id(`${id}-${label}`).h(22).px(9).flex().items_center().rounded(UI.radius.sm).font_medium().tooltip(tip)
        .when(current === value, (e) => e.bg(t.background).shadow_xs().text_color(t.foreground))
        .when(current !== value, (e) => e.cursor_pointer().text_color(t.dim).hover((x) => x.text_color(t.foreground).bg(alpha(t.muted, 0.08))))
        .on_click(() => { if (current !== value) pick(value); }).child(label)));
    return h_flex().gap(6).flex_none().items_center()
      .child(seg("ch-layout", [[false, "Inline", "Old and new lines in one column"], [true, "Side by side", "Old on the left, new on the right"]], v.split, (split) => setDiffView({ split })))
      .child(seg("ch-ctx", [[false, "Changes", "Only the changed lines and 3 lines around them"], [true, "Full file", "The whole file, changes highlighted"]], v.full, (full) => setDiffView({ full })));
  }

  chip(id, children, tip, action, t) {
    return h_flex().id(id).h(UI.h.control).px(9).gap(6).flex_none().items_center().rounded(UI.radius.md).border_1().border_color(t.border).bg(t.raised).shadow_xs()
      .text_size(12.5).font_medium().cursor_pointer().hover((s) => s.bg(t.hover).border_color(alpha(t.accent, 0.6))).tooltip(tip).on_click(action).children(children);
  }
  icon(id, path, tip, action, t) {
    return h_flex().id(id).size(24).flex_none().items_center().justify_center().rounded(UI.radius.sm + 1).cursor_pointer().text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(tip).on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => { cx.stop_propagation(); action(cx); })
      .child(svg(path).size(13).when(path.endsWith("refresh.svg") && Boolean(this.loading), (x) => x.spin(900)));
  }

  stepper(t) {
    const n = this.files.length;
    if (n < 2) return null;
    return h_flex().p(1).gap(1).flex_none().items_center().rounded(UI.radius.md).bg(alpha(t.muted, 0.1)).text_size(UI.text.sm)
      .child(this.icon("ch-prev", "mods/ide-explorer/icons/chevron-up.svg", "Previous changed file", (cx) => this.step(-1, cx), t))
      .child(div().min_w(48).px(4).text_center().font_medium().text_color(t.muted).child(this.current === null ? `${n} files` : `${this.current + 1} / ${n}`))
      .child(this.icon("ch-next", "mods/ide-explorer/icons/chevron-down.svg", "Next changed file", (cx) => this.step(1, cx), t));
  }

  stats(t) {
    const add = this.files.reduce((n, f) => n + f.add, 0), del = this.files.reduce((n, f) => n + f.del, 0);
    return h_flex().gap(8).flex_none().items_center().text_size(12).font_medium()
      .child(div().text_color(t.dim).child(`${this.files.length} file${this.files.length === 1 ? "" : "s"}`))
      .child(div().text_color(t.ansi2).child(`+${add}`))
      .child(div().text_color(t.ansi1).child(`−${del}`));
  }

  header(t) {
    const m = this.mode(), refresh = this.icon("ch-refresh", "mods/ide-explorer/icons/refresh.svg", "Reload", (cx) => this.load(cx), t);
    // A tinted square holding the page's icon, like a document's avatar.
    const badge = (icon) => h_flex().size(30).flex_none().items_center().justify_center().rounded(UI.radius.md + 1).bg(tint(t.accent, 0.12)).child(svg(icon).size(15).text_color(t.accent));
    const area = v_flex().flex_none().px(16).pt(12).pb(10).gap(8).border_b(1).border_color(hairline(t));
    const tools = (e) => e.child(div().flex_1()).child(this.viewToggles(t)).child(this.stepper(t));
    if (m === "compare") {
      const [base, head] = this.range(), meta = this.meta;
      return area
        .child(h_flex().gap(10).items_center()
          .child(badge("mods/ide-explorer/icons/compare.svg"))
          .child(h_flex().flex_1().min_w(0).flex_wrap().gap(8).items_center()
            .child(this.chip("ch-head", [svg("mods/workspace-chrome/git-branch.svg").size(12).text_color(t.accent), div().max_w(220).truncate().child(head || "Working tree"), svg("mods/files/chevron-down.svg").size(10).text_color(t.dim)],
              "What changed: a branch, or your working tree with uncommitted files", () => this.pickBranch("head"), t))
            .child(div().text_size(12.5).text_color(t.dim).child("compared with"))
            .child(this.chip("ch-base", [svg("mods/workspace-chrome/git-branch.svg").size(12).text_color(t.muted), div().max_w(220).truncate().child(base || "Pick a branch…"), svg("mods/files/chevron-down.svg").size(10).text_color(t.dim)],
              "The branch it left from", () => this.pickBranch("base"), t))
            .when(Boolean(head), (e) => e.child(this.icon("ch-swap", "mods/ide-explorer/icons/diff.svg", "Swap the two sides", (cx) => this.setRef(`compare:${head}...${base}`, cx), t))))
          .child(refresh))
        .child(h_flex().pl(40).gap(12).items_center().text_size(12).text_color(t.dim)
          .when(Boolean(base) && meta.ahead !== undefined, (e) => e.child(div().child(`${meta.ahead} commit${meta.ahead === 1 ? "" : "s"} ahead · ${meta.behind} behind`)))
          .when(this.files.length > 0, (e) => e.child(this.stats(t)))
          .map(tools));
    }
    if (m === "commit") {
      const meta = this.meta;
      return area
        .child(h_flex().gap(10).items_start()
          .child(badge("mods/ide-explorer/icons/commit.svg"))
          .child(v_flex().flex_1().min_w(0).gap(3)
            .child(div().text_size(UI.text.title).font_semibold().child(meta.subject ?? (this.loading ? "Loading…" : "")))
            .when(Boolean(meta.sha), (e) => e.child(h_flex().flex_wrap().gap(8).items_center().text_size(12).text_color(t.dim)
              .child(div().font_medium().text_color(t.muted).child(meta.author))
              .child(div().child(`<${meta.email}>`))
              .child(div().child(`${meta.date} · ${meta.ago}`)))))
          .child(refresh))
        .when(Boolean(meta.body), (e) => e.child(div().ml(40).max_h(140).overflow_y_scrollbar().text_size(12.5).text_color(t.muted).whitespace_normal().child(meta.body)))
        .when(Boolean(meta.sha), (e) => e.child(h_flex().pl(40).gap(6).items_center().text_size(11.5).text_color(t.dim)
          .child(div().id("ch-sha").h(20).px(6).flex().items_center().rounded(UI.radius.sm).border_1().border_color(hairline(t)).bg(alpha(t.muted, 0.06)).cursor_pointer().font_family(settings().font_family ?? "JetBrains Mono").text_color(t.foreground).hover((s) => s.bg(t.hover))
            .tooltip("Copy the full hash").on_click((_e, cx) => { cx.write_to_clipboard(meta.sha); notify({ title: "Copied commit hash", body: meta.short, timeout: 1500 }); }).child(meta.short))
          .children(meta.parents.map((sha, i) => div().id(`ch-parent-${i}`).h(20).px(6).flex().items_center().rounded(UI.radius.sm).cursor_pointer().text_color(t.accent).hover((s) => s.bg(tint(t.accent, 0.12)))
            .tooltip(meta.parents.length > 1 ? `Parent ${i + 1}${i === 0 ? " (this diff compares against it)" : ""}` : "Parent commit").on_click(() => this.openCommit({ sha })).child(`parent ${sha.slice(0, 7)}`)))
          .when(Boolean(meta.refs), (e) => e.child(chip(t, meta.refs).max_w(240)))
          .child(div().w(4))
          .child(this.stats(t))
          .map(tools)));
    }
    const path = this.ref.slice(4), rel = path && this.top && path.startsWith(this.top + "/") ? path.slice(this.top.length + 1) : path;
    return area
      .child(h_flex().gap(10).items_center()
        .child(badge("mods/ide-explorer/icons/history.svg"))
        .child(v_flex().flex_none().min_w(0).max_w(360).gap(1)
          .child(div().truncate().text_size(UI.text.title).font_semibold().child(rel ? `History of ${rel}` : "History"))
          .child(div().text_size(12).text_color(t.dim).child(`${this.commits.length}${this.commits.length >= 2000 ? "+" : ""} commits`)))
        .child(div().flex_1())
        .child(h_flex().flex_1().min_w(0).max_w(420).h(UI.h.input).px(10).gap(7).items_center().rounded(UI.radius.md).border_1().border_color(t.input).bg(t.background).cursor_text()
          .child(svg("mods/workspace-chrome/search.svg").size(13).flex_none().text_color(t.dim))
          .child(Input.new(this.input).flex_1().h_full().text_size(12.5).text_color(t.foreground)))
        .child(refresh));
  }

  commitRow(c, id, t, compact = false) {
    // Same outer height as before (the log's virtual list is 40 per row); the visible row is inset and rounded.
    return div().id(id).w_full().h(compact ? 34 : 40).flex_none().px(compact ? UI.inset : 10).py(compact ? 1 : 2).cursor_pointer()
      .child(h_flex().size_full().px(compact ? 8 : 10).gap(9).items_center().rounded(UI.radius.md).hover((s) => s.bg(t.hover))
        .child(svg("mods/ide-explorer/icons/commit.svg").size(12).flex_none().text_color(t.dim))
        .child(v_flex().flex_1().min_w(0).gap(1)
          .child(h_flex().gap(6).min_w(0).items_center()
            .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_medium().child(c.subject))
            .when(Boolean(c.refs), (e) => e.child(chip(t, c.refs).max_w(160))))
          .child(div().truncate().text_size(10.5).text_color(t.dim).child(`${c.short} · ${c.author} · ${c.when}`))));
  }

  sidebar(t) {
    const m = this.mode(), [base, head] = this.range();
    const files = this.files.map((f, i) => {
      const name = f.path.split("/").pop();
      const single = m === "commit" ? `commit:${this.meta.sha}` : m === "compare" && !head && base ? `base:${base}` : null;
      const dir = f.path.slice(0, -name.length).replace(/\/$/, "");
      const lit = this.hover === `cf-${i}` || i === this.current;
      return listRow(t, `cf-${i}`, { selected: i === this.current }).pr(4)
        .on_hover((h, cx) => this.setHover(`cf-${i}`, h, cx))
        .tooltip(f.path).on_click((_e, cx) => this.jump(i, cx))
        .child(div().w(10).flex_none().text_size(11).font_semibold().text_color(t[MARK[f.mark] ?? "dim"]).child(f.mark))
        .child(h_flex().flex_1().min_w(0).gap(6).items_baseline()
          .child(div().flex_none().max_w(180).truncate().text_size(12).font_medium().child(name))
          .when(Boolean(dir), (e) => e.child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(t.dim).child(dir))))
        .child(div().flex_none().text_size(10.5).text_color(t.ansi2).child(`+${f.add}`))
        .child(div().flex_none().text_size(10.5).text_color(t.ansi1).child(`−${f.del}`))
        .when(lit && Boolean(single), (e) => e.child(this.icon(`cfd-${i}`, "mods/workspace-chrome/git-compare.svg", "Open this file's diff in its own tab (hunk actions)",
          () => openInEditor({ kind: "diff", path: `${this.top}/${f.path}`, on: this.on, root: this.top, rel: f.path, ref: single }), t)))
        .when(lit && f.mark !== "D", (e) => e.child(this.icon(`cfo-${i}`, "mods/ide-explorer/icons/open-file.svg", "Open file",
          () => openInEditor({ path: `${this.top}/${f.path}`, on: this.on, rel: f.path }), t)));
    });
    const section = (id, title, count, open, toggle) => sectionHeader(t, id, title, open, { count }).on_click(toggle);
    return v_flex().id("ch-side").w(320).flex_none().h_full().min_h(0).overflow_y_scrollbar().track_scroll(this.side).border_r(1).border_color(hairline(t)).pt(2).pb(10).gap(1)
      .child(section("ch-files", "Files changed", this.files.length, true, () => {}))
      .children(files)
      .when(m === "compare" && this.commits.length > 0, (e) => e
        .child(section("ch-commits", "Commits", this.commits.length, this.showCommits, (_e, cx) => { this.showCommits = !this.showCommits; cx.notify(); }))
        .when(this.showCommits, (x) => x.children(this.commits.slice(0, 300).map((c, i) => this.commitRow(c, `cc-${i}`, t, true).on_click(() => this.openCommit(c))))));
  }

  render() {
    const t = theme(), m = this.mode();
    const page = v_flex().id("ide-changes").size_full().min_h(0).bg(paper(t)).text_color(t.foreground).text_size(13).child(this.header(t));
    if (this.error) return page.child(div().m(16).px(12).py(10).rounded(UI.radius.md).border_1().border_color(alpha(t.ansi1, 0.3)).bg(tint(t.ansi1, 0.08)).text_size(12.5).text_color(t.ansi1).child(this.error));
    if (m === "log") {
      const q = this.filter, list = q ? this.commits.filter((c) => `${c.subject} ${c.author} ${c.sha} ${c.refs}`.toLowerCase().includes(q)) : this.commits;
      if (!list.length) return page.child(div().flex_1().child(emptyState(t, { icon: "mods/ide-explorer/icons/history.svg", title: this.loading ? "Loading…" : q ? "No commit matches" : "No commits" })));
      const byKey = new Map(list.map((c) => [c.sha, c]));
      return page.child(div().flex_1().min_h(0).relative()
        .child(v_virtual_list("ch-log", list.length, 40, (i) => list[i]?.sha ?? String(i), (range) => list.slice(range.start, range.end).map((c) => this.commitRow(c, c.sha, t)))
          .size_full().on_item_click((key) => { const c = byKey.get(key); if (c) this.openCommit(c); }))
        .child(Scrollbar.vertical("ch-log").viewport_from_layout().absolute().inset_0()));
    }
    if (m === "compare" && !this.range()[0]) return page.child(div().flex_1().child(emptyState(t, { icon: "mods/ide-explorer/icons/compare.svg", title: "Pick the branch to compare against." })));
    const items = this.items();
    if (!items.length) return page.child(div().flex_1().child(emptyState(t, { icon: m === "compare" ? "mods/ide-explorer/icons/compare.svg" : "mods/ide-explorer/icons/commit.svg", title: this.loading ? "Loading…" : m === "compare" ? "No differences" : "This commit changes no files" })));
    return page.child(h_flex().flex_1().min_h(0).items_start()
      .child(this.sidebar(t))
      .child(div().flex_1().min_w(0).h_full().relative().font_family(settings().font_family ?? "JetBrains Mono").text_size(12.5)
        .child(div().id("ch-diff-x").size_full().overflow_x_scrollbar()
          .child(div().w_full().min_w(this.width).h_full()
            .child(v_virtual_list("ch-diff", items.length, ROW, (i) => items[i]?.key ?? String(i), (range) => items.slice(range.start, range.end).map((it) => this.row(it, t)))
              .track_scroll(this.scroll).size_full()
              .on_item_click((key, cx) => { if (key[0] === "f") this.toggle(+key.slice(1), cx); }))))
        .child(Scrollbar.vertical("ch-diff").viewport_from_layout().absolute().inset_0())));
  }
}
