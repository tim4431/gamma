// Whole notes get the same floating surface as selected text. It lives
// inside its own notes pane, so the other panes' selections stay alone.
import React, { useLayoutEffect, useMemo, useReducer, useRef } from "react";
import { t } from "../shared/i18n/i18n.js";
import { ariaShortcut, chordLabel } from "../shared/lib/hotkeys.js";
import { ArrowDownIcon, ArrowUpIcon, CopyIcon, DuplicateIcon, FolderIcon, IndentIcon, OutdentIcon } from "../shared/ui/Icons";
import { MenuButton } from "../shared/ui/Menus";
import { placeFloating, useFloatingPosition, VIEWPORT_PAD } from "../shared/ui/placement.js";
import { keepSelection } from "../shared/ui/press.js";
import { selectionTools } from "./blockSelection.js";
import { adjacentRows } from "./noteLayout.js";
import "./blockSelectionBar.css";

// Walk only the neighbouring rows within the toolbar's height, skipping
// their Markdown subtrees. A short paragraph can leave a clear pocket on
// the right. Leave headings, pictures and other rich blocks a row of their own.
function clearOfNotes(list, edge, above, { top, left }, height) {
  const range = document.createRange();
  for (const row of adjacentRows(list, edge, !above)) {
    const r = row.getBoundingClientRect();
    if (above ? r.bottom <= top : r.top >= top + height) break;
    if (r.right <= left) continue;
    const text = row.querySelector(":scope > .blockRow > .blockBody > .blockRendered:only-child > p:only-child");
    if (!text) return false;
    range.selectNodeContents(text);
    if (range.getBoundingClientRect().right + VIEWPORT_PAD > left) return false;
  }
  return true;
}

// Follow the rows actually painted as selected, including a selected
// parent's children. On a narrow screen stay above the software keyboard.
function placeBar(el) {
  const list = el.parentElement, pane = list.getBoundingClientRect();
  const viewport = window.visualViewport;
  const bounds = {
    left: Math.max(pane.left, viewport?.offsetLeft ?? 0),
    right: Math.min(pane.right, viewport ? viewport.offsetLeft + viewport.width : window.innerWidth),
    top: Math.max(pane.top, viewport?.offsetTop ?? 0),
    bottom: Math.min(pane.bottom, viewport ? viewport.offsetTop + viewport.height : window.innerHeight),
  };
  const rows = list.getElementsByClassName("blockRow selected");
  const first = rows[0]?.getBoundingClientRect(), last = rows[rows.length - 1]?.getBoundingClientRect();
  const away = !first || last.bottom <= bounds.top || first.top >= bounds.bottom ||
    bounds.right <= bounds.left || bounds.bottom <= bounds.top;
  el.toggleAttribute("data-away", away);
  if (away) return { left: 0, top: 0 };
  const width = bounds.right - bounds.left;
  el.style.maxWidth = `${Math.max(0, width - 2 * VIEWPORT_PAD)}px`;
  el.toggleAttribute("data-compact", width < 360);
  const r = el.getBoundingClientRect();
  // Keep the buttons under the pointer for repeated moves, then follow
  // the selection again when it leaves.
  if (el.matches(":hover") && el.style.left) {
    return placeFloating(r, { x: parseFloat(el.style.left), y: parseFloat(el.style.top), bounds });
  }
  const center = width < 480 && !!el.querySelector("[data-action=menu]");
  const x = center ? bounds.left + (width - r.width) / 2 : first.right - r.width;
  const above = placeFloating(r, { x, y: first.top - 6, anchorBottom: true, bounds });
  if (above.top + r.height <= first.top && clearOfNotes(list, rows[0], true, above, r.height)) return above;
  const below = placeFloating(r, { x, y: last.bottom + 6, bounds });
  if (below.top >= last.bottom && clearOfNotes(list, rows[rows.length - 1], false, below, r.height)) return below;
  // Leave adjacent text available for Shift+click. Prefer the farther edge.
  const atBottom = first.top - bounds.top <= bounds.bottom - last.bottom;
  return placeFloating(r, {
    x: center ? x : bounds.right - r.width,
    y: atBottom ? bounds.bottom : bounds.top, anchorBottom: atBottom, bounds,
  });
}

function SelectionBar({ tools, run, readOnly }) {
  const ref = useRef(null);
  const [revision, reposition] = useReducer((i) => i + 1, 0);
  const pos = useFloatingPosition(ref, placeBar, [tools, revision], { follow: true });

  useLayoutEffect(() => {
    const el = ref.current, list = el.parentElement;
    // Resizing the dock need not resize the window.
    const resize = new ResizeObserver(reposition);
    resize.observe(list);
    const drag = (e) => el.toggleAttribute("data-dragging", e.type === "dragstart");
    const menu = () => el.toggleAttribute("data-menu", !!document.querySelector(".ctxMenu"));
    const menus = new MutationObserver(menu);
    menus.observe(document.body, { childList: true });
    menu();
    window.addEventListener("dragstart", drag, true);
    window.addEventListener("dragend", drag, true);
    window.addEventListener("drop", drag, true);
    return () => {
      resize.disconnect();
      menus.disconnect();
      window.removeEventListener("dragstart", drag, true);
      window.removeEventListener("dragend", drag, true);
      window.removeEventListener("drop", drag, true);
      delete list.dataset.selectionScope;
    };
  }, []);

  // The first measurement of a moved row can be at the start of a glide.
  useLayoutEffect(() => {
    const list = ref.current.parentElement;
    if (!list.querySelector("[data-moving]")) return;
    const moves = list.getAnimations({ subtree: true }).filter((a) => a.id === "list-move");
    let done = false;
    Promise.allSettled(moves.map((a) => a.finished)).then(() => { if (!done) reposition(); });
    return () => { done = true; };
  }, [tools]);

  const button = (action, Icon, label, chord) => (
    <button type="button" className="ctlBtn" tabIndex={-1} data-action={action} disabled={tools[action] === false}
      title={chord ? t("{label} ({hint})", { label, hint: chordLabel(chord) }) : label}
      aria-label={label} aria-keyshortcuts={ariaShortcut(chord)} onClick={() => run(action)}>
      <Icon size={16} aria-hidden="true" />
    </button>
  );
  const count = t("{n} selected", { n: tools.count });
  return (
    <div ref={ref} className="selTools blockSelectionBar" role="group" aria-label={count}
      style={pos ? { left: pos.left, top: pos.top } : { visibility: "hidden" }}
      onMouseDown={keepSelection} onClick={(e) => e.stopPropagation()}
      onPointerEnter={(e) => { e.currentTarget.parentElement.dataset.selectionScope = ""; }}
      onPointerLeave={(e) => { delete e.currentTarget.parentElement.dataset.selectionScope; reposition(); }}>
      <div className="selToolsRow">
        <span className="blockSelectionCount" title={count}>{tools.count}</span>
        <span className="pdfInkSep" />
        {readOnly ? button("copy", CopyIcon, t("Copy"), "Mod-c") : (
          <>
            {button("outdent", OutdentIcon, t("Outdent block"), "Shift-Tab")}
            {button("indent", IndentIcon, t("Indent block"), "Tab")}
            {button("moveUp", ArrowUpIcon, t("Move up"), "Mod-Shift-ArrowUp")}
            {button("moveDown", ArrowDownIcon, t("Move down"), "Mod-Shift-ArrowDown")}
            <span className="pdfInkSep" />
            {button("duplicate", DuplicateIcon, t("Duplicate"), "Mod-d")}
            {button("move", FolderIcon, t("Move to page…"))}
            <MenuButton data-action="menu" label={t("More actions")} tabIndex={-1}
              aria-keyshortcuts={ariaShortcut("Mod-/")} open={(at) => run("menu", at)} />
          </>
        )}
      </div>
    </div>
  );
}

export function BlockSelectionBar({ ids, blocks, run, readOnly }) {
  const tools = useMemo(() => selectionTools(blocks, ids), [blocks, ids]);
  return tools.count > 1 ? <SelectionBar tools={tools} run={run} readOnly={readOnly} /> : null;
}
