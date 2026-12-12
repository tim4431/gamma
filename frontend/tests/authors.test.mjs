// node --test tests/authors.test.mjs (from frontend/) — who drew a stroke
// and made a block, as this tab writes and names them
// (collaboration/authors.js): the stamp on a stroke it draws, the names a
// label shows, and the line under the ink selection menu.
import assert from "node:assert/strict";
import { test } from "node:test";
import { authorName, drawnBy, linkWriter, setWriter, stamped, strokeAuthors, strokesByline } from "../src/collaboration/authors.js";

test("a stroke this tab draws carries its writer's name, and none before the tab knows it", () => {
  setWriter("");
  assert.ok(!("by" in stamped({ id: "a" })));
  setWriter("alice");
  assert.deepEqual(stamped({ id: "a" }), { id: "a", by: "alice" });
  assert.equal(linkWriter("Sam"), "link:Sam");
});

test("a name reads as you, the name, a link visitor's, or Unknown", () => {
  setWriter("alice");
  assert.deepEqual(["alice", "bob", "link:Sam", undefined, ""].map(authorName), ["you", "bob", "Sam (via link)", "Unknown", "Unknown"]);
});

test("the selection's line: one stroke's author and time, several strokes' authors most first and Unknown last", () => {
  setWriter("alice");
  assert.equal(strokesByline([{ by: "bob" }]), "Drawn by bob");
  assert.match(strokesByline([{ by: "bob", t0: Date.UTC(2026, 11, 3, 14, 5) }]), /^Drawn by bob · .*2026/);
  assert.equal(strokesByline([{}]), "Drawn by Unknown");
  const strokes = [{ by: "bob" }, {}, { by: "alice" }, { by: "alice" }];
  assert.deepEqual(strokeAuthors(strokes), [{ by: "alice", n: 2 }, { by: "bob", n: 1 }, { by: null, n: 1 }]);
  assert.equal(strokesByline(strokes), "Drawn by you, bob and Unknown");
  const crowd = ["a", "b", "c", "d", "e"].map((by) => ({ by }));
  assert.equal(drawnBy(crowd), "a, b, c and 2 others");
});
