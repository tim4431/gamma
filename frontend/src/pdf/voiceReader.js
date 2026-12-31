import { clampZoom } from "../shared/model/zoom.js";
import { buildSearchRegex } from "../shared/lib/textnorm.js";
import { pagePlainText } from "./pageChars.js";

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
  const now = Math.round(scale * 100);
  let next;
  if (mode === "in") next = (Math.floor(now / 20) + 1) / 5;
  else if (mode === "out") next = (Math.ceil(now / 20) - 1) / 5;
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
