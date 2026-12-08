// A file whose changes a computer agent's turn made and Gamma journaled,
// on the turn's card in the chat (chat/AgentChanges.jsx FileChanges; the
// message's `files`, gamma/file_changes.py journal: {path, page_id, ids,
// added, removed, hunks, more}), each hunk a change of the journal: in
// Reviewing a suggestion, which the file's code view draws where it is
// (documents/viewers/textDiff.js), else kept. Its row says how many lines
// came and went and what was decided about its hunks, wherever that was
// (chat/noteReview.js states: a hunk the journal no longer holds, decided
// and pruned or joined into another, has none), and acts on the hunks it
// names: Accept and Reject while some wait, else Undo of the kept ones, else
// Redo of the undone ones; why one stopped stands under it. Show the
// changes unfolds its hunks as a small unified diff, each with its place
// (a press lands on a suggestion in the file) and its own decision. On a
// page the account set to Reading (editor/pageReading.js) the buttons are
// disabled and say why, as a note change's are (AgentChanges.jsx
// ChangeRow); where the reader decides nothing (a viewer, a share link)
// there are none.
import React, { useContext, useState, useSyncExternalStore } from "react";
import { GammaNavContext } from "../shared/ui/Widgets";
import { CheckIcon, PencilIcon, RedoIcon, UndoIcon, XIcon } from "../shared/ui/Icons";
import { t, tn } from "../shared/i18n/i18n.js";
import { hunkRows, linesOf } from "../documents/fileHunks.js";
import { refusalCopy, revertRefusal } from "./aiRevert.js";
import { CHANGE_STATES, fileKey, noteReview } from "./noteReview.js";
import { useReading } from "../editor/pageReading.js";

const { OPEN, KEPT, UNDONE } = CHANGE_STATES;

// The states the journal says of `ids` (a Map id → state), each unknown
// one asked for (noteReview.want, as useChangeState asks: again once a
// read of its page forgets it, decided elsewhere).
function useStates(ids) {
  const states = useSyncExternalStore(noteReview.subscribe, () => noteReview.getSnapshot().states);
  for (const id of ids) if (!states.has(id)) noteReview.want(id);
  return states;
}

// The words of what was decided about a file's hunks: how many wait, then
// how many were kept and undone; "" while nothing is known.
function stateWords(counts) {
  if (counts.open) return tn("{n} suggestion", "{n} suggestions", counts.open);
  if (counts.kept && counts.undone) return t("{kept} kept · {undone} undone", counts);
  if (counts.undone) return t("Undone");
  return counts.kept ? t("Kept") : "";
}

// What a decision does to `ids` in turn: Accept keeps them at once; Reject
// and Undo take them back newest first (the file's last hunk first, so the
// lines above never move), Redo puts them back the same way; the first
// refusal stops it. Resolves to that refusal's words, or "".
async function decided(action, ids) {
  try {
    if (action === "keep") {
      await noteReview.accept(ids);
      return "";
    }
    for (const id of [...ids].reverse()) await noteReview.decide(id, action);
    return "";
  } catch (err) {
    return refusalCopy(revertRefusal(err), action === "redo").text;
  }
}

// One hunk in the unfolded diff: its place, its rows, its own decision
// (`onDecide`; none where the reader decides nothing here).
function Hunk({ hunk, pageId, state, busy, why, onDecide }) {
  const nav = useContext(GammaNavContext);
  const key = fileKey(hunk.id);
  const count = linesOf(hunk.after).length;
  const place = count > 1 ? t("Lines {from}–{to}", { from: hunk.line, to: hunk.line + count - 1 })
    : t("Line {line}", { line: hunk.line });
  return (
    <div className={`chatHunk${state === UNDONE ? " reverted" : ""}`}>
      <div className="chatHunkHead">
        {state === OPEN && nav?.openChange ? (
          <button type="button" className="chatChangeLink" onClick={() => nav.openChange({ pageId, blockId: key, file: key })}>
            {place}
          </button>
        ) : <span>{place}</span>}
        <span className="chatChangeTag">{state === OPEN ? t("Suggestion") : state === UNDONE ? t("Undone") : state === KEPT ? t("Kept") : ""}</span>
        {onDecide ? <HunkButtons state={state} busy={busy} why={why} onDecide={onDecide} /> : null}
      </div>
      <div className="chatHunkRows">
        {hunkRows(hunk).map((row, i) => (
          <div key={i} className={`chatHunkRow ${row.kind}`}>
            {row.runs.length ? row.runs.map(([piece, marked], k) => (marked
              ? (row.kind === "del" ? <del key={k}>{piece}</del> : <ins key={k}>{piece}</ins>)
              : <span key={k}>{piece}</span>)) : <br />}
          </div>
        ))}
      </div>
    </div>
  );
}

// The buttons for hunks in `state`: Accept and Reject of a suggestion,
// Undo of a kept change, Redo of an undone one; none while it is unknown.
// `why`: the words a held button says instead (a page set to Reading).
function HunkButtons({ state, busy, why = null, onDecide, file = false }) {
  const held = busy || !!why;
  if (state === OPEN) {
    const accept = file ? t("Accept this file's suggestions") : t("Accept this suggestion");
    const reject = file ? t("Reject this file's suggestions") : t("Reject this suggestion");
    return <>
      <button type="button" className="ctlBtn chatChangeRevert reviewAccept" disabled={held} onClick={() => onDecide("keep")}
        title={why || accept} aria-label={accept}>
        <CheckIcon size={14} />
      </button>
      <button type="button" className="ctlBtn chatChangeRevert danger" disabled={held} onClick={() => onDecide("undo")}
        title={why || reject} aria-label={reject}>
        <XIcon size={14} />
      </button>
    </>;
  }
  if (state === KEPT || state === UNDONE) {
    const redo = state === UNDONE;
    const label = file ? (redo ? t("Redo this file's changes") : t("Undo this file's changes"))
      : redo ? t("Redo this change") : t("Undo this change");
    return (
      <button type="button" className="ctlBtn chatChangeRevert" disabled={held} title={why || label} aria-label={label}
        onClick={() => onDecide(redo ? "redo" : "undo")}>
        {redo ? <RedoIcon size={14} /> : <UndoIcon size={14} />}
      </button>
    );
  }
  return null;
}

// `file`: one entry of the message's `files`; `link`: its path as the card
// links it (a work folder's file, PathLink); `canAct`: the reader decides
// here (none for a viewer or through a share link: no buttons at all).
export default function FileReview({ file, link, canAct }) {
  const states = useStates(file.ids);
  const reading = useReading(file.page_id) ? t("This page is set to Reading") : null;
  const [busy, setBusy] = useState(false);
  const [why, setWhy] = useState("");
  const of = (state) => file.ids.filter((id) => states.get(id) === state);
  const counts = { open: of(OPEN).length, kept: of(KEPT).length, undone: of(UNDONE).length };
  // the file's own decision: on its waiting hunks, else its kept ones, else its undone ones
  const target = counts.open ? OPEN : counts.kept ? KEPT : counts.undone ? UNDONE : "";
  const decide = async (action, ids) => {
    setBusy(true);
    setWhy("");
    setWhy(await decided(action, ids));
    setBusy(false);
  };
  const lines = [file.added ? `+${file.added}` : "", file.removed ? `−${file.removed}` : ""].filter(Boolean).join(" ");
  return (
    <>
      <div className={`chatChange${target === UNDONE && !counts.kept ? " reverted" : ""}`}>
        <PencilIcon size={14} />
        <span className="chatChangeText">{link}{lines ? <span className="chatFileLines"> {lines}</span> : null}</span>
        <span className="chatChangeTag">{stateWords(counts)}</span>
        {canAct ? <HunkButtons file state={target} busy={busy} why={reading} onDecide={(action) => decide(action, of(target))} /> : null}
      </div>
      {why ? (
        <div className="chatRevertAsk" role="alert">
          <div>{why}</div>
          <div className="chatApprovalActions">
            <button type="button" className="uiBtn sm ghost" onClick={() => setWhy("")}>{t("Dismiss")}</button>
          </div>
        </div>
      ) : null}
      {file.hunks?.length ? (
        <details className="chatChangeItems chatFileHunks">
          <summary>{t("Show the changes")}</summary>
          {file.hunks.map((hunk) => (
            <Hunk key={hunk.id} hunk={hunk} pageId={file.page_id} state={states.get(hunk.id) || ""} busy={busy} why={reading}
              onDecide={canAct ? (action) => decide(action, [hunk.id]) : null} />
          ))}
          {file.more ? <div className="chatHunkMore">{tn("and {n} more change in the file", "and {n} more changes in the file", file.more)}</div> : null}
        </details>
      ) : null}
    </>
  );
}
