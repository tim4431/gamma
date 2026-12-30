import { useEffect, useState } from "react";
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
    // A drop opens the destination, including tabs of a folded group.
    const members = (key) => layout.groups?.find((g) => g.tabs.includes(key))?.tabs || [key];
    fold([...(zone.whole ? members(id) : [id]), ...(zone.tab ? members(zone.target) : [])], false);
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
