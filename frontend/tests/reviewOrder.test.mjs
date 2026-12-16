// The order a page's suggestions are stepped through and the step from the
// review's one cursor (chat/reviewOrder.js): notes in tree order, then
// notes the tree no longer holds (the header's), the file's hunks by line
// (the code view's strip's), after every note; a step
// from a suggestion still there goes by index, one from a decided
// suggestion or a caret by position, so nothing is passed over; both ends
// wrap.
import assert from "node:assert/strict";
import { test } from "node:test";
import { caretCursor, cursorIndex, fileOrder, inTreeOrder, stepFrom, wrapNote } from "../src/chat/reviewOrder.js";

const hunk = (key, line) => ({ blockId: key, type: "file", line });
const keys = (order) => order.map((item) => item.key);

test("a page's order: its notes as the tree holds them, a loose note after; the code view's caret after them all", () => {
  const blocks = [{ id: "a", children: [{ id: "a1" }] }, { id: "b" }];
  const changes = new Map([["b", { type: "edit" }], ["a1", { type: "edit" }], ["x", { type: "edit" }]]);
  const order = inTreeOrder(blocks, "page", ["b", "x", "a1"], changes);
  assert.deepEqual(keys(order), ["a1", "b", "x"]);
  assert.deepEqual(stepFrom(order, caretCursor(3), 1), { key: "a1", index: 0, wrapped: true }, "a caret at line 3 still comes after the notes");
  assert.equal(stepFrom(order, caretCursor(3), -1).key, "x");
});

test("hunks at one line order by key, so each one is reached", () => {
  assert.deepEqual(keys(fileOrder([hunk("file:b", 7), hunk("file:a", 7), hunk("file:c", 2)])), ["file:c", "file:a", "file:b"]);
});

test("a decided hunk still comes after its same-line sibling for Next and Previous", () => {
  const order = fileOrder([hunk("file:x", 1200), hunk("file:z", 1300)]);
  const [cursor] = fileOrder([hunk("file:y", 1200)]);
  assert.deepEqual([stepFrom(order, cursor, 1), stepFrom(order, cursor, -1)], [
    { key: "file:z", index: 1, wrapped: false },
    { key: "file:x", index: 0, wrapped: false },
  ]);
});

test("the cursor counts only while its key is in the order", () => {
  const order = fileOrder([hunk("file:a", 5), hunk("file:b", 5)]);
  assert.equal(cursorIndex(order, { key: "file:b" }), 1);
  assert.equal(cursorIndex(order.slice(0, 1), order[1]), -1);
  assert.equal(cursorIndex(order, caretCursor(5)), -1);
  assert.equal(cursorIndex(order, null), -1);
});

test("wrapping again announces the same end with a fresh live region value", () => {
  const first = wrapNote(1, ""), again = wrapNote(1, first);
  assert.equal(first, again + "\u200b");
  assert.equal(wrapNote(1, again), first);
  assert.notEqual(wrapNote(-1, first), again, "the opposite direction announces the other end");
});

test("a step from a suggestion still there goes by index and wraps at both ends", () => {
  const order = fileOrder([hunk("file:a", 1), hunk("file:b", 5), hunk("file:c", 9)]);
  assert.deepEqual(stepFrom(order, order[1], 1), { key: "file:c", index: 2, wrapped: false });
  assert.deepEqual(stepFrom(order, order[2], 1), { key: "file:a", index: 0, wrapped: true });
  assert.deepEqual(stepFrom(order, order[0], -1), { key: "file:c", index: 2, wrapped: true });
  assert.deepEqual(stepFrom(order, null, 1), { key: "file:a", index: 0, wrapped: false }, "no cursor: the first");
  assert.deepEqual(stepFrom(order, null, -1), { key: "file:c", index: 2, wrapped: false }, "no cursor: the last");
  assert.equal(stepFrom([], null, 1), null);
});

test("a step from a decided suggestion goes on from its place: Next is not sent back to the first", () => {
  const order = fileOrder([hunk("file:a", 1), hunk("file:c", 9)]);
  const [cursor] = fileOrder([hunk("file:b", 5)]);
  assert.equal(stepFrom(order, cursor, 1).key, "file:c");
  assert.equal(stepFrom(order, cursor, -1).key, "file:a");
  // a decided note's successor took its index: Next lands on it
  const notes = [{ key: "n2", pos: [0, 3] }, { key: "n3", pos: [0, 4] }];
  assert.equal(stepFrom(notes, { key: "n1", pos: [0, 3] }, 1).key, "n2");
  assert.equal(stepFrom(notes, { key: "n1", pos: [0, 3] }, -1).key, "n3", "nothing before it: Previous wraps to the last");
  // the last one decided: Next wraps to the first
  assert.deepEqual(stepFrom(order, fileOrder([hunk("file:z", 20)])[0], 1), { key: "file:a", index: 0, wrapped: true });
  // a key named alone (a chat card's jump to a note not on this page any more): from the first
  assert.equal(stepFrom(order, { key: "gone", pos: null }, 1).key, "file:a");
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

test("a caret between hunks steps from its line; one inside a hunk steps past it", () => {
  const order = fileOrder([hunk("file:a", 1), hunk("file:b", 5), hunk("file:c", 9)]);
  assert.equal(stepFrom(order, caretCursor(6), 1).key, "file:c");
  assert.equal(stepFrom(order, caretCursor(6), -1).key, "file:b");
  assert.equal(stepFrom(order, caretCursor(5), 1).key, "file:b", "a caret comes before the hunks on its line");
  const [inside] = fileOrder([hunk("file:b", 5)]);
  assert.equal(stepFrom(order, inside, 1).key, "file:c");
  assert.equal(stepFrom(order, inside, -1).key, "file:a");
});
