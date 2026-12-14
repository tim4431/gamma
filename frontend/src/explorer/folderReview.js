// GET /ai/changes?folder_id names only open external edits, oldest first.
// Show each file once in path order, but preserve the server's order for
// decisions across the folder as well as within a file. A page set to
// Reading still opens at its suggestion.
import { fileKey } from "../chat/noteReview.js";

export function folderReview(changes, reading) {
  const files = new Map(), ids = [];
  for (const row of changes) {
    const pageId = row.page_id;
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
  return { files: [...files.values()].sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true })), ids };
}
