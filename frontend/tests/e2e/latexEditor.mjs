// Standalone browser regression: real block editor, no backend or saved data.
// Run from frontend: npm run e2e:latex
import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium } from "playwright";
import headed from "../../../tools/headed.cjs";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const bundle = await build({
  stdin: { resolveDir: root, loader: "jsx", contents: `
    import React, {useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {BlockTree} from './src/editor/BlockTree.jsx';
    import {MathLivePreview, LatexAcPopup, latexCompletions, mathTabJump} from './src/editor/LatexEditor.jsx';
    const noop = () => {};
    const registerRef = (_, ref) => { window.editorRef = ref; };
    function Fixture() {
      const [text, setText] = useState('');
      window.setExternal = setText; // the note changed elsewhere (a collaborator, another view)
      const block = {id:'test',content:text,children:[]};
      return <BlockTree blocks={[block]} rowProps={{focusedId:'test',setFocusedId:noop,view:{editingId:'test',folds:{}},
        onChangeText:(_,value)=>setText(value),onStartEdit:noop,registerRef,
        onEnterSibling:noop,onIndent:noop,onOutdent:noop,onToggle:noop,onDelete:noop,
        allBlocks:[block],refCache:{},highlightColors:[]}} />;
    }
    createRoot(document.getElementById('editor')).render(<Fixture />);
    const previewRoot = createRoot(document.getElementById('preview'));
    window.preview = (tex, anchor, ac=false, caret) => previewRoot.render(ac
      ? <LatexAcPopup items={latexCompletions('left',12)} selected={0} anchor={anchor} onPick={noop}/>
      : <MathLivePreview tex={tex} display anchor={anchor} caret={caret}/>);
    window.mathTabJump = mathTabJump;
    window.setDoc = (text, cursor=text.length, end=cursor) => {
      const api=window.editorRef.current;
      api.view.dispatch({changes:{from:0,to:api.value.length,insert:text},selection:{anchor:cursor,head:end}});
      api.focus();
    };
  ` },
  bundle: true, write: false, format: "iife",
  loader: { ".css": "empty", ".svg": "dataurl", ".png": "dataurl" },
  plugins: [{ name: "unused-worker-url", setup(b) {
    b.onResolve({ filter: /\?url$/ }, (args) => ({ path: args.path, namespace: "fixture-url" }));
    b.onLoad({ filter: /.*/, namespace: "fixture-url" }, () => ({ contents: 'export default "";' }));
  } }],
  define: { "process.env.NODE_ENV": '"production"' }, logLevel: "silent",
});
const browser = await chromium.launch({ headless: !headed });
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 650 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("http://localhost/**", async (route) => {
    const file = new URL(route.request().url()).pathname;
    if (file.startsWith("/fonts/")) {
      await route.fulfill({ body: readFileSync(path.join(root, "node_modules/katex/dist/fonts", path.basename(file))) });
    } else {
      await route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="editor" style="margin:120px 30px;width:600px"></div><div id="preview" style="transform:translateX(30px);overflow:hidden"></div>' });
    }
  });
  await page.goto("http://localhost/");
  await page.addStyleTag({ content: readFileSync(path.join(root, "node_modules/katex/dist/katex.min.css"), "utf8") });
  await page.addStyleTag({ content: readFileSync(path.join(root, "src/shared/styles/tokens.css"), "utf8") });
  await page.addStyleTag({ content: readFileSync(path.join(root, "src/shared/styles/app.css"), "utf8").replace(/^@import[^;]+;/, "") });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.waitForFunction(() => window.editorRef?.current?.view);
  const reset = (value = "$$", cursor = 1, end = cursor) => page.evaluate(([v, c, e]) => window.setDoc(v, c, e), [value, cursor, end]);
  const value = () => page.evaluate(() => window.editorRef.current.value);
  const cursor = () => page.evaluate(() => window.editorRef.current.selectionStart);

  for (const [open, close] of [["(", ")"], ["[", "]"], ["\\{", "\\}"], ["|", "|"],
    ["\\langle", "\\rangle"], ["\\lVert", "\\rVert"], ["\\lfloor", "\\rfloor"], ["\\lceil", "\\rceil"]]) {
    await reset();
    await page.keyboard.type("\\left" + open);
    assert.equal(await value(), "$\\left" + open + "\\right" + close + "$");
    await page.keyboard.press("Escape"); // dismiss any completed command suggestion
    await page.keyboard.press("Backspace");
    assert.equal(await value(), "$$", "Backspace removes the empty scalable pair");
  }
  await reset();
  await page.keyboard.type("\\left(\\left[x");
  assert.equal(await value(), "$\\left(\\left[x\\right]\\right)$");
  await page.keyboard.type("]");
  assert.equal(await cursor(), (await value()).indexOf("\\right)"));
  await page.keyboard.press("Tab");
  assert.equal(await cursor(), (await value()).length - 1);
  await page.keyboard.press("Tab");
  assert.equal(await cursor(), (await value()).length);

  await reset();
  await page.keyboard.type("\\left\\lang");
  await page.keyboard.press("Tab");
  assert.equal(await value(), "$\\left\\langle\\right\\rangle$");
  await page.keyboard.type("x");
  await page.keyboard.press("Tab");
  assert.equal(await cursor(), (await value()).length - 1);

  for (const name of ["sum", "int", "prod", "oint"]) {
    await reset();
    await page.keyboard.type("\\" + name);
    await page.keyboard.press("Tab");
    await page.keyboard.type("0");
    await page.keyboard.press("Tab");
    await page.keyboard.type("n");
    await page.keyboard.press("Tab");
    assert.equal(await value(), "$\\" + name + "_{0}^{n}$");
  }
  for (const [name, expected] of [["abs", "\\left| x \\right|"], ["norm", "\\left\\lVert x \\right\\rVert"], ["lim", "\\lim_{x}"], ["rm", "\\mathrm{x}"]]) {
    await reset();
    await page.keyboard.type("\\" + name);
    await page.keyboard.press("Tab");
    await page.keyboard.type("x");
    assert.equal(await value(), "$" + expected + "$");
  }
  await reset();
  await page.keyboard.type("\\frac");
  await page.keyboard.press("Tab");
  await page.keyboard.type("a");
  await page.keyboard.press("Tab");
  await page.keyboard.type("b");
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.type("c");
  assert.equal(await value(), "$\\frac{c}{b}$");
  await reset("$$$$", 2);
  await page.keyboard.type("\\begin{aligned");
  await page.keyboard.press("Tab");
  assert.equal(await value(), "$$\\begin{aligned}\n\n\\end{aligned}$$");
  await page.keyboard.type("a&=b");
  await page.keyboard.press("Enter");
  assert((await value()).includes("a&=b\n"), "Enter in display math stays in the equation");
  await reset("$$$$", 2);
  await page.keyboard.type("\\alp");
  await page.locator(".latexAcPopup").waitFor();
  await page.keyboard.press("Enter");
  assert.equal(await value(), "$$\\alp\n$$", "Enter is a line break, never a completion");
  assert.equal(await page.locator(".latexAcPopup").count(), 0, "Enter closes the completion popup");
  await reset("$$$$", 2);
  await page.keyboard.type("\\alp");
  await page.keyboard.press("Tab");
  assert.equal(await value(), "$$\\alpha$$", "Tab accepts the completion");
  await reset();
  await page.keyboard.type("\\sq");
  await page.locator(".latexAcItem").filter({ hasText: "\\sqrt{}" }).click();
  await page.keyboard.type("x");
  assert.equal(await value(), "$\\sqrt{x}$", "mouse completion retains the editor/caret");
  for (const [text, pos] of [["", 0], ["```tex\n$$\n```", 8]]) {
    await reset(text, pos);
    await page.keyboard.type("\\left(");
    assert(!(await value()).includes("\\right"), "prose and code fences stay untouched");
  }
  console.log("PASS: direct typing, nested pairs, deletion, overtyping, Tab/Shift+Tab, snippets, autocomplete, prose/code isolation");

  // Selecting formulas (docs/dev/latex_editing.md "Selecting and copying formulas"): a
  // selection that covers a formula keeps it drawn, so the line never
  // reflows under a drag, and a press on one holds it until it is a click.
  const prose = String.raw`定义：以$\boldsymbol{x}$为中心的空间微元$\mathrm{d}\boldsymbol{x}$内，速度在$\boldsymbol{\xi}$附近的分子数为$f\mathrm{d}\boldsymbol{x}\mathrm{d}\boldsymbol{\xi}$，其中的分布函数满足归一化条件。`;
  const dx = { from: prose.indexOf(String.raw`$\mathrm{d}\boldsymbol{x}$`) };
  dx.to = dx.from + String.raw`$\mathrm{d}\boldsymbol{x}$`.length;
  const widgets = page.locator(".cm-content .cmMathWidget");
  const selection = () => page.evaluate(() => {
    const s = window.editorRef.current.view.state.selection.main;
    return { anchor: s.anchor, head: s.head, from: s.from, to: s.to };
  });
  const coords = (pos) => page.evaluate((p) => window.editorRef.current.view.coordsAtPos(p), pos);
  const dxBox = async () => {
    await reset(prose, 0);
    await widgets.nth(1).waitFor();
    const b = await widgets.nth(1).boundingBox();
    return { ...b, y: b.y + b.height / 2, right: b.x + b.width };
  };
  // a drag from the prose before it to past it: no formula turns to source
  // on the way, and the selection holds the whole of it
  let b = await dxBox();
  const before = await coords(dx.from - 1);
  await page.mouse.move(before.left + 1, (before.top + before.bottom) / 2);
  await page.mouse.down();
  for (let x = before.left + 6; x <= b.right + 25; x += 6) {
    await page.mouse.move(x, b.y);
    assert.equal(await widgets.count(), 4, `every formula drawn with the pointer at ${x}`);
  }
  await page.mouse.up();
  let s = await selection();
  assert(s.from <= dx.from - 1 && s.to >= dx.to, `the selection covers the formula: ${JSON.stringify(s)}`);
  assert.equal(await widgets.nth(1).evaluate((el) => el.classList.contains("cmMathSelected")), true, "drawn as selected");
  // a press on the formula and a drag selects from the edge the drag leaves
  for (const dir of [1, -1]) {
    b = await dxBox();
    await page.mouse.move(b.x + b.width / 2, b.y);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2 + dir * 30, b.y, { steps: 4 });
    await page.mouse.move(b.x + b.width / 2 + dir * 60, b.y, { steps: 4 });
    assert.equal(await widgets.count(), 4, "the pressed formula stays drawn under the drag");
    await page.mouse.up();
    s = await selection();
    if (dir > 0) assert(s.anchor === dx.from && s.head >= dx.to, `forward from its start: ${JSON.stringify(s)}`);
    else assert(s.anchor === dx.to && s.head <= dx.from, `back from its end: ${JSON.stringify(s)}`);
  }
  // Shift+click on it extends the selection over it
  b = await dxBox();
  await page.keyboard.down("Shift");
  await page.mouse.click(b.x + b.width / 2, b.y);
  await page.keyboard.up("Shift");
  assert.deepEqual(await selection(), { anchor: 0, head: dx.to, from: 0, to: dx.to }, "Shift+click extends to its far edge");
  // a double-click selects exactly the formula, `$` to `$`
  b = await dxBox();
  await page.mouse.dblclick(b.x + b.width / 2, b.y);
  s = await selection();
  assert.deepEqual([s.from, s.to], [dx.from, dx.to], "a double-click selects the whole formula");
  // a click (no move) still opens its source, the caret just inside
  b = await dxBox();
  await page.mouse.click(b.x + b.width / 2, b.y);
  s = await selection();
  assert.deepEqual([s.anchor, s.head], [dx.from + 1, dx.from + 1], "a click puts the caret inside");
  assert.equal(await widgets.count(), 3, "and shows the source");
  // A press beside a formula leaves the caret at its edge and the formula
  // drawn, and a drag from there over it never re-lays the line; a key
  // that steps into it shows the source.
  const bx = { from: prose.indexOf(String.raw`$\boldsymbol{x}$`) };
  bx.to = bx.from + String.raw`$\boldsymbol{x}$`.length;
  await dxBox();
  const bxBox = await widgets.nth(0).boundingBox();
  const beside = { x: bxBox.x - 2, y: bxBox.y + bxBox.height / 2 }; // the right half of 以
  await page.mouse.click(beside.x, beside.y);
  assert.deepEqual(await selection(), { anchor: bx.from, head: bx.from, from: bx.from, to: bx.from }, "a press beside it puts the caret at its edge");
  assert.equal(await widgets.count(), 4, "and leaves it drawn");
  // the caret set there again (a press handed over from a view of the page,
  // as the page opens) and a change from elsewhere leave it drawn too
  await page.evaluate((p) => window.editorRef.current.setSelectionRange(p, p), bx.from);
  await page.evaluate((v) => window.setExternal(v), prose + "追加");
  await page.waitForFunction(() => window.editorRef.current.value.endsWith("追加"));
  assert.equal(await widgets.count(), 4, "a caret set again there and a change from elsewhere leave it drawn");
  // Delete there would take the `$` it hides: the key shows the source, and
  // the next one takes the `$` it now shows
  await page.keyboard.press("Delete");
  assert.equal(await value(), prose + "追加", "Delete beside a drawn formula deletes nothing");
  assert.equal(await widgets.count(), 3, "and shows the formula's source");
  await page.keyboard.press("Delete");
  assert.equal(await value(), prose.slice(0, bx.from) + prose.slice(bx.from + 1) + "追加", "the next Delete takes the $ it shows");
  // and Backspace after it
  await dxBox();
  await page.mouse.click(bxBox.x + bxBox.width + 2, beside.y); // the left half of 为
  assert.deepEqual(await selection(), { anchor: bx.to, head: bx.to, from: bx.to, to: bx.to }, "a press after it puts the caret at its end");
  assert.equal(await widgets.count(), 4, "and leaves it drawn");
  await page.keyboard.press("Backspace");
  assert.equal(await value(), prose, "Backspace beside a drawn formula deletes nothing");
  assert.equal(await widgets.count(), 3, "and shows the formula's source");
  await dxBox();
  await page.mouse.click(beside.x, beside.y);
  await page.keyboard.press("ArrowRight");
  assert.equal(await widgets.count(), 3, "a key steps into it and shows its source");
  // Ctrl+Backspace a space after a drawn formula would take the space and
  // the `$` behind it: it selects them, which shows the formula's source,
  // and the next takes the selection
  await reset("a $x+y$ b", 8);
  await widgets.nth(0).waitFor();
  await page.keyboard.press("Control+Backspace");
  assert.equal(await value(), "a $x+y$ b", "Ctrl+Backspace a space after a drawn formula deletes none of it");
  assert.equal(await widgets.count(), 0, "and shows its source");
  s = await selection();
  assert.deepEqual([s.from, s.to], [6, 8], `the $ and the space it would take selected: ${JSON.stringify(s)}`);
  await page.keyboard.press("Control+Backspace");
  assert.equal(await value(), "a $x+yb", "the next takes them");
  // Delete line across the ends of two $$ formulas shows both, then goes
  const two = "前文\n$$\na+b\n$$ and $$\nc+d\n$$\n后文";
  await reset(two, two.indexOf("and") + 1);
  await widgets.nth(1).waitFor();
  await page.keyboard.press("Control+Shift+K");
  assert.equal(await value(), two, "Delete line across two drawn formulas deletes nothing yet");
  assert.equal(await widgets.count(), 0, "and shows both");
  await page.keyboard.press("Control+Shift+K");
  assert.equal(await value(), "前文\n$$\na+b\nc+d\n$$\n后文", "the next deletes the line");
  // a Delete that pulls a formula up to a press's caret shows its source
  await reset("foo $x+y$ bar", 13);
  await widgets.nth(0).waitFor();
  // The previous display formula's preview covers "foo" until React
  // has caught up with CodeMirror's synchronous document replacement.
  await page.locator(".mathPreviewTip").waitFor({ state: "detached" });
  const o = await coords(3);
  await page.mouse.click(o.left - 1, (o.top + o.bottom) / 2);
  assert.equal(await cursor(), 3, "a press after foo");
  await page.keyboard.press("Delete");
  assert.equal(await value(), "foo$x+y$ bar", "Delete takes the space");
  assert.equal(await widgets.count(), 0, "and the formula now at the caret shows its source");
  // math in a table shown as source is source already: Backspace after it
  // takes the `$` on screen
  const table = "| a | b |\n|---|---|\n| $x$ y | c |";
  const cell = table.indexOf("$x$") + 3;
  await reset(table, cell);
  const c = await coords(cell);
  await page.mouse.click(c.left - 1, (c.top + c.bottom) / 2);
  assert.equal(await cursor(), cell, "a press after the cell's formula, the table shown as source");
  await page.keyboard.press("Backspace");
  assert.equal(await value(), table.slice(0, cell - 1) + table.slice(cell), "Backspace takes the $ shown in the table");
  await dxBox();
  await page.mouse.move(beside.x, beside.y);
  await page.mouse.down();
  for (let x = beside.x + 6; x <= bxBox.x + bxBox.width + 20; x += 6) {
    await page.mouse.move(x, beside.y);
    assert.equal(await widgets.count(), 4, `a drag from beside a formula keeps it drawn with the pointer at ${x}`);
  }
  await page.mouse.up();
  s = await selection();
  assert(s.from === bx.from && s.to >= bx.to, `the drag covers the formula: ${JSON.stringify(s)}`);
  // A double-click on a display formula whose source is one line selects
  // it, though the released press leaves less of the source than the
  // formula drew, and none of it under a press low on the formula.
  const sum = String.raw`$$\sum_{i=1}^n \frac{a_i}{b_i}$$`;
  await reset("前文\n" + sum, 0);
  await widgets.nth(0).waitFor();
  const sb = await widgets.nth(0).boundingBox();
  await page.mouse.dblclick(sb.x + sb.width / 2, sb.y + sb.height * 0.85);
  s = await selection();
  assert.deepEqual([s.from, s.to], [3, 3 + sum.length], `a double-click low on a one-line $$ formula selects it: ${JSON.stringify(s)}`);
  // A double-click on something else after a press on a formula selects
  // nothing of the formula: the press before it was not the formula's.
  await reset("$x$ and\n```\ncode\n```", 5);
  await widgets.nth(0).waitFor();
  const xb = await widgets.nth(0).boundingBox();
  await page.mouse.click(xb.x + xb.width / 2, xb.y + xb.height / 2);
  await page.keyboard.press("End");
  const card = await page.locator(".cm-content .cmCodeWidget").first().boundingBox();
  await page.mouse.dblclick(card.x + 20, card.y + card.height / 2);
  s = await selection();
  assert.notDeepEqual([s.from, s.to], [0, 3], `a double-click on a code card after a press on a formula: ${JSON.stringify(s)}`);
  // Ctrl+A keeps every formula drawn: the note's height stays
  await reset(prose, 0);
  await widgets.nth(3).waitFor();
  const tall0 = await page.locator(".cm-content").evaluate((el) => el.getBoundingClientRect().height);
  await page.keyboard.press("ControlOrMeta+a");
  s = await selection();
  assert.deepEqual([s.from, s.to], [0, prose.length], "Ctrl+A selects the note");
  assert.equal(await widgets.count(), 4);
  const tall1 = await page.locator(".cm-content").evaluate((el) => el.getBoundingClientRect().height);
  assert(Math.abs(tall1 - tall0) <= 1, `the note keeps its height: ${tall0} → ${tall1}`);
  console.log("PASS: a drag across formulas keeps them drawn and whole; press, drag, Shift+click, double-click and click on a formula; a press beside one; a double-click on a one-line $$; a double-click after a formula's press; Ctrl+A keeps the height");

  await reset("", 0);
  const long = Array.from({ length: 100 }, (_, i) => `\\frac{x_${i}}{1+x_${i}^2}`).join("+");
  const tall = "\\begin{aligned}" + Array.from({ length: 45 }, (_, i) => `x_${i}&=y_${i}`).join("\\\\") + "\\end{aligned}";
  const contained = async (selector) => {
    await page.waitForFunction((sel) => {
      const r = document.querySelector(sel)?.getBoundingClientRect();
      return r && r.left >= 7 && r.top >= 7 && r.right <= innerWidth - 7 && r.bottom <= innerHeight - 7;
    }, selector);
  };
  // KaTeX error underlines: an undefined \command gets the squiggle with the
  // message as its hover title, except while the caret is on it.
  const errs = () => page.locator(".cm-content .cmLatexErr")
    .evaluateAll((els) => els.map((el) => [el.textContent, el.title]));
  await reset("$\\frac{a}{b} \\foo x$", "$\\frac{a}{b} \\foo x".length);
  assert.deepEqual(await errs(), [["\\foo", "Undefined control sequence: \\foo"]]);
  await reset("$\\frac{a}{b} \\foo x$", "$\\frac{a}{b} \\fo".length);
  assert.deepEqual(await errs(), [], "the command under the caret waits");
  await reset("$x^$", 1);
  assert.deepEqual((await errs()).map(([t]) => t), ["^"]);
  await reset("$x^$", 3);
  assert.deepEqual(await errs(), [], "a half-typed tail at the caret is not flagged");

  const live = "$$\n" + long + "\n$$";
  await reset(live, live.length - 3);
  const typingStart = performance.now();
  await page.keyboard.type("+\\left(x+y");
  assert((await value()).endsWith("+\\left(x+y\\right)\n$$"));
  assert(performance.now() - typingStart < 5000, "typing a long equation remains responsive");
  await contained(".mathPreviewTip");
  await page.locator(".mathPreviewTip").evaluate((el) => { el.scrollLeft = 100; });
  assert(await page.locator(".mathPreviewTip").evaluate((el) => el.scrollLeft > 0));
  await page.locator(".mathPreviewTip").click({ position: { x: 20, y: 15 } });
  assert(await page.locator(".cm-content").evaluate((el) => el === document.activeElement), "preview interaction retains editor focus");
  await page.evaluate(() => window.editorRef.current.view.scrollDOM.scrollIntoView());
  await contained(".mathPreviewTip");
  if (process.env.GAMMA_LATEX_SCREENSHOT) await page.screenshot({ path: process.env.GAMMA_LATEX_SCREENSHOT });
  await reset("", 0);
  for (const viewport of [{ width: 900, height: 650 }, { width: 360, height: 240 }]) {
    await page.setViewportSize(viewport);
    for (const tex of [long, tall]) {
      for (const top of [0, viewport.height / 2, viewport.height - 15]) {
        await page.evaluate(([tex, top, left]) => window.preview(tex, { left, top, bottom: top + 18 }), [tex, top, viewport.width - 12]);
        await contained(".mathPreviewTip");
        const overflow = await page.locator(".mathPreviewTip").evaluate((el) => ({ x: el.scrollWidth > el.clientWidth, y: el.scrollHeight > el.clientHeight, portal: el.parentNode === document.body }));
        assert(overflow.portal);
        assert(tex === long ? overflow.x : overflow.y, "oversized equations can scroll");
      }
    }
    await page.evaluate(() => window.preview("", { left: innerWidth - 12, top: innerHeight - 18, bottom: innerHeight }, true));
    await contained(".latexAcPopup");
  }
  // The caret mark is a bar in text mode too: inside \text{…} it once showed
  // as red "\vert" source, which KaTeX doesn't flag as an error.
  const textArg = String.raw`a+\text{, independent of }J`;
  for (const [caret, bar] of [[textArg.indexOf("}"), "|"], [textArg.length, "∣"]]) {
    await page.evaluate(([tex, caret]) => window.preview(tex, { left: 40, top: 100, bottom: 118 }, false, caret), [textArg, caret]);
    const shown = await page.locator(".mathPreviewTip").evaluate((el) => ({
      marks: [...el.querySelectorAll('[style*="#3b82f6"]')].map((s) => s.textContent),
      errors: el.querySelectorAll('.katex-error, [style*="#cc0000"]').length,
    }));
    assert.deepEqual(shown, { marks: [bar], errors: 0 }, `caret mark at ${caret}`);
  }
  await page.evaluate((tex) => window.preview(tex, { left: 880, top: 600, bottom: 618 }), long);
  await page.setViewportSize({ width: 320, height: 200 });
  await contained(".mathPreviewTip");
  assert.deepEqual(errors, []);
  console.log("PASS: live long-equation typing, scrollable preview without focus loss, window edges, narrow screens and resize");
} finally {
  await browser.close();
}
