// A view of the page's roots for Notes. The document, sync, undo and
// exports always read the complete tree. Keep everything a person has
// written or arranged, including nested highlights and a highlight with
// children, and never hide a mark its viewer cannot show.
import { documentView } from "../documents/documentView.js";
import { blockPosition, isLinkBlock, isPlaceBlock, positionKeyOf } from "../shared/model/blockModel.js";

export function highlightKey(doc, url) {
  const { spec } = documentView({ doc, url });
  return spec?.regions || spec?.tools.includes("highlighter") ? positionKeyOf(doc) : null;
}

export function separateMark(block, key) {
  return !!key && isPlaceBlock(block) && !!blockPosition(block, key)
    && !isLinkBlock(block) && !block.properties.linked_highlight_id
    && !block.content?.trim() && !block.children?.length;
}

export function noteRows(tree, key, editingId) {
  if (!key) return tree;
  const rows = tree.filter((b) => b.id === editingId || !separateMark(b, key));
  return rows.length === tree.length ? tree : rows;
}

// Commands based on adjacency (indent, merge up, move) run on the shown
// rows. Put the result back into their slots, leaving all skipped roots
// intact. A root that disappeared (merged or indented) gives up its slot.
export function replaceNoteRows(tree, rows, next) {
  if (rows === next) return tree;
  if (rows === tree) return next;
  const kept = new Set(next.map((b) => b.id));
  const out = [];
  let row = 0, slot = 0;
  for (const block of tree) {
    if (block !== rows[row]) out.push(block);
    else {
      row++;
      if (kept.has(block.id)) out.push(next[slot++]);
    }
  }
  return out.concat(next.slice(slot));
}
