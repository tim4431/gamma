import { sameJson } from "../shared/lib/keepIfSame.js";
import { trackTabDrag } from "../shared/ui/tabDrag.js";
import { DOCK_SIDES } from "./dockLayout.js";

const contains = (b, x, y) => b && x >= b.left && y >= b.top && x < b.left + b.width && y < b.top + b.height;
const slotRect = (name) => document.querySelector(`[data-panel-id="slot-${name}"]`)?.getBoundingClientRect();
const paneElement = (id) => document.querySelector(`[data-dock-pane="${CSS.escape(id)}"]`);

// Only the edges of the document are targets. The middle is a safe place
// to let go. The visible guides and pointer hit tests share these bounds.
export function dockEdges({ left, top, width, height }) {
  const w = Math.min(width * 0.26, 240);
  const h = Math.min(height * 0.25, 160);
  return {
    left: { left, top, width: w, height: height - h },
    right: { left: left + width - w, top, width: w, height: height - h },
    bottom: { left, top: top + height - h, width, height: h },
  };
}

// The middle of another pane accepts tabs. The ends make a split.
// Within the same pane the body can only split off a single tab.
export function paneDrop(pane, id, whole, position, tab, after) {
  const { side, tabs } = pane;
  const same = tabs.includes(id);
  if (same && (whole || tabs.length === 1)) return null;
  if (tab || (!same && position >= 0.25 && position <= 0.75)) {
    const target = tab || tabs.at(-1);
    if (target === id) return null;
    if (same) {
      const index = tabs.indexOf(target) + Number(after);
      const from = tabs.indexOf(id);
      if (index === from || index === from + 1) return null;
    }
    return { side, target, tab: true, after: tab ? after : true, whole };
  }
  return { side, target: tabs.find((w) => w !== id), after: position >= 0.5, whole };
}

// A pane already sitting beside its neighbour would not move. Only
// offer a split or edge that changes their order, or separates a tab.
export function changesOrder(panes, source, zone) {
  if (!zone) return false;
  if (zone.tab || zone.side !== source.side || (!zone.whole && source.tabs.length > 1)) return true;
  const slot = panes.filter((p) => p.side === source.side);
  const at = slot.indexOf(source);
  if (!zone.target) return at !== (zone.after ? slot.length - 1 : 0);
  const target = slot.findIndex((p) => p.tabs.includes(zone.target));
  return target !== at + (zone.after ? -1 : 1);
}

function zoneAt(hit, panes, id, whole, x, y, edges) {
  const el = hit?.closest("[data-dock-pane]");
  const pane = el && panes.find((p) => p.id === el.dataset.dockPane);
  if (pane) {
    const header = hit.closest(".dockWindowHeader");
    if (header) {
      const tab = hit.closest("[data-window]");
      const b = tab?.getBoundingClientRect();
      return paneDrop(pane, id, whole, 0, tab?.dataset.window || pane.tabs.at(-1),
        !b || x >= b.left + b.width / 2 - 1);
    }
    const b = el.getBoundingClientRect();
    const pos = pane.side === "bottom" ? (x - b.left) / b.width : (y - b.top) / b.height;
    return paneDrop(pane, id, whole, pos);
  }
  const side = DOCK_SIDES.find((s) => contains(edges[s], x, y));
  if (!side) return null;
  const b = edges[side];
  const after = side === "bottom" ? x >= b.left + b.width / 2 : y >= b.top + b.height / 2;
  return { side, after, whole };
}

function half(b, horizontal, after) {
  const { left, top, width, height } = b;
  return horizontal
    ? { left: after ? left + width / 2 : left, top, width: width / 2, height }
    : { left, top: after ? top + height / 2 : top, width, height: height / 2 };
}

// Also supplies the guide's demonstration. New docks take the same
// proportions as the panels in App. A tab drop shades the target pane
// and marks the exact insertion point on its strip.
export function previewRect(panes, id, zone) {
  const stays = (p) => !p.tabs.includes(id) || (!zone.whole && p.tabs.length > 1);
  const target = zone.target && panes.find((p) => p.tabs.includes(zone.target));
  const el = target && paneElement(target.id);
  if (el) {
    const b = el.getBoundingClientRect();
    if (zone.tab) return { left: b.left, top: b.top, width: b.width, height: b.height };
    return half(b, zone.side === "bottom", zone.after !== false);
  }
  const slot = slotRect(zone.side);
  if (slot) {
    const others = panes.filter((p) => p.side === zone.side && stays(p));
    if (others.length) {
      const first = zone.after ? others.at(-1) : others[0];
      return half(paneElement(first.id)?.getBoundingClientRect() || slot, zone.side === "bottom", !!zone.after);
    }
    return { left: slot.left, top: slot.top, width: slot.width, height: slot.height };
  }
  const wa = document.querySelector(".workArea")?.getBoundingClientRect();
  if (!wa) return null;
  if (zone.side === "bottom") {
    const center = slotRect("center") || wa;
    const remains = (side) => panes.some((p) => p.side === side && stays(p));
    const left = remains("left") ? center.left : wa.left;
    const right = remains("right") ? center.right : wa.right;
    return { left, top: center.top + center.height * 0.68, width: right - left, height: center.height * 0.32 };
  }
  const width = wa.width * (zone.side === "left" ? 0.26 : 0.28);
  return { left: zone.side === "left" ? wa.left : wa.right - width, top: wa.top, width, height: wa.height };
}

function insertion(zone) {
  const tab = document.querySelector(`[data-window="${CSS.escape(zone.target)}"]`);
  if (!tab) return null;
  const b = tab.getBoundingClientRect();
  const strip = tab.parentElement.getBoundingClientRect();
  return { left: Math.min(strip.right - 3, Math.max(strip.left, (zone.after ? b.right : b.left) - 1.5)), top: b.top, height: b.height };
}

export function dragDock(e, id, panes, setPreview, move, whole) {
  e.preventDefault();
  e.stopPropagation();
  let zone = null;
  const source = panes.find((p) => p.tabs.includes(id));
  const alone = (whole || source.tabs.length === 1) && !panes.some((p) => p !== source && p.side === source.side);
  function preview(hit, x, y, first) {
    const main = slotRect("main");
    if (!main) return;
    const edges = dockEdges(main);
    if (alone) delete edges[source.side];
    const drop = zoneAt(hit, panes, id, whole, x, y, edges);
    const next = changesOrder(panes, source, drop) ? drop : null;
    if (!first && sameJson(next, zone)) return;
    zone = next;
    setPreview({ id, edges, zone, area: zone && previewRect(panes, id, zone),
      line: zone?.tab && insertion(zone), reorder: zone?.tab && source.tabs.includes(zone.target) });
  }
  return trackTabDrag(e, e.currentTarget, {
    strip: ".dockTabs[data-overflow]",
    preview,
    clear: () => setPreview(null),
    commit: () => { if (zone) move(id, zone); },
  });
}
