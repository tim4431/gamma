// Choosing a repository from the connected GitHub account, and a branch.
// Both are SearchSelects over what GitHub lists; a branch is typed where
// GitHub does not list them all.
import React, { useEffect, useRef, useState } from "react";
import { SearchSelect } from "../settings/SearchSelect.jsx";
import { FormNotice } from "../settings/SettingsKit";
import { fmtDate, t } from "../shared/i18n/i18n.js";
import { BranchIcon, ExternalLinkIcon, FolderIcon, LockIcon, RefreshIcon } from "../shared/ui/Icons";
import { github } from "./api.js";

const NONE = { data: null, error: "" };

// What `read(signal)` answers, asked again whenever `key` changes or
// `reload` is called; an answer to an earlier key is dropped, so one
// account's repositories never show under another's name.
function useListing(key, read) {
  const [state, setState] = useState({ key: "", ...NONE });
  const [asking, setAsking] = useState(false);
  const [turn, setTurn] = useState(0);
  const latest = useRef(read);
  latest.current = read;
  useEffect(() => {
    if (!key) return undefined;
    const controller = new AbortController();
    const land = (next) => {
      if (controller.signal.aborted) return;
      setAsking(false);
      setState((held) => ({ key, data: held.key === key ? held.data : null, error: "", ...next }));
    };
    setAsking(true);
    latest.current(controller.signal).then((data) => land({ data }), (err) => land({ error: err.message }));
    return () => controller.abort();
  }, [key, turn]); // `turn`: asked again
  return { ...(state.key === key ? state : NONE), asking, reload: () => setTurn((n) => n + 1) };
}

// `account` the connection's status; `onPick(row)` hears the repository
// chosen: {repo, private, archived, branch (its default), pushed_at, push}.
export function RepositoryPicker({ account, value, onPick, disabled }) {
  const { data, error, asking, reload } = useListing(account.login + account.connected_at,
    (signal) => github("/repositories", undefined, "GET", signal));
  // Repositories are chosen on GitHub's page: read them again on the way back.
  const again = useRef(reload);
  again.current = reload;
  const chooses = !!account.choose_url;
  useEffect(() => {
    if (!chooses) return undefined;
    const back = () => { if (document.visibilityState === "visible") again.current(); };
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [chooses]);
  const rows = data?.repositories || [];
  const options = rows.map((row) => ({
    value: row.repo, label: row.repo, icon: row.private ? LockIcon : FolderIcon, title: row.private ? t("Private repository") : t("Public repository"),
    detail: row.archived ? t("Archived") : !row.push ? t("Read only") : row.pushed_at ? fmtDate(row.pushed_at, { dateStyle: "medium" }) : "",
  }));
  return <>
    <div className="ghField"><span>{t("Repository")}</span>
      <div className="ghPick">
        <SearchSelect label={t("Repository")} value={value} options={options} disabled={disabled || !rows.length}
          onChange={(repo) => onPick(rows.find((row) => row.repo === repo))} placeholder={t("Search repositories…")}
          display={value || (rows.length ? t("Choose a repository…") : asking ? t("Loading…") : t("No repositories"))} />
        <button type="button" className="ctlBtn" aria-label={t("Refresh the list")} title={t("Refresh the list")}
          disabled={disabled} aria-busy={asking} onClick={reload}><RefreshIcon size={16} /></button>
      </div>
    </div>
    {error ? <FormNotice>{error}</FormNotice> : null}
    {data && !rows.length ? (
      <div className="ghStack">
        <div className="reportModalHint">{chooses ? t("One step is left: choose at GitHub which repositories Gamma may use, all of them or only some.")
          : t("This token reaches no repositories. Connect again with one that does.")}</div>
        {chooses ? <a className="uiBtn primary cloudOpenPage" href={account.choose_url} target="_blank" rel="noopener noreferrer">
          {t("Choose repositories at GitHub")}<ExternalLinkIcon size={14} /></a> : null}
      </div>
    ) : null}
    {data?.more ? <div className="reportModalHint">{t("Your account has more repositories than are listed here. Enter the URL of any other.")}</div> : null}
  </>;
}

// `source` names what is listed ("" for nothing yet) and `read(signal)`
// lists it; `preset` the branch used when none is entered.
export function BranchPicker({ source, read, value, onChange, preset = "", disabled }) {
  const { data, error } = useListing(source, read);
  if (source && !error && !data?.more) {
    // Closed while they load: a field would be replaced under the person typing.
    const names = [...new Set([preset, value, ...(data?.branches || [])].filter(Boolean))];
    return (
      <div className="ghField"><span>{t("Branch")}</span>
        <SearchSelect label={t("Branch")} value={value || preset} onChange={onChange} disabled={disabled || !data}
          placeholder={t("Search branches…")} display={data ? "" : t("Loading…")}
          options={names.map((name) => ({ value: name, label: name, icon: BranchIcon, detail: name === preset ? t("Default") : "" }))} />
      </div>
    );
  }
  return (
    <label className="ghField">{t("Branch")}
      <input className="aiKeyInput" value={value} onChange={(e) => onChange(e.target.value)} autoCapitalize="off" autoComplete="off"
        spellCheck={false} placeholder={preset || t("Default branch")} disabled={disabled} />
    </label>
  );
}
