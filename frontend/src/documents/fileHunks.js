// A hunk of an agent's change to a work folder's text file, as the client
// reads it (gamma/file_changes.py's record: {line, before, after, above,
// below}, each side its lines exactly): its lines as the viewer counts them
// and the words it changed. The code view draws it in the file
// (documents/viewers/textDiff.js) and the turn's card in the chat as a
// small unified diff (chat/FileReview.jsx). Pure: no DOM, no CodeMirror.
import { diffIndices, tokens } from "../shared/lib/wordDiff.js";

// Past this many words a hunk's changed words are not marked: its lines are.
const WORDS_MAX = 2000;

// A text's lines as the viewer splits them: \r\n, \r or \n ends one, and a
// final line break starts none (documents/text.py split_lines).
export function linesOf(text) {
  const lines = String(text || "").split(/\r\n|\r|\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

// The words a hunk changed, as offsets in its two sides' lines joined by
// "\n": {gone: [[from, to]], came: [[from, to]]}, whitespace left out;
// none where a side is empty (its lines are all gone or all new) or past
// WORDS_MAX words.
export function changedWords(before, after) {
  if (!before || !after) return { gone: [], came: [] };
  const A = tokens(before), B = tokens(after);
  if (A.length + B.length > WORDS_MAX) return { gone: [], came: [] };
  const starts = (list) => {
    const out = [];
    let at = 0;
    for (const word of list) { out.push(at); at += word.length; }
    return out;
  };
  const sa = starts(A), sb = starts(B);
  const gone = [], came = [];
  const mark = (into, from, to) => {
    const last = into[into.length - 1];
    if (last && last[1] === from) last[1] = to; else into.push([from, to]);
  };
  for (const [kind, i, j] of diffIndices(A, B)) {
    if (kind === "del" && /\S/.test(A[i])) mark(gone, sa[i], sa[i] + A[i].length);
    else if (kind === "add" && /\S/.test(B[j])) mark(came, sb[j], sb[j] + B[j].length);
  }
  return { gone, came };
}

// Each line of `lines` with the marks of `marks` (offsets in the lines
// joined by "\n") that fall in it, as [[piece, marked]] runs: what a line
// of a hunk draws.
export function markedLines(lines, marks) {
  let at = 0;
  return lines.map((line) => {
    const mine = marks.filter(([from, to]) => to > at && from < at + line.length)
      .map(([from, to]) => [Math.max(from, at) - at, Math.min(to, at + line.length) - at]);
    const runs = [];
    let k = 0;
    for (const [from, to] of mine) {
      if (from > k) runs.push([line.slice(k, from), false]);
      runs.push([line.slice(from, to), true]);
      k = to;
    }
    if (k < line.length) runs.push([line.slice(k), false]);
    at += line.length + 1;
    return runs;
  });
}

// A hunk as a unified diff's rows: [{kind: "ctx" | "del" | "ins", runs}],
// its context above, the lines it removed and those it added (their
// changed words marked), its context below.
export function hunkRows(hunk) {
  const before = linesOf(hunk.before), after = linesOf(hunk.after);
  const { gone, came } = changedWords(before.join("\n"), after.join("\n"));
  const plain = (kind) => (line) => ({ kind, runs: [[line, false]] });
  return [
    ...linesOf(hunk.above).map(plain("ctx")),
    ...markedLines(before, gone).map((runs) => ({ kind: "del", runs })),
    ...markedLines(after, came).map((runs) => ({ kind: "ins", runs })),
    ...linesOf(hunk.below).map(plain("ctx")),
  ];
}
