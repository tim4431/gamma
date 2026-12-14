// A hunk of an agent's change to a work folder's text file, as the client
// reads it (gamma/file_changes.py's record: {line, before, after, above,
// below}, each side its lines exactly): its lines as the viewer counts them
// and the words it changed. The code view draws it in the file
// (documents/viewers/textDiff.js) and the turn's card in the chat as a
// small unified diff (chat/FileReview.jsx). No DOM, no CodeMirror.
import { characters, diffRuns, refineChange, tokens } from "../shared/lib/wordDiff.js";
import { t } from "../shared/i18n/i18n.js";

// Past this many words a hunk's changed words are not marked: its lines are.
const WORDS_MAX = 2000;

// A text's lines as the viewer splits them: \r\n, \r or \n ends one, and a
// final line break starts none (documents/text.py split_lines).
export function linesOf(text) {
  const lines = String(text || "").split(/\r\n|\r|\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

// What a hunk changed, as offsets in its two sides' lines joined by "\n":
// {gone: [[from, to]], came: [[from, to]]}; none where a side is empty
// (its lines are all gone or all new) or past WORDS_MAX words. The words
// are compared first, then each change letter by letter where only some
// of its letters changed (wordDiff.js refineChange), as Overleaf marks an
// edit: "Light" to "Liasdght" marks "asd", "via a \x" to "via\x" marks the
// " a " that went, spaces and all. A change that reads better whole marks
// its words, whitespace left out. Line breaks are never marked.
export function changedWords(before, after) {
  if (!before || !after) return { gone: [], came: [] };
  const A = tokens(before), B = tokens(after);
  if (A.length + B.length > WORDS_MAX) return { gone: [], came: [] };
  const starts = (list) => {
    const out = [0];
    for (const piece of list) out.push(out[out.length - 1] + piece.length);
    return out;
  };
  const sa = starts(A), sb = starts(B);
  const gone = [], came = [];
  const mark = (into, text, from, to) => {
    for (const m of text.slice(from, to).matchAll(/[^\r\n]+/g)) {
      const at = from + m.index, end = at + m[0].length;
      const last = into[into.length - 1];
      if (last && last[1] === at) last[1] = end; else into.push([at, end]);
    }
  };
  const words = (into, text, list, at, [from, to]) => {
    for (let k = from; k < to; k++) if (/\S/.test(list[k])) mark(into, text, at[k], at[k + 1]);
  };
  for (const run of diffRuns(A, B)) {
    if (run.same) continue;
    const was = before.slice(sa[run.a[0]], sa[run.a[1]]), now = after.slice(sb[run.b[0]], sb[run.b[1]]);
    const ca = characters(was), cb = characters(now);
    const fine = /\S/.test(was) && /\S/.test(now) ? refineChange(ca, cb) : null;
    if (!fine) {
      words(gone, before, A, sa, run.a);
      words(came, after, B, sb, run.b);
      continue;
    }
    const oa = starts(ca).map((o) => o + sa[run.a[0]]), ob = starts(cb).map((o) => o + sb[run.b[0]]);
    for (const r of fine) {
      if (r.same) continue;
      mark(gone, before, oa[r.a[0]], oa[r.a[1]]);
      mark(came, after, ob[r.b[0]], ob[r.b[1]]);
    }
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

const ENDS_LINE = /(\r\n|\r|\n)$/;

// Which side of a hunk lacks the file's last line break while the other
// has it, git's rule: "added" when `before` has lines and no final break
// and `after` ends with one (an editor's "insert final newline" on save, or
// a line appended to a file without one), "removed" for the reverse; else
// null. A side can only lack it where the hunk holds the file's last line,
// which then reads the same on both sides however else the hunk changed
// it, so the side without the break carries a tag saying so, as git's
// "\ No newline at end of file" (`hunkRows`' `eol`; the code view's
// widget, textDiff.js).
export function newlineChange(before, after) {
  const a = String(before || ""), b = String(after || "");
  const had = ENDS_LINE.test(a), has = ENDS_LINE.test(b);
  if (a && !had && has) return "added";
  if (b && !has && had) return "removed";
  return null;
}

// A hunk's place as the chat card and the review strip word it: its line,
// or its lines (those of `after`, from `line`).
export function hunkPlace(change) {
  const line = Number(change.line) || 0;
  const count = linesOf(change.after).length;
  return count > 1 ? t("Lines {from}–{to}", { from: line, to: line + count - 1 }) : t("Line {line}", { line });
}

// Whether two records of a hunk change the same lines the same way: line
// ends aside (a write may convert them), the last line's break counted.
// A chat card's hunk whose live row no longer does was changed again
// since (chat/FileReview.jsx).
export function sameEdit(a, b) {
  const norm = (text) => String(text || "").replace(/\r\n?/g, "\n");
  return norm(a?.before) === norm(b?.before) && norm(a?.after) === norm(b?.after);
}

// A hunk as a unified diff's rows: [{kind: "ctx" | "del" | "ins", runs,
// eol?}], its context above, the lines it removed and those it added
// (their changed words marked), its context below. Where one side lacks
// the final line break the other has (`newlineChange`), its last row says
// so (`eol: true`).
export function hunkRows(hunk) {
  const before = linesOf(hunk.before), after = linesOf(hunk.after);
  const { gone, came } = changedWords(before.join("\n"), after.join("\n"));
  const plain = (kind) => (line) => ({ kind, runs: [[line, false]] });
  const del = markedLines(before, gone).map((runs) => ({ kind: "del", runs }));
  const ins = markedLines(after, came).map((runs) => ({ kind: "ins", runs }));
  const eol = newlineChange(hunk.before, hunk.after);
  const lacking = eol === "added" ? del : eol === "removed" ? ins : [];
  if (lacking.length) lacking[lacking.length - 1].eol = true;
  return [
    ...linesOf(hunk.above).map(plain("ctx")),
    ...del,
    ...ins,
    ...linesOf(hunk.below).map(plain("ctx")),
  ];
}
