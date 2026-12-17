// The file header and footer subscribe only to the view state they show.
// The session remains the sole source of the save status and pending text.
import React, { useCallback, useContext, useEffect, useState, useSyncExternalStore } from "react";
import { closeSearchPanel, openSearchPanel } from "@codemirror/search";
import { commandChord, KeybindingsContext } from "../../app/commands.js";
import { formatLabel } from "../../library/libraryUtils.js";
import { t, tn } from "../../shared/i18n/i18n.js";
import { fmtBytes } from "../../shared/lib/format.js";
import { ariaShortcut, chordLabel } from "../../shared/lib/hotkeys.js";
import { saveUrl } from "../../shared/lib/saveFile.js";
import { FileMode } from "../../editor/ReviewMode.jsx";
import { HelpButton } from "../../help/HelpButton.jsx";
import { toCodePoints } from "./textAnchors.js";
import { Icon, IconButton, cx, number, usePrevious } from "./FileControls.jsx";
import { downloadText, FileNotices } from "./FileNotices.jsx";
import FileReviewStrip from "./FileReviewStrip.jsx";

function useFileSnapshot(updates, snapshot) {
  const subscribe = useCallback((notify) => {
    const moved = (u) => { if (u.docChanged || u.selectionSet) notify(); };
    updates.add(moved);
    return () => { updates.delete(moved); };
  }, [updates]);
  return useSyncExternalStore(subscribe, snapshot);
}

function statusOf({ opening, saving, editable, pending }) {
  if (opening && !pending) return "opening";
  if (!editable) return pending ? "notSaved" : "readOnly";
  return ["saved", "pending", "saving", "waiting", "conflict"].includes(saving.status) ? saving.status : "notSaved";
}

// Skip a flash of “Saving…” on a fast autosave. Never delay an error,
// a permission change or acknowledgment of an unsaved keystroke.
function useDisplayStatus(kind) {
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (kind !== "saving") { setSaving(false); return undefined; }
    const id = setTimeout(() => setSaving(true), 300);
    return () => clearTimeout(id);
  }, [kind]);
  return kind === "saving" && !saving ? "pending" : kind;
}

const ICON = {
  opening: "ring",
  readOnly: "lock",
  saved: "check",
  pending: "dot",
  saving: "spinner",
  waiting: "history",
  conflict: "warning",
  notSaved: "error",
};

const labels = {
  opening: t("Opening…"),
  readOnly: t("Read-only"),
  saved: t("Saved"),
  pending: t("Unsaved"),
  saving: t("Saving…"),
  waiting: t("Waiting to save"),
  conflict: t("Changed elsewhere"),
  notSaved: t("Not saved"),
};
const ANNOUNCE = new Set(["readOnly", "conflict", "notSaved"]);
const RECOVERING = new Set(["conflict", "notSaved", "waiting"]);

function StatusIndicator({ status, composing, onSaveNow, saveShortcut, className }) {
  const kind = useDisplayStatus(status);
  const prevKind = usePrevious(kind);
  const [announcement, setAnnouncement] = useState("");
  const label = labels[kind];
  const hint = kind === "readOnly" ? t("This file can be viewed but not edited here.")
    : kind === "pending" ? t("Changes will be saved automatically.")
      : kind === "conflict" ? t("Saving is paused. Your edits are kept.")
        : "";

  useEffect(() => {
    if (prevKind === undefined || prevKind === kind) return;
    if (ANNOUNCE.has(kind)) {
      setAnnouncement(hint ? `${label}. ${hint}` : label);
    } else if (kind === "saved" && RECOVERING.has(prevKind)) {
      setAnnouncement(label);
    }
  }, [kind, prevKind, label, hint]);

  // Save now acts on the *real* status: never during the display delay,
  // never during IME composition, never while access is unresolved.
  const canSave = kind === "pending" && status === "pending" && !composing && typeof onSaveNow === "function";
  const showSave = kind === "pending" && typeof onSaveNow === "function";

  return (
    <div className={cx("ec-status", className)} data-kind={kind} data-guide="file.saveStatus" role="group" aria-label={t("Save status")}>
      <span className="ec-status__pill" title={hint ? `${label} · ${hint}` : label}>
        <Icon name={ICON[kind]} className="ec-status__icon" />
        <span className="ec-status__text docTextSave">{label}</span>
        {hint ? <span className="srOnly">{hint}</span> : null}
      </span>

      {showSave ? (
        <button
          type="button"
          className="ec-status__action"
          aria-disabled={!canSave}
          aria-keyshortcuts={ariaShortcut(saveShortcut)}
          title={composing ? t("Finish composing text, then save.") : saveShortcut ? `${t("Save now")} (${chordLabel(saveShortcut)})` : t("Save now")}
          onClick={() => { if (canSave) onSaveNow(); }}
        >
          {t("Save now")}
        </button>
      ) : null}

      <span className="srOnly" aria-live="polite" aria-atomic="true">{announcement}</span>
    </div>
  );
}

// Positions use the same Unicode code point units as highlights, from one.
export function FilePosition({ view, updates }) {
  const state = useFileSnapshot(updates, () => view.state);
  const { head, from, to } = state.selection.main;
  const row = state.doc.lineAt(head);
  const line = row.number;
  const column = toCodePoints(row.text, head - row.from) + 1;
  const selectedChars = from === to ? 0 : toCodePoints(state.doc.sliceString(from, to), to - from);
  const selectedLines = from === to ? 0 : state.doc.lineAt(to - 1).number - state.doc.lineAt(from).number + 1;
  const pos = t("Ln {line}, Col {column}", { line: number(line), column: number(column) });
  const sel = selectedChars > 0
    ? (selectedLines > 1
      ? `${tn("{n} selected", "{n} selected", selectedChars)} · ${tn("{n} line", "{n} lines", selectedLines)}`
      : tn("{n} selected", "{n} selected", selectedChars))
    : "";

  const readout = (
    <>
      <span className="ec-footer__pos">{pos}</span>
      {sel ? <span className="ec-footer__sel">{sel}</span> : null}
    </>
  );

  return (
    <div className="ec-footer docTextPosition" role="group" aria-label={t("Editor status")}>
      <span className="ec-footer__readout">{readout}</span>
    </div>
  );
}

// `rendered`: whether the file's math and formatting are drawn (null where
// its language has none, no button), `onRendered` the button's press.
export default function TextFileBar({ doc, fileUrl, source, view, updates, wrap, onWrap, rendered = null, onRendered,
  findOpen, comparison, review, pageId, decide, nav, onDecided, onFileFlush, onStatus }) {
  const { session, saving, size: byteCount, hash, ready } = source;
  const saveShortcut = commandChord("app.saveTextFile", useContext(KeybindingsContext));
  const lineCount = useFileSnapshot(updates, () => ready ? view?.state.doc.lines : null);
  const fileName = doc.name, lang = formatLabel(doc);
  const hasLines = Number.isFinite(lineCount), hasBytes = Number.isFinite(byteCount);
  const status = statusOf(source);
  const composing = saving?.composing;
  const onSaveNow = source.editable ? session.saveNow : undefined;
  const lines = hasLines ? tn("{n} line", "{n} lines", lineCount) : null;
  const bytes = hasBytes ? fmtBytes(byteCount) : null;
  const onToggleFind = view ? () => {
    if (findOpen) closeSearchPanel(view);
    else openSearchPanel(view);
  } : null;
  const onDownload = () => source.downloadText ? downloadText(session.doc(), fileName) : saveUrl(fileUrl, fileName);
  const reviewControls = review && pageId && view
    ? <FileReviewStrip pageId={pageId} decide={decide} shownHash={hash} nav={nav} onDecided={onDecided} /> : null;
  return (
    <>
      <div className="ec-header docTextBar">
        <div className="ec-header__id">
          {fileName ? (
            <span className="ec-header__name" title={fileName}>
              <span className="ec-header__name-text">{fileName}</span>
            </span>
          ) : null}
          <span className="ec-header__meta" title={[lang, lines, bytes].filter(Boolean).join(" · ")}>
            <span className="ec-meta ec-meta--lang docTextLang">{lang}</span>
            {lines ? <span className="ec-meta ec-meta--lines docTextMeta">{lines}</span> : null}
            {bytes ? <span className="ec-meta ec-meta--bytes">{bytes}</span> : null}
          </span>
        </div>

        <StatusIndicator
          className="ec-header__status"
          status={status}
          composing={composing}
          onSaveNow={onSaveNow}
          saveShortcut={saveShortcut}
        />

        <div className="ec-header__actions" role="group" aria-label={t("Editor actions")}>
          {pageId && onFileFlush ? <FileMode pageId={pageId} onFlush={onFileFlush} onStatus={onStatus} /> : null}
          {rendered == null ? null : (
            <IconButton icon="render" className="ec-header__render" label={t("Render math and formatting")} pressed={rendered}
              onClick={onRendered} />
          )}
          <IconButton icon="wrap" label={t("Wrap lines")} pressed={!!wrap} onClick={onWrap} />
          {onToggleFind ? (
            <IconButton
              icon="find"
              label={t("Find")}
              shortcut="Mod-f"
              pressed={!!findOpen}
              aria-expanded={!!findOpen}
              onClick={onToggleFind}
            />
          ) : null}
          <IconButton
            icon="download"
            label={t("Download")}
            onClick={onDownload}
            disabled={!!source.opening && !source.live}
            title={source.downloadText ? t("Download current text (UTF-8, LF)") : t("Download")}
          />
          {review ? <HelpButton topic="code-editor" part={saving?.conflict || saving?.restore ? 2 : null} /> : null}
        </div>

        {reviewControls ? <div className="ec-header__review">{reviewControls}</div> : null}
      </div>
      <FileNotices source={source} comparison={comparison} onDownload={onDownload} stored={doc.at === "store"} />
    </>
  );
}
