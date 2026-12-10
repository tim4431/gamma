// Which press opens a note's editor (docs/dev/ui-design.md, "Block editor
// interactions"). By default the first: a press on a note's rendered view
// opens its editor at the pressed character. With "Open a note with:
// Double-click" (the account's `doubleClickEdits`, Settings → Reading &
// editing › Notes) and a mouse, a press only selects, as in any page of
// text, and the second press of a double-click opens it. A finger's or a
// pen's tap still opens on the first: a double tap is no gesture to ask for
// there, and a tap selects nothing.
//
// The second press opens what the first one recorded, wherever it lands.
// The first press may close another note's editor (focus leaves it), and
// that note's source is often much taller than its rendered view: the
// pressed note moves before the second press. The record holds the place
// the first press mapped to, in the layout the person saw, and the editor
// brings that line back under the pointer as it opens (keepUnderPointer).

import { lastPointer } from "../shared/lib/pointer.js";

export const opensOnSecond = (doubleClickEdits) => !!doubleClickEdits && lastPointer() === "mouse";

// The first press of the click sequence now going: { open, el }.
let first = null;

// Whether `target` is in the note whose first press is waiting for its
// second: that press's click is the note's (a view of the page leaves its
// page as it is for it, PagePane).
export const awaitsSecond = (target) => !!first && first.el.contains(target);

// A first press that opens `el`'s editor on the second: `open()` opens it.
// A press that is itself the second or later of a sequence records nothing.
export function recordFirst(e, open, el) {
  watch();
  if (e.detail <= 1) first = { open, el };
}

// The click and the dblclick that end the second press: nothing under the
// pointer answers them either. Only those of this sequence (`detail` 2 or
// more), until the next press.
let swallowing = false;
const swallow = (e) => { if (swallowing && e.detail >= 2) e.stopPropagation(); };

function watch() {
  if (watch.on || typeof window === "undefined") return;
  watch.on = true;
  // Ahead of every handler of the press, so nothing else answers it: the
  // first press may have moved another note under the pointer, and a
  // picture there would be selected, a diagram's source opened.
  window.addEventListener("mousedown", (e) => {
    const f = first;
    first = null;
    swallowing = false;
    if (!f || e.button !== 0 || e.detail < 2) return;
    // a control's own second click; a note gone from the screen meanwhile
    // (a narrow window's notes panel closed by a highlight's jump)
    if (e.target?.closest?.("button, a, input, textarea, select")) return;
    if (!f.el.isConnected || !f.el.getClientRects().length) return;
    e.preventDefault(); // no word selected under the pointer
    e.stopPropagation();
    swallowing = true;
    f.open();
  }, true);
  window.addEventListener("click", swallow, true);
  window.addEventListener("dblclick", swallow, true);
}
