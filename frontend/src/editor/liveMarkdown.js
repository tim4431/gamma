// Markdown for the live renderer (liveRender.js): the notes' constructs as
// pieces. Math as KaTeX, ``` fences as highlighted code cards, and the
// rest of Markdown with its syntax hidden: heading and quote prefixes with
// the line styled, **bold** / *italic* / `code` / ~~strike~~ / ==highlight==,
// <u> and coloured runs, a link's words, task boxes, bullets, numbers in
// tabular figures, rules and `> [!type]` callouts. The construct the
// selection touches stays raw source (boundaries inclusive, so stepping the
// caret onto it expands it), except the objects (pictures, tables), which
// only a selection reaching inside expands, list markers, which only one
// reaching inside the marker does (so editing a todo's text keeps its box),
// and the web links' chips (webLinkShown).
//
// markdownLive({note}) is the language. With `note`, the note editor's
// context (BlockCmEditor.jsx's, read lazily: `mentions` the people a note can
// mention, and what noteWidgets.js's widgets read), it also yields what
// only a note draws: [[page link]] and ![[embed]] chips, @ mentions,
// pictures, tables and web link chips, which noteWidgets.js noteMarkdown
// draws. Files can supply their own objects (images and HTML) with ranges
// outside code and math. Pure but for its StateField: node loads it.
import { StateField } from "@codemirror/state";
import { codeFences, codeRanges } from "../shared/lib/mdCode.js";
import { calloutType } from "./callouts.js";
import { scanFences } from "./fences.js";
import { findMathAtCursor } from "./latexCompletion.js";
import { escapedAt } from "./latexInput.js";
import { MD_LINK_RE, linkSpanAt, linkSpans } from "./linkEdit.js";
import { lineAt } from "./mdLines.js";
import { COLOR_SPAN_RE, scanImageSyntax, scanMarks } from "./mdMarks.js";
import { fileMarkdownBody, mathTex, protectedSpans, scanImages, scanMathSpans, scanTables } from "./mdScan.js";
import { NO_MENTIONS, mentionChip, proseMentions } from "./mentions.js";
import { CHIP_RE, refWords } from "./refLabels.js";

// The start of the web link being typed, or null: one the person typed or
// deleted in, the caret at it or in it after, stays source while the caret
// stays on it (a link written by the card, pasted or there when the note
// opened is its chip from the start).
function typedLink(prev, tr) {
  const sel = tr.state.selection.main;
  const typed = tr.isUserEvent("input.type") || tr.isUserEvent("delete");
  if (!sel.empty || (!typed && prev == null)) return null;
  const span = linkSpanAt(tr.state.doc.toString(), sel.head);
  if (!span || span.kind === "ref") return null;
  return typed || tr.changes.mapPos(prev) === span.from ? span.from : null;
}
const typedLinkField = StateField.define({
  create: () => null,
  update: (prev, tr) => (tr.docChanged || tr.selection ? typedLink(prev, tr) : prev),
});

// A web link is the rendered view's chip unless an end of the selection
// stands inside it or it is being typed (typedLink), so a note opens with
// its links as they read, and a caret at a chip's edge keeps it.
function webLinkShown(state, p) {
  const sel = state.selection.main;
  return (sel.from > p.from && sel.from < p.to) || (sel.to > p.from && sel.to < p.to)
    || state.field(typedLinkField, false) === p.from;
}

// The lines of text that start at or after `from` and end at or before
// `to`, as {from, to}.
function linesWithin(text, from, to) {
  const lines = [];
  let at = from;
  if (at > 0 && text[at - 1] !== "\n") {
    const nl = text.indexOf("\n", at);
    if (nl < 0) return lines;
    at = nl + 1;
  }
  for (;;) {
    const nl = text.indexOf("\n", at);
    const end = nl < 0 ? text.length : nl;
    if (end > to) break;
    lines.push({ from: at, to: end });
    if (nl < 0) break;
    at = nl + 1;
  }
  return lines;
}

const DIVIDER = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const ATX = /^ {0,3}(#{1,6})(?:[ \t]+|$)/;

// A Setext heading hides its line break along with the underline. Only
// the structure field can do that. Leave the title to the ordinary prose
// scanner so links, inline code and emphasis still render inside it.
function setextHeadings({ text, pieces, claimed }) {
  const count = claimed.length;
  let i = 0;
  for (const m of text.matchAll(/\n {0,3}(=+|-+)[ \t]*(?=\n|$)/g)) {
    if (!m.index) continue;
    const title = lineAt(text, m.index), to = m.index + m[0].length;
    if (!title.text.trim() || ATX.test(title.text) || DIVIDER.test(title.text)
      || /^(?: {4}| {0,3}(?:\t|>|(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)|[=-]+[ \t]*$))/.test(title.text)) continue;
    // Claims are sorted. A previous block ending here (for example a
    // fence or table) cannot be the title, and owns any dashes inside it.
    while (i < count && claimed[i][1] < title.to) i++;
    if (i < count && claimed[i][0] < to && (claimed[i][0] <= title.from || claimed[i][1] > title.to)) continue;
    const hide = [title.to, to];
    claimed.push(hide);
    pieces.push({ type: "line", from: title.from, to, cls: m[1][0] === "=" ? "cmHeadLine cmH1" : "cmHeadLine cmH2",
      hide: [hide], reveal: "line" });
  }
  if (count !== claimed.length) claimed.sort((a, b) => a[0] - b[0]);
}

// What the whole text must be read for: fences, tables and
// math, claimed in that order, so a "$" or "**" inside code is code, and a
// note's pictures' numbers.
function structure(source, note, objects, tables) {
  const pieces = [];
  // Recognized spans claim their range even while shown raw, so e.g. a `**`
  // inside a math span or inline code never doubles as bold.
  const claimed = [];
  const overlapsClaimed = (from, to) => claimed.some(([a, b]) => from < b && to > a);
  const { body: text, metadata } = objects ? fileMarkdownBody(source) : { body: source, metadata: "" };
  const metaEnd = metadata.length;
  if (metaEnd) claimed.push([0, metaEnd]);
  for (const f of codeFences(text)) {
    if (!f.prefix) { claimed.push([f.from, f.end]); continue; }
    let at = f.from;
    for (const line of text.slice(f.from, f.end).split("\n")) {
      claimed.push([at + (at === f.from ? f.prefix.length : Math.min(f.cont.length, line.length)), at + line.length]);
      at += line.length + 1;
    }
  }
  // A closed fence is a code card; shown as source, and while still open,
  // its lines are mono and tinted, the fence lines dimmed.
  const fences = text.includes("```") ? scanFences(text) : [];
  for (const f of fences) {
    const lines = linesWithin(text, f.from, f.to).map((line) => {
      let cls = "cmCodeLine";
      if (line.from === f.from) cls += " cmCodeFenceLine cmCodeTop";
      else if (f.closed && line.from === f.innerTo) cls += " cmCodeFenceLine cmCodeBot";
      return { type: "line", from: line.from, to: line.to, cls, reveal: null };
    });
    if (!f.closed) { pieces.push(...lines); continue; }
    const code = f.innerTo > f.innerFrom ? text.slice(f.innerFrom, f.innerTo - 1) : "";
    pieces.push({ type: "code", from: f.from, to: f.to, reveal: "touch", code, lang: f.lang, caret: f.innerFrom - f.from, lines });
  }
  // GFM tables (outside fences / display math, which scanTables skips): a
  // table widget unless the selection reaches inside it. Claimed so the
  // pipes and dashes never read as marks. Quoted tables stay raw text.
  const tableSpans = [];
  if (tables && text.includes("|")) {
    scanTables(text).forEach((tb, idx) => {
      if (!tb.editable || overlapsClaimed(tb.from, tb.to)) return;
      claimed.push([tb.from, tb.to]);
      if (objects) tableSpans.push(tb);
      pieces.push({ type: "object", kind: "table", from: tb.from, to: tb.to, reveal: "inside", source: text.slice(tb.from, tb.to), idx });
    });
  }
  const spans = text.includes("$") ? scanMathSpans(text) : [];
  for (const s of spans) {
    if (overlapsClaimed(s.from, s.to)) continue;
    claimed.push([s.from, s.to]);
    const dlen = s.display ? 2 : 1;
    pieces.push({ type: "math", from: s.from, to: s.to, reveal: "math", inner: [s.from + dlen, s.to - dlen], display: s.display, tex: mathTex(text, s) });
  }
  // The unclosed math span being typed at pos, outside closed spans and
  // fences. The text's code is read once, at the first caret asking.
  let code = null;
  const open = (pos) => {
    const um = findMathAtCursor(text, pos, code ??= codeRanges(text));
    if (!um || spans.some((s) => um.start >= s.from && um.end <= s.to)
      || fences.some((f) => um.start >= f.from && um.start < f.to)) return null;
    return { from: um.start - (um.display ? 2 : 1), to: um.end, inner: [um.start, um.end], display: um.display };
  };
  // A note's pictures as the rendered view numbers them (its scan skips
  // images in code and math like the claims do): a picture widget's index.
  const images = note && text.includes("![") ? scanImages(text) : [];
  // Where no link or mention is (protectedSpans: math, fences, inline
  // code), read on the whole text and merged: a window of the prose may
  // start inside a fence, whose closing ``` its slice would read as an
  // opener.
  // The table renderer owns its contents, including any images or HTML.
  const hidden = metaEnd ? [{ from: 0, to: metaEnd }] : [];
  for (const s of protectedSpans(text, tableSpans.length ? spans.concat(tableSpans) : spans)) {
    const last = hidden[hidden.length - 1];
    if (last && s.from <= last.to) last.to = Math.max(last.to, s.to);
    else hidden.push({ from: s.from, to: s.to });
  }
  // A file's HTML can span lines, so it belongs to the field. Claim it
  // before reading links or marks, including while its source is open.
  if (objects) {
    for (const p of objects(text, hidden)) {
      pieces.push(p);
      claimed.push([p.from, p.to]);
    }
  }
  const st = { text: source, pieces, claimed, open, fences, images, hidden, file: !!objects };
  // A Markdown link that holds a line break (its address or title on the
  // next line, as a hard wrap leaves it), and a coloured run whose tag
  // holds one, are the structure's: a prose piece may hide no line break,
  // the field may. The prose reads each, over its lines.
  for (const [a, b] of brokenLines(text)) {
    const inLines = claimed.filter(([c, d]) => c < b && d > a).map(([c, d]) => [c - a, d - a]);
    for (const p of prose(st, a, b, inLines, note, true)) {
      if (p.type === "line" || !text.slice(p.from, p.to).includes("\n")) continue;
      pieces.push(p);
      claimed.push([p.from, p.to]);
    }
  }
  claimed.sort((a, b) => a[0] - b[0]);
  if (objects) setextHeadings(st);
  return st;
}

// The lines [from, to] that hold a Markdown link or a coloured run's tag
// with a line break in it, sorted and apart.
function brokenLines(text) {
  const found = [];
  const add = (re, test) => {
    if (!test.test(text)) return;
    for (const m of text.matchAll(re)) {
      if (!m[0].includes("\n")) continue;
      const end = text.indexOf("\n", m.index + m[0].length);
      found.push([text.lastIndexOf("\n", m.index) + 1, end < 0 ? text.length : end]);
    }
  };
  // what may be one: a "](" its ")" does not follow on its line, a tag
  // that does not close on its line
  add(MD_LINK_RE, /\]\([^)\n]*\n/);
  add(COLOR_SPAN_RE, /<span style="[^">\n]*\n/);
  found.sort((x, y) => x[0] - y[0]);
  const lines = [];
  for (const [a, b] of found) {
    const last = lines[lines.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else lines.push([a, b]);
  }
  return lines;
}

// The ranges of `spans` (sorted, disjoint) that meet from…to, in the
// slice's offsets.
function spansIn(spans, from, to) {
  let lo = 0, hi = spans.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (spans[mid].to > from) hi = mid;
    else lo = mid + 1;
  }
  const out = [];
  for (let i = lo; i < spans.length && spans[i].from < to; i++) out.push({ from: spans[i].from - from, to: spans[i].to - from });
  return out;
}

// The pieces of the whole lines from…to: a note's chips, mentions and
// pictures, the links, the inline marks, then the line constructs, each
// claimed in that order (onto `claimed`, the structure's in the slice).
// Read in the slice, but where code and math are is the whole text's
// (`hidden`); `o` brings its offsets to the document's. A link that
// holds a line break, or a coloured run whose tag does, is left out
// unless `broken` asks for it: a prose piece may hide no line break
// (liveRender.js), and the structure draws those (brokenLines).
function prose(st, from, to, claimed, note, broken = false) {
  const text = st.text.slice(from, to), o = from;
  const file = st.file;
  const pieces = [];
  const hidden = spansIn(st.hidden, from, to);
  const overlapsClaimed = (a, b) => claimed.some(([c, d]) => a < d && b > c);
  const crossesLine = (a, b) => text.slice(a, b).includes("\n");

  if (note) {
    for (const m of text.matchAll(CHIP_RE)) {
      const a = m.index, b = m.index + m[0].length;
      if (overlapsClaimed(a, b)) continue;
      claimed.push([a, b]);
      const embed = m[0].startsWith("!");
      // A [[id|words]] shows its words, what it names as the title.
      pieces.push({ type: "object", kind: "ref", from: o + a, to: o + b, reveal: "touch", id: m[1], embed, words: embed ? "" : refWords(m[2]) });
    }
  }

  // @ mentions (editor/mentions.js), outside inline code: a date or a
  // reminder is a chip, a person one when someone here has that name
  // (note.mentions, App's MentionContext) — any other "@name" stays text.
  // Claimed before the marks, so a username's "_" never reads as emphasis.
  if (note && text.includes("@")) {
    for (const m of proseMentions(text)) {
      if (overlapsClaimed(m.from, m.to) || hidden.some((s) => m.from < s.to && m.to > s.from)) continue;
      const chip = mentionChip(m, note.mentions || NO_MENTIONS);
      if (!chip) continue;
      claimed.push([m.from, m.to]);
      pieces.push({ type: "object", kind: "mention", from: o + m.from, to: o + m.to, reveal: "touch", chip });
    }
  }

  // ![alt](url): the picture itself, like the rendered view (same syntax
  // scan as mdTools' image editing). Claimed before the inline marks so a
  // `*` in the URL or alt never reads as emphasis, and skipped inside code
  // and math like every other construct. Strictly inside: a caret at either
  // end (stepping through the lines, End on its line) keeps the picture;
  // the widget's right-click reveals.
  if (note && text.includes("![")) {
    for (const im of scanImageSyntax(text)) {
      if (overlapsClaimed(im.from, im.to)) continue;
      claimed.push([im.from, im.to]);
      const idx = st.images.findIndex((ob) => ob.from === o + im.from);
      // A picture alone on its line is centred, like the rendered view.
      const lineFrom = text.lastIndexOf("\n", im.from - 1) + 1, nl = text.indexOf("\n", im.from);
      const alone = !text.slice(lineFrom, im.from).trim() && !text.slice(im.to, nl < 0 ? text.length : nl).trim();
      pieces.push({
        type: "object", kind: "image", from: o + im.from, to: o + im.to, reveal: "inside", line: alone ? "cmImgLine" : null,
        url: im.url, alt: im.alt, width: im.width, idx, length: im.to - im.from,
      });
    }
  }

  // The links (linkEdit.js linkSpans, the card's own reading: a Markdown
  // link, a bare or <…> address; its page links are the chips above),
  // found before the marks so that a "_" or "*" of an address never reads
  // as emphasis, while a mark around a whole link still does.
  const links = linkSpans(text, hidden).filter((s) => s.kind !== "ref" && !overlapsClaimed(s.from, s.to)
    && !(file && s.kind === "md" && escapedAt(text, s.from)));

  // Inline marks (table in mdMarks.js, shared with the formatting commands:
  // **bold** and the rest, <u>underline</u> and the colored runs the color
  // row and the "/" colors write): delimiters and tags hidden, the inner text
  // in the mark's class, a colored run in its own style. An empty run (the
  // "/" command's fresh span) stays raw: there is nothing to style, and a
  // zero-length mark decoration throws.
  for (const s of scanMarks(text, claimed, file)) {
    const inner = s.from + s.openLen, outer = s.to - s.closeLen;
    if (outer <= inner || (!broken && crossesLine(s.from, inner))) continue;
    if (links.some((l) => l.from < s.to && s.from < l.to && !(inner <= l.from && l.to <= outer))) continue;
    pieces.push({ type: "mark", from: o + s.from, to: o + s.to, open: s.openLen, close: s.closeLen, cls: s.cls, style: s.style, reveal: "touch" });
  }

  // A note's web link is the rendered view's chip (linkChip), shown as
  // source a bare address link-styled. Any other Markdown link (a file, a
  // path) shows its words, link-styled, until the selection touches it.
  for (const l of links) {
    claimed.push([l.from, l.to]);
    if (!broken && crossesLine(l.from, l.to)) continue;
    if (note && /^https?:\/\//i.test(l.href)) {
      pieces.push({
        type: "object", kind: "weblink", from: o + l.from, to: o + l.to, reveal: webLinkShown,
        span: { kind: l.kind, href: l.href, label: l.label }, raw: l.kind === "bare" ? "cmLinkText" : null,
      });
      continue;
    }
    if (!note && l.kind === "bare") {
      pieces.push({ type: "mark", from: o + l.from, to: o + l.to, open: 0, close: 0, cls: "cmLinkText", reveal: null });
      continue;
    }
    if (l.kind !== "md" || !l.label) continue;
    const words = l.from + 1 + l.label.length;
    pieces.push({ type: "link", from: o + l.from, to: o + l.to, words: [o + l.from + 1, o + words], reveal: "touch" });
  }

  // Line constructs: headings, quotes/callouts, task and bullet markers,
  // horizontal rules. Heading/quote prefixes un-hide while the caret is
  // anywhere on their line; task/bullet markers only when the caret is
  // strictly INSIDE the marker (so editing a todo's text keeps its checkbox).
  // Line pieces are in document offsets; `line` and the claims are the slice's.
  const linePiece = (line, cls, hide, reveal) => ({ type: "line", from: o + line.from, to: o + line.to, cls, hide, reveal });
  // Contiguous "> " lines form one quote run; a run opening with "[!type]"
  // renders as a callout: tinted lines, colored bold title, marker hidden.
  const quoteRun = [];
  const flushQuoteRun = () => {
    if (!quoteRun.length) return;
    // The marker may carry Obsidian's fold flag ("[!note]-" / "+"), hidden
    // with the rest of it (callouts.js CALLOUT_MARKER_RE); a foldable
    // callout's title is a <summary>, a little further from the body.
    const co = quoteRun[0].line.text.match(/^> ?\[!(\w+)\]([-+]?)[ \t]*/);
    const type = co ? calloutType(co[1]) : null;
    quoteRun.forEach(({ line, prefixLen }, i) => {
      let cls = "cmQuoteLine";
      if (type) {
        cls += ` cmCalloutLine cmCallout-${type}`;
        if (i === 0) cls += co[2] ? " cmCalloutFirst cmCalloutFold" : " cmCalloutFirst";
        if (i === quoteRun.length - 1) cls += " cmCalloutLast";
      }
      const hideLen = i === 0 && type ? co[0].length : prefixLen;
      const hides = hideLen && !overlapsClaimed(line.from, line.from + hideLen);
      pieces.push(linePiece(line, cls, hides ? [[o + line.from, o + line.from + hideLen]] : null, "line"));
      if (hides && i === 0 && type && line.text.length > hideLen && !overlapsClaimed(line.from + hideLen, line.to)) {
        pieces.push({ type: "mark", from: o + line.from + hideLen, to: o + line.to, open: 0, close: 0, cls: "cmCalloutTitle", reveal: "line" });
      }
    });
    quoteRun.length = 0;
  };
  // A line's markdown after its quote marks (`off` characters): a heading,
  // a task or bullet marker, a numbered marker or a rule, so a list in a
  // quote or callout renders as it does outside one.
  const lineBody = (line, off) => {
    const body = line.text.slice(off), at = line.from + off;
    const h = (file ? ATX : /^(#{1,6}) /).exec(body);
    if (h) {
      const hide = overlapsClaimed(at, at + h[0].length) ? null : [[o + at, o + at + h[0].length]];
      // Closing ATX hashes require whitespace. A trailing C# or escaped
      // hash belongs to the heading, even when followed by whitespace.
      if (file && hide) {
        let end = body.trimEnd().length;
        if (body[end - 1] === "#") {
          while (body[end - 1] === "#") end--;
          if (end >= h[0].length && /[ \t]/.test(body[end - 1])) {
            while (end > h[0].length && /[ \t]/.test(body[end - 1])) end--;
            if (!overlapsClaimed(at + end, line.to)) hide.push([o + at + end, o + line.to]);
          }
        }
      }
      pieces.push(linePiece(line, `cmHeadLine cmH${h[1].length}`, hide, "line"));
      return;
    }
    // Spaced thematic breaks take precedence over list markers.
    if ((file ? DIVIDER.test(body) : /^(-{3,}|\*{3,}|_{3,})$/.test(body.trim())) && !overlapsClaimed(at, line.to)) {
      pieces.push({ type: "marker", widget: "hr", from: o + at, to: o + line.to, reveal: "line" });
      return;
    }
    const task = /^(\s*)([-*+] \[)( |x|X)\] /.exec(body);
    if (task) {
      const mFrom = at + task[1].length;
      const mTo = at + task[0].length;
      const checked = task[3] !== " ";
      if (checked) pieces.push(linePiece(line, "cmTaskDone", null, null));
      if (!overlapsClaimed(mFrom, mTo)) {
        pieces.push({ type: "marker", widget: "task", from: o + mFrom, to: o + mTo, reveal: "inside", checked, checkOffset: task[2].length });
      }
      return;
    }
    // (Not a task marker being typed, "- [ ]": a link's "[words](…)" is text.)
    const bullet = /^(\s*)[-*+] (?!\[[ xX]\])\S/.exec(body);
    if (bullet) {
      const bFrom = at + bullet[1].length;
      // Include the space in the marker's width. A caret between the dash
      // and its space still shows the source, as it does in a task.
      if (!overlapsClaimed(bFrom, bFrom + 2)) {
        pieces.push({ type: "marker", widget: "bullet", label: "• ", from: o + bFrom, to: o + bFrom + 2, reveal: "inside" });
      }
      return;
    }
    // A numbered marker stays text, in tabular figures: Inter's own are
    // proportional, so "1. " would be narrower than "2. " and the items'
    // text would not line up (the rendered view hangs its markers outside).
    const num = (file ? /^(\s*)\d{1,9}[.)][ \t]+/ : /^(\s*)\d+[.)] /).exec(body);
    if (num) {
      const nFrom = at + num[1].length, nTo = at + num[0].length;
      if (!overlapsClaimed(nFrom, nTo)) pieces.push({ type: "mark", from: o + nFrom, to: o + nTo, open: 0, close: 0, cls: "cmListNum", reveal: null });
      return;
    }
  };
  let start = 0;
  for (const lineText of text.split("\n")) {
    const line = { from: start, to: start + lineText.length, text: lineText };
    start = line.to + 1;
    // Lines inside a ``` fence are code, not markdown: no headings, bullets
    // or rules (the fence's own piece styles them).
    if (st.fences.some((f) => o + line.from >= f.from && o + line.to <= f.to)
      || (file && hidden.some((s) => line.from >= s.from && line.to <= s.to))) {
      flushQuoteRun();
      continue;
    }
    const q = /^> ?/.exec(line.text);
    if (q) {
      quoteRun.push({ line, prefixLen: q[0].length });
      // A callout's marker line is its title, not a list item.
      if (quoteRun.length > 1 || !/^> ?\[!\w+\]/.test(line.text)) {
        lineBody(line, /^(?:> ?)+/.exec(line.text)[0].length);
      }
      continue;
    }
    flushQuoteRun();
    lineBody(line, 0);
  }
  flushQuoteRun();
  return pieces;
}

export function markdownLive({ note = null, objects = null, tables = !!note } = {}) {
  return {
    structure: (text) => structure(text, note, objects, tables),
    prose: (st, from, to, claimed) => prose(st, from, to, claimed, note),
    widgets: {},
    extensions: note ? [typedLinkField] : [],
  };
}
