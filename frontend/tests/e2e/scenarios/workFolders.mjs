import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Account, Server, makePdf, wanted } from "../harness.mjs";
import { selectPdfText, waitForPdf } from "./pdf.mjs";
import { dragSelectCodeText } from "./textAnchors.mjs";

// Work folders (docs/dev/work_folders.md): a directory of this computer that
// pushes everything is a work folder whose files are chosen in the tracking
// dialog (Choose files…) and written as its .gammaignore. The same backend as
// the vaults group (GAMMA_FOLDER_LINKS, no shell secret, so the API names
// paths as the shell would) and a browser that says it is the desktop app.
// One paper directory: the dialog's preset, the folder view's tree, the
// library gate (a file is no paper until it is added), a highlight in its
// annotation files on disk (.gamma/annotations/open.md), Add to library,
// Remove and Save a copy, the one-place rule, a change of selection, notes
// that follow Gamma, Cancel of a fresh work folder, a file opened from the
// computer ticked in the dialog (?tick=) and landed on after Save, a file
// in the tabs, recents and pins the listing does not carry, and Stop syncing
// from the root's menu in the Files window, keeping the files as pages.
const DESKTOP_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Gamma/1.0.0 "
  + "Chrome/138.0.0.0 Electron/38.0.0 Safari/537.36";
const HEADER = "# What Gamma tracks in this folder";

export async function workFolderScenarios(env) {
  const { browser, step, openPage, assert, assertEq, assertNoProblems, until } = env;
  if (!wanted("work-folders")) return;
  const server = new Server({ env: { GAMMA_FOLDER_LINKS: "1", GAMMA_SHELL_SECRET: "" } });
  const disk = fs.mkdtempSync(path.join(os.tmpdir(), "gamma-e2e-work-"));
  try {
    await server.start();
    await server.manage("create-user", "work-user", "work-pw");
    const user = await new Account(server, "work-user", "work-pw").login();
    const home = `${server.base}/?ws=${user.ws}`;
    const at = (id) => `${server.base}/?page=${id}&ws=${user.ws}`;
    const desktop = () => user.context(browser, { userAgent: DESKTOP_UA });
    // written as an editor that finished a while ago, so a round takes it at once
    const write = (file, bytes) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, bytes);
      const before = new Date(Date.now() - 10_000);
      fs.utimesSync(file, before, before);
    };
    const listing = async () => (await user.api("/api/blocks/root/children")).children;
    // every folder of the listing's tree, at any depth
    const allFolders = async () => (await user.api("/api/blocks/root/children")).folders.children
      .flatMap(function all(f) { return [f, ...(f.children || []).flatMap(all)]; });
    const filesOf = async (folder) => (await user.api(`/api/folders/${folder}/pages?limit=500`)).pages;
    const fileNamed = async (folder, name) => (await filesOf(folder)).find((p) => p.properties?.file_name === name);
    const sync = (link) => user.api(`/api/folder-links/${link.id}/sync?wait=1`, { method: "POST" });
    const make = (dir) => user.api("/api/folder-links", {
      method: "POST", body: { path: dir, new_folder: true, pull: true, push: "everything", choose: true } });
    const papers = async () => (await user.api("/api/metadata/status")).papers.map((p) => p.id);
    const menuItems = async (page, target) => {
      await target.click({ button: "right" });
      const menu = page.locator(".ctxMenu");
      await menu.locator(".ctxMenuItem").first().waitFor();
      const items = (await menu.locator(".ctxMenuItem").allInnerTexts()).map((s) => s.trim());
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "detached" });
      return items;
    };
    const pick = async (page, target, item) => {
      await target.click({ button: "right" });
      await page.locator(".ctxMenu .ctxMenuItem", { hasText: item }).click();
    };
    // the folder view's rows (explorer/FolderTree.jsx), a file's or a directory's; a library folder's row in the listing
    const viewRow = (page, kind, name) => page.locator(`.folderTree .fileTreeRow[data-kind="${kind}"]`,
      { has: page.locator(`.fileTreeName:text-is("${name}")`) });
    const fileRow = (page, name) => viewRow(page, "file", name);
    const dirRow = (page, name) => viewRow(page, "folder", name);
    const folderRow = (page, name) => page.locator(".fileList .folderRow", { has: page.locator(`.folderName:text-is("${name}")`) });
    // the kind a row's icon draws (shared/ui/fileIcons.js): its sheet's or its folder's data-kind
    const iconOf = (row) => row.locator("svg[data-kind]").first().getAttribute("data-kind", { timeout: 10000 });
    const treeFile = (dialog, rel) => dialog.locator(`.importTreeFile[title="${rel}"]`);
    const treeBox = (dialog, rel) => treeFile(dialog, rel).locator("input[type=checkbox]");
    const mode = (dialog, name) => dialog.getByRole("group", { name: "Track external file changes" })
      .getByRole("button", { name, exact: true });

    // the paper directory
    const paperDir = path.join(disk, "Paper");
    write(path.join(paperDir, "main.tex"), "\\documentclass{article}\n\\begin{document}Hi\\end{document}\n");
    write(path.join(paperDir, "refs.bib"), "@article{a, title={A}}\n");
    write(path.join(paperDir, ".gitignore"), "build/\n*.pdf\n");
    write(path.join(paperDir, "main.pdf"), Buffer.from(makePdf([["The compiled paper"]])));
    write(path.join(paperDir, "figures", "fig1.pdf"), Buffer.from(makePdf([["The first figure"]])));
    write(path.join(paperDir, "figures", "fig2.pdf"), Buffer.from(makePdf([["The second figure"]])));
    write(path.join(paperDir, "figures", "plot.py"), "print('plot')\n");
    write(path.join(paperDir, "notes.md"), "# notes\n\nWhat to write next.\n");
    write(path.join(paperDir, "build", "main.aux"), "\\relax\n");
    const ignoreFile = path.join(paperDir, ".gammaignore");

    let link = null;
    await step("work-folders: a work folder made to choose its files runs no round until they are chosen", async () => {
      link = await make(paperDir);
      assert(link.folder_id, "its folder was made");
      assertEq((await filesOf(link.folder_id)).length, 0, "no page yet");
      assert(fs.existsSync(path.join(paperDir, ".gamma", "vault.json")), "its marker is written");
      assert(!fs.existsSync(ignoreFile), "no .gammaignore before the Save");
      const ran = await user.api(`/api/folder-links/${link.id}/sync`, { method: "POST", raw: true });
      assertEq(ran.status, 409, "a sync is refused while it chooses");
    });

    let ids = {};
    await step("work-folders: the dialog ticks the PDFs and notes outside git-ignored directories, and the Save writes .gammaignore", async () => {
      const ctx = await desktop();
      const page = await openPage(ctx, `${home}&folder=${link.folder_id}&track=${link.id}`);
      try {
        const dialog = page.getByRole("dialog", { name: "Choose files" });
        await treeFile(dialog, "notes.md").waitFor({ timeout: 15000 });
        assert(!new URL(page.url()).searchParams.has("track"), "the hand-over leaves the address");
        for (const rel of ["notes.md", "main.pdf", "figures/fig1.pdf", "figures/fig2.pdf"]) {
          assert(await treeBox(dialog, rel).isChecked(), `${rel} is ticked`);
        }
        for (const rel of ["main.pdf", "figures/fig1.pdf", "figures/fig2.pdf"]) {
          assert((await treeFile(dialog, rel).innerText()).includes("git ignores it"), `${rel} says git ignores it`);
        }
        assert(!(await treeBox(dialog, "main.tex").isChecked()), "a LaTeX source is not in the preset");
        assertEq(await mode(dialog, "While Reviewing").getAttribute("aria-pressed"), "true", "new folder default");
        await mode(dialog, "Off").click();
        // build/, which git ignores, is a closed row read when it opens
        const build = dialog.locator("details", { has: page.locator("summary span:text-is('build')") });
        assertEq(await build.evaluate((d) => d.open), false, "build/ starts closed");
        assertEq(await treeFile(dialog, "build/main.aux").count(), 0, "and unread");
        await build.locator("summary").click();
        await treeFile(dialog, "build/main.aux").waitFor({ timeout: 10000 });
        assert(!(await treeBox(dialog, "build/main.aux").isChecked()), "its file stays unticked");
        // the PDFs filter unticks every PDF, then ticks them again
        const pdfs = dialog.getByRole("button", { name: "PDFs", exact: true });
        assertEq(await pdfs.getAttribute("aria-pressed"), "true", "every PDF is ticked");
        await pdfs.click();
        await until(async () => !(await treeBox(dialog, "main.pdf").isChecked()), { what: "the PDFs unticked" });
        await pdfs.click();
        await until(() => treeBox(dialog, "figures/fig1.pdf").isChecked(), { what: "the PDFs ticked again" });
        await treeBox(dialog, "figures/fig2.pdf").uncheck();
        const summary = dialog.locator(".trackSummary");
        await until(async () => /^3 files,/.test((await summary.innerText()).trim()), { timeout: 10000, what: "the summary counts 3 files" });
        await dialog.getByRole("button", { name: "Save", exact: true }).click();
        await dialog.waitFor({ state: "detached", timeout: 15000 });

        const text = fs.readFileSync(ignoreFile, "utf8");
        assert(text.startsWith(HEADER), "the file starts with Gamma's header");
        const tree = (await user.api(`/api/folder-links/${link.id}/tree?base=file`)).entries;
        const chosen = tree.filter((e) => !e.directory && e.selected).map((e) => e.path).sort();
        assertEq(JSON.stringify(chosen), JSON.stringify(["figures/fig1.pdf", "main.pdf", "notes.md"]), "the file reads back to the choice");
        await until(async () => (await filesOf(link.folder_id)).length === 2, { timeout: 30000, what: "the round made the top's files" });
        const figures = (await allFolders()).find((f) => f.content === "figures");
        assert(figures, "the directory's folder");
        ids = {
          main: (await fileNamed(link.folder_id, "main.pdf")).id,
          notes: (await fileNamed(link.folder_id, "notes.md")).id,
          fig1: (await until(() => fileNamed(figures.id, "fig1.pdf"), { timeout: 20000, what: "the figure's page" })).id,
          figures: figures.id,
        };

        // the folder view's tree: its directory first with what it holds, then the files
        await page.locator(".folderTree").waitFor({ timeout: 15000 });
        await dirRow(page, "figures").waitFor({ timeout: 15000 });
        // the row's count follows the page's own read of the folder, after the API's
        await until(async () => (await dirRow(page, "figures").locator(".fileRowFormat").innerText()).trim() === "1 file",
          { timeout: 15000, what: "figures holds one file" });
        await fileRow(page, "main.pdf").waitFor();
        await fileRow(page, "notes.md").waitFor();
        const names = (await page.locator(".folderTree .fileTreeName").allInnerTexts()).map((s) => s.trim());
        assertEq(names.join("|"), "figures|main.pdf|notes.md", "the directory, then the files by name");
        // a directory opens in place, one level in, with its kind's icon; a file's is its own
        assertEq(await iconOf(dirRow(page, "figures")), "image", "figures/ wears the images folder");
        assertEq(await iconOf(fileRow(page, "main.pdf")), "pdf", "main.pdf the PDF sheet");
        await dirRow(page, "figures").click();
        await fileRow(page, "fig1.pdf").waitFor({ timeout: 15000 });
        assertEq(await dirRow(page, "figures").getAttribute("aria-expanded"), "true", "figures open");
        assertEq(await fileRow(page, "fig1.pdf").getAttribute("aria-level"), "2", "fig1.pdf one level in");
        assertEq(await iconOf(dirRow(page, "figures")), "image", "an open folder keeps its icon");
        await dirRow(page, "figures").focus();
        await page.keyboard.press("ArrowLeft");
        await until(async () => (await fileRow(page, "fig1.pdf").count()) === 0, { what: "ArrowLeft closes it" });
        assertEq((await fileRow(page, "main.pdf").locator(".fileRowFormat").innerText()).trim(), "PDF", "its format");
        assert(/\d/.test(await fileRow(page, "main.pdf").locator(".fileRowSize").innerText()), "its size");
        assertEq((await fileRow(page, "notes.md").locator(".fileRowSize").innerText()).trim(), "—", "a note has no size");
        assertEq((await fileRow(page, "main.pdf").locator(".fileRowComments").innerText()).trim(), "", "no comment");
        assertEq(await page.locator(".homeViewToggle").count(), 0, "neither the view nor the kind toggle");
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });

    await step("work-folders: tracking edits from other apps, with a file choice and on its own", async () => {
      const ctx = await desktop();
      const page = await openPage(ctx, home);
      try {
        const dialog = page.getByRole("dialog", { name: "Choose files" });
        const choose = async () => {
          await pick(page, folderRow(page, "Paper"), "Choose files…");
          await treeFile(dialog, "main.tex").waitFor({ timeout: 15000 });
        };
        const save = async () => {
          await dialog.getByRole("button", { name: "Save", exact: true }).click();
          await dialog.waitFor({ state: "detached", timeout: 15000 });
        };
        await choose();
        assertEq(await mode(dialog, "Off").getAttribute("aria-pressed"), "true", "creation saved the chosen mode");
        await treeBox(dialog, "main.tex").check();
        await treeBox(dialog, "refs.bib").check();
        await mode(dialog, "While Reviewing").click();
        await save();
        const tex = await until(() => fileNamed(link.folder_id, "main.tex"), { timeout: 30000, what: "main.tex tracked" });
        await until(() => fileNamed(link.folder_id, "refs.bib"), { timeout: 30000, what: "refs.bib tracked" });
        const mtime = fs.statSync(ignoreFile).mtimeMs;
        await choose();
        assertEq(await mode(dialog, "While Reviewing").getAttribute("aria-pressed"), "true", "mode saved with selection");
        await mode(dialog, "Always").click();
        await save();
        assertEq(fs.statSync(ignoreFile).mtimeMs, mtime, "changing just the mode left .gammaignore alone");

        // While in Editing, a change on disk now shows as a suggestion. Its
        // long line is wider than the pane (Wrap off).
        const wide = `\\hypersetup{pdftitle={${"A title wider than the pane ".repeat(24)}}}`;
        write(path.join(paperDir, "main.tex"), `\\documentclass{article}\n${wide}\n\\begin{document}Hello\\end{document}\n`);
        write(path.join(paperDir, "refs.bib"), "@article{a, title={B}}\n");
        await sync(link);
        await page.goto(at(tex.id));
        const hunk = page.locator(".docTextView .docDiffHunk");
        const accept = hunk.getByRole("button", { name: "Accept", exact: true });
        await accept.waitFor({ timeout: 20000 });
        await hunk.getByText("External edit", { exact: true }).waitFor();
        // LaTeX is prose and wraps by default (documents/editorProfiles.js): Wrap off for the wide line
        const wrap = page.locator(".docTextBar").getByRole("button", { name: "Wrap lines" });
        assertEq(await wrap.getAttribute("aria-pressed"), "true", "a .tex file opens wrapped");
        await wrap.click();
        // Playwright's click scrolls a button into view, so check first that
        // no sideways scroll is needed to reach it.
        assert(await accept.evaluate((el) => {
          const scroller = el.closest(".cm-scroller"), b = el.getBoundingClientRect(), s = scroller.getBoundingClientRect();
          return scroller.scrollWidth > scroller.clientWidth && b.left >= s.left && b.right <= s.left + scroller.clientWidth;
        }), "the hunk's buttons stand in view beside a line wider than the pane");
        assert((await accept.getAttribute("title")).includes("External edit"), "no author claimed for a disk save");
        const line = page.locator(".docTextView .cm-line", { has: page.locator(".diffDel") });
        const live = await line.evaluate((l) => [...l.childNodes].filter((n) => !n.classList?.contains("diffDel")).map((n) => n.textContent).join(""));
        assertEq(live, "\\begin{document}Hello\\end{document}", "drawn in the line: its own text the version shown, what went struck in it");
        await accept.click();
        await hunk.waitFor({ state: "detached", timeout: 10000 });
        assert(fs.readFileSync(path.join(paperDir, "main.tex"), "utf8").includes("Hello"), "the accepted edit stays");
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });

    await step("work-folders: typing in the code view saves the file, as suggestions while Reviewing and plainly while Editing", async () => {
      const texPath = path.join(paperDir, "main.tex");
      const tex = await fileNamed(link.folder_id, "main.tex");
      const reviewing = (value) => user.api("/api/prefs/file-review", { method: "PUT", body: { value } });
      const openRows = async () => (await user.api(`/api/ai/changes?page_id=${tex.id}`)).changes.filter((c) => (c.state || "open") === "open");
      await reviewing(true);
      const ctx = await desktop();
      const page = await openPage(ctx, at(tex.id));
      try {
        const view = page.locator(".docTextView");
        const content = view.locator(".cm-content[contenteditable=true]");
        const bar = view.locator(".docTextBar");
        const hunk = view.locator(".docDiffHunk");
        const typeAtEnd = async (text) => {
          await content.click();
          await page.keyboard.press("Control+End");
          await page.keyboard.type(text);
        };
        await content.waitFor({ timeout: 20000 });
        // Reviewing: the typing is saved, and the save is the person's suggestion
        await typeAtEnd("% typed in Gamma\n");
        await until(() => fs.readFileSync(texPath, "utf8").includes("% typed in Gamma"), { timeout: 15000, what: "the typing saved to disk" });
        await bar.getByText("Saved", { exact: true }).waitFor({ timeout: 10000 });
        await hunk.getByText("Edited by you", { exact: true }).waitFor({ timeout: 20000 });
        assertEq((await bar.locator(".docReviewCount").innerText()).trim(), "1 suggestion", "the strip counts it");
        await hunk.getByRole("button", { name: "Reject", exact: true }).click();
        await until(() => !fs.readFileSync(texPath, "utf8").includes("% typed in Gamma"), { timeout: 15000, what: "Reject took it off the disk" });
        await until(async () => !(await content.innerText()).includes("% typed in Gamma"), { timeout: 15000, what: "and out of the editor" });
        await hunk.waitFor({ state: "detached", timeout: 10000 });
        // the typing's head comes as it is typed; its Accept saves the typing
        // and keeps the suggestion the save made of it
        await typeAtEnd("% kept at once\n");
        const pending = view.locator(".docDiffHunk.pending");
        await pending.getByText("Edited by you", { exact: true }).waitFor({ timeout: 5000 });
        assertEq((await bar.locator(".docReviewCount").innerText()).trim(), "1 suggestion", "the strip counts it before its save");
        await pending.getByRole("button", { name: "Accept", exact: true }).click();
        await until(() => fs.readFileSync(texPath, "utf8").includes("% kept at once"), { timeout: 15000, what: "Accept saved the typing" });
        await hunk.waitFor({ state: "detached", timeout: 15000 });
        await until(async () => (await openRows()).length === 0, { what: "and kept the suggestion it made" });
        // three edits apart: the strip's Next goes round from the file's end
        // to the first, its Reject takes that one back and lands on the next
        // (the typing's heads numbered again as one goes), and Accept all
        // saves and keeps the rest
        const strip = bar.locator(".docReviewStrip");
        const stripCount = async () => (await strip.locator(".docReviewCount").innerText()).trim();
        // the saves held meanwhile, so what the strip lands on is the typing's drawing alone
        let letGo = () => {};
        const holding = new Promise((r) => { letGo = r; });
        const textPut = (url) => url.pathname === `/api/pages/${tex.id}/text`;
        await page.route(textPut, async (route) => {
          if (route.request().method() === "PUT") await holding;
          await route.continue();
        });
        await typeAtEnd("% third edit\n");
        await page.keyboard.press("Control+Home");
        await page.keyboard.type("% first edit\n");
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("Home");
        await page.keyboard.type("% second edit\n");
        await page.keyboard.press("Control+End");
        let seen = "";
        await until(async () => (seen = await stripCount()) === "3 suggestions", { timeout: 5000, what: "the three edits counted" })
          .catch(async (e) => { throw new Error(`${e.message}: the strip says "${seen}", the text ${JSON.stringify(await content.innerText())}`); });
        await strip.getByRole("button", { name: "Next suggestion", exact: true }).click();
        await until(async () => (await stripCount()) === "1 of 3", { timeout: 5000, what: "Next round to the first edit" });
        await strip.locator(".reviewBtns").getByRole("button", { name: "Reject", exact: true }).click();
        await until(async () => !(await content.innerText()).includes("% first edit"), { timeout: 15000, what: "the strip's Reject took the first edit back" });
        await until(async () => (await stripCount()) === "1 of 2", { timeout: 5000, what: "the strip on the second edit, not past it" });
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        assertEq(await stripCount(), "1 of 2", "still on the second edit once the typing is drawn again");
        letGo();
        await page.unroute(textPut);
        await strip.getByRole("button", { name: "Accept all", exact: true }).click();
        await until(() => { const disk = fs.readFileSync(texPath, "utf8"); return disk.includes("% second edit") && disk.includes("% third edit"); },
          { timeout: 15000, what: "Accept all saved the rest" });
        await hunk.first().waitFor({ state: "detached", timeout: 15000 }); // the typing's two heads may still stand until their rows come
        await until(async () => (await openRows()).length === 0, { what: "and kept both" });
        assert(!fs.readFileSync(texPath, "utf8").includes("% first edit"), "the edit taken back never reached the disk as kept");

        // another program's save while the editor is idle comes in without a reload
        write(texPath, `% from another app\n${fs.readFileSync(texPath, "utf8")}`);
        await sync(link);
        await until(async () => (await content.innerText()).includes("% from another app"), { timeout: 20000, what: "the external save in the editor" });
        await bar.getByRole("button", { name: "Accept all", exact: true }).click();
        await hunk.waitFor({ state: "detached", timeout: 15000 });

        // Editing: a save writes the file and draws nothing
        await reviewing(false);
        await typeAtEnd("% edited plainly\n");
        await until(() => fs.readFileSync(texPath, "utf8").includes("% edited plainly"), { timeout: 15000, what: "the Editing save on disk" });
        await bar.getByText("Saved", { exact: true }).waitFor({ timeout: 10000 });
        await page.waitForTimeout(1500);
        assertEq(await hunk.count(), 0, "no hunk drawn");
        assertEq((await openRows()).length, 0, "nothing journaled");
        assert(fs.readFileSync(texPath, "utf8").includes("Hello"), "the rest of the file as it was");
        assertNoProblems(page);
      } finally {
        await ctx.close();
        await reviewing(false);
      }
    });

    await step("work-folders: the notes and the file each take their own mode: the notes set to Reading leave the file editable, and the file set to Reading keeps its text, selection and undo, read-only, the notes still editable", async () => {
      const texPath = path.join(paperDir, "main.tex");
      const tex = await fileNamed(link.folder_id, "main.tex");
      const ctx = await desktop();
      const page = await openPage(ctx, at(tex.id));
      const fileMode = page.locator('.reviewModeBtn[data-guide="file.reviewMode"]');
      const notesMode = page.locator('.reviewModeBtn[data-guide="page.reviewMode"]');
      const choose = async (button, name) => {
        await button.click();
        await page.locator(".reviewModeMenu").getByRole("menuitemradio", { name: new RegExp(`^${name}`) }).click();
      };
      try {
        const view = page.locator(".docTextView");
        const editable = view.locator(".cm-content[contenteditable=true]");
        await editable.waitFor({ timeout: 20000 });
        // a text file's Notes window may start folded beside its code view
        const folded = page.locator(".dockWindow.collapsed", { hasText: "Notes" });
        if (await folded.count()) await folded.click();
        await notesMode.waitFor({ timeout: 10000 });
        // the notes set to Reading from the page header: the code view still edits and saves the file
        await choose(notesMode, "Reading");
        await until(async () => (await user.api("/api/reading")).pages.includes(tex.id), { timeout: 10000, what: "the notes set to Reading" });
        assertEq(await fileMode.getAttribute("aria-label"), "Editing mode of this file: Editing", "the file keeps its mode");
        await editable.click();
        await page.keyboard.press("Control+End");
        await page.keyboard.type("% typed while the notes are read"); // no Enter: one Undo step
        await page.keyboard.press("ControlOrMeta+s");
        await until(() => fs.readFileSync(texPath, "utf8").includes("% typed while the notes are read"), { timeout: 15000,
          what: "the file saved with the notes set to Reading" });
        await choose(notesMode, "Editing");
        await until(async () => !(await user.api("/api/reading")).pages.includes(tex.id), { timeout: 10000, what: "the notes' Reading lifted" });
        // the file set to Reading from the code view's bar: read-only, the same view (its undo still there), the notes untouched
        await view.evaluate((el) => { el.querySelector(".cm-editor").dataset.kept = "1"; });
        await choose(fileMode, "Reading");
        await view.locator(".cm-content[contenteditable=false]").waitFor({ timeout: 10000 });
        assertEq(await view.locator('.cm-editor[data-kept="1"]').count(), 1, "the editor kept, not rebuilt");
        assertEq((await user.api("/api/reading")).pages.includes(tex.id), false, "the notes are not set to Reading");
        assertEq(await notesMode.getAttribute("aria-label"), "Editing mode of the notes: Editing", "the notes keep their mode");
        // another app's save still reaches the read-only view, and so does putting it back
        const before = fs.readFileSync(texPath, "utf8");
        const shown = () => view.locator(".cm-content").innerText();
        write(texPath, `% saved by another app while read\n${before}`);
        await sync(link);
        await until(async () => (await shown()).includes("% saved by another app while read"), { timeout: 20000,
          what: "the disk's new version in the view of a file set to Reading" });
        write(texPath, before);
        await sync(link);
        await until(async () => !(await shown()).includes("% saved by another app while read"), { timeout: 20000,
          what: "and the version put back" });
        assertEq(await view.locator('.cm-editor[data-kept="1"]').count(), 1, "still the same editor");
        await choose(fileMode, "Editing");
        await editable.waitFor({ timeout: 10000 });
        await editable.click();
        await page.keyboard.press("ControlOrMeta+z");
        await until(() => !fs.readFileSync(texPath, "utf8").includes("% typed while the notes are read"), { timeout: 15000,
          what: "Undo after the round trip through Reading takes the typing back" });
        assertNoProblems(page);
      } finally {
        await ctx.close();
        await user.api(`/api/pages/${tex.id}/reading`, { method: "PUT", body: { on: false, surface: "file" } });
        await user.api(`/api/pages/${tex.id}/reading`, { method: "PUT", body: { on: false } });
      }
    });

    await step("work-folders: a save refused because another device set the file to Reading keeps the typing, read-only, and saves it once Reading lifts", async () => {
      const texPath = path.join(paperDir, "main.tex");
      const tex = await fileNamed(link.folder_id, "main.tex");
      const setReading = (on) => user.api(`/api/pages/${tex.id}/reading`, { method: "PUT", body: { on, surface: "file" } });
      const ctx = await desktop();
      const page = await openPage(ctx, at(tex.id));
      try {
        const view = page.locator(".docTextView");
        const editable = view.locator(".cm-content[contenteditable=true]");
        await editable.waitFor({ timeout: 20000 });
        // the first save waits until the other device's Reading has landed, so the server refuses it
        let hold = true, release = () => {};
        const held = new Promise((resolve) => { release = resolve; });
        await page.route(`**/api/pages/${tex.id}/text`, async (route) => {
          if (route.request().method() === "PUT" && hold) { hold = false; await held; }
          await route.continue();
        });
        await view.evaluate((el) => { el.querySelector(".cm-editor").dataset.kept = "1"; });
        await editable.click();
        await page.keyboard.press("Control+End");
        await page.keyboard.type("% typed before Reading"); // no Enter: one Undo step
        await until(() => !hold, { timeout: 15000, what: "the save sent" });
        await setReading(true);
        release();
        await view.getByText("This file is set to Reading, so it is read-only here.").waitFor({ timeout: 15000 });
        await view.locator(".cm-content[contenteditable=false]").waitFor({ timeout: 10000 });
        assert((await view.locator(".cm-content").innerText()).includes("% typed before Reading"), "the typing kept on screen");
        assert(!fs.readFileSync(texPath, "utf8").includes("% typed before Reading"), "and not written");
        await setReading(false);
        await until(() => fs.readFileSync(texPath, "utf8").includes("% typed before Reading"), { timeout: 15000,
          what: "the typing saved once Reading lifted elsewhere" });
        await editable.waitFor({ timeout: 10000 });
        assertEq(await view.locator('.cm-editor[data-kept="1"]').count(), 1, "the same editor throughout, its undo kept");
        await editable.click();
        await page.keyboard.press("ControlOrMeta+z");
        await until(() => !fs.readFileSync(texPath, "utf8").includes("% typed before Reading"), { timeout: 15000,
          what: "Undo takes it back" });
        assertNoProblems(page, [/PUT \/api\/pages\/[^/]+\/text -> 423/]);
      } finally {
        await ctx.close();
        await setReading(false);
      }
    });

    // The review in the code view (docs/dev/ai.md "Reviewing changes"): the
    // typing drawn as it is typed, the two layouts, Accept and Reject as
    // steps of the undo, and the strip's Previous and Next. Each step leaves
    // main.tex as it found it with nothing open (the folder tracks every
    // save, so its put-back is a suggestion, kept through the API).
    const texPath = path.join(paperDir, "main.tex");
    const texPage = () => fileNamed(link.folder_id, "main.tex");
    const reviewing = (value) => user.api("/api/prefs/file-review", { method: "PUT", body: { value } });
    const openOn = async (id) => (await user.api(`/api/ai/changes?page_id=${id}`)).changes.filter((c) => (c.state || "open") === "open");
    const keepOpen = async (id) => {
      const ids = (await openOn(id)).map((c) => c.id);
      if (ids.length) await user.api("/api/ai/changes/keep", { method: "POST", body: { ids } });
    };
    // main.tex with twelve more lines, then (Reviewing) the lines `changed`
    // of those edited on disk: one suggestion per line.
    const numbered = (original, changed = []) => original + Array.from({ length: 12 }, (_, k) =>
      `% line ${k + 1}${changed.includes(k + 1) ? " changed" : ""}\n`).join("");
    const seed = async (id, original, changed) => {
      write(texPath, numbered(original));
      await sync(link);
      await keepOpen(id);
      await reviewing(true);
      write(texPath, numbered(original, changed));
      await sync(link);
      await until(async () => (await openOn(id)).length > 0, { what: "the edits on disk are suggestions" });
    };
    const putBack = async (id, original) => {
      await reviewing(false);
      write(texPath, original);
      await sync(link);
      await keepOpen(id);
    };
    const nextFrames = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    // the code view and its parts
    const codeView = (page) => {
      const view = page.locator(".docTextView");
      const strip = view.locator(".docReviewStrip");
      return {
        view, strip,
        content: view.locator(".cm-content[contenteditable=true]"),
        bar: view.locator(".docTextBar"),
        hunk: view.locator(".docDiffHunk"),
        count: strip.locator(".docReviewCount"),
        ins: (text) => view.locator(".cm-line .diffIns", { hasText: text }),
        stripBtn: (name) => strip.getByRole("button", { name, exact: true }),
      };
    };

    await step("work-folders: in Reviewing the typing is drawn as a suggestion while it is typed, with its head and buttons, before its save reaches the server; its Reject then puts the text back with no request and Ctrl+Z brings it back; the saved suggestion's head takes its place, the text still drawn; in Editing nothing is drawn while typing", async () => {
      const tex = await texPage();
      const original = fs.readFileSync(texPath, "utf8");
      await reviewing(true);
      const ctx = await desktop();
      const page = await openPage(ctx, at(tex.id));
      // the code view's saves (documents/textSessions.js), held until released
      const held = [];
      let release = () => {};
      const gate = new Promise((r) => { release = r; });
      const saves = (url) => url.pathname === `/api/pages/${tex.id}/text`;
      await page.route(saves, async (route) => {
        if (route.request().method() !== "PUT") return route.continue();
        held.push(route.request());
        await gate;
        await route.continue();
      });
      try {
        const { view, content, bar, hunk, ins, count } = codeView(page);
        const pending = view.locator(".docDiffHunk.pending");
        await content.waitFor({ timeout: 20000 });
        await content.click();
        await page.keyboard.press("Control+End");
        await page.keyboard.type("% drawn live\n");
        // drawn at once, with its head ("Edited by you", Accept, Reject), counted by the strip
        await ins("% drawn live").waitFor({ timeout: 5000 });
        await pending.getByText("Edited by you", { exact: true }).waitFor({ timeout: 5000 });
        assertEq(held.length, 0, "drawn before the save was even sent");
        assertEq((await count.innerText()).trim(), "1 suggestion", "counted before its save");
        // its Reject, before the save is sent, puts the text back: no request, and Ctrl+Z brings the typing back
        await pending.getByRole("button", { name: "Reject", exact: true }).click();
        await until(async () => !(await content.innerText()).includes("% drawn live"), { timeout: 5000, what: "Reject put the text back" });
        await pending.waitFor({ state: "detached", timeout: 5000 });
        await until(async () => (await page.evaluate(() => document.activeElement?.classList.contains("cm-content"))), { timeout: 5000, what: "the keys back in the text" });
        await page.keyboard.press("Control+z");
        await pending.getByText("Edited by you", { exact: true }).waitFor({ timeout: 5000 });
        assertEq(await ins("% drawn live").count(), 1, "Ctrl+Z brought the typing back, drawn again");
        assertEq(held.length, 0, "and still no request");
        // the save is sent and held: the drawing and its head stay, the disk and the rows as they were
        await until(() => held.length > 0, { timeout: 10000, what: "the save's PUT sent" });
        await nextFrames(page);
        assertEq(await ins("% drawn live").count(), 1, "still drawn while the save is on its way");
        assertEq(await pending.count(), 1, "its head too");
        assert(!fs.readFileSync(texPath, "utf8").includes("% drawn live"), "the disk has not got it");
        assertEq((await openOn(tex.id)).length, 0, "nor the server a suggestion");
        release();
        // the saved suggestion's head takes the place of the typing's
        await view.locator(".docDiffHunk:not(.pending) .reviewBtns").waitFor({ timeout: 20000 });
        await until(async () => (await pending.count()) === 0, { timeout: 5000, what: "the typing's head gone with its save" });
        await until(async () => (await openOn(tex.id)).length === 1, { what: "the server's suggestion" });
        await hunk.getByText("Edited by you", { exact: true }).waitFor();
        assertEq(await ins("% drawn live").count(), 1, "the typed text stays drawn under its head");
        assert(fs.readFileSync(texPath, "utf8").includes("% drawn live"), "the save wrote the disk");
        await page.unroute(saves);
        await hunk.getByRole("button", { name: "Reject", exact: true }).click();
        await until(() => !fs.readFileSync(texPath, "utf8").includes("% drawn live"), { timeout: 15000, what: "Reject took it off the disk" });
        await hunk.waitFor({ state: "detached", timeout: 10000 });

        // Editing: the typing is plain text, drawn as nothing before or after its save
        await reviewing(false);
        // (the file's switcher in the code view's bar reads its mode as it mounts)
        const modeRead = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/prefs/file-review", { timeout: 20000 });
        await page.reload();
        await modeRead;
        await content.waitFor({ timeout: 20000 });
        await content.click();
        await page.keyboard.press("Control+End");
        await page.keyboard.type("% typed plainly\n");
        await nextFrames(page);
        assertEq(await view.locator(".diffIns").count(), 0, "nothing drawn while typing in Editing");
        await until(() => fs.readFileSync(texPath, "utf8").includes("% typed plainly"), { timeout: 15000, what: "the Editing save on disk" });
        await bar.getByText("Saved", { exact: true }).waitFor({ timeout: 10000 });
        await nextFrames(page);
        assertEq(await view.locator(".diffIns, .docDiffHunk").count(), 0, "nor once saved");
        assertNoProblems(page);
      } finally {
        release();
        await ctx.close();
        await putBack(tex.id, original);
      }
    });

    // The code view's saves (documents/textSessions.js) held on `page`
    // until `release()`; `hold()` holds the next ones again.
    const holdSaves = async (page, id) => {
      let release = () => {};
      let gate = Promise.resolve();
      const hold = () => { gate = new Promise((r) => { release = r; }); };
      await page.route((url) => url.pathname === `/api/pages/${id}/text`, async (route) => {
        if (route.request().method() === "PUT") await gate;
        await route.continue();
      });
      hold();
      return { hold, release: () => release() };
    };

    await step("work-folders: a selection made while the typing is not saved gets its popup once the save lands, with no second selection", async () => {
      const tex = await texPage();
      const original = fs.readFileSync(texPath, "utf8");
      await reviewing(false);
      const ctx = await desktop();
      const page = await openPage(ctx, at(tex.id));
      const saves = await holdSaves(page, tex.id);
      try {
        const { content, bar } = codeView(page);
        const tip = page.locator(".plainTip");
        await content.waitFor({ timeout: 20000 });
        await content.click();
        await page.keyboard.press("Control+End");
        await page.keyboard.type("% not saved yet\n");
        await bar.getByText("Unsaved", { exact: true }).waitFor({ timeout: 5000 });
        await dragSelectCodeText(page, "documentclass");
        await page.waitForTimeout(600);
        assertEq(await tip.count(), 0, "no popup while the typing is not saved");
        saves.release();
        await bar.getByText("Saved", { exact: true }).waitFor({ timeout: 15000 });
        await tip.waitFor({ timeout: 5000 });
        assertEq(await page.evaluate(() => window.getSelection().toString().trim()), "documentclass", "the same selection, not made again");
        assertNoProblems(page);
      } finally {
        saves.release();
        await ctx.close();
        await putBack(tex.id, original);
      }
    });

    await step("work-folders: after a save that leaves no suggestion, the next save's typing stays drawn until its suggestion comes, with no blink", async () => {
      const tex = await texPage();
      const original = fs.readFileSync(texPath, "utf8");
      await reviewing(true);
      const ctx = await desktop();
      const page = await openPage(ctx, at(tex.id));
      // the page's rows (noteReview.load), held while `rowsHeld`
      let rowsHeld = false;
      const heldRows = [];
      const letRows = () => { rowsHeld = false; for (const go of heldRows.splice(0)) go(); };
      await page.route((url) => url.pathname === "/api/ai/changes" && url.searchParams.get("page_id") === tex.id, async (route) => {
        if (rowsHeld && route.request().method() === "GET") await new Promise((r) => heldRows.push(r));
        await route.continue();
      });
      try {
        const { view, content, bar, hunk, ins } = codeView(page);
        const pending = view.locator(".docDiffHunk.pending");
        const saved = view.locator(".docDiffHunk:not(.pending)");
        await content.waitFor({ timeout: 20000 });
        await content.click();
        await page.keyboard.press("Control+End");
        // a suggestion typed and saved, then typed back: that save leaves none
        await page.keyboard.type("% typed back\n");
        await saved.waitFor({ timeout: 20000 });
        for (const _ of "% typed back\n") await page.keyboard.press("Backspace");
        await until(async () => (await openOn(tex.id)).length === 0, { timeout: 15000, what: "the save typed back left no suggestion" });
        await hunk.waitFor({ state: "detached", timeout: 10000 });
        await page.waitForTimeout(2500); // the drawing's hold for that save's rows, which never come, has run out
        // the next edit is drawn as it is typed, and still drawn once its
        // save is answered while its rows are on their way
        await page.keyboard.type("% held\n");
        await pending.waitFor({ timeout: 5000 });
        await bar.getByText("Unsaved", { exact: true }).waitFor({ timeout: 5000 });
        rowsHeld = true;
        await bar.getByText("Saved", { exact: true }).waitFor({ timeout: 15000 });
        for (let k = 0; k < 6; k++) {
          await nextFrames(page);
          assertEq(await hunk.count(), 1, "a head stays drawn between the save's answer and its rows");
          assertEq(await ins("% held").count(), 1, "and the typing under it");
        }
        letRows();
        await saved.getByText("Edited by you", { exact: true }).waitFor({ timeout: 15000 });
        await until(async () => (await pending.count()) === 0, { timeout: 5000, what: "the saved head in the typing's place" });
        await saved.getByRole("button", { name: "Reject", exact: true }).click();
        await until(() => !fs.readFileSync(texPath, "utf8").includes("% held"), { timeout: 15000, what: "Reject took it off the disk" });
        assertNoProblems(page);
      } finally {
        letRows();
        await ctx.close();
        await putBack(tex.id, original);
      }
    });

    await step("work-folders: a decision pressed while the typing is not saved decides what the save made of it: the strip's Accept all keeps the typing with the suggestions listed, and the Accept of your own suggestion you typed into keeps it at the first press", async () => {
      const tex = await texPage();
      const original = fs.readFileSync(texPath, "utf8");
      const ctx = await desktop();
      try {
        await seed(tex.id, original, [3]);
        const page = await openPage(ctx, at(tex.id));
        const { view, content, bar, hunk } = codeView(page);
        // each press made while its typing's save is held, so it always meets typing not saved
        const saves = await holdSaves(page, tex.id);
        await hunk.waitFor({ timeout: 20000 });
        await content.click();
        await page.keyboard.press("Control+End");
        await page.keyboard.type("% typed before Accept all\n");
        await view.locator(".docDiffHunk.pending").waitFor({ timeout: 5000 });
        // the strip's Accept all, the file's (the header's decides the notes alone)
        const strip = bar.locator(".docReviewStrip");
        await until(async () => (await strip.locator(".docReviewCount").innerText()).trim() === "2 suggestions", { timeout: 10000,
          what: "the suggestion listed and the typing counted" });
        await strip.getByRole("button", { name: "Accept all", exact: true }).click();
        await page.waitForTimeout(300);
        saves.release();
        await until(() => fs.readFileSync(texPath, "utf8").includes("% typed before Accept all"), { timeout: 15000, what: "Accept all saved the typing" });
        await until(async () => (await openOn(tex.id)).length === 0, { timeout: 15000, what: "and kept what the save made, with the suggestion listed" });
        await hunk.waitFor({ state: "detached", timeout: 15000 });

        // your own suggestion, saved; typing inside it; its Accept before that typing is saved
        await content.click();
        await page.keyboard.press("Control+End");
        await page.keyboard.type("% mine\n");
        const own = view.locator(".docDiffHunk:not(.pending)", { hasText: "Edited by you" });
        await own.waitFor({ timeout: 20000 });
        await until(async () => (await openOn(tex.id)).length === 1, { what: "your suggestion on the server" });
        saves.hold();
        await page.keyboard.press("ArrowUp");
        await page.keyboard.press("End");
        await page.keyboard.type(" more");
        await own.getByRole("button", { name: "Accept", exact: true }).click();
        await page.waitForTimeout(300);
        saves.release();
        await until(() => fs.readFileSync(texPath, "utf8").includes("% mine more"), { timeout: 15000, what: "Accept saved the typing" });
        await until(async () => (await openOn(tex.id)).length === 0, { timeout: 15000, what: "and kept the suggestion it made, at the first press" });
        await hunk.waitFor({ state: "detached", timeout: 15000 });
        assertEq(await page.getByText("This suggestion changed with your typing", { exact: false }).count(), 0, "no 'decide it again'");
        assertNoProblems(page);
      } finally {
        await ctx.close();
        await putBack(tex.id, original);
      }
    });

    await step("work-folders: the review strip's switch draws the suggestions line by line, the old lines in rows above the new ones, and back in the text; the choice is the account's and survives a reload", async () => {
      const tex = await texPage();
      const original = fs.readFileSync(texPath, "utf8");
      const ctx = await desktop();
      try {
        await seed(tex.id, original, [3]);
        const page = await openPage(ctx, at(tex.id));
        const { view, hunk, ins, stripBtn } = codeView(page);
        const oldRow = view.locator(".docDiffRows.old .docDiffRow.del", { hasText: "% line 3" });
        const newLine = view.locator(".cm-line.docDiffAdd", { hasText: "% line 3 changed" });
        const profile = async () => (await user.api("/api/prefs/profile")).value || {};
        await hunk.first().waitFor({ timeout: 20000 });
        // in the text (the default): the words that came marked in their line, no rows, no tint
        await ins("changed").waitFor();
        assertEq(await stripBtn("In the text").getAttribute("aria-pressed"), "true", "In the text by default");
        assertEq(await view.locator(".docDiffRows.old, .cm-line.docDiffAdd").count(), 0, "no line-by-line drawing");
        // line by line: the old line in a row of its own above the new one, tinted
        await stripBtn("Line by line").click();
        await oldRow.waitFor({ timeout: 5000 });
        await newLine.waitFor();
        const [above, below] = [await oldRow.boundingBox(), await newLine.boundingBox()];
        assert(above.y + above.height <= below.y + 1, `the removed line stands above the new one (${above.y}+${above.height} vs ${below.y})`);
        assertEq(await stripBtn("Line by line").getAttribute("aria-pressed"), "true", "the switch says so");
        await until(async () => (await profile()).fileDiffLayout === "unified", { timeout: 15000, what: "the layout in the account's profile" });
        // a reload keeps it
        await page.reload();
        await oldRow.waitFor({ timeout: 20000 });
        await newLine.waitFor();
        assertEq(await stripBtn("Line by line").getAttribute("aria-pressed"), "true", "Line by line after the reload");
        // in the text again
        await stripBtn("In the text").click();
        await oldRow.waitFor({ state: "detached", timeout: 5000 });
        assertEq(await view.locator(".cm-line.docDiffAdd").count(), 0, "no line tinted");
        await ins("changed").waitFor();
        await until(async () => (await profile()).fileDiffLayout === "inline", { timeout: 15000, what: "In the text in the account's profile" });
        assertNoProblems(page);
      } finally {
        await ctx.close();
        await user.api("/api/prefs/profile", { method: "PATCH", body: { set: { fileDiffLayout: "inline" } } }).catch(() => {});
        await putBack(tex.id, original);
      }
    });

    await step("work-folders: Accept of a file's suggestion says so with Undo; Undo, and Ctrl+Z in the code view's text, reopen it, drawn again and open on the server; Ctrl+Shift+Z accepts it again", async () => {
      const tex = await texPage();
      const original = fs.readFileSync(texPath, "utf8");
      const ctx = await desktop();
      try {
        await seed(tex.id, original, [6]);
        const page = await openPage(ctx, at(tex.id));
        const { content, hunk, ins } = codeView(page);
        const notice = (text) => page.locator(".statusPill", { hasText: text });
        const accepted = notice("Suggestion accepted.");
        const isOpen = (n, what) => until(async () => (await openOn(tex.id)).length === n, { timeout: 10000, what });
        const accept = async () => {
          await hunk.getByRole("button", { name: "Accept", exact: true }).click();
          await hunk.waitFor({ state: "detached", timeout: 10000 });
          await isOpen(0, "the suggestion kept on the server");
          await accepted.getByRole("button", { name: "Undo", exact: true }).waitFor({ timeout: 5000 });
        };
        await hunk.waitFor({ timeout: 20000 });
        await ins("changed").waitFor();
        await accept();
        // the notice's Undo
        await accepted.getByRole("button", { name: "Undo", exact: true }).click();
        await hunk.waitFor({ timeout: 10000 });
        await ins("changed").waitFor();
        await isOpen(1, "the notice's Undo reopened it on the server");
        // Ctrl+Z with the focus in the text
        await accept();
        await content.focus();
        await page.keyboard.press("Control+z");
        await hunk.waitFor({ timeout: 10000 });
        await ins("changed").waitFor();
        await isOpen(1, "Ctrl+Z reopened it on the server");
        await notice("Undone: accepting the suggestion.").waitFor({ timeout: 5000 });
        // Ctrl+Shift+Z accepts it again
        await page.keyboard.press("Control+Shift+z");
        await hunk.waitFor({ state: "detached", timeout: 10000 });
        await isOpen(0, "Ctrl+Shift+Z kept it again");
        await notice("Redone: accepting the suggestion.").waitFor({ timeout: 5000 });
        assert(fs.readFileSync(texPath, "utf8").includes("% line 6 changed"), "the accepted line stays on disk throughout");
        assertNoProblems(page);
      } finally {
        await ctx.close();
        await putBack(tex.id, original);
      }
    });

    await step("work-folders: the review strip's Next and Previous visit each drawn suggestion in line order and wrap, counting \"k of N\"; Enter on Next only steps; its Accept lands on the next one", async () => {
      const tex = await texPage();
      const original = fs.readFileSync(texPath, "utf8");
      const ctx = await desktop();
      try {
        await seed(tex.id, original, [2, 6, 10]);
        const page = await openPage(ctx, at(tex.id));
        const { view, hunk, count, strip, stripBtn } = codeView(page);
        await until(async () => (await hunk.count()) === 3, { timeout: 20000, what: "three hunks drawn" });
        assertEq((await count.innerText()).trim(), "3 suggestions", "the strip counts them");
        // the hunks in line order, as the text draws them
        const keys = await hunk.evaluateAll((els) => els.map((el) => el.dataset.hunk));
        const lands = async (k, n, key, how) => {
          await until(async () => (await count.innerText()).trim() === `${k} of ${n}`, { timeout: 5000, what: `"${k} of ${n}" after ${how}` });
          await view.locator(`.docDiffHunk.docDiffFlash[data-hunk="${key}"]`).waitFor({ timeout: 1000 });
        };
        await stripBtn("Next suggestion").click();
        await lands(1, 3, keys[0], "the first Next");
        await stripBtn("Next suggestion").click();
        await lands(2, 3, keys[1], "Next");
        await stripBtn("Next suggestion").click();
        await lands(3, 3, keys[2], "Next");
        await stripBtn("Next suggestion").click();
        await lands(1, 3, keys[0], "Next past the last (wrapped)");
        await stripBtn("Previous suggestion").click();
        await lands(3, 3, keys[2], "Previous before the first (wrapped)");
        await stripBtn("Previous suggestion").click();
        await lands(2, 3, keys[1], "Previous");
        // Enter twice on Next steps twice: a landing takes no focus, so the
        // second Enter accepts nothing
        await stripBtn("Next suggestion").focus();
        await page.keyboard.press("Enter");
        await lands(3, 3, keys[2], "Enter on Next");
        await page.keyboard.press("Enter");
        await lands(1, 3, keys[0], "Enter on Next again (wrapped)");
        assertEq((await openOn(tex.id)).length, 3, "Enter on Next decided nothing");
        await stripBtn("Next suggestion").click();
        await lands(2, 3, keys[1], "Next");
        // the strip's Accept keeps the second and lands on the third
        await strip.locator(".reviewBtns").getByRole("button", { name: "Accept", exact: true }).click();
        await lands(2, 2, keys[2], "the strip's Accept");
        await view.locator(`.docDiffHunk[data-hunk="${keys[1]}"]`).waitFor({ state: "detached", timeout: 5000 });
        await until(async () => (await openOn(tex.id)).length === 2, { what: "two left open on the server" });
        await stripBtn("Accept all").click();
        await strip.waitFor({ state: "detached", timeout: 10000 });
        assertNoProblems(page);
      } finally {
        await ctx.close();
        await putBack(tex.id, original);
      }
    });

    await step("work-folders: a browser reviews the folder, accepts a file and rejects the remaining edits on disk", async () => {
      const tex = path.join(paperDir, "main.tex"), refs = path.join(paperDir, "refs.bib");
      const next = fs.readFileSync(tex, "utf8").replace("Hello", "Hello again");
      write(tex, next);
      await sync(link);
      const ctx = await user.context(browser);
      const page = await openPage(ctx, home);
      try {
        const dialog = page.getByRole("dialog", { name: "Review external changes" });
        const review = () => pick(page, folderRow(page, "Paper"), "Review external changes…");
        const file = (name) => dialog.getByRole("group", { name, exact: true });
        const confirm = (label) => page.locator('[data-popover="confirm"]').getByRole("button", { name: label, exact: true }).click();
        await review();
        await file("main.tex").getByRole("button", { name: "main.tex" }).click();
        await page.locator(".docTextView .docDiffHunk").first().waitFor({ timeout: 20000 });
        await page.getByRole("button", { name: "Home", exact: true }).click();
        await review();
        await file("main.tex").getByRole("button", { name: "Accept this file's suggestions" }).click();
        await confirm("Accept");
        await file("main.tex").waitFor({ state: "detached" });
        await file("refs.bib").waitFor();
        const reject = dialog.getByRole("button", { name: "Reject all", exact: true });
        await page.setViewportSize({ width: 360, height: 700 });
        await reject.click();
        const prompt = page.getByRole("alertdialog", { name: /Reject 1 external change/ });
        const focused = (target) => target.evaluate((el) => el === document.activeElement);
        await prompt.waitFor();
        await page.keyboard.press("Shift+Tab");
        assert(await focused(prompt.getByRole("button", { name: "Reject" })), "focus wraps within the confirmation");
        await page.keyboard.press("Tab");
        assert(await focused(prompt.getByRole("button", { name: "Cancel" })), "Tab returns to Cancel");
        await confirm("Cancel");
        assert(await focused(reject), "Cancel returns focus to the folder action");
        assert(fs.readFileSync(refs, "utf8").includes("title={B}"), "Cancel leaves the file alone");
        await reject.click();
        await confirm("Reject");
        await dialog.getByText("No external changes to review.").waitFor();
        assertEq(fs.readFileSync(tex, "utf8"), next, "Accept kept the file's edit");
        assertEq(fs.readFileSync(refs, "utf8"), "@article{a, title={A}}\n", "Reject restored the original text");
        // what was decided stays listed a while, each to take back: Redo puts
        // the rejected edit back on disk, then Undo takes it away again
        const past = (state) => dialog.getByRole("group", { name: new RegExp(`^refs\\.bib · Line 1 · ${state} · `) });
        await past("Undone").getByRole("button", { name: "Redo this change" }).click();
        await until(() => fs.readFileSync(refs, "utf8").includes("title={B}"), { timeout: 15000, what: "Redo wrote the edit back" });
        await past("Kept").getByRole("button", { name: "Undo this change" }).click();
        await until(() => fs.readFileSync(refs, "utf8").includes("title={A}"), { timeout: 15000, what: "Undo took it away again" });
        await past("Undone").waitFor({ timeout: 10000 });
        await sync(link);
        const after = await user.api(`/api/ai/changes?folder_id=${link.folder_id}`);
        assertEq(after.changes.length, 0, "syncing the rejection did not create a new suggestion");
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });

    await step("work-folders: a file not in the library is no paper: not listed, no record looked up, no Paper metadata", async () => {
      const listed = new Set((await listing()).map((p) => p.id));
      for (const id of [ids.main, ids.notes, ids.fig1]) assert(!listed.has(id), "the listing leaves the file out");
      const ctx = await desktop();
      const page = await openPage(ctx, home);
      try {
        await page.locator(".fileList").waitFor({ timeout: 15000 });
        for (const name of ["main", "main.pdf", "notes", "fig1"]) {
          assertEq(await page.locator(`.fileRow:has(.fileRowName:text-is("${name}"))`).count(), 0, `the library's root shows no ${name}`);
        }
        const fetched = [];
        page.on("request", (r) => { if (new URL(r.url()).pathname === "/api/metadata/fetch") fetched.push(r.url()); });
        await page.goto(at(ids.main));
        await page.locator(".titleText").waitFor({ timeout: 15000 });
        await page.waitForTimeout(1500);
        assertEq(fetched.length, 0, "opening it looks no record up");
        assertEq(await page.locator('[data-popover="meta"]').count(), 0, "no Paper metadata button");
        assert(!(await papers()).some((id) => [ids.main, ids.fig1].includes(id)), "the metadata status lists none");
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });

    await step("work-folders: a highlight made in a synced folder's file shows in .gamma/annotations/open.md on disk", async () => {
      const openMd = path.join(paperDir, ".gamma", "annotations", "open.md");
      const ctx = await desktop();
      const page = await openPage(ctx, at(ids.main));
      try {
        await waitForPdf(page, 1);
        await selectPdfText(page, 1, "compiled paper");
        await page.locator(".plainTip .colorBtn").first().click();
        await page.waitForSelector('[data-page="1"] [data-hl-id]', { timeout: 5000 });
        const text = await until(() => {
          const now = fs.existsSync(openMd) ? fs.readFileSync(openMd, "utf8") : "";
          return now.includes("“compiled paper”") ? now : null;
        }, { timeout: 15000, what: "the highlight in open.md" });
        assert(text.includes("## main.pdf\n") && text.includes("· highlight · passage"), "under its file, as a highlight");
        assert(text.includes("1 highlight"), "counted as a highlight");
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });

    await step("work-folders: Add to library, Remove from library and Save a copy to library… from the row menu", async () => {
      const ctx = await desktop();
      const page = await openPage(ctx, `${home}&folder=${link.folder_id}`);
      try {
        const row = fileRow(page, "main.pdf");
        await row.waitFor({ timeout: 15000 });
        await pick(page, row, "Add to library…");
        const picker = page.locator(".folderPicker");
        await picker.waitFor();
        await picker.locator(".folderPickerList .ctxMenuItem", { hasText: "All files" }).click();
        await picker.waitFor({ state: "detached" });
        await until(async () => (await listing()).some((p) => p.id === ids.main), { timeout: 15000, what: "main.pdf in the library's root" });
        await until(async () => (await papers()).includes(ids.main), { what: "the metadata status has it" });

        await pick(page, row, "Remove from library");
        await until(async () => !(await listing()).some((p) => p.id === ids.main), { timeout: 15000, what: "out of the library's root" });
        assertEq((await user.api(`/api/blocks/${ids.main}`)).content, "main", "its title is its file's stem again");

        const before = new Set((await listing()).map((p) => p.id));
        await pick(page, row, "Save a copy to library…");
        await picker.waitFor();
        await picker.locator(".folderPickerList .ctxMenuItem", { hasText: "All files" }).click();
        await picker.waitFor({ state: "detached" });
        const copy = await until(async () => (await listing()).find((p) => !before.has(p.id) && p.properties?.doc?.format === "pdf"),
          { timeout: 15000, what: "a new library page" });
        const file = await user.api(`/api/blocks/${ids.main}`);
        assert(!file.properties.library && file.properties.work_folder === link.folder_id, "the file's page is untouched");
        assert(!copy.properties.work_folder, "the copy is a library page");
        const again = await user.api(`/api/pages/${ids.main}/library-copy`, { method: "POST", body: {} });
        assertEq(again.page.id, copy.id, "a second copy answers the same page");
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });

    await step("work-folders: a file and the folders in a work folder stay where the disk has them", async () => {
      const shelf = await user.folder("Shelf");
      const refused = await user.api(`/api/blocks/${ids.fig1}`, { method: "PUT", raw: true,
        body: { properties: { folders: [shelf] } } });
      assertEq(refused.status, 403, "refiling a file is refused");
      assert((await refused.text()).includes("locked"), "with the locked conflict");
      const ctx = await desktop();
      const page = await openPage(ctx, `${home}&folder=${ids.figures}`);
      try {
        const row = fileRow(page, "fig1.pdf");
        await row.waitFor({ timeout: 15000 });
        const items = await menuItems(page, row);
        for (const gone of ["Rename", "Move to folder", "Delete"]) assert(!items.includes(gone), `no ${gone} (${items.join(", ")})`);
        await page.goto(`${home}&folder=${link.folder_id}`);
        const dir = dirRow(page, "figures");
        await dir.waitFor({ timeout: 15000 });
        const folderItems = await menuItems(page, dir);
        for (const gone of ["Rename", "Delete", "New subfolder", "Sync with this computer…"]) {
          assert(!folderItems.includes(gone), `the directory's menu: no ${gone} (${folderItems.join(", ")})`);
        }
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });

    await step("work-folders: a file unticked goes to Recently deleted with no Restore, its file untouched, and comes back ticked again", async () => {
      await user.api(`/api/pages/${ids.fig1}/comments`, { method: "POST", body: { block_id: ids.fig1, body: "Make the axes larger" } });
      const fig1 = path.join(paperDir, "figures", "fig1.pdf");
      const was = { bytes: fs.readFileSync(fig1), mtime: fs.statSync(fig1).mtimeMs };
      const ctx = await desktop();
      const page = await openPage(ctx, home);
      try {
        const choose = async () => {
          const w = folderRow(page, "Paper");
          await w.waitFor({ timeout: 15000 });
          await pick(page, w, "Choose files…");
          const dialog = page.getByRole("dialog", { name: "Choose files" });
          await treeFile(dialog, "notes.md").waitFor({ timeout: 15000 });
          return dialog;
        };
        let dialog = await choose();
        // figures/ is partly ticked (fig2 is not): a click ticks it whole, the next unticks it
        const figures = dialog.locator("summary", { has: page.locator("span:text-is('figures')") }).locator("input[type=checkbox]");
        await figures.check();
        await figures.uncheck();
        await until(async () => (await dialog.locator(".trackSummary").innerText()).includes("1 leaves: 1 with notes or open comments"),
          { timeout: 10000, what: "the summary says what leaves" });
        await dialog.getByRole("button", { name: "Save", exact: true }).click();
        await dialog.waitFor({ state: "detached", timeout: 15000 });
        const entry = async () => (await user.api("/api/trash")).pages.find((p) => p.id === ids.fig1);
        await until(entry, { timeout: 30000, what: "fig1's page in Recently deleted" });
        assertEq((await entry()).restorable, false, "a person cannot restore it");
        assert(fs.readFileSync(fig1).equals(was.bytes) && fs.statSync(fig1).mtimeMs === was.mtime, "its file is untouched");

        await page.getByRole("button", { name: "Recently deleted", exact: true }).click();
        const trash = page.getByRole("dialog", { name: "Recently deleted" });
        const row = trash.locator(`.aiProvRow[data-page="${ids.fig1}"]`);
        await row.waitFor();
        assertEq(await row.getByRole("button", { name: "Restore", exact: true }).count(), 0, "no Restore");
        await row.getByText("Comes back when its file is tracked again.").waitFor();
        await trash.getByRole("button", { name: "Close", exact: true }).click();

        dialog = await choose();
        await treeBox(dialog, "figures/fig1.pdf").check();
        await dialog.getByRole("button", { name: "Save", exact: true }).click();
        await dialog.waitFor({ state: "detached", timeout: 15000 });
        await until(async () => !(await entry()), { timeout: 30000, what: "fig1's page back" });
        const threads = await user.api(`/api/pages/${ids.fig1}/comments`);
        assert(JSON.stringify(threads).includes("Make the axes larger"), "with its comment");
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });

    await step("work-folders: a note renamed in Gamma is renamed on disk, and a page made in the work folder is written as a note", async () => {
      const ctx = await desktop();
      const page = await openPage(ctx, at(ids.notes));
      try {
        const title = page.locator(".titleText");
        await title.waitFor({ timeout: 15000 });
        await title.click();
        await page.keyboard.press("ControlOrMeta+A");
        await page.keyboard.type("Plan");
        await page.keyboard.press("Enter");
        await until(async () => (await user.api(`/api/blocks/${ids.notes}`)).content === "Plan", { what: "the title saved" });
        await sync(link);
        await until(() => fs.existsSync(path.join(paperDir, "Plan.md")) && !fs.existsSync(path.join(paperDir, "notes.md")),
          { timeout: 20000, what: "Plan.md in place of notes.md" });

        await page.goto(`${home}&folder=${link.folder_id}`);
        await page.locator(".folderTree").waitFor({ timeout: 15000 });
        await page.locator(".folderNewBtn", { hasText: "New page" }).click();
        await page.locator(".titleEdit").waitFor({ timeout: 10000 });
        await page.keyboard.type("Draft");
        await page.keyboard.press("Enter");
        await until(async () => (await filesOf(link.folder_id)).some((p) => p.content === "Draft"), { what: "the new page is the work folder's" });
        await sync(link);
        await until(() => fs.existsSync(path.join(paperDir, "Draft.md")), { timeout: 20000, what: "Draft.md written" });
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });

    await step("work-folders: Cancel of a work folder still choosing removes it, its folder and its .gamma", async () => {
      const other = path.join(disk, "Other");
      write(path.join(other, "a.md"), "A note.\n");
      const fresh = await make(other);
      const ctx = await desktop();
      const page = await openPage(ctx, `${home}&folder=${fresh.folder_id}&track=${fresh.id}`);
      try {
        const dialog = page.getByRole("dialog", { name: "Choose files" });
        await treeFile(dialog, "a.md").waitFor({ timeout: 15000 });
        await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
        await dialog.getByText("Cancel making this synced folder?").waitFor();
        await dialog.getByRole("button", { name: "Cancel it", exact: true }).click();
        await dialog.waitFor({ state: "detached", timeout: 15000 });
        await until(async () => !(await user.api("/api/folder-links")).links.some((l) => l.id === fresh.id), { what: "the link is gone" });
        assert(!(await allFolders()).some((f) => f.id === fresh.folder_id), "its folder is gone");
        assert(!fs.existsSync(path.join(other, ".gamma")), "its .gamma is gone");
        assert(fs.existsSync(path.join(other, "a.md")), "the directory's own file stays");
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });

    await step("work-folders: a file opened from the computer is ticked in Choose files… and opens after Save; left unticked, the status says so", async () => {
      // the shell's hand-over for a file of a work folder it does not track (?tick=, docs/dev/work_folders.md "The tracking dialog")
      const thesis = path.join(disk, "Thesis");
      write(path.join(thesis, "notes.md"), "# Thesis\n\nThe plan.\n");
      write(path.join(thesis, "sub", "a.tex"), "\\section{Intro}\nThe first chapter.\n");
      write(path.join(thesis, "sub", "b.tex"), "\\section{Method}\nThe second chapter.\n");
      // drafts/ is git-ignored, so the tree lists it unread: the dialog reads it to reach the file
      write(path.join(thesis, ".gitignore"), "drafts/\n");
      write(path.join(thesis, "drafts", "old.tex"), "\\section{Old}\nAn old draft.\n");
      const made = await make(thesis);
      const ticking = (rel) => `${home}&folder=${made.folder_id}&track=${made.id}&tick=${encodeURIComponent(rel)}`;
      const pageOf = async (rel) => (await user.api(`/api/folder-links/${made.id}/page?path=${encodeURIComponent(rel)}`)).page;
      const ctx = await desktop();
      const page = await openPage(ctx, ticking("sub/a.tex"));
      try {
        let dialog = page.getByRole("dialog", { name: "Choose files" });
        await treeFile(dialog, "sub/a.tex").waitFor({ timeout: 15000 });
        const address = new URL(page.url()).searchParams;
        assert(!address.has("track") && !address.has("tick"), "the hand-over leaves the address");
        await dialog.getByText("Opened from your computer: a.tex is ticked. Save to track it and open it.", { exact: true }).waitFor();
        await until(() => treeBox(dialog, "sub/a.tex").isChecked(), { what: "a.tex ticked" });
        assert(await treeFile(dialog, "sub/a.tex").evaluate((row) => row.classList.contains("linked")), "its row is marked");
        assert(!(await treeBox(dialog, "sub/b.tex").isChecked()), "the folder's other source is not");
        assert(await treeBox(dialog, "notes.md").isChecked(), "the preset stands beside it");
        await until(async () => /^2 files,/.test((await dialog.locator(".trackSummary").innerText()).trim()),
          { timeout: 10000, what: "the summary counts 2 files" });
        await dialog.getByRole("button", { name: "Save", exact: true }).click();
        await dialog.waitFor({ state: "detached", timeout: 15000 });
        const a = await until(() => pageOf("sub/a.tex"), { timeout: 30000, what: "the round made a.tex's page" });
        await until(() => {
          const u = new URL(page.url()).searchParams;
          return u.get("block") === a || u.get("page") === a;
        }, { timeout: 30000, what: "the window lands on a.tex's page" });
        await page.locator(".docTextView .cm-content").waitFor({ timeout: 20000 });

        // once more, for a file in the git-ignored directory, unticked before the Save
        await page.goto(ticking("drafts/old.tex"));
        dialog = page.getByRole("dialog", { name: "Choose files" });
        await treeFile(dialog, "drafts/old.tex").waitFor({ timeout: 15000 });
        await dialog.getByText("Opened from your computer: old.tex is ticked. Save to track it and open it.", { exact: true }).waitFor();
        await until(() => treeBox(dialog, "drafts/old.tex").isChecked(), { what: "old.tex ticked" });
        await treeBox(dialog, "drafts/old.tex").uncheck();
        await until(async () => /^2 files,/.test((await dialog.locator(".trackSummary").innerText()).trim()),
          { timeout: 10000, what: "the summary back at 2 files" });
        await dialog.getByRole("button", { name: "Save", exact: true }).click();
        await dialog.waitFor({ state: "detached", timeout: 15000 });
        await page.locator(".statusPill", { hasText: "old.tex was left unticked, so it is not a page of this synced folder." })
          .waitFor({ timeout: 10000 });
        assertEq(await pageOf("drafts/old.tex"), "", "no page of it");
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });

    await step("work-folders: a file the listing leaves out keeps its tab, its place in Recently viewed and its pin", async () => {
      const main = await user.api(`/api/blocks/${ids.main}`);
      const ctx = await desktop();
      const page = await openPage(ctx, at(ids.main));
      try {
        await page.locator(".titleText").waitFor({ timeout: 15000 });
        await page.reload();
        // main.tex and main.pdf can both be open.
        const tab = page.locator(".tabStrip .tab.active", { hasText: main.content });
        await tab.waitFor({ timeout: 15000 });
        // its kind by its file's name: the PDF sheet, once the file's row is known
        await tab.locator('svg.fileGlyph[data-kind="pdf"]').waitFor({ timeout: 10000 });
        await page.getByRole("button", { name: "Home", exact: true }).click();
        await page.locator(".recentsCarousel .pageCard", { hasText: main.content }).first().waitFor({ timeout: 15000 });
        await user.api(`/api/blocks/${ids.main}`, { method: "PUT", body: { properties: { pinned: new Date().toISOString() } } });
        await page.reload();
        await page.locator(".pinnedStrip .pageCard", { hasText: main.content }).first().waitFor({ timeout: 15000 });
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });

    await step("work-folders: its tree open, the synced folder's root in the Files window offers Stop syncing with this computer; kept, its files stay pages and the directory stays but for .gamma/", async () => {
      const ctx = await desktop();
      const page = await openPage(ctx, `${home}&folder=${link.folder_id}`);
      try {
        await page.locator(".folderTree").waitFor({ timeout: 15000 });
        await fileRow(page, "main.pdf").waitFor({ timeout: 15000 });
        await page.goto(at(ids.main));
        await page.locator(".titleText").first().waitFor({ state: "attached", timeout: 15000 });
        await page.locator('[data-guide="header.view"]').click();
        const view = page.locator(".menuPopover");
        await view.getByRole("menuitemcheckbox", { name: "Files", exact: true }).click();
        if (await view.isVisible()) await page.keyboard.press("Escape");
        const root = page.locator('.filesPanel .fileTree [role="treeitem"]', { has: page.locator('.fileTreeName:text-is("Paper")') });
        await root.waitFor({ timeout: 15000 });

        // its plan is read ahead and again as its menu opens: the danger row names the computer, and a
        // root's Delete is there, disabled, saying to stop syncing first
        const plan = page.waitForResponse((r) => r.url().endsWith(`/api/folders/${link.folder_id}/detach`));
        await root.click({ button: "right" });
        const said = await (await plan).json();
        assert(said.may && said.computer?.online, `the maker may, its computer online: ${JSON.stringify(said)}`);
        const item = page.locator(".ctxMenu .ctxMenuItem.danger", { hasText: `Stop syncing with ${said.computer.name}…` });
        await item.waitFor({ timeout: 10000 });
        const del = page.locator(".ctxMenu .ctxMenuItem", { hasText: /^Delete$/ });
        assertEq(await del.isDisabled(), true, "a synced folder's root is never deleted");
        assertEq(await del.getAttribute("title"), "Stop syncing the synced folder to delete its folder.", "its Delete says why");
        await item.click();
        const dialog = page.locator(".detachDialog");
        await dialog.waitFor();
        const text = await dialog.innerText();
        assert(text.includes(`Stop syncing “Paper” with ${said.computer.name}?`) && text.includes(`Gamma stops syncing it with ${said.computer.name}.`)
          && text.includes(`The directory on ${said.computer.name} stays as it is`), `the dialog says what it does: ${text}`);
        assert(await dialog.getByLabel(/Keep the files in Gamma/).isChecked(), "keeping is the default");
        const answered = page.waitForResponse((r) => r.url().endsWith(`/api/folders/${link.folder_id}/detach`) && r.request().method() === "POST");
        await dialog.getByRole("button", { name: "Stop syncing", exact: true }).click();
        const answer = await (await answered).json();
        assertEq(JSON.stringify({ ok: answer.ok, trashed: answer.trashed }), JSON.stringify({ ok: true, trashed: 0 }), "nothing sent to Recently deleted");
        await dialog.waitFor({ state: "detached", timeout: 15000 });
        await page.locator(".statusPill", { hasText: "Stopped syncing “Paper”: its files stay in Gamma as pages." }).waitFor({ timeout: 10000 });
        assertNoProblems(page);
      } finally { await ctx.close(); }

      assert(!(await user.api("/api/folder-links")).links.some((l) => l.id === link.id), "the vault is gone");
      const folder = (await allFolders()).find((f) => f.id === link.folder_id);
      assert(folder, "the folder stays");
      assertEq(folder.properties?.vault ?? null, null, "its mark is gone");
      const props = (await user.api(`/api/blocks/${ids.main}`)).properties;
      assert(!props.work_folder && !props.file_name, `main.pdf is an ordinary page: ${JSON.stringify(props)}`);
      for (const rel of ["main.pdf", "main.tex", ".gammaignore", path.join("figures", "fig1.pdf")]) {
        assert(fs.existsSync(path.join(paperDir, rel)), `${rel} stays on disk`);
      }
      assert(!fs.existsSync(path.join(paperDir, ".gamma")), "Gamma's .gamma/ goes");
    });
  } finally {
    await server.stop();
    fs.rmSync(disk, { recursive: true, force: true });
  }
}
