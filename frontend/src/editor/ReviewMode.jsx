// How a page takes this account's edits, one switcher per editing surface,
// as Overleaf's Editing / Reviewing / Viewing menu and Word's Track Changes:
// the notes' among the page header's buttons (app/App.jsx), the source
// file's first among the code view's (documents/viewers/TextFileBar.jsx),
// so it stays in reach with the notes pane hidden. Each sets its own
// surface and never the other's (editor/editingModes.js). Editing and
// Reviewing are the account's mode for that surface: in Editing a person's
// edit goes through as it is made and an AI's once it is allowed (on the
// chat's card, or in an assistant's own question over MCP); in Reviewing
// the person's edits and an AI's that can be drawn where they land are made
// at once as suggestions anyone who edits the page may accept or reject.
// Reading is this page's alone, per surface, for this account alone
// (editor/pageReading.js): neither the account nor its agents change that
// surface, and collaborators are not affected. Choosing Editing or
// Reviewing on a Reading surface sets the account's mode, then lifts its
// Reading. Every choice lands what is being written on that
// surface first (`onFlush`, App's flushSurface), so typing done in one mode
// is never saved under the next. The mode is read as a switcher mounts and
// as its menu opens, so a switch in another tab or on another device shows.
//
// The notes' menu holds the three, then, while the page's notes have
// suggestions (those made while reviewing stay after a switch back to
// Editing until they are decided), how many, Previous and Next, which step
// through them in the page's order (its tree's, notes under a folded one
// included, a deleted note at the place it had) and keep the menu open,
// each landed on where it shows, as a jump to a change is (`onLand`, App's
// landOnChange: its note's row flashed, a highlight's passage, a placed
// block's place on its page, a deleted note's struck row, whatever is
// folded over them unfolded), and Accept all and Reject all, which decide
// everyone's note suggestions on the page. A page whose notes are set to
// Reading shows them with Previous and Next alone. Reject all stops at the
// first suggestion whose Reject stops: the menu lands on it, and its
// buttons say why. The file's hunks are the code view's review strip's
// (documents/viewers/FileReviewStrip.jsx). The notes' switcher watches the
// page while it shows (noteReview.watch), as the page's PDF and pages of
// paper do, so a suggestion made in another tab, on another device or by an
// assistant over MCP is drawn in the notes too.
import React, { useEffect, useMemo, useState } from "react";
import { T, t, tn } from "../shared/i18n/i18n.js";
import { CheckIcon, ChevronDownIcon, ChevronUpIcon, EyeIcon, PencilIcon, TextSearchIcon, XIcon } from "../shared/ui/Icons";
import { ContextMenu, MenuDivider, MenuGroup, MenuItem, useMenuTrigger } from "../shared/ui/Menus";
import { changeLanding, deletedAt, isFileChange, noteReview, usePageChanges, useWatchPage } from "../chat/noteReview.js";
import { editingModes, useMode } from "./editingModes.js";
import { refusedOnBar } from "./ReviewButtons";

// The three choices, [value, name, glyph], and what each does per surface.
const MODES = [
  ["editing", T("Editing"), PencilIcon],
  ["reviewing", T("Reviewing"), TextSearchIcon],
  ["reading", T("Reading"), EyeIcon],
];
const HINTS = {
  notes: {
    editing: T("AI edits go through once you allow them"),
    reviewing: T("Your edits and AI edits become suggestions others can accept or reject"),
    reading: T("This page, for you only: neither you nor your AI can change it"),
  },
  file: {
    editing: T("Your edits are saved to the file as you type"),
    reviewing: T("Your edits to this file become suggestions others can accept or reject"),
    reading: T("This file, for you only: you read it without changing it"),
  },
};
// Each switcher's accessible name and guide anchor (guide/anchors.js).
const SURFACE = {
  notes: { label: T("Editing mode of the notes"), guide: "page.reviewMode" },
  file: { label: T("Editing mode of this file"), guide: "file.reviewMode" },
};

// The page's note suggestions (their blocks, `ids`) in the order its tree
// holds them, depth first, a deleted note's among its parent's notes at its
// place; one the tree does not hold (its parent went too) after them.
function inTreeOrder(blocks, rootId, ids) {
  if (!ids.length) return ids;
  const wanted = new Set(ids);
  const { changes } = noteReview.getSnapshot();
  const deleted = new Map(); // parent → its deleted notes' changes
  for (const id of ids) {
    const c = changes.get(id);
    if (c?.type === "delete") deleted.set(c.parentId, [...(deleted.get(c.parentId) || []), c]);
  }
  const out = [];
  const walk = (list, parent) => {
    const at = new Map(); // index among `list` → the deleted notes before it
    for (const c of (deleted.get(parent) || []).sort((a, b) => (a.position > b.position ? 1 : -1))) {
      const i = deletedAt(list, c);
      at.set(i, [...(at.get(i) || []), c.blockId]);
    }
    list.forEach((b, i) => {
      out.push(...(at.get(i) || []));
      if (wanted.has(b.id)) out.push(b.id);
      walk(b.children || [], b.id);
    });
    out.push(...(at.get(list.length) || []));
  };
  walk(blocks || [], rootId);
  const placed = new Set(out);
  return [...out, ...ids.filter((id) => !placed.has(id))];
}

// The switcher's button for `mode` on `surface`: its glyph, its name (left
// out where the row is narrow, app.css) and a chevron.
function ModeButton({ surface, mode, ...props }) {
  const [, name, Icon] = MODES.find(([value]) => value === mode);
  const label = t(SURFACE[surface].label);
  return (
    <button type="button" className={`pageActionBtn reviewModeBtn${mode !== "editing" ? " on" : ""}`}
      title={`${label}: ${t(name)} · ${t(HINTS[surface][mode])}`} aria-label={`${label}: ${t(name)}`} {...props}>
      <Icon size={16} />
      <span className="reviewModeLabel">{t(name)}</span>
      <ChevronDownIcon size={14} className="uiSelectChev" />
    </button>
  );
}

// The notes' button as a read view of a page draws it (workspace/
// PagePane.jsx), where the live page's stands, so a press that makes the
// view live moves nothing; `onPress`, the view's press.
export function ReviewModeStandIn({ pageId, onPress }) {
  return <ModeButton surface="notes" mode={useMode(pageId, "notes")} tabIndex={-1} onClick={onPress} />;
}

// One surface's switcher: the button and its menu of the three, then
// `children({close, busy, run, reading})` (the notes' suggestions).
// `onFlush(pageId, surface, mode)`, required: land what is being written
// on the surface before it takes `mode` (App's flushSurface; it throws when
// it could not, and nothing changes); `onStatus(text)`: what went wrong.
function ModeMenu({ surface, pageId, onFlush, onStatus, children = null }) {
  const mode = useMode(pageId, surface);
  const { kind, trigger, menu, close } = useMenuTrigger();
  const [busy, setBusy] = useState(false);
  useEffect(() => { editingModes.load(surface); }, [surface]);
  useEffect(() => { if (kind) editingModes.load(surface); }, [kind, surface]);
  const run = async (fn) => {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      onStatus?.(err?.message || String(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <ModeButton surface={surface} mode={mode} data-guide={SURFACE[surface].guide} {...trigger("mode")} />
      {menu ? (
        <ContextMenu {...menu} className="reviewModeMenu" aria-label={t(SURFACE[surface].label)}>
          {MODES.map(([value, name, Icon]) => (
            <MenuItem key={value} role="menuitemradio" aria-checked={value === mode} icon={Icon} disabled={busy}
              trailing={value === mode ? <CheckIcon size={14} className="ctxMenuCheck" /> : null}
              onClick={() => { close(); run(() => editingModes.choose(pageId, surface, value, onFlush)); }}>
              <span>{t(name)}</span>
              <span className="reviewModeHint">{t(HINTS[surface][value])}</span>
            </MenuItem>
          ))}
          {children ? children({ close, busy, run, reading: mode === "reading" }) : null}
        </ContextMenu>
      ) : null}
    </>
  );
}

// The source file's switcher, in the code view's bar.
export function FileMode({ pageId, onFlush, onStatus }) {
  return <ModeMenu surface="file" pageId={pageId} onFlush={onFlush} onStatus={onStatus} />;
}

// The notes' switcher in the page header. `blocks`: the page's tree;
// `onLand(landing)`: the app's jump to a change of the page (app/App.jsx
// landOnChange, chat/noteReview.js changeLanding's).
export function ReviewMode({ pageId, blocks, onLand, onFlush, onStatus }) {
  useWatchPage(pageId);
  const { ids } = usePageChanges(pageId);
  const [at, setAt] = useState(""); // the suggestion last stepped to (its block)
  useEffect(() => { setAt(""); }, [pageId]);
  const order = useMemo(() => inTreeOrder(blocks, pageId, ids), [blocks, pageId, ids]);
  const isNote = (change) => !isFileChange(change);

  const land = (blockId) => {
    const change = noteReview.getSnapshot().changes.get(blockId);
    if (change) onLand?.(changeLanding(change));
  };
  const step = (delta) => {
    if (!order.length) return;
    const i = order.indexOf(at);
    const next = i < 0 ? (delta > 0 ? 0 : order.length - 1) : (i + delta + order.length) % order.length;
    setAt(order[next]);
    land(order[next]);
  };
  // A suggestion whose Reject stopped is landed on, its buttons saying why.
  const rejectAll = async () => {
    const stopped = await noteReview.rejectPage(pageId, { refused: refusedOnBar, only: isNote });
    if (stopped) land(stopped.change.blockId);
  };
  return (
    <ModeMenu surface="notes" pageId={pageId} onFlush={onFlush} onStatus={onStatus}>
      {ids.length ? ({ close, busy, run, reading }) => <>
        <MenuDivider />
        <MenuGroup label={tn("{n} suggestion on this page", "{n} suggestions on this page", ids.length)}>
          <MenuItem icon={ChevronUpIcon} onClick={() => step(-1)}>{t("Previous suggestion")}</MenuItem>
          <MenuItem icon={ChevronDownIcon} onClick={() => step(1)}>{t("Next suggestion")}</MenuItem>
          {reading ? null : <>
            <MenuItem icon={CheckIcon} disabled={busy} title={t("Accept everyone's suggestions in this page's notes")}
              onClick={() => { close(); run(() => noteReview.acceptPage(pageId, { only: isNote })); }}>{t("Accept all")}</MenuItem>
            <MenuItem icon={XIcon} danger disabled={busy} title={t("Reject everyone's suggestions in this page's notes, newest first")}
              onClick={() => { close(); run(rejectAll); }}>{t("Reject all")}</MenuItem>
          </>}
        </MenuGroup>
      </> : null}
    </ModeMenu>
  );
}
