// The surface App hands the document panes of its own (DocumentPane.jsx's
// text, picture, player and file viewers; docs/dev/documents.md "Viewers"):
// one object built from App's state and handlers, and the place a viewer
// reports where it stands through. App only wires: the handlers reach the
// viewer through stable closures that read App's latest, so the surface
// changes with what the viewer shows and never with a render of App alone.
// Beside it, what the paperclip's Replace accepts for a document.
import { useMemo, useRef } from "react";
import { EXTENSIONS } from "./formats.js";

// The handlers a surface carries, each null when App gives none (the
// viewer then leaves the control out: no region drag nor selection tip
// when read-only, no Show in folder off the desktop). The region handlers
// serve a text file's ranges too; onAnchor(position, quote, extras) makes
// one from the code view's selection (→ the new highlight's id),
// onHighlightAction(id, action, value) is the bar over one just made, and
// onChatSelection(text, additive, {line, end, file}) hands the chat a
// selection of lines ("" for a plain click, which clears the chat's set).
// onFileFlush(pageId, mode) and onStatus(text) serve the code view's
// own Editing / Reviewing / Reading switcher (editor/ReviewMode.jsx
// FileMode), left out without them (a viewer, a share link).
const HANDLERS = ["onZoomTo", "onEffectiveScale", "onPlace", "onMarkDone", "onRegion", "onRegionJump", "onRegionContext",
  "onRegionThread", "onMarginLost", "onAskRegion", "onReveal", "onAnchor", "onHighlightAction", "onChatSelection",
  "onFileFlush", "onStatus", "onGitHub"];

// The extensions a replacement of `doc` may bring, for the file picker's
// accept: the registry rows of the document's format (formats.js), "" for
// no document or an unknown format (the picker then takes any file).
export function replaceAccept(doc) {
  if (!doc?.format) return "";
  return Object.entries(EXTENSIONS).filter(([, row]) => row.format === doc.format).map(([ext]) => ext).join(",");
}

// `state`: {doc, fileUrl, pageId, readOnly, hidden, phone, review, writable, scale
// (App's pdfScale), mark, regions (the placed highlights: a picture's
// regions, a text file's ranges), anchors, flashId, regionMode, moveMode,
// commentMargin, marginRef, scrollRef, captureRef}; `review` how the
// suggestions of the page's file show (App's: "decide", "draw" on a file set
// to Reading, null for a viewer or a share link), which the code view draws
// the changes to its file by; `writable` the code view may edit its file, a
// work folder's or a stored text document (TextViewer.jsx); `moveMode` a
// highlight waits to be moved to the next selection (App's moveHighlightId,
// the PDF's moveMode); `mark` a line link's target on this
// page ({kind: "line", line, to, quote}, or `scrollOnly` for Back's return
// to a line), or a jump to a hunk of its file ({kind: "hunk", change}),
// which the viewer ends with onMarkDone; `handlers`: HANDLERS'
// functions, or null, and `placeOf()`, where the page's viewer last stood
// (read once per page: a viewer takes its place as it mounts). →
// {surface, reportRef}: the surface, memoised on what it shows, and the ref
// the viewer sets to report its place (App's captureScrollPos and navEntry
// call it).
export function useViewerSurface(state, handlers) {
  const reportRef = useRef(null);
  const fns = useRef(handlers);
  fns.current = handlers;
  const given = HANDLERS.map((k) => !!handlers[k]);
  const { doc, fileUrl, pageId, githubFolder, githubEditor, readOnly, hidden, phone, review = null, writable = false, scale, mark = null, regions, anchors,
    flashId, regionMode, moveMode = false, commentMargin, marginRef, scrollRef, captureRef } = state;
  const surface = useMemo(() => {
    const call = (k) => (fns.current[k] ? (...args) => fns.current[k]?.(...args) : null);
    return {
      doc, fileUrl, pageId, readOnly, hidden, phone, review, writable,
      scale: { value: scale, onZoomTo: call("onZoomTo"), onEffectiveScale: call("onEffectiveScale") },
      place: fns.current.placeOf?.() ?? null, onPlace: call("onPlace"), reportRef,
      mark, onMarkDone: call("onMarkDone"),
      regions, anchors, flashId, regionMode, moveMode,
      onRegion: call("onRegion"), onRegionJump: call("onRegionJump"), onRegionContext: call("onRegionContext"), onRegionThread: call("onRegionThread"),
      commentMargin, marginRef, onMarginLost: call("onMarginLost"), scrollRef, captureRef,
      onAskRegion: call("onAskRegion"), onReveal: call("onReveal"),
      onAnchor: call("onAnchor"), onHighlightAction: call("onHighlightAction"), onChatSelection: call("onChatSelection"),
      githubFolder, githubEditor, onGitHub: call("onGitHub"),
      onFileFlush: call("onFileFlush"), onStatus: call("onStatus"),
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `given` stands for the handlers' presence
  }, [doc, fileUrl, pageId, githubFolder, githubEditor, readOnly, hidden, phone, review, writable, scale, mark, regions, anchors, flashId, regionMode, moveMode,
    commentMargin, marginRef, scrollRef, captureRef, ...given]);
  return { surface, reportRef };
}
