// Tab groups side by side (workspace/TabGroups.jsx, docs/dev/tab_groups.md):
// a tab split off into a group of its own from its menu, the group left
// behind showing a view of its page, a press on that view making its group
// live with nothing on screen moving (the groups, the docked windows, the
// paper's place, the notes' rows), a press on a note landing in that note's
// editor, the docked Notes window keeping the paper's notes while the notes
// page is live, a live group's notes edited beside its sash, a tab dragged
// into the other pane, a group gone with its last tab, an empty group with
// the library in it, the arrangement kept across a reload in this browser,
// a right-click or a scrollbar press on a view leaving its group as it is,
// and the two panes' own chrome: the live one marked, the page's topbar
// buttons at each pane's strip acting on that pane, their place changed
// from a right-click, and the split's rows in the tab and bar menus.
import { Account, MAC, atRest, launchBrowser, live } from "../harness.mjs";
import { closeEditor } from "./notes.mjs";
import { waitForPdf, wheelNotch } from "./pdf.mjs";
import { comparePapers } from "./comparePapers.mjs";

export async function tabGroupScenarios({ server, browser, makePdf, step, until, assert, assertEq, assertNoProblems, openPage }) {
  await server.manage("create-user", "tabgroups-user", "tabgroups-pw");
  const user = await new Account(server, "tabgroups-user", "tabgroups-pw").login();
  await comparePapers({ server, browser, user, dragOver, dragTo });
  // Closing a browser can leave a tab save in flight. Give each step its
  // own workspace so the previous strip can never replace this one's tabs.
  let paper, notes, workspace = 0;
  async function freshWorkspace() {
    user.ws = (await user.api("/api/workspaces", { method: "POST", body: { name: `Tabs ${++workspace}` } })).id;
    const up = await user.upload("/api/uploads", makePdf([["Split paper page one", "Second line of the paper"], ["Page two of the paper"]]),
      "split.pdf", "application/pdf");
    paper = await user.api(`/api/blocks/by-doc/${up.doc_id}`, { method: "POST", body: { default_title: "Split paper", source_url: up.source_url } });
    notes = await user.api("/api/pages", { method: "POST", body: { title: "Lecture notes" } });
    await user.api("/api/blocks", { method: "POST", body: { parent_id: notes.id, content: "Lecture notes body line" } });
    // a note folded shut, its child out of sight until it is unfolded
    const folded = await user.api("/api/blocks", { method: "POST", body: { parent_id: notes.id, content: "Folded parent note" } });
    await user.api("/api/blocks", { method: "POST", body: { parent_id: folded.id, content: "Folded child note" } });
    await user.api(`/api/blocks/${folded.id}`, { method: "PUT", body: { properties: { collapsed: true } } });
  }

  const serverTabs = async () => ((await user.api("/api/prefs/open-tabs")).value || []).map((tab) => tab.title);
  const groups = (page) => page.locator(".tabGroup.framed");
  const liveGroup = (page) => page.locator(".tabGroup.framed.live");
  const readGroup = (page) => page.locator(".tabGroup.framed:not(.live)");
  // the page on screen: drawn once, in the host laid over the live group's body
  const liveView = (page) => page.locator(".tabLiveHost");
  const blockOf = (page) => new URL(page.url()).searchParams.get("block");
  const tabIn = (scope, title) => scope.locator(".tabStrip .tab", { hasText: title });
  // The notes page opened as a tab through the page palette.
  async function openNotes(page) {
    await page.keyboard.press("ControlOrMeta+p");
    const dialog = page.getByRole("dialog", { name: "Open a page" });
    await dialog.getByRole("textbox", { name: "Search pages, files, folders and labels" }).fill("Lecture notes");
    await until(async () => (await dialog.locator('[role="option"][data-kind="page"]').count()) === 1, { what: "the notes page listed" });
    await page.keyboard.press("Enter");
    await until(() => blockOf(page) === notes.id, { what: "the notes page opens" });
    await page.locator(".sidebar .blockList", { hasText: "Lecture notes body line" }).waitFor();
  }
  // Both pages open as tabs, the notes on screen: the paper by its address,
  // the notes through the page palette.
  async function openBoth(ctx) {
    const page = await openPage(ctx, `${server.base}/?page=${paper.id}&ws=${user.ws}`);
    await waitForPdf(page, 1);
    await openNotes(page);
    await until(async () => (await page.locator(live(".topbar .tabStrip .tab")).count()) === 2, { what: "both tabs in the topbar's strip" });
    return page;
  }
  // A strip as drawn: a chip as [name], a tab by its title with * when grouped.
  const drawn = (strip) => strip.locator(live(".stripGroupChip, .tab")).evaluateAll((els) => els.map((el) => (el.classList.contains("tab")
    ? `${el.querySelector(".tabTitle").textContent}${el.classList.contains("grouped") ? "*" : ""}` : `[${el.querySelector("[role=button]").getAttribute("aria-label")}]`)).join(" "));
  const shows = (strip, want) => until(async () => (await drawn(strip)) === want
    && (await strip.locator("[data-moving], [data-entering]").count()) === 0, { what: `the strip shows ${want}, at rest` });

  // Start on the title or chip, clear the drag threshold and hold the
  // pointer over the target. The drop layers appear only after we move.
  async function dragOver(page, tab, target, at) {
    const handle = tab.locator(".tabTitle, .stripGroupPill");
    await handle.hover();
    const [start, end] = await Promise.all([atRest(handle), atRest(target)]);
    await page.mouse.move(start.x + start.width / 3, start.y + start.height / 2);
    await page.mouse.down();
    await page.mouse.move(end.x + end.width * at.x, end.y + end.height * at.y, { steps: 10 });
  }
  async function dragTo(page, tab, target, at) {
    await dragOver(page, tab, target, at);
    await page.mouse.up();
  }

  await step("tab groups: Split right puts the paper in a group of its own, shown to read beside the notes being edited", async () => {
    await freshWorkspace();
    const ctx = await user.context(browser);
    const page = await openBoth(ctx);
    try {
      await tabIn(page.locator(".topbar"), "Split paper").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Split right" }).click();
      await until(async () => (await groups(page).count()) === 2, { what: "two groups" });
      assertEq(await page.locator(live(".topbar .tabStrip .tab")).count(), 0, "the topbar's strip is empty: each group carries its own");
      // the notes stay on screen, in the live group on the left
      assertEq(blockOf(page), notes.id, "the page on screen is unchanged");
      await liveView(page).locator(".sidebar .blockList", { hasText: "Lecture notes body line" }).waitFor();
      assertEq(await tabIn(liveGroup(page), "Lecture notes").getAttribute("aria-selected"), "true");
      // the paper on the right, read: its PDF rendered in the pane
      const pane = readGroup(page).locator(".pagePane");
      await pane.locator('[data-page="1"] .textLayer span').first().waitFor({ timeout: 30000 });
      assertEq(await tabIn(readGroup(page), "Split paper").getAttribute("aria-selected"), "true");
      const [left, right] = await Promise.all([liveGroup(page).boundingBox(), readGroup(page).boundingBox()]);
      assert(left.x + left.width <= right.x + 1, "the live group stands left of the paper's");
      // the page on screen covers its group's body exactly, and the docked windows stand outside the groups
      const [body, main] = await Promise.all([liveGroup(page).locator(".tabGroupBody").boundingBox(), liveView(page).locator(".main").boundingBox()]);
      for (const k of ["x", "y", "width", "height"]) assert(Math.abs(body[k] - main[k]) <= 1, `the page covers its group's body: ${JSON.stringify(main)} on ${JSON.stringify(body)}`);
      const [groupsBox, slot] = await Promise.all([page.locator(".tabGroups").boundingBox(), page.locator("[data-panel-id='slot-right']").boundingBox()]);
      assert(slot && groupsBox.x + groupsBox.width <= slot.x + 1, "the right dock slot stands beside the groups, not in one");
      assertNoProblems(page);
    } finally { await ctx.close(); }
  });

  await step("tab groups: a press on the read view makes its group live; the notes left behind render as a read view", async () => {
    await freshWorkspace();
    const ctx = await user.context(browser);
    const page = await openBoth(ctx);
    try {
      await tabIn(page.locator(".topbar"), "Split paper").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Split right" }).click();
      const pane = readGroup(page).locator(".pagePane");
      await pane.locator('[data-page="1"] .textLayer span').first().waitFor({ timeout: 30000 });
      const box = await pane.boundingBox();
      await page.mouse.click(box.x + box.width / 2, box.y + 40);
      await until(() => blockOf(page) === paper.id, { what: "the paper opens in the workbench" });
      await liveView(page).locator('.viewerWrap [data-page="1"] .textLayer span').first().waitFor({ timeout: 30000 });
      // the sash between the groups dragged in small steps: the paper on screen follows its group's
      // body in the same frame, with no resize observer loop reported (the window's error event, App's system log)
      await page.evaluate(() => { window.__roLoops = 0; window.addEventListener("error", (e) => { if (/ResizeObserver loop/.test(e.message)) window.__roLoops++; }); });
      const sash = await page.locator(".tabGroups .sash").first().boundingBox();
      await page.mouse.move(sash.x + sash.width / 2, sash.y + sash.height / 2);
      await page.mouse.down();
      for (let i = 1; i <= 24; i++) await page.mouse.move(sash.x + sash.width / 2 - i * 2, sash.y + sash.height / 2);
      await page.mouse.up();
      await page.waitForTimeout(300);
      assertEq(await page.evaluate(() => window.__roLoops), 0, "no resize observer loop while the sash moves");
      const [body2, main2] = await Promise.all([liveGroup(page).locator(".tabGroupBody").boundingBox(), liveView(page).locator(".main").boundingBox()]);
      for (const k of ["x", "y", "width", "height"]) assert(Math.abs(body2[k] - main2[k]) <= 1, `the page follows its group's body: ${JSON.stringify(main2)} on ${JSON.stringify(body2)}`);
      const [left, right] = await Promise.all([readGroup(page).boundingBox(), liveGroup(page).boundingBox()]);
      assert(left.x < right.x, "the live group is now the right one");
      // the notes, no longer live, show in their group as the notes tree draws them
      await readGroup(page).locator(".pagePane .sidebar .blockList .blockRow", { hasText: "Lecture notes body line" }).waitFor();
      assertEq(await readGroup(page).locator(".pagePane .pageTitleRow h3").textContent(), "Lecture notes");
      // the arrangement is this browser's: a reload keeps it, the paper still on screen
      // the reload waits for the tabs to reach the account, as a reader's would take longer than the push
      await until(async () => (await serverTabs()).length === 2, { what: "both tabs on the account" });
      await page.reload();
      await until(async () => (await groups(page).count()) === 2, { what: "two groups after the reload" });
      await until(() => blockOf(page) === paper.id, { what: "the paper is the page on screen" });
      await readGroup(page).locator(".pagePane .blockRow", { hasText: "Lecture notes body line" }).waitFor();
      assertNoProblems(page);
    } finally { await ctx.close(); }
  });

  // Settings › Reading & editing › Viewing PDFs › Smooth wheel scrolling
  // (shared/lib/smoothWheel.js), which the read view's viewer takes from App
  // as the live page's does (PagePane's `shared`); pdf.mjs's step is the
  // live page's.
  await step("tab groups: with Smooth wheel scrolling on, a notch over a read view's PDF glides as it does on the live page", async () => {
    await freshWorkspace();
    await user.api("/api/prefs/profile", { method: "PATCH", body: { set: { smoothWheel: true } } });
    const ctx = await user.context(browser);
    await ctx.addInitScript(() => localStorage.setItem("gamma-smooth-wheel", "1"));
    try {
      const page = await openBoth(ctx);
      await tabIn(page.locator(".topbar"), "Split paper").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Split right" }).click();
      const viewer = readGroup(page).locator(".pagePane .pdfViewer");
      await viewer.locator('[data-page="2"] .textLayer span').first().waitFor({ timeout: 30000 });
      const { trail, frames } = await wheelNotch(page, viewer, 200);
      assertEq(Math.round(trail.at(-1) - trail[0]), 200, "one notch scrolls its 200 px");
      assert(trail.length >= 5, `several positions on the way: ${trail.join(" ")}; frames ${frames.join(" ")} ms`);
      assertEq(blockOf(page), notes.id, "the wheel leaves the notes the page on screen");
      assertNoProblems(page);
    } finally {
      await ctx.close();
      await user.api("/api/prefs/profile", { method: "PATCH", body: { set: { smoothWheel: false } } });
    }
  });

  // A link's preview in a read view's PDF (pdf/linkPreviews.js previewBox):
  // the card keeps inside its viewer rather than spilling over the other
  // group, and Preview links on hover reaches that viewer as it does the
  // live page's (App's pdfReading, PagePane's `shared`). One link at each
  // side of the page, so one card meets the edge the two groups share. The
  // entries are short, so their card at its reading size fits the view (a
  // wider one goes over the window instead: tests/linkTarget.test.mjs).
  await step("tab groups: a link's preview in a read view's PDF stays inside its viewer; with Preview links on hover off a rest there opens nothing and a right-click still does", async () => {
    await freshWorkspace();
    const TOP = 792, at = (text, x, y) => ({ text, x, y: TOP - y, size: 10 });
    const entry = (n, y) => at(`[${n}] A. Writer. Tests, 2026.`, 72, y);
    const up = await user.upload("/api/uploads", makePdf([
      { runs: [at("[1] The states of the array were measured in turn.", 72, 168), at("And once more, as in [2]", 400, 200)],
        links: [{ x: 72, y: TOP - 172, w: 14, h: 14, to: [2, 72, TOP - 130] }, { x: 512, y: TOP - 204, w: 14, h: 14, to: [2, 72, TOP - 160] }] },
      { runs: [at("References", 72, 100), entry(1, 140), entry(2, 170)] },
    ]), "linked.pdf", "application/pdf");
    paper = await user.api(`/api/blocks/by-doc/${up.doc_id}`, { method: "POST", body: { default_title: "Split paper with links", source_url: up.source_url } });
    const ctx = await user.context(browser);
    try {
      const page = await openBoth(ctx);
      await tabIn(page.locator(".topbar"), "Split paper").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Split right" }).click();
      const viewer = readGroup(page).locator(".pagePane .pdfViewer");
      const boxes = viewer.locator('[data-page="1"] .pdfLinkBox');
      const card = page.locator(".linkPreview[data-drawn]");
      const middle = (r) => [r.x + r.width / 2, r.y + r.height / 2];
      const away = async (v) => {
        await page.mouse.move(v.x + v.width / 2, v.y + v.height - 20, { steps: 4 });
        await until(async () => (await page.locator(".linkPreview").count()) === 0, { what: "the card goes with the pointer" });
      };
      await until(async () => (await boxes.count()) === 2, { what: "the read view's two links" });
      const v = await viewer.boundingBox();
      let met = false;
      for (const link of await boxes.all()) {
        const [x, y] = middle(await link.boundingBox());
        await page.mouse.move(x, y, { steps: 4 });
        await card.waitFor({ timeout: 5000 });
        const c = await card.boundingBox();
        assert(c.x >= v.x - 1 && c.x + c.width <= v.x + v.width + 1, `the card inside its viewer: ${JSON.stringify(c)} in ${JSON.stringify(v)}`);
        met ||= x - c.width / 2 < v.x || x + c.width / 2 > v.x + v.width;
        await away(v);
      }
      assert(met, "a card centred on one of the links would have crossed its viewer's edge");
      await user.api("/api/prefs/profile", { method: "PATCH", body: { set: { linkPreviewHover: false } } });
      await page.evaluate(() => localStorage.setItem("gamma-link-preview-hover", "0"));
      await page.reload();
      await until(async () => (await groups(page).count()) === 2, { what: "two groups after the reload" });
      await until(async () => (await boxes.count()) === 2, { what: "the read view's links after the reload" });
      const [x, y] = middle(await boxes.first().boundingBox());
      await page.mouse.move(x, y, { steps: 4 });
      await page.waitForTimeout(700);
      assertEq(await page.locator(".linkPreview").count(), 0, "resting on a link in the read view opens nothing");
      await page.mouse.click(x, y, { button: "right" });
      await card.waitFor({ timeout: 5000 });
      assertNoProblems(page);
    } finally {
      await ctx.close();
      await user.api("/api/prefs/profile", { method: "PATCH", body: { set: { linkPreviewHover: true } } });
    }
  });

  await step("tab groups: a press on a group's view moves nothing on screen; a press on a note opens its editor where it was pressed", async () => {
    await freshWorkspace();
    const ctx = await user.context(browser);
    const page = await openBoth(ctx);
    try {
      await tabIn(page.locator(".topbar"), "Split paper").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Split right" }).click();
      const pane = readGroup(page).locator(".pagePane");
      await pane.locator('[data-page="2"]').waitFor({ timeout: 30000 });
      await pane.locator('[data-page="1"] .textLayer span').first().waitFor({ timeout: 30000 });
      // the paper's view scrolled a little, as a reader leaves it
      await pane.locator(".pdfViewer").evaluate((el) => el.scrollTo({ top: 120 }));
      await page.waitForTimeout(300);
      // What is on screen, box by box: the groups, the docked windows, the paper's first page and its
      // place, the notes' row and title, wherever each is drawn.
      const look = () => page.evaluate(() => {
        const box = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return [b.x, b.y, b.width, b.height].map((v) => Math.round(v)); };
        const viewer = document.querySelector(".pdfViewer");
        return {
          groups: [...document.querySelectorAll(".tabGroup.framed")].map(box),
          windows: [...document.querySelectorAll(".dockWindow")].map((w) => [w.querySelector(".dockGrip")?.textContent || "", box(w)]),
          notesTitle: [...document.querySelectorAll(".dockWindow .pageTitleRow h3")].map((h) => h.textContent),
          paper: viewer && { top: Math.round(viewer.scrollTop), page: box(viewer.querySelector('[data-page="1"]')) },
          row: box([...document.querySelectorAll(".blockRowWrap")].find((r) => r.textContent.includes("Lecture notes body line"))),
          list: box([...document.querySelectorAll(".tabGroup .blockList, .tabLiveHost .blockList")].find((l) => l.textContent.includes("Lecture notes body line"))),
          title: box([...document.querySelectorAll(".tabGroup .pageTitleRow h3, .tabLiveHost .pageTitleRow h3")].find((h) => h.textContent === "Lecture notes")),
        };
      });
      const before = await look();
      // the same boxes, compared as data
      const same = (x, y, what) => assertEq(JSON.stringify(x), JSON.stringify(y), what);
      same(before.notesTitle, ["Split paper"], "the docked Notes window keeps the paper's notes while the notes page is live");
      const at = await pane.boundingBox();
      await page.mouse.click(at.x + at.width * 0.6, at.y + at.height * 0.5);
      await until(() => blockOf(page) === paper.id, { what: "the paper opens" });
      await liveView(page).locator('.viewerWrap [data-page="1"] .textLayer span').first().waitFor({ timeout: 30000 });
      await readGroup(page).locator(".pagePane .blockRow", { hasText: "Lecture notes body line" }).waitFor();
      await page.waitForTimeout(500);
      const after = await look();
      same(after.groups, before.groups, "the groups stand where they stood");
      same(after.windows, before.windows, "the docked windows stand where they stood");
      same(after.notesTitle, ["Split paper"], "the Notes window shows the paper's notes, now live");
      assert(Math.abs(after.paper.top - before.paper.top) <= 2, `the paper stays at its place: ${before.paper.top} then ${after.paper.top}`);
      same(after.paper.page, before.paper.page, "the paper keeps its zoom");
      same(after.row, before.row, "the notes' row stays where it was, in the notes' view now");
      same(after.list, before.list, "the notes' list fills the same room");
      same(after.title, before.title, "the notes' title too");
      // a press on the note in the view: the notes are live again, that note's editor open, nothing moved
      const row = readGroup(page).locator(".pagePane .blockRow", { hasText: "Lecture notes body line" });
      const rb = await row.boundingBox();
      await page.mouse.click(rb.x + rb.width * 0.3, rb.y + rb.height - 10);
      await until(() => blockOf(page) === notes.id, { what: "the notes open" });
      const editor = liveView(page).locator(".blockEditorCm .cm-content");
      await editor.waitFor();
      assertEq(await editor.textContent(), "Lecture notes body line", "the pressed note's editor is open");
      await page.waitForTimeout(300);
      const last = await look();
      same(last.groups, before.groups, "the groups stand where they stood");
      same(last.windows, before.windows, "the docked windows stand where they stood");
      assert(Math.abs(last.paper.top - before.paper.top) <= 2, `the paper's view stays at its place: ${before.paper.top} then ${last.paper.top}`);
      // the paper live again; in the notes' view a folded note unfolded and its child pressed: the
      // notes open unfolded as the view had them, the child's editor open and in sight
      await page.mouse.click(at.x + at.width * 0.6, at.y + at.height * 0.5);
      await until(() => blockOf(page) === paper.id, { what: "the paper opens again" });
      const view = readGroup(page).locator(".pagePane");
      await view.locator(".blockRow", { hasText: "Folded parent note" }).locator(".collapseBtn").click();
      const child = view.locator(".blockRow", { hasText: "Folded child note" });
      await child.waitFor();
      assertEq(blockOf(page), paper.id, "unfolding a note in a view leaves the paper live");
      const cb = await child.boundingBox();
      await page.mouse.click(cb.x + cb.width * 0.3, cb.y + cb.height - 10);
      await until(() => blockOf(page) === notes.id, { what: "the notes open" });
      const childEditor = liveView(page).locator(".blockEditorCm .cm-content", { hasText: "Folded child note" });
      await childEditor.waitFor();
      const eb = await childEditor.boundingBox();
      assert(Math.abs(eb.y - cb.y) < cb.height, `the child's editor opens where it was pressed: ${eb.y} for ${cb.y}`);
      assertNoProblems(page);
    } finally { await ctx.close(); }
  });

  await step("tab groups: with Open a note with: Double-click, a click on a note in a view selects and leaves its group as it is; a double-click opens that note's editor on the live page", async () => {
    await freshWorkspace();
    const { value: profile } = await user.api("/api/prefs/profile");
    await user.api("/api/prefs/profile", { method: "PUT", body: { value: { ...(profile || {}), doubleClickEdits: true } } });
    const ctx = await user.context(browser);
    await ctx.addInitScript(() => { try { localStorage.setItem("gamma-double-click-edits", "1"); } catch {} });
    try {
      const page = await openBoth(ctx);
      await tabIn(page.locator(".topbar"), "Split paper").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Split right" }).click();
      // the paper made live: the notes left behind as a view
      const pane = readGroup(page).locator(".pagePane");
      await pane.locator('[data-page="1"] .textLayer span').first().waitFor({ timeout: 30000 });
      const at = await pane.boundingBox();
      await page.mouse.click(at.x + at.width * 0.6, at.y + at.height * 0.5);
      await until(() => blockOf(page) === paper.id, { what: "the paper opens" });
      const text = readGroup(page).locator(".pagePane .blockRow", { hasText: "Lecture notes body line" }).locator(".blockRendered");
      await text.waitFor();
      const tb = await text.boundingBox();
      const x = tb.x + 30, y = tb.y + tb.height / 2;
      // a click selects: the paper stays live, the notes a view, no editor
      await page.mouse.click(x, y);
      await page.waitForTimeout(500);
      assertEq(blockOf(page), paper.id, "a click on a note in the view leaves the paper live");
      assertEq(await page.locator(".blockEditorCm").count(), 0, "and opens no editor");
      // a double-click, at a hand's pace, hands the note over: the notes
      // live, that note's editor open
      await page.mouse.move(x, y);
      await page.mouse.down({ clickCount: 1 });
      await page.mouse.up({ clickCount: 1 });
      await page.waitForTimeout(150);
      await page.mouse.down({ clickCount: 2 });
      await page.mouse.up({ clickCount: 2 });
      await until(() => blockOf(page) === notes.id, { what: "the notes open" });
      const editor = liveView(page).locator(".blockEditorCm .cm-content");
      await editor.waitFor({ timeout: 10000 });
      assertEq(await editor.textContent(), "Lecture notes body line", "the double-clicked note's editor is open");
      await closeEditor(page);
      assertNoProblems(page);
    } finally {
      await ctx.close();
      await user.api("/api/prefs/profile", { method: "PUT", body: { value: profile || {} } });
    }
  });

  await step("tab groups: narrow notes keep their scrollbar, title, actions and text inside the pane while reading and editing", async () => {
    await freshWorkspace();
    const title = "Observations of light";
    const narrow = await user.api("/api/pages", { method: "POST", body: { title } });
    await user.api("/api/blocks", { method: "POST", body: { parent_id: narrow.id, content: "Electromagnetism and light. ".repeat(24).trim() } });
    const ctx = await user.context(browser);
    const page = await openPage(ctx, `${server.base}/?page=${narrow.id}&ws=${user.ws}`);
    try {
      await page.locator(".blockRendered").first().waitFor();
      const heading = page.locator(".titleText", { hasText: title });
      const oneLine = (await heading.boundingBox()).height;
      assertEq(await page.getByRole("button", { name: "Collapse title" }).count(), 0, "the full title fits");
      await openNotes(page);
      await tabIn(page.locator(".topbar"), "Observations").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Split right" }).click();
      const text = readGroup(page).locator(".blockRendered");
      await text.waitFor();
      const sash = await page.locator(".tabSplit > .sash").first().boundingBox();
      const right = await readGroup(page).boundingBox();
      await page.mouse.move(sash.x + sash.width / 2, sash.y + 100);
      await page.mouse.down();
      await page.mouse.move(right.x + right.width - 200, sash.y + 100, { steps: 10 });
      await page.mouse.up();

      const check = async (body) => {
        const layout = await body.evaluate((el) => {
          const pane = el.closest(".tabLiveHost, .tabGroupBody");
          const list = el.closest(".blockList");
          const title = pane.querySelector(".titleText");
          const actions = pane.querySelector(".pageActionCol");
          const box = pane.getBoundingClientRect(), t = title.getBoundingClientRect(), a = actions.getBoundingClientRect();
          return {
            width: box.width, gap: box.right - list.getBoundingClientRect().right, scrolls: list.scrollHeight > list.clientHeight,
            headerFits: (title.scrollWidth <= title.clientWidth + 1 || getComputedStyle(title).textOverflow === "ellipsis")
              && (t.right <= a.left || t.bottom <= a.top)
              && a.right <= box.right && actions.scrollWidth <= actions.clientWidth + 1,
            textFits: el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= box.right,
          };
        });
        assert(layout.width < 220 && layout.scrolls && Math.abs(layout.gap) < 1 && layout.headerFits && layout.textFits,
          `the narrow pane holds the whole header, text and scrollbar: ${JSON.stringify(layout)}`);
      };
      await check(text);
      await readGroup(page).getByRole("button", { name: "Collapse title" }).click();
      assertEq((await heading.boundingBox()).height, oneLine, "the wrapped title folds to one line");
      assert(await heading.evaluate((el) => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === "ellipsis"),
        "the end of the title is ellipsized");
      await text.click({ position: { x: 8, y: 8 } });
      await check(liveView(page).locator(".blockEditorCm .cm-line").first());
      const expand = liveView(page).getByRole("button", { name: "Expand title" });
      assertEq(await expand.getAttribute("aria-expanded"), "false", "the fold goes with the page when it becomes live");
      await expand.click();
      assert((await heading.boundingBox()).height > oneLine, "the whole title wraps again");
      await liveView(page).getByRole("button", { name: "Collapse title" }).click();
      await heading.click();
      assertEq(await page.locator(".titleEdit").inputValue(), title, "rename starts with the whole title");
      await page.locator(".titleEdit").fill("Light");
      await page.keyboard.press("Enter");
      await liveView(page).locator(".titleText", { hasText: "Light" }).waitFor();
      assertEq(await expand.count(), 0, "the shorter title no longer needs a toggle");
      assertNoProblems(page);
    } finally { await ctx.close(); }
  });

  await step("tab groups: a live group edits as any notes: its + stands clear of the sash, Enter splits, Backspace joins, and an empty note reads as a gap", async () => {
    await freshWorkspace();
    const edited = await user.api("/api/pages", { method: "POST", body: { title: "Group edits" } });
    const rows = [];
    for (const content of ["first line", "", "last line"]) {
      rows.push(await user.api("/api/blocks", { method: "POST", body: { parent_id: edited.id, content, before: rows.at(-1)?.position } }));
    }
    const lines = async () => (await user.api(`/api/blocks/${edited.id}/subtree`)).block.children.map((block) => block.content);
    const sash = () => page.locator(".tabSplit > .sash").first().boundingBox();
    const ctx = await user.context(browser);
    const page = await openPage(ctx, `${server.base}/?page=${edited.id}&ws=${user.ws}`);
    try {
      await page.locator(".sidebar .blockList", { hasText: "first line" }).waitFor();
      await openNotes(page);
      await tabIn(page.locator(".topbar"), "Group edits").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Split right" }).click();
      const pane = readGroup(page).locator(".pagePane");
      await pane.locator(".blockRow", { hasText: "first line" }).waitFor();
      // the empty note keeps its line in the view, as in the live notes
      assertEq(await pane.locator(".blockRowWrap").count(), 3, "the empty note reads as a gap");
      const gap = await pane.locator(`.blockRowWrap[data-block-id="${rows[1].id}"]`).boundingBox();
      assert(gap && gap.height >= 16, `the empty note takes a line: ${JSON.stringify(gap)}`);
      const box = await pane.boundingBox();
      await page.mouse.click(box.x + box.width / 2, box.y + box.height - 60);
      await until(() => blockOf(page) === edited.id, { what: "the page live in the right group" });
      const row = liveView(page).locator(`.sortableBlockWrap[data-block-id="${rows[0].id}"]`);
      await row.waitFor();
      const before = await sash();
      await row.hover();
      const add = await row.locator(".addHandle").first().boundingBox();
      assert(add.x >= before.x + before.width + 5.99, "the + stands clear of the sash's press margin");
      await page.mouse.click(add.x + 1, add.y + add.height / 2);
      await until(async () => (await lines()).length === 4, { what: "the + added a block" });
      assertEq((await sash()).x, before.x, "the press moved no sash");
      await page.keyboard.type("typed");
      await page.keyboard.press("Enter");
      await page.keyboard.type("after");
      await page.keyboard.press("Home");
      await page.keyboard.press("Backspace");
      await closeEditor(page);
      await until(async () => (await lines()).join("|") === "first line|typedafter||last line", { what: "Enter split and Backspace joined" });
      assertNoProblems(page);
    } finally { await ctx.close(); }
  });

  await step("tab groups: drag from the topbar to split right, then drag the last tab back to the other strip", async () => {
    await freshWorkspace();
    const ctx = await user.context(browser);
    const page = await openBoth(ctx);
    try {
      const topbar = page.locator(".topbar");
      const strip = topbar.locator(".tabStrip");
      await shows(strip, "Split paper Lecture notes");
      await dragOver(page, tabIn(topbar, "Split paper"), page.locator(".tabGroups"), { x: 0.96, y: 0.5 });
      await page.locator(".tabDropZone.zone-right").waitFor();
      assertEq(await groups(page).count(), 0, "the preview leaves the strip intact until release");
      assertEq(await drawn(strip), "Split paper Lecture notes");
      await page.mouse.up();
      await until(async () => (await groups(page).count()) === 2, { what: "the paper splits off to the right" });
      const left = liveGroup(page), right = readGroup(page);
      await shows(left.locator(".tabStrip"), "Lecture notes");
      await shows(right.locator(".tabStrip"), "Split paper");
      await right.locator('[data-page="1"] .textLayer span').first().waitFor({ timeout: 30000 });
      const [a, b] = await Promise.all([atRest(left), atRest(right)]);
      assert(a.x + a.width <= b.x + 1, "the paper is to the right of the notes");
      assertEq(blockOf(page), notes.id, "dragging the paper out leaves the notes live");
      await dragOver(page, tabIn(right, "Split paper"), left.locator(".tabStrip"), { x: 0.9, y: 0.5 });
      const marker = left.locator(".tabInsertion");
      const last = await tabIn(left, "Lecture notes").boundingBox();
      const end = await atRest(marker);
      assert(Math.abs(end.x + end.width / 2 - last.x - last.width) <= 6, "one marker just after the last tab");
      assertEq(await page.locator(".tabDropZone, .dropEnd, .tabInsertion").count(), 1, "no second line or page tint");
      await page.mouse.move(last.x + 10, last.y + last.height / 2);
      const start = await atRest(marker);
      assert(Math.abs(start.x + start.width / 2 - last.x) <= 6, "the marker moves to the start of the strip");
      await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
      await left.locator(".tabDropZone.zone-center").waitFor();
      assertEq(await marker.count(), 0, "the pane preview replaces the strip marker");
      await page.mouse.move(last.x + last.width + 10, last.y + last.height / 2);
      await marker.waitFor();
      assertEq(await page.locator(".tabDropZone").count(), 0, "only the strip marker returns");
      assertEq(await groups(page).count(), 2, "both groups remain until release");
      await page.mouse.up();
      await until(async () => (await groups(page).count()) === 0, { what: "the empty pane and the split disappear" });
      await shows(strip, "Lecture notes Split paper");
      await until(() => blockOf(page) === paper.id, { what: "the returned paper opens in the single pane" });
      await waitForPdf(page, 1);
      assertEq(await page.locator(live(".tabDropLayer")).count(), 0, "the drop layers are gone");
      assertNoProblems(page);
    } finally { await ctx.close(); }
  });

  await step("tab groups: an edge stacks a dragged tab, the middle takes it unless Escape cancels, closing the last tab removes its pane", async () => {
    await freshWorkspace();
    const ctx = await user.context(browser);
    const page = await openBoth(ctx);
    try {
      await tabIn(page.locator(".topbar"), "Split paper").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Split right" }).click();
      await until(async () => (await groups(page).count()) === 2, { what: "two groups" });
      // while a tab is dragged, what lies under the pointer over the live group is its drop layer,
      // not the page laid over its body
      await dragOver(page, tabIn(readGroup(page), "Split paper"), liveGroup(page).locator(".tabGroupBody"), { x: 0.5, y: 0.5 });
      await liveGroup(page).locator(".tabDropZone.zone-center").waitFor();
      const over = await liveGroup(page).locator(".tabGroupBody").evaluate((body) => {
        const b = body.getBoundingClientRect();
        return !!document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)?.closest(".tabDropLayer");
      });
      assert(over, "the live group's drop layer is over its page");
      await page.keyboard.press("Escape");
      await until(async () => (await page.locator(live(".tabDropLayer")).count()) === 0, { what: "the drop layers go with the drag" });
      await page.mouse.up();
      assertEq(await groups(page).count(), 2, "Escape cancels the move even when released over the other pane");
      await shows(liveGroup(page).locator(".tabStrip"), "Lecture notes");
      await shows(readGroup(page).locator(".tabStrip"), "Split paper");
      assertEq(blockOf(page), notes.id, "the notes stay live");
      // The notes move under the paper. Their former pane disappears.
      await dragOver(page, tabIn(liveGroup(page), "Lecture notes"), readGroup(page).locator(".tabGroupBody"), { x: 0.5, y: 0.96 });
      await readGroup(page).locator(".tabDropZone.zone-bottom").waitFor();
      await page.mouse.up();
      await until(async () => (await liveGroup(page).boundingBox()).y > (await readGroup(page).boundingBox()).y, { what: "the notes below the paper" });
      assertEq(blockOf(page), notes.id, "the live page went with the tab");
      // Dropping over the middle moves the notes into the paper's group.
      await dragOver(page, tabIn(liveGroup(page), "Lecture notes"), readGroup(page).locator(".tabGroupBody"), { x: 0.5, y: 0.5 });
      await readGroup(page).locator(".tabDropZone.zone-center").waitFor();
      await page.mouse.up();
      await until(async () => (await groups(page).count()) === 0, { what: "one group, unframed" });
      await until(async () => (await page.locator(live(".topbar .tabStrip .tab")).count()) === 2, { what: "both tabs in the topbar's strip" });
      assertEq(blockOf(page), notes.id, "the notes stay on screen");
      assertEq(await page.locator(live(".tabDropLayer")).count(), 0, "the drop layers go with the drag");
      // split again; the paper's tab closed: its group goes, and the one group's strip is the topbar's again
      await tabIn(page.locator(".topbar"), "Split paper").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Split right" }).click();
      await until(async () => (await groups(page).count()) === 2, { what: "two groups again" });
      await tabIn(readGroup(page), "Split paper").hover();
      await tabIn(readGroup(page), "Split paper").locator(".tabClose").click();
      await until(async () => (await groups(page).count()) === 0, { what: "one group, unframed" });
      await until(async () => (await page.locator(live(".topbar .tabStrip .tab")).count()) === 1, { what: "the topbar's strip holds the one tab" });
      assertEq(blockOf(page), notes.id);
      assertNoProblems(page);
    } finally { await ctx.close(); }
  });

  await step("tab groups: split down, swap, turn the split, maximize and restore, then split a pane again", async () => {
    await freshWorkspace();
    const ctx = await user.context(browser);
    const page = await openBoth(ctx);
    try {
      const choose = async (scope, title, name) => {
        await tabIn(scope, title).click({ button: "right" });
        if (await groups(page).count()) await page.getByRole("menuitem", { name: "Arrange panes" }).click();
        await page.getByRole("menuitem", { name, exact: true }).click();
      };
      await choose(page.locator(".topbar"), "Split paper", "Split down");
      const reader = readGroup(page).locator(".pagePane .pdfViewer");
      await reader.locator(".textLayer span").first().waitFor();
      const held = await reader.elementHandle();
      const notesPane = liveGroup(page);
      const paperPane = readGroup(page);
      assert((await paperPane.boundingBox()).y > (await notesPane.boundingBox()).y, "the paper opens below");
      await choose(paperPane, "Split paper", "Swap panes");
      assert((await paperPane.boundingBox()).y < (await notesPane.boundingBox()).y, "the paper moves above the notes");
      await choose(notesPane, "Lecture notes", "Change split direction");
      const before = await notesPane.boundingBox();
      assert((await paperPane.boundingBox()).x < before.x, "the paper moves to the left");
      await choose(notesPane, "Lecture notes", "Maximize pane");
      await paperPane.waitFor({ state: "hidden" });
      const full = await notesPane.boundingBox();
      assert(Math.abs(full.width - (await page.locator(".tabGroups").boundingBox()).width) < 2, "the notes take the full width");
      await notesPane.getByRole("button", { name: "Restore panes" }).click();
      await paperPane.waitFor();
      assert(Math.abs(before.width - (await notesPane.boundingBox()).width) < 2, "the original sash position is back");
      assert(await held.evaluate((el) => el.isConnected), "the paper stays mounted through layout changes");
      assertEq(blockOf(page), notes.id);
      await choose(paperPane, "Split paper", "Split down");
      await until(async () => (await groups(page).count()) === 3 && !blockOf(page), { what: "a third pane with the library" });
      const panes = await groups(page).evaluateAll((all) => all.map((el) => el.getBoundingClientRect().toJSON()));
      assert(panes[0].y < panes[1].y && panes[0].x === panes[1].x && panes[2].x > panes[0].x, "a stack beside the notes");
      assertNoProblems(page);
    } finally { await ctx.close(); }
  });

  await step("tab groups: two panes, the live one marked, the page's buttons at each pane's strip acting on that pane", async () => {
    await freshWorkspace();
    const ctx = await user.context(browser);
    const page = await openBoth(ctx);
    try {
      // one group: the bar's own right-click splits it, the page on screen (the notes) going right
      const strip = await page.locator(".topbar .tabStrip").boundingBox();
      await page.mouse.click(strip.x + strip.width - 8, strip.y + strip.height / 2, { button: "right" });
      await page.getByRole("menuitem", { name: "Split right" }).click();
      await until(async () => (await groups(page).count()) === 2, { what: "two panes" });
      assertEq(blockOf(page), notes.id, "the notes stay on screen");
      const [paperSide, notesSide] = await Promise.all([readGroup(page).boundingBox(), liveGroup(page).boundingBox()]);
      assert(paperSide.x + paperSide.width <= notesSide.x + 1, "the notes in a pane of their own on the right");
      await readGroup(page).locator('.pagePane [data-page="1"] .textLayer span').first().waitFor({ timeout: 30000 });
      // the line on the strip is the live pane's alone
      const mark = (loc) => loc.evaluate((el) => getComputedStyle(el, "::after").borderTopWidth);
      assertEq(await mark(liveGroup(page)), "2px", "the live pane is marked");
      assertEq(await mark(readGroup(page)), "0px", "the other is not");
      // Search, Share and the View menu stand at each pane's strip; Add stays on the top bar
      const top = page.locator(".topbar:not(.paneBar)");
      assertEq(await top.locator('[data-guide="header.search"]').count(), 0, "no Search on the top bar while split");
      assertEq(await top.locator('[data-guide="header.add"]').count(), 1, "Add stays on top");
      for (const id of ["search", "share", "view"]) {
        assertEq(await page.locator(`.tabLiveBar [data-guide="header.${id}"]`).count(), 1, `the live pane's ${id} is the item itself`);
        assertEq(await readGroup(page).locator(`.paneBar [data-bar-item="${id}"]`).count(), 1, `the other pane's ${id} stands for it`);
      }
      // the live pane's bar is drawn once, over the end of the live pane's strip
      const barOnLive = async () => {
        const [bar, head] = await Promise.all([page.locator(".tabLiveBar").boundingBox(), liveGroup(page).locator(".tabGroupHead").boundingBox()]);
        return !!bar && !!head && bar.x >= head.x && bar.x + bar.width <= head.x + head.width + 1 && Math.abs(bar.y - head.y) <= 1;
      };
      await until(barOnLive, { what: "the live bar at the end of the live pane's strip" });
      // the other pane's Search: that pane goes live and the search opens under it, on its page
      await readGroup(page).locator('.paneBar [data-bar-item="search"]').click();
      await until(() => blockOf(page) === paper.id, { what: "the paper's pane is live" });
      await page.locator(".tabLiveBar .searchPopover").waitFor();
      const [left, right] = await Promise.all([liveGroup(page).boundingBox(), readGroup(page).boundingBox()]);
      assert(left.x + left.width <= right.x + 1, "the live pane is now the paper's, on the left");
      assertEq(await mark(liveGroup(page)), "2px", "the mark went with it");
      await until(barOnLive, { what: "the bar went with it" });
      // the search is the same one whichever pane is live: a query typed stays across a switch
      await page.locator('[data-guide="search.input"]').fill("Second line");
      await page.keyboard.press("Escape");
      await until(async () => (await page.locator(live(".searchPopover")).count()) === 0, { what: "the search closed" });
      const notesView = await readGroup(page).locator(".pagePane").boundingBox();
      await page.mouse.click(notesView.x + notesView.width / 2, notesView.y + notesView.height * 0.7);
      await until(() => blockOf(page) === notes.id, { what: "the notes' pane is live again" });
      await until(barOnLive, { what: "the bar back on the notes' pane" });
      await page.locator('.tabLiveBar [data-guide="header.search"]').click();
      assertEq(await page.locator('[data-guide="search.input"]').inputValue(), "Second line", "the query kept");
      await page.keyboard.press("Escape");
      await until(async () => (await page.locator(live(".searchPopover")).count()) === 0, { what: "the search closed" });
      // a right-click on an item: where it stands while split, Search to the top bar and back
      await page.locator('.tabLiveBar [data-guide="header.search"]').click({ button: "right" });
      assertEq(await page.getByRole("menuitemradio", { name: "Show in each pane" }).getAttribute("aria-checked"), "true");
      await page.getByRole("menuitemradio", { name: "Show on the top bar" }).click();
      await until(async () => (await top.locator('[data-guide="header.search"]').count()) === 1, { what: "Search on the top bar" });
      assertEq(await page.locator(live('.tabLiveBar [data-guide="header.search"], .paneBar [data-bar-item="search"]')).count(), 0, "and in no pane");
      await top.locator('[data-guide="header.search"]').click({ button: "right" });
      await page.getByRole("menuitemradio", { name: "Show in each pane" }).click();
      await until(async () => (await page.locator('.tabLiveBar [data-guide="header.search"]').count()) === 1, { what: "Search back in the panes" });
      // A pane can split again, or the tab can move to the other pane.
      await tabIn(readGroup(page), "Split paper").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Move to the other pane" }).waitFor();
      await page.getByRole("menuitem", { name: "Arrange panes" }).click();
      await page.getByRole("menuitem", { name: "Split right" }).waitFor();
      await page.getByRole("menuitem", { name: "Split down" }).waitFor();
      await page.keyboard.press("Escape");
      // a pane strip's own right-click joins the panes
      const paneStrip = await liveGroup(page).locator(".tabStrip").boundingBox();
      await page.mouse.click(paneStrip.x + paneStrip.width - 8, paneStrip.y + paneStrip.height / 2, { button: "right" });
      await page.getByRole("menuitem", { name: "Join panes" }).click();
      await until(async () => (await groups(page).count()) === 0, { what: "one group again" });
      assertEq(await top.locator('[data-guide="header.search"]').count(), 1, "Search back on the top bar with one group");
      assertEq(await page.locator(live(".tabLiveBar")).count(), 0, "and no pane bar");
      assertEq(blockOf(page), notes.id);
      assertNoProblems(page);
    } finally { await ctx.close(); }
  });

  await step("tab groups: the only tab split off opens an empty group with the library in it, closed from its view", async () => {
    await freshWorkspace();
    const ctx = await user.context(browser);
    const page = await openPage(ctx, `${server.base}/?page=${paper.id}&ws=${user.ws}`);
    try {
      await waitForPdf(page, 1);
      await until(async () => (await page.locator(live(".topbar .tabStrip .tab")).count()) === 1, { what: "the paper's tab" });
      await tabIn(page.locator(".topbar"), "Split paper").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Split right" }).click();
      await until(async () => (await groups(page).count()) === 2, { what: "two groups" });
      // the new, empty group is live and shows the library; the paper reads on the left
      await until(() => !blockOf(page), { what: "the library is on screen" });
      await liveView(page).locator(".fileRow", { hasText: "Split paper" }).waitFor();
      await readGroup(page).locator('.pagePane [data-page="1"] .textLayer span').first().waitFor({ timeout: 30000 });
      // a page picked there opens in that group
      await liveView(page).locator(".fileRow", { hasText: "Lecture notes" }).dblclick();
      await until(() => blockOf(page) === notes.id, { what: "the notes open" });
      await until(async () => (await tabIn(liveGroup(page), "Lecture notes").count()) === 1, { what: "its tab in the live group's strip" });
      // Join from a tab's menu: one group again, the notes still on screen
      await tabIn(liveGroup(page), "Lecture notes").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Join panes" }).click();
      await until(async () => (await groups(page).count()) === 0, { what: "one group" });
      await until(async () => (await page.locator(live(".topbar .tabStrip .tab")).count()) === 2, { what: "both tabs in the topbar's strip" });
      assertEq(blockOf(page), notes.id);
      // the notes closed, the paper alone again: Split right opens an empty group, live, with the library;
      // a press on the paper's view takes the live role back, and the empty group, no longer live, closes from its own view
      await tabIn(page.locator(".topbar"), "Lecture notes").hover();
      await tabIn(page.locator(".topbar"), "Lecture notes").locator(".tabClose").click();
      // the close goes back to the library the notes were opened from, as it always did
      await until(() => !blockOf(page), { what: "the library, where the notes were opened from" });
      // Split straight from the library, with no active tab in this pane.
      await tabIn(page.locator(".topbar"), "Split paper").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Split right" }).click();
      await until(async () => (await groups(page).count()) === 2 && !blockOf(page), { what: "an empty live group" });
      const view = readGroup(page).locator(".pagePane");
      await view.locator('[data-page="1"] .textLayer span').first().waitFor({ timeout: 30000 });
      const at = await view.boundingBox();
      await page.mouse.click(at.x + at.width / 2, at.y + 30);
      await until(() => blockOf(page) === paper.id, { what: "the paper opens again" });
      await readGroup(page).locator(".pagePaneEmpty").waitFor();
      await readGroup(page).getByRole("button", { name: "Close this pane" }).click();
      await until(async () => (await groups(page).count()) === 0, { what: "one group again" });
      assertEq(blockOf(page), paper.id);
      assertNoProblems(page);
    } finally { await ctx.close(); }
  });

  await step("tab groups: a right-click or a press on its scrollbar leaves a read view's group as it is; a click makes it live", async () => {
    await freshWorkspace();
    // Scrollbars that take room and presses, as Windows and Linux draw them (the suite's browser hides them).
    const shown = await launchBrowser({ scrollbars: true });
    const ctx = await user.context(shown);
    try {
      const page = await openBoth(ctx);
      await tabIn(page.locator(".topbar"), "Split paper").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Split right" }).click();
      const scroller = readGroup(page).locator(".pagePane .pdfViewer");
      await readGroup(page).locator('.pagePane [data-page="1"] .textLayer span').first().waitFor({ timeout: 30000 });
      // a right-click on the paper's page: no switch, whatever the platform sends after the release
      const box = await readGroup(page).locator(".pagePane").boundingBox();
      await page.mouse.click(box.x + box.width / 2, box.y + 60, { button: "right" });
      await page.keyboard.press("Escape");
      await page.waitForTimeout(400);
      assertEq(blockOf(page), notes.id, "a right-click opens nothing");
      assertEq(await readGroup(page).locator(".pagePane").count(), 1, "the paper still reads in its pane");
      // a press on the viewer's scrollbar track: it scrolls the view, and the notes stay live.
      // A Mac draws overlay scrollbars, which take no room and have no track to press.
      if (!MAC) {
        const bar = await scroller.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return { width: el.offsetWidth - el.clientLeft - el.clientWidth, x: r.left + el.clientLeft + el.clientWidth,
            y: r.top + r.height * 0.8, thumbY: r.top + 24, overflows: el.scrollHeight > el.clientHeight, top: el.scrollTop };
        });
        assert(bar.overflows && bar.width >= 4, `the read view shows a scrollbar: ${JSON.stringify(bar)}`);
        // The divider's mouse margin used to reach over the thumb. Sample the
        // painted thumb itself, since its :hover colour isn't exposed in the DOM.
        const sash = page.locator('[data-panel-id="slot-center"] + .sash');
        await sash.hover();
        await until(async () => (await sash.getAttribute("data-resize-handle-state")) === "hover", { what: "the divider highlights" });
        const thumbPixel = () => page.screenshot({ clip: { x: Math.floor(bar.x + bar.width / 2), y: Math.floor(bar.thumbY), width: 1, height: 1 } });
        const resting = shown.browserType().name() === "chromium" ? await thumbPixel() : null;
        await page.mouse.move(bar.x + bar.width - 3, bar.thumbY);
        await until(async () => (await sash.getAttribute("data-resize-handle-state")) === "inactive", { what: "the scrollbar thumb clears the divider highlight" });
        if (resting) assert(!resting.equals(await thumbPixel()), "the thumb highlights on hover");
        await page.mouse.click(bar.x + bar.width / 2, bar.y);
        await until(async () => (await scroller.evaluate((el) => el.scrollTop)) > bar.top, { what: "the track press scrolls the view" });
        await page.waitForTimeout(400);
        assertEq(blockOf(page), notes.id, "a scrollbar press opens nothing");
        assertEq(await liveView(page).locator(".sidebar .blockList", { hasText: "Lecture notes body line" }).count(), 1, "the notes stay live");
      }
      // a plain click on the page makes the group live
      await page.mouse.click(box.x + box.width / 2, box.y + 60);
      await until(() => blockOf(page) === paper.id, { what: "the paper opens in the workbench" });
      assertNoProblems(page);
    } finally { await ctx.close(); await shown.close(); }
  });

  await step("tab groups: holding a tab at the end scrolls the strip, and Escape keeps its order", async () => {
    await freshWorkspace();
    const tabs = [{ id: notes.id, title: "Lecture notes" }];
    for (let i = 1; i <= 10; i++) {
      const title = `Chapter ${i}`;
      const page = await user.api("/api/pages", { method: "POST", body: { title } });
      tabs.push({ id: page.id, title });
    }
    await user.api("/api/prefs/open-tabs", { method: "PUT", body: { value: tabs } });
    const ctx = await user.context(browser, { viewport: { width: 1100, height: 800 } });
    try {
      const page = await openPage(ctx, `${server.base}/?page=${notes.id}&ws=${user.ws}`);
      const strip = page.locator(".topbar .tabStrip");
      const order = tabs.map((tab) => tab.title).join(" ");
      await shows(strip, order);
      await dragOver(page, tabIn(page.locator(".topbar"), "Lecture notes"), strip, { x: 0.995, y: 0.5 });
      await until(() => strip.evaluate((el) => el.scrollLeft > 0), { what: "the strip scrolls under the held pointer" });
      await page.keyboard.press("Escape");
      await page.mouse.up();
      await shows(strip, order);
      assertEq(blockOf(page), notes.id);
      assertNoProblems(page);
    } finally { await ctx.close(); }
  });

  await step("tab groups: the strip is one Tab stop: the arrows, Home and End walk the tabs, Enter opens one, Ctrl+→ moves it, Delete closes it", async () => {
    await freshWorkspace();
    const ctx = await user.context(browser);
    const page = await openBoth(ctx);
    try {
      const strip = page.locator(".topbar .tabStrip");
      const focused = () => page.evaluate(() => document.activeElement.closest('[role="tab"]')?.querySelector(".tabTitle").textContent ?? document.activeElement.tagName);
      const key = async (name, want, what) => { await page.keyboard.press(name); assertEq(await focused(), want, what); };
      await shows(strip, "Split paper Lecture notes");
      assertEq(await strip.locator('button:not([tabindex="-1"]), [tabindex="0"]').count(), 1, "one Tab stop, the close buttons none");
      await page.locator(".homeBtn").focus();
      await key("Tab", "Lecture notes", "Tab reaches the open tab");
      await key("ArrowLeft", "Split paper", "← goes to the tab before it");
      await key("End", "Lecture notes", "End goes to the last");
      await key("Home", "Split paper", "Home goes to the first");
      assertEq(blockOf(page), notes.id, "walking the strip opens nothing");
      await page.keyboard.press("Enter");
      await until(() => blockOf(page) === paper.id, { what: "Enter opens the tab" });
      await waitForPdf(page, 1);
      await page.keyboard.press("ControlOrMeta+ArrowRight");
      await shows(strip, "Lecture notes Split paper");
      assertEq(await focused(), "Split paper", "the tab moved keeps the focus");
      await page.keyboard.press("Delete");
      await until(() => blockOf(page) === notes.id, { what: "Delete closes the tab, and its neighbour opens" });
      await shows(strip, "Lecture notes");
      assertEq(await focused(), "Lecture notes", "the focus went to the neighbour");
      // a press leaves the keys to the page
      await page.locator(".homeBtn").focus();
      await tabIn(page.locator(".topbar"), "Lecture notes").click();
      assertEq(await focused(), "BODY", "a pressed tab takes no focus");
      assertNoProblems(page);
    } finally { await ctx.close(); }
  });

  await step("strip groups: a tab put in a new group gets a named chip, tabs join and leave it by dragging, collapsing it opens a tab outside it, and the group reaches another browser", async () => {
    await freshWorkspace();
    const reading = await user.api("/api/pages", { method: "POST", body: { title: "Reading list" } });
    await user.api("/api/prefs/open-tabs", { method: "PUT", body: { value: [
      { id: paper.id, title: "Split paper" }, { id: notes.id, title: "Lecture notes" }, { id: reading.id, title: "Reading list" },
    ] } });
    const ctx = await user.context(browser);
    const page = await openPage(ctx, `${server.base}/?page=${notes.id}&ws=${user.ws}`);
    const topbar = page.locator(".topbar");
    const strip = topbar.locator(".tabStrip");
    const chip = strip.locator(live(".stripGroupChip"));
    const editor = page.getByRole("dialog", { name: "Tab group" });
    try {
      await shows(strip, "Split paper Lecture notes Reading list");
      // a new group: its editor opens under its chip with the name to type and a colour to pick
      await tabIn(topbar, "Split paper").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Add tab to new group" }).click();
      const name = editor.getByRole("textbox", { name: "Group name" });
      await until(() => name.evaluate((el) => el === document.activeElement), { what: "the name field focused" });
      await name.fill("Reading");
      const green = editor.getByRole("button", { name: "Green" });
      const border = () => green.evaluate((el) => getComputedStyle(el).borderColor);
      await name.hover();
      const resting = await border();
      await green.hover();
      assert((await border()) !== resting, "the swatch highlights before it is selected");
      await green.click();
      assertEq(await editor.getByRole("button", { name: "Green" }).getAttribute("aria-pressed"), "true");
      await name.press("Enter");
      await editor.waitFor({ state: "detached" });
      await shows(strip, "[Reading] Split paper* Lecture notes Reading list");
      // Jump back across the source in a single pointer move. Moving
      // the marker must leave the source tab holding pointer capture.
      const target = await tabIn(topbar, "Split paper").boundingBox();
      await dragOver(page, tabIn(topbar, "Lecture notes"), tabIn(topbar, "Reading list"), { x: 0.65, y: 0.5 });
      await strip.locator(".tabInsertion").waitFor();
      await page.mouse.move(target.x + target.width * 0.35, target.y + target.height / 2);
      await strip.locator(".stripGroupChip + .tabInsertion").waitFor();
      await page.mouse.up();
      await shows(strip, "[Reading] Lecture notes* Split paper* Reading list");
      // another browser of the account shows the group once the tabs reach the server
      await until(async () => ((await user.api("/api/prefs/open-tabs")).value || []).filter((tab) => tab.group?.title === "Reading").length === 2,
        { what: "the group on the server" });
      const other = await user.context(browser);
      try {
        const otherPage = await openPage(other, `${server.base}/?page=${reading.id}&ws=${user.ws}`);
        await shows(otherPage.locator(".topbar .tabStrip"), "[Reading] Lecture notes* Split paper* Reading list");
      } finally { await other.close(); }
      // a drag over the strip's own padding, short of its end, moves nothing
      await dragTo(page, tabIn(topbar, "Split paper"), strip, { x: 0.02, y: 0.01 });
      await page.waitForTimeout(300);
      assertEq(await drawn(strip), "[Reading] Lecture notes* Split paper* Reading list", "nothing moved");
      await page.reload();
      await shows(strip, "[Reading] Lecture notes* Split paper* Reading list");
      // collapsing the group the page on screen is in opens the tab outside it,
      // once the strip knows that page (its tab selected): the URL names it
      // from the reload on, and a press before collapses the group alone
      await until(async () => (await tabIn(topbar, "Lecture notes").getAttribute("aria-selected")) === "true", { what: "the notes' tab selected" });
      await chip.click();
      await until(() => blockOf(page) === reading.id, { what: "the tab outside the group opens" });
      await shows(strip, "[Reading] Reading list");
      assertEq(await chip.getByRole("button").getAttribute("aria-expanded"), "false");
      // a grouped page opened from elsewhere opens its group again
      await openNotes(page);
      await shows(strip, "[Reading] Lecture notes* Split paper* Reading list");
      // the chip dragged carries its group past a tab
      await dragTo(page, chip, tabIn(topbar, "Reading list"), { x: 0.65, y: 0.5 });
      await shows(strip, "Reading list [Reading] Lecture notes* Split paper*");
      // and Ctrl+← / → from the keyboard, as Chrome's header
      await chip.getByRole("button").focus();
      await page.keyboard.press("ControlOrMeta+ArrowLeft");
      await shows(strip, "[Reading] Lecture notes* Split paper* Reading list");
      await page.keyboard.press("ControlOrMeta+ArrowRight");
      await shows(strip, "Reading list [Reading] Lecture notes* Split paper*");
      // and the editor's Move left and Move right, for a finger, which has neither the drag nor the keys
      const move = (side) => editor.getByRole("button", { name: `Move ${side}`, exact: true });
      await chip.click({ button: "right" });
      await move("left").click();
      await shows(strip, "[Reading] Lecture notes* Split paper* Reading list");
      await chip.click({ button: "right" });
      await move("right").click();
      await shows(strip, "Reading list [Reading] Lecture notes* Split paper*");
      // a tab dragged past a tab outside the group leaves it; the tab menu puts it back, at the group's end
      await dragTo(page, tabIn(topbar, "Split paper"), tabIn(topbar, "Reading list"), { x: 0.35, y: 0.5 });
      await shows(strip, "Split paper Reading list [Reading] Lecture notes*");
      // a tab's menu moves it a place, as its drag over the tab beside it does (stripGroups.test's stepTarget has where it cannot)
      const tabMove = (side) => page.getByRole("menuitem", { name: `Move ${side}`, exact: true });
      await tabIn(topbar, "Split paper").click({ button: "right" });
      await tabMove("right").click();
      await shows(strip, "Reading list Split paper [Reading] Lecture notes*");
      await tabIn(topbar, "Split paper").click({ button: "right" });
      await tabMove("left").click();
      await shows(strip, "Split paper Reading list [Reading] Lecture notes*");
      await tabIn(topbar, "Split paper").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Add tab to group" }).click();
      await page.getByRole("menuitem", { name: "Reading", exact: true }).click();
      await shows(strip, "Reading list [Reading] Lecture notes* Split paper*");
      // Close group closes both its tabs, the page on screen among them; the page viewed before them comes forward
      await chip.click({ button: "right" });
      await editor.getByRole("button", { name: "Close group" }).click();
      await shows(strip, "Reading list");
      await until(() => blockOf(page) === reading.id, { what: "the page viewed before comes forward" });
      assertNoProblems(page);
    } finally { await ctx.close(); }
  });

  await step("strip groups: a group moves whole to the other pane with the page on screen still on screen; a group holding every tab collapses to the library", async () => {
    await freshWorkspace();
    const reading = await user.api("/api/pages", { method: "POST", body: { title: "Reading list" } });
    const glossary = await user.api("/api/pages", { method: "POST", body: { title: "Glossary" } });
    const group = { id: "readinggroup", title: "Reading", color: "green" };
    await user.api("/api/prefs/open-tabs", { method: "PUT", body: { value: [
      { id: paper.id, title: "Split paper", group }, { id: notes.id, title: "Lecture notes", group },
      { id: glossary.id, title: "Glossary" }, { id: reading.id, title: "Reading list" },
    ] } });
    const ctx = await user.context(browser);
    const page = await openPage(ctx, `${server.base}/?page=${notes.id}&ws=${user.ws}`);
    const topbar = page.locator(".topbar");
    try {
      await shows(topbar.locator(".tabStrip"), "[Reading] Split paper* Lecture notes* Glossary Reading list");
      await tabIn(topbar, "Reading list").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Split right" }).click();
      await until(async () => (await groups(page).count()) === 2, { what: "two panes" });
      await liveGroup(page).locator(live(".stripGroupChip")).click({ button: "right" });
      await page.getByRole("dialog", { name: "Tab group" }).getByRole("button", { name: "Move group to the other pane" }).click();
      await shows(readGroup(page).locator(".tabStrip"), "Glossary");
      await shows(liveGroup(page).locator(".tabStrip"), "Reading list [Reading] Split paper* Lecture notes*");
      assertEq(blockOf(page), notes.id, "the page on screen stays, in the pane its group went to");
      // one pane again, every other tab closed: collapsing the group shows the library
      await tabIn(liveGroup(page), "Reading list").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Join panes" }).click();
      await until(async () => (await groups(page).count()) === 0, { what: "one pane" });
      for (const title of ["Glossary", "Reading list"]) await page.getByRole("button", { name: `Close ${title}`, exact: true }).click();
      const strip = topbar.locator(".tabStrip");
      await shows(strip, "[Reading] Split paper* Lecture notes*");
      await strip.locator(live(".stripGroupChip")).click();
      await until(() => !blockOf(page), { what: "the library" });
      await shows(strip, "[Reading]");
      assertNoProblems(page);
    } finally { await ctx.close(); }
  });
}
