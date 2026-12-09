# vdi-fs (herdr mod)

Read-only source tree, file viewer and git diff viewer for a Windows VDI that runs the
`mcp-filesystem-server` (vdi-fs MCP). No LLM calls: it only runs `curl` against your server.
Source never touches the disk of this machine; every view is rendered from memory.

## Install
Run `./install.sh install vdi-fs` from the repository root (see its README), add the key to `keys.json`, open vdi-fs: the **Settings** screen opens by itself and asks for the server URL, the token and your folders. By hand: copy this folder to `~/.config/herdr-app/mods/vdi-fs/` and check it with `herdr-app check ~/.config/herdr-app/mods/vdi-fs`.

## Settings (sliders icon in the header)
- **Server**: URL (`VDI_FS_URL` in the environment wins over it), token, **Test connection** (lists the top-level folders, so a wrong URL, VPN or token shows at once).
- **Token**: typed into a hidden field and stored in the **macOS Keychain**. It is never written to a file or shared state and never appears in a process list (it is fed to `security -i` through stdin from a private temporary file that is deleted at once). The field stays empty afterwards; leave it empty to keep the stored token. Characters outside letters, digits and `. _ ~ + / = -` are refused: use `security add-generic-password -U -s herdr-vdi-fs -a $(id -un) -w` for those.
- **Folders** (one tab each): **Browse…** the server from its top level down to any sub-folder and press *Use this folder*, or type a path and press *Add* (checked against the server). Any folder works, also a sub-folder of a repository (`Qoo10DevJP/Front`): the repository is found from it. ▲ ▼ reorder, ✕ remove. A tab is titled with the last path segment (the whole path when two would collide).
- **Behaviour**: poll seconds, the branch the Changes view compares with, and **Windows path** (where the server's sandbox root sits on the VDI, e.g. `D:\`; it adds *Copy Windows path* buttons in the file popup and the folder bar, so you can hand a teammate a path that opens on the VDI).
- **Connection**: when the server cannot be reached (VPN off, VDI asleep) a red bar shows *retry in N s* with **Retry now**; polling slows down (5, 10, 20, 40, at most 60 s) and returns to normal by itself.
- **Save** writes `vdi-fs.json` (other keys such as `prompts` or `grepExclude` are kept; a file you edited meanwhile is never overwritten) and reloads the tabs. The same file can be edited by hand; see the table below.
- The token is the only secret. `vdi-fs.json` holds `url`, `roots` and `tokenCommand` (the Keychain lookup the Settings screen writes), no secret.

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
- **File popup**: Split or Unified diff (red removed, green added, stronger color on the changed words), or File. The diff is computed here from `git_show`/`read_file`, so it is not cut at the server's 8 KB `git_diff` limit. Folded unchanged stretches (`⋯ N unchanged lines`) open 20 lines at a time when clicked; **Expand all** / **Collapse** shows the whole file around the changes. In Split, each column scrolls sideways on its own (trackpad / Shift+wheel over that column, or click / drag the bar under that column); line numbers stay in place. Files already opened are kept in memory, so reopening is instant; the header shows when the file was loaded and the reload icon fetches it again. ◀ ▶ (Alt+← / Alt+→) go to the previous / next file of the list you came from; the neighbours are loaded in the background; ▲ ▼ next to the mode switch jump between changes (the current change is accented, `n/m` shows which). The search box paints every match yellow (current one solid), Enter / ▲▼ move, Shift+Enter goes back. **Unified** is selectable text (drag, Cmd+C; changes stay tinted, `Selected N lines` in the bottom bar; the selection's lines feed `Copy path:line` and the Ask buttons, **Copy code** copies it without `+`/`-`; no ▲▼ there; over 3000 rows it falls back to the list). In Split, which keeps its GitHub-style columns, **Select text** (diff toolbar) shows the diff as patch text in a read-only editor: drag to select, Cmd+C to copy; **Colors** returns. In a file, searching or **Plain lines** switches to a plain-line view so lines can be picked.
- **Outline** (toolbar, `.cs .js .mjs .ts .tsx .jsx .py .rs`): symbols of the working-tree file from the server's `get_code_outline`; type in the search box to filter, click a symbol to jump to its line. Hidden for a commit's version of a file.
- **Ask the agent** (bottom bar): click a line number to pick a line (click another to extend the range). `Copy path:line` copies e.g. `Qoo10DevJP/Front/a.cs:120-135`. `Ask: explain`, `Ask: usage`, `Ask: why changed` copy a ready prompt (paths and line numbers only, never code) to paste into Claude. In the syntax-highlighted file view, select text and the selection's lines are used.
- Header icons: refresh, pin (right-hand pane), close.

## Settings (`vdi-fs.json`)
| key | default | meaning |
|---|---|---|
| `url` | none | vdi-fs MCP endpoint (`VDI_FS_URL` in the environment wins) |
| `tokenCommand` | `printf %s "$VDI_FS_TOKEN"` | shell command that prints the token (Keychain lookup etc.) |
| `roots` | none | vdi-fs paths, one tab each |
| `pollSeconds` | 5 (min 3) | change polling (backs off while the server is unreachable) |
| `winRoot` | none | Windows location of the sandbox root, e.g. `D:\`; enables *Copy Windows path* |
| `indexRoots` | none | roots whose file list is cached for the Files filter (small roots only) |
| `baseRef` | `origin/master` | branch the Changes view compares against |
| `grepExclude` | bin, obj, packages, node_modules, .git, .vs, min.js, binaries | globs skipped by content search |
| `prompts` | built-in Korean prompts | override `explain`, `usage`, `change`, `ref`; placeholders `{ref}` `{path}` `{line}` `{what}` |

## Layout
`client.js` MCP over curl (read-only allow-list, runs in node too) · `config.js` env + roots ·
`lib.js` pure helpers (diff engine, parsers) · `main.js` picks tree or viewer · `tree.js` (+ `changes.js` `commits.js` `search.js` `filter.js` `recent.js`) · `viewer.js` · `ui.js` · tests (no VDI needed): `npm test` in the repository root runs `test/smoke.mjs` (render smoke test with stubs), `test/lib.test.mjs`, `test/config.test.mjs` and `test/client.test.mjs` (the token reaches the server and never shows in `ps`). `test/probe.mjs` is a live check: `VDI_FS_URL=… node test/probe.mjs <path>`.
