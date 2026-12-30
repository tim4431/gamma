import fs from "node:fs";
import path from "node:path";
import { buildExtensions } from "../../../../sites/extensions.mjs";
import worker from "../../../../sites/src/index.js";
import { openD1 } from "../../../../sites/test/d1.mjs";
import { Account, ROOT, Server, makePdf, settingsPane, wanted } from "../harness.mjs";
import { extensionUiScenarios, installUiFixtures } from "../extensionUI.mjs";

// Search must work with the first listing, even before the catalog grows.
// Keep the browser on an intercepted origin until it visits the test server.
async function serveDirectory(ctx) {
  const db = openD1();
  const list = (repository, manifest, columns) => db.list(repository, { version: "1.0.0", apiVersion: 2, ...manifest }, columns);
  list("sample/example.listener", { id: "example.listener", name: "Page listener", activate: true }, { official: 1 });
  // Strangers write these, one of them withdrawn since.
  list("north/markup", { id: "north.markup", name: "Markup", description: "Shows <img src=x> & <b>bold</b>" });
  list("north/retired", { id: "north.retired", name: "Retired" }, { withdrawn: "Its <b>account</b> was taken over." });
  const pages = new Map();
  buildExtensions({ template: '<main class="directory">{{content}}</main><script src="/site.js"></script>',
    write: (key, html) => pages.set("/" + key, html) });
  const html = { headers: { "Content-Type": "text/html; charset=utf-8" } };
  const ASSETS = { fetch: async (request) => {
    const { pathname } = new URL(request.url ?? request);
    const body = pages.get(pathname + "index.html") ?? pages.get(pathname + ".html");
    return body ? new Response(body, html) : new Response("", { status: 404 });
  } };
  await ctx.route("https://directory.test/**", async (route) => {
    const url = route.request().url();
    if (new URL(url).pathname === "/site.js") return route.fulfill({ path: path.join(ROOT, "sites/site/site.js") });
    const answer = await worker.fetch(new Request(url), { DB: db, ASSETS });
    return route.fulfill({ status: answer.status, contentType: answer.headers.get("Content-Type") ?? "", body: await answer.text() });
  });
}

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

// No JavaScript or custom view required.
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

// The row that opens an extension, in the top bar's Extensions menu.
async function launcherRow(page, name) {
  await page.locator('[data-guide="header.extensions"]').click();
  const row = page.getByRole("menu", { name: "Extensions", exact: true }).getByRole("menuitem", { name, exact: true });
  await row.waitFor();
  return row;
}

// Exercise an installed package as a browser module, not a compiled-in view.
export async function extensionScenarios({ browser, openPage, step, assertNoProblems, assertEq, assert, until }) {
  if (!wanted("extensions")) return;
  const server = new Server({ application: "extensions_e2e:app", env: {
    PYTHONPATH: path.join(ROOT, "backend", "tests"),
  }, options: { extension_directory: "on" } });
  try {
    const root = path.join(server.dir, "extensions");
    server.env.GAMMA_EXTENSIONS_DIR = root;
    fs.cpSync(path.join(ROOT, "frontend/tests/e2e/packages"), root, { recursive: true });
    fs.cpSync(path.join(ROOT, "examples/gamma-extension"), path.join(root, "counter"), { recursive: true });
    installVisits(root);
    installCounter(root);
    installUiFixtures(root);
    const future = path.join(root, "future");
    fs.mkdirSync(future);
    fs.writeFileSync(path.join(future, "gamma.json"), JSON.stringify({
      id: "example.future", name: "Future tool", version: "1.0.0", apiVersion: "^99.0.0", activate: true,
    }));
    await server.start();
    await server.manage("create-user", "ext-reader", "reader-password");
    const user = await new Account(server, "ext-reader", "reader-password").login();
    await step("extensions: a server that never read the directory waits for it and says what it needs", async () => {
      const ctx = await user.context(browser);
      try {
        const link = server.base + "/?extension=lab-tools.flash-cards";
        const unread = await (await ctx.request.get(server.base + "/api/extensions/market/catalog")).json();
        assertEq(unread.listings.length + unread.community.length, 0, "Gamma has no list of its own");
        assert(unread.stale && !unread.checkedAt);
        let answer;
        const asked = new Promise((resolve) => { answer = resolve; });
        const refresh = "**/api/extensions/market/refresh";
        await ctx.route(refresh, async (route) => { await asked; await route.fulfill({ json: { ...unread, stale: false, problem: "offline" } }); });
        const page = await openPage(ctx, link);
        const market = page.getByRole("dialog", { name: "Extension marketplace" });
        await market.locator(".marketList").getByText("Loading…").waitFor();
        answer();
        await market.getByText(/has to reach gammapdf\.com once/).waitFor();
        await market.getByText("No extensions are listed yet.").waitFor();
        assertEq(await market.getByText(/No extension matches/).count(), 0, "nobody knows yet whether the link is right");
        await ctx.unroute(refresh);
        await page.goto(link);
        await market.getByRole("heading", { name: "Flash cards" }).first().waitFor();
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });
    await step("extensions: the public directory opens only the chosen listing on a user's server", async () => {
      const ctx = await user.context(browser);
      try {
        await ctx.clearCookies();
        await serveDirectory(ctx);
        const page = await openPage(ctx, "https://directory.test/extensions/");
        const search = page.getByRole("searchbox", { name: "Search extensions" });
        const listing = page.getByRole("link", { name: /Page listener/ });
        await listing.waitFor();
        await page.getByText("Shows <img src=x> & <b>bold</b>", { exact: true }).waitFor();
        assertEq(await page.locator('.directory img, .directory [href*="north.retired"]').count(), 0, "markup is text, and a withdrawn listing has no row");
        await page.goto("https://directory.test/extensions/north.retired/");
        await page.getByText("Its <b>account</b> was taken over.").waitFor();
        assertEq(await page.getByRole("button", { name: "Open in your Gamma" }).count(), 0);
        await page.goto("https://directory.test/extensions/publish/");
        await page.getByLabel("Repository").fill("https://github.com/sample/tools/releases/tag/1.2.0");
        assertEq(await page.getByLabel("Version tag").inputValue(), "1.2.0");
        await page.getByLabel("Version tag").fill("v1.02.0");
        await page.getByRole("button", { name: "Continue on GitHub" }).click();
        await page.locator("#publish-error").filter({ hasText: "without leading zeros" }).waitFor();
        await page.getByLabel("Repository").fill("https://github.com/sample/tools/releases/tag/v1.2.0");
        assertEq(await page.getByLabel("Version tag").inputValue(), "v1.2.0");
        await page.goto("https://directory.test/extensions/");
        await search.fill("missing");
        await page.locator("[data-no-results]").waitFor();
        assertEq(await listing.isVisible(), false);
        await page.getByRole("button", { name: "Clear search" }).click();
        assertEq(await search.inputValue(), "");
        assertEq(await search.evaluate((el) => el === document.activeElement), true);
        await listing.waitFor();
        await search.fill("unknown");
        await search.press("Escape");
        await listing.waitFor();
        assertEq(await search.inputValue(), "");
        await search.fill("  LISTENER   sample activation  ");
        await listing.waitFor();
        assertEq(await page.locator("[data-no-results]").isVisible(), false);
        await listing.click();
        await page.getByRole("button", { name: "Open in your Gamma" }).click();
        const address = page.getByLabel("Your Gamma server address");
        for (const value of ["file:///tmp", "javascript:void(0)", "https://alice:private@server.invalid"]) {
          await address.fill(value);
          await address.press("Enter");
          await page.getByRole("alert").filter({ hasText: /.+/ }).waitFor();
          assertEq(new URL(page.url()).origin, "https://directory.test");
        }
        await address.fill(server.base + "/some/page?share=discard#fragment");
        const visit = page.waitForRequest((r) => r.isNavigationRequest());
        await page.getByRole("button", { name: "Open Gamma", exact: true }).click();
        assertEq((await visit).url(), server.base + "/?extension=example.listener");
        await page.getByLabel("Username", { exact: true }).fill("ext-reader");
        const password = page.getByLabel("Password", { exact: true });
        await password.fill("reader-password");
        await password.press("Enter");
        const market = page.getByRole("dialog", { name: "Extension marketplace" });
        await market.getByRole("heading", { name: "Page listener" }).waitFor();
        assert(!new URL(page.url()).searchParams.has("extension"));
        await market.getByRole("button", { name: "Enable", exact: true }).waitFor();
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });
    await step("extensions: an admin allows installs from a listing and stops them in Settings", async () => {
      await server.manage("create-user", "ext-admin", "test-password");
      await server.manage("set-admin", "ext-admin", "on");
      const admin = await new Account(server, "ext-admin", "test-password").login();
      const access = async () => (await admin.api("/api/extensions/market/catalog")).access;
      const ctx = await admin.context(browser, { viewport: { width: 390, height: 844 }, hasTouch: true });
      try {
        const page = await openPage(ctx, server.base + "/?extension=sample.timer");
        const market = page.getByRole("dialog", { name: "Extension marketplace" });
        const allow = page.getByRole("dialog", { name: "Turn on extension installs?" });
        const review = page.getByRole("dialog", { name: "Review extension" });
        const button = (name) => page.getByRole("button", { name, exact: true });
        const install = market.getByRole("button", { name: "Install…", exact: true });
        await install.click();
        await allow.getByRole("button", { name: "Cancel" }).click();
        assertEq(await access(), "operator", "nothing changes before the answer");
        await market.getByRole("button", { name: "Versions", exact: true }).click();
        await button("Install version 1.0.0…").waitFor(); // offered here too
        await install.click();
        // The answer is saved, but what follows it cannot be read: the
        // question can be answered again.
        await page.route("**/api/extensions/market/catalog", (route) => route.abort(), { times: 1 });
        const go = allow.getByRole("button", { name: "Turn on and continue" });
        await go.click();
        await until(async () => await access() === "manage" && go.isEnabled(), { what: "the question again" });
        await go.click();
        await review.locator('[role="status"][data-channel="official"]').waitFor(); // the install it was opened for goes on
        await button("Install on server").click();
        await button("Enable and open").click();
        const view = page.getByText("Start a reading session", { exact: true });
        await view.waitFor();
        // Settings has the same switch. A phone shows the list of panes
        // first, unless a notice waits on one of them.
        await page.locator('[data-guide="header.account"]').click();
        await page.getByRole("menuitem", { name: "Settings…", exact: true }).click();
        await page.locator(".settingsModal").waitFor();
        if (!await page.locator(".settingsModal.settingsIndexOpen").count()) await button("Back to Settings").click();
        await settingsPane(page, "Extensions");
        const toggle = page.getByRole("checkbox", { name: "Allow installs" });
        const row = page.locator('.setRow[data-setting="Reading timer"]');
        await row.getByRole("checkbox", { name: "Enable Reading timer" }).waitFor();
        assert(await toggle.isChecked());
        await toggle.click();
        await button("Turn off").click();
        await row.getByRole("checkbox").waitFor({ state: "detached" });
        await until(async () => !await toggle.isChecked(), { what: "the switch is off" });
        assertEq(await access(), "operator");
        // On again from the form that needs it, then turned off elsewhere:
        // the refused check asks once more.
        await button("Add from GitHub…").click();
        await go.click();
        const repository = page.getByLabel("Repository");
        await repository.fill("sample/timer");
        // Revoke while the check is in flight. A catalog refresh from
        // turning installs on can otherwise replace the form before the click.
        await page.route("**/api/extensions/market/preview", async (route) => {
          await admin.api("/api/admin/settings", { method: "PUT", body: { options: { extension_install: false } } });
          await route.continue();
        }, { times: 1 });
        await button("Check extension").click();
        await allow.getByRole("button", { name: "Cancel" }).click();
        await until(async () => !await toggle.isChecked(), { what: "the switch follows" });
        await toggle.click();
        await button("Turn on").click();
        await until(() => row.getByRole("checkbox", { name: "Enable Reading timer" }).isChecked(), { what: "it is back, and still enabled" });
        await row.getByRole("button", { name: "Uninstall Reading timer…" }).click();
        await button("Uninstall").click();
        await row.getByRole("checkbox").waitFor({ state: "detached" });
        await button("Close settings").click();
        assertNoProblems(page, ["/market/preview -> 403"]); // the refused check
      } finally { await ctx.close(); }
    });
    await step("extensions: review a GitHub snapshot, install, update an open tab and uninstall", async () => {
      const admin = await new Account(server, "ext-admin", "test-password").login();
      const ctx = await admin.context(browser);
      try {
        const page = await openPage(ctx, server.base);
        let reviews = 0, build;
        page.on("request", (r) => {
          if (r.url().endsWith("/market/preview")) reviews++;
          if (r.method() === "PUT" && r.url().endsWith("/api/extensions/sample.timer")) build = r.postDataJSON().build;
        });
        const market = page.getByRole("dialog", { name: "Extension marketplace" });
        const review = page.getByRole("dialog", { name: "Review extension" });
        const button = (name) => page.getByRole("button", { name, exact: true });
        const entry = (id) => market.locator(`.marketItem[data-id="${id}"]`);
        const settings = async () => {
          await page.locator('[data-guide="header.account"]').click();
          await page.getByRole("menuitem", { name: "Settings…", exact: true }).click();
          await settingsPane(page, "Extensions");
        };
        await page.goto(server.base + "/?extension=sample%2Freading-timer&ref=v1.0.0");
        const input = page.getByPlaceholder("owner/repo or GitHub URL");
        await input.waitFor();
        assertEq(await input.inputValue(), "sample/reading-timer");
        assertEq(reviews, 0, "deep links never check a repository");
        assert(!new URL(page.url()).searchParams.has("extension"));
        await button("Cancel").click();
        const search = market.getByRole("searchbox");
        await search.fill("https://github.com/sample/reading-timer/tree/v1.0.0");
        await search.press("Enter");
        await button("Check extension").click();
        await review.getByText(/bbbbbbbb/).waitFor();
        await review.locator('[role="status"][data-channel="official"]').waitFor();
        assertEq(reviews, 1);
        await button("Install on server").click();
        await market.getByRole("heading", { name: "Reading timer" }).waitFor();
        await button("Enable and open").click();
        await page.getByText("Time your reading", { exact: true }).waitFor();
        assertEq(build, "b".repeat(40), "activation names the build in the review");
        assertEq(reviews, 1, "confirming a release uses the checked bytes");
        // The directory loaded by itself, so its newer release is offered.
        await runCommand(page, "Browse extension marketplace");
        await search.fill("@updates timer");
        await entry("sample.timer").waitFor(); // the directory says there is an update
        await search.press("ArrowDown");
        assert(await entry("sample.timer").locator(".marketItemMain").evaluate((el) => el === document.activeElement), "↓ reaches the row, not its button");
        assertEq(reviews, 1, "reading the directory never downloads a package");
        await entry("sample.timer").getByRole("button", { name: "Update Reading timer…" }).click();
        await review.getByRole("link", { name: "Compare changes" }).waitFor();
        await button("Update on server").click();
        await market.getByRole("heading", { name: "Reading timer" }).waitFor();
        await button("Close extensions").click();
        await page.getByText("Start a reading session", { exact: true }).waitFor();
        assertEq(reviews, 2, "updating uses the reviewed revision");
        // An earlier release goes through the same review, with a warning.
        await settings();
        await button("Details of Reading timer").click();
        await page.getByRole("button", { name: "Close settings" }).waitFor({ state: "hidden" });
        await market.getByRole("button", { name: "Versions", exact: true }).click();
        await button("Install version 1.0.0…").click();
        await review.getByText(/This is an older version/).waitFor();
        await button("Close Review extension").click();
        await market.getByRole("button", { name: "More actions" }).click();
        await page.getByRole("menuitem", { name: "Uninstall…" }).click();
        await button("Uninstall").click();
        await page.getByText("Start a reading session", { exact: true }).waitFor({ state: "hidden" });
        await search.fill("@official timer");
        await entry("sample.timer").getByRole("button", { name: "Install Reading timer…" }).click();
        await review.locator('[role="status"][data-channel="official"]').waitFor();
        await button("Close Review extension").click();
        assertEq(await page.locator('.extensionButton[data-extension="sample.timer"]').count(), 0);
        await button("Close extensions").click();
        // What the account kept leads back to the listing.
        await settings();
        await button("Details of Reading timer").click();
        await market.getByRole("heading", { name: "Reading timer" }).waitFor();
        await button("Close extensions").click();
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });
    await step("extensions: discover a community package, update several at once and publish", async () => {
      const admin = await new Account(server, "ext-admin", "test-password").login();
      const ctx = await admin.context(browser);
      try {
        // Drawn, a README nested this deep crashes the tab.
        const nested = "**/api/extensions/market/readme*";
        await ctx.route(nested, (route) => route.fulfill({ json: { markdown: "> ".repeat(2000) + "a", repository: "", commit: "", build: "" } }));
        const page = await openPage(ctx, server.base + "/?extension=lab-tools.flash-cards");
        await page.getByText("The README could not be loaded.").waitFor();
        await ctx.unroute(nested);
        // A link to a withdrawn one says so instead of opening another.
        await page.goto(server.base + "/?extension=north-lab.old-notes");
        await page.getByRole("region", { name: "Old notes" }).getByText(/Withdrawn from the extension directory/).waitFor();
        await page.goto(server.base + "/?extension=lab-tools.flash-cards");
        const market = page.getByRole("dialog", { name: "Extension marketplace" });
        const review = page.getByRole("dialog", { name: "Review extension" });
        const button = (name) => page.getByRole("button", { name, exact: true });
        const install = async () => { await button("Install on server").click(); await review.waitFor({ state: "hidden" }); };
        const readme = market.locator(".marketReadme");
        await readme.getByRole("table").waitFor();
        assertEq(await readme.locator("script").count(), 0, "a README's HTML is left out");
        assertEq(await readme.getByRole("link").first().getAttribute("target"), "_blank");
        await until(() => readme.locator("img").evaluate((img) => img.complete && img.naturalWidth > 0), { what: "the package's picture arrives through Gamma" });
        assertEq(await market.locator('.marketItem[data-id="north-lab.old-notes"]').count(), 0, "a withdrawn package is not offered");
        await market.getByRole("button", { name: "Install…", exact: true }).click();
        await review.locator('[role="status"][data-channel="community"]').waitFor();
        await install();
        // Two more: one behind its listing, one that follows a branch.
        for (const [repository, ref] of [["sample/reading-timer", "v1.0.0"], ["sample/field-notes", "main"]]) {
          await button("Add from GitHub…").click();
          await page.getByPlaceholder("owner/repo or GitHub URL").fill(repository);
          await page.getByPlaceholder("Default branch").fill(ref);
          await button("Check extension").click();
          await install();
        }
        const updates = market.getByRole("button", { name: /^Updates/ });
        await updates.waitFor();
        assertEq(await updates.innerText().then((text) => text.replace(/\D/g, "")), "1", "an unlisted package is checked only on request");
        await button("Check for updates").click();
        await button("Check for updates").getByText("2 updates available").waitFor();
        assert((await updates.innerText()).includes("2"), "the branch's new commit is found");
        await updates.click();
        await button("Update all…").click();
        const dialog = page.getByRole("dialog", { name: "Update extensions" });
        await dialog.getByText("1.0.0 → 1.1.0").waitFor();
        await dialog.getByRole("button", { name: "Update 2 extensions" }).click();
        await dialog.getByText("Updated", { exact: true }).waitFor();
        await dialog.getByText("This version asks for a new permission.").waitFor(); // it gets a review of its own
        await dialog.getByRole("button", { name: "Review…" }).click();
        await review.locator('[data-setting="Use your AI"]').getByText("New permission").waitFor();
        await review.getByText("Reason: Sums up what you wrote each day.").waitFor();
        await button("Update on server").click();
        await updates.waitFor({ state: "detached" });
        // The branch is still followed: nothing newer, and nothing pinned.
        const { extensions } = await admin.api("/api/extensions");
        assertEq(extensions.find((item) => item.id === "sample.field-notes").source.ref, "main");
        await button("Publish an extension…").click();
        const publish = page.getByRole("dialog", { name: "Publish an extension" });
        await publish.getByLabel("Repository").fill("https://github.com/sample/field-notes");
        assert(await publish.getByRole("button", { name: "Continue on GitHub" }).isDisabled(), "a version tag is required");
        await publish.getByLabel("Version tag").fill("v01.0.0");
        assert(await publish.getByRole("button", { name: "Continue on GitHub" }).isDisabled(), "the manifest rejects leading zeros");
        await publish.getByLabel("Repository").fill("https://github.com/sample/field-notes/releases/tag/1.0.0");
        assertEq(await publish.getByLabel("Version tag").inputValue(), "1.0.0");
        await ctx.route("https://github.com/**", (route) => route.fulfill({ body: "form" }));
        const form = ctx.waitForEvent("page");
        await publish.getByRole("button", { name: "Continue on GitHub" }).click();
        const address = new URL((await form).url());
        assertEq(address.searchParams.get("template"), "extension_submission.yml");
        assertEq(address.searchParams.get("repository"), "https://github.com/sample/field-notes");
        assertEq(address.searchParams.get("ref"), "1.0.0");
        await (await ctx.pages().at(-1)).close();
        await button("Cancel").click();
        await button("Close extensions").click();
        // Settings holds the same list, and uninstalls from the row.
        const openExtensions = async () => {
          await page.locator('[data-guide="header.account"]').click();
          await page.getByRole("menuitem", { name: "Settings…", exact: true }).click();
          await settingsPane(page, "Extensions");
        };
        await openExtensions();
        const row = page.locator('.setRow[data-setting="Flash cards"]');
        await row.getByText("Version 0.3.0 · By lab-tools").waitFor();
        // A refused switch keeps the list under its message.
        await page.route("**/api/extensions/lab-tools.flash-cards", (route) => route.fulfill({ status: 409, json: { detail: "Changed elsewhere." } }));
        await row.getByRole("checkbox", { name: "Enable Flash cards" }).click();
        await page.locator(".settingsPane").getByText("Changed elsewhere.").waitFor();
        assert(await row.isVisible(), "the installed list stays");
        await page.unroute("**/api/extensions/lab-tools.flash-cards");
        await page.locator(".settingsPane").getByRole("button", { name: "Reload" }).click();
        await page.locator(".settingsPane").getByText("Changed elsewhere.").waitFor({ state: "detached" });
        // Adding what is there already leads to its page.
        await button("Add from GitHub…").click();
        await page.getByPlaceholder("owner/repo or GitHub URL").fill("https://github.com/lab-tools/flash-cards/releases/tag/v0.3.0");
        await button("Check extension").click();
        await button("View installed extension").click();
        await market.getByRole("heading", { name: "Flash cards", exact: true }).waitFor();
        await button("Close extensions").click();
        await openExtensions();
        await row.getByRole("button", { name: "Uninstall Flash cards…" }).click();
        await button("Uninstall").click();
        await row.waitFor({ state: "detached" });
        await button("Close settings").click();
        // At the largest interface size, admin controls must still leave
        // the Close button reachable on a small phone.
        await page.evaluate(() => localStorage.setItem("gamma-ui-scale", "1.6"));
        await page.setViewportSize({ width: 320, height: 740 });
        await page.goto(server.base + "/?extension=example.reading-list");
        await button("Back to extensions").click();
        await button("Check for updates").waitFor();
        assert(await button("Close extensions").evaluate((el) => el.getBoundingClientRect().right <= innerWidth),
          "the admin header fits the screen at 160%");
        assert(await market.evaluate((node) => node.scrollWidth <= node.clientWidth), "the list fits the screen at 160%");
        await button("Close extensions").click();
        assertNoProblems(page, [/README is nested too deeply/, /PUT \/api\/extensions\/lab-tools\.flash-cards -> 409$/]); // both made above
      } finally { await ctx.close(); }
    });
    await step("extensions: compact directory handoff, Back and member search", async () => {
      const ctx = await user.context(browser, { viewport: { width: 390, height: 844 }, hasTouch: true });
      try {
        const page = await openPage(ctx, server.base + "/?extension=example.reading-list");
        const market = page.getByRole("dialog", { name: "Extension marketplace" });
        await market.getByRole("heading", { name: "Reading list" }).waitFor();
        await market.getByRole("button", { name: "Back to extensions" }).click();
        const search = market.getByRole("searchbox");
        await search.fill("find papers");
        assertEq(await market.getByRole("button", { name: /Add from GitHub|Install .*…/ }).count(), 0);
        await market.locator('.marketItem[data-id="example.reading-list"] .marketItemMain').click();
        await market.getByRole("button", { name: "Enable and open" }).waitFor();
        await page.keyboard.press("F1");
        const help = page.locator(".helpPanel.phone");
        await help.locator('.helpRow[data-topic="highlights"]').click();
        await help.locator('.helpTopic[data-topic="highlights"]').waitFor();
        await page.goBack();
        await help.locator(".helpHome").waitFor();
        await page.goBack();
        await help.waitFor({ state: "detached" });
        await market.getByRole("heading", { name: "Reading list" }).waitFor();
        await page.goBack();
        await search.waitFor();
        assertEq(await search.inputValue(), "find papers");
        assertEq(await market.evaluate((node) => node.scrollWidth <= node.clientWidth), true);
        await market.getByRole("button", { name: "Close extensions" }).click();
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });
    await step("extensions: the Extensions button lists what opens and pins it to the top bar, where a button's own menu configures, moves and hides it", async () => {
      await server.manage("create-user", "ext-bar", "reader-password");
      const account = await new Account(server, "ext-bar", "reader-password").login();
      for (const id of ["example.reading-count", "example.totals", "example.listener"]) {
        await account.api("/api/extensions/" + id, { method: "PUT", body: { enabled: true, revision: "" } });
      }
      const ctx = await account.context(browser);
      try {
        const page = await openPage(ctx, server.base);
        await page.locator('body[data-listener-ready="1"]').waitFor();
        const buttons = page.locator(".extensionButton");
        assertEq(await buttons.count(), 0);
        const list = page.getByRole("menu", { name: "Extensions", exact: true });
        await launcherRow(page, "Totals");
        assertEq((await list.getByRole("menuitem").allInnerTexts()).map((text) => text.trim()).join(" | "),
          "Reading count | Totals | Browse extensions… | Extension settings…", "what opens, not the listener, then the way to manage them");
        const pin = list.getByRole("menuitemcheckbox", { name: "Show Reading count on the top bar" });
        const counter = page.locator('.extensionButton[data-extension="example.reading-count"]');
        const left = async () => (await page.locator('[data-guide="header.extensions"]').boundingBox()).x;
        const was = await left();
        await pin.click();
        await counter.waitFor();
        assertEq(await pin.getAttribute("aria-checked"), "true", "the menu stays open, the row pinned");
        assertEq(await left(), was, "and where it was, under the pointer");
        await page.keyboard.press("Escape");
        await list.waitFor({ state: "hidden" });
        const menu = page.getByRole("menu", { name: "Actions for Reading count" });
        await counter.click({ button: "right" });
        await menu.getByRole("menuitemradio", { name: "Reading summary" }).click();
        await counter.click();
        const summary = page.getByRole("dialog", { name: "Reading summary" });
        await summary.waitFor();
        await page.keyboard.press("Escape");
        await summary.waitFor({ state: "hidden" });
        const totals = await launcherRow(page, "Totals");
        await totals.click({ button: "right" });
        await page.getByRole("menuitem", { name: "Extension details…" }).click();
        const details = page.getByRole("dialog", { name: "Extension marketplace" });
        await details.getByRole("button", { name: "Options", exact: true }).click();
        await details.getByRole("checkbox", { name: "Show Totals on the top bar" }).click();
        await details.getByRole("button", { name: "Button shows" }).click();
        await page.getByRole("menuitemradio", { name: "Icon only" }).click();
        await details.getByRole("button", { name: "Close extensions" }).click();
        await counter.click({ button: "right" });
        await menu.getByRole("menuitem", { name: "Move later" }).click();
        await page.keyboard.press("Escape");
        await menu.waitFor({ state: "hidden" });
        // by keyboard to the bar's end, past the Extensions button, and back
        const order = () => page.locator(".topbar [data-bar-item]:has(button)").evaluateAll((els) => els.map((el) => el.dataset.barItem).join());
        const before = await order();
        await counter.focus();
        await page.keyboard.press("Shift+F10");
        const later = menu.getByRole("menuitem", { name: "Move later" });
        await later.press("Enter");
        await until(async () => (await order()).endsWith(",ext:example.reading-count"), { what: "the button last on the bar" });
        assertEq(await later.evaluate((el) => el === document.activeElement && el.ariaDisabled), "true", "the row keeps the focus at the bar's end");
        await menu.getByRole("menuitem", { name: "Move earlier" }).press("Enter");
        await until(async () => (await order()) === before, { what: "the button back before the Extensions button" });
        await page.keyboard.press("Escape");
        await menu.waitFor({ state: "hidden" });
        assert(await counter.evaluate((el) => el === document.activeElement), "the focus is back on the button");
        assertEq(await buttons.first().getAttribute("data-extension"), "example.totals");
        assertEq(await buttons.first().innerText(), "");
        await until(async () => {
          const value = (await account.api("/api/prefs/profile")).value?.extensionButtons;
          return value?.[0]?.id === "example.totals" && value[1]?.view === "summary";
        }, { what: "the account saves button order and the user's default view" });
        await page.reload();
        await buttons.nth(1).waitFor();
        assertEq(await buttons.first().getAttribute("data-extension"), "example.totals");
        await (await launcherRow(page, "Reading count")).click();
        await summary.waitFor();
        await page.keyboard.press("Escape");
        await summary.waitFor({ state: "hidden" });
        await counter.click({ button: "right" });
        await menu.getByRole("menuitem", { name: "Hide in the Extensions menu" }).click();
        await counter.waitFor({ state: "detached" });
        const undo = page.locator(".pillRetryBtn").filter({ hasText: "Undo" });
        await undo.click();
        await counter.waitFor();
        await undo.waitFor({ state: "hidden" });
        await counter.click({ button: "right" });
        await menu.getByRole("menuitem", { name: "Hide in the Extensions menu" }).click();
        await counter.waitFor({ state: "detached" });
        await (await launcherRow(page, "Reading count")).click();
        await summary.waitFor();
        await page.keyboard.press("Escape");
        await summary.waitFor({ state: "hidden" });

        // Settings arranges it with the other buttons: a tile in a tray of
        // its own, shown by its corner, dragged between two built-in ones.
        await page.locator('[data-guide="header.search"]').click({ button: "right" });
        await page.getByRole("menuitem", { name: "Customize top bar…" }).click();
        const card = page.locator('.settingsPane .setSection[data-setting="Top bar"] + .tileCard');
        const tile = (id) => card.locator(`.tile[data-order-id="${id}"]`);
        const zoneOf = (id) => tile(id).evaluate((el) => el.closest("[data-zone]").dataset.zone);
        const COUNT = "ext:example.reading-count";
        await tile(COUNT).waitFor();
        assertEq(await zoneOf(COUNT), "extensions");
        await tile(COUNT).scrollIntoViewIfNeeded();
        await tile(COUNT).hover();
        const corner = await tile(COUNT).locator(".tileCorner").boundingBox();
        await page.mouse.click(corner.x + corner.width / 2, corner.y + corner.height / 2);
        await until(async () => await zoneOf(COUNT) === "bar", { what: "one press on the corner gives it a button" });
        await tile("tasks").scrollIntoViewIfNeeded();
        const from = await tile(COUNT).boundingBox(), to = await tile("tasks").boundingBox();
        await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
        await page.mouse.down();
        await page.mouse.move(to.x + 3, to.y + to.height / 2, { steps: 12 });
        await page.mouse.up();
        const stored = async () => (await account.api("/api/prefs/profile")).value;
        await until(async () => (await stored()).extensionButtons.find((row) => row.id === "example.reading-count")?.after === "add",
          { what: "the drop stored: after Add" });
        assert(!JSON.stringify((await stored()).topbar || {}).includes("example."), "the built-in buttons' own preference names no extension");
        await page.getByRole("button", { name: "Close settings" }).click();
        const placed = "add,ext:example.reading-count,tasks";
        await until(async () => (await order()).startsWith(placed), { what: "the bar follows" });
        await page.reload();
        await counter.waitFor();
        assert((await order()).startsWith(placed), `kept through a reload: ${await order()}`);
        assertNoProblems(page);

        // A new reader on the same browser can use Totals without inheriting
        // the previous reader's opt-in, even before the first profile sync.
        await server.manage("create-user", "ext-other", "reader-password");
        const other = await new Account(server, "ext-other", "reader-password").login();
        await other.api("/api/extensions/example.totals", { method: "PUT", body: { enabled: true, revision: "" } });
        const { origins } = await ctx.storageState();
        const shared = await other.context(browser, { storageState: { cookies: [], origins } });
        try {
          const second = await openPage(shared, server.base);
          await launcherRow(second, "Totals");
          assertEq(await second.locator(".extensionButton").count(), 0);
          await until(async () => (await other.api("/api/prefs/profile")).value?.extensionButtons?.length === 0,
            { what: "the second account starts with no toolbar choices" });
          assertNoProblems(second);
        } finally { await shared.close(); }
      } finally { await ctx.close(); }
    });
    await step("extensions: enable a tool, open its tab, recover from a failed job and disable", async () => {
      const ctx = await user.context(browser);
      try {
        const page = await openPage(ctx, server.base);
        const tabWrites = [];
        page.on("request", (request) => {
          if (request.method() === "PUT" && new URL(request.url()).pathname === "/api/prefs/open-tabs") {
            tabWrites.push(request.postDataJSON());
          }
        });
        const dialog = page.getByRole("region", { name: "Reading list" });
        const action = (name) => dialog.getByRole("button", { name, exact: true });
        const launcher = page.locator('.extensionButton[data-extension="example.reading-list"]');
        const tab = page.locator('.tabStrip .tab[title="Reading list"]');
        const more = page.locator('[data-guide="header.account"]');
        const openSettings = async () => {
          await more.click();
          await page.getByRole("menuitem", { name: "Settings…", exact: true }).click();
        };
        const toggle = page.getByRole("checkbox", { name: "Enable Reading list" });
        await openSettings();
        await page.getByRole("searchbox", { name: "Search settings" }).fill("extensions");
        await page.locator(".settingsSearchResult").first().click(); // the pane it names, before the button of that name
        await page.getByText(/Requires extension API \^99\.0\.0/).waitFor();
        assertEq(await page.getByRole("checkbox", { name: "Enable Future tool" }).count(), 0);
        assertEq(await toggle.isChecked(), false);
        await toggle.click();
        await until(() => toggle.isChecked(), { what: "enabled on the server" });
        const show = page.getByRole("button", { name: "Show Reading list on the top bar" });
        await show.waitFor();
        assertEq(await show.getAttribute("aria-pressed"), "false");
        assertEq(await launcher.count(), 0, "enabling alone adds no button");
        await show.click();
        await page.getByRole("button", { name: "Close settings" }).click();
        await launcher.click({ button: "right" });
        const options = page.getByRole("menu", { name: "Actions for Reading list" });
        await options.getByRole("menuitemradio", { name: "Icon only" }).click();
        assertEq(await launcher.innerText(), "");
        await launcher.focus();
        await page.keyboard.press("Shift+F10");
        await options.getByRole("menuitemradio", { name: "Icon only", checked: true }).waitFor();
        await page.keyboard.press("Escape");
        await options.waitFor({ state: "hidden" });
        assert(await launcher.evaluate((el) => document.activeElement === el), "Escape returns to the extension button");
        await launcher.click();
        const topic = dialog.getByLabel("Topic");
        await topic.fill("optics");
        await action("Find papers").click();
        await until(async () => await dialog.getByRole("article").count() === 2, { what: "both results rendered" });
        await action("Preferences").click();
        await topic.fill("mine");
        const endpoint = "/api/extensions/example.reading-list";
        const previous = await user.api(endpoint);
        await user.api(endpoint, { method: "PUT", body: {
          revision: previous.revision, enabled: true, settings: { topic: "theirs" },
        } });
        await page.evaluate(() => window.dispatchEvent(new Event("focus")));
        await action("Reload preferences").waitFor();
        assertEq(await topic.inputValue(), "mine", "unsaved draft remains visible");
        await action("Reload preferences").click();
        assertEq(await topic.inputValue(), "theirs", "explicit reload takes the other edit");
        await topic.fill("offline");
        await action("Find papers").click();
        await dialog.getByText("Feed temporarily unavailable.").waitFor();
        assertEq(await dialog.getByRole("article").count(), 2, "a failed job keeps the last list");
        await launcher.click();
        assertEq(await tab.count(), 1, "repeated launches focus one tab");
        await launcher.click({ button: "right" });
        await options.getByRole("menuitemcheckbox", { name: "Click again to close" }).click();
        await launcher.click();
        await dialog.waitFor({ state: "hidden" });
        await tab.waitFor({ state: "detached" });
        await launcher.click({ button: "right" });
        await options.getByRole("menuitem", { name: "Hide in the Extensions menu" }).click();
        await launcher.waitFor({ state: "detached" });
        const row = await launcherRow(page, "Reading list");
        await row.click({ button: "right" });
        await options.getByRole("menuitem", { name: "Show on the top bar" }).click();
        await launcher.waitFor();
        assertEq(await launcher.innerText(), "", "hiding remembers the style");
        await page.setViewportSize({ width: 390, height: 820 });
        await page.locator('.phoneActions [data-guide="header.account"]').click();
        await page.getByRole("menuitem", { name: "Reading list", exact: true }).click();
        await until(async () => await dialog.getByRole("article").count() === 2, { what: "both results rendered" });
        await page.locator('.phoneTab.active[aria-label="Reading list"]').waitFor();
        assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth), "compact view fits");
        await page.setViewportSize({ width: 1280, height: 860 });
        await page.locator('[data-guide="header.extensions"]').click();
        await page.getByRole("menuitem", { name: "Extension settings…" }).click();
        await toggle.click();
        await until(async () => await launcher.count() === 0, { what: "launcher removed on disable" });
        await page.locator('[data-guide="header.extensions"]').waitFor({ state: "detached" }); // none left to list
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
      await server.python("-c", "from extensions_e2e import two_days; two_days()");
      const reader = await new Account(server, "ext-digest", "reader-password").login();
      const ctx = await reader.context(browser);
      try {
        const page = await openPage(ctx, server.base);
        await page.locator('[data-guide="header.inbox"]').waitFor();
        assertEq(await page.locator(".extensionButton").count(), 0);
        await page.locator('[data-guide="header.inbox"]').click();
        await page.locator('.inboxRow[data-kind="extension"] .inboxMain').nth(1).click();
        const view = page.getByRole("region", { name: "Reading list" });
        assertEq(await view.getByLabel("Day").inputValue(), "2031-05-12");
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
        assertEq(resolved, "https://arxiv.org/abs/3105.12001");
        assert(response.ok(), "page created");
        await view.waitFor({ state: "hidden" });
        const tab = page.locator('.tabStrip .tab[title="Reading list"]');
        await tab.click();
        assertEq(await view.getByRole("searchbox").inputValue(), "tweezers", "switching tabs preserves the filter");
        await tab.click({ button: "right" });
        assertEq(await page.getByRole("menuitem", { name: "Page properties" }).count(), 0);
        await page.getByRole("menuitem", { name: "Split right" }).click();
        await until(async () => await page.locator(".tabGroup.framed").count() === 2, { what: "split extension tab" });
        const libraryTab = page.locator('.tabGroup.framed .tabStrip .tab[title="3105.12001.pdf"]');
        await libraryTab.click();
        await page.locator(".tabGroup:not(.live) .extensionView").waitFor();
        const filter = view.getByRole("searchbox");
        await filter.click();
        await page.locator('.tabGroup.live .tab[title="Reading list"]').waitFor();
        assertEq(await filter.inputValue(), "tweezers");
        assert(await filter.evaluate((el) => document.activeElement === el), "activating a split preserves input focus");
        await until(async () => (await reader.api("/api/prefs/open-tabs")).value?.length === 1, { what: "only the page is synced" });
        assert(!(await reader.api("/api/prefs/open-tabs")).value[0].id.startsWith("ext:"), "no extension in page sync");
        await page.reload();
        await until(async () => await view.getByRole("article").count() === 2, { what: "the restored reading list" });
        assertEq(await page.locator(".tabGroup.framed").count(), 2, "both panes restore");
        await view.getByLabel("Day").selectOption("2031-05-12");
        await until(async () => await view.getByLabel("Day").inputValue() === "2031-05-12", { what: "older list" });
        await page.locator('[data-guide="header.inbox"]').click();
        await page.locator('.inboxRow[data-kind="extension"] .inboxMain').first().click();
        await until(async () => await view.getByLabel("Day").inputValue() === "2031-05-13", { what: "open link in existing view" });
        assertEq(await tab.count(), 1);
        await runCommand(page, "Close tab");
        await tab.waitFor({ state: "detached" });
        await page.locator('.tabStrip .tab.active[title="3105.12001.pdf"]').waitFor();
        assertNoProblems(page, ["GET " + new URL(response.url()).pathname + " -> 404"]);
      } finally { await ctx.close(); }
    });
    await step("extensions: a package shares storage across a dock, dialog and palette command", async () => {
      await server.manage("create-user", "ext-counter", "reader-password");
      const user = await new Account(server, "ext-counter", "reader-password").login();
      const ctx = await user.context(browser);
      const endpoint = "/api/extensions/example.reading-count";
      try {
        await user.api(endpoint, { method: "PUT", body: { enabled: true, revision: "" } });
        const { doc_id: pdf } = await user.upload("/api/uploads", makePdf([["Cold atoms"]]), "cold.pdf", "application/pdf");
        await user.api("/api/blocks/by-doc/" + pdf, { method: "POST", body: { default_title: "Cold atoms" } });
        const page = await openPage(ctx, server.base);
        const dock = page.getByRole("region", { name: "Reading count" });
        const launch = page.locator('.extensionButton[data-extension="example.reading-count"]');
        await (await launcherRow(page, "Reading count")).click();
        await dock.getByText("0 pages read").waitFor();
        await dock.getByRole("button", { name: "I finished a page" }).click();
        await dock.getByText("1 page read").waitFor();
        await dock.getByRole("button", { name: "Show summary" }).click();
        const dialog = page.getByRole("dialog", { name: "Reading summary" });
        await dialog.getByText("1 page read").waitFor();
        // This PDF and the welcome one. The sketchbook is a note and doesn't count.
        await dialog.getByText("2 papers in this library").waitFor();
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        await runCommand(page, "Count a finished page");
        await dock.getByText("2 pages read").waitFor();
        await runCommand(page, "Reading layout");
        await page.locator('[data-panel-id="slot-left"] .readingCount').getByText("2 pages read").waitFor();
        await page.locator('[data-guide="header.view"]').click();
        await page.getByRole("menuitem", { name: "Restore previous layout" }).click();
        await page.locator('[data-panel-id="slot-right"] .readingCount').getByText("2 pages read").waitFor();
        await page.keyboard.press("Escape");
        // A package supplies a view, the workspace supplies its tab. It
        // can join a built-in tool, hide, close and return to the group.
        const countTab = page.getByRole("tab", { name: "Reading count", exact: true });
        const chatTab = page.locator('[data-dock-tab="chat"]');
        await countTab.dragTo(chatTab);
        const group = page.locator(".dockStrip.grouped", { has: chatTab });
        await group.getByRole("tab", { name: "Reading count" }).waitFor();
        await chatTab.click();
        await dock.waitFor({ state: "hidden" });
        await countTab.click();
        await dock.getByText("2 pages read").waitFor();
        await group.getByRole("button", { name: "Close Reading count" }).click();
        await countTab.waitFor({ state: "hidden" });
        await (await launcherRow(page, "Reading count")).click();
        await group.getByRole("tab", { name: "Reading count", selected: true }).waitFor();
        await dock.getByText("2 pages read").waitFor();
        await page.reload();
        await (await launcherRow(page, "Reading count")).click();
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
    await extensionUiScenarios({ server, browser, openPage, step, assertEq, assert, assertNoProblems, until, launcherRow });
    await step("extensions: UI retries one failed import and a palette command accepts a title without an open view", async () => {
      await server.manage("create-user", "ext-debug", "reader-password");
      const user = await new Account(server, "ext-debug", "reader-password").login();
      const ctx = await user.context(browser);
      const endpoint = "/api/extensions/example.reading-count";
      try {
        await user.api(endpoint, { method: "PUT", body: { enabled: true, revision: "" } });
        const urls = [];
        await ctx.route("**/example.reading-count/assets/ui.js*", (route) => {
          urls.push(route.request().url());
          return urls.length === 1 ? route.fulfill({ status: 503, body: "Temporarily offline" }) : route.continue();
        });
        const page = await openPage(ctx, server.base + "/?extensions=debug");
        await (await launcherRow(page, "Reading count")).click();
        const dock = page.getByRole("region", { name: "Reading count" });
        await dock.getByText("Could not load ui.js.").waitFor();
        await dock.getByRole("button", { name: "Retry" }).click();
        await dock.getByText("0 pages read").waitFor();
        assertEq(new Set(urls).size, 2, "retry bypasses the failed ES module");
        await page.reload();
        await page.locator('[data-guide="header.extensions"]').waitFor();
        await runCommand(page, "Count with a title");
        const title = page.getByRole("textbox", { name: "Page title" });
        await title.fill("Sensitive test title");
        await title.press("Enter");
        await page.locator('.statusPill[data-level="success"]').getByRole("button", { name: "Show summary" }).click();
        const summary = page.getByRole("dialog", { name: "Reading summary" });
        await summary.getByText("1 page read").waitFor();
        await page.keyboard.press("Escape");
        await summary.waitFor({ state: "hidden" });
        assertEq((await user.api(endpoint + "/storage?name=pages")).value[0].title, "Sensitive test title");
        await page.locator('[data-guide="header.extensions"]').click();
        await page.getByRole("menuitem", { name: "Extension settings…" }).click();
        const log = page.locator(".sysLogBox");
        await log.getByText(/command record · ok/).first().waitFor();
        assert(/command record · ok.*\d+ ms/.test(await log.innerText()), "the trace includes duration");
        assert(!(await log.innerText()).includes("Sensitive test title"), "developer log omits argument values");
        await page.getByRole("button", { name: "Open playground" }).click();
        const lab = page.getByRole("dialog", { name: "Widget playground" });
        const preview = lab.locator(".extPlayFrame");
        await preview.getByRole("textbox", { name: "Page title" }).waitFor();
        await lab.getByRole("textbox", { name: "JSON" }).fill('{"label":"Test input","value":"Hello"}');
        assertEq(await preview.getByRole("textbox", { name: "Test input" }).inputValue(), "Hello");
        assert((await lab.locator("pre").innerText()).includes('"Test input"'));
        await lab.getByRole("button", { name: "Phone", exact: true }).click();
        await lab.getByRole("button", { name: "Dark", exact: true }).click();
        assertEq(await preview.getAttribute("data-theme"), "dark");
        assertEq(await preview.getAttribute("data-phone"), "true");
        await lab.getByRole("textbox", { name: "Preview CSS declarations" }).fill("--test-sample: demo;");
        assertEq(await preview.locator(":scope > div").first().evaluate((el) => getComputedStyle(el).getPropertyValue("--test-sample").trim()), "demo");
        await lab.getByRole("button", { name: "Widget", exact: true }).click();
        await page.getByRole("option", { name: "Table", exact: true }).click();
        await preview.getByText("Fieldwork").waitFor();
        await lab.getByRole("button", { name: "Simulate", exact: true }).click();
        await page.getByRole("option", { name: "Network error", exact: true }).click();
        await preview.getByRole("button", { name: "Retry" }).click();
        await preview.getByText("Fieldwork").waitFor();
        await lab.getByRole("button", { name: "Close Widget playground" }).click();
        await lab.waitFor({ state: "hidden" });
        assertNoProblems(page, [/example\.reading-count\/assets\/ui\.js.*503/]);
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
        await (await launcherRow(page, "Visits")).click();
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
    await step("extensions: the first turn-on asks for AI, a package asks again from a click, and Options takes it back", async () => {
      await server.manage("create-user", "ext-ai", "reader-password");
      const account = await new Account(server, "ext-ai", "reader-password").login();
      const provider = await account.api("/api/ai/providers", { method: "POST", body: { protocol: "openai", name: "Test connection",
        api_key: "test-extensions-only", base_url: server.base, models: "test-model-a, test-model-b", decision_models: "rank" } });
      await account.api("/api/ai/models/roles", { method: "PUT", body: { decision: `${provider.providers[0].id}:rank` } });
      const saved = async () => (await account.api("/api/extensions")).extensions.find((item) => item.id === "example.digest");
      const ctx = await account.context(browser);
      try {
        const page = await openPage(ctx, server.base + "/?extension=example.digest");
        const writes = [];
        page.on("request", (r) => { if (r.method() === "PUT" && r.url().endsWith("/api/extensions/example.digest")) writes.push(r.postDataJSON()); });
        const market = page.getByRole("dialog", { name: "Extension marketplace" });
        const first = page.getByRole("dialog", { name: "Enable Reading digest?" });
        const again = page.getByRole("dialog", { name: "Let Reading digest use your AI?" });
        const view = page.getByRole("region", { name: "Reading digest" });
        const button = (name) => view.getByRole("button", { name, exact: true });
        const go = market.getByRole("button", { name: "Enable and open" });
        await market.getByRole("button", { name: "Features", exact: true }).click();
        await market.getByText("Reason: Writes a short digest of what you read.").waitFor();
        await market.locator('[data-setting="Count a page"]').getByText("Can change something").waitFor();
        await go.click();
        await first.getByText("Reason: Writes a short digest of what you read.").waitFor();
        await page.keyboard.press("Escape");
        await first.waitFor({ state: "hidden" });
        assertEq(writes.length, 0, "closing the question turns nothing on");
        await go.click();
        await first.getByRole("checkbox", { name: "Use your AI" }).click();
        await first.getByRole("button", { name: "Enable", exact: true }).click();
        await view.getByText("AI off").waitFor();
        assertEq(writes.length, 1, "the answer goes with the activation");
        assertEq((await saved()).grants.ai, false);
        // A failed action keeps what it saved, and the view shows both.
        await button("Write anyway").click();
        await view.getByRole("alert").getByText(/may not use your AI/).waitFor();
        await view.getByText("0 pages, 1 tries").waitFor();
        await button("Write a digest").click();
        await again.getByRole("button", { name: "Don't allow" }).click();
        await view.getByText("No digest without AI.").waitFor();
        await button("Write a digest").click();
        await again.waitFor();
        await page.keyboard.press("Escape");
        await view.getByText("No digest without AI.").waitFor();
        assertEq(writes.length, 1, "a second no stores nothing");
        await button("Write a digest").click();
        await again.getByRole("button", { name: "Allow", exact: true }).click();
        await view.getByText("A digest by test-model-a").waitFor();
        await view.getByText("AI allowed").waitFor();
        // Its options: the model, today's requests and the switch.
        const row = await launcherRow(page, "Reading digest");
        await row.click({ button: "right" });
        await page.getByRole("menuitem", { name: "Extension details…" }).click();
        await market.getByRole("button", { name: "Options", exact: true }).click();
        const allow = market.getByRole("checkbox", { name: "Use your AI" });
        assert(await allow.isChecked());
        await market.locator('[data-setting="Requests today"]').getByText("1", { exact: true }).waitFor();
        const model = market.getByRole("button", { name: "Model", exact: true });
        await market.getByText(/test-model-a.*rank/).waitFor();
        await model.click();
        await page.getByRole("option", { name: /^test-model-a/ }).waitFor();
        assertEq(await page.getByRole("option", { name: /^rank/ }).count(), 0, "a dedicated model cannot override chat");
        await page.getByRole("option", { name: /^test-model-b/ }).click();
        await until(async () => (await model.innerText()).includes("test-model-b"), { what: "the override is shown" });
        await until(async () => (await saved()).aiModel.endsWith("test-model-b"), { what: "the picked model is stored" });
        await market.getByRole("button", { name: "Close extensions" }).click();
        await button("Write a digest").click();
        await view.getByText("A digest by test-model-b").waitFor();
        await row.waitFor({ state: "hidden" });
        await (await launcherRow(page, "Reading digest")).click({ button: "right" });
        await page.getByRole("menuitem", { name: "Extension details…" }).click();
        await market.getByRole("button", { name: "Options", exact: true }).click();
        await market.locator('[data-setting="Requests today"]').getByText("2", { exact: true }).waitFor();
        await allow.click();
        await model.waitFor({ state: "detached" });
        await market.getByRole("button", { name: "Close extensions" }).click();
        await view.getByText("AI off").waitFor();
        await button("Write anyway").click();
        await view.getByRole("alert").getByText(/may not use your AI/).waitFor();
        // What it used counts under its name.
        await page.locator('[data-guide="header.account"]').click();
        await page.getByRole("menuitem", { name: "Settings…", exact: true }).click();
        await settingsPane(page, "Usage");
        await page.getByRole("table", { name: "Usage by task" }).getByRole("button", { name: "Reading digest" }).waitFor();
        assertNoProblems(page, [/actions\/write -> 400$/]);
      } finally { await ctx.close(); }
    });
    await step("extensions: Settings asks on a phone, and a permission that came later is marked until it is answered", async () => {
      await server.manage("create-user", "ext-ai-phone", "reader-password");
      const account = await new Account(server, "ext-ai-phone", "reader-password").login();
      const endpoint = "/api/extensions/example.digest";
      const saved = async () => (await account.api("/api/extensions")).extensions.find((item) => item.id === "example.digest");
      const ctx = await account.context(browser, { viewport: { width: 390, height: 844 }, hasTouch: true });
      try {
        const page = await openPage(ctx, server.base);
        await page.locator('[data-guide="header.account"]').click();
        await page.getByRole("menuitem", { name: "Settings…", exact: true }).click();
        await settingsPane(page, "Extensions");
        const toggle = page.getByRole("checkbox", { name: "Enable Reading digest" });
        const sheet = page.getByRole("dialog", { name: "Enable Reading digest?" });
        await toggle.click();
        await sheet.waitFor();
        assert(await sheet.evaluate((node) => node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().right <= innerWidth), "the question fits a phone");
        await sheet.getByRole("button", { name: "Cancel" }).click();
        await sheet.waitFor({ state: "hidden" });
        assert(!await toggle.isChecked() && !(await saved()).enabled);
        await toggle.click();
        await sheet.getByRole("button", { name: "Enable", exact: true }).click();
        await until(() => toggle.isChecked(), { what: "enabled with its answer" });
        assertEq((await saved()).grants.ai, true);
        // An account that turned it on before it asked for anything.
        const { revision } = await saved();
        await account.api(endpoint, { method: "PUT", body: { enabled: false, revision } });
        await account.api(endpoint, { method: "DELETE", body: { revision: (await saved()).revision } });
        await account.api(endpoint, { method: "PUT", body: { enabled: true, revision: "" } });
        await page.evaluate(() => window.dispatchEvent(new Event("gamma:extensions")));
        await page.getByText("Asks for a new permission. Answer it under Options.").waitFor();
        await page.getByRole("button", { name: "Options for Reading digest" }).click();
        const market = page.getByRole("dialog", { name: "Extension marketplace" });
        const permission = market.locator('[data-setting="Use your AI"]');
        await permission.getByText("New permission").waitFor();
        assert(!await permission.getByRole("checkbox").isChecked(), "it stays off until then");
        await permission.getByRole("checkbox").click();
        await permission.getByText("New permission").waitFor({ state: "detached" });
        await market.getByText("Set up an AI model in Settings → AI first.").waitFor();
        assertEq((await saved()).grants.ai, true);
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });
    await step("extensions: a package names its decision model, and Options shows the tokens its decisions took", async () => {
      await server.manage("create-user", "ext-look", "reader-password");
      const account = await new Account(server, "ext-look", "reader-password").login();
      const provider = await account.api("/api/ai/providers", { method: "POST", body: { protocol: "openai", name: "Test connection",
        api_key: "test-extensions-only", base_url: server.base, models: "test-model-a", decision_models: "rank" } });
      await account.api("/api/ai/models/roles", { method: "PUT", body: { decision: `${provider.providers[0].id}:rank` } });
      const endpoint = "/api/extensions/example.digest";
      await account.api(endpoint, { method: "PUT", body: { enabled: true, revision: "", grants: { ai: true } } });
      const label = (await account.api(endpoint)).ai.decision.model?.label;
      assert(label?.includes("rank"), `the page's decision model: ${label}`);
      const ctx = await account.context(browser);
      try {
        const page = await openPage(ctx, server.base);
        await (await launcherRow(page, "Reading digest")).click();
        const view = page.getByRole("region", { name: "Reading digest" });
        await view.getByText("Decisions by " + label, { exact: true }).waitFor();
        await view.getByRole("button", { name: "Pick a topic", exact: true }).click();
        await view.getByText("Topic: optics", { exact: true }).waitFor();
        await (await launcherRow(page, "Reading digest")).click({ button: "right" });
        await page.getByRole("menuitem", { name: "Extension details…" }).click();
        const market = page.getByRole("dialog", { name: "Extension marketplace" });
        await market.getByRole("button", { name: "Options", exact: true }).click();
        await market.locator('[data-setting="Requests today"]').getByText("1", { exact: true }).waitFor();
        await market.locator('[data-setting="Tokens today"]').getByText("900 in · 12 out", { exact: true }).waitFor();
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
        const launch = async () => (await launcherRow(page, "Totals")).click();
        await launch();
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
        await launch();
        assertEq(await input("Time zone").inputValue(), "America/Los_Angeles");
        assertEq(await input("Record total").inputValue(), "0 8 * * 1-5");
        await input("Record total").clear();
        await button("Save").click();
        await dialog.getByText("Saved", { exact: true }).waitFor();
        await page.reload();
        await launch();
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
    await step("extensions: a background call's next step set for later shows when it starts, and its Stop ends it", async () => {
      await server.manage("create-user", "ext-chain", "reader-password");
      const account = await new Account(server, "ext-chain", "reader-password").login();
      const endpoint = "/api/extensions/example.reading-list";
      await account.api(endpoint, { method: "PUT", body: { enabled: true, revision: "" } });
      const ctx = await account.context(browser);
      try {
        const page = await openPage(ctx, server.base);
        // Reading list's "again" with `left: 1` lines up its next step an
        // hour later, so the step still waits when Stop is pressed.
        const { revision } = await account.api(endpoint);
        const first = await account.api(endpoint + "/actions/again", { method: "POST", body: { revision, args: { left: 1 } } });
        const ended = await until(async () => {
          const job = await account.api("/api/jobs/" + first.job);
          return ["done", "failed", "cancelled"].includes(job.state) && job;
        }, { timeout: 15000, what: "the first step ends" });
        assertEq(ended.state, "done", ended.error);
        await page.getByRole("button", { name: "Background tasks", exact: true }).click();
        const waiting = page.locator(".taskRow", { hasText: "Reading list · Count down" }).filter({ hasText: /Starts at \S/ });
        await waiting.waitFor();
        await waiting.getByRole("button", { name: /Stop/ }).click();
        await page.locator(".taskRow.cancelled", { hasText: "Count down" }).waitFor();
        assertEq((await account.api(endpoint)).waiting.length, 0, "Stop on the waiting step ends the chain");
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });
  } finally { await server.stop(); }
}
