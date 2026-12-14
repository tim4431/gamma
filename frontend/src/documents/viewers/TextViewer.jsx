// The code view (docs/dev/documents.md "Viewers"): a text document read
// in a read-only CodeMirror view, coloured in the notes' code palette by the
// registry's language (codeLanguages.js, each grammar fetched on first use
// from @codemirror/language-data), with line numbers, Find (CodeMirror's
// search, its panel the app's find row at the top: FindPanel.jsx), Wrap,
// Download and Ctrl+wheel text size. The file's head comes first
// (textLoad.js: one Range request), the rest on Show all;
// a new version of the file (a new fileUrl) reloads and keeps the top line.
// A line link opens it at its lines, marked (textMark.js). The page's
// highlights of the file (text_position) are drawn over its text
// (textMarks.js: a mark, a lost one's tag, the line cue), a selection makes
// one through the popup (TextTip.jsx) and reaches the chat, and their
// comment cards stand in a column beside the text, or their badges at their
// ends (TextOverlay.jsx); a new version of the file draws them where the
// server placed them again, the client never placing one itself. Open
// changes to the file (agent and external edits, a person's typing,
// chat/noteReview.js type "file") are drawn as git draws them, each with
// its Accept and Reject (textDiff.js, editor/ReviewButtons.jsx), where the
// server measured them on the version shown, and the bar's strip counts
// them, steps through them and decides them all (FileReviewStrip.jsx); a
// jump to one (`mark` of kind "hunk") waits for it. A new version is
// applied as the change from the text shown (textEdit.js), so what is
// drawn moves with its text. A work folder's text file on this computer
// is edited here where the reader may (`writable`): the page's save owner
// (documents/textSessions.js) reads it, saves the typing and lays each new
// version under the typing not saved yet.
// A file that is binary after all, or whose bytes are elsewhere, hands over
// to the file pane. The CodeMirror packages the view brings are imported here and
// in its Find row alone, so they come in this chunk, which imports nothing
// of pdf.js (DocumentPane.jsx).
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Compartment, EditorState, StateEffect, StateField, Transaction } from "@codemirror/state";
import { Decoration, EditorView, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers } from "@codemirror/view";
import { defaultKeymap, history, indentWithTab, selectAll } from "@codemirror/commands";
import { LanguageDescription, bracketMatching, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { gotoLine, openSearchPanel, search, searchKeymap } from "@codemirror/search";
import FindPanel, { findPanelOf } from "./FindPanel.jsx";
import { HLJS_CLASSES } from "./hljsTags.js";
import { cutLinesOf, loadText } from "./textLoad.js";
import { placeMark } from "./textMark.js";
import { rangeOf, toCodePoints } from "./textAnchors.js";
import { MARGIN_W, highlightField, highlightOfEvent, highlightPlaces, inCode, setHighlights } from "./textMarks.js";
import { diffField, drawsOn, hunkAt, setDiff } from "./textDiff.js";
import { changesBetween, fileHistory, freshHistory } from "./textEdit.js";
import FileReviewStrip from "./FileReviewStrip.jsx";
import { registerFileEditor, remoteEdit, textSession, useTextSession } from "../textSessions.js";
import TextTip from "./TextTip.jsx";
import TextOverlay from "./TextOverlay.jsx";
import { FilePane } from "./FileViews.jsx";
import { codeLanguageName } from "../codeLanguages.js";
import { fileHash } from "../pageDocument.js";
import { formatLabel } from "../../library/libraryUtils.js";
import { useMarkTools } from "../../pdf/MarkTools.jsx";
import { useFileChanges, useWatchPage } from "../../chat/noteReview.js";
import { ReviewButtons } from "../../editor/ReviewButtons.jsx";
import { textSpan } from "../../shared/model/blockModel.js";
import { selectionTint } from "../../shared/model/markStyle.js";
import { useTextScale } from "../../shared/ui/Widgets";
import { MorphText } from "../../shared/ui/MotionWidgets";
import { menuPress } from "../../shared/ui/press.js";
import { CheckIcon, DownloadIcon, SearchIcon, WrapTextIcon } from "../../shared/ui/Icons";
import { chordLabel } from "../../shared/lib/hotkeys.js";
import { saveBlob, saveLinkClick } from "../../shared/lib/saveFile.js";
import { fmtBytes } from "../../shared/lib/format.js";
import { t, tn } from "../../shared/i18n/i18n.js";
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
// it: textSessions.js stepFileHistory), the default keys and Tab to indent.
const READ_ONLY = [EditorState.readOnly.of(true), EditorView.editable.of(false)];
const EDITABLE = [
  fileHistory.of(history()), keymap.of([...defaultKeymap, indentWithTab,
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
// What the view is given that is no typing of the person's: a new version
// of the file, kept out of the undo history, which then starts afresh
// (textEdit.js freshHistory: an undo kept across it could put back text
// the new version already holds).
const REMOTE = [remoteEdit.of(true), Transaction.addToHistory.of(false)];
const takeRemote = (view, changes) => {
  if (!changes.empty) view.dispatch({ changes, annotations: REMOTE });
  for (const spec of freshHistory()) view.dispatch(spec);
};
// CodeMirror's search keys but Go to line, whose dialog is CodeMirror's own
// field and buttons, not the app's.
const FIND_KEYS = searchKeymap.filter((b) => b.run !== gotoLine);
const sameSpan = (a, b) => {
  const x = textSpan(a), y = textSpan(b);
  return !!x && !!y && x.line === y.line && x.col === y.col && x.end === y.end && x.end_col === y.end_col;
};
// Whether the offset `pos` stands in the part of the text in view.
const inSight = (view, pos) => view.visibleRanges.some((r) => pos >= r.from && pos <= r.to);

// Read from the document on screen even when the display request is
// still in flight. Only the position readout updates as the caret moves.
function useFileSnapshot(updates, snapshot) {
  const subscribe = useCallback((notify) => {
    const moved = (u) => { if (u.docChanged || u.selectionSet) notify(); };
    updates.add(moved);
    return () => { updates.delete(moved); };
  }, [updates]);
  return useSyncExternalStore(subscribe, snapshot);
}

function FileMeta({ view, updates, size }) {
  const lines = useFileSnapshot(updates, () => view.state.doc.lines);
  return <span className="docTextMeta">{tn("{n} line", "{n} lines", lines)}{size != null ? ` · ${fmtBytes(size)}` : ""}</span>;
}

// Count columns as the file's highlights do, displayed from one like the
// line numbers.
function FilePosition({ view, updates }) {
  const state = useFileSnapshot(updates, () => view.state);
  const head = state.selection.main.head;
  const line = state.doc.lineAt(head);
  const column = toCodePoints(line.text, head - line.from) + 1;
  return <span className="docTextPosition">{t("Ln {line}, Col {column}", { line: line.number, column })}</span>;
}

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
  reportRef = null, mark = null, onMarkDone = null, onReveal = null, readOnly = false, preview = false, review = null, writable = false,
  regions = EMPTY, anchors = EMPTY, flashId = null, commentMargin = null, marginRef = null, onMarginLost = null, scrollRef = null,
  onRegionJump = null, onRegionContext = null, onRegionThread = null, onAnchor = null, onHighlightAction = null,
  onChatSelection = null, moveMode = false }) {
  const host = useRef(null);
  const viewRef = useRef(null);
  const [wrap, setWrap] = useState(phone);
  // {status: "loading" | "ready" | "binary" | "gone", text, bad, cut, size, read, whole, tooLarge}
  const [load, setLoad] = useState({ status: "loading" });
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

  // The file's head, again for a new version of the file, which keeps the
  // top line; Show all reads the rest. One read at a time: a new one (a new
  // version, Show all) cancels the one under way. A new version is read
  // whole again for a mark past its head (`wholeFor`, below). The text
  // keeps the stem of the version it is (`hash`): until a new version's
  // text is in, the view shows the old one's, which the ranges are drawn
  // and measured against.
  const readCtl = useRef(null);
  const wholeFor = useRef(null); // the mark the whole file was read for, in this version
  const docHash = fileHash(doc);
  const [readingAll, setReadingAll] = useState(false); // a whole read under way: Show all says Loading…

  // Editing (docs/dev/documents.md "Editing a work folder's text file"):
  // the page's save owner, which outlives the view, read once to edit (its
  // text and hash from one read of the disk, never the text loaded to show),
  // read again for each new version the page names (`docHash`), and poked
  // as the view comes back, which lets a save refused meanwhile try again.
  // The view holds it while mounted (`hold`), so it is never let go while
  // shown, whether it edits or not (a version that cannot be edited).
  // While it edits (`live`) the view shows its text, typing goes to it, and
  // what it takes in arrives as change sets; the version the view shows is
  // its base, the drawings measured on it and mapped through the typing.
  const editing = writable && !preview && !!pageId && !!fileUrl;
  const session = useMemo(() => (editing ? textSession(pageId) : null), [editing, pageId]);
  const saving = useTextSession(session);
  const live = !!saving?.editable && saving.phase === "ready";
  const liveRef = useRef(live);
  liveRef.current = live;
  useEffect(() => {
    if (!session) return undefined;
    const letGo = session.hold();
    session.open();
    session.poke();
    return letGo;
  }, [session]);
  const seenHash = useRef(docHash);
  useEffect(() => {
    if (seenHash.current === docHash) return;
    seenHash.current = docHash;
    session?.refresh();
  }, [session, docHash]);

  const read = useCallback((whole) => {
    readCtl.current?.abort();
    const ctl = new AbortController();
    readCtl.current = ctl;
    setReadingAll(whole);
    if (viewRef.current) keepLine.current = standing();
    loadText(fileUrl, { whole, signal: ctl.signal }).then((got) => {
      if (ctl.signal.aborted) return;
      setReadingAll(false);
      setLoad(got.binary ? { status: "binary" } : { status: "ready", ...got, url: fileUrl, hash: docHash });
    }, (err) => {
      if (ctl.signal.aborted) return;
      setReadingAll(false);
      if (err?.tooLarge) setLoad((prev) => ({ ...prev, tooLarge: true }));
      else setLoad({ status: "gone", httpStatus: err?.status || 0 });
    });
  }, [fileUrl, docHash]);
  useEffect(() => {
    wholeFor.current = null;
    if (fileUrl) read(false);
    return () => readCtl.current?.abort();
  }, [read, fileUrl]);

  // The view, once the first text is in, opened at the kept line; later
  // texts (Show all, a new version) replace the document and keep it, the
  // marked lines placed on the new text again (below).
  // The edit session reads the whole file independently. A pending or
  // failed request for the display copy must never hide that text.
  const ready = live || load.status === "ready";
  const whole = live || load.whole;
  const textRef = useRef("");
  textRef.current = live ? session.doc() : load.text ?? "";
  const [cm, setCm] = useState(null); // the view, for the layers drawn over it
  const updates = useMemo(() => new Set(), []); // what hears the view's updates (TextOverlay)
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
    view.dispatch({ changes, annotations: REMOTE });
    if (keepLine.current > 1) showLine(view, keepLine.current);
    keepLine.current = 0;
  }, [ready, load.text, live]);
  // Editing: the view takes the session's text (the change from what it
  // shows) and becomes editable; the person's transactions go to the
  // session, and what it takes in comes back as remote ones; the app's
  // Undo and Redo reach its history while it has the focus. Read-only
  // again once the session stops editing (the page set to Reading, a
  // version that cannot be edited), the text loaded shown again (above).
  useLayoutEffect(() => {
    const view = cm;
    if (!view || !live || !session) return undefined;
    view.dispatch({ effects: compartments.edit.reconfigure(EDITABLE) });
    takeRemote(view, changesBetween(view.state.doc, session.doc()));
    const typed = (u) => {
      for (const tr of u.transactions) if (tr.docChanged && !tr.annotation(remoteEdit)) session.edit(tr.changes);
    };
    updates.add(typed);
    const detach = session.attach({ apply: (changes) => takeRemote(view, changes) });
    const unregister = registerFileEditor(view);
    return () => { updates.delete(typed); detach(); unregister(); };
  }, [cm, live, session, updates, compartments]);
  useLayoutEffect(() => {
    if (!live) cm?.dispatch({ effects: compartments.edit.reconfigure(READ_ONLY) });
  }, [cm, live, compartments]);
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
  const hash = live ? saving.hash : ready ? load.hash || "" : "";
  const stale = ready && !live && load.url !== fileUrl;
  const unsaved = live && saving.dirty;
  const hashRef = useRef(hash);
  hashRef.current = hash;
  const cutLines = useMemo(() => (ready && !live ? cutLinesOf(load.text) : null), [ready, live, load.text]);
  // What the decorations are measured on while the typing is not saved:
  // the base's text and the typing since, read when an input is given
  // (the session and the view hold the same text then).
  const onTyping = () => {
    const base = live ? session?.base() : null;
    return base ? { base: base.text, local: session.local() } : null;
  };
  const target = commentMargin?.target || null;
  const activeId = target && (target.compose || (regions.find((h) => h.id === target.blockId)?.threadCount || 0) > 0) ? target.blockId : null;
  const [flash, setFlash] = useState(null); // {id, nonce}: a jump's
  useEffect(() => {
    if (!flash) return undefined;
    const timer = setTimeout(() => setFlash(null), FLASH_MS);
    return () => clearTimeout(timer);
  }, [flash]);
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
  const headsRef = useRef(new Map()); // a hunk's key → its head's element, while it is drawn
  const [, setHeadsSeen] = useState(0);
  const onHead = useCallback((key, el, was) => {
    const heads = headsRef.current;
    if (el) heads.set(key, el);
    else if (heads.get(key) === was) heads.delete(key);
    else return;
    queueMicrotask(() => setHeadsSeen((n) => n + 1)); // the widgets are drawn inside CodeMirror's update
  }, []);
  const [hunkFlash, setHunkFlash] = useState(null);
  const focusHunk = useRef(""); // the hunk a jump landed on, whose ✓ takes the focus once its buttons are drawn
  useEffect(() => {
    if (!hunkFlash) return undefined;
    const timer = setTimeout(() => { setHunkFlash(null); focusHunk.current = ""; }, FLASH_MS);
    return () => clearTimeout(timer);
  }, [hunkFlash]);
  useLayoutEffect(() => {
    cm?.dispatch({ effects: setDiff.of({ changes: fileChanges, fileHash: hash, flash: hunkFlash, onHead, ...onTyping() }) });
  }, [cm, fileChanges, hash, hunkFlash, onHead]);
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
    if (hit) setFlash({ id: hit.id, nonce: Date.now() });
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
  const tint = !readOnly && !preview && onAnchor && !moveMode && !unsaved ? selectionTint(armed) : "";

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
  const filePane = !fileUrl || (!live && (load.status === "binary" || load.status === "gone"));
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
  // version: textDiff.js hunkAt), centred, flashed, its ✓ given the focus,
  // and the jump ends; until then it waits (the page's changes read, the
  // version the server measured it on shown). One the server could not
  // measure on the version shown (`unplaced`: the file went past 1 MiB or
  // stopped being UTF-8) is drawn nowhere: the jump ends at once and says
  // so; the strip lists it.
  const [hunkNote, setHunkNote] = useState("");
  const landOnHunk = useCallback((change) => {
    const view = viewRef.current;
    if (!view) return false;
    const doc = view.state.doc;
    const at = hunkAt(view.state, change.blockId);
    if (at == null && !drawsOn(change, hashRef.current)) return false;
    const pos = at ?? doc.line(Math.min(Math.max(change.line, 1), doc.lines)).from;
    view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: "center" }) });
    setHunkFlash(change.blockId);
    setHunkNote("");
    focusHunk.current = change.blockId;
    return true;
  }, []);
  useEffect(() => {
    const key = focusHunk.current;
    const head = key ? headsRef.current.get(key) : null;
    if (!head) return;
    head.querySelector(".reviewAccept")?.focus({ preventScroll: true });
    focusHunk.current = "";
  });
  useEffect(() => {
    if (mark?.kind !== "hunk" || !cm || !ready || hidden) return;
    const change = byKey.get(mark.change);
    if (!change) return;
    if (change.unplaced && change.unplaced === hash) {
      setHunkNote(t("This suggestion can't be shown on this version of the file. It is listed under the bar, where you can decide it."));
      onMarkDoneRef.current?.(mark);
      return;
    }
    if (landOnHunk(change)) onMarkDoneRef.current?.(mark);
  }, [mark, cm, ready, hidden, byKey, hash, landOnHunk]);
  useEffect(() => { setHunkNote(""); }, [pageId]);
  useEffect(() => {
    if (!hunkNote) return undefined;
    const timer = setTimeout(() => setHunkNote(""), NOTE_MS);
    return () => clearTimeout(timer);
  }, [hunkNote]);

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

  // A read that failed but for a 404 (the bytes elsewhere: the file pane's
  // own sentence) offers Try again, which reads the head again.
  const retry = load.status === "gone" && load.httpStatus !== 404 && fileUrl
    ? () => { setLoad({ status: "loading" }); read(false); } : null;
  if (filePane) return <FilePane doc={doc} fileUrl={fileUrl} onReveal={onReveal} onRetry={retry} />;
  // The stored bytes may still describe an older version. Offer the
  // text on screen even if a save is waiting or was refused.
  const downloadText = live && (session.hasPending() || hash !== docHash);
  const size = downloadText || load.hash !== hash ? null : load.size;
  const word = formatLabel(doc);
  // The save's standing in the bar while editing (Saved, Saving…), and
  // below it why a save waits or was refused, or why the file is
  // read-only here though the reader may edit it.
  const saveWord = live ? (saving.status === "saved" ? t("Saved") : ["pending", "saving"].includes(saving.status) ? t("Saving…") : "") : "";
  const saveNote = !session ? "" : ["waiting", "refused", "reading"].includes(saving?.status) ? saving.note
    : saving?.phase === "readonly" ? t("Read-only here: {reason}", { reason: saving.reason })
      : saving?.phase === "error" ? t("Could not read the file: {message}", { message: saving.reason }) : "";
  const style = { ...textScale.style, "--doc-margin-w": `${MARGIN_W}px`, ...(tint ? { "--selection-color": tint } : null) };
  const pane = (
    <div className={`docTextView${beside ? " withMargin" : ""}${tint ? " tinted" : ""}`} style={style}>
      <div className="docTextBar">
        <span className="docTextLang">{word}</span>
        {ready && cm ? <FileMeta view={cm} updates={updates} size={size} /> : null}
        {saveWord ? (
          <span className="docTextMeta docTextSave" role="status" aria-live="polite">
            {saving.status === "saved" ? <CheckIcon size={14} aria-hidden="true" /> : null}
            {saveWord}
          </span>
        ) : null}
        {review && pageId && cm ? <FileReviewStrip pageId={pageId} decide={decide} shownHash={hash} onJump={landOnHunk} /> : null}
        <div className="docTextActions">
          <button type="button" className={`uiBtn sm ${wrap ? "on" : "ghost"}`} aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
            <WrapTextIcon size={14} /> {t("Wrap")}
          </button>
          <button type="button" className="uiBtn sm ghost" disabled={!ready} title={t("{label} ({hint})", { label: t("Find"), hint: chordLabel("Mod-f") })}
            onClick={() => { const v = viewRef.current; if (v) { openSearchPanel(v); } }}>
            <SearchIcon size={14} /> {t("Find")}
          </button>
          {downloadText ? (
            <button type="button" className="uiBtn sm ghost" title={t("Download current text (UTF-8, LF)")}
              onClick={() => saveBlob(new Blob([session.doc().toString()], { type: "text/plain;charset=utf-8" }), doc.name)}>
              <DownloadIcon size={14} /> {t("Download")}
            </button>
          ) : (
            <a className="uiBtn sm ghost" href={fileUrl} download={doc.name} onClick={saveLinkClick(fileUrl, doc.name)}>
              <DownloadIcon size={14} /> {t("Download")}
            </a>
          )}
        </div>
      </div>
      {ready && load.bad && !live ? <div className="docTextNote" role="note">{t("Some bytes are not UTF-8 and show as �.")}</div> : null}
      {saveNote ? <div className="docTextNote" role="status">{saveNote}</div> : null}
      {live && saving.restore ? (
        <div className="docTextNote" role="alert">
          {t("This file has edits from an earlier session that were not saved.")}{" "}
          <button type="button" className="uiBtn sm" onClick={() => session.restoreDraft()}>{t("Restore unsaved edits")}</button>{" "}
          <button type="button" className="uiBtn sm ghost" onClick={() => session.discardDraft()}>{t("Discard")}</button>
        </div>
      ) : null}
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
      {ready && !whole ? (
        <div className="docTextFoot">
          {load.tooLarge ? t("Too large to show here. Download it to read it all.") : (
            <>
              <span>{t("Showing the first {shown} of {size}", { shown: fmtBytes(load.read), size: fmtBytes(load.size ?? load.read) })}</span>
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
            onChatSelection={unsaved ? null : onChatSelection} />
          <TextOverlay view={cm} updates={updates} phone={phone} regions={regions} anchors={anchors} commentMargin={commentMargin}
            marginRef={marginRef} onMarginLost={onMarginLost} onRegionJump={onRegionJump} onRegionContext={onRegionContext}
            onRegionThread={onRegionThread} onBeside={setBeside} />
        </>
      ) : null}
      {cm && findBox ? createPortal(<FindPanel view={cm} updates={updates} />, findBox) : null}
      {cm ? [...headsRef.current].map(([key, el]) => {
        const change = byKey.get(key);
        return change ? createPortal(<ReviewButtons change={change} decide={decide} />, el, key) : null;
      }) : null}
    </div>
  );
  return <>{pane}{live && cm ? <FilePosition view={cm} updates={updates} /> : null}</>;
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
