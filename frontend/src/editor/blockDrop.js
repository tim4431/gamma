// The line that shows where a dragged note or object lands among the notes
// (App's onBlockDragOver over a row, BlockTree.jsx's open editor; drawn by
// shared/ui/Widgets.jsx BlockDropIndicator): a store only the line reads, so
// a dragover renders the line alone, and only when the line moves. The
// target is {targetId, above, depth, rect} beside a row, {targetId, inside,
// offset, rect} inside a block, or null with the line hidden. What a drop
// does is read from BlockTree.jsx's `_dragState.dropTarget`, not from here:
// hiding the line (a dragleave, the window's drop) leaves that set, so a
// drop right after a leave still lands where the line was.
import { useSyncExternalStore } from "react";
import { sameObject } from "../shared/lib/keepIfSame.js";

let shown = null;
let leaveTimer = null;
const subscribers = new Set();

// Two targets that draw the same line: the same fields, the rectangle read
// field by field (each dragover measures it afresh).
const sameField = (x, y) => x === y || (!!x && !!y && typeof x === "object" && typeof y === "object" && sameObject(x, y));
export const sameDropTarget = (a, b) => a === b || (!!a && !!b && sameObject(a, b, sameField));

function show(target) {
  clearTimeout(leaveTimer);
  leaveTimer = null;
  if (sameDropTarget(shown, target)) return;
  shown = target;
  for (const fn of subscribers) fn();
}

export const blockDrop = {
  // The line at `target`, null hiding it; a hide still waiting is dropped.
  show,
  // Hidden after a moment, unless a dragover shows it again first: the
  // next row's dragover follows a dragleave within a frame when the pointer
  // just crossed rows (and some engines give that leave no relatedTarget,
  // which would read as leaving the notes).
  hideSoon(ms = 80) {
    clearTimeout(leaveTimer);
    leaveTimer = setTimeout(() => show(null), ms);
  },
  get: () => shown,
  subscribe(fn) { subscribers.add(fn); return () => subscribers.delete(fn); },
};

export const useBlockDrop = () => useSyncExternalStore(blockDrop.subscribe, blockDrop.get, () => null);
