// One CodeMirror view per open file. Reading, editing and changes to
// language support reconfigure the view without replacing its history.
// Only an attached, writable session receives edits from this view.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Compartment, EditorState, Prec } from "@codemirror/state";
import { EditorView, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers } from "@codemirror/view";
import { defaultKeymap, indentWithTab, selectAll } from "@codemirror/commands";
import { bracketMatching, syntaxHighlighting } from "@codemirror/language";
import { gotoLine, search, searchKeymap } from "@codemirror/search";
import { t } from "../../shared/i18n/i18n.js";
import { revealSource } from "../../editor/liveRender.js";
import { attachEditor, runFileUndo } from "../fileEditors.js";
import { findPanelOf } from "./FindPanel.jsx";
import { HLJS_CLASSES } from "./hljsTags.js";
import { lineMarks, showLine } from "./useLineMark.js";
import { highlightField, highlightReveal, rangeEvents } from "./textMarks.js";
import { diffField } from "./textDiff.js";
import { hunkReveal, pendingDiff } from "./pendingDiff.js";
import { changesBetween, fileHistory, receiveText } from "./textEdit.js";
import { useFileComparison } from "./FileComparison.jsx";
import { useFileLanguage } from "./useFileLanguage.jsx";

const edit = new Compartment();
// Route native undo through the same app command as keyboard undo, so
// Accept and Reject take their place among the file's local history.
const READ_ONLY = [EditorState.readOnly.of(true), EditorView.editable.of(false)];
const EDITABLE = [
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

export function useFileEditor({ host, viewRef, source, doc, phone, hidden, keepLine, scaleRef, rangeActs }) {
  const { ready, load, live, session, editable } = source;
  const text = live ? session.doc() : load.text ?? "";
  const [cm, setCm] = useState(null);
  const [findBox, setFindBox] = useState(null);
  const updates = useMemo(() => new Set(), []);
  const typingRef = useRef(null);
  const comparison = useFileComparison(source, cm, updates, doc);
  const language = useFileLanguage({ cm, updates, doc, phone, hidden, source, length: text.length });

  // Only readiness creates a view. Read the latest initial values here,
  // then follow changes through transactions and compartments below.
  useEffect(() => {
    if (!ready || !host.current) return undefined;
    const view = new EditorView({
      parent: host.current,
      doc: text,
      extensions: [
        EditorView.contentAttributes.of({ class: "docTextContent", tabindex: "0", "aria-label": t("The file's text") }),
        EditorState.phrases.of({
          "current match": t("Current match"), "on line": t("on line"), "Control character": t("Control character"),
        }),
        lineNumbers(), highlightSpecialChars(), syntaxHighlighting(HLJS_CLASSES),
        search({ top: true, literal: true, createPanel: findPanelOf(setFindBox) }),
        keymap.of([...FIND_KEYS, { key: "Mod-a", run: selectAll }]),
        // Markdown's italic precedes the default Mod-i. A highlight
        // covering a rendered formula wraps its widget.
        language.extensions,
        fileHistory, edit.of(READ_ONLY), lineMarks,
        revealSource.of(hunkReveal), revealSource.of(highlightReveal),
        highlightField, diffField, pendingDiff(() => typingRef.current?.()),
        rangeEvents(rangeActs),
        EditorView.updateListener.of((u) => { for (const fn of updates) fn(u); }),
      ],
    });
    viewRef.current = view;
    setCm(view);
    scaleRef(view.dom);
    if (keepLine.current > 1) showLine(view, keepLine.current);
    keepLine.current = 0;
    return () => { scaleRef(null); view.destroy(); viewRef.current = null; setCm(null); };
  }, [ready, scaleRef, updates]);

  // A display read can replace only another display read. Apply the
  // difference so that highlights, line links and suggestions move with it.
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view || !ready || live) return;
    const changes = changesBetween(view.state.doc, load.text);
    if (changes.empty) return;
    receiveText(view, changes);
    if (keepLine.current > 1) showLine(view, keepLine.current);
    keepLine.current = 0;
  }, [ready, load.text, live]);

  const showChoice = comparison.show;
  useLayoutEffect(() => {
    if (!cm) return undefined;
    cm.dispatch({ effects: edit.reconfigure(editable ? EDITABLE : READ_ONLY) });
    if (!live) return undefined;
    receiveText(cm, changesBetween(cm.state.doc, session.doc()));
    return attachEditor(cm, session, updates, editable, showChoice);
  }, [cm, live, editable, session, updates, showChoice]);

  return { cm, updates, typingRef, comparison, findBox, language };
}
