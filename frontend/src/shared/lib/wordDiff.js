// A word diff of two texts, git's --word-diff: the conflict cards of a
// clone (collaboration/MergeResolver.jsx) and the review card of a
// highlight placed after its PDF was replaced (pdf/highlightReview.js).
// The tracked changes, a note's (editor/mdDiff.js) and a file's
// (documents/fileHunks.js), compare words with `diffRuns`, then look at
// each change letter by letter (`refineChange`), as Overleaf marks an edit.
// Pure, so node tests it through its users.

// Word-level tokens: runs of non-space and runs of space, so a diff never
// splits a word and the coloured spans keep their spacing.
export function tokens(s) {
  return (s || "").match(/\s+|[^\s]+/g) || [];
}

// The LCS table of two token arrays (a classic DP; block texts are short).
export function lcs(A, B) {
  const n = A.length, m = B.length;
  const dp = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  return dp;
}

// A git-style word diff from `a` to `b`: runs tagged "same", "del" (only
// in a) and "add" (only in b), whitespace kept.
export function wordDiff(a, b) {
  const A = tokens(a), B = tokens(b);
  const n = A.length, m = B.length;
  const dp = lcs(A, B);
  const out = [];
  const push = (text, tag) => {
    const prev = out[out.length - 1];
    if (prev && prev.tag === tag) prev.text += text;
    else out.push({ text, tag });
  };
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { push(A[i], "same"); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { push(A[i], "del"); i++; }
    else { push(B[j], "add"); j++; }
  }
  while (i < n) push(A[i++], "del");
  while (j < m) push(B[j++], "add");
  return out;
}

// Past this many cells the LCS table is not built: what differs goes out
// and comes in whole (4 MB of table).
export const TABLE_MAX = 1_000_000;

// The diff of two token arrays one token at a time: ["same", i, j] (A[i]
// is B[j]), ["del", i, -1] (only in A), ["add", -1, j] (only in B), in
// order. The common head and tail are matched before the table, so an
// edit to one place of a long text costs that place; a middle too large
// for the table is all deleted, then all added.
function diffIndices(A, B) {
  const n = A.length, m = B.length;
  let head = 0;
  while (head < n && head < m && A[head] === B[head]) head++;
  let tail = 0;
  while (tail < n - head && tail < m - head && A[n - 1 - tail] === B[m - 1 - tail]) tail++;
  const ops = [];
  for (let k = 0; k < head; k++) ops.push(["same", k, k]);
  const a = A.slice(head, n - tail), b = B.slice(head, m - tail);
  let i = 0, j = 0;
  if (a.length * b.length <= TABLE_MAX) {
    const dp = lcs(a, b);
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) { ops.push(["same", head + i, head + j]); i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) { ops.push(["del", head + i, -1]); i++; }
      else { ops.push(["add", -1, head + j]); j++; }
    }
  }
  for (; i < a.length; i++) ops.push(["del", head + i, -1]);
  for (; j < b.length; j++) ops.push(["add", -1, head + j]);
  for (let k = 0; k < tail; k++) ops.push(["same", n - tail + k, m - tail + k]);
  return ops;
}

// diffIndices' ops as runs, in order: {same, a: [from, to], b: [from, to]},
// a stretch both kept (A's range is B's) or a change, what went from A and
// what came from B (one side may be empty).
export function diffRuns(A, B) {
  const runs = [];
  let i = 0, j = 0;
  for (const [tag] of diffIndices(A, B)) {
    const same = tag === "same";
    let run = runs[runs.length - 1];
    if (!run || run.same !== same) runs.push(run = { same, a: [i, i], b: [j, j] });
    if (tag !== "add") run.a[1] = ++i;
    if (tag !== "del") run.b[1] = ++j;
  }
  return runs;
}

const joined = (x, y) => ({ same: false, a: [x.a[0], y.a[1]], b: [x.b[0], y.b[1]] });

// Each kept run between two changes folded into them, the three one change,
// where `folds(kept, left, right)` holds: a rewritten phrase reads as one
// change, not word by word. A fold can make the kept run before it fold too.
export function foldKept(runs, folds) {
  for (let k = 1; k + 1 < runs.length;) {
    if (!runs[k].same || !folds(runs[k], runs[k - 1], runs[k + 1])) { k++; continue; }
    runs.splice(k - 1, 3, joined(runs[k - 1], runs[k + 1]));
    k = Math.max(1, k - 2);
  }
  return runs;
}

// The characters of a text as a reader counts them, an accented letter or
// an emoji one, so that no mark falls inside one.
const GRAPHEMES = typeof Intl !== "undefined" && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
export const characters = (s) => (GRAPHEMES ? Array.from(GRAPHEMES.segment(s), (g) => g.segment) : Array.from(s));

// Whether offset `x` of `s` falls between two characters as `characters`
// counts them, never inside an emoji or under an accent.
export const characterBreak = (s, x) => x <= 0 || x >= s.length || (GRAPHEMES
  ? GRAPHEMES.segment(s).containing(x).index === x
  : !(/[\ud800-\udbff]/.test(s[x - 1]) && /[\udc00-\udfff]/.test(s[x])));

// Offset `x` of `s` moved back (characterStart) or on (characterEnd) to a
// break between two characters as `characters` counts them, so that a mark
// from one to the other holds whole characters; within `s`.
export const characterStart = (s, x) => (x <= 0 ? 0 : x >= s.length ? s.length
  : GRAPHEMES ? GRAPHEMES.segment(s).containing(x).index : x - !characterBreak(s, x));
export function characterEnd(s, x) {
  if (x <= 0) return 0;
  if (x >= s.length) return s.length;
  if (!GRAPHEMES) return x + !characterBreak(s, x);
  const { index, segment } = GRAPHEMES.segment(s).containing(x);
  return index < x ? index + segment.length : x;
}

// The UTF-16 length of `units[from, to)`.
export const width = (units, [from, to]) => {
  let n = 0;
  for (let k = from; k < to; k++) n += units[k].length;
  return n;
};

// Past this many cells a change is not compared letter by letter.
export const REFINE_MAX = 250_000;
const WORDISH = /^[\p{L}\p{N}\p{M}]+$/u;

// A change of a word diff compared character by character, as Overleaf's
// review marks an edit where it was made: "Light" to "Liasdght" is "asd"
// added, "colour" to "color" its "u" gone. `a` and `b` are the units of
// what went and what came (characters, and whatever is compared whole),
// and the answer is their runs (diffRuns'), or null where the change reads
// better whole. Letters in common by chance do not split it: a kept
// stretch between two changes folds into them when it is no longer than
// the changes on either side (diff-match-patch's semantic cleanup: "sat"
// to "ran" is one change, not its "a" kept), and the letters of a kept run
// that belong to the word a change beside it replaced go with it when they
// are fewer than the replacement ("Lorem" to "Lapis", "once." to "twice." are the
// word replaced, the period kept; "has" to "had" keeps "ha", "foo(x)" to
// "bar(x)" its "(x)"). Null when nothing kept is left, a side is empty, or
// the change is past REFINE_MAX.
export function refineChange(a, b) {
  if (!a.length || !b.length || a.length * b.length > REFINE_MAX) return null;
  const widest = (run) => Math.max(width(a, run.a), width(b, run.b));
  const fold = (runs) => foldKept(runs, (kept, left, right) => width(a, kept.a) <= Math.min(widest(left), widest(right)));
  // How many units of a kept run go with the change beside it (`step` -1:
  // the change after it, from its end; 1: the change before it, from its
  // start): its letters next to the change, the rest of the word the
  // change cut, when they are fewer than the change's ("L" of "Lorem" to
  // "Lapis"); none when the word does not run on into the change on either
  // side (a whole word kept, "works" before " well" or "."). The rest of
  // the run stays kept ("\\textbf{" of "\\textbf{Lorem}").
  const cut = (kept, change, step) => {
    if (!change || change.same || !width(a, change.a) || !width(b, change.b)) return 0;
    const next = (units, [from, to]) => units[step > 0 ? to - 1 : from];
    if (!WORDISH.test(next(a, change.a)) && !WORDISH.test(next(b, change.b))) return 0;
    let units = 0, word = 0;
    for (let k = step > 0 ? kept.a[0] : kept.a[1] - 1; k >= kept.a[0] && k < kept.a[1] && WORDISH.test(a[k]); k += step) {
      units++;
      word += a[k].length;
    }
    return word > 0 && word < widest(change) ? units : 0;
  };
  let runs = fold(diffRuns(a, b));
  let moved = false;
  for (let k = 0; k < runs.length; k++) {
    const kept = runs[k];
    if (!kept.same) continue;
    const end = cut(kept, runs[k + 1], -1);
    for (const side of end ? ["a", "b"] : []) {
      kept[side][1] -= end;
      runs[k + 1][side][0] -= end;
    }
    const start = kept.a[0] < kept.a[1] ? cut(kept, runs[k - 1], 1) : 0;
    for (const side of start ? ["a", "b"] : []) {
      kept[side][0] += start;
      runs[k - 1][side][1] += start;
    }
    moved ||= !!(end || start);
  }
  if (moved) {
    // A kept run left empty goes, the changes either side of it one.
    runs = fold(runs.filter((r) => !r.same || r.a[0] < r.a[1]).reduce((out, run) => {
      const last = out[out.length - 1];
      if (last && !last.same && !run.same) out[out.length - 1] = joined(last, run);
      else out.push(run);
      return out;
    }, []));
  }
  return runs.some((r) => r.same) ? runs : null;
}
