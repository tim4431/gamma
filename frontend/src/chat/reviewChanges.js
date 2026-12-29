// What a journal row is as a change the page draws, and where it lands:
// the rows of an action (an agent's or a person's tracked edit) as changes
// block by block (`noteChanges`), several edits of one block chained into
// one change naming every author (`withChange`, `chains`), and where a
// placed block's change sits on its PDF page or page of paper
// (`placedFrame`) or where a jump to a change lands (`changeLanding`).
// Pure: chat/noteReview.js holds the store these are drawn from.
import { normalizePicture, turnedBox } from "../markup/picture.js";
import { normalizeTextBox } from "../markup/textBox.js";

const EMPTY = [];
const OPEN = "open";
const KEPT = "kept";
const UNDONE = "undone";
export const CHANGE_STATES = { OPEN, KEPT, UNDONE };
// Whether an action's change was taken back: the journal's word (`state`,
// "" while unknown or no longer held), else the mark its conversation
// saved.
export const isUndone = (action, state) => (state ? state === UNDONE : !!action?.reverted);


// The tools whose changes the notes draw, each with the kind its action
// is (a note written, added, moved or deleted), and those that put
// something on a page as a block of its own (a drawing, a text box, a
// picture, a page of paper, a highlight), whose change is the block itself,
// drawn as it is, not a text. A person's tracked edit names its block's
// tool alike (gamma/change_tracking.py): a text box's text edited is
// add_text_box's `edit`, a picture moved place_picture's `props`.
const NOTE_TOOLS = { edit_block: "edit", create_block: "create", move_block: "move", delete_block: "delete" };
const OBJECT_TOOLS = new Set(["draw", "add_text_box", "place_picture", "add_sheet", "highlight"]);
// A change to a page's text file, from a local agent, another app or a
// person's save in Reviewing (gamma/file_changes.py): one hunk of its
// lines, which the code view draws (documents/viewers/textDiff.js). No
// block holds it: it is a change of its own, keyed by its change id
// (`fileKey`).
export const FILE_TOOL = "edit_file";
export const fileKey = (id) => `file:${id}`;
// Whether a change is a hunk of a page's source file (the code view's
// surface) rather than a change of its notes.
export const isFileChange = (change) => change?.type === "file";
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
export const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);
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

export const byAt = (x, y) => (x.at > y.at ? 1 : x.at < y.at ? -1 : 0);
// Who made a step: a person by username (`source` "person", `author`: ""
// for an account deleted since), {person}, else an agent by its stamp
// (gamma/agents.py stamp, which chat/agents.js stampLabel words; null when
// the step carries none), {stamp}.
const authorOf = (row) => (row.source === "person" ? { person: String(row.author || "") }
  : { stamp: row.agent?.name ? row.agent : null });
// An external edit has no known author; a conflict is the disk's version
// of a file edited online meanwhile (gamma/file_hunks.py Author.external).
// For an agent's file change, name every turn whose lines it holds (its
// record's `turns`).
export function authorsOf(row) {
  if (row.source === "external") return [{ external: true }];
  if (row.source === "conflict") return [{ external: true, conflict: true }];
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
export function chains(pages, shown) {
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
export function goneFrame(change) {
  const step = [...change.steps].reverse().find((s) => changeKind(s) === "delete" && s.block_id === change.blockId);
  const top = blockRows(step?.revert?.blocks)[0];
  const props = top ? recordProps(top) : null;
  return props && isPlaced(props) && !isObject(props.sheet) ? placedFrame(change.pageId, props, top[1]) : null;
}

// Where a placed block made or changed sits by its record (`objectFrame`):
// its latest step that tells, a block made in a paste (a page of paper's
// drawing) by its own row of it.
export function recordFrame(change) {
  for (const step of [...change.steps].reverse()) {
    const pasted = blockRows(step.revert?.blocks).find((b) => b[0] === change.blockId);
    const at = pasted ? placedFrame(change.pageId, recordProps(pasted), pasted[1]) : objectFrame(step);
    if (at?.box) return at;
  }
  return null;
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
// a journal row), whose first note it lands on. `key`: a note's change's
// own key (`changes`'s, a deleted note's too), which the review's cursor
// takes (chat/reviewOrder.js), never the block the landing reveals. A
// hunk's landing (`file`, its key) has none: the code view lands on it.
export function changeLanding(change) {
  const c = change?.steps ? change : { ...(noteChanges({ ...change, reverted: false })[0]
    || { pageId: change?.page_id || "", blockId: change?.block_id || "" }), steps: [change] };
  const key = c.blockId;
  if (c.type === "file") return { pageId: c.pageId, blockId: c.blockId, struck: "", pdfPage: 0, file: c.blockId };
  if (c.type === "delete") return { pageId: c.pageId, blockId: c.parentId || c.pageId, struck: c.blockId, pdfPage: 0, key };
  const props = c.type === "object" ? leftProps(c.steps[0]) : null;
  const placed = props && !props.pdf_position && (props.text_box || props.picture);
  return { pageId: c.pageId, blockId: c.blockId, struck: "", pdfPage: placed ? Number(props.pdf_page) || 0 : 0, key };
}
