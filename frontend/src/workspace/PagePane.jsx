// A page shown in a tab group that is not the live one
// (docs/dev/tab_groups.md "What a group shows"): a view of the page drawn
// with the components the live page view draws it with, at the place and
// zoom that view would open it at, so a press that makes the group live
// changes nothing on screen but the tools that come with editing. A page
// with a PDF shows the PDF with its highlights and its handwriting, text
// boxes and pictures; a page with a document of another format its pane
// (documents/DocumentPane.jsx's own viewers, read-only: the code, the
// picture with its regions, the player, the file pane); a page in its
// notebook view shows its sheets; any other page, or one whose document
// pane is closed, its notes, as the notes tree draws them (BlockTree's
// `preview`: the editor's look, nothing to edit).
// The docked Notes window shows a page's notes through the same view
// (`dock`) while the page live has its notes in its own group.
//
// A press makes the page live (`onActivate(target)`): on a note it opens
// that note's editor with the caret where the press was ({edit: {id,
// clickPos}}), on the title its title editor ({title: true}); the notes'
// folds in the view go with it (`folds`), so the live notes fold alike.
// The view reports where it stands as it moves, in the shapes App's stores
// keep: the PDF's and the picture's scroll ({top, left, scale}, onScroll)
// and zoom setting (onZoom), the code view's top line ({line}, onScroll),
// the notes' top row ({id, offset}, onNotesPlace), and a page's place on
// its sheets ({place}, onScroll), whichever view shows them. The
// tree is read once per page shown, from what the page held when it was last live
// if this session had it (keepPaneTree), then from the server, laid over
// with its unsent edits (`overlay`, the collab session's).
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import PdfViewer from "../pdf/PdfViewer";
import { PdfZoomButtons } from "../pdf/PdfZoomButtons.jsx";
import { PdfTranslateButton, translationLit } from "../pdf/PdfTranslateButton.jsx";
import { docIdOf } from "../pdf/pdfSource";
import { VIEWER_TOOLS } from "../app/viewerToolItems.js";
import { stepZoom } from "../shared/model/zoom.js";
import { pageInMiddle, pageLanding } from "../pdf/pageLayout.js";
import { NotebookViewer, readPlace } from "../notebook/NotebookViewer";
import { NoteSheetContext } from "../notebook/NoteSheet";
import { PageToolsContext } from "../markup/PageTools.jsx";
import { useMarks } from "../markup/MarkupLayers";
import { textBoxesBySurface } from "../markup/textBox.js";
import { picturesBySurface } from "../markup/picture.js";
import { groupsBySurface } from "../ink/inkSurfaces.js";
import { useInkBlocks } from "../ink/useInkSurfaces.js";
import { inkBySheet, sheetsOf } from "../notebook/notebook.js";
import { BlockTree } from "../editor/BlockTree";
import { highlightKey, noteRows } from "../editor/noteRows.js";
import { PageTitle } from "../editor/PageTitle";
import { StatusPill } from "../shared/ui/StatusPill.jsx";
import { useWatchPage } from "../chat/noteReview.js";
import { pageReading, useReading } from "../editor/pageReading.js";
import { ReviewModeStandIn } from "../editor/ReviewMode";
import { refLabelsByBlock } from "../editor/refLabels.js";
import { FileChipContext } from "../transfers/FileChip";
import { blocksToHighlights, flattenBlocks, isFolded, positionKeyOf } from "../shared/model/blockModel.js";
import { blocksById, pageHighlights } from "../app/treeDerived.js";
import { filingChips } from "../library/libraryUtils.js";
import { FlagSlot } from "../library/Flags.jsx";
import { defaultFlag, pageFlags } from "../library/flags.js";
import { documentFileUrl, documentViewerUrl, fileHash, isPdf, pageDocument } from "../documents/pageDocument.js";
import { documentView, viewerOf } from "../documents/documentView.js";
import DocumentPane from "../documents/DocumentPane.jsx";
import { API, apiJson, assetUrl } from "../shared/lib/utils";
import { LabelIcon, MoreIcon, NotebookIcon } from "../shared/ui/Icons";
import { InWindowHeader } from "./DockActions.jsx";
import { PAGE_HEADER, pageHeaderPlaces } from "../app/pageHeaderItems.js";
import { barIcon } from "../app/barIcons.js";
import { BarItem, barPress } from "../app/barPress.js";
import { t } from "../shared/i18n/i18n.js";
import { onScrollbar } from "../shared/lib/scroller.js";
import { awaitsSecond } from "../editor/notePress.js";


const PRESS_SLOP = 8;
const EMPTY = Object.freeze([]);
const NO_COUNTS = new Map(); // a view shows no comment counts
const noop = () => {};

// The notes' top row and how far into it they are scrolled, as App's
// captureScrollPos reads the live notes ({id: "" } at the top).
export function notesPlaceOf(list) {
  let place = { id: "", offset: 0 };
  if (!list || list.scrollTop <= 8) return place;
  const top = list.getBoundingClientRect().top;
  for (const row of list.querySelectorAll(".blockRowWrap[data-block-id]")) {
    const r = row.getBoundingClientRect();
    if (r.bottom > top + 4) { place = { id: row.dataset.blockId || "", offset: top - r.top }; break; }
  }
  return place;
}

// `shared`: what App lends every view, {refCache, onFetchRefs, onCacheRef,
// libTree, fileChipCtx, commentsOn, keybindings, enterNewBlock, doubleClickEdits, pages,
// textScaleStyle, pdfReading (how a PDF is read: the live page's viewer's
// darkPage, hideEmbeddedAnnots, pageFlow, smoothWheel, linkPreviewHover),
// pdfTranslation, paneFind, viewerTools, canWrite, labels, review,
// pageHeader (the page header's layout in effect, app/pageHeaderItems.js)};
// `canWrite`, the workspace's (the page's own Reading,
// editor/pageReading.js, is the view's to know: such a page shows as a
// viewer's).
export default function PagePane({ pageId, title, kept, listedDoc, dock = false, stay = false, target, onTargetApplied, overlay, scroll, startPage = 0, zoom: zoomIn = "page-width",
  pdfHidden = false, notebookView = false, notesPlace = null, shared, onScroll, onZoom, onNotesPlace, onActivate }) {
  // The agents' changes on the page shown are read while it shows
  // (chat/noteReview.js), so a press that makes it live finds them drawn.
  useWatchPage(pageId, !!shared?.review);
  const reading = useReading(pageId);
  const canWrite = !!shared?.canWrite && !reading;
  const [page, setPage] = useState(() => {
    return kept ? { id: pageId, ...kept, error: "" } : { id: null, block: null, children: EMPTY, error: "" };
  });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let on = true;
    const since = pageReading.mark();
    apiJson(`${API}/blocks/${pageId}/subtree`).then((data) => {
      if (!on) return;
      pageReading.knowTree(pageId, data, since);
      const children = data.block?.children || [];
      setPage({ id: pageId, block: data.block, children: overlay ? overlay(pageId, children) : children, error: "" });
    }, (err) => { if (on) setPage((p) => (p.id ? p : { id: pageId, block: null, children: EMPTY, error: err?.message || String(err) })); });
    return () => { on = false; };
  }, [pageId, attempt]); // eslint-disable-line react-hooks/exhaustive-deps
  // A restored tab has no in-memory tree yet. Its library entry already
  // identifies the PDF, so it can paint while the notes and marks arrive.
  // The full tree, including a removed or replaced file, takes precedence.
  const doc = useMemo(() => !page.id && !dock && isPdf(listedDoc) ? listedDoc : pageDocument(page.block),
    [page, dock, listedDoc]);
  const url = isPdf(doc) ? documentViewerUrl(doc) : "";
  const sheets = useMemo(() => (viewerOf(doc?.format, doc) ? EMPTY : sheetsOf(page.children)), [doc, page.children]);
  // What shows, by the live page's rule (documents/documentView.js): a
  // closed pane is not mounted here, and the dock shows the notes.
  const view = documentView({ doc, url, sheets: sheets.length, notebook: notebookView, hidden: pdfHidden, dock });

  // A press (down and up within a few pixels) makes the page live; a drag,
  // a scroll or a text selection does not. It is the primary button's or
  // the first finger's, and never one on a scrollbar: Windows and Linux
  // draw classic scrollbars that take presses. It is decided on the click,
  // which a right button does not send (Windows sends its contextmenu after
  // the release, which would then open over the page made live). A press
  // on a control (a note's row, a sheet's buttons, the outline) is that
  // control's: the notes tree hands its own presses over with their target.
  const pressRef = useRef(null);
  const reportRef = useRef(noop);
  const onPointerDown = (event) => {
    pressRef.current = event.button === 0 && event.isPrimary && !onScrollbar(event) ? { x: event.clientX, y: event.clientY } : null;
    // where the view stands, written now: the page opens there
    reportRef.current();
  };
  const onClick = (event) => {
    const p = pressRef.current;
    pressRef.current = null;
    if (!p || Math.hypot(event.clientX - p.x, event.clientY - p.y) > PRESS_SLOP) return;
    if (view.viewer === "pdf" && view.shown) {
      if (event.target.closest?.(".plainTip, .pdfPageWidget, .pdfCtlBox, .pdfPaneFind, .pdfOutlinePanel")) return;
      // Even a very short drag can select a word at reading scale.
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && event.currentTarget.contains(sel.anchorNode)) return;
    }
    // a control's press is its own, but a highlight's note badge with nothing
    // to do here (PdfViewer lets it through) is the page's
    const control = event.target.closest?.("button, a, input, textarea, select, [role='button'], [role='menuitem']");
    if (control && !control.classList.contains("pdfNoteBadge")) return;
    // With Open a note with: Double-click, a mouse's click on a note only
    // selects, here as in the live notes, and the note's second press
    // hands itself over (editor/notePress.js): the page made live by the
    // first would take the place of the view the second was meant for. (A
    // press the note records nothing for, as on a sheet, is the page's.)
    if (awaitsSecond(event.target)) return;
    press();
  };
  const activateRef = useRef(onActivate);
  // A press on a picture, text box or ink has its own activation path.
  // Respect a pinned paper there as well as on the page background.
  activateRef.current = stay && view.viewer === "pdf" && view.shown ? noop : onActivate;
  // What a press hands over besides its target: the notes' folds and the
  // zoom the view shows, which the page opens with.
  const foldsRef = useRef(null);
  const zoomRef = useRef(null);
  const press = useCallback((target) => {
    reportRef.current();
    const with_ = { ...target };
    if (foldsRef.current) with_.folds = foldsRef.current;
    if (zoomRef.current) with_.zoom = zoomRef.current;
    activateRef.current(with_);
  }, []);

  // The page's marks, read-only: its handwriting, text boxes and pictures,
  // by surface (a PDF page's number, a sheet's id), as the live page builds
  // them (ink/useInkSurfaces.js).
  const flat = useMemo(() => flattenBlocks(page.children), [page.children]);
  const inkBlocks = useInkBlocks(flat);
  const marks = useMarks({
    ink: useMemo(() => groupsBySurface(inkBlocks, sheets.length ? inkBySheet(page.children) : new Map()), [inkBlocks, sheets.length, page.children]),
    inkSelection: null, inkFlash: null,
    boxes: useMemo(() => textBoxesBySurface(page.children), [page.children]), boxSel: null, boxFlash: null,
    pictures: useMemo(() => picturesBySurface(page.children), [page.children]), pictureSel: null, pictureFlash: null,
  });
  // The tools a view takes: nothing armed, nothing to act on but a press,
  // and none of the live page's journal, peers' strokes or surface sizes
  // (`preview`, MarkupLayers.jsx).
  const tools = useMemo(() => ({
    readOnly: true, preview: true, canWrite,
    ink: { tool: null, penTool: null, penOnly: false, clip: false, keys: {}, ruler: null, zoom: null, aiWork: null },
    text: { armed: false, style: null, zotero: false },
    actions: { onJump: () => press(), onActivate: () => press() },
  }), [press, canWrite]);

  let body;
  if (page.error) body = (
    <div className="pagePaneHint" role="alert">
      {t("Could not open this page: {message}", { message: page.error })}
      <button type="button" className="uiBtn sm" onClick={() => {
        setPage({ id: null, block: null, children: EMPTY, error: "" });
        setAttempt((n) => n + 1);
      }}>{t("Retry")}</button>
    </div>
  );
  else if (!page.id && !view.shown) body = <div className="pagePaneHint" role="status" aria-busy="true">{t("Loading…")}</div>;
  else if (view.shown && view.spec?.host) {
    body = <DocumentPane view={view} render={{
      pdf: () => <PdfView pageId={pageId} url={url} fileId={fileHash(doc)} children_={page.children} marks={marks} zoomIn={zoomIn} scroll={scroll} startPage={startPage}
        target={target} onTargetApplied={onTargetApplied}
        shared={shared} onScroll={onScroll} onZoom={onZoom} reportRef={reportRef} zoomRef={zoomRef} />,
      notebook: () => <BookView pageId={pageId} sheets={sheets} marks={marks} zoomIn={zoomIn} place={scroll?.place}
        onScroll={onScroll} onZoom={onZoom} reportRef={reportRef} zoomRef={zoomRef} />,
    }} />;
  } else if (view.shown) {
    body = <FileView view={view} pageId={pageId} doc={doc} children_={page.children} zoomIn={zoomIn} scroll={scroll}
      target={target} onTargetApplied={onTargetApplied}
      onScroll={onScroll} onZoom={onZoom} reportRef={reportRef} zoomRef={zoomRef} />;
  } else {
    body = <NotesView pageId={pageId} block={page.block} children_={page.children} flat={flat} title={title} dock={dock} doc={doc}
      hasSheets={sheets.length > 0} notebookView={notebookView} marks={marks} url={url} notesPlace={notesPlace} shared={shared} canWrite={canWrite}
      press={press} foldsRef={foldsRef} onNotesPlace={onNotesPlace} onScroll={onScroll} reportRef={reportRef} />;
  }
  return (
    <PageToolsContext.Provider value={tools}>
      <div className={`pagePane${dock ? " dock" : ""}`} data-page-id={pageId} data-read-view="" onPointerDown={onPointerDown} onClick={onClick}>
        {body}
      </div>
    </PageToolsContext.Provider>
  );
}

// The page's PDF in the viewer the live page uses, at the zoom App opens
// the page at (`zoomIn`: the page's own, else the one on screen), and at
// its place: the exact one it was left at this session (`scroll`), else
// the top of the page it was last read at (`startPage`), as App's coarse
// restore would land it. `fileId`: the page's stored file, whose recognized
// words its pages read (pdf/ocrState.js).
function PdfView({ pageId, url, fileId, children_, marks, zoomIn, scroll, startPage, target, onTargetApplied, shared, onScroll, onZoom, reportRef, zoomRef }) {
  const wrapRef = useRef(null);
  const retryRef = useRef(null);
  const [loading, setLoading] = useState(null);
  const searchRef = useRef(null);
  const translateCtl = useRef(null);
  const [translation, setTranslation] = useState({});
  const [citation, setCitation] = useState(null);
  // Consume a jump only once. The viewer can wait for its own PDF and
  // position the passage after the normal scroll restore, as on a live page.
  useEffect(() => {
    if (!target?.page) return;
    setCitation(target);
    onTargetApplied?.(pageId, target);
  }, [target, onTargetApplied, pageId]);
  const onMarkDone = useCallback(() => setCitation(null), []);
  const [zoom, setZoom] = useState(zoomIn);
  // The page opens at the zoom the view shows (a press hands it over), and
  // keeps one the reader chose here as its own (pageLayouts).
  zoomRef.current = zoom;
  const zoomTo = (z) => { setZoom(z); onZoom?.(pageId, z); };
  const effRef = useRef(1);
  const zoomStep = (dir) => zoomTo(stepZoom(effRef.current, dir));
  const restoreRef = useRef(scroll?.top != null ? scroll : startPage > 1 ? { page: startPage } : null);
  const highlights = useMemo(() => pageHighlights(children_, NO_COUNTS), [children_]);
  const scroller = () => wrapRef.current?.querySelector(".pdfViewer");
  const onLoadState = (loadUrl, st) => {
    if (loadUrl !== url) return;
    if (st.phase === "open") setLoading({ spinner: true, msg: t("Preparing document…") });
    if (st.phase === "error") setLoading({
      error: true, msg: t("PDF load failed — {error}", { error: st.detail || t("unknown error") }),
      action: { label: t("Retry"), run: () => retryRef.current?.() },
    });
    if (st.phase === "painted") setLoading(null);
    if (st.phase !== "layout" && st.phase !== "rendered") return;
    const entry = restoreRef.current, el = scroller();
    if (!entry || !el) return;
    if (entry.page) {
      const box = el.querySelector(`[data-page="${entry.page}"]`);
      if (!box) return;
      el.scrollTo({ ...pageLanding(el, box), behavior: "instant" });
    } else {
      const ratio = (st.scale || effRef.current || 1) / (entry.scale || 1);
      const top = entry.top * ratio, left = (entry.left || 0) * ratio;
      if (el.scrollHeight <= top || el.scrollWidth <= left) return;
      el.scrollTo({ top, left, behavior: "instant" });
    }
    if (st.phase === "rendered") restoreRef.current = null;
  };
  useEffect(() => {
    const el = scroller();
    const report = () => {
      const s = scroller();
      if (!s || restoreRef.current) return;
      const middle = pageInMiddle(s, s.querySelectorAll("[data-page]"));
      onScroll?.(pageId, { top: s.scrollTop, left: s.scrollLeft, scale: effRef.current, flow: shared?.pdfReading?.pageFlow || "down" },
        Number(middle?.dataset.page));
    };
    reportRef.current = report;
    if (!el) return undefined;
    let raf = 0;
    const onScrollEvent = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; report(); }); };
    el.addEventListener("scroll", onScrollEvent, { passive: true });
    return () => { el.removeEventListener("scroll", onScrollEvent); cancelAnimationFrame(raf); reportRef.current = noop; };
  }, [url, pageId, onScroll, reportRef, shared?.pdfReading?.pageFlow]);
  const tools = VIEWER_TOOLS.place(shared?.viewerTools, { pinned: { translate: translationLit(translation) } })
    .filter(({ id, at }) => at === "bar" && (id === "zoom" || (id === "translate" && shared?.pdfTranslation)));
  return (
    <div className="viewerWrap pagePaneViewer" ref={wrapRef}>
      <StatusPill pill={loading} />
      {tools.length ? (
        <div className="pdfCtlBox pdfZoomOverlay">
          {tools.map(({ id }) => id === "zoom"
            ? <PdfZoomButtons key={id} fitsPage={shared?.pdfReading?.pageFlow === "across"} zoomTo={zoomTo} zoomStep={zoomStep} />
            : <PdfTranslateButton key={id} state={translation} control={translateCtl} />)}
        </div>
      ) : null}
      <PdfViewer url={url} highlights={highlights} marks={marks} pdfScaleValue={zoom}
        selectable searchRef={searchRef} paneFind={shared?.paneFind} retryRef={retryRef}
        citation={citation} onMarkDone={onMarkDone}
        {...shared?.pdfTranslation} translateScope={{ url, pageId, file: fileId, stored: !!docIdOf(url) }}
        translateCtlRef={translateCtl} onTranslateState={setTranslation}
        onEffectiveScale={(s) => { effRef.current = s; }} onZoomTo={zoomTo} onLoadState={onLoadState}
        {...shared?.pdfReading} pageId={pageId} fileId={fileId} />
    </div>
  );
}

// A page's document of any other format in the pane the live page uses
// (DocumentPane's own viewers), read-only and with no margin or tool: at
// the zoom App opens the page at (the picture's) and at its place
// (`scroll`: the picture's {top, left, scale}, the code view's {line}),
// reporting where it stands through onScroll and keeping a zoom chosen here
// as the page's own (onZoom). The picture's regions are the page's, under
// image_position (app/treeDerived.js pageHighlights), drawn as made on the
// version the page shows now.
function FileView({ view, pageId, doc, children_, zoomIn, scroll, target, onTargetApplied, onScroll, onZoom, reportRef, zoomRef }) {
  const [zoom, setZoom] = useState(zoomIn);
  zoomRef.current = zoom;
  const [place] = useState(scroll);
  const fileUrl = documentFileUrl(doc, { asset: assetUrl });
  const regions = useMemo(() => pageHighlights(children_, NO_COUNTS, positionKeyOf(doc), fileHash(doc)), [children_, doc]);
  const surface = useMemo(() => ({
    doc, fileUrl, pageId, readOnly: true, preview: true, place, onPlace: (p) => onScroll?.(pageId, p), reportRef, regions,
    mark: target?.kind === "line" ? target : null, onMarkDone: (done) => onTargetApplied?.(pageId, done || target),
    scale: { value: zoom, onZoomTo: (z) => { setZoom(z); onZoom?.(pageId, z); }, onEffectiveScale: noop },
  }), [doc, fileUrl, pageId, place, onScroll, reportRef, regions, zoom, onZoom, target, onTargetApplied]);
  return (
    <div className="viewerWrap pagePaneViewer">
      <DocumentPane view={view} surface={surface} />
    </div>
  );
}

// The page's sheets in the notebook view, read-only: at the zoom and the
// place App opens the page's notebook view at, keeping its own zoom (the
// page's, onZoom) and reporting its place ({place}, onScroll).
function BookView({ pageId, sheets, marks, zoomIn, place, onScroll, onZoom, reportRef, zoomRef }) {
  const wrapRef = useRef(null);
  const [zoom, setZoom] = useState(zoomIn);
  zoomRef.current = zoom;
  useEffect(() => {
    const el = wrapRef.current?.querySelector(".nbViewer");
    const report = () => { const at = el && readPlace(el); if (at) onScroll?.(pageId, { place: at }); };
    reportRef.current = report;
    if (!el) return undefined;
    let raf = 0;
    const onScrollEvent = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; report(); }); };
    el.addEventListener("scroll", onScrollEvent, { passive: true });
    return () => { el.removeEventListener("scroll", onScrollEvent); cancelAnimationFrame(raf); reportRef.current = noop; };
  }, [pageId, onScroll, reportRef]);
  return (
    <div className="viewerWrap pagePaneViewer" ref={wrapRef}>
      <NotebookViewer key={pageId} place={place} sheets={sheets} marks={marks} scaleValue={zoom}
        onEffectiveScale={noop} onZoomTo={(z) => { setZoom(z); onZoom?.(pageId, z); }} readOnly />
    </div>
  );
}

// The page's notes as the live notes window draws them: the title row
// (crumbs left out: they need the page's family), its labels and its
// buttons at rest, and the tree in BlockTree's preview. Inside a group it
// stands where the live notes stand when a page has no viewer (div.main
// pdfHidden); in the dock it is the window's body.
function NotesView({ pageId, block, children_, flat, title, dock, doc, hasSheets, notebookView, marks, url, notesPlace, shared, canWrite, press,
  foldsRef, onNotesPlace, onScroll, reportRef }) {
  const listRef = useRef(null);
  const [folds, setFolds] = useState(() => ({}));
  foldsRef.current = Object.keys(folds).length ? folds : null;
  const view = useMemo(() => ({ editingId: null, folds }), [folds]);
  const rows = useMemo(() => noteRows(children_, shared?.separateHighlights && highlightKey(doc, url)),
    [children_, shared?.separateHighlights, doc, url]);
  const byId = useMemo(() => blocksById(flat), [flat]);
  const prevLabelsRef = useRef(null);
  const refLabelsById = useMemo(() => {
    const next = refLabelsByBlock(children_, byId, shared?.refCache, prevLabelsRef.current);
    prevLabelsRef.current = next;
    return next;
  }, [children_, byId, shared?.refCache]);
  const sheetNumbers = useMemo(() => new Map(sheetsOf(children_).map((s) => [s.id, s.index + 1])), [children_]);
  const highlightColors = useMemo(() => Object.fromEntries(blocksToHighlights(children_).map((h) => [h.id, h.color])), [children_]);
  // Every handler a row may call: a press, or nothing. The rows' write
  // paths are never reached (no editor mounts), but each is a function, so
  // none is called on undefined.
  const rowProps = useMemo(() => {
    const toRow = (id) => press({ edit: { id, clickPos: null } });
    const handlers = {};
    for (const name of ["onShowOnPage", "onInsertSheet", "onNewPage", "onInvite", "onReminderSet", "onAddSheetAfter", "onEnterAttachMode",
      "onUnlinkHighlight", "onMoveHighlight", "onOpenLinkTarget", "onUndo", "onChangeText", "onCaret", "onResolveMerge", "onMergeOpen",
      "onAddChild", "onNewBlock", "onMergeAbove", "onIndent", "onOutdent", "onHop", "onMoveBlock", "onTranscribe", "onCommentPreload", "onProperties",
      "onPropertiesPreload", "onDuplicate", "onMoveToPage", "onMoveObject", "onPasteBlocks", "onStatus", "onBlockDragOver",
      "onBlockDragLeave", "onBlockDrop"]) handlers[name] = noop;
    return {
      ...handlers,
      // the editor's look for an account that may edit, the viewer's for one that may not
      preview: canWrite, readOnly: !canWrite, rootId: pageId, view, focusedId: null, flashingId: null, foldMoving: null,
      aiMarks: null, aiLive: null, aiScan: null, pages: shared?.pages, sheetNumbers, inlineSheets: !(notebookView && hasSheets),
      captureArea: () => null, docNonce: 0, docKey: url, refLabelsById, highlightColors, refCache: shared?.refCache,
      peers: EMPTY, merges: null, mergeOpen: null, enterNewBlock: shared?.enterNewBlock, doubleClickEdits: shared?.doubleClickEdits, keybindings: shared?.keybindings,
      commentCounts: null, commentOpenFor: null,
      setFocusedId: noop, registerRef: noop, getTree: () => children_, lookupBlock: (id) => byId.get(id), mergeNav: () => null,
      onFetchRefs: shared?.onFetchRefs || noop, onCacheRef: shared?.onCacheRef || noop,
      onStartEdit: (id, on, clickPos) => { if (on) press({ edit: { id, clickPos: clickPos || null } }); },
      // A fold is the view's own, as the live notes keep theirs.
      onToggle: (id) => { const b = byId.get(id); if (b) setFolds((f) => ({ ...f, [id]: !isFolded(b, { folds: f }) })); },
      onJump: noop, onBlockRefClick: () => press(), onShowOnPage: () => press(), onDelete: toRow, onEnterSibling: toRow,
      onComment: shared?.commentsOn ? toRow : undefined, onAddToChat: null,
    };
  }, [pageId, view, shared, canWrite, sheetNumbers, notebookView, hasSheets, url, refLabelsById, highlightColors, children_, byId, press]);
  const sheetCtx = useMemo(() => ({
    marks, inkOpen: false, onPen: noop, onPaper: noop, onPaperAll: noop, onAddAfter: noop,
    onNotebookView: !doc ? noop : undefined, onActivate: (id) => press({ edit: { id, clickPos: null } }),
  }), [marks, doc, press]);

  // At the place the page was left at, as the live notes land it (App's
  // landing), and reporting it as the notes scroll.
  const landedRef = useRef(false);
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || landedRef.current || !children_.length) return;
    landedRef.current = true;
    const row = notesPlace?.id ? list.querySelector(`.blockRowWrap[data-block-id="${notesPlace.id}"]`) : null;
    if (row) list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top + (notesPlace.offset || 0);
  });
  useEffect(() => {
    const list = listRef.current;
    const report = () => {
      onNotesPlace?.(pageId, notesPlaceOf(listRef.current));
      // the sheets' place, when they are in the notes (App lands them there too)
      const at = hasSheets && !notebookView && listRef.current ? readPlace(listRef.current) : null;
      if (at) onScroll?.(pageId, { place: at });
    };
    reportRef.current = report;
    if (!list) return undefined;
    let raf = 0;
    const onScrollEvent = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; report(); }); };
    list.addEventListener("scroll", onScrollEvent, { passive: true });
    return () => { list.removeEventListener("scroll", onScrollEvent); cancelAnimationFrame(raf); reportRef.current = noop; };
  }, [pageId, hasSheets, notebookView, onNotesPlace, onScroll, reportRef]);

  const props = block?.properties || {};
  const header = pageHeaderPlaces(shared?.pageHeader || PAGE_HEADER.DEFAULT, {
    comment: !!shared?.commentsOn, attach: !!shared?.labels && (!!doc || canWrite),
    info: !!shared?.labels && (isPdf(doc) || !!props.meta), export: true, delete: !!shared?.labels,
  });
  const chips = shared?.libTree ? filingChips(shared.libTree, { folders: props.folders || [], labels: props.labels || [] }) : { folders: [], labels: [] };
  const flags = shared?.libTree ? pageFlags(shared.libTree, props.labels) : [];
  const sidebar = (
    <div className={`sidebar${canWrite ? "" : " readOnly"}`}>
      <div className="pageTitleRow">
        <div className="pageTitleMain">
          <PageTitle collapsed={folds[pageId]} onCollapsedChange={(folded) => setFolds((f) => ({ ...f, [pageId]: folded }))}
            onRename={canWrite ? () => press({ title: true }) : undefined}>
            {block?.content || title || t("Untitled")}
          </PageTitle>
          {shared?.labels ? (
            <div className="categoryFrontmatter">
              <span className="categoryIcon" title={t("Labels")}><LabelIcon size={14} /></span>
              <span className={`categoryFrontmatterValue ${chips.folders.length || chips.labels.length ? "" : "empty"}`}
                onClick={() => press({ labels: true })}>
                {chips.folders.length || chips.labels.length ? (
                  <>
                    {chips.folders.map((f) => <span key={`f:${f.id}`} className="categoryBadge folderChip">{f.name}</span>)}
                    {chips.labels.map((l) => <span key={`l:${l.id}`} className="categoryBadge">{l.name}</span>)}
                  </>
                ) : t("Add labels...")}
              </span>
            </div>
          ) : null}
        </div>
        {/* in the Notes window, its title bar, as the live page's (InWindowHeader) */}
        <div className="pageHeadSide">
          <InWindowHeader>
          <div className="pageActionCol" {...(shared?.openBarMenu ? barPress("page-header", (menu) => shared.openBarMenu({ ...menu, offered: header.all })) : {})}>
            {/* the live page's flag slot, as it draws it; a press makes the pane live */}
            {shared?.labels ? (
              <FlagSlot flags={flags} first={defaultFlag(shared.libTree.flags)} size={16} className="pageFlags"
                {...(shared.canWrite ? { onSet: () => press(), onClear: () => press(), onMenu: () => press() } : {})} />
            ) : null}
            {/* the account's mode, as the live page's header has it where it may be changed */}
            {shared?.review ? <ReviewModeStandIn pageId={pageId} onPress={() => press()} /> : null}
            {shared?.labels && hasSheets && !doc ? (
              <button type="button" className="uiBtn sm ghost" tabIndex={-1} onClick={() => press()}><NotebookIcon size={16} /> {t("Notebook")}</button>
            ) : null}
            {/* the live page's buttons in the account's order (pageHeaderPlaces), then its ⋯ */}
            {header.shown.map((id) => {
              const Icon = barIcon("page-header", PAGE_HEADER.item(id));
              return (
                <BarItem key={id} id={id}>
                  <button type="button" tabIndex={-1} disabled={id === "delete" && !canWrite} onClick={() => press()}
                    className={`pageActionBtn${{ comment: " pageCommentBtn", delete: " pageDeleteBtn" }[id] || ""}${header.folds.includes(id) ? " pageFold" : ""}`}><Icon size={16} /></button>
                </BarItem>
              );
            })}
            {header.more.length || header.folds.length ? <button type="button" className={`pageActionBtn${header.more.length ? "" : " pageFoldMore"}`} tabIndex={-1} onClick={() => press()}><MoreIcon size={16} /></button> : null}
          </div>
          </InWindowHeader>
        </div>
      </div>
      <div className="blockList" ref={listRef} style={shared?.textScaleStyle}>
        <FileChipContext.Provider value={shared?.fileChipCtx || null}>
          <NoteSheetContext.Provider value={sheetCtx}>
            <BlockTree blocks={rows} readOnly={!canWrite} rowProps={rowProps} zoteroLock={props.zotero_readonly ? pageId : ""} />
          </NoteSheetContext.Provider>
        </FileChipContext.Provider>
      </div>
    </div>
  );
  return dock ? sidebar : <div className="main pdfHidden">{sidebar}</div>;
}
