// The steps through the heads a code view draws (textDiff.js drawnHeads:
// the saved hunks' and those of the typing not saved yet), in the order
// they stand, for the review strip (FileReviewStrip.jsx) and a jump to a
// hunk (useCodeReview.jsx). A step is the header's (chat/reviewOrder.js
// stepFrom), each head placed by its offset.
//
// The current head is the one landed on last, until the reader moves the
// caret (a selection, typing); then the one holding the caret. Before
// either, none, so Next goes to the first: the caret starts at the top,
// which is no choice of the reader's. A head of the typing is followed by
// where it stands: its key (`live:n`) is its place in the list of edits,
// numbered again as an earlier one goes. `moves()` counts the reader's own
// moves of the caret and every landing, for the strip to tell whether the
// reader stayed put while a decision was on its way.
import { useCallback, useEffect, useRef, useState } from "react";
import { stepFrom } from "../../chat/reviewOrder.js";
import { diffField, hunkHolding, LIVE, revealHead } from "./textDiff.js";
import { headsIn, pendingSet } from "./pendingDiff.js";

const NONE = Object.freeze({ heads: Object.freeze([]), index: -1 });
// A move of the caret by the reader: a selection, typing, a deletion.
export const byReader = (u) => u.selectionSet && u.transactions.some((tr) => tr.isUserEvent("select") || tr.isUserEvent("input") || tr.isUserEvent("delete"));

// `view` the EditorView, `updates` the host's set of update listeners,
// `onLanded(key)` told of each landing, `page` whose change starts afresh.
// {drawn: {heads [{key, pending}], index}, step(delta, from?), landOn(key),
// landedOn(key), moves()}: `step` lands on the next head (`from`: the key
// to step from, one just decided whose drawing may have gone) → {key,
// index, wrapped} or null; `landOn` lands on the head `key`, false while it
// is not drawn; `landedOn` notes a landing the host scrolled to itself.
export function useHeadSteps(view, updates, onLanded, page) {
  const landed = useRef("");
  const steer = useRef({ moved: false, moves: 0 });
  const told = useRef(onLanded);
  told.current = onLanded;
  const current = (heads, state) => (heads.some((h) => h.key === landed.current) ? landed.current
    : steer.current.moved ? hunkHolding(heads, state.selection.main.head) : "");
  const [drawn, setDrawn] = useState(NONE);
  useEffect(() => {
    if (!view) return undefined;
    const read = (state) => {
      const heads = headsIn(state);
      const key = current(heads, state);
      const index = key ? heads.findIndex((h) => h.key === key) : -1;
      setDrawn((was) => (was.index === index && was.heads.length === heads.length && was.heads.every((h, i) => h.key === heads[i].key)
        ? was : { heads: heads.map((h) => ({ key: h.key, pending: h.pending })), index }));
    };
    read(view.state);
    const seen = (u) => {
      if (byReader(u)) {
        landed.current = "";
        steer.current = { moved: true, moves: steer.current.moves + 1 };
      } else if (landed.current.startsWith(LIVE) && pendingSet(u.startState) !== pendingSet(u.state)) {
        const was = headsIn(u.startState).find((h) => h.key === landed.current);
        const at = was ? u.changes.mapPos(was.at) : -1;
        landed.current = headsIn(u.state).find((h) => h.pending && h.at === at)?.key || "";
      }
      if (u.selectionSet || u.startState.field(diffField, false) !== u.state.field(diffField, false) || pendingSet(u.startState) !== pendingSet(u.state)) read(u.state);
    };
    updates.add(seen);
    return () => {
      updates.delete(seen);
      setDrawn(NONE);
    };
  }, [view, updates]);
  useEffect(() => {
    landed.current = "";
    steer.current = { moved: false, moves: 0 };
  }, [page]);
  const landedOn = useCallback((key) => {
    landed.current = key;
    steer.current = { ...steer.current, moves: steer.current.moves + 1 };
    told.current?.(key);
  }, []);
  const land = useCallback((head) => {
    landed.current = head.key;
    revealHead(view, head);
    landedOn(head.key);
  }, [view, landedOn]);
  const landOn = useCallback((key) => {
    const head = view && headsIn(view.state).find((h) => h.key === key);
    if (!head) return false;
    land(head);
    return true;
  }, [view, land]);
  const step = useCallback((delta, from) => {
    if (!view) return null;
    const heads = headsIn(view.state);
    const order = heads.map((h) => ({ key: h.key, pos: [0, h.at] }));
    const next = stepFrom(order, { key: from ?? current(heads, view.state), pos: [0, view.state.selection.main.head] }, delta);
    if (next) land(heads[next.index]);
    return next;
  }, [view, land]);
  const moves = useCallback(() => steer.current.moves, []);
  return { drawn, step, landOn, landedOn, moves };
}
