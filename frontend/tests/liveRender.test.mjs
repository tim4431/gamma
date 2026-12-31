// The live renderer (src/editor/liveRender.js) with Markdown
// (src/editor/liveMarkdown.js) and LaTeX (src/editor/liveTex.js), on an
// EditorState: what its structure field draws, what a host's reveal source
// and refresh do to it (the code view's: a hunk, a range), the windows its
// prose is read in, a language's prose read over a window of whole lines,
// KaTeX's error placed on a .tex file's text, and nothing drawn past the
// longest text it draws.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ChangeSet, EditorState, StateEffect, StateField } from "@codemirror/state";
import { EditorView, WidgetType } from "@codemirror/view";
import { LIVE_MAX, liveRender, mathPreview, proseDecos, proseWindows, refreshLive, revealSource, windowClaims } from "../src/editor/liveRender.js";
import { markdownLive } from "../src/editor/liveMarkdown.js";
import { texLive } from "../src/editor/liveTex.js";
import { latexErrors } from "../src/editor/latexLint.js";
import { fileMarkdown } from "../src/documents/fileMarkdown.js";
import { pendingPieces } from "../src/documents/pendingEdits.js";
import { diffField, pendingDecorations, setDiff } from "../src/documents/viewers/textDiff.js";
import { hunkReveal, pendingDiff, setPending } from "../src/documents/viewers/pendingDiff.js";
import { highlightField, highlightReveal, setHighlights } from "../src/documents/viewers/textMarks.js";

// Decorations as "from-to what": a widget's class name and label, else the
// class it sets ("hidden" for a replace without one).
function list(set) {
  const out = [];
  for (const it = set.iter(); it.value; it.next()) {
    const { widget, class: cls } = it.value.spec;
    out.push(`${it.from}-${it.to} ${widget ? widget.constructor.name + (widget.label ? `:${widget.label}` : "") : cls || "hidden"}`);
  }
  return out;
}
// What the structure field draws.
const drawn = (state) => list(state.facet(EditorView.decorations).find((v) => typeof v !== "function"));

class Chip extends WidgetType {
  constructor(label) { super(); this.label = label; }
  eq(other) { return other.label === this.label; }
  toDOM() { return null; }
}

test("a construct a host keeps shows its source, and the host's change alone draws it again", () => {
  const keepAll = StateEffect.define();
  const kept = StateField.define({
    create: () => false,
    update: (v, tr) => tr.effects.find((e) => e.is(keepAll))?.value ?? v,
  });
  const source = { keep: (state, from) => state.field(kept) && from === 0, changed: (a, b) => a.field(kept) !== b.field(kept) };
  const doc = "$x$ and $y$ **b**";
  let state = EditorState.create({ doc, selection: { anchor: doc.length }, extensions: [kept, revealSource.of(source), liveRender(markdownLive())] });
  assert.deepEqual(drawn(state), ["0-3 MathWidget", "8-11 MathWidget"]);
  state = state.update({ effects: keepAll.of(true) }).state;
  assert.deepEqual(drawn(state), ["0-3 cmMathRaw", "8-11 MathWidget"], "the formula at 0 shows its source");
  state = state.update({ effects: keepAll.of(false) }).state;
  assert.equal(drawn(state)[0], "0-3 MathWidget");
});

test("a host's refresh draws its widgets again from its context, the text and the selection unchanged", () => {
  const ctx = { caption: "first" };
  const language = { ...markdownLive({ note: { mentions: null } }), widgets: { table: () => new Chip(ctx.caption) } };
  let state = EditorState.create({ doc: "| a | b |\n|---|---|\n| 1 | 2 |\n\nafter", extensions: liveRender(language) });
  assert.deepEqual(drawn(state), ["0-29 Chip:first"]);
  ctx.caption = "second"; // the context changed
  state = state.update({}).state;
  assert.deepEqual(drawn(state), ["0-29 Chip:first"], "nothing told the field");
  state = state.update({ effects: refreshLive.of(null) }).state;
  assert.deepEqual(drawn(state), ["0-29 Chip:second"]);
});

// Lines "`prefix` 0" to "`prefix` n-1", each its own paragraph when `apart`.
const lines = (n, prefix = "line", apart = false) => Array.from({ length: n }, (_, i) => `${prefix} ${i}`).join(apart ? "\n\n" : "\n");
const markdownState = (doc) => EditorState.create({ doc, extensions: liveRender(markdownLive()) });
const fileState = (doc) => EditorState.create({ doc, extensions: liveRender(fileMarkdown()) });
const proseOf = (state) => list(proseDecos(state, [{ from: 0, to: state.doc.length }]));

test("Markdown files render underscore emphasis with nesting, leaving names, code and escapes alone", () => {
  const source = "_outer __inner__ tail_";
  const state = fileState(source);
  assert.deepEqual(proseOf(state), ["0-1 hidden", "1-21 cmEm", "7-9 hidden", "9-14 cmStrong", "14-16 hidden", "21-22 hidden"]);
  const edit = state.update({ selection: { anchor: source.indexOf("inner") } }).state;
  assert.deepEqual(proseOf(edit), [], "moving into the nested passage reveals both pairs of markers");
  assert.equal(edit.doc.toString(), source);
  assert.deepEqual(proseOf(fileState("___both___")), ["0-3 hidden", "3-7 cmStrong cmEm", "7-10 hidden"]);
  const literal = "load_user_data 汉_字_识别 a__b__c \\_no_ \\*no* \\[words](url) _one\ntwo_";
  assert.deepEqual(proseOf(fileState(literal)), []);
  assert.deepEqual(proseOf(fileState("`_code_` $x_y_z$")), ["0-1 hidden", "1-7 cmInlineCode", "7-8 hidden"]);
  assert.deepEqual(proseOf(markdownState(source)), [], "plain live Markdown keeps its previous behavior");
});

test("Setext underlines fold with their title and reveal from either line, never from code or lists", () => {
  const state = fileState("Title\n===\n\nSubtitle\n----\n\n- - -\n2)\tthing");
  assert.deepEqual(drawn(state), ["0-0 cmHeadLine cmH1", "5-9 hidden", "11-11 cmHeadLine cmH2", "19-24 hidden"]);
  assert.deepEqual(proseOf(state), ["26-31 HrWidget", "32-35 cmListNum"], "only the spaced divider becomes a rule");
  for (const anchor of [2, 8]) {
    const edit = state.update({ selection: { anchor } }).state;
    assert.deepEqual(drawn(edit), ["0-0 cmHeadLine cmH1", "11-11 cmHeadLine cmH2", "19-24 hidden"]);
  }
  const raw = fileState("~~~txt\nTitle\n===\n# heading\n~~~\n\n- Item\n---\n\n* * *\n_ _ _");
  assert.deepEqual(drawn(raw), []);
  assert.equal(proseOf(raw).filter((p) => p.endsWith("HrWidget")).length, 3);
  assert.ok(!proseOf(raw).some((p) => p.includes("cmHeadLine")));
});

test("ATX headings hide closing hashes with the opener, preserving literal hashes", () => {
  const state = fileState(" # A ###\n## C#\n# \\#");
  assert.deepEqual(proseOf(state), ["0-0 cmHeadLine cmH1", "0-3 hidden", "4-8 hidden",
    "9-9 cmHeadLine cmH2", "9-12 hidden", "15-15 cmHeadLine cmH1", "15-17 hidden"]);
  const edit = state.update({ selection: { anchor: 6 } }).state;
  assert.deepEqual(proseOf(edit).slice(0, 2), ["0-0 cmHeadLine cmH1", "9-9 cmHeadLine cmH2"]);
});

test("YAML metadata stays editable and its delimiters cannot turn into headings or rules", () => {
  const front = "---\ntitle: _Draft_\nprice: $5\nimage: ![logo](logo.png)\n---";
  const state = fileState(front + "\n# Title\n\n$x$");
  const n = front.length;
  assert.equal(state.doc.sliceString(0, n), front);
  assert.deepEqual(drawn(state), [`${n + 10}-${n + 13} MathWidget`]);
  assert.deepEqual(proseOf(state), [`${n + 1}-${n + 1} cmHeadLine cmH1`, `${n + 1}-${n + 3} hidden`]);
  assert.equal(proseOf(fileState("---\n\nText\n\n---")).filter((p) => p.endsWith("HrWidget")).length, 2);
});

test("file objects skip the entire table, with its own images and code, in source order", () => {
  const table = "| Name | Data |\n| --- | --- |\n| `test` | ![pic](x.png) |";
  const doc = "$x$\n\n" + table + "\n\n$y$";
  const objects = (text, hidden) => {
    assert.deepEqual(hidden.map(({ from, to }) => text.slice(from, to)), ["$x$", table, "$y$"]);
    return [];
  };
  const st = markdownLive({ tables: true, objects }).structure(doc);
  assert.deepEqual(st.pieces.filter((p) => p.kind === "table").map((p) => p.source), [table]);
  assert.equal(markdownLive().structure(doc).pieces.some((p) => p.kind === "table"), false);
});

test("a list marker includes its space and a caret inside the bullet reveals the source", () => {
  const doc = "- one\n2. two";
  const markers = (anchor) => {
    const state = EditorState.create({ doc, selection: { anchor }, extensions: liveRender(markdownLive()) });
    return list(proseDecos(state, [{ from: 0, to: doc.length }]));
  };
  assert.deepEqual(markers(2), ["0-2 MarkerWidget:• ", "6-9 cmListNum"]);
  assert.deepEqual(markers(1), ["6-9 cmListNum"]);
});

test("a text of at most 20,000 characters is read whole for its prose, wherever the screen is", () => {
  const state = markdownState("a\n".repeat(10000));
  assert.equal(state.doc.length, 20000);
  assert.deepEqual(proseWindows(state, [{ from: 100, to: 200 }]), [{ from: 0, to: 20000 }]);
});

test("a longer text is read in the paragraphs on screen, to their blank lines, past a blank line a construct holds, within 200 lines", () => {
  const state = markdownState(["para a1", "para a2", "", "para b1", "```", "code", "", "code", "```", "para b2", "", "para c1", "", lines(3000, "filler", true)].join("\n"));
  const at = (n) => state.doc.line(n).from, end = (n) => state.doc.line(n).to;
  // the screen holds para b1: its paragraph runs from the blank line above
  // to the one below the fence, past the fence's own blank line
  assert.deepEqual(proseWindows(state, [{ from: at(4), to: end(4) }]), [{ from: at(3), to: at(11) }]);
  // a blank line on screen reads no paragraph beyond it
  assert.deepEqual(proseWindows(state, [{ from: at(3), to: at(3) }]), [{ from: at(3), to: at(3) }]);
  // two ranges whose paragraphs meet are one window
  assert.deepEqual(proseWindows(state, [{ from: at(4), to: end(4) }, { from: at(12), to: end(12) }]), [{ from: at(3), to: at(13) }]);
  // with no blank line, 200 lines past each visible edge
  const solid = markdownState(lines(3000));
  assert.deepEqual(proseWindows(solid, [{ from: solid.doc.line(1000).from, to: solid.doc.line(1100).to }]),
    [{ from: solid.doc.line(800).from, to: solid.doc.line(1300).to }]);
  // or 32 KB, on lines of 1,000 characters
  const wide = markdownState(Array.from({ length: 200 }, () => "w".repeat(999)).join("\n"));
  assert.deepEqual(proseWindows(wide, [{ from: wide.doc.line(100).from, to: wide.doc.line(100).to }]),
    [{ from: wide.doc.line(68).from, to: wide.doc.line(132).to }]);
});

test("a prose piece that would hide a line break draws nothing, its source shown; Markdown's are the structure's", () => {
  // a link whose address or title is on the next line, and a coloured run
  // whose tag breaks, are drawn by the field, as a note drew them before
  const text = "see [words](\nnotes/a.md) and **b** [w](https://x.org\n\"title\") <span style=\"color:\nred\">c</span>";
  const st = markdownLive().structure(text);
  assert.deepEqual(markdownLive().prose(st, 0, text.length, windowClaims(st.claimed, 0, text.length)).map((p) => p.type), ["mark"]);
  const at = (s) => text.indexOf(s);
  assert.deepEqual(drawn(EditorState.create({ doc: text, extensions: liveRender(markdownLive()) })), [
    `4-5 hidden`, `5-10 cmLinkText`, `10-${at(" and")} hidden`,
    `${at("[w]")}-${at("[w]") + 1} hidden`, `${at("[w]") + 1}-${at("[w]") + 2} cmLinkText`, `${at("[w]") + 2}-${at(" <span")} hidden`,
    `${at("<span")}-${at("c</span>")} hidden`, `${at("c</span>")}-${at("c</span>") + 1} cmColorSpan`, `${at("c</span>") + 1}-${text.length} hidden`,
  ]);
  // a language's piece that hides one anyway is left out, the rest drawn
  const language = {
    structure: (t) => ({ text: t, pieces: [], claimed: [], open: () => null }),
    prose: () => [
      { type: "mark", from: 0, to: 7, open: 4, close: 1, cls: "cmStrong", reveal: "touch" },
      { type: "mark", from: 8, to: 12, open: 1, close: 1, cls: "cmEm", reveal: "touch" },
    ],
    widgets: {},
  };
  const state = EditorState.create({ doc: "\\b{\nab} *it* tail", selection: { anchor: 17 }, extensions: liveRender(language) });
  assert.deepEqual(list(proseDecos(state, [{ from: 0, to: state.doc.length }])), ["8-9 hidden", "9-11 cmEm", "11-12 hidden"]);
});

test("Markdown's prose over a window of whole lines is the whole text's prose in it, in document offsets", () => {
  const paragraph = (n) => [
    `# Head ${n} with **bold** and [words](notes/${n}.md)`,
    `> [!note] Callout ${n}`,
    `> - [x] done ${n} at https://example.com/${n}`,
    `1. [[p${n}]] and @today, ==hl== and ![pic](${n}.png) and $x_${n}$`,
    "---",
  ].join("\n");
  const text = [1, 2, 3].map(paragraph).join("\n\n");
  const note = { labels: {}, mentions: { me: "", known: new Set() } };
  const { structure, prose } = markdownLive({ note });
  const st = structure(text);
  const read = (from, to) => prose(st, from, to, windowClaims(st.claimed, from, to));
  const whole = read(0, text.length);
  let from = 0;
  for (const part of text.split("\n\n")) {
    const to = from + part.length;
    const inWindow = whole.filter((p) => p.from >= from && p.to <= to);
    assert.ok(inWindow.some((p) => p.kind === "image") && inWindow.some((p) => p.type === "line"));
    assert.deepEqual(read(from, to), inWindow, `the window ${from}-${to}`);
    from = to + 2;
  }
});

test("a window that starts inside a code fence reads the links, mentions and marks after it as the whole text does", () => {
  const filler = lines(400, "Filler paragraph with a few words", true);
  const after = "2. Then read the [guide](https://example.com/guide), [notes](docs/a.md) and @today with **bold**.";
  const fences = {
    "a list item's fence holding a blank line": ["1. Install it:", "   ```bash", "   npm install", "", "   npm run build", "   ```"].join("\n"),
    "a fence longer than the reach": ["```js", ...Array.from({ length: 250 }, (_, i) => `const v${i} = ${i};`), "```"].join("\n"),
  };
  const note = { labels: {}, mentions: { me: "", known: new Set() } };
  for (const [name, fence] of Object.entries(fences)) {
    const text = [filler, `${fence}\n${after}`, filler].join("\n\n");
    const at = text.indexOf(after);
    // the screen starts on the line after the fence
    const [w] = proseWindows(markdownState(text), [{ from: at, to: at + after.length }]);
    assert.ok(w.from > text.indexOf(fence) && w.from < at, `${name}: the window starts inside the fence`);
    for (const language of [markdownLive(), markdownLive({ note })]) {
      const st = language.structure(text);
      const read = (from, to) => language.prose(st, from, to, windowClaims(st.claimed, from, to))
        .filter((p) => p.from >= at && p.to <= at + after.length);
      const got = read(w.from, w.to);
      assert.equal(got.filter((p) => p.type === "link" || p.kind === "weblink").length, 2, `${name}: both links`);
      assert.deepEqual(got, read(0, text.length), name);
    }
  }
});

// A .tex file as the code view draws it: the renderer before the hunks and
// the ranges, each a reason to show source.
const PAPER = ["\\section{Energy}", "The energy $E_0$ of level 0.", "The energy $E_1 = \\hbar\\omega$ of level 1.", "The energy $E_2$ of level 2."].join("\n");
const paperState = (extensions = [], doc = PAPER) => EditorState.create({ doc, extensions: [
  liveRender(texLive), revealSource.of(hunkReveal), revealSource.of(highlightReveal), diffField, highlightField, ...extensions] });
const formulas = (state) => drawn(state).filter((d) => /MathWidget|cmMathRaw/.test(d));

test("a formula a hunk's lines hold shows its source, the formulas outside it stay drawn, and its going draws it again", () => {
  let state = paperState();
  assert.deepEqual(formulas(state).map((d) => d.split(" ")[1]), ["MathWidget", "MathWidget", "MathWidget"]);
  const hunk = { blockId: "file:a", line: 3, before: "The energy $E_1 = h\\nu$ of level 1.\n", after: "The energy $E_1 = \\hbar\\omega$ of level 1.\n", hash: "v1", type: "file" };
  state = state.update({ effects: setDiff.of({ changes: [hunk], fileHash: "v1" }) }).state;
  assert.deepEqual(formulas(state).map((d) => d.split(" ")[1]), ["MathWidget", "cmMathRaw", "MathWidget"], "what came and went is marked in the TeX");
  // typing elsewhere maps the hunk's lines with their text: still source
  state = state.update({ changes: { from: 0, insert: "% a comment\n" } }).state;
  assert.deepEqual(formulas(state).map((d) => d.split(" ")[1]), ["MathWidget", "cmMathRaw", "MathWidget"]);
  state = state.update({ effects: setDiff.of({ changes: [], fileHash: "v1" }) }).state;
  assert.deepEqual(formulas(state).map((d) => d.split(" ")[1]), ["MathWidget", "MathWidget", "MathWidget"]);
});

test("the reader's typing in Reviewing shows the source of every formula on the lines it touches, as its saved hunk will", () => {
  // the typing drawn as pendingDiff.js draws it, its edits on the text saved
  const typed = (state, from, insert) => {
    const local = ChangeSet.of({ from, insert }, state.doc.length);
    const next = state.update({ changes: local }).state;
    const edits = pendingPieces({ base: state.doc, doc: next.doc, local });
    return next.update({ effects: setPending.of(pendingDecorations(next.doc, edits)) }).state;
  };
  const base = paperState([pendingDiff(() => null)]);
  const shown = (state) => formulas(state).map((d) => d.split(" ")[1]);
  // an "s" typed in line 3's "level", away from its formula
  assert.deepEqual(shown(typed(base, PAPER.indexOf("level 1") + 5, "s")), ["MathWidget", "cmMathRaw", "MathWidget"]);
  // a new line typed at line 2's end: the typing's lines are line 2 (its
  // head above it) and the new one, and the line below keeps its formula
  assert.deepEqual(shown(typed(base, PAPER.indexOf("\nThe energy $E_1"), "\nnew")), ["cmMathRaw", "MathWidget", "MathWidget"]);
});

test("a range shows a formula's source when an end of it or its lost tag lies in the formula, and washes around one it covers", () => {
  // columns are code points from 0: line 2 is "The energy $E_0$ of level 0.", its formula at 11-16
  const range = (id, line, col, end, endCol, extra = {}) => ({ id, color: "#ffeb3b", quote: "q",
    position: { line, col, end, end_col: endCol, prefix: "", suffix: "", hash: "v1", ...extra } });
  const shown = (highlights, doc = PAPER) => {
    const state = paperState([], doc).update({ effects: setHighlights.of({ highlights, fileHash: "v1" }) }).state;
    return formulas(state)[0].split(" ")[1];
  };
  assert.equal(shown([range("a", 2, 4, 2, 13)]), "cmMathRaw", "an end inside it");
  assert.equal(shown([range("a", 2, 11, 2, 20)]), "cmMathRaw", "an end at its edge, the mark meeting it");
  assert.equal(shown([range("a", 2, 4, 2, 20)]), "MathWidget", "covered past both edges: washed around it, drawn");
  assert.equal(shown([range("a", 2, 17, 2, 25)]), "MathWidget", "on its line beyond it: the line's cue reveals nothing");
  assert.equal(shown([range("a", 2, 0, 2, 11)]), "MathWidget", "a mark ending where it starts only touches it");
  // a lost range's tag stands at its old first line's start: inside an
  // environment's drawing it shows the source, so the tag is seen
  const display = ["Before.", "\\begin{equation}", "a = b", "\\end{equation}", "After."].join("\n");
  assert.equal(shown([range("l", 3, 0, 3, 2, { lost: true })], display), "cmMathRaw");
  assert.equal(shown([range("l", 5, 0, 5, 2, { lost: true })], display), "MathWidget");
});

test("a file opens with its first line drawn: the default caret at 0 is none placed, until a selection or focus places one", () => {
  const doc = "\\section{Method}\nWe use $x$ here.";
  const firstLine = (state) => list(proseDecos(state, [{ from: 0, to: state.doc.length }])).filter((d) => +d.split("-")[0] < 16);
  const opened = EditorState.create({ doc, extensions: liveRender(texLive) });
  assert.deepEqual(firstLine(opened), ["0-0 cmHeadLine cmH1", "0-9 hidden", "15-16 hidden"], "the heading drawn, its command hidden");
  const placed = opened.update({ selection: { anchor: 0 } }).state;
  assert.deepEqual(firstLine(placed), ["0-0 cmHeadLine cmH1"], "a caret placed on its line shows its source");
  // a formula at the text's start: drawn at the default caret, its source at a key's
  const math = EditorState.create({ doc: "$x$ starts", extensions: liveRender(markdownLive()) });
  assert.deepEqual(drawn(math), ["0-3 MathWidget"]);
  assert.deepEqual(drawn(math.update({ selection: { anchor: 0 } }).state), ["0-3 cmMathRaw"]);
  // a caret given as the view is made is placed
  assert.deepEqual(drawn(EditorState.create({ doc: "$x$ starts", selection: { anchor: 1 }, extensions: liveRender(markdownLive()) })), ["0-3 cmMathRaw"]);
});

test("KaTeX's error in a shown environment lands on the file's text, past the name it is drawn under", () => {
  const doc = "\\begin{align}\na &= \\nosuch b\n\\end{align}";
  const caret = doc.indexOf("a &=") + 1;
  const state = EditorState.create({ doc, selection: { anchor: caret }, extensions: liveRender(texLive) });
  const errors = drawn(state).filter((d) => d.endsWith("cmLatexErr")).map((d) => d.split(" ")[0].split("-").map(Number));
  assert.deepEqual(errors.map(([a, b]) => doc.slice(a, b)), ["\\nosuch"]);
});

test("the preview tracks a file's macros and the caret in a rewritten environment, open or closed", () => {
  const body = "x &= \\energy + y";
  const doc = "\\newcommand{\\energy}{E_0}\n\\begin{document}\n\\begin{align}" + body;
  const opened = EditorState.create({ doc, selection: { anchor: doc.lastIndexOf("+") }, extensions: liveRender(texLive) });
  const closed = opened.update({ changes: { from: doc.length, insert: "\\end{align}" } }).state;
  for (const state of [opened, closed]) {
    const { tex, display, macros, caret, from, to } = mathPreview(state);
    assert.equal(state.sliceDoc(from, to), body);
    assert.equal(tex, "\\begin{align*}" + body + "\\end{align*}");
    assert.equal(tex[caret], "+");
    assert.deepEqual(latexErrors(tex, display, macros), []);
  }
  const outside = closed.update({ selection: { anchor: closed.doc.length } }).state;
  assert.equal(mathPreview(outside), null);
});

test("preview follows each language's math and closes on selection or leaving the body", () => {
  const preview = (doc, language, anchor, head = anchor) =>
    mathPreview(EditorState.create({ doc, selection: { anchor, head }, extensions: language ? liveRender(language) : [] }));
  const md = markdownLive();
  assert.equal(preview("\\(x\\)", texLive, 3).tex, "x");
  assert.equal(preview("\\(x\\)", md, 3), null);
  assert.equal(preview("\\(x\\)", texLive, 4), null);
  assert.equal(preview("\\(x\\)", texLive, 2, 3), null);
  assert.equal(preview("% $x$", texLive, 4), null);
  assert.equal(preview("$x$", null, 2), null);
  assert.equal(preview("$x", md, 2).tex, "x");
  assert.equal(preview("> $$\n> x\n> $$", md, 8).tex.trim(), "x");
  assert.equal(preview("~~~\n$x$\n~~~", md, 6), null);
});

test("raw math's brackets skip a % comment to its line's end, and a \\% is a character", () => {
  const doc = "\\begin{align}\n  a &= (b) % from (2\n  c &= 50\\% (d\n\\end{align}";
  const state = EditorState.create({ doc, selection: { anchor: doc.indexOf("c &=") }, extensions: liveRender(texLive) });
  const brackets = drawn(state).filter((d) => /cmBk/.test(d)).map((d) => {
    const [range, cls] = d.split(" ");
    const [a, b] = range.split("-").map(Number);
    return `${doc.slice(a, b)}@${a} ${cls}`;
  });
  const at = (s) => doc.indexOf(s);
  assert.deepEqual(brackets, [`(@${at("(b)")} cmBk0`, `)@${at("(b)") + 2} cmBk0`, `(@${at("(d")} cmBkErr`]);
});

test("a text longer than LIVE_MAX characters is not drawn at all; one at it is", () => {
  const line = "$x$ and \\textbf{bold}\n";
  const filler = (n) => "%".repeat(n - line.length);
  const at = EditorState.create({ doc: line + filler(LIVE_MAX), selection: { anchor: LIVE_MAX }, extensions: liveRender(texLive) });
  assert.equal(at.doc.length, LIVE_MAX);
  assert.deepEqual(drawn(at), ["0-3 MathWidget"]);
  assert.equal(list(proseDecos(at, proseWindows(at, [{ from: 0, to: 100 }]))).length, 3, "\\textbf{ hidden, bold, } hidden");
  const over = at.update({ changes: { from: at.doc.length, insert: "%" } }).state;
  assert.deepEqual(drawn(over), []);
  assert.deepEqual(proseWindows(over, [{ from: 0, to: 100 }]), []);
});
