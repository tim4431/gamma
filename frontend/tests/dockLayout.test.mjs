import assert from "node:assert/strict";
import test from "node:test";
import { activateDock, dockPanes, dockSide, groupDock, moveDock, normalizeDock, visibleActionCount } from "../src/workspace/dockLayout.js";
import { changesOrder, dockEdges, paneDrop } from "../src/workspace/dockDrag.js";
import { applyPreset } from "../src/extensions/model.js";
import { layoutKeeping } from "../src/explorer/useFilesWindow.js";

const flat = { left: ["a"], right: ["b", "c"], bottom: ["ext:demo:one"] };
const grouped = moveDock(flat, "b", { side: "left", target: "a", tab: true });
const shown = (...ids) => Object.fromEntries(ids.map((id) => [id, true]));
const strips = (layout) => dockPanes(layout).map((p) => p.tabs.join(","));

test("header actions leave room for More, in the same order as the window shrinks and grows", () => {
  const counts = [600, 380, 300, 230, 130, 230, 300, 380, 600].map((width) =>
    visibleActionCount(6, width - 100, width, 29, 2));
  assert.deepEqual(counts, [6, 3, 2, 1, 0, 1, 2, 3, 6]);
  assert.equal(visibleActionCount(3, 58, 640, 29, 2), 0, "one cell goes to More");
  assert.equal(visibleActionCount(3, 60, 640, 29, 2), 1);
  assert.equal(visibleActionCount(1, 38, 135, 38, 2), 1, "one action is its own shortcut");
});

test("drag geometry distinguishes a split, a tab insertion and a move of all the tabs", () => {
  const [pane, other] = dockPanes(grouped);
  const drop = (id, whole, position, tab, after) => paneDrop(pane, id, whole, position, tab, after);
  assert.equal(drop("a", true, 0.2), null, "a pane cannot split against itself");
  assert.equal(drop("a", false, 0, "b", false), null, "already before b");
  assert.deepEqual(strips(moveDock(grouped, "a", drop("a", false, 0, "b", true))), ["b,a", "c", "ext:demo:one"]);
  assert.deepEqual(strips(moveDock(grouped, "a", drop("a", false, 0.9))), ["b", "a", "c", "ext:demo:one"]);
  assert.deepEqual(strips(moveDock(grouped, "c", drop("c", false, 0.1))), ["c", "a,b", "ext:demo:one"]);
  assert.deepEqual(strips(moveDock(grouped, "c", drop("c", false, 0.5))), ["a,b,c", "ext:demo:one"]);
  const moved = moveDock(grouped, "b", paneDrop(other, "b", true, 0.5));
  assert.deepEqual(strips(moved), ["c,a,b", "ext:demo:one"]);
  assert.equal(dockPanes(moved)[0].active, "b");
  const edges = dockEdges({ left: 260, top: 40, width: 600, height: 500 });
  assert.equal(edges.left.left, 260);
  assert.equal(edges.bottom.top + edges.bottom.height, 540);
  assert(edges.left.left + edges.left.width < edges.right.left, "the document center is neutral");
});

test("a drag only offers placements that would actually move the pane", () => {
  const panes = dockPanes(flat);
  const [, b, c] = panes;
  const change = (from, zone) => changesOrder(panes, from, { side: "right", ...zone });
  assert.equal(change(b, { target: "c", after: false }), false);
  assert.equal(change(c, { target: "b", after: true }), false);
  assert.equal(change(b, { target: "c", after: true }), true);
  assert.equal(change(c, { after: true }), false);
  assert.equal(change(c, { after: false }), true);
  assert.equal(change(c, { target: "b", after: true, tab: true }), true);
});

test("old and malformed slots get each tool once and only missing tools take their defaults", () => {
  assert.deepEqual(normalizeDock(null, grouped), grouped);
  assert.deepEqual(normalizeDock(flat, grouped), flat);
  const restored = normalizeDock({ left: 42, right: ["c", "c", null], groups: [null] }, grouped);
  assert.deepEqual(restored, grouped);
  assert.equal(dockSide(restored, "ext:demo:one"), "bottom");
  assert.deepEqual(normalizeDock({ ...flat, groups: [{ tabs: ["a", "b"] }] }, grouped), flat);
});

test("any tool can join, reorder within, leave or move a strip", () => {
  assert.deepEqual(strips(flat), ["a", "b", "c", "ext:demo:one"]);
  assert.deepEqual(strips(grouped), ["a,b", "c", "ext:demo:one"]);
  const joined = moveDock(grouped, "ext:demo:one", { side: "left", target: "b", tab: true, after: false });
  assert.deepEqual(joined.left, ["a", "ext:demo:one", "b"]);
  const sorted = moveDock(joined, "a", { side: "left", target: "b", tab: true });
  assert.deepEqual(sorted.left, ["ext:demo:one", "b", "a"]);
  assert.equal(sorted.groups[0].id, joined.groups[0].id);
  const moved = moveDock(sorted, "b", { side: "bottom", whole: true });
  assert.deepEqual(moved.bottom, sorted.left);
  assert.equal(moved.groups[0].active, "b");
  const split = moveDock(moved, "b", { side: "bottom", target: "a", after: false });
  assert.deepEqual(strips(split), ["c", "b", "ext:demo:one,a"]);
  assert.equal(split.groups[0].active, "a");
  assert.deepEqual(normalizeDock(JSON.parse(JSON.stringify(split)), flat), split);
  assert.equal(moveDock(split, "c", { side: "left", target: "gone" }), split);
});

test("filtering closed tools selects a neighbour without losing placement or splitting the pane", () => {
  const layout = moveDock(grouped, "c", { side: "left", target: "b", tab: true });
  const active = activateDock(layout, "b");
  assert.equal(activateDock(active, "b"), active);
  assert.equal(dockPanes(active, shown("a", "c"))[0].active, "c");
  assert.equal(dockPanes(active, shown("a"))[0].active, "a");
  assert.equal(dockPanes(active, shown("b", "c"))[0].id, "a");
  assert.equal(dockPanes(active, shown("a", "b", "c"))[0].active, "b");
  assert.deepEqual(dockPanes(active, {}), []);
});

test("group all combines only the open panes and preserves the destination selection", () => {
  const all = groupDock(grouped, dockPanes(grouped, shown("a", "b", "c")), "b");
  assert.deepEqual(strips(all), ["a,b,c", "ext:demo:one"]);
  assert.equal(all.groups[0].active, "b");
  const preset = normalizeDock(applyPreset(all, { bottom: ["b"] }), flat);
  assert.deepEqual(strips(preset), ["a,c", "b", "ext:demo:one"]);
  const restored = normalizeDock(flat, all);
  assert.deepEqual(restored, flat);
});

test("a browser-wide window keeps its side on restore without splitting a saved group", () => {
  const current = { ...flat, left: ["a", "files"] };
  const next = normalizeDock(layoutKeeping(grouped, current, "files"), flat);
  assert.deepEqual(strips(next), ["a,b", "files", "c", "ext:demo:one"]);
  const added = moveDock(grouped, "files", { side: "left", target: "b", tab: true });
  const reopened = layoutKeeping(grouped, added, "files");
  assert.deepEqual(reopened.left, ["a", "b", "files"]);
  assert.equal(reopened.groups[0].active, "b");
});
