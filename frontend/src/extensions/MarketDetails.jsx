import React, { useState } from "react";
import { t } from "../shared/i18n/i18n.js";
import { BookIcon, CheckIcon, CodeIcon, ExternalLinkIcon, LayoutIcon, PanelTopIcon, RefreshIcon,
  ServerIcon, TerminalIcon, ZapIcon } from "../shared/ui/Icons";
import { MorphText } from "../shared/ui/MotionWidgets";
import { FormNotice, Row, Section, Toggle } from "../settings/SettingsKit";
import { MenuSelect } from "../shared/ui/Menus";
import { copyText } from "../shared/lib/utils";
import { extensionIcon } from "./ExtensionButton";
import { ButtonVisibility, unavailable } from "./ExtensionSettings";
import { hasLauncher } from "./model";

export function Link({ href, children }) {
  return <a className="marketLink" href={href} target="_blank" rel="noreferrer">{children}<ExternalLinkIcon size={14} /></a>;
}

export function Tile({ item, large = false }) {
  const Icon = extensionIcon(item);
  return <span className={`marketTile${large ? " large" : ""}`} aria-hidden="true"><Icon size={large ? 48 : 20} /></span>;
}

export function sourceLabel(item) {
  if (item.official) return t("Official");
  if (item.source?.kind === "github") return t("GitHub");
  if (item.source?.kind === "bundled") return t("Included with Gamma");
  return item.missing ? t("No longer installed") : t("Server folder");
}

export function Additions({ item }) {
  const locations = { tab: t("Workspace tab"), dialog: t("Dialog"), dock: t("Dock window") };
  const rows = [
    ...(item.views || []).map((v) => [PanelTopIcon, v.title || item.name, locations[v.location || "tab"]]),
    ...(item.commands || []).map((c) => [TerminalIcon, c.title || c.id, t("Command")]),
    ...(item.layouts || []).map((l) => [LayoutIcon, l.title || l.id, t("Layout preset")]),
    ...(item.actions || []).map((a) => [a.background ? RefreshIcon : ServerIcon, a.title || a.id,
      a.schedule ? t("Background · schedulable") : a.background ? t("Background action") : t("Server action")]),
    ...(item.activate ? [[ZapIcon, t("Runs when enabled"), t("Activation hook")]] : []),
  ];
  if (!rows.length) return null;
  return <Section title={t("What it adds")}>
    {rows.map(([Icon, name, kind], index) => <Row key={index} icon={Icon} label={name}>
      <span className="marketValue">{kind}</span>
    </Row>)}
  </Section>;
}

export function installHint(access) {
  if (access === "member") return t("A server admin can install this extension.");
  if (access === "operator") return t("To allow GitHub installs, set GAMMA_EXTENSION_INSTALL=1 on this server and restart Gamma.");
  return t("This server does not allow GitHub installs.");
}

function CopyListing({ id }) {
  const [copied, setCopied] = useState(false);
  return <button className="uiBtn" onClick={async () => {
    if (await copyText("https://gammapdf.com/extensions/" + id + "/")) setCopied(true);
  }}>{copied ? t("Copied") : t("Copy link for an admin")}</button>;
}

function Releases({ listing }) {
  return <details className="marketReleases">
    <summary>{t("Release history")}</summary>
    {listing.releases.map((r) => <Row key={r.version} icon={CodeIcon} label={r.version}
      hint={t("Extension API {version}", { version: r.apiVersion })}>
      <Link href={`https://github.com/${listing.repository}/commit/${r.commit}`}>{r.commit.slice(0, 8)}</Link>
    </Row>)}
  </details>;
}

function LauncherSettings({ host, launcher }) {
  const { item, show, views, view, iconOnly, closeOnRepeat } = launcher;
  const change = (patch) => host.changeButton(item.id, patch);
  const index = host.buttons.indexOf(launcher);
  return <>
    <ButtonVisibility host={host} launcher={launcher} />
    {show && <Row label={t("Button shows")}>
      <MenuSelect names label={t("Button shows")} value={iconOnly} onChange={(value) => change({ iconOnly: value })}
        options={[[false, t("Icon and label")], [true, t("Icon only")]]} />
    </Row>}
    {views.length > 1 && <Row label={t("Opens")}>
      <MenuSelect names label={t("Opens")} value={view.id} onChange={(id) => change({ view: id })}
        options={views.map((v) => [v.id, v.title])} />
    </Row>}
    {show && view.location !== "dialog" && <Toggle label={t("Click again to close")} checked={closeOnRepeat}
      onChange={(value) => change({ closeOnRepeat: value })} />}
    {show && host.buttons.length > 1 && <Row label={t("Button order")}>
      <span className="setRowControls">
        <button type="button" className="uiBtn sm" disabled={index === 0} onClick={() => host.moveButton(item.id, -1)}>{t("Move earlier")}</button>
        <button type="button" className="uiBtn sm" disabled={index === host.buttons.length - 1} onClick={() => host.moveButton(item.id, 1)}>{t("Move later")}</button>
      </span>
    </Row>}
  </>;
}

export default function MarketDetails({ host, item, access, busy, toggle, edit, launch, problem, detail }) {
  const { source, listing, update } = item;
  const valid = !item.missing && !item.incompatible;
  const managed = source?.kind === "github";
  const bundled = source?.kind === "bundled";
  const repo = item.repo ? "https://github.com/" + item.repo : "";
  const commit = source?.commit || (item.official && listing.releases.find((r) => r.version === item.version)?.commit);
  const install = item.missing && !!listing && !item.incompatible;
  const canManage = !host.off && access === "manage";
  const canLaunch = valid && hasLauncher(item);
  const launcher = host.launchers.find((entry) => entry.item.id === item.id);
  const main = item.enabled ? (canLaunch ? t("Open") : "") : canLaunch ? t("Enable and open") : t("Enable");
  const location = bundled ? t("Included with Gamma") : managed ? source.repository : t("Server folder");
  const release = update || listing;
  function checkRelease() {
    edit({ repository: release.repository, ref: release.commit, expectedId: item.id, check: true });
  }
  return <div ref={detail} tabIndex={-1} className="marketDetail" role="region" aria-label={item.name}>
    <div className="marketScroll">
      <header className="marketHero">
        <Tile item={item} large />
        <div>
          <h2>{item.name}</h2>
          <div className="marketMeta">
            <span className={item.official ? "marketOfficial" : ""}>
              {item.official && <CheckIcon size={14} />}{sourceLabel(item)}
            </span>
            {item.repo && <span>{item.repo.split("/")[0]}</span>}
            {item.version && <span>v{item.version}</span>}
          </div>
        </div>
      </header>
      {item.description && <p className="marketDescription">{item.description}</p>}
      {problem}
      {item.incompatible ? <FormNotice>{unavailable(item)}</FormNotice> : null}
      {item.missing && !listing && <p className="reportModalHint">{t("No longer installed")}</p>}
      {install && !canManage && !host.off ? <p className="reportModalHint">{installHint(access)}</p> : null}
      <div className="marketActions">
        {valid && main && !host.off ? <button className="uiBtn primary" disabled={busy}
          onClick={() => item.enabled ? launch(item.id) : toggle(true, canLaunch)}>
          <MorphText>{busy ? t("Saving…") : main}</MorphText>
        </button> : null}
        {install && canManage && <button className="uiBtn primary" onClick={checkRelease}>{t("Install…")}</button>}
        {install && access === "member" && <CopyListing id={item.id} />}
        {repo && <Link href={commit ? repo + "/tree/" + commit : repo}>{t("Source")}</Link>}
      </div>
      {valid && !item.official && !host.off &&
        <p className="reportModalHint">{t("This extension can access what you open in Gamma. Enable it only if you trust the source.")}</p>}
      {(valid || item.revision) && !host.off ? <Section title={t("For you")}>
        {valid && <Toggle label={t("Enabled for your account")} checked={item.enabled} disabled={busy}
          onChange={(enabled) => toggle(enabled, false)} hint={item.enabled && !canLaunch ? t("Runs in the background of Gamma.") : null} />}
        {launcher && <LauncherSettings host={host} launcher={launcher} />}
        {!item.enabled && item.revision && <Row label={t("Stored data")} hint={t("Your settings and data stay on this server until you clear them.")}>
          <button className="uiBtn danger" disabled={busy} onClick={() => host.forget(item)}>{t("Clear data")}</button>
        </Row>}
      </Section> : null}
      <Section title={t("On this server")}>
        <Row icon={ServerIcon} label={item.missing ? t("Not installed") : location}
          hint={source?.commit ? source.commit.slice(0, 8) : item.id}>
          {item.apiVersion && <span className="marketValue">{t("Extension API {version}", { version: item.apiVersion })}</span>}
        </Row>
        {managed && canManage && <>
          <Row label={update ? t("Version {version} is available", { version: update.version }) : t("Installed from GitHub")}
            hint={source.ref || t("Default branch")}>
            {update ? <button className="uiBtn" onClick={checkRelease}>{t("Update…")}</button>
              : <button className="uiBtn" onClick={() => edit({ ...source, expectedId: item.id })}>{t("Check for updates…")}</button>}
          </Row>
          <Row label={t("Remove for everyone")} hint={t("Saved settings and data stay on this server.")}>
            <button className="uiBtn danger" onClick={() => edit({ remove: item })}>{t("Uninstall…")}</button>
          </Row>
        </>}
      </Section>
      <Additions item={item} />
      {item.official && <Releases listing={listing} />}
      {repo && <div className="marketMore"><BookIcon size={16} />
        <Link href={repo + (commit ? "/tree/" + commit : "") + "#readme"}>{t("Read the documentation")}</Link>
      </div>}
    </div>
  </div>;
}
