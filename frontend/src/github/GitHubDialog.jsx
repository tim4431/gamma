import React, { useEffect, useRef, useState } from "react";
import FolderBrowser from "../explorer/FolderBrowser.jsx";
import { SubDialog } from "../settings/DialogKit";
import { FormNotice, Segmented } from "../settings/SettingsKit";
import { fmtBytes } from "../shared/lib/format.js";
import { API, downloadFetched, getCurrentWorkspace } from "../shared/lib/utils.js";
import { t, tn } from "../shared/i18n/i18n.js";
import { BranchIcon, DownloadIcon, ExternalLinkIcon, RefreshIcon } from "../shared/ui/Icons";
import AccessTab, { RepositoryToken } from "./AccessTab.jsx";
import { endpoint, github, reviewed, saveProject } from "./api.js";
import Changes from "./Changes.jsx";
import { GitHubAccount, useGitHubAccount } from "./GitHubAccount.jsx";
import ProjectFiles from "./ProjectFiles.jsx";
import { BranchPicker, RepositoryPicker } from "./RepositoryPicker.jsx";
import "./github.css";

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

// Enter previews the current source. Only the second step adds its files.
function Connect({ repo = "", busy, run, error, clearError, confirm, onClose, onChanged }) {
  const account = useGitHubAccount();
  const hintId = React.useId();
  const [byUrl, setByUrl] = useState(!!repo);
  const [source, setSource] = useState({ repo, directory: "", branch: "", token: "" });
  const [preset, setPreset] = useState(""); // the chosen repository's default branch
  const [preview, setPreview] = useState(null);
  const picking = !!account.data?.connected && !byUrl;
  function change(fields) {
    clearError();
    // A retry of the account lookup can reveal a connected account after
    // the user has already typed a URL. Keep that input visible.
    if (!picking && fields.repo?.trim()) setByUrl(true);
    setSource({ ...source, ...fields });
  }
  const set = (key) => (value) => change({ [key]: value });
  const field = (key) => ({ value: source[key], onChange: (e) => set(key)(e.target.value),
    autoCapitalize: "off", autoComplete: "off", spellCheck: false, className: "aiKeyInput" });
  function from(url) {
    setByUrl(url);
    setPreset("");
    change({ repo: "", branch: "", token: "" });
  }
  // Another account lists other repositories: a choice from the old one's
  // list ends, with its branch and token. An address that was typed stays,
  // in the field that shows it.
  function accountChanged() {
    if (picking || !source.repo.trim()) from(byUrl);
    else {
      clearError();
      setByUrl(true);
    }
  }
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
      const result = await github("/folders", { repo: preview.repo, directory: source.directory.trim(), token: source.token,
        branch: preview.branch, repo_id: preview.repo_id, head: preview.head });
      await onChanged(result, true);
      onClose();
    });
  }
  const ready = !!account.data || !!account.error;
  function back() {
    if (!preview) return onClose();
    clearError();
    setPreview(null);
  }
  return (
    <form className="ghStack ghConnect" onSubmit={submit}>
      {preview ? <>
        <Identity project={preview} />
        <div className="ghSummary">
          <strong>{tn("{n} file", "{n} files", preview.files.length)} · {fmtBytes(preview.size)}</strong>
          <span>{source.directory.trim() || t("Entire repository")}</span>
        </div>
        <FolderBrowser paths={preview.files} label={t("Folders and files")} />
        <Skipped paths={preview.skipped} />
        <FormNotice tone="warn">{t("Everyone with access to this workspace can see the imported files, including files from a private repository. Editors can change them. Only workspace owners can push, each through their own GitHub connection.")}</FormNotice>
      </> : !ready ? <div role="status" className="reportModalHint">{t("Loading…")}</div> : <fieldset className="ghStack" disabled={!!busy}>
        {picking ? (
          <RepositoryPicker account={account.data} value={source.repo} disabled={!!busy}
            onPick={(row) => { setPreset(row.branch); change({ repo: row.repo, branch: "" }); }} />
        ) : (
          <div className="ghField">
            <label className="ghField">{t("Repository")}
              <input {...field("repo")} autoFocus required placeholder="https://github.com/owner/repository"
                aria-describedby={account.data?.connected ? undefined : hintId} />
            </label>
            {!account.data?.connected && <span id={hintId} className="reportModalHint">
              {t("You can add and pull from public repositories without signing in to GitHub.")}
            </span>}
          </div>
        )}
        {account.data?.connected && <div>
          <button type="button" className="uiBtn sm" onClick={() => from(!byUrl)}>
            {byUrl ? t("Choose from your repositories") : t("Enter a URL instead")}
          </button>
        </div>}
        <div className="ghPair">
          <BranchPicker source={picking ? source.repo : ""} preset={preset} value={source.branch} onChange={set("branch")} disabled={!!busy}
            read={(signal) => github("/branches", { repo: source.repo }, "POST", signal)} />
          <div className="ghField">
            <label className="ghField">{t("Repository subfolder")}
              <input {...field("directory")} placeholder={t("Entire repository")} aria-describedby={hintId + "-folder"} />
            </label>
            <span id={hintId + "-folder"} className="reportModalHint">{t("Relative to the root, e.g. {path}", { path: <code>docs/guide</code> })}</span>
          </div>
        </div>
        <div className="ghStack ghAccess">
          <GitHubAccount account={account} adding confirm={confirm} onChanged={accountChanged} />
          {!picking && <RepositoryToken value={source.token} onChange={set("token")} />}
        </div>
      </fieldset>}
      <div className="ghFooter">
        {error}
        <div className="reportModalBtns">
          <button type="button" className="uiBtn" disabled={!!busy && !!preview} onClick={back}>
            {preview ? t("Back") : t("Cancel")}
          </button>
          <button type="submit" className="uiBtn primary" disabled={!ready || !!busy || !source.repo.trim()}>
            {busy || (preview ? t("Add synced folder") : t("Preview files"))}
          </button>
        </div>
      </div>
    </form>
  );
}

export default function GitHubDialog({ folder, ws, repo, initialTab = "sync", confirm, onClose, onChanged, onOpen }) {
  const [project, setProject] = useState(null);
  const [tab, setTab] = useState(initialTab);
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
    if (signal?.aborted || !current()) return;
    const result = await github(path + "/check", {}, "POST", signal);
    if (!signal?.aborted && current()) show(result);
  }
  function show(next) {
    setProject(next);
    window.dispatchEvent(new CustomEvent("gamma-github-changed", { detail: next }));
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
      await saveProject(ws, project.files);
      if (!current()) return;
      const result = await github(path + "/" + action, body);
      if (!current()) return;
      show(action === "files" ? result : { ...result, remote: result.head });
      await changed(result, false);
      if (!current()) return;
      setNotice(success);
      if (then) then(result);
    });
  }
  function saveToken(token, then) {
    run(t("Saving…"), async () => {
      const { access } = await github(path + "/token", { token }, "PUT");
      if (!current()) return;
      setProject((held) => ({ ...held, access }));
      setNotice(token ? t("Token saved.") : t("Token removed."));
      then();
    });
  }
  // The account was connected or forgotten here: what this folder uses now.
  const readAccess = () => github(path).then(({ access }) => { if (current()) setProject((held) => ({ ...held, access })); }, () => {});
  function follow(branch) {
    run(t("Checking {branch}…", { branch }), async () => {
      const next = await github(path + "/branch", { ...reviewed(project, []), branch }, "PUT");
      if (!current()) return;
      show(next);
      setTab("sync");
      await check(next);
    });
  }
  const failure = error && <FormNotice>{error}</FormNotice>;
  const tabs = [["sync", t("Changes")], ["files", t("Files")], ["access", t("Access")]];
  const close = () => { if (!busy || reading.current) onClose(); };
  return (
    <SubDialog title={folder ? t("GitHub sync") : t("Add GitHub repository")} onClose={close}
      className={`ghDialog${folder ? " ghWide" : ""}`}>
      {!folder ? <Connect repo={repo} run={run} busy={busy} error={failure} clearError={() => setError("")} confirm={confirm} onClose={onClose} onChanged={changed} /> :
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
            <Changes project={project} busy={!!busy} update={update}
              onAccess={() => setTab("access")} onOpen={open} />}
          {project && tab === "files" &&
            <ProjectFiles key={project.revision} project={project} busy={!!busy} update={update} onOpen={open} />}
          {project && tab === "access" && project.owner && (
            <AccessTab key={project.branch} project={project} busy={!!busy} confirm={confirm}
              onAccount={readAccess} onToken={saveToken} onBranch={follow}>
              <Skipped paths={project.skipped} />
            </AccessTab>
          )}
          {!project && !busy && <button className="uiBtn" onClick={onClose}>{t("Close")}</button>}
        </div>}
    </SubDialog>
  );
}
