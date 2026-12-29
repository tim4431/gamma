// A synced folder's Access tab, its owners' alone: what their requests to
// GitHub go through, the branch it follows, and what stays on GitHub.
import React, { useState } from "react";
import { t } from "../shared/i18n/i18n.js";
import { endpoint, github } from "./api.js";
import { GitHubAccount, useGitHubAccount } from "./GitHubAccount.jsx";
import { BranchPicker } from "./RepositoryPicker.jsx";
import TokenField from "./TokenField.jsx";

const USES = {
  account: () => t("This folder uses your connected GitHub account."),
  folder: () => t("This folder uses its own token, not your connected GitHub account."),
  "": () => t("This folder can pull from a public repository. Connect GitHub to push, or to use a private one."),
};

// A token for one repository, folded away: the account's connection is the
// ordinary way.
export function RepositoryToken({ value, onChange, children }) {
  return (
    <details className="ghFold">
      <summary>{t("Use a token for this repository only")}</summary>
      <TokenField label={t("Access token")} value={value} onChange={onChange}
        hint={t("Select only this repository. Contents is set to read and write already; read is enough to pull. Gamma keeps the token encrypted on this server.")} />
      {children}
    </details>
  );
}

export default function AccessTab({ project, busy, confirm, onAccount, onToken, onBranch, children }) {
  const account = useGitHubAccount();
  const [token, setToken] = useState("");
  const [branch, setBranch] = useState(project.branch);
  // Another account or token may see other branches: they are listed again.
  const [turn, setTurn] = useState(0);
  const listAgain = () => setTurn((n) => n + 1);
  const save = (value) => onToken(value, () => { setToken(""); listAgain(); });
  const next = branch.trim();
  return <>
    <GitHubAccount account={account} confirm={confirm} onChanged={() => { listAgain(); onAccount(); }} />
    <div className="reportModalHint">{USES[project.access]()}</div>
    <div className="ghStack">
      <BranchPicker source={project.folder + project.access + turn} value={branch} onChange={setBranch} disabled={busy}
        read={(signal) => github(endpoint(project.folder) + "/branches", undefined, "GET", signal)} />
      {next && next !== project.branch ? <>
        <div className="reportModalHint">{t("Your files stay as they are. Gamma then compares them with {branch}, and you decide what to pull.", { branch: next })}</div>
        <div className="ghRow ghEnd">
          <button type="button" className="uiBtn primary" disabled={busy} onClick={() => onBranch(next)}>{t("Follow {branch}", { branch: next })}</button>
        </div>
      </> : null}
    </div>
    <RepositoryToken value={token} onChange={setToken}>
      <div className="ghRow ghEnd">
        {project.access === "folder" && <button type="button" className="uiBtn" disabled={busy} onClick={() => save("")}>{t("Remove token")}</button>}
        <button type="button" className="uiBtn primary" disabled={busy || !token.trim()} onClick={() => save(token)}>{t("Save token")}</button>
      </div>
    </RepositoryToken>
    {children}
  </>;
}
