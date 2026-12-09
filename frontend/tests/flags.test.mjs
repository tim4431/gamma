// Flags (library/flags.js, docs/dev/home_library.md "Flags"): a label with
// an icon. How a stored flag reads, a page's flags and their order, what a
// press does to a selection, and what a new flag and the default are.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  FLAG_COLORS, FLAG_ICONS, flagGoesOn, flagKey, flagPosition, freeLabelName, nextFlag, pageFlags, readFlag, treeFlags,
  withFlag,
} from "../src/library/flags.js";
import { filingChips, libraryTree } from "../src/library/libraryUtils.js";

const label = (id, content, flag, position = id) => ({ id, content, position, properties: flag === undefined ? {} : { flag } });
const treeOf = (...labels) => libraryTree({ labels: { children: labels } });

test("a stored flag reads as {icon, color}; anything else is a plain label", () => {
  assert.deepEqual(readFlag({ icon: "todo", color: "green" }), { icon: "todo", color: "green" });
  for (const plain of [undefined, null, "star", true, ["star"]]) assert.equal(readFlag(plain), null);
  // a glyph a later release added still reads as a flag, and a colour
  // outside the nine is the glyph's own
  assert.deepEqual(readFlag({ icon: "rocket", color: "teal" }), { icon: "flag", color: "red" });
  assert.deepEqual(readFlag({ icon: "star" }), { icon: "star", color: "yellow" });
});

test("a stored flag reads as the server reads it (tests/shared/flags.json)", () => {
  const shared = JSON.parse(readFileSync(new URL("../../tests/shared/flags.json", import.meta.url), "utf8"));
  assert.deepEqual(FLAG_COLORS, shared.colors);
  assert.deepEqual(Object.fromEntries(FLAG_ICONS.map((icon) => [icon.id, icon.color])), shared.icons);
  for (const [stored, read] of shared.read) assert.deepEqual(readFlag(stored), read, JSON.stringify(stored));
});

test("the label tree keeps each label's flag, and a chip carries it", () => {
  const tree = treeOf(label("a", "Starred", { icon: "star", color: "yellow" }), label("b", "physics"));
  assert.deepEqual(tree.labels.get("a").flag, { icon: "star", color: "yellow" });
  assert.equal(tree.labels.get("b").flag, null);
  assert.deepEqual(filingChips(tree, { labels: ["b", "a", "gone"] }).labels, [
    { id: "b", name: "physics" },
    { id: "a", name: "Starred", flag: { icon: "star", color: "yellow" } },
  ]);
});

test("a page's flags are its labels that are flags, in the tree's order", () => {
  const tree = treeOf(label("star", "Starred", { icon: "star" }), label("phys", "physics"),
    label("todo", "To read", { icon: "todo" }));
  assert.deepEqual(treeFlags(tree).map((f) => f.id), ["star", "todo"]);
  // the page's own order and a label gone from the tree do not count
  assert.deepEqual(pageFlags(tree, ["todo", "gone", "phys", "star"]).map((f) => f.id), ["star", "todo"]);
  assert.deepEqual(pageFlags(tree, ["phys"]), []);
  assert.deepEqual(pageFlags(tree, undefined), []);
});

test("a flag put on or taken off keeps the page's other labels, once each", () => {
  const labels = ["phys", "star"];
  assert.deepEqual(withFlag(labels, "todo", true), ["phys", "star", "todo"]);
  assert.deepEqual(withFlag(labels, "star", false), ["phys"]);
  assert.equal(withFlag(labels, "star", true), labels, "already on: the same list, nothing to write");
  assert.equal(withFlag(labels, "todo", false), labels);
});

test("a press takes a flag off a selection only when every page carries it", () => {
  assert.equal(flagGoesOn([["star"], ["star", "x"]], "star"), false);
  assert.equal(flagGoesOn([["star"], []], "star"), true);
  assert.equal(flagGoesOn([[]], "star"), true);
});

test("a new flag takes the first glyph no flag has, named after it and free among the labels", () => {
  const empty = treeOf();
  assert.deepEqual(nextFlag(empty), { flag: { icon: "star", color: "yellow" }, name: "Starred" });
  // the next glyph; its name taken by a plain label (any case) gets a number
  const tree = treeOf(label("s", "Starred", { icon: "star" }), label("p", "FLAGGED"), label("q", "Flagged 2"));
  assert.deepEqual(nextFlag(tree), { flag: { icon: "flag", color: "red" }, name: "Flagged 3" });
  // every glyph in use: the first again
  const full = treeOf(...FLAG_ICONS.map((icon, i) => label(`f${i}`, `F${i}`, { icon: icon.id })));
  assert.deepEqual(nextFlag(full).flag, { icon: "star", color: "yellow" });
  assert.equal(freeLabelName(tree, "Idea"), "Idea");
});

test("a flag moved among the flags lands between the right two, whatever plain labels stand among them", () => {
  // physics (plain) · Starred · thesis (plain) · To read · Done
  const tree = treeOf(label("p", "physics", undefined, "a0"), label("s", "Starred", { icon: "star" }, "a1"),
    label("x", "thesis", undefined, "a2"), label("t", "To read", { icon: "todo" }, "a3"), label("d", "Done", { icon: "done" }, "a4"));
  const order = (id, to) => {
    const position = flagPosition(tree, id, to);
    const moved = [...tree.labels.values()].map((l) => (l.id === id ? { ...l, position } : l));
    return moved.sort((a, b) => (a.position < b.position ? -1 : 1)).filter((l) => l.flag).map((l) => l.id).join(" ");
  };
  // slot 0, the default: before Starred, after the plain label before it
  assert.equal(order("d", 0), "d s t");
  assert.ok(flagPosition(tree, "d", 0) > "a0", "the plain label before the first flag keeps its place");
  assert.equal(order("s", 2), "t s d", "to the right, past one");
  assert.equal(order("s", 3), "t d s", "to the end");
  assert.equal(order("d", 1), "s d t");
  // where it stands already: nothing to write
  assert.equal(flagPosition(tree, "t", 1), null);
  assert.equal(flagPosition(tree, "t", 2), null);
  assert.equal(flagPosition(tree, "p", 0), null, "a plain label is no flag to move");
});

test("1–9 are a flag's key by the physical key, never in a field, a dialog or a menu, nor with a modifier", () => {
  const key = (code, more = {}) => ({ code, ...more });
  assert.equal(flagKey(key("Digit1")), 1);
  assert.equal(flagKey(key("Numpad9")), 9);
  assert.equal(flagKey(key("Digit0")), 0);
  assert.equal(flagKey(key("KeyA")), 0);
  for (const mod of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { repeat: true }, { isComposing: true }, { keyCode: 229 }]) {
    assert.equal(flagKey(key("Digit2", mod)), 0, JSON.stringify(mod));
  }
  // AltGr (Ctrl and Alt together, a third-level key on some layouts) counts as none
  assert.equal(flagKey(key("Digit2", { ctrlKey: true, altKey: true })), 2);
  for (const where of [{ inField: true }, { dialog: true }, { menu: true }]) assert.equal(flagKey(key("Digit3"), where), 0);
});
