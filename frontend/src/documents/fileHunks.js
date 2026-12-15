// A hunk of an agent's change to a work folder's text file, as the client
// reads it (gamma/file_changes.py's record: {line, before, after, above,
// below}, each side its lines exactly): its lines as the viewer counts them
// and its edit in place, as Overleaf shows a tracked change. The code view
// draws it in the file (documents/viewers/textDiff.js), and the turn's card
// in the chat as the same rows with their context (chat/FileReview.jsx).
// No DOM, no CodeMirror.
import { characters, diffRuns, foldKept, REFINE_MAX, refineChange, TABLE_MAX } from "../shared/lib/wordDiff.js";
import { t } from "../shared/i18n/i18n.js";

// A text's lines as the viewer splits them: \r\n, \r or \n ends one, and a
// final line break starts none (documents/text.py split_lines).
export function linesOf(text) {
  const lines = String(text || "").split(/\r\n|\r|\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

// A side as compared, its line ends read as "\n" (as CodeMirror counts
// them), its last line's break as it is; its words, a line break one of
// its own; its lines, each with its break.
const normal = (text) => String(text || "").replace(/\r\n?/g, "\n");
const words = (s) => s.match(/\n|[^\S\n]+|\S+/g) || [];
const rowsIn = (s) => s.match(/[^\n]*\n|[^\n]+$/g) || [];

// Whether a run of `list` (tokens of `words`) is a whole line: a line
// break, or either end, on each side of it.
const wholeLine = (list, [from, to]) => (from === 0 || list[from - 1] === "\n") && (to === list.length || list[to] === "\n");

// A hunk as one text with its edits in place, as Overleaf shows a
// tracked change: [{kind: "same" | "del" | "ins", text, at}] in reading
// order, `at` the offset in the version shown (from the hunk's first line,
// in UTF-16 units, as CodeMirror counts) where the piece stands; a "del"
// stands before the text that follows it, and before an "ins" at the same
// offset: "old" then "new". A "del" also says how it is drawn: `rows` the
// whole lines it took at a line's start, each ended by its break, drawn as
// rows of their own, and `rest` what it took in the line where it stands.
//
// Words are compared first (wordDiff.js diffRuns), a line break a word of
// its own. A stretch both kept between two changes folds into them when it
// is not a whole line, holds no line break, and is only whitespace or no
// longer than the narrower of them (diff-match-patch's semantic cleanup,
// mdDiff.js mergeLine's rule): a rewritten phrase reads as one change, and
// a change stays on its lines. Then each change letter by letter where
// only some of its letters changed (refineChange): "Light" to "Liasdght"
// is "asd" come, "via a \x" to "via\x" the " a " gone; one sharing
// letters only by chance goes and comes whole. A hunk whose words would
// not fit the comparison's table (wordDiff.js TABLE_MAX, some thousand
// words a side) is compared line by line first, and a run of lines that
// changed into as many lines line with line, each pair by its words, so a
// word renamed on every line of a long paragraph is still that word; lines
// changed into a different number of lines go and come whole. Lines that
// went or came alone are read whole (`drawn`).
export function inlineEdit(before, after) {
  const a = normal(before), b = normal(after);
  const out = [];
  let at = 0;
  const push = (kind, text) => {
    if (!text) return;
    const last = out[out.length - 1];
    if (last?.kind === kind) last.text += text;
    else out.push({ kind, text, at });
    if (kind !== "del") at += text.length;
  };
  const whole = (was, now) => {
    push("del", was);
    push("ins", now);
  };
  // Two stretches compared by their words, when their table fits.
  const compare = (was, now) => {
    const A = words(was), B = words(now);
    if (!was || !now || A.length * B.length > TABLE_MAX) return false;
    const size = (list, [from, to]) => {
      let n = 0;
      for (let k = from; k < to; k++) n += list[k].length;
      return n;
    };
    const widest = (run) => Math.max(size(A, run.a), size(B, run.b));
    const runs = foldKept(diffRuns(A, B), (kept, left, right) => {
      const stretch = B.slice(...kept.b).join("");
      if (stretch.includes("\n") || wholeLine(A, kept.a) || wholeLine(B, kept.b)) return false;
      return !/\S/.test(stretch) || stretch.length <= Math.min(widest(left), widest(right));
    });
    for (const run of runs) {
      const gone = A.slice(...run.a).join(""), came = B.slice(...run.b).join("");
      if (run.same) {
        push("same", came);
        continue;
      }
      // UTF-16 units are never fewer than the characters refineChange counts.
      const ca = gone.length * came.length <= REFINE_MAX ? characters(gone) : null;
      const cb = ca && characters(came);
      const letters = ca && refineChange(ca, cb);
      if (!letters) {
        whole(gone, came);
        continue;
      }
      for (const r of letters) {
        if (r.same) push("same", cb.slice(...r.b).join(""));
        else whole(ca.slice(...r.a).join(""), cb.slice(...r.b).join(""));
      }
    }
    return true;
  };
  if (!compare(a, b)) {
    if (!a || !b) whole(a, b);
    else {
      const L = rowsIn(a), M = rowsIn(b);
      for (const run of diffRuns(L, M)) {
        const was = L.slice(...run.a), now = M.slice(...run.b);
        if (run.same) push("same", now.join(""));
        else if (was.length === now.length) was.forEach((line, k) => compare(line, now[k]) || whole(line, now[k]));
        else whole(was.join(""), now.join(""));
      }
    }
  }
  return drawn(out, b);
}

// Whether offset `x` of `s` falls between two characters as a reader
// counts them (wordDiff.js characters), never inside an emoji or under an
// accent: read from a window around it, wider than any but a contrived one.
function between(s, x) {
  if (x <= 0 || x >= s.length) return true;
  let at = Math.max(0, x - 32);
  for (const c of characters(s.slice(at, x + 32))) {
    if (at >= x) break;
    at += c.length;
  }
  return at === x;
}

// The pieces of an inline edit ready to draw on `b`, the version shown. A
// change alone between kept text slides along the letters it shares with
// its neighbours to where it sits better on lines (diff-match-patch's
// lossless shift, scored by lines alone): starting a line and ending with
// a break, so whole lines that went or came are whole ("a[-\nb-]\nc" is
// "a\n[-b\n-]c", a line added above "\begin" takes its own "\" rather
// than the next line's). It moves only where that scores higher than
// where the comparison put it, and never inside a character: "the cat
// sat" to "the cat" keeps " sat" gone, not "at s". Changes the slide left
// side by side join, then each piece's `at` again, and each deletion's
// rows and rest.
function drawn(out, b) {
  const starts = (at) => at === 0 || b[at - 1] === "\n";
  let pos = 0; // where out[k] stands in b
  for (let k = 0; k < out.length; k++) {
    const piece = out[k], prev = out[k - 1], next = out[k + 1];
    if (piece.kind !== "same" && (!prev || prev.kind === "same") && (!next || next.kind === "same")) {
      // Left, the change and right make one text however the change slides.
      const left = prev?.text || "", s = left + piece.text + (next?.text || ""), size = piece.text.length;
      const base = pos - left.length;
      const score = (p) => (starts(base + p) ? 1 : 0) + (s[p + size - 1] === "\n" ? 1 : 0);
      let p = left.length;
      while (p > 0 && s[p - 1] === s[p + size - 1]) p--;
      let best = left.length, most = score(best);
      for (;; p++) {
        if (score(p) > most && between(s, p) && between(s, p + size)) {
          best = p;
          most = score(p);
        }
        if (p + size >= s.length || s[p] !== s[p + size]) break;
      }
      piece.text = s.slice(best, best + size);
      const parts = [{ kind: "same", text: s.slice(0, best) }, piece, { kind: "same", text: s.slice(best + size) }].filter((x) => x.text);
      const from = prev ? k - 1 : k;
      out.splice(from, 1 + !!prev + !!next, ...parts);
      k = from + (best > 0 ? 1 : 0);
      pos = base + best;
    }
    if (out[k].kind !== "del") pos += out[k].text.length;
  }
  const pieces = [];
  let at = 0;
  for (const piece of out) {
    const last = pieces[pieces.length - 1];
    if (last?.kind === piece.kind) last.text += piece.text;
    else pieces.push(Object.assign(piece, { at }));
    if (piece.kind !== "del") at += piece.text.length;
  }
  for (const piece of pieces) {
    if (piece.kind !== "del") continue;
    const cut = starts(piece.at) ? piece.text.lastIndexOf("\n") + 1 : 0;
    piece.rows = piece.text.slice(0, cut);
    piece.rest = piece.text.slice(cut);
  }
  return pieces;
}

// Characters that would not show, or would turn the text around them,
// in what went: written as ⟨U+202E⟩ (the computer chat's way of saying one,
// chat/computer/computerChat.js), a line break as "↵". What went is drawn
// as it was otherwise, its spaces and tabs as wide as they were, and the
// joiners that belong to the letters around them (a soft hyphen, ZWNJ in
// Persian, ZWJ and tag characters in an emoji) left in them.
const UNSHOWN = /(?!\u200d|[\u00ad\u200c\u{e0020}-\u{e007f}])[\p{Cc}\p{Cf}\u2028\u2029]/gu;
export const shown = (text) => text
  .replace(UNSHOWN, (c) => (c === "\n" || c === "\t" ? c : `⟨U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}⟩`))
  .replace(/\n/g, "↵");

// Whether an insertion shows nothing but makes a line (an empty line that
// came, a line split in two): it is drawn with a bar where it came.
export const barred = (piece) => piece.kind === "ins" && piece.text.includes("\n") && !/\S/.test(piece.text);

// Where an inline edit's tag of a final line break that came or went
// stands (`newlineChange`): {kind, at}, kind "del" when the old side
// lacked it, at the end of the line the old side ended on, "ins" when the
// version shown lacks it, at the end of its last line; `at` an offset in
// that line. Null when both sides end alike.
export function endTag(pieces, before, after) {
  const change = newlineChange(before, after);
  if (change === "removed") return { kind: "ins", at: normal(after).length };
  if (change !== "added") return null;
  let at = 0;
  for (const piece of pieces) {
    if (piece.kind === "same") at = piece.at + piece.text.length;
    else if (piece.kind === "del") at = piece.at;
  }
  return { kind: "del", at };
}

const ENDS_LINE = /(\r\n|\r|\n)$/;

// Which side of a hunk lacks the file's last line break while the other
// has it, git's rule: "added" when `before` has lines and no final break
// and `after` ends with one (an editor's "insert final newline" on save, or
// a line appended to a file without one), "removed" for the reverse; else
// null. A side can only lack it where the hunk holds the file's last line,
// which then reads the same on both sides however else the hunk changed
// it, so the line that side ends on carries a tag saying so, as git's
// "\ No newline at end of file" (`endTag`).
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
  return normal(a?.before) === normal(b?.before) && normal(a?.after) === normal(b?.after);
}

// A hunk as rows to draw, as the code view draws it: [{kind: "ctx" |
// "edit", runs, eol?}], its context above, its inline edit (`inlineEdit`)
// cut into rows at the version shown's line breaks, a deletion's `rows`
// rows of their own and its `rest` in its row, then its context below. A
// run is [text, kind, bar]: kind "same", "del" (its text `shown`) or "ins",
// `bar` an insertion that shows nothing but a line (`barred`). Where one
// side lacks the final line break the other has (`endTag`), the row its
// tag stands on says so: `eol` "del" or "ins".
export function hunkRows(hunk) {
  const plain = (line) => ({ kind: "ctx", runs: [[line, "same", false]] });
  const pieces = inlineEdit(hunk.before, hunk.after);
  const tag = endTag(pieces, hunk.before, hunk.after);
  let row = { kind: "edit", runs: [] };
  const rows = [row];
  const next = () => rows.push(row = { kind: "edit", runs: [] });
  let tagged = null;
  const reach = (at) => { if (tag && at <= tag.at) tagged = row; };
  for (const piece of pieces) {
    if (piece.kind === "del") {
      for (const line of linesOf(piece.rows)) {
        row.runs.push([shown(line), "del", false]);
        next();
      }
      if (piece.rest) row.runs.push([shown(piece.rest), "del", false]);
      reach(piece.at);
      continue;
    }
    let off = piece.at;
    piece.text.split("\n").forEach((part, k, parts) => {
      if (k) {
        next();
        off += 1;
      }
      off += part.length;
      const bar = k === 0 && barred(piece);
      if (part || bar) row.runs.push([part, piece.kind, bar]);
      if (k < parts.length - 1 || part) reach(off);
    });
  }
  if (!row.runs.length && rows.length > 1) rows.pop(); // the last line's own break starts no row
  if (tagged) tagged.eol = tag.kind;
  return [...linesOf(hunk.above).map(plain), ...rows, ...linesOf(hunk.below).map(plain)];
}
