import assert from "node:assert/strict";
import test from "node:test";
import { besideTabs, openBeside } from "../src/workspace/openBeside.js";
import { gatherPanes, normalizeTabs } from "../src/workspace/stripGroups.js";
import { activeGroup, groupsOf, reconcile, singleLayout, splitGroup, tabOrder } from "../src/workspace/tabLayout.js";

const visible = (layout) => groupsOf(layout).map((pane) => pane.active);

test("references open next to the live paper and reuse that pane and its tabs", () => {
  const start = singleLayout(["A", "B"], "A");
  assert.equal(openBeside(start, "A"), start);
  const two = openBeside(start, "B");
  assert.deepEqual(visible(two), ["A", "B"]);
  assert.deepEqual(tabOrder(start), ["A", "B"]);
  assert.equal(activeGroup(two).active, "A");
  const three = openBeside({ ...two, maximized: true }, "C");
  assert.deepEqual(visible(two), ["A", "B"]);
  assert.deepEqual(visible(three), ["A", "C"]);
  assert.equal(three.maximized, undefined);
  assert.deepEqual(groupsOf(three)[1].tabs, ["B", "C"]);
  const back = openBeside(three, "B");
  assert.deepEqual(tabOrder(back), ["A", "B", "C"]);
  assert.deepEqual(visible(back), ["A", "B"]);
});

test("the library stays open even when opening its only tab beside it", () => {
  for (const ids of [[], ["B"]]) {
    const next = openBeside(singleLayout(ids), "B");
    assert.deepEqual(visible(next), [null, "B"]);
    assert.equal(reconcile(next, ["B"], null), next);
  }
});

test("an existing group does not pull a moved tab back, and opening a pinned tab keeps its pin", () => {
  const group = { id: "reading", title: "Reading", color: "blue" };
  const before = [{ id: "P", pinned: true }, { id: "A", group }, { id: "B", group }];
  const start = singleLayout(["P", "A", "B"], "A");
  const next = openBeside(start, "B");
  const tabs = normalizeTabs(besideTabs(before, start, next, [{ id: "B" }]));
  assert.deepEqual(tabs, [before[0], before[1], { id: "B" }]);
  assert.equal(gatherPanes(next, tabs), next);
  const pinned = openBeside(next, "P");
  assert.deepEqual(besideTabs(tabs, next, pinned, [{ id: "P" }]), tabs);
  assert.deepEqual(visible(pinned), ["A", "P"]);
});

test("reading a selected pair opens the first live with no duplicate tabs", () => {
  for (const ids of [[], ["B"], ["A", "B"]]) {
    const next = openBeside(singleLayout(ids), "B", "A");
    assert.deepEqual(visible(next), ["A", "B"]);
    assert.equal(activeGroup(next).active, "A");
    assert.equal(reconcile(next, ["A", "B"], "A"), next);
  }
});

test("new pages use the next pane in reading order, existing tabs stay in their own pane", () => {
  const two = openBeside(singleLayout(["A", "C"], "A"), "B");
  const three = splitGroup(two, groupsOf(two)[1].id, "bottom", "C");
  const next = openBeside(three, "D", "C");
  assert.deepEqual(visible(next), ["D", "B", "C"]);
  assert.equal(activeGroup(next).active, "C");
  const again = openBeside(next, "B");
  assert.deepEqual(visible(again), ["D", "B", "C"]);
  assert.deepEqual(tabOrder(again), ["A", "D", "B", "C"]);
});
