// The code view's highlights as CodeMirror decorations (docs/dev/documents.md
// "Viewers", "A range of a text file"): what textAnchors.js says each one is
// drawn as, laid on the view's text. A placed range is a mark over its text;
// a lost one, whose old lines hold other text now, is a dashed tag at the
// start of its old first line (the file's last line when it is past the
// end), never a mark over that other text; and every range, placed or lost,
// puts the line cue on each of its lines. One state field holds them, fed
// by `setHighlights`: the server places the ranges, the client draws them
// where they say (TextViewer.jsx), and maps the drawing through every
// change of the text (a new version applied as a change set, the person's
// typing), as textDiff.js maps the hunks; the cards and the jumps read the
// mapped places (`highlightPlaces`).
// Beside them, the pure parts of the popup (inCode: TextTip.jsx) and of the
// layers beside the text (hasRoom, standingLine: TextOverlay.jsx). No React
// here: tests/textMarks.test.mjs runs it in node.
import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import { lineCueSpec, markSpec, rangeOf } from "./textAnchors.js";
import { CARD_W, COLUMN_GAP, EDGE, marginLeft } from "../../comments/marginLayout.js";
import { rangePending, textSpan } from "../../shared/model/blockModel.js";
import { onBase } from "./textEdit.js";
import { t } from "../../shared/i18n/i18n.js";
import { menuPress } from "../../shared/ui/press.js";

// {highlights, active, flash, fileHash}: the page's ranges (app/treeDerived.js
// pageHighlights under text_position), the id of the active card's and of
// the one flashing, and the stem of the file the view shows.
export const setHighlights = StateEffect.define();

const NOTHING = Object.freeze({ highlights: [], active: null, flash: null, fileHash: "" });

const sameAttrs = (a, b) => {
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => a[k] === b[k]);
};

// A lost range's tag: an empty dashed box at its old first line, its quote
// as the title; a press on it is the range's (rangeEvents), never
// a selection.
class LostTag extends WidgetType {
  constructor(spec) {
    super();
    this.spec = spec;
  }

  eq(other) {
    return other.spec.class === this.spec.class && sameAttrs(other.spec.attributes, this.spec.attributes);
  }

  toDOM() {
    const el = document.createElement("span");
    el.className = this.spec.class;
    for (const [k, v] of Object.entries(this.spec.attributes)) if (v) el.setAttribute(k, v);
    el.setAttribute("role", "img");
    el.setAttribute("aria-label", t("Not found in the current file: {quote}", { quote: this.spec.attributes.title || "" }));
    return el;
  }

  ignoreEvent() {
    return false;
  }
}

// Where a range stands on `doc`: {mark: [from, to] or null, tag (a lost
// range's tag's offset) or null, first, last (its lines, 1-based)}; null
// for a malformed position, and for a placed range past the file's end
// (measured on another version and not placed again yet).
function placeOn(doc, h) {
  const at = rangeOf(doc, h.position);
  if (!at) return null;
  if (h.position.lost) {
    const first = Math.min(h.position.line, doc.lines);
    return { mark: null, tag: doc.line(first).from, first, last: Math.max(first, Math.min(h.position.end, doc.lines)) };
  }
  if (at.past) return null;
  return { mark: at.to > at.from ? [at.from, at.to] : null, tag: null, first: doc.lineAt(at.from).number, last: doc.lineAt(at.to).number };
}

// The decorations of `highlights` on `doc` (a CodeMirror Text): a mark per
// placed range (none for one past the file's end, measured on another
// version and not placed again yet), a tag per lost one, a line cue per
// line of each; each names its range (`hl`). `placed`: id → where a range
// stands already (the field's mapped places), else where its position
// says. Sorted, as a DecorationSet.
export function highlightDecorations(doc, { highlights = [], active = null, flash = null, fileHash = "" } = {}, placed = null) {
  const ranges = [];
  for (const h of highlights) {
    const place = placed?.get(h.id) || placeOn(doc, h);
    if (!place) continue;
    const spec = markSpec(h, { active: !!active && h.id === active, flash: !!flash && h.id === flash, fileHash });
    if (place.tag != null) {
      ranges.push(Decoration.widget({ widget: new LostTag(spec), side: -1, hl: h.id }).range(place.tag));
    } else if (place.mark) {
      ranges.push(Decoration.mark({ class: spec.class, attributes: spec.attributes, hl: h.id }).range(place.mark[0], place.mark[1]));
    }
    const cue = lineCueSpec(h);
    const line = Decoration.line({ class: cue.class, attributes: cue.attributes, hl: h.id });
    const last = Math.min(place.last, doc.lines);
    for (let n = Math.max(1, place.first); n <= last; n++) ranges.push(line.range(doc.line(n).from));
  }
  return Decoration.set(ranges, true);
}

// Where each range is drawn in the decorations `set` on `doc`: id →
// {mark, tag, first, last}, as placeOn says them, a placed range's lines
// those of its mark, a lost one's from its tag down to its last cue.
function placesIn(set, doc) {
  const out = new Map();
  const of = (id) => {
    if (!out.has(id)) out.set(id, { mark: null, tag: null, first: 0, last: 0 });
    return out.get(id);
  };
  set.between(0, doc.length, (from, to, value) => {
    const id = value.spec.hl;
    if (!id) return;
    const p = of(id);
    if (value.spec.widget instanceof LostTag) p.tag = from;
    else if (from < to) p.mark = [from, to];
    else p.last = Math.max(p.last, doc.lineAt(from).number); // a cue
  });
  for (const [id, p] of out) {
    if (p.mark) {
      p.first = doc.lineAt(p.mark[0]).number;
      p.last = doc.lineAt(p.mark[1]).number;
    } else if (p.tag != null) {
      p.first = doc.lineAt(p.tag).number;
      p.last = Math.max(p.first, p.last);
    } else {
      out.delete(id);
    }
  }
  return out;
}

// What the field draws for `input` on `doc`, `was` its drawing before,
// mapped onto `doc` (textDiff.js redrawDiff's rule), `wasHash` the version
// it was drawn on: a range measured on the version shown drawn anew where
// its position says (on `input.base`, mapped through `input.local`, while
// typing is not saved); one measured on another version where it was
// drawn, in its new look (the active card's, a flash), until the server
// places it on the version shown; one no longer said gone. A lost range's
// tag stands by its old line number, which says nothing on another
// version: one measured on another version than the one shown now (by
// its hash; without one, drawn on another: the session's own save, a new
// version read) keeps where it was drawn too, moved with the text, rather
// than going back to that number.
function redrawHighlights(doc, input, was = Decoration.none, wasHash = "") {
  const all = input.highlights || [];
  const drawn = placesIn(was, doc);
  const kept = new Map();
  const lostElsewhere = (pos) => (typeof pos.hash === "string" && pos.hash ? pos.hash !== input.fileHash
    : !!wasHash && wasHash !== input.fileHash);
  const keeps = (pos) => rangePending(pos, input.fileHash) || (!!pos?.lost && !!input.fileHash && lostElsewhere(pos));
  for (const h of all) if (drawn.has(h.id) && keeps(h.position)) kept.set(h.id, drawn.get(h.id));
  const base = onBase(doc, input);
  let deco = highlightDecorations(base, { ...input, highlights: all.filter((h) => !kept.has(h.id)) });
  if (base !== doc) deco = moved(doc, input, deco.map(input.local));
  if (!kept.size) return deco;
  const add = [];
  highlightDecorations(doc, { ...input, highlights: all.filter((h) => kept.has(h.id)) }, kept)
    .between(0, doc.length, (from, to, value) => { add.push(value.range(from, to)); });
  return deco.update({ add, sort: true });
}

// The decorations `set`, mapped onto `doc`, drawn again where they went:
// each range's cues on the lines its mark or tag stands on now (a line
// decoration alone stays where a line was broken before it).
function moved(doc, input, set) {
  const places = placesIn(set, doc);
  return highlightDecorations(doc, { ...input, highlights: (input.highlights || []).filter((h) => places.has(h.id)) }, places);
}

// The field: {input, deco}, `input` what setHighlights last said; the
// decorations mapped through every change of the text.
export const highlightField = StateField.define({
  create: () => ({ input: NOTHING, deco: Decoration.none }),
  update(value, tr) {
    let input = value.input;
    for (const e of tr.effects) if (e.is(setHighlights)) input = e.value || NOTHING;
    const mapped = tr.docChanged ? value.deco.map(tr.changes) : value.deco;
    if (input === value.input) return tr.docChanged ? { input, deco: moved(tr.state.doc, input, mapped) } : value;
    return { input, deco: redrawHighlights(tr.state.doc, input, mapped, value.input.fileHash) };
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.deco),
});

// The live renderer's reason to show a construct's source (editor/liveRender.js
// revealSource): a range's mark meets it with an end inside it or at its
// edge, where CodeMirror cannot draw the mark around the construct's
// drawing, or a lost range's tag lies there. A range that covers a
// construct past both its edges washes around it drawn, as a selection
// does; a mark that only touches it and a line cue reveal nothing.
export const highlightReveal = {
  keep(state, from, to) {
    let hit = false;
    state.field(highlightField, false)?.deco.between(from, to, (a, b, value) => {
      if (!value.spec.hl) return undefined;
      if (value.spec.widget instanceof LostTag) hit = true;
      else if (a < b) hit = a < to && b > from && (a >= from || b <= to);
      return hit ? false : undefined;
    });
    return hit;
  },
  changed: (a, b) => a.field(highlightField, false) !== b.field(highlightField, false),
};

// Where each range is drawn in `state` now, wherever the typing or a new
// version moved it: id → {from, to, line} (a lost range's tag at `from` =
// `to`; `line` its first line, 1-based). Its comment card stands there
// (TextOverlay.jsx), and a jump to it lands there (TextViewer.jsx).
export function highlightPlaces(state) {
  const field = state.field(highlightField, false);
  const out = new Map();
  if (!field) return out;
  for (const [id, p] of placesIn(field.deco, state.doc)) {
    const [from, to] = p.mark || [p.tag, p.tag];
    out.set(id, { from, to, line: p.first });
  }
  return out;
}

// The id of the range drawn over the character on `side` of `pos` in
// `state` (1 the one after it, -1 the one before): its mark, the innermost
// (the shortest) where marks nest; null for none, and for a range that only
// touches `pos`. What a press on the text finds when its target is no mark
// of its own.
export function highlightAt(state, pos, side = 1) {
  const [a, b] = side < 0 ? [pos - 1, pos] : [pos, pos + 1];
  let best = null;
  state.field(highlightField, false)?.deco.between(pos, pos, (from, to, deco) => {
    const id = deco.spec.attributes?.["data-hl-id"];
    if (!id || deco.spec.widget || from > a || to < b) return;
    if (!best || to - from < best.to - best.from) best = { id, from, to };
  });
  return best?.id || null;
}

// The range at a DOM event in `view`: {id, el} of the mark or the tag the
// event's target lies in, else of the mark over the character at the
// event's point, as CodeMirror's posAndSideAtCoords names it (soft wraps
// and right-to-left text included), the press in the row's leading above
// or below the mark's box among them; null off every range, and left or
// right of that character's own box (coordsForChar): the blank past a
// line's end, right of a wrapped row or before a line's start is no
// character, though CodeMirror names the nearest one there.
export function highlightOfEvent(view, e) {
  const own = e.target?.closest?.("[data-hl-id]");
  if (own && view.contentDOM.contains(own)) return { id: own.getAttribute("data-hl-id"), el: own };
  const hit = view.posAndSideAtCoords({ x: e.clientX, y: e.clientY });
  if (!hit) return null;
  const at = hit.assoc < 0 ? hit.pos - 1 : hit.pos;
  const box = at >= 0 ? view.coordsForChar(at) : null;
  if (!box || e.clientX < box.left - 1 || e.clientX > box.right + 1) return null;
  const id = highlightAt(view.state, hit.pos, hit.assoc);
  if (!id) return null;
  return { id, el: view.contentDOM.querySelector(`[data-hl-id="${CSS.escape(id)}"]`) };
}

// Only listen on CodeMirror's content, leaving cards and popups to their
// own handlers. A press on a lost tag cannot start a selection. A click
// ending a selection belongs to the selection.
export function rangeEvents(acts) {
  const menuAt = (view, e) => {
    const open = acts.current.onRegionContext;
    const hit = open ? highlightOfEvent(view, e) : null;
    return hit ? menuPress((ev) => { ev.preventDefault(); open({ id: hit.id, x: ev.clientX, y: ev.clientY }); }) : null;
  };
  return EditorView.domEventHandlers({
    mousedown: (e) => !!e.target.closest?.(".docHlLost"),
    click: (e, view) => {
      const { onRegionJump, onRegionThread, carded } = acts.current;
      if (e.button !== 0 || !onRegionJump || inCode(window.getSelection(), view.dom)) return false;
      const hit = highlightOfEvent(view, e);
      if (!hit) return false;
      onRegionJump(hit.id, e.ctrlKey || e.metaKey);
      if (carded(hit.id) && hit.el) onRegionThread?.(hit.id, hit.el);
      return true;
    },
    contextmenu: (e, view) => {
      const press = menuAt(view, e);
      if (!press) return false;
      press.onContextMenu(e);
      return true;
    },
    pointerdown: (e, view) => {
      menuAt(view, e)?.onPointerDown(e);
      return false;
    },
  });
}

// --- the popup and the layers beside the text -------------------------------

const elementOf = (node) => (node?.nodeType === 3 ? node.parentElement : node);

// Whether the document's selection `sel` is the code's text in the view
// whose root is `root` (.cm-editor): not collapsed, both ends in its
// .cm-content and neither in its panels (Find's field) nor in what an
// agent's change drew there (textDiff.js: a hunk's head and the text that
// went, struck, are no text of the file).
// The twin of the PDF's inTextLayer (pdf/selectionTip.js).
export function inCode(sel, root) {
  if (!sel || sel.isCollapsed || !sel.rangeCount || !root) return false;
  const range = sel.getRangeAt(0);
  const inside = (node) => {
    const el = elementOf(node);
    return !!el && root.contains(el) && !!el.closest?.(".cm-content") && !el.closest(".cm-panels, .docDiffHunk, .diffDel");
  };
  return inside(range.startContainer) && inside(range.endContainer);
}

// The least width the text keeps beside the comment column (px, past the
// gutters): narrower, the column does not stand and the badges speak for
// the threads.
export const MIN_TEXT_W = 360;
// What the column takes at the view's right edge: the band the scroller
// leaves it while it stands (viewers.css --doc-margin-w, which TextViewer
// sets from it).
export const MARGIN_W = CARD_W + COLUMN_GAP + EDGE;

// Whether a view `viewW` wide (the editor's, which the column standing does
// not change), its gutters `gutterW` of it, has room for the column beside
// MIN_TEXT_W of text (comments/marginLayout.js marginLeft's rule: EDGE left
// at both sides).
export function hasRoom(viewW, gutterW) {
  return marginLeft(viewW, gutterW + MIN_TEXT_W) != null;
}

// The 1-based line a range's card stands at in a file of `lines` lines
// shown: its first line, the last one when a lost range's old line is past
// the end (as its tag); 0 for a malformed position and for a placed range
// past the lines shown (a file read by its head: no mark is drawn there,
// and a press on its row reads the rest first).
export function standingLine(position, lines) {
  const span = textSpan(position);
  if (!span || lines < 1 || (span.line > lines && !position.lost)) return 0;
  return Math.min(span.line, lines);
}
