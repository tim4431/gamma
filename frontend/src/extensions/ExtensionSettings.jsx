import React, { useState } from "react";
import { Empty, FormNotice, Row, Section, Toggle } from "../settings/SettingsKit";
import { PaneHead } from "../settings/SettingsPaneKit";
import { GridIcon } from "../shared/ui/Icons";
import { t } from "../shared/i18n/i18n.js";
import { extensionIcon } from "./ExtensionButton";

export function ButtonVisibility({ host, launcher, children }) {
  const { item, show } = launcher;
  return <Toggle label={t("Show on the top bar")} aria-label={t("Show {name} on the top bar", { name: item.name })}
    checked={show} onChange={(value) => host.changeButton(item.id, { show: value })}
    hint={t("On wider screens. You can always open it from the account menu or More.")}>
    {children}
  </Toggle>;
}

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
              const launcher = host.launchers.find((entry) => entry.item.id === item.id);
              return <React.Fragment key={item.id}>
                {problem ? <Row icon={extensionIcon(item)} label={item.name} hint={problem}>{details}</Row> :
                  <Toggle icon={extensionIcon(item)} label={item.name} checked={item.enabled}
                    aria-label={t("Enable {name}", { name: item.name })} disabled={busy}
                    hint={item.version + " · " + (item.description || item.id)} onChange={(enabled) => toggle(item, enabled)}>
                    {details}
                  </Toggle>}
                {launcher ? <ButtonVisibility host={host} launcher={launcher}>
                  <button className="uiBtn" onClick={() => leave(() => host.open(item.id))}>{t("Open")}</button>
                </ButtonVisibility> : !item.enabled && item.revision ? <Row label={t("Stored data")} hint={t("Your settings and data stay on this server until you clear them.")}>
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
