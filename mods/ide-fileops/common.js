// Shared by every ide-* mod. Each ide-* folder carries an identical copy.
//
// The IDE's one rule: a space has a PROJECT FOLDER that is chosen once and never
// follows `cd`. Explorer, Search, Source Control, Quick Open and new terminals all
// use it. It changes only when the person picks another (Open Folder…, or
// "Set as project root" in the Explorer's context menu).
import { spaces, panes, shared, setShared, exec, run } from "herdr";
import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";

export const ROOTS = "ide.roots";    // { [spaceId]: { path, on } }
export const OPEN = "ide.open";      // { space, kind, path, on, root?, rel?, line?, preview?, focus?, at }
export const ACTIVE = "ide.active";  // { [spaceId]: { kind, path, on, rel, language } | null }
export const TABS = "ide.tabs";      // { [spaceId]: { files: [descriptor], active } }
export const FS = "ide.fs";          // { kind: "moved" | "removed", from?, to?, path?, at }
export const SCM = "ide.scm";        // { [spaceId]: { count, branch, ahead, behind } }
export const CMD = "ide.editor.cmd"; // { command, id: uid, at }: commands for one editor pane
export const FILETABS = "ide.filetabs"; // { uid: { tab, space, kind, path, on, rel, root, ref, preview } }
export const DIRTY = "ide.dirty";      // { uid: true } while an editor has unsaved edits
export const GOTO = "ide.goto";        // { uid, line, column, at }: move an open editor's cursor

export function editorCommand(command, id = null) {
  setShared(CMD, { command, id, at: `${Date.now()}-${Math.random()}` });
}

export const activeSpace = () => spaces().find((s) => s.active) ?? null;

export function project(space = activeSpace()) {
  if (!space) return null;
  const r = shared(ROOTS)?.[space.id];
  if (!r?.path) return null;
  return { path: r.path, on: r.on ?? null, space: space.id, name: r.path.split("/").filter(Boolean).pop() || r.path };
}

export function setRoot(spaceId, path, on = null) {
  setShared(ROOTS, { ...(shared(ROOTS) ?? {}), [spaceId]: { path: path.replace(/\/+$/, "") || "/", on: on ?? null } });
}

// First sight of a space: its repo (else folder), from where its first terminal is.
// Runs once per space; after that the root is fixed.
const pending = new Set();
export async function ensureProject(space = activeSpace()) {
  if (!space || shared(ROOTS)?.[space.id] || pending.has(space.id)) return;
  pending.add(space.id);
  try {
    const ids = new Set(space.tabs.map((t) => t.id));
    const first = panes().find((p) => ids.has(p.tab) && p.cwd);
    const start = first?.cwd || space.folder;
    if (!start) return;
    const on = space.machine ?? null;
    const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: start, on }).catch(() => null);
    if (shared(ROOTS)?.[space.id]) return;
    setRoot(space.id, top?.code === 0 ? top.stdout.trim() : start, on);
  } finally { pending.delete(space.id); }
}

export function openInEditor(what) {
  setShared(OPEN, { space: activeSpace()?.id, kind: "file", ...what, at: `${Date.now()}-${Math.random()}` });
}

export const relTo = (root, path) => (root && path.startsWith(root + "/") ? path.slice(root.length + 1) : path);

export function findNode(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

// Runs an app command through the CLI to learn what it made (tab ids, terminals).
export async function doCommand(exec_, name, args) {
  const r = await exec_("herdr-app", ["do", name, JSON.stringify(args)]);
  if (r.code !== 0) throw new Error((r.stdout || r.stderr || "").trim());
  return JSON.parse(r.stdout || "{}");
}

const LANGS = { js: "JavaScript", mjs: "JavaScript", cjs: "JavaScript", jsx: "JavaScript React", ts: "TypeScript", tsx: "TypeScript React", py: "Python", rs: "Rust", go: "Go", rb: "Ruby", java: "Java", kt: "Kotlin", swift: "Swift", c: "C", h: "C", cpp: "C++", hpp: "C++", cs: "C#", php: "PHP", sh: "Shell", zsh: "Shell", bash: "Shell", json: "JSON", jsonc: "JSON", yml: "YAML", yaml: "YAML", toml: "TOML", md: "Markdown", markdown: "Markdown", html: "HTML", css: "CSS", scss: "SCSS", sql: "SQL", tex: "LaTeX", txt: "Plain Text", xml: "XML", svg: "SVG", lua: "Lua", dart: "Dart", vue: "Vue", svelte: "Svelte" };
export function languageName(name) {
  if (/^dockerfile/i.test(name)) return "Dockerfile";
  if (/^makefile$/i.test(name)) return "Makefile";
  const ext = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
  return LANGS[ext] ?? (ext ? ext.toUpperCase() : "Plain Text");
}

// A small colored mark per file type, for tabs and the tree.
const TINT = { js: "ansi3", mjs: "ansi3", cjs: "ansi3", jsx: "ansi6", ts: "ansi4", tsx: "ansi6", py: "ansi4", rs: "ansi1", go: "ansi6", json: "ansi3", md: "ansi4", tex: "ansi2", pdf: "ansi1", yml: "ansi5", yaml: "ansi5", toml: "ansi5", sh: "ansi2", css: "ansi5", html: "ansi1", png: "ansi5", jpg: "ansi5", svg: "ansi3", sql: "ansi6", lock: "dim" };
export function fileTint(name, t) {
  const ext = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
  return t[TINT[ext]] ?? t.muted;
}

export const REVEAL = "ide.reveal";       // { path, at }: reveal a file in the Explorer
export const AFTER = "ide.files.after";   // file actions -> Explorer
export const FIND_FOCUS = "ide.find.focus";
export const RECENT = "ide.recent";       // { [spaceId]: [{ path, on, rel }] } most recent first
export const CURSOR = "ide.cursor";       // { uid, line, column }
export const TURNS = "ide.turns";         // { [spaceId]: [turn] } what each agent turn changed

// Closes a tab; only skips Herdr's confirmation when the space keeps other tabs, so
// closing a space's last tab still asks first.
export function closeTab(id) {
  const space = spaces().find((s) => s.tabs.some((t) => t.id === id));
  run("tab.close", space && space.tabs.length > 1 ? { id, confirmed: true } : { id });
}

// Runs a shell snippet on the project's machine; $1.. are the args.
export const sh = (script, args = [], opts = {}) => exec("sh", ["-c", script, "ide", ...args], opts);

// Glass themes give `canvas` an alpha; then content areas (editor, Home, active tab)
// use the translucent `surface` so the blurred desktop shows through. Solid themes
// keep their `background`.
export const isGlass = (t) => /^#[0-9a-f]{8}$/i.test(t.canvas ?? "");
export const paper = (t) => (isGlass(t) ? t.surface : t.background);

// How diffs are shown, for every diff tab and Git page: { split: side by side, full: whole file }.
export const DIFFVIEW = "ide.diff.view";
export const diffView = () => ({ split: false, full: false, ...(shared(DIFFVIEW) ?? {}) });
export const setDiffView = (patch) => setShared(DIFFVIEW, { ...diffView(), ...patch, at: Date.now() });
export const FULL = ["-U100000"]; // git diff context for "whole file"

// Diff rows ({ kind: "@" | "+" | "-" | " " | other, a?, b?, text }) as side-by-side pairs:
// context on both sides, a run of removals beside the additions that follow it, other rows
// (hunk headers, "\ No newline") across. Each pair keeps its rows' indices (li, ri).
export function pairRows(rows) {
  const out = [];
  for (let i = 0; i < rows.length;) {
    const r = rows[i];
    if (r.kind === " ") { out.push({ kind: "pair", l: r, r, li: i, ri: i }); i++; continue; }
    if (r.kind !== "-" && r.kind !== "+") { out.push({ kind: "row", row: r, i }); i++; continue; }
    const dels = [], adds = [];
    while (i < rows.length && rows[i].kind === "-") dels.push(i++);
    while (i < rows.length && rows[i].kind === "+") adds.push(i++);
    for (let k = 0; k < Math.max(dels.length, adds.length); k++) {
      const li = dels[k] ?? null, ri = adds[k] ?? null;
      out.push({ kind: "pair", l: li === null ? null : rows[li], r: ri === null ? null : rows[ri], li, ri });
    }
  }
  return out;
}

// ---------- Design system: one scale and one set of parts for every ide-* surface ----------
// Sizes follow the Herdr sidebar (Spaces, Agents): sentence-case headers, rows inset from the
// panel edge with rounded hover and selection, quiet icon buttons that brighten on hover.
export const UI = {
  radius: { sm: 5, md: 7, lg: 10, xl: 14 },
  h: { header: 36, section: 28, row: 26, row2: 40, control: 28, controlSm: 24, input: 30 },
  text: { xs: 10.5, sm: 11.5, md: 12.5, lg: 13.5, title: 15 },
  inset: 6,     // list rows sit this far in from the panel edge
  pad: 12,      // panel padding
  icon: 14,
};

// A color with its alpha scaled by `a` (keeps any alpha the theme color already has).
export function alpha(c, a) {
  if (typeof c !== "string" || c[0] !== "#") return c;
  let h = c.slice(1);
  if (h.length === 3 || h.length === 4) h = h.split("").map((x) => x + x).join("");
  const base = h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1;
  const v = Math.round(Math.max(0, Math.min(1, a * base)) * 255).toString(16).padStart(2, "0");
  return `#${h.slice(0, 6)}${v}`;
}
// A soft wash of a color for badges, chips and selected states.
export const tint = (c, a = 0.14) => alpha(c, a);
// Hairline dividers inside a panel: lighter than the card's outer border.
export const hairline = (t) => alpha(t.border, 0.55);

const stopDown = (_e, cx) => cx.stop_propagation();

// Panel title bar: sentence-case title, optional count, actions on the right.
export function panelHeader(t, title, { count = null, actions = [], id = "panel-head" } = {}) {
  return h_flex().id(id).h(UI.h.header).flex_none().pl(14).pr(8).gap(2).items_center()
    .child(div().text_size(12).font_semibold().text_color(t.muted).child(title))
    .when(count !== null && count !== undefined, (e) => e.child(countBadge(t, count).ml(4)))
    .child(div().flex_1())
    .children(actions.filter(Boolean));
}

// A collapsible group inside a panel ("Changes 3 ›").
export function sectionHeader(t, id, title, open, { count = null, actions = [] } = {}) {
  return h_flex().id(id).h(UI.h.section).flex_none().mx(UI.inset).mt(4).pl(6).pr(4).gap(6).items_center().rounded(UI.radius.md)
    .cursor_pointer().hover((s) => s.bg(t.hover))
    .child(svg(`mods/files/chevron-${open ? "down" : "right"}.svg`).size(10).flex_none().text_color(t.dim))
    .child(div().text_size(UI.text.sm).font_semibold().text_color(t.muted).child(title))
    .when(count !== null && count !== undefined, (e) => e.child(countBadge(t, count)))
    .child(div().flex_1())
    .children(actions.filter(Boolean));
}

// A list row, inset and rounded. Callers add children, height (default one line) and handlers.
export function listRow(t, id, { selected = false, h = UI.h.row, indent = 0 } = {}) {
  return h_flex().id(id).h(h).flex_none().mx(UI.inset).pl(8 + indent).pr(6).gap(6).items_center().rounded(UI.radius.md)
    .cursor_pointer().when(selected, (e) => e.bg(t.selected)).hover((s) => s.bg(selected ? t.selected : t.hover));
}

// Square icon-only button. `on` keeps it lit (a toggle that is down).
export function iconButton(t, id, icon, tip, { on = false, size = 24, iconSize = UI.icon, color = null } = {}) {
  return h_flex().id(id).size(size).flex_none().items_center().justify_center().rounded(UI.radius.sm + 1).cursor_pointer()
    .text_color(on ? t.accent : color ?? t.dim).when(on, (e) => e.bg(tint(t.accent, 0.14)))
    .hover((s) => s.bg(on ? tint(t.accent, 0.2) : t.hover).text_color(on ? t.accent : t.foreground))
    .when(Boolean(tip), (e) => e.tooltip(tip)).on_mouse_down("left", stopDown)
    .child(svg(icon).size(iconSize));
}

// Text button. variant: "primary" (accent), "solid" (theme's go color), "secondary" (outlined),
// "ghost" (no fill until hover), "danger".
export function button(t, id, label, { variant = "secondary", icon = null, disabled = false, h = UI.h.control, grow = false } = {}) {
  const fill = { primary: [t.accent, t.accent_foreground, t.accent], solid: [t.solid, t.solid_foreground, t.solid], danger: [t.ansi1, "#ffffff", t.ansi1],
    secondary: [t.raised, t.foreground, t.border], ghost: [null, t.muted, null] }[variant] ?? [t.raised, t.foreground, t.border];
  return h_flex().id(id).h(h).px(12).gap(6).flex_none().items_center().justify_center().rounded(UI.radius.md)
    .text_size(12).font_medium().text_color(fill[1])
    .when(Boolean(fill[0]), (e) => e.bg(fill[0])).when(Boolean(fill[2]), (e) => e.border_1().border_color(fill[2]))
    .when(variant === "secondary" || variant === "primary" || variant === "solid", (e) => e.shadow_xs())
    .when(grow, (e) => e.flex_1())
    .when(disabled, (e) => e.opacity(0.5))
    .when(!disabled, (e) => e.cursor_pointer().hover((s) => (variant === "ghost" || variant === "secondary" ? s.bg(t.hover).text_color(t.foreground) : s.opacity(0.9))))
    .when(Boolean(icon), (e) => e.child(svg(icon).size(13).flex_none()))
    .child(div().truncate().child(label));
}

// Small rounded count ("12").
export function countBadge(t, n, color = null) {
  return div().h(16).min_w(16).px(5).flex().items_center().justify_center().rounded_full()
    .bg(color ? tint(color, 0.16) : alpha(t.muted, 0.12)).text_size(10).font_semibold().text_color(color ?? t.muted).child(String(n));
}

// A label chip ("main", "origin/dev", "modified").
export function chip(t, text, color = null) {
  const c = color ?? t.accent;
  return div().h(18).px(6).flex().items_center().flex_none().rounded(UI.radius.sm).bg(tint(c, 0.12)).text_size(10.5).font_medium().text_color(c).truncate().child(text);
}

// A keyboard shortcut ("⌘P").
export function kbd(t, text) {
  return div().h(18).px(5).flex().items_center().flex_none().rounded(4).border_1().border_color(hairline(t)).bg(alpha(t.muted, 0.06))
    .text_size(10.5).text_color(t.dim).child(text);
}

// Text field frame (the Input goes inside). Optional leading icon.
export function field(t, id, { focused = false, icon = null, h = UI.h.input } = {}) {
  return h_flex().id(id).h(h).px(10).gap(7).items_center().rounded(UI.radius.md).bg(t.background)
    .border_1().border_color(focused ? t.accent : t.input).cursor_text()
    .when(Boolean(icon), (e) => e.child(svg(icon).size(13).flex_none().text_color(t.dim)));
}

// A centered empty state: icon, one line, optional hint.
export function emptyState(t, { icon = null, title, hint = null } = {}) {
  return v_flex_center(t).py(28).px(20).gap(8)
    .when(Boolean(icon), (e) => e.child(h_flex().size(36).items_center().justify_center().rounded(UI.radius.lg).bg(alpha(t.muted, 0.08)).child(svg(icon).size(18).text_color(t.dim))))
    .child(div().text_size(12.5).font_medium().text_color(t.muted).child(title))
    .when(Boolean(hint), (e) => e.child(div().text_size(11.5).text_color(t.dim).text_center().child(hint)));
}
const v_flex_center = () => div().flex().flex_col().items_center().justify_center();
