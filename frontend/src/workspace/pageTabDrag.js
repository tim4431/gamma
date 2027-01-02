// One preview shared by the source strip, the destination and the pane
// bodies. The layout and the synced tab list only change on release.
import { useSyncExternalStore } from "react";
import { sameJson } from "../shared/lib/keepIfSame.js";
import { lastPointer } from "../shared/lib/pointer.js";
import { trackTabDrag } from "../shared/ui/tabDrag.js";
import { dropZoneAt, groupById, groupsOf, tabDropZone } from "./tabLayout.js";
import { isDragged, moveInStrip } from "./stripGroups.js";

let current = null;
const listeners = new Set();
const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
function show(next) {
  if (sameJson(current, next)) return;
  current = next;
  for (const fn of listeners) fn();
}
export const useTabDrag = () => useSyncExternalStore(subscribe, () => current, () => null);

const ITEM = "[data-tab-index]:not([data-leaving])";
const itemOf = (el) => el?.closest(ITEM);
const keyOf = (el) => el.dataset.stripGroup ? { group: el.dataset.stripGroup } : el.dataset.motionKey;

function dropAt(hit, x, y, from, dragged, tabs, layout) {
  const strip = hit?.closest("[data-tab-strip]");
  if (strip?.dataset.tabStrip === from) {
    const item = itemOf(hit);
    if (!item) {
      // The padding above a tab and the gaps between tabs are not the end.
      const items = strip.querySelectorAll(ITEM);
      if (!items.length || x <= items[items.length - 1].getBoundingClientRect().right) return null;
    }
    const over = item ? keyOf(item) : null;
    const next = moveInStrip(tabs, dragged, over);
    if (!next) return null;
    // A chip carries a whole run. Mark the gap before the first tab
    // after that run, in the order the strip is still displaying.
    const last = next.findLastIndex((tab) => isDragged(tab, dragged));
    const index = last + 1 === next.length ? tabs.length : tabs.findIndex((tab) => tab.id === next[last + 1].id);
    return { to: from, over, index };
  }
  if (!layout || typeof dragged !== "string") return null;
  // While split, the original top strip is vacant. With two panes
  // there is an unambiguous destination for a tab brought back there.
  if (hit?.closest("[data-tab-return]")) {
    const panes = groupsOf(layout);
    return panes.length === 2 ? { to: panes.find((g) => g.id !== from).id, zone: "center", back: true } : null;
  }
  const head = strip?.dataset.tabStrip || hit?.closest("[data-tab-head]")?.dataset.tabHead;
  if (head) {
    if (head === from) return null;
    // A gap or the padding above a tab belongs to the nearest insertion
    // point. Only space beyond the last visible tab appends.
    const item = strip && (itemOf(hit) || [...strip.querySelectorAll(ITEM)].find((el) => x < el.getBoundingClientRect().right));
    let index = groupById(layout, head)?.tabs.length;
    if (item) {
      const b = item.getBoundingClientRect();
      index = Number(item.dataset.tabIndex) + Number(!item.dataset.stripGroup && x >= b.left + b.width / 2);
    }
    return { to: head, zone: "center", index };
  }
  const body = hit?.closest("[data-tab-body]");
  if (!body) return null;
  const to = body.dataset.tabBody;
  const zone = tabDropZone(layout, from, to, dropZoneAt(body.getBoundingClientRect(), x, y));
  return zone && { to, zone };
}

export function dragPageTab(e, from, tabs, onReorder, moves) {
  if (e.button !== 0 || !e.isPrimary || lastPointer() !== "mouse" || e.target.closest("button")) return;
  const item = itemOf(e.target);
  if (!item) return;
  const dragged = keyOf(item);
  let drop;
  function preview(hit, x, y) {
    drop = dropAt(hit, x, y, from, dragged, tabs, moves?.layout);
    show({ from, key: item.dataset.motionKey, page: typeof dragged === "string" && !!moves, drop });
  }
  function commit() {
    if (!drop) return;
    const { to, zone, index, over } = drop;
    if (!zone) onReorder(dragged, over);
    else if (zone === "center") moves.move(dragged, to, index);
    else if (to === from && tabs.length === 1) {
      // The paper stays in its group. Put the library opposite the
      // highlighted half so the paper lands under the pointer.
      const opposite = { right: "left", left: "right", top: "bottom", bottom: "top" };
      moves.split(to, opposite[zone], null, dragged);
    } else moves.split(to, zone, dragged);
  }
  return trackTabDrag(e, item, { strip: "[data-tab-strip]", preview, clear: () => show(null), commit });
}
