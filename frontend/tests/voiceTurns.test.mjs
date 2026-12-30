import assert from "node:assert/strict";
import { test } from "node:test";
import { voiceTurns } from "../src/chat/voiceTurns.js";

function call(needsChat = false) {
  const sent = [], saved = [], asked = [], commands = [];
  let display;
  const turns = voiceTurns({
    send: (e) => sent.push(e), show: (phase, caption) => { display = [phase, caption]; },
    save: (question, answer) => saved.push([question, answer]),
    needsChat: () => needsChat, ask: (question) => asked.push(question),
    pdf: (command) => commands.push(command), end: () => assert.fail("unexpected hangup"),
    fail: () => assert.fail("unexpected voice error"),
  });
  const event = (type, data) => turns.event({ type, ...data });
  const start = (item_id) => event("input_audio_buffer.speech_started", { item_id });
  const final = (item_id, transcript) => event("conversation.item.input_audio_transcription.completed", { item_id, transcript });
  const say = (id, text) => { start(id); final(id, text); };
  const created = (id, request = sent.at(-1)) => event("response.created", { response: { id, metadata: request.response.metadata } });
  const done = (id, transcript) => event("response.done", {
    response: { id, status: "completed", output: [{ content: [{ transcript }] }] },
  });
  event("session.created");
  return { ...turns, sent, saved, asked, commands, display: () => display, event, start, final, say, created, done };
}

test("muting drops the unfinished phrase, and only the current final caption operates the PDF once", () => {
  const c = call();
  c.start("first");
  c.event("conversation.item.input_audio_transcription.delta", { item_id: "first", delta: "下一页" });
  assert.deepEqual(c.display(), ["listening", "下一页"]);
  c.mute(true);
  c.say("muted", "Stop listening");
  c.mute(false);
  c.start("second");
  c.final("first", "highlight this");
  c.final("second", "下滑两页");
  c.final("second", "下滑两页");
  assert.deepEqual(c.commands, [{ type: "move", delta: 2 }]);
  assert.deepEqual(c.sent, [{ type: "input_audio_buffer.clear" }]);
});

test("an interrupted reply arriving late cannot claim the new question or replace its caption", () => {
  const c = call();
  c.say("a", "First question");
  const first = c.sent.at(-1);
  c.say("b", "Actually, explain recursion");
  c.created("old", first);
  c.created("new");
  c.event("response.output_audio_transcript.delta", { response_id: "new", delta: "A function" });
  c.event("response.output_audio_transcript.delta", { response_id: "old", delta: "Unrelated" });
  c.done("old", "Too late");
  assert.deepEqual(c.display(), ["speaking", "A function"]);
  c.event("output_audio_buffer.stopped", { response_id: "new" });
  c.done("new", "A function calls itself.");
  assert.deepEqual(c.saved, [["Actually, explain recursion", "A function calls itself."]]);
  assert.deepEqual(c.display(), ["listening", ""]);
});

test("stopping playback after generation saves one answer and does not cancel a finished response", () => {
  const c = call();
  c.say("a", "What is two plus two?");
  c.created("r");
  c.event("output_audio_buffer.started", { response_id: "r" });
  c.done("r", "Four.");
  c.done("r", "Duplicate");
  assert.equal(c.display()[0], "speaking");
  c.interrupt();
  c.event("output_audio_buffer.stopped", { response_id: "r" });
  assert.deepEqual(c.sent.map((e) => e.type), ["response.create", "output_audio_buffer.clear"]);
  assert.deepEqual(c.saved, [["What is two plus two?", "Four."]]);
  assert.deepEqual(c.display(), ["listening", ""]);
});

test("explicit and attached chat questions use the chat answer for playback without saving it again", () => {
  for (const [text, attached] of [["在聊天里问：下一页", false], ["What is selected?", true]]) {
    const c = call(attached);
    c.say("a", text);
    c.say("pending", "Highlight this");
    assert.deepEqual(c.asked, [attached ? text : "下一页"]);
    assert.deepEqual(c.commands, []);
    assert.deepEqual(c.sent, []);
    c.read("Proof by induction.");
    assert.match(c.sent[0].response.instructions, /Proof by induction/);
    c.created("r");
    c.done("r", "Proof by induction.");
    c.event("output_audio_buffer.stopped", { response_id: "r" });
    assert.deepEqual(c.saved, []);
    assert.deepEqual(c.display(), ["listening", ""]);
  }
});
