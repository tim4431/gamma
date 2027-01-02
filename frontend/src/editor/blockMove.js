import { longestMs, reducedMotion } from "../shared/ui/motion.js";
import { adjacentRows } from "./noteLayout.js";

const landing = new WeakMap();

// ListMotion already knows how far along the glide is. Follow it even
// when the selected row moves with a whole group of children.
function remainingGlide(wrap) {
  const item = wrap.closest("[data-moving]");
  const glide = item?.getAnimations().find((a) => a.id === "list-move");
  return glide ? Math.max(0, glide.effect.getComputedTiming().endTime - (glide.currentTime || 0)) : 0;
}

// Hold the tint through the move, then fade to the live focus or selection.
// A new command supersedes the last landing in this pane only.
export function flashMovedBlocks(list, ids) {
  if (!list || !ids.length || document.hidden) return;
  const active = landing.get(list) || new Set();
  for (const previous of active) previous.cancel();
  active.clear();
  landing.set(list, active);
  const still = reducedMotion();
  const moved = new Set(ids);
  const rows = ids.length === 1
    ? list.querySelectorAll(`.blockRowWrap[data-block-id="${CSS.escape(ids[0])}"]`)
    : list.querySelectorAll(".blockRowWrap[data-block-id]");
  for (const wrap of rows) {
    if (!moved.has(wrap.dataset.blockId)) continue;
    const row = wrap.querySelector(":scope > .blockRow");
    if (!row?.animate) continue;
    const tint = row.animate([{ backgroundColor: "color-mix(in srgb, var(--accent) 30%, transparent)", offset: 0 }], {
      id: "blockMove", delay: still ? 0 : remainingGlide(wrap), fill: "backwards",
      duration: 320, easing: still ? "steps(1, end)" : "ease-out",
    });
    active.add(tint);
    tint.onfinish = tint.oncancel = () => active.delete(tint);
  }
}

// Only rows between the old slot and the new one move by a line. Walk
// from the gap and skip each note's contents, even in a very long tree.
function displacedRows(list, gap, down, limit) {
  const rows = [];
  for (const wrap of adjacentRows(list, gap, down)) {
    const box = wrap.getBoundingClientRect();
    if (down ? box.top >= limit - 0.5 : box.bottom <= limit + 0.5) break;
    rows.push(wrap);
    if (rows.length >= 60) return [];
  }
  return rows;
}

// Lay the real slot out immediately. Only the contents slide, leaving
// grip columns, pointer targets and the coordinates used for drop intact.
export function openDropGap(list, gap, oldTop, lastChange) {
  if (reducedMotion() || document.hidden) return;
  const tokens = getComputedStyle(list);
  const duration = longestMs(tokens.getPropertyValue("--dur-fast"));
  // Moving across several rows quickly should not queue a wave of glides.
  if (!duration || performance.now() - lastChange < duration) return;
  const box = gap.getBoundingClientRect();
  if (Math.abs(box.top - oldTop) < 0.5) return;
  const pane = list.getBoundingClientRect();
  if (box.bottom <= pane.top || box.top >= pane.bottom) return;
  const down = box.top < oldTop;
  const limit = down ? Math.min(pane.bottom, oldTop + box.height) : Math.max(pane.top, oldTop);
  const rows = displacedRows(list, gap, down, limit);
  if (!rows.length) return;
  const timing = { id: "block-drop-shift", duration, easing: tokens.getPropertyValue("--ease-out").trim() || "ease-out" };
  const delta = (down ? -box.height : box.height) / (gap.currentCSSZoom || 1);
  const slides = rows.map((row) => row.animate([
    { translate: `0 ${delta}px`, pointerEvents: "none" },
    { translate: "0 0", pointerEvents: "none" },
  ], timing));
  // Uncover the slot as the neighbouring text clears it.
  slides.push(gap.animate([
    { clipPath: down ? "inset(0 0 100%)" : "inset(100% 0 0)" },
    { clipPath: "inset(0)" },
  ], timing));
  return () => { for (const slide of slides) slide.cancel(); };
}
