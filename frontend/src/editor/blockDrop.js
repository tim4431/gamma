// BlockDropIndicator draws the target. Only a change of temporary folds
// reaches the tree. A preview carries the placement insertBlocks will use. An
// object in the text has {targetId, inside, offset, rect} instead.
// What a drop does is read from BlockTree.jsx's `_dragState.dropTarget`:
// hiding the preview (a dragleave, the window's drop) leaves that set,
// so a drop right after a leave still lands where the preview was.
import { useSyncExternalStore } from "react";
import { sameObject } from "../shared/lib/keepIfSame.js";
import { findBlock, insertBlocks, removeBlocks, sameShape } from "../shared/model/blockModel.js";
import { selectionRoots } from "./blockSelection.js";

let shown = null;
let leaveTimer = null;
const subscribers = new Set();

// Compare placements and anchor elements (or an object's rectangle)
// field by field. Repeated dragovers keep the same mounted preview.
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
  // The preview at `target`, null hiding it; cancel any pending hide.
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

// Let a grip pause over a closed row to reach its children. Keep the
// temporary path open as the grip travels down it, including across the
// gap beside a child. A cancel can then forget the path in one go without
// touching anyone's fold settings, focus or undo history.
export function watchDropFolds(lookup, render) {
  let open = new Set();
  let timer, pane;
  function stopWaiting() {
    clearTimeout(timer);
    pane?.removeEventListener("scroll", wait);
    pane = null;
  }
  function wait() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      stopWaiting();
      const target = blockDrop.get();
      const id = target?.placement?.id;
      if (!target?.anchor?.parent?.isConnected || !lookup(id)?.children?.length) return;
      open = new Set(open).add(id);
      render(open);
    }, 600);
  }
  const unsubscribe = blockDrop.subscribe(() => {
    stopWaiting();
    const target = blockDrop.get();
    const placement = target?.anchor && target.placement;
    if (open.size) {
      const keep = new Set();
      for (let row = placement && lookup(placement.id); row; row = lookup(row.parentId)) {
        if (open.has(row.id)) keep.add(row.id);
      }
      if (keep.size !== open.size) render(open = keep);
    }
    if (placement?.type !== "child" || open.has(placement.id)) return;
    const row = target.anchor.parent;
    if (!row?.querySelector('.collapseBtn[aria-expanded="false"]')) return;
    pane = row.closest(".blockList");
    pane?.addEventListener("scroll", wait);
    wait();
  });
  return () => { stopWaiting(); unsubscribe(); };
}

// Reserve both edges and the whole gutter for sorting. Enter the middle
// of the text to nest. A few pixels of slack keep the preview steady when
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

// A first-child preview can stand between a row and its fold.
function parentRow(el) {
  const prev = el.closest(".blockFold")?.previousElementSibling;
  return prev?.classList.contains("blockDropPreview") ? prev.previousElementSibling : prev;
}
function branchEnd(row) {
  let fold = row.nextElementSibling;
  if (fold?.classList.contains("blockDropPreview")) fold = fold.nextElementSibling;
  return fold?.classList.contains("blockFold") ? fold : row;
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
    if (branchEnd(rows[mid]).getBoundingClientRect().bottom <= y) lo = mid + 1;
    else hi = mid;
  }
  return rows[lo];
}

function notePreview(byId, grip, row, zone) {
  const dest = blockDestination(byId, grip.ids, row.dataset.blockId, zone);
  if (!dest) return null;
  const edge = zone === "after" ? branchEnd(row) : row;
  const parent = zone === "child" ? row : parentRow(row);
  return { ...dest, anchor: { edge, parent }, previewText: grip.text };
}

// Between a leaf and its next sibling the same gap can take a sibling
// or a child. Use relative motion so that merely entering the new slot
// doesn't change the target, wherever in the text the pointer started.
function overPreview(byId, grip, gap, x) {
  const prev = gap.previousElementSibling;
  if (!prev?.matches(".sortableBlockWrap[data-block-id]") || branchEnd(prev) !== prev) return shown;
  grip.gapX ??= x;
  const child = shown.placement.type === "child";
  if (child ? x > grip.gapX - 16 : x < grip.gapX + 16) return shown;
  const next = notePreview(byId, grip, prev, child ? "after" : "child");
  if (!next) return shown;
  grip.gapX = x;
  return next;
}

export function rowDropTarget(e, block, byId, grip, gapAt) {
  const { clientX: x, clientY: y, currentTarget: el } = e;
  const ids = grip?.ids;
  // The preview opens a real gap. When it slides under the pointer its
  // background belongs to the list, not the row it just pushed away.
  if (!block && grip && shown?.anchor) {
    const { edge } = shown.anchor;
    const gap = shown.placement.above ? edge.previousElementSibling : edge.nextElementSibling;
    if (gap?.classList.contains("blockDropPreview")) {
      const box = gap.getBoundingClientRect();
      if (y >= box.top && y < box.bottom) return overPreview(byId, grip, gap, x);
    }
  }
  if (grip) grip.gapX = null;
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
  if (grip) return notePreview(byId, grip, row, zone);
  const dest = blockDestination(byId, null, row.dataset.blockId, zone);
  if (!dest) return null;
  const caret = row.querySelector(".blockRow > :first-child").getBoundingClientRect();
  return { ...dest, rect: {
    top: zone === "before" ? box.top : zone === "child" ? box.bottom : branchEnd(row).getBoundingClientRect().bottom,
    left: caret.left + caret.width / 2, right: window.innerWidth - box.right,
    "--branch-width": `${box.width}px`,
  } };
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
