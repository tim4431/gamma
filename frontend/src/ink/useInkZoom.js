// The zoom window (docs/dev/handwriting.md "Client", ink/zoomWindow.js
// for its rules, ink/ZoomWindow.jsx for its panel): the window on one PDF
// page, session state that goes with the strip, the page, the PDF, the
// notebook view and available space; opening it on the page in view,
// its New line, and the panel's and the layers' changes to it. App
// composes it after the ruler.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { t } from "../shared/i18n/i18n.js";
import { visiblePart } from "./useInkSurfaces.js";
import { ZOOM_CHROME, moveTo, moveWindow, newLine, openWindow, setMag, zoomFitsViewer } from "./zoomWindow.js";   // the zoom window's rules

// focusedBlockId: the open page; another one closes the window.
// readOnly: no window opens. stripOpen: the strip is up, the only time
// the viewer is measured for the panel (`zoomFits`). pdfHidden, notebook:
// the viewer shows no PDF page, or the notebook view's sheets; either
// closes it. inkZoomHeight: this
// browser's height of the panel in css px. viewerWrapRef: the viewer's
// wrapper, read when the window opens. pasteTarget(): the surface in
// view (useInkSurfaces.js). setStatus: the status pill.
export function useInkZoom({ focusedBlockId, readOnly, stripOpen, pdfHidden, notebook, inkZoomHeight,
  viewerWrapRef, pasteTarget, setStatus }) {
  // The zoom window (ink/zoomWindow.js, docs/dev/handwriting.md "Zoom
  // window"): {page, x, y, w, h, mag, line, x0} in the PDF page's points
  // while it is open — session state, gone with the strip and with the page
  // — and the size of its page in points.
  const [inkZoom, setInkZoom] = useState(null);
  const inkZoomSizeRef = useRef(null);
  // The strip closes (App's closeInkStrip): the window closes.
  const clearInkZoom = useCallback(() => setInkZoom(null), []);
  useEffect(() => { setInkZoom(null); }, [focusedBlockId, pdfHidden, notebook]);
  // Measure the wrapper. The scroller itself shrinks as the panel opens.
  const [zoomFits, setZoomFits] = useState(false);
  useLayoutEffect(() => {
    const wrap = viewerWrapRef.current;
    if (!stripOpen || !wrap) { setZoomFits(false); return; }
    function measure() {
      const fits = zoomFitsViewer(wrap.clientWidth, wrap.clientHeight);
      setZoomFits(fits);
      if (!fits) setInkZoom(null);
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(wrap);
    return () => observer.disconnect();
  }, [stripOpen, viewerWrapRef, focusedBlockId, pdfHidden, notebook]);
  // The zoom window (More → Zoom window, Z): opened on the PDF page in view,
  // its middle at the middle of what shows of the page above where the panel
  // will stand, or closed.
  function toggleInkZoom() {
    if (!zoomFits || readOnly) return;
    if (inkZoom) { setInkZoom(null); return; }
    const target = pasteTarget();
    if (!target || typeof target.page !== "number") { setStatus(t("The zoom window works on PDF pages.")); return; }
    const height = inkZoomHeight;
    const scroller = viewerWrapRef.current?.querySelector(".pdfViewer");
    const wrap = scroller?.querySelector(`.pdfPageWrap[data-page="${target.page}"]`);
    const k = wrap ? wrap.getBoundingClientRect().width / target.size.width : 0;
    const seen = visiblePart(target.page, target.size);
    const visible = seen && k > 0 ? { ...seen, height: Math.max(1, seen.height - height / k) } : seen;
    inkZoomSizeRef.current = target.size;
    setInkZoom(openWindow(target.page, target.size, visible, { width: scroller?.clientWidth || 600, height: height - ZOOM_CHROME }));
  }
  // Enter while the window is open: its New line.
  function inkZoomNewLine() {
    const size = inkZoomSizeRef.current;
    if (size) setInkZoom((win) => (win ? newLine(win, size) : win));
  }
  // The panel's own changes (its bar, the auto-advance, its view's size):
  // `update(window) → next`, null closing it.
  const changeInkZoom = useCallback((update) => setInkZoom((win) => (win ? update(win) : win)), []);
  // The page's layers: the window's box dragged ({x, y}, its line starting
  // there) or resized ({mag}), or a blank tap on a PDF page ({at, size}: the
  // window centred there, on that page).
  function handleInkZoom(page, patch) {
    if (typeof page !== "number" || !patch) return;
    if (patch.at && patch.size) inkZoomSizeRef.current = patch.size;
    const size = inkZoomSizeRef.current;
    setInkZoom((win) => {
      if (!win || !size) return win;
      if (patch.at) return moveTo(win, page, patch.at, size);
      if (page !== win.page) return win;
      return "mag" in patch ? setMag(win, patch.mag, null, size) : moveWindow(win, patch, size);
    });
  }
  return { inkZoom, zoomFits, toggleInkZoom, inkZoomNewLine, changeInkZoom, handleInkZoom, clearInkZoom };
}
