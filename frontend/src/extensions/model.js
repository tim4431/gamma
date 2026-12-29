// Only the local tab layout contains extension handles. Never send a
// handle to page storage, sync, page summaries or a document viewer.
export const isExtensionTab = (id) => typeof id === "string" && id.startsWith("ext:");
export const pageTabs = (tabs) => tabs.filter((tab) => !isExtensionTab(tab.id));

export function withLocalTabs(incoming, local) {
  const merged = pageTabs(Array.isArray(incoming) ? incoming : []);
  let after = 0;
  local.forEach((tab, index) => {
    if (!isExtensionTab(tab.id)) return;
    let at = Math.min(merged.length, Math.max(after, index));
    const group = tab.group?.id;
    const first = group ? merged.findIndex((other) => other.group?.id === group) : -1;
    if (first >= 0) {
      // The group may have moved or been renamed on the other device.
      const last = merged.findLastIndex((other) => other.group?.id === group);
      at = Math.max(first, Math.min(at, last + 1));
      merged.splice(at, 0, { ...tab, group: merged[first].group });
    } else {
      // Never split a newly synced group. Normalization would otherwise
      // remove the group label from some of the real pages.
      const before = merged[at - 1]?.group?.id;
      while (before && merged[at]?.group?.id === before) at++;
      merged.splice(at, 0, tab);
    }
    after = at + 1;
  });
  return merged;
}

export const hasLauncher = (item) =>
  ["views", "actions", "commands", "layouts"].some((kind) => item[kind].length > 0);

export function viewsOf(item) {
  if (!hasLauncher(item)) return [];
  const views = item.views.length ? item.views : [{ id: "main", title: item.name, location: "dialog" }];
  return views.map((view) => ({ ...view, item, key: "ext:" + item.id + ":" + view.id }));
}

// A preset arranges windows. A window it leaves out keeps its current side.
export function applyPreset(current, slots) {
  const placed = new Set(Object.values(slots).flat());
  const next = Object.fromEntries(["left", "right", "bottom"].map((side) =>
    [side, [...(slots[side] || []), ...current[side].filter((id) => !placed.has(id))]]));
  // A preset only separates the tools it explicitly positions.
  if (current.groups) next.groups = current.groups.map((g) => ({
    ...g, tabs: g.tabs.filter((id) => !placed.has(id)),
  })).filter((g) => g.tabs.length > 1);
  return next;
}

// React renders a view into one persistent container. Dock and tab frames
// can move, hide or split without recreating the extension's component.
export function createSlot() {
  const element = document.createElement("div");
  element.className = "extensionPane";
  const listeners = new Set();
  let visible = false;
  return {
    element,
    visible: () => visible,
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    place(node) {
      if (node) node.appendChild(element);
      else element.remove();
      visible = !!node;
      for (const fn of listeners) fn();
    },
  };
}
