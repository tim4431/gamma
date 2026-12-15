// What the status pill says of the page's Accept and Reject steps
// (chat/noteReview.js, its decision log; chat/useDecisionUndo.js says it):
// the notice a step gets when it is made, and the answer to its Undo or
// Redo. Pure, for its node test.
import { t, tn } from "../shared/i18n/i18n.js";
import { refusalCopy, revertRefusal } from "./aiRevert.js";

// A step as Undo and Redo name it: "accepting the suggestion",
// "rejecting 3 suggestions".
export const decisionWords = (step) => (step.kind === "accept"
  ? tn("accepting the suggestion", "accepting {n} suggestions", step.decided.length)
  : tn("rejecting the suggestion", "rejecting {n} suggestions", step.decided.length));

// The notice of a step just made, which carries its Undo.
export const decisionNotice = (step) => (step.kind === "accept"
  ? tn("Suggestion accepted.", "{n} suggestions accepted.", step.decided.length)
  : tn("Suggestion rejected.", "{n} suggestions rejected.", step.decided.length));

// What an Undo (or, `redo`, a Redo) of `step` answers, from its result
// (noteReview.undoStep's {ok, busy, error}); null while another step of
// the page was on its way, which said nothing. A file's refusal is said
// in the words its row uses; a note's conflict, one a revert could force,
// in the server's own sentence.
export function decisionReport(result, step, redo) {
  if (result.busy) return null;
  const what = decisionWords(step);
  if (result.ok) return `${redo ? t("Redone") : t("Undone")}: ${what}.`;
  const refusal = revertRefusal(result.error);
  const copy = refusalCopy(refusal, redo);
  const why = copy.force ? refusal.detail : copy.text;
  return redo ? t("Can't redo {what}: {why}", { what, why }) : t("Can't undo {what}: {why}", { what, why });
}
