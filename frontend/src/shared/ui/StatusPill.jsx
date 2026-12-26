// The floating status pill (docs/dev/ui-design.md, "The status pill"): the
// one entry App's postPill() channels put forward, if any, over the page.
import { AlertCircleIcon } from "./Icons";
import { MorphText } from "./MotionWidgets";

// `overInkBar` and `overPlayer`: what holds the pill's place at the top or
// the bottom of the page (app.css, recording.css).
export function StatusPill({ pill, overInkBar, overPlayer }) {
  if (!pill) return null;
  return (
    <div role="status" className={"statusPill" + (pill.fading ? " fading" : "") + (pill.error ? " error" : "") + (pill.action ? " interactive" : "")
      + (overInkBar ? " overInkBar" : "") + (overPlayer ? " overPlayer" : "")}>
      {pill.error ? <AlertCircleIcon size={14} aria-hidden="true" /> : pill.spinner ? <span className="pillSpin" aria-hidden="true" /> : null}
      {/* A new message morphs out of the one it replaces. An error
          wraps to be read in full, which a morph (one line while it
          moves) would cut, so it shows at once. */}
      <span className="pillText">{pill.error ? pill.msg : <MorphText>{pill.msg}</MorphText>}</span>
      {pill.action ? (
        <button type="button" className="pillRetryBtn" onClick={pill.action.run}>{pill.action.label}</button>
      ) : null}
    </div>
  );
}
