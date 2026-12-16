// The typing since the last save, drawn as edits on the text in the
// code view. Which suggestions it joins is settled at the save.
import { deletedPiece, inlineEdit } from "./fileHunks.js";

// The changed lines in the saved text [start, end) and the text shown
// [from, to), with their breaks. Where both ends already stand at a line
// start, the next line is outside the change. Otherwise take the rest of
// the line on both sides, even where a split put one end at a line start.
function regions(base, doc, local) {
  const spans = [];
  local.desc.iterChangedRanges((a, b, c, d) => {
    const start = base.lineAt(a).from;
    const { from, number: line } = doc.lineAt(c);
    const left = base.lineAt(b), right = doc.lineAt(d);
    const whole = b === left.from && d === right.from;
    const end = whole ? b : Math.min(left.to + 1, base.length);
    const to = whole ? d : Math.min(right.to + 1, doc.length);
    const last = spans[spans.length - 1];
    if (last && (start <= last.end || from <= last.to)) {
      last.end = end;
      last.to = to;
    } else spans.push({ start, end, from, to, line });
  });
  return spans;
}

// What went inside the reader's own suggestions just disappears. Walk
// those spans and the deletions in base order: a piece's `at` is in the
// text shown, so count what stayed and what went to find it in the base.
function withoutOwn(own) {
  const ranges = own.filter(([from, to]) => from < to).sort(([a], [b]) => a - b);
  let i = 0;
  return (pieces, start, limit, after) => {
    while (i < ranges.length && ranges[i][1] <= start) i++;
    if (start === limit || i === ranges.length || ranges[i][0] >= limit) return null;
    const out = [];
    let at = start;
    for (const piece of pieces) {
      const end = at + (piece.kind === "ins" ? 0 : piece.text.length);
      if (piece.kind !== "del") out.push(piece);
      else {
        let from = at;
        const keep = (to) => {
          if (from === at && to === end) out.push(piece);
          else if (from < to) out.push(deletedPiece(piece.text.slice(from - at, to - at), piece.at, after));
        };
        while (i < ranges.length && ranges[i][0] < end) {
          const [left, right] = ranges[i];
          keep(left);
          from = Math.max(from, right);
          if (from >= end) break;
          i++;
        }
        keep(end);
      }
      at = end;
    }
    return out;
  };
}

// Keep only this drawing's comparisons in the caller's Map. The same two
// texts can move or change owners, so reuse the pieces before filtering.
function comparisons(memo) {
  if (!memo) return inlineEdit;
  const previous = new Map(memo);
  memo.clear();
  return (before, after) => {
    if (!memo.has(before)) memo.set(before, new Map());
    const edits = memo.get(before);
    if (!edits.has(after)) edits.set(after, previous.get(before)?.get(after) ?? inlineEdit(before, after));
    return edits.get(after);
  };
}

// `local` is the session's ChangeSet from `base` to `doc` (CodeMirror
// Texts). Only read and compare the changed regions that fit the cap.
// A composed change can still replace text with itself after an undo.
// `own: true` marks a region whose saved lines overlap the reader's own
// suggestion, even for typing alone. Rebuilding old rows from the pieces
// would show what stayed of that suggestion as a removed line.
export function pendingPieces({ base, doc, local, own = [], cap = Infinity, memo }) {
  const compare = comparisons(memo);
  if (local.empty) return [];
  const visible = own.length ? withoutOwn(own) : null;
  const edits = [];
  for (const { start, end, from, to, line } of regions(base, doc, local)) {
    if (end - start + to - from > cap) continue;
    const before = base.sliceString(start, end), after = doc.sliceString(from, to);
    if (before === after) continue;
    const raw = compare(before, after);
    const filtered = visible?.(raw, start, end, after);
    const pieces = filtered ?? raw;
    if (!pieces.some((p) => p.kind !== "same")) continue;
    const edit = { from, to, line, before, after, pieces };
    if (filtered) edit.own = true;
    edits.push(edit);
  }
  return edits;
}
