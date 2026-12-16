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

// ---------- File icon theme ----------
// Brand marks come from Herdr's own icons/ (Simple Icons, CC0); the rest are glyphs in
// ide-explorer/filetypes. Each type has a hue; readableTint() nudges it toward the text
// colour until it holds 3:1 against the panel, so every theme (light, dark, glass) works.
const B = (n) => `icons/${n}.svg`, G = (n) => `mods/ide-explorer/filetypes/${n}.svg`;
const EXT = {
  ts: [B("tsc"), "#3178c6"], mts: [B("tsc"), "#3178c6"], cts: [B("tsc"), "#3178c6"], "d.ts": [B("tsc"), "#3178c6"],
  tsx: [G("react"), "#1a9fd6"], jsx: [G("react"), "#1a9fd6"],
  js: [G("code"), "#e0b400"], mjs: [G("code"), "#e0b400"], cjs: [G("code"), "#e0b400"],
  py: [B("python"), "#3776ab"], pyi: [B("python"), "#3776ab"], ipynb: [B("jupyter"), "#f37626"],
  go: [B("go"), "#00add8"], rs: [B("cargo"), "#ce422b"], cs: [B("dotnet"), "#7a5af0"], csproj: [B("dotnet"), "#7a5af0"], sln: [B("dotnet"), "#7a5af0"], razor: [B("dotnet"), "#7a5af0"],
  java: [B("java"), "#e76f00"], kt: [B("kotlin"), "#7f52ff"], kts: [B("kotlin"), "#7f52ff"], swift: [B("swift"), "#f05138"], rb: [B("ruby"), "#cc342d"],
  php: [B("php"), "#777bb4"], dart: [B("dart"), "#0175c2"], lua: [B("lua"), "#5865d6"], scala: [B("scala"), "#dc322f"], r: [B("r"), "#276dc3"],
  jl: [B("julia"), "#9558b2"], ml: [B("ocaml"), "#ee6a1a"], zig: [B("zig"), "#f7a41d"], nix: [B("nix"), "#5277c3"], pl: [B("perl"), "#39457e"],
  ex: [G("code"), "#8e5bb5"], exs: [G("code"), "#8e5bb5"], c: [G("code"), "#5c8dbc"], h: [G("code"), "#a074c4"], cpp: [G("code"), "#00599c"], hpp: [G("code"), "#a074c4"], m: [G("code"), "#5c8dbc"],
  sh: [G("terminal"), "#4eaa25"], bash: [G("terminal"), "#4eaa25"], zsh: [G("terminal"), "#4eaa25"], fish: [G("terminal"), "#4eaa25"], ps1: [G("terminal"), "#2671be"], psm1: [G("terminal"), "#2671be"], bat: [G("terminal"), "#c1f12e"], cmd: [G("terminal"), "#c1f12e"],
  json: [G("braces"), "#d7a400"], jsonc: [G("braces"), "#d7a400"], json5: [G("braces"), "#d7a400"], jsonl: [G("braces"), "#d7a400"],
  yml: [G("config"), "#cb171e"], yaml: [G("config"), "#cb171e"], toml: [G("config"), "#9c4221"], ini: [G("config"), "#6d8086"], cfg: [G("config"), "#6d8086"], conf: [G("config"), "#6d8086"], properties: [G("config"), "#6d8086"], editorconfig: [G("gear"), "#6d8086"],
  md: [G("markdown"), "#519aba"], mdx: [G("markdown"), "#519aba"], rst: [G("text"), "#519aba"], txt: [G("text"), null], log: [G("log"), null],
  html: [G("markup"), "#e34c26"], htm: [G("markup"), "#e34c26"], xml: [G("markup"), "#e37933"], vue: [G("markup"), "#41b883"], svelte: [G("markup"), "#ff3e00"], astro: [B("astro"), "#ff5d01"],
  css: [G("hash"), "#663399"], scss: [G("hash"), "#cd6799"], sass: [G("hash"), "#cd6799"], less: [G("hash"), "#1d365d"],
  sql: [G("database"), "#e38c00"], db: [G("database"), "#e38c00"], sqlite: [G("database"), "#e38c00"], prisma: [B("prisma"), "#5a67d8"], graphql: [G("braces"), "#e10098"], gql: [G("braces"), "#e10098"],
  csv: [G("table"), "#217346"], tsv: [G("table"), "#217346"], xlsx: [G("table"), "#217346"], xls: [G("table"), "#217346"],
  png: [G("image"), "#a074c4"], jpg: [G("image"), "#a074c4"], jpeg: [G("image"), "#a074c4"], gif: [G("image"), "#a074c4"], webp: [G("image"), "#a074c4"], ico: [G("image"), "#a074c4"], bmp: [G("image"), "#a074c4"], svg: [G("vector"), "#f0a020"],
  pdf: [G("pdf"), "#e5252a"], docx: [G("text"), "#2b579a"], doc: [G("text"), "#2b579a"], pptx: [G("text"), "#d24726"],
  zip: [G("archive"), "#a0763a"], tar: [G("archive"), "#a0763a"], gz: [G("archive"), "#a0763a"], tgz: [G("archive"), "#a0763a"], "7z": [G("archive"), "#a0763a"], rar: [G("archive"), "#a0763a"],
  ttf: [G("font"), "#cc6666"], otf: [G("font"), "#cc6666"], woff: [G("font"), "#cc6666"], woff2: [G("font"), "#cc6666"],
  mp4: [G("video"), "#fd971f"], mov: [G("video"), "#fd971f"], webm: [G("video"), "#fd971f"], mp3: [G("audio"), "#ef5350"], wav: [G("audio"), "#ef5350"], ogg: [G("audio"), "#ef5350"],
  lock: [G("lock"), null], lockb: [G("lock"), null], pem: [G("key"), "#e5b33a"], key: [G("key"), "#e5b33a"], crt: [G("key"), "#e5b33a"],
  tf: [B("terraform"), "#7b42bc"], tfvars: [B("terraform"), "#7b42bc"], gradle: [B("gradle"), "#02303a"], exe: [G("binary"), null], dll: [G("binary"), null], so: [G("binary"), null], wasm: [G("binary"), "#654ff0"],
};
const NAMES = {
  "package.json": [B("npm"), "#cb3837"], "package-lock.json": [B("npm"), "#cb3837"], ".npmrc": [B("npm"), "#cb3837"],
  "yarn.lock": [B("yarn"), "#2c8ebb"], "pnpm-lock.yaml": [B("pnpm"), "#f69220"], "pnpm-workspace.yaml": [B("pnpm"), "#f69220"], "bun.lockb": [B("bun"), "#c9a27e"], "bun.lock": [B("bun"), "#c9a27e"], "bunfig.toml": [B("bun"), "#c9a27e"],
  "deno.json": [B("deno"), null], "cargo.toml": [B("cargo"), "#ce422b"], "cargo.lock": [B("cargo"), "#ce422b"], "go.mod": [B("go"), "#00add8"], "go.sum": [B("go"), "#00add8"],
  "pyproject.toml": [B("python"), "#3776ab"], "requirements.txt": [B("python"), "#3776ab"], "setup.py": [B("python"), "#3776ab"], "pytest.ini": [B("pytest"), "#0a9edc"], "conftest.py": [B("pytest"), "#0a9edc"],
  "uv.lock": [B("uv"), "#de5fe9"], "poetry.lock": [B("poetry"), "#60a5fa"], "ruff.toml": [B("ruff"), "#d7ff64"], "gemfile": [B("ruby"), "#cc342d"], "gemfile.lock": [B("ruby"), "#cc342d"],
  "makefile": [B("make"), "#6d8086"], "cmakelists.txt": [B("cmake"), "#064f8c"], "nginx.conf": [B("nginx"), "#009639"], "chart.yaml": [B("helm"), "#0f1689"],
  ".gitignore": [B("git"), "#f05032"], ".gitattributes": [B("git"), "#f05032"], ".gitmodules": [B("git"), "#f05032"], ".gitkeep": [B("git"), "#f05032"],
  ".dockerignore": [B("docker"), "#2496ed"], ".prettierrc": [B("prettier"), "#c596c7"], ".prettierignore": [B("prettier"), "#c596c7"], "biome.json": [B("biome"), "#60a5fa"],
  ".editorconfig": [G("gear"), "#6d8086"], ".claudeignore": [B("claude"), "#d97757"], "claude.md": [B("claude"), "#d97757"], "agents.md": [G("info"), "#d97757"],
  "vercel.json": [B("vercel"), null], "netlify.toml": [B("netlify"), "#00ad9f"], "wrangler.toml": [B("wrangler"), "#f38020"], "turbo.json": [B("turbo"), "#ef4444"],
};
const PATTERNS = [
  [/^dockerfile|\.dockerfile$|^containerfile/i, [B("docker"), "#2496ed"]], [/^(docker-)?compose.*\.ya?ml$/i, [B("docker"), "#2496ed"]],
  [/^tsconfig.*\.json$|^jsconfig.*\.json$/i, [B("tsc"), "#3178c6"]], [/^vite\.config\./i, [B("vite"), "#646cff"]], [/^vitest\.config\./i, [B("vitest"), "#6e9f18"]],
  [/^jest\.config\./i, [B("jest"), "#c21325"]], [/^(\.eslintrc|eslint\.config\.)/i, [B("eslint"), "#4b32c3"]], [/^(\.prettierrc|prettier\.config\.)/i, [B("prettier"), "#c596c7"]],
  [/^webpack\.config\./i, [B("webpack"), "#1c78c0"]], [/^next\.config\./i, [B("next"), null]], [/^nuxt\.config\./i, [B("nuxt"), "#00dc82"]], [/^tauri\.conf/i, [B("tauri"), "#ffc131"]],
  [/^\.env(\.|$)|\.env$/i, [G("key"), "#e5b33a"]], [/^readme(\.|$)/i, [G("info"), "#519aba"]], [/^(license|licence|copying)(\.|$)/i, [G("license"), "#d4a017"]],
  [/^changelog(\.|$)|^history\.md$/i, [G("log"), "#519aba"]], [/(\.|_)(test|spec)\.[cm]?[jt]sx?$|^test_.*\.py$|_test\.(py|go)$/i, [G("test"), "#22a06b"]],
  [/\.(test|spec)\.cs$|tests?\.cs$/i, [G("test"), "#22a06b"]],
];
const FOLDERS = {
  src: "#4f8ef7", app: "#4f8ef7", lib: "#4f8ef7", core: "#4f8ef7", pkg: "#4f8ef7", internal: "#4f8ef7",
  test: "#22a06b", tests: "#22a06b", __tests__: "#22a06b", spec: "#22a06b", e2e: "#22a06b", fixtures: "#22a06b",
  docs: "#8e7cc3", doc: "#8e7cc3", documentation: "#8e7cc3", plans: "#8e7cc3",
  scripts: "#d7a21c", bin: "#d7a21c", tools: "#d7a21c", cli: "#d7a21c",
  assets: "#d45d8a", public: "#d45d8a", static: "#d45d8a", images: "#d45d8a", img: "#d45d8a", icons: "#d45d8a", media: "#d45d8a",
  config: "#e07b39", configs: "#e07b39", deploy: "#e07b39", infra: "#e07b39", ".devcontainer": "#e07b39", k8s: "#e07b39", helm: "#e07b39",
  components: "#1a9fd6", ui: "#1a9fd6", pages: "#1a9fd6", views: "#1a9fd6", routes: "#1a9fd6", api: "#1a9fd6", controllers: "#1a9fd6", services: "#1a9fd6", models: "#1a9fd6",
};
const QUIET = new Set(["node_modules", ".venv", "venv", "__pycache__", "dist", "build", "out", "target", "bin/debug", "obj", ".cache", ".next", ".turbo", ".pytest_cache", ".ruff_cache", ".mypy_cache", "coverage"]);

function hexRgb(c) { const h = c.replace("#", ""); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255); }
function lumOf(rgb) { const f = (x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4); const [r, g, b] = rgb.map(f); return 0.2126 * r + 0.7152 * g + 0.0722 * b; }
const contrastOf = (a, b) => { const [x, y] = [lumOf(a), lumOf(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const tintCache = new Map();
// A hue made readable on this theme's panels (3:1, the WCAG bar for icons), mixed toward the text colour.
export function readableTint(hex, t, min = 3) {
  const panel = (t.chrome && t.chrome.length === 7 ? t.chrome : t.background) ?? "#ffffff";
  const key = `${hex}|${panel}|${t.foreground}|${min}`;
  if (tintCache.has(key)) return tintCache.get(key);
  const bg = hexRgb(panel), fg = hexRgb(t.foreground ?? "#000000"); let c = hexRgb(hex);
  for (let i = 0; i < 12 && contrastOf(c, bg) < min; i++) c = c.map((v, k) => v + (fg[k] - v) * 0.18);
  const out = "#" + c.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, "0")).join("");
  tintCache.set(key, out);
  return out;
}

// [icon path, colour] for a file or folder name.
export function iconFor(name, { dir = false, open = false } = {}) {
  const lower = name.toLowerCase();
  if (dir) {
    if (QUIET.has(lower)) return [G(open ? "folder-open" : "folder"), null, true];
    if (lower === ".git" || lower === ".github") return [B("git"), "#f05032"];
    if (lower === ".claude") return [B("claude"), "#d97757"];
    return [G(open ? "folder-open" : "folder"), FOLDERS[lower] ?? "#7d8fa6"];
  }
  if (NAMES[lower]) return NAMES[lower];
  for (const [re, v] of PATTERNS) if (re.test(name)) return v;
  const parts = lower.split(".");
  if (parts.length > 2 && EXT[parts.slice(-2).join(".")]) return EXT[parts.slice(-2).join(".")];
  return EXT[parts.length > 1 ? parts.pop() : ""] ?? [G("file"), null];
}

// The icon element for a file or folder, tinted for the current theme.
export function fileIcon(name, t, { dir = false, open = false, muted = false, size = 15 } = {}) {
  const [path, hue, quiet] = iconFor(name, { dir, open });
  const color = muted || quiet ? t.dim : hue ? readableTint(hue, t) : t.muted;
  // A fixed box keeps names aligned: brand marks fill their square, so they draw a little smaller.
  return h_flex().size(size).flex_none().items_center().justify_center()
    .child(svg(path).size(path.startsWith("icons/") ? size - 2 : size).text_color(color));
}
