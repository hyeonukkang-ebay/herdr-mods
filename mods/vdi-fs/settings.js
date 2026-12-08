// Settings screen of the tree window: server URL, token, folders (one tab each) and a few behaviour values.
// Everything goes to vdi-fs.json except the token, which goes to the macOS Keychain (token.js) and never into a file or shared state.
// Folders are picked from the server (top level, then any sub-folder) or typed and checked against the server.
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { exec, readTextFile, writeTextFile, appHome } from "herdr";
import { createClient } from "./client.js";
import { saveConfig, cleanRoots, validRef } from "./config.js";
import { storeToken, keychainCmd, SERVICE } from "./token.js";
import { rootLabels } from "./lib.js";
import { bg, msg, button } from "./ui.js";

const SKIP = new Set([".git", ".vs"]);

export class SettingsPanel {
  constructor(tree) { this.tree = tree; }

  init() {
    const input = (placeholder) => InputState.new({ placeholder });
    this.url = input("http://<vdi-host>:8082/mcp"); this.token = input("paste a new token (stays hidden)"); this.token.set_masked(true);
    this.poll = input("5"); this.base = input("origin/master"); this.manual = input("or type a folder path, e.g. Qoo10DevJP/Front");
    this.manual.on("submit", (_e, cx) => this.addManual(cx));
    this.roots = []; this.picker = null; this.test = null; this.status = null; this.tokenCmd = null; this.tokenState = "unknown"; this.loaded = false; this.adding = false;
  }

  /** Loads the form from the current settings. */
  open(cx) {
    if (this.loaded) { this.tree.settingsOpen = true; return void cx.notify(); }   // the draft was only hidden
    this.loaded = true;
    const c = this.tree.cfg ?? {};
    this.url.set_value(c.urlFromEnv ? "" : (c.url ?? "")); this.token.set_value("");
    this.poll.set_value(c.pollSeconds && c.pollSeconds !== 5 ? String(c.pollSeconds) : ""); this.base.set_value(c.baseRef && c.baseRef !== "origin/master" ? c.baseRef : "");
    this.roots = [...(c.roots ?? [])]; this.tokenCmd = c.tokenCmd; this.picker = null; this.test = null; this.status = null;
    this.tokenState = (c.missing ?? []).some((m) => m.startsWith("token")) ? "missing" : "stored";
    this.tree.settingsOpen = true; cx.notify();
  }

  client() { return createClient({ exec, url: this.url.value().trim() || this.tree.cfg?.url || "", tokenCmd: this.tokenCmd ?? this.tree.cfg?.tokenCmd }); }

  async storeToken() {
    const c = this.tree.cfg ?? {};
    if (c.hasTokenCommand && !String(c.tokenCmd).startsWith(`security find-generic-password -s ${SERVICE}`)) throw new Error("vdi-fs.json has its own tokenCommand, so the token comes from there. Remove that key to store a token here.");
    const user = await storeToken({ exec, writeTextFile, home: appHome(), token: this.token.value() }), cmd = keychainCmd(user);
    if (!c.hasTokenCommand) await saveConfig({ readTextFile, writeTextFile, appHome }, { tokenCommand: cmd });   // kept at once, not only on Save
    Object.assign(c, { tokenCmd: cmd, hasTokenCommand: true, missing: (c.missing ?? []).filter((m) => !m.startsWith("token")) });
    this.token.set_value(""); this.tokenCmd = cmd; this.tokenState = "stored";
  }

  saveToken(cx) {
    bg(cx, async (cx) => {
      this.status = { kind: "busy", text: "Saving the token…" }; cx.notify();
      try { await this.storeToken(); this.status = { kind: "ok", text: "Token saved in the Keychain." }; await this.testConnection(cx); }
      catch (e) { this.status = { kind: "error", text: msg(e) }; }
    });
  }

  async testConnection(cx) {
    if (this.token.value().trim()) { this.test = { kind: "error", text: "Press Save token first: the test uses the stored token." }; return void cx.notify(); }
    this.test = { kind: "busy", text: "Connecting…" }; cx.notify();
    try {
      const top = (await this.client().listDirectory(".")).filter((e) => e.dir && !SKIP.has(e.name));
      this.test = { kind: "ok", text: `Connected · ${top.length} top-level folder${top.length === 1 ? "" : "s"}: ${top.map((e) => e.name).join(", ")}` };
    } catch (e) { this.test = { kind: "error", text: msg(e) }; }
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
      try { await this.client().listDirectory(p); this.addRoot(p); if (cleanRoots([this.manual.value()])[0] === p) this.manual.set_value(""); }
      catch (e) { this.status = { kind: "error", text: `${p}: ${msg(e)}` }; }
      finally { this.adding = false; }
    });
  }

  browse(path, cx) {
    const pk = this.picker = { path, entries: null, error: null }; cx.notify();
    bg(cx, async () => {
      try { pk.entries = (await this.client().listDirectory(path || ".")).filter((e) => e.dir && !SKIP.has(e.name)); }
      catch (e) { pk.error = msg(e); }
    });
  }

  move(i, d, cx) { const j = i + d; if (j < 0 || j >= this.roots.length) return; [this.roots[i], this.roots[j]] = [this.roots[j], this.roots[i]]; cx.notify(); }

  // ---- save -------------------------------------------------------------------------------------

  save(cx) {
    if (this.status?.kind === "busy") return;   // a double click would run it twice
    bg(cx, async (cx) => {
      this.status = { kind: "busy", text: "Saving…" }; cx.notify();
      try {
        const url = this.url.value().trim(), poll = this.poll.value().trim(), base = this.base.value().trim();
        if (!url && !this.tree.cfg?.urlFromEnv) throw new Error("Enter the server URL.");
        if (url && !/^https?:\/\/\S+$/.test(url)) throw new Error("The URL should look like http://<host>:8082/mcp");
        if (poll && !(Number(poll) >= 3)) throw new Error("Poll seconds: a number, 3 or more (or empty for 5).");
        if (base && !validRef(base)) throw new Error("Compare with: a branch or ref name such as origin/master (letters, digits and . _ / ~ ^ @ { } -, not starting with -).");
        if (!this.roots.length) throw new Error("Add at least one folder.");
        if (this.token.value().trim()) await this.storeToken();
        const patch = { roots: this.roots, pollSeconds: poll ? Number(poll) : undefined, baseRef: base || undefined, ...(url ? { url } : {}) };   // an empty URL field leaves a url in the file alone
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
  close(cx) { if (this.tree.client) this.loaded = false; this.hide(cx); }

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
      .child(button(`vs-x-${i}`, "✕", t, (_e, cx) => { this.roots.splice(i, 1); cx.notify(); }, "Remove this tab")));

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

    const tokenLine = this.tokenState === "stored" ? "A token is stored." : this.tokenState === "missing" ? "No token yet." : "";
    const body = v_flex().id("vs-body").flex_1().min_h(0).overflow_y_scrollbar().p(12).gap(10)
      .child(title("SERVER"))
      .child(row().child(label("URL")).child(box(this.url)).child(button("vs-test", "Test connection", t, (_e, cx) => bg(cx, (cx) => this.testConnection(cx)), "Lists the top-level folders with the URL above and the stored token")))
      .when(Boolean(c.urlFromEnv), () => note("VDI_FS_URL is set in your environment and wins over this field.", t.ansi3))
      .child(row().child(label("Token")).child(box(this.token)).child(button("vs-tok", "Save token", t, (_e, cx) => this.saveToken(cx), "Stores it in the macOS Keychain; it is never written to a file")))
      .child(note(`${tokenLine} Leave the field empty to keep it. The token goes to the macOS Keychain only.`))
      .when(Boolean(this.test), () => note(this.test.text, tone(this.test)))
      .child(title("FOLDERS (one tab each)"))
      .children(roots)
      .when(!this.roots.length, () => note("No folder yet."))
      .child(row().child(box(this.manual)).child(button("vs-add", "Add", t, (_e, cx) => this.addManual(cx), "Checks the path on the server, then adds it")).child(button("vs-browse", "Browse…", t, (_e, cx) => this.browse("", cx), "Pick from the folders on the server")))
      .when(Boolean(picker), () => picker)
      .child(title("BEHAVIOUR"))
      .child(row().child(label("Poll seconds")).child(box(this.poll)).child(label("Compare with")).child(box(this.base)))
      .child(note("Poll: how often changes are checked (3 or more, empty = 5). Compare with: the branch the Changes view uses (empty = origin/master)."));

    return v_flex().flex_1().min_h(0)
      .child(body)
      .child(h_flex().h(44).flex_none().px(12).gap(8).items_center().border_t(1).border_color(t.border)
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(this.status ? tone(this.status) : t.dim).child(this.status?.text ?? this.tree.error ?? ""))
        .child(button("vs-cancel", "Close", t, (_e, cx) => this.close(cx)))
        .child(button("vs-save", "Save", t, (_e, cx) => this.save(cx), "Writes vdi-fs.json and reloads the tabs")));
  }
}
