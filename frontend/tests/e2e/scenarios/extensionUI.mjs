import { deepStrictEqual } from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { Account } from "../harness.mjs";

// Load these through the installed package routes, without importing Gamma modules.
export function installUiFixtures(root) {
  function install(manifest, file, code) {
    const dir = path.join(root, manifest.id);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "gamma.json"), JSON.stringify({ version: "1.0.0", apiVersion: "^2.7.0", ...manifest }));
    fs.writeFileSync(path.join(dir, file), code);
  }
  install({
    id: "example.labels", name: "Label editor", cssScope: "view", views: [{ id: "main", location: "dialog", size: "compact" }],
  }, "ui.js", `
    export default function Labels({ React, ui, gamma, confirmClose }) {
      const h = React.createElement;
      const [draft, edit] = React.useState("");
      const [result, show] = React.useState("");
      const [reject, hold] = React.useState(null);
      const first = React.useRef(true);
      React.useEffect(() => draft ? confirmClose("Discard edits?") : undefined, [draft, confirmClose]);
      const retry = async ({ label }) => {
        if (first.current) {
          first.current = false;
          await new Promise((_, fail) => hold(() => () => fail(new Error("Save failed"))));
        }
        show("Saved " + label);
      };
      const ask = (label, run) => h(ui.Button, { onClick: async () => show(label + "=" + await run()) }, label);
      return h(ui.Section, null,
        h(ui.Input, { label: "Draft", className: "customDraft", value: draft, onChange: edit }),
        ask("Rename", () => gamma.ui.prompt({ title: "New name", label: "Name", required: true, maxLength: 12 })),
        ask("Delete", () => gamma.ui.confirm({ title: "Delete label?", danger: true, confirmLabel: "Remove" })),
        ask("Pick", () => gamma.ui.pick({ title: "Label color", items: [
          "Red", { label: "Blue", value: "b", disabled: true }, { label: "Green", value: "g", description: "Leaves" }
        ] })),
        ask("Search", () => gamma.ui.pick({ title: "Choose label", placeholder: "Find label", confirmLabel: "Apply",
          items: Array.from({ length: 15 }, (_, n) => "Label " + n) })),
        h(ui.Button, { onClick: () => gamma.ui.message({ text: "Label added", level: "success", duration: 0,
          action: { label: "Undo label", run: () => show("Undone") } }) }, "Notify"),
        h(ui.ActionForm, { action: { title: "Save label", inputs: { label: {
          description: "Label text", type: "string", required: true
        } } }, onSubmit: retry }),
        reject && h(ui.Button, { onClick: () => { reject(); hold(null); } }, "Fail save"),
        h("p", null, result));
    }
  `);
  fs.writeFileSync(path.join(root, "example.labels", "ui.css"),
    ':scope[data-extension="example.labels"][data-extension-view="main"][data-extension-location="dialog"] .customDraft { --labels-custom: 1 }' +
    'input { --labels-input: local }');
  install({
    id: "example.plan", name: "Planner", views: [{ id: "main", location: "dialog" }],
  }, "ui.js", `
    export default function Planner({ React, ui, gamma }) {
      const h = React.createElement;
      const [result, show] = React.useState("");
      const ask = (label, run) => h(ui.Button, { onClick: async () => show(JSON.stringify(await run())) }, label);
      return h(ui.Section, null,
        ask("Plan", () => gamma.ui.form({
          title: "New task", size: "regular", confirmLabel: "Add task",
          fields: {
            title: { type: "text", label: "Title", required: true },
            priority: { type: "select", label: "Priority", options: ["High", "Low"] },
            deadline: { type: "date", label: "Deadline" },
            notify: { type: "toggle", label: "Notify", default: true }
          },
          validate: async ({ title }) => {
            if (title === "taken") return { title: "Try another title." };
            if (!await gamma.ui.confirm("Create " + title + "?")) return "Review your draft.";
          }
        })),
        ask("Preview", () => gamma.ui.dialog({
          title: "Custom preview", size: "wide", buttons: [{ label: "Back", value: "back" }],
          render({ React, ui, gamma, close }) {
            const [id] = React.useState(gamma.id);
            return React.createElement(ui.Form, {
              title: "Name preview", fields: { name: { type: "text", label: "Name", required: true } },
              confirmLabel: "Choose name", onSubmit: async ({ name }) => {
                const suffix = await gamma.ui.prompt({ title: "Suffix", label: "Suffix" });
                if (suffix !== null) close(id + "/" + name + suffix);
              }
            });
          }
        })),
        h("pre", null, result));
    }
  `);
  install({
    id: "example.print", name: "Print preview",
    actions: [{ id: "preview", title: "Preview", inputs: {
      title: { type: "string", description: "Document title", required: true },
      copies: { type: "integer", description: "Copies" },
      scale: { type: "number", description: "Scale" },
      color: { type: "boolean", description: "Color" },
      paper: { type: "string", description: "Paper", choices: ["A4", "Letter"] },
      tags: { type: "strings", description: "Tags" },
      extras: { type: "strings", description: "Extras", choices: ["Header", "Footer"] },
    } }, { id: "publish", title: "Publish archive", background: true, schedule: true }],
  }, "server.py", 'actions = {"preview": lambda ctx, args: args, "publish": lambda ctx, args: None}\n');
}

export async function extensionUiScenarios({ server, browser, openPage, step, assertEq, assert, assertNoProblems, until, launcherRow }) {
  async function withTool(id, name, run) {
    const user = "ext-ui-" + id;
    await server.manage("create-user", user, "reader-password");
    const account = await new Account(server, user, "reader-password").login();
    await account.api("/api/extensions/example." + id, { method: "PUT", body: { enabled: true, revision: "" } });
    const ctx = await account.context(browser);
    try {
      const page = await openPage(ctx, server.base);
      await (await launcherRow(page, name)).click();
      await run(page, page.getByRole("dialog", { name, exact: true }), account);
      assertNoProblems(page);
    } finally { await ctx.close(); }
  }

  await step("extensions: UI questions keep the dialog draft and focus, messages run actions and a failed form retries",
    () => withTool("labels", "Label editor", async (page, dialog) => {
      const button = (name) => dialog.getByRole("button", { name, exact: true });
      const result = (text) => dialog.getByText(text, { exact: true }).waitFor();
      const draft = dialog.getByRole("textbox", { name: "Draft" });
      await draft.fill("Keep this");
      assertEq(await dialog.getAttribute("data-size"), "compact");
      await until(async () => draft.evaluate((field) => getComputedStyle(field).getPropertyValue("--labels-custom").trim() === "1"),
        { what: "the package stylesheet matches its view and custom input" });
      assertEq(await draft.evaluate((field) => getComputedStyle(field).getPropertyValue("--labels-input").trim()), "local");
      assertEq(await page.evaluate(() => {
        const outside = document.body.appendChild(document.createElement("input"));
        const value = getComputedStyle(outside).getPropertyValue("--labels-input");
        outside.remove();
        return value;
      }), "", "a plain input selector stays inside this package");
      const prompt = page.getByRole("dialog", { name: "New name" });
      const field = prompt.getByRole("textbox", { name: "Name" });
      await button("Rename").press("Enter");
      assert(await prompt.getByRole("button", { name: "OK" }).isDisabled());
      await field.fill("新标签");
      for (const key of ["Enter", "Escape"]) await field.dispatchEvent("keydown", { key, isComposing: true });
      assert(await prompt.isVisible(), "an input method owns Enter and Escape while composing");
      await field.press("Escape");
      await result("Rename=null");
      assert(await button("Rename").evaluate((el) => el === document.activeElement), "focus returns to the launcher");
      await button("Rename").click();
      await field.fill("新标签");
      await field.press("Enter");
      await result("Rename=新标签");
      const confirm = page.getByRole("alertdialog", { name: "Delete label?" });
      await button("Delete").click();
      assert(await confirm.getByRole("button", { name: "Cancel" }).evaluate((el) => el === document.activeElement));
      await page.keyboard.press("Escape");
      await result("Delete=false");
      await button("Delete").click();
      await confirm.getByRole("button", { name: "Remove" }).click();
      await result("Delete=true");
      await button("Pick").click();
      const choices = page.getByRole("listbox", { name: "Label color" });
      await choices.press("ArrowDown");
      await choices.getByRole("option", { name: "Green", selected: true }).waitFor();
      await choices.press("Enter");
      await result("Pick=g");
      await button("Search").click();
      const search = page.getByRole("dialog", { name: "Choose label" });
      const list = search.getByRole("listbox");
      await list.press("Space");
      assert(await search.isVisible(), "Space preserves the explicit confirmation");
      await list.press("Enter");
      assert(await search.getByRole("button", { name: "Apply" }).evaluate((el) => el === document.activeElement));
      await page.keyboard.press("Enter");
      await result("Search=Label 0");
      assertEq(await draft.inputValue(), "Keep this");
      await button("Notify").click();
      const notice = page.locator('.statusPill[data-level="success"]');
      await notice.getByText("Label added").waitFor();
      await dialog.getByRole("button", { name: "Dismiss", exact: true }).click();
      await notice.waitFor({ state: "hidden" });
      await button("Notify").click();
      await notice.getByText("Label added").waitFor();
      await button("Close").press("Tab");
      assert(await notice.getByRole("button", { name: "Undo label" }).evaluate((el) => el === document.activeElement));
      await page.keyboard.press("Enter");
      await result("Undone");
      const label = dialog.getByRole("textbox", { name: "Label text" });
      await label.fill("Optics");
      await button("Save label").click();
      await button("Fail save").waitFor();
      assert(await label.isDisabled() && await button("Save label").isDisabled());
      await button("Fail save").click();
      await result("Save failed");
      assertEq(await label.inputValue(), "Optics");
      await button("Save label").click();
      await result("Saved Optics");
      assertEq(await dialog.getByRole("alert").count(), 0);
      await page.keyboard.press("Escape");
      const warning = page.getByRole("alertdialog", { name: "Label editor" });
      await warning.getByText("Discard edits?").waitFor();
      await warning.getByRole("button", { name: "Cancel" }).click();
      assertEq(await draft.inputValue(), "Keep this");
      await button("Close").click();
      await warning.getByRole("button", { name: "Confirm" }).click();
      await dialog.waitFor({ state: "hidden" });
    }));

  await step("extensions: UI a compact dialog and a searchable picker fit a narrow dark touch screen", async () => {
    await server.manage("create-user", "ext-ui-touch", "reader-password");
    const user = await new Account(server, "ext-ui-touch", "reader-password").login();
    const ctx = await user.context(browser, { viewport: { width: 360, height: 640 }, hasTouch: true, colorScheme: "dark" });
    try {
      const page = await openPage(ctx, server.base + "/?extension=example.labels");
      await page.getByRole("button", { name: "Enable and open" }).tap();
      const editor = page.getByRole("dialog", { name: "Label editor" });
      await editor.getByRole("button", { name: "Search" }).tap();
      const picker = page.getByRole("dialog", { name: "Choose label" });
      const find = picker.getByRole("combobox", { name: "Find label" });
      await find.waitFor();
      assert(await find.evaluate((el) => document.activeElement !== el), "touch opening leaves the keyboard down");
      for (const surface of [editor, picker]) {
        assert(await surface.evaluate((el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().width <= innerWidth),
          "the dialog fits a phone");
      }
      await find.fill("14");
      await picker.getByRole("option", { name: "Label 14" }).tap();
      await picker.getByRole("button", { name: "Apply" }).tap();
      await editor.getByText("Search=Label 14").waitFor();
      assertNoProblems(page);
    } finally { await ctx.close(); }
  });

  await step("extensions: UI forms validate asynchronously and custom React dialogs return values or cancel",
    () => withTool("plan", "Planner", async (page, dialog) => {
      const plan = dialog.getByRole("button", { name: "Plan", exact: true });
      const task = page.getByRole("dialog", { name: "New task" });
      const add = task.getByRole("button", { name: "Add task" });
      const title = task.getByRole("textbox", { name: "Title" });
      await plan.click();
      assertEq(await task.getAttribute("data-size"), "regular");
      assert(await add.isDisabled());
      await title.fill("taken");
      await task.getByRole("button", { name: "Priority" }).click();
      await page.getByRole("option", { name: "High", exact: true }).click();
      await task.getByLabel("Deadline").fill("2026-12-31");
      assert(await task.getByRole("checkbox", { name: "Notify" }).isChecked());
      await add.click();
      await task.getByText("Try another title.").waitFor();
      assertEq(await title.getAttribute("aria-invalid"), "true");
      await title.fill("Notes");
      await add.click();
      const confirm = page.getByRole("alertdialog").filter({ hasText: "Create Notes?" });
      await confirm.getByRole("button", { name: "Cancel" }).click();
      await task.getByText("Review your draft.").waitFor();
      assertEq(await title.inputValue(), "Notes");
      await add.click();
      await confirm.getByRole("button", { name: "Confirm" }).click();
      await task.waitFor({ state: "hidden" });
      deepStrictEqual(JSON.parse(await dialog.locator("pre").textContent()), {
        title: "Notes", priority: "High", deadline: "2026-12-31", notify: true,
      });
      await plan.click();
      await title.press("Escape");
      await dialog.getByText("null", { exact: true }).waitFor();
      const preview = dialog.getByRole("button", { name: "Preview" });
      const custom = page.getByRole("dialog", { name: "Custom preview" });
      await preview.click();
      assertEq(await custom.getAttribute("data-size"), "wide");
      await custom.getByRole("button", { name: "Back" }).click();
      await dialog.getByText('"back"', { exact: true }).waitFor();
      await preview.click();
      await custom.getByRole("textbox", { name: "Name" }).fill("Ada");
      await custom.getByRole("button", { name: "Choose name" }).click();
      const suffix = page.getByRole("dialog", { name: "Suffix" }).getByRole("textbox");
      await suffix.press("Escape");
      assertEq(await custom.getByRole("textbox", { name: "Name" }).inputValue(), "Ada");
      await custom.getByRole("button", { name: "Choose name" }).click();
      await suffix.fill("!");
      await suffix.press("Enter");
      await dialog.getByText('"example.plan/Ada!"', { exact: true }).waitFor();
      await preview.click();
      await custom.getByRole("button", { name: "Close" }).click();
      await dialog.getByText("null", { exact: true }).waitFor();
    }));

  await step("extensions: UI manual actions send typed inputs, omit blanks and keep schedule drafts across revisions",
    () => withTool("print", "Print preview", async (page, dialog, account) => {
      const form = dialog.getByRole("form", { name: "Preview" });
      const button = (name) => form.getByRole("button", { name, exact: true });
      const send = button("Preview");
      assert(await send.isDisabled(), "a title is required");
      await form.getByRole("textbox", { name: "Document title" }).fill("Notes");
      await send.click();
      const result = dialog.locator("pre");
      deepStrictEqual(JSON.parse(await result.textContent()), { title: "Notes" });
      const copies = form.getByRole("spinbutton", { name: "Copies" });
      await copies.fill("1.5");
      assert(await send.isDisabled(), "copies must be an integer");
      await copies.fill("0");
      await form.getByRole("spinbutton", { name: "Scale" }).fill("1.25");
      for (const [name, choice] of [["Color", "No"], ["Paper", "A4"]]) {
        await button(name).click();
        await page.getByRole("option", { name: choice, exact: true }).click();
      }
      await form.getByRole("textbox", { name: "Tags" }).fill("first\n\nsecond");
      await form.getByRole("checkbox", { name: "Footer" }).check();
      await send.click();
      await until(async () => (await result.textContent()).includes("Footer"), { what: "the second preview" });
      deepStrictEqual(JSON.parse(await result.textContent()), {
        title: "Notes", copies: 0, scale: 1.25, color: false, paper: "A4", tags: ["first", "second"], extras: ["Footer"],
      });
      const cron = dialog.getByRole("textbox", { name: "Publish archive" });
      await cron.fill("0 6 * * 1");
      const { revision } = (await account.api("/api/extensions")).extensions.find((item) => item.id === "example.print");
      await account.api("/api/extensions/example.print", {
        method: "PUT", body: { enabled: true, revision, zone: "UTC", schedules: { publish: "0 9 * * 1" } },
      });
      await page.evaluate(() => window.dispatchEvent(new Event("gamma:extensions")));
      const reload = dialog.getByRole("button", { name: "Reload" });
      await reload.waitFor();
      assertEq(await cron.inputValue(), "0 6 * * 1");
      assert(await dialog.getByRole("button", { name: "Save", exact: true }).isDisabled());
      await reload.click();
      assertEq(await cron.inputValue(), "0 9 * * 1");
    }));
}
