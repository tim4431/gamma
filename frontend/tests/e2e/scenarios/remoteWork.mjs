import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Account, Server, makePdf, wanted } from "../harness.mjs";

// A work folder of another server (docs/dev/work_folders.md, docs/dev/
// synced_vaults.md "A vault on another server"): two Gammas, a NAS (a plain
// server) and a computer (the desktop app's own server: the vaults recipe of
// GAMMA_FOLDER_LINKS with no shell secret, so the API names paths as the shell
// would). On the NAS a shared workspace has an editor, bob. On the computer
// its own account makes, as the shell's makeRemoteWorkFolder does, a new
// folder there from a directory (`new_folder`, named after it, a second one
// of that name taking a free name) with a write token minted on the NAS: the
// folder carries the mark, online edits allowed. The tracking dialog opens as
// the shell's overlay does (`?dialog=track`): it says where the files go and
// warns of a secrets file ticked, and its Save tells the shell (`track-done`)
// while the vault pushes the files there. Then bob edits main.tex in a
// browser on the NAS, the notes and the file each in their own mode, and the
// computer's rounds carry the edits both ways: a save on either side, both
// sides merged where they touch different lines, a clash brought in as a
// suggestion of the computer's lines that Reject undoes on both sides, an
// edit made while the computer is off. On the NAS an editor's rename,
// refiling or trash of a tracked file is refused, as is a vault's second mark
// inside it; then, the computer gone, the workspace's owner detaches the
// folder from its menu, removing its files from Gamma: those outside the
// library go to Recently deleted, the mark comes off, and what stays is the
// members' again.
const DESKTOP_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Gamma/1.0.0 "
  + "Chrome/138.0.0.0 Electron/38.0.0 Safari/537.36";
// a 1×1 PNG
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

export async function remoteWorkScenarios(env) {
  const { browser, step, openPage, assert, assertEq, assertNoProblems, until } = env;
  if (!wanted("remote-work")) return;
  const disk = fs.mkdtempSync(path.join(os.tmpdir(), "gamma-e2e-remote-work-"));
  const nas = new Server();
  const computer = new Server({ env: { GAMMA_FOLDER_LINKS: "1", GAMMA_SHELL_SECRET: "" } });
  let computerUp = false;
  try {
    await nas.start();
    await computer.start();
    computerUp = true;
    for (const [name, pw] of [["rw-alice", "rw-alice-pw"], ["rw-bob", "rw-bob-pw"]]) await nas.manage("create-user", name, pw);
    const out = await nas.manage("create-workspace", "Thesis lab", "rw-alice", "shared");
    const wsId = (out.match(/workspace (\S+)/) || [])[1];
    assert(wsId, `shared workspace id from: ${out}`);
    await nas.manage("set-member", wsId, "rw-bob", "editor");
    const alice = await new Account(nas, "rw-alice", "rw-alice-pw").login();
    const bob = await new Account(nas, "rw-bob", "rw-bob-pw").login();
    alice.ws = bob.ws = wsId;
    // the computer's own account, which the desktop window is signed into
    await computer.manage("create-user", "rw-owner", "rw-owner-pw");
    const owner = await new Account(computer, "rw-owner", "rw-owner-pw").login();

    let folderId = ""; // the folder the computer makes there, from its directory
    const shelf = await alice.folder("Shelf");
    const server = `127.0.0.1:${nas.port}`;
    const folderTree = async () => (await alice.api("/api/blocks/folders/subtree")).block.children;
    const paperFolder = async () => (await folderTree()).find((f) => f.id === folderId);
    const filesOf = async (folder) => (await alice.api(`/api/folders/${folder}/pages?limit=500`)).pages;
    const names = (pages) => pages.map((p) => p.properties?.file_name).sort();
    const writeToken = (name) => alice.api("/api/integrations/tokens", { method: "POST",
      body: { name, scope: "write", expires_in_days: 365 } });
    // written as an editor that finished a while ago, so a round takes it at once
    const write = (file, bytes) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, bytes);
      const before = new Date(Date.now() - 10_000);
      fs.utimesSync(file, before, before);
    };
    // A request of bob's to the NAS outside any page: a refusal is its answer, not a page's problem.
    const bobAsks = (pathname, method, body) => bob.api(pathname, { method, body, raw: true });

    // the paper directory on the computer
    const dir = path.join(disk, "Paper");
    const tex = path.join(dir, "main.tex");
    write(tex, "\\documentclass{article}\n\\begin{document}\nHi\n\nThe end.\n\\end{document}\n");
    write(path.join(dir, "refs.bib"), "@article{a, title={A}}\n");
    write(path.join(dir, "notes.md"), "# notes\n\nWhat to write next.\n");
    write(path.join(dir, "paper.pdf"), Buffer.from(makePdf([["The draft of the paper"]])));
    write(path.join(dir, "figures", "plot.png"), PNG);
    write(path.join(dir, ".env"), "API_KEY=not-a-real-key\n");

    let link = null;
    let token = null;
    const markIs = async (want, what) => {
      const got = (await paperFolder())?.properties?.vault || null;
      assertEq(JSON.stringify(got && { pull: got.pull, library: got.library, edit: got.edit, keeper: got.keeper }), JSON.stringify(want), what);
    };
    const makeFolder = (at, made) => owner.api("/api/folder-links", { method: "POST", body: { path: at, new_folder: true, notes: true,
      pull: true, push: "everything", choose: true, online_edit: true, remote_url: nas.base, workspace: wsId, token: made.token, token_id: made.id } });
    await step("remote-work: the computer makes a new folder in the NAS's workspace from its directory, named after it, with a write token minted there: the folder carries the mark, online edits allowed; another directory of that name gets a free name, which Cancel drops", async () => {
      // as the shell's makeRemoteWorkFolder: a write token on the NAS, the work folder on the host
      token = await writeToken("Gamma desktop: Paper synced folder");
      link = await makeFolder(dir, token);
      folderId = link.folder_id;
      assertEq(link.remote_url, nas.base, "the vault keeps the NAS's folder");
      assertEq(JSON.stringify(link.status?.folder_path), JSON.stringify(["Paper"]), "named after the directory, at the top");
      assert((await folderTree()).some((f) => f.id === folderId && f.content === "Paper"), "the folder is there on the NAS");
      assertEq(link.work, true, "a work folder");
      assertEq(link.choosing, true, "which waits for its files to be chosen");
      assertEq(link.online_edit, true, "editable online, as a folder made by this version is");
      assertEq(link.external_review, "reviewing", "its external edits reviewed while Reviewing");
      assert(link.status?.paused_at, `paused until then: ${JSON.stringify(link.status)}`);
      assert(!("token" in link), "the answer carries no token");
      assert(fs.existsSync(path.join(dir, ".gamma", "vault.json")), "the directory's marker is written");
      await markIs({ pull: true, library: false, edit: true, keeper: token.id }, "the NAS's folder carries the mark, the computer's token its keeper");
      assertEq((await filesOf(folderId)).length, 0, "no file there yet");
      const ran = await owner.api(`/api/folder-links/${link.id}/sync`, { method: "POST", raw: true });
      assertEq(ran.status, 409, "no round runs until its files are chosen");

      // another directory of the same name: a folder of the next free name, which Cancel drops again
      const twin = path.join(disk, "elsewhere", "Paper");
      fs.mkdirSync(twin, { recursive: true });
      const again = await writeToken("Gamma desktop: Paper elsewhere");
      const second = await makeFolder(twin, again);
      assertEq(JSON.stringify(second.status?.folder_path), JSON.stringify(["Paper 2"]), "the next free name");
      assert(second.folder_id && second.folder_id !== folderId, "a folder of its own");
      await owner.api(`/api/folder-links/${second.id}`, { method: "DELETE" });
      assert(!(await folderTree()).some((f) => f.id === second.folder_id), "Cancel drops the folder it made");
      assert(!fs.existsSync(path.join(twin, ".gamma")), "and the marker it wrote");
      await alice.api(`/api/integrations/tokens/${again.id}`, { method: "DELETE" });

      // a second work folder of the same NAS folder from another directory: refused here, as one vault pushes
      // into a folder (another computer's is refused by the NAS: the folder is a work folder already)
      const other = await writeToken("Gamma desktop: Paper again");
      const otherDir = path.join(disk, "Paper again");
      fs.mkdirSync(otherDir);
      const refused = await owner.api("/api/folder-links", { method: "POST", raw: true, body: { folder: folderId, path: otherDir, notes: true,
        pull: true, push: "everything", choose: true, remote_url: nas.base, workspace: wsId, token: other.token, token_id: other.id } });
      const why = await refused.text();
      assertEq(refused.status, 400, `a second work folder of it is refused: ${why}`);
      assert(!fs.existsSync(path.join(otherDir, ".gamma")), "the other directory gets no marker");
      assertEq((await owner.api("/api/folder-links")).links.length, 1, "the computer keeps the first alone");
      await alice.api(`/api/integrations/tokens/${other.id}`, { method: "DELETE" });
    });

    let ids = {};
    await step("remote-work: the tracking dialog over the window (?dialog=track) says where the files go and warns of a secrets file; its Save tells the shell and the files are pushed to the NAS", async () => {
      const ctx = await owner.context(browser, { userAgent: DESKTOP_UA });
      // what the shell's overlay preload would pass on
      await ctx.addInitScript(() => {
        window.__asks = [];
        window.addEventListener("message", (e) => { if (e.data?.source === "gamma-app") window.__asks.push(e.data); });
      });
      const page = await openPage(ctx);
      const previews = [];
      page.on("response", async (r) => {
        if (r.url().includes(`/api/folder-links/${link.id}/selection/preview`) && r.ok()) previews.push(await r.json().catch(() => null));
      });
      try {
        await page.goto(`${computer.base}/?dialog=track&link=${link.id}&ws=${owner.ws}`);
        const dialog = page.getByRole("dialog", { name: "Choose files" });
        const treeFile = (rel) => dialog.locator(`.importTreeFile[title="${rel}"]`);
        const box = (rel) => treeFile(rel).locator("input[type=checkbox]");
        await treeFile("notes.md").waitFor({ timeout: 15000 });
        assertEq(await page.locator(".fileList, .blockTree").count(), 0, "the dialog alone, not the app");
        assert(new RegExp(`^Uploads to ${server.replace(/\./g, "\\.")}`).test((await dialog.getByText(/^Uploads to /).innerText()).trim()),
          "it names where the files go");
        assert(await box("notes.md").isChecked(), "a note is in the preset");
        assert(await box("paper.pdf").isChecked(), "a PDF is in the preset");
        for (const rel of ["main.tex", "figures/plot.png", ".env"]) await box(rel).check();
        await box("refs.bib").uncheck();
        const summary = dialog.locator(".trackSummary");
        const uploads = new RegExp(`^5 files, .+, are uploaded to ${server.replace(/\./g, "\\.")} and stored there, where every member of the workspace can read them$`);
        await until(async () => (await summary.locator("p").allInnerTexts()).some((s) => uploads.test(s.trim())),
          { timeout: 10000, what: `the summary's uploads line: ${await summary.innerText().catch(() => "")}` });
        const last = previews.at(-1);
        assertEq(last?.uploads?.files, 5, "the preview counts the five files uploaded");
        assertEq(JSON.stringify(last?.secrets), JSON.stringify([".env"]), "and the secrets file among them");
        const warning = summary.locator(".shareWarn", { hasText: "may hold secrets" });
        assertEq((await warning.innerText()).trim(),
          `1 ticked file may hold secrets, and every member of the workspace on ${server} can read it:`, "the secrets warning");
        assertEq((await summary.locator("ul li strong").allInnerTexts()).map((s) => s.trim()).join("|"), ".env", "naming the file");
        assertEq(await dialog.getByRole("checkbox", { name: "Edits made online" }).isChecked(), true, "online edits on, as made");
        assertEq(await dialog.getByRole("button", { name: /help/i }).count(), 0, "no Help it could not open here");
        // their PDFs and notes are library documents on the NAS too
        await dialog.getByRole("checkbox", { name: "Add its PDFs and notes to the library" }).check();
        await dialog.getByRole("button", { name: "Save", exact: true }).click();
        await until(async () => (await page.evaluate(() => window.__asks.length)) > 0, { timeout: 15000, what: "the shell told" });
        const asks = await page.evaluate(() => window.__asks);
        assertEq(JSON.stringify(asks.map(({ type, link: id }) => ({ type, id }))), JSON.stringify([{ type: "track-done", id: link.id }]),
          "the shell is told once, and reads what became of the link itself");
        assertNoProblems(page);
      } finally { await ctx.close(); }

      // the round the Save started pushes the files into the NAS's folder
      const want = [".env", "main.tex", "notes.md", "paper.pdf"];
      await until(async () => {
        const now = await owner.api(`/api/folder-links/${link.id}`);
        if (now.status?.last_error) throw new Error(`the round failed: ${now.status.last_error}`);
        return JSON.stringify(names(await filesOf(folderId))) === JSON.stringify(want);
      }, { timeout: 45000, every: 500, what: `the NAS's folder lists ${want.join(", ")}` });
      const figures = await until(async () => (await paperFolder()).children.find((f) => f.content === "figures"),
        { timeout: 15000, what: "the figures directory's folder on the NAS" });
      await until(async () => JSON.stringify(names(await filesOf(figures.id))) === JSON.stringify(["plot.png"]),
        { timeout: 15000, what: "plot.png in it" });
      const now = await owner.api(`/api/folder-links/${link.id}`);
      assertEq(now.choosing, false, "the vault chooses no longer");
      assertEq(now.library, true, "its library switch is on");
      await markIs({ pull: true, library: true, edit: true, keeper: token.id }, "the mark on the NAS says so");
      const tree = (await owner.api(`/api/folder-links/${link.id}/tree?base=file`)).entries;
      assertEq(JSON.stringify(tree.filter((e) => !e.directory && e.selected).map((e) => e.path).sort()),
        JSON.stringify([".env", "figures/plot.png", "main.tex", "notes.md", "paper.pdf"]), "the choice reads back from its .gammaignore");
      const top = await filesOf(folderId);
      const byName = (name) => top.find((p) => p.properties?.file_name === name).id;
      ids = { tex: byName("main.tex"), env: byName(".env"), notes: byName("notes.md"), pdf: byName("paper.pdf"),
        png: (await filesOf(figures.id))[0].id, figures: figures.id };
      for (const p of top) assert(!JSON.stringify(p).includes(disk), `no path of the computer reaches the NAS: ${p.properties?.file_name}`);
    });

    await step("remote-work: on the NAS the folder lists the files, and an editor's rename, refiling or trash of a tracked file is refused, as a vault's mark inside it", async () => {
      const ctx = await alice.context(browser);
      try {
        const page = await openPage(ctx, `${nas.base}/?ws=${wsId}&folder=${folderId}`);
        const list = page.locator(".folderTree");
        await list.waitFor({ timeout: 15000 });
        await until(async () => (await list.locator(".fileTreeName").allInnerTexts()).map((s) => s.trim()).join("|")
          === "figures|.env|main.tex|notes.md|paper.pdf", { timeout: 15000, what: "the directory, then the files by name" });
        assertNoProblems(page);
      } finally { await ctx.close(); }

      const renamed = await bobAsks(`/api/blocks/${ids.tex}`, "PUT", { content: "draft.tex" });
      assertEq(renamed.status, 403, "renaming a tracked file is refused");
      assert((await renamed.text()).includes("locked"), "with the locked conflict");
      const refiled = await bobAsks(`/api/blocks/${ids.pdf}`, "PUT", { properties: { folders: [shelf] } });
      assertEq(refiled.status, 403, "refiling one is refused");
      assert((await refiled.text()).includes("locked"), "with the locked conflict");
      // (a note of a work folder that pulls follows Gamma: a member may send it to Recently deleted)
      const trashed = await bobAsks(`/api/blocks/${ids.tex}`, "DELETE");
      assertEq(trashed.status, 403, "sending a file that does not follow to Recently deleted is refused");
      assert((await trashed.text()).includes("locked"), "with the locked conflict");
      assertEq(names(await filesOf(folderId)).join("|"), ".env|main.tex|notes.md|paper.pdf", "the folder as it was");

      // a vault's mark (the computer's own token, as the vault's writer) of a folder inside it
      const marked = await fetch(`${nas.base}/api/pages/folders/ops`, { method: "POST",
        headers: { Authorization: `Bearer ${token.token}`, "X-Gamma-Workspace": wsId, "X-Gamma-Client": "disk", "Content-Type": "application/json" },
        body: JSON.stringify({ client: "disk", ops: [{ op: "set", id: ids.figures, props: { vault: { pull: true, library: false } } }] }) });
      assertEq(marked.status, 403, "a second mark inside a work folder is refused");
      const said = await marked.text();
      assert(said.includes("locked") && said.includes("never inside another synced folder"), `with why: ${said}`);
      const figures = (await paperFolder()).children.find((f) => f.id === ids.figures);
      assertEq(figures.properties?.vault ?? null, null, "the folder inside carries no mark");
    });

    // the computer's round, as its timer or a wake from the NAS runs it
    const round = async () => {
      await owner.api(`/api/folder-links/${link.id}/sync?wait=1`, { method: "POST" });
      const now = await owner.api(`/api/folder-links/${link.id}`);
      assertEq(now.status?.last_error || "", "", "the round went through");
    };
    const onDisk = () => fs.readFileSync(tex, "utf8");
    const textOf = async () => (await bob.api(`/api/pages/${ids.tex}/text`)).text;
    // a save of bob's on the NAS outside the code view, in Editing
    const saveOnline = async (edit) => {
      const { text, hash } = await bob.api(`/api/pages/${ids.tex}/text`);
      await bob.api(`/api/pages/${ids.tex}/text`, { method: "PUT", body: { text: edit(text), hash } });
    };
    const openRows = async () => (await alice.api(`/api/ai/changes?page_id=${ids.tex}`)).changes
      .filter((c) => (c.state || "open") === "open");
    const openTex = async (ctx) => {
      const page = await openPage(ctx, `${nas.base}/?page=${ids.tex}&ws=${wsId}`);
      const view = page.locator(".docTextView");
      const editable = view.locator(".cm-content[contenteditable=true]");
      const typeAtEnd = async (text) => {
        await editable.click();
        await page.keyboard.press("Control+End");
        await page.keyboard.type(text);
      };
      return { page, view, editable, typeAtEnd, hunk: view.locator(".docDiffHunk") };
    };

    await step("remote-work: an editor edits main.tex in a browser on the NAS; the computer's next round writes it to the directory, and a save on the computer reaches the NAS and the open code view", async () => {
      const ctx = await bob.context(browser);
      try {
        const { page, view, editable, typeAtEnd } = await openTex(ctx);
        await editable.waitFor({ timeout: 20000 });
        await typeAtEnd("% edited online\n");
        await view.locator(".docTextBar").getByText("Saved", { exact: true }).waitFor({ timeout: 15000 });
        assert((await textOf()).includes("% edited online"), "kept on the NAS");
        assert(!onDisk().includes("% edited online"), "not in the directory before the computer's round");
        await round();
        assert(onDisk().includes("% edited online"), "the computer's round writes it to the directory");
        write(tex, onDisk().replace("Hi\n", "Hi from the computer\n"));
        await round();
        assert((await textOf()).includes("Hi from the computer"), "the computer's save is the NAS's text");
        await until(async () => (await view.locator(".cm-content").innerText()).includes("Hi from the computer"),
          { timeout: 20000, what: "and in the code view open there" });
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });

    await step("remote-work: a save on the NAS that clashes with bob's typing pauses his saves, and the comparison names the other side the server's copy, which he takes", async () => {
      const ctx = await bob.context(browser);
      try {
        const { page, editable, typeAtEnd } = await openTex(ctx);
        await editable.waitFor({ timeout: 20000 });
        // his first save meets another save on the NAS at the same place, the end of the file
        let raced = false;
        await page.route((url) => url.pathname === `/api/pages/${ids.tex}/text`, async (route) => {
          if (route.request().method() === "PUT" && !raced) {
            raced = true;
            await saveOnline((text) => `${text}% saved elsewhere\n`);
          }
          await route.continue();
        });
        await typeAtEnd("% typed here\n");
        await page.getByRole("button", { name: "Compare", exact: true }).click({ timeout: 20000 });
        const panel = page.locator(".docTextCompare");
        await panel.locator(".ec-tag--other", { hasText: "Server's copy" }).waitFor({ timeout: 10000 });
        await panel.getByRole("button", { name: "Use server's copy", exact: true }).click();
        await panel.getByRole("button", { name: "Apply choices", exact: true }).click();
        await panel.waitFor({ state: "detached", timeout: 15000 });
        const text = await textOf();
        assert(text.includes("% saved elsewhere") && !text.includes("% typed here"), `the server's copy stands: ${text}`);
        assertNoProblems(page, [/PUT \/api\/pages\/[^/]+\/text.* -> 409$/]); // the clash, met above
      } finally { await ctx.close(); }
      await round();
      assert(onDisk().includes("% saved elsewhere"), "and the computer's round writes it to the directory");
    });

    await step("remote-work: on the NAS the file and the notes take their own modes: the file in Reviewing, the notes in Editing, bob's typing is his suggestion, accepted or rejected in the code view, and the computer gets what he kept", async () => {
      const ctx = await bob.context(browser);
      try {
        const { page, editable, typeAtEnd, hunk } = await openTex(ctx);
        const fileMode = page.locator('.reviewModeBtn[data-guide="file.reviewMode"]');
        const notesMode = page.locator('.reviewModeBtn[data-guide="page.reviewMode"]');
        const choose = async (button, name) => {
          await button.click();
          await page.locator(".reviewModeMenu").getByRole("menuitemradio", { name: new RegExp(`^${name}`) }).click();
        };
        await editable.waitFor({ timeout: 20000 });
        // a text file's Notes window may start folded beside its code view
        const folded = page.locator(".dockWindow.collapsed", { hasText: "Notes" });
        if (await folded.count()) await folded.click();
        await notesMode.waitFor({ timeout: 10000 });
        await choose(fileMode, "Reviewing");
        await until(async () => (await fileMode.getAttribute("aria-label")) === "Editing mode of this file: Reviewing",
          { timeout: 10000, what: "the file in Reviewing" });
        assertEq(await notesMode.getAttribute("aria-label"), "Editing mode of the notes: Editing", "the notes keep theirs");
        await typeAtEnd("% a kept suggestion\n");
        await hunk.getByText("Edited by you", { exact: true }).waitFor({ timeout: 20000 });
        await hunk.getByRole("button", { name: "Accept", exact: true }).click();
        await hunk.waitFor({ state: "detached", timeout: 15000 });
        await typeAtEnd("% a rejected suggestion\n");
        await hunk.getByText("Edited by you", { exact: true }).waitFor({ timeout: 20000 });
        await hunk.getByRole("button", { name: "Reject", exact: true }).click();
        await until(async () => !(await textOf()).includes("% a rejected suggestion"), { timeout: 15000, what: "Reject took it back on the NAS" });
        assertEq(await notesMode.getAttribute("aria-label"), "Editing mode of the notes: Editing", "the notes in Editing throughout");
        await round();
        assert(onDisk().includes("% a kept suggestion") && !onDisk().includes("% a rejected suggestion"), "the directory has what bob kept");
        await choose(fileMode, "Editing");
        await until(async () => (await fileMode.getAttribute("aria-label")) === "Editing mode of this file: Editing",
          { timeout: 10000, what: "the file in Editing again" });
        assertNoProblems(page);
      } finally {
        await ctx.close();
        await bob.api("/api/prefs/file-review", { method: "PUT", body: { value: false } });
      }
    });

    await step("remote-work: edits on both sides merge where they touch different lines; where they clash the computer's lines come in as a suggestion on the NAS, whose Reject keeps the online lines on both sides, and no round makes it again", async () => {
      await saveOnline((text) => text.replace("The end.\n", "The end, online.\n"));
      write(tex, onDisk().replace("\\begin{document}\n", "\\begin{document}\n% from the computer\n"));
      await round();
      for (const [where, text] of [["on the NAS", await textOf()], ["in the directory", onDisk()]]) {
        assert(text.includes("The end, online.") && text.includes("% from the computer"), `both edits ${where}: ${text}`);
      }
      assertEq(await textOf(), onDisk(), "the same text on both sides");
      assertEq((await openRows()).length, 0, "a clean merge suggests nothing");

      await saveOnline((text) => text.replace("Hi from the computer\n", "Hi, edited online\n"));
      write(tex, onDisk().replace("Hi from the computer\n", "Hi, edited on the computer\n"));
      await round();
      assert((await textOf()).includes("Hi, edited on the computer"), "the computer's lines are the NAS's text, as a suggestion");
      assert(onDisk().includes("Hi, edited on the computer"), "and the directory's");
      assertEq(JSON.stringify((await openRows()).map((c) => c.source)), JSON.stringify(["conflict"]), "one open suggestion: the clash");
      const ctx = await bob.context(browser);
      try {
        const { page, hunk } = await openTex(ctx);
        await hunk.first().waitFor({ timeout: 20000 });
        const accept = hunk.getByRole("button", { name: "Accept", exact: true });
        assert((await accept.getAttribute("title")).includes("Conflicting edit from the computer"), "named for what it is");
        await hunk.getByRole("button", { name: "Reject", exact: true }).click();
        await hunk.waitFor({ state: "detached", timeout: 15000 });
        assertNoProblems(page);
      } finally { await ctx.close(); }
      assert((await textOf()).includes("Hi, edited online"), "Reject keeps the online lines on the NAS");
      await round();
      assert(onDisk().includes("Hi, edited online") && !onDisk().includes("edited on the computer"), "and the next round in the directory");
      await round();
      assertEq((await openRows()).length, 0, "no later round suggests it again");
    });

    await step("remote-work: while the computer is off an editor's edit waits on the NAS, and the computer's first round once it is back writes it to the directory", async () => {
      // halt, not stop: stop also removes the computer's data directory
      await computer.halt();
      computerUp = false;
      await saveOnline((text) => text.replace("The end, online.\n", "The end, written while the computer was off.\n"));
      assert(!onDisk().includes("while the computer was off"), "the directory as it was");
      await computer.start({ port: computer.port, setup: false });
      computerUp = true;
      // a file the computer wrote under gamma_sync.SETTLE_S ago reads as still being written once it
      // restarted (Gamma's own write is remembered in memory only), so a round may wait for the next
      await until(async () => { await round(); return onDisk().includes("The end, written while the computer was off."); },
        { timeout: 20000, what: "the computer brings it down" });
      assertEq(await textOf(), onDisk(), "the same text on both sides");
    });

    await step("remote-work: the computer gone, the workspace's owner detaches the folder from its menu, removing its files: those outside the library go to Recently deleted, and what stays is the members' again", async () => {
      await computer.stop();
      computerUp = false;
      // an editor is offered Stop syncing disabled, with who may, and may not detach it
      const bctx = await bob.context(browser);
      try {
        const page = await openPage(bctx, `${nas.base}/?ws=${wsId}`);
        const row = page.locator(".fileList .folderRow", { has: page.locator(`.folderName:text-is("Paper")`) });
        await row.waitFor({ timeout: 15000 });
        const plan = page.waitForResponse((r) => r.url().endsWith(`/api/folders/${folderId}/detach`));
        await row.click({ button: "right" });
        const menu = page.locator(".ctxMenu");
        await menu.locator(".ctxMenuItem").first().waitFor();
        assertEq(JSON.stringify(await (await plan).json()), JSON.stringify({ may: false, why: "keeper" }),
          "the menu asked, and was told only who may");
        const stop = menu.locator(".ctxMenuItem", { hasText: "Stop syncing…" });
        assertEq(await stop.isDisabled(), true, "Stop syncing is there, disabled, for an editor");
        assertEq(await stop.getAttribute("title"), "Only the person whose computer keeps it, or the workspace's owner, can stop syncing it.",
          "its title says who may");
        await page.keyboard.press("Escape");
        assertNoProblems(page);
      } finally { await bctx.close(); }
      const refused = await bobAsks(`/api/folders/${folderId}/detach`, "POST", { pages: "remove" });
      assertEq(refused.status, 403, "an editor's detach is refused");

      const ctx = await alice.context(browser);
      try {
        const page = await openPage(ctx, `${nas.base}/?ws=${wsId}`);
        const row = page.locator(".fileList .folderRow", { has: page.locator(`.folderName:text-is("Paper")`) });
        await row.waitFor({ timeout: 15000 });
        await row.click({ button: "right" });
        // no computer of hers keeps it here: the row names none
        await page.locator(".ctxMenu .ctxMenuItem", { hasText: "Stop syncing…" }).click();
        const dialog = page.locator(".detachDialog");
        await dialog.waitFor();
        await dialog.getByText("Gamma stops syncing it. It has 5 files. 2 of them are in your library and stay there either way.").waitFor();
        const said = await dialog.innerText();
        assert(said.includes("Stop syncing “Paper”?") && said.includes("3 files go to Recently deleted.")
          && said.includes("The directory on the computer stays as it is"), `the dialog says what each choice does: ${said}`);
        await dialog.getByLabel(/Remove them from Gamma/).check();
        const answered = page.waitForResponse((r) => r.url().endsWith(`/api/folders/${folderId}/detach`) && r.request().method() === "POST");
        await dialog.getByRole("button", { name: "Stop syncing", exact: true }).click();
        const answer = await (await answered).json();
        assertEq(JSON.stringify({ kept: answer.kept, trashed: answer.trashed }), JSON.stringify({ kept: 2, trashed: 3 }),
          "the PDF and the note kept, the other three files sent");
        await dialog.waitFor({ state: "detached" });
        await page.getByText("Stopped syncing “Paper”: 3 files went to Recently deleted.").first().waitFor({ timeout: 10000 });
        assertNoProblems(page);
      } finally { await ctx.close(); }

      const folder = await paperFolder();
      assert(folder, "the folder stays, holding the papers");
      assertEq(folder.properties?.vault ?? null, null, "its mark is gone");
      assert(!folder.children.some((f) => f.id === ids.figures), "the directory left empty is gone");
      const trash = (await alice.api("/api/trash")).pages.map((p) => p.id);
      for (const [name, id] of [["main.tex", ids.tex], [".env", ids.env], ["plot.png", ids.png]]) {
        assert(trash.includes(id), `${name}, in no library, is in Recently deleted`);
      }
      // a library folder again: the library's listing names what is filed in it
      const filed = (await alice.api("/api/blocks/root/children")).children
        .filter((p) => (p.properties?.folders || []).includes(folderId)).map((p) => p.id).sort();
      assertEq(JSON.stringify(filed), JSON.stringify([ids.notes, ids.pdf].sort()), "the note and the PDF stay in the folder");
      for (const id of [ids.notes, ids.pdf]) {
        const props = (await alice.api(`/api/blocks/${id}`)).properties;
        assert(!props.work_folder && !props.file_name, `the page is no file any more: ${JSON.stringify(props)}`);
      }
      // bob's refiling refused before is his now, and a rename too
      const refiled = await bobAsks(`/api/blocks/${ids.pdf}`, "PUT", { properties: { folders: [shelf] } });
      assertEq(refiled.status, 200, `refiling what stays: ${await refiled.text()}`);
      const renamed = await bobAsks(`/api/blocks/${ids.notes}`, "PUT", { content: "Next steps" });
      assertEq(renamed.status, 200, `renaming it: ${await renamed.text()}`);
      assertEq((await alice.api(`/api/blocks/${ids.notes}`)).content, "Next steps", "the rename is kept");
    });
  } finally {
    if (computerUp) await computer.stop();
    await nas.stop();
    fs.rmSync(disk, { recursive: true, force: true });
  }
}
