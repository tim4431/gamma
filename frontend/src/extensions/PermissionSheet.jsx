// What a package asks this person for: when it is turned on for the first
// time, and when the package asks again (gamma.permissions.request). Nothing
// is granted before the answer, and closing the dialog gives none.
import React, { useState } from "react";
import { t } from "../shared/i18n/i18n.js";
import { SparklesIcon } from "../shared/ui/Icons";
import { MorphText } from "../shared/ui/MotionWidgets";
import { DialogButtons, SubDialog } from "../settings/DialogKit";
import { FormNotice, Row, Toggle } from "../settings/SettingsKit";

// A permission's row, wherever it shows: its name and the author's reason.
export const permissionRow = (item, name) => ({
  icon: { ai: SparklesIcon }[name], label: { ai: t("Use your AI") }[name] || name,
  hint: t("Reason: {reason}", { reason: item.permissions[name] }),
});

// `enable`: the package is off, and one press turns it on with the answers.
// `answer(grants)` may throw: the dialog says why and stays.
export default function PermissionSheet({ item, names, enable = false, answer, close }) {
  const [grants, setGrants] = useState(() => Object.fromEntries(names.map((name) => [name, true])));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function send(answers) {
    setBusy(true);
    setError("");
    try { await answer(answers); }
    catch (err) { setError(err.message); setBusy(false); }
  }
  const { name } = item;
  return <SubDialog title={enable ? t("Enable {name}?", { name }) : t("Let {name} use your AI?", { name })}
    className="permissionSheet" onClose={() => { if (!busy) close(); }}>
    {enable && <p className="permissionLead">{t("{name} would like to use your AI. You can enable it without that too.", { name })}</p>}
    {names.map((key) => enable
      ? <Toggle key={key} {...permissionRow(item, key)} checked={grants[key]} disabled={busy} onChange={(on) => setGrants({ ...grants, [key]: on })} />
      : <Row key={key} {...permissionRow(item, key)} />)}
    <p className="reportModalHint">{t("Its requests use your own AI model and count as your own use, at most {n} a day. You can change this at any time in the extension's options.",
      { n: item.aiToday.limit })}</p>
    {error && <FormNotice>{error}</FormNotice>}
    <DialogButtons>
      {enable ? <button type="button" className="uiBtn" disabled={busy} onClick={close}>{t("Cancel")}</button>
        : <button type="button" className="uiBtn" disabled={busy} onClick={() => send({ [names[0]]: false })}>{t("Don't allow")}</button>}
      <button type="button" className="uiBtn primary" disabled={busy} onClick={() => send(grants)}>
        <MorphText>{busy ? t("Saving…") : enable ? t("Enable") : t("Allow")}</MorphText>
      </button>
    </DialogButtons>
  </SubDialog>;
}
