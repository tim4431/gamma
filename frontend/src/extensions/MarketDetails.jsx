import React, { useState } from "react";
import { fmtDate, localeTag, t } from "../shared/i18n/i18n.js";
import { CheckIcon, CopyIcon, DownloadIcon, ExternalLinkIcon, FlagIcon, LayoutIcon, MessageSquareIcon, MoreIcon, PanelTopIcon, RefreshIcon,
  ServerIcon, StarIcon, CodeIcon, TerminalIcon, TrashIcon, UploadIcon, ZapIcon } from "../shared/ui/Icons";
import { MorphText } from "../shared/ui/MotionWidgets";
import { Empty, FormNotice, Row, Section, Segmented, Toggle } from "../settings/SettingsKit";
import { ActionMenu, MenuSelect } from "../shared/ui/Menus";
import { copyText } from "../shared/lib/utils";
import { extensionIcon } from "./ExtensionButton";
import { DIRECTORY, reviewOf } from "./market";
import MarketReadme from "./MarketReadme";
import { hasLauncher } from "./model";
import PermissionOptions from "./PermissionOptions";
import { permissionRow } from "./PermissionSheet";
import { added, answerable, unanswered } from "./permissions";

export function Link({ href, children }) {
  return <a className="marketLink" href={href} target="_blank" rel="noreferrer">{children}<ExternalLinkIcon size={14} /></a>;
}

export function Tile({ item, large = false }) {
  const Icon = extensionIcon(item);
  return <span className={`marketTile${large ? " large" : ""}`} aria-hidden="true"><Icon size={large ? 48 : 20} /></span>;
}

function sourceLabel(item) {
  if (item.channel === "official") return t("Official");
  if (item.channel === "community") return t("Community");
  if (item.source?.kind === "github") return t("GitHub");
  return item.missing ? t("No longer installed") : t("Server folder");
}

// The maintainers' check mark, and a word for every other origin.
export function Origin({ item }) {
  return <span className={`marketOrigin${item.channel === "official" ? " official" : ""}`}>
    {item.channel === "official" && <CheckIcon size={14} />}{sourceLabel(item)}
  </span>;
}

export function Stars({ count }) {
  if (!count) return null;
  const said = new Intl.NumberFormat(localeTag(), { notation: "compact" }).format(count);
  return <span className="marketStars" title={t("Stars on GitHub")}>
    <StarIcon size={14} filled aria-hidden="true" /><span className="srOnly">{t("Stars on GitHub")} </span>{said}
  </span>;
}

export function unavailable(item) {
  if (item.loadFailed) return t("This extension failed to load. Check the server log.");
  if (item.incompatible) return t("Requires extension API {required}. This server provides {available}.",
    { required: item.apiVersion, available: item.hostApiVersion });
  return item.missing ? t("No longer installed") : "";
}

export const withdrawn = (item) => item.withdrawn &&
  t("Withdrawn from the extension directory: {reason}", { reason: item.withdrawn });

// `before`: the installed version, when `item` would replace it.
export function Additions({ item, before = null }) {
  const permissions = Object.keys(item.permissions || {});
  const fresh = before ? added(item, before) : [];
  const chat = (item.actions || []).filter((action) => action.chat);
  const locations = { tab: t("Workspace tab"), dialog: t("Dialog"), dock: t("Dock window") };
  const rows = [
    ...(item.views || []).map((v) => [PanelTopIcon, v.title || item.name, locations[v.location || "tab"]]),
    ...(item.commands || []).map((c) => [TerminalIcon, c.title || c.id, t("Command")]),
    ...(item.layouts || []).map((l) => [LayoutIcon, l.title || l.id, t("Layout preset")]),
    ...(item.actions || []).map((a) => [a.background ? RefreshIcon : ServerIcon, a.title || a.id,
      a.schedule ? t("Background · schedulable") : a.background ? t("Background action") : t("Server action")]),
    ...(item.activate ? [[ZapIcon, t("Runs when enabled"), t("Activation hook")]] : []),
  ];
  return <>
    {permissions.length > 0 && <Section title={t("Permissions")}>
      {permissions.map((name) => <Row key={name} {...permissionRow(item, name)}
        tag={fresh.includes(name) ? <span className="uiTag warn">{t("New permission")}</span> : null}>
        <span className="marketValue">{t("Asks each person")}</span>
      </Row>)}
    </Section>}
    {rows.length > 0 && <Section title={t("What it adds")}>
      {rows.map(([Icon, name, kind], index) => <Row key={index} icon={Icon} label={name}>
        <span className="marketValue">{kind}</span>
      </Row>)}
    </Section>}
    {chat.length > 0 && <Section title={t("What the chat's assistant can do with it")}>
      {chat.map((action) => <Row key={action.id} icon={MessageSquareIcon} label={action.title} hint={action.chat.description}>
        <span className="marketValue">{action.chat.changes ? t("Can change something") : t("Reads only")}</span>
      </Row>)}
    </Section>}
  </>;
}

export function installHint(access, installs) {
  if (access === "member" && installs) return t("A server admin can install this extension.");
  if (access === "operator") return t("GAMMA_EXTENSION_INSTALL turns off GitHub installs on this server.");
  return t("This server does not allow GitHub installs.");
}

function CopyListing({ id }) {
  const [copied, setCopied] = useState(false);
  return <button type="button" className="uiBtn" onClick={async () => {
    if (await copyText(DIRECTORY + id + "/")) setCopied(true);
  }}>{copied ? t("Copied") : t("Copy link for an admin")}</button>;
}

// Any listed release can be installed again, so an update that went wrong
// goes back through the same review.
function Versions({ item, manage, edit }) {
  const { listing, source } = item;
  const current = source?.commit;
  const pick = manage && !item.withdrawn && (item.missing || source?.kind === "github");
  return <>
    {listing && <Section title={t("Releases")}>
      {listing.releases.map((r) => <Row key={r.version} icon={CodeIcon} label={"v" + r.version}
        tag={r.commit === current ? <span className="uiTag ok">{t("Installed")}</span> : null}
        hint={<>{r.compatible ? t("Extension API {version}", { version: r.apiVersion })
          : t("Needs extension API {version}", { version: r.apiVersion })}
          {" · "}<a href={`https://github.com/${listing.repository}/commit/${r.commit}`} target="_blank" rel="noreferrer">{r.commit.slice(0, 8)}</a></>}>
        {pick && r.compatible && r.commit !== current && <button type="button" className="uiBtn sm"
          aria-label={t("Install version {version}…", { version: r.version })}
          onClick={() => edit(reviewOf({ ...r, id: item.id, repository: listing.repository }))}>{t("Install…")}</button>}
      </Row>)}
    </Section>}
    {source?.kind === "github" && !item.channel && <Section title={t("Installed from GitHub")}>
      <Row icon={ServerIcon} label={item.version ? "v" + item.version : item.name} hint={(source.ref || t("Default branch")) + " · " + source.commit.slice(0, 8)}>
        {manage && <button type="button" className="uiBtn sm" onClick={() => edit({ repository: source.repository, ref: source.ref, expectedId: item.id })}>{t("Choose another version…")}</button>}
      </Row>
    </Section>}
  </>;
}

function Options({ host, item, launcher, busy }) {
  if (launcher) {
    const { show, views, view, iconOnly, closeOnRepeat } = launcher;
    const change = (patch) => host.changeButton(item.id, patch);
    const index = host.buttons.indexOf(launcher);
    return <Section title={t("For you")}>
      <Toggle label={t("Show on the top bar")} aria-label={t("Show {name} on the top bar", { name: item.name })}
        checked={show} onChange={(value) => change({ show: value })}
        hint={t("On wider screens. You can always open it from the account menu or More.")} />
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
    </Section>;
  }
  if (item.enabled) return <Empty icon={ZapIcon}>{t("Runs in the background of Gamma. It has no button or window.")}</Empty>;
  return <Section title={t("For you")}>
    <Row label={t("Stored data")} hint={t("Your settings and data stay on this server until you clear them.")}>
      <button type="button" className="uiBtn sm danger" disabled={busy} onClick={() => host.forget(item)}>{t("Clear data")}</button>
    </Row>
  </Section>;
}

function About({ item }) {
  const { source, listing } = item;
  const repo = item.repo ? "https://github.com/" + item.repo : "";
  const release = item.missing ? listing : item;
  const facts = [
    [t("Identifier"), item.id],
    release?.version && [t("Version"), release.version],
    release?.apiVersion && [t("Extension API"), String(release.apiVersion)],
    item.publisher && [t("Developer"), item.publisher],
    [t("On this server"), item.missing ? t("Not installed") : source.kind === "github" ? t("Installed from GitHub") : t("Server folder")],
    source?.commit && [t("Commit"), source.commit.slice(0, 8)],
    item.updated && [t("Last updated"), fmtDate(new Date(item.updated), { dateStyle: "medium" })],
  ].filter(Boolean);
  const commit = source?.commit || (item.missing && listing?.commit);
  return <aside className="marketAbout" aria-label={t("About")}>
    <dl className="setFacts">
      {facts.map(([name, value]) => <React.Fragment key={name}><dt>{name}</dt><dd>{value}</dd></React.Fragment>)}
    </dl>
    {repo && <>
      <Link href={commit ? repo + "/tree/" + commit : repo}>{t("Source code")}</Link>
      <Link href={repo + "/issues"}>{t("Issues")}</Link>
    </>}
  </aside>;
}

export default function MarketDetails({ host, market, item, page, turn, busy, toggle, save, edit, publish, launch, problem, detail }) {
  const { source, listing, update, newer } = item;
  const { access, installs, manage, canInstall } = market;
  const valid = !item.missing && !item.incompatible;
  const managed = manage && source?.kind === "github";
  const repo = item.repo ? "https://github.com/" + item.repo : "";
  const install = item.missing && !!listing && !item.incompatible && !item.withdrawn;
  const canLaunch = valid && hasLauncher(item);
  const launcher = host.launchers.find((entry) => entry.item.id === item.id);
  const upgrade = managed && update;
  const button = (label, run, primary = false) => <button key={label} type="button" className={`uiBtn${primary ? " primary" : ""}`} disabled={busy} onClick={run}>
    <MorphText>{busy && primary ? t("Saving…") : label}</MorphText>
  </button>;

  const actions = [];
  if (!host.off) {
    if (install && canInstall) actions.push(button(t("Install…"), () => edit(reviewOf(listing)), true));
    if (install && access === "member" && installs) actions.push(<CopyListing key="copy" id={item.id} />);
    if (upgrade) actions.push(button(t("Update to {version}…", { version: update.version }), () => edit(reviewOf(update)), true));
    if (item.loadFailed && managed) actions.push(button(t("Reinstall…"), () => edit(reviewOf({ ...source, id: item.id })), !upgrade));
    if (valid && item.enabled && canLaunch) actions.push(button(t("Open"), () => launch(item.id), !upgrade));
    if (valid && item.enabled) actions.push(button(t("Disable"), () => toggle(item, false)));
    if (valid && !item.enabled) actions.push(button(canLaunch ? t("Enable and open") : t("Enable"), () => toggle(item, true, canLaunch), !upgrade));
  }
  const menu = [
    listing && { icon: CopyIcon, label: t("Copy link"), onClick: () => copyText(DIRECTORY + item.id + "/") },
    repo && { icon: FlagIcon, label: t("Report an issue"), onClick: () => window.open(repo + "/issues", "_blank", "noreferrer") },
    managed && !listing && item.version && { icon: UploadIcon, label: t("Publish to the directory…"), onClick: () => publish({ repository: item.repo, ref: "v" + item.version }) },
    managed && { icon: TrashIcon, label: t("Uninstall…"), danger: true, onClick: () => edit({ remove: item }) },
  ].filter(Boolean);
  const options = !host.off && ((valid && item.enabled) || (!item.enabled && !!item.revision));
  const tabs = [["", t("Details")], !item.incompatible && ["features", t("Features")],
    (listing || source?.kind === "github") && ["versions", t("Versions")], options && ["options", t("Options")]].filter(Boolean);
  const shown = tabs.some(([id]) => id === page) ? page : "";

  return <div ref={detail} tabIndex={-1} className="marketDetail" role="region" aria-label={item.name}>
    <div className="marketScroll">
      <header className="marketHero">
        <Tile item={item} large />
        <div>
          <h2>{item.name}</h2>
          <div className="marketMeta">
            {item.publisher && <a href={"https://github.com/" + item.publisher} target="_blank" rel="noreferrer">{item.publisher}</a>}
            <Origin item={item} />
            {item.version && <span>v{item.version}</span>}
            <Stars count={item.stars} />
          </div>
        </div>
      </header>
      {item.description && <p className="marketDescription">{item.description}</p>}
      {problem}
      {item.withdrawn ? <FormNotice tone="warn">{withdrawn(item)}</FormNotice> : null}
      {item.incompatible ? <FormNotice>{unavailable(item)}</FormNotice> : null}
      {newer ? <FormNotice tone="info">{t("Version {version} needs extension API {required}. Update Gamma to install it.",
        { version: newer.version, required: newer.apiVersion })}</FormNotice> : null}
      {item.missing && !listing && <p className="reportModalHint">{t("No longer installed")}</p>}
      {install && !canInstall && !host.off ? <p className="reportModalHint">{installHint(access, installs)}</p> : null}
      {valid && item.enabled && !host.off && shown !== "options" && unanswered(item).length ? <FormNotice tone="info">
        {t("This version asks for a new permission.")} <button type="button" className="uiBtn sm" onClick={() => turn("options")}>{t("Review…")}</button>
      </FormNotice> : null}
      <div className="marketActions">
        {actions}
        {menu.length > 0 && <ActionMenu iconOnly label={t("More actions")} icon={MoreIcon} items={menu} />}
      </div>
      {valid && item.channel !== "official" && !item.enabled && !host.off &&
        <p className="reportModalHint">{t("Its code runs with your full access to Gamma, including any admin rights. Enable it only if you trust the source.")}</p>}
      <nav className="marketPages" aria-label={t("Sections")}><Segmented value={shown} onChange={turn} options={tabs} /></nav>
      {shown === "" && <div className="marketPage">
        {item.missing && !listing ? <Empty icon={DownloadIcon}>{t("Your saved settings and data are kept until you clear them.")}</Empty> : <MarketReadme item={item} online={market.online} />}
        <About item={item} />
      </div>}
      {shown === "features" && <Additions item={item} />}
      {shown === "versions" && <Versions item={item} manage={canInstall} edit={edit} />}
      {shown === "options" && <>
        <Options host={host} item={item} launcher={launcher} busy={busy} />
        {answerable(item) && <PermissionOptions item={item} busy={busy} save={(changes) => save(item, changes)} reload={host.reload} />}
      </>}
    </div>
  </div>;
}
