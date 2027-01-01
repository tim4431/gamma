import { activeGroup, groupOf, groupsOf, isSingle, splitGroup } from "./tabLayout.js";
import { landTab } from "./stripGroups.js";

// Keep the page (or library) under the reader's hands live. From a pair
// selected in the library the first page takes that role. Reuse an existing
// tab wherever possible. Only a tab in the same pane needs moving.
export function openBeside(layout, id, first = null, placement) {
  const live = activeGroup(layout);
  if (!id || id === (first || live.active)) return layout;
  const next = isSingle(layout) ? splitGroup(layout, live.id, placement?.side || "right") : JSON.parse(JSON.stringify(layout));
  if (next === layout) return layout;
  delete next.maximized;
  const panes = groupsOf(next);
  const source = (first && groupOf(next, first)) || panes.find((g) => g.id === live.id);
  const existing = groupOf(next, id);
  const target = placement?.group ? panes.find((g) => g.id === placement.group)
    : existing && existing !== source ? existing : panes[(panes.indexOf(source) + 1) % panes.length];
  // Never move an existing reference out of an unrelated third pane.
  if (!target || target === source || (existing && existing !== source && existing !== target)) return layout;
  next.active = source.id;
  if (first) {
    if (!source.tabs.includes(first)) source.tabs.push(first);
    source.active = first;
  }
  // The library remains a valid source even if its last tab just moved.
  if (existing === source) source.tabs = source.tabs.filter((tab) => tab !== id);
  if (existing !== target) target.tabs.push(id);
  target.active = id;
  return next;
}

// Keep an existing tab's title, pin and group. Moving it out of a named
// group must leave that group too, or gatherPanes puts it straight back.
export function besideTabs(tabs, prev, next, pages) {
  const all = [...tabs, ...pages.filter((page) => !tabs.some((tab) => tab.id === page.id))];
  const { id } = pages.at(-1);
  const from = groupOf(prev, id);
  const to = groupOf(next, id);
  return from && from.id !== to.id ? landTab(all, id, to.tabs) : all;
}
