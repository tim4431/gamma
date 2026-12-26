// The top bar with the account's extension buttons on it (docs/dev/
// settings.md "Bars: order and modes"): one bar and one layout, so an
// extension's button is moved, hidden, listed and drawn as any other item
// is. Pure (no React, no DOM), so node tests it (tests/topbarLayout.test.mjs);
// app/useToolbars.js holds the result for App and Settings.
//
// Two preferences stay behind the one layout, each the whole truth about its
// own buttons; an edit writes the one it changes, or both where a built-in
// button moves past an extension's:
// - `topbar` (app/topbarItems.js): the built-in items' order, modes, places;
// - `extensionButtons` (extensions/launchers.js): a row per extension, in
//   the order they stand, with whether it has a button, what that shows and
//   opens, and `after`, the built-in item it stands after.
// A button not placed yet has no `after`. It stands just before the
// Extensions button, so the menu it was pinned in keeps its place on screen.
//
// The released apps read both preferences too: what is shown and the
// extensions' own order agree, and `topbar` holds no id they do not know.
// They draw every extension's button at the bar's end, and one of them that
// changes any button stores the rows without `after`: the buttons are then
// not placed here either, until they are moved again.
import { sameJson } from "../shared/lib/keepIfSame.js";
import { FIRST, placeButtons } from "../extensions/launchers.js";
import { TOPBAR, TOPBAR_ITEMS } from "./topbarItems.js";

// The item the buttons not placed yet stand before.
const UNPLACED_AT = "extensions";

// An extension's button as an item of the bar: its id there.
const EXTENSION = "ext:";
export const extensionItemId = (id) => EXTENSION + id;
export const isExtensionItem = (id) => typeof id === "string" && id.startsWith(EXTENSION);

// A launcher (extensions/launchers.js) as an item, which carries it. Its
// label is a name, not a word to translate, so it is `name`
// (app/barItemMenu.jsx itemLabel).
const extensionItem = (launcher) => ({
  id: extensionItemId(launcher.item.id), name: launcher.item.name, launcher,
  modes: ["always", "hidden"], mode: "hidden", stays: true, tray: "extensions", phone: false,
});

// The whole bar, {bar, value}: its registry with the account's extensions,
// and its layout, theirs shown or hidden and placed as their launchers say.
export function joinTopbar(stored, launchers) {
  const layout = TOPBAR.read(stored);
  if (!launchers.length) return { bar: TOPBAR, value: layout };
  const bar = TOPBAR.with(launchers.map(extensionItem), UNPLACED_AT);
  const ids = (which) => launchers.filter(which).map(({ item }) => extensionItemId(item.id));
  const after = (anchor) => ids((launcher) => launcher.after === anchor);
  const unplaced = ids(({ after: anchor }) => anchor !== FIRST && !TOPBAR.item(anchor));
  const shown = launchers.map(({ item, show }) => [extensionItemId(item.id), show ? "always" : "hidden"]);
  return {
    bar,
    value: bar.read({
      ...layout,
      order: [...after(FIRST), ...layout.order.flatMap((id) => [...(id === UNPLACED_AT ? unplaced : []), id, ...after(id)])],
      modes: { ...layout.modes, ...Object.fromEntries(shown) },
    }),
  };
}

// The extensions' part of a layout, a row each in their order.
function extensionRows({ order, modes }) {
  let after = FIRST;
  const rows = [];
  for (const id of order) {
    if (isExtensionItem(id)) rows.push({ id: id.slice(EXTENSION.length), show: modes[id] !== "hidden", after });
    else after = id;
  }
  return rows;
}

// An edit of the whole layout, back to what each preference stores: the next
// `topbar`, and `buttons(prev)` giving the next `extensionButtons`; null for
// the one the edit leaves alone. The rows are left alone only where they say
// what they said and `topbar` alone gives them back: a button not placed yet
// would follow the Extensions button when that one moves past it. Either
// layout may name an extension turned off since (an Undo pressed late): its
// row is written as the others are.
export function splitTopbar(launchers, before, next) {
  const topbar = TOPBAR.normalize(next);
  const rows = extensionRows(next);
  const kept = [before, joinTopbar(topbar, launchers).value].every((layout) => sameJson(rows, extensionRows(layout)));
  return {
    topbar: sameJson(topbar, TOPBAR.normalize(before)) ? null : topbar,
    buttons: kept ? null : (prev) => placeButtons(prev, rows),
  };
}

// How many extension buttons a bar `width` px wide has room for: up to a
// part of it, once its built-in buttons (with Home, Back and Account) and a
// few tabs have theirs. A button takes the space of one without its name and
// the gap beside it (SLOT), at the interface size `scale`; TABS is the least
// width extensions.css leaves the tab strip beside extension buttons.
const SLOT = 41;
const EXTENSIONS_PART = 0.3;
const TABS = 160;
export function extensionRoom(width, scale = 1) {
  const slot = SLOT * scale;
  return Math.max(0, Math.floor(Math.min(width * EXTENSIONS_PART, width - TABS - (TOPBAR_ITEMS.length + 3) * slot) / slot));
}

// The places (TOPBAR.place's) with no more than `room` extension buttons on
// the bar, so the rest of it keeps its own: the ones past it are rows of the
// Extensions menu, as a hidden one is.
export function crowdOut(places, room) {
  let shown = 0;
  return places.map((x) => (x.item.launcher && x.at === "bar" && ++shown > room ? { ...x, at: "menu" } : x));
}
