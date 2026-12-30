// The flat order remains the one older clients, extensions and page
// snapshots understand. Only panes with more than one tab need metadata.
// Closed tools keep their place. Filtering is the last step, for display.
export const DOCK_SIDES = ["left", "right", "bottom"];
export const dockSide = (layout, id) => DOCK_SIDES.find((side) => layout[side].includes(id));

// Keep the toolbar light at reading widths. Reserve about two thirds
// of the window for the title and content controls. An overflow button
// costs one cell and is only needed when some actions would not fit.
export function visibleActionCount(count, room, width, button, gap) {
  const cell = button + gap;
  const fits = Math.floor((room + gap + 0.5) / cell);
  const budget = Math.max(1, Math.floor(width / (cell * 3)));
  const slots = Math.min(fits, budget);
  return slots >= count ? count : Math.max(0, slots - 1);
}

function pane(side, tabs, active, id) {
  return { side, tabs, active: tabs.includes(active) ? active : tabs[0], id: tabs.includes(id) ? id : tabs[0] };
}

function pack(panes) {
  const slots = Object.fromEntries(DOCK_SIDES.map((side) =>
    [side, panes.filter((p) => p.side === side).flatMap((p) => p.tabs)]));
  const groups = panes.filter((p) => p.tabs.length > 1).map(({ id, tabs, active }) => ({ id, tabs, active }));
  return groups.length ? { ...slots, groups } : slots;
}

// A stale group cannot claim another side's window, repeat a window or
// move it across a split. Keep the flat order on a disagreement.
export function dockPanes(layout, visible = null) {
  const groups = Array.isArray(layout.groups) ? layout.groups : [];
  const panes = [];
  for (const side of DOCK_SIDES) {
    const ids = layout[side];
    for (let i = 0; i < ids.length;) {
      const group = groups.find((g) => Array.isArray(g?.tabs) && g.tabs.includes(ids[i]));
      const start = i++;
      while (i < ids.length && group?.tabs.includes(ids[i])) i++;
      const all = ids.slice(start, i);
      const p = pane(side, all, group?.active, group?.id);
      if (visible) {
        p.tabs = all.filter((id) => visible[id] === true);
        if (!p.tabs.length) continue;
        // The active tab closed: prefer the next, then the one before.
        if (!p.tabs.includes(p.active)) p.active = p.tabs.find((id) => all.indexOf(id) > all.indexOf(p.active)) ?? p.tabs.at(-1);
      }
      panes.push(p);
    }
  }
  return panes;
}

export function normalizeDock(value, defaults) {
  const seen = new Set();
  const slots = Object.fromEntries(DOCK_SIDES.map((side) => [side,
    (Array.isArray(value?.[side]) ? value[side] : []).filter((id) =>
      typeof id === "string" && id && !seen.has(id) && seen.add(id))]));
  const panes = dockPanes({ ...slots, groups: value?.groups });
  // Tools added since a page was saved take their initial placement once.
  for (const p of dockPanes(defaults)) {
    const missing = p.tabs.filter((id) => !seen.has(id));
    if (missing.length) panes.push(pane(p.side, missing, p.active));
  }
  return pack(panes);
}

export function activateDock(layout, id) {
  const group = layout.groups?.find((g) => g.tabs.includes(id));
  if (!group || group.active === id) return layout;
  return { ...layout, groups: layout.groups.map((g) => g === group ? { ...g, active: id } : g) };
}

// Keep the destination's order and selection, then add the other visible
// panes in reading order. An unavailable tool keeps its own saved place.
export function groupDock(layout, panes, id) {
  const to = panes.find((p) => p.tabs.includes(id));
  if (!to || panes.length < 2) return layout;
  let next = layout;
  let target = to.tabs.at(-1);
  for (const p of panes) {
    if (p === to) continue;
    for (const tab of p.tabs) {
      next = moveDock(next, tab, { side: to.side, target, tab: true });
      target = tab;
    }
  }
  return activateDock(next, id);
}

// A drop relative to a tool: beside its pane, or into its strip relative
// to that tab. With no target, take the start or end of the side. A menu
// can also move the entire pane, including its temporarily closed tabs.
export function moveDock(layout, id, { side, target, tab = false, after = true, whole = false }) {
  if (!DOCK_SIDES.includes(side) || target === id) return layout;
  const panes = dockPanes(layout);
  const from = panes.find((p) => p.tabs.includes(id));
  const to = target && panes.find((p) => p.side === side && p.tabs.includes(target));
  if ((target && !to) || (whole && from === to)) return layout;
  const moving = whole && from ? from.tabs : [id];
  if (from) {
    const i = from.tabs.indexOf(id);
    from.tabs = from.tabs.filter((t) => !moving.includes(t));
    if (!from.tabs.length) panes.splice(panes.indexOf(from), 1);
    else if (from !== to || !tab) {
      if (from.active === id) from.active = from.tabs[i] ?? from.tabs.at(-1);
      if (from.id === id) from.id = from.tabs[0];
    }
  }
  if (to && tab) {
    to.tabs.splice(to.tabs.indexOf(target) + Number(after), 0, ...moving);
    to.active = id;
  } else {
    const at = to ? panes.indexOf(to) + Number(after) : after ? panes.length : 0;
    panes.splice(at, 0, pane(side, moving, id, from?.id));
  }
  return pack(panes);
}
