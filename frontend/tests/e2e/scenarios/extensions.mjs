import fs from "node:fs";
import path from "node:path";
import { Account, ROOT, Server, makePdf, settingsPane, wanted } from "../harness.mjs";

// An event and a command can share named server actions with no custom
// view, schedule, or assumptions about how often results arrive.
function installVisits(root) {
  const listener = path.join(root, "listener");
  fs.mkdirSync(listener);
  fs.writeFileSync(path.join(listener, "gamma.json"), JSON.stringify({
    id: "example.listener", name: "Page listener", version: "1.0.0", apiVersion: 2, activate: true,
  }));
  fs.writeFileSync(path.join(listener, "ui.js"), `
    let activations = 0;
    export function activate(gamma) {
      const stop = gamma.events.on("page.opened", ({ id }) => { document.body.dataset.lastPage = id; });
      document.body.dataset.listenerReady = String(++activations);
      return () => { stop(); delete document.body.dataset.lastPage; delete document.body.dataset.listenerReady; };
    }
  `);
  const dir = path.join(root, "visits");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "gamma.json"), JSON.stringify({
    id: "example.visits", name: "Visits", version: "1.0.0", apiVersion: 2, activate: true,
    views: [{ id: "log", location: "tab" }],
    commands: [{ id: "create", title: "Create a test page" }],
    actions: [{ id: "title" }, { id: "visit" }],
  }));
  fs.writeFileSync(path.join(dir, "ui.js"), `
    export function activate(gamma) {
      const stop = gamma.events.on("page.opened", ({ id }) => gamma.backend.call("visit", { id }));
      document.body.dataset.visitsActive = "true";
      return () => { stop(); delete document.body.dataset.visitsActive; };
    }
    export default function Log({ React }) {
      return React.createElement("p", null, "Visit log");
    }
    export const commands = {
      async create(gamma) {
        const name = await gamma.backend.call("title", { words: ["A", "new", "page"] });
        await gamma.workspace.createPage(name);
      }
    };
  `);
  fs.writeFileSync(path.join(dir, "server.py"), `
def title(ctx, args):
    return " ".join(args.get("words", []))

def visit(ctx, args):
    ctx.storage["visited/" + args["id"]] = True

actions = {"title": title, "visit": visit}
`);
}

// No JavaScript, custom view, or bundled package required.
function installCounter(root) {
  const dir = path.join(root, "totals");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "gamma.json"), JSON.stringify({
    id: "example.totals", name: "Totals", version: "1.0.0", apiVersion: 2,
    actions: [
      { id: "read", title: "Read total" },
      { id: "hold", title: "Wait for stop", background: true },
      { id: "record", title: "Record total", background: true, schedule: true },
      { id: "archive", title: "Archive total", background: true, schedule: true },
    ],
  }));
  fs.writeFileSync(path.join(dir, "server.py"), `
import threading

def hold(ctx, args):
    pause = threading.Event()
    for _ in range(300):
        ctx.progress()
        pause.wait(0.1)

def record(ctx, args):
    ctx.storage['total'] = ctx.storage.get('total', 0) + 1

actions = {'hold': hold, 'record': record, 'read': lambda ctx, args: ctx.storage.get('total', 0),
           'archive': lambda ctx, args: ctx.storage.clear()}
`);
}

async function runCommand(page, title) {
  await page.keyboard.press("ControlOrMeta+Shift+p");
  const menu = page.getByRole("dialog", { name: "Command palette" });
  await menu.getByRole("textbox", { name: "Type a command" }).fill(">" + title);
  await menu.getByRole("option").filter({ hasText: title }).first().click();
  await menu.waitFor({ state: "hidden" });
}

// Exercise an installed package as a browser module, not a compiled-in view.
export async function extensionScenarios({ browser, openPage, step, assertNoProblems, assertEq, assert, until }) {
  if (!wanted("extensions")) return;
  const server = new Server({ application: "extensions_e2e:app", env: {
    PYTHONPATH: path.join(ROOT, "backend", "tests"),
    GAMMA_EXTENSION_INSTALL: "1",
  } });
  try {
    const root = path.join(server.dir, "extensions");
    server.env.GAMMA_EXTENSIONS_DIR = root;
    fs.cpSync(path.join(ROOT, "backend/gamma/builtin_extensions"), root, { recursive: true });
    fs.cpSync(path.join(ROOT, "examples/gamma-extension"), path.join(root, "counter"), { recursive: true });
    installVisits(root);
    installCounter(root);
    const future = path.join(root, "future");
    fs.mkdirSync(future);
    fs.writeFileSync(path.join(future, "gamma.json"), JSON.stringify({
      id: "example.future", name: "Future tool", version: "1.0.0", apiVersion: "^99.0.0", activate: true,
    }));
    await server.start();
    await server.manage("create-user", "ext-reader", "reader-password");
    const user = await new Account(server, "ext-reader", "reader-password").login();
    await step("extensions: review a GitHub snapshot, install, open a tab and uninstall", async () => {
      await server.manage("create-user", "ext-admin", "test-password");
      await server.manage("set-admin", "ext-admin", "on");
      const admin = await new Account(server, "ext-admin", "test-password").login();
      const ctx = await admin.context(browser);
      try {
        const page = await openPage(ctx, server.base);
        let reviews = 0;
        page.on("request", (r) => { if (r.url().endsWith("/market/preview")) reviews++; });
        const market = page.getByRole("dialog", { name: "Extension marketplace" });
        const button = (name) => page.getByRole("button", { name, exact: true });
        await page.goto(server.base + "/?extension=sample%2Freading-timer&ref=v1.0.0");
        const input = page.getByPlaceholder("owner/repo or GitHub URL");
        await input.waitFor();
        assertEq(await input.inputValue(), "sample/reading-timer");
        assertEq(reviews, 0, "deep links never contact GitHub");
        assert(!new URL(page.url()).searchParams.has("extension"));
        await button("Cancel").click();
        const search = market.getByRole("searchbox");
        await search.fill("https://github.com/sample/reading-timer/tree/v1.0.0");
        await search.press("Enter");
        await button("Check extension").click();
        const review = page.getByRole("dialog", { name: "Review extension" });
        await review.getByText(/bbbbbbbb/).waitFor();
        assertEq(reviews, 1);
        await button("Install on server").click();
        await market.getByRole("heading", { name: "Reading timer" }).waitFor();
        assertEq(await market.getByRole("checkbox").isChecked(), false);
        await button("Enable and open").click();
        await page.getByText("Time your reading").waitFor();
        await runCommand(page, "Browse extension marketplace");
        await search.fill("@enabled timer");
        await search.press("ArrowDown");
        await button("Uninstall…").click();
        await button("Uninstall").click();
        await page.getByText("Time your reading").waitFor({ state: "hidden" });
        assertEq(reviews, 1, "confirming a release uses the checked bytes");
        // An official release can enter the catalog independently of Gamma.
        await button("Refresh catalog").click();
        await search.fill("@official timer");
        await market.getByRole("option", { name: /Reading timer/ }).click();
        assertEq(reviews, 1, "catalog refresh never downloads a package");
        await button("Install…").click();
        await review.getByText(/Reviewed by Gamma/).waitFor();
        await button("Close Review extension").click();
        assertEq(await page.locator('.extensionButton[data-extension="sample.timer"]').count(), 0);
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });
    await step("extensions: compact directory handoff, Back and member search", async () => {
      const ctx = await user.context(browser, { viewport: { width: 390, height: 844 }, hasTouch: true });
      try {
        const page = await openPage(ctx, server.base + "/?extension=daily-arxiv");
        const market = page.getByRole("dialog", { name: "Extension marketplace" });
        await market.getByRole("heading", { name: "Daily arXiv" }).waitFor();
        await market.getByRole("button", { name: "Back to extensions" }).click();
        const search = market.getByRole("searchbox");
        await search.fill("find papers");
        assertEq(await market.getByRole("button", { name: /Add from GitHub/ }).count(), 0);
        await market.getByRole("option", { name: /Daily arXiv/ }).click();
        await market.getByRole("button", { name: "Enable and open" }).waitFor();
        await page.goBack();
        await search.waitFor();
        assertEq(await search.inputValue(), "find papers");
        assertEq(await market.evaluate((node) => node.scrollWidth <= node.clientWidth), true);
        await market.getByRole("button", { name: "Close extensions" }).click();
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });
    await step("extensions: enable Daily arXiv, read matches, recover from a failed refresh and disable", async () => {
      const ctx = await user.context(browser);
      try {
        const page = await openPage(ctx, server.base);
        const tabWrites = [];
        page.on("request", (request) => {
          if (request.method() === "PUT" && new URL(request.url()).pathname === "/api/prefs/open-tabs") {
            tabWrites.push(request.postDataJSON());
          }
        });
        const dialog = page.getByRole("region", { name: "Daily arXiv" });
        const action = (name) => dialog.getByRole("button", { name, exact: true });
        const launcher = page.locator('.extensionButton[data-extension="daily-arxiv"]');
        const tab = page.locator('.tabStrip .tab[title="Daily arXiv"]');
        const more = page.locator('[data-guide="header.account"]');
        const openSettings = async () => {
          await more.click();
          await page.getByRole("menuitem", { name: "Settings…", exact: true }).click();
        };
        const toggle = page.getByRole("checkbox", { name: "Enable Daily arXiv" });
        await openSettings();
        await page.getByRole("searchbox", { name: "Search settings" }).fill("extensions");
        await page.locator(".settingsSearchResult").filter({ has: page.getByText("Extensions", { exact: true }) }).click();
        await page.getByText(/Requires extension API \^99\.0\.0/).waitFor();
        assertEq(await page.getByRole("checkbox", { name: "Enable Future tool" }).count(), 0);
        assertEq(await toggle.isChecked(), false);
        await toggle.click();
        await until(() => toggle.isChecked(), { what: "enabled on the server" });
        await page.getByRole("button", { name: "Close settings" }).click();
        await launcher.click();
        await dialog.getByLabel(/Keywords/).fill("quantum");
        await dialog.getByLabel(/Followed authors/).fill("Ada Stone");
        assertEq(await dialog.getByRole("checkbox", { name: "Daily Inbox reminder" }).isChecked(), false);
        await action("Find papers").click();
        await until(async () => await dialog.getByRole("article").count() === 2, { what: "both results rendered" });
        const first = dialog.getByRole("article").first();
        await first.getByText("Ada Stone", { exact: true }).waitFor();
        await first.getByRole("button", { name: "Abstract" }).click();
        await first.getByText(/We present a model/).waitFor();
        assertEq(await first.getByRole("link", { name: "arXiv", exact: true }).getAttribute("href"),
          "https://arxiv.org/abs/2605.01234");
        await first.getByRole("button", { name: "Add to library" }).waitFor();
        await dialog.getByRole("searchbox").fill("cavities");
        assertEq(await dialog.getByRole("article").count(), 1);
        await action("Preferences").click();
        await dialog.getByLabel(/arXiv categories/).fill("cs.LG");
        const endpoint = "/api/extensions/daily-arxiv";
        const previous = await user.api(endpoint);
        await user.api(endpoint, { method: "PUT", body: {
          revision: previous.revision, enabled: true, settings: { ...previous.settings, categories: ["cs.RO"] },
        } });
        await page.evaluate(() => window.dispatchEvent(new Event("focus")));
        await action("Reload preferences").waitFor();
        assertEq(await dialog.getByLabel(/arXiv categories/).inputValue(), "cs.LG", "unsaved draft remains visible");
        await action("Reload preferences").click();
        assertEq(await dialog.getByLabel(/arXiv categories/).inputValue(), "cs.RO", "explicit reload takes the other edit");
        await dialog.getByLabel(/arXiv categories/).fill("cs.AI");
        await action("Save and refresh").click();
        await dialog.getByText("Feed temporarily unavailable.").waitFor();
        assertEq(await dialog.getByRole("article").count(), 2, "a failed job keeps the last edition");
        await launcher.click();
        assertEq(await tab.count(), 1, "repeated launches focus one tab");
        await tab.getByRole("button", { name: "Close Daily arXiv" }).click();
        await dialog.waitFor({ state: "hidden" });
        await page.setViewportSize({ width: 390, height: 820 });
        await page.locator('.phoneActions [data-guide="header.account"]').click();
        await page.getByRole("menuitem", { name: "Daily arXiv", exact: true }).click();
        await until(async () => await dialog.getByRole("article").count() === 2, { what: "both results rendered" });
        await page.locator('.phoneTab.active[aria-label="Daily arXiv"]').waitFor();
        assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth), "compact view fits");
        await page.setViewportSize({ width: 1280, height: 860 });
        await openSettings();
        await settingsPane(page, "Extensions");
        await toggle.click();
        await until(async () => await launcher.count() === 0, { what: "launcher removed on disable" });
        await dialog.waitFor({ state: "hidden" });
        await until(async () => await tab.count() === 0, { what: "disabling removes the open tab" });
        await page.getByRole("button", { name: "Clear data", exact: true }).click();
        await page.locator('[data-popover="confirm"]').getByRole("button", { name: "Clear data" }).click();
        await page.getByRole("button", { name: "Clear data" }).waitFor({ state: "hidden" });
        assertEq(tabWrites.length, 0, "local views leave the synced tab list untouched");
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });
    await step("extensions: an older Inbox item opens its own list and saves a paper in the current library", async () => {
      await server.manage("create-user", "ext-digest", "reader-password");
      await server.python("-c", "from extensions_e2e import two_editions; two_editions()");
      const reader = await new Account(server, "ext-digest", "reader-password").login();
      const ctx = await reader.context(browser);
      try {
        const page = await openPage(ctx, server.base);
        await page.getByRole("button", { name: "Daily arXiv", exact: true }).waitFor();
        await page.locator('[data-guide="header.inbox"]').click();
        await page.locator('.inboxRow[data-kind="extension"] .inboxMain').nth(1).click();
        const view = page.getByRole("region", { name: "Daily arXiv" });
        assertEq(await view.getByLabel("Edition").inputValue(), "2031-05-12");
        await until(async () => (await reader.api("/api/inbox/unread")).unread === 1, { what: "only one item read" });
        // Only the resolver and the external PDF are fixtures. Gamma
        // checks for an existing page and creates the new one itself.
        await view.getByRole("searchbox").fill("tweezers");
        const pdf = makePdf([{ runs: [{ text: "Synthetic extension paper", x: 40, y: 640, size: 18 }] }]);
        let resolved = "";
        await page.route("**/api/resolve-pdf", async (route) => {
          resolved = route.request().postDataJSON().source_url;
          await route.fulfill({ json: { source_url: resolved.replace("/abs/", "/pdf/") + ".pdf", note: "" } });
        });
        await page.route("**/api/pdf?source_url=*", (route) => route.fulfill({ body: pdf, contentType: "application/pdf" }));
        const created = page.waitForResponse((r) => r.url().includes("/api/blocks/by-doc/") && r.request().method() === "POST");
        await view.getByRole("button", { name: "Add to library" }).first().click();
        const response = await created;
        assertEq(resolved, "https://arxiv.org/abs/3105.01234");
        assert(response.ok(), "page created");
        await view.waitFor({ state: "hidden" });
        const tab = page.locator('.tabStrip .tab[title="Daily arXiv"]');
        await tab.click();
        assertEq(await view.getByRole("searchbox").inputValue(), "tweezers", "switching tabs preserves the filter");
        await tab.click({ button: "right" });
        assertEq(await page.getByRole("menuitem", { name: "Page properties" }).count(), 0);
        await page.getByRole("menuitem", { name: "Split right" }).click();
        await until(async () => await page.locator(".tabGroup.framed").count() === 2, { what: "split extension tab" });
        const libraryTab = page.locator('.tabGroup.framed .tabStrip .tab[title="3105.01234.pdf"]');
        await libraryTab.click();
        await page.locator(".tabGroup:not(.live) .extensionView").waitFor();
        const filter = view.getByRole("searchbox");
        await filter.click();
        await page.locator('.tabGroup.live .tab[title="Daily arXiv"]').waitFor();
        assertEq(await filter.inputValue(), "tweezers");
        assert(await filter.evaluate((el) => document.activeElement === el), "activating a split preserves input focus");
        await until(async () => (await reader.api("/api/prefs/open-tabs")).value?.length === 1, { what: "only the page is synced" });
        assert(!(await reader.api("/api/prefs/open-tabs")).value[0].id.startsWith("ext:"), "no extension in page sync");
        await page.reload();
        await until(async () => await view.getByRole("article").count() === 2, { what: "the restored reading list" });
        assertEq(await page.locator(".tabGroup.framed").count(), 2, "both panes restore");
        await view.getByLabel("Edition").selectOption("2031-05-12");
        await until(async () => await view.getByLabel("Edition").inputValue() === "2031-05-12", { what: "older edition" });
        await page.locator('[data-guide="header.inbox"]').click();
        await page.locator('.inboxRow[data-kind="extension"] .inboxMain').first().click();
        await until(async () => await view.getByLabel("Edition").inputValue() === "2031-05-13", { what: "open link in existing view" });
        assertEq(await tab.count(), 1);
        await runCommand(page, "Close tab");
        await tab.waitFor({ state: "detached" });
        await page.locator('.tabStrip .tab.active[title="3105.01234.pdf"]').waitFor();
        assertNoProblems(page, ["GET " + new URL(response.url()).pathname + " -> 404"]);
      } finally { await ctx.close(); }
    });
    await step("extensions: UI-only package shares storage across a dock, dialog and palette command", async () => {
      await server.manage("create-user", "ext-counter", "reader-password");
      const user = await new Account(server, "ext-counter", "reader-password").login();
      const ctx = await user.context(browser);
      const endpoint = "/api/extensions/example.reading-count";
      try {
        await user.api(endpoint, { method: "PUT", body: { enabled: true, revision: "" } });
        const page = await openPage(ctx, server.base);
        const dock = page.getByRole("region", { name: "Reading count" });
        const launch = page.locator('.extensionButton[data-extension="example.reading-count"]');
        await launch.click();
        await dock.getByText("0 pages read").waitFor();
        await dock.getByRole("button", { name: "I finished a page" }).click();
        await dock.getByText("1 page read").waitFor();
        await dock.getByRole("button", { name: "Show summary" }).click();
        const dialog = page.getByRole("dialog", { name: "Reading summary" });
        await dialog.getByText("1 page read").waitFor();
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        await runCommand(page, "Count a finished page");
        await dock.getByText("2 pages read").waitFor();
        await runCommand(page, "Reading layout");
        await page.locator('[data-panel-id="slot-left"] .readingCount').getByText("2 pages read").waitFor();
        await page.locator('[data-guide="header.view"]').click();
        await page.getByRole("menuitem", { name: "Restore previous layout" }).click();
        await page.locator('[data-panel-id="slot-right"] .readingCount').getByText("2 pages read").waitFor();
        await page.reload();
        await launch.click();
        await dock.getByText("2 pages read").waitFor();
        await page.goto(server.base + "/?extensions=off");
        await page.locator('[data-guide="header.account"]').click();
        await page.getByRole("menuitem", { name: "Settings…", exact: true }).click();
        await settingsPane(page, "Extensions");
        await page.getByText("Extensions are off for this tab.").waitFor();
        assertEq(await launch.count(), 0, "safe start skips loaded packages");
        assertEq((await user.api(endpoint + "/storage?name=count")).value, 2);
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });
    await step("extensions: an activated package calls two named actions and releases its event listener on disable", async () => {
      await server.manage("create-user", "ext-tools", "reader-password");
      const account = await new Account(server, "ext-tools", "reader-password").login();
      const ctx = await account.context(browser);
      const endpoint = "/api/extensions/example.visits";
      try {
        await account.api("/api/extensions/example.listener", { method: "PUT", body: { enabled: true, revision: "" } });
        await account.api(endpoint, { method: "PUT", body: { enabled: true, revision: "" } });
        const page = await openPage(ctx, server.base);
        await page.locator('body[data-visits-active][data-listener-ready="1"]').waitFor();
        await page.locator('.extensionButton[data-extension="example.visits"]').click();
        await page.getByText("Visit log", { exact: true }).waitFor();
        assertEq(await page.locator('.extensionButton[data-extension="example.listener"]').count(), 0);
        await runCommand(page, "Create a test page");
        await page.locator('.tabStrip .tab[title="A new page"]').waitFor();
        const entries = async () => (await account.api(endpoint + "/storage")).entries;
        await until(async () => (await entries()).length === 1, { what: "page.opened reached the package" });
        const id = new URL(page.url()).searchParams.get("block");
        assert(id && (await entries())[0].key === "visited/" + id, "event carries the real page id");
        await until(async () => await page.locator("body").getAttribute("data-last-page") === id,
          { what: "activation hook receives an event without any launcher" });
        await page.locator('[data-guide="header.back"]').click();
        await page.getByText("Visit log", { exact: true }).waitFor();
        await page.locator('.tabStrip .tab[title="A new page"]').click();
        await page.locator('.tabStrip .tab.active[title="A new page"]').waitFor();
        await page.locator('[data-guide="header.account"]').click();
        await page.getByRole("menuitem", { name: "Settings…", exact: true }).click();
        await settingsPane(page, "Extensions");
        await page.getByRole("checkbox", { name: "Enable Visits" }).click();
        await page.locator("body[data-visits-active]").waitFor({ state: "detached" });
        // A second browser disables a listener while this tab stays focused.
        const listener = "/api/extensions/example.listener";
        const { revision } = await account.api(listener);
        await account.api(listener, { method: "PUT", body: { enabled: false, revision } });
        await page.locator("body[data-last-page]").waitFor({ state: "detached" });
        const enable = page.getByRole("checkbox", { name: "Enable Page listener" });
        assertEq(await enable.isChecked(), false);
        await enable.click();
        await page.locator('body[data-listener-ready="1"]').waitFor(); // a fresh module, with fresh globals
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });
    await step("extensions: a Python-only package offers manual actions and optional triggers without a view", async () => {
      await server.manage("create-user", "ext-server", "reader-password");
      const account = await new Account(server, "ext-server", "reader-password").login();
      const ctx = await account.context(browser);
      const endpoint = "/api/extensions/example.totals";
      try {
        await account.api(endpoint, { method: "PUT", body: { enabled: true, revision: "" } });
        const page = await openPage(ctx, server.base);
        const dialog = page.getByRole("dialog", { name: "Totals" });
        const button = (name) => dialog.getByRole("button", { name, exact: true });
        const input = (name) => dialog.getByRole("textbox", { name, exact: true });
        const launch = page.locator('.extensionButton[data-extension="example.totals"]');
        await launch.click();
        await input("Record total").waitFor();
        assertEq(await input("Read total").count(), 0);
        await button("Record total").click();
        await button("Read total").click();
        await dialog.getByText("1", { exact: true }).waitFor();
        await input("Time zone").fill("America/Los_Angeles");
        await input("Record total").fill("0 8 * * 1-5");
        await button("Save").click();
        await dialog.getByText("Saved", { exact: true }).waitFor();
        await page.reload();
        await launch.click();
        assertEq(await input("Time zone").inputValue(), "America/Los_Angeles");
        assertEq(await input("Record total").inputValue(), "0 8 * * 1-5");
        await input("Record total").clear();
        await button("Save").click();
        await dialog.getByText("Saved", { exact: true }).waitFor();
        await page.reload();
        await launch.click();
        assertEq(await input("Record total").inputValue(), "");
        await button("Wait for stop").click();
        await dialog.getByText("Running…").waitFor();
        await page.keyboard.press("Escape");
        await page.getByRole("button", { name: "Background tasks", exact: true }).click();
        const task = page.locator(".taskRow", { hasText: "Totals · Wait for stop" });
        await task.getByRole("button", { name: /Stop/ }).click({ timeout: 5000 });
        await page.locator(".taskRow.cancelled", { hasText: "Wait for stop" }).waitFor();
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });
  } finally { await server.stop(); }
}
