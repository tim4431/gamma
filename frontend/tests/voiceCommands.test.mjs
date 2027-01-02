import assert from "node:assert/strict";
import { test } from "node:test";
import { askVoiceAgent, parseVoiceCommand, readerCall } from "../src/chat/voiceCommands.js";
import { voiceTools } from "../src/chat/voiceTools.js";

test("spoken document questions and changes use the agent without a prefix, including follow-ups", () => {
  const doc = { chat: true, document: true };
  for (const text of [
    "你为什么用中文回答我？然后你给我把这个图片最重要的图片圈起来。",
    "请在第五页标出最重要的结论", "放大后把图四框出来", "为什么？", "这两个公式是怎么得到的",
    "Read page three and explain the second plot", "Go to page four, then circle the biggest image",
    "Find related content", "找相关内容", "从这篇文章中查找相关的段落",
    "跳到第二页，把最重要的图框起来", "Find the results and point out the diagram",
    "Can you mark this part in yellow?", "Derive that independently.", "Résume ce passage.",
  ]) assert.equal(askVoiceAgent(text, doc), true, text);
  for (const text of [
    "打开第二个引用", "请帮我放大到 120%", "跳到附录", "谢谢", "Please highlight my selection",
    "Read the third page, then find the proof.", "Fit to page", "Go back", "Zoom in",
    "Could you take me to page two and read it?", "带我回到刚才的引用。",
  ]) assert.equal(askVoiceAgent(text, doc), false, text);
  assert.equal(askVoiceAgent("什么是递归？", { chat: true }), false);
  assert.equal(askVoiceAgent("What is this?", { chat: true, selected: "A" }), true);
  assert.equal(askVoiceAgent("What is this?", { chat: true, customPrompt: true }), true);
  assert.equal(askVoiceAgent("Save a note in my library", { chat: true }), true);
  assert.equal(askVoiceAgent("可以啊，你把这个刚刚这个删掉吧。", { chat: true }), true);
  assert.equal(askVoiceAgent("What about the one you just added?", { chat: true, agentHistory: true }), true);
  assert.equal(askVoiceAgent("Open the last citation", { chat: true, agentHistory: true }), false);
  assert.equal(askVoiceAgent("Go back and undo that", { chat: true, agentHistory: true }), true);
  assert.equal(askVoiceAgent("Circle figure 2", { chat: false, document: true }), false);
});

test("delegated reader commands cover the tool set and leave ambiguous requests to chat", () => {
  const context = { chat: true, document: true, pdf: true, selected: "text", links: [{}], openPage: true, back: true, permission: () => "allow" };
  const reached = new Set();
  for (const [text, name, args = {}] of [
    ["Read this page", "read_pdf_page", { page: 10 }], ["朗读第十二页", "read_pdf_page", { page: 12 }],
    ["Read the second page.", "read_pdf_page", { page: 2 }], ["Read the 12th page", "read_pdf_page", { page: 12 }],
    ["Read my selection", "read_selection"], ["朗读选中的文字", "read_selection"],
    ["Find “Beta”", "find_in_pdf", { query: "Beta" }], ["查找「光子」", "find_in_pdf", { query: "光子" }],
    ["Find the word induction.", "find_in_pdf", { query: "induction" }],
    ["Find the phrase sliding window", "find_in_pdf", { query: "sliding window" }],
    ["查找滑动窗口这个词。", "find_in_pdf", { query: "滑动窗口" }],
    ["下一页", "turn_pdf_pages", { delta: 1 }], ["Next match", "find_in_pdf", { direction: "next" }],
    ["Scroll down two screens", "scroll_pdf", { direction: "down", screens: 2 }],
    ["向上滚动", "scroll_pdf", { direction: "up", screens: 1 }],
    ["Please fit to width.", "zoom_pdf", { mode: "fit_width" }], ["适应页面", "zoom_pdf", { mode: "fit_page" }],
    ["List citations", "list_citations"], ["打开第二个引用", "open_citation", { index: 2 }],
    ["打开第 2 个引用。", "open_citation", { index: 2 }], ["朗读第 10 页", "read_pdf_page", { page: 10 }],
    ["Open the second citation", "open_citation", { index: 2 }], ["Open the 3rd source.", "open_citation", { index: 3 }],
    ["Open source three", "open_citation", { index: 3 }], ["返回", "go_back"],
    ["What page am I on?", "get_reader_state"], ["Go to page 5", "go_to_pdf_page", { page: 5 }],
    ["现在是第几页？", "get_reader_state"],
    ["Highlight this", "highlight_selection"],
  ]) {
    const command = parseVoiceCommand(text);
    assert.deepEqual(readerCall(command, 10), { name, arguments: JSON.stringify(args) }, text);
    assert.equal(askVoiceAgent(text, context), false, text);
    reached.add(name);
  }
  assert.deepEqual(reached, new Set(voiceTools(context).map((t) => t.name).filter((name) => name !== "ask_chat")));
  for (const text of ["Find related content", "Show me the derivation", "Read this page and explain",
    "你能不能不要往上滚动两页？", "你能不能告诉我怎么往上滚动两页？", "能不能往上滚动两页，再解释图 2？",
    "你能不能高亮这段话？", "你能不能往上滚动两页会看到什么？", "Could you scroll up two pages and explain it?",
    "Find the word induction and explain it", "Find the phrase proof and highlight it",
    "Read the tenth page and translate it", "Open the second citation and delete it",
    "打开第二个引用然后删掉它", "Find “x” and highlight it", "What happens if I zoom in?", "查找相关内容"]) {
    assert.equal(readerCall(parseVoiceCommand(text), 10), null, text);
  }
});

test("spoken page turns use a signed offset, including Chinese numerals", () => {
  for (const [text, delta] of [
    ["下滑两页。", 2], ["请往上翻 ３ 页", -3], ["下一页", 1], ["向前翻十二页", -12],
    ["翻页", 1], ["再翻一页。", 1], ["帮我翻下一页", 1], ["麻烦你再往前翻两页吧", -2],
    ["翻到下一页", 1], ["Go to the previous page.", -1],
    ["Next page.", 1], ["page up", -1], ["Please scroll down two pages!", 2], ["Go back 4 pages", -4],
  ]) assert.deepEqual(parseVoiceCommand(text), { type: "move", delta }, text);
});

test("spoken page destinations are one-based page numbers", () => {
  for (const [text, page] of [
    ["跳到第十页", 10], ["翻到二十三页", 23], ["第一百零三页", 103], ["到第 241 页", 241],
    ["帮我翻到第 5 页吧", 5],
    ["Go to page 1.", 1], ["Jump to page twelve", 12], ["Go to the tenth page.", 10],
  ]) assert.deepEqual(parseVoiceCommand(text), { type: "page", page }, text);
});

test("a complete command can highlight the selection or stop voice mode", () => {
  for (const text of ["Highlight 这段话。", "高亮选中的文字", "Highlight the selection.", "highlight this paragraph"]) {
    assert.deepEqual(parseVoiceCommand(text), { type: "highlight" }, text);
  }
  for (const text of ["停止", "结束语音对话", "Stop listening."]) {
    assert.deepEqual(parseVoiceCommand(text), { type: "stop" }, text);
  }
});

test("chat requests keep the question intact even when it sounds like a command", () => {
  for (const text of ["下滑两页？", "不要高亮这段话", "下一页说了什么？", "How can I highlight this?",
    "翻到第 5 页并解释这张图", "不要翻页", "再翻一页吗", "翻零页", "翻页？",
    "Highlight this and explain it.", "Stop?", "跳到第零页", "往上翻-1页", "Go to page 1.5"]) {
    assert.deepEqual(parseVoiceCommand(text), { type: "ask", text }, text);
  }
  assert.deepEqual(parseVoiceCommand("在 chat 里问能不能独立推导"), { type: "ask", text: "能不能独立推导" });
  assert.deepEqual(parseVoiceCommand("在聊天里问：下一页"), { type: "ask", text: "下一页" });
  assert.deepEqual(parseVoiceCommand("Ask in chat, Highlight this."), { type: "ask", text: "Highlight this." });
});
