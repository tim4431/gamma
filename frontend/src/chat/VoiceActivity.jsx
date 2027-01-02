import React from "react";
import { t } from "../shared/i18n/i18n.js";
import { permissionSummary } from "./voicePermissions.js";

function readerError(error) {
  switch (error) {
    case "notFound": return t("No matches.");
    case "noText": return t("This page has no readable text.");
    case "selection": return t("Select text on one visible PDF page first.");
    case "readOnly": return t("You can’t highlight this PDF.");
    case "invalid": return t("Check the page number or command and try again.");
    case "denied": return t("The action wasn’t approved or the selection changed.");
    case "awaitingConfirmation": return t("Confirm the previous request first.");
    default: return t("This reader command is unavailable. Check the open document and tool permissions.");
  }
}

function repeatRequest(reason) {
  switch (reason) {
    case "missing": return t("No matching transcript arrived. Please repeat your request.");
    case "stale": return t("The handoff came too late to match your words. Please repeat your request.");
    case "noise": return t("Only noise or filler words came through. Please repeat your request.");
    default: return t("I couldn’t hear a clear request. Please repeat it.");
  }
}

// Keep the display separate from the summaries sent to Live. Never
// retain passages, spoken requests or tool arguments in this list.
export function activityRow({ source, tool, action, error, problem, detail, reason, ignored, noTools, permission, interpreted }) {
  const name = source === "reader" ? t("Reader") : source === "live" ? "GPT-Live" : t("AI Chat");
  const label = [name, interpreted && t("AI intent"), tool || action?.tool].filter(Boolean).join(" · ");
  if (permission) return { label, message: t("Permissions updated"), detail: permissionSummary(permission, true), notice: true };
  if (ignored) return { label, message: t("Skipped a duplicate handoff with no new speech."), ignored: true };
  if (error === "unclear") return { label, message: repeatRequest(reason), notice: true };
  if (error === "ambiguous") return { label, message: t("Please clarify the action you want."), notice: true };
  if (error === "intent") return { label, message: t("Couldn’t identify the action. Rephrase or say “ask in chat”."), failed: true };
  if (noTools && !error) return { label, message: t("No tools used"), notice: true };
  if (action) {
    const failed = !!(action.error || action.declined);
    const message = action.declined ? t("declined") : failed ? action.summary || t("Failed") : t("Done");
    const result = failed && typeof action.result === "string" && action.result !== message ? action.result : "";
    return { label, message, failed, detail: result };
  }
  if (!error) return { label, message: t("Done") };
  const message = source === "reader" ? readerError(error)
    : error === "busy" ? t("Chat is still working. Please repeat your follow-up when it finishes.")
    : problem || t("The AI request failed");
  return { label, message, failed: true, detail: typeof detail === "string" ? detail : "" };
}

// A duplicate belongs in the log without displacing the last result.
export const latestActivity = (rows) => rows.find((item) => !item.ignored);

export const VoiceActivity = React.memo(function VoiceActivity({ rows }) {
  if (!rows.length) return null;
  const failed = rows.filter((item) => item.failed).length;
  const latest = latestActivity(rows);
  return (
    <details className="chatVoiceActivity">
      <summary>
        <span role="status">{t("Voice activity")}
          {latest && <> · {latest.label}</>}
          {latest?.notice && <> · {latest.message}</>}
          {latest?.failed && <span className="chatVoiceIssue"> · {latest.message}</span>}
          {failed > (latest?.failed ? 1 : 0) && <span className="chatVoiceIssue"> · {latest?.failed
            ? t("{n} failed", { n: failed }) : t("{n} failed earlier", { n: failed })}</span>}
        </span>
      </summary>
      <ol>
        {rows.map(({ label, message, failed, detail }, i) => (
          <li key={rows.length - i} className={failed ? "chatVoiceIssue" : ""}>
            <strong>{label}</strong> · {message}
            {detail && <pre>{detail}</pre>}
          </li>
        ))}
      </ol>
    </details>
  );
});
