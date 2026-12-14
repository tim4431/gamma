"""Read a single scanned page for a missing citation. No document OCR job,
staging or writes: the answer is just the rectangles for this viewer."""

import os
import threading
from functools import lru_cache

from . import highlight_relocate as hr, ocr_engine, ocr_run, pdf_ocr, pdf_text, ratelimit
from .logbuf import log

# Keep foreground requests from filling the request pool with rasters
# waiting for a document job. The engines still share ocr_workers.
_slots = threading.BoundedSemaphore(2)


def check_rate(user_id: str):
    """One budget for server recognitions and window word submissions."""
    ratelimit.check(f"ocr-citation:{user_id}", 30, 60)


@lru_cache(maxsize=8)
def _read(src, page, langs, file_version, model_tag):
    """Reuse the words across quotes and zooms. Key on the actual file
    and models too: the bytes at a linked file's path may change."""
    if not _slots.acquire(timeout=2):
        raise TimeoutError("citation OCR busy")
    try:
        raster, _ = pdf_text.page_raster(src, page, ocr_engine.render_zoom, annots=False, grey=True)
        if raster is None:
            raise ValueError("page unavailable")
        words = ocr_engine.recognize(raster, langs=langs, timeout_ms=15_000, wait=5)
        if words is None:
            raise ValueError("recognition failed")
        return pdf_ocr.clean_lines(ocr_run.to_lines(words, raster))
    finally:
        _slots.release()


def lookup(src, page: int, quote: str, user_id: str) -> dict:
    """Called after the normal lookup missed, for a member's session.
    A window-only installation gets the models for its one-page read."""
    missing = {"status": "missing"}
    if len(hr.normalize_quote(quote)) < hr.MIN_NEEDLE:
        return missing
    with pdf_text.GlyphPages(src) as pdf:
        if not pdf.scan_kind(page):
            return missing
    capability = ocr_engine.capability()
    if not capability:
        return missing
    langs = ocr_engine.HAN_LANGS if hr.has_han(quote) else ocr_engine.LANGS
    tag = ocr_engine.models_tag(langs)
    if not tag:
        return missing
    if capability["where"] == "window":
        return {**missing, "ocr": {"langs": langs, "models": f"/api/ocr/models/{tag}"}}
    check_rate(user_id)
    try:
        st = os.stat(src)
        lines = _read(src, page, langs, (st.st_size, st.st_mtime_ns), tag)
    except Exception as exc:  # the citation can still open its page
        log.warning(f"[ocr] could not read page {page} for a citation: {exc}")
        return missing
    return hr.cite_lines(lines, quote, page)
