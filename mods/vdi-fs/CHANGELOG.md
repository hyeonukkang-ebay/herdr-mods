# vdi-fs changelog

Newest first. Write the next release's notes under the Unreleased heading below; `scripts/release.sh` turns it into the version.

## Unreleased

## 0.2.0
- The token no longer appears on any command line (`ps`); it is read by a shell and passed to curl through a header file.
- Settings: `url` and `tokenCommand` in `vdi-fs.json` (Keychain lookup); `VDI_FS_URL` / `VDI_FS_TOKEN` still work.
- Clear messages for missing settings, bad JSON, no VPN, refused token, wrong URL, unknown root; the refresh icon re-reads the settings.
- Outline button in the file popup (symbols from the server's `get_code_outline`).
- New Recent tab and ☆ pin button.
- Team packaging: installer, tests that need no VDI.

## 0.1.0
- First version: tree, changes, commits, search, diff viewer.
