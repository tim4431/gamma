// What Settings → Extensions and the marketplace share: the check for
// updates, the note about the directory's age, and the dialogs over them.
import React from "react";
import { fmtMoment, t, tn } from "../shared/i18n/i18n.js";
import { CheckIcon, RefreshIcon } from "../shared/ui/Icons";
import { FormNotice } from "../settings/SettingsKit";
import GitHubInstall from "./GitHubInstall";
import InstallAccess from "./InstallAccess";
import { unanswered } from "./permissions";
import PermissionSheet from "./PermissionSheet";
import PublishExtension from "./PublishExtension";
import UpdateAll from "./UpdateAll";
import "./market.css";

// Older than the server's own refresh interval: worth saying so.
const OLD = 24 * 3600 * 1000;

export function RefreshButton({ market, compact = false }) {
  const { refreshing, refreshed, refresh, updates, manage, all } = market;
  // Only a server that installs compares what it has with what is new.
  const found = updates.length ? tn("{n} update available", "{n} updates available", updates.length)
    : manage && !all.some((item) => item.newer) ? t("Up to date") : t("Checked");
  const label = refreshing ? t("Checking…") : refreshed ? found : t("Check for updates");
  return <button type="button" className={`uiBtn sm ghost marketRefresh${compact ? " iconSq" : ""}`} disabled={!!refreshing}
    onClick={refresh} aria-label={t("Check for updates")} title={t("Reads the extension directory again and looks for new versions")}>
    {refreshed ? <CheckIcon size={16} /> : <RefreshIcon size={16} />}
    <span role="status" className={compact ? "srOnly" : undefined}>{label}</span>
  </button>;
}

// The directory stays usable from the server's copy, so a failed refresh
// is a note about its age rather than an error. Without a copy the note says
// what the server needs.
export function DirectoryNote({ market }) {
  if (!market.problem) return null;
  if (market.problem === "limited") return <FormNotice tone="info" role="status">{t("GitHub is limiting requests. Some extensions were not checked for updates.")}</FormNotice>;
  if (market.problem === "github") return <FormNotice tone="info" role="status">{t("GitHub could not be reached. Some extensions were not checked for updates.")}</FormNotice>;
  const old = Date.now() - new Date(market.checkedAt) > OLD;
  return <FormNotice tone="info" role="status">
    {market.unread ? t("The extension directory could not be read. This server has to reach gammapdf.com once to list extensions.")
      : old ? t("The extension directory could not be read. This list is from {date}.", { date: fmtMoment(new Date(market.checkedAt)) })
      : t("The extension directory could not be read. This list may be out of date.")}
  </FormNotice>;
}

// The same dialogs open over Settings and over the marketplace. `show` is
// what follows an install or a removal, `view` opens an extension's page.
export function MarketSheet({ sheet, host, market, edit, show, view = show }) {
  const close = () => edit(null);
  if (sheet?.enable) return <PermissionSheet enable item={sheet.enable} names={unanswered(sheet.enable)} close={close}
    answer={async (grants) => { await sheet.apply(grants); close(); }} />;
  if (!sheet || market.loading) return null;
  if (sheet.publish) return <PublishExtension initial={sheet.publish} close={close} />;
  if ("allow" in sheet) return <InstallAccess on={sheet.allow} host={host} market={market} close={close} />;
  // Once installs are on, the review it was opened for follows.
  if (market.canAllow) return <InstallAccess on next host={host} market={market} close={close} />;
  if (sheet.updates) return <UpdateAll items={sheet.updates} host={host} close={close} edit={edit} />;
  return <GitHubInstall key={sheet.repository + "@" + sheet.commit} initial={sheet} host={host} market={market} close={close} show={show} view={view} />;
}
