// npm run test:perf (from frontend/) — the live renderer
// (src/editor/liveRender.js) on a 5,000-line Markdown file, held to budgets
// (docs/dev/debugging.md "Performance budgets"): the prose of the paragraphs
// on screen, which its view plugin reads on every update, and a key and a
// caret move, each building the structure field's decorations again (the
// key reading the structure again first) and reading that prose. Then a
// 5,000-line LaTeX paper (src/editor/liveTex.js): its structure, and a key.
import assert from "node:assert/strict";
import { test } from "node:test";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { fileMarkdown } from "../../src/documents/fileMarkdown.js";
import { liveRender, proseDecos, proseWindows } from "../../src/editor/liveRender.js";
import { texLive, texStructure } from "../../src/editor/liveTex.js";
import { markdownFile, texFile } from "./fixtures.mjs";
import { budget, measure } from "./measure.mjs";

const text = markdownFile();
const language = fileMarkdown();
const { pieces } = language.structure(text);
const base = EditorState.create({ doc: text, extensions: liveRender(language) });
// 60 lines on screen, from line 2,500
const screen = [{ from: base.doc.line(2500).from, to: base.doc.line(2560).to }];
const prose = (state) => proseDecos(state, proseWindows(state, screen));
const formulas = (state) => {
  let n = 0;
  const set = state.facet(EditorView.decorations).find((v) => typeof v !== "function");
  for (const it = set.iter(); it.value; it.next()) if (it.value.spec.widget?.constructor.name === "MathWidget") n++;
  return n;
};
const marks = (set) => {
  const out = [];
  for (const it = set.iter(); it.value; it.next()) out.push(`${it.from}-${it.to} ${it.value.spec.class || ""}`);
  return out;
};

test("the prose of 60 lines on screen in a 5,000-line Markdown file", async (t) => {
  const windows = proseWindows(base, screen);
  assert.equal(windows.length, 1);
  assert.ok(windows[0].from <= screen[0].from && windows[0].to >= screen[0].to);
  assert.ok(windows[0].to - windows[0].from < 2 * (screen[0].to - screen[0].from), "the window is the screen's paragraphs");
  const whole = marks(proseDecos(base, [{ from: 0, to: text.length }])).filter((m) => {
    const [from, to] = m.split(" ")[0].split("-").map(Number);
    return from >= windows[0].from && to <= windows[0].to;
  });
  assert.ok(whole.length > 50);
  assert.deepEqual(marks(prose(base)), whole, "the whole text's prose there");
  budget(t, await measure(() => prose(base)), 3);
});

test("a key in the middle of a 5,000-line Markdown file: the structure, its decorations and the prose on screen", async (t) => {
  const at = base.doc.line(2530).to;
  const key = () => {
    const state = base.update({ changes: { from: at, insert: "x" }, selection: { anchor: at + 1 }, userEvent: "input.type" }).state;
    return prose(state) && state;
  };
  assert.ok(pieces.filter((p) => p.type === "math").length > 400);
  assert.equal(formulas(key()), formulas(base), "every formula drawn again");
  budget(t, await measure(key), 30);
});

// The text's code is read once per text, at the first caret asking for
// the formula being written (liveMarkdown.js open): the warmups pay it.
test("a caret move into a formula of a 5,000-line Markdown file: the structure's decorations and the prose on screen", async (t) => {
  const formula = pieces.find((p) => p.type === "math" && p.from > screen[0].from);
  const move = () => {
    const state = base.update({ selection: { anchor: formula.inner[0] + 1 } }).state;
    return prose(state) && state;
  };
  assert.equal(formulas(move()), formulas(base) - 1, "the formula at the caret shows its source");
  budget(t, await measure(move), 5);
});

const paper = texFile();

test("the structure of a 5,000-line LaTeX paper", async (t) => {
  const st = texStructure(paper);
  assert.ok(st.pieces.length > 1000 && st.items.length > 200);
  assert.ok(st.pieces.some((p) => p.env === "align") && Object.hasOwn(st.macros.table, "\\tr"));
  budget(t, await measure(() => texStructure(paper)), 8);
});

test("a key in the middle of a 5,000-line LaTeX paper: the structure, its decorations and the prose on screen", async (t) => {
  const state = EditorState.create({ doc: paper, extensions: liveRender(texLive) });
  const view = [{ from: state.doc.line(2500).from, to: state.doc.line(2560).to }];
  const at = state.doc.line(2530).to;
  const key = () => {
    const next = state.update({ changes: { from: at, insert: "x" }, selection: { anchor: at + 1 }, userEvent: "input.type" }).state;
    return proseDecos(next, proseWindows(next, view)) && next;
  };
  assert.ok(formulas(state) > 1000);
  assert.equal(formulas(key()), formulas(state), "every formula drawn again");
  assert.ok(marks(proseDecos(state, proseWindows(state, view))).length > 20);
  budget(t, await measure(key), 10);
});
