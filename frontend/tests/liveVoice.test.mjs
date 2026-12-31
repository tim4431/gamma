import assert from "node:assert/strict";
import { test } from "node:test";
import { liveVoice } from "../src/chat/liveVoice.js";

function session(t, overrides = {}) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sent = [], asked = [], commands = [], steered = [];
  let state, ended = 0;
  const live = liveVoice({
    send: (event) => sent.push(event),
    update: (value) => { state = value; },
    currentPage: () => 3,
    invoke: (call) => { commands.push(call); return { page: 4 }; },
    ask: (text, page) => asked.push({ text, page }),
    steer: (text) => { steered.push(text); return true; },
    end: () => { ended++; },
    fail: () => assert.fail("unexpected error"),
    ...overrides,
  });
  live.event({ type: "session.started" });
  const input = (delta, start, event_id) => live.event({ type: "session.input_transcript.delta", delta,
    start_ms: start, end_ms: start + 100, event_id });
  const output = (delta, start) => live.event({ type: "session.output_transcript.delta", delta,
    start_ms: start, end_ms: start + 100 });
  const delegate = (id, at) => live.event({ type: "session.delegation.created", offset_ms: at,
    delegation: { target: "client", id } });
  return { ...live, input, output, delegate, commands, steered, sent, asked, state: () => state,
    ended: () => ended, tick: (ms = 400) => t.mock.timers.tick(ms) };
}

test("overlapping speech, out-of-order captions and duplicate events yield one caller-only question", (t) => {
  const c = session(t);
  c.output("Sure", 300);
  c.input(" this page.", 400, "late");
  c.input(" this page.", 400, "late");
  c.delegate("job", 600);
  c.input("Explain", 200);
  c.output(", go on.", 500);
  assert.deepEqual(c.state(), { input: "Explain this page.", output: "Sure, go on.", working: false });
  c.input("Next page", 800);
  c.tick();
  c.delegate("job", 900);
  c.tick();
  assert.deepEqual(c.asked, [{ text: "Explain this page.", page: 3 }]);
  assert.equal(c.state().working, true);
  assert.equal(c.commands.length, 0);
  c.read("**The conclusion** [proof](/?page=secret&pdf_page=2) $x^2$");
  c.read("duplicate");
  assert.equal(c.sent.length, 1);
  assert.equal(c.sent[0].type, "session.commentary.append");
  assert.equal(c.sent[0].delegation_id, "job");
  assert.equal(c.sent[0].content, "The conclusion");
  assert.equal(c.state().working, false);
});

test("a correction steers the same reply, then only its latest delegation gets the answer", (t) => {
  const c = session(t);
  c.input("请解释图三", 100);
  c.delegate("explain", 400);
  c.tick();
  c.input("只说虚线", 600);
  c.delegate("clarify", 900);
  c.tick();
  assert.equal(c.asked.length, 1);
  assert.deepEqual(c.steered, ["只说虚线"]);
  c.read("虚线".repeat(800));
  const [answer] = c.sent.filter((e) => e.type === "session.commentary.append");
  assert.equal(answer.delegation_id, "clarify");
  assert.ok(new TextEncoder().encode(answer.content).length <= 500);
  assert.ok(!answer.content.includes("�"));
});

test("a late delegation takes the matching phrase and the page at speech onset", (t) => {
  let page = 6, now = 100;
  t.mock.method(performance, "now", () => now);
  const c = session(t, { currentPage: () => page });
  c.input("Good morning", 10);
  now += 3000;
  page = 7;
  c.pageChanged();
  now += 500;
  page = 8;
  c.pageChanged();
  c.input("Next page", 6400);
  c.delegate("lookup", 3800);
  c.tick(500);
  assert.deepEqual(c.asked, [], "neither the stale greeting nor the future command can fill in the request");
  c.input("Explain this page", 3300);
  c.tick();
  assert.deepEqual(c.asked, [{ text: "Explain this page", page: 7 }]);
  assert.equal(c.commands.length, 0);
  c.delegate("next", 6800);
  c.tick();
  assert.equal(c.commands[0].name, "turn_pdf_pages");
});

test("a request settling as a chat reply finishes supersedes its playback", (t) => {
  const c = session(t);
  c.input("Explain figure two", 100);
  c.delegate("q", 300);
  c.tick();
  c.delegate("correction", 1100);
  c.read("The old answer");
  assert.deepEqual(c.sent, []);
  c.input("Actually figure three", 700);
  c.tick();
  assert.equal(c.asked[1].text, "Actually figure three");
  c.read("The new answer");
  assert.deepEqual(c.sent.map((e) => e.content), ["The new answer"]);
  assert.equal(c.sent[0].delegation_id, "correction");
});

test("stale, malformed and pre-mute captions cannot trigger work after unmute", (t) => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const c = session(t);
  c.input("Highlight this", 100);
  c.delegate("late", 4100);
  c.tick(2000);
  assert.match(c.sent[0].content, /repeat/);
  now = 5200;
  c.mute(true);
  now = 5600;
  c.mute(false);
  c.input("Next page", 5000);
  c.delegate("muted", 5100);
  c.event({ type: "session.input_transcript.delta", delta: "go back", start_ms: 6000, end_ms: 5999 });
  c.delegate("bad", 6300);
  c.tick(2000);
  assert.deepEqual([c.asked, c.commands], [[], []]);
  c.input("Zoom in", 6600);
  c.delegate("ok", 6900);
  c.tick();
  assert.equal(c.commands[0].name, "zoom_pdf");
});

test("only a delegation acts, waits for late words, and cannot reuse a previous command", async (t) => {
  const c = session(t);
  c.input("Highlight this", 50);
  c.output("next page", 100);
  c.tick(3000);
  assert.deepEqual(c.commands, []);
  c.delegate("mark", 300);
  c.input(" passage", 180);
  c.tick();
  await Promise.resolve();
  assert.deepEqual(c.commands, [{ name: "highlight_selection", arguments: "{}" }]);
  c.delegate("other", 400);
  c.tick(2000);
  assert.equal(c.commands.length, 1);
  assert.equal(c.asked.length, 0);
  c.delegate("page", 1000);
  c.tick(600);
  c.input("下一页", 700);
  c.tick();
  assert.equal(c.commands[1].name, "turn_pdf_pages");
  c.input("Ask in chat next page", 2000);
  c.delegate("explicit", 2400);
  c.tick();
  assert.equal(c.asked[0].text, "next page");
});

test("mute clears uncommitted input, close invalidates pending approvals and late answers", async (t) => {
  let signal, finish;
  const c = session(t, { invoke: (_, s) => {
    signal = s;
    return new Promise((resolve) => { finish = resolve; });
  } });
  c.input("next page", 20);
  c.delegate("first", 200);
  c.mute(true);
  c.input("go back", 250);
  c.delegate("second", 400);
  c.tick();
  assert.equal(signal, undefined);
  c.mute(false);
  c.input("highlight this", 500);
  c.delegate("third", 700);
  c.tick();
  assert.equal(signal.aborted, false);
  c.dispose();
  assert.equal(signal.aborted, true);
  finish({ highlighted: true });
  await Promise.resolve();
  c.input("keep talking", 900);
  c.delegate("fourth", 1100);
  c.read("late");
  c.tick(60000);
  assert.deepEqual([c.sent, c.asked, c.ended()], [[], [], 0]);
});

test("stopping speech does not cancel a delegated request, and an idle session ends", (t) => {
  let stopped = false;
  const c = session(t, { silence: () => { stopped = true; } });
  c.input("Explain the derivation", 150);
  c.delegate("q", 300);
  c.tick();
  c.interrupt();
  assert.ok(stopped);
  assert.equal(c.sent[0].type, "session.instructions.append");
  assert.equal(c.sent[0].delegation_id, null);
  assert.equal(c.state().working, true);
  c.read(null);
  assert.equal(c.sent.at(-1).delegation_id, "q");
  c.tick(60001);
  assert.equal(c.ended(), 1);
});
