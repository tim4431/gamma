// A word diff of two texts, git's --word-diff: the conflict cards of a
// clone (collaboration/MergeResolver.jsx) and the review card of a
// highlight placed after its PDF was replaced (pdf/highlightReview.js).
// The tracked changes, a note's (editor/mdDiff.js) and a file's
// (documents/fileHunks.js), compare words with `diffRuns`, then look at
// each change letter by letter (`refineChange`), as Overleaf marks an edit.
// All of them, and the conflict card's attribution (`matched`), go through
// `diffRuns`: the common head and tail (the head alone for the word diff),
// then an LCS table, or Myers' diff (`matches`) where the table would be
// too large. The code view's line diff (`lineRuns`) is that Myers' diff
// over lines. Pure and free of CodeMirror, so node tests it.

// Word-level tokens: runs of non-space and runs of space, so a diff never
// splits a word and the coloured spans keep their spacing.
export function tokens(s) {
  return (s || "").match(/\s+|[^\s]+/g) || [];
}

// The LCS table of two token arrays (a classic DP), for what fits TABLE_MAX.
function lcs(A, B) {
  const n = A.length, m = B.length;
  const dp = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  return dp;
}

// Past this many cells the LCS table is not built (4 MB of table): Myers'
// diff (`matches`) compares instead.
export const TABLE_MAX = 1_000_000;

// Past this many steps of Myers' diff (lines or words changed, roughly)
// the middle between the common head and tail goes out and comes in whole:
// a file rewritten end to end, which no rebase keeps apart anyway.
const MAX_STEPS = 2000;

// The runs that differ between arrays `a` and `b`, the code view's lines
// (documents/viewers/textEdit.js): [[i, i2, j, j2]], a[i..i2) replaced by
// b[j..j2), in order, between them items that are the same. Myers' O(ND)
// diff on what is left once the common head and tail are matched; past
// MAX_STEPS, that middle as one run. A synced folder's merge diffs lines
// the same way (backend gamma/vault/text_merge.py `_runs`), so both
// choices of a conflict mean the same lines (tests/shared/lineruns.json).
export function lineRuns(a, b) {
  const n = a.length, m = b.length;
  let head = 0;
  while (head < n && head < m && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < n - head && tail < m - head && a[n - 1 - tail] === b[m - 1 - tail]) tail++;
  const A = a.slice(head, n - tail), B = b.slice(head, m - tail);
  if (!A.length && !B.length) return [];
  const pairs = matches(A, B);
  if (!pairs) return [[head, n - tail, head, m - tail]];
  const runs = [];
  let i = 0, j = 0;
  for (const [x, y] of [...pairs, [A.length, B.length]]) {
    if (x > i || y > j) runs.push([head + i, head + x, head + j, head + y]);
    i = x + 1;
    j = y + 1;
  }
  return runs;
}

// The items `A` and `B` keep in common, as [i, j] pairs in order (Myers'
// greedy diff, its path read back from each step's furthest points); null
// past MAX_STEPS.
function matches(A, B) {
  const n = A.length, m = B.length, max = Math.min(n + m, MAX_STEPS);
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace = [];
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice(off - d - 1, off + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && A[x] === B[y]) { x++; y++; }
      v[off + k] = x;
      if (x >= n && y >= m) return backtrack(trace, A, B, d, k);
    }
  }
  return null;
}

function backtrack(trace, A, B, d, k) {
  const pairs = [];
  let x = A.length, y = B.length;
  for (; d > 0; d--) {
    const snap = trace[d], at = (kk) => snap[kk + d + 1];
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const pk = down ? k + 1 : k - 1;
    const px = at(pk), py = px - pk;
    const sx = down ? px : px + 1;
    while (x > sx && y > sx - k) { x--; y--; pairs.push([x, y]); }
    x = px;
    y = py;
    k = pk;
  }
  while (x > 0 && y > 0) { x--; y--; pairs.push([x, y]); }
  return pairs.reverse();
}

// The diff of two token arrays one token at a time: ["same", i, j] (A[i]
// is B[j]), ["del", i, -1] (only in A), ["add", -1, j] (only in B), in
// order. The common head and tail are matched first, so an edit to one
// place of a long text costs that place; the middle goes through the LCS
// table, or Myers' diff where it is too large for the table. With `tail`
// false only the head is matched first and the rest is read from the
// start, the word diff's way (`wordDiff`, `matched`); where Myers' diff
// gives up on that rest (past MAX_STEPS), the tail is matched first after
// all, so a thousand words pasted into a long block are all it adds, the
// words after them kept.
function diffIndices(A, B, { tail: trimTail = true } = {}) {
  const n = A.length, m = B.length;
  let head = 0;
  while (head < n && head < m && A[head] === B[head]) head++;
  let tail = 0;
  while (trimTail && tail < n - head && tail < m - head && A[n - 1 - tail] === B[m - 1 - tail]) tail++;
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
  } else {
    const pairs = matches(a, b);
    // past MAX_STEPS, the common tail is still kept
    if (!pairs && !trimTail) return diffIndices(A, B);
    for (const [x, y] of pairs || []) {
      for (; i < x; i++) ops.push(["del", head + i, -1]);
      for (; j < y; j++) ops.push(["add", -1, head + j]);
      ops.push(["same", head + i++, head + j++]);
    }
  }
  for (; i < a.length; i++) ops.push(["del", head + i, -1]);
  for (; j < b.length; j++) ops.push(["add", -1, head + j]);
  for (let k = 0; k < tail; k++) ops.push(["same", n - tail + k, m - tail + k]);
  return ops;
}

// diffIndices' ops as runs, in order: {same, a: [from, to], b: [from, to]},
// a stretch both kept (A's range is B's) or a change, what went from A and
// what came from B (one side may be empty). `options` as diffIndices
// takes them.
export function diffRuns(A, B, options) {
  const runs = [];
  let i = 0, j = 0;
  for (const [tag] of diffIndices(A, B, options)) {
    const same = tag === "same";
    let run = runs[runs.length - 1];
    if (!run || run.same !== same) runs.push(run = { same, a: [i, i], b: [j, j] });
    if (tag !== "add") run.a[1] = ++i;
    if (tag !== "del") run.b[1] = ++j;
  }
  return runs;
}

// A git-style word diff from `a` to `b`: runs tagged "same", "del" (only
// in a) and "add" (only in b), whitespace kept, a change's "del" before
// its "add". The common tail is not matched first (diffIndices' `tail`),
// so a text that is the start of the other, changed, ends in what the
// other has past it, added, even where the other ends in its last word:
// a quote cut short (pdf/highlightReview.js quoteDiff's `clipped`, which
// cuts the other short enough that Myers' diff never gives up on it).
export function wordDiff(a, b) {
  const A = tokens(a), B = tokens(b);
  const out = [];
  const push = (text, tag) => { if (text) out.push({ text, tag }); };
  for (const run of diffRuns(A, B, { tail: false })) {
    push(A.slice(...run.a).join(""), run.same ? "same" : "del");
    if (!run.same) push(B.slice(...run.b).join(""), "add");
  }
  return out;
}

// For every token of `a`, whether the word diff with `b` keeps it (read
// from the start, as `wordDiff`): which side wrote each word of a conflict
// card's merged text (MergeResolver.jsx).
export function matched(a, b) {
  const out = new Array(a.length).fill(false);
  for (const run of diffRuns(a, b, { tail: false })) if (run.same) out.fill(true, ...run.a);
  return out;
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
