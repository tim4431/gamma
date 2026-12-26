import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Account, FIELD_END, Server, wanted } from "../harness.mjs";
import { png } from "./pictures.mjs";

// Any file as a page (docs/research/file-explorer.md step 3, docs/dev/
// documents.md "Viewers"): a work folder whose files are of every format,
// each a page showing its file in the pane its format gets. The vaults
// recipe (GAMMA_FOLDER_LINKS, no shell secret, a desktop user agent), the
// keep limit lowered to 4 MB so one file is listed without its bytes. The
// pages and their formats; the code view (editable, the work folder's
// file being the person's to edit, coloured by a grammar fetched for it alone, CodeMirror's Find under Ctrl+F, Select all and
// Copy, a large file's head and Show all); the picture (the fit, the zoom
// at the pointer, a region drawn and commented on and a thread on the page,
// both in .gamma/annotations/open.json with their pictures within seconds,
// which is the plan's gate, and a rebuilt picture with the region dashed);
// the file pane (Download, Show in folder, the listed file); the players;
// the viewer's words on the tab, the ×, the View menu and a phone's tab; a
// code view read in a second tab group; a share link's visitor; a phone's
// badge and finger-drawn region.
const DESKTOP_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Gamma/1.0.0 "
  + "Chrome/138.0.0.0 Electron/38.0.0 Safari/537.36";
const KEEP_MB = 4;
const PHONE = { hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } };
const LISTED = "This file is too large to keep in Gamma. It stays in its folder on this computer.";
const JPEG = Buffer.from([0xff, 0xd8, 0xff]);

// A WAV of `seconds` of a sine at `hz`: 8 kHz, mono, 16-bit PCM.
function wav(seconds = 2, hz = 440) {
  const rate = 8000, n = rate * seconds;
  const out = Buffer.alloc(44 + n * 2);
  out.write("RIFF", 0); out.writeUInt32LE(36 + n * 2, 4); out.write("WAVE", 8);
  out.write("fmt ", 12); out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22);
  out.writeUInt32LE(rate, 24); out.writeUInt32LE(rate * 2, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34);
  out.write("data", 36); out.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) out.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * i) / rate) * 12000), 44 + i * 2);
  return out;
}

// A LaTeX source of `lines` lines: commands and inline math for the grammar
// to colour (the legacy stex mode: a command is a tag, math a keyword).
const tex = (lines) => ["\\documentclass{article}", "\\usepackage{amsmath}", "\\newcommand{\\level}{4}", "\\begin{document}", "\\section{Energy}",
  ...Array.from({ length: lines - 6 }, (_, i) => `The energy $E_{${i}} = \\hbar \\omega_{${i}}$ of level ${i}.`),
  "\\end{document}", ""].join("\n");

// CSS alone cannot tell if a decoration hides the caret. Compare a narrow
// strip at the browser's insertion point with Playwright's caret-free image.
// The outline of a matching brace can tint the ink, so compare the pixels
// with each other rather than looking for an exact RGB triple.
async function paintedCaret(page) {
  const clip = await page.evaluate(() => {
    const { x, y, height } = getSelection().getRangeAt(0).getBoundingClientRect();
    return { x: Math.floor(x) - 3, y: Math.floor(y), width: 7, height: Math.ceil(height) };
  });
  const shot = async (caret) => (await page.screenshot({ clip, caret, scale: "css" })).toString("base64");
  return page.evaluate(async (frames) => {
    const read = async (frame) => {
      const bytes = Uint8Array.from(atob(frame), (c) => c.charCodeAt(0));
      const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height });
      const ctx = canvas.getContext("2d");
      ctx.drawImage(image, 0, 0);
      return ctx.getImageData(0, 0, image.width, image.height);
    };
    const [visible, hidden] = await Promise.all(frames.map(read));
    const { width, height } = visible;
    for (let x = 0; x < width; x++) {
      let run = 0;
      for (let y = 0; y < height; y++) {
        const i = (y * width + x) * 4;
        const changed = [0, 1, 2].some((c) => Math.abs(visible.data[i + c] - hidden.data[i + c]) > 15);
        run = changed ? run + 1 : 0;
        if (run >= height / 2) return true;
      }
    }
    return false;
  }, [await shot("initial"), await shot("hide")]);
}

// A log past the code view's head (2 MiB): 3 MB of lines.
function log() {
  const parts = [];
  let size = 0;
  for (let i = 0; size < 3 * 1024 * 1024; i++) {
    const line = `2026-11-12 09:00:${String(i % 60).padStart(2, "0")} step ${i} loss ${(1 / (i + 1)).toFixed(6)}\n`;
    parts.push(line);
    size += line.length;
  }
  return parts.join("");
}

// A LaTeX chapter past the live renderer's 2 MiB: 3 MB of sections and
// formulas, no preamble.
function bigTex() {
  const parts = [];
  let size = 0;
  for (let i = 0; size < 3 * 1024 * 1024; i++) {
    const line = i % 20 ? `Step ${i} has energy $E_{${i}} = \\hbar \\omega$ and \\textbf{weight} ${i}.\n` : `\\section{Part ${i}}\n`;
    parts.push(line);
    size += line.length;
  }
  return parts.join("");
}

export async function viewerScenarios(env) {
  const { browser, step, openPage, assert, assertEq, assertNoProblems, until, sleep } = env;
  if (!wanted("viewers")) return;
  const server = new Server({ env: { GAMMA_FOLDER_LINKS: "1", GAMMA_SHELL_SECRET: "" }, options: { vault_keep_mb: KEEP_MB } });
  const disk = fs.mkdtempSync(path.join(os.tmpdir(), "gamma-e2e-viewers-"));
  try {
    await server.start();
    await server.manage("create-user", "view-user", "view-pw");
    const user = await new Account(server, "view-user", "view-pw").login();
    const home = `${server.base}/?ws=${user.ws}`;
    const at = (id) => `${server.base}/?page=${id}&ws=${user.ws}`;
    // A desktop app's window: its user agent, and the messages its page posts to the shell.
    const desktop = async (opts = {}) => {
      const ctx = await user.context(browser, { userAgent: DESKTOP_UA, ...opts });
      await ctx.addInitScript(() => {
        window.shellMessages = [];
        window.addEventListener("message", (e) => {
          if (e.data?.source === "gamma-app" && e.data.type !== "connector-hello") window.shellMessages.push(e.data);
        });
      });
      return ctx;
    };
    const posted = (page) => page.evaluate(() => window.shellMessages);
    // written as an editor that finished a while ago, so a round takes it at once
    const write = (file, bytes) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, bytes);
      const before = new Date(Date.now() - 10_000);
      fs.utimesSync(file, before, before);
    };
    const dir = path.join(disk, "Project");
    const jsonText = `${JSON.stringify(Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`run_${i}`, { seed: i, loss: i / 100 }])), null, 2)}\n`;
    const logText = log();
    const logLines = logText.split("\n").length; // as the view counts them: the newlines, and one
    const files = {
      "main.tex": tex(200), "data.json": jsonText, "figures/fig.png": png(1200, 800), "blob.bin": crypto.randomBytes(40_000),
      "tone.wav": wav(), "clip.mp4": wav(1, 660), "run.log": logText, "weights.ckpt": Buffer.alloc(5 * 1024 * 1024),
      "plot.py": "def label():\n    return '$x$'\n", "data.txt": "Label $x$\nNext value\n",
      // an \input chapter, a heading its first line; one past 2 MiB
      "chapter.Tex": "\\section{Method}\n\\newcommand{\\level}{4}\nWe use $\\level$ and \\textbf{bold} here.\n", "big.tex": bigTex(),
    };
    for (const [rel, bytes] of Object.entries(files)) write(path.join(dir, rel), bytes);
    const feedbackDir = path.join(dir, ".gamma", "annotations");
    const openJson = () => JSON.parse(fs.readFileSync(path.join(feedbackDir, "open.json"), "utf8"));
    const isJpeg = (file) => fs.existsSync(file) && fs.readFileSync(file).subarray(0, 3).equals(JPEG);

    const pagesOf = async (folder) => (await user.api(`/api/folders/${folder}/pages?limit=500`)).pages;
    const pageNamed = (pages, name) => pages.find((p) => p.properties?.file_name === name);
    // every folder of the listing's tree, at any depth
    const allFolders = async () => (await user.api("/api/blocks/root/children")).folders.children
      .flatMap(function all(f) { return [f, ...(f.children || []).flatMap(all)]; });
    const docOf = async (id) => (await user.api(`/api/blocks/${id}`)).properties?.doc || null;
    const childrenOf = async (id) => (await user.api(`/api/blocks/${id}/subtree`)).block.children || [];
    const threadsOf = async (id) => (await user.api(`/api/pages/${id}/comments?state=all`)).threads;
    const blockOf = (page) => new URL(page.url()).searchParams.get("block");
    // The code view's text box in `scope`, and the line at the top of its view.
    const code = (scope) => scope.locator(".docTextView .cm-content");
    const topLine = (scope) => scope.locator(".docTextView .cm-scroller").evaluate((el) => {
      const top = el.getBoundingClientRect().top;
      const gutter = [...el.querySelectorAll(".cm-lineNumbers .cm-gutterElement")].find((g) => g.getBoundingClientRect().bottom > top + 1);
      return Number(gutter?.textContent || 0);
    });
    // A comment's field is the note editor: its text box is the .cm-content.
    const field = (scope) => scope.locator(".commentField .cm-content");
    const focused = (f, what) => until(async () => f.evaluate((el) => el === document.activeElement).catch(() => false), { what });
    // The picture as drawn (its box) and the zoom it is drawn at.
    const boxOf = (page) => page.locator(".imgViewer .imgBox").boundingBox();
    const scaleOf = (page) => page.locator(".imgViewer .imgLayer").evaluate((el) => Number(el.style.getPropertyValue("--viewer-scale")));
    const pictureLoaded = (img, width) => until(() => img.evaluate((el, w) => el.complete && el.naturalWidth === w, width), { timeout: 20000, what: `the picture loaded (${width} px wide)` });
    // A mouse drag from `from` to `to` (view px): how many marquees were drawn
    // on the way (one, waited for, where a drag draws; none where it may not).
    const dragRegion = async (page, from, to, { draws = true } = {}) => {
      const marquee = page.locator(".imgBox .regionMarquee");
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 10 });
      if (draws) await until(async () => (await marquee.count()) === 1, { what: "the marquee drawn while the mouse drags" });
      else await sleep(150);
      const drawn = await marquee.count();
      await page.mouse.up();
      return drawn;
    };

    let link = null, W = "";
    const ids = {};
    await step("viewers: a work folder's files of every format are pages in their directories' folders, out of the library, the large one listed", async () => {
      link = await user.api("/api/folder-links", { method: "POST", body: { path: dir, new_folder: true, pull: true, push: "everything", choose: true } });
      W = link.folder_id;
      const ctx = await desktop();
      const page = await openPage(ctx, `${home}&folder=${W}&track=${link.id}`);
      try {
        const dialog = page.getByRole("dialog", { name: "Choose files" });
        await dialog.locator('.importTreeFile[title="main.tex"]').waitFor({ timeout: 15000 });
        await dialog.getByRole("button", { name: "Select all", exact: true }).click();
        const summary = dialog.locator(".trackSummary");
        const count = Object.keys(files).length;
        await until(async () => (await summary.innerText()).trim().startsWith(count + " files,"), { timeout: 10000, what: "the summary counts every file" });
        await dialog.getByText(/1 chosen file is over 4\.0 MB and is listed without its bytes/).waitFor({ timeout: 10000 });
        await dialog.getByRole("button", { name: "Save", exact: true }).click();
        await dialog.waitFor({ state: "detached", timeout: 15000 });
        await until(async () => (await pagesOf(W)).length === count - 1, { timeout: 60000, what: "all but the figure are in the top folder" });
        const figures = (await allFolders()).find((f) => f.content === "figures");
        assert(figures, "the figures directory's folder");
        const fig = await until(async () => pageNamed(await pagesOf(figures.id), "fig.png"), { timeout: 20000, what: "the figure's page" });
        const top = await pagesOf(W);
        const want = { "main.tex": ["text", ".tex"], "data.json": ["text", ".json"], "blob.bin": ["binary", ".bin"], "tone.wav": ["audio", ".wav"],
          "clip.mp4": ["video", ".mp4"], "run.log": ["text", ".log"], "weights.ckpt": ["binary", ".ckpt"],
          "plot.py": ["text", ".py"], "data.txt": ["text", ".txt"], "chapter.Tex": ["text", ".tex"], "big.tex": ["text", ".tex"] };
        for (const [name, [format, ext]] of Object.entries(want)) {
          const p = pageNamed(top, name);
          assert(p, `${name} has a page`);
          assertEq(p.content, name, `${name}'s page is titled by its whole name`);
          assertEq(JSON.stringify([p.properties.doc?.format, p.properties.doc?.ext]), JSON.stringify([format, ext]), `${name}'s document`);
          assertEq(p.properties.doc?.at, name === "weights.ckpt" ? "listed" : "path", `${name}: where its bytes are`);
          assertEq(p.properties.doc?.size, files[name].length, `${name}'s size`);
          assert(!p.properties.library, `${name} is no library document`);
          ids[name] = p.id;
        }
        ids["fig.png"] = fig.id;
        assertEq(JSON.stringify([fig.properties.doc?.format, fig.properties.doc?.at, fig.content]), JSON.stringify(["image", "path", "fig.png"]), "the figure is a picture read where it is");
        const listed = pageNamed(top, "weights.ckpt").properties.doc;
        assertEq(listed.hash, "", "a listed file has no hash");
        const root = new Set((await user.api("/api/blocks/root/children")).children.map((p) => p.id));
        for (const id of Object.values(ids)) assert(!root.has(id), "the listing leaves the work folder's files out");
        // the folder view: the Format column says what each file is
        await page.locator(".folderTree").waitFor({ timeout: 15000 });
        const fileRow = (name) => page.locator('.folderTree .fileTreeRow[data-kind="file"]', { has: page.locator(`.fileTreeName:text-is("${name}")`) });
        const formatOf = async (name) => (await fileRow(name).locator(".fileRowFormat").innerText()).trim();
        for (const [name, label] of [["main.tex", "LaTeX"], ["data.json", "JSON"], ["blob.bin", "File"], ["run.log", "Text"],
          ["tone.wav", "Audio"], ["clip.mp4", "Video"], ["weights.ckpt", "File"]]) {
          assertEq(await formatOf(name), label, `${name}'s Format column`);
        }
        await page.goto(`${home}&folder=${figures.id}`);
        await fileRow("fig.png").waitFor({ timeout: 15000 });
        assertEq(await formatOf("fig.png"), "Picture", "the figure's Format column");
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });

    await step("viewers: main.tex opens in the code view, editable and coloured once its grammar comes, with no note seeded; the library alone fetches no viewer chunk", async () => {
      const ctx = await desktop({ colorScheme: "light" });
      const chunks = [];
      ctx.on("request", (r) => { const u = r.url(); if (/\.js(\?|$)/.test(u)) chunks.push(u.split("/").pop()); });
      const page = await openPage(ctx, home);
      try {
        await page.locator(".fileList").waitFor({ timeout: 15000 });
        await sleep(500);
        assert(!chunks.some((c) => /^TextViewer-|stex/i.test(c)), `a cold start of the library fetched no viewer chunk: ${chunks.join(", ")}`);
        await page.goto(at(ids["main.tex"]));
        const content = code(page);
        await content.waitFor({ timeout: 20000 });
        // a work folder's text file is its editor's to type in (typing and
        // saving: workFolders.mjs); this step leaves the file as it is
        await until(async () => (await content.getAttribute("contenteditable")) === "true",
          { timeout: 15000, what: "editable once the file's text is read to edit" });
        await until(async () => (await page.locator(".docTextView .cm-lineNumbers .cm-gutterElement").count()) > 10, { what: "line numbers" });
        await until(async () => (await page.locator(".docTextView .cm-content .hljs-name, .docTextView .cm-content .hljs-keyword").count()) > 0,
          { timeout: 20000, what: "the grammar's colours" });
        assert(chunks.some((c) => /^TextViewer-/.test(c)), `the code view's chunk: ${chunks.join(", ")}`);
        assert(chunks.some((c) => /stex/i.test(c)), `the LaTeX grammar's chunk: ${chunks.join(", ")}`);
        assert(!chunks.some((c) => /python/i.test(c)), "nothing for Python");
        assertEq((await page.locator(".docTextLang").innerText()).trim(), "LaTeX", "the bar names the language");
        // Test the composited colours, including themes expressed as
        // color-mix() and the active line's fill behind the native caret.
        await content.locator(".hljs-name").first().click();
        await focused(content, "the file's text has focus");
        const line = content.locator(".cm-activeLine");
        const number = page.locator(".docTextView .cm-lineNumbers .cm-activeLineGutter");
        const shaded = (loc) => loc.evaluate((el) => getComputedStyle(el).backgroundColor !== "rgba(0, 0, 0, 0)");
        const checkCaret = async (scheme, n) => {
          await page.locator(`html[data-scheme="${scheme}"]`).waitFor();
          const contrast = await content.evaluate((el) => {
            const caret = getComputedStyle(el).caretColor;
            const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
            const paint = (color) => {
              ctx.fillStyle = color;
              ctx.fillRect(0, 0, 1, 1);
              const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
              const linear = (c) => c <= 10 ? c / 3294.6 : ((c / 255 + 0.055) / 1.055) ** 2.4;
              return { y: 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b), a };
            };
            const ink = paint(caret);
            const paper = paint(getComputedStyle(el.closest(".cm-editor")).backgroundColor);
            const active = paint(getComputedStyle(el.querySelector(".cm-activeLine")).backgroundColor);
            const ratio = ({ y }) => (Math.max(ink.y, y) + 0.05) / (Math.min(ink.y, y) + 0.05);
            return { caret, alpha: ink.a, ratio: Math.min(ratio(paper), ratio(active)) };
          });
          assertEq(contrast.alpha, 255, `${scheme} caret is fully opaque`);
          assert(contrast.ratio >= 3, `${scheme} caret contrast ${contrast.ratio}`);
          assertEq(await line.locator(".hljs-name").evaluate((el) => getComputedStyle(el).caretColor), contrast.caret, `${scheme} command caret`);
          assertEq(await line.textContent(), files["main.tex"].split("\n")[n - 1], "the active line");
          assertEq(await number.textContent(), String(n), "its line number");
          assert(await shaded(line), "the active line is shaded");
          assertEq(await number.evaluate((el) => getComputedStyle(el).color), await content.evaluate((el) => getComputedStyle(el).color),
            "the active number uses the primary text colour");
        };
        await checkCaret("light", 1);
        // Retry through the native blink cycle.
        await until(() => paintedCaret(page), { what: "a visible caret inside a coloured LaTeX command" });
        await page.emulateMedia({ colorScheme: "dark" });
        await page.keyboard.press("ArrowDown");
        await checkCaret("dark", 2);
        await page.keyboard.press(FIELD_END);
        assertEq((await line.locator(".cm-matchingBracket").allTextContents()).join(""), "{}", "both braces of the package name");
        await until(() => paintedCaret(page), { what: "the dark theme's caret next to a matching brace" });
        assertEq(await page.locator(".docTextPosition").innerText(), `Ln 2, Col ${(await line.textContent()).length + 1}`, "the caret's line and column");
        const editor = await page.locator(".docTextHost").boundingBox();
        for (const control of [".pdfFullscreenBox", ".pdfZoomOverlay", ".pdfCloseBtn"]) {
          const box = await page.locator(control).boundingBox();
          assert(box.y >= editor.y + editor.height - 1, `${control} clears the editor and its gutter`);
        }
        await page.locator(".docTextBar").getByRole("button", { name: "Find", exact: true }).focus();
        await until(async () => !(await shaded(line)) && !(await shaded(number)), { what: "no active shading outside the editor" });
        assertEq(await page.locator(".blockEditorCm").count(), 0, "no note editor opened");
        assertEq((await childrenOf(ids["main.tex"])).length, 0, "no block seeded");
        await page.locator(".dockWindow.collapsed", { hasText: "Notes" }).waitFor({ timeout: 5000 });
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });

    await step("viewers: Ctrl+F in the code view opens CodeMirror's Find and not Gamma's search; Enter selects the match, F3 and Shift+F3 step through the matches; the bar's Find does the same", async () => {
      const ctx = await desktop();
      const page = await openPage(ctx, at(ids["main.tex"]));
      try {
        const content = code(page);
        await content.waitFor({ timeout: 20000 });
        await content.focus();
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("Shift+" + FIELD_END);
        await page.keyboard.press("ControlOrMeta+f");
        const panel = page.locator(".docTextView .cm-panels-top .docFindRow");
        await panel.waitFor();
        assertEq(await page.locator(".searchPopover").count(), 0, "Gamma's search stays shut");
        const field = panel.locator("input");
        const count = panel.locator(".ec-find__count");
        assertEq(await field.inputValue(), "\\newcommand{\\level}{4}", "the selection starts the query");
        assertEq(await count.innerText(), "1 of 1", "a TeX backslash is literal, including before n");
        await page.keyboard.press("Escape");
        await panel.waitFor({ state: "detached" });
        await page.keyboard.press("ArrowLeft");
        await page.keyboard.press("ArrowRight");
        await page.keyboard.press("ControlOrMeta+f");
        await field.fill("\\newcommand");
        await until(async () => (await count.innerText()) === "1 of 1", { what: "Find wraps across the caret" });
        await field.fill("section{Energy}");
        await page.keyboard.press("Enter");
        const match = page.locator(".docTextView .cm-searchMatch-selected");
        await match.first().waitFor();
        assertEq((await match.allInnerTexts()).join(""), "section{Energy}", "Enter selects the match");
        // five matches, so a step either way says which way it went (with two, both wrap to the other)
        await field.fill("level 19");
        await until(async () => (await count.innerText()) === "1 of 5", { what: "the first of levels 19 and 190 to 193" });
        await page.keyboard.press("F3");
        await until(async () => (await count.innerText()) === "2 of 5", { what: "F3 steps to the next match" });
        await page.keyboard.press("Shift+F3");
        await until(async () => (await count.innerText()) === "1 of 5", { what: "Shift+F3 steps back" });
        await page.keyboard.press("Escape");
        await panel.waitFor({ state: "detached" });
        await page.locator(".docTextBar").getByRole("button", { name: "Find", exact: true }).click();
        await panel.waitFor();
        const regex = panel.getByRole("button", { name: "Regular expression", exact: true });
        await field.fill("[");
        await regex.focus();
        await page.keyboard.press("Enter");
        assertEq(await regex.getAttribute("aria-pressed"), "true", "Enter activates the focused option");
        assertEq(await field.getAttribute("aria-invalid"), "true", "invalid regex is not reported as zero matches");
        await page.keyboard.press("ControlOrMeta+f");
        await focused(field, "Find refocuses the current search");
        await page.keyboard.press("Alt+r");
        assertEq(await field.getAttribute("aria-invalid"), null, "back to literal mode");
        await page.keyboard.press("Escape");
        await panel.waitFor({ state: "detached" });
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });

    await step("viewers: main.tex draws its formulas and its \\section as it reads; a press on a formula shows its source, Find's match shows the formula it is in, and the bar's button shows plain source and back at the same line", async () => {
      const ctx = await desktop();
      const page = await openPage(ctx, at(ids["main.tex"]));
      try {
        const content = code(page);
        await content.waitFor({ timeout: 20000 });
        const widgets = content.locator(".cmMathWidget");
        await until(async () => (await widgets.count()) > 10, { timeout: 15000, what: "the formulas drawn" });
        assertEq(await content.locator(".cm-line.cmH1").textContent(), "Energy", "\\section{Energy} is a heading, its command hidden");
        // the formula of level k, by the TeX KaTeX keeps in its MathML
        const formula = (k) => widgets.filter({ has: page.locator("annotation", { hasText: `E_{${k}} =` }) });
        // the lines whose formula shows its source (Find's match mark splits
        // its raw span), each as written: level k is on line k + 6
        const rawLines = () => content.evaluate((el) => [...el.querySelectorAll(".cm-line")]
          .filter((l) => l.querySelector(".cmMathRaw")).map((l) => l.textContent).join("\n"));
        const source = (k) => files["main.tex"].split("\n")[k + 5];
        await formula(2).click();
        await until(async () => (await rawLines()) === source(2), { what: "the pressed formula's source" });
        assertEq(await formula(2).count(), 0, "it is source, not drawn");
        assertEq(await page.locator(".docTextPosition").innerText(), "Ln 8, Col 13", "the caret just inside, after its $");
        // Find selects its match, and the selection shows the formula it is in
        await page.keyboard.press("ControlOrMeta+Home");
        await page.keyboard.press("ControlOrMeta+f");
        const panel = page.locator(".docTextView .cm-panels-top .docFindRow");
        await panel.locator("input").fill("omega");
        await until(async () => (await rawLines()) === source(0), { what: "the first match's formula as source" });
        assertEq(await formula(2).count(), 1, "the formula left drawn again");
        await page.keyboard.press("Enter");
        await until(async () => (await rawLines()) === source(1), { what: "Enter's match's formula as source" });
        assertEq(await formula(0).count(), 1, "the previous match's formula drawn again");
        await page.keyboard.press("Escape");
        await panel.waitFor({ state: "detached" });
        // the bar's button: plain source, at the line it stood at, and back.
        // The view at rest first (closing Find keeps its match in view), then
        // half way down the file and at rest again.
        const topAtRest = async () => {
          let last = -1;
          await until(async () => { const now = await topLine(page); const same = now === last; last = now; return same; }, { what: "the view at rest" });
          return last;
        };
        await topAtRest();
        await content.evaluate((el) => { const s = el.closest(".cm-scroller"); s.scrollTop = s.scrollHeight / 2; });
        const top = await topAtRest();
        assert(top > 50, `scrolled down the file (line ${top} on top)`);
        const toggle = page.locator(".docTextBar").getByRole("button", { name: "Render math and formatting", exact: true });
        assertEq(await toggle.getAttribute("aria-pressed"), "true", "pressed while rendering");
        await toggle.click();
        await until(async () => (await widgets.count()) === 0, { what: "plain source" });
        assertEq(await toggle.getAttribute("aria-pressed"), "false", "not pressed showing plain source");
        assertEq(await page.locator(".docTextView .cm-editor.cmLive").count(), 0, "nothing of the renderer left");
        // the line kept at the top as showLine puts it, 5px clear of the
        // edge, where the line above may still show its foot
        const near = async () => Math.abs((await topLine(page)) - top) <= 1;
        await until(near, { what: `line ${top} still on top` });
        const n = top + 2; // a line on screen, of level n - 6
        assertEq(await content.locator(".cm-line", { hasText: `level ${n - 6}.` }).textContent(), files["main.tex"].split("\n")[n - 1],
          "a line is its source");
        await toggle.click();
        await until(async () => (await widgets.count()) > 10, { what: "drawn again" });
        await until(near, { what: `line ${top} on top again` });
        assertEq(await page.locator(".docTextBar").getByRole("button", { name: "Render math and formatting" }).count(), 1, "one button");
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });

    await step("viewers: editing, undo and download follow the live file while the display request stalls and fails", async () => {
      const ctx = await desktop();
      const upload = /\/api\/uploads\/[a-f0-9]+\.tex(?:\?|$)/;
      let respond, allowEditor;
      const gate = new Promise((resolve) => { respond = resolve; });
      const editorGate = new Promise((resolve) => { allowEditor = resolve; });
      await ctx.route("**/api/pages/*/text*", async (r) => { await editorGate; await r.continue(); });
      await ctx.route(upload, async (r) => { allowEditor(); await gate; await r.fulfill({ status: 503 }); });
      const page = await openPage(ctx, at(ids["main.tex"]));
      try {
        const content = page.locator(".docTextContent[contenteditable=true]");
        await page.locator(".docTextView .ec-status[data-kind=opening]").waitFor();
        assertEq(await content.count(), 0, "a pending session read grants no edit access");
        await content.waitFor({ timeout: 15000 });
        const meta = page.locator(".docTextMeta");
        const lines = files["main.tex"].split("\n").length;
        assert((await meta.innerText()).startsWith(lines + " lines"), "the complete file before the display request finishes");
        await content.focus();
        await page.keyboard.press("Alt+ArrowLeft");
        await focused(content, "moving left at the start stays in the editor");
        const failed = page.waitForResponse((r) => upload.test(r.url()) && r.status() === 503);
        respond();
        await failed;
        await page.keyboard.press("Enter");
        assertEq(await meta.innerText(), (lines + 1) + " lines", "the line count follows typing");
        const download = page.waitForEvent("download");
        await page.locator(".docTextBar").getByRole("button", { name: "Download", exact: true }).click();
        assertEq(fs.readFileSync(await (await download).path(), "utf8"), "\n" + files["main.tex"], "download includes the pending edit");
        await content.focus();
        for (const [key, n] of [["z", lines], ["Shift+z", lines + 1], ["z", lines]]) {
          await page.keyboard.press("ControlOrMeta+" + key);
          assertEq(await meta.innerText(), n + " lines", "the line count after " + key);
        }
        assertEq(await page.locator(".docTextSave").innerText(), "Saved", "undo to disk cancels the save");
        assertNoProblems(page, [/GET \/api\/uploads\/[0-9a-f]+\.tex.* -> 503$/]);
      } finally { allowEditor(); respond(); await ctx.close(); }
    });

    await step("viewers: file and page drops stay out of the source, plain text still drops into it", async () => {
      const ctx = await desktop();
      const page = await openPage(ctx, at(ids["main.tex"]));
      try {
        const content = page.locator(".docTextContent[contenteditable=true]");
        await content.waitFor({ timeout: 15000 });
        const drop = (kind) => content.evaluate((el, kind) => {
          const dataTransfer = new DataTransfer();
          if (kind === "file") dataTransfer.items.add(new File(["DROPPED_FILE"], "test.txt", { type: "text/plain" }));
          else {
            dataTransfer.setData("text/plain", "DROPPED_TEXT");
            if (kind === "page") dataTransfer.setData("application/x-gamma-page", "test");
          }
          // Observe the event on its way to the page without attaching a
          // real note to the shared test fixture.
          let bubbled = false;
          el.closest(".docTextView").addEventListener("drop", (e) => { bubbled = true; e.stopPropagation(); }, { once: true });
          const box = el.querySelector(".cm-line").getBoundingClientRect();
          el.dispatchEvent(new DragEvent("drop", { dataTransfer, clientX: box.x + 15, clientY: box.y + 8, bubbles: true, cancelable: true }));
          return bubbled;
        }, kind);
        assert(await drop("file"), "the page gets the file");
        assert(await drop("page"), "the page gets the internal drag");
        await drop("text");
        await until(async () => (await content.textContent()).includes("DROPPED_TEXT"), { what: "plain text inserted" });
        await page.keyboard.press("ControlOrMeta+z");
        assert(!(await content.textContent()).includes("DROPPED_"), "only the text was inserted");
        assertEq(await page.locator(".docTextSave").innerText(), "Saved", "no edits left");
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });

    await step("viewers: data.json opens as JSON, and Select all then Copy carry the whole file", async () => {
      const ctx = await desktop({ permissions: ["clipboard-read", "clipboard-write"] });
      const page = await openPage(ctx, at(ids["data.json"]));
      try {
        const content = code(page);
        await content.waitFor({ timeout: 20000 });
        assertEq((await page.locator(".docTextLang").innerText()).trim(), "JSON");
        await content.click({ position: { x: 40, y: 10 } });
        await page.keyboard.press("ControlOrMeta+a");
        await page.keyboard.press("ControlOrMeta+c");
        await until(async () => (await page.evaluate(() => navigator.clipboard.readText()).catch(() => "")).replace(/\r\n/g, "\n").trim() === jsonText.trim(),
          { what: "the clipboard holds the whole file" });
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });

    await step("viewers: run.log comes as its head from one range request; Show all reads the rest and the line count grows", async () => {
      const ctx = await desktop();
      const statuses = [];
      ctx.on("response", (r) => { if (/\/api\/uploads\/[0-9a-f]+\.log/.test(r.url())) statuses.push(r.status()); });
      const page = await openPage(ctx, at(ids["run.log"]));
      try {
        await code(page).waitFor({ timeout: 30000 });
        const foot = page.locator(".docTextFoot");
        await foot.waitFor();
        assert((await foot.innerText()).includes("Showing the first"), `the foot says what shows: ${await foot.innerText()}`);
        assertEq(statuses[0], 206, `the first request was a range: ${statuses.join(", ")}`);
        const lines = async () => Number(((await page.locator(".docTextMeta").innerText()).match(/^([\d,.\s]+) lines?/) || [])[1]?.replace(/\D/g, "") || 0);
        const head = await lines();
        assert(head > 0 && head < logLines, `the head's lines: ${head} of ${logLines}`);
        await foot.getByRole("button", { name: "Show all", exact: true }).click();
        await foot.waitFor({ state: "detached", timeout: 30000 });
        await until(async () => (await lines()) === logLines, { timeout: 15000, what: `every line (${logLines})` });
        // past 1 MiB a work folder's file is not edited in Gamma: read-only,
        // the line under the bar saying why (the editor's read answers 400)
        await page.locator(".docTextNote", { hasText: "Read-only here: The file is larger than Gamma edits" }).waitFor({ timeout: 15000 });
        assertEq(await code(page).getAttribute("contenteditable"), "false", "read-only");
        assertNoProblems(page, [/GET \/api\/pages\/[^/]+\/text -> 400$/]);
      } finally { await ctx.close(); }
    });

    await step("viewers: chapter.Tex renders its heading, previews a macro as the formula changes and flags an unknown command", async () => {
      const ctx = await desktop();
      try {
        const page = await openPage(ctx, at(ids["chapter.Tex"]));
        const content = code(page);
        const widget = content.locator(".cmMathWidget");
        await page.locator(".docTextView .cm-content[contenteditable=true]").waitFor({ timeout: 20000 });
        await widget.waitFor();
        assertEq(await content.locator(".cm-line").first().textContent(), "Method", "\\section{Method} opens drawn without a caret");
        await widget.click();
        const preview = page.locator(".mathPreviewTip");
        const formula = preview.locator(".katex-html");
        await formula.filter({ hasText: "4" }).waitFor();
        await page.keyboard.type("2+");
        await formula.filter({ hasText: /2.*4/ }).waitFor();
        await page.keyboard.press("ControlOrMeta+f");
        await page.locator(".docFindRow input").waitFor();
        await preview.waitFor({ state: "detached" });
        await page.keyboard.press("Escape");
        await formula.filter({ hasText: /2.*4/ }).waitFor();
        await page.keyboard.insertText("\\unknown+");
        const error = content.locator(".cmLatexErr");
        await error.first().waitFor();
        assertEq((await error.allTextContents()).join(""), "\\unknown", "only the unknown command is underlined");
        await page.keyboard.press("Control+End");
        await page.keyboard.type("$y^2");
        await formula.filter({ hasText: /y.*2/ }).waitFor();
        await page.keyboard.type("$");
        await preview.waitFor({ state: "detached" });
        await page.keyboard.press("ControlOrMeta+s");
        await page.locator(".docTextView .ec-status[data-kind=saved]").waitFor();
        const edited = files["chapter.Tex"].replace("$\\level$", "$2+\\unknown+\\level$") + "$y^2$";
        assertEq(fs.readFileSync(path.join(dir, "chapter.Tex"), "utf8"), edited,
          "saving keeps the source, including the macro and the error");
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });

    await step("viewers: big.tex, past 2 MiB, is plain source with no Render button, its head and all of it", async () => {
      const ctx = await desktop();
      try {
        const page = await openPage(ctx, at(ids["big.tex"]));
        await code(page).waitFor({ timeout: 30000 });
        const foot = page.locator(".docTextFoot");
        await foot.waitFor();
        const toggle = page.locator(".docTextBar").getByRole("button", { name: "Render math and formatting", exact: true });
        const plain = async (what) => {
          assertEq(await toggle.count(), 0, `no Render button: ${what}`);
          assertEq(await page.locator(".docTextView .cm-editor.cmLive").count(), 0, `nothing drawn: ${what}`);
          assertEq(await code(page).locator(".cm-line").first().textContent(), "\\section{Part 0}", `its source: ${what}`);
        };
        await plain("the head");
        await foot.getByRole("button", { name: "Show all", exact: true }).click();
        await foot.waitFor({ state: "detached", timeout: 30000 });
        await page.locator(".docTextNote", { hasText: "Read-only here" }).waitFor({ timeout: 15000 });
        await plain("all of it");
        assertNoProblems(page, [/GET \/api\/pages\/[^/]+\/text -> 400$/]);
      } finally { await ctx.close(); }
    });

    await step("viewers: fig.png opens fitted; Ctrl+wheel zooms around the pointer, the zoom buttons step and Fit to width restores", async () => {
      const ctx = await desktop();
      const page = await openPage(ctx, at(ids["fig.png"]));
      try {
        const img = page.locator(".imgViewer img");
        await img.waitFor({ timeout: 20000 });
        await pictureLoaded(img, 1200);
        const viewer = await page.locator(".imgViewer").evaluate((el) => ({ w: el.clientWidth, h: el.clientHeight }));
        const fit = await boxOf(page);
        assert(fit.width <= viewer.w && fit.height <= viewer.h && fit.width > viewer.w * 0.5, `fitted in the pane: ${JSON.stringify(fit)} in ${JSON.stringify(viewer)}`);
        const fitScale = await scaleOf(page);
        assert(fitScale > 0 && fitScale <= 1, `the fit's scale ${fitScale}`);
        // the picture's pixel under the pointer stays under it (a zoom past
        // the pane's height both ways: a picture shorter than the pane cannot scroll to hold it)
        const at0 = { x: fit.x + fit.width * 0.3, y: fit.y + fit.height * 0.6 };
        const under = async () => { const b = await boxOf(page); return { x: ((at0.x - b.x) / b.width) * 1200, y: ((at0.y - b.y) / b.height) * 800 }; };
        const before = await under();
        await page.mouse.move(at0.x, at0.y);
        await page.keyboard.down("Control");
        await page.mouse.wheel(0, -500);
        await page.keyboard.up("Control");
        await until(async () => (await scaleOf(page)) > fitScale * 1.05, { what: "Ctrl+wheel zoomed in" });
        await sleep(200);
        const after = await under();
        assert(Math.abs(after.x - before.x) < 12 && Math.abs(after.y - before.y) < 12, `the pixel under the pointer stays: ${JSON.stringify(before)} then ${JSON.stringify(after)}`);
        const wheeled = await scaleOf(page);
        await page.getByRole("button", { name: "Zoom in", exact: true }).click();
        await until(async () => /Zoom \d+%/.test(await page.locator(".statusPill").innerText().catch(() => "")), { what: "the zoom's readout" });
        await until(async () => (await scaleOf(page)) > wheeled, { what: "the button stepped in" });
        await page.getByRole("button", { name: "Fit to width", exact: true }).click();
        await until(async () => Math.abs((await scaleOf(page)) - fitScale) < 0.01, { what: "Fit restores the fit" });
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });

    let region = null, regionThread = null, pageThread = null, figHash = "";
    await step("viewers: a region drawn on the picture and commented on, and a thread on the page, reach open.json with their pictures within seconds", async () => {
      const ctx = await desktop({ viewport: { width: 1600, height: 900 } });
      const page = await openPage(ctx, at(ids["fig.png"]));
      try {
        const img = page.locator(".imgViewer img");
        await img.waitFor({ timeout: 20000 });
        await pictureLoaded(img, 1200);
        figHash = (await docOf(ids["fig.png"])).hash;
        const box = await boxOf(page);
        const drawn = await dragRegion(page, { x: box.x + box.width * 0.2, y: box.y + box.height * 0.2 }, { x: box.x + box.width * 0.5, y: box.y + box.height * 0.5 });
        assertEq(drawn, 1, "the marquee shows while the mouse drags");
        const tip = page.locator(".plainTip.imgRegionTip");
        await tip.waitFor();
        await tip.getByRole("button", { name: "Comment on this region", exact: true }).click();
        const fresh = page.locator(".imgViewer .commentMargin .commentCard.active .commentNew");
        await fresh.waitFor({ timeout: 10000 });
        await focused(field(fresh), "the new comment's field takes the focus");
        await page.keyboard.type("make the legend larger");
        await page.keyboard.press("Enter");
        region = await until(async () => (await childrenOf(ids["fig.png"])).find((b) => b.properties?.image_position) || null, { what: "the region block" });
        regionThread = await until(async () => (await threadsOf(ids["fig.png"])).find((th) => th.block_id === region.id), { what: "the region's thread" });
        await page.keyboard.press("Escape");
        const pos = region.properties.image_position;
        assertEq(JSON.stringify([pos.width, pos.height, pos.hash]), JSON.stringify([1200, 800, figHash]), "the region is in the picture's own pixels, on this version");
        assertEq(JSON.stringify(pos.rects), JSON.stringify([pos.boundingRect]), "one rectangle, its frame");
        const r = pos.boundingRect;
        assert([r.x1, r.y1, r.x2, r.y2].every(Number.isInteger), `whole pixels: ${JSON.stringify(r)}`);
        assert(Math.abs(r.x1 - 240) <= 6 && Math.abs(r.y1 - 160) <= 6 && Math.abs(r.x2 - 600) <= 6 && Math.abs(r.y2 - 400) <= 6, `where it was drawn: ${JSON.stringify(r)}`);
        // the card level with the region, and the crop in the notes
        await page.locator(`.commentCard[data-card-for="${region.id}"]`).waitFor();
        const look = await page.evaluate((id) => ({
          card: document.querySelector(`.commentCard[data-card-for="${id}"]`).getBoundingClientRect().top,
          region: document.querySelector(`.imgRegion[data-hl-id="${id}"]`).getBoundingClientRect().top,
        }), region.id);
        assert(Math.abs(look.card - look.region) <= 40, `the card is level with the region: card ${look.card}, region ${look.region}`);
        await until(() => page.locator(".blockAreaSnap:not(.blockAreaSnapPending)").first().evaluate((el) => el.src.startsWith("data:image/")).catch(() => false),
          { timeout: 10000, what: "the notes row shows the crop" });
        // a thread on the page itself: its button is in the Notes window, folded for a file page opened empty
        const folded = page.locator(".dockWindow.collapsed", { hasText: "Notes" });
        if (await folded.count()) await folded.click();
        await page.locator(".pageCommentBtn").click();
        const pop = page.locator(".commentPopover");
        await pop.waitFor();
        await focused(field(pop.locator(".commentNew")), "the page thread's field takes the focus");
        await page.keyboard.type("the colours are too light");
        await page.keyboard.press("Enter");
        pageThread = await until(async () => (await threadsOf(ids["fig.png"])).find((th) => th.block_id === ids["fig.png"]), { what: "the page's thread" });
        await page.keyboard.press("Escape");
        // the files: written by the hot pass, no sync asked for
        const doc = await until(() => {
          try { const d = openJson(); return d.entries?.length === 2 ? d : null; } catch { return null; }
        }, { timeout: 8000, what: "open.json with the two entries" });
        assert(doc.entries.every((e) => e.file === "figures/fig.png" && e.format === "image"),
          `both under the figure, a picture: ${JSON.stringify(doc.entries.map((e) => [e.file, e.format]))}`);
        const byId = Object.fromEntries(doc.entries.map((e) => [e.id, e]));
        const whole = byId[pageThread.id], part = byId[regionThread.id];
        assertEq(whole.kind, "file", "the page's thread is on the whole file");
        assertEq(part.kind, "region");
        assertEq(JSON.stringify(part.where.rect), JSON.stringify([r.x1, r.y1, r.x2, r.y2]), "the region's rectangle in the picture's pixels");
        assertEq(JSON.stringify(part.where.size), JSON.stringify([1200, 800]), "and the picture's size");
        assertEq(part.where.placed, "exact");
        await until(() => [whole, part].every((e) => e.picture && isJpeg(path.join(feedbackDir, e.picture))), { timeout: 8000, what: "each entry's picture written as a JPEG" });
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });

    await step("viewers: a rebuilt picture shows in the open view; the region stays, dashed, and open.json says it was drawn on an earlier version, with a before", async () => {
      const ctx = await desktop();
      const page = await openPage(ctx, at(ids["fig.png"]));
      try {
        const img = page.locator(".imgViewer img");
        await img.waitFor({ timeout: 20000 });
        await pictureLoaded(img, 1200);
        write(path.join(dir, "figures", "fig.png"), png(1000, 700));
        await user.api(`/api/folder-links/${link.id}/sync?wait=1`, { method: "POST" });
        await until(async () => { const d = await docOf(ids["fig.png"]); return d?.hash && d.hash !== figHash; }, { timeout: 30000, what: "the page's document is the new picture" });
        await pictureLoaded(img, 1000);
        const drawn = page.locator(`.imgRegion.earlier[data-hl-id="${region.id}"]`);
        await drawn.waitFor({ timeout: 10000 });
        assertEq(await drawn.getAttribute("title"), "Drawn on an earlier version of this picture");
        const entry = await until(() => {
          try { const e = openJson().entries.find((x) => x.id === regionThread.id); return e?.where?.placed === "earlier" ? e : null; } catch { return null; }
        }, { timeout: 15000, what: "the region's entry says earlier" });
        assert(entry.picture && isJpeg(path.join(feedbackDir, entry.picture)), "its crop of the new picture");
        assert(entry.before && isJpeg(path.join(feedbackDir, entry.before)), "and the crop as it was commented on");
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });

    await step("viewers: blob.bin opens as the file pane, its Download the same bytes and Show in folder a message to the shell; weights.ckpt is listed with neither", async () => {
      const ctx = await desktop();
      const page = await openPage(ctx, at(ids["blob.bin"]));
      try {
        const pane = page.locator(".filePane");
        await pane.waitFor({ timeout: 20000 });
        assertEq((await pane.locator(".filePaneName").innerText()).trim(), "blob.bin");
        const meta = (await pane.locator(".filePaneMeta").innerText()).trim();
        assert(/^File · \d+ KB$/.test(meta), `its format and size: ${meta}`);
        const href = await pane.locator("a[download]").getAttribute("href");
        assert(href, "a Download link");
        const got = await page.evaluate(async (u) => { const r = await fetch(u); return [r.status, Array.from(new Uint8Array(await r.arrayBuffer()))]; }, href);
        assertEq(got[0], 200, "the link serves the file");
        assert(Buffer.from(got[1]).equals(files["blob.bin"]), "Download gives the file's bytes");
        await pane.getByRole("button", { name: "Show in Explorer", exact: true }).click();
        await until(async () => (await posted(page)).some((m) => m.type === "reveal-on-disk"), { what: "the message went" });
        assertEq(JSON.stringify((await posted(page)).map(({ type, ws, page: p }) => ({ type, ws, page: p }))),
          JSON.stringify([{ type: "reveal-on-disk", ws: user.ws, page: ids["blob.bin"] }]), "Show in Explorer asks the shell");
        await page.goto(at(ids["weights.ckpt"]));
        await pane.waitFor({ timeout: 20000 });
        await until(async () => (await pane.locator(".filePaneName").innerText()).trim() === "weights.ckpt", { what: "the listed file's pane" });
        assertEq((await pane.locator(".filePaneHint").innerText()).trim(), LISTED);
        assertEq(await pane.locator("a[download]").count(), 0, "no Download for a listed file");
        assert((await pane.locator(".filePaneMeta").innerText()).includes("5.0 MB"), "its size from the listing");
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });

    await step("viewers: tone.wav plays in the audio player, read in ranges; clip.mp4 is a video that pauses when its pane closes", async () => {
      const ctx = await desktop();
      const ranges = [];
      ctx.on("response", (r) => { if (/\/api\/uploads\/[0-9a-f]+\.(wav|mp4)/.test(r.url()) && r.status() === 206) ranges.push(r.url()); });
      const page = await openPage(ctx, at(ids["tone.wav"]));
      try {
        const audio = page.locator(".mediaViewer audio");
        await audio.waitFor({ timeout: 20000 });
        assert((await audio.getAttribute("src")).includes((await docOf(ids["tone.wav"])).hash), "the player's src is the file");
        await audio.evaluate(async (el) => { el.muted = true; await el.play(); el.currentTime = 1; });
        await until(() => audio.evaluate((el) => !el.paused && el.currentTime > 0), { what: "it plays" });
        await until(() => ranges.some((u) => u.includes(".wav")), { what: "a range answered 206" });
        await page.goto(at(ids["clip.mp4"]));
        const video = page.locator(".mediaViewer video");
        await video.waitFor({ timeout: 20000 });
        assert((await video.getAttribute("src")).includes((await docOf(ids["clip.mp4"])).hash), "the video's src is the file");
        assert(await video.evaluate((el) => el.hasAttribute("playsinline")), "playsinline");
        await video.evaluate(async (el) => { el.muted = true; await el.play(); });
        await until(() => video.evaluate((el) => !el.paused), { what: "it plays" });
        await page.getByRole("button", { name: "Close the player", exact: true }).click();
        await until(() => video.evaluate((el) => el.paused), { what: "closing the pane pauses it" });
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });

    await step("viewers: the tab's glyph, the × and the View menu's window row say the viewer's word, never PDF; so does a phone's tab", async () => {
      const ctx = await desktop();
      const page = await openPage(ctx, at(ids["main.tex"]));
      try {
        const windowRow = async () => {
          await page.getByRole("button", { name: "View", exact: true }).click();
          const menu = page.locator(".menuPopover");
          await menu.waitFor();
          const items = (await menu.locator(".ctxMenuItem").allInnerTexts()).map((s) => s.trim());
          await page.keyboard.press("Escape");
          await menu.waitFor({ state: "detached" });
          return items;
        };
        // a tab of a synced folder's file wears the icon of its name's kind
        for (const [name, kind, word, close] of [["main.tex", "tex", "Text", "Close the file view"], ["fig.png", "image", "Picture", "Close the picture"],
          ["tone.wav", "audio", "Player", "Close the player"], ["blob.bin", "plain", "File", "Close the file view"]]) {
          await page.goto(at(ids[name]));
          await page.locator(`.tabStrip .tab svg.fileGlyph[data-kind="${kind}"]`).first().waitFor({ timeout: 20000 });
          const closeBtn = page.locator(".pdfCloseBtn");
          await closeBtn.waitFor();
          assertEq(await closeBtn.getAttribute("aria-label"), close, `${name}: the × names its pane`);
          const items = await windowRow();
          assert(items.includes(word) && !items.includes("PDF"), `${name}: the View menu's row says ${word}: ${items.join("|")}`);
        }
        assertNoProblems(page);
      } finally { await ctx.close(); }
      const phone = await user.context(browser, PHONE);
      const small = await openPage(phone, at(ids["fig.png"]));
      try {
        await small.waitForSelector(".app.phoneUI .phoneBottomBar");
        const tabs = async () => (await small.locator(".phoneTabBar .phoneTab").allInnerTexts()).map((s) => s.trim());
        await until(async () => (await tabs()).includes("Picture"), { what: "the phone tab says Picture" });
        assert(!(await tabs()).includes("PDF"), `no PDF tab: ${(await tabs()).join("|")}`);
        assertNoProblems(small);
      } finally { await phone.close(); }
    });

    await step("viewers: main.tex in a second tab group reads read-only; a press makes it live at the same line, a drag across its text does not", async () => {
      await user.api("/api/prefs/open-tabs", { method: "PUT", body: { value: [] } });
      const serverTabs = async () => ((await user.api("/api/prefs/open-tabs")).value || []).map((tab) => tab.title);
      const ctx = await desktop();
      const page = await openPage(ctx, at(ids["main.tex"]));
      try {
        await code(page).waitFor({ timeout: 20000 });
        await until(async () => (await serverTabs()).includes("main.tex"), { what: "the tab reached the server" });
        await page.goto(at(ids["data.json"]));
        await until(async () => (await page.locator(".topbar .tabStrip .tab").count()) === 2, { timeout: 15000, what: "both tabs" });
        await page.locator(".topbar .tabStrip .tab", { hasText: "main.tex" }).first().click({ button: "right" });
        await page.getByRole("menuitem", { name: "Split right" }).click();
        const pane = page.locator(".tabGroup.framed:not(.live) .pagePane");
        const read = code(pane);
        await read.waitFor({ timeout: 20000 });
        assertEq(await read.getAttribute("contenteditable"), "false", "read-only in the pane");
        assertEq(await read.evaluate((el) => el.isContentEditable), false, "the preview cannot insert text");
        assertEq(await pane.locator(".cm-activeLine, .cm-activeLineGutter, .docTextPosition").count(), 0, "no editing cues in the preview");
        assertEq(blockOf(page), ids["data.json"], "data.json stays live");
        // the pane scrolled to a line of the file
        await pane.locator(".docTextView .cm-scroller").evaluate((el) => { el.scrollTop = el.scrollHeight * 0.5; });
        await sleep(300);
        const line = await topLine(pane);
        assert(line > 20, `the pane scrolled to line ${line}`);
        // a drag across the text (in the view: the content's box is scrolled away) selects, and makes nothing live
        const box = await pane.locator(".docTextView .cm-scroller").boundingBox();
        await page.mouse.move(box.x + 80, box.y + 30);
        await page.mouse.down();
        await page.mouse.move(box.x + 250, box.y + 80, { steps: 8 });
        await page.mouse.up();
        await sleep(400);
        assertEq(blockOf(page), ids["data.json"], "a drag-selection leaves the live page as it was");
        // a press makes it live, at the same line
        await page.mouse.click(box.x + 80, box.y + 120);
        await until(() => blockOf(page) === ids["main.tex"], { what: "main.tex opens in the workbench" });
        const liveView = page.locator(".tabLiveHost");
        await code(liveView).waitFor({ timeout: 20000 });
        await until(async () => Math.abs((await topLine(liveView)) - line) <= 2, { timeout: 10000, what: `the same top line (${line})` });
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });

    await step("viewers: a share link of the picture's page shows the region and its card with no region tool, and a shared .tex reads in the code view through the share", async () => {
      const { token } = await user.api(`/api/share/${ids["fig.png"]}`, { method: "POST" });
      const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 } });
      const page = await openPage(ctx, `${server.base}/?share=${token}`);
      try {
        const img = page.locator(".imgViewer img");
        await img.waitFor({ timeout: 20000 });
        await pictureLoaded(img, 1000);
        assert((await img.getAttribute("src")).includes("share="), "read through the share token");
        await page.locator(`.imgRegion[data-hl-id="${region.id}"]`).waitFor();
        await page.locator(`.commentCard[data-card-for="${region.id}"]`).waitFor({ timeout: 10000 });
        const box = await boxOf(page);
        const drawn = await dragRegion(page, { x: box.x + box.width * 0.6, y: box.y + box.height * 0.6 }, { x: box.x + box.width * 0.85, y: box.y + box.height * 0.85 }, { draws: false });
        await sleep(300);
        assertEq(drawn + (await page.locator(".regionMarquee, .imgRegionTip").count()), 0, "a visitor draws no region");
        assertNoProblems(page);
      } finally { await ctx.close(); }
      const { token: texToken } = await user.api(`/api/share/${ids["main.tex"]}`, { method: "POST" });
      const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 860 } });
      const fetched = [];
      ctx2.on("request", (r) => { if (/\/api\/uploads\/[0-9a-f]+\.tex/.test(r.url())) fetched.push(r.url()); });
      const page2 = await openPage(ctx2, `${server.base}/?share=${texToken}`);
      try {
        await code(page2).waitFor({ timeout: 20000 });
        await until(async () => (await code(page2).innerText()).includes("documentclass"), { what: "the file's text" });
        assert(fetched.length && fetched.every((u) => u.includes("share=")), `the file read through the share: ${fetched.join(", ")}`);
        assertNoProblems(page2);
      } finally { await ctx2.close(); }
    });

    await step("viewers: on a phone the picture has no margin, a badge on the region opens its thread, and the strip's toggle lets a finger draw", async () => {
      const ctx = await user.context(browser, PHONE);
      const page = await openPage(ctx, at(ids["fig.png"]));
      try {
        await page.waitForSelector(".app.phoneUI .phoneBottomBar");
        const img = page.locator(".imgViewer img");
        await img.waitFor({ timeout: 20000 });
        await pictureLoaded(img, 1000);
        assertEq(await page.locator(".imgViewer .commentMargin").count(), 0, "no margin on a phone");
        const badge = page.locator(`.imgBox .pdfNoteBadge[data-hl-id="${region.id}"]`);
        await badge.waitFor();
        await badge.tap();
        const pop = page.locator(".commentPopover");
        await pop.waitFor();
        await pop.getByText("make the legend larger").waitFor();
        await page.keyboard.press("Escape");
        await pop.waitFor({ state: "detached" });
        // a finger alone pans; the strip's toggle arms the region drag
        const cdp = await page.context().newCDPSession(page);
        const finger = async (from, to) => {
          await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [from] });
          for (let i = 1; i <= 8; i++) {
            await cdp.send("Input.dispatchTouchEvent", { type: "touchMove",
              touchPoints: [{ x: Math.round(from.x + ((to.x - from.x) * i) / 8), y: Math.round(from.y + ((to.y - from.y) * i) / 8) }] });
            await sleep(16);
          }
          // held still before the lift: a lift mid-move is a fling, and the browser drops the tap that follows one
          await sleep(150);
          await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        };
        const corners = async () => {
          const b = await boxOf(page);
          return [{ x: Math.round(b.x + b.width * 0.55), y: Math.round(b.y + b.height * 0.55) }, { x: Math.round(b.x + b.width * 0.9), y: Math.round(b.y + b.height * 0.9) }];
        };
        await finger(...(await corners()));
        await sleep(300);
        assertEq(await page.locator(".imgRegionTip").count(), 0, "a finger alone draws nothing");
        // the finger on the toggle as the screen gets it (a locator's tap after the badge's sends no click)
        const toggle = await page.locator('[data-guide="viewer.selectMode"]').boundingBox();
        await page.touchscreen.tap(toggle.x + toggle.width / 2, toggle.y + toggle.height / 2);
        await page.locator(".imgBox.regionMode").waitFor();
        await finger(...(await corners()));
        await page.locator(".imgRegionTip").waitFor({ timeout: 5000 });
        await page.keyboard.press("Escape");
        await page.locator(".imgRegionTip").waitFor({ state: "detached" });
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });

    // These last steps write the disposable project. Verify what actually
    // reached the file, including during interrupted input and saves.
    const editorPage = async (ctx, { name = "main.tex", clock = false } = {}) => {
      const file = path.join(dir, name);
      const diskText = () => fs.readFileSync(file, "utf8");
      const textApi = "**/api/pages/" + ids[name] + "/text*";
      const page = await openPage(ctx);
      if (clock) await page.clock.install();
      await page.goto(at(ids[name]));
      const view = page.locator(".docTextView");
      const input = view.locator(".docTextContent[contenteditable=true]");
      await input.waitFor({ timeout: 15000 });
      await input.focus();
      await page.keyboard.press("Control+Home");
      return { page, view, input, file, diskText, textApi };
    };
    const button = (view, name) => view.getByRole("button", { name, exact: true });
    const replaceFirst = async (page, text) => {
      await page.keyboard.press("Control+Home");
      await page.keyboard.press("Shift+" + FIELD_END);
      await page.keyboard.insertText(text);
    };

    await step("viewers: the code editor's Help shows the file's save status and mode", async () => {
      const ctx = await desktop();
      try {
        const { page, view } = await editorPage(ctx);
        await button(view, "Help: Code editor").click();
        const topic = page.locator('.helpTopic[data-topic="code-editor"]');
        await topic.getByRole("heading", { name: "Edit and save a file" }).waitFor();
        await button(topic, "Show me").click();
        const card = page.locator('[data-guide-show="code-editor"] .guideCard');
        await card.getByText("Check whether your edits are saved").waitFor();
        await button(card, "Next").click();
        await card.getByText("Choose how to edit the file").waitFor();
        await button(card, "Done").click();
        await card.waitFor({ state: "detached" });
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });

    await step("viewers: an input method can pause or cancel, and Save writes only the committed text", async () => {
      const ctx = await desktop();
      const { page, view, diskText } = await editorPage(ctx, { clock: true });
      try {
        const initial = diskText(), writes = [];
        page.on("request", (r) => {
          if (r.method() === "PUT" && r.url().includes("/api/pages/") && r.url().includes("/text")) writes.push(r.postDataJSON().text);
        });
        const cdp = await ctx.newCDPSession(page);
        const compose = (text) => cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
        await compose("zhong");
        await until(async () => (await view.locator(".cm-activeLine").textContent()).startsWith("zhong"), { what: "the provisional word" });
        await page.clock.fastForward(2000);
        assertEq(writes.length, 0, "the idle timer did not publish the candidate");
        assertEq(diskText(), initial);
        await compose("");
        await view.locator(".ec-status[data-kind=saved]").waitFor();
        await compose("zhongwen");
        await cdp.send("Input.insertText", { text: "中文" });
        await page.keyboard.press("ControlOrMeta+s");
        await until(() => diskText() === "中文" + initial, { what: "the explicit save" });
        await view.locator(".ec-status[data-kind=saved]").waitFor();
        assertEq(JSON.stringify(writes), JSON.stringify([diskText()]), "only the final input was sent");
        await cdp.detach();
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });

    await step("viewers: a disk conflict never overwrites a newer version, and comparison survives editing and Escape", async () => {
      const ctx = await desktop({ viewport: { width: 475, height: 780 } });
      const { page, view, input, file, diskText, textApi } = await editorPage(ctx);
      const original = diskText();
      let writes = 0, delayCheck = false, checking = false, changeOnCheck = false, unblock;
      const gate = new Promise((release) => { unblock = release; });
      try {
        assertEq(await view.locator(".cm-line").first().textContent(), original.split("\n")[0],
          "the editor reopens on the saved revision even if an older preview was fetched");
        await page.route(textApi, async (route) => {
          if (route.request().method() === "PUT" && ++writes === 1) write(file, original.replace(/^[^\n]*/, "% on disk"));
          // The folder's watcher reads the file too: wait for a read while Apply is busy.
          if (changeOnCheck && route.request().method() === "GET" && await view.locator(".docTextCompare [aria-busy=true]").count()) {
            changeOnCheck = false;
            write(file, original.replace(/^[^\n]*/, "% a newer disk version"));
          }
          if (delayCheck && route.request().method() === "GET") {
            delayCheck = false;
            const response = await route.fetch();
            checking = true;
            await gate;
            await route.fulfill({ response });
            return;
          }
          await route.continue();
        });
        await replaceFirst(page, "% local version");
        await page.keyboard.press("ControlOrMeta+s");
        const compare = button(view, "Compare");
        await compare.waitFor();
        await button(view, "Help: Code editor").click();
        const recovery = page.getByRole("heading", { name: "Resolve a conflict or recover a draft" });
        await until(() => recovery.evaluate((el) => {
          const r = el.getBoundingClientRect(), body = el.closest(".helpBody").getBoundingClientRect();
          return r.top >= body.top && r.bottom <= body.bottom;
        }), { what: "Help opens at the conflict steps" });
        await page.keyboard.press("Escape");
        await recovery.waitFor({ state: "detached" });
        await compare.click();
        const panel = view.locator(".docTextCompare");
        await panel.locator(".ec-cmp__code", { hasText: "% on disk" }).waitFor();
        assert(await view.evaluate((el) => el.scrollWidth <= el.clientWidth), "no horizontal spill in a narrow pane");
        await page.keyboard.press("Escape");
        await panel.waitFor({ state: "detached" });
        await focused(input, "closing the comparison returns to the editor");
        await page.keyboard.insertText("!");
        await page.keyboard.press("ControlOrMeta+s");
        await panel.locator(".ec-cmp__code", { hasText: "% local version!" }).waitFor();
        assertEq(writes, 1, "Save cannot bypass the comparison");
        const apply = button(panel, "Apply choices");
        assert(await apply.isDisabled(), "each difference needs a choice");
        await panel.locator(".ec-cmp__hunk").focus();
        await page.keyboard.press("2");
        delayCheck = true;
        await page.keyboard.press("ControlOrMeta+Enter");
        await until(() => checking, { what: "the choice of the disk version is being checked" });
        await button(panel, "Close comparison").click();
        await focused(input, "closing during Apply returns to the file");
        await page.keyboard.press("ControlOrMeta+s");
        await panel.locator(".ec-cmp__code", { hasText: "% local version!" }).waitFor();
        unblock();
        await button(panel, "Keep yours").click();
        // Change the file during Apply's read. Writing before the choice
        // lets the watcher show the new version before we choose against it.
        changeOnCheck = true;
        await apply.click();
        await panel.locator(".ec-cmp__code", { hasText: "% a newer disk version" }).waitFor();
        assert(await apply.isDisabled(), "a new version clears older choices");
        assertEq(writes, 1, "no write against a revision the person did not compare");
        assert(diskText().startsWith("% a newer disk version\n"), "the latest disk text still stands");
        await panel.locator(".ec-cmp__hunk").focus();
        await page.keyboard.press("1");
        await page.keyboard.press("ControlOrMeta+Enter");
        await until(() => diskText() === original.replace(/^[^\n]*/, "% local version!"), { what: "the chosen version on disk" });
        await view.locator(".ec-status[data-kind=saved]").waitFor();
        await focused(input, "a successful Apply returns the keyboard to the file");
        assertEq(writes, 2);
        assertNoProblems(page, [/PUT \/api\/pages\/[^/]+\/text.* -> 409$/]);
      } finally { unblock(); await ctx.close(); }
    });

    await step("viewers: compare two conflicts in a short narrow window, including an emoji after column 900", async () => {
      const ctx = await desktop();
      const { page, view, input, file, diskText, textApi } = await editorPage(ctx);
      const original = diskText().split("\n");
      const version = (emoji, section) => {
        const lines = original.slice();
        lines[0] = "% " + "x".repeat(900) + emoji;
        lines[4] = section;
        return lines.join("\n");
      };
      let writes = 0, checking = false, blockCheck = false, unblock;
      const gate = new Promise((release) => { unblock = release; });
      try {
        await page.route(textApi, async (route) => {
          if (route.request().method() === "PUT" && ++writes === 1) write(file, version("😁", "% disk section"));
          if (blockCheck && route.request().method() === "GET") { checking = true; await gate; }
          await route.continue();
        });
        await page.keyboard.press("ControlOrMeta+a");
        await page.keyboard.insertText(version("😀", "% local section"));
        await page.keyboard.press("ControlOrMeta+s");
        await button(view, "Compare").click();
        const panel = view.locator(".docTextCompare");
        const hunk = panel.locator(".ec-cmp__hunk");
        const first = panel.locator(".ec-cmp__block").first();
        await panel.getByText("Difference 1 of 2", { exact: true }).first().waitFor();
        assertEq(await first.locator("mark").innerText(), "😀", "a change sharing the high surrogate is visible as a whole emoji");
        await first.getByRole("button", { name: /^Show full line/ }).click();
        assertEq(await first.locator(".ec-cmp__code").textContent(), version("😀", "").split("\n")[0]);
        await page.setViewportSize({ width: 320, height: 440 });
        await hunk.focus();
        await until(() => view.evaluate((el) => {
          const rect = (sel) => el.querySelector(sel).getBoundingClientRect();
          const comparison = el.querySelector(".ec-compare"), diff = rect(".ec-cmp__hunk");
          return el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight + 1 &&
            comparison.scrollHeight <= comparison.clientHeight + 1 && comparison.scrollTop === 0 &&
            rect(".ec-cmp__actions").bottom <= diff.top && rect(".docTextHost").height >= 60 && diff.height >= 90;
        }), { what: "a scrollable difference fits under the controls alongside a usable editor" });
        await panel.locator(".ec-choice").last().focus();
        assert(await hunk.evaluate((el) => el.scrollTop > 0 && el.parentElement.scrollTop === 0), "only the difference scrolls");
        await page.keyboard.press("Escape");
        await focused(input, "Escape gives the file focus");
        await until(() => input.evaluate((el) => {
          const caret = el.querySelector(".cm-activeLine")?.getBoundingClientRect();
          const viewport = el.closest(".cm-scroller").getBoundingClientRect();
          return caret && caret.top >= viewport.top && caret.bottom <= viewport.bottom;
        }), { what: "closing the comparison after resizing reveals the caret at the end of the file" });
        await page.keyboard.press("ControlOrMeta+s");
        await hunk.focus();
        await page.keyboard.press("1");
        await panel.locator(".ec-cmp__code", { hasText: "% disk section" }).waitFor();
        assert(await button(panel, "Apply choices").isDisabled(), "a single decision cannot cover both changes");
        await page.keyboard.press("Shift+F7");
        await panel.locator(".ec-choice[aria-pressed=true]").waitFor();
        await page.keyboard.press("F7");
        await page.keyboard.press("2");
        blockCheck = true;
        await page.keyboard.press("ControlOrMeta+Enter");
        await until(() => checking, { what: "Apply is checking the disk" });
        await button(view, "Find").click();
        const find = view.locator(".ec-find__input");
        await focused(find, "moved to Find during Apply");
        unblock();
        await until(() => diskText() === version("😀", "% disk section"), { what: "one choice from each side on disk" });
        await view.locator(".ec-status[data-kind=saved]").waitFor();
        await focused(find, "the delayed answer leaves focus in Find");
        assertEq(writes, 2, "just the refused write and the final choice");
        assertNoProblems(page, [/PUT \/api\/pages\/[^/]+\/text.* -> 409$/]);
      } finally { unblock(); await ctx.close(); }
    });

    for (const [name, added, typed] of [
      ["main.tex", "% Added elsewhere\n", "% Local tail\n"],
      ["plot.py", "# Added elsewhere\n", "print(label())\n"],
      ["data.txt", "Added elsewhere\n", "Local tail\n"],
    ]) {
      await step("viewers: undo after a disjoint disk insertion removes only the local typing in " + name, async () => {
        const ctx = await desktop();
        const { page, view, input, file, diskText, textApi } = await editorPage(ctx, { name });
        const incoming = added + diskText();
        let writes = 0;
        try {
          if (name === "plot.py") await input.locator(".hljs-keyword", { hasText: "return" }).waitFor({ timeout: 20000 });
          if (name !== "main.tex") {
            assertEq(await button(view, "Render math and formatting").count(), 0, "dollar signs stay literal in Python and plain text");
            await page.keyboard.press("ControlOrMeta+f");
            await view.locator(".docFindRow input").fill("$x$");
            await input.locator(".cm-searchMatch-selected", { hasText: "$x$" }).waitFor();
            await page.keyboard.press("Escape");
            await focused(input, "leaving Find returns to the code");
          }
          await page.route(textApi, async (route) => {
            if (route.request().method() === "PUT" && ++writes === 1) write(file, incoming);
            await route.continue();
          });
          await page.keyboard.press("Control+End");
          await page.keyboard.insertText(typed);
          await page.keyboard.press("ControlOrMeta+s");
          await until(() => diskText() === incoming + typed, { what: "the merged text on disk" });
          await view.locator(".ec-status[data-kind=saved]").waitFor();
          await page.keyboard.press("ControlOrMeta+z");
          await page.keyboard.press("ControlOrMeta+s");
          await until(() => diskText() === incoming, { what: "undo preserves the incoming line" });
          await view.locator(".ec-status[data-kind=saved]").waitFor();
          assertNoProblems(page, [/PUT \/api\/pages\/[^/]+\/text.* -> 409$/]);
        } finally { await ctx.close(); }
      });
    }

    await step("viewers: a refused edit belongs to its live window and is recoverable only after it closes", async () => {
      const ctx = await desktop();
      try {
        const first = await editorPage(ctx);
        const { diskText, textApi } = first;
        const original = diskText();
        let refusals = 0;
        await first.page.route(textApi, (route) => route.request().method() === "PUT"
          ? route.fulfill({ status: 400, json: { detail: "Cannot write this file now.", reason: "untrackable" } }).then(() => { refusals++; })
          : route.continue());
        await first.page.keyboard.insertText("unsaved ");
        await first.page.keyboard.press("ControlOrMeta+s");
        await first.view.getByText("Cannot write this file now.", { exact: true }).waitFor();
        assertEq(diskText(), original);
        const second = await editorPage(ctx);
        assertEq(await button(second.view, "Restore unsaved edits").count(), 0, "a live window still holds its draft");
        await second.page.keyboard.press("Control+End");
        await second.page.keyboard.insertText("% written in another window\n");
        await second.page.keyboard.press("ControlOrMeta+s");
        await until(() => diskText() === original + "% written in another window\n", { what: "the other window's edit" });
        await second.view.locator(".ec-status[data-kind=saved]").waitFor();
        assertNoProblems(second.page);
        await second.page.close();
        // The first window takes in that save and sends its typing again,
        // refused again. It closes once that answer is in: a page's close
        // drops its routes first (harness.mjs openPage), so a PUT sent in
        // between would write the draft to the file.
        await until(() => refusals >= 2, { what: "the first window's typing refused again over the other's save" });
        assertNoProblems(first.page, [/PUT \/api\/pages\/[^/]+\/text.* -> 400$/]);
        await first.page.close();
        const next = await editorPage(ctx);
        await button(next.view, "Discard").click();
        await focused(button(next.view, "Keep"), "discard defaults to keeping the draft");
        await next.page.keyboard.press("Escape");
        await focused(button(next.view, "Discard"), "cancelling returns focus");
        await button(next.view, "Compare").click();
        await button(next.view, "Use draft").waitFor();
        assertEq(diskText(), original + "% written in another window\n", "preview and cancelling discard do not write");
        await next.page.keyboard.press("Escape");
        await button(next.view, "Restore unsaved edits").click();
        await next.input.focus();
        await next.page.keyboard.press("ControlOrMeta+z");
        await next.view.locator(".ec-status[data-kind=saved]").waitFor();
        await next.page.keyboard.press("ControlOrMeta+Shift+z");
        await next.view.locator(".ec-status[data-kind=pending]").waitFor();
        await next.page.keyboard.press("ControlOrMeta+s");
        await until(() => diskText() === "unsaved " + original + "% written in another window\n", { what: "both windows' text on disk" });
        await next.view.locator(".ec-status[data-kind=saved]").waitFor();
        const drafts = await next.page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("gamma-text-draft:")));
        assertEq(drafts.length, 0, "no stale draft after the acknowledged restore");
        assertNoProblems(next.page);
      } finally { await ctx.close(); }
    });

    await step("viewers: review actions leave the file name readable, Undo reopens a rejected deletion and Redo restores the line once", async () => {
      const ctx = await desktop({ viewport: { width: 641, height: 760 } });
      const reviewing = (value) => user.api("/api/prefs/file-review", { method: "PUT", body: { value } });
      await reviewing(true);
      try {
        const { page, view, input, diskText } = await editorPage(ctx);
        const original = diskText();
        const deleted = original.slice(original.indexOf("\n") + 1);
        await page.keyboard.press("Shift+ArrowDown");
        await page.keyboard.press("Backspace");
        await page.keyboard.press("ControlOrMeta+s");
        const strip = view.locator(".docReviewStrip");
        await strip.waitFor();
        await view.locator(".ec-status[data-kind=saved]").waitFor();
        assertEq(diskText(), deleted);
        for (const width of [641, 320, 1140]) {
          await page.setViewportSize({ width, height: 760 });
          await until(() => view.evaluate((el) => {
            const name = el.querySelector(".ec-header__name-text");
            const review = el.querySelector(".docReviewStrip").getBoundingClientRect();
            const tools = el.querySelector(".ec-header__actions").getBoundingClientRect();
            return name.scrollWidth <= name.clientWidth && el.scrollWidth <= el.clientWidth &&
              (tools.right <= review.left || tools.bottom <= review.top);
          }), { what: `the name and review actions fit at ${width}px` });
        }
        const firstLine = input.locator(".cm-line").first();
        const restored = async (action) => {
          await strip.waitFor({ state: "detached" });
          await until(async () => diskText() === original && await firstLine.textContent() === original.split("\n")[0],
            { what: `${action} restores the original line in the file and editor` });
          await view.locator(".ec-status[data-kind=saved]").waitFor();
        };
        await button(strip, "Reject all").click();
        await restored("Reject");
        // Undo takes back the decision, not the Backspace that made the suggestion.
        await input.focus();
        await page.keyboard.press("ControlOrMeta+z");
        await view.locator(".docDiffHunk").waitFor();
        // The line is back before the Undo has read the page again, and the keys
        // do nothing until it has: its notice is its end.
        await page.locator(".statusPill", { hasText: "Undone: rejecting the suggestion." }).waitFor();
        await until(() => diskText() === deleted, { what: "Undo reopens the deletion on disk" });
        await page.keyboard.press("ControlOrMeta+Shift+z");
        await restored("Redo");
        assertNoProblems(page);
      } finally { await ctx.close(); await reviewing(false); }
    });
  } finally {
    await server.stop();
    fs.rmSync(disk, { recursive: true, force: true });
  }
}
