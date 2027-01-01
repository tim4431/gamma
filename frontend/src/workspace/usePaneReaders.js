import { useEffect, useMemo } from "react";

// A page can move between the editor and a reading pane. Keep its search
// until its tab closes, and the last few page trees for an immediate first
// paint before the fresh subtree arrives. Neither crosses workspaces.
export function usePaneReaders(user, workspace, tabs) {
  const readers = useMemo(() => {
    const paneTrees = new Map();
    function keepPaneTree(pageId, block, children) {
      paneTrees.delete(pageId);
      paneTrees.set(pageId, { block, children: children || [] });
      if (paneTrees.size > 24) paneTrees.delete(paneTrees.keys().next().value);
    }
    return { paneFind: new Map(), paneTrees, keepPaneTree };
  }, [user, workspace]);
  useEffect(() => {
    if (!readers.paneFind.size) return;
    const open = new Set(tabs.map((tab) => tab.id));
    for (const id of readers.paneFind.keys()) if (!open.has(id)) readers.paneFind.delete(id);
  }, [readers, tabs]);
  return readers;
}
