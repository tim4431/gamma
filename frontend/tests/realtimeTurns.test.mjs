import assert from "node:assert/strict";
import { test } from "node:test";
import { realtimeTurns } from "../src/chat/realtimeTurns.js";
import { spokenAnswer } from "../src/chat/spokenAnswer.js";

function call(needsChat = false, handlers = {}) {
  const sent = [], saved = [], asked = [], commands = [];
  let display;
  const turns = realtimeTurns({
    send: (e) => sent.push(e), show: (phase, caption) => { display = [phase, caption]; },
    save: (question, answer) => saved.push([question, answer]),
    needsChat: () => needsChat, ask: (question) => asked.push(question),
    pdf: (command) => commands.push(command), end: () => assert.fail("unexpected hangup"),
    fail: () => assert.fail("unexpected voice error"),
    ...handlers,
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

test("noise cannot steal a question waiting for transcription, including out-of-order completions", () => {
  for (const noiseFirst of [true, false]) {
    const c = call();
    c.start("question");
    c.start("rustle");
    if (noiseFirst) c.final("rustle", "");
    c.final("question", "Explain this");
    if (!noiseFirst) c.final("rustle", "…");
    assert.deepEqual(c.display(), ["thinking", "Explain this"]);
    c.created("answer");
    c.done("answer", "Here it is.");
    assert.deepEqual(c.saved, [["Explain this", "Here it is."]]);
    assert.deepEqual(c.sent.map((e) => e.type), ["response.create"]);
  }
  const c = call();
  c.start("old");
  c.say("new", "Actually, tell me about this.");
  c.final("old", "Next page");
  assert.deepEqual(c.commands, []);
});

test("VAD, partial captions, failed transcription and sound labels never stop an answer", () => {
  const c = call();
  c.say("question", "First question");
  c.created("reply");
  c.event("response.output_audio_transcript.delta", { response_id: "reply", delta: "Here is" });
  c.start("uncertain");
  c.event("conversation.item.input_audio_transcription.delta", { item_id: "uncertain", delta: "下一页" });
  assert.deepEqual(c.display(), ["speaking", "Here is"]);
  c.event("conversation.item.input_audio_transcription.failed", { item_id: "uncertain", transcript: "下一页" });
  for (const noise of ["", "。", "...", "（噪音）", "[background noise]", "嗯…"]) c.say("n" + noise, noise);
  assert.deepEqual(c.display(), ["speaking", "Here is"]);
  assert.deepEqual(c.commands, []);
  assert.deepEqual(c.sent.map((e) => e.type), ["response.create"]);
  c.done("reply", "Here is the answer.");
  c.start("next");
  c.event("output_audio_buffer.stopped", { response_id: "reply" });
  c.final("next", "下页");
  assert.deepEqual(c.saved, [["First question", "Here is the answer."]]);
  assert.deepEqual(c.commands, [{ type: "move", delta: 1 }]);
});

test("a real spoken interruption cancels generation and audio only once, even for a short word", () => {
  const c = call();
  c.say("q", "Explain this.");
  c.created("first");
  c.event("output_audio_buffer.started", { response_id: "first" });
  c.start("next");
  assert.equal(c.display()[0], "speaking");
  c.final("next", "不");
  c.final("next", "不");
  assert.deepEqual(c.sent.map((e) => e.type),
    ["response.create", "response.cancel", "output_audio_buffer.clear", "response.create"]);
  c.event("output_audio_buffer.cleared", { response_id: "first" });
  assert.deepEqual(c.display(), ["thinking", "不"]);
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

test("both automatic and tool-driven chat handoffs keep the page where speech started", async () => {
  for (const direct of [true, false]) {
    const questions = [];
    let page = 2;
    const c = call(direct, {
      currentPage: () => page,
      ask: (text, pn) => questions.push([text, pn]),
      tools: () => [{ type: "function", name: "ask_chat" }],
      invoke: async () => ({ handoff: true }),
    });
    c.start("q");
    page = 3;
    c.final("q", "Circle the important figure");
    if (!direct) {
      c.created("r");
      await c.event("response.done", { response: { id: "r", status: "completed", output: [
        { type: "function_call", name: "ask_chat", status: "completed", call_id: "c", arguments: "{}" },
      ] } });
    }
    assert.deepEqual(questions, [["Circle the important figure", 2]]);
  }
});

test("the audio model receives prose without citation targets, source quotes, diagrams, code or math", () => {
  const answer = "**图四** 是主要结果 [p. 2](/?page=doc&pdf_page=2&quote=secret%20passage)。\n"
    + "用 $x^2$ 表示。\\[y_{n+1}\\] ![image](/hidden.png) [详情](https://example.org/details)\n\n"
    + "```mermaid\nflowchart LR\nA --> B\n```\n\n`private()`";
  const prose = spokenAnswer(answer);
  assert.match(prose, /图四 是主要结果。/);
  assert.match(prose, /详情/);
  assert.doesNotMatch(prose, /secret|page=|p\. 2|example|hidden|private|mermaid|flowchart|\^2|y_|\*/);
  const c = call(true);
  c.say("a", "Show me a formula");
  c.read("$$x^2$$");
  assert.equal(c.sent[0].response.tool_choice, "none");
  assert.doesNotMatch(c.sent[0].response.instructions, /x\^2/);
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
