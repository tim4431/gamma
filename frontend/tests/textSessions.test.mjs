// The save owner of a text file edited in the code view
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
import { ChangeSet, EditorState, Transaction } from "@codemirror/state";
import { history } from "@codemirror/commands";
import { changesBetween, fileHistory, receiveText } from "../src/documents/viewers/textEdit.js";
import {
  configureTextSessions, fileCanSave, flushHeldFiles, pendingTextSession,
  requestFileSave, resetTextSessions, textSession,
} from "../src/documents/textSessions.js";
import { attachEditor, fileHistoryDepths, fileSelectionForChat, registerFileEditor, stepFileHistory } from "../src/documents/fileEditors.js";
import { noteReview } from "../src/chat/noteReview.js";
import { decisionLog } from "../src/chat/decisionLog.js";

const PAGE = "page1";
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((resolve) => { setImmediate(resolve); }); };
const refusal = (status, data) => Object.assign(new Error(data.detail || `HTTP ${status}`), { status, data });
const every = (c, v) => c.lines.runs.map(() => v);

// A fake server and clock: `disk` the file ({text, hash}), `asked` the
// requests ([method, body]), `answer(method, body)` a request's own answer
// (undefined: the disk's rule); `tick(ms)` moves the clock, running the
// timers due; `identity` the tab's account and workspace.
function harness(text = "one\ntwo\n") {
  resetTextSessions();
  const h = { disk: { text, hash: "h1" }, n: 1, asked: [], answer: null, now: 1_000_000, timers: [], identity: { account: "tim", ws: "w1" },
    store: new Map(), log: [] };
  h.tab = 1;
  h.reopen = () => { resetTextSessions(); h.tab++; };
  const owner = { get id() { return String(h.tab); }, hold() {}, alive: (tab) => tab === String(h.tab) };
  const storage = { get length() { return h.store.size; }, key: (i) => [...h.store.keys()][i], getItem: (k) => (h.store.has(k) ? h.store.get(k) : null), setItem: (k, v) => h.store.set(k, v), removeItem: (k) => h.store.delete(k) };
  h.storage = storage;
  const request = async (method, path, body, signal) => {
    h.asked.push([method, body]);
    h.log.push(`file ${method}`);
    const own = h.answer?.(method, body, signal, path);
    if (own !== undefined) return own;
    if (method === "GET") return { text: h.disk.text, hash: h.disk.hash, path: "main.tex" };
    if (body.hash !== h.disk.hash) throw refusal(409, { detail: "The file changed since.", conflict: "file_changed", hash: h.disk.hash });
    if (body.text === h.disk.text) return { hash: h.disk.hash, noop: true };
    h.disk = { text: body.text, hash: `h${++h.n}` };
    return { hash: h.disk.hash };
  };
  configureTextSessions({
    request, storage, owner, identity: () => h.identity, now: () => h.now,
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
async function opened(h, page = PAGE) {
  const session = textSession(page);
  await session.open();
  const view = { doc: session.doc(), given: [] };
  const sink = { apply: (changes) => { view.doc = changes.apply(view.doc); view.given.push(changes); } };
  view.detach = session.attach(sink);
  view.composition = (active) => session.composition(sink, active);
  view.type = (at, insert, to = at) => {
    const changes = ChangeSet.of({ from: at, to, insert }, view.doc.length);
    view.doc = changes.apply(view.doc);
    session.edit(changes, sink);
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
  assert.equal(session.hasPending(), false);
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

async function typingDuringSave() {
  const h = harness("a");
  const { session, view } = await opened(h);
  let finish;
  h.answer = (method, body) => new Promise((resolve) => {
    finish = () => {
      h.external(body.text);
      resolve({ hash: h.disk.hash });
    };
  });
  view.type(1, "b");
  await h.tick(1500);
  assert.deepEqual(h.puts(), [{ text: "ab", hash: "h1" }]);
  view.type(2, "c");
  return { h, session, answer: () => finish() };
}

test("a flush waiting on a save sends later typing as soon as the save answers", async () => {
  const { h, session, answer } = await typingDuringSave();
  const done = session.flush();
  answer();
  await settle();
  assert.deepEqual(h.puts()[1], { text: "abc", hash: "h2" });
  assert.equal(await Promise.race([done, Promise.resolve("waiting")]), "waiting");
  answer();
  assert.equal(await done, true);
});

test("without a flush, typing during a save still waits for 1.5 s of idle time", async () => {
  const { h, session, answer } = await typingDuringSave();
  answer();
  await h.tick(1499);
  assert.equal(h.puts().length, 1);
  await h.tick(1);
  assert.deepEqual(h.puts()[1], { text: "abc", hash: "h2" });
  answer();
  await settle();
  assert.equal(session.hasPending(), false);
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
    const h = harness("1\nkeep\ns");
    const { session, view } = await opened(h);
    view.type(view.doc.length, "x");
    view.type(0, deleted ? "" : "2", 1);
    view.type(0, "1", deleted ? 0 : 1);
    assert.equal(view.doc.toString(), "1\nkeep\nsx");
    h.external("3\nkeep\ns");
    await session.refresh();
    assert.equal(view.doc.toString(), "3\nkeep\nsx");
    assert.deepEqual(session.local().toJSON(), [8, [0, "x"]]);
    await h.tick(1500);
    assert.deepEqual(h.puts(), [{ text: "3\nkeep\nsx", hash: "h2" }]);
  }
});

test("restoring a draft beside a reverted range compares against the remaining edit", async () => {
  const h = harness("1\ns");
  const first = await opened(h);
  first.view.type(0, "3", 1);
  h.reopen();
  const { session, view } = await opened(h);
  view.type(1, "x");
  view.type(0, "2", 1);
  view.type(0, "1", 1);
  const choice = session.restoreDraft();
  assert.equal(choice.mine.toString(), "1x\ns");
  assert.equal(choice.theirs.toString(), "3\ns");
  assert.equal(view.doc.toString(), "1x\ns");
  assert.equal(await session.choose(choice, every(choice, false)), true);
  assert.equal(await session.flush(), true);
  assert.equal(h.disk.text, "1x\ns");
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

test("a file becoming uneditable stops a flush and keeps the buffer until a successful recheck", async () => {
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
    assert.equal(view.doc.toString(), "mine one\ntwo\n");
    assert.equal(await session.flush(), false);
    await session.open();
    assert.equal(session.getState().status, "saved");
    assert.equal(h.disk.text, "mine one\ntwo\nthree\n");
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
  h.answer = (method) => (method === "PUT" ? Promise.reject(refusal(423, { detail: "Reading", error: "page_reading" })) : undefined);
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

test("typing refused as too large to keep as a suggestion holds back another mode, and is sent once Editing is in place", async () => {
  const h = harness();
  const { session, view } = await opened(h);
  let reviewing = true; // the server refuses it while the account reviews the file
  h.answer = (method) => (method === "PUT" && reviewing
    ? Promise.reject(refusal(400, { detail: "Too large to keep as a suggestion.", reason: "untrackable" })) : undefined);
  view.type(0, "x");
  await h.tick(1500);
  assert.equal(session.refusal(), "untrackable");
  assert.deepEqual((await flushHeldFiles(false)).left, [PAGE], "not to Editing: left, the mode stays");
  view.type(0, "y"); // one more key: its flush meets the same refusal, which still decides
  const held = await flushHeldFiles(true);
  assert.deepEqual(held.left, [], "to Editing: nothing holds the switch back");
  assert.equal(h.puts().length, 3);
  reviewing = false;
  held.resend();
  await h.tick(0);
  assert.equal(h.puts().length, 4);
  assert.equal(h.disk.text, "yxone\ntwo\n");
  assert.equal(session.refusal(), "", "saved: no refusal left");
  assert.equal(session.getState().status, "saved");
});

test("a refusal is the last save's: one too large before, then a changed file whose read failed, holds the switch back", async () => {
  const h = harness();
  const { session, view } = await opened(h);
  h.answer = (method) => (method === "PUT" ? Promise.reject(refusal(400, { detail: "Too large to keep as a suggestion.", reason: "untrackable" })) : undefined);
  view.type(0, "x");
  await h.tick(1500);
  assert.equal(session.refusal(), "untrackable");
  h.external("changed on disk\n");
  h.answer = (method) => (method === "GET" ? Promise.reject(refusal(500, { detail: "busy" })) : undefined);
  view.type(0, "y"); // cut down: kept as a suggestion now, but the file changed and its read fails
  assert.deepEqual((await flushHeldFiles(true)).left, [PAGE], "not sent under Editing for a refusal of before");
  assert.equal(session.refusal(), "");
});

test("before a file's own Reading only its typing is saved, and a file set to Reading is left out of a mode switch", async () => {
  const h = harness();
  const { session, view } = await opened(h);
  const other = await opened(h, "page2");
  h.answer = (method, body, signal, path) => (method === "PUT" && path.includes("page2")
    ? Promise.reject(refusal(409, { detail: "An agent is working on it.", conflict: "agent_working" })) : undefined);
  other.view.type(0, "b");
  view.type(0, "a");
  assert.deepEqual((await flushHeldFiles(false, { only: PAGE })).left, [], "Reading on this file waits for no other");
  assert.equal(h.puts().length, 1, "the other file is not asked");
  assert.equal(session.hasPending(), false);
  view.type(0, "c");
  assert.deepEqual((await flushHeldFiles(true, { except: PAGE })).left, ["page2"], "the others are saved first");
  assert.equal(session.hasPending(), true, "the file in Reading keeps its typing for the lift");
});

test("a held file set to Reading elsewhere, whose save meets that Reading in the flush, keeps its typing and holds no switch back", async () => {
  const h = harness();
  const { session, view } = await opened(h);
  h.answer = (method) => (method === "PUT" ? Promise.reject(refusal(409, { detail: "An agent is working on it.", conflict: "agent_working" })) : undefined);
  view.type(0, "x");
  await h.tick(1500);
  assert.equal(session.getState().editable, true, "waiting on the agent, still editable");
  h.answer = (method) => (method === "PUT" ? Promise.reject(refusal(423, { detail: "Reading", error: "page_reading" })) : undefined);
  assert.deepEqual((await flushHeldFiles(false)).left, [], "sent once its Reading lifts, as one refused before");
  assert.equal(session.getState().status, "reading");
  assert.equal(session.hasPending(), true);
});

test("before the file mode changes every held file's typing is saved, and one that does not land is named", async () => {
  const h = harness();
  const { session, view } = await opened(h);
  const other = await opened(h, "page2");
  h.answer = (method, body, signal, path) => (method === "PUT" && path.includes("page2")
    ? Promise.reject(refusal(409, { detail: "An agent is working on it.", conflict: "agent_working" })) : undefined);
  other.view.type(0, "b");
  view.type(0, "a");
  const held = await flushHeldFiles(true);
  assert.deepEqual(held.left, ["page2"], "the other file's typing did not land");
  assert.equal(session.hasPending(), false, "the open file's typing is saved");
  assert.equal(other.session.hasPending(), true, "the other file keeps its typing");
});

test("a file the server shows but takes no save of (editing off on the folder's computer, a clone's copy) is read-only with the server's reason", async () => {
  const h = harness();
  h.answer = (method) => (method === "GET" ? { text: h.disk.text, hash: h.disk.hash, editable: false, reason: "Turn on editing there." } : undefined);
  const session = textSession(PAGE);
  await session.open();
  assert.deepEqual([session.getState().phase, session.getState().editable, session.getState().reason], ["readonly", false, "Turn on editing there."]);
});

test("a refresh saying the file is no longer editable keeps the typing as a draft, sends nothing, and saves it once editing is allowed again", async () => {
  const h = harness();
  const { session, view } = await opened(h);
  view.type(0, "mine ");
  h.answer = (method) => (method === "GET" ? { text: h.disk.text, hash: h.disk.hash, editable: false, reason: "Turn on editing there." } : undefined);
  await session.refresh();
  assert.equal(session.getState().editable, false);
  assert.equal(session.getState().status, "unavailable");
  assert.equal(session.getState().note, "Turn on editing there.");
  assert.equal(JSON.parse([...h.store.values()][0]).text, "mine one\ntwo\n");
  await h.tick(60000);
  assert.equal(await session.flush(), false);
  assert.equal(h.puts().length, 0, "nothing sent while editing is off");
  h.answer = null;
  await session.open();
  await h.tick(2000);
  assert.equal(h.disk.text, "mine one\ntwo\n");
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
  h.reopen();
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
  h.reopen();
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
  assert.equal(await textSession(PAGE).flush(), true, "Reading's flush: saved");
  assert.equal(textSession(PAGE).hasPending(), false);
  noteReview.drop(PAGE);
});

test("a flush of a page set to Reading resolves false at once, so a decision on its hunk stops rather than waits", async () => {
  const h = harness();
  const { view } = await opened(h);
  noteReview.setRequest(async (path) => (path.startsWith("/ai/changes?page_id=") ? { changes: [hunkRow("c1")] } : { state: "kept" }));
  await noteReview.load(PAGE);
  h.answer = (method) => (method === "PUT" ? Promise.reject(refusal(423, { detail: "Reading", error: "page_reading" })) : undefined);
  view.type(0, "x");
  await h.tick(1500);
  assert.equal(textSession(PAGE).getState().status, "reading");
  const hung = () => h.tick(0).then(() => "still waiting");
  assert.equal(await Promise.race([textSession(PAGE).flush(), hung()]), false);
  assert.match(await Promise.race([noteReview.decide("c1", "keep").catch((err) => err.message), hung()]), /not saved yet/);
  noteReview.drop(PAGE);
});

test("a clean session lets Undo Reject through and reads the lines put back on disk", async (t) => {
  const h = harness("xone\ntwo\n");
  const { view } = await opened(h);
  t.after(() => noteReview.drop(PAGE));
  noteReview.setRequest(async (path, init) => {
    if (!init) return { changes: [hunkRow("h")], reopen: true };
    if (JSON.parse(init.body).decision === "reopen") {
      h.external("xone\ntwo\n");
      return { state: "open", page_id: PAGE };
    }
    h.external("one\ntwo\n");
    return { state: "undone", page_id: PAGE, stamp: "s" };
  });
  await noteReview.load(PAGE);
  await noteReview.decide("h", "reject");
  await settle();
  assert.equal(view.doc.toString(), "one\ntwo\n");
  assert.deepEqual(await decisionLog.undoStep(decisionLog.topStep(PAGE, "file")), { ok: true });
  assert.equal(view.doc.toString(), "xone\ntwo\n");
  assert.equal(h.puts().length, 0);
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
  h.reopen();
  h.timers.length = 0;
  h.answer = (method) => (method === "PUT" ? Promise.reject(refusal(409, { detail: "busy", conflict: "agent_working" })) : undefined);
  const { session, view } = await opened(h);
  assert.ok(session.getState().restore);
  view.type(0, "new ");
  await h.tick(1500);
  assert.deepEqual([...h.store.values()].map((raw) => JSON.parse(raw).text), ["one\ntwo\nold draft\n", "new one\ntwo\n"],
    "a crash keeps both the offered draft and the new text");
  session.restoreDraft();
  assert.equal(view.doc.toString(), "new one\ntwo\nold draft\n", "the offer held in memory");
});

test("a draft restored during a save stays pending until the merged text reaches disk", async () => {
  const h = harness();
  const first = await opened(h);
  first.view.type(first.view.doc.length, "old draft\n");
  h.reopen();
  const { session, view } = await opened(h);
  view.type(0, "new ");
  let finish;
  h.answer = (method, body) => new Promise((resolve) => {
    finish = () => {
      h.external(body.text);
      h.answer = null;
      resolve({ hash: h.disk.hash });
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
  h.reopen();
  const { session, view } = await opened(h);
  view.type(0, "new ");
  assert.equal(await session.flush(), true);
  h.reopen();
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
  const off = registerFileEditor(view, { pageId: "" });
  try {
    assert.equal(stepFileHistory(inside, false), null, "in the view's DOM, outside its text");
  } finally {
    off();
  }
});

test("file history depths take the largest undo and redo counts among the page's open views", () => {
  const empty = EditorState.create({ extensions: [history()] });
  const state = empty.update({ changes: { from: 0, insert: "typed" } }).state;
  const text = {};
  const view = { state, contentDOM: { contains: (el) => el === text }, dispatch: (tr) => { view.state = tr.state; } };
  const off = registerFileEditor(view, { pageId: PAGE });
  const second = registerFileEditor({ state }, { pageId: PAGE });
  const other = registerFileEditor({ state }, { pageId: "page2" });
  try {
    assert.deepEqual(fileHistoryDepths(PAGE), { undo: 1, redo: 0 });
    assert.equal(stepFileHistory(text, false), true);
    assert.deepEqual(fileHistoryDepths(PAGE), { undo: 1, redo: 1 });
    second();
    assert.deepEqual(fileHistoryDepths(PAGE), { undo: 0, redo: 1 });
    off();
    assert.deepEqual(fileHistoryDepths(PAGE), { undo: 0, redo: 0 });
  } finally {
    off();
    second();
    other();
  }
});

// The code view's update listeners hear each transaction, including the
// ones receiveText sends to replace the file's typing history.
function fileView(t, session = null) {
  const updates = new Set();
  const view = {
    state: EditorState.create({ doc: session?.doc() || "one\n", extensions: [fileHistory] }),
    contentDOM: Object.assign(new EventTarget(), { contains: (el) => el === view.contentDOM }),
    dispatch: (spec) => {
      const tr = spec instanceof Transaction ? spec : view.state.update(spec);
      view.state = tr.state;
      for (const update of updates) update({ view, transactions: [tr] });
    },
    type: () => view.dispatch({ changes: { from: 0, insert: "x" }, userEvent: "input.paste" }),
    undo: () => stepFileHistory(view.contentDOM, false),
  };
  view.close = session ? attachEditor(view, session, updates, true) : registerFileEditor(view, { pageId: PAGE }, updates);
  t.after(view.close);
  return view;
}

test("chat can replace just the saved selection through the normal file session and undo it as one edit", async (t) => {
  const h = harness("top\n  x = 1\nend");
  const session = textSession(PAGE);
  await session.open();
  const view = fileView(t, session);
  assert.equal(fileSelectionForChat(PAGE), null);
  view.dispatch({ selection: { anchor: 12, head: 4 } });
  const selection = fileSelectionForChat(PAGE);
  const { text, line, end, hash } = selection;
  assert.deepEqual({ text, line, end, hash }, { text: "  x = 1\n", line: 2, end: 2, hash: "h1" });
  assert.equal(selection.replace("  x = 2\n  y = x\n"), true);
  assert.equal(selection.replace("again"), false);
  assert.equal(fileSelectionForChat(PAGE), null, "a pending edit has no saved selection");
  assert.equal(session.doc().toString(), "top\n  x = 2\n  y = x\nend");
  assert.equal(await session.flush(), true);
  assert.equal(h.disk.text, session.doc().toString());
  assert.equal(view.undo(), true);
  assert.equal(session.doc().toString(), "top\n  x = 1\nend");
});

test("chat cannot apply a stale edit across composition, a workspace switch, a new revision or a closed view", async (t) => {
  const h = harness();
  const session = textSession(PAGE);
  await session.open();
  const view = fileView(t, session);
  const select = () => view.dispatch({ selection: { anchor: 0, head: 3 } });
  select();
  const first = fileSelectionForChat(PAGE);
  view.contentDOM.dispatchEvent(new Event("compositionstart"));
  assert.equal(first.replace("bad"), false);
  view.contentDOM.dispatchEvent(new Event("compositionend"));
  h.identity.ws = "other";
  assert.equal(fileSelectionForChat(PAGE), null);
  assert.equal(first.replace("bad"), false);
  h.identity.ws = "w1";
  view.dispatch({ selection: { anchor: 4, head: 7 } });
  assert.equal(first.replace("bad"), false);
  select();
  const before = fileSelectionForChat(PAGE);
  h.external("new\ntwo\n");
  await session.refresh();
  select();
  assert.equal(before.replace("bad"), false);
  const fresh = fileSelectionForChat(PAGE);
  const second = fileView(t, session);
  assert.equal(fileSelectionForChat(PAGE), null, "two editing views have independent selections");
  assert.equal(fresh.replace("bad"), false);
  second.close();
  view.close();
  assert.equal(fresh.replace("bad"), false);
  assert.equal(fileSelectionForChat(PAGE), null);
  assert.equal(h.puts().length, 0);
});

async function reviewingFile(t) {
  harness();
  decisionLog.configureHistory({ depths: (id) => ({ file: fileHistoryDepths(id), notes: { undo: 0, redo: 0 } }) });
  t.after(() => { decisionLog.configureHistory(); noteReview.drop(PAGE); });
  noteReview.setRequest(async (path, init) => {
    if (!init) return { changes: [hunkRow("file")], reopen: true };
    const decision = JSON.parse(init.body).decision;
    if (decision === "reopen") return { state: "open", page_id: PAGE };
    return { state: decision === "keep" ? "kept" : "undone", page_id: PAGE, stamp: "s" };
  });
  await noteReview.load(PAGE);
  return fileView(t);
}

test("typing after Reject's reread goes before the decision even when the history reset during Reject", async (t) => {
  const view = await reviewingFile(t);
  view.type();
  t.after(noteReview.registerFileFlush(PAGE, () => true, () => receiveText(view, changesBetween(view.state.doc, "one\n"))));
  await noteReview.decide("file", "reject");
  assert.equal(fileHistoryDepths(PAGE).undo, 0);
  const step = decisionLog.topStep(PAGE, "file");
  assert.equal(step.kind, "reject");
  view.type();
  assert.equal(decisionLog.topStep(PAGE, "file"), null);
  assert.equal(view.undo(), true);
  assert.equal(decisionLog.topStep(PAGE, "file"), step);
});

test("a fresh file editor puts the decision below new typing without resetting a second view's history", async (t) => {
  const first = await reviewingFile(t);
  first.type();
  await noteReview.accept(["file"]);
  const step = decisionLog.topStep(PAGE, "file");
  const second = fileView(t);
  assert.equal(decisionLog.topStep(PAGE, "file"), step, "the first editor is still open");
  first.close();
  second.close();
  const fresh = fileView(t);
  fresh.type();
  assert.equal(decisionLog.topStep(PAGE, "file"), null);
  assert.equal(fresh.undo(), true);
  assert.equal(decisionLog.topStep(PAGE, "file"), step);
});

test("the last file view with history keeps the decision in place until that view closes", async (t) => {
  const first = await reviewingFile(t);
  const second = fileView(t);
  first.type();
  second.type();
  await noteReview.accept(["file"]);
  const step = decisionLog.topStep(PAGE, "file");
  receiveText(second, changesBetween(second.state.doc, "one\n"));
  assert.equal(decisionLog.topStep(PAGE, "file"), step, "the first view still holds its older typing");
  first.close();
  second.type();
  assert.equal(decisionLog.topStep(PAGE, "file"), null);
});

test("when CodeMirror trims old edits, only the newer typing goes before the decision", async (t) => {
  const view = await reviewingFile(t);
  for (let i = 0; i < 120; i++) view.type();
  await noteReview.accept(["file"]);
  const step = decisionLog.topStep(PAGE, "file");
  assert.equal(step.depths.file.undo, 120);
  view.type();
  assert.equal(fileHistoryDepths(PAGE).undo, 102);
  assert.equal(decisionLog.topStep(PAGE, "file"), null);
  assert.equal(view.undo(), true);
  assert.equal(decisionLog.topStep(PAGE, "file"), step);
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

test("overlap pauses publishing, blocks flush and ties the decision to both compared versions", async () => {
  const h = harness("version 1");
  const { session, view } = await opened(h);
  view.type(8, "2", 9);
  h.external("version 3");
  assert.equal(await session.flush(), false);
  assert.equal(session.getState().status, "conflict");
  assert.equal(session.sending(), false);
  const first = session.compare();
  assert.equal(first.mine.toString(), "version 2");
  assert.equal(first.theirs.toString(), "version 3");
  view.type(9, "!");
  assert.equal(await session.choose(first, every(first, false)), false, "the editor changed");
  const second = session.compare();
  h.external("version 4");
  assert.equal(await session.choose(second, every(second, true)), false, "the disk changed");
  await h.tick(60000);
  assert.equal(h.disk.text, "version 4");
  assert.equal(view.doc.toString(), "version 2!");
  assert.equal(h.puts().length, 1, "no automatic overwrite");
  assert.equal(await session.flush(), false);
  const choice = session.compare();
  assert.equal(await session.choose(choice, every(choice, false)), true);
  assert.deepEqual(h.puts().at(-1), { text: "version 2!", hash: "h3" });
  assert.equal(h.disk.text, view.doc.toString());
  assert.equal(session.getState().status, "saved");
  assert.equal(h.store.size, 0);
});

test("choosing the disk version keeps independent typing and never stores conflict markers", async () => {
  const h = harness("abc\nunchanged\nxyz");
  const { session, view } = await opened(h);
  view.type(1, "B", 2);
  view.type(view.doc.length, "!");
  h.external("a2c\nunchanged\nxyz");
  await session.refresh();
  assert.equal(session.getState().status, "conflict");
  const choice = session.compare();
  assert.equal(await session.choose(choice, every(choice, true)), true);
  assert.equal(h.disk.text, "a2c\nunchanged\nxyz!");
  assert.equal(view.doc.toString(), h.disk.text);
});

test("a save with a lost answer followed by another edit is never silently replayed", async () => {
  for (const status of [0, 503]) {
    const h = harness();
    const { view, session } = await opened(h);
    view.type(0, "x");
    h.answer = (method, body) => {
      if (method !== "PUT") return undefined;
      h.external(body.text + "another edit\n");
      h.answer = null;
      throw refusal(status, { detail: "lost reply" });
    };
    assert.equal(await session.flush(), false);
    await h.tick(3000);
    assert.equal(session.getState().status, "conflict");
    assert.equal(h.puts().length, 1);
    assert.equal(h.disk.text, "xone\ntwo\nanother edit\n");
    const choice = session.compare();
    assert.equal(await session.choose(choice, every(choice, true)), true);
    assert.equal(view.doc.toString(), h.disk.text);
    assert.equal(h.puts().length, 1);
  }
});

test("a timed-out or malformed save stays recoverable, including the last character", async () => {
  for (const stalled of [false, true]) {
    const h = harness();
    const { view, session } = await opened(h);
    view.type(0, "x");
    await h.tick(100);
    view.type(1, "y");
    h.answer = (_method, _body, signal) => stalled ? new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(new Error("timeout")));
    }) : {};
    const done = session.flush();
    await h.tick(0);
    if (stalled) await h.tick(30000);
    assert.equal(await done, false);
    assert.equal(session.getState().status, "refused");
    assert.equal(session.hasPending(), true);
    assert.equal(JSON.parse([...h.store.values()][0]).text, "xyone\ntwo\n");
    h.answer = null;
    await h.tick(3000);
    assert.equal(h.disk.text, "xyone\ntwo\n");
    assert.equal(session.hasPending(), false);
  }
});

test("Undo during a timed-out save survives a busy recovery read and the late write", async () => {
  const h = harness("old");
  const { view, session } = await opened(h);
  view.type(0, "sent", 3);
  h.answer = (method, _body, signal) => {
    if (method === "GET") throw refusal(503, { detail: "Save still running" });
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("timeout"))));
  };
  const done = session.flush();
  await settle();
  view.type(0, "old", 4);
  await h.tick(30000);
  assert.equal(await done, false);
  await h.tick(3000);
  assert.equal(session.hasPending(), true);
  const draft = JSON.parse([...h.store.values()][0]);
  assert.equal(draft.text, "old");
  assert.equal(draft.sent, "sent");
  h.external("sent");
  h.answer = null;
  await h.tick(6000);
  assert.deepEqual(h.puts(), [{ hash: "h1", text: "sent" }, { hash: "h2", text: "old" }]);
  assert.equal(h.disk.text, "old");
  assert.equal(h.store.size, 0);
  assert.equal(session.hasPending(), false);
});

test("a conflict that keeps moving backs off after one retry", async () => {
  const h = harness();
  const { session, view } = await opened(h);
  view.type(0, "mine");
  h.answer = (method) => {
    if (method === "PUT") throw refusal(409, { detail: "busy", conflict: "file_changed" });
  };
  assert.equal(await session.flush(), false);
  await h.tick(2999);
  assert.equal(h.puts().length, 2);
  h.answer = null;
  await h.tick(1);
  assert.equal(h.disk.text, "mineone\ntwo\n");
});

test("a reader released during its first GET cannot retry behind the next editor", async () => {
  const h = harness();
  const session = textSession(PAGE);
  const leave = session.hold();
  let finish;
  h.answer = () => new Promise((_, reject) => { finish = reject; });
  const done = session.open();
  await settle();
  leave();
  await settle();
  finish(new Error("offline"));
  await done;
  assert.equal(h.timers.length, 0);
  assert.notEqual(textSession(PAGE), session);
});

test("restoring a legacy draft on an overlapping edit requires an explicit comparison", async () => {
  const h = harness("a2b");
  const key = "gamma-text-draft:tim:w1:page1";
  h.store.set(key, JSON.stringify({ hash: "old", base: "a1b", text: "a3b" }));
  const { session, view } = await opened(h);
  const choice = session.restoreDraft();
  assert.equal(choice.overlap, true);
  assert.equal(view.doc.toString(), "a2b");
  assert.equal(h.store.has(key), true);
  assert.equal(await session.choose(choice, every(choice, true)), true);
  assert.equal(view.doc.toString(), "a3b");
  assert.equal(await session.flush(), true);
  assert.equal(h.disk.text, "a3b");
  assert.equal(h.store.size, 0);
});

test("a storage failure is visible and clears when disk is safe", async () => {
  const h = harness();
  h.storage.setItem = () => { throw new Error("quota exceeded"); };
  const { session, view } = await opened(h);
  view.type(0, "new ");
  assert.equal(session.getState().draftFailed, true);
  assert.equal(await session.flush(), true);
  assert.equal(session.getState().draftFailed, false);
  assert.equal(h.disk.text, "new one\ntwo\n");
});

test("IME pre-edits are journaled without publishing, even across a long pause and a refresh", async () => {
  const h = harness();
  const { session, view } = await opened(h);
  view.composition(true);
  view.type(0, "zhong");
  const refresh = session.refresh();
  h.external("one\ntwo\nthree\n");
  await h.tick(16000);
  assert.equal(session.getState().composing, true);
  assert.equal(JSON.parse([...h.store.values()][0]).text, "zhongone\ntwo\n");
  assert.equal(await session.flush(), false);
  assert.deepEqual(h.log, ["file GET"]);
  view.type(0, "中文", 5);
  view.composition(false);
  await refresh;
  assert.equal(session.getState().composing, false);
  assert.equal(view.doc.toString(), "中文one\ntwo\nthree\n");
  await h.tick(1500);
  assert.deepEqual(h.puts(), [{ hash: "h2", text: view.doc.toString() }]);
});

test("an external change arriving during composition waits through cancellation", async () => {
  const h = harness();
  const { session, view } = await opened(h);
  let complete;
  h.answer = () => new Promise((resolve) => { complete = () => resolve(h.disk); });
  const refresh = session.refresh();
  await settle();
  view.composition(true);
  view.type(0, "provisional");
  h.external("a new first line\ntwo\n");
  complete();
  await h.tick(32000);
  assert.equal(view.given.length, 0);
  view.type(0, "", "provisional".length);
  view.composition(false);
  await refresh;
  assert.equal(view.doc.toString(), h.disk.text);
  assert.equal(h.store.size, 0);
  assert.equal(session.getState().status, "saved");
  assert.equal(h.puts().length, 0);
});

test("two views share typing once, and a detached composing view never blocks the next editor", async () => {
  const h = harness();
  const { session, view: a } = await opened(h);
  const { view: b } = await opened(h);
  a.type(0, "x");
  b.type(1, "y");
  assert.equal(a.doc.toString(), "xyone\ntwo\n");
  assert.equal(b.doc.toString(), a.doc.toString());
  assert.equal(b.given.length, 1);
  assert.equal(a.given.length, 1);
  b.composition(true);
  b.detach();
  assert.equal(await session.flush(), true);
  assert.equal(h.disk.text, a.doc.toString());
  assert.equal(h.puts().length, 1);
});

test("passive reads never reopen a frozen buffer or leak its edits into another workspace", async () => {
  for (const code of [401, 403, 404, 423]) {
    const h = harness();
    const { session, view } = await opened(h);
    assert.equal(fileCanSave(PAGE), true);
    h.answer = () => Promise.reject(refusal(code, { detail: "not allowed" }));
    view.type(0, "mine ");
    assert.equal(await session.flush(), false);
    h.answer = null;
    await session.refresh();
    await h.tick(60000);
    assert.equal(fileCanSave(PAGE), false);
    assert.equal(h.puts().length, 1);
    assert.ok(pendingTextSession(PAGE).doc().eq(view.doc));
    h.identity.ws = "w2";
    assert.equal(pendingTextSession(PAGE), null);
    h.identity.ws = "w1";
    await session.open();
    assert.equal(h.disk.text, "mine one\ntwo\n");
    assert.equal(pendingTextSession(PAGE), null);
    assert.equal(fileCanSave(PAGE), true);
  }
});

test("simultaneous manual saves share one refusal, and refresh alone does not repeat an invalid save", async () => {
  const h = harness();
  const { session, view } = await opened(h);
  h.answer = (m) => m === "PUT" ? Promise.reject(refusal(400, { detail: "Too big" })) : undefined;
  view.type(0, "x");
  assert.deepEqual(await Promise.all([session.flush(), session.flush()]), [false, false]);
  await session.refresh();
  await h.tick(10000);
  assert.equal(h.puts().length, 1);
  assert.equal(session.getState().note, "Too big");
  h.answer = null;
  assert.equal(await session.retry(), true);
  assert.equal(h.disk.text, view.doc.toString());
});

test("a false acknowledgement cannot pass off an older hash as a save", async () => {
  for (const reply of [{ hash: "h1" }, { hash: " " }, { hash: "h2", noop: true }]) {
    const h = harness();
    const { session, view } = await opened(h);
    view.type(0, "x");
    h.answer = () => reply;
    assert.equal(await session.flush(), false);
    assert.equal(session.getState().pending, true);
    assert.equal(session.getState().hash, "h1");
    h.answer = null;
    assert.equal(await session.flush(), true);
    assert.equal(h.disk.text, view.doc.toString());
    assert.deepEqual(h.log, ["file GET", "file PUT", "file GET", "file PUT"]);
  }
});

test("contradictory text for a known revision cannot acknowledge typing or authorize a resolution", async () => {
  const h = harness("original");
  const { session, view } = await opened(h);
  view.type(0, "mine", view.doc.length);
  h.answer = () => ({ hash: h.disk.hash, text: "mine" });
  assert.equal(await session.refresh(), false);
  assert.equal(session.hasPending(), true);
  assert.equal(session.base().text.toString(), "original");
  assert.equal(h.store.size, 1);
  h.external("other");
  h.answer = null;
  await session.refresh();
  const choice = session.compare();
  h.answer = () => ({ hash: h.disk.hash, text: "a third version" });
  assert.equal(await session.choose(choice, [true]), false);
  assert.equal(view.doc.toString(), "mine");
  assert.equal(session.getState().status, "conflict");
  assert.equal(h.puts().length, 0);
  h.answer = null;
  assert.equal(await session.choose(choice, [true]), true);
  assert.equal(view.doc.toString(), "other");
  assert.equal(h.store.size, 0);
});

test("each comparison run needs a choice, and the file contains the exact mixed result", async () => {
  const h = harness("one\nmiddle\ntwo\nunchanged\nlast\n");
  const { session, view } = await opened(h);
  view.type(0, "first\nmiddle\nsecond\nunchanged\nlast\n", view.doc.length);
  h.external("1\nmiddle\n2\nunchanged\nthird\n");
  await session.refresh();
  const choice = session.compare();
  assert.equal(choice.lines.runs.length, 2);
  assert.equal(await session.choose(choice, [false]), false);
  assert.equal(h.puts().length, 0);
  assert.equal(await session.choose(choice, [true, false]), true);
  assert.equal(view.doc.toString(), "1\nmiddle\nsecond\nunchanged\nthird\n");
  assert.equal(h.disk.text, view.doc.toString());
  assert.deepEqual(h.puts(), [{ hash: "h2", text: h.disk.text }]);
});

test("a choice being checked must not replace typing made during the final read", async () => {
  const h = harness("old");
  const { session, view } = await opened(h);
  view.type(0, "mine", 3);
  h.external("theirs");
  await session.refresh();
  let finish;
  h.answer = () => new Promise((resolve) => { finish = () => resolve(h.disk); });
  const choice = session.compare();
  const action = session.choose(choice, every(choice, true));
  await settle();
  view.type(4, "!");
  finish();
  assert.equal(await action, false);
  assert.equal(view.doc.toString(), "mine!");
  assert.equal(h.disk.text, "theirs");
  assert.equal(h.puts().length, 0);
  assert.equal(session.getState().status, "conflict");
});

test("dismissing the comparison while Apply checks the disk cancels only that decision", async () => {
  const h = harness("old");
  const { session, view } = await opened(h);
  view.type(0, "mine", 3);
  h.external("theirs");
  await session.refresh();
  let finish;
  // The response can still arrive after the caller has stopped waiting.
  h.answer = () => new Promise((resolve) => { finish = () => resolve(h.disk); });
  const check = new AbortController();
  const action = session.choose(session.compare(), [true], check.signal);
  await settle();
  check.abort();
  const reopened = session.compare();
  finish();
  assert.equal(await action, false);
  assert.equal(view.doc.toString(), "mine");
  assert.equal(session.getState().status, "conflict");
  assert.equal(JSON.parse([...h.store.values()][0]).text, "mine");
  h.answer = null;
  assert.equal(await session.choose(reopened, [false]), true);
  assert.deepEqual(h.puts(), [{ hash: "h2", text: "mine" }]);
});

test("a disk success after storage failure still frees the editor, a refused save warns on exit", async () => {
  const h = harness();
  h.storage.setItem = () => { throw new Error("storage disabled"); };
  const { session, view } = await opened(h);
  h.answer = () => Promise.reject(refusal(400, { detail: "Too large" }));
  view.type(0, "x");
  assert.equal(await session.flush(), false);
  assert.equal(session.sending(), true);
  h.answer = null;
  assert.equal(await session.flush(), true);
  assert.equal(session.sending(), false);
  assert.equal(session.getState().draftFailed, false);
});

test("the first unsaved character after each save reaches its own journal immediately", async () => {
  const h = harness();
  const { session, view } = await opened(h);
  view.type(0, "a");
  assert.equal(await session.flush(), true);
  view.type(1, "b");
  assert.equal(JSON.parse([...h.store.values()][0]).text, "abone\ntwo\n");
  view.type(2, "c");
  await h.tick(250);
  assert.equal(JSON.parse([...h.store.values()][0]).text, view.doc.toString());
  assert.equal(h.puts().length, 1);
});

test("a live tab owns its draft and a second tab can save without erasing it", async () => {
  const h = harness();
  const first = await opened(h);
  first.view.type(0, "ours ");
  const original = [...h.store.keys()][0];
  h.reopen();
  const alive = new Set(["1"]);
  configureTextSessions({ owner: { id: "2", hold() {}, alive: (tab) => alive.has(tab) } });
  const second = await opened(h);
  assert.equal(second.session.getState().restore, null);
  second.view.type(second.view.doc.length, "theirs\n");
  assert.equal(h.store.size, 2);
  assert.equal(await second.session.flush(), true);
  assert.deepEqual([...h.store.keys()], [original]);
  alive.clear();
  h.reopen();
  const third = await opened(h);
  assert.equal(third.session.getState().restore.key, original);
  third.session.restoreDraft();
  assert.equal(third.view.doc.toString(), "ours one\ntwo\ntheirs\n");
  assert.equal(await third.session.flush(), true);
  assert.equal(h.store.size, 0);
});

test("a changed recovery entry cannot be consumed by an older comparison", async () => {
  const h = harness("disk");
  const key = "gamma-text-draft:tim:w1:page1";
  h.store.set(key, JSON.stringify({ hash: "h0", base: null, text: "draft" }));
  const { session, view } = await opened(h);
  const choice = session.restoreDraft();
  const newer = JSON.stringify({ hash: "h2", text: "newer" });
  h.store.set(key, newer);
  assert.equal(await session.choose(choice, every(choice, true)), false);
  assert.equal(view.doc.toString(), "disk");
  assert.equal(h.store.get(key), newer);
  assert.equal(h.puts().length, 0);
});

test("a quota fallback keeps the actual text but cannot auto-merge without its base", async () => {
  const h = harness();
  const set = h.storage.setItem;
  h.storage.setItem = (key, raw) => {
    if (JSON.parse(raw).base !== null) throw new Error("full");
    set(key, raw);
  };
  const first = await opened(h);
  first.view.type(0, "local ");
  assert.equal(first.session.getState().draftFailed, false);
  assert.equal(JSON.parse([...h.store.values()][0]).base, null);
  h.reopen();
  h.external("one\ntwo\nexternal\n");
  const next = await opened(h);
  const choice = next.session.restoreDraft();
  assert.equal(choice.whole, true);
  assert.equal(choice.other.toString(), "local one\ntwo\n");
  assert.equal(next.view.doc.toString(), h.disk.text);
  assert.equal(h.puts().length, 0);
});

test("recovery after an unanswered save distinguishes the sent snapshot from later edits", async () => {
  for (const extra of ["", "someone else\n"]) {
    const h = harness();
    const first = await opened(h);
    let fail;
    h.answer = (m, body) => {
      h.external(body.text + extra);
      return new Promise((_resolve, reject) => { fail = reject; });
    };
    first.view.type(0, "saved ");
    const writing = first.session.flush();
    await settle();
    first.view.type(6, "later ");
    fail(new Error("lost answer"));
    assert.equal(await writing, false);
    const last = JSON.parse([...h.store.values()][0]);
    assert.equal(last.sent, "saved one\ntwo\n");
    assert.equal(last.text, "saved later one\ntwo\n");
    h.answer = null;
    h.reopen();
    const { session, view } = await opened(h);
    const choice = session.restoreDraft();
    if (extra) {
      assert.equal(choice.whole, true);
      assert.equal(view.doc.toString(), h.disk.text);
      assert.equal(h.puts().length, 1);
    } else {
      assert.equal(choice, null);
      assert.equal(view.doc.toString(), last.text);
      assert.equal(await session.flush(), true);
      assert.equal(h.disk.text, last.text);
    }
  }
});

test("manual Save opens a paused comparison but background flush cannot pick a side", async () => {
  const h = harness("old");
  const { session, view } = await opened(h);
  const shown = [];
  const detach = session.attach({ apply() {}, review: (choice) => shown.push(choice) });
  view.type(0, "mine", 3);
  h.external("theirs");
  await session.refresh();
  assert.equal(await session.flush(), false);
  assert.deepEqual(shown, []);
  requestFileSave(PAGE);
  assert.equal(shown[0].mine.toString(), "mine");
  assert.equal(shown[0].theirs.toString(), "theirs");
  view.composition(true);
  requestFileSave(PAGE);
  assert.equal(shown.length, 1);
  view.composition(false);
  view.type(0, "old", 4);
  assert.equal(session.getState().dirty, false);
  assert.equal(session.getState().pending, true);
  assert.equal(await session.choose(shown[0], every(shown[0], false)), false);
  await h.tick(10000);
  assert.equal(h.puts().length, 0);
  requestFileSave(PAGE);
  const updated = shown[1];
  assert.equal(updated.mine.toString(), "old");
  assert.equal(updated.theirs.toString(), "theirs");
  assert.equal(updated.lines.runs.length, 1);
  assert.equal(await session.choose(updated, [true]), true);
  assert.equal(view.doc.toString(), "theirs");
  assert.equal(session.hasPending(), false);
  assert.equal(h.puts().length, 0);
  detach();
});

test("previewing a recoverable draft shows what would change and waits for an explicit choice", async () => {
  const h = harness();
  const first = await opened(h);
  first.view.type(0, "extra ");
  h.reopen();
  const { session, view } = await opened(h);
  const choice = session.previewDraft();
  assert.equal(choice.lines.runs.length, 1);
  assert.equal(choice.mine.toString(), h.disk.text);
  assert.equal(choice.theirs.toString(), "extra " + h.disk.text);
  assert.equal(view.doc.toString(), h.disk.text);
  assert.ok(session.getState().restore);
  assert.equal(await session.choose(choice, [true]), true);
  assert.equal(view.doc.toString(), choice.theirs.toString());
  assert.equal(await session.flush(), true);
  assert.equal(h.disk.text, choice.theirs.toString());
});

test("building or syncing a project flushes only files in that folder", async () => {
  const h = harness();
  const one = await opened(h);
  const two = await opened(h, "unrelated");
  one.view.type(0, "paper");
  two.view.type(0, "private");
  const pages = new Set([PAGE, "another-chapter"]);
  assert.deepEqual((await flushHeldFiles(false, { pages })).left, []);
  assert.equal(h.puts().length, 1);
  assert.equal(one.session.hasPending(), false);
  assert.equal(two.session.hasPending(), true);
});
