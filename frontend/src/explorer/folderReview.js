// GET /ai/changes?folder_id&decided=1 names the folder's open external
// edits, oldest first, and those decided lately (`state` "kept" or
// "undone"), newest first. Show each file with open edits once in path
// order, but preserve the server's order for decisions across the folder
// as well as within a file. A page set to Reading still opens at its
// suggestion. The decided ones are listed apart, each to Undo (a kept
// one) or Redo (an undone one), none on a page set to Reading; a file's
// hunk names its line, so a file's several read apart.
import { fileKey } from "../chat/reviewChanges.js";

const DECIDED = new Set(["kept", "undone"]);

// `changes`: the answer's rows (or its `decided` rows after them, an answer
// that lists them apart); `reading`: the pages set to Reading. Returns
// {files, ids, recent}: the files with open edits, the ids the folder's
// own Accept all and Reject all decide, and the decided rows
// ({id, pageId, path, line, state, at, reading}: `line` a file hunk's
// first line, 0 for another kind) in the server's order.
export function folderReview(changes, reading) {
  const files = new Map(), ids = [], recent = [];
  for (const row of changes) {
    const pageId = row.page_id;
    if (DECIDED.has(row.state)) {
      recent.push({ id: row.id, pageId, path: row.path, line: Number(row.line) || 0, state: row.state,
        at: row.decided_at || row.at || "", reading: reading.has(pageId) });
      continue;
    }
    if (!files.has(pageId)) {
      const file = row.kind === "file" ? fileKey(row.id) : "";
      const struck = row.kind === "delete" ? row.block_id : "";
      const landing = { pageId, blockId: file || (struck ? pageId : row.block_id), file, struck };
      files.set(pageId, { pageId, path: row.path, landing, ids: [], reading: reading.has(pageId) });
    }
    const entry = files.get(pageId);
    entry.ids.push(row.id);
    if (!entry.reading) ids.push(row.id);
  }
  return { files: [...files.values()].sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true })), ids, recent };
}
