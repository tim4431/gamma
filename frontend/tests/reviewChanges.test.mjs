// What a journal row is as a change the page draws (chat/reviewChanges.js):
// what each change draws in its notes by its kind, how a block's edits in
// a row chain and name their authors, a deletion taking the changes under
// it, a file's hunk keyed on its own, where a placed block, a change of
// its properties and one deleted are framed on their surface, and where
// a jump to a change lands.
import assert from "node:assert/strict";
import { test } from "node:test";
import { changeKind, changeLanding, deletedAt, drawsText, fileKey, noteChanges, objectFrame, surfaceKey, withChange } from "../src/chat/reviewChanges.js";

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
const hunk = (line, before, after, turns = [{ turn: "t1", agent: { id: "computer:x:codex", name: "Codex" } }]) => ({
  kind: "file", tool: "edit_file", block_id: "f", page_id: "f", summary: "Edited a line of main.tex",
  revert: { path: "main.tex", hash: "v2", line, before, after, above: "", below: "", turns } });
// A person's tracked edit (gamma/change_tracking.py), by username.
const person = (changeId, action, author, extra = {}) => ({ ...row(changeId, action, extra), source: "person", author, agent: {} });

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
