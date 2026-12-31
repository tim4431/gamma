// Only BlockDropIndicator reads this store, so dragover never renders the
// tree. A row's preview carries the placement insertBlocks will use. An
// object in the text has {targetId, inside, offset, rect} instead.
// What a drop does is read from BlockTree.jsx's `_dragState.dropTarget`:
// hiding the line (a dragleave, the window's drop) leaves that set, so a
// drop right after a leave still lands where the line was.
import { useSyncExternalStore } from "react";
import { sameObject } from "../shared/lib/keepIfSame.js";
import { findBlock, insertBlocks, removeBlocks, sameShape } from "../shared/model/blockModel.js";
import { selectionRoots } from "./blockSelection.js";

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

// Reserve both edges and the whole gutter for sorting. Enter the middle
// of the text to nest. A few pixels of slack keep the guide steady when
// the pointer trembles on the way back across that boundary.
export function blockDropZone(x, y, textLeft, height, nesting = false) {
  const edge = Math.min(18, height * 0.3) - (nesting ? 2 : 0);
  if (x >= textLeft + (nesting ? 4 : 8) && y >= edge && y < height - edge) return "child";
  return y < height / 2 ? "before" : "after";
}

// Walk the path to the root in the page's existing index. In particular,
// never offer a move into one of the selected subtrees.
export function blockDestination(byId, ids, id, zone) {
  const row = byId.get(id);
  if (!row) return null;
  for (let b = row; ids && b; b = byId.get(b.parentId)) {
    if (ids.includes(b.id)) return null;
  }
  const child = zone === "child";
  return {
    placement: child ? { type: "child", id } : { type: "sibling", id, above: zone === "before" },
    depth: child ? row.depth + 1 : row.depth,
    parentId: child ? id : row.parentId,
  };
}

// A fold follows its parent row and contains exactly that row's descendants.
const parentRow = (el) => el.closest(".blockFold")?.previousElementSibling;
const caretBox = (row) => row.querySelector(".blockRow > :first-child").getBoundingClientRect();

function branchBottom(row) {
  const fold = row.nextElementSibling;
  return (fold?.classList.contains("blockFold") ? fold : row).getBoundingClientRect().bottom;
}

// A heading's margin belongs to the following row, the space under the
// tree to the last root. Search only the siblings of the gap the pointer
// hit. Measure whole branches so the side margins work at depth too.
function rowAtGap(list, target, y) {
  const group = target.classList.contains("blockChildren") ? target : list.querySelector(":scope > .listMotion");
  const rows = group?.querySelectorAll(":scope > .sortableBlockWrap[data-block-id]");
  if (!rows?.length) return null;
  let lo = 0, hi = rows.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (branchBottom(rows[mid]) <= y) lo = mid + 1;
    else hi = mid;
  }
  return rows[lo];
}

export function rowDropTarget(e, block, byId, ids, gapAt) {
  const { clientX: x, clientY: y, currentTarget: el } = e;
  const hit = block ? el : rowAtGap(el, e.target, y);
  if (!hit) return null;
  // The + sticks out into the previous indent. Walk left by grip columns
  // so a straight drag out of a deep branch can promote several levels.
  let row = hit;
  while (ids && x < row.querySelector(".dragHandle").getBoundingClientRect().left) {
    const parent = parentRow(row);
    if (!parent?.classList.contains("sortableBlockWrap")) break;
    row = parent;
  }
  const box = row.getBoundingClientRect();
  const half = y < box.top + box.height / 2 ? "before" : "after";
  let zone;
  if (gapAt) {
    // Objects keep their own middle zone and their original edge gesture.
    const edge = Math.min(14, Math.max(6, box.height * 0.3));
    const rendered = row.querySelector(".blockRendered");
    if (rendered && y - box.top > edge && box.bottom - y > edge) {
      const gap = gapAt(rendered, block.content || "", y);
      if (gap) {
        const { left, width } = rendered.getBoundingClientRect();
        return { targetId: block.id, inside: true, offset: gap.offset, rect: { top: gap.y, left, width } };
      }
    }
    zone = x > row.querySelector(".blockBody").getBoundingClientRect().left ? "child" : half;
  } else if (row !== hit) {
    zone = "after";
  } else if (!block) {
    // Empty space outside a row never nests, even in the right margin.
    zone = half;
  } else {
    const textLeft = row.querySelector(".blockBody").getBoundingClientRect().left;
    const nesting = shown?.placement?.type === "child" && shown.placement.id === row.dataset.blockId;
    zone = blockDropZone(x, y - box.top, textLeft, box.height, nesting);
  }
  const dest = blockDestination(byId, ids, row.dataset.blockId, zone);
  if (!dest) return null;

  // A sibling below follows the entire expanded branch. A first child
  // always precedes the old children, even over a folded note.
  const end = zone === "after" ? branchBottom(row) : box.bottom;
  const list = row.closest(".blockList").getBoundingClientRect();
  const caret = caretBox(row);
  const parent = zone === "child" ? row : parentRow(row);
  const p = parent?.querySelector(".blockRowWrap").getBoundingClientRect();
  const guide = parent === row ? caret : parent && caretBox(parent);
  return {
    ...dest,
    parentRect: p && { left: p.left - list.left, top: p.top - list.top, width: p.width, height: p.height,
      guideTop: guide.top + guide.height / 2 + 4 - list.top },
    bounds: { left: list.left, top: list.top, width: list.width, height: list.height },
    rect: {
      left: caret.left + caret.width / 2 - list.left,
      top: (zone === "before" ? box.top : end) - list.top,
      right: list.right - box.right,
    },
  };
}

// Recheck against the latest tree on release. If the destination vanished
// (including when removing the sources took it along), keep the whole tree.
export function moveDroppedBlocks(tree, ids, placement) {
  if (!ids?.length) return tree;
  // A concurrent move may have put one of the roots under another.
  if (ids.length > 1 && selectionRoots(tree, new Set(ids)).length !== ids.length) return tree;
  const moved = ids.map((id) => findBlock(tree, id));
  if (moved.some((b) => !b)) return tree;
  const remaining = removeBlocks(tree, ids);
  if (!findBlock(remaining, placement.id)) return tree;
  const next = insertBlocks(remaining, placement, moved);
  return sameShape(tree, next) ? tree : next;
}
