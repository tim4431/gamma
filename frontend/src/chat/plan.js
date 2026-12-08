// A reply's plan (docs/dev/ai.md "The plan"): the steps the agent said it
// takes for a request and how far it got, drawn as a checklist under the
// reply's steps pill (chat/PlanList.jsx). Gamma AI keeps one with its
// update_plan tool, the {"plan"} lines of its stream (chat/ChatDock.jsx);
// a computer's agent with its own, on its message (computer/computerChat.js
// shownMessages). One shape: [{text, status}], status pending, in_progress
// or completed, the newest list the agent gave, whole. Pure: Node tests it
// (tests/plan.test.mjs).
import { t } from "../shared/i18n/i18n.js";

const PLAN_STATUSES = ["pending", "in_progress", "completed"];
// The bounds the server keeps a plan within (gamma/ai_plan.py MAX_STEPS,
// MAX_TEXT), held again here: a message a script saved draws bounded too.
const PLAN_STEPS = 20;
const PLAN_TEXT = 200;

// Codex's spelling of a status Gamma keeps another way (ai_plan._SPELLED).
const SPELLED = new Map([["inProgress", "in_progress"]]);
// Where Python's str.splitlines breaks a line and what its str.strip()
// takes, as the server reads a step's words (gamma/local_agents/events.py
// one_line).
// biome-ignore lint/suspicious/noControlCharactersInRegex: the separators Python's str.splitlines breaks at
const LINE_BREAK = /\r\n|[\n\v\f\r\x1c-\x1e\x85\u2028\u2029]/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: the characters Python's str.strip() takes
const EDGE_SPACE = /^[\t-\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\t-\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/g;

// A saved message's plan as the chat draws it, by the server's rule
// (gamma/ai_plan.py plan_of, held together by tests/shared/plan.json): at
// most PLAN_STEPS steps, each its first line with text within PLAN_TEXT
// characters (not UTF-16 units: an emoji is one), a step with no words left
// out, a status the chat does not know read as pending; null for none.
export function planOf(raw) {
  if (!Array.isArray(raw)) return null;
  const plan = [];
  for (const s of raw) {
    const line = typeof s?.text === "string"
      ? s.text.split(LINE_BREAK).map((l) => l.replace(EDGE_SPACE, "")).find(Boolean) : "";
    if (!line) continue;
    const chars = [...line];
    const status = SPELLED.get(s.status) ?? s.status;
    plan.push({ text: chars.length <= PLAN_TEXT ? line : `${chars.slice(0, PLAN_TEXT - 1).join("")}…`,
      status: PLAN_STATUSES.includes(status) ? status : "pending" });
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
