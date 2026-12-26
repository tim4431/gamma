// What the person points with, asked in one place (docs/dev/ui-design.md,
// "One behaviour for mouse and finger"). Feature code does not branch on a
// device: a gesture goes through shared/ui/press.js and a size or a reveal
// through CSS. These three answers are for what neither can decide, and
// html[data-hover] (below) is what a reveal in CSS reads.

let last = "mouse";
// Whether the pointer in use hovers: a mouse pressed or moved last, not a
// finger or a pen.
let hovering = true;
const hoverQuery = typeof window !== "undefined" ? window.matchMedia?.("(hover: hover)") ?? null : null;

// html[data-hover]: "hover" where the device hovers and the pointer in use
// does, else "none" (a tablet, a phone, or a touch laptop whose last press
// was a finger or a pen). No media query can say the last: a touch laptop
// answers (hover: hover) for its trackpad while a finger presses. A control
// hidden until its row is hovered is hidden under [data-hover=hover] and
// shown at rest under [data-hover=none] (ui-design.md "Sizes and reveals").
function markHover() {
  if (typeof document === "undefined") return;
  const value = hoverQuery?.matches && hovering ? "hover" : "none";
  if (document.documentElement.dataset.hover !== value) document.documentElement.dataset.hover = value;
}

if (typeof window !== "undefined") {
  window.addEventListener("pointerdown", (e) => {
    last = e.pointerType || "mouse";
    hovering = last === "mouse";
    markHover();
  }, { capture: true, passive: true });
  // A mouse that moves hovers again, before any press. A layout change
  // under a resting cursor moves nothing (no movementX or movementY).
  window.addEventListener("pointermove", (e) => {
    if (hovering || e.pointerType !== "mouse" || !(e.movementX || e.movementY)) return;
    hovering = true;
    markHover();
  }, { capture: true, passive: true });
  hoverQuery?.addEventListener?.("change", markHover);
  markHover();
}

// html[data-scrollbar="room"]: scroll bars take room in their scroller
// (Windows, Linux, a Mac with a mouse) rather than lie over it, asked of a
// scroller out of sight before the app's first render. app.css draws the bar
// itself there; no query in CSS can say it.
function markScrollbars() {
  const probe = document.createElement("div");
  probe.style.cssText = "position:fixed;width:50px;height:50px;overflow:scroll;visibility:hidden";
  document.body.append(probe);
  if (probe.offsetWidth > probe.clientWidth) document.documentElement.dataset.scrollbar = "room";
  probe.remove();
}
if (typeof document !== "undefined" && document.body?.append) markScrollbars();

// The pointer of the last press: "mouse", "touch" or "pen". A `click` does
// not say which everywhere, so a click handler asks here.
export const lastPointer = () => last;

// Text is typed on an on-screen keyboard: the primary pointer is coarse (a
// tablet, a phone), or the last press was a finger or a pen (a touch laptop,
// whose primary pointer is its trackpad). Return is then a line break's
// only key, and Tab and the Ctrl chords are missing.
export const touchTyping = () => !!globalThis.matchMedia?.("(pointer: coarse)").matches || last !== "mouse";

// The device has a touch screen at all, whatever is in use right now: what
// decides whether a finger-only control (the area-note toggle) is offered.
export const touchScreen = () => (globalThis.navigator?.maxTouchPoints || 0) > 0;
