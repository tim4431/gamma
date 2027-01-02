// Both window and page tabs follow a captured pointer. Preview while
// moving and commit only on release. A cancelled drag still owns the
// release so its click cannot activate a tab.
import { HOLD_SLOP, swallowClick } from "./press.js";

// Re-evaluate the drop after scrolling even if the pointer stayed still.
function advanceStrip(strip, x, track) {
  if (!strip || strip.scrollWidth <= strip.clientWidth) return;
  // Page tabs sit inside ListMotion, whose wrapper has no box.
  const first = strip.querySelector("[data-window], [data-tab-index]:not([data-leaving])");
  if (!first) return;
  const box = strip.getBoundingClientRect();
  const step = first.getBoundingClientRect().width;
  const edge = Math.min(20, step / 3);
  const dir = x < box.left + edge ? -1 : x > box.right - edge ? 1 : 0;
  if (!dir) return;
  const start = strip.scrollLeft;
  return setTimeout(() => {
    strip.scrollLeft = start + dir * step;
    if (strip.scrollLeft !== start) track();
  }, 280);
}

export function trackTabDrag(e, handle, { strip, preview, clear, commit }) {
  const { pointerId, clientX, clientY } = e;
  const controller = new AbortController();
  const { signal } = controller;
  let dragging = false, cancelled = false, scroll;
  try { handle.setPointerCapture(pointerId); } catch {}
  function track(ev) {
    if (ev.pointerId !== pointerId || cancelled || signal.aborted) return;
    const x = ev.clientX, y = ev.clientY;
    if (!dragging && Math.hypot(x - clientX, y - clientY) < HOLD_SLOP) return;
    const hit = document.elementFromPoint(x, y);
    clearTimeout(scroll);
    scroll = advanceStrip(hit?.closest(strip), x, () => track(ev));
    preview(hit, x, y, !dragging);
    dragging = true;
  }
  function key(ev) {
    if (ev.key !== "Escape" || !dragging) return;
    ev.stopPropagation();
    cancelled = true;
    clearTimeout(scroll);
    clear();
  }
  function end(ev) {
    if (signal.aborted || (ev?.pointerId != null && ev.pointerId !== pointerId)) return;
    controller.abort();
    clearTimeout(scroll);
    try { handle.releasePointerCapture(pointerId); } catch {}
    if (dragging && !cancelled) clear();
    if (dragging && ev?.type === "pointerup") {
      swallowClick();
      if (!cancelled) commit();
    }
  }
  window.addEventListener("pointermove", track, { signal });
  for (const type of ["pointerup", "pointercancel", "blur"]) window.addEventListener(type, end, { signal });
  window.addEventListener("keydown", key, { signal, capture: true });
  handle.addEventListener("lostpointercapture", end, { signal });
  return end;
}
