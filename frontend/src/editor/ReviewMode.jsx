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
// surface first (`onFlush`, App's flushNotes and flushFile), so typing done
// in one mode is never saved under the next. The mode is read as a switcher mounts and
// as its menu opens, so a switch in another tab or on another device shows.
//
// The notes' menu holds the three, then, while the page's notes have
// suggestions (those made while reviewing stay after a switch back to
// Editing until they are decided), how many, Previous and Next, which step
// through them in the page's order (its tree's, notes under a folded one
// included, a deleted note at the place it had, chat/reviewOrder.js) from
// where the reader is (the suggestion last landed on, here, in the code
// view's strip or from a chat card, else the code view's caret, which
// comes after every note), saying so as they wrap around, and
// keep the menu open, each landed on where it shows, as a jump to a change
// is (`onLand`, App's landOnChange: its note's row flashed, a highlight's
// passage, a placed block's place on its page, a deleted note's struck
// row, whatever is folded over them unfolded), and Accept all and Reject
// all, which decide everyone's note suggestions on the page. A page whose
// notes are set to Reading shows them with Previous and Next alone. Reject
// all stops at the first suggestion whose Reject stops: the menu lands on
// it, and its buttons say why. The file's hunks are the code view's review
// strip's (documents/viewers/FileReviewStrip.jsx). The notes' switcher
// watches the page while it shows (noteReview.watch), as the page's PDF and
// pages of paper do, so a suggestion made in another tab, on another
// device or by an assistant over MCP is drawn in the notes too.
import React, { useEffect, useMemo, useState } from "react";
import { T, t, tn } from "../shared/i18n/i18n.js";
import { CheckIcon, ChevronDownIcon, ChevronUpIcon, EyeIcon, PencilIcon, TextSearchIcon, XIcon } from "../shared/ui/Icons";
import { ContextMenu, MenuDivider, MenuGroup, MenuItem, useMenuTrigger } from "../shared/ui/Menus";
import { noteReview, usePageChanges, useWatchPage } from "../chat/noteReview.js";
import { changeLanding, isFileChange } from "../chat/reviewChanges.js";
import { cursorIndex, inTreeOrder, placeReviewCursor, setReviewCursor, stepFrom, useReviewCursor, wrapNote } from "../chat/reviewOrder.js";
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
// `onFlush(pageId, mode)`, required: land what is being written on the
// surface before it takes `mode` (App's flushNotes or flushFile; it throws
// when it could not, and nothing changes); `onStatus(text)`: what went
// wrong.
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
// landOnChange, chat/reviewChanges.js changeLanding's).
export function ReviewMode({ pageId, blocks, onLand, onFlush, onStatus }) {
  useWatchPage(pageId);
  const { ids } = usePageChanges(pageId);
  const cursor = useReviewCursor(pageId); // where Previous and Next step from (chat/reviewOrder.js)
  const [wrapSaid, setWrapSaid] = useState(""); // said as a step wraps around the page
  const order = useMemo(() => inTreeOrder(blocks, pageId, ids, noteReview.getSnapshot().changes), [blocks, pageId, ids]);
  const index = cursorIndex(order, cursor);
  // A jump from elsewhere (a chat card) names the cursor's key alone: its
  // place in this order is kept for the step after it is decided.
  useEffect(() => { if (index >= 0) placeReviewCursor(pageId, order[index].key, order[index].pos); }, [pageId, order, index]);
  const isNote = (change) => !isFileChange(change);

  const land = (blockId) => {
    const change = noteReview.getSnapshot().changes.get(blockId);
    if (change) onLand?.(changeLanding(change));
  };
  const step = (delta) => {
    const next = stepFrom(order, cursor, delta);
    if (!next) return;
    setReviewCursor(pageId, { key: next.key, pos: order[next.index].pos });
    setWrapSaid(next.wrapped ? wrapNote(delta, wrapSaid) : "");
    land(next.key);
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
        <MenuGroup label={index >= 0 ? t("Suggestion {k} of {n} on this page", { k: index + 1, n: order.length })
          : tn("{n} suggestion on this page", "{n} suggestions on this page", ids.length)}>
          <span className="srOnly" role="status" aria-live="polite">{wrapSaid}</span>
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
