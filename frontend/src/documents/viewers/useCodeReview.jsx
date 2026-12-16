// The file's suggestions in the code view (docs/dev/documents.md "An
// agent's changes to the file"): the page's rows drawn as hunks
// (textDiff.js) and, in Reviewing, the typing not saved yet drawn as the
// reader's suggestion (pendingDiff.js); a jump to a hunk, the strip's
// steps (useHeadSteps.js) and the caret that starts them; and the buttons
// of each head, the typing's deciding what its save makes of it.
// TextViewer gives it the view and its session, and draws what it returns.
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { EditorView } from "@codemirror/view";
import { isolateHistory } from "@codemirror/commands";
import { drawnHeads, drawsOn, hunkHolding, LIVE, setDiff } from "./textDiff.js";
import { byReader, useHeadSteps } from "./useHeadSteps.js";
import { headsIn, refreshPending } from "./pendingDiff.js";
import { pendingPieces } from "../pendingEdits.js";
import { linesOf, sameEdit } from "../fileHunks.js";
import { FLASH_MS, useFleeting } from "./FileControls.jsx";
import { useDiffLayout } from "../diffLayout.js";
import { noteReview, openFileChanges, useFileChanges, useReviewing, useWatchPage } from "../../chat/noteReview.js";
import { isYou, viewerAuthor } from "../../chat/agents.js";
import { caretCursor, fileOrder, reviewCursor, setReviewCursor } from "../../chat/reviewOrder.js";
import { ReviewButtons, refusedOnBar } from "../../editor/ReviewButtons.jsx";
import { t } from "../../shared/i18n/i18n.js";

const EMPTY = Object.freeze([]);
// How long the notice of a jump to a hunk drawn nowhere stays (ms).
const NOTE_MS = 8000;
// The typing drawn as you type goes no further than a record can hold
// (gamma/file_hunks.py RECORD_MAX): a save past it is no suggestion.
const LIVE_CAP = 1_000_000;
// Whether a change is the reader's own, measured on the version `hash`.
const ownOn = (c, hash) => drawsOn(c, hash) && !!c.authors?.length && c.authors.every(isYou);
// What a save of the typing made of one edit of it (pendingEdits.js): the
// one of the reader's own changes on the saved version (`mine`) that
// changes those lines the same way (fileHunks.js sameEdit), the one on the
// edit's line among several alike. The save merged it with a neighbour, or
// made none of it, and the press decides nothing: what the save made is
// drawn for a decision of its own.
function madeOf(edit, mine) {
  const alike = mine.filter((c) => sameEdit(c, edit));
  const made = alike.length > 1 ? alike.filter((c) => c.line === edit.line) : alike;
  if (made.length !== 1) throw new Error(t("This suggestion changed with your typing: decide it again."));
  return made;
}
// Where the reader's own suggestions' new lines stand in `base`, the
// version they are measured on (`hash`): deleting in them just removes.
function ownSpans(base, changes, hash) {
  const spans = [];
  for (const c of changes) {
    if (!ownOn(c, hash)) continue;
    const first = Number(c.line) || 0;
    if (first < 1 || first > base.lines + 1) continue;
    const from = first > base.lines ? base.length : base.line(first).from;
    const last = first + linesOf(c.after).length;
    spans.push([from, last > base.lines ? base.length : base.line(last).from]);
  }
  return spans;
}

// `typingRef`: what the view's pendingDiff reads, filled here. `review`:
// the page's changes are the reader's ("decide", "draw"); `onTyping()`:
// the base and the typing the drawing is measured on while unsaved.
// `mark`, `onMarkDoneRef`: App's jump, a hunk's among them.
export function useCodeReview({ cm, viewRef, updates, typingRef, source, pageId, review, preview, hidden, mark, onMarkDoneRef, onTyping }) {
  const { session, live, editable, hash, ready } = source;
  const liveRef = useRef(live);
  liveRef.current = live;
  const hashRef = useRef(hash);
  hashRef.current = hash;
  // An agent's changes to the file (textDiff.js): those the server measured
  // on the version shown, each hunk's head telling the viewer where it is
  // drawn (`heads`), its buttons portaled there below. The page is watched
  // where its changes are the reader's (`review`), as the PDF's pages are.
  useWatchPage(pageId, !!review);
  const fileChanges = useFileChanges(pageId);
  const byKey = useMemo(() => new Map(fileChanges.map((c) => [c.blockId, c])), [fileChanges]);
  const byKeyRef = useRef(byKey);
  byKeyRef.current = byKey;
  const headsRef = useRef(new Map()); // a hunk's key → its head's element, while it is drawn
  const [, setHeadsSeen] = useState(0);
  const onHead = useCallback((key, el, was) => {
    const heads = headsRef.current;
    if (el) heads.set(key, el);
    else if (heads.get(key) === was) heads.delete(key);
    else return;
    queueMicrotask(() => setHeadsSeen((n) => n + 1)); // the widgets are drawn inside CodeMirror's update
  }, []);
  const [hunkFlash, setHunkFlash] = useFleeting(FLASH_MS); // {key, nonce}: a jump's (textDiff.js flashOf)
  const flashes = useRef(0);
  const { layout } = useDiffLayout();
  useLayoutEffect(() => {
    cm?.dispatch({ effects: setDiff.of({ changes: fileChanges, fileHash: hash, flash: hunkFlash, onHead, layout, ...onTyping() }) });
  }, [cm, fileChanges, hash, hunkFlash, onHead, layout]);
  // In Reviewing, the typing not saved yet drawn as the reader's
  // suggestion (pendingDiff.js), on the session's base and its rows; held
  // while a row is measured on another version (one the server could not
  // place on this version never will be), and after the reader's own save
  // until a row measured on its version comes (a save's answer comes before
  // the page's rows, which the first suggestion of a file has none of yet),
  // once: not again when those are decided and the version stays.
  // The account's mode is read where it is switched (editor/ReviewMode.jsx,
  // the notes' header); a code view shown without that header reads it
  // itself, or its typing would never be drawn.
  const reviewing = useReviewing();
  const canTrack = !!review && editable && !preview;
  useEffect(() => { if (canTrack) noteReview.loadMode(); }, [canTrack]);
  const liveOn = reviewing && canTrack && live;
  const rowsOn = useRef(""); // the reader's saved version a row on it came for
  typingRef.current = () => {
    const base = liveOn ? session?.base() : null;
    const doc = viewRef.current?.state.doc;
    const local = base && session.local();
    if (!base || !doc || local.length !== base.text.length || local.newLength !== doc.length) return null;
    // The rows and the text disagree: one is measured on another version,
    // or the reader's save made this one and no row on it came yet. The
    // hold is named by the base and those versions, so each new one holds
    // afresh.
    const onBase = (c) => drawsOn(c, base.hash) || c.unplaced === base.hash;
    if (fileChanges.some(onBase)) rowsOn.current = base.hash;
    const elsewhere = [...new Set(fileChanges.filter((c) => !onBase(c)).map((c) => c.hash))].sort();
    return {
      hold: elsewhere.length || (base.saved && rowsOn.current !== base.hash) ? [base.hash, ...elsewhere].join(" ") : "",
      layout,
      onHead,
      edits: (memo) => pendingPieces({ base: base.text, doc, local, own: ownSpans(base.text, fileChanges, base.hash), cap: LIVE_CAP, memo }),
    };
  };
  // with the hunks' redraw above, before the page is painted (pendingDiff.js)
  useLayoutEffect(() => {
    cm?.dispatch({ effects: refreshPending.of(null) });
  }, [cm, liveOn, fileChanges, hash, layout]);
  const decide = review === "decide" && !preview;
  // A jump to a hunk (`mark` {kind: "hunk", change}: the header's Previous
  // and Next, a file's row in the chat; the strip's ‹ ›, `landOnHunk`):
  // once it is drawn, where it is drawn now (moved by the typing or a new
  // version), shown whole with the caret at its start (textDiff.js
  // revealHead), flashed, made the review's cursor (chat/reviewOrder.js),
  // and the jump ends; the focus stays where it was, so Enter on Next steps
  // again. Until it is drawn it waits (the page's changes read, the version
  // the server measured it on shown); a later jump or a move of the caret
  // ends a jump still waiting, and one whose hunk was decided ends once
  // the page's changes are read. One the server could not measure on the
  // version shown (`unplaced`: the file went past 1 MiB or stopped being
  // UTF-8) is drawn nowhere: the jump ends at once and says so; the strip
  // lists it.
  const [hunkNote, setHunkNote] = useFleeting(NOTE_MS, "");
  // A decision takes its pill away with the hunk: the keys go back to the
  // text, so Ctrl+Z reaches the file's undo and the steps go on from there.
  const backToText = useCallback(() => requestAnimationFrame(() => {
    const active = document.activeElement;
    if (!active || active === document.body) viewRef.current?.contentDOM.focus({ preventScroll: true });
  }), []);
  const markRef = useRef(mark);
  markRef.current = mark;
  const dropWaiting = useCallback((key = "") => {
    const waiting = markRef.current;
    if (waiting?.kind === "hunk" && waiting.change !== key) onMarkDoneRef.current?.(waiting);
  }, []);
  // A landing (useHeadSteps.js, the strip's steps and a jump): a saved
  // hunk is also flashed and made the review's cursor.
  const landed = useCallback((key) => {
    setHunkNote("");
    dropWaiting(key);
    const change = byKeyRef.current.get(key);
    if (!change) return;
    flashes.current += 1;
    setHunkFlash({ key, nonce: flashes.current });
    setReviewCursor(pageId, fileOrder([change])[0]);
  }, [pageId, dropWaiting]);
  const { drawn, step: stepHunk, landOn, landedOn, moves } = useHeadSteps(cm, updates, landed, pageId);
  // A jump to a saved hunk: where it is drawn; one on the version shown not
  // drawn yet, its line centred.
  const landOnHunk = useCallback((change) => {
    if (landOn(change.blockId)) return true;
    const view = viewRef.current;
    if (!view || !drawsOn(change, hashRef.current)) return false;
    const doc = view.state.doc;
    view.dispatch({ effects: EditorView.scrollIntoView(doc.line(Math.min(Math.max(change.line, 1), doc.lines)).from, { y: "center" }) });
    landedOn(change.blockId);
    return true;
  }, [landOn, landedOn]);
  // The buttons of a head of the typing not saved yet (ReviewButtons'
  // `actions`, resolving as the store's: nothing once decided, else why it
  // stopped, said in the bar). While none of the typing is on its way to
  // the file, ✗ puts back the saved text where the edit changed it: typing
  // like any other, its own step for Ctrl+Z. Else ✗, and ✓ always, save
  // the typing and decide, as one press of the decision log, what the save
  // made of the edit (madeOf); nothing when it made something else.
  const stopped = useCallback((err) => {
    const text = err?.message || String(err);
    setHunkNote(text);
    return { text };
  }, []);
  // The edit under the head `key` now, read from the session as a press
  // finds it (not from the drawing, which may be a frame behind); while the
  // drawing holds for the rows of a save that took it, as the head drew it.
  const editAt = (key) => {
    const view = viewRef.current;
    const head = view && !view.composing && headsIn(view.state).find((h) => h.key === key);
    const typing = head?.pending && typingRef.current?.();
    const edit = typing && (typing.edits().find((e) => !e.own && e.from === head.at) || (typing.hold ? head.widget.change : null));
    if (!edit) throw new Error(t("This suggestion changed with your typing: decide it again."));
    return edit;
  };
  // The typing saved now and the page's rows read again: the reader's own
  // open file changes measured on the saved version (what the save made
  // of their typing, with their suggestions it left as they were). Throws
  // when the save could not be made or the text changed while it was. A
  // view whose typing is not drawn (Editing, a vault paused, a file not
  // writable) has none.
  const savedMine = useCallback(async () => {
    if (!liveRef.current || !session?.base()) return EMPTY;
    const view = viewRef.current;
    const doc = view?.state.doc;
    await session.flushOrThrow();
    const base = session.base();
    if (!view || view.state.doc !== doc || !base?.text.eq(doc)) throw new Error(t("This suggestion changed with your typing: decide it again."));
    await noteReview.load(pageId);
    return openFileChanges(pageId).filter((c) => ownOn(c, base.hash));
  }, [pageId, session]);
  const acceptTyping = useCallback(async (key) => {
    try {
      const edit = editAt(key);
      const kept = await noteReview.decideTyping(pageId, "keep", async () => madeOf(edit, await savedMine()));
      if (!kept) throw new Error(t("This suggestion changed with your typing: decide it again."));
      return null;
    } catch (err) {
      return stopped(err);
    }
  }, [pageId, savedMine, stopped]);
  const rejectTyping = useCallback(async (key) => {
    try {
      const edit = editAt(key);
      if (session?.getState().status !== "saving" && !typingRef.current?.()?.hold) {
        const base = session.base();
        const changes = [];
        session.local().invert(base.text).iterChanges((from, to, _fromB, _toB, insert) => {
          if (from >= edit.from && to <= edit.to) changes.push({ from, to, insert });
        });
        viewRef.current.dispatch({ changes, annotations: isolateHistory.of("full"), userEvent: "delete.revert" });
        return null;
      }
      const stop = await noteReview.decideTyping(pageId, "reject", async () => madeOf(edit, await savedMine()),
        { refused: refusedOnBar });
      return stop?.why || null;
    } catch (err) {
      return stopped(err);
    }
  }, [pageId, session, savedMine, stopped]);
  // What the strip reads of the view (FileReviewStrip's `nav`).
  const nav = useMemo(() => ({
    ...drawn,
    step: stepHunk,
    jump: landOnHunk,
    moves,
    pendingChange: (key) => ({ blockId: key, type: "file", authors: [viewerAuthor()] }),
    actionsFor: (key) => ({ accept: () => acceptTyping(key), reject: () => rejectTyping(key) }),
  }), [drawn, stepHunk, landOnHunk, moves, acceptTyping, rejectTyping]);
  // The reader's caret, once moved, is where the steps start: inside a
  // hunk, from that hunk; else from its line of the version shown (the
  // typing mapped back to it).
  useEffect(() => {
    if (!cm) return undefined;
    const moved = (u) => {
      if (!byReader(u)) return;
      dropWaiting();
      if (!byKeyRef.current.size) return;
      const head = u.state.selection.main.head;
      const key = hunkHolding(drawnHeads(u.state), head);
      const change = key && byKeyRef.current.get(key);
      const base = liveRef.current ? session?.base() : null;
      const local = base && session.local();
      const line = local && local.newLength === u.state.doc.length
        ? base.text.lineAt(local.invertedDesc.mapPos(head, -1)).number : u.state.doc.lineAt(head).number;
      const next = change ? fileOrder([change])[0] : caretCursor(line);
      const was = reviewCursor(pageId);
      if (was?.key !== next.key || was?.pos?.[1] !== next.pos[1]) setReviewCursor(pageId, next);
    };
    updates.add(moved);
    return () => updates.delete(moved);
  }, [cm, updates, pageId, session, dropWaiting]);
  useEffect(() => {
    if (mark?.kind !== "hunk" || !cm || !ready || hidden) return;
    const change = byKey.get(mark.change);
    if (!change) {
      if (noteReview.getSnapshot().pages.has(pageId)) onMarkDoneRef.current?.(mark); // decided since
      return;
    }
    if (change.unplaced && change.unplaced === hash) {
      setHunkNote(t("This suggestion can't be shown on this version of the file. It is listed under the bar, where you can decide it."));
      onMarkDoneRef.current?.(mark);
      return;
    }
    if (landOnHunk(change)) onMarkDoneRef.current?.(mark);
  }, [mark, cm, ready, hidden, byKey, hash, landOnHunk, pageId]);
  useEffect(() => { setHunkNote(""); }, [pageId]);
  // Each head's buttons, portaled into it.
  const buttons = cm ? [...headsRef.current].map(([key, el]) => {
    if (key.startsWith(LIVE)) {
      return createPortal(<ReviewButtons change={nav.pendingChange(key)} decide={decide} onDecided={backToText} actions={nav.actionsFor(key)} />, el, key);
    }
    const change = byKey.get(key);
    return change ? createPortal(<ReviewButtons change={change} decide={decide} onDecided={backToText} />, el, key) : null;
  }) : null;
  return { decide, nav, backToText, hunkNote, buttons };
}
