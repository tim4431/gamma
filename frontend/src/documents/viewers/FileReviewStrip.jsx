// The review strip in the code view's bar (TextViewer.jsx; docs/dev/ai.md
// "Reviewing changes"): while the page's file has open suggestions
// (chat/noteReview.js useFileChanges, anyone's: an agent's turn, an
// external save, a person's typing), how many, Previous and Next, which
// step in line order through those the viewer draws and land on each as
// the header's do (`onJump`, the viewer's hunk jump, which says whether it
// landed), and, where the reader decides (`decide`), Accept all and Reject
// all for this file's alone, as Overleaf's review panel has them. Accept
// all keeps them in one go (noteReview.accept); Reject all is the header's
// for the page (noteReview.rejectPage) kept to the file's hunks: newest
// first, stopping at the first that stops. A drawn one is landed on, its
// pill saying why; one not placed on the version shown opens the list
// below, its buttons saying why, scrolled to.
//
// A suggestion the server could not measure on the version shown (the file
// went past 1 MiB or is no longer UTF-8: its record's `unplaced` names that
// version) is drawn nowhere in the text: the strip counts it ("1 not shown
// on this version") and lists each with its buttons and its diff, so it
// can still be decided. One measured on another version than the shown
// one, while the two catch up, stays drawn where the viewer last drew it
// (textDiff.js), so the steps reach it there.
import React, { useEffect, useRef, useState } from "react";
import { t, tn } from "../../shared/i18n/i18n.js";
import { CheckIcon, ChevronDownIcon, ChevronUpIcon, XIcon } from "../../shared/ui/Icons";
import { CHANGE_STATES, isFileChange, noteReview, useFileChanges } from "../../chat/noteReview.js";
import { ReviewButtons, refusedOnBar } from "../../editor/ReviewButtons.jsx";
import { HunkRows } from "../../chat/FileReview.jsx";
import { hunkPlace } from "../fileHunks.js";

const STALE = () => t("Some suggestions changed or were already decided. Review the remaining changes.");

// `pageId`: the page whose file the view shows; `decide`: the reader may
// accept and reject here (App's review "decide", not a tab group's view);
// `shownHash`: the version shown (its stem); `onJump(change)`: land on a
// hunk, true when it is drawn and was landed on.
export default function FileReviewStrip({ pageId, decide, shownHash, onJump }) {
  const changes = useFileChanges(pageId);
  const [at, setAt] = useState(""); // the hunk last stepped to (its key)
  const [listed, setListed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [shown, setShown] = useState(""); // the listed hunk to scroll to (its key)
  const list = useRef(null);
  useEffect(() => { setAt(""); setListed(false); setNote(""); }, [pageId]);
  const unplaced = shownHash ? changes.filter((c) => c.unplaced === shownHash) : [];
  useEffect(() => { if (!unplaced.length) setListed(false); }, [unplaced.length]);
  // The listed hunk Reject all stopped at, its refusal card in view in the
  // list (a scroller once it is long).
  useEffect(() => {
    if (!shown || !listed) return;
    const item = [...(list.current?.children || [])].find((el) => el.dataset.hunk === shown);
    (item?.querySelector(".reviewRefusal") || item)?.scrollIntoView({ block: "nearest" });
    setShown("");
  }, [shown, listed]);
  if (!changes.length) return null;
  // Those the steps try, in line order: every one but those placed nowhere
  // on the version shown; one the viewer has not drawn (yet) is passed.
  const placed = changes.filter((c) => !unplaced.includes(c));

  const step = (delta) => {
    const n = placed.length;
    if (!n) return;
    const i = placed.findIndex((c) => c.blockId === at);
    const first = i < 0 ? (delta > 0 ? 0 : n - 1) : i + delta;
    for (let k = 0; k < n; k++) {
      const next = placed[(((first + k * delta) % n) + n) % n];
      if (onJump?.(next)) {
        setAt(next.blockId);
        return;
      }
    }
  };
  const run = async (fn) => {
    setBusy(true);
    setNote("");
    try {
      await fn();
    } catch (err) {
      setNote(err?.message || String(err));
    } finally {
      setBusy(false);
    }
  };
  const acceptAll = () => run(async () => {
    const ids = changes.flatMap((c) => c.steps.filter((s) => s.state === CHANGE_STATES.OPEN).map((s) => s.change_id));
    if (!(await noteReview.accept(ids))) setNote(STALE());
  });
  const rejectAll = () => run(async () => {
    const stop = await noteReview.rejectPage(pageId, { refused: refusedOnBar, only: isFileChange });
    if (!stop) return;
    const { change, why } = stop;
    if (shownHash && change.unplaced === shownHash) {
      setListed(true);
      setShown(change.blockId);
    } else if (onJump?.(change)) setAt(change.blockId);
    else setNote(why.text);
  });

  return (
    <>
      <div className="docReviewStrip" role="group" aria-label={t("Suggestions in this file")}>
        <span className="docReviewCount">{tn("{n} suggestion", "{n} suggestions", changes.length)}</span>
        <button type="button" className="ctlBtn" disabled={!placed.length} title={t("Previous suggestion")}
          aria-label={t("Previous suggestion")} onClick={() => step(-1)}><ChevronUpIcon size={14} /></button>
        <button type="button" className="ctlBtn" disabled={!placed.length} title={t("Next suggestion")}
          aria-label={t("Next suggestion")} onClick={() => step(1)}><ChevronDownIcon size={14} /></button>
        {decide ? <>
          <button type="button" className="uiBtn sm" disabled={busy} title={t("Accept every suggestion in this file")}
            onClick={acceptAll}><CheckIcon size={14} /> {t("Accept all")}</button>
          <button type="button" className="uiBtn sm danger" disabled={busy} title={t("Reject every suggestion in this file, newest first")}
            onClick={rejectAll}><XIcon size={14} /> {t("Reject all")}</button>
        </> : null}
        {unplaced.length ? (
          <button type="button" className="uiBtn sm ghost docReviewUnplacedBtn" aria-expanded={listed} onClick={() => setListed(!listed)}>
            {tn("{n} not shown on this version", "{n} not shown on this version", unplaced.length)}
            {listed ? <ChevronUpIcon size={14} /> : <ChevronDownIcon size={14} />}
          </button>
        ) : null}
      </div>
      {note ? (
        <div className="docReviewNote" role="alert">
          <span>{note}</span>
          <button type="button" className="uiBtn sm ghost" onClick={() => setNote("")}>{t("Dismiss")}</button>
        </div>
      ) : null}
      {listed && unplaced.length ? (
        <div className="docReviewList" ref={list}>
          <div className="docReviewListHint">
            {t("Gamma cannot place these on the version shown (the file is past 1 MiB or not UTF-8). Each is shown as it was made.")}
          </div>
          {unplaced.map((change) => (
            <div key={change.blockId} className="docReviewItem" data-hunk={change.blockId}>
              <div className="docReviewItemHead">
                <span>{hunkPlace(change)}</span>
                <ReviewButtons change={change} decide={decide} />
              </div>
              <HunkRows hunk={{ ...(change.steps?.[change.steps.length - 1]?.revert || {}), before: change.before, after: change.after }} />
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
}
