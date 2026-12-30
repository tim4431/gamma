import assert from "node:assert/strict";
import { test } from "node:test";
import { undo } from "@codemirror/commands";
import { EditorState, Transaction } from "@codemirror/state";
import { EditorView, keymap, runScopeHandlers } from "@codemirror/view";
import { markdownShortcuts } from "../src/documents/viewers/markdownShortcuts.js";
import { fileHistory } from "../src/documents/viewers/textEdit.js";
import { heldFlags } from "../src/shared/lib/hotkeys.js";

function file(bindings, extra = []) {
  const view = {
    state: EditorState.create({
      doc: "text", selection: { anchor: 0, head: 4 },
      extensions: [
        fileHistory, extra, markdownShortcuts(bindings),
        keymap.of([{ key: "Mod-i", run: () => assert.fail("Default syntax selection ran before italic") }]),
      ],
    }),
    dispatch: (tr) => { view.state = tr instanceof Transaction ? tr.state : view.state.update(tr).state; },
    press: (key, options) => runScopeHandlers(view, { key, ...heldFlags("Mod"), ...options }, "editor"),
    text: () => view.state.doc.toString(),
  };
  return view;
}

test("Markdown formatting edits the file selection and its history", () => {
  for (const [key, expected] of [
    ["b", "**text**"], ["i", "*text*"], ["u", "<u>text</u>"], ["e", "`text`"],
    ["X", "~~text~~"], ["H", "==text=="], ["k", "[text]()"],
  ]) {
    const view = file();
    assert.equal(view.press(key, { shiftKey: key === key.toUpperCase() }), true);
    assert.equal(view.text(), expected);
    if (key === "k") assert.equal(view.state.selection.main.head, expected.length - 1);
    assert.equal(undo(view), true);
    assert.equal(view.text(), "text");
  }
});

test("account bindings follow physical keys and leave Find, save, undo and note commands alone", () => {
  const view = file({ "block.bold": "Mod-j", "block.italic": "Mod-f", "block.code": null },
    keymap.of([{ key: "Mod-f", run: () => true }]));
  for (const key of ["b", "e", "s", "z", "y"]) assert.equal(view.press(key), false);
  assert.equal(view.press("K", { shiftKey: true }), false);
  assert.equal(view.press("f"), true);
  assert.equal(view.text(), "text");
  assert.equal(view.press("あ", { code: "KeyJ" }), true);
  assert.equal(view.text(), "**text**");
  assert.equal(view.press("j"), true);
  assert.equal(view.text(), "text");
});

test("read-only views, composition and handled keys never format the file", () => {
  for (const guard of [EditorState.readOnly.of(true), EditorView.editable.of(false)]) {
    const view = file(undefined, guard);
    assert.equal(view.press("b"), false);
    assert.equal(view.text(), "text");
  }
  const view = file();
  assert.equal(view.press("b", { isComposing: true }), false);
  assert.equal(view.press("b", { defaultPrevented: true }), false);
  assert.equal(view.text(), "text");
});

test("formatting shortcuts inside inline code are consumed without changing the example", () => {
  const view = file();
  view.press("e");
  view.dispatch({ selection: { anchor: 2 } });
  assert.equal(view.press("b"), true);
  assert.equal(view.press("k"), true);
  assert.equal(view.text(), "`text`");
});
