// Both PDFs have a page 1. A selection, search or jump in one must never
// be interpreted against the other, even while it owns the editing tools.
import { assert, assertEq, assertNoProblems, fakeAiModels, makePdf, openPage, step, until } from "../harness.mjs";
import { dragSelectPdfText } from "./pdf.mjs";

export async function comparePapers({ server, browser, user, dragOver, dragTo }) {
  async function paper(title) {
    const pdf = makePdf(Array.from({ length: 6 }, (_, i) => [`${title} section ${i + 1}`, "A shared phrase"]));
    const up = await user.upload("/api/uploads", pdf, title + ".pdf", "application/pdf");
    return user.api(`/api/blocks/by-doc/${up.doc_id}`, { method: "POST", body: { default_title: title, source_url: up.source_url } });
  }

  async function twoTabs() {
    user.ws = (await user.api("/api/workspaces", { method: "POST", body: { name: "Paper tabs" } })).id;
    const tabs = [];
    for (const title of ["Alpha", "Bravo"]) tabs.push({ id: (await paper(title)).id, title });
    await user.api("/api/prefs/open-tabs", { method: "PUT", body: { value: tabs } });
    return tabs;
  }

  await step("tab groups: Split right on a restored PDF tab paints before its notes arrive and retries a failed download in place", async () => {
    const [alpha, bravo] = await twoTabs();
    const ctx = await user.context(browser);
    let unblock;
    const notes = new Promise((resolve) => { unblock = resolve; });
    try {
      const page = await openPage(ctx, `${server.base}/?page=${bravo.id}&ws=${user.ws}`);
      const main = page.locator(".tabLiveHost .textLayer span", { hasText: "Bravo section 1" });
      await main.waitFor();
      await page.route(`**/api/blocks/${alpha.id}/subtree*`, async (route) => {
        await notes;
        await route.continue();
      });
      let interrupted = false;
      await page.route("**/api/uploads/*.pdf*", (route) => {
        if (interrupted || route.request().method() !== "GET") return route.continue();
        interrupted = true;
        return route.abort("failed");
      });
      await page.locator(".topbar .tabStrip .tab", { hasText: "Alpha" }).click({ button: "right" });
      await page.getByRole("menuitem", { name: "Split right" }).click();
      const ref = page.locator(".tabGroup:not(.live) .pagePaneViewer");
      await ref.getByRole("button", { name: "Retry", exact: true }).click({ timeout: 10000 });
      await ref.locator(".textLayer span", { hasText: "Alpha section 1" }).waitFor({ timeout: 10000 });
      await ref.locator(".statusPill").waitFor({ state: "detached" });
      assert(interrupted, "the failed request was retried");
      const viewer = await ref.locator(".pdfViewer").elementHandle();
      const ready = page.waitForResponse((res) => res.url().includes(`/api/blocks/${alpha.id}/subtree`));
      unblock();
      await ready;
      assert(await viewer.evaluate((node) => node.isConnected), "the notes do not replace the reader");
      assert(await main.isVisible(), "the live paper stayed open");
      assertEq(new URL(page.url()).searchParams.get("block"), bravo.id);
      assertNoProblems(page);
    } finally { unblock(); await ctx.close(); }
  });

  await step("tab groups: return a PDF tab just across the divider, split it again and return it through the topbar", async () => {
    const [alpha, bravo] = await twoTabs();
    const ctx = await user.context(browser, { viewport: { width: 1660, height: 920 } });
    try {
      const page = await openPage(ctx, `${server.base}/?page=${bravo.id}&ws=${user.ws}`);
      const tab = (title) => page.locator(".topbar .tabStrip .tab", { hasText: title });
      const main = (title) => page.locator(".tabLiveHost .textLayer span", { hasText: title + " section 1" });
      const left = page.locator(".tabGroup.framed:not(.live)");
      const right = page.locator(".tabGroup.framed.live");
      const rightTab = right.locator(".tabStrip .tab", { hasText: "Bravo" });
      const both = async () => {
        await left.locator(".pagePaneViewer .textLayer span", { hasText: "Alpha section 1" }).waitFor();
        await main("Bravo").waitFor();
        await rightTab.waitFor();
        const [a, b] = await Promise.all([left.boundingBox(), right.boundingBox()]);
        assert(a.x + a.width <= b.x + 1, "Alpha is to the left of Bravo");
      };
      const joined = async () => {
        await page.locator(".tabGroups.single").waitFor();
        await tab("Alpha").waitFor();
        await tab("Bravo").waitFor();
        await main("Bravo").waitFor();
        assertEq(new URL(page.url()).searchParams.get("block"), bravo.id, "the dragged paper stays open");
        assertEq(await page.locator(".tabDropLayer, [data-tab-return]").count(), 0, "all drop targets are gone");
      };
      await main("Bravo").waitFor();
      await tab("Bravo").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Split right" }).click();
      await both();
      // Just past the divider, the near edge of Alpha would put Bravo
      // back where it started. The preview should cover the whole pane.
      await dragOver(page, rightTab, left.locator(".tabGroupBody"), { x: 0.97, y: 0.5 });
      await left.locator(".tabDropZone.zone-center").waitFor();
      await page.mouse.up();
      await joined();

      await dragTo(page, tab("Bravo"), page.locator(".tabGroups"), { x: 0.97, y: 0.5 });
      await both();
      await dragOver(page, rightTab, page.locator("[data-tab-return]"), { x: 0.5, y: 0.5 });
      await page.locator("[data-tab-return].returnHere").waitFor();
      await left.locator(".tabDropZone.zone-center").waitFor();
      await page.mouse.up();
      await joined();
      await tab("Alpha").click();
      await main("Alpha").waitFor();
      assertEq(new URL(page.url()).searchParams.get("block"), alpha.id);
      await tab("Bravo").click();
      await main("Bravo").waitFor();
      assertEq(new URL(page.url()).searchParams.get("block"), bravo.id);
      assertNoProblems(page);
    } finally { await ctx.close(); }
  });

  await step("tab groups: Split down on the current PDF brings back the previously closed PDF behind it", async () => {
    const [alpha, bravo] = await twoTabs();
    const ctx = await user.context(browser);
    try {
      const page = await openPage(ctx, `${server.base}/?page=${bravo.id}&ws=${user.ws}`);
      const tab = (name) => page.locator(".topbar .tabStrip .tab", { hasText: name });
      const main = (name) => page.locator(".tabLiveHost .textLayer span", { hasText: name + " section 1" });
      await main("Bravo").waitFor();
      await tab("Alpha").click();
      await main("Alpha").waitFor();
      await page.locator(".tabLiveHost .pdfCloseBtn").click();
      await page.locator(".tabLiveHost .viewerWrap.pdfHidden").waitFor({ state: "attached" });
      await tab("Bravo").click();
      await main("Bravo").waitFor();
      await tab("Bravo").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Split down" }).click();
      await page.locator(`.pagePane[data-page-id="${alpha.id}"] .textLayer span`, { hasText: "Alpha section 1" }).waitFor({ timeout: 10000 });
      assert(await main("Bravo").isVisible(), "the new lower pane still shows Bravo");
      assertEq(new URL(page.url()).searchParams.get("block"), bravo.id);
      assertNoProblems(page);
    } finally { await ctx.close(); }
  });

  await step("tab groups: read two PDFs side by side, select and find independently and keep the tools on one paper", async () => {
    user.ws = (await user.api("/api/workspaces", { method: "POST", body: { name: "Compare" } })).id;
    const papers = [await paper("Alpha"), await paper("Bravo")];
    const ctx = await user.context(browser, { viewport: { width: 1660, height: 920 } });
    try {
      const page = await openPage(ctx, `${server.base}/?ws=${user.ws}`);
      const row = (name) => page.locator(".fileList .fileRow", { hasText: name });
      await row("Alpha").click();
      await row("Bravo").click({ modifiers: ["ControlOrMeta"] });
      await row("Bravo").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Read side by side" }).click();
      const main = page.locator(".tabLiveHost .viewerWrap");
      const ref = page.locator(".tabGroup:not(.live) .pagePaneViewer");
      const text = (pane) => pane.locator(".textLayer span").first();
      await Promise.all([text(main).waitFor(), text(ref).waitFor()]);
      const read = await ref.evaluate((el) => el.closest("[data-page-id]").dataset.pageId);
      const primary = papers.find((p) => p.id !== read).id;
      const refTitle = read === papers[0].id ? "Alpha" : "Bravo";
      const title = refTitle === "Alpha" ? "Bravo" : "Alpha";
      const current = () => new URL(page.url()).searchParams.get("block");
      // Never overwrite the developer's clipboard in a browser test.
      await page.evaluate(() => { navigator.clipboard.writeText = async (value) => { window.copied = value; }; });
      assertEq(current(), primary);
      assertEq(await text(main).textContent(), title + " section 1");
      await dragSelectPdfText(page, 1, refTitle + " section 1");
      await page.locator(".plainTip").first().waitFor();
      assertEq(await page.locator(".plainTip").count(), 1, "one selection menu");
      assertEq(await page.locator(".plainTip [data-guide='pdf.highlightColor']").count(), 0, "no live highlight action on the reference");
      await page.locator(".plainTip button[aria-label='Copy']").click();
      assertEq(await page.evaluate(() => window.copied), refTitle + " section 1", "copy from the selected paper");
      assertEq(current(), primary);
      await page.keyboard.press("Escape");
      const width = (pane) => pane.locator('[data-page="1"]').evaluate((el) => el.offsetWidth);
      const before = await width(ref), other = await width(main);
      await ref.getByRole("button", { name: "Zoom in", exact: true }).click();
      await until(async () => await width(ref) > before, { what: "only the reference zooms" });
      assertEq(await width(main), other);
      const find = (pane) => pane.locator(".pdfPaneFind input");
      for (const [pane, query] of [[ref, refTitle + " section 4"], [main, title + " section 2"]]) {
        await pane.getByRole("button", { name: "Find in file", exact: true }).click();
        await find(pane).fill(query);
        await until(async () => await pane.locator(".pdfViewer").evaluate((v) => v.scrollTop > 250), { what: "find scrolls its own document" });
      }
      await until(() => page.evaluate((id) => Object.keys(localStorage).some((k) => k.startsWith("gamma-read-pos:")
        && JSON.parse(localStorage.getItem(k))[id]?.page === 4), read), { what: "the reference records its last page" });
      const tab = (name) => page.locator(".tabGroup .tab", { hasText: name });
      await tab(title).click({ button: "right" });
      await page.getByRole("menuitem", { name: "Keep tools on this paper" }).click();
      const release = page.getByRole("button", { name: "Unpin tools from this paper" });
      await release.waitFor();
      const clickPaper = () => ref.locator(".pdfViewer").click({ position: { x: 170, y: 180 } });
      await clickPaper();
      await tab(refTitle).click();
      assertEq(current(), primary, "the reference leaves the tools on the main paper");
      // Once loaded, the two parsed PDFs should be enough to change sides.
      const loads = [];
      page.on("request", (r) => { if (new URL(r.url()).pathname.endsWith(".pdf")) loads.push(r.url()); });
      await release.click();
      await clickPaper();
      await until(() => current() === read, { what: "tools follow the reference again" });
      assertEq(await find(main).inputValue(), refTitle + " section 4");
      assertEq(await find(ref).inputValue(), title + " section 2");
      assertEq(loads.length, 0, "changing the tools' owner does not re-download either PDF");
      assertNoProblems(page);
    } finally { await ctx.close(); }
  });

  await step("tab groups: search opens two successive references in the other pane without navigating the main paper", async () => {
    user.ws = (await user.api("/api/workspaces", { method: "POST", body: { name: "References" } })).id;
    const main = await paper("Main");
    await paper("First");
    const second = await paper("Second");
    const ctx = await user.context(browser, { viewport: { width: 1600, height: 940 } });
    try {
      const translated = [];
      await fakeAiModels(ctx);
      await ctx.route("**/api/ai/translate/brief", (route) => route.fulfill({
        contentType: "application/x-ndjson", body: '{"ready":true}\n',
      }));
      await ctx.route("**/api/ai/translate", (route) => {
        const body = route.request().postDataJSON();
        translated.push(body.page_id);
        const translations = body.texts.map((text) => "Translated " + text);
        return route.fulfill({ contentType: "application/x-ndjson",
          body: JSON.stringify({ translations, model: "demo:model", cached: false }) + "\n" });
      });
      const page = await openPage(ctx, `${server.base}/?page=${main.id}&ws=${user.ws}`);
      const viewer = page.locator(".tabLiveHost .pdfViewer");
      await viewer.locator(".textLayer span").first().waitFor();
      for (const title of ["First", "Second"]) {
        await page.keyboard.press("ControlOrMeta+Shift+f");
        const input = page.locator(".searchPopover .searchInput");
        const details = page.getByRole("button", { name: "Toggle result details" });
        if ((await details.getAttribute("aria-expanded")) !== "true") await details.click();
        await input.fill(title);
        const hit = page.locator(".searchResultRow", { hasText: title }).first();
        await hit.hover();
        await hit.getByRole("button", { name: "Open in other pane" }).click();
        await page.locator(".pagePaneViewer .textLayer span", { hasText: title + " section 1" }).waitFor();
        assertEq(await page.locator(".tabGroup.framed").count(), 2);
        assertEq(new URL(page.url()).searchParams.get("block"), main.id);
        assert(await viewer.locator(".textLayer span", { hasText: "Main section 1" }).isVisible());
        if (await input.isVisible()) await page.keyboard.press("Escape");
      }
      assertEq(await page.locator(".tabGroup:not(.live) .tabStrip .tab").count(), 2);
      const ref = page.locator(".pagePaneViewer");
      await ref.getByRole("button", { name: "Translate this page", exact: true }).click();
      await ref.locator(".pdfTransText", { hasText: "Translated" }).first().waitFor({ timeout: 12000 });
      assert(translated.length && translated.every((id) => id === second.id), "only the reference was sent for translation");
      assertEq(await viewer.locator(".pdfTransLayer").count(), 0);
      await ref.getByRole("button", { name: "Show original", exact: true }).click();
      await ref.locator(".pdfTransLayer").waitFor({ state: "detached" });
      await page.locator(".tabGroup.live .tab", { hasText: "Main" }).click({ button: "right" });
      await page.getByRole("menuitem", { name: "Keep tools on this paper" }).click();
      await page.locator(".tabGroup:not(.live) .tab", { hasText: "First" }).click();
      await ref.locator(".textLayer span", { hasText: "First section 1" }).waitFor();
      assertEq(await page.getByRole("button", { name: "Unpin tools from this paper" }).count(), 1);
      assertEq(new URL(page.url()).searchParams.get("block"), main.id);
      assertNoProblems(page);
    } finally { await ctx.close(); }
  });
}
