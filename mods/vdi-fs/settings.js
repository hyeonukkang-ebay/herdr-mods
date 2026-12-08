// Settings screen of the tree window: server URL, token, folders (one tab each) and a few behaviour values.
// Everything goes to vdi-fs.json except the token, which goes to the macOS Keychain (token.js) and never into a file or shared state.
// Folders are picked from the server (top level, then any sub-folder) or typed and checked against the server.
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { exec, readTextFile, writeTextFile, appHome } from "herdr";
import { createClient } from "./client.js";
import { saveConfig, cleanRoots, validRef, validWinRoot } from "./config.js";
import { storeToken, keychainCmd, tokenExpiry, SERVICE } from "./token.js";
import { rootLabels } from "./lib.js";
import { bg, msg, button } from "./ui.js";

const SKIP = new Set([".git", ".vs"]);

export class SettingsPanel {
  constructor(tree) { this.tree = tree; }

  init() {
    const input = (placeholder) => InputState.new({ placeholder });
    this.url = input("http://<vdi-host>:8082/mcp"); this.token = input("paste a new token (stays hidden)"); this.token.set_masked(true);
    this.win = input("D:\\  (where the sandbox root is on the VDI)"); this.poll = input("5"); this.base = input("origin/master"); this.manual = input("or type a folder path, e.g. Qoo10DevJP/Front");
    this.manual.on("submit", (_e, cx) => this.addManual(cx));
    this.roots = []; this.picker = null; this.test = null; this.status = null; this.tokenCmd = null; this.tokenState = "unknown"; this.loaded = false; this.adding = false; this.editing = null;   // editing: the folder whose path is being changed
    this.auth = "unknown"; this.expiry = null; this.changing = false;   // auth: unknown | checking | valid | rejected | unreachable | missing
  }

  /** Loads the form from the current settings. */
  open(cx) {
    if (this.loaded) { this.tree.settingsOpen = true; return void cx.notify(); }   // the draft was only hidden
    this.loaded = true;
    const c = this.tree.cfg ?? {};
    this.url.set_value(c.urlFromEnv ? "" : (c.url ?? "")); this.token.set_value("");
    this.win.set_value(c.winRoot ?? ""); this.poll.set_value(c.pollSeconds && c.pollSeconds !== 5 ? String(c.pollSeconds) : ""); this.base.set_value(c.baseRef && c.baseRef !== "origin/master" ? c.baseRef : "");
    this.roots = [...(c.roots ?? [])]; this.editing = null; this.tokenCmd = c.tokenCmd; this.picker = null; this.test = null; this.status = null;
    this.tokenState = (c.missing ?? []).some((m) => m.startsWith("token")) ? "missing" : "stored";
    this.auth = this.tokenState === "missing" ? "missing" : "unknown"; this.expiry = null; this.changing = false;
    this.tree.settingsOpen = true; cx.notify();
    if (this.tokenState !== "missing" && (this.url.value().trim() || c.url)) bg(cx, (cx) => this.testConnection(cx));   // is the stored token still good?
  }

  client() { return createClient({ exec, url: this.url.value().trim() || this.tree.cfg?.url || "", tokenCmd: this.tokenCmd ?? this.tree.cfg?.tokenCmd }); }

  async storeToken() {
    const c = this.tree.cfg ?? {};
    if (c.hasTokenCommand && !String(c.tokenCmd).startsWith(`security find-generic-password -s ${SERVICE}`)) throw new Error("vdi-fs.json has its own tokenCommand, so the token comes from there. Remove that key to store a token here.");
    let unverified = false;
    const verify = async (tokenCmd) => {   // ask the server about the NEW token before anything is replaced
      try { await createClient({ exec, url: this.url.value().trim() || c.url || "", tokenCmd }).listDirectory("."); }
      catch (e) {
        if (/HTTP 40[13]/.test(String(e?.message))) throw new Error("The server rejected this token, so nothing was changed.");
        if (this.auth === "valid") throw new Error(`The new token could not be checked (${msg(e)}). The stored token works, so it was kept.`);
        unverified = true;   // no working token to protect and no connection to ask: store it, say so
      }
    };
    const user = await storeToken({ exec, writeTextFile, home: appHome(), token: this.token.value(), verify }), cmd = keychainCmd(user);
    if (!c.hasTokenCommand) await saveConfig({ readTextFile, writeTextFile, appHome }, { tokenCommand: cmd });   // kept at once, not only on Save
    Object.assign(c, { tokenCmd: cmd, hasTokenCommand: true, missing: (c.missing ?? []).filter((m) => !m.startsWith("token")) });
    this.token.set_value(""); this.tokenCmd = cmd; this.tokenState = "stored"; this.changing = false; this.auth = unverified ? "unknown" : "valid"; this.expiry = null;
    return unverified;
  }

  saveToken(cx) {
    bg(cx, async (cx) => {
      this.status = { kind: "busy", text: "Saving the token…" }; cx.notify();
      try { const unverified = await this.storeToken(); this.status = { kind: "ok", text: unverified ? "Token saved in the Keychain, but the server could not be reached to check it." : "The server accepted the new token; it is saved in the Keychain." }; await this.testConnection(cx); }
      catch (e) { this.status = { kind: "error", text: msg(e) }; }
    });
  }

  async testConnection(cx) {
    if (this.token.value().trim()) { this.test = { kind: "error", text: "Press Save token first: the test uses the stored token." }; return void cx.notify(); }
    this.test = { kind: "busy", text: "Connecting…" }; this.auth = "checking"; cx.notify();
    try {
      const top = (await this.client().listDirectory(".")).filter((e) => e.dir && !SKIP.has(e.name));
      this.test = { kind: "ok", text: `Connected · ${top.length} top-level folder${top.length === 1 ? "" : "s"}: ${top.map((e) => e.name).join(", ")}` };
      this.auth = "valid"; cx.notify();
      this.expiry = await tokenExpiry(exec, this.tokenCmd ?? this.tree.cfg?.tokenCmd);
    } catch (e) {
      const m = String(e?.message ?? e);
      this.test = { kind: "error", text: msg(e) }; this.auth = /HTTP 40[13]/.test(m) ? "rejected" : /curl failed|timed out|did not answer/i.test(m) ? "unreachable" : "unknown"; this.expiry = null;
    }
  }

  // ---- folders ----------------------------------------------------------------------------------

  addRoot(path) {
    const p = cleanRoots([String(path).replace(/\\/g, "/")])[0];
    if (!p || p.split("/").includes("..")) return this.status = { kind: "error", text: "Not a folder path inside the VDI sandbox." };
    if (this.roots.includes(p)) return this.status = { kind: "error", text: `${p} is already a tab.` };
    this.roots.push(p); this.status = { kind: "ok", text: `Added ${p}. Press Save to open it as a tab.` };
  }

  addManual(cx) {
    const p = cleanRoots([this.manual.value()])[0];
    if (this.adding) return;
    if (!p) return void (this.manual.value().trim() && (this.status = { kind: "error", text: "Not a folder path inside the VDI sandbox." }, cx.notify()));
    this.adding = true;
    bg(cx, async () => {
      try {
        await this.client().listDirectory(p);
        const at = this.editing === null ? -1 : this.roots.indexOf(this.editing);
        if (at < 0) this.addRoot(p);
        else if (p !== this.editing && this.roots.includes(p)) this.status = { kind: "error", text: `${p} is already a tab.` };
        else { this.roots[at] = p; this.status = { kind: "ok", text: `Changed to ${p}. Press Save to apply.` }; this.editing = null; }
        if (this.editing === null && cleanRoots([this.manual.value()])[0] === p) this.manual.set_value("");
      }
      catch (e) { this.status = { kind: "error", text: await this.whyNot(p, e) }; }
      finally { this.adding = false; }
    });
  }

  /** The text for a folder the server refused: when its top-level folder is not among the ones the server allows, list those. */
  async whyNot(p, e) {
    if (!/PATH_(NOT_FOUND|DENIED)/.test(String(e?.message ?? e))) return `${p}: ${msg(e)}`;
    try {
      const top = (await this.client().listDirectory(".")).filter((x) => x.dir).map((x) => x.name);
      if (top.includes(p.split("/")[0])) return `${p}: not found inside ${p.split("/")[0]}. Use Browse… to pick an existing folder.`;
      return `${p} is not in the folders this server allows. Allowed: ${top.join(", ")}. To use another one, ask the server owner to add it to the allowed roots.`;
    } catch { return `${p}: ${msg(e)}`; }
  }

  browse(path, cx) {
    const pk = this.picker = { path, entries: null, error: null }; cx.notify();
    bg(cx, async () => {
      try { pk.entries = (await this.client().listDirectory(path || ".")).filter((e) => e.dir && !SKIP.has(e.name)); }
      catch (e) { pk.error = msg(e); }
    });
  }

  edit(i, cx) { this.editing = this.roots[i]; this.manual.set_value(this.roots[i]); this.picker = null; this.status = { kind: "ok", text: `Edit the path below, then press Replace (${this.roots[i]}).` }; cx.notify(); }

  move(i, d, cx) { const j = i + d; if (j < 0 || j >= this.roots.length) return; [this.roots[i], this.roots[j]] = [this.roots[j], this.roots[i]]; cx.notify(); }

  // ---- save -------------------------------------------------------------------------------------

  save(cx) {
    if (this.status?.kind === "busy") return;   // a double click would run it twice
    bg(cx, async (cx) => {
      this.status = { kind: "busy", text: "Saving…" }; cx.notify();
      try {
        const url = this.url.value().trim(), poll = this.poll.value().trim(), base = this.base.value().trim(), win = this.win.value().trim();
        if (!url && !this.tree.cfg?.urlFromEnv) throw new Error("Enter the server URL.");
        if (url && !/^https?:\/\/\S+$/.test(url)) throw new Error("The URL should look like http://<host>:8082/mcp");
        if (poll && !(Number(poll) >= 3)) throw new Error("Poll seconds: a number, 3 or more (or empty for 5).");
        if (base && !validRef(base)) throw new Error("Compare with: a branch or ref name such as origin/master (letters, digits and . _ / ~ ^ @ { } -, not starting with -).");
        if (win && !validWinRoot(win)) throw new Error("Windows path: a drive like D:\\ or a share like \\\\host\\share (or empty to hide the Copy Windows path buttons).");
        if (!this.roots.length) throw new Error("Add at least one folder.");
        if (this.token.value().trim()) await this.storeToken();
        const patch = { roots: this.roots, winRoot: win || undefined, pollSeconds: poll ? Number(poll) : undefined, baseRef: base || undefined, ...(url ? { url } : {}) };   // an empty URL field leaves a url in the file alone
        await saveConfig({ readTextFile, writeTextFile, appHome }, patch);
        await this.tree.boot(cx);
        if (this.tree.error) this.status = { kind: "error", text: this.tree.error };
        else { this.tree.settingsOpen = false; this.loaded = false; this.status = null; }
      } catch (e) { this.status = { kind: "error", text: msg(e) }; }
    });
  }

  /** Leaves the screen but keeps what was typed (the sliders icon); close() throws the draft away (the Close button). */
  hide(cx) {
    if (!this.tree.client) { this.status = { kind: "error", text: "Fill in the server, the token and at least one folder first." }; return void cx.notify(); }
    this.tree.settingsOpen = false; cx.notify();
  }
  close(cx) { if (this.tree.client) { this.loaded = false; this.changing = false; } this.hide(cx); }

  // ---- drawing ----------------------------------------------------------------------------------

  render(t, cx) {
    const tone = (s) => (s.kind === "error" ? t.ansi1 : s.kind === "ok" ? t.ansi2 : t.dim);
    const title = (text) => div().flex_none().pt(6).text_size(11).text_color(t.dim).child(text);
    const box = (state, masked) => div().flex_1().min_w(0).h(30).px(8).rounded(6).border_1().border_color(t.border).flex().items_center()
      .child(Input.new(state).flex_1().h(24).text_size(12).text_color(t.foreground));
    const label = (text) => div().w(92).flex_none().text_size(12).text_color(t.muted).child(text);
    const row = () => h_flex().flex_none().gap(8).items_center();
    const note = (text, color = t.dim) => div().flex_none().text_size(11).text_color(color).child(text);
    const c = this.tree.cfg ?? {}, labels = rootLabels(this.roots);

    const roots = this.roots.map((p, i) => h_flex().id(`vs-r-${i}`).h(30).flex_none().px(8).gap(8).items_center().rounded(6).border_1().border_color(t.border)
      .child(div().flex_none().w(110).truncate().text_color(t.foreground).tooltip(p).child(labels[p]))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(p))
      .child(button(`vs-u-${i}`, "▲", t, (_e, cx) => this.move(i, -1, cx), "Move left"))
      .child(button(`vs-d-${i}`, "▼", t, (_e, cx) => this.move(i, 1, cx), "Move right"))
      .child(button(`vs-ed-${i}`, "✎", t, (_e, cx) => this.edit(i, cx), "Change this folder's path"))
      .child(button(`vs-x-${i}`, "✕", t, (_e, cx) => { if (this.editing === p) { this.editing = null; this.manual.set_value(""); } this.roots.splice(i, 1); cx.notify(); }, "Remove this tab")));

    const pk = this.picker;
    const picker = pk && v_flex().flex_none().gap(4).p(8).rounded(6).border_1().border_color(t.border)
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(pk.path ? `/${pk.path}` : "/ (top level of the VDI sandbox)"))
        .when(Boolean(pk.path), (el) => el.child(button("vs-up", "↑ Up", t, (_e, cx) => this.browse(pk.path.includes("/") ? pk.path.slice(0, pk.path.lastIndexOf("/")) : "", cx))))
        .when(Boolean(pk.path), (el) => el.child(button("vs-use", "Use this folder", t, (_e, cx) => { this.addRoot(pk.path); this.picker = null; cx.notify(); }, "Add this folder as a tab")))
        .child(button("vs-pc", "Close", t, (_e, cx) => { this.picker = null; cx.notify(); })))
      .child(pk.error ? note(pk.error, t.ansi1) : !pk.entries ? note("Loading…") : !pk.entries.length ? note("No sub-folders here.")
        : v_flex().id("vs-pick").max_h(220).overflow_y_scrollbar().children(pk.entries.map((e, i) =>
          h_flex().id(`vs-e-${i}`).h(26).flex_none().px(6).items_center().rounded(5).cursor_pointer().hover((s) => s.bg(t.hover)).text_size(12).text_color(t.foreground)
            .on_click((_e, cx) => this.browse(pk.path ? `${pk.path}/${e.name}` : e.name, cx)).child(`▸ ${e.name}`))));

    // a token the server accepts is shown as fine and sits behind "Change token…"; anything else shows the field at once
    const days = this.expiry ? Math.floor((this.expiry * 1000 - Date.now()) / 864e5) : null;
    const expiryText = this.expiry ? ` · ${days < 0 ? `expired ${-days} day${days === -1 ? "" : "s"} ago` : `expires ${new Date(this.expiry * 1000).toLocaleDateString("sv-SE")} (in ${days} day${days === 1 ? "" : "s"})`}` : "";
    const authLine = { checking: ["Checking the stored token…", t.dim], valid: [`✓ The server accepts the stored token${expiryText}`, this.expiry && days < 14 ? t.ansi3 : t.ansi2],
      rejected: ["✗ The server rejects the stored token. Enter a new one.", t.ansi1], unreachable: ["? Cannot reach the server, so the stored token is not checked (VPN?).", t.ansi3],
      missing: ["No token stored yet.", t.ansi3], unknown: ["A token is stored; not checked yet (press Test connection).", t.dim] }[this.auth];
    const lockedIn = this.auth === "valid" && !this.changing;
    const tokenRows = v_flex().flex_none().gap(6)
      .child(row().child(label("Token"))
        .child(lockedIn ? div().flex_1().min_w(0).truncate().text_size(12).text_color(authLine[1]).child(authLine[0]) : box(this.token))
        .child(lockedIn ? button("vs-chg", "Change token…", t, (_e, cx) => { this.changing = true; cx.notify(); }, "The current token works. Only change it if you were given a new one.")
          : button("vs-tok", "Save token", t, (_e, cx) => this.saveToken(cx), "Checks the new token with the server first, then stores it in the macOS Keychain")))
      .when(!lockedIn, () => note(authLine[0], authLine[1]))
      .when(this.changing, () => h_flex().gap(8).items_center().child(note("The current token works. A new one is checked with the server first and replaces it only if the server accepts it.", t.ansi3)).child(button("vs-chgx", "Cancel", t, (_e, cx) => { this.changing = false; this.token.set_value(""); cx.notify(); })))
      .child(note("The token goes to the macOS Keychain only, never to a file."));
    const body = v_flex().id("vs-body").flex_1().min_h(0).overflow_y_scrollbar().p(12).gap(10)
      .child(title("SERVER"))
      .child(row().child(label("URL")).child(box(this.url)).child(button("vs-test", "Test connection", t, (_e, cx) => bg(cx, (cx) => this.testConnection(cx)), "Lists the top-level folders with the URL above and the stored token")))
      .when(Boolean(c.urlFromEnv), () => note("VDI_FS_URL is set in your environment and wins over this field.", t.ansi3))
      .child(tokenRows)
      .when(Boolean(this.test), () => note(this.test.text, tone(this.test)))
      .child(title("FOLDERS (one tab each)"))
      .children(roots)
      .when(!this.roots.length, () => note("No folder yet."))
      .child(row().child(box(this.manual)).child(button("vs-add", this.editing === null ? "Add" : "Replace", t, (_e, cx) => this.addManual(cx), "Checks the path on the server, then " + (this.editing === null ? "adds it" : `replaces ${this.editing}`)))
        .when(this.editing !== null, (el) => el.child(button("vs-ecancel", "Cancel", t, (_e, cx) => { this.editing = null; this.manual.set_value(""); this.status = null; cx.notify(); }))).child(button("vs-browse", "Browse…", t, (_e, cx) => this.browse("", cx), "Pick from the folders on the server")))
      .when(Boolean(picker), () => picker)
      .child(title("BEHAVIOUR"))
      .child(row().child(label("Poll seconds")).child(box(this.poll)).child(label("Compare with")).child(box(this.base)))
      .child(note("Poll: how often changes are checked (3 or more, empty = 5); it slows down by itself while the server is unreachable. Compare with: the branch the Changes view uses (empty = origin/master)."))
      .child(row().child(label("Windows path")).child(box(this.win)))
      .child(note("Optional. Where the server's sandbox root is on the VDI (e.g. D:\\). It adds Copy Windows path buttons, so a teammate can open the same file on the VDI."));

    return v_flex().flex_1().min_h(0)
      .child(body)
      .child(h_flex().h(44).flex_none().px(12).gap(8).items_center().border_t(1).border_color(t.border)
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(this.status ? tone(this.status) : t.dim).child(this.status?.text ?? this.tree.error ?? ""))
        .child(button("vs-cancel", "Close", t, (_e, cx) => this.close(cx)))
        .child(button("vs-save", "Save", t, (_e, cx) => this.save(cx), "Writes vdi-fs.json and reloads the tabs")));
  }
}
