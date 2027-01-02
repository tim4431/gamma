// A reply's plan under its steps pill (chat/plan.js; docs/dev/ai.md "The
// plan"), for Gamma AI and a computer's agent alike: its head, "Plan · 1 of 4
// done", over a row a step, a check once done, the spinner on the one under
// way, an empty circle on the rest. While the turn runs (`live`) the list is
// open and the head only says how far it got; once it ended the list folds
// behind its head, which opens it again (`open`, `onToggle`: the transcript's
// toggles, as the steps pill's). While the turn waits on the person (`spin`
// false: an approval, a paper, an ask) the step under way stands still, as
// the pill's shield does. No live region: the pill's label is what a screen
// reader hears change, and each row says its state in words. Copy and the
// selection's tools leave it out, as they leave the steps.
import { Chevron, Collapse } from "../shared/ui/MotionWidgets";
import { CheckIcon, CircleIcon, ListIcon } from "../shared/ui/Icons";
import { t } from "../shared/i18n/i18n.js";
import { STATE_WORDS, planHead, stepState } from "./plan.js";

export default function PlanList({ plan, live = false, spin = live, open = false, onToggle }) {
  const head = planHead(plan);
  return (
    <div className="chatPlan" data-markdown-copy-ignore="">
      {live ? (
        <div className="chatToolActionHead plain chatPlanHead"><ListIcon size={14} /><span>{head}</span></div>
      ) : (
        <button type="button" className="chatToolActionHead chatPlanHead" aria-expanded={open} onClick={onToggle}
          title={open ? t("Hide the plan") : t("Show the plan")}>
          <ListIcon size={14} />
          <span>{head}</span>
          <Chevron open={open} dir="down" size={10} />
        </button>
      )}
      <Collapse open={live || open}>
        {/* A list by its role: the reply's Markdown lists style every ol and li in its bubble. */}
        <div className="chatPlanSteps" role="list">
          {plan.map((step, i) => {
            const state = stepState(step, live);
            return (
              <div key={i} role="listitem" className={`chatToolActionHead plain chatPlanStep ${state}`}>
                <span className="chatPlanMark" aria-hidden="true">
                  {state === "done" ? <CheckIcon size={14} />
                    : state === "now" && spin ? <span className="transferSpin inline" />
                      : <CircleIcon size={14} />}
                </span>
                <span className="srOnly">{STATE_WORDS[state]()}</span>
                <span className="chatPlanText">{step.text}</span>
              </div>
            );
          })}
        </div>
      </Collapse>
    </div>
  );
}
