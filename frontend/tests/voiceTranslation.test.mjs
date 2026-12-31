import assert from "node:assert/strict";
import { test } from "node:test";
import { translationCall } from "../src/chat/voiceTranslation.js";
import { runVoiceTool, voiceTools } from "../src/chat/voiceTools.js";
import { voiceTranslate } from "../src/pdf/voiceReader.js";

function reader(options = {}) {
  const requests = [], approvals = [], state = {};
  const log = (...args) => requests.push(args);
  const controls = {
    halt: () => log("halt"), setShown: (value) => log("setShown", value),
    translatePage: (page) => log("translatePage", page), translateDoc: () => log("translateDoc"),
  };
  const context = {
    live: true, links: [], permission: () => "allow",
    confirm: async (key, _signal, prompt) => { approvals.push([key, prompt]); return true; },
    pdf(command) {
      assert.equal(command.type, "translate");
      assert.equal(command.signal.aborted, false);
      return voiceTranslate(command.mode, command.page, state, controls);
    },
    ...options,
  };
  const offered = () => voiceTools(context).some((t) => t.name === "translate_pdf");
  const say = (text) => runVoiceTool(context, translationCall(text, 2), new AbortController().signal);
  return { requests, approvals, state, context, offered, say };
}

test("Live recognizes explicit translation controls only and keeps whole-document requests distinct", () => {
  for (const [text, mode] of [
    ["启用翻译", "page"], ["请 帮我 开启翻译。", "page"], ["翻译这一页", "page"],
    ["Turn on PDF translation.", "page"], ["Please translate this page", "page"],
    ["翻译全文", "document"], ["Translate the entire paper", "document"],
    ["切回原文", "hide"], ["Show original", "hide"], ["停止翻译", "stop"],
    ["Stop translating", "stop"], ["关闭翻译", "off"], ["Turn off translation", "off"],
  ]) {
    const call = translationCall(text, 2);
    assert.equal(call.name, "translate_pdf");
    assert.deepEqual(JSON.parse(call.arguments), mode === "page" ? { mode, page: 2 } : { mode });
  }
  for (const text of ["如何启用翻译？", "不要翻译全文", "翻译这句", "在聊天里问，启用翻译",
    "translate this page into French", "I said turn off translation", "Show the original and annotate it"]) {
    assert.equal(translationCall(text, 2), null);
  }
});

test("translation is restricted to Live with an open PDF and the reader's read and show permissions", async () => {
  for (const options of [
    { live: false }, { pdf: null },
    ...["read", "show"].map((key) => ({ permission: (k) => k === key ? "off" : "allow" })),
  ]) {
    const c = reader(options);
    assert.equal(c.offered(), false);
    assert.deepEqual(await c.say("启用翻译"), { error: "unavailable" });
    assert.deepEqual(c.requests, []);
  }
  const c = reader();
  assert.equal(c.offered(), true);
  const signal = new AbortController().signal;
  for (const args of [{ mode: "unknown" }, { mode: "page", page: -1 }, { mode: "document", page: 7 }]) {
    assert.deepEqual(await runVoiceTool(c.context, { name: "translate_pdf", arguments: JSON.stringify(args) }, signal),
      { error: "invalid" });
  }
  assert.deepEqual(c.requests, []);
});

test("translation uses the captured page and never toggles off or restarts work on a repeated request", async () => {
  const c = reader();
  assert.deepEqual(await c.say("启用翻译"), { translation: "started_page", page: 2 });
  c.state.running = true;
  assert.deepEqual(await c.say("启用翻译"), { translation: "running" });
  assert.deepEqual(await c.say("显示原文"), { translation: "hidden" });
  assert.deepEqual(await c.say("关闭翻译"), { translation: "off" });
  Object.assign(c.state, { running: false, current: true, pages: 1 });
  assert.deepEqual(await c.say("显示译文"), { translation: "shown" });
  assert.deepEqual(await c.say("停止翻译"), { translation: "idle" });
  assert.deepEqual(c.requests, [
    ["translatePage", 2], ["setShown", true], ["setShown", false], ["halt"], ["setShown", false], ["setShown", true],
  ]);
  assert.deepEqual(c.approvals, []);
  assert.deepEqual(voiceTranslate("page", 2, {}, { translatePage() {} }), { error: "unavailable" });
});

test("an entire PDF always needs one confirmation, including when both permissions already allow reading", async () => {
  for (const permission of ["ask", "allow"]) {
    const c = reader({ permission: () => permission });
    assert.deepEqual(await c.say("翻译整篇论文"), { translation: "started_document" });
    assert.deepEqual(c.approvals, [["read", "translate_pdf_document"]]);
    assert.deepEqual(c.requests, [["translateDoc"]]);
  }
  const c = reader({ permission: () => "ask" });
  await c.say("翻译本页");
  assert.deepEqual(c.approvals, [["read", "translate_pdf"]]);
});

test("a rejected or obsolete translation confirmation never starts a request", async () => {
  const c = reader({ confirm: async () => false });
  assert.deepEqual(await c.say("翻译全文"), { error: "denied" });
  c.context.confirm = async () => { c.context.permission = () => "off"; return true; };
  assert.deepEqual(await c.say("翻译全文"), { error: "unavailable" });
  assert.deepEqual(c.requests, []);
});
