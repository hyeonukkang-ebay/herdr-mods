// Small UI helpers shared by tree.js and viewer.js.
import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { shared, setShared } from "herdr";
import { explainError } from "./lib.js";

/** Run async work with a fresh cx (a cx kept across an await goes stale and stops redrawing). */
export const bg = (cx, fn) => cx.spawn(async (cx) => { try { await fn(cx); } catch {} finally { cx.notify(); } });

export const clock = (ms) => (ms ? new Date(ms).toTimeString().slice(0, 8) : "–");
export const msg = (e) => explainError(String(e?.message ?? e));

export function button(id, label, t, onClick, tip) {
  const b = div().id(id).px(8).h(24).flex().items_center().justify_center().flex_none().rounded(6).cursor_pointer().text_size(12).text_color(t.muted)
    .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(onClick).child(label);
  return tip ? b.tooltip(tip) : b;
}

export function iconButton(id, icon, t, onClick, tip, lit = false) {
  return div().id(id).size(26).flex().items_center().justify_center().flex_none().rounded(6).cursor_pointer()
    .text_color(lit ? t.accent : t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(onClick).tooltip(tip)
    .child(svg(`mods/vdi-fs/${icon}.svg`).size(14));
}

/** A row of exclusive choices. items: [{key, label, badge?}]. */
export function segmented(id, items, active, onPick, t) {
  const row = h_flex().id(id).gap(2).items_center();
  for (const it of items) {
    const on = it.key === active;
    row.child(div().id(`${id}-${it.key}`).h(24).px(9).flex().items_center().gap(5).flex_none().rounded(6).cursor_pointer().text_size(12)
      .bg(on ? t.selected : t.background).text_color(on ? t.foreground : t.muted).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => onPick(it.key, cx)).child(it.label)
      .when(Boolean(it.badge), (el) => el.child(div().text_size(10).text_color(t.ansi3).child(String(it.badge)))));
  }
  return row;
}

export const MARK_COLOR = (t, mark) => (mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.ansi3);

/** shared-state key of the "reviewed" check marks in the Changes view: { "<root>|<scope>|<branch>": [paths] } */
export const REVIEW_KEY = "vdi-fs.reviewed";

/** shared-state key of pinned and recently opened files: { "<root>": { pins: [paths], recent: [paths] } } (paths only) */
export const MARKS_KEY = "vdi-fs.marks";
export const marksOf = (root) => ({ pins: [], recent: [], ...(shared(MARKS_KEY)?.[root] ?? {}) });
export function updateMarks(root, fn) { setShared(MARKS_KEY, { ...(shared(MARKS_KEY) ?? {}), [root]: fn(marksOf(root)) }); }
