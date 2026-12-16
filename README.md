# herdr-ide

A Zed-style IDE layout for [Herdr](https://herdr.dev): one tab strip for terminals, agents **and** files; a file tree that never follows `cd`; and git first, with a branch diff, history and worktree switching that stays in your space.

![IDE](preview.png)

## Features

- **One tab strip.** Files open as Herdr tabs beside your terminal and agent tabs. Split a file next to Claude, and use ⌘W / ctrl-tab / ⌘1–9 the same way everywhere.
- **Fixed project folder per space.** The Explorer, Search, Git and Go to file stay put when you `cd`.
- **Editor pane:**
  - Save with conflict detection, drafts that survive restarts, and live reload while an agent edits.
  - Markdown preview, CSV as a table, images.
  - PDFs as pages, re-rendered on change (nice for LaTeX), and Quick Look for Office files.
- **Git panel:**
  - Stage, unstage, discard, commit and amend.
  - Fetch, pull and push. A bar under the branch shows ↓ Pull / ↑ Push / ⇅ Sync / Publish when the branch is behind, ahead or unpublished. The ⋯ button (also the status bar's ⇅ and the command palette) offers Sync (pull --rebase, then push), Pull fast-forward / rebase / merge, Push, Force push with lease (asks twice) and Fetch.
  - Every diff opens as a tab; the panel never computes comparisons on its own.
- **Diff views:** every diff tab and Git page has Inline / Side by side and Changes / Full file switches (one setting for all of them, also in the command palette). Side by side keeps both sides on screen and clips lines past the visible width; Full file shows the whole file, and hunk buttons give way to file-level staging there.
- **Git pages in editor tabs:**
  - **Compare:** your working tree (uncommitted and untracked included) or any branch against a base branch. Pick both sides in the tab, swap them, and see every file's diff on one page. The changed-files list comes first (name and folder); click a file, or step with the ▲/▼ file buttons, to bring its diff to the top. The commits follow the file list.
  - **Commit:** click a commit anywhere to open its message, author, parents and full diff.
  - **History:** the whole log, filterable, or one file's history (right-click a file → File history).
  - **Hunk staging:** stage, unstage or discard single hunks, with an Unstaged/Staged switch on each file's diff.
  - Revert single hunks in branch and agent-turn diffs.
- **Branch picker** to switch, create, or open a comparison with a branch.
- **Worktree picker** to switch, create or remove worktrees. It re-roots the IDE, not your space.
- **Space switcher:** the project button in the title bar opens a searchable list of spaces; the sidebar stays on whatever view you had open.
- **Agent-turn review.** When an agent finishes working, the Git panel lists the files that turn changed. You can open each change as a diff, or revert one file or the whole turn.
- **Home tab in every space.** Closing every other tab never closes the space, and a new space (⌘N) starts with nothing running.
- **Search and navigation:**
  - Search in files (ripgrep).
  - Go to file (⌘P) with recent files, plus `name:42` / `:42` for lines.
  - An IDE command palette (⌘⇧P).
  - ⌘-click on `path:line` in any terminal.
  - Ln/Col in the status bar.
- **Merge conflicts:** a bar with Accept current / incoming / both, then Save & mark resolved.
- **Blame:** the status bar shows who last changed the cursor's line, and when.
- **Project-wide replace** from the Search view. It skips files with unsaved edits and refuses files that changed meanwhile.
- **Explorer:** a virtualized tree (fast in big repos) with keyboard navigation (↑↓ ←→, Enter, Space, F2, ⌘⌫). Click a breadcrumb to reveal that folder.
- **Review comments for agents:** click any line in a diff to comment on it, then "Send to <agent>". All comments are pasted into that agent's prompt for you to send.
- **Problems** (⌘⇧M): runs the project's TypeScript / ESLint / Ruff / go vet / cargo check and lists the results by file; click one to jump there. It re-runs when you save.
- **Go to symbol** (⌘⇧O): an outline of the file, via universal-ctags when installed, else built-in patterns for JS/TS, Python, Go, Rust, Java/Kotlin/Swift/C#, Ruby, PHP, shell, Markdown and LaTeX.
- **Remote files are editable:** saves go through `hc file write --on <machine>`, with the same changed-on-disk check.
- **Find and replace in a file:**
  - ⌘F to find, ⌥⌘F to replace.
  - Match case, whole word and regex.
  - Replace all is a single undo step.

## Install

Requires Herdr (macOS is the tested platform). Optional tools: `rg`, and `pdftoppm` from poppler (`brew install ripgrep poppler`).

```sh
git clone https://github.com/shanto462/herdr-ide /tmp/herdr-ide
H=~/.config/herdr-app
# Move each mod in whole: a folder that appears without its mod.json gets auto-docked.
mkdir -p "$H/mods-incoming"
for m in /tmp/herdr-ide/mods/ide-*; do
  cp -R "$m" "$H/mods-incoming/" && mv "$H/mods-incoming/$(basename "$m")" "$H/mods/"
done
rmdir "$H/mods-incoming"
cp /tmp/herdr-ide/layouts/ide.json /tmp/herdr-ide/layouts/ide.svg "$H/layouts/"
cp /tmp/herdr-ide/themes/*.json "$H/themes/"
for m in "$H"/mods/ide-*; do herdr-app check "$m"; done
herdr-app do layout.switch '{"name":"ide"}'
```

Then add the `layout:ide` section from [`keys.json`](keys.json) to your `~/.config/herdr-app/keys.json` (⌘P, ⌘S, ⌘⇧E/G/F). `ctrl-shift-l` cycles layouts, so your current one is one key away.

**Your launchers:** edit `mods/ide-tabs/config.js` to add buttons that start your agents (e.g. `claude`, `codex`) as named tabs. Keep that file when you update.

## One look everywhere

Every panel, popup and page is built from the same parts, defined at the end of each mod's `common.js`: one scale of sizes and text, sentence-case headers, rows inset from the panel edge with rounded hover and selection, quiet icon buttons, real primary and secondary buttons, count badges, chips, key hints and empty states. Popups share a search row, rounded rows and a key-hint footer; the editor's diff options are segmented controls. Colours come only from the theme, so the parts follow light, dark and glass themes alike. On macOS the window buttons sit on a soft pill so they stay visible when the window loses focus, and the title bar fades back like a native one.

## File icons

Every place a file shows up (Explorer, tabs, Git, Compare, Search, Problems, Quick Open, Home) uses one icon theme, defined at the end of `common.js`. Languages and tools use the brand marks Herdr already ships in its `icons/` folder (Simple Icons, CC0). Other file kinds, and folders, use outline glyphs drawn for this repo in `mods/ide-explorer/filetypes/`. Common folders get a colour by role: source, tests, docs, scripts, assets and config. Build output and dependency folders are greyed. Each colour is checked against the current theme's panel and nudged toward the text colour until it holds 3:1, so icons read on light, dark and glass themes. The Explorer also draws indent guides, darker above the open file.

## Liquid glass

The layout blurs the desktop behind the window (`window_blur`) and floats the sidebar and editor as rounded glass panels. The look comes from two translucent themes, `liquid-glass-light` and `liquid-glass-dark`, which follow the system appearance. Any other theme picked in Settings > Look still works; solid themes simply turn the panels opaque. Terminals are 90% opaque (`terminal_opacity` in `layouts/ide.json`; `1` makes them solid): more glass than that lets the wallpaper decide how readable the text is.

## Readable light themes

Every text colour in `liquid-glass-light` and `clear-light` meets WCAG 2.2 AA against the panels it sits on: body text at least 7:1, ANSI colours (all but the two "white" slots), dim text, status and accent colours at least 4.5:1, idle marks 3:1. Glass is measured over a mid-dark wallpaper, the worst case. `clear-light` is a solid white theme after GitHub Primer's light high-contrast palette. For text programs draw in their own fixed colours (faint greys), set `"minimum_contrast": 3` in `~/.config/herdr-app/settings.json`: text below 3:1 is drawn near-black. Claude Code: pick the ANSI light theme in `/theme` so it uses the terminal's palette.

## Readable dark glass

`liquid-glass-dark` keeps its panels 88% opaque and its popups 97%, so text holds up over a bright wallpaper too: body text at least 7:1, muted 6:1, dim, accent and ANSI text colours 4.5:1, measured over a mid-light blurred wallpaper (the worst case for dark glass). On glass themes the title bar and status bar capsules use the popup fill, so the desktop can't wash them out.

## Notes

- Mods can't import each other, so every mod carries the same `common.js`.
- The layout uses Herdr's shipped `spaces`, `agents` and `pane` mods.
- [`RECIPE.md`](RECIPE.md) is the full brief, detailed enough to rebuild it from scratch.

## License

MIT
