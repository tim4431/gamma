import assert from "node:assert/strict";
import { test } from "node:test";
import { createInteractions, createQuestions } from "../src/extensions/interactions.js";

function workspace() {
  const questions = createQuestions();
  const client = (id) => createInteractions({ id }, { questions }, () => {});
  return { current: questions.snapshot, a: client("a"), b: client("b") };
}

const form = { fields: { title: { type: "text", required: true } } };
const dialog = { render: () => null };

test("forms copy options, preserve typed defaults and keep validation callable", async () => {
  const { current, a } = workspace();
  const choice = { label: "One", value: "x" };
  const result = a.ui.form({
    fields: {
      ...form.fields,
      label: { type: "select", options: [choice, "Two"], default: "x" },
      copies: { type: "integer", default: 0 },
      visible: { type: "toggle", default: false },
      deadline: { type: "date", default: "2028-02-29" },
      hour: { type: "time", default: "23:59" },
    },
    validate: async ({ title }) => title === "taken" ? { title: "Try again" } : null,
  });
  choice.label = "Changed";
  const { options } = current();
  assert.equal(options.fields.label.options[0].label, "One");
  assert.equal(options.fields.label.options[1].value, "Two");
  assert.equal(options.fields.title.label, "title");
  assert.equal(options.fields.copies.default, 0);
  assert.equal(options.fields.visible.default, false);
  assert.deepEqual(await options.validate({ title: "taken" }), { title: "Try again" });
  current().answer({ title: "New" });
  assert.deepEqual(await result, { title: "New" });
});

test("invalid field, choice and dialog definitions reject before entering the queue", async () => {
  const { current, a: { ui } } = workspace();
  const disabled = { value: "x", label: "One", disabled: true };
  for (const field of [
    { type: "unknown" }, { type: "text", label: "" }, { type: "text", required: "false" },
    { type: "textarea", default: "test", maxLength: 3 }, { type: "toggle", default: 1 },
    { type: "number", default: Infinity }, { type: "integer", default: 1.5 },
    { type: "date", default: "2027-02-29" }, { type: "time", default: "24:00" },
    { type: "select", options: [] }, { type: "select", options: [disabled] },
    { type: "select", options: ["x", disabled] }, { type: "select", options: ["y", disabled], default: "x" },
  ]) await assert.rejects(ui.form({ fields: { field } }), TypeError);
  await assert.rejects(ui.form({ fields: {} }), TypeError);
  await assert.rejects(ui.form({ ...form, validate: true }), TypeError);
  await assert.rejects(ui.dialog({}), TypeError);
  await assert.rejects(ui.dialog({ ...dialog, size: "huge" }), TypeError);
  await assert.rejects(ui.dialog({ ...dialog, buttons: [{ label: "Go" }, { label: "Go" }] }), TypeError);
  assert.equal(current(), null);
});

test("only mounted forms and dialogs nest questions, preserving sibling and workspace order", async () => {
  const { current, a, b } = workspace();
  const first = a.ui.form(form);
  const parent = current();
  const later = a.ui.prompt("Later");
  const other = b.ui.confirm("Other");
  assert.equal(current(), parent);
  parent.mount();
  const buttons = [{ label: "Keep", value: 0 }];
  const second = a.ui.dialog({ ...dialog, buttons });
  buttons[0].label = "Changed";
  const child = current();
  assert.equal(child.options.buttons[0].label, "Keep");
  assert.equal(child.parent, parent);
  const sibling = a.ui.pick({ items: ["A", "B"] });
  assert.equal(current(), child);
  child.mount();
  const nested = a.ui.confirm("Proceed?");
  const confirmation = current();
  assert.equal(confirmation.parent, child);
  parent.answer("stale");
  assert.equal(current(), confirmation);
  confirmation.answer(true);
  assert.equal(await nested, true);
  assert.equal(current(), child);
  child.answer(child.options.buttons[0].value);
  assert.equal(await second, 0);
  assert.equal(current().kind, "pick");
  current().answer("B");
  assert.equal(await sibling, "B");
  assert.equal(current(), parent);
  parent.answer({ title: "Saved" });
  assert.deepEqual(await first, { title: "Saved" });
  assert.equal(current().options.label, "Later");
  current().answer(null);
  assert.equal(await later, null);
  assert.equal(current().options.message, "Other");
  current().answer(true);
  assert.equal(await other, true);
  assert.equal(current(), null);
});

test("disposing a client settles covered, visible and queued questions and ignores late answers", async () => {
  const { current, a, b } = workspace();
  const first = a.ui.dialog(dialog);
  const parent = current();
  parent.mount();
  const other = b.ui.prompt("Next");
  const formResult = a.ui.form(form);
  current().mount();
  const confirm = a.ui.confirm("Proceed?");
  const active = current();
  const pick = a.ui.pick({ items: ["A"] });
  a.dispose();
  assert.deepEqual(await Promise.all([first, formResult, confirm, pick]), [null, null, false, null]);
  active.answer(true);
  parent.answer("late");
  assert.equal(current().options.label, "Next");
  current().answer("done");
  assert.equal(await other, "done");
  assert.equal(current(), null);
});
