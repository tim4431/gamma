// Tool tabs live in the resizable slots around a document. Exercise the
// same grips and menu a reader uses, including a trip into compact layout.
import { Account, fakeAiModels, wanted } from "../harness.mjs";
import { selectPdfText, waitForPdf } from "./pdf.mjs";

export async function dockTabScenarios({ server, browser, openPage, makePdf, step, until, assert, assertEq, assertNoProblems, flags }) {
  if (!wanted("dock tabs")) return;
  await server.manage("create-user", "dock-user", "dock-pw");
  const user = await new Account(server, "dock-user", "dock-pw").login();
  async function withPaper(title, run) {
    const pdf = makePdf([[title, "An underlined passage"], ["Destination on page two"]], {
      outline: [{ title: "Chapter", page: 1, items: [{ title: "Next section", page: 2 }] }],
    });
    const up = await user.upload("/api/uploads", pdf, "paper.pdf", "application/pdf");
    const paper = await user.api(`/api/blocks/by-doc/${up.doc_id}`, {
      method: "POST", body: { default_title: title, source_url: up.source_url },
    });
    const ctx = await user.context(browser);
    try {
      await fakeAiModels(ctx);
      await ctx.addInitScript(() => localStorage.setItem("gamma-ai-login-check", "off"));
      const page = await openPage(ctx, `${server.base}/?page=${paper.id}&ws=${user.ws}`);
      await waitForPdf(page);
      await run(page, paper.id);
      assertNoProblems(page);
    } finally { await ctx.close(); }
  }

  async function arrange(page, source, name) {
    const pane = page.locator(".dockPane", { has: source });
    await pane.getByRole("button", { name: "Arrange windows", exact: true }).click();
    await page.getByRole("menuitem", { name, exact: true }).click();
  }

  async function view(page, name) {
    await page.locator('[data-guide="header.view"]').click();
    const menu = page.locator(".menuPopover");
    await menu.getByRole("menuitemcheckbox", { name, exact: true }).click();
    if (await menu.isVisible()) await page.keyboard.press("Escape");
  }

  await step("dock tabs: merge by dragging, switch by keyboard, move the group, restore and split", () =>
    withPaper("A paper with two tools", async (page) => {
      const grip = (id) => page.locator(`.dockGrip[data-guide="${id}.grip"]`);
      const tab = (name) => page.getByRole("tab", { name, exact: true });
      const draft = page.locator(".chatInputArea");
      await draft.fill("A half-written question");
      await grip("chat").dragTo(grip("notes"));
      await tab("Chat").waitFor();
      assertEq(await tab("Chat").getAttribute("aria-selected"), "true", "the dragged tool is active");
      await tab("Chat").press("ArrowLeft");
      await page.locator(".sidebar .blockList").waitFor();
      assertEq(await tab("Notes").getAttribute("aria-selected"), "true", "the other tab is selected");
      assert(!(await draft.isVisible()), "inactive Chat is hidden");
      await page.keyboard.press("ArrowRight");
      await draft.waitFor();
      assertEq(await draft.inputValue(), "A half-written question", "switching tabs kept the draft");

      const left = page.locator('[data-panel-id="slot-left"]');
      await arrange(page, draft, "Move group to left");
      await left.locator(".chatInputArea").waitFor();
      assertEq(await page.locator('[data-panel-id="slot-right"]').count(), 0, "the group leaves no empty column");
      await page.reload();
      await waitForPdf(page);
      await left.locator(".chatInputArea").waitFor();
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator(".phoneUI .phoneBottomBar").waitFor();
      assertEq(await left.count(), 0, "compact windows do not occupy a column");
      await page.setViewportSize({ width: 1024, height: 768 });
      await left.locator(".chatInputArea").waitFor();
      await tab("Notes").waitFor();
      const width = (await left.boundingBox()).width;
      await arrange(page, draft, "Split into separate pane");
      await grip("chat").waitFor();
      await grip("notes").waitFor();
      assert(Math.abs((await left.boundingBox()).width - width) < 1, "splitting kept the column width");
      assert(await draft.isVisible() && await page.locator(".sidebar .blockList").isVisible(), "both bodies are visible");
    }));

  await step("dock tabs: use the menu to fit four tools into one narrow column and reopen a closed tab", () =>
    withPaper("A paper with four tools", async (page) => {
      const chat = page.locator(".chatInputArea");
      await arrange(page, chat, "Notes");
      await arrange(page, chat, "Move group to left");
      await page.locator(".pdfOutlineBox button").click();
      await view(page, "Highlights");
      await arrange(page, page.locator(".highlightsPanel"), "Notes / Chat");
      await arrange(page, page.locator(".pdfOutline"), "Notes / Chat / Highlights");
      await page.setViewportSize({ width: 1024, height: 768 });
      const left = page.locator('[data-panel-id="slot-left"]');
      const strip = left.locator(".dockStrip");
      await strip.waitFor();
      assertEq(await left.locator(".dockPane").count(), 1, "one pane for all four tools");
      for (const id of ["outline", "notes", "highlights", "chat"]) {
        const tab = strip.locator(`[data-dock-tab="${id}"]`);
        await tab.click();
        assertEq(await tab.getAttribute("aria-selected"), "true", `${id} can be selected`);
        const fits = await strip.evaluate((el) => {
          const box = el.getBoundingClientRect();
          return [...el.querySelectorAll("button")].every((button) => {
            const b = button.getBoundingClientRect();
            return b.width > 0 && b.left >= box.left - 1 && b.right <= box.right + 1;
          });
        });
        assert(fits, `the narrow strip fits its tabs and controls with ${id} selected`);
      }
      if (flags.keep) await page.screenshot({ path: `${server.dir}/dock-tabs.png`, animations: "disabled" });
      await strip.getByRole("button", { name: "Close Chat" }).click();
      assertEq(await strip.getByRole("tab").count(), 3, "only Chat closed");
      await view(page, "AI Chat");
      await left.locator(".chatInputArea").waitFor();
      assertEq(await strip.getByRole("tab").count(), 4, "Chat returned to its original strip");
      await arrange(page, chat, "Restore default layout");
      await page.locator('[data-panel-id="slot-right"] .chatInputArea').waitFor();
      await arrange(page, page.locator(".pdfOutline"), "Group all windows here");
      assertEq(await strip.getByRole("tab").count(), 4, "collect every open tool in this pane");
      assertEq(await page.locator('[data-panel-id="slot-right"]').count(), 0, "no separate right column remains");
      await strip.getByRole("tab", { selected: true }).press("Delete");
      await strip.locator('[role="tab"][aria-selected="true"]:focus').waitFor();
      assertEq(await strip.getByRole("tab").count(), 3, "keyboard close focuses the next tab");
    }));

  await step("dock tabs: nested PDF bookmarks navigate in the dock and the compact overlay", () =>
    withPaper("A paper with an outline", async (page) => {
      const toggle = page.locator(".pdfOutlineBox button");
      await toggle.click();
      const tree = page.locator(".dockWindow .pdfOutline");
      const next = tree.getByRole("button", { name: "Next section" });
      await next.waitFor();
      assertEq(await page.locator(".pdfOutlinePanel").count(), 0, "only the docked tree was drawn");
      await tree.locator(".pdfOutlineChevron").click();
      await next.waitFor({ state: "hidden" });
      await tree.locator(".pdfOutlineChevron").click();
      await next.click();
      const inView = (n) => until(() => page.evaluate((n) => {
        const viewer = document.querySelector(".pdfViewer");
        const top = viewer.querySelector(`[data-page="${n}"] .textLayer span`)?.getBoundingClientRect().top;
        const box = viewer.getBoundingClientRect();
        return top >= box.top && top < box.top + box.height / 2;
      }, n), { what: `the start of page ${n} in view` });
      await inView(2);
      assert(await next.isVisible(), "the dock stays open after following a bookmark");
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator(".phoneUI .phoneBottomBar").waitFor();
      await toggle.click();
      await tree.getByRole("button", { name: "Chapter" }).click();
      await tree.waitFor({ state: "hidden" });
      await inView(1);
    }));

  await step("dock tabs: a separate highlight becomes a note on the same block", () =>
    withPaper("A paper with highlights", async (page, paper) => {
      await page.locator(".pdfOutlineBox button").click();
      await view(page, "Highlights");
      await page.getByRole("checkbox", { name: "Separate highlights from Notes" }).check();
      await waitForPdf(page);
      await selectPdfText(page, 1, "underlined passage");
      await page.locator(".plainTip .colorBtn").first().click();
      const entry = page.locator(".highlightEntry", { hasText: "underlined passage" });
      await entry.waitFor();
      const id = await entry.getAttribute("data-highlight-id");
      const mark = page.locator(`[data-page="1"] [data-hl-id="${id}"]`).first();
      const row = page.locator(`.blockRowWrap[data-block-id="${id}"]`);
      await mark.waitFor();
      const saved = async () => (await user.api(`/api/blocks/${paper}/subtree`)).block.children.filter((b) => b.properties?.pdf_position);
      await until(async () => (await saved()).some((b) => b.id === id), { what: "the saved empty highlight" });
      assertEq(await row.count(), 0, "a bare highlight did not make a Notes row");
      const search = page.getByRole("searchbox", { name: "Search highlights" });
      await search.fill("unrelated");
      await page.getByText("No matching highlights.").waitFor();
      await search.fill("PASSAGE");
      await entry.waitFor();
      await search.clear();
      await arrange(page, page.locator(".highlightsPanel"), "Group all windows here");
      await waitForPdf(page);
      await entry.locator(".highlightJump").click();
      await until(() => mark.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        const viewer = el.closest(".pdfViewer").getBoundingClientRect();
        return rect.top >= viewer.top && rect.bottom <= viewer.bottom && rect.left >= viewer.left && rect.right <= viewer.right;
      }), { what: "the selected passage in view after resizing the dock" });
      assertEq(await row.count(), 0, "jumping to a passage does not open an empty note");
      if (flags.keep) {
        await page.mouse.move(0, 0);
        await page.getByText("Highlight saved.", { exact: true }).first().waitFor({ state: "hidden" });
        await page.screenshot({ path: `${server.dir}/highlights.png`, animations: "disabled" });
      }
      await entry.getByRole("button", { name: "Add note" }).click();
      assertEq(await page.getByRole("tab", { name: "Notes" }).getAttribute("aria-selected"), "true", "Add note selects Notes");
      await row.locator(".blockEditorCm .cm-content:focus").waitFor();
      await page.keyboard.type("This passage matters");
      await until(async () => {
        const marks = await saved();
        return marks.length === 1 && marks[0].id === id && marks[0].content === "This passage matters";
      }, { what: "one highlight with a note" });
      await page.reload();
      await waitForPdf(page);
      await mark.waitFor();
      await row.getByText("This passage matters").waitFor();
      await page.getByRole("tab", { name: "Highlights", exact: true }).click();
      assert(await page.getByRole("checkbox", { name: "Separate highlights from Notes" }).isChecked(), "the preference survived reload");
      await entry.getByRole("button", { name: "Show in Notes" }).click();
      await row.getByText("This passage matters").waitFor();
    }));
}
