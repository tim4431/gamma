// Flags (docs/dev/home_library.md "Flags"): a flag is a label with an icon.
// A label block of the `labels` tree whose `properties.flag` is
// {icon, color} is drawn as a coloured mark instead of a text chip and set
// with one click; pages carry it in `properties.labels` like any label, so
// it is filed, counted, listed, searched, synced and exported as one.
// Pure: tests/flags.test.mjs.
import { generateKeyBetween } from "fractional-indexing";
import { T, t } from "../shared/i18n/i18n.js";
import { STRIP_GROUP_COLORS } from "../workspace/stripGroups.js";

// The nine colours of the strip groups, which read on the tab strip and
// the library in both schemes (tokens.css --strip-group-<name>).
export const FLAG_COLORS = STRIP_GROUP_COLORS.map(([name]) => name);

// A glyph's parts on the 24 grid, drawn by Flags.jsx FlagMark: `fill`, the
// shape in the flag's colour; `line`, a stroke in it; `ink`, a stroke in
// the colour's ink (black or white on it, as a strip group's name is).
const fill = (d) => ["fill", d];
const line = (d) => ["line", d];
const ink = (d) => ["ink", d];
const DISC = "M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18z";

// The glyphs, in the order New flag takes them: `label` names the glyph in
// the editor, `name` and `color` are what a new flag of it is called and
// tinted.
export const FLAG_ICONS = [
  { id: "star", label: T("Star"), name: T("Starred"), color: "yellow",
    parts: [fill("M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z")] },
  { id: "flag", label: T("Flag"), name: T("Flagged"), color: "red",
    parts: [line("M5.5 21V4"), fill("M5.5 15s1-1 4-1 4.5 2 7.5 2 2.5-1 2.5-1V4s-1 1-2.5 1-4.5-2-7.5-2-4 1-4 1z")] },
  { id: "todo", label: T("Ring"), name: T("To read"), color: "blue",
    parts: [line("M12 4.5a7.5 7.5 0 1 0 0 15 7.5 7.5 0 1 0 0-15z")] },
  { id: "done", label: T("Check"), name: T("Done"), color: "green", parts: [fill(DISC), ink("m8 12.4 2.7 2.7L16 9.8")] },
  { id: "important", label: T("Exclamation mark"), name: T("Important"), color: "orange",
    parts: [fill(DISC), ink("M12 7.5v5.5"), ink("M12 16.5h.01")] },
  { id: "question", label: T("Question mark"), name: T("Question"), color: "purple",
    parts: [fill(DISC), ink("M9.4 9.4a2.7 2.7 0 0 1 5.2 1c0 1.8-2.6 2.3-2.6 3.8"), ink("M12 17h.01")] },
  { id: "heart", label: T("Heart"), name: T("Favorite"), color: "pink",
    parts: [fill("M19 13.5c1.5-1.4 2.5-3 2.5-5A4.9 4.9 0 0 0 16.6 3.6c-1.8 0-3 .6-4.6 2.1-1.6-1.5-2.8-2.1-4.6-2.1A4.9 4.9 0 0 0 2.5 8.5c0 2 1 3.6 2.5 5l7 7z")] },
  { id: "bookmark", label: T("Bookmark"), name: T("Bookmarked"), color: "cyan",
    parts: [fill("M18 20.5 12 17l-6 3.5V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2z")] },
  { id: "idea", label: T("Light bulb"), name: T("Idea"), color: "yellow",
    parts: [fill("M9 15c-.2-1-.8-1.8-1.6-2.6A6 6 0 1 1 16.6 12.4C15.8 13.2 15.2 14 15 15z"), line("M9.5 18.5h5"), line("M10.5 21.5h3")] },
  { id: "clock", label: T("Clock"), name: T("Later"), color: "grey", parts: [fill(DISC), ink("M12 7.5V12l3 2")] },
];
const ICONS = new Map(FLAG_ICONS.map((icon) => [icon.id, icon]));
export const flagIcon = (id) => ICONS.get(id) || ICONS.get("flag");
// What a click sets in a workspace that has no flag yet: the first glyph.
export const FIRST_FLAG = Object.freeze({ icon: FLAG_ICONS[0].id, color: FLAG_ICONS[0].color });

// A label's `properties.flag` as the flag it makes, {icon, color}, or null
// for a plain label: every reader goes through here. A glyph this release
// lacks (a later one's) is drawn as the plain flag, so it still reads as
// one; a colour outside the nine is the glyph's own.
export function readFlag(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const icon = ICONS.has(value.icon) ? value.icon : "flag";
  return { icon, color: FLAG_COLORS.includes(value.color) ? value.color : ICONS.get(icon).color };
}

// A colour's look on a mark: the component-local --flag it is filled with
// and --flag-ink, what is drawn on it (stripGroups.js groupTint's pair).
export const flagTint = (color) => ({
  "--flag": `var(--strip-group-${color})`,
  "--flag-ink": `var(--on-strip-group-${color}, var(--on-strip-group))`,
});

// The workspace's flags, in the label tree's order ({id, name, position,
// flag}, libraryUtils.libraryTree's labels). The first is the default: the
// one a single click sets.
export const treeFlags = (tree) => [...tree.labels.values()].filter((label) => label.flag);
// The default of `flags` (treeFlags'), or while there is none the one a
// first click makes (no id yet): what an empty slot's outline shows.
export const defaultFlag = (flags) => flags[0] || { id: "", name: t(FLAG_ICONS[0].name), flag: FIRST_FLAG };

// A page's flags: those among its label ids, in the tree's order, so every
// surface draws them alike; an id no flag has is passed by.
export function pageFlags(tree, labelIds) {
  const carried = new Set(Array.isArray(labelIds) ? labelIds : []);
  return carried.size ? treeFlags(tree).filter((flag) => carried.has(flag.id)) : [];
}

// A page's labels with flag `id` put on (`on`) or taken off, the others
// kept as they are; the same list when nothing changes.
export function withFlag(labels, id, on) {
  const has = labels.includes(id);
  if (has === on) return labels;
  return on ? [...labels, id] : labels.filter((label) => label !== id);
}

// What a press does to a selection's flag `id`, given each page's labels:
// takes it off when every page carries it, else puts it on (the menu's
// Pin rule).
export const flagGoesOn = (labelLists, id) => !labelLists.length || !labelLists.every((labels) => labels.includes(id));

// `base`, else `base 2`, `base 3`… : the first no label of `tree` is
// called, ignoring case, as the server's blocks_store.named matches one.
export function freeLabelName(tree, base) {
  const taken = new Set([...tree.labels.values()].map((label) => label.name.trim().toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base} ${n}`.toLowerCase())) return `${base} ${n}`;
}

// What a new flag is: the first glyph no flag of `tree` has (all of them
// taken, the first again), in its colour, named after it.
export function nextFlag(tree) {
  const used = new Set(treeFlags(tree).map((label) => label.flag.icon));
  const icon = FLAG_ICONS.find((x) => !used.has(x.id)) || FLAG_ICONS[0];
  return { flag: { icon: icon.id, color: icon.color }, name: freeLabelName(tree, t(icon.name)) };
}

// The position that puts flag `id` at slot `to` among the tree's flags (0
// … their count, itself counted: before the flag at that slot, or last;
// useDragOrder's `to`), the plain labels keeping theirs: a key just before
// the flag it goes before, after whatever label stands before that one,
// or just after the last flag. Slot 0 makes it the default. null where it
// stands already.
export function flagPosition(tree, id, to) {
  const flags = treeFlags(tree);
  const from = flags.findIndex((flag) => flag.id === id);
  if (from < 0 || to === from || to === from + 1) return null;
  const labels = [...tree.labels.values()].filter((label) => label.id !== id);
  const rest = flags.filter((flag) => flag.id !== id);
  const before = rest[to > from ? to - 1 : to];
  const at = before ? labels.indexOf(before) : labels.indexOf(rest.at(-1)) + 1;
  return generateKeyBetween(labels[at - 1]?.position || null, labels[at]?.position || null);
}

// The flag key a keydown is, in the library (docs/dev/hotkeys.md "Widget
// keys"): 1–9 by its physical key (Digit1…9, Numpad1…9), the flag at that
// place of the tree's order, as Zotero's coloured tags have theirs; 0 for
// a chord with Ctrl, Cmd or Alt (AltGr counts as none, as the text
// highlighters' digits read it), a repeat, an input method's key, and any
// key while a text field, a dialog or a menu has it.
export function flagKey(e, { inField = false, dialog = false, menu = false } = {}) {
  const altGr = !!(e.ctrlKey && e.altKey);
  if (((e.ctrlKey || e.metaKey || e.altKey) && !altGr) || e.repeat || e.isComposing || e.keyCode === 229) return 0;
  if (inField || dialog || menu) return 0;
  const digit = /^(?:Digit|Numpad)([1-9])$/.exec(e.code || "");
  return digit ? Number(digit[1]) : 0;
}
