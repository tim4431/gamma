import assert from "node:assert/strict";
import { test } from "node:test";
import { noteReview } from "../src/chat/noteReview.js";
import { folderReview } from "../src/explorer/folderReview.js";

// The surfaces set to Reading, as editor/pageReading.js useReadingSets gives them.
const sets = ({ notes = [], file = [] } = {}) => ({ notes: new Set(notes), file: new Set(file) });

test("the folder lists each file once by path and decides editable changes in journal order, each held by its own surface", () => {
  const rows = [
    { page_id: "z", path: "src/paper.tex", id: "old", kind: "file" },
    { page_id: "read", path: "paper.tex", id: "readOnly", kind: "file" },
    { page_id: "a", path: "notes.md", id: "note", kind: "edit", block_id: "b" },
    { page_id: "z", path: "src/paper.tex", id: "new", kind: "file" },
  ];
  // the file of "read" set to Reading; the notes of "z" too, which holds no hunk of z's file
  const { files, ids } = folderReview(rows, sets({ file: ["read"], notes: ["z"] }));
  assert.deepEqual(files.map((f) => [f.path, f.ids, f.reading]), [
    ["notes.md", ["note"], ""], ["paper.tex", ["readOnly"], "This file is set to Reading"], ["src/paper.tex", ["old", "new"], ""],
  ]);
  assert.deepEqual(ids, ["old", "note", "new"]);
  assert.equal(files[0].landing.blockId, "b");
  assert.equal(files[2].landing.file, "file:old");
  // a note change waits on its page's notes
  assert.equal(folderReview(rows, sets({ notes: ["a"] })).files[0].reading, "This page is set to Reading");
  assert.deepEqual(folderReview([], sets()), { files: [], ids: [], recent: [] });
});

test("edits decided lately are listed apart, newest first as the server sends them, and never decided by the folder's buttons", () => {
  const rows = [
    { page_id: "z", path: "main.tex", id: "open", kind: "file", state: "open" },
    { page_id: "z", path: "main.tex", id: "kept", kind: "file", state: "kept", at: "2026-12-13T09:00:00Z", decided_at: "2026-12-13T11:00:00Z", line: 40 },
    { page_id: "read", path: "old.tex", id: "undone", kind: "file", state: "undone", at: "2026-12-12T09:00:00Z" },
  ];
  const { files, ids, recent } = folderReview(rows, sets({ file: ["read"] }));
  assert.deepEqual(files.map((f) => [f.path, f.ids]), [["main.tex", ["open"]]]);
  assert.deepEqual(ids, ["open"]);
  assert.deepEqual(recent, [
    { id: "kept", pageId: "z", path: "main.tex", line: 40, state: "kept", at: "2026-12-13T11:00:00Z", reading: "" },
    { id: "undone", pageId: "read", path: "old.tex", line: 0, state: "undone", at: "2026-12-12T09:00:00Z", reading: "This file is set to Reading" },
  ]);
});

test("Reject all stops when another editor accepts one of the suggestions", async () => {
  const requests = [];
  noteReview.setRequest(async (path, init) => {
    requests.push([path, JSON.parse(init.body)]);
    return path.endsWith("/note") ? { state: "kept", noop: true } : { state: "undone" };
  });
  const steps = [];
  const onStep = (id, n) => steps.push([id, n]);
  assert.equal(await noteReview.decideMany(["old", "note", "new"], "reject", { onStep }), false);
  assert.deepEqual(steps, [["new", 1], ["note", 2]]);
  const reject = { decision: "undo", force: false, open_only: true };
  assert.deepEqual(requests, [["/ai/changes/new", reject], ["/ai/changes/note", reject]]);
  const { states } = noteReview.getSnapshot();
  assert.equal(states.get("new"), "undone");
  assert.equal(states.get("note"), "kept");
  assert.equal(states.has("old"), false);
  await noteReview.decideMany(["note"], "undo");
  assert.deepEqual(requests.at(-1), ["/ai/changes/note", { decision: "undo", force: false }], "an explicit Undo still works");
});

test("Accept all reports a suggestion that changed while the list was open", async () => {
  noteReview.setRequest(async (path, init) => {
    assert.equal(path, "/ai/changes/keep");
    assert.deepEqual(JSON.parse(init.body), { ids: ["a", "b"] });
    return { kept: ["b"] };
  });
  assert.equal(await noteReview.decideMany(["a", "b"], "keep"), false);
  assert.equal(noteReview.getSnapshot().states.get("b"), "kept");
  assert.equal(noteReview.getSnapshot().states.has("a"), false);
});
