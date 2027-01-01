// A document-only find bar for split readers. The workspace search panel
// and voice requests can use the same viewer concurrently: each local
// search has its own cancellation check and leaves their results alone.
import React, { useLayoutEffect, useRef, useState } from "react";
import { t } from "../shared/i18n/i18n.js";
import { composing } from "../shared/lib/hotkeys.js";
import { buildSearchRegex } from "../shared/lib/textnorm.js";
import { ChevronDownIcon, ChevronUpIcon, SearchIcon, XIcon } from "../shared/ui/Icons";
import "./pdfPaneFind.css";

function reveal(scrollRef, hit, signal) {
  scrollRef.current?.({
    position: { pageNumber: hit.page, width: hit.pageW, height: hit.pageH, boundingRect: hit.rects[0] },
    signal,
  });
}

export function PdfPaneFind({ pageId, memory, searchRef, scrollRef, onMarks, revision, children }) {
  // Retain only the query and match index, never PDF content. Moving the
  // editor to the other pane restores the marks without taking focus or
  // scrolling the reader back to the last match.
  const [find, setFind] = useState(() => memory.get(pageId) || null);
  const [hits, setHits] = useState(null);
  const query = find?.query || "";
  const count = (find && hits?.length) || 0;
  const at = count ? Math.min(find.index, count - 1) : 0;
  const input = useRef(null);
  const toggle = useRef(null);
  const focusOnOpen = useRef(false);
  const seek = useRef(false);
  const save = (next) => {
    if (next) memory.set(pageId, next);
    else memory.delete(pageId);
    setFind(next);
  };
  const close = () => {
    setHits(null);
    save(null);
    toggle.current?.focus();
  };
  useLayoutEffect(() => {
    if (focusOnOpen.current) input.current?.focus();
    focusOnOpen.current = false;
  }, [!!find]);

  useLayoutEffect(() => {
    if (!query.trim()) return;
    const ctl = new AbortController();
    const current = () => !ctl.signal.aborted;
    const timer = setTimeout(async () => {
      const re = buildSearchRegex(query);
      try {
        const matches = re ? await searchRef.current(re, current) : [];
        if (!current() || matches.stale) return;
        setHits(matches);
        if (seek.current && matches.length) reveal(scrollRef, matches[0], ctl.signal);
        seek.current = false;
      } catch {
        if (current()) setHits(false);
      }
    }, 180);
    return () => { clearTimeout(timer); ctl.abort(); };
  }, [query, revision, searchRef, scrollRef]);
  useLayoutEffect(() => {
    if (!count) return;
    onMarks(hits.flatMap((hit, i) => hit.rects.map((rect) => ({ page: hit.page, rect, active: i === at }))));
    return () => onMarks(null);
  }, [hits, count, at, onMarks]);

  const step = (direction) => {
    if (!count) return;
    const index = (at + direction + count) % count;
    save({ query, index });
    reveal(scrollRef, hits[index]);
  };
  const status = !query.trim() ? "" : hits === null ? t("Searching…") : hits === false ? t("Failed")
    : count ? t("{current} of {total}", { current: at + 1, total: count }) : t("No results");
  return (
    <div className="pdfPaneHead">
      <button type="button" ref={toggle} className={`ctlBtn pdfPaneFindToggle${find ? " modeActive" : ""}`}
        title={t("Find in file")} aria-label={t("Find in file")} aria-expanded={!!find}
        onClick={() => {
          if (find) { close(); return; }
          focusOnOpen.current = true;
          save({ query: "", index: 0 });
        }}>
        <SearchIcon size={16} />
      </button>
      {children}
      {find ? (
        <div className="pdfPaneFind" role="search" aria-label={t("Find in file")} onKeyDown={(e) => {
          if (composing(e)) return;
          if (e.key === "Escape") close();
          else if (e.key === "Enter" && e.target === input.current) step(e.shiftKey ? -1 : 1);
          else return;
          e.preventDefault();
          e.stopPropagation();
        }}>
          <input ref={input} className="searchInput" value={query} placeholder={t("Find in file…")} aria-label={t("Find")}
            spellCheck={false} autoComplete="off" autoCapitalize="off" enterKeyHint="search"
            onChange={(e) => {
              seek.current = true;
              setHits(null);
              save({ query: e.target.value, index: 0 });
            }} />
          <span className="searchFindCount" role="status" title={status}>{status}</span>
          <button type="button" className="searchToggle searchNavBtn" disabled={!count} onClick={() => step(-1)}
            title={t("Previous match (Shift+Enter)")} aria-label={t("Previous match")}><ChevronUpIcon size={14} /></button>
          <button type="button" className="searchToggle searchNavBtn" disabled={!count} onClick={() => step(1)}
            title={t("Next match (Enter)")} aria-label={t("Next match")}><ChevronDownIcon size={14} /></button>
          <button type="button" className="uiClose" onClick={close} title={t("Close find")} aria-label={t("Close find")}><XIcon size={14} /></button>
        </div>
      ) : null}
    </div>
  );
}
