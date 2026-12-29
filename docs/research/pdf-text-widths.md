# Text-layer widths and the device pixel ratio

The question: after #208 aligned selections on Chinese PDFs, selections on
English PDFs drifted on the developer's Windows laptop. On a reference list
the selected characters sat about two characters left of their glyphs, in
the middle of a long line. Why, and what width measure holds in every
engine? Measured in December 2026 with pdfjs-dist 4.4.168 and Playwright's
Chromium 153, Firefox and WebKit builds. The mechanics now in force are in
[dev/pdf_loading.md](../dev/pdf_loading.md) under "Text widths".

## How it was measured

A static page loaded pdf.js and rebuilt Gamma's text layer: `--scale-factor
1`, the layer zoomed by `transform: scale(var(--viewer-scale))`, the same
`lang` and `text-spacing-trim`. It ran under Playwright at pixel ratios
1, 1.25, 1.5, 1.75 and 2. The PDFs were generated:
- 96 reference-list lines of about 100 characters in Times-Roman,
  Helvetica, and embedded Liberation Serif and Sans, at 8.966, 9.963, 10.5
  and 11.955 pt;
- four lines of Chinese;
- a dense page of 2,647 spans.

Each span's width after layout, in PDF points, was compared with the
item's width from `getTextContent`. The drift at a line's end was counted
in characters. The scripts were one-off and are not in the suite. The
browser suite's `pdf-load` group keeps a check.

Strategies compared:
- **A**: what #208 shipped, the layer measured at viewport scale
  1/devicePixelRatio, with CJK spans re-fitted in the DOM.
- **B**: viewport scale 1.
- **C**: before #208, measured at the viewer zoom.
- **D1**: a DOM fit of every span pdf.js stretches.

## Finding 1: canvas and layout measure at different sizes

pdf.js sets a span's `scaleX` from `ctx.measureText` at the item's font
height times `viewport.scale × devicePixelRatio`. It multiplies by the
ratio on purpose. pdf.js #15229 and PR #15232 (2022) fixed a misaligned
selection on Windows at 150% that way, because there:
- **Chromium** lays DOM text out at the device-pixel size, with zoom-for-DSF
  on Windows, Linux, ChromeOS and Android. A canvas font size ignores the
  ratio.
- **Firefox** lays text out at the device size too.
- **WebKit** lays text out at the CSS size and applies the ratio only when
  painting.

Gamma lays the layer out at scale 1 and zooms it with a transform, so the
DOM size is font height × ratio in Chromium and Firefox. Strategy A
measured at the font height alone. The canvas and the layout agree only
when glyph advances scale linearly with size.

They often do not. With font smoothing off Chromium rounds advances to
whole pixels: Skia's DirectWrite path takes GDI-classic metrics with
antialiasing off, and so does a face with embedded bitmap strikes. FreeType
with full hinting does the same. Kerning adds a further gap: pdf.js's
canvas leaves `fontKerning` at "auto" and does not kern the way the span
does. That gap is about 0.4% even on Linux.

## Finding 2: Playwright's emulated ratio hides it

A context's `deviceScaleFactor` lays text out at the CSS size. A real
ratio (`--force-device-scale-factor`, with `viewport: null`) lays it out at
the device size. Here is a 10.5 px ideograph in the headless shell, which
rounds CJK advances to whole pixels:

| Run | DOM per character | Canvas at CSS size | Canvas at device size ÷ ratio |
|---|---|---|---|
| Emulated 1.25 | 11 | 11 | 10.4 |
| Real 1.25 | 10.4 | 11 | 10.4 |

Under emulation strategy A looks exact and B looks 5.8% off. On a real
screen it is the other way round. #208's check ran at an emulated ratio of
2, so it favoured A. On a real ratio of 1.25 the old build's English line
ends 2.75 pt short, in the reported direction. Its Chinese passes only
because of the CJK fit.

## Finding 3: no single canvas size is right, a DOM fit is

Linux's default fontconfig keeps Latin advances fractional, so only a
gap under one percent reproduces there by default. That is the kerning
gap, 2.75 pt at the end of the `pdf-load` step's English line, enough to
fail its 1 pt check. The several-percent drift needs whole-pixel advances,
which full hinting gives at a ratio of 1. With it, the pixel ratio simulated by CSS `zoom` (validated
against a real ratio with the default fontconfig), the English lines
measured:

| Ratio | A | B | C at zoom 1.5 | D1 |
|---|---|---|---|---|
| 1 | 0.00 / 0.55 / 0.56 | same as A | 4.42 / 9.25 / 9.83 | 0 |
| 1.25 | 5.95 / 10.45 / 10.66 | 0.00 / 0.55 / 0.56 | 3.21 / 8.11 / 8.91 | 0.00 |
| 1.5 | 4.82 / 8.87 / 9.67 | 0.00 / 0.48 / 0.49 | 1.66 / 4.69 / 5.16 | 0.00 |
| 2 | 2.73 / 8.59 / 9.08 | 0.04 / 0.34 / 0.34 | 0.95 / 2.48 / 2.73 | 0.00 |

Each cell is the median relative error in %, the maximum in %, and the
largest drift at a line's end in characters. Under A the spans came out
narrower than the PDF, by −4.5% on average at 1.25, which matches the
report.

- **Firefox with full hinting** drifted up to 3.2 characters under every
  canvas size, even at a ratio of 1. It got worse with B at 1.5 and above.
- **WebKit** lays text out at the CSS size, so B over-measures there.

Only the DOM fit came out at 0.00 in every engine and setting. pdf.js
itself has no such fit. Its master branch, unreleased as of December
2026, moves away from measuring:
- opt-in text-layer fonts that carry the PDF's advances
  (`includeTextLayerFonts`, #22549);
- fitted letter- and word-spacing (#22636).

Adopting them means a major upgrade once they ship.

## Cost of the fit

The dense page of 2,647 spans, in Chromium at a real ratio of 1.25:

| Fit | Spans changed | Read | Extra restyle | Build to next frame |
|---|---|---|---|---|
| None | 0 | — | — | 27.3 ms |
| Every span, including single characters and spaces | 1,316 | 1.8 ms | 25 ms | 58.8 ms |
| Spans pdf.js stretches | 169 of 1,413 | 0.9 ms | 0.8 ms | 26.7 ms |
| Spans pdf.js stretches, all rewritten (worst case) | 1,413 | 1.9 ms | 5.2 ms | 33.7 ms |

Fitting every span gives a transform to spans that had none, and that is
what costs. A lone character's error cannot add up along a line, so the
fit takes the spans pdf.js stretches.

## A pixel ratio change

A move to another screen, or the desktop app's View zoom, changes the
ratio, and Chromium lays the text out again at the new device size. In
the developer's Linux setup, browser zoom from 100% to 125% under full
hinting (a real zoom through an extension's `chrome.tabs.setZoom`) widened
a line by 2.6%. A fit kept from before the change left a Chinese line
8 pt off. Fitting again on a `matchMedia` resolution change put it back.
The suite cannot check this: Playwright cannot change a real ratio, CDP's
`Emulation.setDeviceMetricsOverride` lays nothing out again, and Linux's
default fonts barely change width with the ratio.

## Decision

The layer is measured at viewport scale 1, as pdf.js intends for Chromium
and Firefox. Every horizontal span pdf.js stretches is fitted in the DOM
after layout, in any script, and fitted again when the pixel ratio
changes.

Not verified: what makes the developer's laptop round advances. Likely
candidates are font smoothing off or a face with embedded bitmaps. The
fit does not depend on the answer.

Left open: rotated, mirrored and vertical spans are not fitted. With the
measure at scale 1 they are now measured at the size Chromium and Firefox
lay them out at. WebKit (the iPad app) lays them out at the CSS size. Its
CoreText advances are unhinted and scale with size, so the error should be
small there, but it was not measured.
