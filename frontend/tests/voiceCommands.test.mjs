import assert from "node:assert/strict";
import { test } from "node:test";
import { parseVoiceCommand } from "../src/chat/voiceCommands.js";

test("spoken page turns use a signed offset, including Chinese numerals", () => {
  for (const [text, delta] of [
    ["下滑两页。", 2], ["请往上翻 ３ 页", -3], ["下一页", 1], ["向前翻十二页", -12],
    ["翻到下一页", 1], ["Go to the previous page.", -1],
    ["Next page.", 1], ["page up", -1], ["Please scroll down two pages!", 2], ["Go back 4 pages", -4],
  ]) assert.deepEqual(parseVoiceCommand(text), { type: "move", delta }, text);
});

test("spoken page destinations are one-based page numbers", () => {
  for (const [text, page] of [
    ["跳到第十页", 10], ["翻到二十三页", 23], ["第一百零三页", 103], ["到第 241 页", 241],
    ["Go to page 1.", 1], ["Jump to page twelve", 12],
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
    "Highlight this and explain it.", "Stop?", "跳到第零页", "往上翻-1页", "Go to page 1.5"]) {
    assert.deepEqual(parseVoiceCommand(text), { type: "ask", text }, text);
  }
  assert.deepEqual(parseVoiceCommand("在 chat 里问能不能独立推导"), { type: "ask", text: "能不能独立推导" });
  assert.deepEqual(parseVoiceCommand("在聊天里问：下一页"), { type: "ask", text: "下一页" });
  assert.deepEqual(parseVoiceCommand("Ask in chat, Highlight this."), { type: "ask", text: "Highlight this." });
});
