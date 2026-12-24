import React, { useState } from "react";
import { t } from "../shared/i18n/i18n.js";
import { pickFiles } from "../shared/lib/pickFiles.js";
import { fmtBytes } from "../shared/lib/format.js";
import { FilePlusIcon, PencilIcon, TrashIcon, UploadIcon } from "../shared/ui/Icons";
import FileIcon from "../shared/ui/FileIcon";
import { FormNotice } from "../settings/SettingsKit";
import { reviewed } from "./api.js";

function encoded(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(",")[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export default function ProjectFiles({ project, busy, update, onOpen }) {
  const [edit, setEdit] = useState(null);
  const [name, setName] = useState("");
  const [file, setFile] = useState(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const start = (action, path = "") => {
    setName(path);
    setEdit(action && { action, path });
    setFile(null);
    setError("");
  };
  const actions = { add: t("Create file"), upload: t("Upload file"), rename: t("Rename"), delete: t("Delete file") };
  const saving = busy || reading;
  async function apply(e) {
    e.preventDefault();
    if (saving) return;
    setReading(true);
    try {
      const path = name.trim();
      const add = edit.action === "upload" || edit.action === "add";
      const body = add ? { action: "add", path, data: file ? await encoded(file) : "" } : { ...edit, target: path };
      update("files", { ...reviewed(project, [edit.path]), ...body }, t("Saved in Gamma. Push from Changes to publish."), (next) => {
        start(null);
        if (edit.action === "add") onOpen(next.files.find((f) => f.path === path).page);
      });
    } catch (err) { setError(err.message); }
    finally { setReading(false); }
  }
  const files = project.files.filter((f) => f.path.toLowerCase().includes(query.trim().toLowerCase()));
  return <>
    {edit ? (
      <form className="ghStack" onSubmit={apply}>
        {edit.action === "delete" ?
          <FormNotice tone="warn">{t("Remove {path} from this folder? The GitHub file stays until you push this deletion.", { path: edit.path })}</FormNotice>
          : <>
            {file && <div className="reportModalHint">{file.name} · {fmtBytes(file.size)}</div>}
            <label className="ghField">{t("Path in this folder")}
              <input className="aiKeyInput" value={name} autoFocus autoComplete="off" autoCapitalize="off"
                spellCheck={false} required placeholder="sections/methods.tex" onChange={(e) => setName(e.target.value)} />
            </label>
          </>}
        {error && <FormNotice>{error}</FormNotice>}
        <div className="ghRow ghEnd">
          <button type="button" className="uiBtn" disabled={saving} onClick={() => start(null)}>{t("Cancel")}</button>
          <button type="submit" className={edit.action === "delete" ? "uiBtn danger" : "uiBtn primary"}
            disabled={saving || !!error || !name.trim()}>{actions[edit.action]}</button>
        </div>
      </form>
    ) : <div className="ghRow">
      <input className="aiKeyInput" type="search" value={query} aria-label={t("Find file")} placeholder={t("Find file")}
        onChange={(e) => setQuery(e.target.value)} />
      {project.owner && <>
        <button className="uiBtn sm" disabled={busy} onClick={() => start("add")}><FilePlusIcon size={14} />{t("New file")}</button>
        <button className="uiBtn sm" disabled={busy} onClick={() => pickFiles({}, ([selected]) => {
          start("upload");
          setFile(selected);
          setName(selected.name);
          if (selected.size > 16 * 1024 * 1024) setError(t("Choose a file up to 16 MiB."));
        })}><UploadIcon size={14} />{t("Upload")}</button>
      </>}
    </div>}
    {!edit && <div className="ghList ghFiles">
      {files.length ? files.map(({ page, path, size }) => (
        <div key={page} className="ghRow">
          <button type="button" className="ghPath" onClick={() => onOpen(page)} disabled={busy}>
            <FileIcon path={path} size={16} /><span>{path}</span>
          </button>
          <span className="reportModalHint">{fmtBytes(size)}</span>
          {project.owner && <>
            <button type="button" className="ctlBtn" title={t("Rename")} aria-label={t("Rename {path}", { path })}
              disabled={busy} onClick={() => start("rename", path)}><PencilIcon size={14} /></button>
            <button type="button" className="ctlBtn" title={t("Delete file")} aria-label={t("Delete {path}", { path })}
              disabled={busy} onClick={() => start("delete", path)}><TrashIcon size={14} /></button>
          </>}
        </div>
      )) : <div className="reportModalHint">{t("No files found.")}</div>}
    </div>}
  </>;
}
