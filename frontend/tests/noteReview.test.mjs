// The page's suggestions as one store (chat/noteReview.js): what each
// change draws in its notes and how a block's edits in a row chain, naming
// their authors; a page's suggestions read from the server while something
// on screen draws the page, one read at a time, a batch's rows merged as
// its answer brings them; a reply's change drawn as it lands when the
// journal took it as a suggestion; Accept and Reject (one change, a block's
// steps newest first, a page's all), Accept taking the journal's word; the
// refusal a Reject or an Accept meets; a change shown from its row in the
// chat until hidden or decided, every note of a paste; where a placed
// block, a change of its properties and one deleted are drawn on their
// surface; where a jump to a change lands; the account's Editing /
// Reviewing mode, a read never undoing a switch; and the states the reply's
// rows read.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setViewer } from "../src/chat/agents.js";
import {
  changeKind, changeLanding, deletedAt, drawsText, fileKey, noteChanges, noteReview, objectFrame, surfaceKey, withChange,
} from "../src/chat/noteReview.js";
import { clearHistory, createHistory, historyDepths, observeTree, undoStep } from "../src/editor/blockHistory.js";

const edit = (id, before, after, extra = {}) => ({ kind: "edit", tool: "edit_block", block_id: id, page_id: "p",
  summary: "Edited a note", revert: { before, after }, ...extra });
const create = (id, after, extra = {}) => ({ kind: "create", tool: "create_block", block_id: id, page_id: "p",
  summary: "Added a note", revert: { after, parent: "p", position: "a0" }, ...extra });
const move = (id) => ({ kind: "move", tool: "move_block", block_id: id, page_id: "p", summary: "Moved a note", revert: { parent: "q" } });
// delete_block's record: its subtree's rows, the deleted note first
// ([id, parent_id, position, content, properties], gamma/ai_tools/notes.py).
const remove = (id, rows, extra = {}) => ({ kind: "delete", tool: "delete_block", block_id: id, page_id: "p",
  summary: "Deleted a note", revert: { blocks: rows }, ...extra });
const row = (changeId, action, { at = "2026-11-25T10:00:00.000000Z", state = "open" } = {}) => ({
  ...action, id: changeId, change_id: changeId, at, state, agent: { id: "tok", name: "Codex", for: "tim" } });
// The route's rows name their change by `id` alone (GET /api/ai/changes).
const served = (answer) => (answer?.changes ? { ...answer, changes: answer.changes.map(({ change_id, ...r }) => r) } : answer);

// A fake server: answers each request with `answer(path, body, init)` and keeps them.
function server(answer = () => ({})) {
  const asked = [];
  noteReview.setRequest(async (path, init) => {
    const body = init?.body ? JSON.parse(init.body) : null;
    asked.push([path, body]);
    return served(await answer(path, body, init));
  });
  return asked;
}
const snap = () => noteReview.getSnapshot();
const onPage = (rows) => server((path) => (path.startsWith("/ai/changes?page_id=") ? { changes: rows } : {}));
const pageReads = (asked) => asked.filter(([path]) => path.startsWith("/ai/changes?page_id=")).map(([path]) => path);
// Every promise on its way settled (a timer comes after them).
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

test("each change draws in its notes by its kind", () => {
  assert.deepEqual(noteChanges(edit("b", "old", "new")), [{ pageId: "p", blockId: "b", type: "edit", before: "old", after: "new" }]);
  assert.deepEqual(noteChanges(create("n", "fresh")), [{ pageId: "p", blockId: "n", type: "add", before: "", after: "fresh" }]);
  // a paste: each block it made, as new
  const paste = { tool: "create_block", block_id: "h", page_id: "p", revert: { blocks: [["h", "p", "a0", "## Head", "{}"],
    ["c", "h", "a0", "under it", "{}"]] } };
  assert.deepEqual(noteChanges(paste).map((c) => [c.blockId, c.type, c.after]), [["h", "add", "## Head"], ["c", "add", "under it"]]);
  // a move, a drawing and a highlight are their blocks, drawn as they are
  assert.equal(noteChanges({ tool: "move_block", block_id: "m", revert: { parent: "x" } })[0].type, "move");
  for (const tool of ["draw", "add_text_box", "place_picture", "highlight"]) {
    assert.equal(noteChanges({ tool, kind: "create", block_id: "o", revert: { after: "", parent: "p" } })[0].type, "object", tool);
  }
  // a deletion: the note that went, where it was, and how many went with it
  const gone = noteChanges(remove("d", [["d", "p", "a5", "Old note", "{}"], ["d1", "d", "a0", "under", "{}"], ["d2", "d1", "a0", "", "{}"]]));
  assert.deepEqual(gone, [{ pageId: "p", blockId: "d", type: "delete", before: "Old note", after: "", parentId: "p", position: "a5",
    count: 2, under: ["d1", "d2"] }]);
  for (const a of [
    edit("b", "same", "same"), edit("b", "a", "b", { error: true }), edit("b", "a", "b", { noop: true }),
    edit("b", "a", "b", { reverted: true }), edit("b", "a", "b", { revert: undefined }),
    remove("b", []), { kind: "read", tool: "read_block", block_id: "b" },
  ]) assert.deepEqual(noteChanges(a), [], JSON.stringify(a));
});

test("edits of one block in a row are one change; it waits while one step does", () => {
  let changes = withChange(new Map(), row("c1", edit("b", "one", "two"), { state: "kept" }));
  changes = withChange(changes, row("c2", edit("b", "two", "three"), { at: "2026-11-25T10:00:05.000000Z" }));
  const c = changes.get("b");
  assert.deepEqual([c.before, c.after, c.ids, c.state, c.type, c.at],
    ["one", "three", ["c1", "c2"], "open", "edit", "2026-11-25T10:00:05.000000Z"]);
  assert.deepEqual(c.authors, [{ stamp: { id: "tok", name: "Codex", for: "tim" } }], "the agent's stamp, once, for its name in full");
  // Back where it started: nothing to draw once every step is kept; while
  // one waits it is drawn, so Accept and Reject reach it.
  const back = withChange(withChange(new Map(), row("k1", edit("b", "one", "two"), { state: "kept" })),
    row("k2", edit("b", "two", "one"), { state: "kept" }));
  assert.equal(back.has("b"), false);
  const waits = withChange(changes, row("c3", edit("b", "three", "one"))).get("b");
  assert.deepEqual([waits.before, waits.after, waits.ids, waits.state], ["one", "one", ["c1", "c2", "c3"], "open"]);
  // The block was changed in between (someone typed): the new edit is drawn
  // alone, the earlier step that waits kept in it.
  const fresh = withChange(changes, row("c4", edit("b", "typed", "four"), { state: "kept" })).get("b");
  assert.deepEqual([fresh.before, fresh.after, fresh.ids, fresh.state], ["typed", "four", ["c2", "c4"], "open"]);
  // An edit on top of a new note keeps the note new; a move joins the change.
  let made = withChange(withChange(new Map(), row("c5", create("n", "draft"))), row("c6", edit("n", "draft", "final")));
  made = withChange(made, row("c7", move("n")));
  assert.deepEqual([made.get("n").type, made.get("n").before, made.get("n").after, made.get("n").ids], ["add", "", "final", ["c5", "c6", "c7"]]);
  // An edit after a move is drawn as the edit, the move's id kept in it.
  const moved = withChange(withChange(new Map(), row("m1", move("b"))), row("e1", edit("b", "one", "two"))).get("b");
  assert.deepEqual([moved.type, moved.before, moved.after, moved.ids, moved.state], ["edit", "one", "two", ["m1", "e1"], "open"]);
  // A text box the agent placed and then edited stays the placed block.
  const box = { tool: "add_text_box", kind: "create", block_id: "t", page_id: "p", revert: { after: "", parent: "p", position: "a0" } };
  const boxed = withChange(withChange(new Map(), row("o1", box)), row("o2", edit("t", "Note", "Note!"))).get("t");
  assert.deepEqual([boxed.type, boxed.ids], ["object", ["o1", "o2"]]);
  assert.equal(withChange(changes, { kind: "read", tool: "read_block" }), changes, "nothing to add: the same map");
});

test("a deletion takes the note's own change and those of the notes that went with it", () => {
  let changes = withChange(new Map(), row("x1", edit("d", "a", "b"), { at: "2026-11-25T10:00:01Z" }));
  changes = withChange(changes, row("x2", create("c", "child"), { at: "2026-11-25T10:00:02Z" }));
  changes = withChange(changes, row("x3", remove("d", [["d", "p", "a1", "b", "{}"], ["c", "d", "a0", "child", "{}"]]),
    { at: "2026-11-25T10:00:03Z" }));
  assert.deepEqual([...changes.keys()], ["d"], "the child's row is gone with it: its change is the deletion's");
  const d = changes.get("d");
  assert.deepEqual([d.type, d.before, d.parentId, d.position, d.count, d.ids], ["delete", "b", "p", "a1", 1, ["x1", "x2", "x3"]]);
  // the place it had among its parent's notes now, by its sibling key
  const kids = [{ id: "k0", position: "a0" }, { id: "local" }, { id: "k2", position: "a2" }];
  assert.equal(deletedAt(kids, d), 2);
  assert.equal(deletedAt([], d), 0);
  assert.equal(deletedAt([{ id: "k0", position: "a0" }], d), 1);
});

test("a page's suggestions come from the server, and one decided elsewhere goes", async () => {
  let rows = [row("c1", edit("x", "a", "b")), row("c2", edit("y", "c", "d"))];
  const asked = server((path) => (path.startsWith("/ai/changes?page_id=") ? { changes: rows } : {}));
  await noteReview.load("p");
  assert.deepEqual(asked.map(([path]) => path), ["/ai/changes?page_id=p"]);
  assert.deepEqual([...snap().changes].map(([id, c]) => [id, c.state, c.authors[0].stamp.name]), [["x", "open", "Codex"], ["y", "open", "Codex"]]);
  assert.deepEqual([snap().states.get("c1"), snap().states.get("c2")], ["open", "open"]);
  // Accepted or rejected in another tab: the next read leaves it out, and
  // its state is read again when a row asks.
  rows = rows.slice(1);
  await noteReview.load("p");
  assert.deepEqual([...snap().changes.keys()], ["y"]);
  assert.equal(snap().states.has("c1"), false);
  noteReview.drop("p");
  assert.equal(snap().changes.size, 0);
});

test("a reply's change is drawn as it lands when the journal took it as a suggestion", async () => {
  server();
  const unwatch = noteReview.watch("p");
  await flush();
  noteReview.landed(edit("z", "e", "f", { change_id: "c9", change_state: "open" }));
  assert.deepEqual([snap().changes.get("z").after, snap().changes.get("z").state, snap().states.get("c9")], ["f", "open", "open"]);
  noteReview.landed(edit("w", "g", "h", { change_id: "c10", change_state: "kept" }));
  assert.deepEqual([snap().changes.has("w"), snap().states.get("c10")], [false, "kept"], "kept: written, nothing drawn");
  noteReview.landed(edit("v", "i", "j"));
  assert.equal(snap().changes.has("v"), false, "a change the journal did not take is not drawn");
  noteReview.landed({ tool: "rename_page", change_id: "c11", change_state: "kept" });
  assert.equal(snap().states.get("c11"), "kept", "one no note draws still has its state");
  // a deletion made as a suggestion is drawn where the note was
  noteReview.landed(remove("gone", [["gone", "p", "a3", "Bye", "{}"]], { change_id: "c13", change_state: "open" }));
  assert.equal(snap().changes.get("gone").type, "delete");
  // on a page off screen: its state alone, the page reads its suggestions when it comes
  noteReview.landed(edit("u", "k", "l", { change_id: "c12", page_id: "elsewhere", change_state: "open" }));
  assert.deepEqual([snap().changes.has("u"), snap().states.get("c12")], [false, "open"]);
  unwatch();
  await flush();
  assert.equal(snap().changes.size, 0, "the page left the screen: dropped");
});

test("Accept keeps a suggestion and it goes; one not open is not accepted again", async () => {
  const asked = onPage([row("k1", edit("a", "1", "2")), row("k2", edit("b", "3", "4"))]);
  await noteReview.load("p");
  assert.equal(await noteReview.acceptBlock("a"), null);
  assert.deepEqual(asked.at(-1), ["/ai/changes/k1", { decision: "keep", force: false }]);
  assert.deepEqual([snap().changes.has("a"), snap().states.get("k1")], [false, "kept"]);
  const before = asked.length;
  await noteReview.acceptBlock("a");
  assert.equal(asked.length, before, "gone: nothing to accept");
  await noteReview.acceptPage("p");
  assert.deepEqual(asked.at(-1), ["/ai/changes/k2", { decision: "keep", force: false }], "Accept all keeps what is left");
  assert.equal(snap().changes.size, 0);
  noteReview.drop("p");
});

test("Reject takes a change's steps back newest first, and a refusal waits by its buttons", async () => {
  let refuse = "";
  const asked = server((path, body) => {
    if (path.startsWith("/ai/changes?page_id=")) {
      return { changes: [row("u1", edit("b", "one", "two"), { at: "2026-11-25T10:00:01Z" }),
        row("u2", edit("b", "two", "three"), { at: "2026-11-25T10:00:02Z" })] };
    }
    if (path === `/ai/changes/${refuse}` && !body.force) {
      throw Object.assign(new Error("It was typed in since."), { status: 409, data: { conflict: "changed" } });
    }
    return { state: "undone" };
  });
  const refused = (err) => ({ text: err.message, force: "Undo anyway" });
  await noteReview.load("p");
  assert.equal(await noteReview.rejectBlock("b", { refused }), null);
  assert.deepEqual(asked.slice(1).map(([path, body]) => [path, body.decision]),
    [["/ai/changes/u2", "undo"], ["/ai/changes/u1", "undo"]]);
  assert.equal(snap().changes.has("b"), false, "rejected: no longer drawn");
  assert.equal(snap().states.get("u1"), "undone");

  // The newest step refused: nothing changed, the suggestion still shows,
  // and its buttons say why until forced.
  refuse = "u2";
  await noteReview.load("p");
  assert.deepEqual(await noteReview.rejectBlock("b", { refused }), { text: "It was typed in since.", force: "Undo anyway" });
  assert.equal(snap().changes.has("b"), true);
  assert.deepEqual(snap().refusals.get("b"), { text: "It was typed in since.", force: "Undo anyway" });
  assert.equal(await noteReview.rejectBlock("b", { force: true, refused }), null);
  assert.equal(snap().refusals.has("b"), false);
  noteReview.drop("p");
});

test("Reject all goes newest first and stops at the first that stops", async () => {
  server((path, body) => {
    if (path.startsWith("/ai/changes?page_id=")) {
      return { changes: [row("a1", edit("old", "x", "y"), { at: "2026-11-25T10:00:01Z" }),
        row("a2", edit("new", "p", "q"), { at: "2026-11-25T10:00:02Z" }),
        row("a3", remove("gone", [["gone", "p", "a9", "Bye", "{}"]]), { at: "2026-11-25T10:00:03Z" })] };
    }
    if (path === "/ai/changes/a1" && !body.force) throw Object.assign(new Error("Moved since."), { status: 409 });
    return { state: "undone" };
  });
  await noteReview.load("p");
  const stopped = await noteReview.rejectPage("p");
  assert.deepEqual([stopped.change.blockId, stopped.why.text], ["old", "Moved since."], "the change it stopped at, and why");
  assert.deepEqual([...snap().changes.keys()], ["old"], "the newer ones went, the deletion first");
  assert.equal(snap().refusals.get("old").text, "Moved since.");
  noteReview.drop("p");
});

test("Reject all of the changes a filter holds leaves the others", async () => {
  const asked = server((path) => (path.startsWith("/ai/changes?page_id=")
    ? { changes: [row("n1", edit("note", "x", "y")), row("n2", edit("other", "p", "q"))] } : { state: "undone" }));
  await noteReview.load("p");
  assert.equal(await noteReview.rejectPage("p", { only: (c) => c.blockId === "other" }), null);
  assert.deepEqual(asked.filter(([path]) => !path.includes("?")).map(([path]) => path), ["/ai/changes/n2"]);
  assert.deepEqual([...snap().changes.keys()], ["note"]);
  noteReview.drop("p");
});

// A hunk of a work folder's file a computer agent's turn changed
// (gamma/file_changes.py's row): on the file's page, its record the lines
// with the version it was measured on, its turns the agents that wrote it.
const hunk = (line, before, after, turns = [{ turn: "t1", agent: { id: "computer:x:codex", name: "Codex" } }]) => ({
  kind: "file", tool: "edit_file", block_id: "f", page_id: "f", summary: "Edited a line of main.tex",
  revert: { path: "main.tex", hash: "v2", line, before, after, above: "", below: "", turns } });

test("an external file suggestion carries its origin without crediting Gamma AI or the folder's owner", () => {
  const saved = { ...row("disk", hunk(2, "old\n", "new\n", [])), source: "external", author: "", agent: {} };
  const change = withChange(new Map(), saved).get(fileKey("disk"));
  assert.deepEqual(change.authors, [{ external: true }]);
  assert.deepEqual([change.type, change.line, change.before, change.after], ["file", 2, "old\n", "new\n"]);
});

test("a hunk the server could not measure on the file's version names that version, for the code view's strip to list", () => {
  const stranded = hunk(4, "a\n", "A\n");
  stranded.revert = { ...stranded.revert, unplaced: "v3" };
  assert.equal(withChange(new Map(), row("u", stranded)).get(fileKey("u")).unplaced, "v3");
  assert.equal(withChange(new Map(), row("p", hunk(4, "a\n", "A\n"))).get(fileKey("p")).unplaced, "", "a placed one names none");
});

test("a hunk of a file is a change of its own: counted with the page's, landed on, accepted and rejected", async () => {
  const asked = server((path) => {
    if (path.startsWith("/ai/changes?page_id=")) {
      return { changes: [row("h2", hunk(9, "b\n", "B\n"), { at: "2026-11-25T10:00:00.000002Z" }),
        row("h1", hunk(3, "a\n", "A\n", [{ turn: "t1", agent: { name: "Codex" } }, { turn: "t2", agent: { name: "Claude Code" } }]),
          { at: "2026-11-25T10:00:00.000001Z" })] };
    }
    return { state: "undone" };
  });
  await noteReview.load("f");
  const one = snap().changes.get(fileKey("h1"));
  assert.deepEqual([one.type, one.line, one.hash, one.before, one.after, one.state], ["file", 3, "v2", "a\n", "A\n", "open"]);
  assert.deepEqual(one.authors.map((a) => a.stamp.name), ["Codex", "Claude Code"], "every agent its turns name");
  assert.equal(changeKind(hunk(1, "", "x\n")), "file");
  const landing = changeLanding(one);
  assert.deepEqual([landing.pageId, landing.file], ["f", fileKey("h1")], "the code view's jump to it");
  assert.equal(await noteReview.rejectBlock(fileKey("h2")), null);
  assert.deepEqual(asked.at(-1), ["/ai/changes/h2", { decision: "undo", open_only: true, force: false }]);
  assert.equal(await noteReview.acceptBlock(fileKey("h1")), null);
  assert.deepEqual(asked.at(-1), ["/ai/changes/h1", { decision: "keep", force: false }]);
  assert.equal(snap().changes.size, 0);
  noteReview.drop("f");
});

test("a decision waits for the file saves it needs: its hunk's page stops it, another page's failure does not", async () => {
  const asked = server((path) => (path.startsWith("/ai/changes?page_id=") ? { changes: [row("h1", hunk(3, "a\n", "A\n"))] } : { state: "kept" }));
  await noteReview.load("f");
  const flushed = [];
  const cannot = (page) => async () => { flushed.push(page); throw new Error(`not saved: ${page}`); };
  const off = [noteReview.registerFileFlush("f", cannot("f")), noteReview.registerFileFlush("g", cannot("g"))];
  try {
    await assert.rejects(noteReview.decide("h1", "keep"), /not saved: f/, "the hunk's own page could not save");
    assert.deepEqual(flushed, ["f"], "only its page");
    assert.equal(asked.filter(([path]) => path === "/ai/changes/h1").length, 0, "nothing decided");
    flushed.length = 0;
    // a card's change on a page off screen: every page is tried, none stops it
    await noteReview.decide("elsewhere", "keep");
    assert.deepEqual(flushed, ["f", "g"]);
    assert.deepEqual(asked.at(-1)[0], "/ai/changes/elsewhere");
  } finally {
    for (const fn of off) fn();
    noteReview.drop("f");
  }
});

test("a Reject, Undo or Redo that wrote the file reads it again; an Accept or a noop does not", async () => {
  let answer = { page_id: "f", state: "undone" };
  server(() => answer);
  const reread = [];
  const off = noteReview.registerFileFlush("f", async () => false, () => reread.push("f"));
  try {
    await noteReview.decide("c1", "reject");
    assert.deepEqual(reread, ["f"]);
    await noteReview.decide("c1", "redo");
    assert.equal(reread.length, 2);
    answer = { page_id: "f", state: "kept" };
    await noteReview.decide("c1", "keep");
    answer = { page_id: "f", noop: true, state: "undone" };
    await noteReview.decide("c1", "undo");
    assert.equal(reread.length, 2, "nothing was written");
  } finally {
    off();
  }
});

test("a decision on a hunk whose typing the flush saved, refused as gone, says so by the hunk that came in its place", async () => {
  let rows = [row("h1", hunk(3, "a\n", "A\n"))];
  server((path) => {
    if (path.startsWith("/ai/changes?page_id=")) return { changes: rows };
    throw Object.assign(new Error("That change is gone."), { status: 409, data: { conflict: "file_changed" } });
  });
  await noteReview.load("f");
  // the save folds the typing into the person's suggestion, which comes back under a new id
  const off = noteReview.registerFileFlush("f", async () => { rows = [row("h2", hunk(3, "a\n", "AB\n"))]; return true; });
  try {
    const why = await noteReview.rejectBlock(fileKey("h1"));
    assert.equal(why.text, "This suggestion changed with your typing: decide it again.");
    assert.equal(snap().refusals.get(fileKey("h2"))?.text, why.text, "shown by the new hunk's buttons");
    assert.equal(snap().changes.has(fileKey("h1")), false, "the page read again");
  } finally {
    off();
    noteReview.drop("f");
  }
});

test("an Accept of more ids than one request takes goes in parts", async () => {
  const ids = Array.from({ length: 600 }, (_, i) => `k${i}`);
  const asked = server((path, body) => (path === "/ai/changes/keep" ? { kept: body.ids } : {}));
  await noteReview.accept(ids);
  assert.deepEqual(asked.map(([path, body]) => [path, body.ids.length]), [["/ai/changes/keep", 500], ["/ai/changes/keep", 100]]);
  assert.equal(snap().states.get("k599"), "kept");
});

function recordedSteps(t, pageId) {
  const steps = [];
  const off = noteReview.onStep((step) => steps.push(step));
  t.after(() => { off(); noteReview.drop(pageId); });
  return steps;
}

const typedHunk = (id, line, after, author = "tim") => person(id, hunk(line, "a\n", after, []), author);
// The first flush saves Tim's typing. The journal drops a hunk it
// replaced if it was Tim's and keeps it if it was someone else's.
async function fileSave(t, before, after) {
  setViewer("tim");
  t.after(() => setViewer(""));
  const steps = recordedSteps(t, "f");
  let rows = before;
  const asked = server((path, body) => {
    if (path.includes("?page_id=")) return { changes: rows, reopen: true };
    const id = path.split("/").at(-1);
    const found = rows.find((r) => r.id === id);
    if (!body) return { change: found };
    if (body.ids) return { kept: body.ids.filter((key) => rows.some((r) => r.id === key)), stamp: "batch" };
    if (!found) {
      if (before.some((r) => r.id === id && r.author !== "tim")) return { state: "kept", noop: true };
      throw Object.assign(new Error("That change is gone."), { status: 404 });
    }
    if (body.decision === "reopen") return { state: "open", page_id: "f" };
    return { state: body.decision === "keep" ? "kept" : "undone", page_id: "f", stamp: id };
  });
  await noteReview.load("f");
  t.after(noteReview.registerFileFlush("f", async () => {
    if (rows === after) return false;
    rows = after;
    return true;
  }));
  return { steps, posts: () => asked.filter(([, body]) => body) };
}

function replacedHunk() {
  const note = row("note", edit("n", "1", "2", { page_id: "f" }));
  const listed = row("listed", hunk(1, "b\n", "B\n"), { at: "2026-11-25T10:00:01Z" });
  const old = typedHunk("old", 3, "A\n");
  const fresh = { ...typedHunk("fresh", 3, "AB\n"), at: "2026-11-25T10:00:02Z" };
  const other = typedHunk("other", 5, "C\n", "alice");
  return { before: [note, old, listed], after: [note, listed, fresh, other] };
}

test("Accept all keeps the listed file changes still open and the person's new typing", async (t) => {
  const { before, after } = replacedHunk();
  after.push(typedHunk("outside", 9, "D\n"));
  const { posts } = await fileSave(t, before, after);
  assert.equal(await noteReview.acceptPage("f", { only: (c) => c.type === "file" && c.line < 9 }), true);
  assert.deepEqual(posts(), [["/ai/changes/keep", { ids: ["listed", "fresh"] }]]);
  assert.deepEqual([...snap().changes.keys()], ["n", fileKey("other"), fileKey("outside")]);
});

test("Reject all takes back the person's new typing before the other listed changes", async (t) => {
  const { before, after } = replacedHunk();
  after.push(person("later", edit("n", "2", "3", { page_id: "f" }), "alice"));
  const { posts, steps } = await fileSave(t, before, after);
  assert.equal(await noteReview.rejectPage("f"), null);
  const reject = { decision: "undo", open_only: true, force: false };
  assert.deepEqual(posts(), [["/ai/changes/fresh", reject], ["/ai/changes/listed", reject], ["/ai/changes/note", reject]]);
  assert.deepEqual(steps.map((s) => s.decided.map((d) => d.changeId)), [["fresh", "listed", "note"]]);
  assert.deepEqual(snap().pages.get("f").map((r) => r.id), ["other", "later"], "both of Alice's new edits stay open");
});

test("Accept all on typing alone makes one Undo step with the depths before the save", async (t) => {
  const { posts, steps } = await fileSave(t, [], [typedHunk("first", 1, "A\n")]);
  const file = { undo: 4, redo: 0 }, notes = { undo: 2, redo: 0 };
  noteReview.configureHistory({ depths: () => ({ file, notes }) });
  t.after(() => noteReview.configureHistory());
  const press = noteReview.acceptPage("f");
  assert.equal(noteReview.stepping("f"), true);
  file.undo++;
  assert.equal(await press, true);
  assert.deepEqual(posts(), [["/ai/changes/first", { decision: "keep", force: false }]]);
  assert.deepEqual(steps.map((s) => [s.kind, s.depths.file.undo, s.depths.notes.undo]), [["accept", 4, 2]]);
  assert.deepEqual(await noteReview.undoStep(steps[0]), { ok: true });
  assert.deepEqual(posts().at(-1), ["/ai/changes/first", { decision: "reopen", stamp: "first" }]);
  assert.equal(snap().changes.get(fileKey("first")).state, "open");
});

test("a failed file save stops both page decisions before they reach a note", async (t) => {
  const asked = onPage([row("note", edit("n", "1", "2", { page_id: "f" }))]);
  await noteReview.load("f");
  t.after(() => noteReview.drop("f"));
  t.after(noteReview.registerFileFlush("f", async () => { throw new Error("Save refused."); }));
  await assert.rejects(noteReview.acceptPage("f"), /Save refused/);
  await assert.rejects(noteReview.rejectPage("f"), /Save refused/);
  assert.deepEqual(asked, [["/ai/changes?page_id=f", null]]);
});

test("Accept follows the person's replaced hunk and records the new id for Undo", async (t) => {
  const { before, after } = replacedHunk();
  const { posts, steps } = await fileSave(t, before, after);
  assert.equal(await noteReview.acceptBlock(fileKey("old")), null);
  assert.deepEqual(posts(), [["/ai/changes/fresh", { decision: "keep", force: false }]]);
  assert.deepEqual(steps.map((s) => s.decided.map((d) => [d.changeId, d.record.after])), [[["fresh", "AB\n"]]]);
  assert.equal(snap().states.get("fresh"), "kept");
  assert.equal(snap().states.get("other"), "open");
});

test("Reject follows the person's replaced hunk", async (t) => {
  const { before, after } = replacedHunk();
  const unchanged = typedHunk("unchanged", 8, "D\n");
  const { posts } = await fileSave(t, [...before, unchanged], [...after, unchanged]);
  assert.equal(await noteReview.rejectBlock(fileKey("old")), null);
  assert.deepEqual(posts(), [["/ai/changes/fresh", { decision: "undo", open_only: true, force: false }]]);
  assert.equal(snap().states.get("fresh"), "undone");
  assert.equal(snap().states.get("unchanged"), "open");
});

test("two new hunks of the person's own leave the replaced suggestion to decide again", async (t) => {
  const { posts, steps } = await fileSave(t, [typedHunk("old", 3, "A\n")],
    [typedHunk("one", 3, "AB\n"), typedHunk("two", 8, "C\n")]);
  const why = await noteReview.acceptBlock(fileKey("old"));
  assert.equal(why.text, "This suggestion changed with your typing: decide it again.");
  assert.deepEqual(posts(), [["/ai/changes/old", { decision: "keep", force: false }]]);
  assert.deepEqual([...snap().changes.keys()], [fileKey("one"), fileKey("two")]);
  assert.deepEqual(steps, []);
});

test("Reject leaves another person's hunk kept when typing closed it", async (t) => {
  const { posts, steps } = await fileSave(t, [typedHunk("theirs", 3, "A\n", "alice")], [typedHunk("mine", 3, "AB\n")]);
  assert.equal(await noteReview.rejectBlock(fileKey("theirs")), null);
  assert.deepEqual(posts(), [["/ai/changes/theirs", { decision: "undo", open_only: true, force: false }]]);
  assert.equal(snap().states.get("theirs"), "kept");
  assert.deepEqual(steps, []);
});

test("a server without reopen, a forced Reject and a skipped Accept leave no decision to undo", async (t) => {
  const page = "no-step";
  const steps = recordedSteps(t, page);
  let answer = { changes: [row("old-server", edit("old", "a", "b", { page_id: page }))] };
  server((path, body) => {
    if (!body) return answer;
    if (path.endsWith("/skipped")) return { state: "kept", page_id: page, noop: true };
    return { state: body.decision === "keep" ? "kept" : "undone", page_id: page, stamp: "s" };
  });
  await noteReview.load(page);
  await noteReview.decide("old-server", "keep");
  answer = { reopen: true, changes: ["forced", "skipped"].map((id) => row(id, edit(id, "a", "b", { page_id: page }))) };
  await noteReview.load(page);
  await noteReview.rejectBlock("forced", { force: true });
  assert.equal(snap().states.get("forced"), "undone");
  assert.equal(await noteReview.accept(["skipped"]), false);
  assert.deepEqual(steps, []);
  assert.equal(noteReview.topStep(page, "notes", false), null);
});

test("Accept all records just the rows the server kept, in its order, with their records", async (t) => {
  const page = "accept-all";
  const steps = recordedSteps(t, page);
  const changes = ["one", "two", "three"].map((id) => row(id, edit(id, "", id, { page_id: page })));
  server((path) => (path === "/ai/changes/keep" ? { kept: ["three", "one"], stamp: "batch" } : { changes, reopen: true }));
  await noteReview.load(page);
  assert.equal(await noteReview.acceptPage(page), false, "one was skipped");
  assert.equal(steps.length, 1);
  const [step] = steps;
  assert.deepEqual([step.pageId, step.kind], [page, "accept"]);
  assert.deepEqual(step.decided.map(({ changeId, stamp, record }) => [changeId, stamp, record]),
    [["three", "batch", changes[2].revert], ["one", "batch", changes[0].revert]]);
});

test("Reject all is one step across a block's chain and another block, separate from an Accept while it waits", async (t) => {
  const page = "reject-all";
  const steps = recordedSteps(t, page);
  const changes = [
    row("first", edit("chain", "a", "b", { page_id: page })),
    row("second", edit("chain", "b", "c", { page_id: page })),
    row("third", edit("newest", "d", "e", { page_id: page }), { at: "2026-11-25T10:00:01Z" }),
    row("beside", edit("other", "x", "y", { page_id: page })),
  ];
  let release;
  const waiting = new Promise((resolve) => { release = resolve; });
  server(async (path, body) => {
    if (!body) return { changes, reopen: true };
    if (body.decision === "keep") return { state: "kept", page_id: page, stamp: "kept" };
    const id = path.split("/").at(-1);
    if (id === "second") await waiting;
    return { state: "undone", page_id: page, stamp: `rejected-${id}`, noop: id === "second" };
  });
  await noteReview.load(page);
  const rejecting = noteReview.rejectPage(page, { only: (c) => c.blockId !== "other" });
  await flush();
  await noteReview.decide("beside", "keep");
  assert.equal(noteReview.stepping(page), true, "the Reject is still on its way");
  assert.equal(noteReview.stepping("elsewhere"), false);
  assert.deepEqual(await noteReview.undoStep(steps[0]), { ok: false, busy: true });
  release();
  assert.equal(await rejecting, null);
  assert.equal(noteReview.stepping(page), false);
  assert.deepEqual(steps.map((s) => [s.kind, s.decided.map((d) => [d.changeId, d.stamp])]), [
    ["accept", [["beside", "kept"]]],
    ["reject", [["third", "rejected-third"], ["second", "rejected-second"], ["first", "rejected-first"]]],
  ]);
  assert.notEqual(steps[0].id, steps[1].id);
});

test("a skipped Reject stops the batch and leaves one step for the decisions before it", async (t) => {
  const page = "reject-skip";
  const steps = recordedSteps(t, page);
  const ids = ["left", "skip", "taken"];
  const changes = ids.map((id) => row(id, edit(id, "a", "b", { page_id: page })));
  server((path, body) => {
    if (!body) return { changes, reopen: true };
    if (path.endsWith("/skip")) return { state: "kept", page_id: page, noop: true };
    return { state: "undone", page_id: page, stamp: "s" };
  });
  await noteReview.load(page);
  assert.equal(await noteReview.decideMany(ids, "reject"), false);
  assert.deepEqual(steps.map((s) => s.decided.map((d) => d.changeId)), [["taken"]]);
  assert.equal(snap().states.get("left"), "open");
});

test("an Accept in parts that fails midway settles what was kept and records it in one step, then throws", async (t) => {
  const page = "parts";
  const steps = recordedSteps(t, page);
  const ids = Array.from({ length: 600 }, (_, i) => `m${i}`);
  const changes = ids.map((id) => row(id, edit(id, "a", "b", { page_id: page })));
  let parts = 0;
  server((path, body) => {
    if (path !== "/ai/changes/keep") return { changes, reopen: true };
    parts += 1;
    if (parts === 2) throw Object.assign(new Error("The server is away."), { status: 503 });
    return { kept: body.ids, stamp: "part-one" };
  });
  await noteReview.load(page);
  await assert.rejects(noteReview.accept(ids), /The server is away/);
  assert.equal(noteReview.stepping(page), false);
  assert.deepEqual([snap().states.get("m0"), snap().states.get("m499"), snap().states.get("m500")], ["kept", "kept", "open"],
    "the first part kept, the second's left as they were");
  assert.equal(steps.length, 1);
  assert.deepEqual(steps[0].decided.map((d) => [d.changeId, d.stamp]), ids.slice(0, 500).map((id) => [id, "part-one"]));
});

// A journal that serves just its open rows on each page read. A test
// can answer a particular decision itself (a refusal, a late answer).
async function journal(t, page, ids, answer) {
  const steps = recordedSteps(t, page);
  const changes = ids.map((id) => row(id, edit(id, "", id, { page_id: page })));
  const open = new Set(ids);
  let stamp = 0;
  const asked = server(async (path, body) => {
    if (!body) return { reopen: true, changes: changes.filter((r) => open.has(r.id)) };
    const id = path.split("/").at(-1);
    const reply = await answer?.(id, body);
    if (reply) return reply;
    if (body.decision === "reopen") {
      open.add(id);
      return { state: "open", page_id: page };
    }
    for (const kept of body.ids || [id]) open.delete(kept);
    stamp++;
    return body.ids ? { kept: body.ids, stamp: String(stamp) } : { state: "kept", page_id: page, stamp: String(stamp) };
  });
  await noteReview.load(page);
  return { asked, steps, changes };
}

test("Undo reopens a batch backwards, Redo decides it forwards and the next Undo uses the new stamps", async (t) => {
  const page = "again";
  const { asked, steps } = await journal(t, page, ["a", "b"]);
  await noteReview.acceptPage(page);
  const [step] = steps;
  noteReview.drop(page);
  assert.equal(noteReview.topStep(page, "notes"), step, "leaving the page keeps its decisions");
  assert.deepEqual(await noteReview.undoStep(step), { ok: true });
  assert.deepEqual(asked.slice(-3), [
    ["/ai/changes/b", { decision: "reopen", stamp: "1" }],
    ["/ai/changes/a", { decision: "reopen", stamp: "1" }],
    ["/ai/changes?page_id=again", null],
  ]);
  assert.equal(noteReview.topStep(page, "notes"), null);
  assert.equal(noteReview.topStep(page, "file", true), step);
  assert.deepEqual(snap().pages.get(page).map((r) => r.id), ["a", "b"]);
  assert.deepEqual(await noteReview.redoStep(step), { ok: true });
  assert.deepEqual(asked.slice(-3), [
    ["/ai/changes/a", { decision: "keep", force: false }],
    ["/ai/changes/b", { decision: "keep", force: false }],
    ["/ai/changes?page_id=again", null],
  ]);
  assert.equal(snap().states.get("b"), "kept");
  assert.equal(noteReview.topStep(page, "notes", true), null);
  const done = noteReview.topStep(page, "notes");
  assert.equal(done.id, step.id);
  assert.deepEqual(await noteReview.undoStep(done), { ok: true });
  assert.deepEqual(asked.slice(-3, -1).map(([, body]) => body.stamp), ["3", "2"]);
  assert.equal(steps.length, 1, "replaying the step posted no second notice");
});

test("the notice undoes its own step below a later decision, just once", async (t) => {
  const page = "notice";
  const { steps, asked } = await journal(t, page, ["early", "late"]);
  await noteReview.acceptBlock("early");
  await noteReview.decide("late", "keep");
  assert.deepEqual(await noteReview.undoStep(steps[0]), { ok: true });
  assert.equal(noteReview.topStep(page, "notes"), steps[1]);
  assert.equal(noteReview.topStep(page, "notes", true), steps[0]);
  const before = asked.length;
  assert.equal((await noteReview.undoStep(steps[0])).ok, false);
  assert.equal(asked.length, before);
  await noteReview.acceptBlock("early");
  assert.equal(noteReview.topStep(page, "notes", true), null, "a new decision clears redo");
});

test("a folder decision keeps the first decided row's page and refreshes every page, even off screen", async (t) => {
  const steps = recordedSteps(t, "here");
  t.after(() => noteReview.drop("away"));
  const here = row("visible", edit("v", "1", "2", { page_id: "here" }));
  const away = row("hidden", edit("h", "3", "4", { page_id: "away" }));
  const asked = server((path, body) => {
    if (path.includes("?page_id=")) return { changes: [path.endsWith("here") ? here : away], reopen: true };
    if (!body) return { change: away };
    if (body.ids) return { kept: ["hidden", "visible"], stamp: "both" };
    return { state: "open", page_id: path.endsWith("visible") ? "here" : "away" };
  });
  await noteReview.load("here");
  await noteReview.decideMany(["visible", "hidden"], "keep");
  assert.equal(steps[0].pageId, "away");
  assert.deepEqual(steps[0].decided.map((d) => d.record), [away.revert, here.revert]);
  assert.deepEqual(await noteReview.undoStep(steps[0]), { ok: true });
  assert.deepEqual(pageReads(asked).slice(1).sort(), ["/ai/changes?page_id=away", "/ai/changes?page_id=here"]);
});

test("Undo Reject and Redo Reject reread a written file once and keep a stamped noop", async (t) => {
  const steps = recordedSteps(t, "f");
  const hunks = [row("above", hunk(1, "a", "A")), row("below", hunk(3, "b", "B"))];
  let open = true;
  const asked = server((path, body) => {
    if (!body) return { changes: open ? hunks : [], reopen: true };
    open = body.decision === "reopen";
    if (open) return { state: "open", page_id: "f" };
    return { state: "undone", page_id: "f", stamp: path, noop: path.endsWith("below") };
  });
  await noteReview.load("f");
  await noteReview.decideMany(["above", "below"], "reject");
  let reads = 0;
  t.after(noteReview.registerFileFlush("f", async () => true, () => { reads++; }));
  // Reopen records the exact lines put back, including their line endings.
  hunks[0] = row("above", hunk(1, "a\r\n", "A\r\n"));
  assert.deepEqual(await noteReview.undoStep(steps[0]), { ok: true });
  assert.equal(reads, 1);
  assert.deepEqual(await noteReview.redoStep(steps[0]), { ok: true });
  assert.equal(reads, 2);
  const reject = { decision: "undo", open_only: true, force: false };
  assert.deepEqual(asked.slice(3).filter(([, body]) => body), [
    ["/ai/changes/above", { decision: "reopen", stamp: "/ai/changes/above" }],
    ["/ai/changes/below", { decision: "reopen", stamp: "/ai/changes/below" }],
    ["/ai/changes/below", reject], ["/ai/changes/above", reject],
  ]);
});

test("Redo Accept all follows remeasured hunks but stops when their lines change", async (t) => {
  const steps = recordedSteps(t, "f");
  const hunks = [row("first", hunk(2, "a\n", "A\n")), row("second", hunk(5, "b\n", "B\n"))];
  const asked = server((path, body) => {
    if (!body) return { changes: hunks, reopen: true };
    if (body.ids) return { kept: body.ids, stamp: "batch" };
    return body.decision === "reopen" ? { state: "open", page_id: "f" } : { state: "kept", page_id: "f", stamp: path };
  });
  await noteReview.load("f");
  await noteReview.acceptPage("f");
  const [step] = steps;
  // The second hunk reopens before the first, so its context extends farther up.
  hunks[1] = { ...hunks[1], revert: { ...hunks[1].revert, above: "A\nmore\ncontext\n" } };
  assert.deepEqual(await noteReview.undoStep(step), { ok: true });
  // An unrelated save moves the first hunk while both are open.
  const moved = { ...hunks[0], revert: { ...hunks[0].revert, hash: "v3", line: 3 } };
  noteReview.merge("f", { rows: [moved] });
  assert.deepEqual(await noteReview.redoStep(step), { ok: true });
  assert.deepEqual(asked.slice(-3, -1).map(([path]) => path), ["/ai/changes/first", "/ai/changes/second"]);
  assert.deepEqual(await noteReview.undoStep(step), { ok: true });
  noteReview.merge("f", { rows: [row("first", hunk(2, "a\n", "edited\n"))] });
  const before = asked.length;
  assert.equal((await noteReview.redoStep(step)).ok, false);
  assert.deepEqual(asked.slice(before), [["/ai/changes?page_id=f", null]], "no changed hunk decided");
});

test("Redo checks each record again before deciding, even when the id stayed the same", async (t) => {
  const page = "fold";
  const { steps, asked, changes } = await journal(t, page, ["same", "grown"]);
  await noteReview.acceptPage(page);
  await noteReview.undoStep(steps[0]);
  changes[1] = row("grown", edit("grown", "", "more typing", { page_id: page }));
  noteReview.merge(page, { rows: [changes[1]] });
  const before = asked.length;
  const result = await noteReview.redoStep(steps[0]);
  assert.equal(result.ok, false);
  assert.match(result.error.message, /suggestion changed since/);
  assert.deepEqual(asked.slice(before).map(([path]) => path), ["/ai/changes/same", "/ai/changes?page_id=fold"]);
  assert.equal(snap().changes.get("grown").after, "more typing");
  assert.equal(noteReview.topStep(page, "notes", true), null);
  assert.deepEqual(noteReview.topStep(page, "notes").decided.map((d) => [d.changeId, d.stamp]), [["same", "2"]],
    "the rows already decided by Redo can still be undone");
});

test("a noop or refusal stops Undo, keeping the rows already reopened and using up the step", async (t) => {
  const refusal = Object.assign(new Error("Moved."), { status: 409, data: { conflict: "moved" } });
  for (const page of ["noop", "refused"]) {
    const { steps, asked } = await journal(t, page, ["left", "stop", "back"], (id, body) => {
      if (body.decision !== "reopen" || id !== "stop") return;
      if (page === "refused") throw refusal;
      return { state: "undone", page_id: page, noop: true };
    });
    await noteReview.acceptPage(page);
    const result = await noteReview.undoStep(steps[0]);
    assert.equal(result.ok, false);
    if (page === "refused") assert.equal(result.error, refusal, "the API error still carries its refusal");
    else {
      assert.match(result.error.message, /suggestion was decided since/);
      assert.equal(snap().states.get("stop"), "undone");
    }
    assert.deepEqual(asked.slice(2).map(([path]) => path), ["/ai/changes/back", "/ai/changes/stop", `/ai/changes?page_id=${page}`]);
    assert.deepEqual(snap().pages.get(page).map((r) => r.id), ["back"]);
    assert.equal(noteReview.topStep(page, "notes"), null);
    assert.equal(noteReview.topStep(page, "notes", true), null);
    assert.equal(noteReview.stepping(page), false);
    noteReview.drop(page);
  }
});

test("Undo and Redo retry a failed save and proceed when the file is clean", async (t) => {
  const page = "save";
  const order = [];
  const { steps } = await journal(t, page, ["note"], (id, body) => { order.push(body.decision); });
  await noteReview.accept(["note"]);
  const failed = new Error("Save refused.");
  let save = () => { throw failed; };
  t.after(noteReview.registerFileFlush(page, async () => { order.push("flush"); return save(); }, () => order.push("reread")));
  t.after(noteReview.registerFileFlush("elsewhere", () => { throw failed; }));
  assert.deepEqual(await noteReview.undoStep(steps[0]), { ok: false, error: failed });
  assert.equal(noteReview.topStep(page, "notes"), steps[0]);
  save = () => true;
  assert.deepEqual(await noteReview.undoStep(steps[0]), { ok: true });
  save = () => false; // already clean
  assert.deepEqual(await noteReview.redoStep(steps[0]), { ok: true });
  assert.deepEqual(order, ["keep", "flush", "flush", "reopen", "flush", "keep"]);
});

test("typing on each surface goes first, a reset lets a decision through, new typing drops redo", async (t) => {
  const page = "depths";
  const { steps } = await journal(t, page, ["typed"]);
  const file = { undo: 2, redo: 0 }, notes = { undo: 3, redo: 0 };
  noteReview.configureHistory({ depths: (pageId) => { assert.equal(pageId, page); return { file, notes }; } });
  t.after(() => noteReview.configureHistory());
  const accepting = noteReview.acceptBlock("typed");
  file.undo++;
  await accepting;
  const [step] = steps;
  assert.equal(step.depths.file.undo, 2, "read before the first await");
  assert.equal(noteReview.topStep(page, "file"), null);
  assert.equal(noteReview.topStep(page, "notes"), step);
  file.undo = 0;
  assert.equal(noteReview.topStep(page, "file"), step);
  notes.undo = 2;
  notes.redo = 1;
  await noteReview.undoStep(step);
  notes.undo--;
  notes.redo++;
  assert.equal(noteReview.topStep(page, "notes", true), null);
  assert.equal(noteReview.topStep(page, "file", true), step, "no history here");
  notes.undo++;
  notes.redo--;
  assert.equal(noteReview.topStep(page, "notes", true), step);
  await noteReview.redoStep(step);
  assert.equal(step.depths.notes.undo, 2);
  await noteReview.undoStep(step);
  notes.undo++;
  assert.equal(noteReview.topStep(page, "notes", true), null);
  assert.equal(noteReview.topStep(page, "file", true), null, "the redo is gone for both");
});

// App clears the notes' stack on each page switch. Each edit here is a
// separate entry, even when typed in quick succession.
function notesHistory(t) {
  const tree = (text) => ["a", "b"].map((id) => ({ id, content: text, properties: {}, children: [] }));
  const history = createHistory(tree(""));
  const options = {
    onHistoryDrop: (count) => noteReview.historyDropped(null, "notes", count),
    setBlocks: (blocks) => observeTree(history, blocks, options),
  };
  noteReview.configureHistory({ depths: () => ({ file: { undo: 0, redo: 0 }, notes: historyDepths(history) }) });
  t.after(() => noteReview.configureHistory());
  return {
    edit: (text) => options.setBlocks(tree(text)),
    leave: () => clearHistory(history, options.onHistoryDrop),
    undo: () => undoStep(history, options),
  };
}

test("after a page switch Undo takes new notes typing before the decision", async (t) => {
  const page = "back";
  const { steps } = await journal(t, page, ["switch"]);
  const notes = notesHistory(t);
  for (let i = 0; i < 6; i++) notes.edit(String(i));
  await noteReview.acceptPage(page);
  notes.leave();
  assert.equal(noteReview.topStep(page, "notes"), steps[0]);
  notes.edit("word");
  assert.equal(noteReview.topStep(page, "notes"), null);
  notes.undo();
  assert.equal(noteReview.topStep(page, "notes"), steps[0]);
});

test("typing at the notes cap goes first and typing after a reset drops the decision's Redo", async (t) => {
  const page = "full";
  const { steps } = await journal(t, page, ["capped"]);
  const notes = notesHistory(t);
  for (let i = 0; i < 200; i++) notes.edit(String(i));
  await noteReview.acceptPage(page);
  notes.edit("one more");
  assert.equal(noteReview.topStep(page, "notes"), null);
  notes.undo();
  assert.equal(noteReview.topStep(page, "notes"), steps[0]);
  assert.deepEqual(await noteReview.undoStep(steps[0]), { ok: true });
  notes.leave();
  assert.equal(noteReview.topStep(page, "notes", true), steps[0]);
  notes.edit("new");
  assert.equal(noteReview.topStep(page, "notes", true), null);
  assert.equal(noteReview.topStep(page, "file", true), null);
});

test("a press on typing not saved yet is one step, its depths taken before the save, and Undo waits for that", async (t) => {
  const page = "typing";
  const { steps, asked } = await journal(t, page, ["mine", "other"]);
  const file = { undo: 4, redo: 0 }, notes = { undo: 0, redo: 0 };
  noteReview.configureHistory({ depths: () => ({ file, notes }) });
  t.after(() => noteReview.configureHistory());
  let saved;
  const saving = new Promise((resolve) => { saved = resolve; });
  const press = noteReview.decideTyping(page, "keep", async () => { await saving; return [snap().changes.get("mine")]; });
  assert.equal(noteReview.stepping(page), true, "no Undo while the typing saves");
  file.undo++;
  saved();
  assert.equal(await press, true);
  assert.deepEqual(asked.at(-1), ["/ai/changes/mine", { decision: "keep", force: false }], "just what the save made");
  assert.deepEqual(steps.map((s) => [s.kind, s.depths.file.undo]), [["accept", 4]], "the depths of the press");
  assert.equal(await noteReview.decideTyping(page, "reject", async () => [snap().changes.get("other")]), null);
  assert.deepEqual(asked.at(-1), ["/ai/changes/other", { decision: "undo", open_only: true, force: false }]);
  assert.deepEqual(steps.map((s) => s.kind), ["accept", "reject"]);
});

test("while a page steps neither Undo nor Redo can start another request there", async (t) => {
  const page = "busy";
  let wait;
  const { steps, asked } = await journal(t, page, ["busy-row"], () => wait);
  await noteReview.acceptPage(page);
  for (const redo of [false, true]) {
    let release;
    wait = new Promise((resolve) => { release = resolve; });
    const stepping = redo ? noteReview.redoStep(steps[0]) : noteReview.undoStep(steps[0]);
    assert.equal(noteReview.stepping(page), true);
    assert.equal(noteReview.stepping("other"), false);
    const before = asked.length;
    assert.deepEqual(await noteReview.undoStep(steps[0]), { ok: false, busy: true });
    assert.deepEqual(await noteReview.redoStep(steps[0]), { ok: false, busy: true });
    assert.equal(asked.length, before);
    release();
    assert.deepEqual(await stepping, { ok: true });
    assert.equal(noteReview.stepping(page), false);
  }
});

test("the states a reply's rows ask for are read together", async () => {
  const asked = server(() => ({ states: { s1: "kept", s2: "undone" } }));
  noteReview.want("s1");
  noteReview.want("s2");
  noteReview.want("s3");
  noteReview.want("s1");
  await flush();
  assert.deepEqual(asked.map(([path]) => path), ["/ai/changes?ids=s1%2Cs2%2Cs3"]);
  assert.deepEqual([snap().states.get("s1"), snap().states.get("s2"), snap().states.get("s3")], ["kept", "undone", ""]);
  noteReview.want("s1");
  await flush();
  assert.equal(asked.length, 1, "a known state is not read again");
});

test("a placed block an agent made is framed where it sits on its surface", () => {
  const made = (tool, props, extra = {}) => ({ tool, kind: "create", block_id: "o", page_id: "pg", change_id: "x",
    revert: { after: "", parent: "pg", position: "a0", props }, ...extra });
  const pos = { pageNumber: 2, width: 600, height: 800, boundingRect: { x1: 10, y1: 20, x2: 110, y2: 40 }, rects: [] };
  assert.deepEqual(objectFrame(made("highlight", { pdf_position: pos })), { surface: "pg:2", frame: [600, 800], box: [10, 20, 110, 40] });
  assert.deepEqual(objectFrame(made("draw", { ink_url: "/api/uploads/i.ink", pdf_position: pos })).surface, "pg:2");
  assert.deepEqual(objectFrame(made("add_text_box", { text_box: { x: 60, y: 720, w: 180, h: 20 }, pdf_page: 2 })),
    { surface: "pg:2", frame: null, box: [60, 720, 240, 740] });
  // on a page of paper: the sheet it was made under
  const picture = { url: "/api/uploads/p.png", x: 1, y: 2, w: 30, h: 40 };
  const onSheet = objectFrame(made("place_picture", { picture }, { revert: {
    after: "", parent: "sheet-1", position: "a0", props: { picture } } }));
  assert.equal(onSheet.surface, "sheet-1");
  // and a sheet's layer reads it by the key the store files it under (markup/ReviewLayer.jsx)
  assert.equal(surfaceKey("pg", "sheet-1"), onSheet.surface);
  assert.equal(surfaceKey("pg", 2), objectFrame(made("highlight", { pdf_position: pos })).surface);
  // a drawing on a page of paper keeps its strokes in its file: its row draws it alone
  assert.equal(objectFrame(made("draw", { ink_url: "/api/uploads/i.ink" })), null);
  assert.equal(objectFrame(edit("b", "a", "b")), null);
});

test("a jump to a change lands on its note, a deleted note's struck row under its parent, a placed box's PDF page", () => {
  const at = (where) => [where.pageId, where.blockId, where.struck, where.pdfPage];
  assert.deepEqual(at(changeLanding(edit("a", "1", "2"))), ["p", "a", "", 0]);
  // a deleted note: its struck row, under its parent, the page's root for one at the top
  const gone = remove("c", [["c", "b", "a1", "Gone"], ["d", "c", "a0", "Under"]]);
  assert.deepEqual(at(changeLanding(gone)), ["p", "b", "c", 0]);
  assert.deepEqual(at(changeLanding(remove("c", [["c", "", "a1", "Gone"]]))), ["p", "p", "c", 0]);
  // from what the notes draw as from the record: the same place
  assert.deepEqual(at(changeLanding(withChange(new Map(), gone).get("c"))), ["p", "b", "c", 0]);
  // a text box on a PDF page lands at that page; a highlight and a drawing through their note
  const placed = (tool, props) => ({ tool, kind: "create", block_id: "o", page_id: "p", revert: { after: "", parent: "p", props } });
  assert.deepEqual(at(changeLanding(placed("add_text_box", { text_box: { x: 1, y: 2, w: 3, h: 4 }, pdf_page: 3 }))), ["p", "o", "", 3]);
  const pos = { pageNumber: 2, width: 600, height: 800, boundingRect: { x1: 1, y1: 2, x2: 3, y2: 4 } };
  assert.deepEqual(at(changeLanding(placed("draw", { ink_url: "/i.ink", pdf_position: pos }))), ["p", "o", "", 0]);
  // a record no note draws still names its note
  assert.deepEqual(at(changeLanding({ tool: "edit_block", block_id: "z", page_id: "q" })), ["q", "z", "", 0]);
});

test("a move and the edit after it are one suggestion, and Accept all keeps both", async () => {
  const asked = server((path, body) => (path.startsWith("/ai/changes?page_id=")
    ? { changes: [row("m1", move("b"), { at: "2026-11-25T10:00:01Z" }), row("e1", edit("b", "one", "two"), { at: "2026-11-25T10:00:02Z" })] }
    : path === "/ai/changes/keep" ? { kept: body.ids } : {}));
  await noteReview.load("p");
  assert.deepEqual(snap().changes.get("b").ids, ["m1", "e1"]);
  await noteReview.acceptPage("p");
  assert.deepEqual(asked.at(-1), ["/ai/changes/keep", { ids: ["m1", "e1"] }]);
  assert.deepEqual([snap().changes.has("b"), snap().states.get("e1")], [false, "kept"]);
  noteReview.drop("p");
});

test("Accept takes the journal's word: a change undone elsewhere meanwhile is never taken as kept", async () => {
  const made = { g1: edit("a", "1", "2"), g2: edit("b", "3", "4"), g3: edit("c", "5", "6") };
  const journal = new Map(Object.keys(made).map((id) => [id, "open"]));
  const asked = server((path, body) => {
    if (path.startsWith("/ai/changes?page_id=")) {
      return { changes: [...journal].filter(([, state]) => state === "open").map(([id, state]) => row(id, made[id], { state })) };
    }
    if (path === "/ai/changes/keep") {
      const kept = body.ids.filter((id) => journal.get(id) === "open");
      for (const id of kept) journal.set(id, "kept");
      return { kept };
    }
    const id = decodeURIComponent(path.split("/").pop());
    const was = journal.get(id);
    if (was === "open") journal.set(id, "kept");
    return was === "open" ? { state: "kept", page_id: "p" } : { state: was, page_id: "p", noop: true };
  });
  const unwatch = noteReview.watch("p");
  await flush();
  // undone in another tab before this one heard of it
  journal.set("g1", "undone");
  journal.set("g3", "undone");
  await noteReview.acceptBlock("a");
  assert.deepEqual([snap().states.get("g1"), snap().changes.has("a")], ["undone", false], "one: the answer's state");
  await noteReview.accept(["g2", "g3"]);
  await flush();
  assert.deepEqual([snap().states.get("g2"), snap().changes.has("b")], ["kept", false]);
  assert.notEqual(snap().states.get("g3"), "kept", "the batch: only the ids it kept");
  assert.equal(snap().changes.has("c"), false, "its page read again: undone, it is not drawn");
  assert.equal(pageReads(asked).length, 2);
  unwatch();
  await flush();
});

test("an Accept that fails says why by the block's buttons, as a Reject's refusal does", async () => {
  server((path) => {
    if (path.startsWith("/ai/changes?page_id=")) return { changes: [row("f1", edit("a", "1", "2"))] };
    throw new Error("The server is away.");
  });
  await noteReview.load("p");
  const why = { text: "The server is away.", force: "", diff: null };
  assert.deepEqual(await noteReview.acceptBlock("a"), why);
  assert.deepEqual([snap().refusals.get("a"), snap().changes.get("a").state], [why, "open"]);
  noteReview.clearRefusal("a");
  noteReview.drop("p");
});

test("a change shown from its row in the chat stays until hidden or decided, one at a time", async () => {
  server(() => ({ state: "kept" }));
  // a kept change: drawn from the row's own record
  assert.equal(noteReview.reveal(edit("a", "1", "2", { change_id: "r1" })), "a");
  const shown = snap().changes.get("a");
  assert.deepEqual([shown.before, shown.after, shown.state, shown.shown, snap().shown.blockId], ["1", "2", "kept", true, "a"]);
  // the next one shown takes its place
  assert.equal(noteReview.reveal(edit("b", "3", "4", { change_id: "r2" })), "b");
  assert.deepEqual([snap().changes.has("a"), snap().changes.get("b")?.shown], [false, true]);
  noteReview.hide();
  assert.deepEqual([snap().changes.has("b"), snap().shown], [false, null]);
  // decided (here, or redone from its row): it goes
  noteReview.reveal(edit("c", "5", "6", { change_id: "r3" }));
  await noteReview.decide("r3", "redo");
  assert.deepEqual([snap().changes.has("c"), snap().shown], [false, null]);
  // a paste of several notes draws every one of them
  const paste = { ...create("n1", "x"), revert: { blocks: [["n1", "p", "a0", "First"], ["n2", "p", "a1", "Second"]] } };
  assert.equal(noteReview.reveal({ ...paste, change_id: "r5" }), "n1");
  assert.deepEqual([snap().changes.get("n1")?.after, snap().changes.get("n2")?.after, snap().changes.get("n2")?.shown],
    ["First", "Second", true]);
  noteReview.hide();
  assert.deepEqual([snap().changes.has("n1"), snap().changes.has("n2")], [false, false]);
  // one undone (by the journal's word, or the mark its conversation saved)
  // shows nothing; one no note draws neither
  server(() => ({ state: "undone" }));
  await noteReview.decide("u1", "undo");
  assert.equal(noteReview.reveal(edit("e", "a", "b", { change_id: "u1" })), "");
  assert.equal(noteReview.reveal(edit("e", "a", "b", { reverted: true })), "");
  assert.equal(noteReview.reveal({ tool: "rename_page", change_id: "r4" }), "");
  assert.equal(snap().shown, null);
});

test("a press on a suggestion's row in the chat lands on the suggestion drawn already", async () => {
  onPage([row("s1", edit("a", "1", "2"))]);
  await noteReview.load("p");
  assert.equal(noteReview.reveal(edit("a", "1", "2", { change_id: "s1" })), "a");
  assert.deepEqual([snap().shown, snap().changes.get("a").state], [null, "open"], "not shown twice: the suggestion is drawn");
  // one the journal holds open on a page not read yet: drawn once it is read
  noteReview.landed(edit("z", "1", "2", { change_id: "s2", page_id: "later", change_state: "open" }));
  assert.equal(noteReview.reveal(edit("z", "1", "2", { change_id: "s2", page_id: "later" })), "z");
  assert.equal(snap().shown, null);
  noteReview.drop("p");
});

test("a page is read once while things on screen draw it, and dropped once the last goes", async () => {
  const asked = onPage([row("w1", edit("a", "1", "2"))]);
  const header = noteReview.watch("p");
  const pdfPage = noteReview.watch("p");
  await flush();
  assert.equal(pageReads(asked).length, 1, "the second reads nothing more");
  assert.equal(snap().changes.has("a"), true);
  header();
  header(); // a second call is nothing
  await flush();
  assert.equal(snap().changes.has("a"), true, "one of two gone: the rows stay");
  // gone and back in one render (a surface mounted again): kept, not read again
  pdfPage();
  const again = noteReview.watch("p");
  await flush();
  assert.deepEqual([pageReads(asked).length, snap().changes.has("a")], [1, true]);
  again();
  await flush();
  assert.equal(snap().changes.has("a"), false, "the last gone: dropped");
  assert.equal(pageReads(asked).length, 1);
});

test("the server's nudge reads again a page on screen alone", async () => {
  const asked = onPage([]);
  globalThis.window = new EventTarget();
  const nudge = (pageId) => globalThis.window.dispatchEvent(new CustomEvent("gamma:ai-changes", { detail: { pageId } }));
  try {
    const unwatch = noteReview.watch("p");
    await flush();
    nudge("p");
    nudge("elsewhere");
    await flush();
    assert.deepEqual(pageReads(asked), ["/ai/changes?page_id=p", "/ai/changes?page_id=p"]);
    unwatch();
    await flush();
    nudge("p");
    await flush();
    assert.equal(pageReads(asked).length, 2, "nothing on screen: no nudge is heard");
  } finally {
    delete globalThis.window;
  }
});

test("a page is read one read at a time: nudges meanwhile send one more after it; one sent before the page was dropped is left", async () => {
  const answers = [];
  noteReview.setRequest(() => new Promise((resolve) => answers.push(resolve)));
  const first = noteReview.load("p");
  const second = noteReview.load("p");
  const third = noteReview.load("p");
  assert.equal(answers.length, 1, "one read out at a time");
  answers[0](served({ changes: [row("o1", edit("b", "1", "2"))] }));
  await flush();
  assert.equal(answers.length, 2, "the nudges meanwhile: one read more, after the answer");
  assert.equal(snap().changes.has("b"), true);
  answers[1](served({ changes: [row("o2", edit("c", "3", "4"))] }));
  await Promise.all([first, second, third]);
  assert.equal(answers.length, 2);
  assert.deepEqual([snap().changes.has("b"), snap().changes.has("c")], [false, true], "the newer answer stands");
  const late = noteReview.load("p");
  noteReview.drop("p");
  answers[2](served({ changes: [row("o3", edit("d", "5", "6"))] }));
  await late;
  assert.deepEqual([snap().pages.has("p"), snap().changes.has("d")], [false, false], "dropped: the read on its way is left");
});

test("a state is not read again while its read is on its way, nor straight after a failed read", async () => {
  const clock = { now: 1_000_000 };
  noteReview.setClock({ now: () => clock.now });
  try {
    const asked = [];
    let answer = null;
    noteReview.setRequest((path) => {
      asked.push(path);
      return new Promise((resolve, reject) => { answer = { resolve, reject }; });
    });
    noteReview.want("slow1");
    await flush();
    noteReview.want("slow1");
    await flush();
    assert.equal(asked.length, 1, "on its way: not asked again");
    answer.resolve({ states: { slow1: "kept" } });
    await flush();
    assert.equal(snap().states.get("slow1"), "kept");
    noteReview.want("fail1");
    await flush();
    answer.reject(new Error("The server is away."));
    await flush();
    noteReview.want("fail1");
    await flush();
    assert.equal(asked.length, 2, "failed: not asked again on the next render");
    clock.now += 31_000;
    noteReview.want("fail1");
    await flush();
    assert.equal(asked.length, 3, "asked again once a while has passed");
    answer.resolve({ states: { fail1: "open" } });
    await flush();
    assert.equal(snap().states.get("fail1"), "open");
  } finally {
    noteReview.setClock();
  }
});

test("the account's mode is read from its pref and switched at once; a failed switch is put back", async () => {
  let stored = null;
  let fail = false;
  const asked = server((path, body, init) => {
    assert.equal(path, "/prefs/ai-review");
    if (init?.method === "PUT") {
      if (fail) throw new Error("The server is away.");
      stored = body.value;
      return { key: "ai-review" };
    }
    return { key: "ai-review", value: stored };
  });
  await noteReview.loadMode();
  assert.equal(snap().reviewing, false, "none stored: Editing");
  const switching = noteReview.setReviewing(true);
  assert.equal(snap().reviewing, true, "shown before the server answers");
  await switching;
  assert.deepEqual([asked.at(-1), stored], [["/prefs/ai-review", { value: true }], true]);
  await noteReview.loadMode();
  assert.equal(snap().reviewing, true);
  fail = true;
  await assert.rejects(noteReview.setReviewing(false), /The server is away/);
  assert.equal(snap().reviewing, true, "the write failed: as it was");
  // a read on its way when the mode is switched leaves the switch standing
  fail = false;
  stored = true;
  const reading = noteReview.loadMode();
  await noteReview.setReviewing(false);
  await reading;
  assert.equal(snap().reviewing, false);
});

test("a read of the mode sent while a switch is being written never undoes it, and a failed switch is still put back", async () => {
  // The server answers each request when the test lets it, in any order.
  const waiting = [];
  server((path, body, init) => new Promise((resolve, reject) => waiting.push({ put: init?.method === "PUT", resolve, reject })));
  const answer = (i, value) => waiting[i].resolve(waiting[i].put ? { key: "ai-review" } : { key: "ai-review", value });
  assert.equal(snap().reviewing, false);
  const switching = noteReview.setReviewing(true);
  const reading = noteReview.loadMode(); // the menu opening while the write is on its way
  answer(1, false); // the server read the pref before it wrote it
  await flush();
  assert.equal(snap().reviewing, true, "the read answered while the write was on its way is left");
  answer(0);
  await Promise.all([switching, reading]);
  assert.equal(snap().reviewing, true);
  // a read sent before the switch, answered after the write: left as well
  const before = noteReview.loadMode();
  const back = noteReview.setReviewing(false);
  answer(3);
  await back;
  answer(2, true);
  await before;
  assert.equal(snap().reviewing, false, "the read sent before the switch was overtaken by it");
  // a failed write puts the mode back, though a read was sent meanwhile
  const failing = noteReview.setReviewing(true);
  const meanwhile = noteReview.loadMode();
  waiting[4].reject(new Error("The server is away."));
  await assert.rejects(failing, /The server is away/);
  assert.equal(snap().reviewing, false, "put back as it was");
  answer(5, false);
  await meanwhile;
  assert.equal(snap().reviewing, false);
  // once nothing is being written, a read stands
  const later = noteReview.loadMode();
  answer(6, true);
  await later;
  assert.equal(snap().reviewing, true, "a read with no write about stands");
  const reset = noteReview.setReviewing(false);
  answer(7);
  await reset;
});

// A person's tracked edit (gamma/change_tracking.py): its author by
// username, no stamp.
const person = (changeId, action, author, extra = {}) => ({ ...row(changeId, action, extra), source: "person", author, agent: {} });
// A row as a batch's `changes` carries it (agent_changes.wire_rows): by `id` alone.
const wired = ({ change_id, ...r }) => r;

test("a change names every author of its steps once, in the order they acted, a person by username", () => {
  let changes = withChange(new Map(), person("p1", edit("b", "one", "two"), "alice"));
  changes = withChange(changes, row("p2", edit("b", "two", "three"), { at: "2026-11-25T10:00:05.000000Z" }));
  changes = withChange(changes, person("p3", edit("b", "three", "four"), "alice", { at: "2026-11-25T10:00:06.000000Z" }));
  const c = changes.get("b");
  assert.deepEqual([c.before, c.after, c.ids], ["one", "four", ["p1", "p2", "p3"]]);
  assert.deepEqual(c.authors, [{ person: "alice" }, { stamp: { id: "tok", name: "Codex", for: "tim" } }]);
  // two people on one block: one change, both named
  const both = withChange(changes, person("p4", edit("b", "four", "five"), "bob", { at: "2026-11-25T10:00:07.000000Z" })).get("b");
  assert.deepEqual(both.authors.map((a) => a.person ?? a.stamp.name), ["alice", "Codex", "bob"]);
  // an account deleted since: a person still, unnamed
  assert.deepEqual(withChange(new Map(), person("p5", edit("x", "a", "b"), "")).get("x").authors, [{ person: "" }]);
  // a reply's change that carries no stamp: an agent's
  assert.deepEqual(withChange(new Map(), { ...edit("y", "a", "b"), change_id: "p6", state: "open", at: "" }).get("y").authors, [{ stamp: null }]);
});

test("a batch's rows come with its answer: made or grown in their place, and those it dropped or closed go", async () => {
  server();
  const unwatch = noteReview.watch("p");
  await flush();
  noteReview.merge("p", { rows: [wired(person("m1", edit("a", "1", "2"), "alice"))], dropped: [], closed: {} });
  assert.deepEqual([snap().changes.get("a")?.after, snap().changes.get("a")?.authors, snap().states.get("m1")],
    ["2", [{ person: "alice" }], "open"], "drawn at once, before the page is read again");
  // more typing folded into the same row: the text grows, the row is one
  noteReview.merge("p", { rows: [wired(person("m1", edit("a", "1", "3"), "alice"))], dropped: [], closed: {} });
  assert.deepEqual([snap().changes.get("a").after, snap().changes.get("a").ids], ["3", ["m1"]]);
  // a row made earlier than one held goes before it, by when it was made
  noteReview.merge("p", { rows: [wired(person("m0", edit("z", "x", "y"), "bob", { at: "2026-11-25T09:00:00.000000Z" }))] });
  assert.deepEqual(snap().pages.get("p").map((r) => r.change_id), ["m0", "m1"]);
  // typed back to where it started: dropped, no state left to show
  noteReview.merge("p", { rows: [], dropped: ["m1"], closed: {} });
  assert.deepEqual([snap().changes.has("a"), snap().states.has("m1")], [false, false]);
  // the person's own AI's suggestion, typed over in Editing: closed as kept
  noteReview.merge("p", { rows: [], dropped: [], closed: { m0: "kept" } });
  assert.deepEqual([snap().changes.has("z"), snap().states.get("m0")], [false, "kept"]);
  // a page off screen holds nothing: it reads its suggestions when it comes
  noteReview.merge("elsewhere", { rows: [wired(person("m9", edit("q", "1", "2"), "alice", { page_id: "elsewhere" }))] });
  assert.deepEqual([snap().pages.has("elsewhere"), snap().states.get("m9")], [false, "open"]);
  unwatch();
  await flush();
});

test("the rows a batch brought while the page's read was out are laid over its answer", async () => {
  const answers = [];
  noteReview.setRequest(() => new Promise((resolve) => answers.push(resolve)));
  const unwatch = noteReview.watch("p");
  noteReview.merge("p", { rows: [wired(person("r1", edit("a", "1", "2"), "alice"))], dropped: [], closed: {} });
  // the server read the page before the batch: its answer does not hold the row
  answers[0](served({ changes: [row("r0", edit("b", "x", "y"))] }));
  await flush();
  assert.deepEqual([snap().changes.get("a")?.after, snap().changes.has("b")], ["2", true]);
  unwatch();
  await flush();
});

test("a change of a block's properties draws as the block, where it went, and lands on it", () => {
  const pos = (x1) => ({ pageNumber: 2, width: 600, height: 800, boundingRect: { x1, y1: 20, x2: x1 + 100, y2: 40 }, rects: [] });
  const moved = { tool: "highlight", kind: "props", block_id: "h", page_id: "pg",
    revert: { before: { pdf_position: pos(10), quote: "old" }, after: { pdf_position: pos(50), quote: "new" } } };
  assert.equal(changeKind(moved), "props");
  assert.deepEqual(noteChanges(moved).map((c) => [c.blockId, c.type]), [["h", "object"]]);
  assert.deepEqual(objectFrame(moved), { surface: "pg:2", frame: [600, 800], box: [50, 20, 150, 40] }, "where it went");
  // a recolour names no place: the block is framed where it is drawn (markup/ReviewLayer.jsx), or in its row
  assert.equal(objectFrame({ ...moved, revert: { before: { color: "#fde68a" }, after: { color: "#bae6fd" } } }), null);
  // a text box moved: its record names no surface, its block on the page does; the jump lands on its note
  const box = { tool: "add_text_box", kind: "props", block_id: "t", page_id: "pg",
    revert: { before: { text_box: { x: 1, y: 2, w: 3, h: 4 } }, after: { text_box: { x: 5, y: 6, w: 3, h: 4 } } } };
  assert.equal(objectFrame(box), null);
  const at = changeLanding(box);
  assert.deepEqual([at.pageId, at.blockId, at.struck, at.pdfPage], ["pg", "t", "", 0]);
  // a person's edit of a placed block names its block's tool: its text an edit, its row moved a move
  assert.equal(noteChanges({ ...box, kind: "edit", revert: { before: "a", after: "b" } })[0].type, "edit");
  assert.equal(noteChanges({ ...box, kind: "move", revert: { parent: "q" } })[0].type, "move");
  // made, then moved by its author: one change of the block
  const made = withChange(new Map(), row("o1", { ...box, kind: "create",
    revert: { after: "", parent: "pg", props: { text_box: { x: 1, y: 2, w: 3, h: 4 }, pdf_page: 2 } } }));
  const both = withChange(made, row("o2", box, { at: "2026-11-25T10:00:05.000000Z" })).get("t");
  assert.deepEqual([both.type, both.ids, both.steps.map(changeKind)], ["object", ["o1", "o2"], ["create", "props"]]);
  // a reply's highlight names its own kind: its tool's
  assert.equal(changeKind({ tool: "highlight", kind: "highlight" }), "create");
  assert.equal(changeKind({ tool: "rename_page", kind: "edit" }), "", "a change no note draws");
  // a page of paper made with its drawing and a note under it: one change, each block as itself
  const sheet = { tool: "add_sheet", kind: "create", block_id: "s", page_id: "pg", revert: { blocks: [
    ["s", "pg", "a0", "", JSON.stringify({ sheet: { paper: "lined" }, collapsed: true })],
    ["g", "s", "a0", "", JSON.stringify({ ink_url: "/api/uploads/g.ink", ink_strokes: 3 })],
    ["n", "s", "a1", "A note", "{}"]] } };
  assert.deepEqual(noteChanges(sheet).map((c) => [c.blockId, c.type]), [["s", "object"], ["g", "object"], ["n", "add"]]);
});

test("a placed block deleted is drawn on its surface where it sat, and struck in the notes", async () => {
  const props = (p) => JSON.stringify(p);
  onPage([
    person("d1", remove("tb", [["tb", "pg", "a3", "Hi", props({ text_box: { x: 10, y: 20, w: 100, h: 30 }, pdf_page: 2 })]],
      { page_id: "pg", tool: "add_text_box" }), "alice"),
    person("d2", remove("g", [["g", "sheet-1", "a0", "", props({ ink_url: "/api/uploads/g.ink", ink_strokes: 4 })]],
      { page_id: "pg", tool: "draw" }), "alice", { at: "2026-11-25T10:00:01.000000Z" }),
    person("d3", remove("n", [["n", "pg", "a4", "A note", "{}"]], { page_id: "pg" }), "alice", { at: "2026-11-25T10:00:02.000000Z" }),
  ]);
  await noteReview.load("pg");
  assert.deepEqual(noteReview.onSurface("pg:2").map(({ change, box }) => [change.blockId, change.type, box]),
    [["tb", "delete", [10, 20, 110, 50]]]);
  assert.deepEqual(noteReview.onSurface("sheet-1").map(({ change, box, ink }) => [change.blockId, box, ink]),
    [["g", null, "/api/uploads/g.ink"]], "a drawing on a page of paper: by its file's strokes");
  assert.deepEqual([...snap().changes.values()].map((c) => [c.blockId, c.type, c.parentId]),
    [["tb", "delete", "pg"], ["g", "delete", "sheet-1"], ["n", "delete", "pg"]], "each struck at its place in the notes too");
  noteReview.drop("pg");
});

test("a turned picture deleted is ghosted where it was drawn, its frame turned", async () => {
  const picture = { url: "/api/uploads/p.png", x: 10, y: 100, w: 200, h: 50, angle: 90 };
  onPage([person("d1", remove("pc", [["pc", "pg", "a0", "", JSON.stringify({ picture, pdf_page: 1 })]],
    { page_id: "pg", tool: "place_picture" }), "alice")]);
  await noteReview.load("pg");
  assert.deepEqual(noteReview.onSurface("pg:1").map(({ box }) => box.map(Math.round)), [[85, 25, 135, 225]],
    "a quarter turn about its centre: tall and narrow");
  noteReview.drop("pg");
});

test("a text written after a change of the block's properties draws its diff: a note's as its edit, a highlight's on the highlight", () => {
  const props = (id, tool) => ({ kind: "props", tool, block_id: id, page_id: "p",
    revert: { before: { link_url: "" }, after: { link_url: "https://example.org" } } });
  const later = { at: "2026-11-25T10:00:05.000000Z" };
  const note = withChange(withChange(new Map(), row("p1", props("b", "edit_block"))), row("e1", edit("b", "old", "new"), later)).get("b");
  assert.deepEqual([note.type, note.before, note.after, note.ids, drawsText(note)], ["edit", "old", "new", ["p1", "e1"], true]);
  // a highlight (a note linked to a passage names its tool) stays the highlight, framed on its PDF page
  const typed = edit("h", "old", "new", { tool: "highlight" });
  for (const steps of [[row("p2", props("h", "highlight")), row("e2", typed, later)], [row("e2", typed), row("p2", props("h", "highlight"), later)]]) {
    const hl = steps.reduce(withChange, new Map()).get("h");
    assert.deepEqual([hl.type, hl.before, hl.after, drawsText(hl)], ["object", "old", "new", true], steps.map((s) => s.kind).join(" then "));
  }
  assert.equal(drawsText(withChange(new Map(), row("p3", props("c", "edit_block"))).get("c")), false, "a note's properties alone: no text");
});

test("a block made under another in one suggestion draws without buttons of its own; the block above carries them", async () => {
  // an outline typed under a new note while reviewing: one row, its paste
  const outline = { kind: "create", tool: "create_block", block_id: "topic", page_id: "p", revert: { blocks: [
    ["topic", "p", "a0", "Topic", "{}"], ["p1", "topic", "a0", "point 1", "{}"], ["p2", "topic", "a1", "point 2", "{}"]] } };
  onPage([person("r1", outline, "tim"), person("r2", edit("p2", "point 2", "point two"), "alice", { at: "2026-11-25T10:00:05.000000Z" })]);
  await noteReview.load("p");
  assert.deepEqual(["topic", "p1", "p2"].map((id) => snap().changes.get(id).topId || ""), ["", "topic", ""],
    "a note someone else wrote in since is a change of its own too, with its own buttons");
  noteReview.drop("p");
});

test("a page's highlights made or changed are listed for its PDF to frame where it draws them, a recolour too", async () => {
  onPage([row("h1", { kind: "props", tool: "highlight", block_id: "h", page_id: "pg",
    revert: { before: { color: "#fde68a" }, after: { color: "#bae6fd" } } })]);
  await noteReview.load("pg");
  assert.deepEqual(noteReview.highlightsOn("pg").map((c) => c.blockId), ["h"]);
  assert.equal(noteReview.onSurface("pg:1").length, 0, "its record names no place");
  noteReview.drop("pg");
});

test("signing out during Undo stops the batch and leaves the next account's pages alone", async (t) => {
  const page = "leaving";
  let release;
  const wait = new Promise((resolve) => { release = resolve; });
  const { asked, steps } = await journal(t, page, ["old", "recent"], (id, body) => body.decision === "reopen" && wait);
  await noteReview.acceptPage(page);
  const undoing = noteReview.undoStep(steps[0]);
  await flush();
  assert.equal(asked.at(-1)[0], "/ai/changes/recent");
  const before = asked.length;
  noteReview.forgetSteps();
  release();
  assert.equal((await undoing).ok, false);
  assert.deepEqual(asked.slice(before), [], "no more reopens or page reads under the new account");
});

test("signing out in this tab forgets decisions, their Redo and a late Accept", async (t) => {
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM();
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  const { createElement } = await import("react");
  const { flushSync } = await import("react-dom");
  const { createRoot } = await import("react-dom/client");
  const { useDecisionUndo } = await import("../src/chat/useDecisionUndo.js");
  const page = "shared";
  const focusedPageRef = { current: page };
  function App({ account }) {
    useDecisionUndo({ account, focusedPageRef, notesDepths: () => ({ undo: 0, redo: 0 }), sayUndoable() {} });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  t.after(async () => {
    root.unmount();
    await flush();
    dom.window.close();
    delete globalThis.document;
    delete globalThis.window;
  });
  const show = (account) => flushSync(() => root.render(createElement(App, { account })));
  show("alice");
  let release;
  const wait = new Promise((resolve) => { release = resolve; });
  const { steps, asked } = await journal(t, page, ["kept", "back", "late", "other"], (id) => id === "late" && wait);
  await noteReview.accept(["kept"]);
  await noteReview.accept(["back"]);
  assert.deepEqual(await noteReview.undoStep(steps[1]), { ok: true });
  show("alice");
  assert.equal(noteReview.topStep(page, "notes"), steps[0], "refreshing the same session keeps Undo");
  assert.equal(noteReview.topStep(page, "notes", true), steps[1]);
  const accepting = noteReview.accept(["late"]);
  await flush();
  show(undefined);
  show("bob");
  assert.equal(noteReview.topStep(page, "notes"), null);
  assert.equal(noteReview.topStep(page, "notes", true), null);
  assert.equal(noteReview.stepping(page), false);
  release();
  await accepting;
  const before = asked.length;
  assert.equal((await noteReview.undoStep(steps[0])).ok, false);
  assert.equal(asked.length, before, "a previous account's notice cannot reopen its row");
  await noteReview.accept(["other"]);
  assert.equal(steps.length, 2, "no late notice and no new one before the server advertises reopen again");
});
