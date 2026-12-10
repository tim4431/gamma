// Scrolling boxes, as a press or a move of the content asks about them.

// The box that scrolls `el` vertically: its nearest ancestor that scrolls and
// has more to show, else null (the page itself scrolls). `overflowing: false`
// takes a box that scrolls even while it has nothing more to show yet.
export function scrollingAncestor(el, { overflowing = true } = {}) {
  for (let box = el?.parentElement; box; box = box.parentElement) {
    const oy = getComputedStyle(box).overflowY;
    if ((oy === "auto" || oy === "scroll") && (!overflowing || box.scrollHeight > box.clientHeight)) return box;
  }
  return null;
}

// A press on the scrollbar of the element it lands on: past that element's
// client box, on a side it overflows. An inline element has no client box
// and overflows nothing.
export function onScrollbar(event) {
  const el = event.target;
  if (!el || typeof el.getBoundingClientRect !== "function") return false;
  const box = el.getBoundingClientRect();
  const x = event.clientX - box.left - el.clientLeft, y = event.clientY - box.top - el.clientTop;
  return (el.scrollHeight > el.clientHeight && x >= el.clientWidth) || (el.scrollWidth > el.clientWidth && y >= el.clientHeight);
}
