// Standalone browser regression: the code view's file hunks as the reader
// meets them, no backend or saved data. Real CodeMirror and textDiff.js,
// the real ReviewButtons portaled into each hunk's head as useCodeReview.jsx does,
// the review strip in the bar, the store (chat/noteReview.js) fed by a fake
// server, laid out by Chromium with the real tokens.css, viewers.css and
// app.css. Run from frontend: npm run e2e:hunks
//
// - Each hunk's pill is in view, and takes the press, with Wrap off and a
//   line wider than the pane, with Wrap on, beside the comment column,
//   scrolled fully right, on a narrow pane, and for a deletion at the end
//   of the file; the head is one line of the code tall.
// - A Reject's refusal card stays over the next hunk's pill and the
//   positioned lines under it, and its sentence wraps in its box in the
//   interface's font with Wrap off.
// - A hunk is drawn in the text, as Overleaf draws a tracked change: what
//   went inside a line struck there, whole lines that went struck rows
//   under their hunk's head, the gutter's numbers level with the live
//   lines, the struck text padded as a line's, no line tinted.
// - The strip counts the file's suggestions, steps through those drawn
//   (those measured on the version before the one shown too, while the two
//   catch up), lists one the server could not place on the version shown
//   with its buttons and its diff, and its Reject all stops at a refusal
//   there. A long list scrolls within part of the pane, the code keeping
//   the rest, and the refusal card Reject all stopped at is in its view.
//   Its Accept decides the one it stands on and lands on the next, the
//   keys staying on that Accept.
// - A jump (textDiff.js revealHead, through useHeadSteps.js as the viewer
//   steps) shows the hunk with its head: one that fits whole, its head no
//   lower than a quarter down; a taller one (twenty lines) with its head
//   near the top; a deletion taller than the pane with its head under the
//   line before it; one already in view left where it is; the second of
//   two hunks starting on one line by its own head; a change at the end of
//   a long unwrapped line scrolled to sideways, on a narrow pane too, in
//   either layout.
// - Line by line (diffLayout.js "unified"): the lines that went in rows
//   above the hunk's lines on their tint, the lines that came tinted.
// - A .tex file drawn live (editor/liveRender.js with liveTex.js, as the
//   code view draws it): an align environment over four lines is one
//   formula, the gutter's next number level with the next line; a hunk
//   inside it shows its TeX, its pill in view and pressable, what went
//   struck, and a hunk elsewhere leaves the formulas drawn; \textbf around
//   a formula hides its command, the words bold and the formula drawn; with
//   Wrap off a long line of formulas scrolls and a display formula stays in
//   the pane.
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
    import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
    import { createRoot } from "react-dom/client";
    import { createPortal } from "react-dom";
    import { EditorState } from "@codemirror/state";
    import { EditorView, lineNumbers } from "@codemirror/view";
    import { diffField, setDiff } from "./src/documents/viewers/textDiff.js";
    import { hunkReveal } from "./src/documents/viewers/pendingDiff.js";
    import { liveRender, revealSource } from "./src/editor/liveRender.js";
    import { texLive } from "./src/editor/liveTex.js";
    import { useHeadSteps } from "./src/documents/viewers/useHeadSteps.js";
    import { DiffLayoutContext } from "./src/documents/diffLayout.js";
    import FileReviewStrip from "./src/documents/viewers/FileReviewStrip.jsx";
    import { ReviewButtons } from "./src/editor/ReviewButtons.jsx";
    import { noteReview, useFileChanges } from "./src/chat/noteReview.js";

    function Fixture({ text, wrap, hash: first, margin, layout: firstLayout, live }) {
      const changes = useFileChanges("p");
      const [layout, setLayout] = useState(firstLayout);
      const layoutCtx = useMemo(() => ({ layout, setLayout }), [layout]);
      const [hash, setHash] = useState(first);
      window.setHash = setHash;
      const host = useRef(null);
      const [view, setView] = useState(null);
      const [heads, setHeads] = useState(() => new Map());
      const updates = useMemo(() => new Set(), []);
      useEffect(() => {
        const v = new EditorView({ parent: host.current, state: EditorState.create({ doc: text, extensions: [
          EditorState.readOnly.of(true), EditorView.editable.of(false), lineNumbers(),
          live ? [liveRender(texLive), revealSource.of(hunkReveal)] : [], diffField,
          wrap ? EditorView.lineWrapping : [], EditorView.updateListener.of((u) => { for (const fn of updates) fn(u); }),
        ] }) });
        window.view = v;
        setView(v);
        return () => v.destroy();
      }, []);
      const onHead = useCallback((key, el, was) => setHeads((m) => {
        const next = new Map(m);
        if (el) next.set(key, el); else if (next.get(key) === was) next.delete(key);
        return next;
      }), []);
      useEffect(() => { view?.dispatch({ effects: setDiff.of({ changes, fileHash: hash, flash: null, onHead, layout }) }); }, [view, changes, hash, onHead, layout]);
      const byKey = useMemo(() => new Map(changes.map((c) => [c.blockId, c])), [changes]);
      // The viewer's steps and jumps (useCodeReview.jsx, useHeadSteps.js):
      // each landing noted.
      const landed = useCallback((key) => { window.jumps.push(key); }, []);
      const { drawn, step, landOn, moves } = useHeadSteps(view, updates, landed, "p");
      window.landOn = landOn;
      const nav = useMemo(() => ({ ...drawn, step, moves, jump: (c) => landOn(c.blockId) }), [drawn, step, moves, landOn]);
      return (
        <DiffLayoutContext.Provider value={layoutCtx}>
        <div className={margin ? "docTextView ec-root withMargin" : "docTextView ec-root"} style={{ width: "100%", height: "100%", "--doc-margin-w": margin + "px" }}>
          <div className="docTextBar">
            <span className="docTextLang">LaTeX</span>
            <FileReviewStrip pageId="p" decide shownHash={hash} nav={nav} />
            <span className="docTextSpacer" />
          </div>
          <div className="docTextBody"><div className="docTextHost" ref={host} /></div>
          {[...heads].map(([key, el]) => (byKey.get(key) ? createPortal(<ReviewButtons change={byKey.get(key)} />, el, key) : null))}
        </div>
        </DiffLayoutContext.Provider>
      );
    }

    // The fake server: the page's open rows, Accept keeps, a Reject of an
    // id in \`refuse\` stops (the file changed there since), another undoes.
    window.reveal = (key) => window.landOn(key);
    window.mount = async ({ text, rows, refuse = [], wrap = false, hash = "v1", margin = 0, layout = "inline", live = false }) => {
      window.jumps = [];
      noteReview.setRequest(async (url, init) => {
        if (url.startsWith("/ai/changes?page_id=")) return { changes: rows };
        if (url === "/ai/changes/keep") return { kept: JSON.parse(init.body).ids };
        const id = decodeURIComponent(url.split("/").pop());
        if (refuse.includes(id)) throw Object.assign(new Error("refused"), { status: 409, data: { conflict: "file_changed" } });
        return { state: "undone", page_id: "p" };
      });
      noteReview.watch("p");
      await noteReview.load("p");
      createRoot(document.getElementById("app")).render(<Fixture text={text} wrap={wrap} hash={hash} margin={margin} layout={layout} live={live} />);
    };
  ` },
  bundle: true, write: false, format: "iife",
  loader: { ".css": "empty", ".svg": "dataurl", ".png": "dataurl" },
  define: { "process.env.NODE_ENV": '"production"' }, logLevel: "silent",
});
const script = bundle.outputFiles[0].text;
const css = ["node_modules/katex/dist/katex.min.css", "src/shared/styles/tokens.css", "src/shared/styles/app.css", "src/documents/viewers/viewers.css", "src/documents/viewers/textEditor.css"]
  .map((file) => readFileSync(path.join(root, file), "utf8").replace(/^@import[^;]+;/gm, "")).join("\n");

const LONG = `\\hypersetup{colorlinks=true, linkcolor=blue, citecolor=blue, urlcolor=blue, pdftitle={${"A long title ".repeat(20)}}}`;
const TEXT = ["\\documentclass{article}", "add", "\\usepackage{hyperref}", LONG, "\\begin{document}", "Hello.",
  "\\AtBeginDocument{test\\par}", "", "\\end{document}"].join("\n");
let at = 0;
const row = (id, line, before, after, extra = {}) => ({
  id, change_id: id, kind: "file", tool: "edit_file", block_id: "p", page_id: "p", state: "open",
  at: `2026-12-13T10:00:0${at++}.000000Z`, source: extra.source || "external", agent: {},
  revert: { path: "main.tex", hash: "v1", line, before, after, above: "", below: "", turns: [], ...extra.revert },
});
const EXTERNAL = row("ext", 2, "", "add\n");
const CODEX = row("codex", 7, "", "\\AtBeginDocument{test\\par}\n", { source: "computer" });
const TAIL = row("tail", 10, "% a last line removed\n", "");
const OVER_LONG = row("long", 4, "", `${LONG}\n`, { source: "computer" });

const browser = await chromium.launch({ headless: !headed });
const errors = [];
async function open(width, arg) {
  const page = await browser.newPage({ viewport: { width: width + 40, height: 640 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.setContent(`<!doctype html><html><head><style>${css}\nbody{margin:0}</style></head><body>
    <div id="app" style="width:${width}px;height:560px"></div></body></html>`);
  await page.addScriptTag({ content: script });
  await page.evaluate((a) => window.mount(a), arg);
  await page.waitForFunction((n) => document.querySelectorAll(".docDiffHead > .reviewBtns").length >= n, arg.drawn ?? arg.rows.length);
  return page;
}
// Each drawn pill's box against the scroller's visible part, and whether
// its Accept takes a press at its centre.
const measure = (page) => page.evaluate(() => {
  const s = window.view.scrollDOM, sr = s.getBoundingClientRect();
  const out = { scrollW: s.scrollWidth, clientW: s.clientWidth, gutterRight: s.querySelector(".cm-gutters").getBoundingClientRect().right,
    visRight: sr.left + s.clientWidth, line: s.querySelector(".cm-line").getBoundingClientRect().height, pills: {} };
  for (const head of s.querySelectorAll(".docDiffHead")) {
    const pill = head.querySelector(".reviewBtns"), r = pill.getBoundingClientRect();
    const b = pill.querySelector(".reviewAccept").getBoundingClientRect();
    const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
    out.pills[head.parentElement.dataset.hunk] = { left: r.left, right: r.right, headH: head.getBoundingClientRect().height,
      accept: !!hit && pill.contains(hit) };
  }
  return out;
});
function inView(m, where) {
  for (const [key, p] of Object.entries(m.pills)) {
    assert.ok(p.left >= m.gutterRight - 0.5 && p.right <= m.visRight + 0.5,
      `${where}: ${key}'s pill at ${Math.round(p.left)}–${Math.round(p.right)}, the view shows ${Math.round(m.gutterRight)}–${Math.round(m.visRight)}`);
  }
}
const scrollRight = (page) => page.evaluate(() => { const s = window.view.scrollDOM; s.scrollLeft = s.scrollWidth; });

try {
  // The pill in view, wherever the head's right end is.
  let page = await open(700, { text: TEXT, rows: [EXTERNAL, CODEX, TAIL] });
  let m = await measure(page);
  assert.ok(m.scrollW > m.clientW, "Wrap off: the long line is wider than the pane");
  inView(m, "Wrap off");
  for (const [key, p] of Object.entries(m.pills)) {
    assert.ok(p.accept, `${key}: its Accept takes the press`);
    assert.ok(Math.abs(p.headH - m.line) < 1, `${key}: its head is one line tall (${p.headH} vs ${m.line})`);
  }
  await scrollRight(page);
  inView(await measure(page), "scrolled fully right");
  await page.close();
  for (const [where, width, arg] of [["Wrap on", 700, { wrap: true }], ["beside the comment column", 700, { margin: 280 }],
    ["a narrow pane", 230, {}]]) {
    page = await open(width, { text: TEXT, rows: [EXTERNAL, CODEX], ...arg });
    inView(await measure(page), where);
    await scrollRight(page);
    inView(await measure(page), `${where}, scrolled right`);
    await page.close();
  }

  // A refused Reject: its card on top of the next hunk's pill and the
  // positioned lines, its sentence wrapped in the interface's font.
  for (const wrap of [false, true]) {
    page = await open(700, { text: TEXT, rows: [EXTERNAL, OVER_LONG], refuse: ["ext"], wrap });
    await page.addStyleTag({ content: ".docTextView .cm-line { position: relative; }" }); // as a highlighted line is (.docHlLine)
    await page.click('[data-hunk="file:ext"] .reviewBtns .danger');
    await page.waitForSelector('[data-hunk="file:ext"] .reviewRefusal');
    const card = await page.evaluate(() => {
      const el = document.querySelector(".reviewRefusal"), span = el.querySelector("span"), c = el.getBoundingClientRect();
      const hits = [];
      for (let y = c.top + 2; y < c.bottom; y += 6) {
        for (const x of [c.left + 8, c.right - 8]) {
          const hit = document.elementFromPoint(x, y);
          hits.push(!hit ? "none" : el.contains(hit) ? "card" : hit.closest(".reviewBtns") ? "another pill" : hit.className);
        }
      }
      return { hits, whiteSpace: getComputedStyle(el).whiteSpace, font: getComputedStyle(el).fontFamily, textW: span.scrollWidth,
        boxW: span.clientWidth, overNext: c.bottom > document.querySelector('[data-hunk="file:long"] .reviewBtns').getBoundingClientRect().top };
    });
    assert.ok(card.overNext, `wrap ${wrap}: the card reaches over the next hunk's pill, so the check means something`);
    assert.ok(card.hits.every((h) => h === "card"), `wrap ${wrap}: the card is on top everywhere: ${card.hits}`);
    assert.notEqual(card.whiteSpace, "pre", `wrap ${wrap}: the card wraps`);
    assert.ok(card.textW <= card.boxW + 1, `wrap ${wrap}: its sentence fits its box (${card.textW} in ${card.boxW})`);
    assert.doesNotMatch(card.font, /mono/i, `wrap ${wrap}: in the interface's font`);
    await page.close();
  }

  // In the text: " world" went inside line 6, two whole lines went at
  // line 3's seam.
  page = await open(700, { text: TEXT, rows: [row("edit", 6, "Hello world.\n", "Hello.\n"), row("gone", 3, "removed one\nremoved two\n", "")] });
  const inline = await page.evaluate(() => {
    const s = window.view.scrollDOM, top = (el) => Math.round(el.getBoundingClientRect().top);
    const lineOf = (text) => [...s.querySelectorAll(".cm-line")].find((l) => l.textContent.includes(text));
    const numberOf = (n) => [...s.querySelectorAll(".cm-lineNumbers .cm-gutterElement")].find((g) => g.textContent === String(n));
    const hello = lineOf("Hello"), used = lineOf("usepackage"), gone = s.querySelector('[data-hunk="file:gone"]');
    return {
      went: [...hello.querySelectorAll(".diffDel")].map((d) => d.textContent),
      helloLive: [...hello.childNodes].filter((n) => !n.classList?.contains("diffDel")).map((n) => n.textContent).join(""),
      rows: [...gone.querySelectorAll(".docDiffRow")].map((r) => r.textContent),
      headFirst: gone.firstElementChild.classList.contains("docDiffHead"),
      level: [3, 6].map((n) => [top(numberOf(n)), top(n === 3 ? used : hello)]),
      rowsLeft: Math.round(gone.querySelector(".docDiffRow del").getBoundingClientRect().left),
      lineLeft: Math.round(used.getBoundingClientRect().left + parseFloat(getComputedStyle(used).paddingLeft)),
      // a selection over the whole line takes its own text, never what went
      selected: (getSelection().selectAllChildren(hello), getSelection().toString()),
    };
  });
  assert.deepEqual(inline.went, [" world"], "what went inside the line is struck where it went");
  assert.equal(inline.helloLive, "Hello.", "the line's own text is the version shown");
  assert.deepEqual(inline.rows, ["removed one", "removed two"], "whole lines that went are struck rows");
  assert.ok(inline.headFirst, "under their hunk's head");
  for (const [number, line] of inline.level) assert.ok(Math.abs(number - line) <= 1, `the gutter's number level with its live line (${number} vs ${line})`);
  assert.ok(Math.abs(inline.rowsLeft - inline.lineLeft) <= 1, `struck rows start where a line's text does (${inline.rowsLeft} vs ${inline.lineLeft})`);
  assert.equal(inline.selected, "Hello.", "what went is never selected with the text");
  await page.close();

  // The strip: three suggestions, one the server could not place on the
  // version shown (v2, a Latin-1 save); Next steps through the two drawn.
  const STRANDED = row("lost", 3, "the last line\n", "the last line", { revert: { hash: "v1", unplaced: "v2" } });
  const ON_V2 = (r) => ({ ...r, revert: { ...r.revert, hash: "v2" } });
  page = await open(700, { text: TEXT, rows: [ON_V2(EXTERNAL), ON_V2(CODEX), STRANDED], refuse: ["lost"], hash: "v2", drawn: 2 });
  const strip = page.locator(".docReviewStrip");
  assert.match(await strip.innerText(), /3 suggestions/);
  assert.match(await strip.innerText(), /1 not shown on this version/);
  await page.click('.docReviewStrip [aria-label="Next suggestion"]');
  await page.click('.docReviewStrip [aria-label="Next suggestion"]');
  await page.click('.docReviewStrip [aria-label="Next suggestion"]');
  assert.deepEqual(await page.evaluate(() => window.jumps), ["file:ext", "file:codex", "file:ext"], "Next steps through the drawn hunks in line order");
  // Reject all goes newest first: the stranded hunk stops it, and the
  // list opens with its pill saying why; the two drawn ones stay open.
  await page.click('.docReviewStrip button:has-text("Reject all")');
  await page.waitForSelector(".docReviewList .reviewRefusal");
  const list = await page.locator(".docReviewList").innerText();
  assert.match(list, /The file changed there since/);
  assert.match(list, /the last line/, "the stranded hunk's diff is listed");
  assert.match(list, /No newline at end of file/, "it only takes the final break away, and its added side says so");
  assert.equal(await page.locator(".docDiffHead > .reviewBtns").count(), 2, "the drawn hunks were never asked");
  // While the version shown moves on before the rows do, the hunks stay
  // drawn where they were, and the steps still reach them.
  await page.evaluate(() => { window.jumps = []; window.setHash("v3"); });
  await page.waitForFunction(() => document.querySelectorAll(".docDiffHead > .reviewBtns").length === 2);
  await page.click('.docReviewStrip [aria-label="Next suggestion"]');
  await page.click('.docReviewStrip [aria-label="Previous suggestion"]');
  assert.deepEqual(await page.evaluate(() => window.jumps), ["file:codex", "file:ext"], "the steps reach hunks measured on the version before");
  await page.evaluate(() => window.setHash("v2"));
  // Accept all keeps every one of the file's suggestions, and the strip goes.
  await page.click('.docReviewStrip button:has-text("Accept all")');
  await page.waitForSelector(".docReviewStrip", { state: "detached" });
  await page.close();

  // Many hunks stranded at once (the file went past 1 MiB): the list
  // scrolls within part of the window, the code keeping the rest of the
  // pane, and the refusal Reject all stopped at, on the last listed, is
  // scrolled to, whole and on top.
  const MANY = Array.from({ length: 12 }, (_, i) =>
    row(`many${i}`, i + 1, `line ${i + 1}\n`, `line ${i + 1}, changed\n`, { revert: { hash: "v1", unplaced: "v2" } }));
  page = await open(700, { text: TEXT, rows: MANY, refuse: ["many11"], hash: "v2", drawn: 0 });
  await page.click('.docReviewStrip button:has-text("Reject all")');
  await page.waitForSelector('.docReviewList [data-hunk="file:many11"] .reviewRefusal');
  await page.waitForTimeout(100);
  const long = await page.evaluate(() => {
    const listEl = document.querySelector(".docReviewList"), l = listEl.getBoundingClientRect();
    const card = listEl.querySelector(".reviewRefusal"), c = card.getBoundingClientRect();
    const hit = document.elementFromPoint(c.left + c.width / 2, c.top + c.height / 2);
    return { scrolls: listEl.scrollHeight > listEl.clientHeight + 1, listH: l.height, maxH: window.innerHeight * 0.4,
      body: document.querySelector(".docTextBody").getBoundingClientRect().height,
      inside: c.top >= l.top - 0.5 && c.bottom <= l.bottom + 0.5 && c.left >= l.left - 0.5 && c.right <= l.right + 0.5,
      onTop: !!hit && card.contains(hit) };
  });
  assert.ok(long.scrolls, "the long list scrolls, so the checks mean something");
  assert.ok(long.listH <= long.maxH + 1, `the list stays within 40vh (${long.listH} of ${long.maxH})`);
  assert.ok(long.body > 150, `the code keeps the rest of the pane (${long.body}px)`);
  assert.ok(long.inside, "the refusal card is scrolled into the list's view, its sides unclipped");
  assert.ok(long.onTop, "the refusal card takes the press");
  await page.close();

  // The strip's Accept: the one it stands on decided, the next landed on,
  // the keys still on the strip's Accept for the next press.
  page = await open(700, { text: TEXT, rows: [EXTERNAL, CODEX] });
  await page.click('.docReviewStrip [aria-label="Next suggestion"]');
  assert.equal(await page.locator(".docReviewCount").innerText(), "1 of 2");
  await page.click(".docReviewStrip .reviewBtns .reviewAccept");
  await page.waitForFunction(() => window.jumps.length === 2 && document.querySelectorAll(".docDiffHead > .reviewBtns").length === 1);
  assert.deepEqual(await page.evaluate(() => window.jumps), ["file:ext", "file:codex"], "Accept moves on to the next");
  assert.equal(await page.locator(".docReviewCount").innerText(), "1 of 1");
  await page.waitForFunction(() => document.activeElement?.matches(".docReviewStrip .reviewAccept"));
  await page.close();

  // Where a jump puts a hunk in a long file, in either layout.
  const BIG = Array.from({ length: 3000 }, (_, i) => (i === 2499 ? `${"x".repeat(380)} tail new` : `line ${i + 1}`)).join("\n");
  const lines = (from, n) => Array.from({ length: n }, (_, i) => `line ${from + i}`).join("\n") + "\n";
  const FAR = [
    row("near", 3, "line three\n", lines(3, 1)),
    row("fits", 2000, "old a\nold b\nold c\n", lines(2000, 5)),
    row("tall", 2100, "", lines(2100, 20)),
    row("deleted", 1500, Array.from({ length: 40 }, (_, i) => `gone ${i + 1}`).join("\n") + "\n", ""),
    row("seam", 1200, "a line removed\n", ""),
    row("after-seam", 1200, "line 1200, old\n", lines(1200, 1)),
    row("wide", 2500, `${"x".repeat(380)} tail old\n`, `${"x".repeat(380)} tail new\n`),
  ];
  // The hunk's head and the end of its last line in the scroller's own
  // coordinates, once the jump is placed.
  const jumpTo = (page, key, last) => page.evaluate(async ([k, n]) => {
    const s = window.view.scrollDOM, was = s.scrollTop;
    const ok = window.reveal(`file:${k}`);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const sr = s.getBoundingClientRect(), head = s.querySelector(`[data-hunk="file:${k}"]`);
    const end = n ? window.view.coordsAtPos(window.view.state.doc.line(n).from)?.bottom : head?.getBoundingClientRect().bottom;
    const mark = head && [...s.querySelectorAll(".cm-line .diffIns, .cm-line .diffDel")].find((el) => el.getBoundingClientRect().top >= head.getBoundingClientRect().top);
    return { ok, moved: s.scrollTop !== was, pane: s.clientHeight, line: window.view.defaultLineHeight,
      top: head ? head.getBoundingClientRect().top - sr.top : null,
      bottom: end == null ? null : end - sr.top, gutter: s.querySelector(".cm-gutters").getBoundingClientRect().right - sr.left,
      right: s.clientWidth, mark: mark ? [mark.getBoundingClientRect().left - sr.left, mark.getBoundingClientRect().right - sr.left] : null };
  }, [key, last]);
  const placed = (m, where) => {
    assert.ok(m.ok && m.top != null && m.bottom != null, `${where}: landed and drawn`);
    const h = m.bottom - m.top;
    if (h + 2 * m.line <= m.pane) {
      assert.ok(m.top >= 0 && m.bottom <= m.pane + 0.5, `${where}: shown whole (${Math.round(m.top)}–${Math.round(m.bottom)} in ${m.pane})`);
      assert.ok(m.top <= Math.max(m.pane / 4, 2 * m.line) + 1, `${where}: no lower than a quarter down (${Math.round(m.top)})`);
    } else assert.ok(m.top >= 0 && m.top <= 3 * m.line, `${where}: taller than the pane, its head near the top (${Math.round(m.top)})`);
  };
  for (const layout of ["inline", "unified"]) {
    page = await open(700, { text: BIG, rows: FAR, layout, drawn: 1 });
    const near = await jumpTo(page, "near", 3);
    assert.ok(near.ok && !near.moved, `${layout}: a hunk already in view stays where it is`);
    placed(await jumpTo(page, "fits", 2004), `${layout}: five lines`);
    placed(await jumpTo(page, "tall", 2119), `${layout}: twenty lines`);
    const deleted = await jumpTo(page, "deleted", 0);
    assert.ok(deleted.bottom - deleted.top > deleted.pane, `${layout}: the deletion is taller than the pane, so the check means something`);
    placed(deleted, `${layout}: forty lines that went`);
    placed(await jumpTo(page, "after-seam", 1200), `${layout}: the second hunk on line 1200`);
    const wide = await jumpTo(page, "wide", 2500);
    placed(wide, `${layout}: the wide line`);
    assert.ok(wide.mark && wide.mark[0] >= wide.gutter - 0.5 && wide.mark[1] <= wide.right + 0.5,
      `${layout}: the change at the end of the wide line scrolled to sideways (${wide.mark} between ${wide.gutter} and ${wide.right})`);
    if (layout === "unified") {
      const look = await page.evaluate(() => {
        const s = window.view.scrollDOM, add = s.querySelector(".cm-line.docDiffAdd"), del = s.querySelector(".docDiffRows.old .docDiffRow.del");
        const tint = (el) => el && getComputedStyle(el).backgroundColor;
        return { add: tint(add), del: tint(del), added: s.querySelectorAll(".cm-line.docDiffAdd").length };
      });
      assert.ok(look.added >= 1 && look.add && look.add !== "rgba(0, 0, 0, 0)", `line by line: the lines that came are tinted (${look.add})`);
      assert.ok(look.del && look.del !== "rgba(0, 0, 0, 0)", `line by line: the lines that went are tinted (${look.del})`);
    }
    await page.close();
  }
  page = await open(230, { text: BIG, rows: FAR, drawn: 1 });
  placed(await jumpTo(page, "fits", 2004), "a narrow pane: five lines");
  const narrow = await jumpTo(page, "wide", 2500);
  assert.ok(narrow.mark && narrow.mark[0] >= narrow.gutter - 0.5 && narrow.mark[1] <= narrow.right + 0.5, "a narrow pane: the wide line's change in view");
  await page.close();

  // A .tex file drawn live. Lines: 5-8 the align environment, 9 the line
  // after it, 4 \textbf around a formula, 11 a line of formulas wider than
  // the pane, 12-14 a display formula.
  const PAPER = ["\\documentclass{article}", "\\begin{document}", "\\section{Energy}", "Some \\textbf{bold $x$ words} here.",
    "\\begin{align}", "a &= b \\\\", "c &= d", "\\end{align}", "After the formula.", "Inline $E = mc^2$ on a line.",
    `Long: ${"$\\alpha + \\beta$ and ".repeat(60)}end.`, "\\[", "  \\sum_{k=1}^{n} k = \\frac{n(n+1)}{2}", "\\]", "\\end{document}"].join("\n");
  const IN_ALIGN = row("inalign", 6, "a &= x \\\\\nold &= line \\\\\n", "a &= b \\\\\n");
  const AFTER = row("after", 9, "Before the formula.\n", "After the formula.\n");
  const livePage = async (rows, arg = {}) => {
    const p = await open(700, { text: PAPER, rows, live: true, ...arg });
    await p.waitForSelector(".cm-editor.cmLive .cmMathWidget");
    return p;
  };
  const paper = (p) => p.evaluate(() => {
    const s = window.view.scrollDOM, sr = s.getBoundingClientRect(), top = (el) => Math.round(el.getBoundingClientRect().top);
    const lines = [...s.querySelectorAll(".cm-line")];
    const lineOf = (text) => lines.find((l) => l.textContent.includes(text));
    const words = (el) => { const c = el.cloneNode(true); for (const w of c.querySelectorAll(".cmMathWidget")) w.remove(); return c.textContent; };
    const numberOf = (n) => [...s.querySelectorAll(".cm-lineNumbers .cm-gutterElement")].find((g) => g.textContent === String(n));
    const align = [...s.querySelectorAll(".cmMathWidget annotation")].find((a) => a.textContent.includes("c &= d"));
    const bold = lineOf("Some");
    const display = [...s.querySelectorAll(".cmMathDisplay")].find((w) => w.querySelector("annotation")?.textContent.includes("\\sum"));
    const box = display?.getBoundingClientRect();
    return {
      alignDrawn: !!align, numbers: [5, 6, 7, 8, 9].map((n) => !!numberOf(n)),
      nineLevel: numberOf(9) && lineOf("After the formula") ? [top(numberOf(9)), top(lineOf("After the formula"))] : null,
      alignSource: lines.filter((l) => l.querySelector(".cmMathRaw")).map((l) => l.textContent).join("\n"),
      went: [...s.querySelectorAll(".diffDel, .docDiffRow")].map((el) => el.textContent),
      // the text read, a formula's drawing left out
      bold: bold && { text: words(bold), strong: [...bold.querySelectorAll(".cmStrong")].map(words).join("|"),
        formula: !!bold.querySelector(".cmMathWidget") },
      widgets: s.querySelectorAll(".cmMathWidget").length,
      scrollW: s.scrollWidth, clientW: s.clientWidth, gutterRight: s.querySelector(".cm-gutters").getBoundingClientRect().right,
      visRight: sr.left + s.clientWidth, display: box && { left: box.left, right: box.right, width: box.width },
    };
  });
  page = await livePage([AFTER]);
  let tex = await paper(page);
  assert.ok(tex.alignDrawn, "the align environment is one drawn formula");
  assert.deepEqual(tex.numbers, [true, false, false, false, true], "the gutter shows its first line's number, then the next line's");
  assert.ok(tex.nineLevel && Math.abs(tex.nineLevel[0] - tex.nineLevel[1]) <= 1, `line 9's number level with its line (${tex.nineLevel})`);
  assert.equal(tex.alignSource, "", "a hunk on another line leaves the formulas drawn");
  assert.deepEqual(tex.bold, { text: "Some bold  words here.", strong: "bold  words", formula: true },
    "\\textbf{ and } hidden, the words bold, the formula drawn");
  assert.ok(tex.scrollW > tex.clientW, "Wrap off: the line of formulas is wider than the pane");
  assert.ok(tex.display && tex.display.left >= tex.gutterRight - 0.5 && tex.display.right <= tex.visRight + 0.5,
    `Wrap off: the display formula stands in the pane (${tex.display && Math.round(tex.display.left)}–${tex.display && Math.round(tex.display.right)}, the view ${Math.round(tex.gutterRight)}–${Math.round(tex.visRight)})`);
  await page.close();
  page = await livePage([IN_ALIGN]);
  tex = await paper(page);
  assert.ok(!tex.alignDrawn, "a hunk inside the environment shows its source");
  assert.match(tex.alignSource, /^\\begin\{align\}\n[\s\S]*\nc &= d\n\\end\{align\}$/, "its TeX");
  assert.ok(tex.went.some((t) => t.includes("old &= line")), `what went stands struck (${tex.went})`);
  const inDrawn = await measure(page);
  inView(inDrawn, "a hunk in a drawn file");
  assert.ok(inDrawn.pills["file:inalign"]?.accept, "its Accept takes the press");
  await page.close();

  assert.deepEqual(errors, [], "no page errors");
  console.log("hunk layout: ok");
} finally {
  await browser.close();
}
