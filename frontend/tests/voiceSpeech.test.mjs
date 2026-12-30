import assert from "node:assert/strict";
import { test } from "node:test";
import { replyUtterances, speakReply } from "../src/chat/voiceSpeech.js";

test("the reply can switch languages within a paragraph and keep the listener's accent", () => {
  assert.deepEqual(replyUtterances("先看 PDF 的第 3 页。The result is 3.14. 为什么？", "en-GB"), [
    { text: "先看 PDF 的第 3 页。", lang: "zh-CN" },
    { text: "The result is 3.14.", lang: "en-GB" },
    { text: "为什么？", lang: "zh-CN" },
  ]);
  assert.deepEqual(replyUtterances("**推導**\n\nStart with the base case.", "zh-TW"), [
    { text: "推導", lang: "zh-TW" },
    { text: "Start with the base case.", lang: "en-US" },
  ]);
});

test("choose a language from the audible prose, keeping link labels and skipping code and math", () => {
  const reply = "See [the proof](https://example.com/证明) in [[id|the paper]].\n"
    + "> ~~~js\n> const ignored = '不朗读';\n> ~~~~\n"
    + "$$\na + b\n\n= c\n$$\n这里的 $x$ 是常数。";
  assert.deepEqual(replyUtterances(reply, "zh-CN"), [
    { text: "See the proof in the paper.", lang: "en-US" },
    { text: "这里的 是常数。", lang: "zh-CN" },
  ]);
  assert.deepEqual(replyUtterances("$x^2$\n\n```js\nfoo()\n```", "en-US"), []);
});

test("numbers and ambiguous scripts retain the spoken language", () => {
  for (const [text, lang] of [["3.14159", "zh-CN"], ["Merci beaucoup.", "fr"], ["日本語の説明です。", "ja"], ["Откройте PDF", "ru"]]) {
    assert.deepEqual(replyUtterances(text, lang).map((s) => s.lang), [lang]);
  }
});

test("a long sentence stays in one language and splits without losing any characters", () => {
  const text = "这是一段很长的解释".repeat(35) + " PDF";
  const chunks = replyUtterances(text, "en-US");
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((chunk) => chunk.lang === "zh-CN" && chunk.text.length <= 160));
  assert.equal(chunks.map((chunk) => chunk.text).join(""), text);
});

test("interrupting one voice cannot start the next language on a late end event", async (t) => {
  const spoken = [];
  let cancelled = false;
  class Utterance {
    constructor(text) { this.text = text; }
  }
  globalThis.SpeechSynthesisUtterance = Utterance;
  globalThis.window = { SpeechSynthesisUtterance: Utterance, speechSynthesis: {
    speak(line) { spoken.push(line); },
    cancel() { cancelled = true; },
  } };
  t.after(() => { delete globalThis.window; delete globalThis.SpeechSynthesisUtterance; });
  const controller = new AbortController();
  const pending = speakReply("你好。Hello. 再见。", "en-US", controller.signal);
  assert.equal(spoken[0].lang, "zh-CN");
  spoken[0].onend();
  assert.equal(spoken[1].lang, "en-US");
  controller.abort();
  await pending;
  spoken[1].onend();
  assert.equal(cancelled, true);
  assert.equal(spoken.length, 2);
});
