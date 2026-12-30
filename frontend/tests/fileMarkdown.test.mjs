import assert from "node:assert/strict";
import { test } from "node:test";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { fileMarkdown, filePictures } from "../src/documents/fileMarkdown.js";
import { liveRender, revealSource } from "../src/editor/liveRender.js";

function drawings(state) {
  const out = [];
  const set = state.facet(EditorView.decorations).find((v) => typeof v !== "function");
  for (const it = set.iter(); it.value; it.next()) {
    if (it.value.spec.widget) out.push(state.sliceDoc(it.from, it.to));
  }
  return out;
}

test("file HTML folds as a unit, gives way to edits and review marks, and preserves literal examples", () => {
  const html = '<p align="center">\n  <img src="plot.png" alt="a > b">\n  <b>one<br>two</b>\n</p>';
  const image = '![Plot](<img/plot (2).png> "A plot")';
  const doc = [html, image, 'Use `<img src="sample.png">` here.', '\\![literal](no.png)', '\\<img src="no.png">',
    '~~~html\n<img src="sample.png">\n~~~', '$x$', '<p>unfinished'].join("\n\n");
  const state = EditorState.create({ doc, extensions: liveRender(fileMarkdown()) });
  assert.deepEqual(drawings(state), [html, image, "$x$"]);
  const edit = state.update({ selection: { anchor: doc.indexOf("plot.png") } }).state;
  assert.deepEqual(drawings(edit), [image, "$x$"]);
  const leave = edit.update({ selection: { anchor: doc.length } }).state;
  assert.deepEqual(drawings(leave), drawings(state));
  assert.equal(leave.doc.toString(), doc);
  const review = { keep: (_, from, to) => from <= html.length && html.length <= to, changed: () => false };
  assert.deepEqual(drawings(EditorState.create({ doc, extensions: [liveRender(fileMarkdown()), revealSource.of(review)] })),
    [image, "$x$"]);
});

test("only unique, accessible images resolve, with workspace scope and no raw HTML fetches", async () => {
  const row = (format) => ({ properties: { doc: { format, name: "plot.svg", ext: ".svg", hash: "abc", at: "store" } } });
  const calls = [];
  const picture = filePictures(async (path) => {
    calls.push(path);
    if (path === "missing") throw new Error("Not available");
    if (path === "two") return [row("image"), row("image")];
    return [row(path === "file" ? "text" : "image")];
  }, (url) => url + "?ws=here");
  const paths = ["logo.svg", "missing", "two", "file", "/api/other", "https://example.org/track", "javascript:bad()", "logo.svg"];
  const url = "/api/uploads/abc.svg?ws=here";
  assert.deepEqual(await Promise.all(paths.map(picture)), [url, "", "", "", "", "", "", url]);
  assert.deepEqual(calls, ["logo.svg", "missing", "two", "file"]);
  assert.equal(await filePictures()("logo.svg"), "");
});

test("live tables own their images and give way to editing a cell", () => {
  const table = "| Name | Value |\n| --- | ---: |\n| ![Logo](logo.svg) | $x$ |";
  const doc = table + "\n\nEnd";
  const state = EditorState.create({ doc, extensions: liveRender(fileMarkdown()) });
  assert.deepEqual(drawings(state), [table]);
  assert.deepEqual(drawings(state.update({ selection: { anchor: doc.indexOf("Logo") } }).state), []);
});
