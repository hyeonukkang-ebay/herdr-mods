// "Recent" view: files pinned with ☆ in the file popup, then the files opened last. Paths only, kept per tab in shared state.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { marksOf, updateMarks } from "./ui.js";
import { togglePin } from "./lib.js";

export class RecentPanel {
  constructor(tree) { this.tree = tree; }

  open(tab, list, i) {
    const abs = `${tab.root}/${list[i]}`, mark = tab.marks[abs];
    this.tree.openViewer({ tab, path: list[i], mark, spec: mark ? { kind: "work" } : null, siblings: list.map((path) => ({ path, mark: tab.marks[`${tab.root}/${path}`] })), index: i });
  }

  row(tab, t, list, i, pinned) {
    const path = list[i], slash = path.lastIndexOf("/"), mark = tab.marks[`${tab.root}/${path}`];
    const color = mark ? this.tree.tint(t, mark) : t.foreground;
    return h_flex().id(`vr-${i}`).h(36).flex_none().px(8).gap(8).items_center().rounded(7).cursor_pointer().hover((s) => s.bg(t.hover))
      .tooltip(`${tab.root}/${path}`).on_click(() => this.open(tab, list, i))
      .child(div().w(14).flex_none().text_color(pinned ? t.ansi3 : t.dim).child(pinned ? "★" : "·"))
      .child(v_flex().flex_1().min_w(0)
        .child(div().truncate().text_color(color).child(path.slice(slash + 1)))
        .child(div().truncate().text_size(11).text_color(t.dim).child(slash < 0 ? "/" : path.slice(0, slash))))
      .child(div().id(`vr-x-${i}`).size(22).flex_none().flex().items_center().justify_center().rounded(5).text_color(t.dim).hover((s) => s.bg(t.selected).text_color(t.foreground))
        .tooltip(pinned ? "Unpin" : "Remove from recent")
        .on_click((e, cx) => { updateMarks(tab.root, (m) => (pinned ? { ...m, pins: togglePin(m.pins, path) } : { ...m, recent: m.recent.filter((p) => p !== path) })); cx.stop_propagation(); cx.notify(); })
        .child("✕"));
  }

  render(tab, t) {
    const m = marksOf(tab.root), recent = m.recent.filter((p) => !m.pins.includes(p)), list = [...m.pins, ...recent];
    const head = (text) => div().flex_none().px(8).pt(8).pb(2).text_size(11).text_color(t.dim).child(text);
    const body = v_flex().id("vf-recent").flex_1().min_h(0).overflow_y_scrollbar().p(6);
    if (!list.length) return body.child(div().p(8).text_size(12).text_color(t.dim).child("Files you open appear here. Pin one with ☆ in the file popup."));
    if (m.pins.length) body.child(head("Pinned")).children(m.pins.map((_p, i) => this.row(tab, t, list, i, true)));
    if (recent.length) body.child(head("Recent")).children(recent.map((_p, i) => this.row(tab, t, list, m.pins.length + i, false)));
    return body;
  }
}
