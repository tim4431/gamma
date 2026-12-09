import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { planHead, planOf, stepState } from "../src/chat/plan.js";

// A plan, whatever was saved, drawn by the rule the server reads it by
// (gamma/ai_plan.py plan_of; the export writes what the chat draws).
const CASES = JSON.parse(readFileSync(new URL("../../tests/shared/plan.json", import.meta.url), "utf8"));
for (const { why, in: raw, out } of CASES) {
  test(`a saved plan: ${why}`, () => assert.deepEqual(planOf(raw), out));
}

test("a step stands done, under way while the turn runs, else to do", () => {
  assert.equal(stepState({ status: "completed" }, false), "done");
  assert.equal(stepState({ status: "in_progress" }, true), "now");
  // a turn that stopped did not do the step it was at
  assert.equal(stepState({ status: "in_progress" }, false), "todo");
  assert.equal(stepState({ status: "pending" }, true), "todo");
});

test("the plan's head counts the steps done", () => {
  assert.equal(planHead([{ status: "completed" }, { status: "in_progress" }, { status: "pending" }]),
    "Plan · 1 of 3 done");
});
