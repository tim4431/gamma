import assert from "node:assert/strict";
import { test } from "node:test";
import { liveVoice } from "../src/chat/liveVoice.js";
import { liveAnswer, readerResult } from "../src/chat/liveContext.js";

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

test("a long Chinese answer keeps the evidence and both error rates with one spoken result", (t) => {
  const c = session(t);
  c.input("在这篇文章里找相关内容", 0);
  c.delegate("find", 300);
  c.tick();
  const answer = "刚才是我理解错了搜索范围，不是 PDF 打不开。我把“找相关内容”理解成了“在文献库里找其他论文”。"
    + "搜索其实找到了这篇文章里的段落，但我把它们当成了不需要重复的结果，没有按你的意思在同一篇文章里继续找。"
    + "如果你说的是现在第 10 页里滑动窗口法为什么不如全局贝叶斯法准确，补充材料给出了原因："
    + "窗口移动时，暂时离开窗口的原子会被边缘化，这会丢掉部分原子状态之间的相关性。"
    + "因此在二维模拟里，滑动窗口法的平均错误率是 **1.4%**，略高于全局法的 **1.18%**；换来的好处是计算量随原子数线性增长。";
  c.read(answer + "[原因](/?page=private&pdf_page=10&quote=secret%20passage)");
  assert.equal(c.sent.filter((e) => e.type === "session.commentary.append").length, 1);
  assert.ok(c.sent.slice(0, -1).every((e) => e.type === "session.thinking.append"));
  assert.ok(c.sent.every((e) => e.delegation_id === "find" && Buffer.byteLength(e.content) <= 500));
  assert.equal(c.sent.map((e) => e.content).join(""), answer.replaceAll("**", ""));
  assert.match(c.sent.at(-1).content, /1\.4%.*1\.18%/);
  assert.equal(c.sent.at(-1).type, "session.commentary.append");
  for (const text of ["🪐".repeat(1200), "x".repeat(10000), "A sentence. ".repeat(1000)]) {
    const parts = liveAnswer(text);
    assert.ok(parts.length <= 4 && parts.every((s) => s && Buffer.byteLength(s) <= 500 && !s.includes("�")));
    assert.ok(parts.at(-1).endsWith("…"));
  }
});

test("Live receives names once and scoped progress, never raw arguments, links or tool logs", (t) => {
  let names = ["find_in_pdf", "ask_chat"];
  const c = session(t, { tools: () => names.map((name) => ({ name, description: "unsafe" })) });
  assert.match(c.sent[0].content, /find_in_pdf, ask_chat/);
  assert.equal(c.sent[0].delegation_id, null);
  c.input("Explain this proof", 100);
  c.delegate("one", 400);
  c.tick();
  assert.equal(c.sent.length, 1);
  c.progress({ model: { voice_tools: { search_library: "search", read_page: "read", hidden: "unsafe" } } });
  c.progress({ step: { tool: "search_library", args: { scope: "document", query: "unsafe" } } });
  c.progress({ step: { tool: "search_library", args: { scope: "document" } } });
  c.progress({ action: { tool: "search_library", search_scope: "document", hits: 2, result: "unsafe", indexing: true } });
  assert.equal(c.sent.length, 4);
  assert.match(c.sent[1].content, /read, search/);
  assert.match(c.sent[2].content, /searching this document/);
  assert.match(c.sent[3].content, /Matches: 2.*incomplete/);
  names = ["ask_chat"];
  c.input("What about page ten?", 600);
  c.delegate("two", 800);
  c.tick();
  assert.equal(c.sent.filter((e) => e.delegation_id == null).length, 2);
  c.progress({ step: { tool: "read_page", args: { pdf_page: "10", page_id: "unsafe" } } });
  assert.match(c.sent.at(-1).content, /checking PDF page 10/);
  c.progress({ approval: { tool: "read_page", preview: "unsafe" } });
  assert.match(c.sent.at(-1).content, /read_page/);
  assert.match(c.sent.at(-1).content, /approval/);
  c.progress({ action: { tool: "unsafe", error: true, declined: true, summary: "unsafe" } });
  assert.match(c.sent.at(-1).content, /declined/);
  assert.equal(c.sent.at(-1).delegation_id, "two");
  for (let i = 1; i <= 50; i++) c.progress({ action: { tool: "read_page", pdf_pages: [i, i] } });
  assert.ok(c.sent.length < 15 && c.sent.every((e) => e.type === "session.thinking.append"));
  c.progress({ approval: { tool: "draw" } });
  assert.match(c.sent.at(-1).content, /approval/);
  c.progress({ action: { approval: "once", change_id: "unsafe" } });
  assert.match(c.sent.at(-1).content, /recorded a change/);
  assert.doesNotMatch(JSON.stringify(c.sent), /unsafe/);
  c.read("Found it.");
  c.progress({ action: { error: true } });
  assert.equal(c.sent.at(-1).content, "Found it.");
  const summary = readerResult({ sources: [{ index: 1, page: 10, to: "unsafe" }] });
  assert.match(summary, /#1 p.10/);
  assert.match(readerResult({ page: 1, flow: "across" }), /flow=across/);
  assert.doesNotMatch(summary + readerResult({ page: 1, flow: "unsafe", snippet: "unsafe", id: "unsafe" }), /unsafe/);
  assert.doesNotMatch(readerResult({ text: "Proof [source](/?page=unsafe&pdf_page=2)" }), /unsafe/);
  assert.doesNotMatch(readerResult({ error: "unsafe" }), /unsafe/);
});

test("only a relevant recent exchange is quoted separately from a delegated question", (t) => {
  const asks = [];
  const c = session(t, { ask: (...args) => asks.push(args) });
  c.input("Is this a Bayesian method?", 100);
  c.output("It is a sliding window.", 500);
  c.input("Why is that?", 3200);
  c.output("One moment", 3300);
  c.delegate("follow", 3500);
  c.tick();
  assert.deepEqual(asks[0], ["Why is that?", 3, "User: Is this a Bayesian method?\nVoice: It is a sliding window."]);
  c.read("Answer");
  c.input("Private discussion", 5000);
  c.output("Private reply", 5600);
  c.input("Summarize chapter two.", 8500);
  c.delegate("new", 8900);
  c.tick();
  assert.equal(asks[1][2], "");
  c.read("Answer");
  c.input("Older speech", 9300);
  c.output("Another reply", 9700);
  c.mute(true);
  c.mute(false);
  c.input("Why?", 12500);
  c.delegate("fresh", 12700);
  c.tick();
  assert.equal(asks[2][2], "");
});

test("Live reports reader and chat failures locally even when audio progress is suppressed", async (t) => {
  const rows = [];
  const c = session(t, { activity: (row) => rows.push(row), invoke: () => ({ error: "notFound" }) });
  c.input("Hello", 10);
  c.output("Hello!", 400);
  assert.deepEqual(rows, [], "conversation without delegation never reports an app action");
  c.input("Find the word private", 2400);
  c.delegate("find", 2600);
  c.tick();
  assert.equal(c.state().reader, "find_in_pdf");
  await Promise.resolve();
  assert.equal(c.state().reader, undefined);
  assert.deepEqual(rows, [{ source: "reader", tool: "find_in_pdf", error: "notFound" }]);
  c.input("在聊天里问，下一页", 3100);
  c.delegate("chat", 3400);
  c.tick();
  assert.equal(c.asked[0].text, "下一页");
  c.progress({ model: { voice_tools: { read_page: "read" } } });
  for (let i = 1; i < 7; i++) c.progress({ step: { tool: "read_page", args: { pdf_page: i } } });
  const count = c.sent.length;
  const action = { tool: "read_page", error: true, summary: "private cause", result: "private log" };
  c.progress({ action });
  c.progress({ action }, true);
  assert.deepEqual(rows.slice(1), [{ source: "chat", action }, { source: "chat", action }]);
  assert.equal(c.sent.length, count);
  c.read(null, "private response");
  assert.equal(rows.at(-1).problem, "private response");
  assert.doesNotMatch(JSON.stringify(c.sent), /private/);
  c.dispose();
  c.progress({ action });
  assert.equal(rows.length, 4);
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
  assert.deepEqual(c.sent.map((e) => [e.type, e.content]), [["session.thinking.append", ""]]);
  c.input("Actually figure three", 700);
  c.tick();
  assert.equal(c.asked[1].text, "Actually figure three");
  c.read("The new answer");
  assert.deepEqual(c.sent.filter((e) => e.type === "session.commentary.append").map((e) => e.content), ["The new answer"]);
  assert.equal(c.sent.at(-1).delegation_id, "correction");
});

test("stale, malformed and pre-mute captions cannot trigger work after unmute", (t) => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const c = session(t);
  c.input("Highlight this", 100);
  c.delegate("late", 4100);
  c.tick(2500);
  assert.match(c.sent.at(-1).content, /repeat/);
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

test("only a delegation acts automatically, waits for late words, and cannot reuse a previous command", async (t) => {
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

test("a source question survives late captions and a second delegation without new caller speech", (t) => {
  const rows = [];
  const c = session(t, { activity: (event) => rows.push(event) });
  c.input("嗯", 600);
  c.input("。", 800);
  c.delegate("reference", 4400);
  c.tick(650);
  assert.deepEqual(rows, []);
  c.input("SDB beam 的出处在哪儿", 4200);
  c.tick();
  assert.deepEqual(c.asked, [{ text: "SDB beam 的出处在哪儿", page: 3 }]);
  c.progress({ model: { voice_tools: { search_library: "search" } } });
  c.progress({ action: { tool: "search_library", hits: 3 } });
  c.read("第二页给出了定义。");
  c.output("我再查一下参考文献。", 6500);
  c.delegate("another-id", 7600);
  c.tick(2500);
  assert.deepEqual(rows.at(-1), { source: "live", ignored: true });
  assert.equal(c.asked.length, 1);
  assert.deepEqual(c.sent.filter((e) => e.type === "session.commentary.append").map((e) => e.content),
    ["第二页给出了定义。"]);
  assert.equal(c.sent.at(-1).content, "");
  assert.equal(c.sent.at(-1).delegation_id, "another-id");
});

test("noise and punctuation next to the handoff don't consume the request before the words arrive", (t) => {
  const rows = [];
  const c = session(t, { activity: (event) => rows.push(event) });
  c.input("。", 4200);
  c.delegate("q", 4400);
  c.tick(600);
  c.input("SDB 在哪里定义", 3900);
  c.tick();
  assert.deepEqual(c.asked, [{ text: "SDB 在哪里定义。", page: 3 }]);
  c.read("正文第2页。");
  c.input("[inaudible]", 5100);
  c.input("嗯", 5400);
  c.delegate("noise", 5700);
  c.tick(2500);
  assert.equal(rows.at(-1).reason, "noise");
  c.delegate("missing", 17500);
  c.tick(2500);
  assert.equal(rows.at(-1).reason, "missing");
  c.input("Highlight this", 18000);
  c.delegate("late", 22000);
  c.tick(2500);
  assert.equal(rows.at(-1).reason, "stale");
  assert.equal(c.asked.length, 1);
  assert.deepEqual(c.commands, []);
});

test("a citation follow-up retains the consumed question and its trailing phrase without replaying either", (t) => {
  const calls = [];
  const c = session(t, { ask: (...args) => calls.push(args) });
  c.input("这篇论文里的SDB具体是在哪里定义的", 4200);
  c.delegate("define", 4400);
  c.tick();
  c.input(" 请查一下正文", 5600);
  c.read("第二页。");
  c.output("正文第2页把SDB定义为 state detection beam。", 7900);
  c.input("它引用的是哪篇论文", 12600);
  c.input(" 请查一下参考文献", 14000);
  c.delegate("cite", 14200);
  c.tick();
  assert.deepEqual(calls[1], ["它引用的是哪篇论文 请查一下参考文献", 3,
    "User: 这篇论文里的SDB具体是在哪里定义的 请查一下正文\nVoice: 正文第2页把SDB定义为 state detection beam。"]);
  c.read("没有单独引文。");
  c.input("请用 AI Chat 帮我查一下文中贝叶斯推断的出处", 18200);
  c.delegate("independent", 18500);
  c.tick();
  assert.equal(calls[2][2], "");
  c.read("见 [22]。");
  c.input("出处在哪儿", 51000);
  c.delegate("old", 51200);
  c.tick();
  assert.equal(calls[3][2], "");
});

test("a spelling correction can use a preceding question even when Live said nothing", (t) => {
  const asks = [];
  const c = session(t, { ask: (...args) => asks.push(args) });
  c.input("STB 的出处是哪里？", 100);
  c.delegate("one", 300);
  c.tick();
  c.read(null);
  c.input("我说的是 S D B，state detection beam", 3100);
  c.delegate("two", 3300);
  c.tick();
  assert.equal(asks[1][2], "User: STB 的出处是哪里？");
});

test("a visible unsent caption goes to chat only on click, never to the reader or a second handoff", (t) => {
  const rows = [];
  const c = session(t, { activity: (row) => rows.push(row) });
  c.input("下一页", 900);
  c.output("我再查一下正文和参考文献里的具体出处。", 1400);
  c.tick(2500);
  const offer = c.state().offer;
  assert.equal(offer, "下一页");
  assert.deepEqual(c.asked, []);
  c.sendToChat("edited");
  assert.deepEqual(c.asked, []);
  c.sendToChat(offer);
  c.sendToChat(offer);
  assert.deepEqual(c.asked, [{ text: "下一页", page: 3 }]);
  c.progress({ model: { voice_tools: {} } });
  c.read("OK");
  assert.ok(rows.at(-1).noTools);
  assert.equal(c.sent.at(-1).delegation_id, null);
  c.delegate("late", 1400);
  c.tick(2500);
  assert.deepEqual(c.commands, []);
  assert.equal(c.asked.length, 1);
});

test("a changed, delegated, muted or expired caption can't be submitted from a stale offer", (t) => {
  const c = session(t);
  c.input("Which paper?", 100);
  c.tick(2500);
  const offer = c.state().offer;
  c.input(" For this term.", 400);
  c.sendToChat(offer);
  c.tick(2500);
  const next = c.state().offer;
  c.delegate("normal", 600);
  c.sendToChat(next);
  assert.deepEqual(c.asked, []);
  c.tick();
  assert.equal(c.asked[0].text, "Which paper? For this term.");
  c.read("Answer");
  c.input("First", 3000);
  c.tick(2500);
  c.mute(true);
  c.mute(false);
  c.sendToChat("First");
  c.input("Second", 8000);
  c.tick(2500);
  c.tick(15001);
  c.sendToChat("Second");
  assert.equal(c.asked.length, 1);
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
