import React, { useState } from "react";
import { Empty, FormNotice, Row, Section, Toggle } from "../settings/SettingsKit";
import { PaneHead } from "../settings/SettingsPaneKit";
import { GridIcon } from "../shared/ui/Icons";
import { t } from "../shared/i18n/i18n.js";
import { extensionIcon } from "./ExtensionButton";
import { hasLauncher } from "./model";

export default function ExtensionSettings({ host, onClose }) {
  const [busy, setBusy] = useState(false);
  async function toggle(item, enabled) {
    setBusy(true);
    const initial = !item.revision ? { zone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" } : {};
    try {
      await host.save(item, { enabled, ...initial });
    } catch { /* The catalog shows errors, including the action to reload. */ }
    finally { setBusy(false); }
  }
  return (
    <>
      <PaneHead icon={GridIcon} title={t("Extensions")} />
      {host.off ? <Empty>{t("Extensions are off for this tab.")}</Empty> : (
        <>
          {host.error ? <FormNotice>{host.error} <button className="uiBtn" onClick={host.reload}>{t("Reload")}</button></FormNotice> : null}
          {host.loading ? <Empty loading>{t("Loading…")}</Empty> : null}
          {!host.items.length && !host.loading && !host.error ? <Empty>{t("No extensions are installed on this server.")}</Empty> : null}
          {host.items.map((item) => (
            <Section key={item.id} title={item.name} tag={item.version ? <span className="reportModalHint"> · v{item.version}</span> : null}>
              {item.incompatible ? (
                <Row label={t("Incompatible version")} hint={t("Requires extension API {required}. This server provides {available}.",
                  { required: item.apiVersion, available: item.hostApiVersion })} />
              ) : item.missing ? <Row label={t("No longer installed")} /> : (
                <Toggle icon={extensionIcon(item)} label={t("Enable {name}", { name: item.name })} checked={item.enabled}
                  hint={item.description} disabled={busy} onChange={(enabled) => toggle(item, enabled)} />
              )}
              {item.enabled && hasLauncher(item) ? (
                <Row label={item.name} hint={t("Open from the top bar or the More menu.")}>
                  <button className="uiBtn" onClick={() => { onClose(); host.open(item.id); }}>{t("Open")}</button>
                </Row>
              ) : !item.enabled && item.revision ? (
                <Row label={t("Stored data")} hint={t("Your settings and data stay on this server until you clear them.")}>
                  <button className="uiBtn danger" disabled={busy} onClick={() => host.forget(item)}>{t("Clear data")}</button>
                </Row>
              ) : null}
            </Section>
          ))}
          <p className="reportModalHint">{t("The server operator installs extensions. Enable only code you trust. Each extension runs with access to Gamma.")}</p>
        </>
      )}
    </>
  );
}
