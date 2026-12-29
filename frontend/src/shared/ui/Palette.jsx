// The palette: Ctrl+P's dialog (library/QuickOpen.jsx), which the page
// pickers (library/PagePicker.jsx: Move to page, Move into page, the PDF's
// link dialog) are too. A field at the top of a dialog near the top of the
// window, over a list of options in sections, a line under them saying what a
// pick does and the keys. The dialog keeps one height whatever is listed, so
// nothing in it moves as the list changes. ↑↓ move the selection, round from
// the last to the first, Enter takes it, Esc closes, and so does a press on
// the backdrop (backdropPress). While it is open the field keeps the focus:
// a page that finishes loading right after it opened may focus its editor,
// and the keys meant for the palette would land in the page. Its classes are
// quick open's (library.css).
//
// `rows` are the options in order, each {key, section?, foot?}: a row whose
// section is not the one before it opens under `sectionTitle[section]`, and
// the `foot` rows, which come last, stay in view under the list (quick
// open's two actions), where rows that land in the list never push them.
// `renderRow(row, props)` draws one, spreading `props` (its option role, the
// selection, hover and click) on its button. `onChoose(row)` takes a
// pick. `onKeyDown(e, row)` sees the field's keys first and returns true for
// one it took (quick open's Ctrl+Enter and Shift+Enter). The selection goes
// back to the first row whenever the query changes, and stays on the row it
// is on (by its key) while rows that come later (quick open's files, from
// the server) land. `busy` names the query rows are still being asked for
// (FieldBusy). `empty` is said where no row is listed. `note` (what a pick
// does) and `hint` (the keys) make the line at the foot.

import React, { useEffect, useRef, useState } from "react";
import { composing } from "../lib/hotkeys.js";
import { DialogOverlay } from "./Surfaces";
import { FieldBusy } from "./MotionWidgets";
import { backdropPress } from "./press.js";

export default function Palette({
  label, listLabel, icon, placeholder, guide, query, onQuery, rows, sectionTitle = {}, renderRow,
  onChoose, onKeyDown, onClose, busy = "", empty, note, hint,
}) {
  // the row selected for this query: its key, and its place should it go
  const [picked, setPicked] = useState({ query, key: "", index: 0 });
  const listRef = useRef(null);
  const inputRef = useRef(null);
  const mine = picked.query === query;
  const found = mine && picked.key ? rows.findIndex((r) => r.key === picked.key) : -1;
  const at = found >= 0 ? found : Math.min(mine ? picked.index : 0, rows.length - 1);
  const pick = (i) => setPicked({ query, key: rows[i]?.key || "", index: i });

  useEffect(() => {
    const hold = (e) => {
      const input = inputRef.current;
      if (input && !input.closest('[role="dialog"]')?.contains(e.target)) input.focus();
    };
    document.addEventListener("focusin", hold, true);
    return () => document.removeEventListener("focusin", hold, true);
  }, []);
  // The first row in view with its heading: a new query's list starts at its top.
  useEffect(() => {
    if (at > 0) listRef.current.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
    else listRef.current.firstChild.scrollTop = 0;
  }, [at, query]);

  const choose = (row) => { if (row) onChoose(row); };
  const option = (row, i) => renderRow(row, {
    type: "button", role: "option", tabIndex: -1,
    "aria-selected": i === at,
    className: `slashMenuItem chatMentionOption quickOpenRow${i === at ? " selected" : ""}`,
    onPointerDown: (e) => e.preventDefault(),
    onMouseEnter: () => pick(i),
    onClick: () => choose(row),
  });
  const footAt = rows.findIndex((row) => row.foot);
  const listed = footAt < 0 ? rows : rows.slice(0, footAt);
  return (
    <DialogOverlay className="quickOpenOverlay" {...backdropPress(onClose)}>
      <div className="reportModal quickOpen" role="dialog" aria-label={label}>
        <div className="quickOpenInput" data-guide={guide}>
          {icon}
          <input
            ref={inputRef}
            autoFocus
            className="searchInput"
            placeholder={placeholder}
            aria-label={placeholder}
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            onKeyDown={(e) => {
              if (composing(e)) return;
              if (onKeyDown?.(e, rows[at])) return;
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                if (rows.length) pick((at + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length);
              } else if (e.key === "Enter") {
                e.preventDefault();
                choose(rows[at]);
              } else if (e.key === "Escape") {
                e.preventDefault();
                onClose();
              }
            }}
          />
          <FieldBusy busy={busy} />
        </div>
        <div ref={listRef} className="quickOpenOptions" role="listbox" aria-label={listLabel} aria-busy={!!busy}>
          <div className="quickOpenList" role="presentation">
            {listed.map((row, i) => (
              <React.Fragment key={row.key}>
                {row.section && row.section !== rows[i - 1]?.section && sectionTitle[row.section] ? (
                  <div className="quickOpenSection" role="presentation">{sectionTitle[row.section]}</div>
                ) : null}
                {option(row, i)}
              </React.Fragment>
            ))}
            {!listed.length && empty ? <div className="quickOpenEmpty">{empty}</div> : null}
          </div>
          {footAt < 0 ? null : (
            <div className="quickOpenFoot" role="presentation">{rows.slice(footAt).map((row, i) => <React.Fragment key={row.key}>{option(row, footAt + i)}</React.Fragment>)}</div>
          )}
        </div>
        <div className="chatMentionHint quickOpenHint">
          {note ? <span className="quickOpenNote">{note}</span> : null}
          <span>{hint}</span>
        </div>
      </div>
    </DialogOverlay>
  );
}
