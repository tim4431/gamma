// The code view (docs/dev/documents.md "Viewers"). One CodeMirror view
// serves both the range reader and the complete editable document.
// useTextSource chooses the text and revision for the controls, file
// changes, line links and annotations. The session owns every write.
// useCodeReview draws the file's suggestions and the typing as one.
// useFileEditor keeps the same editor for every language and mode.
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { EditorView } from "@codemirror/view";
import { openSearchPanel } from "@codemirror/search";
import FindPanel from "./FindPanel.jsx";
import { useFileEditor } from "./useFileEditor.js";
import { useLineMark, topLine, showLine } from "./useLineMark.js";
import { useTextSource } from "./useTextSource.js";
import { rangeOf } from "./textAnchors.js";
import { MARGIN_W, highlightPlaces, setHighlights } from "./textMarks.js";
import TextFileBar, { FilePosition } from "./TextFileBar.jsx";
import MarkdownPreview from "./MarkdownPreview.jsx";
import { FLASH_MS, inSight, useFileFocus, useFleeting } from "./FileControls.jsx";
import { useCodeReview } from "./useCodeReview.jsx";
import GitHubBar from "../../github/GitHubBar.jsx";
import TextTip from "./TextTip.jsx";
import TextOverlay from "./TextOverlay.jsx";
import { FilePane } from "./FileViews.jsx";
import { useMarkTools } from "../../pdf/MarkTools.jsx";
import { textSpan } from "../../shared/model/blockModel.js";
import { selectionTint } from "../../shared/model/markStyle.js";
import { useTextScale } from "../../shared/ui/Widgets";
import { MorphText } from "../../shared/ui/MotionWidgets";
import { fmtBytes } from "../../shared/lib/format.js";
import { chordFromEvent, composing } from "../../shared/lib/hotkeys.js";
import { t } from "../../shared/i18n/i18n.js";
import "./textEditor.css";
import "./viewers.css";

const noop = () => {};
const EMPTY = Object.freeze([]);
const sameSpan = (a, b) => {
  const x = textSpan(a), y = textSpan(b);
  return !!x && !!y && x.line === y.line && x.col === y.col && x.end === y.end && x.end_col === y.end_col;
};

// The host contract is in viewerSurface.js and docs/dev/documents.md.
// File and annotation permissions are independent. Reading keeps the
// session and its history but detaches its writable editor. Tab previews
// show ranges only and never attach to a session.
export default function TextViewer({ doc, fileUrl, pageId = "", phone = false, hidden = false, place = null, onPlace = null,
  reportRef = null, mark = null, onMarkDone = null, onReveal = null, readOnly = false, preview = false, review = null, writable = false,
  regions = EMPTY, anchors = EMPTY, flashId = null, commentMargin = null, marginRef = null, onMarginLost = null, scrollRef = null,
  onRegionJump = null, onRegionContext = null, onRegionThread = null, onAnchor = null, onHighlightAction = null,
  githubFolder = "", githubEditor = null, onGitHub = null,
  onChatSelection = null, onFileFlush = null, onStatus = null, moveMode = false }) {
  const host = useRef(null);
  const viewRef = useRef(null);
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
  const textScale = useTextScale();

  const keepPlace = useCallback(() => {
    if (viewRef.current && !hiddenRef.current) keepLine.current = topLine(viewRef.current);
  }, []);
  const source = useTextSource({ doc, fileUrl, pageId, writable: writable && !preview, locked: review !== "decide",
    retain: !preview && !!review, keepPlace });
  const { load, read, readingAll, ready, whole, hash, stale, pending: unsaved, cutLines, session, live, editable, filePane, retry } = source;
  const liveRef = useRef(live);
  liveRef.current = live;
  const [beside, setBeside] = useState(false); // the comment column stands
  // Range handlers installed at mount read the current cards and callbacks.
  const regionsRef = useRef(regions);
  regionsRef.current = regions;
  const rangeActs = useRef(null);
  rangeActs.current = { onRegionJump, onRegionContext, onRegionThread,
    carded: (id) => beside && (regionsRef.current.find((h) => h.id === id)?.threadCount || 0) > 0 };
  const { cm, updates, typingRef, comparison, findBox, language } = useFileEditor({
    host, viewRef, source, doc, phone, hidden, keepLine, scaleRef: textScale.ref, rangeActs,
  });
  useFileFocus(cm, comparison.open, !!findBox);

  // A reading view follows the same session and document. Keep CodeMirror's
  // layout and selection intact, including when live formatting is off.
  const [showMarkdown, setShowMarkdown] = useState(false);
  const canPreview = !!cm && ready && whole && !preview && language.markdown && !comparison.open && !findBox;
  const reading = canPreview && showMarkdown;
  const returnLine = useRef(null);
  const closePreview = (line = 0) => {
    returnLine.current = line;
    setShowMarkdown(false);
  };
  useLayoutEffect(() => {
    if (!canPreview || mark || flashId) setShowMarkdown(false);
  }, [canPreview, mark, flashId, pageId]);
  useLayoutEffect(() => {
    if (reading || !cm || returnLine.current == null) return;
    const line = returnLine.current;
    returnLine.current = null;
    if (line) {
      const row = cm.state.doc.line(Math.min(line, cm.state.doc.lines));
      const anchor = Math.min(row.from + 1, row.to);
      cm.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: "center" }) });
    }
    cm.focus();
  }, [reading, cm]);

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

  // App's jump to a range (`scrollRef`: a thread opened, a row's dot): its
  // first line brought into view, centred, unless it is on screen already
  // (`inSight`, not merely drawn), and flashed. Asked before this
  // version's text is in, while the pane is closed, or past the head read
  // so far (the whole file read first), it waits and runs once the text is
  // there; never on a timer.
  const loadRef = useRef(load);
  loadRef.current = load;
  const pendingJump = useRef(null);
  const jump = useCallback((position) => {
    const view = viewRef.current, got = loadRef.current, span = textSpan(position);
    if (!span) return;
    setShowMarkdown(false);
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
  // view when it is not on screen.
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

  const onMarkDoneRef = useRef(onMarkDone);
  onMarkDoneRef.current = onMarkDone;
  const marked = useLineMark({ viewRef, host, mark, hidden, source, onMarkDoneRef });
  // The file's suggestions: its hunks, the typing drawn as the reader's
  // suggestion, the jumps to them and their buttons (useCodeReview.jsx).
  const { decide, nav, backToText, hunkNote, buttons } = useCodeReview({ cm, viewRef, updates, typingRef, source, pageId,
    review, preview, hidden, mark, onMarkDoneRef, onTyping });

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
  const inRepo = githubFolder && !preview;
  const pane = (
    <div className={`docTextView ec-root${inRepo ? " ghEditor" : ""}${beside ? " withMargin" : ""}${tint ? " tinted" : ""}`} style={style} onKeyDown={findInFile}
      data-page-id={pageId || undefined}>
      {inRepo && <GitHubBar key={githubFolder} folder={githubFolder} session={githubEditor} hidden={hidden}
        pageId={pageId} view={cm} hash={hash} onSync={onGitHub} />}
      <TextFileBar doc={doc} fileUrl={fileUrl} source={source} view={cm} updates={updates} {...language.controls}
        reading={reading} onPreview={canPreview ? () => reading ? closePreview() : setShowMarkdown(true) : null}
        findOpen={!!findBox} comparison={comparison} review={review} pageId={pageId} decide={decide} nav={nav}
        onDecided={backToText} onFileFlush={preview ? null : onFileFlush} onStatus={onStatus} />
      {ready ? (
        <div className={`docMarkNotice${marked?.shown || hunkNote ? "" : " srOnly"}`} role="status" aria-live="polite">
          {marked?.text || hunkNote}
        </div>
      ) : null}
      <div className="docTextBody">
        {textScale.badge}
        {ready ? null : <div className="docViewHint loadingHint">{t("Loading…")}</div>}
        <div className="docTextHost" ref={host} aria-busy={!ready || undefined} inert={reading || undefined} />
        {reading && <MarkdownPreview view={cm} updates={updates} picture={language.picture} onClose={closePreview} />}
      </div>
      {language.widgets}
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
      {cm && !preview && !reading ? (
        <>
          <TextTip view={cm} hash={hash} cutLines={cutLines} file={doc.name} highlights={regions} moveMode={moveMode}
            onAnchor={readOnly || stale || unsaved ? null : onAnchor} onHighlightAction={readOnly ? null : onHighlightAction}
            onChatSelection={stale || unsaved ? null : onChatSelection} />
          <TextOverlay view={cm} updates={updates} phone={phone} regions={regions} anchors={anchors} commentMargin={commentMargin}
            marginRef={marginRef} onMarginLost={onMarginLost} onRegionJump={onRegionJump} onRegionContext={onRegionContext}
            onRegionThread={onRegionThread} onBeside={setBeside} />
          {language.preview}
        </>
      ) : null}
      {cm && findBox ? createPortal(<FindPanel view={cm} updates={updates} />, findBox) : null}
      {!reading && buttons}
    </div>
  );
  return <>{pane}{editable && cm && !reading ? <FilePosition view={cm} updates={updates} /> : null}</>;
}
