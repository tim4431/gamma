// Load the same JSX and relative imports as a view. Vite runs in middleware
// mode with no listening socket, file watcher or production build.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { createServer } from "vite";

const { window } = new JSDOM("<!doctype html>", { url: "http://gamma.test/", pretendToBeVisual: true });
window.fetch = () => { throw new Error("no network in this test"); };
window.HTMLElement.prototype.scrollIntoView = () => {};
Object.assign(globalThis, {
  AbortController: window.AbortController, AbortSignal: window.AbortSignal,
  window, document: window.document, Element: window.Element, HTMLElement: window.HTMLElement, getComputedStyle: window.getComputedStyle,
  requestAnimationFrame: window.requestAnimationFrame, cancelAnimationFrame: window.cancelAnimationFrame,
  ResizeObserver: class { observe() {} disconnect() {} }, IS_REACT_ACT_ENVIRONMENT: true,
});
const { createElement: h, useState, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)), configFile: false,
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
const { extensionUI: ui } = await vite.ssrLoadModule("/src/extensions/ExtensionUI.jsx").finally(() => vite.close());

function mount(t, element) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const render = (node) => act(() => root.render(node));
  render(element);
  t.after(() => { act(() => root.unmount()); host.remove(); });
  return render;
}
const find = (selector) => document.querySelector(selector);
const key = (node, key, extra) => act(() => {
  node.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...extra }));
});
const type = (node, value) => act(() => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), "value").set.call(node, value);
  node.dispatchEvent(new window.Event("input", { bubbles: true }));
});

test("a field names the control, describes a changing error and respects IME confirmation", (t) => {
  const sent = [];
  function Example() {
    const [value, edit] = useState("");
    return h(ui.Input, { label: "Title", hint: "Plain text", error: value ? "" : "Missing",
      value, onChange: edit, onEnter: (v) => sent.push(v), className: "own", required: true });
  }
  mount(t, h(Example));
  const input = find("input");
  input.focus();
  assert.equal(document.getElementById(input.getAttribute("aria-labelledby")).textContent, "Title");
  const description = () => input.getAttribute("aria-describedby").split(" ").map((id) => document.getElementById(id).textContent);
  assert.deepEqual(description(), ["Plain text", "Missing"]);
  assert.equal(input.getAttribute("aria-invalid"), "true");
  assert.ok(input.classList.contains("own") && input.required);
  type(input, "光");
  assert.equal(document.activeElement, input);
  assert.deepEqual(description(), ["Plain text"]);
  assert.equal(input.hasAttribute("aria-invalid"), false);
  key(input, "Enter", { isComposing: true });
  key(input, "Enter", { keyCode: 229 });
  key(input, "Enter");
  assert.deepEqual(sent, ["光"]);
});

test("a form collects names and string values, boolean changes and only enabled fields", (t) => {
  function Form() {
    const [checked, set] = useState(false);
    const [value, pick] = useState("blue");
    return h("form", null,
      h(ui.TextArea, { name: "note", label: "Note" }),
      h(ui.Select, { name: "color", label: "Color", value, onChange: pick,
        options: ["blue", { value: "red", label: "Red", disabled: true }, "gold"] }),
      h(ui.Toggle, { label: "Pin", name: "pin", checked, onChange: set }),
      h(ui.Input, { disabled: true, name: "locked", defaultValue: "hidden" }),
      h(ui.ScheduleFields, { actions: [{ id: "send", title: "Send" }],
        state: { zone: "UTC", schedules: { send: "0 8 * * 1" } } }));
  }
  mount(t, h(Form));
  type(find("textarea"), "one\ntwo");
  act(() => find("input[type=checkbox]").click());
  act(() => find("button").click());
  const list = find("[role=listbox]");
  key(list, "ArrowDown");
  key(list, "Enter");
  assert.deepEqual(Object.fromEntries(new window.FormData(find("form"))), {
    note: "one\ntwo", color: "gold", pin: "on", zone: "UTC", "action.send": "0 8 * * 1",
  });
});

test("the paper picker searches by identifiers and returns a page id", (t) => {
  const picked = [];
  mount(t, h(ui.PaperPicker, { label: "Reference", value: "", onChange: (v) => picked.push(v),
    papers: [{ id: "a", title: "One" }, { id: "b", title: "Two", authors: ["François"], doi: "10.111/a" }] }));
  act(() => find("button").click());
  const input = find("[role=combobox]");
  type(input, "francois 10.111");
  key(input, "Enter");
  assert.deepEqual(picked, ["b"]);
});

test("a menu closes on selection and drops its popup when disabled", (t) => {
  let calls = 0;
  const items = [{ label: "Copy", onClick: () => { calls++; } }];
  const render = mount(t, h(ui.Menu, { label: "Actions", items }));
  act(() => find("button").click());
  act(() => find("[role=menuitem]").click());
  assert.equal(calls, 1);
  assert.equal(find("[role=menu]"), null);
  act(() => find("button").click());
  render(h(ui.Menu, { label: "Actions", items, disabled: true }));
  assert.equal(find("[role=menu]"), null);
  assert.ok(find("button").disabled);
});

test("an async button blocks duplicate clicks, surfaces errors and recovers on retry", async (t) => {
  let calls = 0;
  const first = Promise.withResolvers();
  mount(t, h(ui.AsyncButton, { run: () => ++calls === 1 ? first.promise : undefined }, "Save"));
  const button = find("button");
  act(() => { button.click(); button.click(); });
  assert.equal(calls, 1);
  assert.ok(button.disabled);
  assert.equal(button.getAttribute("aria-busy"), "true");
  await act(async () => first.reject(new Error("Conflict")));
  assert.equal(find("[role=alert]").textContent, "Conflict");
  assert.equal(button.disabled, false);
  await act(async () => button.click());
  assert.equal(calls, 2);
  assert.equal(find("[role=alert]"), null);
});

test("tabs skip disabled items, wrap and keep focus linked to the current panel", (t) => {
  const items = ["A", "B", "C"].map((label) => ({ label, value: label, content: "Panel " + label, disabled: label === "B" }));
  function Example() {
    const [value, select] = useState("A");
    return h(ui.Tabs, { label: "Views", items, value, onChange: select });
  }
  mount(t, h(Example));
  const selected = () => find("[aria-selected=true]");
  key(selected(), "ArrowRight");
  assert.equal(document.activeElement, selected());
  assert.equal(document.getElementById(selected().getAttribute("aria-controls")).textContent, "Panel C");
  key(selected(), "ArrowRight");
  assert.equal(selected().textContent, "A");
});

test("a selection that disappears or becomes disabled cannot silently submit an outdated id", (t) => {
  const props = { name: "id", value: "p1", label: "Title", onChange: () => assert.fail("render triggered change") };
  const form = (widget, data) => h("form", null, h(widget, { ...props, ...data }));
  const render = mount(t, form(ui.PaperPicker, { papers: [{ id: "p1", title: "One" }] }));
  const ids = () => new window.FormData(find("form")).getAll("id");
  assert.deepEqual(ids(), ["p1"]);
  render(form(ui.PaperPicker, { papers: [] }));
  assert.deepEqual(ids(), []);
  assert.ok(find("[role=alert]"));
  render(form(ui.Select, { options: [{ label: "One", value: "p1", disabled: true }] }));
  assert.deepEqual(ids(), []);
  render(form(ui.Select, { value: "", options: [] }));
  assert.deepEqual(ids(), []);
  assert.equal(find("[role=alert]"), null);
  render(form(ui.Select, { value: "", options: [""] }));
  assert.deepEqual(ids(), [""]);
});

test("page search includes folders and page ids, and date values stay in local calendar format", (t) => {
  const pages = [{ id: "aa", title: "One" }, { id: "bb", title: "One", folders: ["Reading", "Résumé"] }];
  function Example() {
    const [value, choose] = useState("");
    const [date, edit] = useState("");
    return h("form", null,
      h(ui.PagePicker, { pages, name: "page", label: "Note", value, onChange: choose }),
      h(ui.DatePicker, { name: "due", label: "Due", value: date, onChange: edit, min: "2025-01-12" }));
  }
  mount(t, h(Example));
  act(() => find("button").click());
  const search = find("[role=combobox]");
  type(search, "bb resume");
  key(search, "Enter");
  const date = find("input[type=date]");
  type(date, "2025-01-01");
  assert.ok(date.validity.rangeUnderflow);
  type(date, "2025-04-12");
  assert.deepEqual(Object.fromEntries(new window.FormData(find("form"))), { page: "bb", due: "2025-04-12" });
});

test("multi-select filters without dropping checked values from form submission", (t) => {
  function Example({ disabled }) {
    const [value, change] = useState(["b", "old", "blocked"]);
    return h("form", null, h(ui.MultiSelect, { label: "Tags", value, onChange: change, name: "tag", searchAt: 0,
      options: [{ label: "Alpha", value: "a", keywords: ["first"] }, "b", { label: "Off", value: "blocked", disabled: true }],
      disabled }));
  }
  const render = mount(t, h(Example));
  const tags = () => new window.FormData(find("form")).getAll("tag");
  assert.deepEqual(tags(), ["b"]);
  type(find("input[type=search]"), "first");
  assert.equal(document.querySelectorAll("input[type=checkbox]").length, 1);
  act(() => find("input[type=checkbox]").click());
  assert.deepEqual(tags(), ["a", "b"]);
  type(find("input[type=search]"), "no match");
  assert.deepEqual(tags(), ["a", "b"]);
  key(find("input[type=search]"), "Escape");
  assert.equal(document.querySelectorAll("input[type=checkbox]").length, 3);
  render(h(Example, { disabled: true }));
  assert.deepEqual(tags(), []);
});

test("a table sorts numbers, filters raw values and selects the current page across filters", (t) => {
  const rows = [{ id: "b", title: "Résumé", count: 12 }, { id: "a", title: "A", count: 3 }, { id: "c", title: "C", count: 4 }];
  const columns = [{ key: "title", label: "Title", sortable: false },
    { key: "count", label: "Count", render: (row) => h("em", null, String(row.count)) }];
  function Example() {
    const [selected, choose] = useState([]);
    return h("form", null,
      h(ui.Table, { label: "Docs", rows, columns, selected, onSelectionChange: choose, pageSize: 2,
        empty: h(ui.EmptyState, { title: "Nothing here", description: "Try again", action: h(ui.Button, null, "New") }) }),
      h("output", null, selected.join(",")));
  }
  mount(t, h(Example));
  const counts = () => Array.from(document.querySelectorAll("em"), (e) => e.textContent);
  const click = (selector) => act(() => find(selector).click());
  click("th button");
  assert.equal(find("th[aria-sort]").getAttribute("aria-sort"), "ascending");
  assert.deepEqual(counts(), ["3", "4"]);
  click("tbody input");
  assert.ok(find("thead input").indeterminate);
  click("thead input");
  assert.equal(find("output").textContent, "a,c");
  click(".extUiPages button:last-child");
  assert.deepEqual(counts(), ["12"]);
  click("thead input");
  assert.equal(find("output").textContent, "a,c,b");
  type(find("input[type=search]"), "resume 12");
  click("thead input");
  assert.equal(find("output").textContent, "a,c");
  type(find("input[type=search]"), "nothing");
  assert.equal(find(".setEmptyAction button").textContent, "New");
  key(find("input[type=search]"), "Escape");
  click("th button");
  assert.deepEqual(counts(), ["12", "4"]);
  assert.equal(find("th[aria-sort]").getAttribute("aria-sort"), "descending");
  assert.deepEqual(rows.map((row) => row.id), ["b", "a", "c"]);
});

test("tree arrows expand, visit children, return to a parent and collapse independently of selection", (t) => {
  const items = [{ value: "a", label: "A", children: [{ value: "a1", label: "Child" }] }, { value: "b", label: "B" }];
  function Example() {
    const [value, choose] = useState("b");
    return h(ui.Tree, { value, items, onChange: choose, label: "Contents" });
  }
  mount(t, h(Example));
  const active = () => find('[role=treeitem][tabindex="0"]');
  key(active(), "Home");
  key(active(), "ArrowRight");
  assert.equal(active().getAttribute("aria-expanded"), "true");
  key(active(), "ArrowRight");
  assert.equal(active().textContent, "Child");
  assert.equal(active().getAttribute("aria-level"), "2");
  assert.equal(find("[aria-selected=true]").textContent, "B");
  act(() => active().click());
  key(active(), "ArrowLeft");
  assert.equal(document.activeElement.textContent, "A");
  key(active(), "ArrowLeft");
  assert.equal(active().getAttribute("aria-expanded"), "false");
  assert.equal(document.querySelectorAll("[role=treeitem]").length, 2);
});

test("Markdown keeps GFM, rejects raw HTML and avoids image requests or unsafe links", (t) => {
  const text = "| One |\n| --- |\n| Cell |\n\n<img src=x onerror=alert(1)> ![Alt](https://bad.example/p.png)\n\n"
    + "[good](https://example.org/) [bad](javascript:alert) [local](/api) <script>alert(1)</script>";
  const render = mount(t, h(ui.Markdown, { text }));
  assert.equal(find("td").textContent, "Cell");
  assert.equal(find("img,script"), null);
  assert.match(document.body.textContent, /Alt/);
  assert.equal(document.querySelectorAll("a").length, 1);
  assert.equal(find("a").href, "https://example.org/");
  assert.ok(find("a").relList.contains("noreferrer"));
  render(h(ui.Markdown, { text: "> ".repeat(150) + "deep" }));
  assert.equal(find("blockquote"), null);
  assert.match(find("pre").textContent, /deep/);
});

test("split pane exposes the workspace separator and keeps both pane contents mounted", (t) => {
  mount(t, h(ui.SplitPane, { label: "Resize", first: "First", second: "Second", defaultSize: 30, minSize: 15 }));
  assert.deepEqual(Array.from(document.querySelectorAll(".extUiPane"), (e) => e.textContent), ["First", "Second"]);
  const handle = find("[role=separator]");
  assert.equal(handle.getAttribute("aria-label"), "Resize");
  assert.equal(handle.tabIndex, 0);
});
