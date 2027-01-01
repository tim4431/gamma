import { clampZoom, stepZoom } from "../shared/model/zoom.js";
import { buildSearchRegex } from "../shared/lib/textnorm.js";
import { pagePlainText } from "./pageChars.js";

// Both engines and all panes use the same dispatch. It loads with voice
// mode, so even a split layout pays nothing for voice tools at startup.
export function runVoiceReader(handle, command) {
  const view = handle.current?.voiceView(command.signal);
  if (!view) return { error: "unavailable" };
  if (command.type === "status") {
    return { page: view.at, pages: view.numPages, zoom: Math.round(view.scale * 100), flow: view.pageFlow };
  }
  if (command.type === "highlight") return view.highlight();
  if (command.type === "move" || command.type === "page") {
    const target = command.type === "move" ? view.at + command.delta : command.page;
    if (!Number.isInteger(target)) return { error: "invalid" };
    // Finish measuring and scrolling before a subsequent read or comparison.
    if (command.signal && view.scrollTo) {
      const page = Math.max(1, Math.min(view.numPages, target));
      return view.scrollTo({
        position: { pageNumber: page }, offset: 0, behavior: "instant", signal: command.signal,
      }).then(() => view.current() ? { page } : { error: "unavailable" });
    }
    const page = view.jumpToPage(target);
    return page ? { page } : { error: "unavailable" };
  }
  return readerAction(command, view).catch(() => ({ error: "unavailable" }));
}

async function readerAction(command, view) {
  const { current, at, numPages, viewer, across } = view;
  if (!current()) return { error: "unavailable" };
  if (command.type === "read" || command.type === "translate") {
    const pn = command.page ?? at;
    if (!Number.isInteger(pn) || pn < 1 || pn > numPages) return { error: "invalid" };
    if (command.type === "translate") {
      if (!view.translate) return { error: "unavailable" };
      return voiceTranslate(command.mode, pn, view.translation(pn), view.translate);
    }
    const page = await view.pdfDoc.getPage(pn);
    if (!current()) return { error: "unavailable" };
    const tc = await view.pageText(page);
    if (!current()) return { error: "unavailable" };
    if (!view.nearView(pn)) page.cleanup();
    return { page: pn, pages: numPages, ...voiceExcerpt(tc.items) };
  }
  if (command.type === "find") {
    if (!view.search || !view.scrollTo) return { error: "unavailable" };
    const show = async (hit, signal) => {
      const position = { pageNumber: hit.page, width: hit.pageW, height: hit.pageH, boundingRect: hit.rects[0] };
      await view.scrollTo({ position, signal, behavior: "auto" });
      if (current()) view.setVoiceHit(hit);
    };
    return voiceFind(command, view.cursor, view.search, show, current);
  }
  if (command.type === "zoom") {
    if (!view.onZoomTo) return { error: "unavailable" };
    const { widths, heights, scale } = view;
    const next = voiceZoom(command, { scale, across, viewer, fit: () => view.fitScale(widths, heights),
      width: widths[at - 1], height: heights[at - 1] });
    if (!next) return { error: "invalid" };
    if (command.mode === "fit_page") {
      if (next.scale === scale) view.landOnPage(at, scale);
      else view.flowPageRef.current = at;
    }
    view.onZoomTo(next.value);
    return { zoom: Math.round(next.scale * 100) };
  }
  if (command.type === "scroll") {
    const { direction, screens = 1 } = command;
    if (!["up", "down"].includes(direction) || !Number.isFinite(screens) || screens <= 0 || screens > 10) return { error: "invalid" };
    const pixels = (direction === "up" ? -1 : 1) * screens * (across ? viewer.clientWidth : viewer.clientHeight);
    viewer.scrollBy({ [across ? "left" : "top"]: pixels, behavior: "instant" });
    return { page: view.viewportPage() };
  }
  return { error: "invalid" };
}

// The toolbar button toggles or cancels depending on state. Spoken requests
// are directional: repeating "enable translation" must never cancel work or
// hide a cached translation. Report job dispatch, not successful completion.
export function voiceTranslate(mode, page, state, ctl) {
  if (!ctl) return { error: "unavailable" };
  if (mode === "off" || mode === "stop" || mode === "hide") {
    if (mode !== "hide" && state.running) ctl.halt();
    if (mode !== "stop") ctl.setShown(false);
    if (mode === "stop") return { translation: state.running ? "stopped" : "idle" };
    return { translation: mode === "off" ? "off" : "hidden" };
  }
  if (mode !== "document" && mode !== "page") return { error: "invalid" };
  const whole = mode === "document";
  if (state.running || (whole ? state.docDone : state.current)) {
    if (!state.running && !state.pages) return { error: "noText" };
    ctl.setShown(true);
    return { translation: state.running ? "running" : "shown" };
  }
  const started = whole ? ctl.translateDoc() : ctl.translatePage(page);
  if (!started) return { error: "unavailable" };
  return whole ? { translation: "started_document" } : { translation: "started_page", page };
}

// The toolbar's 20% steps use the effective scale, including a fit. The
// viewer's adaptive "page-width" fits the whole page in horizontal flow,
// so a request for the other kind of fit uses this page's dimensions.
export function voiceZoom({ mode, percent }, { scale, across, fit, width, height, viewer }) {
  let next;
  if (mode === "in" || mode === "out") next = stepZoom(scale, mode === "in" ? 1 : -1);
  else if (mode === "percent" && Number.isFinite(percent) && percent > 0) next = percent / 100;
  else if (mode === "fit_width" || mode === "fit_page") {
    if (across === (mode === "fit_page")) {
      const adaptive = fit();
      return adaptive ? { value: "page-width", scale: adaptive } : null;
    }
    if (!(width > 0 && height > 0 && viewer.clientWidth && viewer.clientHeight)) return null;
    next = viewer.clientWidth / width;
    if (mode === "fit_page") next = Math.min(next, viewer.clientHeight / height);
  } else return null;
  const value = Math.round(clampZoom(next) * 10000) / 10000;
  return { value, scale: value };
}

// Only the requested page's excerpt leaves the reader. Avoid cutting a
// supplementary character in half at the limit.
export function voiceExcerpt(items) {
  const raw = pagePlainText(items).trim();
  if (!raw) return { error: "noText" };
  const text = raw.slice(0, 4000).replace(/[\uD800-\uDBFF]$/, "");
  return { text, truncated: text.length < raw.length };
}

// Ctrl+F supplies the same OCR-aware hits, but the voice cursor moves
// independently of an open search panel. A new query starts at its first
// match (at the last when going backwards).
export async function voiceFind({ query, direction = "first", signal }, cursor, search, show, current) {
  if (query == null && direction !== "first") query = cursor.query;
  if (typeof query !== "string" || query.length > 256 || !["first", "next", "previous"].includes(direction)) return { error: "invalid" };
  const re = buildSearchRegex(query.trim());
  if (!re) return { error: "invalid" };
  const hits = await search(re, current);
  if (!current() || hits.stale) return { error: "unavailable" };
  if (!hits.length) return { error: "notFound" };
  let index = direction === "previous" ? hits.length - 1 : 0;
  if (direction !== "first" && re.source.toLowerCase() === cursor.key) {
    index = (cursor.index + hits.length + (direction === "next" ? 1 : -1)) % hits.length;
  }
  const hit = hits[index];
  await show(hit, signal);
  if (!current()) return { error: "unavailable" };
  Object.assign(cursor, { query, key: re.source.toLowerCase(), index });
  return { page: hit.page, index: index + 1, matches: hits.length, snippet: hit.snippet };
}
