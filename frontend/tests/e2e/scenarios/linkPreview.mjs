import { Account, assertOpensInPlace, settingsPane } from "../harness.mjs";
import { waitForPdf } from "./pdf.mjs";

// The preview of a link inside a PDF (pdf/LinkPreview.jsx, docs/dev/
// pdf_citations.md "Links inside the PDF"): what opens it, what it shows and
// everything that takes it away again, over a paper whose first page links
// to its reference list and to a figure's caption. What part of a page a
// preview shows is tests/linkTarget.test.mjs's.
const RESTED = 700;   // a pointer at rest this long has its card (OPEN_MS and a page drawn)
const TOP = 792;

const line = (text, x, y, size = 10) => ({ text, x, y: TOP - y, size });
const prose = (x, y, n, size) => Array.from({ length: n }, (_, i) => line("The states of the array were measured in turn and each was found again later", x, y + i * 13, size));
// Three pages: the links, a figure with its caption, the reference list.
// Its links, in order: [1], [2], "Fig. 1", and an author and a year, two
// boxes with one destination.
const paper = () => [
  { runs: [...prose(72, 100, 4), line("As seen in [1] and [2], the states are stable.", 60, 168), ...prose(72, 200, 2),
      line("Writer and Reader (2026) measured them.", 72, 230), line("See Fig. 1 for the whole of it.", 72, 248), ...prose(72, 280, 30)],
    links: [
      { x: 100, y: TOP - 172, w: 14, h: 14, to: [3, 72, TOP - 130] },
      { x: 130, y: TOP - 172, w: 14, h: 14, to: [3, 72, TOP - 170] },
      { x: 100, y: TOP - 252, w: 24, h: 14, to: [2, 72, TOP - 420] },
      { x: 72, y: TOP - 234, w: 88, h: 14, to: [3, 72, TOP - 130] },
      { x: 164, y: TOP - 234, w: 34, h: 14, to: [3, 72, TOP - 130] },
    ] },
  { fills: [{ x: 150, y: TOP - 400, w: 300, h: 260, rgb: [0.2, 0.4, 0.8] }],
    runs: [...prose(72, 80, 3), line("Figure 1: The states of the array, as they were measured in turn.", 72, 432), ...prose(72, 480, 10)] },
  { runs: [line("References", 72, 100, 14),
      line("[1] A. Writer and B. Reader. Measured states of an array of atoms, and what became", 72, 140), line("of them later. Journal of Tests, 12, 45, 2026.", 88, 152),
      line("[2] C. Author. Another paper on the very same states of the array. Journal of Tests,", 72, 180), line("11, 7, 2025.", 88, 192),
      line("[3] D. Third. The last paper of the list, about none of these things. Tests, 2024.", 72, 220)] },
];

export async function linkPreviewScenarios({ server, browser, alice, makePdf, step, until, sleep, assert, assertEq, assertNoProblems, openPage }) {
  const account = await new Account(server, alice.name, alice.password).login();
  const up = await account.upload("/api/uploads", makePdf(paper()), "links.pdf", "application/pdf");
  const doc = await account.api(`/api/blocks/by-doc/${up.doc_id}`, { method: "POST", body: { default_title: "Linked paper", source_url: up.source_url } });
  const url = `${server.base}/?page=${doc.id}&ws=${account.ws}`;
  let ctx, page;

  // The middle of link box `i` of page 1, once the page stands still.
  const links = async () => {
    await page.waitForSelector('[data-page="1"] .pdfLinkBox');
    await sleep(300);
    const at = [];
    for (const box of await page.locator('[data-page="1"] .pdfLinkBox').all()) {
      const r = await box.boundingBox();
      at.push([r.x + r.width / 2, r.y + r.height / 2]);
    }
    return at;
  };
  const card = () => page.$(".linkPreview");
  const gone = (what) => until(async () => !(await card()), { timeout: 1500, every: 30, what });
  const to = ([x, y], steps = 4) => page.mouse.move(x, y, { steps });
  const away = async () => { await to([20, 120]); await gone("the card goes with the pointer"); };
  // The card as it is seen: its page, whether the marked passage stands in
  // its view, and the ink the page's picture has there.
  const seen = () => page.waitForSelector(".linkPreview[data-drawn]", { timeout: 5000 }).then((el) => el.evaluate((node) => {
    const view = node.querySelector(".linkPreviewView").getBoundingClientRect(), mark = node.querySelector(".linkPreviewMark").getBoundingClientRect();
    const canvas = node.querySelector("canvas"), box = canvas.getBoundingClientRect(), k = canvas.width / box.width;
    const data = canvas.getContext("2d").getImageData((mark.left - box.left) * k, (mark.top - box.top) * k, mark.width * k, mark.height * k).data;
    let ink = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i + 3] && data[i] < 128) ink++;
    const r = node.getBoundingClientRect();
    return { page: node.querySelector(".linkPreviewFoot").textContent, ink,
      inView: mark.top >= view.top && mark.bottom <= view.bottom && mark.left >= view.left && mark.right <= view.right,
      box: { left: r.left, top: r.top, right: r.right, bottom: r.bottom }, scrolled: node.querySelector(".linkPreviewView").scrollTop };
  }));

  await step("link preview: resting on a citation shows its entry, drawn, by the link; passing over one shows nothing; leaving takes it away", async () => {
    ctx = await account.context(browser);
    page = await openPage(ctx, url);
    await waitForPdf(page, 1);
    const [entry, , figure] = await links();
    await to(entry);
    await sleep(40);
    await to([20, 120]);
    await sleep(RESTED);
    assert(!(await card()), "a pointer passing over a link opens nothing");
    await assertOpensInPlace(page, ".linkPreview", () => to(entry), { ms: RESTED, what: "the preview" });
    const first = await seen();
    assertEq(first.page, "Page 3", "the page it leads to");
    assert(first.inView && first.ink > 50, `the entry in view and drawn: ${JSON.stringify(first)}`);
    assert(entry[1] < first.box.top || entry[1] > first.box.bottom, "the card leaves the link uncovered");
    await away();
    await to(figure);
    const fig = await seen();
    assertEq(fig.page, "Page 2");
    assert(fig.box.bottom - fig.box.top > 250 && fig.inView, `the figure over its caption: ${JSON.stringify(fig)}`);
    await away();
    assertNoProblems(page);
  });

  await step("link preview: from one card the pointer lands on the next link in one move and gets its card; Escape on a link's second box keeps it quiet", async () => {
    const [entry, other, , author, year] = await links();
    const markTop = () => page.$eval(".linkPreview[data-drawn] .linkPreviewMark", (el) => el.style.top);
    await to(entry);
    await seen();
    const first = await markTop();
    await to(other, 1);
    await sleep(RESTED);
    assert(await card(), "the next link's card, though the first one's close was under way");
    assert((await markTop()) !== first, "and it shows the other entry");
    await away();
    await to(author);
    await seen();
    await to(year);
    await sleep(300);
    assertEq(await page.locator(".linkPreview").count(), 1, "the author's card holds on the year");
    await page.keyboard.press("Escape");
    await gone("Escape ends it");
    await to([year[0] + 2, year[1]], 1);
    await sleep(RESTED);
    assert(!(await card()), "the year stays quiet until the pointer leaves it");
    await away();
    assertNoProblems(page);
  });

  await step("link preview: a menu opened from the keys takes the focus, and the card gives way to it; one Escape then closes the menu", async () => {
    const [entry] = await links();
    await page.mouse.click(...entry, { button: "right" });
    await seen();
    // a bar button (app/barPress.js), its menu asked for with Shift+F10
    await page.locator('.pdfCtlBox [data-bar-item] button:not([data-press="menu"])').first().focus();
    await gone("the card goes with the focus");
    await page.keyboard.press("Shift+F10");
    const menu = page.getByRole("menu", { name: /^Actions for / });
    await menu.waitFor();
    await to([entry[0] + 2, entry[1]], 1);
    await sleep(RESTED);
    assert(!(await card()), "the link under the pointer stays quiet beside the menu");
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
    await away();
    assertNoProblems(page);
  });

  await step("link preview: the pointer may cross into the card and scroll it; Escape, a scroll and a press end it; a press on the link or the card jumps", async () => {
    const [entry, other] = await links();
    await to(entry);
    const { box, scrolled } = await seen();
    await to([(box.left + box.right) / 2, box.top + 60], 12);
    await sleep(400);
    assert(await card(), "the card holds for the pointer on its way in");
    await page.mouse.wheel(0, 120);
    await until(async () => (await seen()).scrolled > scrolled, { what: "the card scrolls its page" });
    await page.keyboard.press("Escape");
    await gone("Escape ends it");
    // One card gives way to the next link's.
    await to(entry);
    await seen();
    await to(other);
    await sleep(RESTED);
    assertEq(await page.locator(".linkPreview").count(), 1, "one card at a time");
    await page.mouse.wheel(0, 60);
    await gone("a scroll of the page ends it");
    await sleep(RESTED);
    assert(!(await card()), "the page moving under a pointer at rest opens nothing");
    await page.mouse.wheel(0, -60);
    // The jump: no card over the place it leads to.
    const [again] = await links();
    await to(again);
    await seen();
    await page.mouse.click(...again);
    await until(async () => (await page.inputValue(".pdfPageWidget input")) === "3", { what: "the click jumps to the entry's page" });
    await sleep(RESTED);
    assert(!(await card()), "no card after the jump");
    await page.locator(".pdfPageWidget input").fill("1");
    await page.keyboard.press("Enter");
    await until(async () => (await page.inputValue(".pdfPageWidget input")) === "1", { what: "back on page 1" });
    await sleep(600);
    await to((await links())[2]);
    const fig = await seen();
    await to([(fig.box.left + fig.box.right) / 2, (fig.box.top + fig.box.bottom) / 2], 12);
    await page.mouse.click((fig.box.left + fig.box.right) / 2, (fig.box.top + fig.box.bottom) / 2);
    await gone("a press on the card ends it");
    await until(async () => (await page.inputValue(".pdfPageWidget input")) === "2", { what: "and jumps to the figure's page" });
    assertNoProblems(page);
    await ctx.close();
  });

  await step("link preview: a finger's tap jumps with no card; held, or with a right-click, the card stays until a press elsewhere", async () => {
    ctx = await account.context(browser, { hasTouch: true });
    page = await openPage(ctx, url);
    await waitForPdf(page, 1);
    const [entry] = await links();
    const above = [entry[0], entry[1] - 60]; // the page's text, over the card
    await page.mouse.click(...entry, { button: "right" });
    await seen();
    await to([20, 120]);
    await sleep(500);
    assert(await card(), "a pinned card outlives the pointer");
    await page.mouse.click(...above);
    await gone("a press elsewhere ends it");
    const cdp = await ctx.newCDPSession(page);
    const [x, y] = entry;
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    await seen();
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await sleep(500);
    assert(await card(), "the finger lifted, the card stays");
    assertEq(await page.inputValue(".pdfPageWidget input"), "1", "and nothing jumped");
    await page.touchscreen.tap(...above);
    await gone("a tap elsewhere ends it");
    await page.touchscreen.tap(...entry);
    await until(async () => (await page.inputValue(".pdfPageWidget input")) === "3", { what: "a tap jumps" });
    await sleep(RESTED);
    assert(!(await card()), "with no card");
    assertNoProblems(page);
    await ctx.close();
  });

  // Settings › Reading & editing › Viewing PDFs › Preview links on hover.
  await step("link preview: with Preview links on hover off, resting on a link opens nothing and a right-click still pins its card; on again, a rest opens it", async () => {
    ctx = await account.context(browser);
    page = await openPage(ctx, url);
    await waitForPdf(page, 1);
    const hovers = page.getByRole("checkbox", { name: "Preview links on hover", exact: true });
    const turn = async (on) => {
      await page.getByRole("button", { name: "Account & settings", exact: true }).click();
      await page.getByRole("menuitem", { name: "Settings…", exact: true }).click();
      await settingsPane(page, "Reading & editing");
      assertEq(await hovers.isChecked(), !on, "the switch as it was");
      await hovers.click();
      await until(async () => (await account.api("/api/prefs/profile")).value?.linkPreviewHover === on, { what: "the account keeps it" });
      await page.getByRole("button", { name: "Close settings", exact: true }).click();
      await page.getByRole("dialog", { name: "Settings", exact: true }).waitFor({ state: "hidden" });
    };
    await turn(false);
    const [entry] = await links();
    const above = [entry[0], entry[1] - 60]; // the page's text, over the card
    await to(entry);
    await sleep(RESTED);
    assert(!(await card()), "resting on a link opens nothing");
    await page.mouse.click(...entry, { button: "right" });
    await seen();
    await to([20, 120]);
    await sleep(500);
    assert(await card(), "a right-click's card is pinned");
    await page.mouse.click(...above);
    await gone("a press elsewhere ends it");
    await turn(true);
    await to(entry);
    await seen();
    await away();
    assertNoProblems(page);
    await ctx.close();
  });
}
