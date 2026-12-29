// A PDF's bookmarks, in a dock or above the PDF. The viewer supplies the
// actions so an outline entry follows the same path as a link on a page.
import React, { useState } from "react";
import { t } from "../shared/i18n/i18n.js";
import { Chevron, Collapse } from "../shared/ui/MotionWidgets";

export function PdfOutline({ outline, onNavigate, popup = false }) {
  if (!outline) return null;
  const { items, url, onDest, onUrl } = outline;
  const jump = (item) => {
    if (item.dest) onDest(item.dest);
    else onUrl(item.url);
    onNavigate?.();
  };
  return (
    <nav key={url} className={popup ? "pdfOutline pdfOutlinePanel" : "pdfOutline"} aria-label={t("Table of contents")}>
      {items.map((item, i) => (
        <OutlineNode key={i} item={item} top jump={jump} links={!!onUrl} />
      ))}
    </nav>
  );
}

// Top-level sections start expanded, deeper levels collapsed. Children
// nest inside a wrapper whose left border draws the indent guide.
function OutlineNode({ item, top = false, jump, links }) {
  const [open, setOpen] = useState(top);
  const kids = item.items || [];
  return (
    <div className="pdfOutlineNode">
      <div className="pdfOutlineRow">
        {kids.length ? (
          <button
            className="pdfOutlineChevron"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            aria-label={open ? t("Collapse section") : t("Expand section")}
            type="button"
          >
            <Chevron open={open} dir="right" size={10} />
          </button>
        ) : null}
        {item.dest || (item.url && links) ? (
          <button type="button" className="pdfOutlineTitle" title={item.title} onClick={() => jump(item)}>{item.title}</button>
        ) : <span className="pdfOutlineTitle">{item.title}</span>}
      </div>
      {kids.length ? (
        <Collapse open={open}>
          <div className="pdfOutlineKids">
            {kids.map((k, i) => (
              <OutlineNode key={i} item={k} jump={jump} links={links} />
            ))}
          </div>
        </Collapse>
      ) : null}
    </div>
  );
}
