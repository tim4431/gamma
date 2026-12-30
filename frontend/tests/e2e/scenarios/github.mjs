import path from "node:path";
import { Account, ROOT, Server, wanted } from "../harness.mjs";

// The real backend with only its GitHub HTTP transport replaced. A second
// author commits immediately after our first push, before we check again.
export async function githubScenarios(env) {
  const { browser, step, openPage, assert, assertEq, assertNoProblems, until } = env;
  if (!wanted("github")) return;
  const server = new Server({ application: "github_e2e:app", env: { PYTHONPATH: path.join(ROOT, "backend", "tests") } });
  try {
    await server.start();
    await server.manage("create-user", "writer", "writer-password");
    const account = await new Account(server, "writer", "writer-password").login();
    await step("github: preview files, edit a paper, push and resolve a conflict in a synced folder", async () => {
      const ctx = await account.context(browser);
      try {
        const page = await openPage(ctx, server.base);
        const dialog = page.locator(".ghDialog");
        const editor = page.locator(".ghEditor");
        const source = editor.locator(".cm-content[contenteditable=true]");
        const button = (name) => dialog.getByRole("button", { name, exact: true });
        await page.locator('[data-guide="header.add"]').first().click();
        await page.getByText("Add GitHub repository…", { exact: true }).click();
        await dialog.getByLabel("Repository", { exact: true }).fill("https://github.com/lab/paper");
        await dialog.getByText("Use a token for this repository only", { exact: true }).click();
        await dialog.locator("input[type=password]").fill("github_pat_example");
        await button("Preview files").click();
        await dialog.getByText("sections/summary.tex", { exact: true }).waitFor();
        await dialog.getByText("1 excluded file").waitFor();
        await button("Add synced folder").click();
        await page.locator(".folderTree .fileTreeRow", { hasText: "main.tex" }).dblclick();
        await source.waitFor({ timeout: 15000 });
        await source.getByText("First draft.", { exact: true }).waitFor();
        const project = (await account.api("/api/blocks/folders/subtree")).block.children.find((f) => f.properties?.vault?.keeper === "github");
        assert(project, "folder carries the GitHub mark");
        const endpoint = "/api/github/folders/" + project.id;
        const status = await account.api(endpoint);
        const pageId = status.files.find((file) => file.path === "main.tex").page;
        const read = async () => (await account.api("/api/pages/" + pageId + "/text")).text;
        const replace = async (before, after) => {
          await source.getByText(before, { exact: true }).click();
          await page.keyboard.press("Home");
          await page.keyboard.press("Shift+End");
          await page.keyboard.insertText(after);
        };
        await replace("First draft.", "Revised results.");
        await until(async () => (await read()).includes("Revised results."), { what: "ordinary file autosave" });
        // The file menu also works in a narrow editor.
        await page.setViewportSize({ width: 390, height: 844 });
        const files = editor.getByRole("button", { name: /Project files/ });
        await files.click();
        await page.getByRole("menuitemradio", { name: "sections/summary.tex" }).click();
        await source.getByText("Our result is promising.", { exact: true }).waitFor();
        await files.click();
        await page.getByRole("menuitemradio", { name: "main.tex" }).click();
        await source.getByText("Revised results.", { exact: true }).waitFor();
        await page.setViewportSize({ width: 1280, height: 900 });
        await editor.locator(".ghSync").click();
        await button("main.tex").click();
        await dialog.locator(".ghDiff").getByText("+Revised results.").waitFor();
        await dialog.getByLabel("Commit message").fill("Update results");
        await button("Commit and push to main").click();
        await dialog.getByText("Pushed to main.").waitFor();
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        await replace("Revised results.", "Local revision.");
        await replace("Initial conclusion.", "Local conclusion.");
        await editor.locator(".ghSync").click(); // also saves pending edits
        await button("Keep Gamma").waitFor();
        assert(await button("Pull changes").isDisabled(), "a choice is required");
        await button("main.tex").first().click();
        await dialog.locator(".ghDiff").getByText("+Remote revision.").waitFor();
        const part = (n) => dialog.getByRole("group", { name: "Conflict " + n, exact: true });
        await part(1).getByRole("button", { name: "Take GitHub" }).click();
        assert(await button("Pull changes").isDisabled(), "still one conflict to resolve");
        await part(2).getByRole("button", { name: "Keep Gamma" }).click();
        assert((await read()).includes("Local revision."), "conflict choices leave the page untouched until pull");
        await button("Pull changes").click();
        await dialog.getByText("Pulled changes from GitHub.").waitFor();
        await page.keyboard.press("Escape");
        await source.getByText("Remote revision.", { exact: true }).waitFor({ timeout: 15000 });
        await source.getByText("Local conclusion.", { exact: true }).waitFor();
        // Completions come from the other files in the workspace. A real
        // edit through CodeMirror must save the key without the title.
        await source.getByText("Remote revision.", { exact: true }).click();
        await page.keyboard.press("End");
        await page.keyboard.type(" \\cite{atl");
        const menu = editor.locator(".cm-tooltip-autocomplete");
        await menu.getByText(/The Atlas of Stars/).first().click();
        await until(async () => (await read()).includes("Remote revision. \\cite{atlas2026}"), { what: "saved citation" });
        await page.keyboard.type(" \\input{sec");
        await menu.getByText(/sections\/summary/).first().waitFor();
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("Tab");
        await until(async () => (await read()).includes("\\input{sections/summary.tex}"), { what: "saved project file reference" });
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });
    await step("github: paste a public URL, connect one directory and manage files without publishing", async () => {
      await server.manage("create-user", "contributor", "contributor-password");
      const contributor = await new Account(server, "contributor", "contributor-password").login();
      const ctx = await contributor.context(browser);
      try {
        const page = await openPage(ctx, server.base);
        const dialog = page.locator(".ghDialog");
        const editor = page.locator(".ghEditor");
        const button = (name) => dialog.getByRole("button", { name, exact: true });
        // A server without a GitHub App can still import a public URL.
        await page.route("**/api/github/account", (route) => route.fulfill({ json: { available: false, connected: false } }), { times: 1 });
        await page.locator('[data-guide="header.add"]').first().click();
        const field = page.locator('[data-guide="add.urlInput"]');
        await field.fill("https://github.com/lab/paper.git");
        await field.press("Enter");
        assertEq(await dialog.getByLabel("Repository", { exact: true }).inputValue(),
          "https://github.com/lab/paper.git", "repository prefilled");
        await dialog.getByText(/without signing in to GitHub/).waitFor();
        await dialog.getByText(/GitHub sign-in isn’t set up/).waitFor();
        await button("Use an access token…").click();
        const token = page.getByRole("dialog", { name: "Connect GitHub with a token" });
        await token.getByRole("button", { name: "Cancel" }).click();
        await token.waitFor({ state: "detached" });
        const subfolder = dialog.getByLabel("Repository subfolder", { exact: true });
        await subfolder.fill("sections");
        await page.setViewportSize({ width: 360, height: 600 });
        await page.route("**/api/github/preview", (route) => route.fulfill({
          status: 502, contentType: "text/html", body: "<!DOCTYPE html><title>Bad gateway</title>" + "proxy".repeat(1000),
        }), { times: 1 });
        await button("Preview files").click();
        const alert = dialog.getByRole("alert");
        await alert.getByText(/HTTP 502/).waitFor();
        assert(!(await dialog.textContent()).includes("DOCTYPE"), "the gateway page stays out of the form");
        assertEq(await subfolder.inputValue(), "sections", "a failed preview keeps the path");
        assert(await dialog.locator(":scope > .settingsDialogContent").evaluate((el) => el.scrollWidth <= el.clientWidth), "no horizontal scroll");
        assert(await button("Preview files").evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight), "preview stays in reach");
        assertNoProblems(page, [/github\/preview -> 502$/]);
        await button("Preview files").click();
        await alert.waitFor({ state: "hidden" });
        await dialog.getByText("summary.tex", { exact: true }).waitFor();
        assertEq(await dialog.locator(".ghPathList > div").count(), 1, "only the selected directory");
        await page.setViewportSize({ width: 1280, height: 900 });
        await button("Add synced folder").click();
        await page.locator(".folderTree .fileTreeRow", { hasText: "summary.tex" }).dblclick();
        await editor.getByText("Our result is promising.", { exact: true }).waitFor();
        const folder = (await contributor.api("/api/blocks/folders/subtree")).block.children.find((f) => f.properties?.vault?.keeper === "github");
        const read = () => contributor.api("/api/github/folders/" + folder.id);
        const initial = await read();
        assertEq(initial.access, "", "public import needs no saved credential");
        // Open Manage files before an in-flight save reaches the server.
        // Renaming must use the saved revision even when the first GET was early.
        const endpoint = "/api/github/folders/" + folder.id;
        const textPath = "/api/pages/" + initial.files[0].page + "/text";
        let releaseSave;
        const pending = new Promise((resolve) => { releaseSave = resolve; });
        await page.route("**" + textPath, async (route) => {
          if (route.request().method() === "PUT") await pending;
          await route.continue();
        });
        await editor.getByText("Our result is promising.", { exact: true }).click();
        await page.keyboard.press("End");
        await page.keyboard.insertText(" Edited.");
        await editor.getByRole("button", { name: /Project files/ }).click();
        const opened = page.waitForResponse((r) => r.url().endsWith(endpoint));
        await page.getByRole("menuitem", { name: "Manage files…" }).click();
        await opened;
        releaseSave();
        await button("Rename summary.tex").click();
        await dialog.getByLabel("Path in this folder").fill("parts/abstract.tex");
        await button("Rename").click();
        await button("parts/abstract.tex").waitFor();
        assert((await contributor.api(textPath)).text.includes("Edited."), "the move retained the pending edit");
        const upload = page.waitForEvent("filechooser");
        await button("Upload").click();
        await (await upload).setFiles({ name: "sources.bib", mimeType: "text/plain", buffer: Buffer.from("% references") });
        await button("Upload file").click();
        await button("sources.bib").waitFor();
        // A collaborator replaces the file at the same path while its
        // deletion is awaiting confirmation. A refresh must revoke the choice.
        await button("Delete sources.bib").click();
        await button("Delete file").waitFor();
        const replace = (action, { base, files }) => contributor.api(endpoint + "/files", { method: "POST",
          body: { action, path: "sources.bib", base, hashes: Object.fromEntries(files.map((f) => [f.path, f.hash])) } });
        await replace("add", await replace("delete", await read()));
        await button("Check for changes").click();
        await button("Delete sources.bib").click();
        await button("Delete file").click();
        await button("New file").click();
        await dialog.getByLabel("Path in this folder").fill("notes.md");
        await button("Create file").click();
        await dialog.waitFor({ state: "hidden" });
        await editor.locator(".docTextBar").getByText("notes.md", { exact: true }).waitFor();
        const text = editor.locator(".cm-content[contenteditable=true]");
        await text.click();
        await page.keyboard.insertText("Working notes");
        await editor.locator(".ghSync").click();
        await button("Connect GitHub to push").waitFor();
        const result = await read();
        assertEq(result.head, initial.head, "no implicit push");
        assertEq(result.files.map((f) => f.path).join(","), "notes.md,parts/abstract.tex", "all saved files");
        assertEq(result.local.length, 3, "one addition and the two sides of the move");
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });
    await step("github: open a code folder from its tree, edit Python, connect and remove a token", async () => {
      await server.manage("create-user", "maintainer", "maintainer-password");
      const maintainer = await new Account(server, "maintainer", "maintainer-password").login();
      const ctx = await maintainer.context(browser);
      try {
        const page = await openPage(ctx, server.base);
        const dialog = page.locator(".ghDialog");
        const button = (name) => dialog.getByRole("button", { name, exact: true });
        await page.locator('[data-guide="header.add"]').first().click();
        await page.getByText("Add GitHub repository…", { exact: true }).click();
        await dialog.getByLabel("Repository", { exact: true }).fill("lab/paper");
        await dialog.getByLabel("Branch", { exact: true }).fill("main");
        await dialog.getByLabel("Repository subfolder", { exact: true }).fill("code");
        await button("Preview files").click();
        await button("Add synced folder").click();
        const row = page.locator(".folderTree .fileTreeRow", { hasText: "plot.py" });
        await row.waitFor({ timeout: 15000 });
        await page.getByRole("button", { name: "GitHub", exact: true }).click();
        await dialog.getByText("Up to date with GitHub").waitFor();
        await button("Access").click();
        await dialog.getByText("Use a token for this repository only", { exact: true }).click();
        await dialog.locator("input[type=password]").fill("github_pat_example");
        await button("Save token").click();
        await dialog.getByText("Token saved.").waitFor();
        assertEq(await dialog.locator("input[type=password]").inputValue(), "", "token input cleared");
        await button("Remove token").click();
        await dialog.getByText("Token removed.").waitFor();
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        await row.dblclick();
        const editor = page.locator(".ghEditor");
        await editor.locator(".cm-content[contenteditable=true]").click();
        await page.keyboard.press("Control+Home");
        await page.keyboard.press("Shift+End");
        await page.keyboard.insertText("print(2)");
        await editor.locator(".ghSync").click();
        await button("Connect GitHub to push").waitFor();
        await button("plot.py").click();
        await dialog.locator(".ghDiff").getByText("+print(2)", { exact: true }).waitFor();
        const downloaded = page.waitForEvent("download");
        await button("Download ZIP").click();
        const backup = await downloaded;
        assertEq(backup.suggestedFilename(), "paper.zip", "project source ZIP");
        assert(!(await backup.failure()), "ZIP download completed");
        await button("Files").click();
        for (const file of ["README.md", "plot.py"]) {
          await button("Delete " + file).click();
          await button("Delete file").click();
          await button("Delete " + file).waitFor({ state: "hidden" });
          await button("New file").waitFor();
        }
        const folders = (await maintainer.api("/api/blocks/folders/subtree")).block.children;
        const code = folders.find((f) => f.properties?.vault?.keeper === "github");
        await page.goto(server.base + "/?ws=" + maintainer.ws + "&folder=" + code.id);
        await page.getByRole("button", { name: "Manage files…", exact: true }).click();
        await button("New file").click();
        await dialog.getByLabel("Path in this folder").fill("replacement.py");
        await button("Create file").click();
        await editor.locator(".docTextBar").getByText("replacement.py", { exact: true }).waitFor();
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });
    await step("github: sign in once, choose a repository by searching, push with the account, follow a renamed branch and disconnect", async () => {
      await server.manage("create-user", "author", "author-password");
      const author = await new Account(server, "author", "author-password").login();
      const atGitHub = (did) => author.api("/api/e2e/github?did=" + did, { method: "POST" });
      const ctx = await author.context(browser);
      try {
        const page = await openPage(ctx, server.base);
        const dialog = page.locator(".ghDialog");
        const button = (name) => dialog.getByRole("button", { name, exact: true });
        const item = (name) => page.getByRole("menuitem", { name, exact: true });
        await page.locator('[data-guide="header.add"]').first().click();
        await page.getByText("Add GitHub repository…", { exact: true }).click();
        const address = dialog.getByLabel("Repository", { exact: true });
        await address.fill("lab/typed-before");
        await button("Connect").click();
        await item("Sign in at GitHub…").click();
        const signIn = page.getByRole("dialog", { name: "Connect GitHub", exact: true });
        const code = signIn.getByRole("textbox", { name: "Your code", exact: true });
        await code.waitFor();
        assertEq(await code.inputValue(), "WDJB-MJHT", "the code GitHub gave");
        await atGitHub("allow");
        await signIn.waitFor({ state: "detached", timeout: 20000 });
        assertEq(await address.inputValue(), "lab/typed-before", "an address typed before connecting stays in view");
        await button("Choose from your repositories").click();
        // Signed in, but the app may use no repository yet.
        assertEq(await dialog.getByRole("link", { name: "Choose repositories at GitHub", exact: true }).getAttribute("href"),
          "https://github.com/apps/gamma-test/installations/new", "where the repositories are chosen");
        await atGitHub("install");
        await button("Refresh the list").click();
        await button("Repository").click();
        await page.getByRole("combobox", { name: "Search repositories…" }).fill("paper");
        const repositories = page.getByRole("listbox", { name: "Repository", exact: true }).getByRole("option");
        await repositories.filter({ hasText: "lab/paper" }).waitFor();
        assertEq(await repositories.count(), 1, "the search narrows the list");
        await page.keyboard.press("Enter");
        await button("Branch").getByText("main", { exact: true }).waitFor();
        await dialog.getByLabel("Repository subfolder", { exact: true }).fill("sections");
        await button("Preview files").click();
        await button("Add synced folder").click();
        await page.locator(".folderTree .fileTreeRow", { hasText: "summary.tex" }).waitFor({ timeout: 15000 });
        const folder = (await author.api("/api/blocks/folders/subtree")).block.children.find((f) => f.properties?.vault?.keeper === "github");
        const read = () => author.api("/api/github/folders/" + folder.id);
        const text = "/api/pages/" + (await read()).files[0].page + "/text";
        const { hash } = await author.api(text);
        await author.api(text, { method: "PUT", body: { text: "Pushed with the account.\n", hash } });
        // A message typed while the check still runs is there after it, and
        // so is the cursor.
        let answer;
        const typed = new Promise((resolve) => { answer = resolve; });
        await page.route("**/api/github/folders/*/check", async (route) => { await typed; await route.continue(); }, { times: 1 });
        await page.getByRole("button", { name: "GitHub", exact: true }).click();
        const message = dialog.getByLabel("Commit message");
        await message.fill("Rewrite the");
        answer();
        await dialog.getByText("Checking for changes…").waitFor({ state: "detached" });
        await page.keyboard.type(" summary");
        assertEq(await message.inputValue(), "Rewrite the summary", "the message typed around a check");
        await button("Commit and push to main").click();
        await dialog.getByText("Pushed to main.").waitFor();
        assertEq((await read()).access, "account", "no token was kept for the folder");
        await atGitHub("rename");
        await button("Access").click();
        await button("Branch").click();
        await page.getByRole("option", { name: "published" }).click();
        await button("Follow published").click();
        await dialog.getByText("Up to date with GitHub").waitFor();
        assertEq((await read()).branch, "published", "the folder follows the branch's new name");
        await button("Access").click();
        await button("Manage").click();
        await item("Disconnect").click();
        await page.getByRole("alertdialog").getByRole("button", { name: "Disconnect", exact: true }).click();
        await dialog.getByText("Not connected", { exact: true }).waitFor();
        await dialog.getByText(/^This folder can pull from a public repository/).waitFor();
        assert(!(await author.api("/api/github/account")).connected, "the account's connection is gone");
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });
  } finally { await server.stop(); }
}
