// Accept and Reject as steps of a page's undo (chat/decisionLog.js),
// made in the store of suggestions (chat/noteReview.js) against a fake
// server: one press, one step, of what the server decided, with the typing
// depths at the press; none without the server's reopen, for a forced
// Reject or a skipped Accept; Undo reopening a step newest first and Redo
// deciding it again while each record holds, a written file read again;
// the newest typing on a surface before a step; one step at a time on a
// page; and signing out forgetting the log.
import assert from "node:assert/strict";
import { test } from "node:test";
import { noteReview } from "../src/chat/noteReview.js";
import { decisionLog } from "../src/chat/decisionLog.js";
import { clearHistory, createHistory, historyDepths, observeTree, undoStep } from "../src/editor/blockHistory.js";

const edit = (id, before, after, extra = {}) => ({ kind: "edit", tool: "edit_block", block_id: id, page_id: "p",
  summary: "Edited a note", revert: { before, after }, ...extra });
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
const pageReads = (asked) => asked.filter(([path]) => path.startsWith("/ai/changes?page_id=")).map(([path]) => path);
// Every promise on its way settled (a timer comes after them).
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

// A hunk of a work folder's file a computer agent's turn changed
// (gamma/file_changes.py's row): on the file's page, its record the lines
// with the version it was measured on, its turns the agents that wrote it.
const hunk = (line, before, after, turns = [{ turn: "t1", agent: { id: "computer:x:codex", name: "Codex" } }]) => ({
  kind: "file", tool: "edit_file", block_id: "f", page_id: "f", summary: "Edited a line of main.tex",
  revert: { path: "main.tex", hash: "v2", line, before, after, above: "", below: "", turns } });

function recordedSteps(t, pageId) {
  const steps = [];
  const off = decisionLog.onStep((step) => steps.push(step));
  t.after(() => { off(); noteReview.drop(pageId); });
  return steps;
}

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
  assert.equal(decisionLog.topStep(page, "notes", false), null);
});

test("Accept all records just the rows the server kept, in its order, with their records", async (t) => {
  const page = "accept-all";
  const steps = recordedSteps(t, page);
  const changes = ["one", "two", "three"].map((id) => row(id, edit(id, "", id, { page_id: page })));
  server((path) => (path === "/ai/changes/keep" ? { kept: ["three", "one"], stamp: "batch" } : { changes, reopen: true }));
  await noteReview.load(page);
  assert.equal(await noteReview.acceptPage(page, "notes"), false, "one was skipped");
  assert.equal(steps.length, 1);
  const [step] = steps;
  assert.deepEqual([step.pageId, step.kind], [page, "accept"]);
  assert.deepEqual(step.decided.map(({ changeId, stamp, record }) => [changeId, stamp, record]),
    [["three", "batch", changes[2].revert], ["one", "batch", changes[0].revert]]);
});

test("Reject all is one step across a block's chain and another block, separate from the file's Accept while it waits", async (t) => {
  const page = "reject-all";
  const steps = recordedSteps(t, page);
  const changes = [
    row("first", edit("chain", "a", "b", { page_id: page })),
    row("second", edit("chain", "b", "c", { page_id: page })),
    row("third", edit("newest", "d", "e", { page_id: page }), { at: "2026-11-25T10:00:01Z" }),
    row("beside", { ...hunk(1, "x\n", "y\n"), page_id: page, block_id: page }),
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
  const rejecting = noteReview.rejectPage(page, "notes");
  await flush();
  await noteReview.decide("beside", "keep");
  assert.equal(decisionLog.stepping(page), true, "the Reject is still on its way");
  assert.equal(decisionLog.stepping("elsewhere"), false);
  assert.deepEqual(await decisionLog.undoStep(steps[0]), { ok: false, busy: true });
  release();
  assert.equal(await rejecting, null);
  assert.equal(decisionLog.stepping(page), false);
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
  assert.equal(decisionLog.stepping(page), false);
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
  await noteReview.acceptPage(page, "notes");
  const [step] = steps;
  noteReview.drop(page);
  assert.equal(decisionLog.topStep(page, "notes"), step, "leaving the page keeps its decisions");
  assert.deepEqual(await decisionLog.undoStep(step), { ok: true });
  assert.deepEqual(asked.slice(-3), [
    ["/ai/changes/b", { decision: "reopen", stamp: "1" }],
    ["/ai/changes/a", { decision: "reopen", stamp: "1" }],
    ["/ai/changes?page_id=again", null],
  ]);
  assert.equal(decisionLog.topStep(page, "notes"), null);
  assert.equal(decisionLog.topStep(page, "file", true), step);
  assert.deepEqual(snap().pages.get(page).map((r) => r.id), ["a", "b"]);
  assert.deepEqual(await decisionLog.redoStep(step), { ok: true });
  assert.deepEqual(asked.slice(-3), [
    ["/ai/changes/a", { decision: "keep", force: false }],
    ["/ai/changes/b", { decision: "keep", force: false }],
    ["/ai/changes?page_id=again", null],
  ]);
  assert.equal(snap().states.get("b"), "kept");
  assert.equal(decisionLog.topStep(page, "notes", true), null);
  const done = decisionLog.topStep(page, "notes");
  assert.equal(done.id, step.id);
  assert.deepEqual(await decisionLog.undoStep(done), { ok: true });
  assert.deepEqual(asked.slice(-3, -1).map(([, body]) => body.stamp), ["3", "2"]);
  assert.equal(steps.length, 1, "replaying the step posted no second notice");
});

test("the notice undoes its own step below a later decision, just once", async (t) => {
  const page = "notice";
  const { steps, asked } = await journal(t, page, ["early", "late"]);
  await noteReview.acceptBlock("early");
  await noteReview.decide("late", "keep");
  assert.deepEqual(await decisionLog.undoStep(steps[0]), { ok: true });
  assert.equal(decisionLog.topStep(page, "notes"), steps[1]);
  assert.equal(decisionLog.topStep(page, "notes", true), steps[0]);
  const before = asked.length;
  assert.equal((await decisionLog.undoStep(steps[0])).ok, false);
  assert.equal(asked.length, before);
  await noteReview.acceptBlock("early");
  assert.equal(decisionLog.topStep(page, "notes", true), null, "a new decision clears redo");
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
  assert.deepEqual(await decisionLog.undoStep(steps[0]), { ok: true });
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
  assert.deepEqual(await decisionLog.undoStep(steps[0]), { ok: true });
  assert.equal(reads, 1);
  assert.deepEqual(await decisionLog.redoStep(steps[0]), { ok: true });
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
  await noteReview.acceptPage("f", "file");
  const [step] = steps;
  // The second hunk reopens before the first, so its context extends farther up.
  hunks[1] = { ...hunks[1], revert: { ...hunks[1].revert, above: "A\nmore\ncontext\n" } };
  assert.deepEqual(await decisionLog.undoStep(step), { ok: true });
  // An unrelated save moves the first hunk while both are open.
  const moved = { ...hunks[0], revert: { ...hunks[0].revert, hash: "v3", line: 3 } };
  noteReview.merge("f", { rows: [moved] });
  assert.deepEqual(await decisionLog.redoStep(step), { ok: true });
  assert.deepEqual(asked.slice(-3, -1).map(([path]) => path), ["/ai/changes/first", "/ai/changes/second"]);
  assert.deepEqual(await decisionLog.undoStep(step), { ok: true });
  noteReview.merge("f", { rows: [row("first", hunk(2, "a\n", "edited\n"))] });
  const before = asked.length;
  assert.equal((await decisionLog.redoStep(step)).ok, false);
  assert.deepEqual(asked.slice(before), [["/ai/changes?page_id=f", null]], "no changed hunk decided");
});

test("Redo checks each record again before deciding, even when the id stayed the same", async (t) => {
  const page = "fold";
  const { steps, asked, changes } = await journal(t, page, ["same", "grown"]);
  await noteReview.acceptPage(page, "notes");
  await decisionLog.undoStep(steps[0]);
  changes[1] = row("grown", edit("grown", "", "more typing", { page_id: page }));
  noteReview.merge(page, { rows: [changes[1]] });
  const before = asked.length;
  const result = await decisionLog.redoStep(steps[0]);
  assert.equal(result.ok, false);
  assert.match(result.error.message, /suggestion changed since/);
  assert.deepEqual(asked.slice(before).map(([path]) => path), ["/ai/changes/same", "/ai/changes?page_id=fold"]);
  assert.equal(snap().changes.get("grown").after, "more typing");
  assert.equal(decisionLog.topStep(page, "notes", true), null);
  assert.deepEqual(decisionLog.topStep(page, "notes").decided.map((d) => [d.changeId, d.stamp]), [["same", "2"]],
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
    await noteReview.acceptPage(page, "notes");
    const result = await decisionLog.undoStep(steps[0]);
    assert.equal(result.ok, false);
    if (page === "refused") assert.equal(result.error, refusal, "the API error still carries its refusal");
    else {
      assert.match(result.error.message, /suggestion was decided since/);
      assert.equal(snap().states.get("stop"), "undone");
    }
    assert.deepEqual(asked.slice(2).map(([path]) => path), ["/ai/changes/back", "/ai/changes/stop", `/ai/changes?page_id=${page}`]);
    assert.deepEqual(snap().pages.get(page).map((r) => r.id), ["back"]);
    assert.equal(decisionLog.topStep(page, "notes"), null);
    assert.equal(decisionLog.topStep(page, "notes", true), null);
    assert.equal(decisionLog.stepping(page), false);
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
  assert.deepEqual(await decisionLog.undoStep(steps[0]), { ok: false, error: failed });
  assert.equal(decisionLog.topStep(page, "notes"), steps[0]);
  save = () => true;
  assert.deepEqual(await decisionLog.undoStep(steps[0]), { ok: true });
  save = () => false; // already clean
  assert.deepEqual(await decisionLog.redoStep(steps[0]), { ok: true });
  assert.deepEqual(order, ["keep", "flush", "flush", "reopen", "flush", "keep"]);
});

test("typing on each surface goes first, a reset lets a decision through, new typing drops redo", async (t) => {
  const page = "depths";
  const { steps } = await journal(t, page, ["typed"]);
  const file = { undo: 2, redo: 0 }, notes = { undo: 3, redo: 0 };
  decisionLog.configureHistory({ depths: (pageId) => { assert.equal(pageId, page); return { file, notes }; } });
  t.after(() => decisionLog.configureHistory());
  const accepting = noteReview.acceptBlock("typed");
  file.undo++;
  await accepting;
  const [step] = steps;
  assert.equal(step.depths.file.undo, 2, "read before the first await");
  assert.equal(decisionLog.topStep(page, "file"), null);
  assert.equal(decisionLog.topStep(page, "notes"), step);
  file.undo = 0;
  assert.equal(decisionLog.topStep(page, "file"), step);
  notes.undo = 2;
  notes.redo = 1;
  await decisionLog.undoStep(step);
  notes.undo--;
  notes.redo++;
  assert.equal(decisionLog.topStep(page, "notes", true), null);
  assert.equal(decisionLog.topStep(page, "file", true), step, "no history here");
  notes.undo++;
  notes.redo--;
  assert.equal(decisionLog.topStep(page, "notes", true), step);
  await decisionLog.redoStep(step);
  assert.equal(step.depths.notes.undo, 2);
  await decisionLog.undoStep(step);
  notes.undo++;
  assert.equal(decisionLog.topStep(page, "notes", true), null);
  assert.equal(decisionLog.topStep(page, "file", true), null, "the redo is gone for both");
});

// App clears the notes' stack on each page switch. Each edit here is a
// separate entry, even when typed in quick succession.
function notesHistory(t) {
  const tree = (text) => ["a", "b"].map((id) => ({ id, content: text, properties: {}, children: [] }));
  const history = createHistory(tree(""));
  const options = {
    onHistoryDrop: (count) => decisionLog.historyDropped(null, "notes", count),
    setBlocks: (blocks) => observeTree(history, blocks, options),
  };
  decisionLog.configureHistory({ depths: () => ({ file: { undo: 0, redo: 0 }, notes: historyDepths(history) }) });
  t.after(() => decisionLog.configureHistory());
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
  await noteReview.acceptPage(page, "notes");
  notes.leave();
  assert.equal(decisionLog.topStep(page, "notes"), steps[0]);
  notes.edit("word");
  assert.equal(decisionLog.topStep(page, "notes"), null);
  notes.undo();
  assert.equal(decisionLog.topStep(page, "notes"), steps[0]);
});

test("typing at the notes cap goes first and typing after a reset drops the decision's Redo", async (t) => {
  const page = "full";
  const { steps } = await journal(t, page, ["capped"]);
  const notes = notesHistory(t);
  for (let i = 0; i < 200; i++) notes.edit(String(i));
  await noteReview.acceptPage(page, "notes");
  notes.edit("one more");
  assert.equal(decisionLog.topStep(page, "notes"), null);
  notes.undo();
  assert.equal(decisionLog.topStep(page, "notes"), steps[0]);
  assert.deepEqual(await decisionLog.undoStep(steps[0]), { ok: true });
  notes.leave();
  assert.equal(decisionLog.topStep(page, "notes", true), steps[0]);
  notes.edit("new");
  assert.equal(decisionLog.topStep(page, "notes", true), null);
  assert.equal(decisionLog.topStep(page, "file", true), null);
});

test("a press on typing not saved yet is one step, its depths taken before the save, and Undo waits for that", async (t) => {
  const page = "typing";
  const { steps, asked } = await journal(t, page, ["mine", "other"]);
  const file = { undo: 4, redo: 0 }, notes = { undo: 0, redo: 0 };
  decisionLog.configureHistory({ depths: () => ({ file, notes }) });
  t.after(() => decisionLog.configureHistory());
  let saved;
  const saving = new Promise((resolve) => { saved = resolve; });
  const press = noteReview.decideTyping(page, "keep", async () => { await saving; return [snap().changes.get("mine")]; });
  assert.equal(decisionLog.stepping(page), true, "no Undo while the typing saves");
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
  await noteReview.acceptPage(page, "notes");
  for (const redo of [false, true]) {
    let release;
    wait = new Promise((resolve) => { release = resolve; });
    const stepping = redo ? decisionLog.redoStep(steps[0]) : decisionLog.undoStep(steps[0]);
    assert.equal(decisionLog.stepping(page), true);
    assert.equal(decisionLog.stepping("other"), false);
    const before = asked.length;
    assert.deepEqual(await decisionLog.undoStep(steps[0]), { ok: false, busy: true });
    assert.deepEqual(await decisionLog.redoStep(steps[0]), { ok: false, busy: true });
    assert.equal(asked.length, before);
    release();
    assert.deepEqual(await stepping, { ok: true });
    assert.equal(decisionLog.stepping(page), false);
  }
});

test("signing out during Undo stops the batch and leaves the next account's pages alone", async (t) => {
  const page = "leaving";
  let release;
  const wait = new Promise((resolve) => { release = resolve; });
  const { asked, steps } = await journal(t, page, ["old", "recent"], (id, body) => body.decision === "reopen" && wait);
  await noteReview.acceptPage(page, "notes");
  const undoing = decisionLog.undoStep(steps[0]);
  await flush();
  assert.equal(asked.at(-1)[0], "/ai/changes/recent");
  const before = asked.length;
  decisionLog.forgetSteps();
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
  assert.deepEqual(await decisionLog.undoStep(steps[1]), { ok: true });
  show("alice");
  assert.equal(decisionLog.topStep(page, "notes"), steps[0], "refreshing the same session keeps Undo");
  assert.equal(decisionLog.topStep(page, "notes", true), steps[1]);
  const accepting = noteReview.accept(["late"]);
  await flush();
  show(undefined);
  show("bob");
  assert.equal(decisionLog.topStep(page, "notes"), null);
  assert.equal(decisionLog.topStep(page, "notes", true), null);
  assert.equal(decisionLog.stepping(page), false);
  release();
  await accepting;
  const before = asked.length;
  assert.equal((await decisionLog.undoStep(steps[0])).ok, false);
  assert.equal(asked.length, before, "a previous account's notice cannot reopen its row");
  await noteReview.accept(["other"]);
  assert.equal(steps.length, 2, "no late notice and no new one before the server advertises reopen again");
});
