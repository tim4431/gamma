import React, { useState } from "react";
import { Empty, FormNotice, Row, Section, Toggle } from "../settings/SettingsKit";
import { PaneHead } from "../settings/SettingsPaneKit";
import { GridIcon } from "../shared/ui/Icons";
import { t } from "../shared/i18n/i18n.js";
import { extensionIcon } from "./ExtensionButton";
import { hasLauncher } from "./model";

export function unavailable(item) {
  if (item.loadFailed) return t("This extension failed to load. Check the server log.");
  if (item.incompatible) return t("Requires extension API {required}. This server provides {available}.",
    { required: item.apiVersion, available: item.hostApiVersion });
  return item.missing ? t("No longer installed") : "";
}

export default function ExtensionSettings({ host, leave }) {
  const [busy, setBusy] = useState(false);
  async function toggle(item, enabled) {
    setBusy(true);
    try { await host.toggle(item, enabled); }
    catch { /* The catalog shows errors, including the action to reload. */ }
    finally { setBusy(false); }
  }
  return (
    <>
      <PaneHead icon={GridIcon} title={t("Extensions")} index={false}
        action={<button className="uiBtn primary" onClick={() => leave(() => host.browse())}>{t("Browse extensions")}</button>} />
      {host.off ? <Empty>{t("Extensions are off for this tab.")}</Empty> : (
        <>
          {host.error ? <FormNotice>{host.error} <button className="uiBtn" onClick={host.reload}>{t("Reload")}</button></FormNotice> : null}
          {host.loading ? <Empty loading>{t("Loading…")}</Empty> : null}
          {!host.items.length && !host.loading && !host.error ? <Empty>{t("No extensions are installed on this server.")}</Empty> : null}
          {host.items.length ? <Section title={t("Installed on this server")}>
            {host.items.map((item) => {
              const problem = unavailable(item);
              const details = <button className="uiBtn sm" onClick={() => leave(() => host.browse(item.id))}>{t("Details")}</button>;
              return <React.Fragment key={item.id}>
                {problem ? <Row icon={extensionIcon(item)} label={item.name} hint={problem}>{details}</Row> :
                  <Toggle icon={extensionIcon(item)} label={item.name} checked={item.enabled}
                    aria-label={t("Enable {name}", { name: item.name })} disabled={busy}
                    hint={item.version + " · " + (item.description || item.id)} onChange={(enabled) => toggle(item, enabled)}>
                    {details}
                  </Toggle>}
                {item.enabled && hasLauncher(item) ? <Row label={t("Open from the top bar or the More menu.")}>
                  <button className="uiBtn" onClick={() => leave(() => host.open(item.id))}>{t("Open")}</button>
                </Row> : !item.enabled && item.revision ? <Row label={t("Stored data")} hint={t("Your settings and data stay on this server until you clear them.")}>
                  <button className="uiBtn danger" disabled={busy} onClick={() => host.forget(item)}>{t("Clear data")}</button>
                </Row> : null}
              </React.Fragment>;
            })}
          </Section> : null}
          <p className="reportModalHint">{t("Enable only extensions you trust. Your choices apply to your account.")}</p>
        </>
      )}
    </>
  );
}
