// Add's draft survives closing the popover. A dialog belongs to one
// workspace and never follows the user to another one.
import { useMemo, useState } from "react";
import { zoteroPdfSource } from "../collaboration/syncLinks.js";

export function useGitHub(workspace, enabled, account) {
  const [addUrl, setAddUrl] = useState("");
  const [dialog, setDialog] = useState(null);
  const ws = workspace?.id;
  // Cache branch status and source references only for this account and workspace.
  const editor = useMemo(() => ({ ws, account, tips: new Map() }), [ws, account]);
  const available = enabled && ws && !zoteroPdfSource(workspace);
  const canAdd = available && workspace.role === "owner";
  const repoUrl = canAdd && /^(https:\/\/github\.com\/|git@github\.com:)[\w-]+\/[\w.-]+\/?$/i.test(addUrl.trim());
  return {
    addUrl, setAddUrl, canAdd, repoUrl, editor,
    add: () => {
      setDialog({ ws, repo: repoUrl ? addUrl.trim() : "" });
      if (repoUrl) setAddUrl("");
    },
    folder: (tree, id) => available && tree.marks.get(id)?.github ? id : "",
    open: (folder, initialTab = "sync") => setDialog({ ws, folder, initialTab }),
    dialog: available && dialog?.ws === ws ? dialog : null,
    close: () => setDialog(null),
  };
}
