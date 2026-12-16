// A space's Home tab. Every space keeps one (ide-tabs makes sure), so closing every
// terminal, agent and file tab never closes the space, and a new space starts with
// nothing running. Shows the project, quick actions, your launchers, agents in this
// space, recent agent changes and recent files.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, run, shared, setShared, agents, openOverlay, settings } from "herdr";
import { activeSpace, project, openInEditor, RECENT, TURNS, SCM, FIND_FOCUS, paper, UI, alpha, tint, hairline, kbd, countBadge, fileTint } from "./common.js";

const view = (child) => { run("layout.select", { stack: "sidebar", child }); run("layout.show", { id: "sidebar" }); };

export default class Home extends View {
  // A titled group: sentence-case label above a rounded, hairline-bordered card of inset rows.
  card(title, children, t, { count = null, bare = false } = {}) {
    return v_flex().w_full().gap(8)
      .child(h_flex().px(2).gap(6).items_center()
        .child(div().text_size(12).font_semibold().text_color(t.muted).child(title))
        .when(count !== null, (e) => e.child(countBadge(t, count))))
      .child(bare ? v_flex().w_full().gap(8).children(children)
        : v_flex().w_full().p(4).gap(1).rounded(UI.radius.lg).border_1().border_color(hairline(t)).bg(alpha(t.muted, 0.035)).children(children));
  }

  // A quick action as a card: icon in a tinted square, label and hint, shortcut on the right.
  action(id, label, hint, icon, key, onClick, t) {
    return h_flex().id(id).flex_1().min_w(0).h(56).px(12).gap(11).items_center().rounded(UI.radius.lg).border_1().border_color(hairline(t)).bg(alpha(t.muted, 0.035))
      .cursor_pointer().hover((s) => s.bg(t.hover).border_color(t.border)).on_click(onClick)
      .child(h_flex().size(30).flex_none().items_center().justify_center().rounded(UI.radius.md + 1).bg(tint(t.accent, 0.12)).child(svg(icon).size(15).text_color(t.accent)))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().truncate().text_size(UI.text.md + 0.5).font_medium().child(label))
        .child(div().truncate().text_size(UI.text.sm).text_color(t.dim).child(hint)))
      .when(Boolean(key), (e) => e.child(kbd(t, key)));
  }

  row(id, left, right, onClick, t) {
    return h_flex().id(id).h(30).flex_none().px(8).gap(8).items_center().rounded(UI.radius.md).cursor_pointer().hover((s) => s.bg(t.hover)).on_click(onClick)
      .child(div().flex_1().min_w(0).truncate().child(left))
      .when(Boolean(right), (e) => e.child(div().flex_none().text_size(UI.text.sm).text_color(t.dim).child(right)));
  }

  render() {
    const t = theme(), space = activeSpace(), p = project(), scm = space ? shared(SCM)?.[space.id] : null;
    const recent = space ? (shared(RECENT)?.[space.id] ?? []).slice(0, 10) : [];
    const turns = space ? (shared(TURNS)?.[space.id] ?? []).slice(0, 5) : [];
    const mine = agents().filter((a) => a.space === space?.id);
    const launchers = shared("ide.launchers") ?? [];
    const ago = (at) => { const m = Math.round((Date.now() - at) / 60000); return m < 1 ? "just now" : m < 60 ? `${m}m ago` : `${Math.round(m / 60)}h ago`; };
    const dot = (status) => div().size(7).flex_none().rounded(4).bg(t[status] ?? t.idle);
    const actions = [
      this.action("h-open", "Go to file", "Open any file by name", "mods/workspace-chrome/files.svg", "⌘P", () => run("mod.open", { name: "ide-quickopen" }), t),
      this.action("h-search", "Search in files", "Find text across the project", "mods/workspace-chrome/search.svg", "⌘⇧F", () => { view("view-search"); setShared(FIND_FOCUS, Date.now()); }, t),
      this.action("h-git", "Source control", "Review, stage and commit", "mods/workspace-chrome/git-branch.svg", "⌘⇧G", () => view("view-git"), t),
      this.action("h-cmds", "All commands", "Everything you can run", "mods/ide-explorer/icons/command.svg", "⌘⇧P", () => run("mod.open", { name: "ide-commands" }), t),
      this.action("h-term", "New terminal here", "A shell in this project", "mods/workspace-chrome/terminal.svg", "", () => run("tab.new", p && !p.on ? { space: space?.id, folder: p.path } : {}), t),
      this.action("h-branch", "Switch branch or worktree…", "Check out or open another", "mods/ide-explorer/icons/worktree.svg", "", () => openOverlay({ mod: "ide-worktrees", kind: "popup", width: 520, height: 460 }), t),
    ];
    const pairs = [];
    for (let i = 0; i < actions.length; i += 2) pairs.push(h_flex().w_full().gap(10).child(actions[i]).child(actions[i + 1]));

    return div().id("ide-home").size_full().overflow_y_scrollbar().bg(paper(t)).text_color(t.foreground).text_size(UI.text.md + 0.5)
      .child(v_flex().w_full().max_w(640).mx_auto().px(28).pt(56).pb(40).gap(28)
        .child(v_flex().gap(6)
          .child(div().text_size(24).font_semibold().child(p?.name ?? space?.name ?? "Home"))
          .child(h_flex().gap(10).items_center().text_size(12.5).text_color(t.dim)
            .child(div().min_w(0).truncate().child(p?.path ?? "No project folder yet"))
            .when(Boolean(scm?.branch), (e) => e.child(h_flex().flex_none().h(20).px(7).gap(4).items_center().rounded(UI.radius.sm).bg(alpha(t.muted, 0.1)).text_size(UI.text.sm).font_medium().text_color(t.muted)
              .child(svg("mods/workspace-chrome/git-branch.svg").size(11)).child(div().child(scm.branch))))
            .when(Boolean(scm?.count), (e) => e.child(h_flex().flex_none().h(20).px(7).items_center().rounded(UI.radius.sm).bg(tint(t.blocked, 0.14)).text_size(UI.text.sm).font_medium().text_color(t.blocked).child(`${scm.count} changed`)))))
        .child(this.card("Start", pairs, t, { bare: true }))
        .when(launchers.length > 0, (e) => e.child(this.card("Agents & terminals", [
          h_flex().flex_wrap().gap(8).children(launchers.map((l) => h_flex().id(`h-l-${l.name}`).h(30).px(12).gap(6).items_center().rounded(UI.radius.md).cursor_pointer()
            .border_1().border_color(l.open ? alpha(t.accent, 0.6) : hairline(t)).bg(l.open ? t.selected : alpha(t.muted, 0.035)).hover((s) => s.bg(t.hover))
            .on_click(() => setShared("ide.launch", { name: l.name, at: `${Date.now()}` }))
            .child(div().font_medium().child(l.label)).when(l.open, (x) => x.child(div().text_size(10.5).text_color(t.dim).child("open"))))),
        ], t, { bare: true })))
        .when(mine.length > 0, (e) => e.child(this.card("Running in this space", mine.map((a) =>
          this.row(`h-a-${a.address}`, h_flex().gap(8).items_center().child(dot(a.status)).child(div().font_medium().child(`${a.program?.name ?? "Agent"} · ${a.tab_name}`)), a.status, () => run("agent.focus", { terminal: a.address }), t)), t, { count: mine.length })))
        .when(turns.length > 0, (e) => e.child(this.card("Recent agent changes", turns.map((x) =>
          this.row(`h-t-${x.id}`, `${x.agent} · ${x.tab}: ${x.files.length} file${x.files.length === 1 ? "" : "s"}`, ago(x.at), () => view("view-git"), t)), t)))
        .child(this.card("Recent files", recent.length ? recent.map((r) => {
          const rel = r.rel ?? r.path.split("/").pop(), name = rel.split("/").pop(), dir = rel.slice(0, -name.length).replace(/\/$/, "");
          return this.row(`h-r-${r.path}`, h_flex().gap(8).items_center().min_w(0)
            .child(div().size(7).flex_none().rounded(2).bg(fileTint(name, t)))
            .child(div().flex_none().font_medium().child(name))
            .when(Boolean(dir), (x) => x.child(div().min_w(0).truncate().text_size(UI.text.sm).text_color(t.dim).child(dir))), "", () => openInEditor({ path: r.path, on: r.on, rel: r.rel }), t);
        }) : [div().px(8).py(6).text_size(12).text_color(t.dim).child("Files you open show up here.")], t)));
  }
}
