// The block editor: a single CodeMirror 6 instance (only the block being
// edited mounts one) that mimics the old textarea's API so blockTree keeps
// its key handling, [[ref]] popup and LaTeX autocomplete untouched, and draws
// the note as it reads, Notion/Obsidian-style (liveRender.js with the notes'
// Markdown, noteWidgets.js noteMarkdown): a closed $...$ / $$...$$ span (or a
// [[block-ref]]) whose text the caret is NOT touching renders in place;
// moving the caret into it (arrow keys, or clicking the rendered chip)
// expands it back to source.
import React, { useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Annotation, Compartment, EditorState, Prec, StateEffect, StateField, Transaction } from "@codemirror/state";
import {
  Decoration, EditorView, WidgetType, keymap,
  placeholder as cmPlaceholder,
} from "@codemirror/view";
import { history, historyKeymap, redo, standardKeymap, undo } from "@codemirror/commands";
import { findMathAtCursor } from "./LatexEditor";
import { editBarSpace, editBarTop } from "./EditBar";
import { emptyLeftPair, escapedAt, leftDelimiterEdit, rightDelimiterAt } from "./latexInput";
import { codeMarksAt, codePaste, fenceInnerAt } from "./fences.js";
import { formulaPress, liveRender, mathPieceAt, pointerIsDown, refreshLive } from "./liveRender.js";
import { OBJECT_DRAG_TYPE, noteMarkdown } from "./noteWidgets.js";
import { setLinkCardHost } from "./linkCardHost.js";
import { pasteLinkOver, useEditorLinkCard } from "./editorLinks.jsx";
import { pasteMath } from "./pasteMath.js";
import { copiedText, isSourceCopy, sourceCopied } from "./sourceCopy.js";
import { BLOCKS_TYPE } from "./blockClipboard.js";
import { KeybindingsContext, commandById } from "../app/commands.js";
import { dispatch as dispatchHotkey } from "../shared/lib/hotkeys.js";
import { BLOCK_COMMANDS, GROUP_FORMAT } from "./blockCommands.js";
import SelectionToolbar from "./SelectionToolbar";
import { useSelectionToolbar } from "./useSelectionToolbar.js";
import { scrollingAncestor } from "../shared/lib/scroller.js";
import { personColor } from "../collaboration/personColor.js";

// --- other people's carets ------------------------------------------------
// The peers editing THIS block (collab.js presence: {client, rev, anchor,
// head, name}) render as a caret in the person's colour (personColor.js)
// with a name tag, plus a tinted selection. A StateField keyed by peer: a peer whose `rev` changed
// (a new caret report — standalone, or riding on its batch) is placed fresh
// from its offsets, in the text of the transaction that carries the effect
// (the batch's text change comes in the same render, and runs first); the
// others keep their carets mapped through every change, so a remote caret
// stays put while we type and someone else's edit shifts it correctly.
const setRemoteCursors = StateEffect.define();

class RemoteCaretWidget extends WidgetType {
  constructor(name) {
    super();
    this.name = name;
  }
  eq(other) { return other.name === this.name; }
  toDOM() {
    const span = document.createElement("span");
    span.className = `cmRemoteCaret peer-${personColor(this.name)}`;
    span.setAttribute("data-name", this.name);
    return span;
  }
  ignoreEvent() { return true; }
}

function buildRemoteDecos(peers) {
  const ranges = [];
  for (const c of peers.values()) {
    const from = Math.min(c.anchor, c.head), to = Math.max(c.anchor, c.head);
    if (from < to) ranges.push(Decoration.mark({ class: `cmRemoteSel peer-${personColor(c.name)}` }).range(from, to));
    ranges.push(Decoration.widget({ widget: new RemoteCaretWidget(c.name), side: 1 }).range(c.head));
  }
  return Decoration.set(ranges, true);
}

// state: { peers: Map<client, {rev, anchor, head, name}> (positions
// kept current in this editor's text), deco: the decorations built from it }
const remoteCursorField = StateField.define({
  create: () => ({ peers: new Map(), deco: Decoration.none }),
  update(st, tr) {
    let peers = st.peers;
    let changed = false;
    if (tr.docChanged && peers.size) {
      // Like a caret: an insertion at the position lands before it.
      peers = new Map([...peers].map(([k, c]) => [k, {
        ...c, anchor: tr.changes.mapPos(c.anchor, 1), head: tr.changes.mapPos(c.head, 1),
      }]));
      changed = true;
    }
    for (const e of tr.effects) {
      if (!e.is(setRemoteCursors)) continue;
      const len = tr.state.doc.length;
      const clamp = (n) => Math.max(0, Math.min(Number(n) || 0, len));
      const next = new Map();
      for (const c of e.value || []) {
        const key = c.client || c.name;
        const prev = peers.get(key);
        next.set(key, prev && prev.rev === c.rev && prev.name === c.name
          ? prev
          : { rev: c.rev, anchor: clamp(c.anchor), head: clamp(c.head), name: c.name || "" });
      }
      peers = next;
      changed = true;
    }
    return changed ? { peers, deco: buildRemoteDecos(peers) } : st;
  },
  provide: (f) => EditorView.decorations.from(f, (st) => st.deco),
});

// A value change that came from outside the editor (a remote edit, an undo
// restore): applied as the smallest replacement so the caret and the remote
// carets map through, and never reported back as a local change.
const externalSync = Annotation.define();

// A change that belongs to the undo step before it (App's foldBlocks),
// reported to `onChange` as `fold`: what the Paste as chooser makes of a
// paste is part of the paste.
export const foldEdit = Annotation.define();

// Textarea-compatible facade + component. blockTree talks to ref.current
// exactly like it talked to the textarea (value / selectionStart / focus /
// setSelectionRange / getBoundingClientRect), plus caretCoords(index) which
// replaces the hidden-mirror caret measurement.
// --- "$" auto-pairing --------------------------------------------------------
// Typing "$" closes the pair ("$|$"); typing "$" again inside the fresh empty
// pair upgrades it to display math ("$$|$$"); with text selected "$" wraps it;
// a "$" typed right before an existing "$" types over instead of doubling the
// closer. Inside ``` code a "$" is a shell variable and an escaped "\$" a
// literal dollar — both stay plain.
// A caret between two dollars is textually ambiguous: "$|$" could be the
// fresh pair the previous keystroke auto-closed (where another "$" should
// upgrade to "$$|$$") or the two CLOSERS of "$$…$$" being typed over (where
// doubling them would corrupt the formula). Only the auto-close itself knows,
// so it leaves a marker that the very next "$" at the same spot consumes.
const _freshPair = new WeakMap(); // view → {pos, len}

const dollarPairing = EditorView.inputHandler.of((view, from, to, insert) => {
  if (insert !== "$") return false;
  const doc = view.state.doc.toString();
  if (fenceInnerAt(doc, from) || doc[from - 1] === "\\") return false;
  const sel = view.state.selection.main;
  if (!sel.empty) {
    view.dispatch({
      changes: [{ from: sel.from, insert: "$" }, { from: sel.to, insert: "$" }],
      selection: { anchor: sel.from + 1, head: sel.to + 1 },
      userEvent: "input.type",
    });
    return true;
  }
  const next = doc[from];
  const fp = _freshPair.get(view);
  if (doc[from - 1] === "$" && next === "$"
    && fp && fp.pos === from && fp.len === doc.length) {
    _freshPair.delete(view);
    view.dispatch({                          // fresh "$|$" → "$$|$$"
      changes: [{ from, insert: "$" }, { from: from + 1, insert: "$" }],
      selection: { anchor: from + 1 },
      userEvent: "input.type",
    });
    return true;
  }
  if (next === "$") {                        // type over an existing closer
    view.dispatch({ selection: { anchor: from + 1 }, userEvent: "select" });
    return true;
  }
  view.dispatch({
    changes: { from, to, insert: "$$" },
    selection: { anchor: from + 1 },
    userEvent: "input.type",
  });
  _freshPair.set(view, { pos: from + 1, len: view.state.doc.length });
  return true;
});

// Backspace between the dollars of an empty pair deletes both — "$$|$$"
// steps down to "$|$" first, then to nothing.
const dollarBackspace = keymap.of([{
  key: "Backspace",
  run: (view) => {
    const sel = view.state.selection.main;
    if (!sel.empty) return false;
    if (view.state.doc.sliceString(sel.head - 1, sel.head + 1) !== "$$") return false;
    view.dispatch({
      changes: { from: sel.head - 1, to: sel.head + 1 },
      userEvent: "delete.backward",
    });
    return true;
  },
}]);

// --- bracket auto-pairing inside math ----------------------------------------
// VSCode-like, scoped to $...$/$$...$$ spans (prose and code-fence brackets
// stay plain characters): typing ( [ { closes the pair with the caret
// between — "\{" pairs LaTeX-style with "\}" — typing a closer over an
// existing one steps past it instead of doubling, a selection gets wrapped
// (and stays selected, ready for the next wrap), and Backspace between an
// empty pair deletes both.
const BRACKET_PAIRS = { "(": ")", "[": "]", "{": "}" };
const BRACKET_CLOSERS = new Set([")", "]", "}"]);

const mathBracketPairing = EditorView.inputHandler.of((view, from, to, insert) => {
  if (view.composing || insert.length !== 1) return false;
  const doc = view.state.doc.toString();
  if (fenceInnerAt(doc, from)) return false;
  const seg = findMathAtCursor(doc, from);
  if (!seg) return false;
  const sel = view.state.selection.main;
  const scaled = leftDelimiterEdit(doc, from, to, insert, seg.start, seg.end);
  if (scaled && to <= seg.end) {
    view.dispatch({ ...scaled, userEvent: "input.type" });
    return true;
  }
  const right = sel.empty && rightDelimiterAt(doc, from);
  if (right && [")", "]", "}", "|"].includes(insert) && right.endsWith(insert)) {
    view.dispatch({ selection: { anchor: from + right.length }, userEvent: "select" });
    return true;
  }
  const close = BRACKET_PAIRS[insert];
  if (!close && !BRACKET_CLOSERS.has(insert)) return false;
  if (!sel.empty) {
    if (!close || sel.to > seg.end) return false;
    view.dispatch({
      changes: [{ from: sel.from, insert }, { from: sel.to, insert: close }],
      selection: { anchor: sel.from + 1, head: sel.to + 1 },
      userEvent: "input.type",
    });
    return true;
  }
  if (escapedAt(doc, from)) {
    if (insert !== "{") return false;          // literal \) \] \} etc.
    view.dispatch({
      changes: { from, insert: "{\\}" },
      selection: { anchor: from + 1 },
      userEvent: "input.type",
    });
    return true;
  }
  if (!close) {                                // a closer: type over
    if (doc[from] !== insert) return false;
    view.dispatch({ selection: { anchor: from + 1 }, userEvent: "select" });
    return true;
  }
  view.dispatch({
    changes: { from, to, insert: insert + close },
    selection: { anchor: from + 1 },
    userEvent: "input.type",
  });
  return true;
});

const mathBracketBackspace = keymap.of([{
  key: "Backspace",
  run: (view) => {
    const sel = view.state.selection.main;
    if (!sel.empty) return false;
    const doc = view.state.doc.toString();
    if (fenceInnerAt(doc, sel.head) || !findMathAtCursor(doc, sel.head)) return false;
    const scaled = emptyLeftPair(doc, sel.head);
    if (scaled) {
      view.dispatch({ changes: scaled, selection: { anchor: scaled.from }, userEvent: "delete.backward" });
      return true;
    }
    const esc = doc.slice(sel.head - 2, sel.head + 2) === "\\{\\}";
    if (!esc && BRACKET_PAIRS[doc[sel.head - 1]] !== doc[sel.head]) return false;
    view.dispatch({
      changes: { from: sel.head - (esc ? 2 : 1), to: sel.head + (esc ? 2 : 1) },
      userEvent: "delete.backward",
    });
    return true;
  },
}]);

// The raw source is usually taller than the rendered view it replaced, so
// the clicked text moves when the editor opens: scroll the notes by however
// far the caret's line landed from the pointer, keeping it where it was. A
// pressed formula stays drawn, so its top goes back where it was drawn
// (`top`), wherever on a tall formula the press was.
function keepUnderPointer(view, pos, y, top = null) {
  const c = view.coordsAtPos(pos, 1);
  if (!c) return;
  const delta = top != null ? c.top - top : (c.top + c.bottom) / 2 - y;
  if (Math.abs(delta) < (top != null ? 1 : 4)) return;
  const box = scrollingAncestor(view.dom);
  if (box) box.scrollTop += delta;
  else document.scrollingElement?.scrollBy(0, delta);
}

// The formatting a system keyboard or menu asks for (`beforeinput`), as the
// block commands that do it.
const FORMAT_INPUTS = {
  formatBold: "block.bold", formatItalic: "block.italic", formatUnderline: "block.underline", formatStrikeThrough: "block.strike",
};

// Prose gets the system's typing aids, which CodeMirror switches off:
// autocorrect, a capital to start a sentence, spelling, suggestions. In a
// code fence or math, where a corrected word is a broken command, they stay
// off; the caret's place decides as it moves.
const TYPING_AIDS = { autocorrect: "on", autocapitalize: "sentences", spellcheck: "true", writingsuggestions: "true" };
const NO_AIDS = {};
const typingAids = EditorView.contentAttributes.compute(["doc", "selection"], (state) => {
  const doc = state.doc.toString(), at = state.selection.main.head;
  return fenceInnerAt(doc, at) || findMathAtCursor(doc, at) ? NO_AIDS : TYPING_AIDS;
});

// A paste the editor's owner leaves to CodeMirror (a text box's, a
// comment's, an embed's) still brings its \( \) and \[ \] math in as the
// $ and $$ the text renders (pasteMath.js), as a note row's does; a note's
// own source copied here stays as it is (sourceCopy.js), and so does the
// text of notes copied whole in any Gamma tab (blockClipboard.js).
function pasteWithMath(e, view) {
  if (view.state.readOnly) return;
  const clip = (e.clipboardData?.getData("text/plain") || "").replace(/\r\n?/g, "\n");
  const doc = view.state.doc.toString(), { from } = view.state.selection.main;
  const coded = codePaste(doc, from, clip);
  if (coded === null && (isSourceCopy(clip) || e.clipboardData?.types?.includes(BLOCKS_TYPE))) return;
  const text = coded ?? pasteMath(doc, from, clip);
  if (text === clip) return;
  e.preventDefault();
  view.dispatch(view.state.replaceSelection(text), { userEvent: "input.paste", scrollIntoView: true });
}

// What `formatting` gives an editor's keys: bold, italic, link… (Ctrl+B, I,
// K…), not the block commands, which are a note row's.
const FORMAT_COMMANDS = BLOCK_COMMANDS.filter((cmd) => cmd.group === GROUP_FORMAT);

const noteCopy = (view) => sourceCopied(copiedText(view.state),
  { marks: codeMarksAt(view.state.doc.toString(), view.state.selection.main.from) });

// `pinScroll`: opening scrolls nothing (keepUnderPointer), for an editor
// drawn where its text was, in the same type (a text box's). `ownHistory`:
// the editor keeps its own undo history (a comment's field, whose text is
// no block), and `ariaLabel` names its text box; both are read when it
// mounts, as `placeholder` is. `renderTable(source, refLabels)`: a table as
// the rendered view draws it (BlockTree's renderNoteTable), which the
// editor's table widgets show. `selectAll`: it opens with its whole text
// selected (a table cell a key moved to), read when it mounts.
//
// `formatting`: the editor edits a note's text — a row's, a table cell's, a
// comment's, a text box's — and has a note's formatting: the selection
// toolbar over selected text (SelectionToolbar.jsx; useSelectionToolbar.js
// decides when it shows) and the Formatting group's keys of
// blockCommands.js, under the account's keybindings (KeybindingsContext).
// Escape over the toolbar puts it away before `onKeyDown` sees the key; a
// formatting key runs after it, when it left the key alone.
let tableKeys = 0;
const BlockCmEditor = React.forwardRef(function BlockCmEditor({
  value, onChange, onSelect, onKeyDown, onBlur, onPaste, onUndo, ownHistory = false, ariaLabel,
  placeholder, autoFocus, clickPos, selectAll = false, pinScroll = false, dataBlockId, className, refLabels, mentions, remoteCursors,
  onObjectDrag, onObjectDragOver, onObjectDrop, onTableCell, renderTable, formatting = false,
}, forwardedRef) {
  const hostRef = useRef(null);
  const viewRef = useRef(null);
  const cbRef = useRef({});
  cbRef.current = { onChange, onSelect, onKeyDown, onBlur, onPaste, onUndo, onObjectDragOver, onObjectDrop };
  const keybindings = useContext(KeybindingsContext);
  const selTools = useSelectionToolbar(formatting);
  // What the editor's listeners read of `formatting`: null without it.
  const formatRef = useRef(null);
  formatRef.current = formatting ? { tools: selTools, keybindings } : null;
  // What the live renderer's note widgets read lazily (noteWidgets.js).
  const decoCtx = useRef({ labels: refLabels, mentions, objectDrag: onObjectDrag, tableCell: onTableCell }).current;
  decoCtx.labels = refLabels;
  decoCtx.mentions = mentions;
  decoCtx.objectDrag = onObjectDrag;
  decoCtx.tableCell = onTableCell;
  // The boxes the table widgets drew, each showing its table as a portal.
  const [tables, setTables] = useState([]); // [{box, source, key}]
  decoCtx.mountTable = (box, source) => setTables((ts) => [...ts, { box, source, key: (tableKeys += 1) }]);
  decoCtx.unmountTable = (box) => setTables((ts) => ts.filter((tb) => tb.box !== box));
  // An own history in a compartment, so that a text replaced from outside
  // starts it afresh (see the sync below).
  const historyCompartment = useRef(new Compartment()).current;
  const ownHistoryRef = useRef(ownHistory);
  // The link card under the link the caret is in (editorLinks.jsx).
  const links = useEditorLinkCard({ viewRef, hostRef, cbRef, decoCtx, labels: refLabels, blockId: dataBlockId });

  const api = useMemo(() => ({
    get value() { return viewRef.current ? viewRef.current.state.doc.toString() : ""; },
    get selectionStart() { return viewRef.current ? viewRef.current.state.selection.main.from : 0; },
    get selectionEnd() { return viewRef.current ? viewRef.current.state.selection.main.to : 0; },
    setSelectionRange(anchor, head) {
      const view = viewRef.current;
      if (!view) return;
      const len = view.state.doc.length;
      // Replaces the scroll an editor asks for as it mounts, which aims at
      // the end of the text: the caret placed here is the one to bring clear
      // of the editing bar.
      view.dispatch({
        selection: {
          anchor: Math.max(0, Math.min(anchor, len)),
          head: Math.max(0, Math.min(head ?? anchor, len)),
        },
        scrollIntoView: editBarSpace() > 0,
      });
    },
    focus() { viewRef.current?.focus(); },
    getBoundingClientRect() {
      return hostRef.current?.getBoundingClientRect() || { left: 0, top: 0, right: 0, bottom: 0 };
    },
    caretCoords(index) {
      const view = viewRef.current;
      if (!view) return { left: 0, top: 0, bottom: 0 };
      const c = view.coordsAtPos(Math.max(0, Math.min(index, view.state.doc.length)));
      if (c) return { left: c.left, top: c.top, bottom: c.bottom };
      const r = this.getBoundingClientRect();
      return { left: r.left, top: r.top, bottom: r.bottom };
    },
    get view() { return viewRef.current; },
  }), []);
  useImperativeHandle(forwardedRef, () => api, [api]);
  // What the toolbar's commands run with: this editor.
  const toolbarContext = () => ({ editor: api });

  useLayoutEffect(() => {
    // Whether the editor has placed its caret as it opens (below).
    let placed = false;
    const state = EditorState.create({
      doc: value || "",
      extensions: [
        EditorView.lineWrapping,
        // No history() for a block's text: undo is the page's one block
        // history (blockHistory.js) — Ctrl+Z bubbles to the window
        // listener, which restores the block's text and hands the caret
        // back. An editor with `ownHistory` keeps its own.
        ...(ownHistory ? [historyCompartment.of(history()), keymap.of(historyKeymap)] : []),
        // Our keydown runs before CM's keymaps so Enter/Tab/etc. keep the
        // outliner semantics from blockTree; anything not preventDefault-ed
        // falls through to the default editing keymap.
        Prec.highest(EditorView.domEventHandlers({
          keydown: (e) => {
            // The link card takes Escape before the editor closes.
            if (e.key === "Escape" && links.escape()) {
              e.preventDefault();
              return true;
            }
            const format = formatRef.current;
            if (format?.tools.keyDown(e)) return true;
            cbRef.current.onKeyDown?.(e);
            if (format && !e.defaultPrevented) dispatchHotkey(FORMAT_COMMANDS, e, { editor: api }, format.keybindings);
            return e.defaultPrevented;
          },
          paste: (e, view) => {
            if (pasteLinkOver(e, view)) return true;
            cbRef.current.onPaste?.(e);
            if (!e.defaultPrevented) pasteWithMath(e, view);
            return e.defaultPrevented;
          },
          // What CodeMirror's own copy then puts on the clipboard, remembered
          // as the note's source (sourceCopy.js).
          copy: (e, view) => { noteCopy(view); return false; },
          cut: (e, view) => { noteCopy(view); return false; },
          // Alt+Tab / app switch blurs the element too, but it stays
          // document.activeElement and the browser refocuses it on return —
          // only a blur while the window itself has focus (clicking away)
          // closes the editing session. Content is safe either way: every
          // keystroke already went through onChange → debounced autosave.
          // The focus going into the link card's form keeps the session.
          blur: (e) => {
            if (e.relatedTarget?.closest?.(".linkCard")) return;
            if (!document.hasFocus()) return;
            formatRef.current?.tools.close();
            cbRef.current.onBlur?.();
          },
          // The iPad keyboard's undo and redo keys (and three-finger
          // swipes) arrive as these input types, not as Ctrl+Z: an editor
          // given `onUndo` (a note row's) hands them to the page's block
          // history, never the browser's contenteditable undo, which would
          // edit CodeMirror's DOM behind its back. Its B, I and U keys, and
          // the Format menu over a selection, arrive as format* input types:
          // they run the commands Ctrl+B / I / U / Shift+X run, in every editor.
          beforeinput: (e, view) => {
            const format = FORMAT_INPUTS[e.inputType];
            if (format) {
              e.preventDefault();
              commandById(format).run({ editor: api });
              return true;
            }
            if (e.inputType !== "historyUndo" && e.inputType !== "historyRedo") return false;
            if (ownHistory) {
              e.preventDefault();
              (e.inputType === "historyRedo" ? redo : undo)(view);
              return true;
            }
            if (!cbRef.current.onUndo) return false;
            e.preventDefault();
            cbRef.current.onUndo(e.inputType === "historyRedo");
            return true;
          },
        })),
        // The caret scrolls into view above the touch editing bar. `elt` is
        // the editor, as in the scrollMargins facet this replaces: the margin
        // holds up to the editor's nearest scroller, the notes pane.
        EditorView.coveredMargins.of((view) => {
          const top = editBarTop();
          return top == null ? null : { bottom: top, elt: view.dom };
        }),
        typingAids,
        dollarPairing,
        dollarBackspace,
        mathBracketPairing,
        mathBracketBackspace,
        // Only the basic editing keys (caret movement, Home/End, selection
        // by word…): every shortcut above that — formatting, line and block
        // operations — is a command of editor/blockCommands.js, dispatched by
        // the row's keydown before this keymap sees the event, so the
        // catalog is the one place a key is declared (docs/dev/hotkeys.md).
        keymap.of(standardKeymap),
        cmPlaceholder(placeholder || ""),
        ...(ariaLabel ? [EditorView.contentAttributes.of({ "aria-label": ariaLabel })] : []),
        liveRender(noteMarkdown(decoCtx)),
        remoteCursorField,
        EditorView.updateListener.of((u) => {
          // The toolbar follows every edit and caret move but the
          // editor's own as it opens: the bar waits for a selection the
          // person made.
          if (placed && (u.docChanged || u.selectionSet)) formatRef.current?.tools.update(api);
          if (u.transactions.some((tr) => tr.annotation(externalSync))) {
            // Not our edit, but it moved our caret (a remote change before
            // it, a merged save): tell the others where we are now.
            if (u.docChanged) cbRef.current.onSelect?.({ target: api });
            return;
          }
          if (u.docChanged) {
            // The selection the change started from — the history stores it
            // with the entry so undo can put the cursor back there.
            const s = u.startState.selection.main;
            const fold = u.transactions.some((tr) => tr.annotation(foldEdit));
            cbRef.current.onChange?.({ target: api, selectionBefore: { from: s.from, to: s.to }, fold });
          }
          else if (u.selectionSet) cbRef.current.onSelect?.({ target: api });
        }),
        EditorView.updateListener.of((u) => links.update(u)),
      ],
    });
    const view = new EditorView({ state, parent: hostRef.current });
    viewRef.current = view;
    setLinkCardHost(view, links.openForm);
    if (autoFocus) view.focus();
    // Caret placement on entering edit mode: at the clicked character when
    // the click mapped to a source offset (clickToSource.js), else at the
    // clicked coords, else at the end. A click on the gap line between two
    // blocks may ask for a new empty line there (insertLine) — a normal edit.
    let pos = view.state.doc.length;
    if (clickPos) {
      const p = clickPos.offset ?? view.posAtCoords({ x: clickPos.x, y: clickPos.y });
      if (p != null) pos = Math.max(0, Math.min(p, pos));
    }
    // A press on a formula in the rendered view (clickPos.math, mapped to
    // the start of its TeX) is a press on that formula here (formulaPress):
    // it stays drawn until the button comes up where it went down. One
    // handed over from a view of the page (takeClickPos) may come after the
    // release: the caret goes inside it then, as the release would put it.
    const atMath = clickPos?.math && !clickPos.insertLine && pointerIsDown() ? mathPieceAt(view.state, pos) : null;
    const pressed = atMath && pos > atMath.from ? atMath : null;
    let stopDrag = null;
    if (clickPos?.insertLine) view.dispatch({ changes: { from: pos, insert: "\n" }, selection: { anchor: pos } });
    else if (pressed) {
      pos = pressed.from;
      stopDrag = formulaPress(view, pressed, clickPos.x, clickPos.y);
    }
    // A key opened this editor, under the editing bar perhaps: focus scrolls
    // nothing, so the caret is brought clear of the bar here.
    else {
      view.dispatch({
        selection: selectAll ? { anchor: 0, head: view.state.doc.length } : { anchor: pos },
        scrollIntoView: autoFocus && !clickPos && editBarSpace() > 0,
        userEvent: clickPos ? "select.pointer" : undefined,
      });
    }
    placed = true;
    if (clickPos && !pinScroll) keepUnderPointer(view, pos, clickPos.y, pressed ? clickPos.math.top : null);
    // Opened by a press on the rendered text: while the button stays down
    // the drag selects, as in any editor — the press landed on the rendered
    // view, so CodeMirror never saw it start and follows it from here.
    if (clickPos && !clickPos.insertLine && !pressed) {
      const startDoc = view.state.doc;
      const onMove = (e) => {
        if (!(e.buttons & 1)) { stopDrag(); return; }
        // the note changed under the press (a collaborator's edit): `pos` is
        // not the pressed place any more, and the drag is left there
        if (view.state.doc !== startDoc) { stopDrag(); return; }
        if (Math.hypot(e.clientX - clickPos.x, e.clientY - clickPos.y) < 4) return;
        view.dispatch({ selection: { anchor: pos, head: view.posAtCoords({ x: e.clientX, y: e.clientY }, false) }, userEvent: "select.pointer" });
      };
      stopDrag = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", stopDrag);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", stopDrag);
    }
    // An object (a picture / table dragged from any block's frame or editor
    // widget) dropped INTO this editor lands as a paragraph of its own at
    // the line boundary nearest the pointer — handled here, in the capture
    // phase, so neither CodeMirror's own drop (which would paste the
    // markdown at the caret as a copy) nor the row's between-blocks drop
    // sees it. The drag is recognized by its data type, set at dragstart.
    const host = hostRef.current;
    const isObject = (e) => Array.from(e.dataTransfer?.types || []).includes(OBJECT_DRAG_TYPE);
    const placeAt = (e) => {
      const pos = view.posAtCoords({ x: e.clientX, y: e.clientY }, false);
      const line = view.state.doc.lineAt(pos);
      const blk = view.lineBlockAt(pos);
      const top = blk.top + view.documentTop, bottom = blk.bottom + view.documentTop;
      const before = e.clientY < (top + bottom) / 2;
      const r = view.contentDOM.getBoundingClientRect();
      return {
        offset: before ? line.from : line.to >= view.state.doc.length ? null : line.to + 1,
        rect: { top: before ? top : bottom, left: r.left, width: r.width },
      };
    };
    const onObjOver = (e) => {
      if (!isObject(e) || !cbRef.current.onObjectDragOver) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = "move";
      cbRef.current.onObjectDragOver(placeAt(e));
    };
    const onObjDrop = (e) => {
      if (!isObject(e) || !cbRef.current.onObjectDrop) return;
      e.preventDefault();
      e.stopPropagation();
      cbRef.current.onObjectDrop(placeAt(e));
    };
    host.addEventListener("dragover", onObjOver, true);
    host.addEventListener("drop", onObjDrop, true);
    return () => {
      host.removeEventListener("dragover", onObjOver, true);
      host.removeEventListener("drop", onObjDrop, true);
      stopDrag?.();
      setLinkCardHost(view, null);
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // External value changes (a remote edit, an undo restore, programmatic
  // inserts) sync in as the minimal prefix/suffix replacement — the caret
  // maps through instead of jumping; self-originated edits arrive equal.
  // An own history starts afresh on them: a sent comment's field emptying
  // is no edit to undo, and the typing before it belongs to the sent text
  // (dropping history() and adding it back gives it a new, empty state).
  // Not on the first run: the view was made from this same value at mount,
  // so a difference then is typing that came first. An editor opened
  // outside an input event (a new block from the command palette) runs its
  // effects a task after it has the focus, and the browser handles a key
  // before that task: the sync took the letter out and put it back behind
  // the caret ("before" typed as "eforeb").
  const mountedRef = useRef(false);
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (!mountedRef.current) { mountedRef.current = true; return; }
    const cur = view.state.doc.toString();
    const next = value || "";
    if (next === cur) return;
    const max = Math.min(cur.length, next.length);
    let head = 0;
    while (head < max && cur.charCodeAt(head) === next.charCodeAt(head)) head++;
    let tail = 0;
    while (tail < max - head && cur.charCodeAt(cur.length - 1 - tail) === next.charCodeAt(next.length - 1 - tail)) tail++;
    view.dispatch({
      changes: { from: head, to: cur.length - tail, insert: next.slice(head, next.length - tail) },
      annotations: [externalSync.of(true), Transaction.addToHistory.of(false)],
    });
    if (ownHistoryRef.current) {
      view.dispatch({ effects: historyCompartment.reconfigure([]) });
      view.dispatch({ effects: historyCompartment.reconfigure(history()) });
    }
  }, [value]);

  // Peers' carets in this block.
  const cursorsKey = (remoteCursors || []).map((c) => `${c.client}:${c.rev}:${c.anchor}:${c.head}:${c.name}`).join("|");
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: setRemoteCursors.of(remoteCursors || []) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cursorsKey]);

  // Ref labels resolve asynchronously (onFetchRefs), and the people a note
  // can mention (a comment's: the agent too) arrive after it opens; refresh
  // the chip decorations when either actually changes, not on every render.
  const labelsKey = Object.entries(refLabels || {})
    .map(([id, r]) => `${id}:${r?.content}:${r?.page_title}:${r?.trashed ? "trashed" : ""}`)
    .concat(mentions ? [mentions.me, ...mentions.known, ...(mentions.agents || []).map((a) => `agent:${a.name}`)] : [])
    .join("\u0000");
  // The editor was made with the labels of its first render, so that run
  // has nothing to refresh (a third decoration pass on every open).
  const labelsDrawn = useRef(labelsKey);
  useEffect(() => {
    const view = viewRef.current;
    if (!view || labelsDrawn.current === labelsKey) return;
    labelsDrawn.current = labelsKey;
    view.dispatch({ effects: refreshLive.of(null) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [labelsKey]);

  return (
    <>
      <div
        ref={hostRef}
        className={className}
        data-block-id={dataBlockId}
        data-guide="notes.editor"
      />
      {tables.map(({ box, source, key }) => createPortal(renderTable(source, refLabels), box, key))}
      {links.element}
      {selTools.selection ? <SelectionToolbar context={toolbarContext} selection={selTools.selection} keybindings={keybindings} /> : null}
    </>
  );
});

export { BlockCmEditor };
