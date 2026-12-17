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
// Redo of the undone ones; why one stopped stands under it, and so does a
// decision that stopped because one of them was decided elsewhere
// meanwhile. Show the changes unfolds its hunks drawn as the code view
// draws them (`HunkRows`), each with its place (a press lands on a suggestion in the file) and its
// own decision. A later turn that changed the same lines again folds into
// the same suggestion (docs/dev/ai.md "A later turn folds in"): where the
// journal's live row no longer says what this card's record does, the
// hunk says *Changed by a later turn* and shows the live row's diff, which
// is what its buttons act on. On a
// file the account set to Reading (editor/pageReading.js) the buttons are
// disabled and say why, as a note change's are (AgentChanges.jsx
// ChangeRow); where the reader decides nothing (a viewer, a share link)
// there are none.
import React, { useContext, useEffect, useState, useSyncExternalStore } from "react";
import { GammaNavContext } from "../shared/ui/Widgets";
import { CheckIcon, PencilIcon, RedoIcon, UndoIcon, XIcon } from "../shared/ui/Icons";
import { t, tn } from "../shared/i18n/i18n.js";
import { API, apiJson } from "../shared/lib/utils";
import { hunkPlace, hunkRows, sameEdit, shown as visible } from "../documents/fileHunks.js";
import { useDiffLayout } from "../documents/diffLayout.js";
import { refusalCopy, revertRefusal } from "./aiRevert.js";
import { noteReview, useNoteChange } from "./noteReview.js";
import { CHANGE_STATES, fileKey } from "./reviewChanges.js";
import { heldBy, useReadingSets } from "../editor/pageReading.js";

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
// refusal stops it, as does a suggestion decided elsewhere meanwhile (the
// folder dialog's sentence then: the store has read its state again).
// Resolves to why it stopped, or "".
async function decided(action, ids) {
  try {
    if (await noteReview.decideMany(ids, action)) return "";
    return t("Some suggestions changed or were already decided. Review the remaining changes.");
  } catch (err) {
    return refusalCopy(revertRefusal(err), action === "redo").text;
  }
}

// A hunk's rows as the code view draws it (fileHunks.js hunkRows: its
// context muted, then its lines with what went struck and what came marked
// in place, whole lines that went as struck rows, an empty one a struck
// blank, a line that came and shows nothing a bar, and the final line
// break that came or went tagged): the card's, and the code view's list of
// hunks not drawn on the version it shows
// (documents/viewers/FileReviewStrip.jsx).
//
// Line by line (the account's choice, documents/diffLayout.js "unified"),
// as git draws a hunk: its context, then each line that went above the
// line that replaced it, a sign before each, their changed words marked as
// in the text, what went written as `shown` writes it.
export function HunkRows({ hunk }) {
  const { layout } = useDiffLayout();
  if (layout === "unified") {
    return (
      <div className="chatHunkRows unified">
        {hunkRows(hunk, "unified").map((row, i) => (
          <div key={i} className={`chatHunkRow ${row.kind}`}>
            {row.runs.some(([piece]) => piece) ? row.runs.map(([piece, marked], k) => {
              const text = row.kind === "del" ? visible(piece) : piece;
              if (!marked) return <span key={k}>{text}</span>;
              return row.kind === "del" ? <del key={k} className="diffDel">{text}</del> : <ins key={k} className="diffIns">{text}</ins>;
            }) : row.eol ? null : <br />}
            {row.eol ? <span className={`diffEol ${row.eol}`}>{t("↵ No newline at end of file")}</span> : null}
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="chatHunkRows">
      {hunkRows(hunk).map((row, i) => (
        <div key={i} className={`chatHunkRow ${row.kind}`}>
          {row.runs.length ? row.runs.map(([piece, kind, bar], k) => (
            kind === "del" ? <del key={k} className={piece ? "diffDel" : "diffDel diffBlank"}>{piece || "\u00a0"}</del>
              : kind === "ins" ? <React.Fragment key={k}>{bar ? <span className="diffBar" /> : null}{piece ? <ins className="diffIns">{piece}</ins> : null}</React.Fragment>
              : <span key={k}>{piece}</span>
          )) : row.eol ? null : <br />}
          {row.eol ? <span className={`diffEol ${row.eol}`}>{t("↵ No newline at end of file")}</span> : null}
        </div>
      ))}
    </div>
  );
}

// The journal's live record of a hunk ({line, before, after, above,
// below}), once `on` (its diff unfolded): the store's while its page is
// watched, else read once (GET /api/ai/changes/<id>) while `canRead`, and
// again when its state changes; null until known, or when the journal no
// longer holds it.
function useLiveHunk(id, state, on, canRead) {
  const stored = useNoteChange(fileKey(id));
  const [read, setRead] = useState(null);
  const fetchIt = on && canRead && !stored;
  useEffect(() => {
    if (!fetchIt) return undefined;
    let live = true;
    apiJson(`${API}/ai/changes/${encodeURIComponent(id)}`).then((answer) => {
      const rec = answer?.change?.revert;
      if (live) setRead(typeof rec?.before === "string" && typeof rec?.after === "string" ? rec : null);
    }, () => { if (live) setRead(null); });
    return () => { live = false; };
  }, [id, state, fetchIt]);
  if (stored?.type === "file") return { ...(stored.steps?.[stored.steps.length - 1]?.revert || {}), line: stored.line, before: stored.before, after: stored.after };
  return fetchIt ? read : null;
}

// One hunk in the unfolded diff: its place, its rows, its own decision
// (`onDecide`; none where the reader decides nothing here). `on`: the diff
// is unfolded, so its live record is worth reading.
function Hunk({ hunk, pageId, state, busy, why, onDecide, on }) {
  const nav = useContext(GammaNavContext);
  const live = useLiveHunk(hunk.id, state, on, !!onDecide);
  const later = !!live && !sameEdit(live, hunk);
  const shown = later ? { ...hunk, ...live, line: Number(live.line) || hunk.line } : hunk;
  const key = fileKey(hunk.id);
  const place = hunkPlace(shown);
  const tag = state === OPEN ? t("Suggestion") : state === UNDONE ? t("Undone") : state === KEPT ? t("Kept") : "";
  return (
    <div className={`chatHunk${state === UNDONE ? " reverted" : ""}`}>
      <div className="chatHunkHead">
        {state === OPEN && nav?.openChange ? (
          <button type="button" className="chatChangeLink" onClick={() => nav.openChange({ pageId, blockId: key, file: key })}>
            {place}
          </button>
        ) : <span>{place}</span>}
        <span className="chatChangeTag">{later ? [tag, t("Changed by a later turn")].filter(Boolean).join(" · ") : tag}</span>
        {onDecide ? <HunkButtons state={state} busy={busy} why={why} onDecide={onDecide} /> : null}
      </div>
      <HunkRows hunk={shown} />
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
      <button type="button" className="ctlBtn chatChangeRevert danger" disabled={held} onClick={() => onDecide("reject")}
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
  const reading = heldBy(useReadingSets(), { kind: "file", page_id: file.page_id }) || null;
  const [busy, setBusy] = useState(false);
  const [why, setWhy] = useState("");
  const [unfolded, setUnfolded] = useState(false);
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
        <details className="chatChangeItems chatFileHunks" onToggle={(e) => setUnfolded(e.currentTarget.open)}>
          <summary>{t("Show the changes")}</summary>
          {file.hunks.map((hunk) => (
            <Hunk key={hunk.id} hunk={hunk} pageId={file.page_id} state={states.get(hunk.id) || ""} busy={busy} why={reading}
              on={unfolded} onDecide={canAct ? (action) => decide(action, [hunk.id]) : null} />
          ))}
          {file.more ? <div className="chatHunkMore">{tn("and {n} more change in the file", "and {n} more changes in the file", file.more)}</div> : null}
        </details>
      ) : null}
    </>
  );
}
