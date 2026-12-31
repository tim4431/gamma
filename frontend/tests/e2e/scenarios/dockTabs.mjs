// Tool tabs live in the resizable slots around a document. Exercise the
// same grips and menu a reader uses, including a trip into compact layout.
import { Account, clickDockAction, fakeAiModels, wanted } from "../harness.mjs";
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
    await pane.locator(".dockTabs").getByRole("tab", { selected: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name, exact: true }).click();
  }

  async function view(page, name) {
    await page.locator('[data-guide="header.view"]').click();
    const menu = page.locator(".menuPopover");
    await menu.getByRole("menuitemcheckbox", { name, exact: true }).click();
    if (await menu.isVisible()) await page.keyboard.press("Escape");
  }

  async function capture(page, name) {
    if (!flags.keep) return;
    await page.locator(".status", { hasText: "Metadata:" }).first().waitFor({ state: "hidden" });
    await page.screenshot({ path: `${server.dir}/dock-${name}.png`, animations: "disabled" });
  }

  await step("dock tabs: every title has its own close, context menu and fold even on an inactive tab", () =>
    withPaper("A paper with close buttons", async (page) => {
      const title = (id) => page.locator(`[data-dock-tab="${id}"]`);
      const close = (id) => page.locator(`[data-window="${id}"] .uiClose`);
      const menu = page.getByRole("menu", { name: "Arrange windows" });
      await title("notes").waitFor();
      assertEq(await page.getByRole("button", { name: "Arrange windows" }).count(), 0, "layout commands live on the tabs");
      assert(!(await title("chat").innerText()).includes("⠿"), "a single tab has the same title as a grouped tab");
      await title("notes").dragTo(title("chat"));
      await page.locator(".dockStrip.grouped").waitFor();
      await title("chat").click();
      const input = page.locator(".chatInputArea");
      await input.fill("Keep this draft");
      await capture(page, "group");
      await title("notes").click({ button: "right" });
      await menu.getByRole("menuitem", { name: "Close Notes", exact: true }).waitFor();
      await capture(page, "menu");
      assertEq(await title("chat").getAttribute("aria-selected"), "true", "right click does not switch tabs");
      await page.keyboard.press("Escape");
      await close("notes").click();
      assertEq(await input.inputValue(), "Keep this draft", "closing the inactive tab leaves Chat alone");
      assertEq(await title("notes").count(), 0, "only Notes closed");
      await view(page, "Notes");
      await page.locator(".dockStrip.grouped").waitFor();
      await title("notes").press("Shift+F10");
      await menu.getByRole("menuitem", { name: "Collapse window", exact: true }).click();
      await page.locator('.collapsedBar [data-dock-tab="chat"]').waitFor();
      assertEq(await page.locator(".collapsedBar .dockTab .uiClose").count(), 2, "folded groups still list all their tabs");
      await title("chat").click();
      await input.waitFor();
      await title("notes").click({ button: "right" });
      await menu.getByRole("menuitem", { name: "Close Notes", exact: true }).click();
      assertEq(await title("notes").count(), 0);
      assertEq(await input.inputValue(), "Keep this draft");
    }));

  await step("dock tabs: the shared action row folds to More in order and restores after resizing", () =>
    withPaper("A paper with a toolbar", async (page) => {
      const header = page.locator(".dockWindowHeader", { has: page.locator('[data-dock-tab="chat"]') });
      const more = header.getByRole("button", { name: "More", exact: true });
      const actions = () => header.locator("[data-dock-action]").evaluateAll((items) => items.map((b) => b.dataset.dockAction));
      await page.setViewportSize({ width: 1920, height: 900 });
      await header.locator('[data-dock-action="export"]').waitFor();
      const full = await actions();
      assert(full.length >= 4, "a wide header shows the available tools");
      await page.setViewportSize({ width: 1024, height: 768 });
      await more.waitFor();
      const narrow = await actions();
      await capture(page, "narrow");
      assert(narrow.length && narrow.length < full.length, "a narrow header has fewer controls");
      assertEq(narrow.join(), full.slice(-narrow.length).join(), "trailing actions stay in order");
      await more.click();
      await capture(page, "more");
      await page.getByRole("menuitem", { name: "Export chat", exact: true }).click();
      await page.getByRole("menuitem", { name: "Export context", exact: true }).waitFor();
      await page.keyboard.press("Escape");
      await clickDockAction(page, "chat", "Chat settings");
      await page.locator(".chatSettingsPop").waitFor();
      await clickDockAction(page, "chat", "Chat settings");
      await page.locator(".chatSettingsPop").waitFor({ state: "hidden" });
      await clickDockAction(page, "chat", "Find in this conversation");
      await page.locator(".chatFindRow").waitFor();
      await more.click();
      await page.getByRole("menuitemcheckbox", { name: "Find in this conversation", checked: true }).click();
      await page.locator(".chatFindRow").waitFor({ state: "hidden" });
      await page.setViewportSize({ width: 1920, height: 900 });
      await more.waitFor({ state: "hidden" });
      assertEq((await actions()).join(), full.join(), "growing the window restores the toolbar");
    }));

  await step("dock tabs: a drag previews grouping and splitting, cancels safely and moves a whole group", () =>
    withPaper("A paper with drop targets", async (page) => {
      const notes = page.locator('[data-dock-tab="notes"]');
      const chat = page.locator('[data-dock-tab="chat"]');
      const preview = page.locator(".dockPreview");
      const start = async (item) => {
        await item.hover();
        await page.mouse.down();
      };
      const point = async (item, x, y) => {
        const b = await item.boundingBox();
        await page.mouse.move(b.x + b.width * x, b.y + b.height * y, { steps: 8 });
      };
      const main = page.locator('[data-panel-id="slot-main"]');
      await start(chat);
      await point(notes, 0.5, 0.5);
      await page.locator(".dockInsertion").waitFor();
      assertEq(await preview.getAttribute("data-drop"), "tab");
      assert((await preview.textContent()).includes("Notes"), "the merge target is named");
      await capture(page, "merge");
      await page.keyboard.press("Escape");
      await page.mouse.up();
      await preview.waitFor({ state: "hidden" });
      assertEq(await page.locator(".dockPane").count(), 2, "Escape cancelled the drop");
      await start(chat);
      await point(main, 0.5, 0.5);
      await page.mouse.up();
      assertEq(await page.locator(".dockPane").count(), 2, "document center is not a destination");
      await chat.dragTo(notes);
      const startGroup = async () => {
        await page.keyboard.down("Shift");
        await start(notes);
        await page.keyboard.up("Shift");
      };
      const order = () => page.locator(".dockStrip.grouped .dockTab").evaluateAll((tabs) => tabs.map((t) => t.dataset.window).join());
      await page.locator(".dockStrip.grouped").waitFor();
      const original = await order();
      await start(page.locator(".dockTab").first().getByRole("tab"));
      await point(page.locator(".dockTab").last(), 0.9, 0.5);
      await page.locator(".dockInsertion").waitFor();
      assert((await preview.textContent()).includes("After"), "the preview explains reordering");
      await page.mouse.up();
      assertEq(await order(), original.split(",").reverse().join(), "dragged to the end");
      await page.locator(".dockTab").last().getByRole("tab").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Move tab left", exact: true }).click();
      assertEq(await order(), original, "right-click moves the same tab back");
      const selected = await page.locator(".dockTabs").getByRole("tab", { selected: true }).getAttribute("data-dock-tab");
      await startGroup();
      await point(main, 0.05, 0.5);
      await page.locator('.dockPreview[data-drop="dock"]').waitFor();
      await page.mouse.up();
      await page.locator('[data-panel-id="slot-left"] .dockStrip.grouped').waitFor();
      assertEq(await page.locator(".dockTabs").getByRole("tab", { selected: true }).getAttribute("data-dock-tab"), selected,
        "moving a whole group keeps its selected tab");
      await start(chat);
      await point(page.locator(".dockPane"), 0.5, 0.91);
      await page.locator('.dockPreview[data-drop="split"]').waitFor();
      await capture(page, "drop");
      await page.mouse.up();
      await until(async () => await page.locator('[data-panel-id="slot-left"] .dockPane').count() === 2,
        { what: "two independent panes in the left column" });
      assert((await notes.boundingBox()).y < (await chat.boundingBox()).y, "the tool split below");

      await chat.dragTo(notes);
      await startGroup();
      await point(main, 0.5, 0.95);
      await page.mouse.up();
      const bottom = page.locator('[data-panel-id="slot-bottom"]');
      await bottom.locator(".dockStrip.grouped").waitFor();
      await start(notes);
      await point(bottom.locator(".dockPane"), 0.12, 0.5);
      await page.locator('.dockPreview[data-drop="split"]').waitFor();
      assert((await preview.textContent()).includes("Split left"), "a bottom pane splits horizontally");
      await page.mouse.up();
      await until(async () => await bottom.locator(".dockPane").count() === 2, { what: "two panes along the bottom" });
      assert((await notes.boundingBox()).x < (await chat.boundingBox()).x, "Notes split to the left");
    }));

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
      assertEq(await strip.locator(".dockTab .uiClose:visible").count(), 4, "all four tabs have a close target");
      for (const id of ["outline", "notes", "highlights", "chat"]) {
        const tab = strip.locator(`[data-dock-tab="${id}"]`);
        await tab.click();
        assertEq(await tab.getAttribute("aria-selected"), "true", `${id} can be selected`);
        const fits = await strip.evaluate((el) => {
          const box = el.getBoundingClientRect();
          return [...el.querySelectorAll("button")].filter((b) => b.getClientRects().length).every((button) => {
            const b = button.getBoundingClientRect();
            return b.width > 0 && b.left >= box.left - 1 && b.right <= box.right + 1;
          });
        });
        assert(fits, `the narrow strip fits its tabs and controls with ${id} selected`);
      }
      await capture(page, "tabs");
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

  await step("dock tabs: overflowing strips show complete tabs, list every tool and scroll as a tab is dragged", () =>
    withPaper("A paper with six tools", async (page) => {
      await page.setViewportSize({ width: 1024, height: 768 });
      await page.locator(".pdfOutlineBox button").click();
      for (const name of ["Highlights", "Comments", "Files"]) await view(page, name);
      await arrange(page, page.locator(".filesPanel"), "Group all windows here");
      const header = page.locator(".dockWindowHeader");
      const tabs = header.locator(".dockTabs");
      const order = () => tabs.locator(".dockTab").evaluateAll((items) => items.map((item) => item.dataset.window));
      const ids = await order();
      assertEq(ids.length, 6);
      const complete = () => tabs.evaluate((row) => {
        const box = row.getBoundingClientRect();
        const full = [...row.children].filter((tab) => {
          const b = tab.getBoundingClientRect();
          return b.left >= box.left - 1 && b.right <= box.right + 1;
        });
        return full.length + Number(row.dataset.overflow) === row.childElementCount && full.some((t) => t.hasAttribute("data-current"));
      });
      await header.locator(".dockOverflow").waitFor();
      await until(complete, { what: "whole tabs at the start of the strip" });
      await header.getByRole("button", { name: "Show all 6 tabs" }).click();
      const menu = page.getByRole("menu", { name: "Windows" });
      assertEq(await menu.getByRole("menuitemradio").count(), 6, "every tool is named in the menu");
      assertEq(await menu.getByRole("menuitem").count(), 0, "the count opens only the list of tabs");
      await menu.getByRole("menuitemradio").last().click();
      const active = tabs.getByRole("tab", { selected: true });
      await until(async () => await active.getAttribute("data-dock-tab") === ids.at(-1) && await complete(),
        { what: "last tab fully in view" });
      await active.press("Home");
      await until(async () => await active.getAttribute("data-dock-tab") === ids[0] && await complete(),
        { what: "first tab fully in view" });
      await active.hover();
      await page.mouse.down();
      const box = await tabs.boundingBox();
      await page.mouse.move(box.x + box.width - 5, box.y + box.height / 2, { steps: 6 });
      await until(() => tabs.evaluate((el) => el.scrollLeft + el.clientWidth >= el.scrollWidth - 1),
        { what: "the scroll reaches the last tab" });
      await page.mouse.up();
      await until(async () => (await order()).at(-1) === ids[0] && await complete(),
        { what: "the first tab now follows all its neighbours" });
      await capture(page, "overflow");
      await page.setViewportSize({ width: 1920, height: 900 });
      await header.locator(".dockOverflow").waitFor({ state: "hidden" });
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
