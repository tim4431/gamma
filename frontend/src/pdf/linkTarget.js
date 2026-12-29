// Where a link inside a PDF goes, and what of that place its preview shows
// (docs/dev/pdf_citations.md "Links inside the PDF"). A destination names a
// point, a little above what it is about: the entry of a reference list, an
// equation, a heading, a figure or only its caption. The page's text says
// which, so the preview opens on the whole of it, as wide as its column.
//
// `resolveDest` is the one reader of a destination: the click's jump and the
// preview both ask it. `linkTarget` is pure. Both speak page points at scale
// 1, from the top left of the page as shown.
import { segmentPage } from "./pdfTranslate.js";
import { bodySize, isCaption, isHeading, isProse, pageLayout } from "./pageFlow.js";
import { pageList } from "./pageLists.js";

// A destination's own left and top, by its kind; the others (Fit, FitB) name
// the page alone.
const CORNER = {
  XYZ: (d) => [d[2], d[3]], FitR: (d) => [d[2], d[5]],
  FitH: (d) => [null, d[2]], FitBH: (d) => [null, d[2]],
  FitV: (d) => [d[2], null], FitBV: (d) => [d[2], null],
};

// The point an explicit destination names on its page: {x, y}, either null
// when the destination leaves it out.
export function destSpot(dest, viewport) {
  const [left, top] = CORNER[dest[1]?.name]?.(dest) || [];
  const [x, y] = viewport.convertToViewportPoint(left || 0, top || 0);
  // A page turned a quarter reads its x from the destination's top.
  const [forX, forY] = viewport.rotation % 180 ? [top, left] : [left, top];
  const inside = (v, max) => Math.max(0, Math.min(max, v));
  return {
    x: typeof forX === "number" ? inside(x, viewport.width) : null,
    y: typeof forY === "number" ? inside(y, viewport.height) : null,
  };
}

// {pageNumber, page, spot} of a link's `dest` (a name or an explicit
// destination), or null for one that leads nowhere.
export async function resolveDest(doc, dest) {
  const explicit = typeof dest === "string" ? await doc.getDestination(dest) : dest;
  const ref = explicit?.[0];
  if (ref == null) return null;
  const pageNumber = (typeof ref === "object" ? await doc.getPageIndex(ref) : Number(ref)) + 1;
  const page = await doc.getPage(pageNumber);
  return { pageNumber, page, spot: destSpot(explicit, page.getViewport({ scale: 1 })) };
}

// --- the page's text -------------------------------------------------------------

const width = (b) => b.x2 - b.x1;
const middle = (b) => (b.y1 + b.y2) / 2;
const overlap = (a, b) => Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1);
// Two boxes on one line.
const onRow = (a, b) => Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1) > Math.min(a.y2 - a.y1, b.y2 - b.y1) * 0.5;
const around = (boxes) => ({
  x1: Math.min(...boxes.map((b) => b.x1)), y1: Math.min(...boxes.map((b) => b.y1)),
  x2: Math.max(...boxes.map((b) => b.x2)), y2: Math.max(...boxes.map((b) => b.y2)),
});

// A running head or foot, or the page's number: a line over or under all the
// rest of the page, beside nothing but another such line; a number alone, or
// a line in a smaller size set apart from the rest.
const PAGE_NUMBER = /^[\s–—-]*(?:\d{1,4}|[ivxlc]+)[\s–—-]*$/;
function inMargin(p, paras, body) {
  const number = PAGE_NUMBER.test(p.text);
  if (p.nLines !== 1 || !(number || (p.size < body * 0.95 && !/^\p{Ll}/u.test(p.text)))) return false;
  const row = paras.filter((q) => q !== p && onRow(q, p)), rest = paras.filter((q) => q !== p && !row.includes(q));
  const apart = number ? -2 : p.size * 0.6;
  return row.every((q) => q.nLines === 1)
    && (rest.every((q) => q.y1 >= p.y2 + apart) || rest.every((q) => q.y2 <= p.y1 - apart));
}

// A page's text as `linkTarget` reads it, from its runs (pdfTranslate.js
// textRuns): the blocks, each with what it is (a caption, a heading, `flows`:
// a paragraph or a reference list, which ends a figure), less a running head
// or foot and the page's number (a line over or under all the rest), the
// `columns` the text runs in, and its `flow` top down: where it runs `across`
// them instead (a one-column page all the way), none on a page of figures.
// null for a page without text of its own.
export function readTargets(runs) {
  const paras = segmentPage(runs);
  const list = pageList(paras);
  const body = bodySize(paras, list.blocks);
  const blocks = paras.map((p, i) => {
    const listed = list.blocks.has(i), caption = isCaption(p), prose = isProse(p.text);
    const heading = !caption && !listed && isHeading(p, body);
    const margin = !caption && !heading && inMargin(p, paras, body);
    return { margin, x1: p.x1, y1: p.y1, x2: p.x2, y2: p.y2, size: p.size, text: p.text.trim(), caption, heading, prose,
      flows: !caption && !heading && ((listed && list.alone) || (prose && p.nLines > 1)),
      lines: p.lines.map((l) => ({ ...l, prose, heading: heading ? i : -1 })) };
  });
  const own = blocks.filter((b) => !b.margin);
  if (!own.length) return null;
  const flowing = blocks.filter((b, i) => b.flows || list.blocks.has(i));
  const { x1, x2 } = around(flowing.length ? flowing : own);
  const { edges } = pageLayout(paras, (i) => !flowing.includes(blocks[i]), body, list.blocks);
  const flow = [], columns = [];
  for (const [i, e] of edges.entries()) {
    if (!e) continue;
    const across = width(e) > (x2 - x1) * 0.6;
    flow.push({ y1: blocks[i].y1, y2: blocks[i].y2, across });
    if (across) continue;
    const same = columns.find((c) => overlap(c, e) > Math.min(width(c), width(e)) * 0.5);
    if (same) Object.assign(same, { x1: Math.min(same.x1, e.x1), x2: Math.max(same.x2, e.x2) });
    else columns.push({ x1: e.x1, x2: e.x2 });
  }
  flow.sort((a, b) => a.y1 - b.y1);
  return { blocks: own, text: { x1, x2 }, columns, flow };
}

// The columns at a height of the page: the ones the text there or next below
// runs in, or the text's whole width.
function columnsAt(y, { columns, flow, text }) {
  const next = flow.find((f) => f.y2 > y) || flow[flow.length - 1];
  return !next || next.across || columns.length < 2 ? [text] : columns;
}

// The column a box stands in: the text's whole width for one across several,
// its own for one beside the text (a page with a figure down one column).
function columnOf(box, page) {
  const on = columnsAt(box.y1, page).filter((c) => overlap(c, box) > 2);
  return on.length === 1 ? on[0] : on.length ? page.text : box;
}

// The lines of `blocks` as rows, top down: a label and its entry, or an
// equation and its number, are blocks of their own on one row, whose `lead` is
// the line it begins with.
function rowsOf(blocks) {
  const rows = [];
  for (const line of blocks.flatMap((b) => b.lines).sort((a, b) => middle(a) - middle(b))) {
    const row = rows[rows.length - 1];
    if (row && onRow(row, line)) {
      Object.assign(row, { prose: row.prose || line.prose, heading: width(line) > width(row) ? line.heading : row.heading,
        lead: line.x1 < row.lead.x1 ? line : row.lead, ...around([row, line]) });
    } else rows.push({ ...line, lead: line });
  }
  return rows;
}

// --- the target ------------------------------------------------------------------

// What a destination's name says it is, where its maker names them so
// (hyperref: "cite.Knuth", "figure.caption.3", "subsection.2.1").
const FLOAT = /^(?:figure|table|algorithm|algocf|lstlisting|listing)\b/;
const PASSAGE = /^(?:cite|equation|Item|theorem|lemma)\b|footnote/;
const SECTION = /^(?:part|chapter|(?:sub)*section|(?:sub)?paragraph|appendix)\b/;
const PAGE = /^page\b/;
// How far left of a column's edge a destination may stand and mean it.
const COLUMN_REACH = 24;
// A destination further above its caption than this many times the caption's
// size stands at the top of the figure, and a wider gap over one holds it.
const FIGURE_ROOM = 2.5;
// A caption that says it is a figure's ("Fig. 3", "Supplementary Figure 2"),
// and the start of one in any language: a word and a number ("Abb. 3", "图 1").
const FIGURE = /^(?!tab)(?:\p{L}+\s+){0,2}fig/iu;
const NUMBERED = /^\p{L}+\.?\s*(?:[A-Z]\.?)?\d/u;
// An entry's label ("[12]", "[Wil04]", "12.", "(12)"), which starts the next one.
const LABEL = /^(?:\[[^\]]{1,24}\]|\(\d{1,3}\)|\d{1,3}[.)])/;
// The longest passage marked as a whole, in rows.
const MAX_ROWS = 14;
// What a view leaves around the target, above and below it and to its
// sides, and the least it shows: of a passage, and of a section or a page.
const CONTEXT = 16;
const SIDE = 10;
const MIN_HEIGHT = 104;
const MIN_SECTION = 230;

// Whether a row begins with an entry's label, or with a note's raised number.
const isLabelled = ({ lead }) => lead.raised || LABEL.test(lead.text);

// The box of the passage that begins at `rows[from]`: an entry, an equation,
// a heading, a paragraph. It goes down to a wider gap, a change of size, the
// next label, a line back at a hanging first line's edge or indented as a new
// paragraph's first; a heading ends with its block, an equation at the text.
function passage(rows, from) {
  const first = rows[from], labelled = isLabelled(first);
  const taken = [first];
  let leading = 0;
  for (const row of rows.slice(from + 1, from + MAX_ROWS)) {
    const last = taken[taken.length - 1], second = taken[1];
    const h = last.y2 - last.y1, gap = row.y1 - last.y2, hangs = row.x1 >= first.x1 + 3;
    if (gap > (second ? leading + h * 0.3 : h * 0.6) || Math.abs(row.y2 - row.y1 - h) > h * 0.5) break;
    // A heading's second line hangs close under its words.
    if (row.heading !== first.heading && !(first.heading >= 0 && gap < h * 0.25 && hangs)) break;
    if (!hangs && (labelled ? isLabelled(row) : row.prose && !first.prose)) break;
    if (second && (second.x1 - first.x1 > 3 ? !hangs : row.x1 > second.x1 + h * 0.6)) break;
    leading = Math.max(leading, gap);
    taken.push(row);
  }
  return around(taken);
}

// The caption a destination above it means, or null: the first in its column
// (`near`), before any text there where the name does not say it is a figure's
// or a table's; of several on one row, the one it stands over. A caption is
// told by its English words; in another language the name tells it.
function captionAt({ x, y }, near, blocks, named) {
  const below = (from) => from.filter((b) => middle(b.lines[0]) > y).sort((a, b) => a.y1 - b.y1);
  const first = (from) => {
    const [top, ...rest] = below(from).filter((b) => b.caption || (!named && (b.flows || b.heading)));
    return top?.caption ? [top, ...rest.filter((b) => b.caption && b.y1 < top.y2)] : [];
  };
  const found = first(near), off = (b) => (x == null ? 0 : Math.max(b.x1 - x, x - b.x2, 0));
  // A table wider than the text has columns of its own, and its caption none.
  const [caption] = (found.length || !named ? found : first(blocks)).sort((a, b) => off(a) - off(b));
  if (caption || !named) return caption || null;
  const [next] = below(near);
  return next && NUMBERED.test(next.text) && next.y1 - y < next.size * 3 ? next : null;
}

// The foot of a table under its caption that no text ends (one across the
// columns): its rows go down to the paragraph after a gap wider than theirs,
// or to the foot of the page.
function lastRow(under, size) {
  if (!under.length) return size.height;
  let end = under[0].y2;
  for (const b of under.slice(1)) {
    if (b.flows && b.y1 - end > b.size * 1.5) break;
    end = Math.max(end, b.y2);
  }
  return end + SIDE;
}

// The top and bottom of the figure (`isFigure`) or table a caption belongs
// to, with the caption. A destination well above the caption stands at its
// top. Else it is on the side whose nearest text is its own (tick labels, a
// table's rows; a table's head may look like a heading) and ends at the text
// or the caption beyond it.
function floatOf(caption, isFigure, spot, column, blocks, size) {
  const beside = blocks.filter((b) => b !== caption && overlap(b, column) > 2);
  // A table's cell of several lines has another beside its first.
  const isCell = (b) => !isFigure && beside.some((o) => overlap(o, b) <= 0 && !o.flows
    && Math.min(o.y2, b.y1 + b.size) - Math.max(o.y1, b.y1) > b.size * 0.5);
  const ends = (b) => b.caption || (b.flows && overlap(b, caption) > 2 && width(b) > width(column) * 0.5 && !isCell(b));
  const foot = caption.y2 + SIDE / 2, room = caption.size * FIGURE_ROOM;
  if (caption.y1 - spot.y > room) return { y1: spot.y, y2: foot };
  const over = beside.filter((b) => b.y2 <= caption.y1 + 2).sort((a, b) => b.y2 - a.y2);
  const under = beside.filter((b) => b.y1 >= caption.y2 - 2).sort((a, b) => a.y1 - b.y1);
  // Over a figure in one column, the title and the authors of the page end it too.
  const crosses = (b) => width(column) < size.width / 2 && (b.x1 < column.x1 - COLUMN_REACH || b.x2 > column.x2 + COLUMN_REACH);
  const above = over.find((b) => ends(b) || crosses(b)), below = under.find(ends);
  const own = (side) => { const b = side.find((o) => !o.heading); return !!b && !ends(b); };
  const gapOver = caption.y1 - (over[0]?.y2 ?? 0), gapUnder = (under[0]?.y1 ?? size.height) - caption.y2;
  let isOver;
  // A figure stands over its caption, but for text right over it, or its own right under.
  if (isFigure) isOver = (own(over) || gapOver > room) && !(own(under) && gapUnder < Math.min(caption.size, gapOver));
  else if (own(over) !== own(under)) isOver = own(over);
  else if (!own(over)) isOver = gapOver >= gapUnder;
  // Rows on both sides: the nearer ones, unless those are the next caption's.
  else isOver = gapOver <= gapUnder || (gapOver < caption.size && !!below?.caption && !(above?.caption && !FIGURE.test(above.text)));
  if (!isOver) return { y1: caption.y1 - SIDE / 2, y2: below?.y1 ?? (isFigure ? size.height : lastRow(under, size)) };
  // At the head of the page it starts at the top margin, or at text over that.
  const head = Math.min(size.height * 0.06, ...blocks.map((b) => b.y1)) - SIDE / 2;
  return { y1: above?.y2 ?? head, y2: foot };
}

// What a preview of the destination at `spot` shows of its page (`size`):
// `view`, the part it opens on ({x, y, width, height}), `mark`, the target in
// it (a box, null when only a page or a height is known), and `fit`, whether
// the view is one thing to be seen whole (a figure) rather than text to be
// read at its size. `text` is readTargets' answer for the page, `name` the
// destination's own.
export function linkTarget(text, spot, size, name = "") {
  const show = ({ x1, x2 }, y1, height, mark = null, fit = false) => {
    const x = Math.max(0, x1 - SIDE), h = Math.min(height, size.height);
    return { view: { x, y: Math.max(0, Math.min(y1, size.height - h)), width: Math.min(size.width, x2 + SIDE) - x, height: h }, mark, fit };
  };
  const whole = { view: { x: 0, y: 0, ...size }, mark: null, fit: true };
  const isPassage = PASSAGE.test(name), isFloat = !isPassage && FLOAT.test(name), y = spot.y ?? 0;
  // A slide is seen whole.
  if (size.width > size.height && !isPassage) return whole;
  if (!text) return isFloat ? whole : show({ x1: 0, x2: size.width }, y - CONTEXT, MIN_SECTION);
  const { blocks } = text;
  if (spot.y == null || PAGE.test(name)) {
    return show(text.text, Math.max(y, Math.min(...blocks.map((b) => b.y1))) - CONTEXT, MIN_SECTION);
  }
  // The column it stands in or a little left of: the nearest edge of two.
  const own = spot.x == null ? undefined : columnsAt(y, text).filter((c) => spot.x >= c.x1 - COLUMN_REACH && spot.x <= c.x2)
    .sort((a, b) => b.x1 - a.x1)[0];
  const near = own ? blocks.filter((b) => overlap(b, own) > Math.min(width(b), width(own)) * 0.5) : blocks;
  const caption = isPassage || SECTION.test(name) ? null : captionAt(spot, near, blocks, isFloat);
  if (caption) {
    const isFigure = /^figure/.test(name) || FIGURE.test(caption.text);
    // The captions of a page of figures do not say how wide those are.
    const column = isFigure && !text.flow.length ? { x1: 0, x2: size.width } : columnOf(caption, text);
    const { y1, y2 } = floatOf(caption, isFigure, spot, column, blocks, size);
    return show(around([{ ...caption, ...column }, caption]), y1, y2 - y1, around([caption]), true);
  }
  if (isFloat) return whole; // one turned sideways, whose words are not read
  const rows = rowsOf(near), from = rows.findIndex((r) => middle(r) > y);
  if (from < 0) return show(own || text.text, y - CONTEXT, MIN_HEIGHT);
  const mark = passage(rows, from), before = rows[from - 1];
  // One whole line of what comes before, not half of one.
  const top = before && mark.y1 - before.y1 < 2 * CONTEXT ? before.y1 + 1 : mark.y1 - CONTEXT;
  const column = around([mark, { ...mark, ...columnOf(mark, text) }]);
  if (SECTION.test(name) || rows[from].heading >= 0) return show(column, top, Math.max(MIN_SECTION, mark.y2 - top + CONTEXT), mark);
  // Nothing of the empty foot of a page under its last lines (a footnote).
  let end = mark.y2;
  for (const row of rows.slice(from)) if (row.y1 - end < 2 * CONTEXT) end = Math.max(end, row.y2);
  return show(column, top, Math.min(Math.max(MIN_HEIGHT, mark.y2 - top + CONTEXT), end + SIDE - top), mark);
}
