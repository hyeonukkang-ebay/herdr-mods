# vdi-fs (herdr mod)

Read-only source tree, file viewer and git diff viewer for a Windows VDI that runs the
`mcp-filesystem-server` (vdi-fs MCP). No LLM calls: it only runs `curl` against your server.
Source never touches the disk of this machine; every view is rendered from memory.

## Install
Run `./install.sh install vdi-fs` from the repository root (see its README). By hand:
1. Copy this folder to `~/.config/herdr-app/mods/vdi-fs/`.
2. Create `~/.config/herdr-app/vdi-fs.json` from `vdi-fs.example.json`: `url` = the vdi-fs MCP endpoint, `roots` = vdi-fs paths, one tab each (the VDI sandbox top-level folders; names need not match any local folder), `pollSeconds` (default 5, min 3) = change polling.
3. Token, never in a file of this repository: either `"tokenCommand"` in `vdi-fs.json` (a shell command that prints it, for example a macOS Keychain lookup), or `export VDI_FS_TOKEN=…` where the Herdr app can see it (`~/.zshenv`, mode 600; restart Herdr after changing it). `VDI_FS_URL` in the environment wins over `url`.
4. Check: `herdr-app check ~/.config/herdr-app/mods/vdi-fs`.

The token is handed to `curl` through a shell (header file via process substitution), so it never appears in a process list. If a setting is missing or wrong, the tree explains what to fix; the refresh icon re-reads the settings.

## Open
- Add `"cmd-shift-h": "mod.open:vdi-fs"` to `keys.json` (any free key). It toggles a floating window.
- `⇥` in the header pins it as a right-hand pane; `✕` closes it. Or: `herdr-app do pane.split --direction right --mod vdi-fs`.

## Use
- Tabs = `roots`. The last tab, view and expanded folders are remembered (shared state, survives restarts).
- Five views under the tabs: **Files** (tree) · **Recent** · **Changes** · **Commits** · **Search**. Switching tabs, opening a folder or pressing refresh re-reads the server; `git status` is also polled every `pollSeconds` while the window is active.
- **Files**: folders with changes open by themselves; changed files are yellow (green added, red deleted); a dot marks tabs with changes. Keys: ↑ ↓ move, → / ← open / close a folder, Enter opens a file or toggles a folder. The bar under the tabs copies the selected folder path on click. The footer shows the branch and the number of changed files.
- **Files filter**: the box above the tree lists matching files of the whole tab (not only open folders). Every word must appear in the path; Enter opens the first, `Clear` returns to the tree. Roots in `indexRoots` are indexed once (refresh icon re-reads) and filtered on every key; other roots ask the server 300 ms after the last key.
- **Dot-folders** (e.g. `.github`): the server skips them when a search starts in the parent, so name and content searches also run in the scope's direct dot-folders (not `.git`, `.vs`).
- **Recent**: files pinned with ☆ in the file popup (★ = pinned), then the last 30 files opened in this tab. Click a row to open it (◀ ▶ walk this list); ✕ unpins or removes. Paths only, kept per tab in shared state.
- **Changes**: flat list of changed files for the working tree (**Working tree**), or for the branch against `baseRef` (**PR · vs origin/master**, default `origin/master`, three-dot = what a PR would show). Use the PR scope as a self-review before opening a PR. Each row has a check box: opening a file marks it reviewed, click the box to toggle, `Clear ✓` resets the list (kept per tab, scope and branch; paths only). **Copy list** puts the files (`A`/`M`/`D` + path) on the clipboard as Markdown for a PR description.
- **Commits**: the 50 most recent commits; click one to list its changed files (only files under the tab root). This is a commit view, not per-file history (the server's `git_log` cannot filter by file).
- **Search**: file names (case-insensitive "contains") or file contents (regex and case options, optional file filter such as `*.cs`; `grepExclude` skips build output). Click a content hit to open the file at that line. Content search runs on the server and can take a while on a big repository; Cancel stops it.
- **File popup**: Split or Unified diff (red removed, green added, stronger color on the changed words), or File. The diff is computed here from `git_show`/`read_file`, so it is not cut at the server's 8 KB `git_diff` limit. Folded unchanged stretches (`⋯ N unchanged lines`) open 20 lines at a time when clicked; **Expand all** / **Collapse** shows the whole file around the changes. In Split, each column scrolls sideways on its own (trackpad / Shift+wheel over that column, or click / drag the bar under that column); line numbers stay in place. Files already opened are kept in memory, so reopening is instant; the header shows when the file was loaded and the reload icon fetches it again. ◀ ▶ (Alt+← / Alt+→) go to the previous / next file of the list you came from; the neighbours are loaded in the background; ▲ ▼ next to the mode switch jump between changes (the current change is accented, `n/m` shows which). The search box paints every match yellow (current one solid), Enter / ▲▼ move, Shift+Enter goes back. In a file, searching or **Plain lines** switches to a plain-line view so lines can be picked.
- **Outline** (toolbar, `.cs .js .mjs .ts .tsx .jsx .py .rs`): symbols of the working-tree file from the server's `get_code_outline`; type in the search box to filter, click a symbol to jump to its line. Hidden for a commit's version of a file.
- **Ask the agent** (bottom bar): click a line number to pick a line (click another to extend the range). `Copy path:line` copies e.g. `Qoo10DevJP/Front/a.cs:120-135`. `Ask: explain`, `Ask: usage`, `Ask: why changed` copy a ready prompt (paths and line numbers only, never code) to paste into Claude. In the syntax-highlighted file view, select text and the selection's lines are used.
- Header icons: refresh, pin (right-hand pane), close.

## Settings (`vdi-fs.json`)
| key | default | meaning |
|---|---|---|
| `url` | none | vdi-fs MCP endpoint (`VDI_FS_URL` in the environment wins) |
| `tokenCommand` | `printf %s "$VDI_FS_TOKEN"` | shell command that prints the token (Keychain lookup etc.) |
| `roots` | none | vdi-fs paths, one tab each |
| `pollSeconds` | 5 (min 3) | change polling |
| `indexRoots` | none | roots whose file list is cached for the Files filter (small roots only) |
| `baseRef` | `origin/master` | branch the Changes view compares against |
| `grepExclude` | bin, obj, packages, node_modules, .git, .vs, min.js, binaries | globs skipped by content search |
| `prompts` | built-in Korean prompts | override `explain`, `usage`, `change`, `ref`; placeholders `{ref}` `{path}` `{line}` `{what}` |

## Layout
`client.js` MCP over curl (read-only allow-list, runs in node too) · `config.js` env + roots ·
`lib.js` pure helpers (diff engine, parsers) · `main.js` picks tree or viewer · `tree.js` (+ `changes.js` `commits.js` `search.js` `filter.js` `recent.js`) · `viewer.js` · `ui.js` · tests (no VDI needed): `npm test` in the repository root runs `test/smoke.mjs` (render smoke test with stubs), `test/lib.test.mjs`, `test/config.test.mjs` and `test/client.test.mjs` (the token reaches the server and never shows in `ps`). `test/probe.mjs` is a live check: `VDI_FS_URL=… node test/probe.mjs <path>`.
