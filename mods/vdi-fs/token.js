// Stores the server token in the macOS Keychain without it ever being on a command line.
// `security add-generic-password -w <token>` would show the token in `ps`. Instead the command is written into a file inside a
// private (mode 700) folder and fed to `security -i` through stdin; the file and the folder are removed right after.
// The token also stays out of vdi-fs.json and out of shared state; the mod reads it back through "tokenCommand" (client.js).

export const SERVICE = "herdr-vdi-fs";
export const TOKEN_RE = /^[A-Za-z0-9._~+/=-]+$/;
export const keychainCmd = (user, service = SERVICE) => `security find-generic-password -s ${service} -a ${user} -w 2>/dev/null`;

/** Expiry (epoch seconds) of the stored token when it is a JWT with an "exp" claim, else null. The token is decoded inside a shell;
 *  only the number comes back to this process. tokenCmd is the shell command that prints the token (client.js ENV_TOKEN or the Keychain lookup). */
export async function tokenExpiry(exec, tokenCmd) {
  const script = `t=$(${tokenCmd}); p=\${t#*.}; p=\${p%%.*}; p=$(printf %s "$p" | tr '_-' '/+'); while [ $(( \${#p} % 4 )) -ne 0 ]; do p="$p="; done; printf %s "$p" | base64 -D 2>/dev/null | sed -n 's/.*"exp"[[:space:]]*:[[:space:]]*\\([0-9][0-9]*\\).*/\\1/p'`;
  const r = await exec("zsh", ["-c", script]).catch(() => null);
  const n = Number((r?.stdout ?? "").trim());
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Returns the account name used (for keychainCmd). Throws an Error with a message fit for the screen.
 *  verify(tokenCmd), when given, runs first with a command that prints the NEW token (it reads the private file); it must throw to
 *  refuse the token, and then the Keychain is not touched: a working token is never replaced by one that does not work. */
export async function storeToken({ exec, writeTextFile, home, token, service = SERVICE, verify = null }) {
  const t = String(token ?? "").trim().replace(/^bearer\s+/i, "");
  if (!t) throw new Error("Type the token first.");
  if (!TOKEN_RE.test(t)) throw new Error("This token has characters the form cannot store safely (allowed: letters, digits and . _ ~ + / = -). Store it with: security add-generic-password -U -s herdr-vdi-fs -a $(id -un) -w");
  const user = (await exec("id", ["-un"])).stdout.trim();
  if (!/^[A-Za-z0-9._-]+$/.test(user)) throw new Error("Unexpected user name; cannot name the Keychain item.");
  // an earlier run that was cut off (window closed while the Keychain asked) may have left its folder behind
  await exec("find", [home, "-maxdepth", "1", "-name", ".tmp-token.*", "-exec", "rm", "-rf", "{}", "+"]).catch(() => {});
  const made = await exec("zsh", ["-c", 'umask 077; mktemp -d "$1/.tmp-token.XXXXXX"', "vdi-fs", home]);
  const dir = made.stdout.trim();
  if (made.code !== 0 || !dir) throw new Error("Could not create a private temporary folder.");
  try {
    if (!/^[A-Za-z0-9._\/ -]+$/.test(dir)) throw new Error("Unexpected temporary folder name.");
    await writeTextFile(`${dir}/cmd`, `add-generic-password -U -s ${service} -a ${user} -w "${t}"\n`, null);
    if (verify) { await writeTextFile(`${dir}/tok`, t, null); await verify(`cat "${dir}/tok"`); }
    // security prints its errors on stderr and may still exit 0 in interactive mode, so a non-empty err file counts as failure
    const r = await exec("zsh", ["-c", 'security -i < "$1/cmd" > /dev/null 2> "$1/err"; rc=$?; [ $rc -eq 0 ] && [ ! -s "$1/err" ]', "vdi-fs", dir]);
    if (r.code !== 0) throw new Error("The Keychain refused to store the token.");
  } finally {
    await exec("zsh", ["-c", 'rm -P "$1/cmd" "$1/tok" 2>/dev/null || rm -f "$1/cmd" "$1/tok"; rm -f "$1/err"; rmdir "$1"', "vdi-fs", dir]).catch(() => {});
  }
  return user;
}
