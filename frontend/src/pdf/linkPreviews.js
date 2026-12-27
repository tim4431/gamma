// What the preview of a link inside a PDF shows (pdf/LinkPreview.jsx,
// docs/dev/pdf_citations.md "Links inside the PDF"): the place a destination
// names, read from its page's text (linkTarget.js), and that page's picture.
// Both come from the open document, so a shared page previews as an own one
// does, and both are kept while it is open: a paper's citations lead to the
// same two or three pages, and the second one costs nothing.
import { basePlan, renderRegion, ROOMY } from "./pageRaster.js";
import { pageText } from "./pageText.js";
import { textRuns } from "./pdfTranslate.js";
import { CANVAS_MAX_PIXELS } from "../shared/lib/canvasSize.js";
import { VIEWPORT_PAD } from "../shared/ui/placement.js";
import { linkTarget, readTargets, resolveDest } from "./linkTarget.js";

// The pages whose text is kept, and the canvas pixels kept beyond what is on
// screen: one full canvas, a few pages, none on an engine with tight canvas
// limits.
const PAGES_KEPT = 12;
const PIXELS_KEPT = ROOMY ? CANVAS_MAX_PIXELS : 0;

async function readPage(page) {
  const { items, styles } = await pageText(page);
  const { transform } = page.getViewport({ scale: 1 });
  return readTargets(textRuns(items, transform, { styles }));
}

// `isNear(pageNumber)`: the viewer has that page in or by its view, and so
// uses what pdf.js holds of it. A page drawn only for a preview gives that
// back once it is drawn.
export function createLinkPreviews(doc, { annotationMode, isNear = () => true } = {}) {
  const pages = new Map(); // pageNumber -> {text, picture}, the last used at the end
  let drawing = null;      // the picture last asked for, while it is drawn

  function entryOf(pageNumber) {
    const entry = pages.get(pageNumber) || { text: null, picture: null };
    pages.delete(pageNumber);
    pages.set(pageNumber, entry);
    for (const [n, old] of pages) {
      if (pages.size <= PAGES_KEPT) break;
      if (!old.picture?.users) { free(old); pages.delete(n); }
    }
    return entry;
  }

  function free(entry) {
    const { picture } = entry;
    if (!picture) return;
    entry.picture = null;
    if (picture === drawing) drawing = null;
    if (!picture.drawn) picture.task?.cancel();
    if (picture.canvas) picture.canvas.width = picture.canvas.height = 0;
  }

  // Pictures nobody shows: the drawn ones, the last used first, within the
  // budget; of those still being drawn only the last one asked for, which a
  // pointer leaving a link may come back to.
  function trim() {
    let room = PIXELS_KEPT;
    for (const entry of [...pages.values()].reverse()) {
      const p = entry.picture;
      if (!p || p.users) continue;
      if (!p.drawn) { if (p !== drawing) free(entry); continue; }
      room -= p.canvas.width * p.canvas.height;
      if (room < 0) free(entry);
    }
  }

  // Drawings nobody waits for any more: one at a time, and none left behind
  // by a pointer passing over links that lead to many pages.
  function abort() {
    for (const entry of pages.values()) if (entry.picture && !entry.picture.drawn && !entry.picture.users) free(entry);
  }

  return {
    abort,

    // {pageNumber, page, size, view, mark, fit} of a link's `dest`
    // (linkTarget's), or null for one that leads nowhere.
    async locate(dest) {
      try {
        const at = await resolveDest(doc, dest);
        if (!at) return null;
        const { width, height } = at.page.getViewport({ scale: 1 }), size = { width, height };
        const entry = entryOf(at.pageNumber);
        const reading = (entry.text ||= readPage(at.page).catch(() => null));
        const text = await reading;
        // A scan's words may still be on their way: read again next time.
        if (!text && entry.text === reading) entry.text = null;
        return { ...at, size, ...linkTarget(text, at.spot, size, typeof dest === "string" ? dest : "") };
      } catch {
        return null; // a broken destination, or the document is going away
      }
    },

    // The page's picture for a preview at `scale` css px a point: {canvas,
    // drawn, ready}, `ready` resolving to whether it was drawn. The caller
    // holds it until `release`; one nobody holds may be dropped.
    picture({ pageNumber, page, size }, scale) {
      const entry = entryOf(pageNumber);
      const plan = basePlan(size.width * scale, size.height * scale, window.devicePixelRatio);
      if (entry.picture && entry.picture.width < plan.width * 0.9) free(entry);
      if (entry.picture) { entry.picture.users++; return entry.picture; }
      abort();
      const picture = { width: plan.width, canvas: null, task: null, drawn: false, users: 1, ready: null };
      const failed = () => { picture.task = null; if (entry.picture === picture) free(entry); return false; };
      entry.picture = drawing = picture;
      try {
        Object.assign(picture, renderRegion(page, { scale, width: plan.width, height: plan.height, annotationMode }));
        picture.ready = picture.task.promise.then(() => {
          picture.drawn = true;
          if (drawing === picture) drawing = null;
          if (!isNear(pageNumber)) page.cleanup();
          trim();
          return true;
        }).catch(failed);
      } catch {
        picture.ready = Promise.resolve(failed()); // no canvas to be had
      }
      return picture;
    },

    release(picture) {
      if (!picture) return;
      picture.users--;
      trim();
    },

    clear() {
      for (const entry of pages.values()) free(entry);
      pages.clear();
    },
  };
}

// --- the card's size and place ----------------------------------------------------

// Between the link and its card.
const GAP = 6;
const BORDER = 1;
// The widest a card is, and the share of the window's height it may take.
const MAX_WIDTH = 680;
const MAX_HEIGHT = 0.6;
// Text is shown at the viewer's own zoom within these (css px a point), and
// only a narrow window takes it below them; a figure is made as small as it
// takes to be seen whole, down to its own least.
const READING = [1.25, 1.8];
const LEAST = { text: 0.8, figure: 0.4 };

export const readingScale = (zoom) => Math.min(READING[1], Math.max(READING[0], zoom || 1));

// Where the card of a target (`view`, `fit`: linkTarget's) goes and how large
// its page is drawn: under the link (`anchor`, its rect) where it fits, else
// on the side with more room, never over it, centred on it. It stays in the
// viewer (`viewer`, its rect) when that is wide enough, else in the window
// (`win`, {width, height}). `foot` is the height of the card's own line.
// {left, top, width, height, scale}: width and height are the picture's.
export function previewBox({ anchor, viewer, win, view, fit, scale, foot = 0 }) {
  const top = Math.max(0, viewer.top) + VIEWPORT_PAD, bottom = Math.min(win.height, viewer.bottom) - VIEWPORT_PAD;
  const above = anchor.top - GAP - top, below = bottom - anchor.bottom - GAP;
  const chrome = foot + 2 * BORDER;
  const wanted = Math.min(MAX_WIDTH, view.width * scale + 2 * BORDER);
  const inViewer = Math.min(win.width, viewer.right) - Math.max(0, viewer.left) - 2 * VIEWPORT_PAD >= wanted;
  const left = (inViewer ? Math.max(0, viewer.left) : 0) + VIEWPORT_PAD;
  const right = (inViewer ? Math.min(win.width, viewer.right) : win.width) - VIEWPORT_PAD;
  const maxW = Math.min(MAX_WIDTH, right - left) - 2 * BORDER;
  const maxH = Math.max(0, Math.min(win.height * MAX_HEIGHT, Math.max(above, below)) - chrome);
  const whole = Math.min(scale, maxW / view.width, fit ? maxH / view.height : Infinity);
  const k = Math.max(whole, fit ? LEAST.figure : LEAST.text);
  const width = Math.floor(Math.min(maxW, view.width * k)), height = Math.floor(Math.min(maxH, view.height * k));
  const under = height + chrome <= below || below >= above;
  const x = (anchor.left + anchor.right) / 2 - width / 2 - BORDER;
  return {
    left: Math.round(Math.max(left, Math.min(x, right - width - 2 * BORDER))),
    top: Math.round(under ? anchor.bottom + GAP : anchor.top - GAP - height - chrome),
    width, height, scale: k,
  };
}
