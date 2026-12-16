// The drop line's store (editor/blockDrop.js): a dragover renders the line
// only when the line moves, and a dragleave hides it a moment later unless
// the next row's dragover comes first.
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { blockDrop } from "../src/editor/blockDrop.js";

const beside = (top, above = true, depth = 0) => ({ targetId: "b1", above, depth, rect: { top, left: 10, width: 300, bottom: top + 24 } });

test("a dragover measuring the same line tells no one; another side, depth, row or place does", () => {
  let renders = 0;
  const stop = blockDrop.subscribe(() => { renders += 1; });
  try {
    blockDrop.show(beside(100));
    assert.equal(renders, 1);
    blockDrop.show(beside(100));
    blockDrop.show(beside(100));
    assert.equal(renders, 1, "the pointer moved within the same half of the same row");
    for (const next of [beside(100, false), beside(100, false, 1), { ...beside(100, false, 1), targetId: "b2" }, beside(140)]) blockDrop.show(next);
    assert.equal(renders, 5);
    blockDrop.show({ targetId: "b1", inside: true, offset: 4, rect: { top: 120, left: 10, width: 300 } });
    blockDrop.show({ targetId: "b1", inside: true, offset: 9, rect: { top: 120, left: 10, width: 300 } });
    assert.equal(renders, 7, "inside a block, another gap");
    blockDrop.show(null);
    blockDrop.show(null);
    assert.equal(renders, 8);
    assert.equal(blockDrop.get(), null);
  } finally {
    stop();
  }
});

test("a dragleave hides the line after a moment, unless the next row's dragover comes first", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    blockDrop.show(beside(100));
    blockDrop.hideSoon();
    mock.timers.tick(40);
    blockDrop.show(beside(124));
    mock.timers.tick(200);
    assert.deepEqual(blockDrop.get(), beside(124), "crossing into the next row keeps the line");
    blockDrop.hideSoon();
    mock.timers.tick(200);
    assert.equal(blockDrop.get(), null, "left the notes");
  } finally {
    mock.timers.reset();
  }
});
