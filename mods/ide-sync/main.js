// Pull, push and fetch options for the project's branch, as a popup (Git panel ⋯, the
// status bar's ⇅, the palette). Each item asks ide-git to run it ("ide-git.<command>"),
// so the panel's busy state, refresh and error line apply as for its own buttons.
import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, theme, shared, run } from "herdr";
import { SCM, activeSpace, UI, hairline, tint } from "./common.js";

export default class Sync extends View {
  init(_props, cx) { this.handle = cx.focus_handle(); this.handle.focus(); this.at = 0; this.confirm = null; }
  dismiss() { closeOverlay(props()?.overlay); }

  items(s) {
    const up = s?.upstream, behind = s?.behind ?? 0, ahead = s?.ahead ?? 0;
    return [
      up && ["sync", "Sync", `pull --rebase, then push${ahead || behind ? ` · ↓${behind} ↑${ahead}` : ""}`],
      "-",
      up && ["pull", "Pull", "fast-forward only: never makes a merge commit"],
      up && ["pull-rebase", "Pull (rebase)", "replay your commits on top of the remote's"],
      up && ["pull-merge", "Pull (merge)", "merge the remote into your branch"],
      "-",
      ["push", up ? "Push" : "Publish branch", up ? `to ${up}` : "push to origin and track it"],
      up && ["push-force", "Force push (with lease)", "overwrite the remote branch, unless someone pushed since your last fetch", true],
      "-",
      ["fetch", "Fetch all remotes", "update remote branches; changes nothing local"],
    ].filter(Boolean).filter((x, i, all) => x !== "-" || (i > 0 && all[i - 1] !== "-" && i < all.length - 1));
  }

  choose(item, cx) {
    const [cmd, , , danger] = item;
    if (danger && this.confirm !== cmd) { this.confirm = cmd; cx.notify(); return; }
    run(`ide-git.${cmd}`);
    this.dismiss();
  }

  render() {
    const t = theme(), space = activeSpace(), s = space ? shared(SCM)?.[space.id] : null;
    if (!s) return v_flex().w_full().p(14).bg(t.popover).text_color(t.dim).text_size(12.5).child("Not a git repository");
    const items = this.items(s), actionable = items.map((x, i) => (x === "-" ? -1 : i)).filter((i) => i >= 0);
    if (!actionable.includes(this.at)) this.at = actionable[0];
    return v_flex().id("ide-sync").track_focus(this.handle).w_full().py(6).rounded(12).border_1().border_color(t.border).bg(t.popover).text_color(t.foreground).text_size(12.8)
      .on_key_down((e, cx) => {
        const k = actionable.indexOf(this.at);
        if (e.key === "escape") this.dismiss();
        else if (e.key === "down") this.at = actionable[(k + 1) % actionable.length];
        else if (e.key === "up") this.at = actionable[(k - 1 + actionable.length) % actionable.length];
        else if (e.key === "enter") { this.choose(items[this.at], cx); return cx.stop_propagation(); }
        else return;
        cx.stop_propagation(); cx.notify();
      })
      .child(h_flex().px(14).pt(4).pb(8).gap(6).items_center().text_size(11.5).font_medium().text_color(t.muted)
        .child(div().flex_1().min_w(0).truncate().child(s.upstream ? `${s.branch} ⇄ ${s.upstream}` : `${s.branch} · not published`))
        .when(Boolean(s.behind), (e) => e.child(div().child(`↓${s.behind}`)))
        .when(Boolean(s.ahead), (e) => e.child(div().child(`↑${s.ahead}`))))
      .children(items.map((item, i) => item === "-"
        ? div().h(1).mx(UI.inset + 4).my(4).flex_none().bg(hairline(t))
        : v_flex().id(`sy-${item[0]}`).mx(UI.inset).px(10).py(5).flex_none().rounded(UI.radius.md).cursor_pointer()
          .when(i === this.at, (e) => e.bg(item[3] && this.confirm === item[0] ? tint(t.ansi1, 0.22) : t.selected)).when(Boolean(item[3]) && this.confirm === item[0] && i !== this.at, (e) => e.bg(tint(t.ansi1, 0.14))).hover((x) => x.bg(t.hover))
          .on_hover((h, cx) => { if (h && this.at !== i) { this.at = i; cx.notify(); } })
          .on_click((_e, cx) => this.choose(item, cx))
          .child(div().font_medium().text_color(item[3] ? t.ansi1 : t.foreground).child(this.confirm === item[0] ? `${item[1]}: click again to confirm` : item[1]))
          .child(div().text_size(11).text_color(t.dim).truncate().child(item[2]))))
      .child(h_flex().h(26).flex_none().mt(4).px(14).gap(4).items_center().border_t_1().border_color(hairline(t)).text_size(UI.text.xs).text_color(t.dim).pt(4).child("↑↓ navigate · ⏎ select · esc close"));
  }
}
