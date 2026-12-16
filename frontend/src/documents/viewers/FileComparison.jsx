// Compare complete candidate texts. Only one difference is drawn at a
// time. Changes stay in this view until the session verifies the pair and
// applies the choices, so no markers or preview edits enter the file.
import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { t, tn } from "../../shared/i18n/i18n.js";
import { ariaShortcut, chordLabel, composing } from "../../shared/lib/hotkeys.js";
import { Icon, IconButton, TextButton, matchShortcut, number } from "./FileControls.jsx";
import { toCodePoints } from "./textAnchors.js";
import { downloadText } from "./FileNotices.jsx";

// The other side of a comparison, by what it is: an earlier draft of the
// typing, the file on disk (one read in place), or the server's copy (a
// file stored for a folder another computer keeps, `doc.at` "store").
const OTHER = {
  draft: { name: t("Earlier draft"), use: t("Use draft"), download: t("Download draft"), prefix: "draft-" },
  disk: { name: t("On disk"), use: t("Use disk"), download: t("Download disk version"), prefix: "disk-" },
  server: { name: t("Server's copy"), use: t("Use server's copy"), download: t("Download server's copy"), prefix: "server-" },
};

// Keep a comparison pinned to the two snapshots the person saw. A new
// disk revision resets the choices. Typing leaves comparison mode.
// `doc`: the page's document (documents/pageDocument.js).
export function useFileComparison(source, view, updates, doc) {
  const id = useId();
  const [choice, setChoice] = useState(null);
  // Dismissing or replacing a comparison cancels its final read. Moving
  // focus elsewhere leaves it alone, as does a save already accepted.
  const pending = useRef(null);
  const invalidate = useCallback(() => {
    pending.current?.abort();
    pending.current = null;
  }, []);
  const show = useCallback((next) => {
    invalidate();
    setChoice(next);
  }, [invalidate]);
  useLayoutEffect(() => invalidate, [invalidate]);
  const { session, saving, editable } = source;
  const { conflict, restore, hash } = saving || {};
  useLayoutEffect(() => {
    if (!choice) return undefined;
    if (!editable || session.doc() !== choice.doc ||
        (choice.draft && (conflict || restore !== choice.source || hash !== choice.hash))) {
      show(null);
      return undefined;
    }
    if (!choice.draft && conflict !== choice.source) {
      show(session.compare());
      return undefined;
    }
    const changed = (u) => { if (u.docChanged) show(null); };
    updates.add(changed);
    return () => { updates.delete(changed); };
  }, [choice, conflict, restore, hash, editable, session, updates, show]);

  const close = () => show(null);
  const confirm = async (choices) => {
    invalidate();
    const check = new AbortController();
    pending.current = check;
    try {
      const ok = await session.choose(choice, choices, check.signal);
      if (ok && !check.signal.aborted) setChoice(null);
      return ok;
    } finally {
      if (pending.current === check) pending.current = null;
    }
  };
  const restoreDraft = () => {
    const preview = session.restoreDraft();
    if (preview) show(preview);
    else view?.focus();
  };
  const other = OTHER[choice?.draft ? "draft" : doc.at === "store" ? "server" : "disk"];
  const panel = choice && editable ? (
    <InlineCompare id={id} mine={choice.lines.a} other={choice.lines.b} ranges={choice.lines.runs}
      otherSide={other} baseUnknown={choice.whole} revisionKey={choice.source}
      onConfirm={confirm} onClose={close}
      onDownloadOther={() => downloadText(choice.other, other.prefix + doc.name)} />
  ) : null;
  return {
    id, open: !!panel, panel, show, restore: restoreDraft,
    preview: () => show(session.previewDraft()),
    toggle: () => { if (choice) close(); else show(session.compare()); },
  };
}

const OVERVIEW_LIMIT = 400;
// The context rows each side of a difference; a block's lines and a line's
// characters before "Show more"; the lines one press shows.
const CONTEXT = 2, BLOCK_LINES = 60, LINE_CHARS = 800, MORE_LINES = 200;
const SEG = typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
  ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
const JOINER = /[\uDC00-\uDFFF]|[\u0300-\u036f]|\u200d|\ufe0e|\ufe0f/;

function graphemeStart(s, i) {
  if (i <= 0) return 0;
  if (i >= s.length) return s.length;
  if (SEG) { const g = SEG.segment(s).containing(i); return g ? g.index : i; }
  while (i > 0 && (JOINER.test(s[i]) || s[i - 1] === "\u200d")) i -= 1;
  return i;
}
function graphemeEnd(s, i) {
  if (i <= 0) return 0;
  if (i >= s.length) return s.length;
  if (SEG) { const g = SEG.segment(s).containing(i); return g && g.index < i ? g.index + g.segment.length : i; }
  while (i < s.length && (JOINER.test(s[i]) || s[i - 1] === "\u200d")) i += 1;
  return i;
}
function changedSpan(text, peer) {
  if (peer == null || peer === text) return null;
  const max = Math.min(text.length, peer.length);
  let p = 0;
  while (p < max && text.charCodeAt(p) === peer.charCodeAt(p)) p += 1;
  let s = 0;
  while (s < max - p && text.charCodeAt(text.length - 1 - s) === peer.charCodeAt(peer.length - 1 - s)) s += 1;
  return [graphemeStart(text, p), graphemeEnd(text, text.length - s)];
}

/**
 * Lines wrap (never clip). Very long lines show a window centred on the first
 * change, with the change marked, and expand to the full line on demand.
 */
function LineText({ text, peer, max, expanded, onExpand }) {
  if (!text) return <span className="ec-cmp__blank">{"\u200b"}</span>;
  const span = changedSpan(text, peer);
  let from = 0;
  let to = text.length;
  if (!expanded && text.length > max) {
    const focus = span ? span[0] : 0;
    from = graphemeStart(text, Math.max(0, Math.min(focus - 80, text.length - max)));
    to = graphemeEnd(text, Math.min(text.length, from + max));
  }
  const hidden = toCodePoints(text, from) + toCodePoints(text.slice(to), text.length - to);
  let body;
  if (span && span[1] >= from && span[0] <= to) {
    const a = Math.max(from, span[0]);
    const b = Math.min(to, span[1]);
    body = [text.slice(from, a), <mark key="m" className="ec-cmp__change">{text.slice(a, b) || "\u200b"}</mark>, text.slice(b, to)];
  } else body = text.slice(from, to);
  return (
    <>
      {from > 0 ? <span className="ec-cmp__ellipsis" aria-hidden="true">…</span> : null}
      {body}
      {to < text.length ? <span className="ec-cmp__ellipsis" aria-hidden="true">…</span> : null}
      {hidden > 0 ? (
        <button type="button" className="ec-cmp__expand" onClick={(e) => { e.stopPropagation(); onExpand(); }}>
          {t("Show full line ({count} more characters)", { count: number(hidden) })}
        </button>
      ) : null}
    </>
  );
}

function Rows({ lines, from, to, numA, numB, kind, limit, maxChars, peerOf, isOpen, onOpen }) {
  const out = [];
  const end = Math.min(to, from + limit);
  for (let i = from; i < end; i += 1) {
    out.push(
      <div key={i} className={`ec-cmp__row ec-cmp__row--${kind}`}>
        <span className="ec-cmp__num">{numA ? numA(i) : ""}</span>
        <span className="ec-cmp__num">{numB ? numB(i) : ""}</span>
        <span className="ec-cmp__code">
          <LineText text={lines[i]} peer={peerOf ? peerOf(i) : null} max={maxChars}
            expanded={isOpen(i)} onExpand={() => onOpen(i)} />
        </span>
      </div>,
    );
  }
  return out;
}

function InlineCompare({
  id,
  mine,
  other,
  ranges,
  otherSide,
  baseUnknown = false,
  revisionKey,
  onConfirm,
  onClose,
  onDownloadOther,
}) {
  const n = ranges.length;
  const makeInitial = () => Array(n).fill(null);

  const [stateKey, setStateKey] = useState(revisionKey);
  const [choices, setChoices] = useState(makeInitial);
  const [current, setCurrent] = useState(0);
  const [extra, setExtra] = useState({});
  const [updated, setUpdated] = useState(false);
  const [announce, setAnnounce] = useState("");
  const [openLines, setOpenLines] = useState({});
  const [isBusy, setSubmitting] = useState(false);
  const [applyFailed, setApplyFailed] = useState(false);
  const submittingRef = useRef(false);

  // Derived reset during render: never show stale choices for a new revision.
  if (stateKey !== revisionKey || choices.length !== n) {
    const hadChoices = choices.some((c) => c != null);
    setStateKey(revisionKey);
    setChoices(makeInitial());
    setCurrent(0);
    setExtra({});
    setOpenLines({});
    setApplyFailed(false);
    setUpdated(hadChoices && stateKey !== revisionKey);
  }

  const hunkRef = useRef(null);
  const titleId = useId();
  const positionId = useId();
  const hintId = useId();

  useEffect(() => {
    hunkRef.current?.focus({ preventScroll: true });
  }, []);

  const idx = n ? Math.min(Math.max(current, 0), n - 1) : -1;
  useEffect(() => { if (hunkRef.current) hunkRef.current.scrollTop = 0; }, [idx, revisionKey]);

  const mineName = t("Yours");
  const otherName = otherSide.name;
  const useOtherText = otherSide.use;
  let resolved = 0;
  for (let i = 0; i < choices.length; i += 1) if (choices[i] != null) resolved += 1;
  const allResolved = resolved === n;

  const positionText = n ? t("Difference {current} of {total}", { current: number(idx + 1), total: number(n) }) : "";

  const go = (i) => {
    if (!n) return;
    const j = Math.min(Math.max(i, 0), n - 1);
    setCurrent(j);
    setAnnounce(t("Difference {current} of {total}", { current: number(j + 1), total: number(n) }));
  };
  const nextOpenAfter = (from, list) => {
    for (let k = 1; k <= n; k += 1) {
      const j = (from + k) % n;
      if (list[j] == null) return j;
    }
    return -1;
  };

  const choose = (i, value) => {
    if (i < 0 || isBusy) return;
    const wasUnset = choices[i] == null;
    const next = choices.slice();
    next[i] = value;
    setChoices(next);
    setUpdated(false);
    const msg = value
      ? t("Difference {current} will use {label}.", { current: number(i + 1), label: otherName })
      : t("Difference {current} will use your version.", { current: number(i + 1) });
    const target = wasUnset ? nextOpenAfter(i, next) : -1;
    if (target >= 0) {
      setCurrent(target);
      setAnnounce(`${msg} ${t("Difference {current} of {total}", { current: number(target + 1), total: number(n) })}`);
    } else {
      setAnnounce(msg);
    }
  };

  const apply = () => {
    if (isBusy || submittingRef.current) return; // suppress repeated confirmation
    if (!allResolved) {
      const first = choices.findIndex((c) => c == null);
      if (first >= 0) setCurrent(first);
      setAnnounce(t("Choose a version for every difference to apply."));
      return;
    }
    setApplyFailed(false);
    const result = onConfirm(choices.map((c) => c === true));
    submittingRef.current = true;
    setSubmitting(true);
    setAnnounce(t("Applying…"));
    result
      .catch(() => { setApplyFailed(true); setAnnounce(t("Couldn’t apply. Your choices are kept. Try again.")); })
      .finally(() => { submittingRef.current = false; setSubmitting(false); });
  };

  const onKeyDown = (e) => {
    if (composing(e)) return;
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); return; }
    if (e.target instanceof Element && e.target.closest("input, textarea, select, [contenteditable=\"true\"]")) return;
    let handled = true;
    if (matchShortcut(e, "Alt-ArrowDown") || matchShortcut(e, "F7")) go(idx + 1);
    else if (matchShortcut(e, "Alt-ArrowUp") || matchShortcut(e, "Shift-F7")) go(idx - 1);
    else if (matchShortcut(e, "1")) choose(idx, false);
    else if (matchShortcut(e, "2")) choose(idx, true);
    else if (matchShortcut(e, "Mod-Enter")) apply();
    else handled = false;
    if (handled) { e.preventDefault(); e.stopPropagation(); }
  };
  let hunk = null;
  if (idx >= 0) {
    const [aS, aE, bS, bE] = ranges[idx];
    const prevAEnd = idx > 0 ? ranges[idx - 1][1] : 0;
    const nextAStart = idx < n - 1 ? ranges[idx + 1][0] : mine.length;
    const ctxFrom = Math.max(prevAEnd, aS - CONTEXT);
    const ctxTo = Math.min(nextAStart, aE + CONTEXT);
    const before = bS - aS;
    const after = bE - aE;
    const choice = choices[idx];
    const limit = (side) => BLOCK_LINES + (extra[`${idx}:${side}`] || 0);
    const more = (side, count) => setExtra((x) => ({ ...x, [`${idx}:${side}`]: (x[`${idx}:${side}`] || 0) + count }));
    const isOpen = (side) => (i) => !!openLines[`${idx}:${side}:${i}`];
    const onOpen = (side) => (i) => setOpenLines((o) => ({ ...o, [`${idx}:${side}:${i}`]: true }));
    // Pair lines by offset so intraline changes can be marked.
    const peerMine = (i) => { const j = bS + (i - aS); return j < bE ? other[j] : null; };
    const peerOther = (i) => { const j = aS + (i - bS); return j < aE ? mine[j] : null; };

    const rangeText = (s, e) => (s === e
      ? (s === 0 ? t("At start of file") : t("After line {line}", { line: s }))
      : e - s === 1 ? t("Line {line}", { line: s + 1 }) : t("Lines {from}–{to}", { from: s + 1, to: e }));

    const block = (side) => {
      const isMine = side === "mine";
      const s = isMine ? aS : bS;
      const e = isMine ? aE : bE;
      const lines = isMine ? mine : other;
      const lim = limit(side);
      const hidden = Math.max(0, e - s - lim);
      const chosen = isMine ? choice === false : choice === true;
      const rejected = choice != null && !chosen;
      const label = rangeText(s, e);
      return (
        <div className="ec-cmp__block" data-side={side} data-chosen={chosen || undefined} data-rejected={rejected || undefined}>
          <div className="ec-cmp__blockhead">
            <span className={`ec-tag ec-tag--${side}`}>{isMine ? mineName : otherName}</span>
            <span className="ec-cmp__range">{label}</span>
            <button
              type="button"
              className="ec-choice"
              aria-pressed={chosen}
              aria-disabled={isBusy || undefined}
              aria-keyshortcuts={isMine ? "1" : "2"}
              title={isMine ? `${t("Keep yours")} (1)` : `${useOtherText} (2)`}
              onClick={() => choose(idx, !isMine)}
            >
              <Icon name={chosen ? "check" : "ring"} />
              {isMine ? t("Keep yours") : useOtherText}
            </button>
          </div>
          <div
            className="ec-cmp__rows"
            onClick={() => {
              const sel = window.getSelection();
              if (!sel || sel.isCollapsed) choose(idx, !isMine);
            }}
          >
            {s === e ? <div className="ec-cmp__none">{t("No lines")}</div> : (
              <Rows lines={lines} from={s} to={e} limit={lim} maxChars={LINE_CHARS} kind={side}
                numA={isMine ? (i) => i + 1 : null} numB={isMine ? null : (i) => i + 1}
                peerOf={isMine ? peerMine : peerOther} isOpen={isOpen(side)} onOpen={onOpen(side)} />
            )}
          </div>
          {hidden > 0 ? (
            <button type="button" className="ec-link ec-cmp__more" onClick={() => more(side, MORE_LINES)}>
              {tn("Show {n} more line", "Show {n} more lines", Math.min(hidden, MORE_LINES))}
            </button>
          ) : null}
        </div>
      );
    };

    hunk = (
      <div ref={hunkRef} className="ec-cmp__hunk" tabIndex={-1} aria-labelledby={`${titleId} ${positionId}`}>
        <div className="ec-cmp__ctx">
          <Rows lines={mine} from={ctxFrom} to={aS} limit={CONTEXT} maxChars={LINE_CHARS} kind="ctx"
            numA={(i) => i + 1} numB={(i) => i + 1 + before} isOpen={isOpen("ctx")} onOpen={onOpen("ctx")} />
        </div>
        {block("mine")}
        {block("other")}
        <div className="ec-cmp__ctx">
          <Rows lines={mine} from={aE} to={ctxTo} limit={CONTEXT} maxChars={LINE_CHARS} kind="ctx"
            numA={(i) => i + 1} numB={(i) => i + 1 + after} isOpen={isOpen("ctx")} onOpen={onOpen("ctx")} />
        </div>
      </div>
    );
  }

  return (
    <section
      id={id}
      className="ec-compare docTextCompare"
      aria-labelledby={titleId}
      onKeyDown={onKeyDown}
    >
      <div className="ec-cmp__bar">
        <h2 id={titleId} className="ec-cmp__title">
          <Icon name="compare" />
          <span>{t("Compare versions")}</span>
        </h2>

        {n > 0 ? (
          <div className="ec-cmp__nav">
            <IconButton icon="chevronUp" label={t("Previous difference")} shortcut="Alt-ArrowUp"
              aria-disabled={idx <= 0} onClick={() => go(idx - 1)} />
            <span id={positionId} className="ec-cmp__position">
              <span className="ec-cmp__pos-long">{positionText}</span>
              <span className="ec-cmp__pos-short" aria-hidden="true">{number(idx + 1)}/{number(n)}</span>
            </span>
            <IconButton icon="chevronDown" label={t("Next difference")} shortcut="Alt-ArrowDown"
              aria-disabled={idx >= n - 1} onClick={() => go(idx + 1)} />
          </div>
        ) : null}

        <div className="ec-cmp__actions">
          {n > 0 ? (
            <span className="ec-cmp__progress" data-complete={allResolved || undefined}>
              {t("{resolved} of {total} chosen", { resolved: number(resolved), total: number(n) })}
            </span>
          ) : null}
          <IconButton icon="download" label={otherSide.download} onClick={onDownloadOther} />
          <TextButton
            variant="primary"
            aria-disabled={!allResolved || isBusy}
            aria-busy={isBusy || undefined}
            aria-describedby={allResolved ? undefined : hintId}
            aria-keyshortcuts={ariaShortcut("Mod-Enter")}
            title={allResolved ? `${t("Apply choices")} (${chordLabel("Mod-Enter")})` : t("Choose a version for every difference to apply.")}
            onClick={apply}
          >
            {isBusy ? <Icon name="spinner" /> : null}
            <span className="ec-btn__label">{isBusy ? t("Applying…") : t("Apply choices")}</span>
          </TextButton>
          <IconButton icon="close" label={t("Close comparison")} shortcut="Escape" onClick={onClose} />
        </div>
      </div>

      {baseUnknown ? <p className="ec-cmp__note" data-tone="warning"><Icon name="warning" />{t("The common original is unknown, so separate edits weren’t combined. Every difference is listed.")}</p> : null}
      {updated ? <p className="ec-cmp__note" data-tone="info" role="status"><Icon name="history" />{t("A newer version arrived. Choices were reset so nothing is overwritten unseen.")}</p> : null}
      {applyFailed ? <p className="ec-cmp__note" data-tone="danger"><Icon name="error" />{t("Couldn’t apply. Your choices are kept. Try again.")}</p> : null}

      {n > 1 && n <= OVERVIEW_LIMIT && mine.length > 0 ? (
        <div className="ec-cmp__overview" aria-hidden="true">
          {ranges.map((r, i) => (
            <span
              key={i}
              className="ec-cmp__tick"
              data-state={choices[i] == null ? "open" : choices[i] ? "other" : "mine"}
              data-current={i === idx || undefined}
              style={{ insetInlineStart: `${Math.min(100, (r[0] / Math.max(1, mine.length)) * 100)}%` }}
              onMouseDown={(e) => { e.preventDefault(); go(i); }}
            />
          ))}
        </div>
      ) : null}

      {n === 0 ? <p className="ec-cmp__empty">{t("The versions are identical.")}</p> : hunk}

      <span id={hintId} className="srOnly">{t("Choose a version for every difference to apply.")}</span>
      <span className="srOnly" aria-live="polite" aria-atomic="true">{announce}</span>
    </section>
  );
}
