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
        await page.locator('[data-guide="header.add"]').first().click();
        const field = page.locator('[data-guide="add.urlInput"]');
        await field.fill("https://github.com/lab/paper.git");
        await field.press("Enter");
        assertEq(await dialog.getByLabel("Repository", { exact: true }).inputValue(),
          "https://github.com/lab/paper.git", "repository prefilled");
        await dialog.getByLabel("Directory", { exact: true }).fill("sections");
        await button("Preview files").click();
        await dialog.getByText("summary.tex", { exact: true }).waitFor();
        assertEq(await dialog.locator(".ghPathList > div").count(), 1, "only the selected directory");
        await button("Add synced folder").click();
        await page.locator(".folderTree .fileTreeRow", { hasText: "summary.tex" }).dblclick();
        await editor.getByText("Our result is promising.", { exact: true }).waitFor();
        const folder = (await contributor.api("/api/blocks/folders/subtree")).block.children.find((f) => f.properties?.vault?.keeper === "github");
        const read = () => contributor.api("/api/github/folders/" + folder.id);
        const initial = await read();
        assert(!initial.connected, "public import needs no saved credential");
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
        const replace = (action, revision) => contributor.api(endpoint + "/files",
          { method: "POST", body: { action, path: "sources.bib", revision } });
        const removed = await replace("delete", (await read()).revision);
        await replace("add", removed.revision);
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
        await button("Connect a token to push").waitFor();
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
        await dialog.getByLabel("Directory", { exact: true }).fill("code");
        await button("Preview files").click();
        await button("Add synced folder").click();
        const row = page.locator(".folderTree .fileTreeRow", { hasText: "plot.py" });
        await row.waitFor({ timeout: 15000 });
        await page.getByRole("button", { name: "GitHub", exact: true }).click();
        await dialog.getByText("Up to date with GitHub").waitFor();
        await button("Access").click();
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
        await button("Connect a token to push").waitFor();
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
  } finally { await server.stop(); }
}
