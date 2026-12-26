// The keyboard in the library (docs/dev/ui-design.md "Keyboard focus"): the
// listing and each strip of cards is one stop in the tab order, and the
// arrows, Home and End move among its items, the elements with a
// `data-item`, its key there. The item they land on is selected, as by a
// click; in Select mode they only go past, and Space picks. Enter opens. An
// item's menu (the menu key: the browser's own contextmenu) has what else
// it can do, so its pin, flags and "⋯" are no stops.
import { useLayoutEffect, useRef, useState } from "react";

const elementsOf = (group) => [...group.querySelectorAll("[data-item]")];

// The card a line up (`way` -1) or down (1) from `card`, the nearest on that
// line: its place in `els`, or -1. Lines differ in length: with a filter the
// matches stand on their own.
function acrossLine(els, card, way) {
  const beyond = els.filter((el) => (el.offsetTop - card.offsetTop) * way > 0);
  const top = beyond.at(way > 0 ? 0 : -1)?.offsetTop;
  const off = (el) => Math.abs(el.offsetLeft - card.offsetLeft);
  return els.indexOf(beyond.filter((el) => el.offsetTop === top).sort((a, b) => off(a) - off(b))[0]);
}

// `items` are the group's, in order ({kind, id, key}; "search", the offer
// to search past the filter, has a key alone and `onSearch`), `scope` which
// they are (another one is another list, begun at its first), `cards`
// whether they stand side by side, `strip` CardStrip's. {stop: the key of
// the item in the tab order, groupProps: the group element's}.
export function useItemKeys({ library, items, scope = "", cards = false, strip = "", onSearch }) {
  const { actions, selecting } = library;
  const recent = strip === "recent"; // its cards open, and are not selected
  const [active, setActive] = useState("");
  const at = items.findIndex((item) => item.key === active);
  const group = useRef(null); // the group's element while the keys are in it, not a press's focus
  const drawn = useRef({ scope, at });

  function onKeyDown(e) {
    const item = items.find((one) => one.key === e.target.dataset.item);
    if (!item || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const els = elementsOf(e.currentTarget), from = els.indexOf(e.target);
    const line = (way) => (cards ? acrossLine(els, e.target, way) : from + way);
    const to = { ArrowUp: line(-1), ArrowDown: line(1), Home: 0, End: els.length - 1,
      ...(cards ? { ArrowLeft: from - 1, ArrowRight: from + 1 } : {}) }[e.key];
    if (to !== undefined) {
      els[to]?.focus();
      if (items[to]?.kind && !recent && !selecting) actions.click(items[to].kind, items[to].id);
    } else if (e.key === "Enter" || (e.key === " " && (recent || !item.kind))) {
      if (item.kind) actions.open(item.kind, item.id); else onSearch();
    } else if (e.key === " ") actions.toggle(item.kind, item.id);
    else if (e.key === "Delete" && recent) actions.forget(item.id);
    else return;
    e.preventDefault();
    e.stopPropagation(); // App's own Enter opens the selection
  }

  // The focus stays in the group when the item it was on goes, on the one now
  // in its place, or stops being typed in, and when the group turns to other
  // items, a folder opened, on the first of them. An element taken away
  // fires no blur.
  useLayoutEffect(() => {
    const before = drawn.current;
    drawn.current = { scope, at: at < 0 ? before.at : at };
    if (!group.current || document.activeElement !== document.body) return;
    const to = before.scope !== scope ? 0 : Math.min(drawn.current.at, items.length - 1);
    elementsOf(group.current)[to]?.focus();
  });

  return { stop: items[Math.max(at, 0)]?.key || "", groupProps: {
    role: "listbox", "aria-multiselectable": true, onKeyDown,
    onFocus: (e) => { group.current = e.target.matches(":focus-visible") ? e.currentTarget : null; setActive(e.target.closest("[data-item]")?.dataset.item || ""); },
    // a press on another item while a name is typed in is that item's, so
    // the focus is nobody's to put back: where it lands says so again
    onBlur: () => { group.current = null; },
  } };
}
