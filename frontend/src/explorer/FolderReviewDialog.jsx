// Review external changes… from a synced folder's menu. A file links to
// its first suggestion, where the page draws the full diff. The folder
// and file actions decide only the external suggestions shown here. Under
// them, the external edits decided lately (kept, or rejected), each with
// Undo or Redo: a kept external edit is on no chat card, so this is where
// it can be taken back.
import React, { useContext, useEffect, useMemo, useState } from "react";
import { refusalCopy, revertRefusal } from "../chat/aiRevert.js";
import { noteReview } from "../chat/noteReview.js";
import { useReadingPages } from "../editor/pageReading.js";
import { SubDialog } from "../settings/DialogKit";
import { FormNotice } from "../settings/SettingsKit";
import { fmtMoment, t, tn } from "../shared/i18n/i18n.js";
import { API, apiJson } from "../shared/lib/utils";
import FileIcon from "../shared/ui/FileIcon";
import { CheckIcon, RedoIcon, RefreshIcon, UndoIcon, XIcon } from "../shared/ui/Icons";
import { GammaNavContext } from "../shared/ui/Widgets";
import { folderReview } from "./folderReview.js";
import "./explorer.css";

export default function FolderReviewDialog({ folderId, name, confirm, onClose }) {
  const nav = useContext(GammaNavContext);
  const reading = useReadingPages();
  const [changes, setChanges] = useState(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState("");
  const busy = !!progress;
  const [reads, setReads] = useState(0);
  const refresh = () => setReads((n) => n + 1);
  const { files, ids, recent } = useMemo(() => folderReview(changes || [], reading), [changes, reading]);
  const open = (changes?.length || 0) - recent.length;

  // Coalesce a burst of page nudges. During a decision the list stays
  // put. Read it once afterwards, even when a decision stopped midway.
  useEffect(() => {
    if (busy) return;
    let live = true, timer;
    const changed = () => {
      clearTimeout(timer);
      timer = setTimeout(refresh, 250);
    };
    window.addEventListener("gamma:ai-changes", changed);
    apiJson(`${API}/ai/changes?folder_id=${encodeURIComponent(folderId)}&decided=1`).then((answer) => {
      if (!live) return;
      const rows = answer?.changes;
      setFailed(!Array.isArray(rows));
      setChanges(Array.isArray(rows) ? [...rows, ...(Array.isArray(answer.decided) ? answer.decided : [])] : null);
    }, () => { if (live) { setFailed(true); setChanges(null); } });
    return () => {
      live = false;
      clearTimeout(timer);
      window.removeEventListener("gamma:ai-changes", changed);
    };
  }, [folderId, reads, busy]);

  function ask(button, action, file) {
    const selected = file ? file.ids : ids;
    const hasNotes = file ? !file.landing.file : files.some((f) => !f.reading && !f.landing.file);
    const target = { name: file ? file.path : name };
    const reject = action === "reject";
    confirm({
      title: reject
        ? tn("Reject {n} external change in “{name}”?", "Reject {n} external changes in “{name}”?", selected.length, target)
        : tn("Accept {n} external change in “{name}”?", "Accept {n} external changes in “{name}”?", selected.length, target),
      message: !reject ? t("The edits will stay in the files and leave the review list.")
        : hasNotes ? t("Gamma will undo these edits. Markdown files update on disk at the next sync if Pull is on.")
          : t("Gamma will undo the selected edits in the synced files on disk."),
      confirmLabel: reject ? t("Reject") : t("Accept"), danger: reject,
      onCancel: () => button.focus({ preventScroll: true }),
      onConfirm: async () => {
        setProgress(t("Working…"));
        setError("");
        const stale = t("Some suggestions changed or were already decided. Review the remaining changes.");
        let current;
        const onStep = (id, index) => {
          current = id;
          if (selected.length > 1) setProgress(t("Rejecting {i} of {n}…", { i: index, n: selected.length }));
        };
        try {
          if (!await noteReview.decideMany(selected, action, { onStep })) setError(stale);
        } catch (err) {
          const path = changes.find((row) => row.id === current)?.path;
          const copy = refusalCopy(revertRefusal(err), false);
          if (err?.status === 404) setError(stale);
          else if (path && copy.force) setError(t("Open “{name}” to review a conflict with newer edits.", { name: path }));
          else setError(path ? `${path} — ${copy.text}` : copy.text);
        } finally {
          setProgress("");
        }
      },
    });
  }

  // Undo a kept edit, or Redo an undone one: one at a time, no question
  // asked (as a chat card's Undo); the list is read again after.
  async function revisit(row) {
    const redo = row.state === "undone";
    setProgress(t("Working…"));
    setError("");
    try {
      await noteReview.decide(row.id, redo ? "redo" : "undo");
    } catch (err) {
      const copy = refusalCopy(revertRefusal(err), redo);
      if (err?.status === 404) setError(t("Some suggestions changed or were already decided. Review the remaining changes."));
      else if (copy.force) setError(t("Open “{name}” to review a conflict with newer edits.", { name: row.path }));
      else setError(`${row.path} — ${copy.text}`);
    } finally {
      setProgress("");
    }
  }

  return (
    <SubDialog title={t("Review external changes")} onClose={() => { if (!busy) onClose(); }} className="folderReview">
      <div className="folderReviewHead">
        <strong>{name}</strong>
        <span className="reportModalHint" role="status">{busy ? progress
          : open ? tn("{n} suggestion", "{n} suggestions", open) : ""}</span>
        <button type="button" className="ctlBtn" aria-label={t("Refresh")} title={t("Refresh")}
          disabled={busy} onClick={() => { setError(""); refresh(); }}><RefreshIcon size={16} /></button>
      </div>
      {failed ? <FormNotice>{t("Could not read the folder.")}{" "}
        <button type="button" className="uiBtn sm" onClick={refresh}>{t("Try again")}</button>
      </FormNotice> : !changes ? <div className="reportModalHint loadingHint">{t("Loading…")}</div>
        : !files.length ? <div className="reportModalHint" role="status">{t("No external changes to review.")}</div>
        : <div className="reportPageList">
          {files.map((file) => {
            const held = busy || file.reading;
            const why = file.reading ? t("This page is set to Reading") : "";
            const accept = t("Accept this file's suggestions"), reject = t("Reject this file's suggestions");
            return (
              <div className="folderReviewRow" key={file.pageId} role="group" aria-label={file.path}>
                <button type="button" className="folderReviewFile" title={t("Open file")} disabled={busy}
                  onClick={() => { onClose(); nav.openChange(file.landing); }}>
                  <FileIcon path={file.path} size={16} />
                  <span className="folderReviewLabel">
                    <span>{file.path}</span>
                    <span className="reportModalHint">{file.reading ? t("Reading") : tn("{n} suggestion", "{n} suggestions", file.ids.length)}</span>
                  </span>
                </button>
                <button type="button" className="ctlBtn reviewAccept" disabled={held} title={why || accept} aria-label={accept}
                  onClick={(e) => ask(e.currentTarget, "keep", file)}><CheckIcon size={16} /></button>
                <button type="button" className="ctlBtn danger" disabled={held} title={why || reject} aria-label={reject}
                  onClick={(e) => ask(e.currentTarget, "reject", file)}><XIcon size={16} /></button>
              </div>
            );
          })}
        </div>}
      {recent.length ? <>
        <div className="folderReviewSection">{t("Recently decided")}</div>
        <div className="reportPageList">
          {recent.map((row) => {
            const redo = row.state === "undone";
            const label = redo ? t("Redo this change") : t("Undo this change");
            const why = row.reading ? t("This page is set to Reading") : "";
            // what it says, its name too: one file's decided hunks, and its
            // open edits above, are told apart
            const hint = [row.line ? t("Line {line}", { line: row.line }) : "", redo ? t("Undone") : t("Kept"), fmtMoment(row.at)]
              .filter(Boolean).join(" · ");
            return (
              <div className="folderReviewRow" key={row.id} role="group" aria-label={`${row.path} · ${hint}`}>
                <span className="folderReviewFile folderReviewPast">
                  <FileIcon path={row.path} size={16} />
                  <span className="folderReviewLabel">
                    <span>{row.path}</span>
                    <span className="reportModalHint">{hint}</span>
                  </span>
                </span>
                <button type="button" className="ctlBtn" disabled={busy || row.reading} title={why || label} aria-label={label}
                  onClick={() => revisit(row)}>{redo ? <RedoIcon size={16} /> : <UndoIcon size={16} />}</button>
              </div>
            );
          })}
        </div>
      </> : null}
      {ids.length < open ? <div className="reportModalHint">{t("Files set to Reading are skipped.")}</div> : null}
      {error ? <FormNotice>{error}</FormNotice> : null}
      {files.length ? <div className="reportModalBtns">
        <button type="button" className="uiBtn danger" disabled={busy || !ids.length} onClick={(e) => ask(e.currentTarget, "reject")}>{t("Reject all")}</button>
        <button type="button" className="uiBtn primary" disabled={busy || !ids.length} onClick={(e) => ask(e.currentTarget, "keep")}>{t("Accept all")}</button>
      </div> : null}
    </SubDialog>
  );
}
