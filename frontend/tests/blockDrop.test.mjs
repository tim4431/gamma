// The preview store (editor/blockDrop.js): a dragover renders the slot
// only when the destination changes. A dragleave hides it a moment later unless
// the next row's dragover comes first.
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { blockDestination, blockDrop, blockDropZone, moveDroppedBlocks, watchDropFolds } from "../src/editor/blockDrop.js";
import { flattenBlocks } from "../src/shared/model/blockModel.js";

const beside = (edge, above = true, depth = 0, id = "b1", parent = null) => ({
  placement: { type: "sibling", id, above }, depth, anchor: { edge, parent }, previewText: "Note",
});

test("the middle of the text nests, both edges and the handle reorder", () => {
  const zone = (x, y, height = 28) => blockDropZone(x, y, 120, height);
  assert.equal(zone(210, 3), "before");
  assert.equal(zone(210, 25), "after");
  assert.equal(zone(128, 14), "child");
  assert.equal(zone(121, 14), "after", "moving only as far as the first letter still sorts");
  assert.equal(zone(210, 8), "before");
  assert.equal(zone(210, 20), "after");
  assert.equal(zone(110, 10), "before");
  assert.equal(zone(110, 18), "after");
  assert.equal(zone(210, 20, 600), "child", "the edges of a tall block stay small");
});

test("nesting holds through a small wobble but releases back into the gutter or either edge", () => {
  const zone = (x, y) => blockDropZone(x, y, 120, 28, true);
  assert.equal(zone(125, 8), "child");
  assert.equal(zone(125, 20), "child");
  assert.equal(zone(125, 5), "before");
  assert.equal(zone(125, 23), "after");
  assert.equal(zone(122, 14), "after");
});

const note = (id, ...children) => ({ id, children });
const tree = [note("a", note("b", note("c"))), note("d", note("e")), note("f")];
const byId = new Map(flattenBlocks(tree).map((b) => [b.id, b]));

test("a pause opens only folded grip targets, keeping the path until the drag leaves it", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const pane = new EventTarget();
  const show = (id, zone = "child") => {
    const parent = { isConnected: true, closest: () => pane, querySelector: () => true };
    blockDrop.show({ ...blockDestination(byId, ["f"], id, zone), anchor: { parent, edge: parent } });
  };
  const changes = [];
  const stop = watchDropFolds((id) => byId.get(id), (open) => changes.push([...open].sort()));
  try {
    show("d");
    mock.timers.tick(500);
    show("a");
    mock.timers.tick(500);
    pane.dispatchEvent(new Event("scroll"));
    mock.timers.tick(500);
    assert.deepEqual(changes, [], "passing by and auto-scrolling never open a branch");
    mock.timers.tick(100);
    show("b");
    mock.timers.tick(600);
    show("c", "after");
    assert.deepEqual(changes, [["a"], ["a", "b"]], "over a grandchild");
    show("a");
    assert.deepEqual(changes.at(-1), ["a"], "back up one level");
    show("d", "before");
    mock.timers.tick(1000);
    assert.deepEqual(changes.at(-1), [], "a sibling hit closes the old path without opening a new one");
    show("d");
    mock.timers.tick(600);
    blockDrop.show(null);
    assert.deepEqual(changes.slice(-2), [["d"], []], "cancel forgets every temporary fold");
    show("a");
    stop();
    mock.timers.tick(600);
    assert.deepEqual(changes.at(-1), [], "unmount cancels a pending open");
  } finally {
    stop();
    blockDrop.show(null);
    mock.timers.reset();
  }
});

test("the advertised parent and level match the moved roots, including a first child and an outdent", () => {
  for (const [ids, id, zone, want] of [
    [["d", "f"], "b", "child", [note("a", note("b", tree[1], tree[2], note("c")))]],
    [["d"], "b", "after", [note("a", tree[0].children[0], tree[1]), tree[2]]],
    [["c"], "a", "after", [note("a", note("b")), note("c"), tree[1], tree[2]]],
  ]) {
    const preview = blockDestination(byId, ids, id, zone);
    const moved = moveDroppedBlocks(tree, ids, preview.placement);
    assert.deepEqual(moved, want);
    for (const b of flattenBlocks(moved).filter((b) => ids.includes(b.id))) {
      assert.equal(b.parentId, preview.parentId);
      assert.equal(b.depth, preview.depth);
    }
  }
});

test("invalid targets, a stale selection and a move to the same gap leave the tree alone", () => {
  for (const id of ["a", "c", "d", "e", "gone"]) {
    assert.equal(blockDestination(byId, ["a", "d"], id, "child"), null);
  }
  for (const [ids, id] of [[["a"], "c"], [["d"], "gone"], [["c", "gone"], "a"], [["a", "b"], "f"], [["b"], "a"]]) {
    assert.equal(moveDroppedBlocks(tree, ids, { type: "child", id }), tree);
  }
});

test("dragover reuses the same slot until the anchor, parent or placement changes", () => {
  let renders = 0;
  const stop = blockDrop.subscribe(() => { renders += 1; });
  try {
    const row = {}, next = {}, parent = {};
    blockDrop.show(beside(row));
    assert.equal(renders, 1);
    blockDrop.show(beside(row));
    blockDrop.show(beside(row));
    assert.equal(renders, 1, "the pointer moved within the same half of the same row");
    for (const target of [beside(row, false), beside(row, false, 1), beside(row, false, 1, "b2"),
      beside(next, false, 1, "b2"), beside(next, false, 1, "b2", parent)]) blockDrop.show(target);
    assert.equal(renders, 6);
    blockDrop.show({ targetId: "b1", inside: true, offset: 4, rect: { top: 120, left: 10, width: 300 } });
    blockDrop.show({ targetId: "b1", inside: true, offset: 9, rect: { top: 120, left: 10, width: 300 } });
    assert.equal(renders, 8, "inside a block, another gap");
    blockDrop.show(null);
    blockDrop.show(null);
    assert.equal(renders, 9);
    assert.equal(blockDrop.get(), null);
  } finally {
    stop();
  }
});

test("a dragleave hides the preview after a moment, unless the next row's dragover comes first", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    blockDrop.show(beside(100));
    blockDrop.hideSoon();
    mock.timers.tick(40);
    blockDrop.show(beside(124));
    mock.timers.tick(200);
    assert.deepEqual(blockDrop.get(), beside(124), "crossing into the next row keeps the slot");
    blockDrop.hideSoon();
    mock.timers.tick(200);
    assert.equal(blockDrop.get(), null, "left the notes");
  } finally {
    mock.timers.reset();
  }
});
