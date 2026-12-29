# Previews of a PDF's links

The question: Zotero's reader shows where a citation or a "Fig. 3" leads when
the pointer is on it. How does it work, what do its users complain about, and
what should Gamma's do? Read in December 2026 from the reader's source
(zotero/reader commit bd8fdb86, 20 December 2026; read, not run) and its forum
and issue tracker. Gamma's as built is in
[dev/pdf_citations.md](../dev/pdf_citations.md#links-inside-the-pdf).

## Zotero

- **Trigger.** 100 ms over the link opens the popup, moves within the link not
  restarting it; 500 ms after leaving closes it, which is also all the time
  the pointer has to cross the 10 px gap into it. A scroll or a move with a
  button down closes it at once, hover is ignored until 100 ms after a scroll,
  and Escape closes it. The hand and highlight tools do not turn it off.
- **A link to a place in the file** (its own annotation, or "Fig. 3" matched in
  the text when exactly one caption fits): a picture of the whole destination
  page with its margins trimmed, scrolled so the target is in the middle, with
  a red dot or box on it. At most 80% × 60% of the view, no buttons, under the
  link, else over it, else beside it.
- **A citation** matched to the parsed bibliography: the text of every entry it
  names (`[3-7]` lists five), 400 px wide, at most 250 px high.
- Every hover draws the page again: no cache, no cancelled render, no sign
  that it is loading.

## What its users say

| Complaint | Where |
|---|---|
| No way to turn it off: it covers what is read, and appears while scrolling or starting a selection. By far the most repeated. | forum 116479 |
| After a click, the popup opens over the page jumped to. | zotero#5455, open |
| A figure link shows only the caption, since the anchor is there. | forum 114348 |
| Too narrow, text cut off. | forum 106863, 114348, 124747 |
| Wrong targets where links are guessed from the text: "Fig. 4(b)", exponents, chapter bibliographies. | forum 114836, 131248, 134821 |

## What Gamma took from it

- The picture of the page rather than extracted text: it is right for
  equations, tables and figures, needs no parsed bibliography, and scrolls to
  the neighbours. It opens on the passage meant, as wide as its column, and on
  the whole figure of a caption, which is where Zotero's shows too little.
- 150 ms, the review card's delay in the same viewer, and only for a pointer
  that itself moves with no button held. The safe path (`menuAim.js`) takes
  the place of the long close, so a card goes 200 ms after the pointer.
- A press on the link ends the preview and any drawing on its way.
- Whole pages are drawn and kept: pdf.js runs all of a page's operators even
  for a crop, and a paper's citations lead to two or three pages.
- Only the file's own links. Matching "Fig. 3" in the text is where the wrong
  targets come from.

## Measured

Ten PDFs with links (arXiv papers, journal templates, a manual: 1,033 links)
were run first, and a sample of each looked at as contact sheets. A review
added eight small TeX files for the cases they lacked (floats stacked, side by
side, sideways, at a page's foot, over two columns; Chinese captions; a slide
deck) and about 120 of TeX Live's own documentation PDFs: 5,171 links in all,
compared before and after each change to the rules. What decides the passage,
all from the page's text, is that a destination's point stands a little above
its target: the first row below it is where the target starts, a label, a
note's raised number or a hanging indent says where an entry ends, and a
caption's figure is over it unless text stands right over it, while a table is
on the side of its rows.

Zotero's most asked-for change, a way to turn the hover off, is Settings ›
Reading & editing › Viewing PDFs › Preview links on hover in Gamma. Off, a
right-click or a held finger still opens a card.

Reading the page's text took 2 to 14 ms on average (33 ms at most) and finding the passage
1 to 5 ms (13 ms at most), one PDF at a time in Node.

## Still open

- PDFs without link annotations (two of the twelve looked at) show nothing.
- A translated page's links show the original.
- A figure that holds a page of sample text (a typesetting manual's) looks
  like text over a picture, so the card shows a strip of it. A figure's
  extent is read from the text alone; the regions `pageFigures.js` reads
  from what the page draws (`figureRegions`, `markFigures`, which
  translation uses) would answer this and the double-spaced captions below,
  at the cost of the page's operator list for each preview and a new run
  over the links measured here.
- A caption in a language the caption rules do not read ("图 1：…") is
  found by the destination's name only when it stands within three caption
  sizes under the destination (`captionAt` in `linkTarget.js`): hyperref's
  `figure.N` just over it works, but the caption package's anchor at the
  figure's top (`figure.caption.N`) shows the whole page.
- A double-spaced page reads as one-line blocks, so nothing on it is a
  paragraph that ends a figure, and a caption's second line looks like the
  figure's own text.
