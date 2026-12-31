import assert from "node:assert/strict";
import { test } from "node:test";
import { voiceApprovals, voiceDecision } from "../src/chat/voiceApproval.js";

test("only a standalone one-time decision counts, never a question or a broader grant", () => {
  for (const text of ["批准", "批 准。", "允许一次", "批准这个命令！", "批准这项任务", "我同意", "Allow once.", "I approve", "approve it"]) {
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
