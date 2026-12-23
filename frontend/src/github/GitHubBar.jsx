// Folder controls share the ordinary text editor and its save session.
import React, { useContext } from "react";
import { t, tn } from "../shared/i18n/i18n.js";
import { BranchIcon, FolderOpenIcon } from "../shared/ui/Icons";
import { MenuSelect } from "../shared/ui/Menus";
import { GammaNavContext } from "../shared/ui/Widgets";
import { useProject } from "./useProject.js";
import { useReferences } from "./useReferences.js";
import "./editor.css";

export default function GitHubBar({ folder, session, hidden, pageId, view, hash, onSync }) {
  const nav = useContext(GammaNavContext);
  const { project, incoming, error } = useProject(folder, session, hash, hidden);
  useReferences(view, project, session, pageId);
  const count = project?.local.length;
  return (
    <div className="ghBar">
      {project && <MenuSelect label={t("Project files")} icon={FolderOpenIcon} iconOnly start names
        value={pageId} options={project.files.map((f) => [f.page, f.path])} onChange={(id) => nav.openPage(id, null)}
        actions={[{ label: t("Manage files…"), icon: FolderOpenIcon, onClick: () => onSync("files") }]} />}
      <button type="button" className="uiBtn sm ghSync" onClick={() => onSync("sync")} title={t("GitHub sync…")}>
        <BranchIcon size={14} /><span>{project?.branch || "GitHub"}</span>
        {incoming && <b title={t("New commits on GitHub")}>↓</b>}
        {!!count && <b title={tn("{n} change", "{n} changes", count)}>↑{count}</b>}
      </button>
      {error && <span role="alert">{error}</span>}
    </div>
  );
}
