// The order a page's suggestions are stepped through, and the one cursor the
// steps start from (docs/dev/ai.md "Reviewing changes"): the page header's
// Previous and Next (editor/ReviewMode.jsx) and the code view's strip
// (documents/viewers/FileReviewStrip.jsx) step from the same place, which is
// the last suggestion either landed on (or a jump from a chat card or the
// folder dialog did, app/App.jsx landOnChange), or, once the reader moves
// the caret in the code view, the caret. Client-only, per tab, per page.
//
// Each suggestion has a position `[section, index]`:
// section 0 for the notes the page's tree holds (index: their tree order),
// 1 for notes the tree does not hold, 2 for the hunks of the page's file
// (index: their line). A hunk has a third entry, its key, to keep its
// place among hunks on the same line even after it is decided. Pure but
// for the cursor's small store and its hook. tests/reviewOrder.test.mjs
// runs it in node.
import { useSyncExternalStore } from "react";
import { t } from "../shared/i18n/i18n.js";
import { deletedAt } from "./reviewChanges.js";

const NOTES = 0, LOOSE = 1, FILE = 2;

// The page's suggestions (their keys, `ids`, the blocks they draw on) in
// the order its tree holds them, depth first, a deleted note's among its
// parent's notes at its place; one the tree does not hold (its parent went
// too) after them, then the hunks of the page's file (type "file") by line.
// `changes`: the store's changes by key. Each item is `{key, pos}`.
export function inTreeOrder(blocks, rootId, ids, changes) {
  if (!ids.length) return [];
  const wanted = new Set(ids);
  const deleted = new Map(); // parent → its deleted notes' changes
  for (const id of ids) {
    const c = changes.get(id);
    if (c?.type === "delete") deleted.set(c.parentId, [...(deleted.get(c.parentId) || []), c]);
  }
  const out = [];
  const walk = (list, parent) => {
    const at = new Map(); // index among `list` → the deleted notes before it
    for (const c of (deleted.get(parent) || []).sort((a, b) => (a.position > b.position ? 1 : -1))) {
      const i = deletedAt(list, c);
      at.set(i, [...(at.get(i) || []), c.blockId]);
    }
    list.forEach((b, i) => {
      out.push(...(at.get(i) || []));
      if (wanted.has(b.id)) out.push(b.id);
      walk(b.children || [], b.id);
    });
    out.push(...(at.get(list.length) || []));
  };
  walk(blocks || [], rootId);
  const placed = new Set(out);
  const rest = ids.filter((id) => !placed.has(id));
  const loose = rest.filter((id) => changes.get(id)?.type !== "file");
  return [
    ...out.map((key, i) => ({ key, pos: [NOTES, i] })),
    ...loose.map((key, i) => ({ key, pos: [LOOSE, i] })),
    ...fileOrder(rest.map((id) => changes.get(id)).filter((c) => c?.type === "file")),
  ];
}

function comparePos(a, b) {
  const x = a[2] ?? "", y = b[2] ?? "";
  return a[0] - b[0] || a[1] - b[1] || (x < y ? -1 : x > y ? 1 : 0);
}

// The hunks of a page's file (the store's changes of type "file") in line
// order, hunks at one line by key, each `{key, pos}`.
export function fileOrder(hunks) {
  return hunks.map((c) => ({ key: c.blockId, pos: [FILE, Number(c.line) || 0, c.blockId] }))
    .sort((a, b) => comparePos(a.pos, b.pos));
}

// A caret outside any hunk comes before the hunks on its line.
export const caretCursor = (line) => ({ key: "", pos: [FILE, line, ""] });

export function cursorIndex(order, cursor) {
  return cursor?.key ? order.findIndex((item) => item.key === cursor.key) : -1;
}

// A zero-width space makes the live region announce the same words again.
export function wrapNote(delta, was) {
  const note = delta > 0 ? t("Back at the first suggestion") : t("At the last suggestion");
  return was.endsWith("\u200b") ? note : note + "\u200b";
}

// One step of `delta` (1 Next, -1 Previous) through `order` from `cursor`
// ({key, pos} or null): {key, index, wrapped}, or null when the order is
// empty. A cursor whose key is in the order steps by index; one whose key
// is gone (decided here or elsewhere) or names a caret steps by position:
// Next to the first suggestion at or after it, so a decided note's
// successor, which now has its index, is not passed; Previous to the last
// one before it. Past either end it wraps around (`wrapped`). The code
// view's strip steps its drawn heads so, each at `[0, offset]`
// (documents/viewers/useHeadSteps.js).
export function stepFrom(order, cursor, delta) {
  const n = order.length;
  if (!n) return null;
  const at = (index, wrapped = false) => ({ key: order[index].key, index, wrapped });
  const i = cursorIndex(order, cursor);
  if (i >= 0) {
    const j = i + delta;
    return j < 0 ? at(n - 1, true) : j >= n ? at(0, true) : at(j);
  }
  if (!cursor?.pos) return at(delta > 0 ? 0 : n - 1);
  if (delta > 0) {
    const j = order.findIndex((item) => comparePos(item.pos, cursor.pos) >= 0);
    return j < 0 ? at(0, true) : at(j);
  }
  const j = order.findLastIndex((item) => comparePos(item.pos, cursor.pos) < 0);
  return j < 0 ? at(n - 1, true) : at(j);
}

// The cursor's store: page id → {key, pos}.
const cursors = new Map();
const listeners = new Set();
const notify = () => { for (const fn of listeners) fn(); };

export function setReviewCursor(pageId, cursor) {
  if (!pageId) return;
  if (cursor) cursors.set(pageId, cursor);
  else cursors.delete(pageId);
  notify();
}

export const reviewCursor = (pageId) => cursors.get(pageId) || null;

// The position of the cursor's suggestion once an order holds it (a jump
// from a chat card names its key alone), kept for the step after it is
// decided; no one is told, as nothing they draw changes.
export function placeReviewCursor(pageId, key, pos) {
  const cursor = cursors.get(pageId);
  if (cursor?.key === key && (!cursor.pos || comparePos(cursor.pos, pos))) cursors.set(pageId, { key, pos });
}

const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

export function useReviewCursor(pageId) {
  return useSyncExternalStore(subscribe, () => cursors.get(pageId) || null);
}
