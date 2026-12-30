import React, { useState, useSyncExternalStore } from "react";
import { LogBox } from "../settings/LogBox";
import { Empty, FormNotice, Row, Section, Toggle } from "../settings/SettingsKit";
import { PaneHead } from "../settings/SettingsPaneKit";
import { FilterField, ScrollBox } from "../settings/ScrollBox";
import { ExternalLinkIcon, InfoIcon, PinIcon, PlusIcon, SettingsIcon, TrashIcon } from "../shared/ui/Icons";
import { t, tn } from "../shared/i18n/i18n.js";
import { extensionIcon } from "./ExtensionButton";
import { InstallSwitch } from "./InstallAccess";
import { DirectoryNote, MarketSheet, RefreshButton } from "./MarketParts";
import { matches, reviewOf } from "./market";
import { unavailable, withdrawn } from "./MarketDetails";
import { answerable, unanswered } from "./permissions";
import { useMarket } from "./useMarket";

const FILTER_AT = 8;
const WidgetPlayground = React.lazy(() => import("./WidgetPlayground"));

function Tool({ icon: Icon, label, "aria-label": name, className = "", ...rest }) {
  return <button type="button" className={"uiBtn sm iconSq " + className} aria-label={name} title={label} {...rest}><Icon size={16} /></button>;
}

// One installed package, as Obsidian lists a plugin: what it is on the
// left, what can be done with it on the right, its switch last.
function Installed({ item, host, manage, busy, toggle, go, edit }) {
  const problem = unavailable(item) || withdrawn(item)
    || (item.enabled && unanswered(item).length ? t("Asks for a new permission. Answer it under Options.") : "");
  const { name } = item;
  const launcher = host.launchers.find((entry) => entry.item.id === item.id);
  const by = item.version && (item.publisher ? t("Version {version} · By {publisher}", { version: item.version, publisher: item.publisher })
    : t("Version {version}", { version: item.version }));
  const row = {
    icon: extensionIcon(item), label: name, className: "marketRow",
    hint: <>{by ? <span className="marketBy">{by}</span> : null}{item.description && <span>{item.description}</span>}
      {problem && <span className="marketHeld">{problem}</span>}</>,
  };
  const tools = <span className="marketTools">
    {item.update && <button type="button" className="uiBtn sm primary" disabled={busy} aria-label={t("Update {name}…", { name })} onClick={() => edit(reviewOf(item.update))}>{t("Update…")}</button>}
    {launcher && <>
      <Tool icon={ExternalLinkIcon} label={t("Open")} aria-label={t("Open {name}", { name })} onClick={() => go(() => host.open(item.id))} />
      <Tool icon={PinIcon} label={t("Show on the top bar")} aria-label={t("Show {name} on the top bar", { name })} aria-pressed={launcher.show}
        className={launcher.show ? "on" : ""} onClick={() => host.changeButton(item.id, { show: !launcher.show })} />
    </>}
    {(launcher || answerable(item)) && <Tool icon={SettingsIcon} label={t("Options")} aria-label={t("Options for {name}", { name })}
      onClick={() => go(() => host.browse(item.id, "", "options"))} />}
    <Tool icon={InfoIcon} label={t("Details")} aria-label={t("Details of {name}", { name })} onClick={() => go(() => host.browse(item.id))} />
    {manage && item.source?.kind === "github" && <Tool icon={TrashIcon} className="danger" label={t("Uninstall…")} disabled={busy}
      aria-label={t("Uninstall {name}…", { name })} onClick={() => edit({ remove: item })} />}
  </span>;
  if (item.incompatible) return <Row {...row}><span className="setRowControls">{tools}</span></Row>;
  return <Toggle {...row} checked={item.enabled} disabled={busy} aria-label={t("Enable {name}", { name })}
    onChange={(enabled) => toggle(item, enabled)}>{tools}</Toggle>;
}

function ClientRow({ client, host }) {
  const { item } = client;
  const { state, pending } = useSyncExternalStore(client.subscribe, client.snapshot);
  const status = !state ? t("Idle") : pending || state.running ? t("Running…") : t("Ready.");
  const details = state && t("Storage {version} · {count} queued", {
    version: state.storageVersion, count: state.waiting?.length || 0,
  });
  return <Row label={item.id} hint={[item.build, status, details].filter(Boolean).join(" · ")}>
    <button type="button" className="uiBtn sm" disabled={pending} onClick={() => host.restart(item.id)}>
      {t("Reload extension")}
    </button>
  </Row>;
}

function Diagnostics({ host }) {
  const entries = useSyncExternalStore(host.diagnostics.subscribe, host.diagnostics.snapshot);
  const [preview, show] = useState(false);
  return <LogBox title={t("Extension diagnostics")} entries={entries} setStatus={host.status}
    copyStatus={t("Copied. You can paste it now.")}
    description={t("Last 200 events in this workspace. See the browser console for error details.")}>
    <Row label={t("Widget playground")} hint={t("Try controls with sample data and copy the code.")}>
      <button type="button" className="uiBtn sm" onClick={() => show(true)}>{t("Open playground")}</button>
    </Row>
    {host.previewError && <FormNotice>{host.previewError}</FormNotice>}
    {preview && <React.Suspense fallback={<Empty loading />}>
      <WidgetPlayground close={() => show(false)} status={host.status} />
    </React.Suspense>}
    {host.installed.map((client) => <ClientRow key={client.instance} client={client} host={host} />)}
  </LogBox>;
}

export default function ExtensionSettings({ host, leave }) {
  const market = useMarket(host);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [sheet, setSheet] = useState(null);
  const { manage, canAdd, updates } = market;
  const installed = market.all.filter((item) => !item.missing);
  const saved = market.all.filter((item) => !item.enabled && item.revision); // turned off or uninstalled
  const long = installed.length > FILTER_AT;
  const shown = long ? installed.filter((item) => matches(item, query)) : installed;
  const error = market.error || host.error;
  async function toggle(item, enabled, grants) {
    if (enabled && !grants && unanswered(item).length) {
      setSheet({ enable: item, apply: (answers) => toggle(item, true, answers) });
      return;
    }
    setBusy(true);
    try { await host.toggle(item, enabled, grants); }
    catch { /* The catalog shows errors, including the action to reload. */ }
    finally { setBusy(false); }
  }
  return <>
    <PaneHead title={t("Extensions")} index={false}
      action={<>
        {canAdd && <button type="button" className="uiBtn" onClick={() => setSheet({})}><PlusIcon size={16} />{t("Add from GitHub…")}</button>}
        <button type="button" className="uiBtn primary" onClick={() => leave(() => host.browse())}>{t("Browse extensions")}</button>
      </>}>
      {t("An extension runs with your full access to Gamma. Enable only those you trust. Your choices apply to your account.")}
    </PaneHead>
    {host.off ? <Empty>{t("Extensions are off for this tab.")}</Empty> : <>
      {host.diagnostics && <Diagnostics host={host} />}
      {error ? <FormNotice>{error} <button type="button" className="uiBtn sm" onClick={market.retry}>{t("Reload")}</button></FormNotice> : null}
      <InstallSwitch market={market} edit={setSheet} />
      {canAdd && <DirectoryNote market={market} />}
      {host.loading ? <Empty loading>{t("Loading…")}</Empty> : null}
      {!host.loading && (installed.length || !error) ? <Section title={t("Installed extensions")} chip={{ count: installed.length }}
        action={canAdd && market.online ? <RefreshButton market={market} /> : null}>
        {updates.length > 1 && <Row label={tn("{n} update available", "{n} updates available", updates.length)}>
          <button type="button" className="uiBtn sm primary" disabled={busy} onClick={() => setSheet({ updates })}>{t("Update all…")}</button>
        </Row>}
        <ScrollBox label={t("Installed extensions")} rows={shown.length}
          head={long ? <FilterField data-find value={query} label={t("Filter installed extensions")} onChange={setQuery} /> : null}
          count={long ? { shown: shown.length, total: installed.length, label: tn("{n} extension", "{n} extensions", installed.length) } : null}>
          {shown.map((item) => <Installed key={item.id} item={item} host={host} manage={manage} busy={busy} toggle={toggle} go={leave} edit={setSheet} />)}
          {!shown.length && <Empty>{long ? t("No extension matches “{query}”.", { query }) : t("No extensions are installed on this server.")}</Empty>}
        </ScrollBox>
      </Section> : null}
      {saved.length ? <Section title={t("Saved data")}>
        {saved.map((item) => <Row key={item.id} label={item.name} hint={t("Your settings and data stay on this server until you clear them.")}>
          <span className="setRowControls">
            {item.missing && item.listing && <Tool icon={InfoIcon} label={t("Details")} aria-label={t("Details of {name}", { name: item.name })}
              onClick={() => leave(() => host.browse(item.id))} />}
            <button type="button" className="uiBtn sm danger" disabled={busy} onClick={() => host.forget(item)}>{t("Clear data")}</button>
          </span>
        </Row>)}
      </Section> : null}
      <p className="reportModalHint">{t("Made one yourself?")} <button type="button" className="crumbBtn marketLink" onClick={() => setSheet({ publish: {} })}>{t("Publish an extension…")}</button></p>
    </>}
    <MarketSheet sheet={sheet} host={host} market={market} edit={setSheet} show={() => setSheet(null)}
      view={(id) => leave(() => host.browse(id))} />
  </>;
}
