// Line links in the file editor. The mark follows edits, reveals any
// hidden source it touches, and retries a missing quote on the whole file.
import { useCallback, useEffect, useRef, useState } from "react";
import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
import { revealSource } from "../../editor/liveRender.js";
import { t, tn } from "../../shared/i18n/i18n.js";
import { placeMark } from "./textMark.js";

// The line at the top of the view, 1-based.
export const topLine = (view) => view.state.doc.lineAt(view.lineBlockAtHeight(view.scrollDOM.scrollTop).from).number;
export const showLine = (view, n) => {
  const line = view.state.doc.line(Math.max(1, Math.min(n, view.state.doc.lines)));
  view.dispatch({ effects: EditorView.scrollIntoView(line.from, { y: "start" }) });
};
const LINE_MARK = Decoration.line({ class: "docLineMark" });
// A line link must move with edits too. A static decoration can end up
// past the new document's end and break the next edit or undo.
const setLineMark = StateEffect.define();
const lineMarkField = StateField.define({
  create: () => Decoration.none,
  update(ranges, tr) {
    for (const effect of tr.effects) if (effect.is(setLineMark)) return effect.value;
    return ranges.map(tr.changes);
  },
  provide: (field) => EditorView.decorations.from(field),
});
// A construct drawn live that holds a marked line's start shows its
// source, so a marked line is never folded into a formula's drawing.
const lineMarkReveal = {
  keep(state, from, to) {
    let hit = false;
    state.field(lineMarkField).between(from, to, () => { hit = true; return false; });
    return hit;
  },
  changed: (a, b) => a.field(lineMarkField) !== b.field(lineMarkField),
};

export const lineMarks = [lineMarkField, revealSource.of(lineMarkReveal)];

// What the notice says of a mark (placeMark's answer for `mark`, `count`
// lines loaded, `whole` whether that is the file): {text, shown}, `shown`
// false for the plain sentence, which a screen reader alone is told.
function markWords(got, mark, count, whole) {
  if (got.past) {
    return { shown: true, text: whole ? tn("The file has {n} line now; line {line} is past its end.",
      "The file has {n} lines now; line {line} is past its end.", count, { line: mark.line })
      : t("Line {line} is past the part of the file shown here. Download it to read it all.", { line: mark.line }) };
  }
  const said = got.to > got.from ? t("Lines {from}–{to} marked.", { from: got.from, to: got.to }) : t("Line {line} marked.", { line: got.from });
  if (got.moved) return { shown: true, text: `${said} ${t("The line moved: marked where its text is now.")}` };
  if (got.lost) return { shown: true, text: `${said} ${t("Its text is not in the file now: marked by its number.")}` };
  return { shown: false, text: said };
}

export function useLineMark({ viewRef, host, mark, hidden, source, onMarkDoneRef }) {
  const { load, ready, read, whole, hash, filePane } = source;
  const wholeFor = useRef(null); // the mark the whole file was read for, in this version
  useEffect(() => { wholeFor.current = null; }, [read]);
  const [marked, setMarked] = useState(null); // {text, shown}: the notice of the mark shown
  const placedRef = useRef(null); // the mark scrolled to
  useEffect(() => () => { if (placedRef.current) onMarkDoneRef.current?.(placedRef.current); }, []);
  useEffect(() => { if (mark && filePane) onMarkDoneRef.current?.(mark); }, [mark, filePane]);
  const unmark = useCallback(() => {
    if (placedRef.current) viewRef.current?.dispatch({ effects: setLineMark.of(Decoration.none) });
    placedRef.current = null;
    setMarked(null);
  }, []);
  useEffect(() => {
    const view = viewRef.current;
    if (!mark || mark.kind === "hunk") { unmark(); return; }
    if (!ready || hidden || !view) return;
    if (mark.scrollOnly) {
      unmark();
      showLine(view, mark.line);
      onMarkDoneRef.current?.();
      return;
    }
    // the file's lines, the empty one after a final line break not one of them
    const lines = view.state.doc.toJSON();
    if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
    const got = placeMark(lines, mark);
    if ((got.past || got.lost) && !whole && !load.tooLarge && wholeFor.current !== mark) {
      wholeFor.current = mark;
      read(true);
      return;
    }
    const first = placedRef.current !== mark;
    placedRef.current = mark;
    const ranges = got.past ? Decoration.none : Decoration.set(
      Array.from({ length: got.to - got.from + 1 }, (_, i) => LINE_MARK.range(view.state.doc.line(got.from + i).from)));
    const effects = [setLineMark.of(ranges)];
    if (first && !got.past) {
      effects.push(EditorView.scrollIntoView(view.state.doc.line(got.from).from, { y: got.to > got.from ? "start" : "center", yMargin: 48 }));
    }
    view.dispatch({ effects });
    setMarked(markWords(got, mark, lines.length, !!whole));
  }, [mark, ready, hidden, hash, load.text, whole, load.tooLarge, read, unmark]);

  // Escape, or a press outside the marked lines, ends the mark (the PDF
  // citation's rule, PdfViewer.jsx).
  useEffect(() => {
    if (!marked) return undefined;
    const done = () => { unmark(); onMarkDoneRef.current?.(); };
    const onKey = (e) => { if (e.key === "Escape") done(); };
    const clickAway = (e) => { if (!(host.current?.contains(e.target) && e.target.closest?.(".docLineMark"))) done(); };
    document.addEventListener("keydown", onKey);
    document.addEventListener("click", clickAway, true);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("click", clickAway, true);
    };
  }, [marked, unmark]);
  return marked;
}
