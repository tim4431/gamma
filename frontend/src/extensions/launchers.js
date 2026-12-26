import { viewsOf } from "./model.js";

const isExtensionId = (id) => typeof id === "string" && /^[a-z][a-z0-9.-]{0,62}[a-z0-9]$/.test(id) && !id.includes("..");

// `after` for a button before every built-in one.
export const FIRST = "first";

// What the account chose for each extension's button on the top bar
// (`extensionButtons`), in the order they stand: whether it has one, what it
// shows and opens, and `after`, the built-in item it stands after (none: not
// placed yet). app/topbarLayout.js puts them among the bar's own. Rows may
// be of packages that are off, or installed on another server: they keep
// their choices and their place in the list.
export function readExtensionButtons(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const buttons = [];
  for (const row of value) {
    const id = row?.id;
    if (!isExtensionId(id) || seen.has(id)) continue;
    seen.add(id);
    buttons.push({
      id, show: row.show === true, iconOnly: row.iconOnly === true,
      view: typeof row.view === "string" && /^[a-zA-Z][a-zA-Z0-9._-]{0,63}$/.test(row.view) ? row.view : "",
      closeOnRepeat: row.closeOnRepeat === true,
      ...(typeof row.after === "string" && /^[a-zA-Z]{1,32}$/.test(row.after) ? { after: row.after } : {}),
    });
  }
  return buttons;
}

export function changeButton(buttons, id, patch) {
  const previous = buttons.find((row) => row.id === id);
  const next = { ...previous, ...patch, id };
  return readExtensionButtons(previous ? buttons.map((row) => row === previous ? next : row) : [...buttons, next]);
}

// The list with `placed` ([{id, show, after}]) in the order given, each
// keeping its other choices. A package that is away keeps its spot between
// them; one without a row yet gets it at the end.
export function placeButtons(buttons, placed) {
  const rows = placed.map((row) => ({ ...buttons.find(({ id }) => id === row.id), ...row }));
  const here = new Set(placed.map(({ id }) => id));
  const kept = buttons.map((row) => here.has(row.id) ? rows.shift() : row);
  return readExtensionButtons([...kept, ...rows]);
}

export function extensionLaunchers(enabled, buttons) {
  const items = new Map(enabled.map((item) => [item.id, item]));
  const result = [];
  const append = (item, prefs) => {
    const views = viewsOf(item);
    if (!views.length) return;
    const view = views.find((v) => v.id === prefs?.view) || views[0];
    result.push({ item, views, view, show: !!prefs?.show, iconOnly: !!prefs?.iconOnly, after: prefs?.after,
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
