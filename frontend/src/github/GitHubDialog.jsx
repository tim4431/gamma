import React, { useEffect, useRef, useState } from "react";
import { SubDialog } from "../settings/DialogKit";
import { FormNotice, PasswordInput, Segmented } from "../settings/SettingsKit";
import { fmtBytes } from "../shared/lib/format.js";
import { API, downloadFetched, getCurrentWorkspace } from "../shared/lib/utils.js";
import { t, tn } from "../shared/i18n/i18n.js";
import { BranchIcon, DownloadIcon, ExternalLinkIcon, RefreshIcon } from "../shared/ui/Icons";
import { endpoint, github, saveProject } from "./api.js";
import Changes from "./Changes.jsx";
import ProjectFiles from "./ProjectFiles.jsx";
import "./github.css";

function Access({ token, setToken, connected = false }) {
  return (
    <div className="ghStack">
      <label className="ghField">
        {connected ? t("Replace access token") : t("GitHub token (optional for public repositories)")}
        <PasswordInput value={token} onChange={(e) => setToken(e.target.value)} autoComplete="new-password"
          autoCapitalize="off" spellCheck={false} placeholder="github_pat_…" />
      </label>
      {!window.isSecureContext && <FormNotice tone="warn">
        {t("Use HTTPS before entering a token. This connection may expose it to others on the network.")}
      </FormNotice>}
      <div className="reportModalHint">
        <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer">
          {t("Create a fine-grained token")} <ExternalLinkIcon size={14} />
        </a>{" "}
        {t("Select only this repository. Give Contents read access to pull, or read and write to push. Gamma stores the token encrypted on this server.")}
      </div>
    </div>
  );
}

function Skipped({ paths }) {
  if (!paths?.length) return null;
  return (
    <details className="ghSkipped">
      <summary>{tn("{n} excluded file", "{n} excluded files", paths.length)}</summary>
      <p className="reportModalHint">{t("Secret filenames, workflows, executable files, symlinks and submodules stay on GitHub.")}</p>
      <div className="ghPathList">{paths.map((path) => <div key={path}>{path}</div>)}</div>
    </details>
  );
}

function Identity({ project, children }) {
  return (
    <div className="ghIdentity">
      <a href={`https://github.com/${project.repo}/commit/${project.head}`} target="_blank" rel="noreferrer">
        {project.repo}<ExternalLinkIcon size={14} />
      </a>
      <span><BranchIcon size={14} />{project.branch}</span>
      <code title={project.head}>{project.head.slice(0, 7)}</code>
      {children}
    </div>
  );
}

function Connect({ repo = "", busy, run, error, onClose, onChanged }) {
  const [source, setSource] = useState({ repo, directory: "", branch: "", token: "" });
  const [preview, setPreview] = useState(null);
  const field = (key) => ({ value: source[key], onChange: (e) => setSource({ ...source, [key]: e.target.value }),
    autoCapitalize: "off", autoComplete: "off", spellCheck: false, className: "aiKeyInput" });
  function submit(e) {
    e.preventDefault();
    if (busy) return;
    if (!preview) {
      run(t("Checking repository…"), async (signal) => {
        const answer = await github("/preview", { ...source, directory: source.directory.trim(), branch: source.branch.trim() }, "POST", signal);
        if (!signal.aborted) setPreview(answer);
      }, { read: true });
      return;
    }
    run(t("Adding files…"), async () => {
      const result = await github("/folders", { repo: source.repo, directory: source.directory.trim(), token: source.token,
        branch: preview.branch, repo_id: preview.repo_id, head: preview.head });
      await onChanged(result, true);
      onClose();
    });
  }
  return (
    <form className="ghStack" onSubmit={submit}>
      <fieldset className="ghStack" disabled={!!busy}>
      {preview ? <>
        <Identity project={preview} />
        <div className="ghSummary">
          <strong>{tn("{n} file", "{n} files", preview.files.length)} · {fmtBytes(preview.size)}</strong>
          <span>{source.directory || "/"}</span>
        </div>
        <div className="ghPathList">{preview.files.map((path) => <div key={path}>{path}</div>)}</div>
        <Skipped paths={preview.skipped} />
        <FormNotice tone="warn">{t("Everyone with access to this workspace can see the imported files, including files from a private repository. Editors can change them. Only workspace owners can push, each with their own token.")}</FormNotice>
      </> : <>
        <div className="reportModalHint">{t("Edit files in a synced folder. Gamma saves your work here. You decide when to pull or publish changes.")}</div>
        <label className="ghField">{t("Repository")}
          <input {...field("repo")} autoFocus required placeholder="https://github.com/owner/repository" />
        </label>
        <div className="ghPair">
          <label className="ghField">{t("Branch")}<input {...field("branch")} placeholder={t("Default branch")} /></label>
          <label className="ghField">{t("Directory")}<input {...field("directory")} placeholder={t("Entire repository")} /></label>
        </div>
        <Access token={source.token} setToken={(token) => setSource({ ...source, token })} />
      </>}
      </fieldset>
      {error}
      <div className="reportModalBtns">
        <button type="button" className="uiBtn" disabled={!!busy && !!preview} onClick={() => preview ? setPreview(null) : onClose()}>
          {preview ? t("Back") : t("Cancel")}
        </button>
        <button type="submit" className="uiBtn primary" disabled={!!busy || !source.repo.trim()}>
          {busy || (preview ? t("Add synced folder") : t("Preview files"))}
        </button>
      </div>
    </form>
  );
}

export default function GitHubDialog({ folder, ws, repo, initialTab = "sync", onClose, onChanged, onOpen }) {
  const [project, setProject] = useState(null);
  const [tab, setTab] = useState(initialTab);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const live = useRef(true);
  const path = endpoint(folder);
  const current = () => live.current && getCurrentWorkspace() === ws;
  const changed = (next, added) => current() && onChanged(next, added);
  const open = (page) => { if (current()) { onClose(); onOpen(page); } };
  // Closing a preview or branch check is safe. Writes keep their dialog
  // until the server returns so the user sees what was committed.
  const reading = useRef(null);
  async function run(label, action, { read = false } = {}) {
    const controller = read ? new AbortController() : null;
    reading.current = controller;
    setError("");
    setNotice("");
    setBusy(label);
    try { await action(controller?.signal); }
    catch (err) {
      if (!controller?.signal.aborted) setError(err.message || t("Could not sync with GitHub."));
    } finally {
      if (!controller?.signal.aborted) {
        setBusy("");
        reading.current = null;
      }
    }
  }
  async function check(info, signal) {
    await saveProject(ws, info.files);
    if (signal.aborted || !current()) return;
    const result = await github(path + "/check", {}, "POST", signal);
    if (!signal.aborted && current()) {
      setProject(result);
      window.dispatchEvent(new CustomEvent("gamma-github-changed", { detail: result }));
    }
  }
  function refresh() {
    run(t("Checking for changes…"), (signal) => check(project, signal), { read: true });
  }
  useEffect(() => {
    live.current = true;
    if (folder) run(t("Checking for changes…"), async (signal) => {
      const local = await github(path, undefined, "GET", signal);
      if (signal.aborted || !current()) return;
      if (local.owner && initialTab === "sync") {
        setProject(local);
        await check(local, signal);
        return;
      }
      // Manage files can open while the active page is still saving.
      // Show the revision after that save before accepting any file action.
      if (!local.owner) setTab("files");
      await saveProject(ws, local.files);
      if (signal.aborted || !current()) return;
      const latest = await github(path + "?since=" + local.revision, undefined, "GET", signal);
      if (!signal.aborted && current()) setProject(latest.unchanged ? local : latest);
    }, { read: true });
    return () => { live.current = false; reading.current?.abort(); };
  }, [folder, path, ws, initialTab]);

  function download() {
    run(t("Preparing ZIP…"), async (signal) => {
      await saveProject(ws, project.files);
      if (!signal.aborted && current()) {
        await downloadFetched(API + "/github" + path + "/archive", { method: "POST", signal }, "project.zip");
      }
    }, { read: true });
  }
  function update(action, body, success, then) {
    run(action === "push" ? t("Pushing…") : action === "pull" ? t("Pulling…") : t("Saving…"), async () => {
      if (action !== "token") await saveProject(ws, project.files);
      if (!current()) return;
      const result = await github(path + "/" + action, { revision: project.revision, ...body },
        action === "token" ? "PUT" : "POST");
      if (!current()) return;
      const updated = action === "push" || action === "pull" ? { ...result, remote: result.head } : result;
      setProject(updated);
      window.dispatchEvent(new CustomEvent("gamma-github-changed", { detail: updated }));
      if (action !== "token") await changed(result, false);
      if (!current()) return;
      setNotice(success);
      if (then) then(result);
    });
  }
  const failure = error && <FormNotice>{error}</FormNotice>;
  const tabs = [["sync", t("Changes")], ["files", t("Files")], ["access", t("Access")]];
  const close = () => { if (!busy || reading.current) onClose(); };
  return (
    <SubDialog title={folder ? t("GitHub sync") : t("Add GitHub repository")} onClose={close}
      className={`ghDialog${folder ? " ghWide" : ""}`}>
      {!folder ? <Connect repo={repo} run={run} busy={busy} error={failure} onClose={onClose} onChanged={changed} /> :
        <div className="ghStack">
          {project && <>
            <Identity project={project}>
              <button type="button" className="uiBtn sm" disabled={!!busy} onClick={download}>
                <DownloadIcon size={14} />{t("Download ZIP")}
              </button>
            </Identity>
            {project.owner ? <div className="ghRow">
              <Segmented value={tab} options={tabs} disabled={!!busy} onChange={(next) => {
                setTab(next); setNotice(""); setError("");
                if (next === "sync") refresh();
              }} />
              <button type="button" className="ctlBtn" aria-label={t("Check for changes")} title={t("Check for changes")}
                disabled={!!busy} onClick={refresh}><RefreshIcon size={16} /></button>
            </div> : <div className="reportModalHint">{t("You can edit these files. The workspace owner manages GitHub sync.")}</div>}
          </>}
          {busy && <div role="status" className="reportModalHint">{busy}</div>}
          {failure}
          {notice && <div role="status" className="ghNotice">{notice}</div>}
          {project && tab === "sync" && project.owner &&
            <Changes key={project.revision + project.remote} project={project} busy={!!busy} update={update}
              onAccess={() => setTab("access")} onOpen={open} />}
          {project && tab === "files" &&
            <ProjectFiles key={project.revision} project={project} busy={!!busy} update={update} onOpen={open} />}
          {project && tab === "access" && project.owner && <>
            <Access token={token} setToken={setToken} connected={project.connected} />
            <div className="ghRow">
              {project.connected && <button className="uiBtn" disabled={!!busy}
                onClick={() => update("token", { token: "" }, t("Token removed."), () => setToken(""))}>{t("Remove token")}</button>}
              <button className="uiBtn primary" disabled={!!busy || !token.trim()}
                onClick={() => update("token", { token }, t("Token saved."), () => setToken(""))}>{t("Save token")}</button>
            </div>
            <Skipped paths={project.skipped} />
          </>}
          {!project && !busy && <button className="uiBtn" onClick={onClose}>{t("Close")}</button>}
        </div>}
    </SubDialog>
  );
}
