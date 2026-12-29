// Import only the examples generated from the project's fixtures. The
// browser playground previews data, never evaluates a developer's module.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { createServer } from "vite";
import { exampleSource, samples } from "../src/extensions/playgroundSamples.js";

const { window } = new JSDOM("<!doctype html>", { url: "http://gamma.test/", pretendToBeVisual: true });
window.fetch = () => { throw new Error("no network in this test"); };
window.HTMLElement.prototype.scrollIntoView = () => {};
Object.assign(globalThis, {
  window, document: window.document, Element: window.Element, HTMLElement: window.HTMLElement,
  AbortController: window.AbortController, AbortSignal: window.AbortSignal, FormData: window.FormData,
  getComputedStyle: window.getComputedStyle, requestAnimationFrame: window.requestAnimationFrame,
  cancelAnimationFrame: window.cancelAnimationFrame, ResizeObserver: class { observe() {} disconnect() {} },
  IS_REACT_ACT_ENVIRONMENT: true,
});
const { default: React, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)), configFile: false,
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
const { ui } = await vite.ssrLoadModule("/src/extensions/viewControls.jsx").finally(() => vite.close());

async function mountExample(t, name, changes = {}, view = {}) {
  const source = exampleSource(name, { ...samples[name], ...changes });
  const { default: Example } = await import("data:text/javascript;charset=utf-8," + encodeURIComponent(source));
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  t.after(() => { act(() => root.unmount()); host.remove(); });
  const gamma = { showMessage() {}, async configure() {} };
  const props = { React, ui, gamma, ...samples.ScheduleForm, busy: false, ...view };
  await act(async () => root.render(React.createElement(Example, props)));
  assert.ok(host.firstElementChild, name + " did not render");
  return host;
}

test("each public widget has exactly one playground sample", () => {
  const widgets = Object.keys(ui).filter((key) => key !== "useDraft").sort();
  assert.deepEqual(Object.keys(samples).sort(), widgets);
});

for (const name of Object.keys(samples)) {
  test("copied ui.js renders ui." + name, async (t) => {
    const host = await mountExample(t, name);
    assert.notEqual(host.textContent, "Update Gamma");
  });
}

test("edited strings survive copying and the generated input stays editable", async (t) => {
  const label = 'Title "quoted"\n研究 #1';
  const host = await mountExample(t, "Input", { label, value: "50% #1", hint: "", required: true });
  const input = host.querySelector("input");
  assert.equal(host.textContent, label);
  assert.equal(input.required, true);
  assert.equal(input.value, "50% #1");
  act(() => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(input, "Edited");
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  assert.equal(input.value, "Edited");
});

test("checkbox and table snippets retain their distinct state bindings after edits", async (t) => {
  const toggle = (await mountExample(t, "Toggle", { checked: false })).querySelector("input");
  assert.equal(toggle.checked, false);
  act(() => toggle.click());
  assert.equal(toggle.checked, true);

  const table = await mountExample(t, "Table", { filterable: false, pageSize: 1, selected: [samples.Table.rows[0].id] });
  assert.equal(table.querySelector("input[type=search]"), null);
  assert.equal(table.querySelectorAll("tbody tr").length, 1);
  const checkbox = table.querySelector("tbody input");
  assert.equal(checkbox.checked, true);
  act(() => checkbox.click());
  assert.equal(checkbox.checked, false);
});

test("copied schedule form reads the running package's actions, state and busy flag", async (t) => {
  const host = await mountExample(t, "ScheduleForm", {}, {
    actions: [{ id: "review", title: "Review", schedule: true }],
    state: { zone: "Asia/Shanghai", schedules: { review: "0 9 * * *" }, revision: "current" },
    busy: true,
  });
  assert.equal(host.querySelector("input[name=zone]").value, "Asia/Shanghai");
  const schedule = host.querySelector('input[name="action.review"]');
  assert.equal(schedule.value, "0 9 * * *");
  assert.ok(schedule.disabled);
});
