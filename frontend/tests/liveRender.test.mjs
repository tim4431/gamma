// The live renderer (src/editor/liveRender.js) with Markdown
// (src/editor/liveMarkdown.js), on an EditorState: what its decoration
// field draws, what a host's reveal source and refresh do to it, and a
// language's prose read over a window of whole lines.
import assert from "node:assert/strict";
import { test } from "node:test";
import { EditorState, StateEffect, StateField } from "@codemirror/state";
import { EditorView, WidgetType } from "@codemirror/view";
import { liveRender, refreshLive, revealSource } from "../src/editor/liveRender.js";
import { markdownLive } from "../src/editor/liveMarkdown.js";

// The field's decorations as "from-to what": a widget's class name and
// label, else the class it sets ("hidden" for a replace without one).
function drawn(state) {
  const set = state.facet(EditorView.decorations).find((v) => typeof v !== "function");
  const out = [];
  for (const it = set.iter(); it.value; it.next()) {
    const { widget, class: cls } = it.value.spec;
    out.push(`${it.from}-${it.to} ${widget ? widget.constructor.name + (widget.label ? `:${widget.label}` : "") : cls || "hidden"}`);
  }
  return out;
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
  assert.deepEqual(drawn(state).slice(0, 2), ["0-3 MathWidget", "8-11 MathWidget"]);
  state = state.update({ effects: keepAll.of(true) }).state;
  assert.deepEqual(drawn(state).slice(0, 2), ["0-3 cmMathRaw", "8-11 MathWidget"], "the formula at 0 shows its source");
  state = state.update({ effects: keepAll.of(false) }).state;
  assert.equal(drawn(state)[0], "0-3 MathWidget");
});

test("a host's refresh draws its widgets again from its context, the text and the selection unchanged", () => {
  class Chip extends WidgetType {
    constructor(label) { super(); this.label = label; }
    eq(other) { return other.label === this.label; }
    toDOM() { return null; }
  }
  const ctx = { labels: {} };
  const language = { ...markdownLive({ note: ctx }), widgets: { ref: (p) => new Chip(ctx.labels[p.id] || p.id) } };
  let state = EditorState.create({ doc: "see [[p1]] now", extensions: liveRender(language) });
  assert.deepEqual(drawn(state), ["4-10 Chip:p1"]);
  ctx.labels = { p1: "Weight decay" }; // the label resolved
  state = state.update({}).state;
  assert.deepEqual(drawn(state), ["4-10 Chip:p1"], "nothing told the field");
  state = state.update({ effects: refreshLive.of(null) }).state;
  assert.deepEqual(drawn(state), ["4-10 Chip:Weight decay"]);
});

test("Markdown's prose over a window of whole lines is the whole text's prose in it, in document offsets", () => {
  const paragraph = (n) => [
    `# Head ${n} with **bold** and [words](notes/${n}.md)`,
    `> [!note] Callout ${n}`,
    `> - [x] done ${n} at https://example.com/${n}`,
    `1. [[p${n}]] and @today, ==hl== and ![pic](${n}.png)`,
    "---",
  ].join("\n");
  const text = [1, 2, 3].map(paragraph).join("\n\n");
  const note = { labels: {}, mentions: { me: "", known: new Set() } };
  const { structure, prose } = markdownLive({ note });
  const st = structure(text);
  const whole = prose(st, 0, text.length);
  let from = 0;
  for (const part of text.split("\n\n")) {
    const to = from + part.length;
    const inWindow = whole.filter((p) => p.from >= from && p.to <= to);
    assert.ok(inWindow.some((p) => p.kind === "image") && inWindow.some((p) => p.type === "line"));
    assert.deepEqual(prose(st, from, to), inWindow, `the window ${from}-${to}`);
    from = to + 2;
  }
});
