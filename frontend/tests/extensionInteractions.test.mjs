import assert from "node:assert/strict";
import { test } from "node:test";
import "./fixtures/apiWindow.mjs";
import { commands } from "../../examples/gamma-extension/ui.js";
import { createQuestions } from "../src/extensions/interactions.js";
import { createDiagnostics } from "../src/extensions/diagnostics.js";

const { createClient } = await import("../src/extensions/client.js");

function workspace() {
  const questions = createQuestions();
  const pills = new Map();
  const status = [];
  const host = {
    questions, context: () => ({ scope: "reader" }), status: (text) => status.push(text),
    postPill: (id, entry) => entry ? pills.set(id, entry) : pills.delete(id),
  };
  const client = (id) => createClient({ id, build: "v1", views: [{ id: "summary" }] }, host);
  return { host, questions, pills, status, client };
}

test("questions share a queue, keep their initial choices and settle on disposal", async () => {
  const { questions, client } = workspace();
  const a = client("a");
  const b = client("b");
  const first = a.gamma.ui.prompt("Title");
  const old = questions.snapshot();
  assert.equal(old.options.label, "Title");
  const items = [{ label: "North", value: "n" }, "South"];
  const second = b.gamma.ui.pick({ items });
  items[0].label = "Changed";
  const third = a.gamma.ui.confirm("Proceed?");
  const fourth = b.gamma.ui.prompt("Later");
  a.dispose();
  assert.equal(await first, null);
  assert.equal(await third, false);
  assert.equal(questions.snapshot().options.items[0].label, "North");
  old.answer("late");
  questions.snapshot().answer("n");
  assert.equal(await second, "n");
  assert.equal(questions.snapshot().options.label, "Later");
  b.dispose();
  assert.equal(await fourth, null);
  assert.equal(questions.snapshot(), null);
  await assert.rejects(a.gamma.ui.confirm("After disable"), /no longer active/);
});

test("invalid options never block the next extension", async () => {
  const { questions, client } = workspace();
  const { ui } = client("a").gamma;
  await assert.rejects(ui.prompt({ value: "long", maxLength: 3 }), /maxLength/);
  await assert.rejects(ui.pick({ items: ["A", "A"] }), /unique/);
  await assert.rejects(ui.pick({ items: [{ label: "X", value: "x", disabled: true }] }), /enabled/);
  assert.equal(questions.snapshot(), null);
  assert.throws(() => ui.message({ text: "Hello", duration: -1 }), /duration/);
  assert.throws(() => ui.message({ text: "Hello", action: {} }), /label/);
});

test("progress and notices have independent lifetimes, including a stale button click", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { pills, status, client } = workspace();
  const a = client("a");
  const b = client("b");
  const { ui } = a.gamma;
  const task = ui.progress("Starting");
  const messages = () => [...pills.values()].map((it) => it.msg);
  const old = ui.message({ text: "Preview", action: { label: "Apply", run: () => assert.fail() } });
  const stale = [...pills.values()].at(-1).action;
  ui.message({ text: "Applied", duration: 25 });
  old.close();
  await stale.run();
  b.gamma.ui.message({ text: "Other", duration: 0, level: "warning" });
  task.update("Finishing");
  assert.deepEqual(messages(), ["Finishing", "Applied", "Other"]);
  t.mock.timers.tick(25);
  assert.deepEqual(messages(), ["Finishing", "Other"]);
  ui.message({ text: "Done", action: { label: "Undo", run() { throw new Error("Undo failed"); } } });
  const undo = [...pills.values()].at(-1).action;
  await undo.run();
  await undo.run();
  a.gamma.showMessage("Legacy");
  assert.deepEqual(status, ["Undo failed", "Legacy"]);
  a.dispose();
  task.update("Too late");
  task.close();
  assert.deepEqual(messages(), ["Other"]);
  b.dispose();
  assert.equal(pills.size, 0);
});

test("a persistent error has a dismiss button, a late rejection cannot post into another workspace", async () => {
  const { client, pills, status } = workspace();
  const instance = client("example");
  const { ui } = instance.gamma;
  ui.message({ text: "Paused", level: "error", duration: 0 });
  [...pills.values()][0].dismiss();
  assert.equal(pills.size, 0);
  const action = Promise.withResolvers();
  ui.message({ text: "Saved", action: { label: "Undo", run: () => action.promise } });
  const result = [...pills.values()][0].action.run();
  instance.dispose();
  action.reject(new Error("Previous scope"));
  await result;
  assert.deepEqual(status, []);
});

test("diagnostics bound the log and exclude raw exceptions, arguments and query strings", (t) => {
  const { host, client } = workspace();
  const warn = t.mock.method(console, "warn", () => {});
  const log = host.diagnostics = createDiagnostics();
  const instance = client("example");
  for (let i = 0; i < 205; i++) instance.log("activate");
  instance.log("action count", {
    status: 409, message: "private input", data: { kind: "storage", details: "private text" },
    stack: "at record (http://test/ui.js?instance=private:34:9)",
  });
  assert.throws(() => instance.gamma.views.open("private view"), /Unknown extension view/);
  const entries = log.snapshot();
  assert.equal(entries.length, 200);
  assert.match(entries.at(-2).text, /action count · failed HTTP 409 storage ui\.js:34:9/);
  assert.equal(entries.at(-1).tone, "error");
  assert.doesNotMatch(JSON.stringify(entries), /private/);
  assert.equal(warn.mock.callCount(), 2);
});

test("the starter command can run against a tiny fake, without a DOM or a server", async () => {
  const calls = [];
  let notice;
  const gamma = {
    backend: { call: (...args) => calls.push(args) },
    views: { open: (id) => calls.push(id) },
    ui: { prompt: async () => null, message: (options) => { notice = options; } },
    showMessage: (text) => calls.push(text),
  };
  await commands.record(gamma);
  assert.deepEqual(calls, []);
  assert.equal(notice, undefined);
  gamma.ui.prompt = async () => "Notes";
  await commands.record(gamma);
  assert.deepEqual(calls, [["count", { title: "Notes" }]]);
  notice.action.run();
  assert.equal(calls.at(-1), "summary");
  await commands.record({ ...gamma, ui: undefined });
  assert.match(calls.at(-1), /Update Gamma/);
});
