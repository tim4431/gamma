import React, { useEffect, useState } from "react";
import { DialogButtons, Field, SubDialog } from "../settings/DialogKit";
import { FormNotice } from "../settings/SettingsKit";
import { t } from "../shared/i18n/i18n.js";
import { apiJson, jsonInit } from "../shared/lib/utils";
import { touchTyping } from "../shared/lib/pointer.js";
import { MorphText } from "../shared/ui/MotionWidgets";
import { base } from "./client";
import { channelOf, compareUrl, githubInput, olderVersion } from "./market";
import { Additions, Link, Tile, installHint } from "./MarketDetails";

function Review({ preview, installed, listing }) {
  const { item, source, previous, state, hostApiVersion } = preview;
  const repo = "https://github.com/" + source.repository;
  const updating = state === "update";
  const channel = channelOf(item, source, listing);
  const older = updating && !!installed?.version && olderVersion(item.version, installed.version);
  const trust = channel === "official" ? t("Listed in the official directory at this commit. Updates are listed automatically after checks.")
    : channel === "community" ? t("Listed in the community directory at this commit. Only install code you trust.") : t("Only install code you trust.");
  return <>
    <header className="marketHero">
      <Tile item={item} />
      <div><strong>{item.name}</strong>
        <div className="marketMeta">{updating && installed?.version ? installed.version + " → " : ""}{item.version}</div>
      </div>
    </header>
    {item.description && <p className="marketDescription">{item.description}</p>}
    <div className="marketReviewSource">
      <Link href={repo + "/tree/" + source.commit}>{source.repository} · {source.commit.slice(0, 8)}</Link>
      {updating && <Link href={compareUrl(source.repository, previous.commit, source.commit)}>{t("Compare changes")}</Link>}
    </div>
    {state === "incompatible" ? <FormNotice>{t("Requires extension API {required}. This server provides {available}.",
      { required: item.apiVersion, available: hostApiVersion })}</FormNotice> : <>
      <p className="marketCompatible">{t("Compatible with this server · API {version}", { version: item.apiVersion })}</p>
      <Additions item={item} before={updating ? installed : null} />
    </>}
    {state === "taken" && <FormNotice>{t("This extension ID is already in use on this server. Open the installed copy to see its source.")}</FormNotice>}
    {state === "installed" && <p className="reportModalHint">{t("This commit is already installed.")}</p>}
    {state === "withdrawn" && <FormNotice>{t("Withdrawn from the extension directory: {reason}", { reason: preview.reason })}</FormNotice>}
    {older && <FormNotice tone="warn">{t("This is an older version. It may not read data the installed version saved.")}</FormNotice>}
    {preview.token && <div className="marketTrust" role="status" data-channel={channel}>
      <strong>{trust}</strong>
      <p>{item.actions.length ? t("Its Python code runs on this server and can access all server data.")
        : t("Its code runs with the full Gamma access of everyone who enables it. For an admin, that includes managing this server.")}</p>
      <p>{updating ? t("Open extension views will reload. Updating may change saved data for everyone.")
        : t("Everyone on this server can enable it after installation.")}</p>
    </div>}
  </>;
}

export default function GitHubInstall({ initial, host, market, close, show, view }) {
  const [repository, setRepository] = useState(initial.repository || "");
  const [ref, setRef] = useState(initial.ref || "");
  // The exact commit an update or a listing named, until the fields change.
  const [commit, setCommit] = useState(initial.commit || "");
  const [checking, setChecking] = useState(!!initial.check);
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const remove = initial.remove;
  const { access, installs, all } = market;
  const updating = preview?.state === "update";
  const allowed = access === "manage";
  const canView = preview?.state === "installed" || preview?.state === "taken";
  const installed = host.items.find((item) => item.id === preview?.item.id);
  const listing = all.find((item) => item.id === preview?.item.id)?.listing;
  // Refused: installs were turned off since this page read the catalog.
  const { reread } = market;
  const fail = (err) => { setError(err.message); if (err.status === 403) reread(); };

  useEffect(() => {
    if (!checking || !allowed) return undefined;
    const controller = new AbortController();
    const init = jsonInit("POST", { repository, ref, commit, expectedId: initial.expectedId });
    apiJson(base + "/market/preview", { ...init, signal: controller.signal }).then((result) => {
      if (!controller.signal.aborted) setPreview(result);
    }).catch((err) => {
      if (!controller.signal.aborted) fail(err);
    }).finally(() => {
      if (!controller.signal.aborted) setChecking(false);
    });
    return () => controller.abort();
  }, [checking, allowed, initial.expectedId, repository, ref, commit]);

  async function apply() {
    setBusy(true);
    setError("");
    try {
      if (remove) {
        await host.manage("remove", { id: remove.id, commit: remove.source.commit });
        show("");
      } else {
        await host.manage("install", { token: preview.token });
        await market.reread();
        show(preview.item.id);
      }
    } catch (err) {
      fail(err);
      setPreview(null);
    } finally { setBusy(false); }
  }

  const title = remove ? t("Uninstall {name}?", { name: remove.name }) : preview ?
    t("Review extension") : t("Add from GitHub");
  return <SubDialog title={title} className="marketInstall" onClose={() => { if (!busy) close(); }}>
    {remove ? <>
      <p className="marketDescription">{t("This removes the extension for everyone on this server and stops its scheduled tasks. Saved settings and data stay on this server.")}</p>
      {error && <FormNotice>{error}</FormNotice>}
      <DialogButtons>
        <button type="button" className="uiBtn" disabled={busy} onClick={close}>{t("Cancel")}</button>
        <button className="uiBtn primary danger" disabled={busy} onClick={apply}>{t("Uninstall")}</button>
      </DialogButtons>
    </> : preview ? <>
      <Review preview={preview} installed={installed} listing={listing} />
      <DialogButtons>
        <button type="button" className="uiBtn" disabled={busy} onClick={() => setPreview(null)}>{t("Back")}</button>
        {canView && <button className="uiBtn primary" onClick={() => view(preview.item.id)}>{t("View installed extension")}</button>}
        {preview.token && <button className="uiBtn primary" disabled={busy} onClick={apply}>
          <MorphText>{busy ? t("Applying…") : preview.state === "repair" ? t("Reinstall on server") : updating ? t("Update on server") : t("Install on server")}</MorphText>
        </button>}
      </DialogButtons>
    </> : <form className="settingsForm" onSubmit={(event) => {
      event.preventDefault();
      if (allowed && repository.trim() && !checking) { setError(""); setChecking(true); }
    }}>
      <Field label={t("Repository")} hint={t("Use a public GitHub repository with gamma.json at the top level.")}>
        <input className="aiKeyInput" value={repository} autoFocus={!touchTyping()} spellCheck={false} autoCapitalize="off"
          placeholder={t("owner/repo or GitHub URL")} disabled={checking} maxLength={500} onChange={(event) => {
            const value = event.target.value;
            setCommit("");
            const parsed = githubInput(value);
            if (parsed?.ref) { setRepository(parsed.repository); setRef(parsed.ref); }
            else setRepository(value);
          }} />
      </Field>
      <Field label={t("Branch, tag or commit (optional)")}>
        <input className="aiKeyInput" placeholder={t("Default branch")} autoCapitalize="off" spellCheck={false}
          value={ref} disabled={checking} maxLength={255} onChange={(event) => { setCommit(""); setRef(event.target.value); }} />
      </Field>
      {!allowed && <p className="reportModalHint">{installHint(access, installs)}</p>}
      {error && <FormNotice>{error}</FormNotice>}
      <DialogButtons>
        <button className="uiBtn" type="button" onClick={close}>{t("Cancel")}</button>
        <button className="uiBtn primary" type="submit" disabled={!allowed || !repository.trim() || checking}>
          <MorphText>{checking ? t("Checking…") : t("Check extension")}</MorphText>
        </button>
      </DialogButtons>
    </form>}
  </SubDialog>;
}
