// What the preview of a link inside a PDF shows (pdf/linkTarget.js) and how
// its loader and card behave (pdf/linkPreviews.js): real pages through
// pdf.js, so a destination, the page's text and the passage it means are
// read as in the app.
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { createLinkPreviews, previewBox } from "../src/pdf/linkPreviews.js";
import { linkTarget, readTargets, resolveDest } from "../src/pdf/linkTarget.js";
import { textRuns } from "../src/pdf/pdfTranslate.js";
import { makePdf } from "./e2e/harness.mjs";

const TOP = 792;
const line = (text, x, y, size = 10) => ({ text, x, y: TOP - y, size });
const prose = (x, y, n, text = "The states of the array were measured in turn and each was found again later") =>
  Array.from({ length: n }, (_, i) => line(text, x, y + i * 12));

// The CMaps let pdf.js read the Chinese font ("F8"), as the app's viewer does.
const CMAPS = fileURLToPath(new URL("../node_modules/pdfjs-dist/cmaps/", import.meta.url));
const open = (pages) => getDocument({ data: new Uint8Array(makePdf(pages)), verbosity: 0, cMapUrl: CMAPS, cMapPacked: true }).promise;
// A destination `y` points down page `n`, as a link's explicit one.
const dest = async (doc, n, x, y) => [(await doc.getPage(n)).ref, { name: "XYZ" }, x, y == null ? null : TOP - y, null];
// Page n's runs and size, as the loader reads them.
async function runsOf(doc, n) {
  const page = await doc.getPage(n), tc = await page.getTextContent(), view = page.getViewport({ scale: 1 });
  return { runs: textRuns(tc.items, view.transform, { styles: tc.styles }), size: { width: view.width, height: view.height } };
}
// The page's lines whose middle stands in `box`.
async function inside(doc, n, { x1, y1, x2, y2 }) {
  return (await runsOf(doc, n)).runs
    .filter((r) => r.str.trim() && r.x >= x1 - 1 && r.x <= x2 && r.y - 3 > y1 && r.y - 3 < y2).map((r) => r.str);
}
// What a destination named `name` at `spot` shows of page n. makePdf writes
// no named destinations, so the name goes to linkTarget as the loader passes it.
async function named(doc, n, spot, name) {
  const { runs, size } = await runsOf(doc, n);
  return linkTarget(readTargets(runs), spot, size, name);
}
const viewBox = ({ x, y, width, height }) => ({ x1: x, y1: y, x2: x + width, y2: y + height });

test("a citation shows its whole entry, in its own column", async (t) => {
  const entry = (n, x, y) => [line(`[${n}] A. Writer and B. Reader. Measured states of an`, x, y), line("array of atoms, and what became of them later.", x + 16, y + 12),
    line(`Journal of Tests, 12, ${n}, 2026.`, x + 16, y + 24)];
  const list = (x, from) => Array.from({ length: 12 }, (_, i) => entry(from + i, x, 100 + i * 44)).flat();
  const doc = await open([{ runs: [...list(60, 1), ...list(320, 13)] }]);
  t.after(() => doc.destroy());
  // [15], the third of the right column, from a little above its first line
  const at = await createLinkPreviews(doc).locate(await dest(doc, 1, 320, 176));
  assert.deepEqual(await inside(doc, 1, at.mark), ["[15] A. Writer and B. Reader. Measured states of an", "array of atoms, and what became of them later.", "Journal of Tests, 12, 15, 2026."]);
  const { x1, x2 } = viewBox(at.view);
  assert(x1 > 280 && x2 > 520, `the right column alone: ${x1}–${x2}`);
  assert.equal(at.fit, false, "text is read at its size");
});

test("a destination left of its column, where the column beside it also ends, means its own", async (t) => {
  const entry = (n, x, y) => [line(`[${n}] A. Writer and B. Reader. Measured states of an`, x, y), line("array of atoms, and what became of them later.", x + 16, y + 12),
    line(`Journal of Tests, 12, ${n}, 2026.`, x + 16, y + 24)];
  const list = (x, from) => Array.from({ length: 12 }, (_, i) => entry(from + i, x, 100 + i * 44)).flat();
  // The left column ends at x 269, the right one starts at 290.
  const doc = await open([{ runs: [...list(60, 1), ...list(290, 13)] }]);
  t.after(() => doc.destroy());
  const at = await createLinkPreviews(doc).locate(await dest(doc, 1, 268, 176));
  assert.deepEqual(await inside(doc, 1, at.mark), ["[15] A. Writer and B. Reader. Measured states of an", "array of atoms, and what became of them later.", "Journal of Tests, 12, 15, 2026."]);
});

test("a caption's destination shows the figure it belongs to, over it or under it", async (t) => {
  const caption = "Figure 2: The states of the array as they were measured.";
  const labels = (y) => ["0", "5", "10"].map((s, i) => line(s, 200 + i * 80, y, 8));
  const doc = await open([
    { runs: [...prose(72, 80, 5), ...labels(330), line(caption, 72, 352), ...prose(72, 400, 12)] },
    { runs: [...prose(72, 80, 12), line(caption.replace("Figure", "Table"), 72, 260), ...labels(280), ...labels(300), ...labels(320), ...prose(72, 380, 12)] },
  ]);
  t.after(() => doc.destroy());
  const previews = createLinkPreviews(doc);
  const over = await previews.locate(await dest(doc, 1, 72, 342));
  assert.deepEqual(await inside(doc, 1, over.mark), [caption]);
  assert(over.fit && over.view.y < 160 && over.view.y > 120, `from under the text above the figure: ${over.view.y}`);
  const under = await previews.locate(await dest(doc, 2, 72, 250));
  const { y1, y2 } = viewBox(under.view);
  assert(y1 > 220 && y1 < 252 && y2 > 322 && y2 < 380, `the table under its caption: ${y1}–${y2}`);
});

test("a figure is the picture over its caption: with only the page's number under it, or over a page's two columns", async (t) => {
  const short = "The states of the array were measured";
  const doc = await open([
    { fills: [{ x: 150, y: TOP - 560, w: 300, h: 250, rgb: [0.2, 0.4, 0.8] }],
      runs: [...prose(72, 80, 12), line("Figure 1: The states of the array, as they were measured.", 72, 590), line("7", 300, 760)] },
    { fills: [{ x: 72, y: TOP - 300, w: 470, h: 230, rgb: [0.2, 0.4, 0.8] }],
      runs: [line("Figure 2: The states of the array as they were measured, from the first of them to the last.", 72, 330),
        ...prose(72, 370, 30, short), ...prose(320, 370, 30, short)] },
  ]);
  t.after(() => doc.destroy());
  const previews = createLinkPreviews(doc);
  // From under the text over the picture, or the page's top margin, down to the caption's foot.
  for (const [n, y, from] of [[1, 578, [200, 310]], [2, 318, [30, 70]]]) {
    const at = await previews.locate(await dest(doc, n, 72, y));
    const { y1, y2 } = viewBox(at.view);
    assert(at.fit && y1 >= from[0] && y1 <= from[1] && y2 > y + 12 && y2 < y + 40, `figure ${n}: the picture and its caption, ${y1}–${y2}`);
  }
});

test("a heading's destination marks the heading and shows what follows it", async (t) => {
  const doc = await open([{ runs: [...prose(72, 80, 12), { ...line("3 Measuring the states", 72, 260, 14), font: "F5" }, ...prose(72, 290, 30)] }]);
  t.after(() => doc.destroy());
  const at = await createLinkPreviews(doc).locate(await dest(doc, 1, 72, 244));
  assert.deepEqual(await inside(doc, 1, at.mark), ["3 Measuring the states"]);
  assert(at.view.height >= 200, "with the text under it");
});

// A display equation, E_n = hf_n, at baseline `y`, its number at the right edge
// of the prose's column (which ends at 378.6). Its subscripts hang lower than
// the number, so the number comes first in its row top down.
const equation = (y) => [{ ...line("E", 206, y), font: "F3" }, { ...line("n", 212, y + 3, 7), font: "F3" },
  { ...line("= hf", 219, y), font: "F3" }, { ...line("n", 237, y + 3, 7), font: "F3" }, line("(3)", 366, y)];
const EQUATION = ["E", "n", "= hf", "n", "(3)"];

test("an equation's destination marks its row, its number with it, and none of the text after it", async (t) => {
  // TeX's short display skips (the line before is short): the text after the
  // equation stands as close as a paragraph's lines, so no gap ends it.
  const doc = await open([{ runs: [...prose(72, 80, 7), line("measured once more.", 72, 164), ...equation(179), ...prose(72, 197, 20)] }]);
  t.after(() => doc.destroy());
  const at = await createLinkPreviews(doc).locate(await dest(doc, 1, 72, 168));
  assert.deepEqual(await inside(doc, 1, at.mark), EQUATION);
});

test("a footnote's destination shows that note whole, told from the next by its raised number", async (t) => {
  // LaTeX's notes: the number raised and smaller at the end of an indent, a
  // note's further lines back at the margin, one note under the other. Only
  // the raised number tells the third note from a line of the second.
  const note = (n, y, text, more) => [line(String(n), 83, y - 3, 6), line(text, 86.4, y, 8), ...(more ? [line(more, 72, y + 10, 8)] : [])];
  const two = "Each of the atoms was found again where it had been before.";
  const three = ["The array was measured in turn by two of the authors, who found", "the same states of the atoms and the same order of them in the array."];
  const doc = await open([{ runs: [...prose(72, 80, 50),
    ...note(1, 700, "The states were measured once more a year after the first time."), ...note(2, 710, two),
    ...note(3, 720, ...three), ...note(4, 740, "The data of the measurement are kept by the authors for later use."),
    line("7", 302, 760)] }]);
  t.after(() => doc.destroy());
  const previews = createLinkPreviews(doc);
  assert.deepEqual(await inside(doc, 1, (await previews.locate(await dest(doc, 1, 72, 702))).mark), ["2", two], "a note of one line");
  assert.deepEqual(await inside(doc, 1, (await previews.locate(await dest(doc, 1, 72, 712))).mark), ["3", ...three], "a note of two");
});

test("a destination's name says what it is where the page's text does not: a citation on a slide, an equation over a figure, a heading in the body's size, a page", async (t) => {
  // A slide's bibliography, as Beamer sets it.
  const slide = (text, x, y, size = 8) => ({ text, x, y: 273 - y, size });
  const entry = (n, y) => [slide(`[${n}] A. Writer and B. Reader. Measured states of an array`, 20, y),
    slide("of atoms, and what became of them later. Journal of", 34, y + 10), slide(`Tests, 12, ${n}, 2026.`, 34, y + 20)];
  const doc = await open([
    { box: [364, 273], runs: [{ ...slide("References", 20, 30, 12), font: "F5" }, ...[1, 2, 3, 4].flatMap((n) => entry(n, 60 + (n - 1) * 36)), slide("4 / 12", 320, 262, 6)] },
    { fills: [{ x: 150, y: TOP - 380, w: 300, h: 180, rgb: [0.2, 0.4, 0.8] }],
      runs: [...prose(72, 80, 7), line("measured once more.", 72, 164), ...equation(179),
        line("Figure 2: The states of the array as they were measured.", 72, 398), ...prose(72, 430, 20)] },
    // LaTeX's \subsubsection*: bold in the body's size and with no number, which
    // the text does not tell from a short line. hyperref names it "section*.N".
    { runs: [...prose(72, 80, 8), { ...line("Measuring the states", 72, 200), font: "F5" }, ...prose(72, 218, 30)] },
  ]);
  t.after(() => doc.destroy());
  // A slide is shown whole, but a citation's entry is read.
  const cite = await named(doc, 1, { x: 20, y: 84 }, "cite.Writer26");
  assert.deepEqual(await inside(doc, 1, cite.mark), ["[2] A. Writer and B. Reader. Measured states of an array",
    "of atoms, and what became of them later. Journal of", "Tests, 12, 2, 2026."], "the entry on the slide");
  // An equation is no text, so the figure's caption is the next thing under
  // it: the name keeps the figure from being the target.
  const eq = await named(doc, 2, { x: 72, y: 168 }, "equation.3");
  assert(!eq.fit, "the equation, not the figure under it");
  assert.deepEqual(await inside(doc, 2, eq.mark), EQUATION);
  const heading = await named(doc, 3, { x: 72, y: 186 }, "section*.4");
  assert.deepEqual(await inside(doc, 3, heading.mark), ["Measuring the states"]);
  assert(heading.view.height >= 200, "with the text under it");
  // hyperref's page anchor stands at the page's top left corner: where a
  // backref's "cited on page 3" leads.
  const page = await named(doc, 3, { x: 0, y: 0 }, "page.3");
  assert(page.mark === null && page.view.y <= 70 && page.view.height >= 200, "the page from its text's top, no passage marked");
});

test("a figure's name finds its caption in a language the caption rules do not read", async (t) => {
  const zh = "阵列中每一个原子的状态都依次被测量并在之后再次找到";
  const lines = (y, n) => Array.from({ length: n }, (_, i) => ({ ...line(zh, 72, y + i * 14), font: "F8" }));
  const doc = await open([{ fills: [{ x: 150, y: TOP - 330, w: 300, h: 180, rgb: [0.2, 0.4, 0.8] }],
    runs: [...lines(80, 5), { ...line("图 1：阵列的状态", 72, 352), font: "F8" }, ...lines(400, 12)] }]);
  t.after(() => doc.destroy());
  // hyperref's "figure.1" stands a line over the caption.
  const at = await named(doc, 1, { x: 72, y: 340 }, "figure.1");
  assert.equal((await inside(doc, 1, at.mark)).join("").replace(/\s/g, ""), "图1：阵列的状态");
  const { y1, y2 } = viewBox(at.view);
  assert(at.fit && y1 > 120 && y1 < 150 && y2 > 354 && y2 < 380, `the picture over the caption, and the caption: ${y1}–${y2}`);
});

test("a turned page: the destination is where the page shows it", async (t) => {
  const doc = await open([0, 90, 180, 270].map((rotate) => ({ rotate, runs: prose(72, 80, 6) })));
  t.after(() => doc.destroy());
  // The point 200 from the page's left and 300 down (492 up from its foot) on
  // a 612 × 792 page. Turned a quarter clockwise, its foot is the left edge and
  // its left the top; half a turn counts both from the other side; three
  // quarters puts its top on the left and its left at the foot.
  const shown = [{ x: 200, y: 300 }, { x: 492, y: 200 }, { x: 412, y: 492 }, { x: 300, y: 412 }];
  for (const [i, spot] of shown.entries()) {
    assert.deepEqual((await resolveDest(doc, await dest(doc, i + 1, 200, 300))).spot, spot, `turned ${i * 90}`);
  }
  // A FitH names a height of the page and a FitV a place across it: turned a
  // quarter, the one says how far from the left the place shows, the other how far down.
  const page = (await doc.getPage(2)).ref;
  assert.deepEqual((await resolveDest(doc, [page, { name: "FitH" }, TOP - 300])).spot, { x: 492, y: null }, "FitH");
  assert.deepEqual((await resolveDest(doc, [page, { name: "FitV" }, 200])).spot, { x: null, y: 200 }, "FitV");
});

test("a destination with less to go by: a page alone, one without text, one that is nowhere", async (t) => {
  const doc = await open([{ runs: prose(72, 80, 40) }, { runs: [] }]);
  t.after(() => doc.destroy());
  const previews = createLinkPreviews(doc);
  const page = await previews.locate([(await doc.getPage(1)).ref, { name: "Fit" }]);
  assert(page.mark === null && page.view.y < 80 && page.view.height > 200, "a page from its text's top");
  const blank = await previews.locate(await dest(doc, 2, 72, 400));
  assert(blank.mark === null && blank.view.y < 400 && blank.view.y + blank.view.height > 400, "a page without text at the point named");
  assert.equal(await previews.locate("no.such.name"), null);
});

// Pages that draw when told to: `settle(n)` ends page n's render.
function fakePages(t) {
  const runs = new Map(), saved = { document: globalThis.document, window: globalThis.window };
  globalThis.document = { createElement: () => ({ width: 0, height: 0, getContext: () => ({}) }) };
  globalThis.window ||= {};
  // Both put back as found (Node has neither) for the tests after this one.
  t.after(() => { for (const [k, v] of Object.entries(saved)) if (v === undefined) delete globalThis[k]; else globalThis[k] = v; });
  const found = (n) => ({ pageNumber: n, size: { width: 612, height: 792 }, page: {
    getViewport: ({ scale }) => ({ width: 612 * scale, height: 792 * scale }),
    cleanup() {},
    render() {
      const run = { cancelled: false };
      runs.set(n, run);
      const promise = new Promise((resolve, reject) => { run.settle = resolve; run.fail = reject; });
      return { promise, cancel: () => { run.cancelled = true; run.fail(new Error("cancelled")); } };
    },
  } });
  return { found, runs };
}

test("pictures: one page is drawn once, a page passed over gives way, one on a card does not", async (t) => {
  const { found, runs } = fakePages(t);
  const previews = createLinkPreviews({});
  const first = previews.picture(found(1), 1.5);
  assert.equal(previews.picture(found(1), 1.5), first, "asked for twice, drawn once");
  previews.release(first);
  previews.release(first);
  assert.equal(runs.get(1).cancelled, false, "the pointer left: it draws on");
  const second = previews.picture(found(2), 1.5);
  assert(runs.get(1).cancelled && !(await first.ready), "until another page is wanted");
  const third = previews.picture(found(3), 1.5);
  assert.equal(runs.get(2).cancelled, false, "one still held is not given up");
  runs.get(2).settle();
  assert.equal(await second.ready, true);
  previews.picture(found(4), 1.5);
  previews.release(third);
  assert(runs.get(3).cancelled && !runs.get(4).cancelled, "a card let go of its page still drawing, once another is wanted");
  previews.clear();
  assert(runs.get(4).cancelled && second.canvas.width === 0, "the document gone, so is all of it");
});

test("the card never covers its link, and stays in the window", () => {
  const win = { width: 1200, height: 800 }, viewer = { left: 0, top: 50, right: 800, bottom: 800 };
  const target = { view: { x: 60, y: 300, width: 400, height: 230 }, fit: false, scale: 1.5, foot: 20 };
  for (const y of [60, 200, 425, 600, 780]) {
    for (const x of [4, 400, 790]) {
      const anchor = { left: x, right: x + 20, top: y, bottom: y + 14 };
      const { left, top, width, height } = previewBox({ ...target, anchor, viewer, win });
      const bottom = top + height + 22;
      assert(bottom <= anchor.top || top >= anchor.bottom, `clear of a link at ${x}, ${y}`);
      assert(left >= 0 && left + width <= viewer.right && top >= viewer.top && bottom <= win.height, `inside for a link at ${x}, ${y}`);
    }
  }
  const anchor = { left: 400, right: 420, top: 400, bottom: 414 };
  const figure = previewBox({ anchor, viewer, win, view: { x: 0, y: 0, width: 400, height: 600 }, fit: true, scale: 1.5, foot: 20 });
  assert(figure.width >= Math.floor(400 * figure.scale) && figure.height >= Math.floor(600 * figure.scale), "a figure is seen whole");
  // A tab group's view on the right: a card that fits it keeps inside it,
  // one that does not at its reading size goes over the window, not smaller.
  const pane = { left: 700, top: 50, right: 1200, bottom: 800 }, link = { left: 710, right: 730, top: 400, bottom: 414 };
  const small = previewBox({ ...target, view: { x: 60, y: 300, width: 200, height: 100 }, anchor: link, viewer: pane, win });
  assert(small.left >= pane.left, `a card that fits stays in its view: ${small.left}`);
  const wide = previewBox({ ...target, anchor: link, viewer: pane, win });
  assert(wide.width === 400 * 1.5 && wide.left < pane.left, `a wider one keeps its size over the window: ${wide.width} at ${wide.left}`);
});
