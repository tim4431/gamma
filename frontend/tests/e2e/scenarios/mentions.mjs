import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { Account, ROOT, Server, fakeAiModels, wanted } from "../harness.mjs";

export async function mentionScenarios(env) {
  const { server, browser, step, openPage, assert, assertEq, assertNoProblems, until, makePdf } = env;
  if (!wanted("mentions")) return;
  await server.manage("create-user", "mentions-user", "mentions-pw");
  const user = await new Account(server, "mentions-user", "mentions-pw").login();
  const papers = [];
  for (const title of ["Cavity readout", "Cavity sensors", "Quantum correction", "Atomic clocks", "Photon counting", "Spin transport", "Thermal noise"]) {
    papers.push(await user.api("/api/blocks", { method: "POST", body: {
      parent_id: "root", content: title, properties: { meta: { authors: ["Ada One"], year: "2024" } },
    } }));
  }
  const setup = async (opts, pageId = papers[2].id) => {
    const ctx = await user.context(browser, opts);
    await fakeAiModels(ctx);
    await ctx.addInitScript(() => localStorage.setItem("gamma-ai-login-check", "off"));
    const page = await openPage(ctx, `${server.base}/?page=${pageId}&ws=${user.ws}`);
    const requests = [];
    await page.route("**/api/ai/chat", async (route) => {
      requests.push(route.request().postDataJSON());
      await route.fulfill({ contentType: "application/x-ndjson", body: '{"delta":"References received."}\n' });
    });
    const input = page.getByRole("combobox", { name: "Message AI" });
    await input.waitFor();
    await page.waitForLoadState("networkidle");
    return { ctx, page, input, requests };
  };

  await step("mentions: flat references fit long titles and open their paper", async () => {
    const title = "Real-time quantum error correction beyond break-even";
    const source = await user.api("/api/pages", { method: "POST", body: { title: "Reference style check" } });
    const paper = await user.api("/api/blocks", { method: "POST", body: { parent_id: "root", content: title } });
    const { ctx, page, input, requests } = await setup({}, source.id);
    try {
      await input.fill("@Real-time quantum");
      await page.getByRole("option", { name: new RegExp(title) }).click();
      await input.press("Enter");
      await until(() => requests.length === 1);
      // the sent message's pill for the page (chat/paperMentions.js sentChips), a button
      const reference = page.locator(".chatBubble.user .chatMsgPdfs button.chatPdfChip").last();
      await reference.waitFor();
      for (const selector of [".chatReferenceChip", ".chatReferenceChip .crumbBtn", ".chatBubble.user .chatMsgPdfs button.chatPdfChip"]) {
        const fits = await page.locator(selector).last().evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
        assert(fits, `${selector} truncates long titles without overflowing`);
      }
      if (process.env.GAMMA_MENTIONS_SCREENSHOT) await page.locator(".chatPanel").screenshot({ path: `${process.env.GAMMA_MENTIONS_SCREENSHOT}.png` });
      await page.getByRole("button", { name: `Remove ${title} from context` }).click();
      assertEq(await page.locator(".chatReferenceChip").count(), 0);
      await reference.focus();
      await page.keyboard.press("Enter");
      await until(() => new URL(page.url()).searchParams.get("block") === paper.id);
      assertNoProblems(page);
    } finally { await ctx.close(); }
  });

  await step("mentions: typing in a note leaves the cursor chip's formulas as they are, not typeset again per key (#194)", async () => {
    const notes = await user.api("/api/pages", { method: "POST", body: { title: "Chip math" } });
    const text = "Knudsen $\\mathrm{Kn}=\\lambda/L$ and $\\tau_c$ here.";
    await user.api(`/api/pages/${notes.id}/ops`, { method: "POST", body: { client: "e2e", ops: [
      { op: "insert", id: "chipMath", parent: notes.id, position: "a0", content: text }] } });
    const { ctx, page } = await setup({}, notes.id);
    try {
      const body = page.locator('.blockRowWrap[data-block-id="chipMath"] .blockBody');
      await body.waitFor();
      await body.click({ position: { x: 8, y: 8 } });
      await page.waitForSelector(".blockEditorCm .cm-content", { timeout: 5000 });
      const chip = page.locator(".chatSelChip.isCursor");
      await chip.locator(".chatSelChipMath").nth(1).waitFor({ timeout: 5000 });
      await page.keyboard.press("End");
      await page.evaluate(() => {
        window.__katexAdded = 0;
        new MutationObserver((records) => {
          for (const r of records) for (const n of r.addedNodes) {
            if (n.nodeType === 1 && !n.closest(".blockEditorCm") && (n.matches(".katex") || n.querySelector(".katex"))) window.__katexAdded++;
          }
        }).observe(document.body, { childList: true, subtree: true });
      });
      await page.keyboard.type(" more", { delay: 40 });
      await until(async () => (await chip.textContent()).includes("here. more"), { what: "the chip follows the typing" });
      assertEq(await page.evaluate(() => window.__katexAdded), 0, "no formula outside the editor typeset again while typing");
      assertNoProblems(page);
    } finally { await ctx.close(); }
  });

  await step("mentions: clearing a reference returns the composer to one line", async () => {
    const { ctx, page, input } = await setup();
    try {
      await input.fill("@Cavity readout");
      await page.getByRole("option", { name: /Cavity readout/ }).click();
      await input.fill("A question\nwith several lines\nabout the paper");
      const expanded = (await input.boundingBox()).height;
      await input.fill("");
      await page.getByRole("button", { name: "Remove Cavity readout from context" }).click();
      const size = await input.evaluate((el) => {
        const css = getComputedStyle(el);
        return { height: el.getBoundingClientRect().height,
          oneLine: parseFloat(css.lineHeight) + parseFloat(css.paddingTop) + parseFloat(css.paddingBottom)
            + parseFloat(css.borderTopWidth) + parseFloat(css.borderBottomWidth) };
      });
      assert(expanded > size.oneLine * 1.5, "actual multiline text still expands");
      assert(size.height <= size.oneLine + 1, `empty composer should be one line: ${JSON.stringify(size)}`);
      assertNoProblems(page);
    } finally { await ctx.close(); }
  });

  await step("mentions: keyboard search, context persistence, removal, and replay", async () => {
    const { ctx, page, input, requests } = await setup();
    try {
      assert((await input.getAttribute("placeholder")).includes("@"));
      await input.fill("Compare @cavtiy readout");
      await page.getByRole("option", { name: /Cavity readout/ }).waitFor();
      assert((await page.getByRole("option").first().innerText()).includes("Ada One"));
      await input.press("Enter");
      assertEq(requests.length, 0, "choosing a mention does not send the message");
      assertEq(await input.inputValue(), "Compare @“Cavity readout” ");
      await input.press("Enter");
      await until(() => requests.length === 1);
      assertEq(requests[0].pages.join(","), [papers[2].id, papers[0].id].join(","));
      assertEq(requests[0].attach_pdf, false, "notes pages are not PDF attachments");
      await until(async () => (await user.api(`/api/chats/${papers[2].id}`)).messages?.length === 2);
      await page.reload();
      await page.getByRole("button", { name: "Remove Cavity readout from context" }).waitFor();
      await input.fill("What about the methods?");
      await input.press("Enter");
      await until(() => requests.length === 2);
      assert(requests[1].pages.includes(papers[0].id), "follow-up retains the reference");
      await page.getByRole("button", { name: "Remove Cavity readout from context" }).click();
      await input.fill("Only the open paper now");
      await input.press("Enter");
      await until(() => requests.length === 3);
      assertEq(requests[2].pages.length, 0);
      await page.locator(".chatBubbleRow.user").first().hover(); // a message's tools show with its row
      await page.getByTitle("Edit and re-send (removes later messages)").first().click();
      await page.locator(".chatEditTextarea").fill("Compare the results again");
      await page.locator(".chatEditTextarea").press("Enter");
      await until(() => requests.length === 4);
      assert(requests[3].pages.includes(papers[0].id), "editing reuses that message's references");
      assertEq(requests[3].history.length, 0);
      assertNoProblems(page);
    } finally { await ctx.close(); }
  });

  await step("mentions: dismissal, empty results sending as typed, duplicate references, and six-page limit", async () => {
    // What it sends would leave its six references on the conversation for the steps after.
    const before = (await user.api(`/api/chats/${papers[2].id}`)).messages || [];
    // From an empty conversation: the step before left a reply of the same
    // words, which the wait for this message's reply found instead (or, its
    // reply drawn already, found beside it).
    await user.api(`/api/chats/${papers[2].id}`, { method: "PUT", body: { messages: [] } });
    const { ctx, page, input, requests } = await setup();
    try {
      await input.fill("@cavity");
      await page.getByRole("listbox", { name: "Library pages" }).waitFor();
      await input.press("Escape");
      await input.press("End");
      await input.press("Space");
      assertEq(await page.getByRole("listbox").count(), 0, "Escape stays dismissed while continuing prose");
      await input.fill("");
      await input.fill("@no-such-paper-xyz");
      await page.getByText("No matching pages.", { exact: true }).waitFor();
      // With no row to pick, Enter is the field's own: the text goes as typed (chat/ComposerPicker.jsx).
      await input.press("Enter");
      await until(() => requests.length === 1);
      assertEq(requests[0].prompt, "@no-such-paper-xyz", "a picker with no row sends the text as typed");
      await page.locator(".chatBubble.ai", { hasText: "References received." }).waitFor();
      await until(async () => !(await page.getByRole("button", { name: "Stop generating", exact: true }).count()), { what: "the reply ends" });
      for (const paper of papers.slice(0, 6)) {
        await input.fill(`@${paper.content}`);
        await page.getByRole("option", { name: new RegExp(paper.content) }).click();
      }
      assertEq(await page.locator(".chatReferenceChip").count(), 6);
      await input.fill("@Thermal noise");
      const disabled = page.getByRole("option", { name: /Thermal noise/ });
      assertEq(await disabled.getAttribute("aria-disabled"), "true");
      await input.press("Enter");
      assertEq(requests.length, 1, "a listed row that cannot be added takes Enter: nothing is sent");
      await input.fill("@Cavity readout");
      await input.press("Tab");
      assertEq(await page.locator(".chatReferenceChip").count(), 6);
      assertEq(await input.inputValue(), "@“Cavity readout” ");
      assertNoProblems(page);
    } finally {
      await ctx.close();
      await user.api(`/api/chats/${papers[2].id}`, { method: "PUT", body: { messages: before } });
    }
  });

  await step("mentions: the picker lists and ranks like quick open — recents first, a label matches", async () => {
    await user.file(papers[3].id, { labels: ["horlogerie"] });
    const { ctx, page, input } = await setup();
    try {
      // Nothing typed after the @: the recents under their heading, the open page first.
      await input.fill("@");
      const list = page.getByRole("listbox", { name: "Library pages" });
      await list.waitFor();
      assertEq(await list.locator(".quickOpenSection").first().textContent(), "Recent", "the recents lead an empty query");
      assertEq(await list.getByRole("option").first().locator(".quickOpenTag").textContent(), "Current", "the open page is tagged");
      // A label matches like a title, typos included ("horlogerie" is only a label).
      await input.fill("@horlogeire");
      const rows = list.getByRole("option");
      await until(async () => (await rows.count()) === 1, { what: "the label's page alone" });
      assertEq(await rows.locator(".labelTagBadge").textContent(), "horlogerie", "the row shows its label");
      await input.press("Enter");
      assertEq(await input.inputValue(), "@“Atomic clocks” ");
      // The exact characters a title matched on are marked.
      await input.fill("@cavity read");
      await until(async () => (await rows.first().locator("mark").allTextContents()).join("").replace(" ", "") === "Cavityread",
        { what: "the matches are marked" });
      assertNoProblems(page);
    } finally { await ctx.close(); }
  });

  await step("mentions: touch selection keeps the picker visible until a paper is chosen", async () => {
    const { ctx, page, input } = await setup({ hasTouch: true });
    try {
      await input.fill("@cavity sensors");
      await page.getByRole("option", { name: /Cavity sensors/ }).waitFor();
      await page.getByRole("option", { name: /Cavity sensors/ }).tap();
      assertEq(await input.inputValue(), "@“Cavity sensors” ");
      await page.getByRole("button", { name: "Remove Cavity sensors from context" }).waitFor();
      assertNoProblems(page);
    } finally { await ctx.close(); }
  });

  await step("mentions: PDF receipts include the open paper and persist across reload", async () => {
    const pdfs = [];
    for (const title of ["Current PDF", "Reference PDF"]) {
      const upload = await user.upload("/api/uploads", makePdf([[title]]), `${title}.pdf`, "application/pdf");
      const paper = await user.api(`/api/blocks/by-doc/${upload.doc_id}`, { method: "POST", body: {
        default_title: title, source_url: upload.source_url,
      } });
      pdfs.push({ id: paper.id, doc: upload.doc_id, title });
    }
    const { ctx, page, input, requests } = await setup({}, pdfs[0].id);
    try {
      await input.fill("@Reference PDF");
      await page.getByRole("option", { name: /Reference PDF/ }).click();
      await input.fill("Compare with @Cavity sensors");
      await page.getByRole("option", { name: /Cavity sensors/ }).click();
      await input.press("Enter");
      await until(() => requests.length === 1);
      assertEq(requests[0].attach_pdf, true);
      let saved;
      await until(async () => {
        saved = await user.api(`/api/chats/${pdfs[0].id}`);
        return saved.messages?.length === 2;
      });
      assertEq(saved.messages[0].pdfs.join(","), pdfs.map((p) => p.title).join(","));
      assertEq(saved.messages[0].pdfDocs.join(","), pdfs.map((p) => p.doc).join(","));
      await page.reload();
      await page.getByRole("button", { name: "Remove Reference PDF from context" }).waitFor();
      await input.fill("A follow-up");
      await input.press("Enter");
      await until(() => requests.length === 2);
      assertEq(requests[1].attach_pdf, true, "after a reload the PDFs keep going, as the last message sent them");
      assert(requests[1].pages.includes(pdfs[1].id));
      // Switched off, a message goes without them, and a reload keeps it so.
      await until(async () => (await user.api(`/api/chats/${pdfs[0].id}`)).messages?.length === 4);
      await page.getByRole("button", { name: "PDF", exact: true }).click();
      await input.fill("Text only now");
      await input.press("Enter");
      await until(() => requests.length === 3);
      assertEq(requests[2].attach_pdf, false);
      await until(async () => (await user.api(`/api/chats/${pdfs[0].id}`)).messages?.length === 6);
      await page.reload();
      await page.getByRole("button", { name: "Remove Reference PDF from context" }).waitFor();
      await input.fill("Still text");
      await input.press("Enter");
      await until(() => requests.length === 4);
      assertEq(requests[3].attach_pdf, false, "a reload keeps the switch as the last message left it");
      assertNoProblems(page);
    } finally { await ctx.close(); }
  });

  await step("mentions: selected note text rides with the message as its exact source range", async () => {
    // The same sentence twice, the second one bold: the selection must name
    // the SECOND one's range in the markdown, not rendered text.
    const src = "Noise is low. **Noise is low.** End.";
    const notes = await user.api("/api/pages", { method: "POST", body: { title: "Selection check" } });
    const block = await user.api("/api/blocks", { method: "POST", body: { parent_id: notes.id, content: src } });
    const { ctx, page, input, requests } = await setup({}, notes.id);
    try {
      const rendered = page.locator(`[data-block-id="${block.id}"] .blockRendered`);
      await rendered.waitFor();
      // Ctrl+drag across the bold sentence on the rendered view → a Note chip.
      const span = await rendered.locator("strong").evaluate((el) => {
        const r = document.createRange(), t = el.firstChild;
        r.setStart(t, 0); r.setEnd(t, 1);
        const a = r.getBoundingClientRect();
        r.setStart(t, t.data.length - 1); r.setEnd(t, t.data.length);
        const b = r.getBoundingClientRect();
        return { x0: a.left + 1, x1: b.right - 1, y: (a.top + a.bottom) / 2 };
      });
      await page.keyboard.down("ControlOrMeta");
      await page.mouse.move(span.x0, span.y);
      await page.mouse.down();
      await page.mouse.move(span.x1, span.y, { steps: 5 });
      await page.mouse.up();
      await page.keyboard.up("ControlOrMeta");
      const noteChip = page.locator(".chatSelChips .isNote");
      await noteChip.waitFor({ timeout: 5000 });
      // Chips say what they are in words; one the user attached is solid.
      await noteChip.getByText("Selected note text", { exact: true }).waitFor();
      assert(!await noteChip.evaluate((el) => el.classList.contains("auto")), "an attached passage keeps a solid border");
      assertEq(await page.locator(".blockEditorCm").count(), 0, "a Ctrl+drag never opens the editor");

      // A plain drag opens the editor and keeps selecting in the raw source:
      // from the start of "End." to past the line's end.
      const end = await rendered.evaluate((el) => {
        const t = el.querySelector("p").lastChild;
        const r = document.createRange();
        r.setStart(t, t.data.indexOf("End")); r.setEnd(t, t.data.indexOf("End") + 1);
        const a = r.getBoundingClientRect();
        return { x: a.left + 1, y: (a.top + a.bottom) / 2, right: el.getBoundingClientRect().right - 4 };
      });
      await page.mouse.move(end.x, end.y);
      await page.mouse.down();
      await page.waitForSelector(".blockEditorCm .cm-content", { timeout: 5000 });
      await page.mouse.move(end.right, end.y, { steps: 5 });
      await page.mouse.up();
      // The cursor block's chip turns into a Selection chip holding just the
      // selection, dashed: nobody attached it, it rides along with the cursor.
      const selChip = page.locator(".chatSelChips .isCursor").filter({ hasText: "Selection in this note" });
      await selChip.waitFor({ timeout: 5000 });
      assert(await selChip.evaluate((el) => el.classList.contains("auto")), "the cursor's selection is marked automatic");
      const chipText = await selChip.locator(".chatSelChipText").textContent();
      assert(chipText.includes("End.") && !chipText.includes("Noise"), `selection chip: ${chipText}`);

      await input.click(); // closes the editor; the selection chip stays
      await selChip.waitFor({ timeout: 5000 });
      await input.fill("make it louder");
      await input.press("Enter");
      await until(() => requests.length === 1);
      const bold = src.indexOf("Noise", 5);
      assertEq(JSON.stringify(requests[0].note_selections), JSON.stringify([
        { block_id: block.id, from: src.length - 4, to: src.length, text: "End." },
        { block_id: block.id, from: bold, to: bold + 13, text: "Noise is low." },
      ]), "both selections as exact source ranges, the editor's first");
      assertEq(requests[0].focus_block_id, block.id);
      assertNoProblems(page);
    } finally { await ctx.close(); }
  });

  await step("mentions: a Ctrl+drag across notes attaches each note's part as its own exact source range", async () => {
    const notes = await user.api("/api/pages", { method: "POST", body: { title: "Across check" } });
    const texts = ["First note here.", "## Middle", "Last note ends."];
    await user.api(`/api/pages/${notes.id}/ops`, { method: "POST", body: { client: "e2e", ops: texts.map((content, i) => (
      { op: "insert", id: `across${i}`, parent: notes.id, position: `a${i}`, content })) } });
    const { ctx, page, input, requests } = await setup({}, notes.id);
    try {
      const rendered = (i) => page.locator(`[data-block-id="across${i}"] .blockRendered`);
      await rendered(2).waitFor();
      // The left edge of character `at` of the note's first paragraph.
      const before = (i, at) => rendered(i).locator("p").evaluate((el, at) => {
        const r = document.createRange();
        r.setStart(el.firstChild, at); r.setEnd(el.firstChild, at + 1);
        const b = r.getBoundingClientRect();
        return { x: b.left + 1, y: (b.top + b.bottom) / 2 };
      }, at);
      const from = await before(0, 6), to = await before(2, 9);
      await page.keyboard.down("ControlOrMeta");
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 12 });
      await page.mouse.up();
      await page.keyboard.up("ControlOrMeta");
      await until(async () => (await page.locator(".chatSelChips .isNote").count()) === 3, { what: "a chip for each note's part" });
      assertEq(await page.locator(".blockEditorCm").count(), 0, "a Ctrl+drag never opens the editor");

      await input.fill("tighten these");
      await input.press("Enter");
      await until(() => requests.length === 1);
      assertEq(JSON.stringify(requests[0].note_selections), JSON.stringify([
        { block_id: "across0", from: 6, to: texts[0].length, text: "note here." },
        { block_id: "across1", from: 0, to: texts[1].length, text: "## Middle" },
        { block_id: "across2", from: 0, to: 9, text: "Last note" },
      ]), "the first note from the press, the middle one whole with its markup, the last up to the release");
      assertNoProblems(page);
    } finally { await ctx.close(); }
  });

  await extensionMentions(env);
}

// Extensions attached with "@" (chat/chatExtensions.js), on a server of
// their own: the suite's Reading digest, whose actions answer at once, its
// Reading list, which has none for the chat, and a recap written here,
// whose action runs in the background. toolModel answers for the AI.
async function extensionMentions({ browser, step, openPage, assert, assertEq, assertNoProblems, until }) {
  const server = new Server({ application: "extensions_e2e:app", env: { PYTHONPATH: path.join(ROOT, "backend", "tests") } });
  const model = await toolModel();
  try {
    const root = server.env.GAMMA_EXTENSIONS_DIR = path.join(server.dir, "extensions");
    for (const name of ["reading-digest", "reading-list"]) {
      fs.cpSync(path.join(ROOT, "frontend/tests/e2e/packages", name), path.join(root, name), { recursive: true });
    }
    fs.mkdirSync(path.join(root, "recap"));
    fs.writeFileSync(path.join(root, "recap", "gamma.json"), JSON.stringify({
      id: "example.recap", name: "Weekly recap", version: "1.0.0", apiVersion: "^2.1.0", icon: "grid",
      actions: [{ id: "write", title: "Write the recap", background: true, chat: { description: "Write this week's recap." } }],
      commands: [{ id: "ask", title: "Ask about the week" }],
    }));
    fs.writeFileSync(path.join(root, "recap", "ui.js"), 'export const commands = { ask: (gamma) => gamma.chat.quote("**Weekly recap**") };\n');
    fs.writeFileSync(path.join(root, "recap", "server.py"), 'actions = {"write": lambda ctx, args: "Written."}\n');
    await server.start();
    await server.manage("create-user", "ext-chat", "reader-password");
    const user = await new Account(server, "ext-chat", "reader-password").login();
    const enable = async (id, enabled, grants) => {
      const { revision = "" } = (await user.api("/api/extensions")).extensions.find((item) => item.id === id);
      await user.api(`/api/extensions/${id}`, { method: "PUT", body: { enabled, revision, ...(grants ? { grants } : {}) } });
    };
    await enable("example.digest", true, { ai: false });
    await enable("example.recap", true);
    await enable("example.reading-list", true); // no action for the chat
    await user.api("/api/ai/providers", { method: "POST", body: { protocol: "openai",
      name: "Stand-in model", api_key: "e2e-tools-only", base_url: model.base, models: "tool-model" } });
    // The chat of a new page called `title`, or without one the library's,
    // which an extension's own tab shows too.
    const open = async (title, opts) => {
      const notes = title ? await user.api("/api/pages", { method: "POST", body: { title } }) : { id: "home" };
      const ctx = await user.context(browser, opts);
      await ctx.addInitScript(() => localStorage.setItem("gamma-ai-login-check", "off"));
      const page = await openPage(ctx, `${server.base}/?${title ? `page=${notes.id}&` : ""}ws=${user.ws}`);
      if (opts?.isMobile) {
        // Opening the requested page resets the phone panel. Wait for its
        // own tab before tapping Chat, which is also present on the library.
        await page.locator(".phoneTabBar .phoneTab.active", { hasText: title ? "Notes" : "Library" }).waitFor();
        await page.locator(".phoneTabBar .phoneTab", { hasText: "Chat" }).tap();
      }
      const requests = [];
      page.on("request", (request) => { if (request.url().endsWith("/api/ai/chat")) requests.push(request.postDataJSON()); });
      const input = page.getByRole("combobox", { name: "Message AI" });
      await input.waitFor();
      await page.waitForLoadState("networkidle");
      const chips = page.locator(".chatReferenceChip");
      const saved = async () => (await user.api(`/api/chats/${notes.id}`)).messages || [];
      const answered = (text) => until(async () => (await saved()).at(-1)?.text === text, { what: `the reply “${text}” is saved` });
      return { ctx, page, input, requests, chips, saved, answered };
    };
    const options = (page) => page.getByRole("listbox", { name: "Extensions and library pages" }).getByRole("option");
    // What an extension opens is a row of the top bar's Extensions menu; a
    // phone's bar has no such button, and its account menu has the rows.
    const launch = async (page, name, phone = false) => {
      await page.locator(`[data-guide="header.${phone ? "account" : "extensions"}"]`).click();
      await page.getByRole("menuitem", { name, exact: true }).click();
    };

    for (const phone of [false, true]) {
      await step(`mentions: what an extension quotes opens the chat, goes with the message and is sent by the person alone${phone ? ", on a phone" : ""}`, async () => {
        const { ctx, page, input, requests, answered } = await open("", phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }
          : { viewport: { width: 1440, height: 900 } });
        const quotes = page.locator(".chatSelChips .isQuote");
        try {
          if (phone) await page.locator(".phoneTabBar .phoneTab", { hasText: "Library" }).tap();
          else await page.getByRole("button", { name: "Close Chat", exact: true }).click();
          await input.waitFor({ state: "hidden" });
          await launch(page, "Reading digest", phone);
          await page.getByRole("button", { name: "Ask about tweezers", exact: true }).click();
          await quotes.getByText("Optical tweezers").waitFor();
          await until(() => input.evaluate((box) => box === document.activeElement), { what: "the box is ready for the question" });
          if (!phone) {
            await page.getByRole("button", { name: "Ask about traps", exact: true }).click();
            await page.getByRole("button", { name: "Ask about tweezers", exact: true }).click();
            await quotes.nth(1).waitFor();
            assertEq(await quotes.count(), 2, "the same one is not quoted twice");
            // More at once than a message takes: the first ones, and a word about the rest.
            await page.getByRole("button", { name: "Ask about ten", exact: true }).click();
            await page.getByText("A chat message quotes at most 6 passages").waitFor();
            assertEq(await quotes.count(), 6);
            while (await quotes.count()) await quotes.first().getByRole("button", { name: "Remove this quote" }).click();
            // From a dialog, which gives way to the chat.
            await launch(page, "Weekly recap");
            await page.getByRole("dialog").getByRole("button", { name: "Ask about the week" }).click();
            await quotes.getByText("Weekly recap").waitFor();
            assertEq(await page.getByRole("dialog").count(), 0);
            await until(() => input.evaluate((box) => box === document.activeElement), { what: "the box is ready after the dialog" });
            await quotes.getByRole("button", { name: "Remove this quote" }).click();
            await page.getByRole("button", { name: "Ask about tweezers", exact: true }).click();
            await quotes.getByText("Optical tweezers").waitFor();
          }
          assertEq(requests.length, 0, "quoting sends nothing");
          model.turn(null, "With light.");
          await input.fill("How do they work?");
          await page.getByRole("button", { name: /^Send/ }).click();
          await answered("With light.");
          assertEq(requests[0].prompt, "> **Optical tweezers**\n>\n> They hold atoms with light.\n\nHow do they work?");
          assert(!("extensions" in requests[0]), "the quote attaches no extension");
          assertEq(await quotes.count(), 0);
          await user.api("/api/chats/home", { method: "DELETE" });
          assertNoProblems(page);
        } finally { await ctx.close(); }
      });
    }

    await step("mentions: an extension picked with the keys stays attached, its action waits on a card and shows as a step, and its open view reads again", async () => {
      const { ctx, page, input, requests, chips, saved, answered } = await open("", { viewport: { width: 1440, height: 900 } });
      const card = page.locator(".chatApproval");
      const view = page.locator("section", { has: page.getByRole("button", { name: "Count a page", exact: true }) });
      try {
        await launch(page, "Reading digest");
        await view.getByText("0 pages, 0 tries").waitFor();
        await input.fill("Count it with @");
        const rows = options(page);
        await rows.first().waitFor();
        const offered = await rows.allInnerTexts();
        assert(offered[0].startsWith("Reading digest") && offered[1].startsWith("Weekly recap"), `above the pages: ${offered}`);
        assert(!offered.some((text) => text.startsWith("Reading list")), "one without an action for the chat is not listed");
        await input.pressSequentially("read");
        await until(async () => (await rows.first().innerText()).startsWith("Reading digest"));
        await input.press("Enter");
        assertEq(await input.inputValue(), "Count it with @“Reading digest” ");
        assertEq(await chips.count(), 1);
        assertEq(requests.length, 0, "picking it sends nothing");

        model.turn({ extension: "example.digest", action: "count", arguments: { title: "Cold atoms" } }, "Counted it.");
        await input.press("Enter");
        await card.getByText("Reading digest: Count a page", { exact: true }).waitFor();
        assertEq(JSON.stringify(requests[0].extensions), JSON.stringify(["example.digest"]));
        assertEq([requests[0].permissions.extension_read, requests[0].permissions.extension_act].join(), "allow,ask");
        const asked = await card.innerText();
        for (const text of ["title · Its title", "Cold atoms", "cover every extension you attach", "Gamma can't undo what an extension does."]) {
          assert(asked.includes(text), `the card says “${text}”: ${asked}`);
        }
        await view.getByText("0 pages, 0 tries").waitFor();
        await card.getByRole("button", { name: "Allow once", exact: true }).click();
        await answered("Counted it.");
        await view.getByText("1 pages, 0 tries").waitFor();
        await page.locator(".chatSteps").getByText("1 step · used Reading digest").click();
        await page.locator(".chatToolAction").getByText("Reading digest: Count a page", { exact: true }).waitFor();
        const [question] = await saved();
        assertEq(JSON.stringify(question.contextExtensions), JSON.stringify([{ id: "example.digest", title: "Reading digest", icon: "book" }]));

        // The next message has it too, without a mention.
        model.turn({ extension: "example.digest", action: "count", arguments: { title: "Ion traps" } }, "Counted that too.");
        await input.fill("And this one");
        await input.press("Enter");
        await card.getByRole("button", { name: "Allow in this chat", exact: true }).click();
        await answered("Counted that too.");
        assertEq(JSON.stringify(requests[1].extensions), JSON.stringify(["example.digest"]));
        await view.getByText("2 pages, 0 tries").waitFor();

        // The same conversation went on elsewhere: read again as this tab wakes, it keeps what is attached.
        await user.api("/api/chats/home", { method: "PUT", body: { messages: [...await saved(), { id: "elsewhere", role: "user", text: "From the phone" }] } });
        await page.evaluate(() => window.dispatchEvent(new Event("focus")));
        await page.locator(".chatBubble.user", { hasText: "From the phone" }).waitFor();
        await chips.getByText("Reading digest").waitFor();
        await user.api("/api/chats/home", { method: "PUT", body: { messages: (await saved()).slice(0, -1) } });

        // Reloaded in the person's own workspace, it is still attached; the sent mention opens its view.
        await page.reload();
        await chips.getByText("Reading digest").waitFor();
        await page.getByRole("button", { name: "Close Reading digest", exact: true }).click();
        await view.waitFor({ state: "hidden" });
        await page.locator(".chatBubble.user .chatMsgPage", { hasText: "@Reading digest" }).click();
        await view.getByText("2 pages, 0 tries").waitFor();

        // Turned off elsewhere, its chip says so and a message goes without it; back on, it goes again.
        await enable("example.digest", false);
        await page.evaluate(() => window.dispatchEvent(new Event("gamma:extensions")));
        await chips.getByText("Unavailable extension").waitFor();
        model.turn(null, "Without it.");
        await input.fill("Can you still count?");
        await input.press("Enter");
        await answered("Without it.");
        assert(!("extensions" in requests[2]) && !(await saved()).at(-2).contextExtensions, "what isn't enabled isn't sent");
        await enable("example.digest", true);
        await page.evaluate(() => window.dispatchEvent(new Event("gamma:extensions")));
        await chips.getByText("Reading digest").waitFor();

        // Edited, the first message goes with its own extension, whatever is attached now.
        await page.getByRole("button", { name: "Remove Reading digest from the chat" }).click();
        assertEq(await chips.count(), 0);
        model.turn(null, "Counted already.");
        await page.locator(".chatBubbleRow.user").first().hover();
        await page.getByTitle("Edit and re-send (removes later messages)").first().click();
        await page.locator(".chatEditTextarea").fill("Is it counted?");
        await page.locator(".chatEditTextarea").press("Enter");
        await answered("Counted already.");
        assertEq(JSON.stringify(requests[3].extensions), JSON.stringify(["example.digest"]));
        await chips.getByText("Reading digest").waitFor();
        await page.getByRole("button", { name: "New chat", exact: true }).first().click();
        await until(async () => !(await chips.count()), { what: "a new chat has nothing attached" });
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });

    await step("mentions: on a phone an extension is picked with a tap; its background action joins the task tray, and removed it goes with no more messages", async () => {
      const { ctx, page, input, requests, chips, answered } = await open("On the phone", { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
      try {
        await input.tap();
        await input.fill("@weekly");
        const rows = options(page);
        await rows.first().getByText("Weekly recap").waitFor();
        await rows.first().tap();
        assertEq(await input.inputValue(), "@“Weekly recap” ");
        assertEq(await chips.count(), 1);
        // The chat left and opened again has the draft and what was picked for it.
        await page.locator(".phoneTabBar .phoneTab", { hasText: "Notes" }).tap();
        await input.waitFor({ state: "hidden" });
        await page.locator(".phoneTabBar .phoneTab", { hasText: "Chat" }).tap();
        await chips.getByText("Weekly recap").waitFor();
        assertEq(await input.inputValue(), "@“Weekly recap” ");
        await input.fill("@digest");
        await rows.first().getByText("Reading digest").waitFor();
        await rows.first().tap();
        assertEq(await chips.count(), 2);
        await page.getByRole("button", { name: "Remove Reading digest from the chat" }).tap();
        assert(await page.locator(".chatPanel").evaluate((el) => el.scrollWidth <= el.clientWidth), "the chat fits a phone");
        await input.fill("Write it");
        model.turn({ extension: "example.recap", action: "write" }, "Written.");
        await page.getByRole("button", { name: "Send", exact: true }).tap();
        const allow = page.locator(".chatApproval").getByRole("button", { name: "Allow once", exact: true });
        await allow.waitFor();
        assert(await page.locator(".chatApproval").evaluate((el) => el.scrollWidth <= el.clientWidth), "the card fits a phone");
        await allow.tap();
        await answered("Written.");
        assertEq(JSON.stringify(requests[0].extensions), JSON.stringify(["example.recap"]));
        await page.getByRole("button", { name: "Remove Weekly recap from the chat" }).tap();
        model.turn(null, "Nothing attached.");
        await input.fill("What else?");
        await page.getByRole("button", { name: "Send", exact: true }).tap();
        await answered("Nothing attached.");
        assert(!("extensions" in requests[1]), "a removed one goes with no message");
        await page.locator('[data-guide="header.account"]').tap();
        await page.getByRole("menuitem", { name: /^Background tasks/ }).tap();
        await page.getByText("Write the recap").first().waitFor();
        assertNoProblems(page);
      } finally { await ctx.close(); }
    });

    await step("mentions: extensions are offered while their permissions and the chat's tools are on", async () => {
      const { ctx, page, input } = await open("Permissions");
      const { value: profile } = await user.api("/api/prefs/profile");
      const set = async (value) => {
        await user.api("/api/prefs/profile", { method: "PUT", body: { value: { ...profile, ...value } } });
        await page.reload();
        await input.waitFor();
        // The box is the library's until the page is open, and empties then.
        await page.waitForLoadState("networkidle");
        await input.fill("@re");
      };
      try {
        const perms = { extension_read: "off", extension_act: "ask" };
        await set({ agentPerms: { folder: perms, pdf: perms, notes: perms } });
        await options(page).first().getByText("Reading digest").waitFor();
        const none = { extension_read: "off", extension_act: "off" };
        await set({ agentPerms: { folder: none, pdf: none, notes: none } });
        await page.getByRole("listbox", { name: "Library pages" }).waitFor();
        await set({ agentEnabled: false });
        await page.getByRole("listbox", { name: "Library pages" }).waitFor();
        assertNoProblems(page);
      } finally {
        await ctx.close();
        await user.api("/api/prefs/profile", { method: "PUT", body: { value: profile || {} } });
      }
    });
  } finally {
    await server.stop();
    await model.close();
  }
}

// A chat model as the server reaches it (the OpenAI wire): a turn makes the
// one extension_act call `turn(args, answer)` names, or none for null, then
// says `answer`. The server's tool check gets its check tool.
function toolModel() {
  let args = null, answer = "", calls = 0;
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const { messages = [], tools = [], stream } = JSON.parse(raw || "{}");
    const reply = (value) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(value)); };
    if (req.method !== "POST") return reply({ data: [{ id: "tool-model" }] });
    if (!stream) return reply({ choices: [{ index: 0, message: { role: "assistant", content: "Reading" }, finish_reason: "stop" }] });
    const checks = tools.some((tool) => tool.function?.name === "report_ok");
    const call = checks ? ["report_ok", { status: "ok" }] : args && messages.at(-1)?.role !== "tool" ? ["extension_act", args] : null;
    const delta = call ? { tool_calls: [{ index: 0, id: `call-${++calls}`, type: "function",
      function: { name: call[0], arguments: JSON.stringify(call[1]) } }] } : { content: answer };
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const choice of [{ delta, finish_reason: null }, { delta: {}, finish_reason: call ? "tool_calls" : "stop" }]) {
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, ...choice }] })}\n\n`);
    }
    res.end("data: [DONE]\n\n");
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({
    base: `http://127.0.0.1:${server.address().port}`,
    turn: (next, said) => { args = next; answer = said; },
    close: () => new Promise((closed) => server.close(closed)),
  })));
}
