import assert from "node:assert/strict";
import { test } from "node:test";
import { PLAN_STEPS, PLAN_TEXT, planHead, planOf, stepState } from "../src/chat/plan.js";

test("a saved plan draws within the server's bounds, whatever was saved", () => {
  assert.equal(planOf("all of it"), null);
  assert.equal(planOf([]), null);
  assert.equal(planOf([{ text: "  " }, null, 3, { text: ["x"] }]), null);
  assert.deepEqual(planOf([
    { text: "  Read the paper ", status: "completed" },
    { text: "\n\nAnswer it\nthen more", status: "in_progress" },
    { text: "Check", status: "done" },
    { text: "Tidy", status: { odd: 1 } },
  ]), [
    { text: "Read the paper", status: "completed" },
    { text: "Answer it", status: "in_progress" },
    { text: "Check", status: "pending" },
    { text: "Tidy", status: "pending" },
  ]);
  const long = planOf([{ text: "x".repeat(PLAN_TEXT + 50), status: "pending" }])[0].text;
  assert.equal(long.length, PLAN_TEXT);
  assert.ok(long.endsWith("…"));
  assert.equal(planOf(Array.from({ length: 50 }, (_, i) => ({ text: `s${i}`, status: "pending" }))).length, PLAN_STEPS);
});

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
