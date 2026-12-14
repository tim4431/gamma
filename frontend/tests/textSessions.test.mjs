// The save owner of a work folder's text file edited in the code view
// (src/documents/textSessions.js), against a fake server holding one file:
// the typing saved 1.5 s after the last edit on the hash it started from;
// a new version laid under typing not saved yet, the session's own save
// coming back as no change and a read never overtaking a save; each
// refusal (the file changed, an agent at work, Reading, too large, one
// that passes on its own, no answer) keeping the typing and doing what it
// says; a first read that failed tried again; the typing kept in
// localStorage and offered back, laid over the version read then, typing
// made meanwhile kept over it; leaving asking only while a save is due;
// requests only while the tab is the session's account and workspace; a
// viewer's hold; a decision on the page's file hunks waiting for its save,
// never hanging on one that cannot go; and the app's Undo reaching the
// file's text alone.
import test from "node:test";
import assert from "node:assert/strict";
import { ChangeSet } from "@codemirror/state";
import {
  configureTextSessions, fileHasPending, flushFile, registerFileEditor, resetTextSessions, stepFileHistory, textSession,
} from "../src/documents/textSessions.js";
import { noteReview } from "../src/chat/noteReview.js";

const PAGE = "page1";
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((resolve) => { setImmediate(resolve); }); };
const refusal = (status, data) => Object.assign(new Error(data.detail || `HTTP ${status}`), { status, data });

// A fake server and clock: `disk` the file ({text, hash}), `asked` the
// requests ([method, body]), `answer(method, body)` a request's own answer
// (undefined: the disk's rule); `tick(ms)` moves the clock, running the
// timers due; `identity` the tab's account and workspace.
function harness(text = "one\ntwo\n") {
  resetTextSessions();
  const h = { disk: { text, hash: "h1" }, n: 1, asked: [], answer: null, now: 1_000_000, timers: [], identity: { account: "tim", ws: "w1" },
    store: new Map(), log: [] };
  const storage = { getItem: (k) => (h.store.has(k) ? h.store.get(k) : null), setItem: (k, v) => h.store.set(k, v), removeItem: (k) => h.store.delete(k) };
  const request = async (method, path, body) => {
    h.asked.push([method, body]);
    h.log.push(`file ${method}`);
    const own = h.answer?.(method, body);
    if (own !== undefined) return own;
    if (method === "GET") return { text: h.disk.text, hash: h.disk.hash, path: "main.tex" };
    if (body.hash !== h.disk.hash) throw refusal(409, { detail: "The file changed since.", conflict: "file_changed", hash: h.disk.hash });
    if (body.text === h.disk.text) return { hash: h.disk.hash, noop: true };
    h.disk = { text: body.text, hash: `h${++h.n}` };
    return { hash: h.disk.hash };
  };
  configureTextSessions({
    request, storage, identity: () => h.identity, now: () => h.now,
    setTimer: (fn, ms) => { const timer = { at: h.now + ms, fn }; h.timers.push(timer); return timer; },
    clearTimer: (timer) => { const i = h.timers.indexOf(timer); if (i >= 0) h.timers.splice(i, 1); },
  });
  h.tick = async (ms) => {
    h.now += ms;
    for (;;) {
      await settle();
      const due = h.timers.filter((x) => x.at <= h.now).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      h.timers.splice(h.timers.indexOf(due), 1);
      due.fn();
    }
    await settle();
  };
  h.puts = () => h.asked.filter(([m]) => m === "PUT").map(([, body]) => body);
  h.external = (next) => { h.disk = { text: next, hash: `h${++h.n}` }; };
  return h;
}

// A viewer's text: what the session gives it applied, the person's typing
// handed to the session as CodeMirror's own changes.
async function opened(h) {
  const session = textSession(PAGE);
  await session.open();
  const view = { doc: session.doc(), given: [] };
  session.attach({ apply: (changes) => { view.doc = changes.apply(view.doc); view.given.push(changes); } });
  view.type = (at, insert, to = at) => {
    const changes = ChangeSet.of({ from: at, to, insert }, view.doc.length);
    view.doc = changes.apply(view.doc);
    session.edit(changes);
  };
  return { session, view };
}

test("the typing is saved 1.5 s after the last edit on the hash it started from, and its answer makes it the base", async () => {
  const h = harness();
  const { session, view } = await opened(h);
  assert.equal(session.getState().editable, true);
  view.type(view.doc.length, "three\n");
  assert.equal(session.getState().dirty, true);
  await h.tick(1000);
  assert.equal(h.puts().length, 0, "not yet");
  await h.tick(600);
  assert.deepEqual(h.puts(), [{ text: "one\ntwo\nthree\n", hash: "h1" }]);
  assert.equal(h.disk.text, "one\ntwo\nthree\n");
  assert.equal(session.getState().status, "saved");
  assert.equal(session.getState().hash, "h2");
  assert.equal(h.store.size, 0, "the draft goes once the save is acknowledged");
  assert.equal(fileHasPending(PAGE), false);
});

test("typing that goes on is saved at most every 10 s", async () => {
  const h = harness();
  const { view } = await opened(h);
  for (let i = 0; i < 12; i++) {
    view.type(0, "x");
    await h.tick(1000);
  }
  assert.equal(h.puts().length, 1, "one save while the typing went on, 10 s after its first edit");
});

test("a new version is laid under typing not saved yet: the view is given the change, the typing saved on top of it", async () => {
  const h = harness();
  const { session, view } = await opened(h);
  view.type(view.doc.length, "mine\n");
  h.external("zero\none\ntwo\n");
  await session.refresh();
  assert.equal(view.doc.toString(), "zero\none\ntwo\nmine\n");
  assert.equal(view.given.length, 1);
  await h.tick(2000);
  assert.deepEqual(h.puts().at(-1), { text: "zero\none\ntwo\nmine\n", hash: "h2" });
  assert.equal(h.disk.text, "zero\none\ntwo\nmine\n");
});

test("undoing a replacement leaves no stale change to reapply over another program's save", async () => {
  const h = harness("version 1");
  const { session, view } = await opened(h);
  view.type(8, "2", 9);
  view.type(8, "1", 9);
  assert.equal(session.local().empty, true);
  assert.equal(session.getState().status, "saved");
  assert.equal(h.store.size, 0);
  h.external("version 3");
  await session.refresh();
  await h.tick(2000);
  assert.equal(view.doc.toString(), "version 3");
  assert.equal(h.puts().length, 0);
});

test("an external save identical to the buffer acknowledges the edit without inserting it twice", async () => {
  const h = harness("version 1");
  const { session, view } = await opened(h);
  view.type(8, "2", 9);
  h.external("version 2");
  assert.equal(await session.flush(), true);
  assert.equal(session.getState().hash, "h2");
  assert.equal(session.getState().status, "saved");
  assert.equal(view.doc.toString(), "version 2");
  assert.equal(h.disk.text, "version 2");
  assert.equal(h.puts().length, 1, "no second write after the version conflict");
  assert.equal(h.store.size, 0);
});

test("a partial undo keeps only the remaining edits when another program saves", async () => {
  for (const deleted of [false, true]) {
    const h = harness("1\ns");
    const { session, view } = await opened(h);
    view.type(3, "x");
    view.type(0, deleted ? "" : "2", 1);
    view.type(0, "1", deleted ? 0 : 1);
    assert.equal(view.doc.toString(), "1\nsx");
    h.external("3\ns");
    await session.refresh();
    assert.equal(view.doc.toString(), "3\nsx");
    assert.deepEqual(session.local().toJSON(), [3, [0, "x"]]);
    await h.tick(1500);
    assert.deepEqual(h.puts(), [{ text: "3\nsx", hash: "h2" }]);
  }
});

test("restoring a draft after partial undo keeps the insertion beside the reverted range", async () => {
  const h = harness("1\ns");
  const first = await opened(h);
  first.view.type(0, "3", 1);
  resetTextSessions();
  const { session, view } = await opened(h);
  view.type(1, "x");
  view.type(0, "2", 1);
  view.type(0, "1", 1);
  session.restoreDraft();
  assert.equal(view.doc.toString(), "3x\ns");
  assert.equal(await session.flush(), true);
  assert.equal(h.disk.text, "3x\ns");
});

test("undo to the saved text ends a refusal or agent wait and gives the next edit its own save timer", async () => {
  for (const conflict of ["vault_paused", "agent_working"]) {
    const h = harness();
    const { session, view } = await opened(h);
    h.answer = () => Promise.reject(refusal(409, { detail: "busy", conflict }));
    view.type(0, "x");
    await h.tick(1500);
    assert.ok(session.getState().note);
    view.type(0, "", 1);
    assert.equal(session.hasPending(), false);
    assert.equal(session.getState().status, "saved");
    assert.equal(session.getState().note, "");
    assert.equal(h.store.size, 0);
    h.answer = null;
    await h.tick(2000);
    view.type(0, "y");
    await h.tick(1499);
    assert.equal(h.puts().length, 1);
    await h.tick(1);
    assert.equal(h.disk.text, "yone\ntwo\n");
  }
});

test("the session's own save coming back is no change, and a read asked while a save is out waits for its answer", async () => {
  const h = harness();
  const { session, view } = await opened(h);
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  h.answer = (method) => (method === "PUT" ? held.then(() => { h.answer = null; h.disk = { text: "one\ntwo\n!", hash: "h2" }; return { hash: "h2" }; }) : undefined);
  view.type(view.doc.length, "!");
  await h.tick(1500);
  const asked = session.refresh(); // the round installed the save: the page names its hash
  await settle();
  assert.deepEqual(h.asked.map(([m]) => m), ["GET", "PUT"], "the read waits");
  release();
  await asked;
  assert.deepEqual(h.asked.map(([m]) => m), ["GET", "PUT", "GET"]);
  assert.equal(view.given.length, 0, "its own text: nothing to take in");
  assert.equal(view.doc.toString(), "one\ntwo\n!");
  assert.equal(session.getState().hash, "h2");
});

test("a save refused because the file changed reads it, lays it under and saves again", async () => {
  const h = harness();
  const { session, view } = await opened(h);
  view.type(0, "% mine\n");
  h.external("one\ntwo\nthree\n");
  await h.tick(1500);
  assert.deepEqual(h.puts().map((b) => b.hash), ["h1", "h2"]);
  assert.equal(h.disk.text, "% mine\none\ntwo\nthree\n");
  assert.equal(view.doc.toString(), h.disk.text);
  assert.equal(session.getState().status, "saved");
});

test("a failed read after file_changed backs off before retrying the read and saving on the new hash", async () => {
  const h = harness();
  const { session, view } = await opened(h);
  view.type(0, "new ");
  h.external("one\ntwo\nthree\n");
  h.answer = (method) => {
    if (method !== "GET") return undefined;
    h.answer = null;
    return Promise.reject(refusal(502, { detail: "Bad gateway" }));
  };
  assert.equal(await session.flush(), false);
  await h.tick(2999);
  assert.deepEqual(h.log, ["file GET", "file PUT", "file GET"]);
  assert.equal(session.hasPending(), true);
  await h.tick(1);
  assert.deepEqual(h.log.slice(3), ["file GET", "file PUT"]);
  assert.deepEqual(h.puts().at(-1), { text: "new one\ntwo\nthree\n", hash: "h2" });
  assert.equal(session.getState().status, "saved");
});

test("a file becoming uneditable during a flush stops the decision and offers the draft when editing returns", async () => {
  for (const status of [400, 404]) {
    const h = harness();
    const { session, view } = await opened(h);
    view.type(0, "mine ");
    h.external("one\ntwo\nthree\n");
    h.answer = (method) => (method === "GET" ? Promise.reject(refusal(status, { detail: "File unavailable" })) : undefined);
    assert.equal(await session.flush(), false);
    assert.equal(session.getState().editable, false);
    assert.equal(JSON.parse([...h.store.values()][0]).text, "mine one\ntwo\n");
    h.answer = null;
    await session.open();
    assert.equal(session.getState().status, "saved");
    assert.ok(session.getState().restore);
  }
});

test("an agent at work in the folder: said, and the save tried again every 3 s", async () => {
  const h = harness();
  const { session, view } = await opened(h);
  let busy = 2;
  h.answer = (method) => (method === "PUT" && busy-- > 0
    ? Promise.reject(refusal(409, { detail: "An agent is working here.", conflict: "agent_working" })) : undefined);
  view.type(0, "x");
  await h.tick(1500);
  assert.equal(session.getState().status, "waiting");
  assert.match(session.getState().note, /agent is working/);
  await h.tick(3000);
  assert.equal(h.puts().length, 2);
  await h.tick(3000);
  assert.equal(h.puts().length, 3);
  assert.equal(session.getState().status, "saved");
  assert.equal(h.disk.text, "xone\ntwo\n");
});

test("a page set to Reading makes the file read-only, its typing kept, and saved once Reading is lifted", async () => {
  const h = harness();
  const { session, view } = await opened(h);
  h.answer = (method) => (method === "PUT" ? Promise.reject(refusal(423, { detail: "Reading", conflict: "reading" })) : undefined);
  view.type(0, "x");
  await h.tick(1500);
  assert.equal(session.getState().status, "reading");
  assert.equal(session.getState().editable, false);
  assert.equal(JSON.parse([...h.store.values()][0]).text, "xone\ntwo\n");
  // Reading lifted: the view opens the session again, which edits and saves what it kept
  h.answer = null;
  await session.open();
  await h.tick(0);
  assert.equal(session.getState().editable, true);
  assert.equal(h.disk.text, "xone\ntwo\n");
  assert.equal(session.getState().status, "saved");
});

test("a save refused as too large says the server's sentence and is not tried again until the next edit", async () => {
  const h = harness();
  const { session, view } = await opened(h);
  h.answer = (method) => (method === "PUT" && h.puts().length === 1
    ? Promise.reject(refusal(400, { detail: "The file would be larger than 1 MiB.", reason: "too_large" })) : undefined);
  view.type(0, "x");
  await h.tick(1500);
  assert.equal(session.getState().note, "The file would be larger than 1 MiB.");
  await h.tick(60000);
  assert.equal(h.puts().length, 1, "not tried again on its own");
  view.type(0, "y");
  await h.tick(1500);
  assert.equal(h.puts().length, 2);
  assert.equal(h.disk.text, "yxone\ntwo\n");
});

test("a save whose answer was lost is found written, not written twice", async () => {
  const h = harness();
  const { session, view } = await opened(h);
  h.answer = (method, body) => {
    if (method !== "PUT" || h.puts().length !== 1) return undefined;
    h.disk = { text: body.text, hash: "h7" }; // written, then the connection dropped
    return Promise.reject(new Error("Failed to fetch"));
  };
  view.type(view.doc.length, "end\n");
  await h.tick(1500);
  assert.equal(session.getState().status, "refused");
  view.type(view.doc.length, "more\n");
  await h.tick(3000);
  assert.equal(h.disk.text, "one\ntwo\nend\nmore\n");
  assert.equal(view.doc.toString(), h.disk.text, "the save found on disk is its answer: nothing laid in twice");
  assert.equal(h.puts().at(-1).hash, "h7");
});

test("an unanswered save stops a flush, keeps the draft and resumes with a read when its workspace returns", async () => {
  const h = harness();
  const { session, view } = await opened(h);
  h.answer = () => Promise.reject(new Error("Offline"));
  view.type(0, "x");
  const flush = () => Promise.race([session.flush(), h.tick(0).then(() => "still waiting")]);
  assert.equal(await flush(), false, "the PUT failed");
  assert.equal(await flush(), false, "the read checking it also failed");
  assert.equal(session.hasPending(), true);
  assert.equal(JSON.parse([...h.store.values()][0]).text, "xone\ntwo\n");
  h.identity.ws = "w2";
  await h.tick(6000);
  assert.equal(session.getState().status, "elsewhere");
  assert.deepEqual(h.log, ["file GET", "file PUT", "file GET"]);
  h.identity.ws = "w1";
  h.answer = null;
  session.poke();
  await h.tick(0);
  assert.deepEqual(h.log.slice(3), ["file GET", "file PUT"]);
  assert.equal(h.disk.text, "xone\ntwo\n");
  assert.equal(session.getState().status, "saved");
});

test("typing never acknowledged is offered back when the file opens again, laid over the version read then", async () => {
  const h = harness();
  const first = await opened(h);
  first.view.type(first.view.doc.length, "draft line\n");
  assert.equal(h.store.size, 1, "kept in localStorage as it is typed");
  // the tab crashed; meanwhile another program added a line at the top
  resetTextSessions();
  h.timers.length = 0;
  h.external("top\none\ntwo\n");
  const { session, view } = await opened(h);
  assert.ok(session.getState().restore, "Restore unsaved edits is offered");
  assert.equal(view.doc.toString(), "top\none\ntwo\n", "nothing restored until asked");
  session.restoreDraft();
  assert.equal(view.doc.toString(), "top\none\ntwo\ndraft line\n");
  await h.tick(1500);
  assert.equal(h.disk.text, "top\none\ntwo\ndraft line\n");
  assert.equal(h.store.size, 0);
});

test("Discard lets an earlier draft go", async () => {
  const h = harness();
  const first = await opened(h);
  first.view.type(0, "lost ");
  resetTextSessions();
  h.timers.length = 0;
  const { session } = await opened(h);
  session.discardDraft();
  assert.equal(session.getState().restore, null);
  assert.equal(h.store.size, 0);
});

test("requests go only while the tab is the session's account and workspace", async () => {
  const h = harness();
  const { session, view } = await opened(h);
  view.type(0, "x");
  h.identity = { account: "tim", ws: "w2" };
  await h.tick(1500);
  assert.equal(h.puts().length, 0);
  assert.equal(session.getState().status, "elsewhere");
  h.identity = { account: "tim", ws: "w1" };
  session.poke();
  await h.tick(0);
  assert.equal(h.puts().length, 1);
});

// A hunk of the page's file as the journal holds it (GET /api/ai/changes).
const hunkRow = (id) => ({ id, kind: "file", tool: "edit_file", block_id: PAGE, page_id: PAGE, state: "open",
  at: "2026-12-01T10:00:00Z", revert: { path: "main.tex", hash: "h1", line: 1, before: "one\n", after: "xone\n" } });

test("a decision on the page's file hunks waits for its save, and stops when the save cannot go", async () => {
  const h = harness();
  const { view } = await opened(h);
  noteReview.setRequest(async (path) => {
    if (path.startsWith("/ai/changes?page_id=")) return { changes: [hunkRow("c2")] };
    h.log.push(`decide ${path}`);
    return { state: "kept" };
  });
  await noteReview.load(PAGE);
  view.type(0, "x");
  h.log.length = 0;
  await noteReview.decide("c1", "keep");
  assert.deepEqual(h.log, ["file PUT", "decide /ai/changes/c1"]);
  h.answer = (method) => (method === "PUT" ? Promise.reject(refusal(409, { detail: "busy", conflict: "agent_working" })) : undefined);
  view.type(0, "y");
  h.log.length = 0;
  await assert.rejects(noteReview.decide("c2", "keep"), /not saved yet/);
  assert.deepEqual(h.log, ["file PUT"], "nothing decided on the file's own hunk");
  h.log.length = 0;
  await noteReview.decide("c3", "keep");
  assert.deepEqual(h.log, ["file PUT", "decide /ai/changes/c3"], "a change the store does not hold is decided all the same");
  h.answer = null;
  assert.equal(await flushFile(PAGE), true, "Reading's flush: saved");
  assert.equal(fileHasPending(PAGE), false);
  noteReview.drop(PAGE);
});

test("a flush of a page set to Reading resolves false at once, so a decision on its hunk stops rather than waits", async () => {
  const h = harness();
  const { view } = await opened(h);
  noteReview.setRequest(async (path) => (path.startsWith("/ai/changes?page_id=") ? { changes: [hunkRow("c1")] } : { state: "kept" }));
  await noteReview.load(PAGE);
  h.answer = (method) => (method === "PUT" ? Promise.reject(refusal(423, { detail: "Reading", conflict: "reading" })) : undefined);
  view.type(0, "x");
  await h.tick(1500);
  assert.equal(textSession(PAGE).getState().status, "reading");
  const hung = () => h.tick(0).then(() => "still waiting");
  assert.equal(await Promise.race([flushFile(PAGE), hung()]), false);
  assert.match(await Promise.race([noteReview.decide("c1", "keep").catch((err) => err.message), hung()]), /not saved yet/);
  noteReview.drop(PAGE);
});

test("a viewer holds its session: let go of by the live toggle, it stays the page's, and goes once the viewer lets go", async () => {
  harness();
  const session = textSession(PAGE);
  const letGo = session.hold();
  await session.open();
  const detach = session.attach({ apply: () => {} });
  detach(); // the view went read-only (a version that cannot be edited), the viewer still showing
  await settle();
  assert.equal(textSession(PAGE), session, "still the page's session, its flush registered");
  letGo();
  await settle();
  assert.notEqual(textSession(PAGE), session, "let go once the viewer went, nothing being left to save");
});

test("a session that never edited (a file that cannot be edited) is let go with its viewer", async () => {
  const h = harness();
  h.answer = (method) => (method === "GET" ? Promise.reject(refusal(400, { detail: "Not UTF-8.", reason: "binary" })) : undefined);
  const session = textSession(PAGE);
  const letGo = session.hold();
  await session.open();
  letGo();
  await settle();
  assert.notEqual(textSession(PAGE), session);
});

test("a refusal that passes on its own (the folder syncing, the file held a moment) is tried again by itself", async () => {
  const h = harness();
  const { session, view } = await opened(h);
  h.answer = (method) => (method === "PUT" && h.puts().length === 1
    ? Promise.reject(refusal(409, { detail: "Another program holds the file: try again in a moment.", conflict: "file_unreadable" })) : undefined);
  view.type(0, "x");
  await h.tick(1500);
  assert.equal(session.getState().note, "Another program holds the file: try again in a moment.");
  await h.tick(3000);
  assert.equal(h.puts().length, 2, "tried again with no edit");
  assert.equal(h.disk.text, "xone\ntwo\n");
  assert.equal(session.getState().status, "saved");
});

test("leaving asks only while a save is on its way or due, not in a lasting refusal whose draft is written", async () => {
  const h = harness();
  const { session, view } = await opened(h);
  view.type(0, "x");
  assert.equal(session.sending(), true, "due in 1.5 s");
  h.answer = (method) => (method === "PUT" ? Promise.reject(refusal(400, { detail: "Too large to track.", reason: "untrackable" })) : undefined);
  await h.tick(1500);
  assert.equal(session.getState().status, "refused");
  assert.equal(session.hasPending(), true);
  assert.equal(session.sending(), false, "refused: the draft holds it");
  assert.equal(JSON.parse([...h.store.values()][0]).text, "xone\ntwo\n");
  h.answer = (method) => (method === "PUT" ? Promise.reject(refusal(409, { detail: "busy", conflict: "agent_working" })) : undefined);
  view.type(0, "y");
  await h.tick(1500);
  assert.equal(session.getState().status, "waiting");
  assert.equal(session.sending(), false, "waiting for an agent's turn");
});

test("typing made while Restore unsaved edits is offered is kept in the draft, the offer still restorable", async () => {
  const h = harness();
  const first = await opened(h);
  first.view.type(first.view.doc.length, "old draft\n");
  resetTextSessions();
  h.timers.length = 0;
  h.answer = (method) => (method === "PUT" ? Promise.reject(refusal(409, { detail: "busy", conflict: "agent_working" })) : undefined);
  const { session, view } = await opened(h);
  assert.ok(session.getState().restore);
  view.type(0, "new ");
  await h.tick(1500);
  assert.equal(JSON.parse([...h.store.values()][0]).text, "new one\ntwo\n", "the typing now is what a crash would keep");
  session.restoreDraft();
  assert.equal(view.doc.toString(), "new one\ntwo\nold draft\n", "the offer held in memory");
});

test("a draft restored during a save stays pending until the merged text reaches disk", async () => {
  const h = harness();
  const first = await opened(h);
  first.view.type(first.view.doc.length, "old draft\n");
  resetTextSessions();
  const { session, view } = await opened(h);
  view.type(0, "new ");
  let finish;
  h.answer = (method, body) => new Promise((resolve) => {
    finish = () => {
      h.disk = { text: body.text, hash: "h2" };
      h.answer = null;
      resolve({ hash: "h2" });
    };
  });
  await h.tick(1500);
  assert.equal(session.getState().status, "saving");
  session.restoreDraft();
  const merged = "new one\ntwo\nold draft\n";
  assert.equal(view.doc.toString(), merged);
  finish();
  await h.tick(0);
  assert.equal(session.hasPending(), true);
  assert.equal(session.getState().status, "pending");
  assert.equal(JSON.parse([...h.store.values()][0]).text, merged);
  await h.tick(1500);
  assert.deepEqual(h.puts().at(-1), { text: merged, hash: "h2" });
  assert.equal(h.disk.text, merged);
  assert.equal(session.getState().status, "saved");
  assert.equal(h.store.size, 0);
});

test("an offered draft survives saving new typing and reopening the tab", async () => {
  const h = harness();
  const first = await opened(h);
  first.view.type(first.view.doc.length, "old draft\n");
  resetTextSessions();
  const { session, view } = await opened(h);
  view.type(0, "new ");
  assert.equal(await session.flush(), true);
  resetTextSessions();
  const again = await opened(h);
  assert.ok(again.session.getState().restore);
  again.session.restoreDraft();
  assert.equal(again.view.doc.toString(), "new one\ntwo\nold draft\n");
});

test("a first read that fails is said and tried again", async () => {
  const h = harness();
  h.answer = (method) => (method === "GET" && h.asked.length === 1 ? Promise.reject(refusal(502, { detail: "Bad gateway" })) : undefined);
  const session = textSession(PAGE);
  const letGo = session.hold();
  await session.open();
  assert.deepEqual([session.getState().phase, session.getState().reason], ["error", "Bad gateway"]);
  await h.tick(3000);
  assert.equal(session.getState().phase, "ready");
  assert.equal(session.getState().editable, true);
  letGo();
});

test("a successful refresh of an unchanged file clears the previous read error", async () => {
  const h = harness();
  const { session } = await opened(h);
  h.answer = () => Promise.reject(refusal(502, { detail: "Bad gateway" }));
  await session.refresh();
  assert.ok(session.getState().note);
  h.answer = null;
  await session.refresh();
  assert.equal(session.getState().status, "saved");
  assert.equal(session.getState().note, "");
  assert.equal(h.puts().length, 0);
});

test("the app's Undo reaches the file's history from its text alone, not Find's row or a comment's editor in the view", () => {
  const inside = { id: "find" };
  const view = { dom: { contains: () => true }, contentDOM: { contains: (el) => el !== inside } };
  const off = registerFileEditor(view);
  try {
    assert.equal(stepFileHistory(inside, false), null, "in the view's DOM, outside its text");
  } finally {
    off();
  }
});

test("a file that cannot be edited is read-only, with the server's reason", async () => {
  const h = harness();
  h.answer = (method) => (method === "GET" ? Promise.reject(refusal(400, { detail: "A line is longer than 10,000 characters.", reason: "long_line" })) : undefined);
  const session = textSession(PAGE);
  await session.open();
  assert.equal(session.getState().phase, "readonly");
  assert.equal(session.getState().editable, false);
  assert.equal(session.getState().reason, "A line is longer than 10,000 characters.");
});
