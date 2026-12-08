// A reply's plan (docs/dev/ai.md "The plan"): the steps the agent said it
// takes for a request and how far it got, drawn as a checklist under the
// reply's steps pill (chat/PlanList.jsx). Gamma AI keeps one with its
// update_plan tool, the {"plan"} lines of its stream (chat/ChatDock.jsx);
// a computer's agent with its own, on its message (computer/computerChat.js
// shownMessages). One shape: [{text, status}], status pending, in_progress
// or completed, the newest list the agent gave, whole. Pure: Node tests it
// (tests/plan.test.mjs).
import { t } from "../shared/i18n/i18n.js";

export const PLAN_STATUSES = ["pending", "in_progress", "completed"];
// The bounds the server keeps a plan within (gamma/ai_plan.py MAX_STEPS,
// MAX_TEXT), held again here: a message a script saved draws bounded too.
export const PLAN_STEPS = 20;
export const PLAN_TEXT = 200;

// A saved message's plan as the chat draws it (gamma/ai_plan.py plan_of's
// rule): at most PLAN_STEPS steps, each its first line within PLAN_TEXT
// characters, a step with no words left out, a status the chat does not
// know read as pending; null for none.
export function planOf(raw) {
  if (!Array.isArray(raw)) return null;
  const plan = [];
  for (const s of raw) {
    const text = typeof s?.text === "string" ? s.text.split(/\r\n|\r|\n/).map((l) => l.trim()).find(Boolean) : "";
    if (!text) continue;
    plan.push({ text: text.length <= PLAN_TEXT ? text : `${text.slice(0, PLAN_TEXT - 1)}…`,
      status: PLAN_STATUSES.includes(s.status) ? s.status : "pending" });
    if (plan.length === PLAN_STEPS) break;
  }
  return plan.length ? plan : null;
}

// How a step of the plan stands as drawn: done, the one under way while the
// turn still runs (`live`), else to do (a step left under way by a turn that
// stopped was not done).
export function stepState(step, live) {
  if (step.status === "completed") return "done";
  return live && step.status === "in_progress" ? "now" : "todo";
}

// Each state in words, for a screen reader beside the row's glyph.
export const STATE_WORDS = { done: () => t("Done:"), now: () => t("Under way:"), todo: () => t("To do:") };

// The line over the list, and the folded row once the turn ended: "Plan ·
// 2 of 4 done".
export function planHead(plan) {
  const done = plan.filter((s) => s.status === "completed").length;
  return t("Plan · {done} of {total} done", { done, total: plan.length });
}
