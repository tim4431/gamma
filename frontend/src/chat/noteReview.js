// The page's suggestions as one store every surface reads, in the words of
// a diff, and the account's way of taking edits (Overleaf's Editing /
// Reviewing, Word's Track Changes).
//
// - The mode (`reviewing`, the account pref "ai-review"): in Editing (false,
//   the default) an AI edit goes through as the permissions say, asking
//   first where they ask (on the chat's approval card, or in an
//   assistant's own question over MCP, as the connection's switch says),
//   and is journaled kept, and the person's own edits go through as they
//   are. Reviewing (true) makes an AI edit that can be drawn where it lands
//   (a note written, added, moved or deleted, a highlight, a drawing, a
//   text box, a picture, a page of paper) at once, without asking, as a
//   suggestion: journaled open, until it is accepted or rejected; and every
//   edit the person makes on a page is written at once and journaled as
//   their own suggestion, many saves of their work on one block one
//   suggestion. The server reads the same pref (gamma/agent_changes.py
//   reviewing; gamma/change_tracking.py) for each batch; editor/ReviewMode.jsx
//   switches it, and another tab's or device's switch is heard
//   (`loadMode` on the window event gamma:review-mode).
// - Suggestions: the server's journal (gamma/agent_changes.py,
//   /api/ai/changes) holds every change an agent made, Gamma AI's in the
//   chat and an assistant's over MCP, and every tracked edit of a person's;
//   a page's open ones (`pages`), anyone's, each naming its author, are read
//   while something on screen draws the page (`watch`: its notes' header,
//   its PDF pages and pages of paper, a tab group's view of it), whether or
//   not its notes show, and again on the server's nudge (the window event
//   gamma:ai-changes), one read at a time; the rows a batch of edits made or
//   changed come with its answer and with its fan-out to the page's other
//   tabs (`merge`, before its text lands), and a reply's suggestion on a
//   page on screen is drawn at once as it lands in this tab (`landed`).
//   Each is drawn where it landed until it is decided, however the mode
//   stands since: an edit as tracked changes, a new note as new, a deleted
//   note struck through at its old place, a move tinted
//   (editor/BlockTree.jsx), a placed block framed on its PDF page or page
//   of paper, one deleted as a ghost at its old place
//   (markup/ReviewLayer.jsx), the strokes a drawing gained and lost tinted
//   and faded (ink/InkLayer.jsx), each with Accept and Reject
//   (editor/ReviewButtons.jsx) where the viewer may decide them. Accept
//   keeps it in the journal, Reject undoes it; either way it goes from here.
// - Shown (`shown`): a press on a change's row in the chat shows that one
//   change where it landed, from the reply's own record, until it is
//   hidden (Esc, a press outside it, its Hide) or decided; one at a time. A
//   suggestion is drawn already: the press lands on it.
//
// Several edits of one block in a row are one change, from the text before
// the first to the text after the last, naming every author whose steps it
// holds. `states` holds what was decided about each change this tab has
// heard of ("open", "kept", "undone"), for the reply's rows; one not known
// yet is read in a batch (`useChangeState`).
import { useEffect, useRef, useSyncExternalStore } from "react";
import { normalizePicture, turnedBox } from "../markup/picture.js";
import { normalizeTextBox } from "../markup/textBox.js";
import { t } from "../shared/i18n/i18n.js";
import { makeId, sameJson } from "../shared/model/blockModel.js";
import { isYou } from "./agents.js";

const OPEN = "open";
const KEPT = "kept";
const UNDONE = "undone";
export const CHANGE_STATES = { OPEN, KEPT, UNDONE };
// Whether an action's change was taken back: the journal's word (`state`,
// "" while unknown or no longer held), else the mark its conversation
// saved.
export const isUndone = (action, state) => (state ? state === UNDONE : !!action?.reverted);
const EMPTY = [];

// pages: page id → its suggestions' journal rows, oldest first (each with
// `change_id`); shown: the change shown from a reply's row ({blockId, ids,
// rows}) while it shows, or null; changes: block id → the change it draws
// (`chains`); refusals: block id → {text, force, diff} of the Reject or the
// Accept that stopped there; reviewing: the account's mode.
let snapshot = {
  pages: new Map(), shown: null, changes: new Map(), states: new Map(), refusals: new Map(), reviewing: false,
};
// The clock a failed read waits by; a test hands its own.
const SYSTEM_CLOCK = { now: () => Date.now() };
let clock = SYSTEM_CLOCK;
const listeners = new Set();
// The requests: `(path, init)` → the answer, throwing the API's error (its
// `status` and `data`). The app hands its own (app/App.jsx, apiJson), as a
// test does; none before then.
let request = () => Promise.reject(new Error("The review is not connected"));
const send = (method, path, body) => request(path, { method, headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body) });
const post = (path, body) => send("POST", path, body);
const changePath = (id) => `/ai/changes/${encodeURIComponent(id)}`;

function set(next) {
  snapshot = next;
  hearHides(!!next.shown);
  for (const listener of listeners) listener();
}

// While a change shown from a reply's row shows, Esc or a press outside it
// hides it, wherever it is drawn (a note's row, a deleted note's struck
// row, a frame on a PDF page or a page of paper, with the notes shown or
// not): one listener on the document while one shows (none where there is
// no document: node). What draws it carries `data-review-shown`; a press
// within the box of one counts as on it (a frame takes no pointer, the page
// under it does), and every change's buttons (`.reviewBtns`) keep their
// presses.
const SHOWN_ATTR = "data-review-shown";
let hides = null;
const within = (el, x, y) => {
  const r = el.getBoundingClientRect();
  return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
};
function onHideKey(e) {
  if (e.key === "Escape") noteReview.hide();
}
function onHidePress(e) {
  if (e.target?.closest?.(`.reviewBtns, [${SHOWN_ATTR}]`)) return;
  if ([...(hides?.querySelectorAll(`[${SHOWN_ATTR}]`) || [])].some((el) => within(el, e.clientX, e.clientY))) return;
  noteReview.hide();
}
function hearHides(on) {
  const target = on && typeof document !== "undefined" && typeof document.addEventListener === "function" ? document : null;
  if (target === hides) return;
  hides?.removeEventListener("keydown", onHideKey);
  hides?.removeEventListener("pointerdown", onHidePress);
  target?.addEventListener("keydown", onHideKey);
  target?.addEventListener("pointerdown", onHidePress);
  hides = target;
}
// The attribute what draws the shown change carries, so a press on it keeps
// it shown: spread on its element (none for a suggestion).
export const shownMark = (change) => (change?.shown ? { [SHOWN_ATTR]: "" } : null);

// The tools whose changes the notes draw, each with the kind its action
// is (a note written, added, moved or deleted), and those that put
// something on a page as a block of its own (a drawing, a text box, a
// picture, a page of paper, a highlight), whose change is the block itself,
// drawn as it is, not a text. A person's tracked edit names its block's
// tool alike (gamma/change_tracking.py): a text box's text edited is
// add_text_box's `edit`, a picture moved place_picture's `props`.
const NOTE_TOOLS = { edit_block: "edit", create_block: "create", move_block: "move", delete_block: "delete" };
const OBJECT_TOOLS = new Set(["draw", "add_text_box", "place_picture", "add_sheet", "highlight"]);
// A change to a work folder's text file, from a local agent or another app
// (gamma/file_changes.py): one hunk of its lines, which the code view draws
// (documents/viewers/textDiff.js). No block holds it: it is a change of its
// own, keyed by its change id (`fileKey`).
const FILE_TOOL = "edit_file";
export const fileKey = (id) => `file:${id}`;
// The kinds a journal row is taken back by (gamma/agent_changes.py KINDS)
// that draw: `props` a change of an existing block's properties
// ({before, after}: each key's value before and after).
const DRAWN_KINDS = new Set(["edit", "create", "move", "delete", "props"]);
// A change's kind: its journal row's, else (a reply's action, which names
// its tool's own: a highlight's "highlight") its tool's; "" for a tool no
// note draws.
export function changeKind(a) {
  if (a?.tool === FILE_TOOL) return a.kind === "file" ? "file" : "";
  if (!a || (!NOTE_TOOLS[a.tool] && !OBJECT_TOOLS.has(a.tool))) return "";
  return DRAWN_KINDS.has(a.kind) ? a.kind : NOTE_TOOLS[a.tool] || "create";
}
// A block row of a revert record (create_block's paste, delete_block's
// subtree: gamma/ai_tools/notes.py; a person's new block with what was
// made under it, gamma/change_tracking.py): [id, parent_id, position,
// content, properties], a parent before its children.
const blockRows = (rows) => (Array.isArray(rows) ? rows.filter((b) => Array.isArray(b) && typeof b[0] === "string") : EMPTY);
const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);
// A block row's properties (JSON as the record keeps them), {} for none.
function recordProps(row) {
  const raw = row?.[4];
  if (isObject(raw)) return raw;
  if (typeof raw !== "string" || !raw) return {};
  try {
    const props = JSON.parse(raw);
    return isObject(props) ? props : {};
  } catch {
    return {};
  }
}
// Whether properties are a placed block's: a drawing (its file), a text
// box, a picture, a page of paper, a highlight (its place on a PDF page).
const isPlaced = (p) => typeof p?.ink_url === "string" || isObject(p?.text_box) || isObject(p?.picture)
  || isObject(p?.sheet) || isObject(p?.pdf_position);

// What a change made to the notes, block by block, as a note draws it:
// [{blockId, pageId, type, before, after}], `type` "edit" (a text before and
// after), "add" (a new note's text), "move", "object" (a placed block made,
// or a block's properties changed: `placed` unless it is a note's), "file"
// (a hunk of a file's lines, keyed `fileKey`, with the `line` it starts at
// in the version `hash` the server measured it on, and `unplaced` the
// version it could not be measured on, when the file went past 1 MiB or
// stopped being UTF-8 since: gamma/file_changes.py settle; "" for none)
// or "delete" (the note that went, its text `before`, with its `parentId`, its sibling key `position`, how many
// notes went with it, `count`, and their ids, `under`); none for a read, a
// failure, a change that changed nothing, a deletion too large to record or
// a change of the library. Each row's is worked out once.
const partsOf = new WeakMap();
export function noteChanges(a) {
  if (!a || typeof a !== "object") return EMPTY;
  if (!partsOf.has(a)) partsOf.set(a, changesOf(a));
  return partsOf.get(a);
}
function changesOf(a) {
  const kind = changeKind(a);
  if (!kind || a.error || a.noop || a.reverted || !a.block_id || !isObject(a.revert)) return EMPTY;
  const at = { pageId: a.page_id || "" };
  const r = a.revert;
  const placed = OBJECT_TOOLS.has(a.tool);
  switch (kind) {
    case "edit":
      if (typeof r.before !== "string" || typeof r.after !== "string" || r.before === r.after) return EMPTY;
      return [{ ...at, blockId: a.block_id, type: "edit", before: r.before, after: r.after }];
    case "create":
      if (Array.isArray(r.blocks)) {
        // a paste, or a new block with what was made under it (a page of
        // paper and its drawings): each block it made, a placed one as itself
        return blockRows(r.blocks).map((row, i) => ({ ...at, blockId: row[0], before: "", after: row[3] || "",
          ...((i === 0 && placed) || isPlaced(recordProps(row)) ? { type: "object", placed: true } : { type: "add" }) }));
      }
      if (placed) return [{ ...at, blockId: a.block_id, type: "object", placed: true, before: "", after: "" }];
      return typeof r.after === "string" ? [{ ...at, blockId: a.block_id, type: "add", before: "", after: r.after }] : EMPTY;
    case "delete": {
      const [top, ...under] = blockRows(r.blocks);
      if (!top) return EMPTY;
      return [{ ...at, blockId: top[0], type: "delete", before: top[3] || "", after: "", parentId: top[1] || "",
        position: typeof top[2] === "string" ? top[2] : "", count: under.length, under: under.map((b) => b[0]) }];
    }
    case "move":
      return [{ ...at, blockId: a.block_id, type: "move", before: "", after: "" }];
    case "file": {
      const id = a.change_id || a.id;
      return id && typeof r.before === "string" && typeof r.after === "string"
        ? [{ ...at, blockId: fileKey(id), type: "file", line: Number(r.line) || 1, hash: String(r.hash || ""),
          unplaced: String(r.unplaced || ""), path: String(r.path || ""), before: r.before, after: r.after }] : EMPTY;
    }
    default: // props
      return isObject(r.after) || isObject(r.before)
        ? [{ ...at, blockId: a.block_id, type: "object", placed, before: "", after: "" }] : EMPTY;
  }
}

// Whether a change of a note is a text, drawn as one (`noteChanges`'s
// type: an edit, a new note's text).
const isTextChange = (type) => type === "edit" || type === "add";
// Whether a change draws a text in its note (a diff, or a new note's text
// all new): an edit, a new note, or a placed block's change a text step
// joined (`text`: a highlight's note typed in), from `before` to `after`.
export const drawsText = (change) => !!change && (isTextChange(change.type) || !!change.text);

const byAt = (x, y) => (x.at > y.at ? 1 : x.at < y.at ? -1 : 0);
// Who made a step: a person by username (`source` "person", `author`: ""
// for an account deleted since), {person}, else an agent by its stamp
// (gamma/agents.py stamp, which chat/agents.js stampLabel words; null when
// the step carries none), {stamp}.
const authorOf = (row) => (row.source === "person" ? { person: String(row.author || "") }
  : { stamp: row.agent?.name ? row.agent : null });
// An external edit has no known author. For an agent's file change, name
// every turn whose lines it holds (its record's `turns`).
function authorsOf(row) {
  if (row.source === "external") return [{ external: true }];
  const turns = row.tool === FILE_TOOL && Array.isArray(row.revert?.turns) ? row.revert.turns.filter((x) => x?.agent?.name) : [];
  return turns.length ? turns.map((x) => ({ stamp: x.agent })) : [authorOf(row)];
}
// A change with its `steps` (the rows, oldest first) summed up: `ids`
// (their change ids), its `state` (open while one step waits for review,
// else kept), `at` (when its latest step was made) and its `authors`
// (`authorOf` each step's, each once, in the order they first acted:
// chat/agents.js authorLabel words one).
function summed(change) {
  const authors = [], seen = new Set();
  for (const s of change.steps) {
    for (const author of authorsOf(s)) {
      const key = JSON.stringify(author);
      if (!seen.has(key)) { seen.add(key); authors.push(author); }
    }
  }
  return { ...change, ids: [...new Set(change.steps.map((s) => s.change_id))], authors,
    state: change.steps.some((s) => s.state === OPEN) ? OPEN : KEPT, at: change.steps[change.steps.length - 1]?.at || "" };
}

// `changes` with the row's changes added. A text change chains onto the
// block's change when it starts from the text that change left; a move or
// a placed block joins the block's change (its ids, so Reject takes it back
// too), as an edit of a placed block does: it stays that block, its text
// drawn with it (`text`), whichever came first. An edit after a move, or
// after a change of a note's properties, is drawn as the edit, the earlier
// ids kept. An edit that chains onto nothing (the block was typed in
// since) is drawn alone, the earlier steps that still wait for review kept
// in it, so Accept and Reject reach them. A deletion takes the block's
// change into it, and the changes of the notes that went with it, which no
// row draws now.
export function withChange(changes, row) {
  const parts = noteChanges(row);
  if (!parts.length) return changes;
  const next = new Map(changes);
  for (const c of parts) {
    const prev = next.get(c.blockId);
    next.delete(c.blockId);
    const step = (base, extra = {}) => summed({ ...base, ...extra, steps: [...base.steps, row] });
    if (c.type === "delete") {
      const inner = (c.under || EMPTY).flatMap((id) => {
        const gone = next.get(id);
        next.delete(id);
        return gone ? gone.steps : EMPTY;
      });
      next.set(c.blockId, summed({ ...prev, ...c, steps: [...(prev?.steps || EMPTY), ...inner, row].sort(byAt) }));
    } else if (prev && isTextChange(c.type) && isTextChange(prev.type) && prev.after === c.before) {
      // back where it started: nothing to draw, unless a step still waits
      const joined = step(prev, { after: c.after });
      if (prev.before !== c.after || joined.state === OPEN) next.set(c.blockId, joined);
    } else if (prev?.placed && isTextChange(c.type)) {
      const before = prev.text && prev.after === c.before ? prev.before : c.before;
      next.set(c.blockId, step(prev, { text: true, before, after: c.after }));
    } else if (prev && c.placed && isTextChange(prev.type)) {
      next.set(c.blockId, step(prev, { type: "object", placed: true, text: true }));
    } else if (prev && !isTextChange(c.type)) {
      next.set(c.blockId, step(prev, c.placed && prev.type === "object" ? { placed: true } : {}));
    } else if (prev && (prev.type === "move" || prev.type === "object")) {
      next.set(c.blockId, step(prev, { type: c.type, before: c.before, after: c.after }));
    } else {
      next.set(c.blockId, step({ ...c, steps: prev ? prev.steps.filter((s) => s.state === OPEN) : [] }));
    }
  }
  return next;
}

// Every page's suggestions as the blocks draw them, then the change shown
// from a reply's row (`shown: true`) on each block it changed (every note
// of a paste) that draws no suggestion. A block made under another in the
// same step (a paste's notes, an outline typed under a new note, a page of
// paper's drawings) whose change is all the other's names it (`topId`):
// that block carries their buttons, whose Reject takes them all back, and
// this one is drawn without.
function chains(pages, shown) {
  let changes = new Map();
  for (const rows of pages.values()) for (const row of rows) changes = withChange(changes, row);
  if (shown) {
    let own = new Map();
    for (const row of shown.rows) own = withChange(own, row);
    for (const [blockId, change] of own) if (!changes.has(blockId)) changes.set(blockId, { ...change, shown: true });
  }
  for (const [blockId, change] of changes) {
    if (change.type === "file") continue; // a hunk is its own, never a block's
    const tops = new Set(change.steps.map((s) => s.block_id));
    const [top] = tops;
    const head = tops.size === 1 && top !== blockId ? changes.get(top) : null;
    if (head && change.ids.every((id) => head.ids.includes(id))) changes.set(blockId, { ...change, topId: top });
  }
  return changes;
}

// The map as it was while the filter left nothing of it out, so a row that
// reads it renders nothing again.
const unchanged = (all, left) => (left.size === all.size ? all : left);

// `next` with its changes drawn again. Every path that changes what is
// drawn comes through here, so here the shown change goes once no block
// draws it (a suggestion is drawn there instead, or the journal holds it as
// one), and a refusal goes with its change.
function rebuilt(next) {
  const changes = chains(next.pages, next.shown);
  const shown = next.shown && [...changes.values()].some((c) => c.shown) ? next.shown : null;
  const refusals = unchanged(next.refusals, new Map([...next.refusals].filter(([blockId]) => changes.has(blockId))));
  return { ...next, shown, changes, refusals };
}

// `ids` were decided (`state`), or left by the server's word (unknown here:
// read again): no longer suggestions, and the shown change goes with them.
function settle(ids, state = "") {
  if (!ids.length) return;
  const gone = new Set(ids);
  const pages = new Map();
  for (const [page, rows] of snapshot.pages) pages.set(page, rows.filter((r) => !gone.has(r.change_id)));
  const states = new Map(snapshot.states);
  for (const id of ids) if (state) states.set(id, state); else states.delete(id);
  const shown = snapshot.shown?.ids.some((id) => gone.has(id)) ? null : snapshot.shown;
  set(rebuilt({ ...snapshot, pages, states, shown }));
}

// The ids whose state a row asked for, read together once the render is
// done; those being read now; and those whose read failed, each with when
// it may be read again (a brief outage is read again soon, a server that
// keeps failing is not asked on every render).
let wanted = new Set();
let reading = null;
const inflight = new Set();
const retryAt = new Map();
const RETRY_FIRST = 30000;
const RETRY_MOST = 300000;
let retryIn = RETRY_FIRST;
const unread = (id) => !snapshot.states.has(id) && !inflight.has(id) && !(retryAt.get(id) > clock.now());
function readStates() {
  const ids = [...wanted].filter(unread).slice(0, 500);
  wanted = new Set();
  reading = null;
  if (!ids.length) return;
  for (const id of ids) inflight.add(id);
  request(`/ai/changes?ids=${encodeURIComponent(ids.join(","))}`).then((answer) => {
    retryIn = RETRY_FIRST;
    const states = new Map(snapshot.states);
    // An id the journal no longer holds has no state to show: the row
    // then goes by the mark its conversation saved. One decided or read
    // with its page meanwhile keeps that newer word.
    for (const id of ids) {
      retryAt.delete(id);
      if (!states.has(id)) states.set(id, answer?.states?.[id] || "");
    }
    set({ ...snapshot, states });
  }, () => {
    const at = clock.now() + retryIn;
    retryIn = Math.min(retryIn * 2, RETRY_MOST);
    for (const id of ids) retryAt.set(id, at);
  }).finally(() => { for (const id of ids) inflight.delete(id); });
}

// The pages on screen, each with how many surfaces draw it (`watch`), and
// the pages whose last surface went in this task: dropped once it ends,
// unless one comes back meanwhile (a surface mounted again in the same
// render, a PDF's pages laid out anew), so their rows are not read again.
const watching = new Map();
const leaving = new Set();
// The window the server's nudges are heard on while a page is watched
// (none where there is no window: node).
let nudges = null;
function onNudge(e) {
  const pageId = e.detail?.pageId;
  if (pageId && watching.has(pageId)) noteReview.load(pageId);
}
function hearNudges(on) {
  const target = on && typeof window !== "undefined" && typeof window.addEventListener === "function" ? window : null;
  if (target === nudges) return;
  nudges?.removeEventListener("gamma:ai-changes", onNudge);
  target?.addEventListener("gamma:ai-changes", onNudge);
  nudges = target;
}
// The page reads on their way, one at a time per page: page id → {merges
// (the batches' rows `merge` took while it was out, laid over its answer,
// which may have been read before them), again (a nudge came meanwhile:
// one more read follows the answer, however many came), done (resolves
// once it and the read after it are in)}. A page dropped meanwhile leaves
// its answer.
const loads = new Map();
// The journal's rows as the store holds them: open, `change_id` their id.
const heldRows = (rows) => (Array.isArray(rows) ? rows : EMPTY).filter((r) => r?.id && (r.state || OPEN) === OPEN)
  .map((r) => ({ ...r, change_id: r.id, state: OPEN }));
// The ids a batch's `changes` took off the page: those it dropped (a step
// taken back to where it started, a block made and removed by its author)
// and those it closed ({id: "kept" | "undone"}).
const goneIn = (changes) => [...(Array.isArray(changes?.dropped) ? changes.dropped : EMPTY),
  ...Object.keys(isObject(changes?.closed) ? changes.closed : {})];
// A page's rows (oldest first) with a batch's `changes` laid over them:
// each row it made or changed in its place by `at` (a step folded into a
// row keeps the row's `at`), those it took off gone.
function mergedRows(rows, changes, pageId) {
  const off = new Set(goneIn(changes));
  const fresh = heldRows(changes?.rows).filter((r) => (r.page_id || pageId) === pageId && !off.has(r.change_id));
  const replaced = new Set(fresh.map((r) => r.change_id));
  return [...rows.filter((r) => !off.has(r.change_id) && !replaced.has(r.change_id)), ...fresh].sort(byAt);
}
// The mode's reads and writes: the newest read sent, the newest write sent
// and how many writes are on their way. A read's answer is left when a
// newer read was sent, or when a write was on its way as it was sent or
// was sent since (the server may have answered it before the write), so a
// switch is never undone by a read; a failed write puts the mode back
// unless a newer write was sent.
let modeRead = 0;
let modeWrite = 0;
let modeWriting = 0;
const MODE_PATH = "/prefs/ai-review";

// Where a surface is: a PDF page by its page and number, a page of paper
// by its id.
export const surfaceKey = (pageId, surface) => (typeof surface === "number" ? `${pageId}:${surface}` : String(surface || ""));
// The box a text box's or a picture's properties put it in on its surface,
// in the surface's points ([x0, y0, x1, y1]): a text box by its frame as
// stored, a picture by its frame turned (markup/picture.js turnedBox), each
// as its layer reads it (normalized); null for neither.
export function placedBox(props) {
  const box = normalizeTextBox(props?.text_box);
  if (box) return [box.x, box.y, box.x + box.w, box.y + box.h];
  const pic = normalizePicture(props?.picture);
  return pic ? turnedBox(pic) : null;
}
// Where a placed block sits on its surface, by its properties (`props`) on
// the page `pageId`, under `parent` (the page of paper one made on it is
// under, "" when not known): {surface (a `surfaceKey`), frame ([width,
// height] the box is measured in; null: the surface's own points), box
// ([x0, y0, x1, y1])}, and for a drawing `ink`, its file's URL. A
// highlight and a drawing on a PDF page by their position, a text box and
// a picture by `placedBox`, on a PDF page or on the page of paper they are
// under; a drawing on a page of paper by its file alone, `box` null (its
// strokes are in it); null for one that cannot be told so.
export function placedFrame(pageId, props, parent = "") {
  if (!isObject(props)) return null;
  const ink = typeof props.ink_url === "string" && props.ink_url ? { ink: props.ink_url } : null;
  const pos = props.pdf_position;
  const r = pos?.boundingRect;
  if (r && pos.pageNumber && pos.width && pos.height) {
    return { surface: surfaceKey(pageId, pos.pageNumber), frame: [pos.width, pos.height], box: [r.x1, r.y1, r.x2, r.y2], ...ink };
  }
  const surface = props.pdf_page ? surfaceKey(pageId, props.pdf_page) : String(parent || "");
  if (!surface) return null;
  if (typeof props.ink_url === "string") return ink ? { surface, frame: null, box: null, ...ink } : null;
  const box = placedBox(props);
  return box ? { surface, frame: null, box } : null;
}
// The properties a step left a placed block with, as its record keeps
// them: a new block's, a change of its properties' `after`.
const leftProps = (row) => (row?.kind === "props" ? row.revert?.after : row?.revert?.props);
// Where a placed block made or changed (a change of type "object") sits on
// its surface, from its revert record (`placedFrame`): a new block's
// properties and parent, a change of its properties' after, where that
// names its place (a highlight moved, a drawing redrawn on a PDF page).
// One whose record does not say (a text box moved: its frame names no
// surface; a recolour), and a drawing on a page of paper, are drawn from
// their blocks (markup/ReviewLayer.jsx): null.
export function objectFrame(row) {
  const r = row?.revert;
  if (!isObject(r)) return null;
  const at = row.kind === "props" ? placedFrame(row.page_id || "", r.after) : placedFrame(row.page_id || "", r.props, r.parent);
  return at?.box ? at : null;
}
// Where a placed block deleted sat (a change of type "delete" whose block
// was a drawing, a text box, a picture or a highlight), from the record of
// its subtree: `placedFrame` of its own row, under its parent; null for a
// note, or a page of paper (whose surface went with it).
function goneFrame(change) {
  const step = [...change.steps].reverse().find((s) => changeKind(s) === "delete" && s.block_id === change.blockId);
  const top = blockRows(step?.revert?.blocks)[0];
  const props = top ? recordProps(top) : null;
  return props && isPlaced(props) && !isObject(props.sheet) ? placedFrame(change.pageId, props, top[1]) : null;
}

// Where a deleted note's row goes among its parent's notes now (`list`, in
// order): before the first whose sibling key comes after its own, else
// last. A note with no key yet (made in this tab since) is passed over.
export function deletedAt(list, change) {
  const i = list.findIndex((b) => typeof b.position === "string" && b.position > change.position);
  return i < 0 ? list.length : i;
}

// Where a jump to a change lands (app/App.jsx landOnChange): its page
// (`pageId`) and the note to land on (`blockId`); for a deleted note, its
// struck row (`struck`, its id) under its parent (`blockId`, the page's
// root for a note at the top); for a text box or a picture on a PDF page,
// that page (`pdfPage`: such a block keeps no position on it; a
// highlight's and a drawing's are reached through their note). `change`:
// one the notes draw (`changes`'s), or a change's record (a reply's action,
// a journal row), whose first note it lands on. `key`: the change's own key
// (`changes`'s, a deleted note's too), which the review's cursor takes
// (chat/reviewOrder.js), never the block the landing reveals.
export function changeLanding(change) {
  const c = change?.steps ? change : { ...(noteChanges({ ...change, reverted: false })[0]
    || { pageId: change?.page_id || "", blockId: change?.block_id || "" }), steps: [change] };
  const key = c.blockId;
  if (c.type === "file") return { pageId: c.pageId, blockId: c.blockId, struck: "", pdfPage: 0, file: c.blockId, key };
  if (c.type === "delete") return { pageId: c.pageId, blockId: c.parentId || c.pageId, struck: c.blockId, pdfPage: 0, key };
  const props = c.type === "object" ? leftProps(c.steps[0]) : null;
  const placed = props && !props.pdf_position && (props.text_box || props.picture);
  return { pageId: c.pageId, blockId: c.blockId, struck: "", pdfPage: placed ? Number(props.pdf_page) || 0 : 0, key };
}

// The pages whose file a person edits in the code view, each with what
// saves the typing not saved yet (documents/textSessions.js): page id →
// the set of its flushes, each resolving once its typing is saved and
// throwing why it could not be. A decision on a hunk of a file is made on
// the version the server holds, so it waits for the page's save first,
// whichever surface asks (the hunk's pill, the code view's strip, the
// header's Accept all and Reject all, a turn's card, the folder's dialog):
// Accept and Reject never act on lines the person changed and has not
// saved. Each comes with a `reread`, which reads the disk again: a Reject,
// Undo or Redo writes the file, and the page may name no new version of it
// (put back before a round took the save it undoes).
const fileFlushes = new Map();
// The row the store holds for a change id, else null.
function heldRow(id) {
  for (const rows of snapshot.pages.values()) {
    const row = rows.find((r) => r.change_id === id);
    if (row) return row;
  }
  return null;
}
// Save the named pages and those of the file hunks in `ids`. A page
// decision names its page even before the first hunk exists. A failed
// save there stops the decision. For an unknown id (a card off screen)
// try the other pages too, ignoring their failures. Return each page
// saved with the ids it held before the save.
async function flushFiles(ids, pageIds = []) {
  const saved = new Map();
  if (!fileFlushes.size) return saved;
  const pages = new Set(pageIds);
  let unknown = false;
  for (const id of ids) {
    const row = heldRow(id);
    if (!row) unknown = true;
    else if (row.tool === FILE_TOOL) pages.add(row.page_id || "");
  }
  for (const [page, set] of [...fileFlushes]) {
    if (pages.has(page)) {
      const before = (snapshot.pages.get(page) || EMPTY).map((r) => r.change_id);
      for (const { flush } of [...set]) if (await flush()) saved.set(page, new Set(before));
    } else if (unknown) {
      for (const { flush } of [...set]) {
        try { await flush(); } catch { /* not this decision's file */ }
      }
    }
  }
  return saved;
}
// Read the saved pages again. Each open hunk has one row. Others may
// have made suggestions too while the save was on its way.
async function freshFileChanges(saved) {
  await Promise.all([...saved.keys()].map((page) => noteReview.load(page)));
  return [...saved].flatMap(([page, before]) => openFileChanges(page).filter((c) => !before.has(c.ids[0])));
}
const yourChange = (change) => change.authors.every(isYou);

// If a refused id went with the save, ask the person to decide again.
// Show the refusal by the new hunk when just one came in its place.
async function changedWithTyping(id, saved) {
  if (!saved.size) return null;
  const fresh = await freshFileChanges(saved);
  if (heldRow(id)) return null;
  const err = new Error(t("This suggestion changed with your typing: decide it again."));
  if (fresh.length === 1) err.blockId = fresh[0].blockId;
  return err;
}

// A page's decisions outlive its views and the typing histories those
// views may reset. Like the store itself they go with the tab on a switch
// of workspace. An older server never advertises reopen in a page read.
const logs = new Map(); // page id → {done, redo}, newest last
// One map per press still on its way: page id → depths at the press
// (null where none are needed). Two decisions can overlap on one page.
const pending = new Set();
function stepping(pageId) {
  for (const pages of pending) if (pages.has(pageId)) return true;
  return false;
}
const stepListeners = new Set();
let canReopen = false;
const noDepths = () => ({ file: { undo: 0, redo: 0 }, notes: { undo: 0, redo: 0 } });
let readDepths = noDepths;
function historyDepths(pageId) {
  const { file, notes } = readDepths(pageId);
  return { file: { ...file }, notes: { ...notes } };
}

// Old entries leaving a typing history lower the depth at every press
// that used it. A Reject's own reread can reset it before the step lands.
// A clear (Infinity) also empties the typing Redo stack.
function historyDropped(pageId, surface, count) {
  function lower(depths) {
    const depth = depths[surface];
    depth.undo = Math.max(0, depth.undo - count);
    if (count === Infinity) depth.redo = 0;
  }
  for (const [page, log] of logs) {
    if (pageId !== null && page !== pageId) continue;
    for (const step of log.done) lower(step.depths);
    for (const step of log.redo) lower(step.undoneDepths);
  }
  for (const pages of pending) {
    for (const [page, depths] of pages) if (depths && (pageId === null || page === pageId)) lower(depths);
  }
}

// One press, one step, even when only the first part of a batch went
// through. Take the depths at the press, before any file save. For a
// folder the server's first decided row names the page that owns the step.
// Pass `pageId` when the save may still make ids for this press.
async function withStep(ids, decision, force, run, pageId = "") {
  if (!canReopen || force || (!ids.length && !pageId) || (decision !== "keep" && decision !== "reject")) return run(null);
  const depths = new Map();
  if (pageId) depths.set(pageId, historyDepths(pageId));
  const unknown = new Set(ids);
  for (const [page, rows] of snapshot.pages) {
    for (const row of rows) {
      if (unknown.delete(row.change_id) && !depths.has(page)) depths.set(page, historyDepths(page));
    }
  }
  // For ids whose page we have yet to learn, include any open editor
  // whose rows are still on their way. Off screen both depths are zero.
  if (unknown.size) {
    for (const page of [...watching.keys(), ...fileFlushes.keys()]) {
      if (!depths.has(page)) depths.set(page, historyDepths(page));
    }
  }
  const decided = [];
  pending.add(depths);
  try {
    return await run(decided);
  } finally {
    if (pending.delete(depths) && decided.length) {
      const pageId = decided[0].pageId;
      const step = { id: makeId(), pageId, kind: decision === "keep" ? "accept" : "reject",
        decided, depths: depths.get(pageId) || noDepths() };
      if (!logs.has(pageId)) logs.set(pageId, { done: [], redo: [] });
      const log = logs.get(pageId);
      log.done.push(step);
      log.redo.length = 0;
      for (const listener of stepListeners) listener(step);
    }
  }
}

// Remember each record before posting: the server's nudge can take it
// out of the store before the answer arrives. A card or the folder dialog
// may name rows off screen by id alone. Read those as a card does, a few
// at a time. A missing record must not stop the decision itself.
async function readRow(id) {
  try {
    return (await request(changePath(id)))?.change;
  } catch {
    return null; // the decision has the last word
  }
}
const READ_TOGETHER = 8;
async function decisionRows(ids) {
  const rows = new Map(ids.map((id) => [id, heldRow(id)]));
  const missing = ids.filter((id) => !rows.get(id));
  for (let i = 0; i < missing.length; i += READ_TOGETHER) {
    await Promise.all(missing.slice(i, i + READ_TOGETHER).map(async (id) => rows.set(id, await readRow(id))));
  }
  return rows;
}
function decidedRow(changeId, answer, row) {
  return { changeId, stamp: answer.stamp, record: row?.revert,
    pageId: answer.page_id || row?.page_id || "", file: row?.tool === FILE_TOOL };
}

// A Reject can leave the file as it was (noop) and still decide the
// suggestion. Only the stamp says this request took it out of open.
const decisionBody = (decision, force = false) => (decision === "reject"
  ? { decision: "undo", open_only: true, force } : { decision, force });
async function decideOne(requested, decision, force, decided) {
  // Typing into your own hunk replaces its row. Follow it only when
  // just one new hunk is yours. Typing over someone else's keeps theirs.
  const before = fileFlushes.size ? heldRow(requested) : null;
  const own = before?.tool === FILE_TOOL && authorsOf(before).every(isYou);
  const saved = await flushFiles([requested]);
  let id = requested;
  if (saved.size && own) {
    const fresh = (await freshFileChanges(saved)).filter(yourChange);
    if (!heldRow(requested) && fresh.length === 1) id = fresh[0].ids[0];
  }
  const row = decided && (heldRow(id) || await readRow(id));
  const body = decisionBody(decision, force);
  let answer;
  try {
    answer = await post(changePath(id), body);
  } catch (err) {
    throw (await changedWithTyping(id, saved)) || err;
  }
  if (decided && answer?.stamp) decided.push(decidedRow(id, answer, row));
  settle([id], answer?.state || (body.decision === "undo" ? UNDONE : KEPT));
  if (decision !== "keep" && !answer?.noop) for (const { reread } of fileFlushes.get(answer?.page_id) || []) reread();
  return answer;
}

async function accept(list, decided) {
  if (!list.length) return true;
  if (list.length === 1) {
    const answer = await decideOne(list[0], "keep", false, decided);
    return !answer?.noop;
  }
  await flushFiles(list);
  // In requests of at most MAX_IDS, the server's limit. Settle what
  // was kept before one failed, then throw the failure.
  const done = new Set();
  let failed = null;
  for (let i = 0; i < list.length && !failed; i += MAX_IDS) {
    const ids = list.slice(i, i + MAX_IDS);
    const rows = decided && await decisionRows(ids);
    try {
      const answer = await post("/ai/changes/keep", { ids });
      for (const id of answer?.kept || []) {
        done.add(id);
        if (decided && answer.stamp) decided.push(decidedRow(id, answer, rows.get(id)));
      }
    } catch (err) {
      failed = { err, from: i };
    }
  }
  const asked = failed ? list.slice(0, failed.from) : list;
  const rest = asked.filter((id) => !done.has(id));
  const reread = [...snapshot.pages].filter(([, rows]) => rows.some((r) => rest.includes(r.change_id))).map(([page]) => page);
  settle([...done], KEPT);
  settle(rest);
  for (const pageId of reread) if (watching.has(pageId)) noteReview.load(pageId);
  if (failed) throw failed.err;
  return !rest.length;
}

async function decideNewestFirst(ids, decision, force, onStep, decided) {
  for (let i = ids.length - 1; i >= 0; i--) {
    const id = ids[i];
    onStep?.(id, ids.length - i);
    const answer = await decideOne(id, decision, force, decided);
    if (decision === "reject" && answer?.noop && !answer.stamp) return false;
  }
  return true;
}

// The press lists the changes and takes the typing depths. The save
// may replace a listed hunk or make the first one on the page.
function decidePage(pageId, decision, only, refused) {
  const matches = (c) => !only || only(c);
  const listed = pageChanges(pageId).filter(matches);
  const listedIds = [...new Set(listed.flatMap(waitingIds))];
  return withStep(listedIds, decision, false, async (decided) => {
    const saved = await flushFiles([], [pageId]);
    if (!saved.size) return decision === "keep" ? accept(listedIds, decided) : rejectNewestFirst(listed, refused, decided);

    const fresh = (await freshFileChanges(saved)).filter((c) => yourChange(c) && matches(c));
    const open = new Set((snapshot.pages.get(pageId) || EMPTY).map((r) => r.change_id));
    const ids = new Set([...listedIds.filter((id) => open.has(id)), ...fresh.flatMap(waitingIds)]);
    if (decision === "keep") return accept([...ids], decided);
    const remaining = listed.filter((c) => c.ids.some((id) => ids.has(id)));
    return rejectNewestFirst([...fresh, ...remaining], refused, decided, ids);
  }, pageId);
}

// Reject newest first, stopping at the first refusal.
async function rejectNewestFirst(changes, refused, decided, selected = null) {
  for (const change of [...changes].sort((a, b) => (b.at > a.at) - (b.at < a.at))) {
    const why = await rejectBlock(change.blockId, { refused }, decided, selected);
    if (why) return { change, why };
  }
  return null;
}

async function rejectBlock(blockId, { force = false, refused = failure }, decided, selected = null) {
  const change = snapshot.changes.get(blockId);
  if (!change || (selected && change.state !== OPEN)) return null;
  // Another person's edit may have joined a listed note during the save.
  const ids = selected ? change.ids.filter((id) => selected.has(id)) : change.ids;
  if (!ids.length) return null;
  noteReview.clearRefusal(blockId);
  try {
    if (change.state === OPEN) await decideNewestFirst(ids, "reject", force, null, decided);
    else await decideNewestFirst(ids, "undo", force, null, null);
    return null;
  } catch (err) {
    return refuse(err?.blockId || blockId, refused(err));
  }
}

const decidedSince = () => new Error(t("This suggestion was decided since."));

// The server measures a hunk again on reopen and on later saves. The
// edit is its before and after text, wherever those lines now stand.
function sameSuggestion(d) {
  const row = heldRow(d.changeId);
  if (!d.record || !row?.revert) return false;
  if (!d.file) return sameJson(row.revert, d.record);
  return row.tool === FILE_TOOL && row.revert.before === d.record.before && row.revert.after === d.record.after;
}

// Reopen in reverse decision order. Redo follows the original order,
// with each new stamp replacing the one its Undo used. A person's later
// typing can change a row without changing its id.
async function replay(step, log, depths) {
  const pages = new Set(depths.keys());
  const redoDepths = depths.get(step.pageId);
  const redo = !!redoDepths;
  const reject = step.kind === "reject";
  const written = new Set();
  const redone = [];
  try {
    for (const d of redo ? step.decided : [...step.decided].reverse()) {
      if (redo && !sameSuggestion(d)) {
        throw new Error(t("This suggestion changed since."));
      }
      const body = redo ? decisionBody(reject ? "reject" : "keep") : { decision: "reopen", stamp: d.stamp };
      const answer = await post(changePath(d.changeId), body);
      if (!pending.has(depths)) throw decidedSince();
      const page = answer.page_id || d.pageId;
      pages.add(page);
      if (redo ? !answer.stamp : answer.noop) {
        if (answer.state && answer.state !== OPEN) settle([d.changeId], answer.state);
        throw decidedSince();
      }
      if (redo) redone.push({ ...d, stamp: answer.stamp, pageId: page });
      if (reject && d.file && !answer.noop) written.add(page);
    }
    if (!redo) {
      step.undoneDepths = historyDepths(step.pageId);
      log.redo.push(step);
    }
  } finally {
    if (pending.has(depths)) {
      // The rows a partial Redo decided can be undone again.
      if (redone.length) {
        step.decided = redone;
        step.depths = redoDepths;
        depths.set(step.pageId, null); // now counted in done
        log.done.push(step);
        settle(redone.map((d) => d.changeId), reject ? UNDONE : KEPT);
      }
      const reads = [...pages].map((page) => noteReview.load(page));
      for (const page of written) for (const { reread } of fileFlushes.get(page) || EMPTY) reads.push(reread());
      await Promise.all(reads);
    }
  }
  // Undo Reject can put back different line endings. Take the file's
  // reopened record, keeping a note's whole record as it was decided.
  if (!redo) for (const d of step.decided) {
    if (d.file) d.record = heldRow(d.changeId)?.revert || d.record;
  }
}

// The notice can take a step from anywhere in the done list. A failed
// save leaves it there for another try. Once we start, a refusal uses
// it up, and what already went through stands.
async function stepDecision(step, redo) {
  if (!step) return { ok: false, error: decidedSince() };
  const log = logs.get(step.pageId);
  const from = redo ? log?.redo : log?.done;
  const depths = new Map([[step.pageId, null]]);
  for (const d of step.decided) depths.set(d.pageId, null);
  if ([...depths.keys()].some(stepping)) return { ok: false, busy: true };
  if (!from?.includes(step)) return { ok: false, error: decidedSince() };
  pending.add(depths);
  try {
    if (redo) depths.set(step.pageId, historyDepths(step.pageId));
    // The decided ids are gone from the store. Flush their pages
    // directly so flushFiles' best effort for unknown ids cannot pass
    // over a failed save on the very file we are about to write.
    for (const page of depths.keys()) {
      for (const { flush } of [...(fileFlushes.get(page) || EMPTY)]) await flush();
    }
    const index = from.indexOf(step);
    if (index < 0 || !pending.has(depths)) throw decidedSince(); // cleared during the save
    from.splice(index, 1);
    await replay(step, log, depths);
    return { ok: true };
  } catch (error) {
    return { ok: false, error };
  } finally {
    pending.delete(depths);
  }
}

export const noteReview = {
  subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  getSnapshot: () => snapshot,
  // What the surface `key` (a `surfaceKey`) draws by the changes' records
  // (useSurfaceChanges).
  onSurface: (key) => drawIndex().bySurface.get(key) || EMPTY,
  // The changes of the page's highlights (useHighlightChanges).
  highlightsOn: (pageId) => drawIndex().highlights.get(pageId) || EMPTY,
  // How the store reaches the server: `fn(path, init)` (app/App.jsx; tests).
  setRequest(fn) { request = fn; },
  // The page's typing histories at this instant, file and notes each
  // with {undo, redo}. A surface with no history lets the decision through.
  configureHistory({ depths = noDepths } = {}) { readDepths = depths; },
  // The notes share one history across pages (null); a file names its page.
  historyDropped,
  // Signing out can leave this tab open for another account. Forget
  // presses still on their way too, so their replies make no new step.
  forgetSteps() {
    logs.clear();
    pending.clear();
    canReopen = false;
  },
  onStep(listener) {
    stepListeners.add(listener);
    return () => stepListeners.delete(listener);
  },
  stepping,
  undoStep: (step) => stepDecision(step, false),
  redoStep: (step) => stepDecision(step, true),
  // Newer typing on the focused surface goes first. A reset of that
  // history lowers its depth, so the decision is still reachable.
  topStep(pageId, surface, redo = false) {
    const log = logs.get(pageId);
    if (!log) return null;
    const now = readDepths(pageId)[surface];
    while (log.redo.length && now.undo > log.redo.at(-1).undoneDepths[surface].undo) log.redo.pop();
    if (redo) {
      const step = log.redo.at(-1);
      return step && now.redo <= step.undoneDepths[surface].redo ? step : null;
    }
    const step = log.done.at(-1);
    return step && now.undo <= step.depths[surface].undo ? step : null;
  },
  // A code view edits the page's file: `flush()` saves its typing before
  // any decision on the page's file hunks (`flushFiles`), resolving true
  // when it saved some, false when clean. A failed save throws.
  // `reread()` reads the disk after a decision that wrote it.
  // Returns what to call when it goes.
  registerFileFlush(pageId, flush, reread = () => {}) {
    const editor = { flush, reread };
    if (!fileFlushes.has(pageId)) fileFlushes.set(pageId, new Set());
    fileFlushes.get(pageId).add(editor);
    return () => {
      const set = fileFlushes.get(pageId);
      set?.delete(editor);
      if (set && !set.size) fileFlushes.delete(pageId);
    };
  },
  // The clock a failed read waits by: {now} (tests); none, the system's again.
  setClock(next = SYSTEM_CLOCK) { clock = next; },
  // Something on screen draws the page's changes: the first to come reads
  // them, and while one stays they are read again on each of the server's
  // nudges about the page; once the last has gone they are dropped. Returns
  // what to call when it goes.
  watch(pageId) {
    if (!pageId) return () => {};
    const n = watching.get(pageId) || 0;
    watching.set(pageId, n + 1);
    hearNudges(true);
    if (!n && !leaving.delete(pageId)) noteReview.load(pageId);
    let on = true;
    return () => {
      if (!on) return;
      on = false;
      const left = (watching.get(pageId) || 1) - 1;
      if (left) { watching.set(pageId, left); return; }
      watching.delete(pageId);
      leaving.add(pageId);
      Promise.resolve().then(() => {
        if (!leaving.delete(pageId)) return; // watched again meanwhile
        noteReview.drop(pageId);
        if (!watching.size) hearNudges(false);
      });
    };
  },
  // The page's suggestions, read again (GET /api/ai/changes?page_id: its
  // open changes, anyone's, oldest first), one read at a time: asked while
  // one is out, one more follows its answer. Those that went since were
  // decided elsewhere: their states are read again too. Resolves once the
  // page's reads asked so far are in.
  load(pageId) {
    if (!pageId) return Promise.resolve();
    const out = loads.get(pageId);
    if (out) {
      out.again = true;
      return out.done;
    }
    const read = { merges: [], again: false, done: null };
    loads.set(pageId, read);
    read.done = (async () => {
      let answer = null;
      try {
        answer = await request(`/ai/changes?page_id=${encodeURIComponent(pageId)}`);
      } catch {
        // a viewer, the server away: nothing to draw
      }
      if (loads.get(pageId) !== read) return; // dropped meanwhile
      loads.delete(pageId);
      if (answer) {
        canReopen = answer.reopen === true;
        const rows = read.merges.reduce((held, changes) => mergedRows(held, changes, pageId), heldRows(answer.changes));
        const before = snapshot.pages.get(pageId) || [];
        const ids = new Set(rows.map((r) => r.change_id));
        const pages = new Map(snapshot.pages);
        if (rows.length) pages.set(pageId, rows); else pages.delete(pageId);
        const states = new Map(snapshot.states);
        for (const r of rows) states.set(r.change_id, OPEN);
        for (const r of before) if (!ids.has(r.change_id)) states.delete(r.change_id);
        set(rebuilt({ ...snapshot, pages, states }));
      }
      if (read.again) await noteReview.load(pageId);
    })();
    return read.done;
  },
  // A page left the screen: its suggestions are read again when it comes
  // back (a read on its way is left).
  drop(pageId) {
    loads.delete(pageId);
    if (!snapshot.pages.has(pageId)) return;
    const pages = new Map(snapshot.pages);
    pages.delete(pageId);
    set(rebuilt({ ...snapshot, pages }));
  },
  // A batch of edits on the page was answered or fanned out
  // (collaboration/collabSession.js onChanges, before its text lands):
  // `changes` the journal's rows it made or changed
  // (gamma/change_tracking.py: {rows, dropped, closed}), each drawn at once
  // on a page on screen, in its place by when it was made; those it
  // dropped go, and those it closed go as decided ({id: "kept" |
  // "undone"}). A read of the page on its way lays them over its answer.
  merge(pageId, changes) {
    if (!pageId || !isObject(changes)) return;
    const gone = goneIn(changes);
    const fresh = heldRows(changes.rows);
    if (!gone.length && !fresh.length) return;
    for (const read of loads.values()) read.merges.push(changes);
    const states = new Map(snapshot.states);
    for (const r of fresh) states.set(r.change_id, OPEN);
    for (const id of Array.isArray(changes.dropped) ? changes.dropped : EMPTY) states.delete(id);
    for (const [id, state] of Object.entries(isObject(changes.closed) ? changes.closed : {})) states.set(id, state === UNDONE ? UNDONE : KEPT);
    const pages = new Map(snapshot.pages);
    for (const page of new Set([...snapshot.pages.keys(), ...fresh.map((r) => r.page_id || pageId)])) {
      if (!watching.has(page) && !snapshot.pages.has(page)) continue; // off screen: read when it comes
      const rows = mergedRows(snapshot.pages.get(page) || EMPTY, changes, page);
      if (rows.length) pages.set(page, rows); else pages.delete(page);
    }
    const off = new Set(gone);
    const shown = snapshot.shown?.ids.some((id) => off.has(id)) ? null : snapshot.shown;
    set(rebuilt({ ...snapshot, pages, states, shown }));
  },
  // An action of a reply streaming in this tab landed (ChatDock): its state
  // is the journal's (`change_state`: "open" for a suggestion, else kept),
  // and a suggestion on a page on screen is drawn at once, before the
  // server's word comes, named by the stamp the action carries (Gamma AI's
  // when it carries none). One on a page off screen has its state alone:
  // the page reads its suggestions when it comes.
  landed(action) {
    const id = action?.change_id;
    if (!id) return;
    const state = action.change_state === OPEN ? OPEN : KEPT;
    const states = new Map(snapshot.states).set(id, state);
    const page = action.page_id || "";
    const rows = snapshot.pages.get(page) || [];
    if (state !== OPEN || !noteChanges(action).length || !watching.has(page) || rows.some((r) => r.change_id === id)) {
      set({ ...snapshot, states });
      return;
    }
    const pages = new Map(snapshot.pages);
    pages.set(page, [...rows, { ...action, id, change_id: id, state, at: new Date().toISOString(), source: "chat",
      agent: action.agent?.name ? action.agent : {} }]);
    set(rebuilt({ ...snapshot, pages, states }));
  },
  // A reply's row was pressed: show the change it names where it landed,
  // from the reply's own record; the change shown before goes. Returns the
  // block it is drawn on (its first note): a suggestion's, drawn already (or
  // once its page is read); "" for one undone (`isUndone`), which no longer
  // stands, or one no note draws.
  reveal(action) {
    const id = action?.change_id || "";
    if (isUndone(action, id ? snapshot.states.get(id) : "")) return "";
    const parts = noteChanges({ ...action, reverted: false });
    if (!parts.length) return "";
    const blockId = parts[0].blockId;
    const drawn = snapshot.changes.get(blockId);
    if (id && ((drawn && !drawn.shown && drawn.ids.includes(id)) || snapshot.states.get(id) === OPEN)) return blockId;
    const shown = { blockId, ids: id ? [id] : [], rows: [{ ...action, reverted: false, change_id: id, state: KEPT }] };
    set(rebuilt({ ...snapshot, shown }));
    return blockId;
  },
  // Stop showing the change shown from a reply's row.
  hide() {
    if (snapshot.shown) set(rebuilt({ ...snapshot, shown: null }));
  },
  // Accept changes (by id): kept in the journal, no longer suggestions. One
  // the server did not keep (undone or kept elsewhere meanwhile) is what
  // the journal says: its state is read again, and its page with it.
  // Returns false if the server skipped any of the requested ids.
  accept(ids) {
    return noteReview.decideMany(ids, "keep");
  },
  // Reject is only for a suggestion. If another editor accepted it since
  // it was shown, the server leaves it kept. An explicit Undo still works.
  decide(id, decision, { force = false } = {}) {
    return withStep([id], decision, force, (decided) => decideOne(id, decision, force, decided));
  },
  // Decisions from the folder, a file or a block use the ids shown to
  // the reviewer. Accept in batches, otherwise work newest first and
  // stop at the first refusal. A skipped suggestion means the list changed.
  decideMany(ids, decision, { force = false, onStep } = {}) {
    if (decision === "keep") {
      const list = [...new Set(ids)].filter(Boolean);
      return withStep(list, decision, force, (decided) => accept(list, decided));
    }
    return withStep(ids, decision, force, (decided) => decideNewestFirst(ids, decision, force, onStep, decided));
  },
  // A press on one edit still being typed in the code view. Take the
  // depths now, before `save` returns the hunks for that edit.
  decideTyping(pageId, decision, save, { refused } = {}) {
    return withStep([], decision, false, async (decided) => {
      const changes = await save();
      return decision === "keep" ? accept([...new Set(changes.flatMap(waitingIds))], decided)
        : rejectNewestFirst(changes, refused, decided);
    }, pageId);
  },
  // Accept a block's suggestion. Resolves to null, or to why it could not
  // (`failure`), which every surface drawing the block then shows by its
  // buttons, as a Reject's refusal.
  async acceptBlock(blockId) {
    const change = snapshot.changes.get(blockId);
    if (!change || change.state !== OPEN) return null;
    noteReview.clearRefusal(blockId);
    try {
      await noteReview.accept(waitingIds(change));
      return null;
    } catch (err) {
      return refuse(err?.blockId || blockId, failure(err));
    }
  },
  // Reject a block's change: its steps undone newest first. Resolves to
  // null, or to the refusal of the step that stopped (`refused(err)` words
  // it: {text, force, diff}; else `failure`), which the block's buttons
  // then show (the buttons of the hunk that came in its place, for one the
  // person's typing changed: `changedWithTyping`).
  rejectBlock(blockId, options = {}) {
    const change = snapshot.changes.get(blockId);
    return withStep(change?.ids || EMPTY, change?.state === OPEN ? "reject" : "undo", options.force,
      (decided) => rejectBlock(blockId, options, decided));
  },
  clearRefusal(blockId) {
    if (!snapshot.refusals.has(blockId)) return;
    const refusals = new Map(snapshot.refusals);
    refusals.delete(blockId);
    set({ ...snapshot, refusals });
  },
  // Decide the page's suggestions and what the save made of your typing.
  // The code view's strip uses `only` to choose file changes. Accept
  // returns true if all were kept. Reject returns {change, why} at the
  // first refusal, or null.
  acceptPage(pageId, { only = null } = {}) {
    return decidePage(pageId, "keep", only);
  },
  rejectPage(pageId, { refused, only = null } = {}) {
    return decidePage(pageId, "reject", only, refused);
  },
  // A row asked for a change's state: read with the others asked for now
  // (not again while it is being read, nor straight after a failed read).
  want(id) {
    if (!id || wanted.has(id) || !unread(id)) return;
    wanted.add(id);
    if (!reading) reading = Promise.resolve().then(readStates);
  },
  // The account's mode, read again (GET /api/prefs/ai-review: true is
  // Reviewing); the server away leaves it as last known, as does an answer
  // a write may have overtaken.
  async loadMode() {
    const seq = ++modeRead;
    const since = modeWriting ? -1 : modeWrite;
    let answer;
    try {
      answer = await request(MODE_PATH);
    } catch {
      return;
    }
    if (seq !== modeRead || modeWriting || since !== modeWrite) return;
    if ((answer?.value === true) !== snapshot.reviewing) set({ ...snapshot, reviewing: answer?.value === true });
  },
  // Switch the mode: shown at once, written to the account (PUT
  // /api/prefs/ai-review), and put back as it was when the write fails,
  // whose error it throws.
  async setReviewing(on) {
    const was = snapshot.reviewing;
    const seq = ++modeWrite;
    modeWriting += 1;
    set({ ...snapshot, reviewing: !!on });
    try {
      await send("PUT", MODE_PATH, { value: !!on });
    } catch (err) {
      if (seq === modeWrite) set({ ...snapshot, reviewing: was });
      throw err;
    } finally {
      modeWriting -= 1;
    }
  },
};

// The most ids one request names (gamma/agent_changes.py MAX_IDS).
const MAX_IDS = 500;
// The ids of a change's steps that wait for review: what its Accept keeps.
// The server keeps only those that wait, and one sent that it did not keep
// would be read again as if its state were unknown.
const waitingIds = (change) => change.steps.filter((s) => s.state === OPEN).map((s) => s.change_id);
// A page's suggestions (the change shown from a reply's row is none), each
// once: a block whose buttons another carries (`topId`) is that one's.
const pageChanges = (pageId) => [...snapshot.changes.values()].filter((c) => c.pageId === pageId && c.state === OPEN && !c.topId);
// Why a block's Accept or Reject stopped, as its buttons show it: the
// error's words, nothing to force; held for the block, and returned.
const failure = (err) => ({ text: err?.message || String(err), force: "", diff: null });
function refuse(blockId, why) {
  set({ ...snapshot, refusals: new Map(snapshot.refusals).set(blockId, why) });
  return why;
}

// Watch the page's changes while the component shows it and `enabled` (the
// account's own: none for a viewer or through a share link): `watch`.
export function useWatchPage(pageId, enabled = true) {
  useEffect(() => (enabled && pageId ? noteReview.watch(pageId) : undefined), [pageId, enabled]);
}

// What each row reads: its own entry only, so a change elsewhere renders
// nothing here.
const useSelect = (fn) => useSyncExternalStore(noteReview.subscribe, fn);
// The change a block draws ({blockId, pageId, type, before, after, steps,
// ids, state, authors, at}, and `shown` for the one shown from a reply's
// row), and the refusal its Reject or Accept met.
export const useNoteChange = (blockId) => useSelect(() => snapshot.changes.get(blockId) || null);
export const useRefusal = (blockId) => useSelect(() => snapshot.refusals.get(blockId) || null);
// The changes of the blocks `ids` (null for one with none), in their
// order, for a surface that draws those blocks (markup/ReviewLayer.jsx,
// ink/InkLayer.jsx): the same array while each entry is the same.
export function useChangesOf(ids) {
  const last = useRef(EMPTY);
  return useSelect(() => {
    const next = ids.map((id) => snapshot.changes.get(id) || null);
    const was = last.current;
    if (was.length === next.length && was.every((c, i) => c === next[i])) return was;
    last.current = next;
    return next;
  });
}
// The account's mode (true: Reviewing).
export const useReviewing = () => useSelect(() => snapshot.reviewing);
// Where a placed block made or changed sits by its record (`objectFrame`):
// its latest step that tells, a block made in a paste (a page of paper's
// drawing) by its own row of it.
function recordFrame(change) {
  for (const step of [...change.steps].reverse()) {
    const pasted = blockRows(step.revert?.blocks).find((b) => b[0] === change.blockId);
    const at = pasted ? placedFrame(change.pageId, recordProps(pasted), pasted[1]) : objectFrame(step);
    if (at?.box) return at;
  }
  return null;
}
// The changes by where they draw, built once per change of `changes`: the
// deleted notes by their parent, in their sibling keys' order; on each
// surface the placed blocks made or changed, and those deleted, with where
// their records say they sit; and by page its highlights made or changed,
// which the PDF draws where they are now.
let drawCache = { changes: null, byParent: new Map(), bySurface: new Map(), highlights: new Map() };
function drawIndex() {
  if (drawCache.changes === snapshot.changes) return drawCache;
  const byParent = new Map(), bySurface = new Map(), highlights = new Map();
  const onSurface = (change, at) => {
    if (at) bySurface.set(at.surface, [...(bySurface.get(at.surface) || []), { change, ...at }]);
  };
  for (const change of snapshot.changes.values()) {
    if (change.type === "delete") {
      byParent.set(change.parentId, [...(byParent.get(change.parentId) || []), change]);
      onSurface(change, goneFrame(change));
    } else if (change.type === "object") {
      onSurface(change, recordFrame(change));
      if (change.steps.some((s) => s.tool === "highlight")) highlights.set(change.pageId, [...(highlights.get(change.pageId) || []), change]);
    }
  }
  for (const list of byParent.values()) list.sort((a, b) => (a.position > b.position ? 1 : a.position < b.position ? -1 : 0));
  drawCache = { changes: snapshot.changes, byParent, bySurface, highlights };
  return drawCache;
}
// The deleted notes drawn under each parent (struck through at their
// places): a map of parent id → its list.
export const useDeletedByParent = () => useSelect(() => drawIndex().byParent);
// The changes a surface draws by their records (the suggestions, and the
// change shown from a reply's row): [{change, frame, box, ink?}], a placed
// block made or changed where its record puts it, one deleted where it sat
// (`box` null for a drawing on a page of paper, `ink` its file). A block
// the surface holds now is framed from itself instead (useChangesOf).
export const useSurfaceChanges = (key) => useSelect(() => noteReview.onSurface(key));
// The changes of a page's highlights (made, recoloured, a passage moved),
// for a PDF page to frame each where it draws it now.
export const useHighlightChanges = (pageId) => useSelect(() => noteReview.highlightsOn(pageId));
// The block ids of a page's suggestions and how many there are (an object
// stable until they change), for the header's Editing / Reviewing menu.
let pageCache = new Map();
export const usePageChanges = (pageId) => useSelect(() => {
  const ids = pageChanges(pageId).map((c) => c.blockId);
  const cached = pageCache.get(pageId);
  if (cached && cached.ids.length === ids.length && cached.ids.every((id, i) => id === ids[i])) return cached;
  const value = { ids, open: ids.length };
  pageCache = new Map(pageCache).set(pageId, value);
  return value;
});
// The open changes of a page's file (type "file") as the store holds them
// now, unsorted.
export const openFileChanges = (pageId) => [...snapshot.changes.values()]
  .filter((c) => c.type === "file" && c.pageId === pageId && c.state === OPEN);
// The same in line order, for the code view to draw those measured on the
// version it shows: the same array while each entry is the same.
let fileCache = new Map();
export const useFileChanges = (pageId) => useSelect(() => {
  const list = openFileChanges(pageId).sort((a, b) => a.line - b.line);
  const cached = fileCache.get(pageId);
  if (cached && cached.length === list.length && cached.every((c, i) => c === list[i])) return cached;
  fileCache = new Map(fileCache).set(pageId, list);
  return list;
});
// What the person decided about a change ("open", "kept", "undone"; "" while
// unknown or when the journal no longer holds it), read when first asked.
export function useChangeState(id) {
  const state = useSelect(() => (id ? snapshot.states.get(id) : undefined));
  if (id && state === undefined) noteReview.want(id);
  return state || "";
}
