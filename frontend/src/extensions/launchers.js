import { viewsOf } from "./model.js";

// This ordered profile preference can include packages that are disabled
// or installed on another server. Keep their choices independent of the
// built-in bar items and of each package's own data.
export function readExtensionButtons(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const buttons = [];
  for (const row of value) {
    const id = row?.id;
    if (typeof id !== "string" || !/^[a-z][a-z0-9.-]{0,62}[a-z0-9]$/.test(id) || id.includes("..") || seen.has(id)) continue;
    seen.add(id);
    buttons.push({
      id, show: row.show === true, iconOnly: row.iconOnly === true,
      view: typeof row.view === "string" && /^[a-zA-Z][a-zA-Z0-9._-]{0,63}$/.test(row.view) ? row.view : "",
      closeOnRepeat: row.closeOnRepeat === true,
    });
  }
  return buttons;
}

export function changeButton(buttons, id, patch) {
  const previous = buttons.find((row) => row.id === id);
  const next = { ...previous, ...patch, id };
  return readExtensionButtons(previous ? buttons.map((row) => row === previous ? next : row) : [...buttons, next]);
}

// Move past the adjacent visible button without moving hidden preferences.
export function swapButtons(buttons, id, neighbor) {
  const a = buttons.findIndex((row) => row.id === id && row.show);
  const b = buttons.findIndex((row) => row.id === neighbor && row.show);
  if (a < 0 || b < 0) return buttons;
  const next = [...buttons];
  [next[a], next[b]] = [next[b], next[a]];
  return next;
}

export function extensionLaunchers(enabled, buttons) {
  const items = new Map(enabled.map((item) => [item.id, item]));
  const result = [];
  const append = (item, prefs) => {
    const views = viewsOf(item);
    if (!views.length) return;
    const view = views.find((v) => v.id === prefs?.view) || views[0];
    result.push({ item, views, view, show: !!prefs?.show, iconOnly: !!prefs?.iconOnly,
      closeOnRepeat: view.location !== "dialog" && !!prefs?.closeOnRepeat });
  };
  for (const row of buttons) {
    if (items.has(row.id)) append(items.get(row.id), row);
    items.delete(row.id);
  }
  for (const item of items.values()) append(item);
  return result;
}

// A named view and a deep link both have routing semantics independent of
// the user's preferred destination for Open, the account menu and the bar.
export function launchView(launcher, viewId, target) {
  if (!launcher) return null;
  if (viewId) return launcher.views.find((view) => view.id === viewId);
  return target == null ? launcher.view : launcher.views[0];
}
