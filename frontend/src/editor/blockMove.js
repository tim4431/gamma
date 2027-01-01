import { reducedMotion } from "../shared/ui/motion.js";

// Called after the rows mount in their new positions. Fade back to the
// live hover, focus or selection colour. A repeated move restarts only
// this tint, leaving ListMotion's movement and the editor alone.
export function flashMovedBlocks(list, ids) {
  if (!list || !ids.length || document.hidden) return;
  const still = reducedMotion();
  const moved = new Set(ids);
  const rows = ids.length === 1
    ? list.querySelectorAll(`.blockRowWrap[data-block-id="${CSS.escape(ids[0])}"]`)
    : list.querySelectorAll(".blockRowWrap[data-block-id]");
  for (const wrap of rows) {
    if (!moved.has(wrap.dataset.blockId)) continue;
    const row = wrap.querySelector(":scope > .blockRow");
    if (!row?.animate) continue;
    for (const a of row.getAnimations()) if (a.id === "blockMove") a.cancel();
    row.animate([{ backgroundColor: "color-mix(in srgb, var(--accent) 30%, transparent)", offset: 0 }], {
      id: "blockMove", duration: still ? 320 : 600, easing: still ? "steps(1, end)" : "ease-out",
    });
  }
}
