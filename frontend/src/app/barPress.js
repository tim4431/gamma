// Asking a configurable bar for its menu (app/BarMenu.jsx), the same way on
// every bar: a right-click or a held finger on one of its buttons or on the
// bar itself, and the menu key or Shift+F10 on a focused button.
//
// The bar's items are drawn in a BarItem each, which names it in the DOM
// (`data-bar-item`), so a press finds its item whatever the item is made of:
// Zoom's three buttons, a button with a popover hanging from it, a stand-in.
import React from "react";
import { isMenuKey, menuPress } from "../shared/ui/press.js";
import { menuAnchor } from "../shared/ui/placement.js";

// The wrapper of an item on a bar. It has no box of its own (`display:
// contents`, app.css .barItem): the bar lays out what is in it.
export function BarItem({ id, children }) {
  return React.createElement("span", { className: "barItem", "data-bar-item": id }, children);
}

// The item `el` is in, or null: what an item's popover or menu shows is not
// its button.
const barItemAt = (el) => (el?.closest?.(".popover, .ctxMenu") ? null : el?.closest?.("[data-bar-item]")?.dataset.barItem || null);

// The button drawn in `el`, by the same rule, or null: an item that applies
// may draw none (the sync pill on a page that is not published, one off the
// bar, whose popover may still hang there, one a narrow page header folds
// into its ⋯).
const buttonIn = (el) => [...el.querySelectorAll("button")].find((button) => button.getClientRects().length && !button.closest(".popover")) || null;

// The items drawn beside item `id` on the bar it stands on, itself among
// them where it is: what Move earlier and Move later go past. `el` is the
// button pressed, for an item that stands on several bars (a pane's
// buttons); a press elsewhere (a row of the Extensions menu) finds the item
// by its id.
export function drawnBeside(id, el) {
  const own = el?.closest("[data-bar-item]");
  const item = own?.dataset.barItem === id ? own : document.querySelector(`[data-bar-item="${CSS.escape(id)}"]`);
  return item ? [...item.parentElement.children].filter((x) => x.dataset.barItem && buttonIn(x)).map((x) => x.dataset.barItem) : [];
}

// The button after the item `el` is in, or null at the bar's end.
export function buttonAfter(el) {
  let next = el?.closest("[data-bar-item]")?.nextElementSibling;
  while (next && !buttonIn(next)) next = next.nextElementSibling;
  return next ? buttonIn(next) : null;
}

// The handlers the bar named `bar` spreads. `open` gets {bar, item, x, y,
// flipY?, el}, `item` null for the bar itself, `el` the button pressed.
// `space(el)` says whether a press on none of the items is the bar's; a
// control with a menu of its own (a tab, the translate button) answers
// first. The bar is no [data-press]: that would keep the text of the
// popovers it holds from being selected by a finger.
export function barPress(bar, open, space = () => false) {
  const ask = (at, place) => open({ bar, item: barItemAt(at), el: at.closest("button"), ...place });
  const { "data-press": _, ...press } = menuPress((e) => {
    e.preventDefault();
    // a held finger's press names the bar: the item is the one at its point
    const at = document.elementFromPoint(e.clientX, e.clientY) || e.target;
    ask(at, { x: e.clientX, y: e.clientY });
  });
  // a portal's events come up the React tree too: only what is in the bar
  const mine = (e) => !e.defaultPrevented && e.currentTarget.contains(e.target) && (!!barItemAt(e.target) || space(e.target));
  return {
    onContextMenu: (e) => { if (mine(e)) press.onContextMenu(e); },
    onPointerDown: (e) => { if (mine(e)) press.onPointerDown(e); },
    onKeyDown: (e) => {
      if (!isMenuKey(e)) return;
      const el = e.target.closest?.("button");
      if (!el || !mine(e) || el.closest('[data-press="menu"]')) return;
      e.preventDefault();
      ask(el, menuAnchor(el.getBoundingClientRect()));
    },
  };
}
