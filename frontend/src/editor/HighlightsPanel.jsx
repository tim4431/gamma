// A second view of the marks the viewer draws. The note button opens the
// original block and the menu is the viewer's own, including on touch.
import React, { useEffect, useMemo, useRef, useState } from "react";
import { highlightsInOrder } from "../pdf/highlightReview.js";
import { plainSnippet } from "../search/snippets.js";
import { Empty, Toggle } from "../settings/SettingsKit";
import { t } from "../shared/i18n/i18n.js";
import { normalizeQuery } from "../shared/lib/textnorm.js";
import { linesLabel, textSpan } from "../shared/model/blockModel.js";
import { FileTextIcon, HighlightIcon, TextPlusIcon } from "../shared/ui/Icons";
import { MarkGlyph } from "../shared/ui/MarkGlyph";
import { MenuButton } from "../shared/ui/Menus";
import { menuPress } from "../shared/ui/press.js";
import { AreaSnapshot } from "./BlockTree";
import "./highlightsPanel.css";

function placeLabel(position) {
  const lines = textSpan(position);
  if (lines) return linesLabel(lines.line, lines.end);
  if (!position.pageNumber) return t("Region of the picture");
  return position.area ? t("Page {n} · area", { n: position.pageNumber }) : t("Page {n}", { n: position.pageNumber });
}

export function HighlightsPanel({ highlights, byId, active, separate, onSeparate, onJump, onNote, onMenu,
  readOnly, captureArea, docNonce, docKey }) {
  const [query, setQuery] = useState("");
  const current = useRef(null);
  const entries = useMemo(() => highlightsInOrder(highlights.filter((h) => !h.linkTarget)).map((h) => ({
    h, place: placeLabel(h.position), note: plainSnippet(h.note), quote: h.quote.trim(),
  })), [highlights]);
  const filter = normalizeQuery(query).toLowerCase();
  const shown = filter ? entries.filter(({ place, quote, note }) =>
    [place, quote, note].some((s) => normalizeQuery(s).toLowerCase().includes(filter))) : entries;
  useEffect(() => {
    current.current?.scrollIntoView({ block: "nearest" });
  }, [active]);
  return (
    <div className="highlightsPanel">
      <Toggle label={t("Separate highlights from Notes")} title={t("Show highlights in Notes only after you add a note")}
        checked={separate} onChange={onSeparate} />
      {entries.length || query ? (
        <input type="search" className="searchInput" value={query} aria-label={t("Search highlights")}
          placeholder={t("Search highlights")} onChange={(e) => setQuery(e.target.value)} />
      ) : null}
      <div className="highlightList">
        {shown.length ? shown.map(({ h, place, quote, note }) => {
          const selected = active === h.id;
          const label = h.hasNote ? t("Show in Notes") : t("Add note");
          const menu = (e) => {
            e.preventDefault();
            onMenu({ id: h.id, x: e.clientX, y: e.clientY, anchor: e.currentTarget });
          };
          return (
            <div key={h.id} className="highlightEntry rowMenuHost" data-highlight-id={h.id} data-active={selected || undefined} ref={selected ? current : null}
              {...menuPress(menu)}>
              <button type="button" className="highlightJump" aria-current={selected || undefined} onClick={() => onJump(h.id)}>
                <span className="highlightPlace">
                  <MarkGlyph style={h.style} color={h.color} />{place}
                  {h.position.lost ? <span>{t("Not found in this version")}</span> : null}
                </span>
                {h.position.area && captureArea ? (
                  <AreaSnapshot block={byId.get(h.id)} captureArea={captureArea} docNonce={docNonce} docKey={docKey} />
                ) : null}
                {quote ? <span className="highlightExcerpt" title={quote}>{quote}</span> : null}
                {note ? <span className="highlightExcerpt highlightNote">{note}</span> : null}
              </button>
              <div className="highlightActions">
                {!readOnly || h.hasNote ? (
                  <button type="button" className="ctlBtn" title={label} aria-label={label} onClick={() => onNote(h.id)}>
                    {h.hasNote ? <FileTextIcon size={16} /> : <TextPlusIcon size={16} />}
                  </button>
                ) : null}
                <MenuButton open={menu} />
              </div>
            </div>
          );
        }) : <Empty icon={HighlightIcon}>{filter ? t("No matching highlights.") : t("No highlights yet.")}</Empty>}
      </div>
    </div>
  );
}
