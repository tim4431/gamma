// Where a chat citation's quote stands in its page's PDF, as the server
// finds it (GET /api/pages/{id}/citation; docs/dev/pdf_citations.md "AI
// citation links"): the finder a replaced PDF's highlights are placed by,
// over the MuPDF text the model quoted from, on the cited page or one beside
// it. URL parsing for citation links lives in shared/model/gammaLinks.js.
//
//   {status: "matched", page, match, rects}  match 1 for an exact copy, else
//                                            how alike (0.8 to 0.99); rects
//                                            [x1, y1, x2, y2] fractions of
//                                            the page, top-left origin
//   {status: "ambiguous", page}              two places read as alike
//   {status: "missing"}                      nothing reads alike enough
//
// On a scan the server may ask this window to read the cited page. Send
// only its words to the matcher. No OCR job, changes to the document or
// saved words. A failed lookup leaves the page open without a mark.
const missing = Object.freeze({ status: "missing" });
export async function locateCitation({ pageId, page, quote, box }, {
  signal: outer, pdfDoc, apiJson, load = () => import("./ocrTab.js"), timeout = 120_000,
}) {
  if (outer.aborted) return missing;
  // A visual citation already has the area note's top-left page fractions.
  // It needs neither text lookup nor OCR, even on a scan.
  if (box) return { status: "matched", page, match: 1, rects: [box] };
  const ctl = new AbortController(), { signal } = ctl;
  const cancel = () => ctl.abort();
  outer.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(cancel, timeout);
  // A worker that never became ready can stay pending even after it ends.
  const stopped = new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  const wait = (task) => Promise.race([task, stopped]);
  try {
    const params = new URLSearchParams({ pdf_page: String(page), quote });
    const place = await wait(apiJson(`/api/pages/${encodeURIComponent(pageId)}/citation?${params}`, { signal }));
    if (place.status !== "missing") return place;
    const { models, langs } = place.ocr || {};
    if (!pdfDoc || typeof models !== "string" || !/^\/api\/ocr\/models\/[a-zA-Z0-9_-]+$/.test(models)
        || (langs !== "chi_sim+eng" && langs !== "eng+fra+deu")) return missing;
    const { citationOcr } = await wait(load());
    const picture = await wait(citationOcr.raster(pdfDoc, page, signal));
    if (!picture || signal.aborted) return missing;
    const worker = citationOcr.worker(models, langs);
    let tsv;
    try {
      await wait(worker.ready);
      tsv = await wait(worker.recognize(picture.pgm, picture.dpi));
    } finally {
      worker.terminate();
    }
    const lines = citationOcr.parseTsv(tsv, picture.width, picture.height);
    if (!lines?.length || signal.aborted) return missing;
    const body = JSON.stringify({ page, quote, lines });
    if (new TextEncoder().encode(body).length > citationOcr.maxBody) return missing;
    return await wait(apiJson("/api/ocr/citation", {
      method: "POST", headers: { "Content-Type": "application/json" }, body, signal,
    }));
  } catch {
    return missing;
  } finally {
    clearTimeout(timer);
    outer.removeEventListener("abort", cancel);
  }
}

// A matched place's marks in the page's percentages, one per rectangle.
export function citationMarks(place) {
  return place?.status === "matched" && Array.isArray(place.rects)
    ? place.rects.map(([x1, y1, x2, y2]) => ({ left: x1 * 100, top: y1 * 100, width: (x2 - x1) * 100, height: (y2 - y1) * 100 }))
    : [];
}
