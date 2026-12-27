// What the preview of a link inside a PDF shows (pdf/linkTarget.js) and how
// its loader and card behave (pdf/linkPreviews.js): real pages through
// pdf.js, so a destination, the page's text and the passage it means are
// read as in the app.
import test from "node:test";
import assert from "node:assert/strict";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { createLinkPreviews, previewBox } from "../src/pdf/linkPreviews.js";
import { resolveDest } from "../src/pdf/linkTarget.js";
import { textRuns } from "../src/pdf/pdfTranslate.js";
import { makePdf } from "./e2e/harness.mjs";

const TOP = 792;
const line = (text, x, y, size = 10) => ({ text, x, y: TOP - y, size });
const prose = (x, y, n, text = "The states of the array were measured in turn and each was found again later") =>
  Array.from({ length: n }, (_, i) => line(text, x, y + i * 12));

const open = (pages) => getDocument({ data: new Uint8Array(makePdf(pages)), verbosity: 0 }).promise;
// A destination `y` points down page `n`, as a link's explicit one.
const dest = async (doc, n, x, y) => [(await doc.getPage(n)).ref, { name: "XYZ" }, x, y == null ? null : TOP - y, null];
// The page's lines whose middle stands in `box`.
async function inside(doc, n, { x1, y1, x2, y2 }) {
  const page = await doc.getPage(n), tc = await page.getTextContent();
  return textRuns(tc.items, page.getViewport({ scale: 1 }).transform, { styles: tc.styles })
    .filter((r) => r.str.trim() && r.x >= x1 - 1 && r.x <= x2 && r.y - 3 > y1 && r.y - 3 < y2).map((r) => r.str);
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

test("a turned page: the destination is where the page shows it", async (t) => {
  const pages = [0, 90, 180, 270].map((rotate) => ({ rotate, runs: [...prose(72, 80, 6), line("Here it is", 200, 300)] }));
  const doc = await open(pages);
  t.after(() => doc.destroy());
  for (let n = 1; n <= 4; n++) {
    const { spot, page } = await resolveDest(doc, await dest(doc, n, 200, 300));
    const [x, y] = page.getViewport({ scale: 1 }).convertToViewportPoint(200, TOP - 300);
    assert.deepEqual(spot, { x, y }, `turned ${pages[n - 1].rotate}`);
  }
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
  const runs = new Map(), saved = globalThis.document;
  globalThis.document = { createElement: () => ({ width: 0, height: 0, getContext: () => ({}) }) };
  globalThis.window ||= {};
  t.after(() => { globalThis.document = saved; });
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
});
