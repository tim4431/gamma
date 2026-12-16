// How this page takes edits for the account, a button among the page
// header's (app/App.jsx), as Overleaf's Editing / Reviewing / Viewing menu
// and Word's Track Changes. Editing and Reviewing are the account's mode
// (chat/noteReview.js, the account pref "ai-review"): in Editing a
// person's edit goes through as it is made and an AI's once it is allowed
// (on the chat's card, or in an assistant's own question over MCP); in
// Reviewing the person's edits and an AI's that can be drawn where they
// land are made at once as suggestions anyone who edits the page may
// accept or reject. Reading is this page's alone, for this account alone
// (editor/pageReading.js): neither the account nor its agents change it,
// and collaborators are not affected. Choosing Reading lands what is being
// written first (`onReading`, App's enterReading); choosing Editing or
// Reviewing on a Reading page lifts its Reading and sets the account's
// mode. Its menu holds the three, then, while the page has suggestions
// (those made while reviewing stay after a switch back to Editing until
// they are decided), how many, Previous and Next, which step through them
// in the page's order (its tree's, notes under a folded one included, a
// deleted note at the place it had, chat/reviewOrder.js) from where the
// reader is (the suggestion last landed on, here, in the code view's strip
// or from a chat card, else the code view's caret), saying so as they wrap
// around, and keep the menu open, each landed on
// where it shows, as a jump to a change is (`onLand`, App's landOnChange:
// its note's row flashed, a highlight's passage, a placed block's place on
// its page, a deleted note's struck row, whatever is folded over them
// unfolded, a hunk of the page's file in the code view), and Accept all
// and Reject all, which decide everyone's suggestions on the page. A page
// set to Reading shows the suggestions with Previous and Next alone.
// Reject all stops at the first
// suggestion whose Reject stops: the menu lands on it, and its buttons say
// why (a hunk of the file the code view cannot draw on the version it
// shows says it through `onStatus` as well). The mode is read as the
// button mounts and as its menu opens, so a switch in another tab or on another device shows. It watches the page
// while it shows (noteReview.watch), as the page's PDF and pages of paper
// do, so a suggestion made in another tab, on another device or by an
// assistant over MCP is drawn in the notes too.
import React, { useEffect, useMemo, useState } from "react";
import { T, t, tn } from "../shared/i18n/i18n.js";
import { CheckIcon, ChevronDownIcon, ChevronUpIcon, EyeIcon, PencilIcon, TextSearchIcon, XIcon } from "../shared/ui/Icons";
import { ContextMenu, MenuDivider, MenuGroup, MenuItem, useMenuTrigger } from "../shared/ui/Menus";
import { noteReview, useFileChanges, usePageChanges, useReviewing, useWatchPage } from "../chat/noteReview.js";
import { changeLanding } from "../chat/reviewChanges.js";
import { cursorIndex, inTreeOrder, placeReviewCursor, setReviewCursor, stepFrom, useReviewCursor, wrapNote } from "../chat/reviewOrder.js";
import { pageReading, useReading } from "./pageReading.js";
import { refusedOnBar } from "./ReviewButtons";

// The three choices: [value, name, what it does, glyph].
const MODES = [
  ["editing", T("Editing"), T("AI edits go through once you allow them"), PencilIcon],
  ["reviewing", T("Reviewing"), T("Your edits and AI edits become suggestions others can accept or reject"), TextSearchIcon],
  ["reading", T("Reading"), T("This page, for you only: neither you nor your AI can change it"), EyeIcon],
];

// The header's button for `mode`: its glyph, its name (left out where the
// title row is narrow, app.css) and a chevron.
function ModeButton({ mode, ...props }) {
  const [, name, hint, Icon] = MODES.find(([value]) => value === mode);
  return (
    <button type="button" className={`pageActionBtn reviewModeBtn${mode !== "editing" ? " on" : ""}`}
      title={`${t(name)}: ${t(hint)}`} aria-label={t(name)} {...props}>
      <Icon size={16} />
      <span className="reviewModeLabel">{t(name)}</span>
      <ChevronDownIcon size={14} className="uiSelectChev" />
    </button>
  );
}

// The button as a read view of a page draws it (workspace/PagePane.jsx),
// where the live page's stands, so a press that makes the view live moves
// nothing; `onPress`, the view's press.
export function ReviewModeStandIn({ pageId, onPress }) {
  const reviewing = useReviewing();
  const reading = useReading(pageId);
  return <ModeButton mode={reading ? "reading" : reviewing ? "reviewing" : "editing"} tabIndex={-1} onClick={onPress} />;
}

// `blocks`: the page's tree; `onLand(landing)`: the app's jump to a change
// of the page (app/App.jsx landOnChange, chat/noteReview.js
// changeLanding's); `onReading(pageId)`, required: set the page to
// Reading, once what is being written has landed (App's enterReading; it
// throws when it could not); `onStatus(text)`: what went wrong.
export function ReviewMode({ pageId, blocks, onLand, onReading, onStatus }) {
  useWatchPage(pageId);
  const reviewing = useReviewing();
  const reading = useReading(pageId);
  const { ids } = usePageChanges(pageId);
  const { kind, trigger, menu, close } = useMenuTrigger();
  const cursor = useReviewCursor(pageId); // where Previous and Next step from (chat/reviewOrder.js)
  const [busy, setBusy] = useState(false);
  const [wrapSaid, setWrapSaid] = useState(""); // said as a step wraps around the page
  useEffect(() => { noteReview.loadMode(); }, []);
  useEffect(() => { if (kind) noteReview.loadMode(); }, [kind]);
  // A file's hunk keeps its id as each new version of the file moves it:
  // its lines are read again with the page's file changes.
  const fileChanges = useFileChanges(pageId);
  const order = useMemo(() => inTreeOrder(blocks, pageId, ids, noteReview.getSnapshot().changes), [blocks, pageId, ids, fileChanges]);
  const index = cursorIndex(order, cursor);
  // A jump from elsewhere (a chat card) names the cursor's key alone: its
  // place in this order is kept for the step after it is decided.
  useEffect(() => { if (index >= 0) placeReviewCursor(pageId, order[index].key, order[index].pos); }, [pageId, order, index]);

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
  const mode = reading ? "reading" : reviewing ? "reviewing" : "editing";
  // Reading is set once what is being written has landed; Editing or
  // Reviewing lift it and set the account's mode.
  const choose = (value) => run(async () => {
    if (value === mode) return;
    if (value === "reading") { await onReading(pageId); return; }
    if (reading) await pageReading.setReading(pageId, false);
    if ((value === "reviewing") !== reviewing) await noteReview.setReviewing(value === "reviewing");
  });
  // A suggestion whose Reject stopped is landed on, its buttons saying why;
  // a hunk of the page's file the server could not measure on the file's
  // version now (`unplaced`) is drawn nowhere in the text, so why it
  // stopped is said here too (the code view's strip lists it).
  const rejectAll = () => run(async () => {
    const stopped = await noteReview.rejectPage(pageId, { refused: refusedOnBar });
    if (!stopped) return;
    if (stopped.change.unplaced) onStatus?.(stopped.why.text);
    land(stopped.change.blockId);
  });
  return (
    <>
      <ModeButton mode={mode} data-guide="page.reviewMode" {...trigger("mode")} />
      {menu ? (
        <ContextMenu {...menu} className="reviewModeMenu">
          {MODES.map(([value, name, hint, Icon]) => (
            <MenuItem key={value} role="menuitemradio" aria-checked={value === mode} icon={Icon} disabled={busy}
              trailing={value === mode ? <CheckIcon size={14} className="ctxMenuCheck" /> : null}
              onClick={() => { close(); choose(value); }}>
              <span>{t(name)}</span>
              <span className="reviewModeHint">{t(hint)}</span>
            </MenuItem>
          ))}
          {ids.length ? <>
            <MenuDivider />
            <MenuGroup label={index >= 0 ? t("Suggestion {k} of {n} on this page", { k: index + 1, n: order.length })
              : tn("{n} suggestion on this page", "{n} suggestions on this page", ids.length)}>
              <span className="srOnly" role="status" aria-live="polite">{wrapSaid}</span>
              <MenuItem icon={ChevronUpIcon} onClick={() => step(-1)}>{t("Previous suggestion")}</MenuItem>
              <MenuItem icon={ChevronDownIcon} onClick={() => step(1)}>{t("Next suggestion")}</MenuItem>
              {reading ? null : <>
                <MenuItem icon={CheckIcon} disabled={busy} title={t("Accept everyone's suggestions on this page")}
                  onClick={() => { close(); run(() => noteReview.acceptPage(pageId)); }}>{t("Accept all")}</MenuItem>
                <MenuItem icon={XIcon} danger disabled={busy} title={t("Reject everyone's suggestions on this page, newest first")}
                  onClick={() => { close(); rejectAll(); }}>{t("Reject all")}</MenuItem>
              </>}
            </MenuGroup>
          </> : null}
        </ContextMenu>
      ) : null}
    </>
  );
}
