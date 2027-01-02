import assert from "node:assert/strict";
import { test } from "node:test";
import { readerResult } from "../src/chat/liveContext.js";
import { parseVoiceCommand, readerCall } from "../src/chat/voiceCommands.js";
import { panelCall, recentNote, scrollTranscript } from "../src/chat/voicePanels.js";
import { runVoiceTool, voiceTools } from "../src/chat/voiceTools.js";

const scroll = (text, last) => readerCall(parseVoiceCommand(text), 3, { last });

test("Live panel commands are local, permission checked and cannot address another pane", async () => {
  const calls = [];
  const context = { live: true, links: [], permission: () => "allow", panels: {
    panel: (id, show) => calls.push([id, show]), settings: () => calls.push("settings"), search: () => calls.push("search"),
  } };
  const run = (text) => runVoiceTool(context, panelCall(text), new AbortController().signal);
  assert.equal(readerResult(await run("打开目录")), "Showing the outline panel.");
  assert.equal(readerResult(await run("关闭 AI 聊天")), "Hid the chat panel.");
  await run("Open settings");
  await run("打开全局搜索");
  assert.deepEqual(calls, [["outline", true], ["chat", false], "settings", "search"]);
  for (const text of ["关闭设置", "打开右边的笔记", "显示窗口编号", "打开文件并总结", "不要关闭聊天"]) {
    assert.equal(panelCall(text), null);
  }
  context.permission = () => "ask";
  context.confirm = (key, _signal, prompt) => {
    assert.equal(key, "show");
    assert.equal(prompt, "workspace_ui");
    return false;
  };
  assert.deepEqual(await run("打开评论"), { error: "denied" });
  context.permission = () => "off";
  assert.deepEqual(await run("隐藏笔记"), { error: "unavailable" });
  assert.equal(calls.length, 4);
});

test("spoken scrolling chooses a panel, direction and distance without interpreting compound questions", () => {
  for (const [text, panel, direction, screens] of [
    ["往下滑。继续", "pdf", "down", 1], ["继续，往下滑。", "pdf", "down", 1],
    ["这个AI Chat刚刚说了啥,往上一点", "chat", "up", 0.3],
    ["我想让 AI Chat 面板上滑", "chat", "up", 1],
    ["这个 AI Chat 刚才说了什么？往上滑一点。", "chat", "up", 0.3],
    ["把 AI Chat 面板向上滑一屏。", "chat", "up", 1], ["右边聊天记录往下滚动两屏", "chat", "down", 2],
    ["AI 聊天回到最新消息", "chat", "bottom"], ["聊天滚到顶部", "chat", "top"],
    ["论文往上翻一下", "pdf", "up", 1], ["scroll the AI chat panel up a little", "chat", "up", 0.3],
    ["Scroll up in chat", "chat", "up", 1], ["scroll the chat to the bottom", "chat", "bottom"],
  ]) {
    assert.deepEqual(scroll(text), { name: "scroll_" + panel, arguments: JSON.stringify({ direction, screens }) }, text);
  }
  const up = scroll("AI Chat 往上滑");
  assert.deepEqual(scroll("继续", up), up);
  assert.deepEqual(scroll("再往上一点", up), scroll("聊天往上一点"));
  assert.deepEqual(scroll("PDF往下滑", up), scroll("往下滑"));
  for (const text of ["不要往上滑", "这个AI Chat刚刚说了啥？", "往下滑，然后解释公式", "继续解释", "AI Chat 往上看到了什么",
    "你能不能别往上滑？", "可以帮我往下滚动两屏然后讲解吗？",
    "scroll the chat up and summarize it", "scroll up?", "scroll the PDF down in chat"]) {
    assert.equal(scroll(text, up), null, text);
  }
});

test("voice scrolling releases the transcript follow flag until the bottom and reports its boundary", () => {
  const box = { clientHeight: 400, scrollHeight: 2000, scrollTop: 1600, closest: () => null };
  const stick = { current: true };
  const move = (direction, screens) => scrollTranscript(box, stick, { direction, screens });
  assert.match(readerResult(move("up", 0.3)), /AI Chat transcript up/);
  assert.equal(box.scrollTop, 1480);
  assert.equal(stick.current, false);
  move("top");
  assert.equal(box.scrollTop, 0);
  assert.match(readerResult(move("up")), /already at the top/);
  move("down", 2);
  assert.equal(box.scrollTop, 800);
  assert.equal(stick.current, false);
  move("bottom");
  assert.equal(box.scrollTop, 1600);
  assert.equal(stick.current, true);
  box.closest = () => true;
  assert.deepEqual(move("up"), { error: "unavailable" });
});

test("open the note resolves one completed action locally, never a link, stale id or ambiguous request", async () => {
  const recent = (actions) => recentNote([{ role: "ai", text: "[open](/?block=fake)", actions }], "page");
  const saved = { page_id: "page", block_id: "private", tool: "highlight" };
  assert.equal(recent([saved]), "private");
  assert.equal(recent([saved, { ...saved, tool: "edit_block" }]), "private");
  assert.equal(recent([saved, { ...saved, block_id: "different" }]), null);
  assert.equal(recent([{ ...saved, tool: "create_block", block_ids: ["private", "two"] }]), null);
  for (const props of [{ page_id: "other" }, { error: true }, { declined: true }, { reverted: true }, { tool: "read_block" }]) {
    assert.equal(recent([{ ...saved, ...props }]), null);
  }
  assert.equal(recent([]), null);
  assert.equal(panelCall("打开刚才的笔记"), null);
  assert.equal(panelCall("打开名叫结果的笔记", "private"), null);
  const calls = [];
  const context = { live: true, links: [], permission: () => "allow", recentNote: "private",
    openNotes(id) { calls.push(id); return { panel: "notes", focused: !!id }; },
    showChat() { return { panel: "chat" }; }, scrollChat: () => ({ chatScroll: "up" }) };
  const run = (call) => runVoiceTool(context, call, new AbortController().signal);
  const note = panelCall("打开笔记给我看看", context.recentNote);
  assert.equal(note.name, "show_panel");
  assert.doesNotMatch(note.arguments, /private/);
  assert.equal(readerResult(await run(note)), "Showing the recent note.");
  assert.equal(readerResult(await run(panelCall("打开笔记面板", context.recentNote))), "Showing the notes panel.");
  assert.equal(readerResult(await run(panelCall("回到 AI Chat"))), "Showing the AI Chat panel.");
  assert.equal((await run(scroll("聊天往上滑"))).chatScroll, "up");
  assert.deepEqual(calls, ["private", null]);
  context.permission = () => "ask";
  context.confirm = () => { context.recentNote = "replacement"; return true; };
  assert.deepEqual(await run(note), { error: "unavailable" });
  context.permission = () => "off";
  assert.deepEqual(voiceTools(context), []);
  assert.deepEqual(await run(scroll("聊天往上滑")), { error: "unavailable" });
  assert.deepEqual(calls, ["private", null]);
});
