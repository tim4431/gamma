import React, { useEffect, useState } from "react";
import { FormNotice } from "../settings/SettingsKit";
import { t, tn } from "../shared/i18n/i18n.js";
import { fmtBytes } from "../shared/lib/format.js";
import { ArrowDownIcon, ArrowUpIcon, CheckIcon, ChevronRightIcon } from "../shared/ui/Icons";
import { endpoint, github, reviewed } from "./api.js";
import { choiceOf as choiceIn, choose as chooseIn, fileHash } from "./choices.js";
import { diffLines } from "./diff.js";

const kinds = {
  added: t("Added"), deleted: t("Deleted"), modified: t("Modified"), merged: t("Merged"), conflict: t("Conflict"),
};

function Choice({ value, pick, deleted, busy, part }) {
  const label = part ? t("Conflict {n}", { n: part }) : t("Whole file");
  return <div className="ghChoices" role="group" aria-label={label}>
    {(part || Array.isArray(value)) && <span className="reportModalHint">{part ? label :
      t("{done} of {total} resolved", { done: value.filter(Boolean).length, total: value.length })}</span>}
    {["local", "remote"].map((side) => (
      <button className="uiBtn sm" key={side} aria-pressed={value === side}
        disabled={busy} onClick={() => pick(side)}>
        {side === deleted ? t("Delete file") : side === "local" ? t("Keep Gamma") : t("Take GitHub")}
      </button>
    ))}
  </div>;
}

function Diff({ project, path, remote, choice, pick, busy }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [limit, setLimit] = useState(500);
  const hash = fileHash(project, path);
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    setData(null);
    github(endpoint(project.folder) + "/diff", { ...reviewed(project, [path]), path, remote }, "POST", controller.signal).then(
      (answer) => {
        if (controller.signal.aborted) return;
        const rows = answer.diff ? diffLines(answer.diff) : [];
        const parts = answer.separate ? rows.filter((row) => row.part != null).length : 0;
        setData({ ...answer, rows, parts });
      },
      (err) => { if (!controller.signal.aborted) setError(err.message); });
    return () => controller.abort();
  }, [project.folder, project.base, hash, path, remote]); // a save to another file leaves this comparison as it is
  if (error) return <FormNotice>{error}</FormNotice>;
  if (!data) return <div className="reportModalHint">{t("Loading…")}</div>;
  if (!data.diff) {
    return <div className="reportModalHint">{data.binary ? t("Binary or large file") : t("No text changes")} · {fmtBytes(data.before)} → {fmtBytes(data.after)}</div>;
  }
  const separate = pick && data.parts > 1;
  const values = Array.isArray(choice) ? choice : Array(data.parts).fill(choice);
  return <div className="ghDiff" tabIndex={0}>{data.rows.slice(0, limit).map(({ sign, text, words, part }, index) => (
    <React.Fragment key={index}>
      {separate && part != null && <Choice part={part + 1} value={values[part]} busy={busy}
        pick={(side) => { const next = [...values]; next[part] = side; pick(next); }} />}
      <span data-sign={sign}>{sign}{words ? words.map((word, i) =>
        word.tag === "same" ? word.text : <mark key={i}>{word.text}</mark>) : text}</span>
    </React.Fragment>
  ))}{data.rows.length > limit &&
    <button type="button" className="uiBtn sm" onClick={() => setLimit(limit + 500)}>{t("Show more")}</button>}</div>;
}

function Change({ row, project, incoming, onOpen, busy, choice, pick, children }) {
  const [shown, setShown] = useState(false);
  const file = project.files.find((f) => f.path === row.path);
  return (
    <div className="ghChange">
      <div className="ghRow">
        {!incoming && children}
        <button className="ghPath" type="button" onClick={() => setShown(!shown)} aria-expanded={shown}>
          <ChevronRightIcon size={14} /><span>{row.path}</span>
        </button>
        <span className="ghKind" data-kind={row.kind}>{kinds[row.kind]}</span>
        {file?.review && <button className="uiBtn sm" disabled={busy} onClick={() => onOpen(file.page)}>{t("Review")}</button>}
      </div>
      {shown && <>
        {row.conflict && <div className="reportModalHint">{t("Removed lines show the Gamma choice. Added lines show the GitHub choice.")}</div>}
        <Diff project={project} path={row.path} remote={incoming ? project.remote : ""}
          choice={choice} pick={row.conflict ? pick : null} busy={busy} />
      </>}
      {row.conflict && <Choice value={choice} pick={pick} busy={busy} deleted={row.deleted} />}
    </div>
  );
}

export default function Changes({ project, busy, update, onAccess, onOpen }) {
  const { local, incoming = [], branch, access } = project;
  const openReview = (path) => project.files.some((f) => f.path === path && f.review);
  const publishable = () => new Set(local.map((row) => row.path).filter((path) => !openReview(path)));
  const [message, setMessage] = useState("");
  const [chosen, setChosen] = useState(new Map());
  const choiceOf = (path) => choiceIn(chosen, project, path);
  const choose = (path, side) => setChosen(chooseIn(chosen, project, path, side));
  const [selected, setSelected] = useState(publishable);
  // Choices belong to the two commits they were made between. The message
  // stays, with its cursor: it may be typed before the first check answers.
  const commits = project.base + project.remote;
  const [between, setBetween] = useState(commits);
  if (between !== commits) {
    setBetween(commits);
    setChosen(new Map());
    setSelected(publishable());
  }
  const behind = project.remote && project.remote !== project.head;
  const conflicts = incoming.filter((row) => row.conflict);
  const resolved = ({ path }) => {
    const choice = choiceOf(path);
    return Array.isArray(choice) ? choice.every(Boolean) : !!choice;
  };
  const ready = !busy && conflicts.every(resolved);
  const pull = { ...reviewed(project, incoming.map((row) => row.path)), remote: project.remote,
    choices: Object.fromEntries(conflicts.map(({ path }) => [path, choiceOf(path)]).filter(([, side]) => side)) };
  const publish = local.map((row) => row.path).filter((path) => selected.has(path) && !openReview(path));
  return (
    <>
      {behind ? <>
        <div className="ghRow ghDirection"><ArrowDownIcon size={16} /><strong>{t("From GitHub")}</strong>
          <code>{project.head.slice(0, 7)} → {project.remote.slice(0, 7)}</code>
        </div>
        <div className="reportModalHint">{incoming.length ? t("Pull to apply these changes. Independent edits are merged in both choices.") :
          t("The branch advanced without changing these files. Pull to update the saved commit.")}</div>
        {incoming.length > 0 && <div className="ghList">{incoming.map((row) => (
          <Change key={row.path} row={row} project={project} incoming onOpen={onOpen} busy={busy}
            choice={choiceOf(row.path)} pick={(side) => choose(row.path, side)} />
        ))}</div>}
        <div className="ghRow ghEnd">
          <button className="uiBtn primary" disabled={!ready}
            onClick={() => update("pull", pull, t("Pulled changes from GitHub."))}>
            <ArrowDownIcon />{t("Pull changes")}
          </button>
        </div>
      </> : null}
      {!behind && !local.length && !busy && project.remote && <div className="ghClean"><CheckIcon />{t("Up to date with GitHub")}</div>}
      {local.length > 0 && <>
        <div className="ghRow ghDirection"><ArrowUpIcon size={16} /><strong>{t("Saved in Gamma")}</strong>
          <span className="reportModalHint">{tn("{n} change", "{n} changes", local.length)}</span>
        </div>
        <div className="ghList">{local.map((row) => (
          <Change key={row.path} row={row} project={project} busy={busy} onOpen={onOpen}>
            <input type="checkbox" aria-label={t("Include {path}", { path: row.path })}
              checked={selected.has(row.path)} disabled={busy || !!behind || openReview(row.path)}
              onChange={(e) => {
                const next = new Set(selected);
                if (e.target.checked) next.add(row.path);
                else next.delete(row.path);
                setSelected(next);
              }} />
          </Change>
        ))}</div>
        {local.some((item) => openReview(item.path)) && <div className="reportModalHint">{t("Decide open suggestions before publishing those files.")}</div>}
        {behind ? <div className="reportModalHint">{t("Pull the incoming changes before pushing.")}</div> :
          access ? <>
            <label className="ghField">{t("Commit message")}
              <textarea rows={2} className="aiKeyInput" value={message} onChange={(e) => setMessage(e.target.value)}
                maxLength={4096} placeholder={t("Describe the selected changes")} />
            </label>
            <div className="ghRow ghEnd">
              <span className="reportModalHint">{tn("{n} file selected", "{n} files selected", publish.length)}</span>
              <button className="uiBtn primary" disabled={busy || !publish.length || !message.trim()}
                onClick={() => update("push", { ...reviewed(project, publish), paths: publish, message }, t("Pushed to {branch}.", { branch }), () => setMessage(""))}>
                <ArrowUpIcon />{t("Commit and push to {branch}", { branch })}
              </button>
            </div>
          </> : <button className="uiBtn" disabled={busy} onClick={onAccess}>{t("Connect GitHub to push")}</button>}
      </>}
    </>
  );
}
