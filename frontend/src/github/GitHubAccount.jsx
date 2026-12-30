// The GitHub account a person connected once (backend
// gamma/github_sync/account.py, docs/dev/github_folders.md "The account's
// connection"): its row, in Settings → Workspaces › GitHub, in the Add
// dialog and on a folder's Access tab. Not connected it offers Connect: a
// menu of signing in at GitHub (a code, CodeDialog.jsx) and an access
// token where the server has a GitHub App, else the token's dialog alone.
// Connected it names the account, and its menu chooses the repositories
// Gamma may use at GitHub, connects again or disconnects.
import React, { useState } from "react";
import CodeDialog from "../settings/CodeDialog.jsx";
import { DialogButtons, SubDialog } from "../settings/DialogKit";
import { FormNotice, Row, Section } from "../settings/SettingsKit";
import { useSettingsRead } from "../settings/settingsReads.js";
import { T, fmtDate, t } from "../shared/i18n/i18n.js";
import { composing } from "../shared/lib/hotkeys.js";
import { API } from "../shared/lib/utils.js";
import { BranchIcon, ExternalLinkIcon, KeyIcon, XIcon } from "../shared/ui/Icons";
import { ActionMenu } from "../shared/ui/Menus";
import { github } from "./api.js";
import TokenField from "./TokenField.jsx";
import "./github.css";

const ACCOUNT = "/github/account";
const GRANTS = "https://github.com/settings/apps/authorizations";
const visit = (url) => window.open(url, "_blank", "noopener");

// {data: the account's status (null while loading), error, set}, shared by
// what reads it in one Settings dialog.
export const useGitHubAccount = () => useSettingsRead(ACCOUNT);

export function GitHubAccount({ account: { data: account, error: readError, set, reload }, adding = false, onChanged, setStatus, confirm }) {
  const [dialog, setDialog] = useState(""); // "" | "code" | "token"
  const [error, setError] = useState("");
  if (!account) return readError ? <div className="ghRow">
    <FormNotice>{readError}</FormNotice>
    <button type="button" className="uiBtn sm" onClick={() => reload().catch(() => {})}>{t("Try again")}</button>
  </div> : null;

  function changed(next, words) {
    set(next);
    setDialog("");
    setStatus?.(words);
    onChanged?.(next);
  }
  async function forget() {
    try { changed(await github("/account", undefined, "DELETE"), t("GitHub disconnected.")); }
    catch (err) { setError(err.message); }
  }
  const { login, via } = account;
  function disconnect() {
    setError("");
    confirm({ title: T("Disconnect GitHub"), confirmLabel: t("Disconnect"), onConfirm: forget,
      message: t("Gamma forgets its access to @{login}. Your GitHub folders and their files stay, but they cannot push, or pull from a private repository, until you connect again.", { login }) });
  }
  const open = (name) => { setError(""); setDialog(name); };
  const ways = account.available ? [
    { icon: ExternalLinkIcon, label: T("Sign in at GitHub…"), title: T("Enter a code at github.com and allow Gamma once"), onClick: () => open("code") },
    { icon: KeyIcon, label: T("Use an access token…"), title: T("Paste a token you make at GitHub"), onClick: () => open("token") },
  ] : [{ icon: KeyIcon, label: T("Use another token…"), title: T("Paste a token you make at GitHub"), onClick: () => open("token") }];
  const since = account.connected ? fmtDate(account.connected_at, { dateStyle: "medium" }) : "";
  const hint = !account.available ? t("GitHub sign-in isn’t set up on this server.")
    : adding ? t("Sign in at GitHub or use an access token.") : t("Not connected");
  return <>
    <Row icon={BranchIcon} data-setting={t("GitHub account")}
      label={adding && !account.connected ? t("Private repositories and push") : t("GitHub account")}
      hint={account.connected ? "@" + login : hint}
      title={!account.connected ? t("Connect once, then choose from your repositories. It works for every GitHub folder you own.")
        : via === "app" ? t("Connected {date} by signing in at GitHub.", { date: since }) : t("Connected {date} with an access token.", { date: since })}>
      <span className="setRowControls">
        {account.connected ? <>
          <span className="uiTag ok">{t("connected")}</span>
          <ActionMenu label={T("Manage")} items={[
            account.choose_url && { icon: ExternalLinkIcon, label: T("Choose repositories at GitHub"), title: T("All of them, or only some"),
              onClick: () => visit(account.choose_url) },
            { heading: T("Connect again") }, ...ways,
            { heading: T("Access") },
            via === "app" && { icon: ExternalLinkIcon, label: T("See Gamma's access at GitHub"), title: T("Where you can also remove it"), onClick: () => visit(GRANTS) },
            { icon: XIcon, label: T("Disconnect"), title: T("Gamma forgets its access"), danger: true, onClick: disconnect },
          ].filter(Boolean)} />
        </> : account.available ? <ActionMenu label={T("Connect")} items={ways} />
          : <button type="button" className="uiBtn sm" onClick={() => open("token")}>{t("Use an access token…")}</button>}
      </span>
    </Row>
    {error ? <FormNotice>{error}</FormNotice> : null}
    {dialog === "code" ? (
      <CodeDialog title={t("Connect GitHub")} company="GitHub" endpoint={API + ACCOUNT} status={account} onStatus={set}
        lead={t("Sign in to GitHub and allow Gamma once. It can then read and change files in the repositories you choose there, and nothing else.")}
        onClose={() => setDialog("")} onConnected={(next) => changed(next, t("GitHub connected."))} />
    ) : null}
    {dialog === "token" ? <TokenDialog onClose={() => setDialog("")} onConnected={(next) => changed(next, t("GitHub connected."))} /> : null}
  </>;
}

function TokenDialog({ onClose, onConnected }) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save() {
    if (busy || !token.trim()) return;
    setBusy(true);
    setError("");
    try { onConnected(await github("/account", { token: token.trim() }, "PUT")); }
    catch (err) { setError(err.message); setBusy(false); }
  }
  return (
    <SubDialog title={t("Connect GitHub with a token")} onClose={onClose} draft={token}>
      <TokenField label={t("Access token")} value={token} onChange={setToken}
        hint={t("Choose the repositories Gamma may use. Contents is set to read and write already. Gamma keeps the token encrypted on this server.")}
        onKeyDown={(e) => { if (e.key === "Enter" && !composing(e)) { e.preventDefault(); save(); } }} />
      {error ? <FormNotice>{error}</FormNotice> : null}
      <DialogButtons>
        <button type="button" className="uiBtn" onClick={onClose}>{t("Cancel")}</button>
        <button type="button" className="uiBtn primary" disabled={busy || !token.trim()} onClick={save}>{busy ? t("Connecting…") : t("Connect")}</button>
      </DialogButtons>
    </SubDialog>
  );
}

// Settings → Workspaces › GitHub.
export function GitHubSection({ setStatus, confirm }) {
  const account = useGitHubAccount();
  return (
    <Section title={t("GitHub")}>
      <GitHubAccount account={account} setStatus={setStatus} confirm={confirm} />
    </Section>
  );
}
