# A page of formulas rendering slowly (issue #194, second round)

December 2026. After the first round ([chat-performance.md](chat-performance.md):
the chat drawn a window at a time), the reporter's page still lagged on
switching back to it, scrolling the PDF or the notes, typing and moving a
block. The developer asked how CodeMirror is used, and whether the speed
could be fixed from the bottom up rather than only by drawing part of the
formulas. This note keeps the answer, what each layer was measured to cost,
what was tried, what was kept and what is left. The mechanics as built are in
[dev/latex_editing.md](../dev/latex_editing.md#how-formulas-are-drawn) and
[dev/ui-design.md](../dev/ui-design.md).

## How it was measured

The reporter's export (a 261-page scanned book, 71 notes holding 90
formulas, a chat of 76 messages holding 629) was imported into a throwaway
server and driven in Chromium (new headless, GPU through ANGLE, 1600 × 1000)
with the PDF, the notes and the chat side by side. Each run opened the page,
opened a note's editor, typed 40 keys, scrolled the PDF 30 wheel steps and
the notes 20, moved a block by keys and by two drags, switched to another
tab and back twice, and scrolled the chat. The drive read Chrome's counters
around each action (script, style, layout and task time, Event Timing per
key, long animation frames, frame gaps), counted React fibers through a
stand-in DevTools hook, and timed `elementFromPoint` over each window. It was
a one-off script, not checked in; its numbers are one machine's (a Ryzen 9
9950X3D), so they compare builds rather than set a budget. Each comparison ran
both builds back to back, also with the CPU throttled 4× to stand in for
slower machines.

## How CodeMirror is used

CodeMirror 6 only edits. One `BlockCmEditor` is mounted at a time, for the
note being edited (or a table cell, a text box, the comment composer); every
other note is drawn by react-markdown, and so is the chat. Its cost is small:
about 0.5 ms a key and about 10 ms to open the heaviest note. Its formula
widget was already the right model: KaTeX's HTML string set as the widget's
inner HTML, no React fibers, the DOM kept while the widget reads the same.

A whole-column CodeMirror document would virtualize what is off screen, but
it would mean rebuilding the outliner (ids, kinds, drag, collaboration ops,
the review cards, embeds) on a flat text, and one view per row is heavier
than react-markdown. So the bottom-up move went the other way: every
rendered surface got the editor's formula model, and the browser stopped
walking formulas it does not show.

## Where the time went

| | cost on the reporter's page |
|---|---|
| React fibers | 17,798, of which 11,290 (63 %) were KaTeX spans: rehype-katex rendered each formula to a string, parsed it back into a syntax tree and react-markdown made a fiber of every node, about 60 a formula, rebuilt on every parse |
| Two renderers | the editor's `renderKatex` (500-entry cache) and rehype-katex (none), so opening a note's editor, closing it, a switch back and a moved block typeset every formula again |
| Hit testing | KaTeX's CSS makes about 12 boxes per formula `position: relative` or clipping, each a paint layer; Blink and WebKit test every paint layer with no bounds check, except under a transformed one. One `elementFromPoint` over the PDF cost 1,178 µs with every formula mounted against 13 µs with none, paid on every wheel step, mouse move and the hover test after each key |
| Notes scroll | no React work, but about 45 ms of frame per wheel step, mostly repaint from `:hover` styles changing on the rows passing under a still pointer |
| Per key | one App render of about 233 components; the tab strip's `tabs` a new array each render, so its layout effect forced a layout inside every commit; `topDialog`'s document-wide query |
| A block drag | every `dragover` set App state with a new object: a full App render per pointer move |
| Coming back | the page's 270 KB conversation fetched twice (focus and `visibilitychange`), `homeBlocks` replaced by an equal array so every row rendered again, 19 requests |

## What was tried, and what was kept

- **One renderer and a one-fiber formula (kept).** A rehype step leaves one
  `<gamma-formula>` per formula and a memoized leaf sets KaTeX's string, from
  one cache every surface shares. Fibers 17,798 → 6,937 with the DOM
  unchanged, so the copy, click-to-source and the font hold work as before.
  The switch back's ready time fell 236–256 → 127–141 ms with the chat open.
- **Display formulas skipped away from the view (kept in Chromium and Firefox, not WebKit).**
  `content-visibility: auto` with `contain-intrinsic-block-size` set to the
  formula's height, worked out from KaTeX's struts with no layout. The first
  rule tried, `max(strut, 1.2) × 1.21 em`, was 10 to 45 px off on formulas of
  several lines or several top-level pieces and 21.8 px for an empty one; the
  rule kept takes each line's ascent and descent apart and is within 1.2 px
  in Chromium, WebKit and Firefox on the page's 236 display formulas. Not
  kept: `auto` before the length, which never counts a formula's horizontal
  scrollbar and keeps old pixel heights after a text-size change (6,173 px
  short over 236 formulas).
  - What it buys, measured with the rest of the branch in place (the drive
    run once with it turned off): the switch back 306–319 → 229–252 ms of
    main-thread time with the chat open, and a little on typing and the PDF
    scroll. What it costs: the formulas a scroll brings near are styled,
    laid out and painted then, so 20 wheel steps up the chat took 106–109 →
    157–164 ms, with no frame over 33 ms. The switch is the lag the report
    felt most, so it stays.
  - A formula KaTeX numbers itself (`equation`, `align`, `gather`) is never
    skipped: its number is a CSS counter across the page, and the style
    containment `content-visibility: auto` always applies would start it
    again at (1) in each formula.
  - Chromium checks a formula's relevance in the frame it is inserted, so
    opening, re-showing and the chat opening at its end paint every formula
    in the first frame (checked frame by frame with deterministic
    screenshots). A jump of more than about 1.5 views after a frame was
    painted shows one blank frame; the notes' landing scroll moved into a
    layout effect for that reason.
  - WebKit checks with a 0 px margin, so a formula entering the view while
    scrolling was blank for a frame in 51 of 84 frames at 100 px wheel steps.
    Safari and the iPad app draw every formula, as before.
  - A JavaScript placeholder was rejected: an IntersectionObserver answers
    after the frame paints, so formulas in view would flash on every mount,
    and a formula never drawn would copy as nothing.
- **The browser skipping what a point does not reach (kept).** Blink's hit
  test skips a transformed box's subtree only when the point lies outside
  the clip of the pane around it, and each transformed box adds a fixed
  cost, so a few large units beat many small ones. Measured in the app on
  the reporter's page, `elementFromPoint` µs per point (PDF / notes / chat),
  each variant injected as CSS into the same build:

  | | PDF | notes | chat |
  |---|--:|--:|--:|
  | before | 316–337 | 276–290 | 475–501 |
  | transform on each KaTeX `.base` (271 boxes) | 253–261 | 242–252 | 335–343 |
  | transform on note bodies and chat messages | 159–166 | 277–292 | 315–329 |
  | that, plus each note row clipped | 174–175 | 75–79 | 326–337 |
  | that, plus each display formula transformed (kept) | 175–176 | 75 | 231 |
  | no KaTeX at all | 161–176 | 64–70 | 165–187 |

  The kept CSS changes no pixel at DPR 1 (four pixels by 2/255 at DPR 2),
  adds no composited layer, and moves nothing; Paint per action falls by
  75–85 % while layerizing rises 5–16 %, several times less in
  milliseconds. Not kept: `contain: content` on the rows, which culls
  nothing alone, snaps each row's paint offset to whole pixels (13,000 to
  37,000 pixels change per shot) and adds the most layerizing; clipping
  the chat's rows, which are windowed already. No `position: fixed`
  element renders inside the transformed boxes: the "/", `[[`, `@` and
  merge popups are siblings of the row and the rest are portaled. A code
  review of every descendant found two surfaces that hang from a note over
  the notes below it: an open table cell's field growing down (its
  `z-index` now stayed inside its note, under the next one, and the clip
  cut its lower lines) and a refused Accept or Reject's card (its buttons
  69 px under a one-line row, clipped and not pressable), the note's own or
  one on a notebook sheet drawn in the note. A note showing either drops the
  transform and the clip while it does (`:has()`; a browser without `:has()`
  takes neither); both were checked in the browser, failing before and
  passing after.
- **Quiet hover while the wheel scrolls (dropped).** Rows passing under a
  still pointer take and drop their hover looks, and the first measurement
  (before the containment above) put most of a wheel step's 45 ms in that
  repaint. Turning pointer events off in a scrolling list restyles the
  whole list per toggle (23–32 ms, since the property is inherited), slowed
  the chat scroll and the switch, and at 4× flipped on every wheel step.
  Holding only the hover looks while a wheel scrolled the notes
  (`data-scrolling` for 200 ms) cost little, but with the containment in
  place it bought nothing (notes scroll 248 ms with it, 208–223 without),
  and it left the row's controls unpressable for 200 ms after a wheel.
- **App renders less (kept).** The drop line in a store only it reads, the
  strip's tabs kept by identity, the top dialog read from a live collection,
  one conversation read per wake, `homeBlocks` and the page's blocks kept by
  identity while they read the same.
- **`React.memo` on the PDF viewer (dropped).** Its props include render-time
  getters (`reviewPosition`, `reviewNote`, `discardOf`, `commentMargin`) that
  change every key, so the memo would compare and render anyway.

## Measured as built

Both builds back to back on the same machine, the chat open beside the PDF
and the notes, two runs each (ranges are the two runs; the switch is two
switches a run). Main-thread task time per action; "4×" is the CPU
throttled four times, standing in for a slower machine.

| | before | as built | before, 4× | as built, 4× |
|---|--:|--:|--:|--:|
| React fibers after opening | 17,798 | 6,938 | | |
| open: PDF, notes and chat drawn | 753–761 ms | 602–606 ms | 2,669–2,743 ms | 2,113–2,119 ms |
| `elementFromPoint` over the PDF / notes / chat | 317–322 / 272–276 / 476–478 µs | 170–171 / 73–77 / 223–225 µs | 1,263–1,271 / 1,083–1,086 / 1,856–1,870 µs | 682–683 / 295–308 / 888–890 µs |
| switch back: press to the page drawn | 239–258 ms | 165–189 ms | 865–908 ms | 571–612 ms |
| switch back: worst frame | 217–233 ms | 150–167 ms | 850–883 ms | 583–617 ms |
| typing 40 keys | 602–632 ms | 499–520 ms | 1,488–1,522 ms | 1,240–1,241 ms |
| typing: next frame after a key, p95 | 22.4–23.3 ms | 18.4–22.7 ms | 41.2–41.4 ms | 32.3–33.5 ms |
| PDF scroll, 30 steps | 282–291 ms | 226–234 ms | 800–851 ms | 623–644 ms |
| notes scroll, 20 steps | 265–279 ms | 231–251 ms | 895–912 ms | 788–808 ms |
| block drag, 2 drags | 375–393 ms | 201–220 ms | 1,266–1,318 ms | 713–715 ms |
| block drag: worst frame | 17 ms | 17 ms | 67–83 ms | 67 ms |
| chat scroll, 20 steps up | 137–152 ms | 188–196 ms | 375–450 ms | 583–639 ms |

The switch back is timed from the press to the end of the frame that
shows the page (its style, layout and paint included, read from that
frame's long-animation-frame entry): about 30 % less at either speed, as
its worst frame says. Timed to the start of that frame instead, the build
looks better than it is, since lazy formulas move style and layout out of
the script into the frame. With the chat closed the gains are the same in
kind: the switch back to the start of its frame 176–197 → 100–127 ms
(577–618 → 393–427 ms at 4×; that frame's own work is 9–14 ms at 1× there),
a drag 283–287 → 187–189 ms. The chat scroll is the one action that costs more:
the formulas a scroll brings near are drawn then rather than when the page
opened; no frame of it went over 33 ms at either speed.

## Left open

- **Native MathML through Temml for the chat (tried, halted).** Built on
  the branch `halted/chat-mathml`, which is kept and not merged; its
  research note has the measurements and what still differs. On this page
  the chat's elements fell from 6,067 to 1,877 and a chat scroll's main
  thread from 163–187 to 83–85 ms, but no frame of that scroll had gone
  over 33 ms before, typing, the other scrolls and drags stayed within
  noise, and the page opened about 5 % later for the bundled face. The
  browsers' MathML does not lay out as TeX does (operator spacing from a
  dictionary, no break inside an inline `<math>`, sized delimiters, signs),
  and matching KaTeX took some 1,300 lines of rewriting Temml's exact output
  and still left differences. Worth reopening only if a chat's formulas
  stall a frame.
- **Lazy formulas on WebKit**, with an IntersectionObserver of a wider
  margin switching near formulas to `content-visibility: visible`.
- **The page tree out of App** into a store the rows subscribe to, and a page
  kept alive under `content-visibility: hidden` across a switch (re-show
  1.1–1.4 ms against 120–150 ms after `display: none`).
- **Windowing the notes' rows** as the chat's are.

### Where the time is left, by lever

A second opinion (GPT-6.3 Astra, read-only over the tree) ranked these
levers PDF windowing, page state out of App, a parsed-note cache, notes
windowing, keeping the previous page alive, then MathML. Profiled on the
built page (source-mapped CPU profiles, a React profiling build, and
counterfactual builds compared two runs each), the order is different.
Only the switch back still stalls: one 133–150 ms frame. Typing, both
scrolls, the chat scroll and the drag stay at one frame (worst 17 ms).

The switch's long task (122 ms profiled):

| | ms | share |
|---|--:|--:|
| style and layout forced in `useHeaderFold`'s layout effect: the page's first layout, done early | 54.5 | 45 % |
| React reconciling, DOM and commit | 27.9 | 23 % |
| notes' Markdown parsed again (remark, rehype, sanitize) | ~14.5 | 12 % |
| PDF viewer (layout effects, 261 pages mounting) | 8.0 | 7 % |
| the rest (tree, chat, App, i18n) | ~11 | 9 % |
| KaTeX | 0 | cache hits |

What each lever removes:

| lever | switch frame (153 ms) | elsewhere |
|---|---|---|
| keep the previous page alive | est. 80–120 ms, a tab switch only | nothing |
| MathML instead of KaTeX's HTML (KaTeX's MathML output standing in for Temml) | −31 ms measured (−21 %) | chat scroll −84 %, notes scroll −25 %, PDF scroll −18 %, typing about −12 % |
| windowing the notes | −6 ms measured on the browser's side; est. 10–15 % with React's | the `content-visibility` stand-in made the notes scroll 24 % slower |
| a parsed-note cache across mounts | est. 13–15 ms | nothing |
| PDF windowing (±3 pages; Astra's counts hold: 784 observers, 1,044 canvases) | −11 ms measured (−7 %) | −7 to −9 % per action; well under 1 ms a frame |
| page state out of App | about 0 | ≤1.5 ms a key est.; the derived values it names cost 0.02 ms a key |

Elements inside `.katex` are 70 % of the page's (11,132 of 15,835), which
is why MathML moves every action; that stand-in says nothing of Temml's
fidelity, CSS or font loading.
