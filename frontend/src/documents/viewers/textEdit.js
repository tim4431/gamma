// The pure half of the code view's editing (docs/dev/documents.md "Editing
// a work folder's text file"): how a new version of the file becomes a
// change of the text shown, how a version that arrived is laid under the
// typing not saved yet (the undo history starting afresh after it), and
// when the typing is saved. The save owner
// (documents/textSessions.js) and the viewer (TextViewer.jsx) use it; no
// React and no DOM here, so tests/textEdit.test.mjs runs it in node.
//
// A version that arrives (another program's save, an agent's turn, a
// Reject, another member's save) is the change from the text the view had
// to the new one: a line diff (Myers', over whole lines with their breaks),
// each changed run then narrowed to the characters that differ by their
// common head and tail, so a word changed in a line is a change of that
// word, and a change on another line of it can be laid beside it. The
// typing is CodeMirror's own changes, composed; the two are laid one over
// the other with ChangeSet.map (`rebase`), the person's own first where
// both insert at one place.
import { ChangeSet, Compartment, Text } from "@codemirror/state";
import { history } from "@codemirror/commands";

// A text as CodeMirror holds it: its lines split at \r\n, \r or \n (the
// view's own rule), so a file saved with CRLF and the view's text compare
// line for line.
export function textOf(text) {
  if (text instanceof Text) return text;
  return Text.of(String(text ?? "").split(/\r\n?|\n/));
}

// The lines of `text` (a string joined by \n) with their breaks, the last
// one without, and where each starts: {parts, starts}, `starts` one longer
// than `parts`, its last the text's length.
function partsOf(text) {
  const parts = [], starts = [0];
  let at = 0;
  for (;;) {
    const nl = text.indexOf("\n", at);
    if (nl < 0) { parts.push(text.slice(at)); starts.push(text.length); return { parts, starts }; }
    parts.push(text.slice(at, nl + 1));
    at = nl + 1;
    starts.push(at);
  }
}

// Past this many steps of Myers' diff (lines changed, roughly) the middle
// between the common head and tail goes out and comes in whole: a file
// rewritten end to end, which no rebase keeps apart anyway.
const MAX_STEPS = 2000;

// The runs that differ between line arrays `a` and `b`: [[i, i2, j, j2]],
// a[i..i2) replaced by b[j..j2), in order, between them lines that are the
// same. Myers' O(ND) diff on what is left once the common head and tail
// are matched; past MAX_STEPS, that middle as one run.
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

// The lines `A` and `B` keep in common, as [i, j] pairs in order (Myers'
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

// The change from text `a` to text `b` (strings or CodeMirror Texts), as a
// CodeMirror ChangeSet on `a`: the lines that differ (`lineRuns`, each line
// with its break, so the last line's missing break is a difference of its
// own), each run narrowed to the characters that differ.
export function changesBetween(a, b) {
  const x = textOf(a).toString(), y = textOf(b).toString();
  if (x === y) return ChangeSet.empty(x.length);
  const pa = partsOf(x), pb = partsOf(y);
  const specs = [];
  for (const [i, i2, j, j2] of lineRuns(pa.parts, pb.parts)) {
    let from = pa.starts[i], to = pa.starts[i2];
    let ins = y.slice(pb.starts[j], pb.starts[j2]);
    const old = x.slice(from, to);
    const most = Math.min(old.length, ins.length);
    let h = 0;
    while (h < most && old.charCodeAt(h) === ins.charCodeAt(h)) h++;
    let t = 0;
    while (t < most - h && old.charCodeAt(old.length - 1 - t) === ins.charCodeAt(ins.length - 1 - t)) t++;
    ins = ins.slice(h, ins.length - t);
    from += h;
    to -= t;
    if (from < to || ins) specs.push({ from, to, insert: ins });
  }
  return ChangeSet.of(specs, x.length);
}

// A version that arrived (`remote`, a ChangeSet from the base to it) laid
// under the typing since that base (`local`, from the base to the text
// shown): {remote, local}, `remote` now on the text shown (what the view
// is given) and `local` now on the new version (the typing left to save).
// The person's own insertion goes first where both insert at one place.
export function rebase(remote, local) {
  return { remote: remote.map(local), local: local.map(remote, true) };
}

// The text an input's places are measured on: its `base` while it carries
// the typing since (`local`, from `base` to `doc`), else `doc` itself.
export function onBase(doc, { base = null, local = null } = {}) {
  return base && local && !local.empty && local.length === base.length && local.newLength === doc.length ? base : doc;
}

// When the typing is saved: SAVE_IDLE_MS after the last edit, and at most
// SAVE_MOST_MS after the first edit not saved while typing goes on.
export const SAVE_IDLE_MS = 1500;
export const SAVE_MOST_MS = 10000;
// When an agent at work in the folder holds the file, the save is tried
// again this often.
export const AGENT_RETRY_MS = 3000;

// The time (ms, on the clock of `now`) the save is due: {first, last} the
// first edit not saved and the latest; Infinity for nothing to save.
export function saveDue({ first = 0, last = 0 } = {}) {
  if (!first) return Infinity;
  return Math.min(last + SAVE_IDLE_MS, first + SAVE_MOST_MS);
}

// The editing view's undo history, in a compartment so that a version that
// arrived starts it afresh (editor/BlockCmEditor.jsx's rule for a text
// replaced from outside): the history would map the person's edits through
// it and an undo then invert them, so after a Reject that put back the
// lines they deleted, Ctrl+Z would put them back a second time.
export const fileHistory = new Compartment();
// The two transactions that empty the history: taken out, then put back
// (one reconfigure to a new history() would keep its field's state).
export const freshHistory = () => [{ effects: fileHistory.reconfigure([]) }, { effects: fileHistory.reconfigure(history()) }];
