// The order the header steps through a page's note suggestions and the
// step from the review's one cursor (chat/reviewOrder.js): notes in tree
// order, then notes the tree no longer holds, a cursor in the code view
// after every note; a step from a suggestion still there goes by index,
// one from a decided suggestion or a caret by position, so nothing is
// passed over; both ends wrap. The code view's strip steps its drawn heads
// the same way.
import assert from "node:assert/strict";
import { test } from "node:test";
import { cursorIndex, inFile, inTreeOrder, stepFrom, wrapNote } from "../src/chat/reviewOrder.js";

const keys = (order) => order.map((item) => item.key);
const notes = (...ids) => ids.map((key, i) => ({ key, pos: [0, i] }));

test("a page's order: its notes as the tree holds them, a loose note after; the code view's cursor after them all", () => {
  const blocks = [{ id: "a", children: [{ id: "a1" }] }, { id: "b" }];
  const changes = new Map([["b", { type: "edit" }], ["a1", { type: "edit" }], ["x", { type: "edit" }]]);
  const order = inTreeOrder(blocks, "page", ["b", "x", "a1"], changes);
  assert.deepEqual(keys(order), ["a1", "b", "x"]);
  assert.deepEqual(order.map((item) => item.pos[0]), [0, 0, 1]);
  assert.deepEqual(stepFrom(order, inFile(), 1), { key: "a1", index: 0, wrapped: true }, "the caret in the code view comes after the notes");
  assert.equal(stepFrom(order, inFile("file:h"), -1).key, "x", "and so does a hunk landed on");
});

test("the cursor counts only while its key is in the order", () => {
  const order = notes("a", "b");
  assert.equal(cursorIndex(order, { key: "b" }), 1);
  assert.equal(cursorIndex(order.slice(0, 1), order[1]), -1);
  assert.equal(cursorIndex(order, inFile()), -1);
  assert.equal(cursorIndex(order, null), -1);
});

test("wrapping again announces the same end with a fresh live region value", () => {
  const first = wrapNote(1, ""), again = wrapNote(1, first);
  assert.equal(first, again + "\u200b");
  assert.equal(wrapNote(1, again), first);
  assert.notEqual(wrapNote(-1, first), again, "the opposite direction announces the other end");
});

test("a step from a suggestion still there goes by index and wraps at both ends", () => {
  const order = notes("a", "b", "c");
  assert.deepEqual(stepFrom(order, order[1], 1), { key: "c", index: 2, wrapped: false });
  assert.deepEqual(stepFrom(order, order[2], 1), { key: "a", index: 0, wrapped: true });
  assert.deepEqual(stepFrom(order, order[0], -1), { key: "c", index: 2, wrapped: true });
  assert.deepEqual(stepFrom(order, null, 1), { key: "a", index: 0, wrapped: false }, "no cursor: the first");
  assert.deepEqual(stepFrom(order, null, -1), { key: "c", index: 2, wrapped: false }, "no cursor: the last");
  assert.equal(stepFrom([], null, 1), null);
});

test("a step from a decided suggestion goes on from its place: Next is not sent back to the first", () => {
  const order = [{ key: "a", pos: [0, 1] }, { key: "c", pos: [0, 9] }];
  assert.equal(stepFrom(order, { key: "b", pos: [0, 5] }, 1).key, "c");
  assert.equal(stepFrom(order, { key: "b", pos: [0, 5] }, -1).key, "a");
  // a decided note's successor took its index: Next lands on it
  const later = [{ key: "n2", pos: [0, 3] }, { key: "n3", pos: [0, 4] }];
  assert.equal(stepFrom(later, { key: "n1", pos: [0, 3] }, 1).key, "n2");
  assert.equal(stepFrom(later, { key: "n1", pos: [0, 3] }, -1).key, "n3", "nothing before it: Previous wraps to the last");
  // the last one decided: Next wraps to the first
  assert.deepEqual(stepFrom(order, { key: "z", pos: [0, 20] }, 1), { key: "a", index: 0, wrapped: true });
  // a key named alone (a chat card's jump to a note not on this page any more): from the first
  assert.equal(stepFrom(order, { key: "gone", pos: null }, 1).key, "a");
});

test("the code view's drawn heads step by offset: two at one place in the order drawn, a caret between two to its neighbours", () => {
  const heads = [{ key: "a", pos: [0, 10] }, { key: "b", pos: [0, 20] }, { key: "c", pos: [0, 20] }, { key: "d", pos: [0, 30] }];
  const step = (at, key, delta, list = heads) => {
    const got = stepFrom(list, { key, pos: [0, at] }, delta);
    return [got.key, got.wrapped];
  };
  assert.deepEqual(step(20, "b", 1), ["c", false], "the head at the same place comes next");
  assert.deepEqual(step(20, "c", -1), ["b", false]);
  assert.deepEqual(step(15, "", 1), ["b", false], "from between two, the next");
  assert.deepEqual(step(15, "", -1), ["a", false], "and the one before");
  assert.deepEqual(step(35, "", 1), ["a", true], "past the last it wraps to the first");
  assert.deepEqual(step(5, "", -1), ["d", true], "before the first, to the last");
  assert.deepEqual(step(20, "b", 1, heads.filter((h) => h.key !== "b")), ["c", false], "a decided head whose drawing went: on from its place, the one there not passed");
});
