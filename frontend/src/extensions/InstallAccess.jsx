// The server's switch for installing extensions: its row in Settings →
// Extensions, and the dialog that asks before it changes. The same dialog
// comes first when an admin installs something while it is off.
import React, { useState } from "react";
import { t } from "../shared/i18n/i18n.js";
import { DownloadIcon } from "../shared/ui/Icons";
import { MorphText } from "../shared/ui/MotionWidgets";
import { DialogButtons, SubDialog } from "../settings/DialogKit";
import { FormNotice, Section, Toggle } from "../settings/SettingsKit";
import { useServerOptions } from "../settings/serverOptions.js";

// Nothing to show where an admin has no say: on the desktop, whose user runs
// the server, and where the server never installs.
export function InstallSwitch({ market, edit }) {
  const { installSwitch, installs } = market;
  if (!installSwitch) return null;
  const fixed = installSwitch === "environment";
  return <Section>
    <Toggle icon={DownloadIcon} label={t("Allow installs")} checked={installs} disabled={fixed}
      hint={fixed ? t("Set by GAMMA_EXTENSION_INSTALL on this server")
        : t("Server admins can add extensions, whose code can access everything on this server")}
      onChange={(on) => edit({ allow: on })} />
  </Section>;
}

// `next`: an install waits behind this question.
export default function InstallAccess({ on, next = false, host, market, close }) {
  const { error, save } = useServerOptions();
  const [busy, setBusy] = useState(false);
  async function apply() {
    setBusy(true);
    if (!await save({ extension_install: on })) { setBusy(false); return; }
    host.reload(); // packages stopped or came back
    await market.reread();
    setBusy(false); // `next` takes this dialog's place, unless the reading failed
    if (!next) close();
  }
  return <SubDialog title={on ? t("Turn on extension installs?") : t("Turn off extension installs?")} onClose={() => { if (!busy) close(); }}>
    <p className="marketDescription">{on
      ? t("Admins can then install extensions for everyone on this server. An extension's Python code can read and change all files and accounts here, so install only what you trust. Extensions installed earlier start again.")
      : t("Extensions installed from GitHub stop for everyone on this server. Their settings and data are kept, and they come back when you turn installs on again.")}</p>
    {error && <FormNotice>{error}</FormNotice>}
    <DialogButtons>
      <button type="button" className="uiBtn" disabled={busy} onClick={close}>{t("Cancel")}</button>
      <button type="button" className={`uiBtn primary${on ? "" : " danger"}`} disabled={busy} onClick={apply}>
        <MorphText>{busy ? t("Applying…") : !on ? t("Turn off") : next ? t("Turn on and continue") : t("Turn on")}</MorphText>
      </button>
    </DialogButtons>
  </SubDialog>;
}
