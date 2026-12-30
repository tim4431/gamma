import { clampZoom } from "../shared/model/zoom.js";
import { buildSearchRegex } from "../shared/lib/textnorm.js";
import { pagePlainText } from "./pageChars.js";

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
