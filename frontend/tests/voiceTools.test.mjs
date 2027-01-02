import assert from "node:assert/strict";
import { test } from "node:test";
import { recentSources, runVoiceTool, voiceTools } from "../src/chat/voiceTools.js";
import { realtimeTurns } from "../src/chat/realtimeTurns.js";

function host(overrides = {}) {
  const commands = [];
  const context = {
    links: [], chat: true, permission: () => "allow",
    pdf(command) { commands.push(command); return { page: 1 }; },
    confirm: async () => false, ...overrides,
  };
  const names = () => voiceTools(context).map((schema) => schema.name);
  const run = (name, args = {}, signal = new AbortController().signal) =>
    runVoiceTool(context, { name, arguments: JSON.stringify(args) }, signal);
  return { context, names, run, commands };
}

test("tools are scoped to the live reader, rechecking permission and validating input before every action", async () => {
  const c = host();
  assert.ok(c.names().includes("read_pdf_page"));
  assert.ok(!c.names().includes("open_citation"));
  c.context.permission = (key) => key === "read" ? "off" : "allow";
  assert.ok(!c.names().includes("read_pdf_page"));
  assert.deepEqual(await c.run("read_pdf_page"), { error: "unavailable" });
  assert.deepEqual(await c.run("go_to_pdf_page", { page: 2, url: "other" }), { error: "invalid" });
  assert.deepEqual(await c.run("zoom_pdf", { mode: "percent", percent: -1 }), { error: "invalid" });
  assert.deepEqual(await c.run("scroll_pdf", { direction: "down", screens: "2" }), { error: "invalid" });
  assert.deepEqual(await c.run("highlight_selection"), { error: "denied" });
  assert.deepEqual(c.commands, []);
  c.context.confirm = async () => true;
  await c.run("highlight_selection");
  await c.run("turn_pdf_pages", { delta: -2 });
  await c.run("zoom_pdf", { mode: "fit_width" });
  await c.run("scroll_pdf", { direction: "up" });
  assert.deepEqual(c.commands.map((cmd) => cmd.type), ["highlight", "move", "zoom", "scroll"]);
  c.context.pdf = null;
  assert.deepEqual(c.names(), ["ask_chat"]);
});

test("a model-requested text highlight needs the comment permission and confirmation even with drawing enabled", async () => {
  const c = host({ permission: (key) => key === "comment" ? "off" : "allow" });
  assert.ok(!c.names().includes("highlight_selection"));
  assert.deepEqual(await c.run("highlight_selection"), { error: "unavailable" });
  c.context.permission = (key) => key === "draw" ? "off" : "allow";
  c.context.confirm = async (key) => key === "comment";
  await c.run("highlight_selection");
  assert.deepEqual(c.commands, [{ type: "highlight" }]);
});

test("find and jump requires both search and navigation permissions", async () => {
  const c = host();
  for (const restricted of ["search", "show"]) {
    c.context.permission = (key) => key === restricted ? "off" : "allow";
    assert.ok(!c.names().includes("find_in_pdf"));
    assert.deepEqual(await c.run("find_in_pdf", { query: "proof" }), { error: "unavailable" });
  }
  const prompts = [];
  c.context.permission = () => "ask";
  c.context.confirm = async (key) => { prompts.push(key); return key === "search"; };
  assert.deepEqual(await c.run("find_in_pdf", { query: "proof" }), { error: "denied" });
  assert.deepEqual(prompts, ["search", "show"]);
  assert.deepEqual(c.commands, []);
});

test("only real citation links in a finished answer can be opened, by ordinal", async () => {
  const links = recentSources([
    { role: "ai", text: "[page](/?page=doc) [one](/?page=doc&pdf_page=5) [two](/?page=src&line=4-7)" },
    { role: "user", text: "[fake](/?page=unknown&pdf_page=12)" },
    { role: "ai", text: "No more citations." },
  ]);
  const opened = [];
  const c = host({ links, openPage: (...args) => opened.push(args) });
  assert.deepEqual((await c.run("list_citations")).sources.map((s) => s.index), [1, 2]);
  assert.deepEqual(await c.run("open_citation", { index: 2, pageId: "other" }), { error: "invalid" });
  assert.deepEqual(await c.run("open_citation", { index: 3 }), { error: "notFound" });
  await c.run("open_citation", { index: 2 });
  assert.deepEqual(opened, [["src", links[1]]]);
});

test("a permission prompt cannot outlive its turn and selection text respects the reading budget", async () => {
  const controller = new AbortController();
  const c = host({ readLimit: 5, selected: "short passage", permission: () => "ask", confirm: async () => true });
  assert.deepEqual(await c.run("read_selection"), { text: "short", truncated: true });
  const request = c.run("go_to_pdf_page", { page: 4 }, controller.signal);
  controller.abort();
  await request;
  assert.deepEqual(c.commands, []);
});

test("consent stays with the same selected text and citation while the dialog is open", async () => {
  const c = host({ selected: "original", links: [{ pageId: "a" }], openPage: () => assert.fail("different source"),
    permission: () => "ask", confirm(key) {
      if (key === "read") c.context.selected = "replacement";
      else c.context.links[0].pageId = "b";
      return true;
    } });
  assert.deepEqual(await c.run("read_selection"), { error: "unavailable" });
  assert.deepEqual(await c.run("open_citation", { index: 1 }), { error: "unavailable" });
});

test("consent cannot override a permission restricted while a prompt was open", async () => {
  const c = host({ permission: (key) => key === "show" ? "ask" : "allow", confirm: async () => true });
  const invoke = (name, args, permission) => runVoiceTool(c.context, { name, arguments: JSON.stringify(args) },
    new AbortController().signal, () => ({ ...c.context, permission }));
  assert.deepEqual(await invoke("highlight_selection", {}, () => "off"), { error: "unavailable" });
  assert.deepEqual(await invoke("find_in_pdf", { query: "proof" }, () => "ask"), { error: "denied" });
  assert.deepEqual(c.commands, []);
});

test("a new utterance cancels async reader work and a chat handoff uses only the original words", async () => {
  const sent = [], asked = [];
  let finish, readerSignal;
  const c = host({ pdf: ({ signal }) => {
    readerSignal = signal;
    return new Promise((resolve) => { finish = resolve; });
  } });
  const turns = realtimeTurns({
    send: (e) => sent.push(e), show() {}, fail: () => assert.fail("unexpected error"),
    needsChat: () => false, ask: (text) => asked.push(text),
    tools: () => voiceTools(c.context), invoke: (call, signal) => runVoiceTool(c.context, call, signal),
  });
  const say = (item_id, transcript) => {
    turns.event({ type: "input_audio_buffer.speech_started", item_id });
    turns.event({ type: "conversation.item.input_audio_transcription.completed", item_id, transcript });
    turns.event({ type: "response.created", response: { id: item_id, metadata: sent.at(-1).response.metadata } });
  };
  const invoke = (id, name, args = {}) => turns.event({ type: "response.done", response: { id, status: "completed",
    output: [{ type: "function_call", call_id: id, status: "completed", name, arguments: JSON.stringify(args) }],
  } });
  say("1", "Find the definition");
  const first = invoke("1", "find_in_pdf", { query: "definition" });
  say("2", "Get me a cited answer");
  assert.equal(readerSignal.aborted, true);
  finish({ text: "stale" });
  await first;
  await invoke("2", "ask_chat");
  assert.deepEqual(asked, ["Get me a cited answer"]);
  assert.deepEqual(sent.filter((e) => e.item).map((e) => e.item.call_id), ["2"]);
  assert.deepEqual(await c.run("ask_chat", { prompt: "not spoken" }), { error: "invalid" });
  turns.read("A quoted result.");
  assert.equal(sent.at(-1).response.tool_choice, "none");
});
