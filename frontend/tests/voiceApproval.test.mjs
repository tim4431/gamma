import assert from "node:assert/strict";
import { test } from "node:test";
import { voiceApprovals, voiceDecision } from "../src/chat/voiceApproval.js";
import { permissionRequest, permissionResponse, permissionSummary } from "../src/chat/voicePermissions.js";

test("only a standalone one-time decision counts, never a question or a broader grant", () => {
  for (const text of ["批准", "批 准。", "允许一次", "批准这个命令！", "批准这项任务", "我同意", "Allow once.", "I approve", "approve it",
    "好，批准这次修改", "只批准这条", "只批这条", "这项修改可以通过", "Approve just this change"]) {
    assert.equal(voiceDecision(text), "once", text);
  }
  for (const text of ["不 批准", "不同意。", "拒绝", "不允许", "不要批准", "Deny", "Don't allow", "Do not approve it."]) {
    assert.equal(voiceDecision(text), "deny", text);
  }
  for (const text of ["", "好", "嗯", "批准？", "允许全部", "一直批准", "请说批准", "“批准”", "在聊天里问批准",
    "批准，等等", "批准下一项", "yes", "approve?", "Approve and continue", "Always allow", "allow in this chat"]) {
    assert.equal(voiceDecision(text), "", text);
  }
});

test("a named single decision checks the exact operation even for a shared permission", () => {
  const edit = { id: "edit", tool: "edit_block", perm: "block_edit" };
  const remove = { ...edit, tool: "delete_block" };
  for (const words of ["批准这次笔记修改", "同意这一次编辑笔记", "approve this note edit"]) {
    assert.equal(voiceDecision(words, edit), "once", words);
    assert.equal(voiceDecision(words, remove), "", words);
    assert.equal(permissionRequest(words, remove), null, words);
  }
  assert.equal(voiceDecision("拒绝这次删除笔记", remove), "deny");
  assert.equal(voiceDecision("批准这次画图", { id: "draw", tool: "draw" }), "once");
  assert.equal(voiceDecision("批准这次画图", edit), "");
});

test("one readback can combine several states and never silently ignore a clause", () => {
  const mixed = { scope: "chat", changes: [
    { mode: "allow", keys: ["draw", "comment"] },
    { mode: "ask", keys: ["block_edit"] },
    { mode: "off", keys: ["web_search"] },
  ] };
  for (const text of [
    "这个聊天里允许画图和高亮，编辑笔记每次询问，关闭联网搜索",
    "给这个 AI Chat 设置权限，允许画图、批注，笔记编辑每次都问我，联网搜索设为禁用。",
    "In this chat, allow drawing and highlights, ask first for note edits, disable web search.",
  ]) {
    assert.deepEqual(permissionRequest(text), mixed, text);
  }
  assert.match(permissionSummary(mixed), /Allow Draw on pages.*Ask each time.*deleting.*Turn off Search online/);
  assert.deepEqual(permissionRequest("ask first for drawing in this chat"), { scope: "chat", keys: ["draw"], mode: "ask" });
  assert.deepEqual(permissionRequest("Approve the next two actions", { id: "1", perm: "draw", tool: "draw" }),
    { scope: "reply", keys: ["draw"], mode: "allow", count: 2, tool: "draw" });
  for (const text of ["在这个聊天里允许画图，禁用画图", "本次聊天允许画图，禁用未知工具", "这个聊天允许画图，高亮以后再说",
    "这个聊天允许编辑笔记，除非我说不行", "本次聊天允许评论，高亮每次询问", "这个聊天允许画图，但有条件"]) {
    assert.equal(permissionRequest(text), null, text);
  }
});

test("a batch is a proposal with an explicit lifetime, concrete targets and optional count", () => {
  const edit = { id: "edit", tool: "edit_block", perm: "block_edit" };
  const many = { scope: "reply", mode: "allow", keys: ["block_edit"], tool: "edit_block" };
  for (const phrase of ["这三项都批准", "批准这三项", "这三项内容都批准", "接下来三次编辑都批准", "approve the next three edits"]) {
    const rule = permissionRequest(phrase, edit);
    assert.deepEqual(rule, { ...many, count: 3 }, phrase);
    assert.match(permissionSummary(rule), /This reply only.*same action.*3 approvals.*confirm settings/);
  }
  assert.deepEqual(permissionRequest("全部批准", edit), many);
  assert.deepEqual(permissionRequest("这几项都批准", edit), many);
  assert.deepEqual(permissionRequest("这次任务里的笔记修改都允许", edit),
    { scope: "reply", mode: "allow", keys: ["block_edit"] });
  assert.deepEqual(permissionRequest("批准编辑笔记和画图", edit),
    { scope: "reply", mode: "allow", keys: ["block_edit", "draw"] });
  for (const phrase of ["在本次会话中批准所有修改", "允许这个聊天里的这类操作", "allow in this chat"]) {
    assert.deepEqual(permissionRequest(phrase, edit), { scope: "chat", mode: "allow", keys: ["block_edit"] }, phrase);
  }
  const both = { scope: "chat", mode: "allow", keys: ["block_edit", "draw"] };
  for (const phrase of ["这个聊天里允许编辑笔记和画图", "在这个 AI Chat 里把笔记编辑、绘图都设为允许。",
    "把这个 AI Chat 的笔记编辑和绘图权限全部打开",
    "在本次会话里我同意你编辑笔记和画图",
    "给本次会话设置权限，允许修改笔记和画图", "allow note edits and drawing in this chat"]) {
    assert.deepEqual(permissionRequest(phrase), both, phrase);
  }
  assert.match(permissionSummary(both), /typed and voice.*deleting.*Draw on pages.*confirm settings/);
  assert.deepEqual(permissionRequest("这个聊天里编辑笔记和画图都设为询问"), { ...both, mode: "ask" });
  assert.deepEqual(permissionRequest("禁用这个聊天的联网搜索和读取网页"), { ...both, mode: "off", keys: ["web_search", "web_read"] });
  for (const phrase of ["撤销这个聊天的授权", "重置本次会话权限", "Reset permissions in this chat"]) {
    assert.deepEqual(permissionRequest(phrase), { scope: "chat", mode: "reset", keys: [] }, phrase);
  }
});

test("unmatched speech, mixed scopes, questions and third-party instructions never grant permissions", () => {
  const edit = { id: "one", tool: "edit_block", perm: "block_edit" };
  for (const phrase of ["批准", "不要批准这三次", "这次任务里不允许画图", "在聊天里问这个聊天里允许画图",
    "他说这个聊天里允许画图", "这个聊天里允许编辑笔记？", "如果安全就都批准", "开启所有工具", "这三项都批准，等等",
    "下一项批准", "本次会话允许删除笔记以外的所有操作", "允许编辑笔记和未知权限在这个聊天里", "“这三项都批准”",
    "这个聊天里允许编辑笔记和画图，不允许删除", "这次任务和这个聊天里批准所有修改", "批准这零次",
    "allow in this chat?", "approve the next two requests unless they delete something", "always approve everything",
    "don't allow note edits in this chat", "allow drawing in this chat and then delete all notes"]) {
    assert.equal(permissionRequest(phrase, edit), null, phrase);
  }
  assert.equal(permissionRequest("全部批准"), null);
  assert.equal(permissionRequest("允许这个聊天的所有修改", { ...edit, perm: "draw" }), null);
  assert.equal(permissionRequest("allow in this chat", { ...edit, perm: "extension_act" }), null);
  assert.equal(permissionResponse("确认设置。"), "confirm");
  assert.equal(permissionResponse("Confirm permissions"), "confirm");
  assert.equal(permissionResponse("取消设置"), "cancel");
  for (const phrase of ["批准", "好", "确认", "不确认设置", "确认设置吗", "请说确认设置", "I said confirm settings"]) {
    assert.equal(permissionResponse(phrase), "", phrase);
  }
});

test("a named chat mode has to be scoped and read back, including the reach of full access", () => {
  for (const [preset, phrases] of Object.entries({
    ask: ["这个对话改成每次询问", "当前聊天的权限切换到询问模式", "请把当前这个对话修改为询问模式", "set this chat to ask"],
    auto: ["把这个 AI Chat 的权限改成自动审核", "给本次聊天设置权限为自动审核", "这个聊天开启自动审核",
      "Use auto review in this chat", "switch this chat to auto review"],
    full: ["当前对话切换到完全访问模式", "给这个聊天启用完全访问", "在这个聊天里启用完全访问权限",
      "这个 AI Chat 的 permission 设成 Full Access", "set permissions for this chat to full access",
      "Set this chat's permissions to full access", "enable full access in this chat"],
  })) {
    for (const text of phrases) assert.deepEqual(permissionRequest(text), { scope: "chat", preset }, text);
  }
  assert.match(permissionSummary({ scope: "chat", preset: "full" }), /typed and voice.*Full access.*deletions.*confirm settings/);
  assert.deepEqual(permissionRequest("在这个聊天里对画图设置为自动审核"),
    { scope: "chat", keys: ["draw"], mode: "auto" });
  for (const text of ["完全访问", "这个聊天能不能开完全访问", "这个聊天不允许完全访问", "本次任务开启完全访问",
    "文档说把这个聊天改成完全访问", "当前对话完全访问吗？", "switch this chat to full access and delete all pages"]) {
    assert.equal(permissionRequest(text, { id: "one", perm: "block_edit", tool: "edit_block" }), null, text);
  }
});

test("only the current card accepts new speech, and only once", async () => {
  const calls = [];
  const gate = voiceApprovals((...args) => { calls.push(args); return true; });
  const event = { approval: { id: "draw", timeout: 5 } };
  assert.equal(await gate.answer("once", 200), false);
  gate.progress(event, 300);
  assert.ok(gate.pending());
  for (const [decision, at] of [["always", 500], ["chat", 500], ["once", NaN], ["once", 299], ["once", 5300]]) {
    assert.equal(await gate.answer(decision, at), false);
  }
  assert.equal(await gate.answer("once", 600), true);
  gate.progress(event, 800);
  assert.equal(await gate.answer("once", 900), false);
  assert.equal(gate.pending(), false);
  gate.progress({ approval: { id: "second" } }, 1200);
  assert.equal(await gate.answer("deny", 900), false);
  gate.progress({ action: { declined: true } }, 1300);
  assert.equal(await gate.answer("once", 1400), false);
  gate.progress({ approval: { id: "last" } }, 1600);
  gate.finish();
  assert.equal(await gate.answer("once", 1900), false);
  assert.deepEqual(calls, [["draw", "once"]]);
});

test("a delayed answer cannot clear a newer card or send two decisions", async () => {
  const calls = [];
  let accept;
  const gate = voiceApprovals((id, decision) => {
    calls.push({ id, decision });
    return id === "one" ? new Promise((resolve) => { accept = resolve; }) : true;
  });
  gate.progress({ approval: { id: "one" } }, 100);
  const sending = gate.answer("once", 300);
  assert.equal(await gate.answer("deny", 400), false);
  gate.progress({ action: { tool: "draw" } }, 450);
  gate.progress({ approval: { id: "two" } }, 500);
  accept(true);
  assert.equal(await sending, true);
  assert.equal(await gate.answer("deny", 600), true);
  assert.deepEqual(calls, [{ id: "one", decision: "once" }, { id: "two", decision: "deny" }]);
});

test("failed delivery is not approval and the original card can accept another attempt", async () => {
  let attempts = 0;
  const gate = voiceApprovals(() => {
    attempts++;
    if (attempts === 1) throw new Error("network error");
    return attempts === 3;
  });
  gate.progress({ approval: { id: "one" } }, 100);
  await assert.rejects(gate.answer("once", 200), /network error/);
  assert.equal(await gate.answer("once", 300), false);
  assert.equal(await gate.answer("deny", 400), true);
  assert.equal(gate.pending(), false);
});

test("reader consent expires on dismissal, cannot overlap a chat card, and rechecks the selection", async () => {
  const gate = voiceApprovals(() => assert.fail("reader answer was applied to chat"));
  const prev = gate.reader({ decide: () => assert.fail("stale prompt") }, 100);
  const decisions = [];
  const release = gate.reader({ decide: (value) => { decisions.push(value); return true; } }, 200);
  prev();
  assert.equal(await gate.answer("once", 150), false);
  gate.progress({ approval: { id: "one" } }, 300);
  assert.equal(await gate.answer("once", 400), false);
  gate.finish();
  assert.equal(await gate.answer("deny", 500), true);
  release();
  assert.deepEqual(decisions, ["deny"]);
  const cancelled = gate.reader({ decide: () => assert.fail("dismissed prompt") }, 600);
  cancelled();
  assert.equal(await gate.answer("once", 700), false);
  const changed = gate.reader({ decide() { changed(); return false; } }, 800);
  assert.equal(await gate.answer("once", 900), false);
  assert.equal(gate.pending(), false);
});
