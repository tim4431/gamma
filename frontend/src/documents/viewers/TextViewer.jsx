// The code view (docs/dev/documents.md "Viewers"). One CodeMirror view
// serves both the range reader and the complete editable document.
// useTextSource chooses the text and revision for the controls, file
// changes, line links and annotations. The session owns every write.
// The language grammar loads on demand and plain text works without it.
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Compartment, EditorState, Prec, StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers } from "@codemirror/view";
import { defaultKeymap, indentWithTab, isolateHistory, selectAll } from "@codemirror/commands";
import { LanguageDescription, bracketMatching, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { gotoLine, openSearchPanel, search, searchKeymap } from "@codemirror/search";
import FindPanel, { findPanelOf } from "./FindPanel.jsx";
import { HLJS_CLASSES } from "./hljsTags.js";
import { useTextSource } from "./useTextSource.js";
import { placeMark } from "./textMark.js";
import { rangeOf } from "./textAnchors.js";
import { MARGIN_W, highlightField, highlightOfEvent, highlightPlaces, inCode, setHighlights } from "./textMarks.js";
import { diffField, drawnHeads, drawsOn, hunkHolding, LIVE, setDiff } from "./textDiff.js";
import { byReader, useHeadSteps } from "./useHeadSteps.js";
import { headsIn, pendingDiff, refreshPending } from "./pendingDiff.js";
import { pendingPieces } from "../pendingEdits.js";
import { linesOf, sameEdit } from "../fileHunks.js";
import { changesBetween, fileHistory, receiveText, sessionEdit } from "./textEdit.js";
import TextFileBar, { FilePosition } from "./TextFileBar.jsx";
import { useFileComparison } from "./FileComparison.jsx";
import { useFileFocus, useFleeting } from "./FileControls.jsx";
import { registerFileEditor, runFileUndo } from "../textSessions.js";
import { useDiffLayout } from "../diffLayout.js";
import TextTip from "./TextTip.jsx";
import TextOverlay from "./TextOverlay.jsx";
import { FilePane } from "./FileViews.jsx";
import { codeLanguageName } from "../codeLanguages.js";
import { useMarkTools } from "../../pdf/MarkTools.jsx";
import { noteReview, openFileChanges, useFileChanges, useReviewing, useWatchPage } from "../../chat/noteReview.js";
import { isYou, viewerAuthor } from "../../chat/agents.js";
import { caretCursor, fileOrder, reviewCursor, setReviewCursor } from "../../chat/reviewOrder.js";
import { ReviewButtons, refusedOnBar } from "../../editor/ReviewButtons.jsx";
import { textSpan } from "../../shared/model/blockModel.js";
import { selectionTint } from "../../shared/model/markStyle.js";
import { useTextScale } from "../../shared/ui/Widgets";
import { MorphText } from "../../shared/ui/MotionWidgets";
import { menuPress } from "../../shared/ui/press.js";
import { fmtBytes } from "../../shared/lib/format.js";
import { chordFromEvent, composing } from "../../shared/lib/hotkeys.js";
import { t, tn } from "../../shared/i18n/i18n.js";
import "./textEditor.css";
import "./viewers.css";

const noop = () => {};
const EMPTY = Object.freeze([]);
// How long a range a jump landed on flashes (ms; the PDF's).
const FLASH_MS = 1200;
// How long the notice of a jump to a hunk drawn nowhere stays (ms).
const NOTE_MS = 8000;
// A language's support, once per description (its chunk is fetched once;
// one that failed to come is asked again by the next file of it).
const LOADED = new Map();
const loadLanguage = (name) => {
  const desc = name ? LanguageDescription.matchLanguageName(languages, name, false) : null;
  if (!desc) return Promise.resolve(null);
  if (!LOADED.has(desc.name)) {
    LOADED.set(desc.name, desc.load().catch((err) => { LOADED.delete(desc.name); throw err; }));
  }
  return LOADED.get(desc.name);
};
// The line at the top of the view, 1-based.
const topLine = (view) => view.state.doc.lineAt(view.lineBlockAtHeight(view.scrollDOM.scrollTop).from).number;
const showLine = (view, n) => {
  const line = view.state.doc.line(Math.max(1, Math.min(n, view.state.doc.lines)));
  view.dispatch({ effects: EditorView.scrollIntoView(line.from, { y: "start" }) });
};
const LINE_MARK = Decoration.line({ class: "docLineMark" });
// The typing drawn as you type goes no further than a record can hold
// (gamma/file_changes.py RECORD_MAX): a save past it is no suggestion.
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
// The text read-only, or editable: CodeMirror's history (its Undo and Redo
// come through the app's commands, App's undo routing the code view's to
// it: textSessions.js stepFileHistory, after the page's last Accept or
// Reject when no typing is newer; the editor's own Undo, a `beforeinput`
// CodeMirror's history would take, goes the same way), the default keys
// and Tab to indent.
const READ_ONLY = [EditorState.readOnly.of(true), EditorView.editable.of(false)];
const EDITABLE = [
  fileHistory,
  Prec.highest(EditorView.domEventHandlers({
    beforeinput: (e) => {
      if (e.inputType !== "historyUndo" && e.inputType !== "historyRedo") return false;
      if (!runFileUndo(e.inputType === "historyRedo")) return false;
      e.preventDefault();
      return true;
    },
  })),
  keymap.of([...defaultKeymap, indentWithTab,
    // CodeMirror moves by word or syntax. Keep the app's Back out of
    // this keystroke even when the caret is already at the start.
    { key: "Alt-ArrowLeft", preventDefault: true, stopPropagation: true },
  ]),
  // Leave files and Gamma objects to the page's drop handlers. Otherwise
  // CodeMirror also inserts their contents or text fallback into the file.
  EditorView.domEventHandlers({
    drop: (e) => !!e.dataTransfer?.files?.length || Array.from(e.dataTransfer?.types || [])
      .some((type) => type === "Files" || type.startsWith("application/x-gamma-")),
  }),
  highlightActiveLine(), highlightActiveLineGutter(), bracketMatching(),
];
// CodeMirror's search keys but Go to line, whose dialog is CodeMirror's own
// field and buttons, not the app's.
const FIND_KEYS = searchKeymap.filter((b) => b.run !== gotoLine);
const sameSpan = (a, b) => {
  const x = textSpan(a), y = textSpan(b);
  return !!x && !!y && x.line === y.line && x.col === y.col && x.end === y.end && x.end_col === y.end_col;
};
// Whether the offset `pos` stands in the part of the text in view.
const inSight = (view, pos) => view.visibleRanges.some((r) => pos >= r.from && pos <= r.to);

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

// `doc`, `fileUrl`: the document and where its bytes are read ("" for none
// here: the file pane); `phone`: a phone's layout, where lines wrap by
// default; `hidden`: the pane is closed, still mounted (display: none, which
// loses the scroll), so it shows its line again as it opens; `place` {line}
// where it opens, `onPlace` where it stands, `reportRef` read by the host
// before it leaves (App's captureScrollPos, navEntry); `mark` a line link's
// target {line, to, quote}, marked until Escape or a click away, which call
// `onMarkDone` (with `scrollOnly`, Back's return: scrolled to, not marked);
// `onReveal` the desktop's Show in folder, for the file pane it may hand
// over to.
// The highlights (docs/dev/documents.md "A range of a text file"):
// `regions` the page's ranges of this file (app/treeDerived.js
// pageHighlights under text_position, the surface's name for a document's
// placed highlights), `anchors` their comment anchors (commentAnchors),
// `flashId` the one a jump landed on; `commentMargin`, `marginRef`,
// `onMarginLost`, `scrollRef` as PdfViewer takes them (the margin's cards,
// whether a range's card has room, its loss, App's jump to a position);
// `onRegionJump(id, ctrl)`, `onRegionContext({id, x, y})`,
// `onRegionThread(id, el)` what a press on a range does, as a press on a
// PDF highlight; `onAnchor(position, quote, extras)` makes a range from a
// selection ({color, style, comment, highlighter, commentText}: App's
// finishSelection), returning its id; `onHighlightAction(id, action,
// value)` the bar over one the highlighter made (PdfViewer's; without it
// no bar); `onChatSelection(text, additive, {line, end, file})` a
// selection for the chat ("" clears); `moveMode` a range waits to be moved
// to the next selection (the popup offers Move here alone). `readOnly`: the
// ranges draw, no popup; `preview` (a tab group's view): the ranges alone.
// The changes of the page `pageId`'s file are drawn as `review` says (App's:
// "decide", "draw" on a page set to Reading, none for a viewer): decided
// here only with "decide" and not in a preview, else their buttons say who
// made them. `writable`: the file is a work folder's on this computer's
// server and the reader may edit it here (App's: the desktop app, an editor
// of the workspace, the page not set to Reading, the server's
// `vault.text_editor`): the view edits it once the server's read says it
// can be edited (documents/textSessions.js), not in a preview.
export default function TextViewer({ doc, fileUrl, pageId = "", phone = false, hidden = false, place = null, onPlace = null,
  reportRef = null, mark = null, onMarkDone = null, onReveal = null, readOnly = false, preview = false, review = null, writable = false, checkingAccess = false,
  regions = EMPTY, anchors = EMPTY, flashId = null, commentMargin = null, marginRef = null, onMarginLost = null, scrollRef = null,
  onRegionJump = null, onRegionContext = null, onRegionThread = null, onAnchor = null, onHighlightAction = null,
  onChatSelection = null, moveMode = false }) {
  const host = useRef(null);
  const viewRef = useRef(null);
  const [wrap, setWrap] = useState(phone);
  const keepLine = useRef(place?.line || 0); // the line to show once the text is in
  const standRef = useRef(place?.line || 0); // the top line as it last stood in view
  const hiddenRef = useRef(hidden);
  hiddenRef.current = hidden;
  // The top line, read off the view while it shows.
  const standing = () => {
    const v = viewRef.current;
    if (v && !hiddenRef.current) standRef.current = topLine(v);
    return standRef.current;
  };
  const compartments = useMemo(() => ({ lang: new Compartment(), wrap: new Compartment(), edit: new Compartment() }), []);
  const textScale = useTextScale();
  // What CodeMirror itself still says: a match announced to a screen reader
  // ("Current match. … on line 4."), a control character's title.
  const phrases = useMemo(() => ({
    "current match": t("Current match"), "on line": t("on line"), "Control character": t("Control character"),
  }), []);
  const [findBox, setFindBox] = useState(null); // Find's panel while it is open, FindPanel drawn into it

  const keepPlace = useCallback(() => {
    if (viewRef.current && !hiddenRef.current) keepLine.current = topLine(viewRef.current);
  }, []);
  const source = useTextSource({ doc, fileUrl, pageId, writable: writable && !preview && !readOnly,
    checkingAccess: checkingAccess && !preview, retain: !preview && !!review, keepPlace });
  const { load, read, readingAll, ready, whole, hash, stale, pending: unsaved, cutLines, session, live, editable, filePane, retry } = source;
  const liveRef = useRef(live);
  liveRef.current = live;
  const wholeFor = useRef(null); // the mark the whole file was read for, in this version
  useEffect(() => { wholeFor.current = null; }, [read]);

  const textRef = useRef("");
  textRef.current = live ? session.doc() : load.text ?? "";
  const [cm, setCm] = useState(null); // the view, for the layers drawn over it
  const updates = useMemo(() => new Set(), []); // what hears the view's updates (TextOverlay)
  const comparison = useFileComparison(source, cm, updates, doc.name);
  useFileFocus(cm, comparison.open, !!findBox);
  const showChoice = comparison.show;
  const [beside, setBeside] = useState(false); // the comment column stands
  // What a press on a range does (rangeEvents, below, reads the latest).
  const regionsRef = useRef(regions);
  regionsRef.current = regions;
  const rangeActs = useRef(null);
  rangeActs.current = { onRegionJump, onRegionContext, onRegionThread,
    carded: (id) => beside && (regionsRef.current.find((h) => h.id === id)?.threadCount || 0) > 0 };
  useEffect(() => {
    if (!ready || !host.current) return undefined;
    const view = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: textRef.current,
        extensions: [
          // `docTextContent`: the file's own text, where App's Undo is the
          // file's (not Find's row nor a comment's editor in the view)
          EditorView.contentAttributes.of({ class: "docTextContent", tabindex: "0", "aria-label": t("The file's text") }),
          lineNumbers(),
          highlightSpecialChars(),
          compartments.lang.of([]),
          compartments.wrap.of([]),
          lineMarkField,
          syntaxHighlighting(HLJS_CLASSES),
          search({ top: true, literal: true, createPanel: findPanelOf(setFindBox) }),
          keymap.of([...FIND_KEYS, { key: "Mod-a", run: selectAll }]),
          compartments.edit.of(READ_ONLY),
          EditorState.phrases.of(phrases),
          highlightField,
          diffField,
          pendingDiff(() => typingRef.current?.()),
          rangeEvents(rangeActs),
          EditorView.updateListener.of((u) => { for (const fn of updates) fn(u); }),
        ],
      }),
    });
    viewRef.current = view;
    setCm(view);
    textScale.ref(view.dom); // the whole editor: the text, Find's row and the comment column's band
    if (keepLine.current > 1) showLine(view, keepLine.current);
    keepLine.current = 0;
    return () => { textScale.ref(null); view.destroy(); viewRef.current = null; setCm(null); };
  }, [ready, compartments, phrases, textScale.ref, updates]);
  // A new text read-only is applied as the change from the text shown
  // (textEdit.js changesBetween), so the ranges and the hunks drawn are
  // mapped through it rather than dropped and drawn again; while editing,
  // the session's text is shown instead (below), and the text loaded only
  // says the file's size.
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view || !ready || live) return;
    const changes = changesBetween(view.state.doc, load.text);
    if (changes.empty) return;
    receiveText(view, changes);
    if (keepLine.current > 1) showLine(view, keepLine.current);
    keepLine.current = 0;
  }, [ready, load.text, live]);
  // The session can still hold unsaved work after a refusal. Keep that
  // text on screen even when the user can no longer edit it.
  useLayoutEffect(() => {
    if (!cm) return undefined;
    cm.dispatch({ effects: compartments.edit.reconfigure(editable ? EDITABLE : READ_ONLY) });
    if (!live) return undefined;
    const changes = changesBetween(cm.state.doc, session.doc());
    receiveText(cm, changes);
    if (!editable) return undefined;
    const sink = { apply: (incoming, options) => receiveText(cm, incoming, options), review: showChoice };
    const typed = (u) => {
      for (const tr of u.transactions) if (tr.docChanged && !tr.annotation(sessionEdit)) session.edit(tr.changes, sink);
    };
    updates.add(typed);
    const detach = session.attach(sink);
    const start = () => session.composition(sink, true);
    const end = () => session.composition(sink, false);
    const content = cm.contentDOM;
    content.addEventListener("compositionstart", start, true);
    content.addEventListener("compositionend", end);
    content.addEventListener("blur", end);
    const unregister = registerFileEditor(cm, pageId, updates);
    return () => {
      content.removeEventListener("compositionstart", start, true);
      content.removeEventListener("compositionend", end);
      content.removeEventListener("blur", end);
      updates.delete(typed);
      detach();
      unregister();
    };
  }, [cm, live, editable, session, updates, compartments, showChoice, pageId]);
  useEffect(() => {
    viewRef.current?.dispatch({ effects: compartments.wrap.reconfigure(wrap ? EditorView.lineWrapping : []) });
  }, [wrap, ready, compartments]);

  // The ranges drawn (textMarks.js): again as they, the active card or the
  // flash change; a new text or the typing moves them with their text. One
  // the server measured on another version than the text shown keeps where
  // it was drawn, or reads pending.
  // While a new version's text is on its way (`stale`) the popup makes no
  // range: its lines would be the old text's, stamped as the new one's.
  // While editing, the version shown is the session's base, and the
  // popup and the chat take no selection while the text differs from it
  // (`unsaved`): its lines would be the typing's, stamped as the saved
  // version's. The lines the display cut short do not apply to the
  // session's text, which has none.
  const hashRef = useRef(hash);
  hashRef.current = hash;
  // What the decorations are measured on while the typing is not saved:
  // the base's text and the typing since, read when an input is given
  // (the session and the view hold the same text then).
  const onTyping = () => {
    const base = live ? session?.base() : null;
    return base ? { base: base.text, local: session.local() } : null;
  };
  const target = commentMargin?.target || null;
  const activeId = target && (target.compose || (regions.find((h) => h.id === target.blockId)?.threadCount || 0) > 0) ? target.blockId : null;
  const [flash, setFlash] = useFleeting(FLASH_MS); // {id}: a jump's
  const flashing = flash?.id || flashId || null;
  useLayoutEffect(() => {
    cm?.dispatch({ effects: setHighlights.of({ highlights: regions, active: activeId, flash: flashing, fileHash: hash, ...onTyping() }) });
  }, [cm, regions, activeId, flashing, hash]);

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
  const typingRef = useRef(null);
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

  // App's jump to a range (`scrollRef`: a thread opened, a row's dot): its
  // first line brought into view, centred, unless it is in view already,
  // and flashed. Asked before this version's text is in, while the pane is
  // closed, or past the head read so far (the whole file read first), it
  // waits and runs once the text is there; never on a timer.
  const loadRef = useRef(load);
  loadRef.current = load;
  const pendingJump = useRef(null);
  const jump = useCallback((position) => {
    const view = viewRef.current, got = loadRef.current, span = textSpan(position);
    if (!span) return;
    if (!view || (!liveRef.current && (got.status !== "ready" || got.url !== fileUrl)) || hiddenRef.current) {
      pendingJump.current = position;
      return;
    }
    if (!liveRef.current && span.line > view.state.doc.lines && !got.whole && !got.tooLarge) {
      pendingJump.current = position;
      read(true);
      return;
    }
    // where its range is drawn now (moved by the typing or a new version),
    // else where its position says
    const hit = regionsRef.current.find((h) => sameSpan(h.position, position));
    const at = (hit && highlightPlaces(view.state).get(hit.id)) || rangeOf(view.state.doc, position);
    if (!at) return;
    if (!inSight(view, at.from)) view.dispatch({ effects: EditorView.scrollIntoView(at.from, { y: "center" }) });
    if (hit) setFlash({ id: hit.id });
  }, [fileUrl, read]);
  useEffect(() => {
    if (!scrollRef) return undefined;
    scrollRef.current = (arg) => jump(arg?.position);
    return () => { scrollRef.current = null; };
  }, [scrollRef, jump]);
  useEffect(() => {
    const position = pendingJump.current;
    if (!position || !cm || !ready || hidden || (!live && load.url !== fileUrl)) return;
    pendingJump.current = null;
    jump(position);
  }, [cm, ready, hidden, live, load.text, load.url, fileUrl, jump]);
  // A flash from App (a row's dot, a deep link): its range brought into
  // view when it is not.
  useEffect(() => {
    const h = flashId && regionsRef.current.find((x) => x.id === flashId);
    const at = h && cm ? highlightPlaces(cm.state).get(h.id) || rangeOf(cm.state.doc, h.position) : null;
    if (at && !hiddenRef.current && !inSight(cm, at.from)) cm.dispatch({ effects: EditorView.scrollIntoView(at.from, { y: "center" }) });
  }, [flashId, cm]);

  // The selection in the colour the armed text highlighter will give it
  // (markStyle.js selectionTint, as over the PDF's text).
  const markTools = useMarkTools();
  const armed = markTools.armedId ? markTools.presets.find((p) => p.id === markTools.armedId) : null;
  const tint = !readOnly && !preview && onAnchor && !moveMode && !stale && !unsaved ? selectionTint(armed) : "";

  // The language, by the registry's word: a grammar's chunk fetched on first
  // use; a chunk that fails to come (a deploy under an open tab) leaves the
  // text plain. The bar names it as the Format column does (formatLabel).
  const language = codeLanguageName(doc);
  useEffect(() => {
    if (!ready) return undefined;
    let on = true;
    loadLanguage(language).then((support) => {
      if (on) viewRef.current?.dispatch({ effects: compartments.lang.reconfigure(support || []) });
    }, (err) => { console.warn("Could not load the language's grammar; the text shows plain.", err); });
    return () => { on = false; };
  }, [language, ready, compartments]);

  // Where it stands: reported as it scrolls and when the host asks, the
  // line it last showed while the pane is closed; shown again as it opens.
  const onPlaceRef = useRef(onPlace);
  onPlaceRef.current = onPlace;
  useEffect(() => {
    const view = viewRef.current;
    const report = () => { if (viewRef.current && onPlaceRef.current) onPlaceRef.current({ line: standing() || 1 }); };
    if (reportRef) reportRef.current = report;
    if (!view) return undefined;
    const el = view.scrollDOM;
    let raf = 0;
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; report(); }); };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => { el.removeEventListener("scroll", onScroll); cancelAnimationFrame(raf); if (reportRef) reportRef.current = noop; };
  }, [ready, reportRef]);
  const wasHidden = useRef(hidden);
  useEffect(() => {
    const shown = wasHidden.current && !hidden;
    wasHidden.current = hidden;
    const v = viewRef.current;
    if (shown && v && standRef.current > 1) showLine(v, standRef.current);
  }, [hidden]);

  // A line link's lines: once this file's text is in and the pane shows,
  // placed (textMark.js), scrolled to once (a line centred, a range from its
  // top) and marked, the notice saying where; a line or quote past what is
  // loaded reads the whole file first (again in a new version), and only
  // then is a line past the end. A new version of the file, or the whole
  // file read for the mark, places it again without scrolling; pressing
  // Show all ends it, as any press outside the marked lines does. Back's
  // return (`scrollOnly`) scrolls to its line and ends at once. The mark
  // ends too when the view goes (the reader left the page) or hands over
  // to the file pane, which marks nothing.
  const onMarkDoneRef = useRef(onMarkDone);
  onMarkDoneRef.current = onMarkDone;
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

  if (filePane) return <FilePane doc={doc} fileUrl={fileUrl} onReveal={onReveal} onRetry={retry} />;
  const style = { ...textScale.style, "--doc-margin-w": `${MARGIN_W}px`, ...(tint ? { "--selection-color": tint } : null) };
  // Ctrl+F also belongs to the file while its controls hold focus.
  const findInFile = (event) => {
    if (cm && !event.defaultPrevented && !composing(event) && chordFromEvent(event) === "Mod-f") {
      event.preventDefault();
      event.stopPropagation();
      openSearchPanel(cm);
    }
  };
  const pane = (
    <div className={`docTextView ec-root${beside ? " withMargin" : ""}${tint ? " tinted" : ""}`} style={style} onKeyDown={findInFile}
      data-page-id={pageId || undefined}>
      <TextFileBar doc={doc} fileUrl={fileUrl} source={source} view={cm} updates={updates} wrap={wrap} onWrap={() => setWrap(!wrap)}
        findOpen={!!findBox} comparison={comparison} review={review} pageId={pageId} decide={decide} nav={nav} onDecided={backToText} />
      {ready ? (
        <div className={`docMarkNotice${marked?.shown || hunkNote ? "" : " srOnly"}`} role="status" aria-live="polite">
          {marked?.text || hunkNote}
        </div>
      ) : null}
      <div className="docTextBody">
        {textScale.badge}
        {ready ? null : <div className="docViewHint loadingHint">{t("Loading…")}</div>}
        <div className="docTextHost" ref={host} aria-busy={!ready || undefined} />
      </div>
      {comparison.panel}
      {ready && !whole ? (
        <div className="docTextFoot">
          {load.tooLarge ? t("Too large to show here. Download it to read it all.") : (
            <>
              <span>{load.size == null ? t("Showing the first {shown}", { shown: fmtBytes(load.read) })
                : t("Showing the first {shown} of {size}", { shown: fmtBytes(load.read), size: fmtBytes(load.size) })}</span>
              <button type="button" className="uiBtn sm" disabled={readingAll} onClick={() => read(true)}>
                <MorphText>{readingAll ? t("Loading…") : t("Show all")}</MorphText>
              </button>
            </>
          )}
        </div>
      ) : null}
      {cm && !preview ? (
        <>
          <TextTip view={cm} hash={hash} cutLines={cutLines} file={doc.name} highlights={regions} moveMode={moveMode}
            onAnchor={readOnly || stale || unsaved ? null : onAnchor} onHighlightAction={readOnly ? null : onHighlightAction}
            onChatSelection={stale || unsaved ? null : onChatSelection} />
          <TextOverlay view={cm} updates={updates} phone={phone} regions={regions} anchors={anchors} commentMargin={commentMargin}
            marginRef={marginRef} onMarginLost={onMarginLost} onRegionJump={onRegionJump} onRegionContext={onRegionContext}
            onRegionThread={onRegionThread} onBeside={setBeside} />
        </>
      ) : null}
      {cm && findBox ? createPortal(<FindPanel view={cm} updates={updates} />, findBox) : null}
      {cm ? [...headsRef.current].map(([key, el]) => {
        if (key.startsWith(LIVE)) {
          return createPortal(<ReviewButtons change={nav.pendingChange(key)} decide={decide} onDecided={backToText} actions={nav.actionsFor(key)} />, el, key);
        }
        const change = byKey.get(key);
        return change ? createPortal(<ReviewButtons change={change} decide={decide} onDecided={backToText} />, el, key) : null;
      }) : null}
    </div>
  );
  return <>{pane}{editable && cm ? <FilePosition view={cm} updates={updates} /> : null}</>;
}

// A press on a range drawn in the text (textMarks.js), read through `acts`
// (a ref of the viewer's handlers): a click jumps to it as a press on a PDF
// highlight does, and makes its card the active one when it has a card; a
// right-click or a held finger opens its menu (shared/ui/press.js
// menuPress); a press on a lost range's tag is the tag's and starts no
// selection. A click that ends a selection is the selection's. Presses on
// the cards, the badges and the popup never reach these: CodeMirror hears
// its content alone.
function rangeEvents(acts) {
  const menuAt = (view, e) => {
    const open = acts.current.onRegionContext;
    const hit = open ? highlightOfEvent(view, e) : null;
    return hit ? menuPress((ev) => { ev.preventDefault(); open({ id: hit.id, x: ev.clientX, y: ev.clientY }); }) : null;
  };
  return EditorView.domEventHandlers({
    mousedown: (e) => !!e.target.closest?.(".docHlLost"),
    click: (e, view) => {
      const { onRegionJump, onRegionThread, carded } = acts.current;
      if (e.button !== 0 || !onRegionJump || inCode(window.getSelection(), view.dom)) return false;
      const hit = highlightOfEvent(view, e);
      if (!hit) return false;
      onRegionJump(hit.id, e.ctrlKey || e.metaKey);
      if (carded(hit.id) && hit.el) onRegionThread?.(hit.id, hit.el);
      return true;
    },
    contextmenu: (e, view) => {
      const press = menuAt(view, e);
      if (!press) return false;
      press.onContextMenu(e);
      return true;
    },
    pointerdown: (e, view) => {
      menuAt(view, e)?.onPointerDown(e);
      return false;
    },
  });
}
