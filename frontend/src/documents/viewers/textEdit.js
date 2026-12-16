// The pure half of the code view's editing (docs/dev/documents.md "Editing
// a work folder's text file"): how a new version of the file becomes a
// change of the text shown, how a version that arrived is laid under the
// typing not saved yet, which undo steps can cross that boundary, and
// when the typing is saved. The save owner
// (documents/textSessions.js) and the viewer (TextViewer.jsx) use it; no
// React and no DOM here, so tests/textEdit.test.mjs runs it in node.
//
// A version that arrives (another program's save, an agent's turn, a
// Reject, another member's save) is the change from the text the view had
// to the new one: a line diff (Myers', over whole lines with their breaks),
// each changed run then narrowed to the characters that differ by their
// common head and tail, so a word changed in a line is a change of that
// word, and a change on another line of it can be laid beside it. Both
// sides are diffed against the same base, independent of whether the
// person replaced a range or typed into it in several steps.
import { Annotation, ChangeSet, Compartment, StateField, Text, Transaction } from "@codemirror/state";
import { history, isolateHistory, redoDepth } from "@codemirror/commands";
import { characterEnd, characterStart } from "../../shared/lib/wordDiff.js";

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

// The comparison is between two complete results. Each already contains
// the edits that both versions can keep. Choosing a side for each line
// run is enough to produce the final text, including its last newline.
export function compareLines(mine, theirs) {
  const a = mine.toJSON(), b = theirs.toJSON();
  return { a, b, runs: lineRuns(a, b) };
}

export function resolveLines({ a, b, runs }, choices) {
  const lines = [];
  let at = 0;
  for (const [n, [i, end, j, last]] of runs.entries()) {
    if (typeof choices[n] !== "boolean") return null;
    for (; at < i; at++) lines.push(a[at]);
    if (choices[n]) {
      for (let k = j; k < last; k++) lines.push(b[k]);
    } else {
      for (let k = i; k < end; k++) lines.push(a[k]);
    }
    at = end;
  }
  for (; at < a.length; at++) lines.push(a[at]);
  return Text.of(lines.length ? lines : [""]);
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

// Narrow a replacement to the part that actually changed. Undo can leave
// a replacement of a range by itself, even beside other real edits.
// Keep a Unicode surrogate pair together when two symbols share a half.
const splitsPair = (s, i) => i > 0 && i < s.length && s.charCodeAt(i - 1) >= 0xd800 && s.charCodeAt(i - 1) <= 0xdbff
  && s.charCodeAt(i) >= 0xdc00 && s.charCodeAt(i) <= 0xdfff;
function replacement(from, old, insert) {
  if (old === insert) return null;
  const most = Math.min(old.length, insert.length);
  let h = 0, t = 0;
  while (h < most && old.charCodeAt(h) === insert.charCodeAt(h)) h++;
  if (splitsPair(old, h) || splitsPair(insert, h)) h--;
  while (t < most - h && old.charCodeAt(old.length - 1 - t) === insert.charCodeAt(insert.length - 1 - t)) t++;
  if (splitsPair(old, old.length - t) || splitsPair(insert, insert.length - t)) t--;
  return { from: from + h, to: from + old.length - t, insert: insert.slice(h, insert.length - t) };
}

// The part of a comparison's line `text` that differs from the other
// side's line `peer` (FileComparison.jsx marks it): [from, to) of `text`,
// whole characters as a reader counts them; null for none.
export function changedSpan(text, peer) {
  const edit = peer == null ? null : replacement(0, peer, text);
  return edit && [characterStart(text, edit.from), characterEnd(text, edit.from + edit.insert.length)];
}

// Line breaks and repeated lines can hide the same edit in two different
// runs. For example, adding a blank line to a block of blank lines can
// match at either end. Include every possible placement in the comparison,
// but keep the actual change as small as possible for selection mapping.
function touchedLines(a, b, [i, end, j, last]) {
  let back = 0, ahead = 0;
  while (back < i && back < j && a[end - back - 1] === b[last - back - 1]) back++;
  while (end + ahead < a.length && last + ahead < b.length && a[i + ahead] === b[j + ahead]) ahead++;
  return { first: i - back, end: end + ahead };
}

// A line diff narrowed to the characters that differ, on CodeMirror's LF
// text. A version that arrived often changes only a handful of lines.
function editsBetween(x, y, merging = false) {
  if (x === y) return [];
  const pa = partsOf(x), pb = partsOf(y);
  const specs = [];
  for (const run of lineRuns(pa.parts, pb.parts)) {
    const [i, i2, j, j2] = run;
    const from = pa.starts[i];
    const edit = replacement(from, x.slice(from, pa.starts[i2]), y.slice(pb.starts[j], pb.starts[j2]));
    if (!edit) continue;
    if (merging) {
      edit.lines = touchedLines(pa.parts, pb.parts, run);
      edit.word = i2 - i === 1 && j2 - j === 1 && edit.to - edit.from === edit.insert.length &&
        !/\s/.test(edit.insert + x.slice(edit.from, edit.to));
    }
    specs.push(edit);
  }
  return specs;
}

export function changesBetween(a, b) {
  if (a === b) return ChangeSet.empty(textOf(a).length);
  const x = textOf(a).toString(), y = textOf(b).toString();
  return ChangeSet.of(editsBetween(x, y), x.length);
}

// Map one side's independent edits over all of the other side's edits,
// shared ones included, so the result applies to the other side's text.
const onto = (edits, other, n) => ChangeSet.of(edits.filter((e) => !e.skip), n).map(ChangeSet.of(other, n));

// Require a whole unchanged line between edits. The editor also supports
// two separate words on one line when neither replacement moves a word
// boundary or shifts the other word's position.
function independent(x, y, original) {
  if (x.lines.end < y.lines.first || y.lines.end < x.lines.first) return true;
  if (!x.word || !y.word || x.lines.first !== y.lines.first) return false;
  const [left, right] = x.from < y.from ? [x, y] : [y, x];
  return left.to < right.from && /\s/.test(original.slice(left.to, right.from));
}

// All three inputs are CodeMirror Text values. On conflict each candidate
// keeps the other side's independent changes. The two results agree when
// there is no conflict.
export function rebase(base, remote, local) {
  const empty = { remote: ChangeSet.empty(local.length), local: ChangeSet.empty(remote.length) };
  if (remote.eq(local)) return { conflict: false, ...empty };
  const original = base.toString();
  const a = editsBetween(original, remote.toString(), true), b = editsBetween(original, local.toString(), true);
  // Remove shared edits from consideration first. Adjacent changes on
  // either side cannot turn an identical edit into a second insertion.
  const byStart = new Map(a.map((x) => [x.from, x]));
  for (const y of b) {
    const x = byStart.get(y.from);
    if (x && x.to === y.to && x.insert === y.insert) x.skip = y.skip = true;
  }
  const left = a.filter((x) => !x.skip), right = b.filter((x) => !x.skip);
  // Repeated lines can extend one run across several on the other side.
  // Check every pair of remaining runs, bounded by the diff's MAX_STEPS.
  let conflict = false;
  for (const x of left) {
    for (const y of right) {
      if (!independent(x, y, original)) x.skip = y.skip = conflict = true;
    }
  }
  return { conflict, remote: onto(a, b, original.length), local: onto(b, a, original.length) };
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

// Transactions from the session have already changed its document. A
// restored draft is a local undo step. Other incoming edits are never
// undone here, even if they came from another view in the same window.
export const sessionEdit = Annotation.define();
const historySlot = new Compartment();

// Bound the part of the current document that a local Undo can touch.
// Use a single conservative interval including zero-width deletions.
// This stays constant in size regardless of the length of the session.
const editedRange = StateField.define({
  create: () => null,
  update(range, tr) {
    if (!tr.docChanged) return range;
    let from = range ? tr.changes.mapPos(range.from, -1) : Infinity;
    let to = range ? tr.changes.mapPos(range.to, 1) : -1;
    if (!tr.annotation(Transaction.remote)) {
      tr.changes.iterChangedRanges((_a, _b, start, end) => {
        from = Math.min(from, start);
        to = Math.max(to, end);
      });
    }
    return to < 0 ? null : { from, to };
  },
});
const historyExtensions = [history(), editedRange];
export const fileHistory = historySlot.of(historyExtensions);

function touchesHistory(tr) {
  const state = tr.startState;
  const range = state.field(editedRange, false);
  if (!range) return false;
  if (redoDepth(state)) return true;
  const low = state.doc.lineAt(range.from), high = state.doc.lineAt(range.to);
  if (tr.changes.touchesRange(low.from, high.to)) return true;

  // Restoring a deleted line among identical lines can look like an
  // insertion far from the deletion. Check all equivalent placements.
  let structural = false;
  tr.changes.iterChanges((from, to, _c, _d, text) => {
    if (text.lines > 1 || state.doc.lineAt(from).to < to) structural = true;
  });
  if (!structural) return false;
  const a = state.doc.toJSON(), b = tr.newDoc.toJSON();
  return lineRuns(a, b).some((run) => {
    const { first, end } = touchedLines(a, b, run);
    return first < high.number && end >= low.number - 1;
  });
}

export function receiveText(view, changes, { draft = false } = {}) {
  if (changes.empty) return;
  const annotations = [sessionEdit.of(true), isolateHistory.of("full")];
  if (!draft) annotations.push(Transaction.remote.of(true), Transaction.addToHistory.of(false));
  const tr = view.state.update({ changes, annotations });
  // CodeMirror maps existing history and selections through the change.
  // If that would replay a deletion against an incoming replacement,
  // rebuild the compartment. Reconfiguring history in place keeps it.
  const reset = !draft && touchesHistory(tr);
  view.dispatch(tr);
  if (reset) {
    view.dispatch({ effects: historySlot.reconfigure([]) });
    view.dispatch({ effects: historySlot.reconfigure(historyExtensions) });
  }
}
