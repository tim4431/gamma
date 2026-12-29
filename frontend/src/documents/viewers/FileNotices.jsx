// Only exceptional states need a row. A conflict and a recovery offer
// never compete for the same comparison or the same keyboard commands.
import React, { useEffect, useRef, useState } from "react";
import { fmtDate, fmtMoment, t } from "../../shared/i18n/i18n.js";
import { saveBlob } from "../../shared/lib/saveFile.js";
import { Icon, TextButton, cx } from "./FileControls.jsx";

export const downloadText = (text, name) => saveBlob(new Blob([text.toString()], { type: "text/plain;charset=utf-8" }), name);

function NoticeRow({ tone, icon, title, body, actions, role, className, ...rest }) {
  return (
    <div className={cx("ec-notice", `ec-notice--${tone}`, className)} role={role} tabIndex={-1} {...rest}>
      <Icon name={icon} className="ec-notice__icon" />
      <p className="ec-notice__text">
        {title ? <strong className="ec-notice__title">{title}</strong> : null}
        {title && body ? " " : null}
        {body ? <span className="ec-notice__body">{body}</span> : null}
      </p>
      {actions ? <div className="ec-notice__actions">{actions}</div> : null}
    </div>
  );
}

// A clash's words by what the other version is (FileComparison's OTHER): a
// save that may not have landed, the file on disk (one read in place), or
// another save of a stored file (an upload, or a file of a folder another
// computer keeps).
const CLASH = {
  unknown: () => t("A save may not have finished. Saving is paused until you compare."),
  disk: () => t("This file changed on disk. Saving is paused. Your edits are kept."),
  server: () => t("Another save changed this file. Saving is paused. Your edits are kept."),
};

function ConflictNotice({ conflict, compareId }) {
  if (!conflict) return null;
  return (
    <NoticeRow
      className="ec-notice--conflict"
      tone="warning"
      icon="warning"
      role="alert"
      body={CLASH[conflict.kind]()}
      actions={conflict.onToggleCompare ? (
        <TextButton
          variant="outline"
          aria-expanded={!!conflict.compareOpen}
          aria-controls={compareId}
          onClick={conflict.onToggleCompare}
        >
          <Icon name="compare" />
          {conflict.compareOpen ? t("Hide comparison") : t("Compare")}
        </TextButton>
      ) : null}
    />
  );
}

function RetryButton({ retrying, onRetry }) {
  return (
    <TextButton variant="outline" aria-disabled={!!retrying} onClick={() => { if (!retrying) onRetry(); }}>
      <Icon name={retrying ? "spinner" : "retry"} />
      {retrying ? t("Retrying…") : t("Retry")}
    </TextButton>
  );
}

function ErrorNotice({ error }) {
  if (!error) return null;
  return (
    <NoticeRow
      tone="danger"
      icon="error"
      role="alert"
      title={error.title || t("Couldn’t save")}
      body={error.message}
      actions={error.onRetry ? <RetryButton retrying={error.retrying} onRetry={error.onRetry} /> : null}
    />
  );
}

function StorageWarning({ warning }) {
  if (!warning) return null;
  return (
    <NoticeRow
      tone="warning"
      icon="warning"
      role="alert"
      title={t("No recovery copy")}
      body={t("Edits can’t be kept for recovery on this device. Save or download before closing.")}
      actions={(
        <>
          {warning.onDownload ? (
            <TextButton variant="outline" onClick={warning.onDownload}>
              <Icon name="download" />
              {t("Download")}
            </TextButton>
          ) : null}
        </>
      )}
    />
  );
}

function RecoveryOffer({ offer }) {
  const [confirming, setConfirming] = useState(false);
  const keepRef = useRef(null);
  const discardRef = useRef(null);
  const wasConfirming = useRef(false);

  useEffect(() => {
    if (confirming) keepRef.current?.focus();
    else if (wasConfirming.current) discardRef.current?.focus();
    wasConfirming.current = confirming;
  }, [confirming]);

  useEffect(() => { setConfirming(false); }, [offer?.savedAt]);

  if (!offer) return null;
  const time = offer.savedAt != null ? fmtMoment(offer.savedAt) : "";
  const busy = !!offer.busy;
  // Never assume the file is unchanged: only say so when the host knows.
  const changed = offer.fileChanged;
  const compareFirst = changed !== false && !!offer.onCompare;
  const body = (
    <>
      {time ? (
        <time dateTime={offer.savedAt || undefined} title={fmtDate(offer.savedAt, { dateStyle: "full", timeStyle: "medium" })}>
          {t("Last edited {time}.", { time })}
        </time>
      ) : t("From an earlier session.")}
      {" "}
      {changed === true ? t("The file has changed since then. Compare before restoring.")
        : changed === false ? t("The file hasn’t changed since.")
          : t("It may differ from the current file.")}
    </>
  );

  if (confirming) {
    return (
      <NoticeRow
        tone="danger"
        icon="warning"
        role="alertdialog"
        aria-label={t("Discard these edits? This can’t be undone.")}
        body={t("Discard these edits? This can’t be undone.")}
        onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setConfirming(false); } }}
        actions={(
          <>
            <TextButton ref={keepRef} variant="outline" onClick={() => setConfirming(false)}>
              {t("Keep")}
            </TextButton>
            <TextButton
              variant="danger"
              aria-disabled={busy}
              onClick={() => { if (busy) return; setConfirming(false); offer.onDiscard?.(); }}
            >
              {t("Discard edits")}
            </TextButton>
          </>
        )}
      />
    );
  }

  return (
    <NoticeRow
      tone="info"
      icon="history"
      role="status"
      title={t("Unsaved edits found")}
      body={body}
      actions={(
        <>
          {offer.onDiscard ? (
            <TextButton ref={discardRef} aria-disabled={busy} onClick={() => { if (!busy) setConfirming(true); }}>
              {t("Discard")}
            </TextButton>
          ) : null}
          {offer.onCompare ? (
            <TextButton variant={compareFirst ? "primary" : "quiet"} aria-disabled={busy}
              onClick={() => { if (!busy) offer.onCompare(); }}>
              {t("Compare")}
            </TextButton>
          ) : null}
          {offer.onRestore ? (
            <TextButton variant={compareFirst ? "outline" : "primary"} aria-disabled={busy}
              onClick={() => { if (!busy) offer.onRestore(); }}>
              {t("Restore unsaved edits")}
            </TextButton>
          ) : null}
        </>
      )}
    />
  );
}

/** Stacks the rows in priority order. Renders nothing when all are empty.
 * `stored`: the file is the server's (`doc.at` "store"), not one read on disk. */

export function FileNotices({ source, comparison, onDownload, stored }) {
  const { session, saving, live, editable, pending, load } = source;
  const { note, status, phase, reason, composing, draftFailed, restore } = saving || {};
  const readError = phase === "error";
  const message = readError ? t("Could not read the file: {message}", { message: reason }) : note;
  const info = !live && load.bad ? t("Some bytes are not UTF-8 and show as �.")
    : phase === "readonly" ? t("Read-only here: {reason}", { reason })
      : status === "waiting" ? note : "";
  const retryable = readError || status === "refused" || status === "unavailable";
  const [retrying, setRetrying] = useState(false);
  const retry = async () => {
    setRetrying(true);
    try { await session.retry(); }
    finally { setRetrying(false); }
  };
  const error = message && status !== "waiting" ? {
    title: pending ? t("Couldn’t save") : t("Could not open file"),
    message, onRetry: retryable && source.editing ? retry : null, retrying,
  } : null;
  const storageWarning = draftFailed ? { onDownload } : null;
  const conflict = editable && saving.conflict ? {
    kind: saving.conflict.sent ? "unknown" : stored ? "server" : "disk", compareOpen: comparison.open,
    onToggleCompare: comparison.toggle,
  } : null;
  const recoveryOffer = editable && !conflict && restore && !comparison.open ? {
    savedAt: restore.at,
    fileChanged: restore.draft.hash ? restore.draft.hash !== saving.hash : undefined,
    onRestore: comparison.restore, onCompare: comparison.preview, onDiscard: session.discardDraft,
    busy: composing,
  } : null;
  if (!info && !conflict && !error && !storageWarning && !recoveryOffer) return null;
  return (
    <div className="ec-notices">
      {/* a file the server shows read-only (its folder paused, editing off
          on the computer keeping it, no write access) is read again when
          asked: its bytes the same, nothing re-reads it when that lifts */}
      {info ? <NoticeRow className="docTextNote" tone="info" icon="history" body={info} role="status"
        actions={phase === "readonly" && source.editing ? <RetryButton retrying={retrying} onRetry={retry} /> : null} /> : null}
      <ConflictNotice conflict={conflict} compareId={comparison.id} />
      <ErrorNotice error={error} />
      <StorageWarning warning={storageWarning} />
      <RecoveryOffer key={restore?.key} offer={recoveryOffer} />
    </div>
  );
}
