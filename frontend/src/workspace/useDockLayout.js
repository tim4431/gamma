import { useEffect, useState } from "react";
import { swallowClick } from "../shared/ui/press.js";
import { activateDock, groupDock, moveDock, normalizeDock } from "./dockLayout.js";

function initial(defaults) {
  let saved;
  try { saved = JSON.parse(localStorage.getItem("gamma-layout")); } catch {}
  return normalizeDock(saved, defaults);
}

export function useDockLayout(defaults) {
  const [layout, update] = useState(() => initial(defaults));
  const [preview, setPreview] = useState(null);
  const [collapsed, setCollapsed] = useState({});
  useEffect(() => {
    try { localStorage.setItem("gamma-layout", JSON.stringify(layout)); } catch {}
  }, [layout]);
  const restore = (value) => update((cur) =>
    normalizeDock(typeof value === "function" ? value(cur) : value, defaults));
  const fold = (ids, value) => setCollapsed((prev) => ({
    ...prev, ...Object.fromEntries(ids.map((id) => [id, value])),
  }));
  const activate = (id) => {
    update((cur) => activateDock(cur, id));
    fold(layout.groups?.find((g) => g.tabs.includes(id))?.tabs || [id], false);
  };
  const move = (id, zone) => {
    update((cur) => moveDock(cur, id, zone));
    if (zone.tab) fold([id], false);
  };
  const group = (panes, id) => {
    update((cur) => groupDock(cur, panes, id));
    fold(panes.flatMap((p) => p.tabs), false);
  };
  const reset = () => {
    // Unknown tools (e.g. extensions) retain a place too.
    update((cur) => normalizeDock(defaults, cur));
    setCollapsed({});
  };
  return { layout, restore, activate, move, group, reset, collapsed, fold, setCollapsed, preview, setPreview };
}

// The guide uses this same geometry. A header is a tab target, the two
// halves of a pane split beside it. Outside a pane keep the original
// workspace-wide drop zones, including sides not opened yet.
export function previewRect(panes, id, zone) {
  const wa = document.querySelector(".workArea")?.getBoundingClientRect();
  if (!wa) return null;
  const slot = document.querySelector(`[data-panel-id="slot-${zone.side}"]`);
  const target = zone.target && panes.find((p) => p.tabs.includes(zone.target));
  const el = target && document.querySelector(`[data-dock-pane="${CSS.escape(target.id)}"]`);
  if (zone.tab && el) {
    const header = el.querySelector(".dockStrip, .dockWindowHeader");
    const tab = header?.querySelector(`[data-dock-tab="${CSS.escape(zone.target)}"]`);
    const b = (tab || header || el).getBoundingClientRect();
    return { left: (zone.after ? b.right : b.left) - 2, top: b.top, width: 4, height: b.height };
  }
  if (!slot) {
    if (zone.side === "bottom") return { left: wa.left, top: wa.top + wa.height * 0.68, width: wa.width, height: wa.height * 0.32 };
    const width = wa.width * (zone.side === "left" ? 0.26 : 0.28);
    return { left: zone.side === "left" ? wa.left : wa.right - width, top: wa.top, width, height: wa.height };
  }
  const { left, top, width, height } = (el || slot).getBoundingClientRect();
  if (!panes.some((p) => p.side === zone.side && p.tabs.some((w) => w !== id))) return { left, top, width, height };
  const after = zone.after !== false;
  return zone.side === "bottom"
    ? { left: after ? left + width / 2 : left, top, width: width / 2, height }
    : { left, top: after ? top + height / 2 : top, width, height: height / 2 };
}

function zoneAt(panes, id, x, y) {
  const hit = document.elementFromPoint(x, y);
  const el = hit?.closest("[data-dock-pane]");
  const pane = el && panes.find((p) => p.id === el.dataset.dockPane);
  if (pane) {
    const { side, tabs, active } = pane;
    const strip = hit.closest(".dockStrip, .dockWindowHeader");
    if (strip) {
      const tab = hit.closest("[data-dock-tab]");
      const target = tab?.dataset.dockTab || active;
      if (target === id) return null;
      const b = tab?.getBoundingClientRect();
      return { side, tab: true, target, after: !b || x >= b.left + b.width / 2 };
    }
    const target = tabs.find((w) => w !== id);
    if (!target) return null;
    const b = el.getBoundingClientRect();
    return { side, target, after: side === "bottom" ? x >= b.left + b.width / 2 : y >= b.top + b.height / 2 };
  }
  if (y > window.innerHeight * 0.65) return { side: "bottom", after: x >= window.innerWidth / 2 };
  return { side: x < window.innerWidth / 2 ? "left" : "right", after: y >= window.innerHeight * 0.35 };
}

export function dragDock(e, id, panes, setPreview, move) {
  if (e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();
  const { currentTarget: handle, pointerId, clientX, clientY } = e;
  let dragging = false, zone = null;
  try { handle.setPointerCapture(pointerId); } catch {}
  function track(ev) {
    if (ev.pointerId !== pointerId) return;
    if (!dragging && Math.hypot(ev.clientX - clientX, ev.clientY - clientY) < 8) return;
    dragging = true;
    const next = zoneAt(panes, id, ev.clientX, ev.clientY);
    if (JSON.stringify(next) === JSON.stringify(zone)) return;
    zone = next;
    setPreview(zone && previewRect(panes, id, zone));
  }
  function key(ev) {
    if (ev.key !== "Escape") return;
    ev.stopPropagation();
    end(ev);
  }
  function end(ev) {
    if (ev.pointerId != null && ev.pointerId !== pointerId) return;
    window.removeEventListener("pointermove", track);
    window.removeEventListener("pointerup", end);
    window.removeEventListener("pointercancel", end);
    window.removeEventListener("blur", end);
    window.removeEventListener("keydown", key, true);
    try { handle.releasePointerCapture(pointerId); } catch {}
    if (dragging && ev.type === "pointerup") {
      swallowClick();
      if (zone) move(id, zone);
    }
    setPreview(null);
  }
  window.addEventListener("pointermove", track);
  window.addEventListener("pointerup", end);
  window.addEventListener("pointercancel", end);
  window.addEventListener("blur", end);
  window.addEventListener("keydown", key, true);
}
