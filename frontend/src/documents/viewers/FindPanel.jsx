// CodeMirror owns search state, matching and navigation. Its panel
// hosts the same Find row in the reader and the editable file.
import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { EditorSelection } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { SearchQuery, closeSearchPanel, findNext, findPrevious, getSearchQuery, setSearchQuery } from "@codemirror/search";
import { composing } from "../../shared/lib/hotkeys.js";
import { t, tn } from "../../shared/i18n/i18n.js";
import { Icon, IconButton, matchShortcut, number } from "./FileControls.jsx";

function useDebounced(value, ms) {
  const [v, setV] = useState(value);
  useEffect(() => { const id = setTimeout(() => setV(value), ms); return () => clearTimeout(id); }, [value, ms]);
  return v;
}

// The most matches counted; past it the count reads "1000+".
const MAX_COUNT = 1000;

// The panel search({createPanel}) asks for: an empty box, handed to the
// viewer (`onBox`, a state setter) as it mounts, which draws FindPanel into
// it, and taken back as it goes.
export const findPanelOf = (onBox) => () => {
  const dom = document.createElement("div");
  return { dom, top: true, mount: () => onBox(dom), destroy: () => onBox((was) => (was === dom ? null : was)) };
};

// The query's matches, {list: [{from, to}], more} with at most MAX_COUNT
// listed; null for no query or a regular expression that does not parse.
function matchesOf(state, query) {
  if (!query.valid) return null;
  const list = [];
  const cursor = query.getCursor(state);
  for (let m = cursor.next(); !m.done; m = cursor.next()) {
    if (list.length === MAX_COUNT) return { list, more: true };
    list.push({ from: m.value.from, to: m.value.to });
  }
  return { list, more: false };
}

// The selection on the query's first match from where it stands, or from
// the top of the view when it stands out of sight; wraps to the start.
function seek(view, query) {
  if (!query.valid) return;
  const { state } = view, sel = state.selection.main;
  const from = view.visibleRanges.some((r) => sel.from >= r.from && sel.from <= r.to) ? sel.from
    : view.lineBlockAtHeight(view.scrollDOM.scrollTop).from;
  let hit = query.getCursor(state, from).next();
  // A match may straddle the caret. The first pass already ruled out
  // anything starting after it, so wrap without cutting that match short.
  if (hit.done && from) hit = query.getCursor(state).next();
  if (hit.done) return;
  const range = EditorSelection.range(hit.value.from, hit.value.to);
  view.dispatch({ selection: EditorSelection.create([range]), effects: EditorView.scrollIntoView(range), userEvent: "select.search" });
}

// `view` the EditorView; `updates` the viewer's set of update listeners.
export default function FindPanel({ view, updates }) {
  // The view's state as the row last read it: again as the text, the
  // selection or the query changes.
  const [cmState, setCmState] = useState(view.state);
  useEffect(() => {
    const fn = (u) => {
      if (u.docChanged || u.selectionSet || u.transactions.some((tr) => tr.effects.some((e) => e.is(setSearchQuery)))) setCmState(u.state);
    };
    updates.add(fn);
    return () => { updates.delete(fn); };
  }, [updates]);
  const query = getSearchQuery(cmState);
  const matches = useMemo(() => matchesOf(cmState, query), [cmState.doc, query]);
  const sel = cmState.selection.main;
  const place = matches ? matches.list.findIndex((m) => m.from === sel.from && m.to === sel.to) + 1 : 0;
  const total = matches?.list.length || 0;

  const commit = (change) => {
    const next = new SearchQuery({ search: query.search, caseSensitive: query.caseSensitive, wholeWord: query.wholeWord,
      regexp: query.regexp, literal: query.literal, ...change });
    if (next.eq(query)) return;
    view.dispatch({ effects: setSearchQuery.of(next) });
    seek(view, next);
  };
  const inputRef = useRef(null);
  const countId = useId();
  const { caseSensitive, wholeWord, regexp } = query;
  const hasQuery = !!query.search;
  const invalid = hasQuery && !query.valid;
  const canStep = total > 0;
  const close = () => closeSearchPanel(view);
  let countText = "";
  let countTone = "muted";
  if (!hasQuery) countText = "";
  else if (invalid) { countText = t("Invalid regular expression"); countTone = "danger"; }
  else if (total === 0) { countText = t("No results"); countTone = "warning"; }
  else if (place) {
    countText = t("{current} of {total}", { current: number(place), total: number(total) + (matches.more ? "+" : "") });
  } else countText = matches.more ? t("{count}+ matches", { count: number(total) }) : tn("{n} match", "{n} matches", total);

  // Announce results only after typing settles, so screen readers aren't flooded.
  const announced = useDebounced(countText, 450);

  useLayoutEffect(() => {
    const el = inputRef.current;
    if (el) { el.focus(); el.select(); }
  }, []);

  const next = () => { if (canStep) findNext(view); };
  const prev = () => { if (canStep) findPrevious(view); };

  const onKeyDown = (e) => {
    if (composing(e)) return;
    // Enter navigates only from the input; on a button it activates that button.
    const inInput = e.target === inputRef.current;
    let handled = true;
    if (e.key === "Escape") close();
    else if (matchShortcut(e, "Mod-F")) { inputRef.current?.focus(); inputRef.current?.select(); }
    else if ((inInput && matchShortcut(e, "Shift-Enter")) || matchShortcut(e, "Shift-F3") || matchShortcut(e, "Mod-Shift-G")) prev();
    else if ((inInput && matchShortcut(e, "Enter")) || matchShortcut(e, "F3") || matchShortcut(e, "Mod-G")) next();
    else if (matchShortcut(e, "Alt-C")) commit({ caseSensitive: !caseSensitive });
    else if (matchShortcut(e, "Alt-W")) commit({ wholeWord: !wholeWord });
    else if (matchShortcut(e, "Alt-R")) commit({ regexp: !regexp });
    else handled = false;
    if (handled) { e.preventDefault(); e.stopPropagation(); }
  };

  return (
    <div
      className="ec-find docFindRow"
      role="search"
      aria-label={t("Find in file")}
      data-invalid={invalid || undefined}
      onKeyDown={onKeyDown}
    >
      <div className="ec-find__field">
        <Icon name="find" className="ec-find__lead" />
        <input
          ref={inputRef}
          className="ec-find__input"
          type="text"
          main-field="true"
          value={query.search}
          placeholder={t("Find in file…")}
          aria-label={t("Find")}
          aria-invalid={invalid || undefined}
          aria-describedby={countId}
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          enterKeyHint="search"
          onChange={(e) => commit({ search: e.target.value })}
        />
        <span id={countId} className="ec-find__count" data-tone={countTone}>{countText}</span>
      </div>

      <div className="ec-find__tools">
        <div className="ec-find__options" role="group" aria-label={t("Find in file")}>
          <IconButton icon="matchCase" label={t("Match case")} shortcut="Alt-C" pressed={caseSensitive}
            onClick={() => commit({ caseSensitive: !caseSensitive })} />
          <IconButton icon="wholeWord" label={t("Whole word")} shortcut="Alt-W" pressed={wholeWord}
            onClick={() => commit({ wholeWord: !wholeWord })} />
          <IconButton icon="regex" label={t("Regular expression")} shortcut="Alt-R" pressed={regexp}
            onClick={() => commit({ regexp: !regexp })} />
        </div>
        <span className="ec-find__sep" aria-hidden="true" />
        <div className="ec-find__nav">
          <IconButton icon="chevronUp" label={t("Previous match")} shortcut="Shift-Enter"
            aria-disabled={!canStep} onClick={prev} />
          <IconButton icon="chevronDown" label={t("Next match")} shortcut="Enter"
            aria-disabled={!canStep} onClick={next} />
          <IconButton icon="close" label={t("Close find")} shortcut="Escape"
            onClick={() => close()} />
        </div>
      </div>

      <span className="srOnly" aria-live="polite" aria-atomic="true">{announced}</span>
    </div>
  );
}
