# vdi-fs changelog

Newest first. Write the next release's notes under the Unreleased heading below; `scripts/release.sh` turns it into the version.

## Unreleased

## 0.3.3 (2026-12-09)
- Unified diff is now selectable text: drag to select, Cmd+C to copy (the `+`/`-` signs are part of the text). Changes stay tinted green/red, the selection keeps the theme color, the bottom bar shows `Selected N lines`. Search hits are painted; ▲▼ between matches/changes and clicking line numbers are off there, and a diff over 3000 rows keeps the old list view. The selected lines feed `Copy path:line` and the Ask buttons, and **Copy code** copies the selection without the signs and `@@` / fold lines. Split keeps its GitHub-style columns; use **Select text** there (a popup always opens in the colored view).

## 0.3.2 (2026-12-09)
- File popup, diff views: **Select text** shows the diff as patch text in a read-only editor, so a drag selects it and Cmd+C copies it (**Colors** goes back). Search and line picking are off there.

## 0.3.1 (2026-12-08)
- A folder the server does not allow (`PATH_NOT_FOUND` / `PATH_DENIED`) is explained with the list of top-level folders it does allow and who can add more.
- Settings: ✎ changes the path of an existing folder in place (checked against the server; keeps its tab position).

## 0.3.0 (2026-12-08)
- Settings screen (sliders icon): server URL with connection test, token (hidden field, stored in the macOS Keychain without ever being on a command line), folders (browse the server or type a path; any sub-folder works), poll seconds, compare branch. First use opens it by itself.
- Tabs for sub-folder roots are titled with the last path segment.
- `install.sh` no longer asks for URL, roots or token; the Settings screen does.
- Messages point to the Settings screen.
- Token check: Settings shows whether the server accepts the stored token (and its JWT expiry when it has one). A valid token sits behind *Change token…*; a new token is checked with the server before it replaces the old one.
- Connection bar: when the server cannot be reached a red bar shows the retry countdown and *Retry now*; polling backs off (up to 60 s) and recovers by itself.
- *Copy Windows path* (file popup, folder bar) with the new `winRoot` setting (Settings → Windows path).

## 0.2.0
- The token no longer appears on any command line (`ps`); it is read by a shell and passed to curl through a header file.
- Settings: `url` and `tokenCommand` in `vdi-fs.json` (Keychain lookup); `VDI_FS_URL` / `VDI_FS_TOKEN` still work.
- Clear messages for missing settings, bad JSON, no VPN, refused token, wrong URL, unknown root; the refresh icon re-reads the settings.
- Outline button in the file popup (symbols from the server's `get_code_outline`).
- New Recent tab and ☆ pin button.
- Team packaging: installer, tests that need no VDI.

## 0.1.0
- First version: tree, changes, commits, search, diff viewer.
