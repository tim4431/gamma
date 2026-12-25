# Speed and memory after the PDF-loading work: a survey, and what was built

See the [December follow-up](#december-2026), [large libraries and
scans](#large-libraries-and-scans), [long documents and large
folders](#long-documents-and-large-folders) and [remaining
opportunities](#left-open) for later work.

October 2026. The question: once a cold PDF open paints in half a second
([pdf-loading.md](pdf-loading.md)), where do speed and memory still go?
Two read-only surveys, one over the frontend and one over the backend, each
confirmed in the code afterwards; nothing was profiled in a browser, and
the one measurement run was an in-memory SQLite benchmark. The mechanics
of what was built live in the dev docs named below; this note keeps the
ranking and the reasoning.

## What was already tight

The PDF open path (manifest-first skeleton, range transport above 12 MB
with a quiet IndexedDB backfill, two parsed documents kept, one shared
worker, precompressed hashed assets, lazy chunks for Settings, chat, guide
and pdf.js) and the server's base (per-thread SQLite connection cache, WAL
and pragmas, orjson for the tree, text merges outside the write lock,
bounded in-process caches, `FileResponse` with ranges, streamed part
uploads). None of it was touched.

## Client findings, ranked by what a reader feels

1. **Every keystroke copied the whole block tree and re-rendered every
   row.** `updateBlockTree` mapped every node and JSON-cloned the edited
   block's children; App then ran about eight full-tree walks per key
   (flatten, sheets, highlights twice, two stringify passes, diff,
   classify), and `BlockRow` is not memoized, so every row rendered again.
   Tens of milliseconds per key on a page of a thousand blocks.
2. **A long reading session had no memory bound.** pdf.js's page cleanup
   was never called, so every painted page kept its operator list and
   decoded images in the main thread (a scanned page's bitmap is tens of
   MB); text layers were never torn down; in editable mode every page
   mounted an ink layer and a text-box layer with their own window and
   document listeners (about 1,200 for a 300-page book).
3. **Zoom and scroll re-rendered more than they needed to.** The scale is
   a prop of every page, so a zoom frame re-renders all of them; the scroll
   tracker measured pages in order every frame and set App state at each
   page boundary; after each scroll settle, every cover snapshot was
   serialized to localStorage synchronously.
4. **In-document search re-extracted every page per query**, with no cache
   and no cancellation; on a range-opened book the first search downloads
   the whole file.
5. **The IndexedDB cache was capped by count, not bytes**: thirty entries
   of any size, the backfill fetched whatever the file weighed, and the put
   copied the buffer once more.
6. Smaller: the App chunk was fetched one round trip late (the locale
   catalog loads first, then imports App); typing in a highlight's note
   re-rendered every page with a highlight (the per-page grouping rebuilt
   every array); the task poller set fresh state every 30 s when nothing
   changed; the 12 MB whole-file threshold means a 10 MB paper downloads
   whole before anything paints.

## Server findings, ranked

1. **The AI chat re-extracted the PDF with pdfium on every turn**, under
   the process-wide pdfium lock; a turn with a selection extracted the
   whole document, and each `read_page` window re-extracted from its start
   page. Seconds on a long book, and in the way of the viewer's manifest
   walks and the indexer.
2. **The page subtree query computed `kind` for every row**: a virtual
   column with up to six JSON functions, selected inside the recursive
   CTE, which also copies each row once per level. On an in-memory
   database, 5,000 highlight-like blocks of 1.3 KB each:

   | Query | Time |
   |---|---|
   | The recursive CTE selecting `kind` | 42 ms |
   | The CTE without `kind` | 28 ms |
   | An ids-only CTE, then a join | 16 ms |
   | `WHERE page_id = ?`, no `kind` | 8 ms |

3. **No index on `updated_at`**, yet three queries sort by it descending,
   including the `[[` picker on each keystroke.
4. **JSON encoded on the event loop** for a conversation, the op-log
   catch-up, the covers and the searches (FastAPI's default encoder on
   dict returns).
5. **Whole files in memory**: an upload read whole then hashed; the proxy's
   save path joining its chunks into a second copy with no upstream size
   cap; the annotated-PDF export cloning the document in PyPDF2 inside the
   request. The hosted containers run in 768 MB.
6. **Walks over every workspace**: startup opens every workspace, the trash
   sweep opens every `pages.db` hourly, upload GC scans everything every
   6 h, each mirror round reads every block.
7. **Server page rendering encoded PNG in pure Python under the pdfium
   lock** (Pillow is not a dependency).

## What was built (October 2026)

Client ([dev/pdf_loading.md](../dev/pdf_loading.md),
[dev/tasks.md](../dev/tasks.md)):

- `updateBlockTree` copies only the path to the edited block and hands
  back the same array on a miss (`tests/blockTree.test.mjs`), and the rows
  are memoized on it: App hands them one stable wrapper per callback name
  (`makeStableActions`, `shared/lib/stableActions.js`), the page's blocks through `lookupBlock` / `getTree`
  rather than as props, each row's own `[[ref]]` labels resolved once per
  tree change (`editor/refLabels.js`, `tests/refLabels.test.mjs`), and the
  derived maps every row takes (sheet numbers, highlight colours) kept by
  identity while they read the same. A keystroke renders App and the
  edited row; the derived walks App itself runs per keystroke stay.
- A page outside the 900 px look-ahead calls `page.cleanup()`; a page past
  four viewport heights drops its text layer; the ink and text-box layers
  mount only near the view unless the page carries marks.
- The scroll tracker finds the page by binary search and sets App state
  once the scroll rests; the covers' localStorage copy is written once the
  captures rest.
- Search keeps each page's text per parsed document and answers `stale`
  to a query the panel moved past.
- IndexedDB keeps at most 512 MB, sizes in a store of their own; the
  backfill's buffer is stored without a copy.
- The App chunk is modulepreloaded from the page's head; a highlight
  slice keeps its identity while it reads the same; the poller ignores an
  unchanged listing.

Server ([dev/ai_context.md](../dev/ai_context.md),
[dev/api.md](../dev/api.md), [dev/user_db.md](../dev/user_db.md),
[dev/home_library.md](../dev/home_library.md)):

- The page-text cache in `pdf_text`: per file the pages read so far,
  bounded by files and characters, bypassed by the indexer.
- A page's subtree is read by `page_id`; `kind` is computed in Python.
- `idx_ub_updated`.
- `json_response.OrjsonResponse` for the conversation, the op-log
  catch-up, the covers, both searches and the block search.
- Uploads and the proxy's save spool to disk and hash as they arrive
  (`storage.Spool`, `store_pdf_stream`), with the limits asked every 8 MB.
- The trash sweep remembers each workspace's file stamp and next expiry.
- The page render encodes its image outside the pdfium lock.

## Measured (November 2026)

The timing budgets ([dev/debugging.md](../dev/debugging.md#performance-budgets))
time the pure hot paths on seeded fixtures: a page of 1,000 blocks (400
highlights, 200 notes under them, 100 ink groups, 10 sheets, 30 text boxes,
60 notes with `[[refs]]`), a drawing of 500 strokes, a block of 20,000
characters. The p50s below are from an idle Ryzen 9 9950X3D (Node 22.23,
Python 3.12). Each row is one timed run of the case, so a row of 200 keys
is 200 calls.

| Path | p50 |
|---|--:|
| 200 keys at the last block, every pure walk App runs per key | 295 ms (1.5 ms a key) |
| the highlights memo (`blocksToHighlights` + `JSON.stringify`), x200 | 167 ms |
| `diffTrees`, x200 | 56 ms |
| `refLabelsByBlock`, x200 | 3.5 ms |
| `updateBlockTree`, x200 | 1.3 ms |
| `applyOps` of a one-set batch, x200 | 0.5 ms |
| `applyOps` of 50 top-level inserts, x5 | 9 ms |
| a page open of 500 strokes, every outline built | 51 ms |
| one eraser flush, warm / cold | 0.5 / 6.3 ms |
| `mergeInk` of 500 strokes, x20 | 2 ms |
| 20 PDF pages' search text | 4 ms |
| server: subtree read of the page, in-process / through the API | 3.1 / 7.7 ms |
| server: `commit_ops` of 20 keystrokes / a 50-op batch / a stale set merged | 2.5 / 1.6 / 1.7 ms |
| server: `textmerge.merge`, 50 scattered edits a side / `map_offset` | 8.7 / 3.6 ms |
| server: `ink.merge_ink` / `parse_ink`, 500 strokes | 21 / 20 ms |

What they showed:

- The pure work of a keystroke on that page is about 1.5 ms. The highlights
  memo is half of it, and the largest part of that is `JSON.stringify` of
  the 254 KB highlights list, which only keeps the list's identity.
  `blocksToHighlights` runs twice per key (the memo and `annotatedPage`).
  `diffTrees` is about a fifth.
- The server's `merge_ink` runs inside `_Batch.set`, under the write lock,
  and about two-thirds of its ~20 ms on 500 strokes is `_result`'s pydantic
  `model_dump`/`model_validate`. A text merge is worked out before the lock
  (`_premerge`).
- `inkStore.js` keeps every file it loaded for the life of the tab, each
  with its strokes' outlines: about 37 MB for the 500-stroke drawing. A
  timing case that loaded a fresh file per run ran the heap out at 3.4 GB.
  In the app it is one entry per drawing seen, never let go.
- With every core busy, p95s grew 2 to 3x, so the budgets are about 5x an
  idle p95 and CI only reports them.

Later (November 2026): the scale reaches the pages as a CSS variable on
the zoom layer, so a zoom frame re-renders no page
([pdf-zoom-frames.md](pdf-zoom-frames.md)).

Later still (21 November 2026): `blocksToHighlights` builds a block's
highlight once per block object, `pageHighlights` keeps its item while the
highlight and its thread count are, and App keeps the list with
`keepIfSame(…, sameItems)`. That compares item by item, serializing only
the rebuilt items, which is the same answer as the whole list's JSON. The
highlights x200 went from 167 ms to 5.4 ms, and 200 keys at the last block
from 295 ms to 106 ms (idle p50s). `diffTrees` is now the largest piece
(~60 ms of the 106). Skipping the subtrees that kept their identity would
not be a pure speedup: a diff also gives new keys to the siblings inside them
whose position keys are missing or tied, and those moves would stop.
CI's `perf` job went over a budget in 18 of the 20 merge runs that timed
anything from 15 to 20 November. Most of those breaches were two
measurement artefacts, now removed: V8's concurrent sweep (`mergeInk`), and
SQLite's automatic checkpoint inside a timed commit (the `commit_ops`
cases) ([dev/debugging.md](../dev/debugging.md#performance-budgets)).
`refLabelsByBlock` (CI 15 to 25 ms against 20) is neither: CI runs it 1.4
to 2.4x slower than one pinned core here, and it stays the case closest to
its budget there.

## December 2026

This follow-up uses generated fixtures on a Linux machine with a Ryzen 9
9950X3D2, Node 22.23 and Python 3.12. The starting revision is
`c72cb1bf` unless noted. Timings across repeated runs are medians. The browser
measurements use production builds of Gamma in Chromium. The
[timing budgets](../dev/debugging.md#performance-budgets) run separately
from the browser and cover the pure operations below.

### Editing a long page

Type 45 keys into the last of 1,000 top-level notes, discard the first
five and repeat three times, alternating builds. For the 120 remaining
keys the time from `onChangeText` to App's layout effect on the new tree
fell from **8.35 to 2.60 ms** (p95 from 11.6 to 4.1 ms). This ends before
paint. Only one row body rendered per key in both builds.

| Pure work, 20 samples | Before | After |
|---|---:|---:|
| 200 edits on the 1,000-block fixture | 115.5 ms | 38.3 ms |
| Just the tree diff for 200 edits | 64.0 ms | 13.3 ms |
| Five batches of 50 incoming inserts | 9.69 ms | 7.13 ms |

The diff consumes one index, compares properties only on changed nodes
and tracks the next retained position in order. It still repairs tied
or missing keys under unchanged parents. Rows share one set of props.
Recording, timestamp and ink lists use the same flattened tree. Ink saves
look up blocks in App's existing index. Navigation actions keep their
identity while typing and comments use the block lookup they already
receive. Removing the second lookup also fixed a name collision that
dropped the workspace and page from copied block references.

### Opening a PDF

Cold open to first paint with the manifest ready, 20 Mbit/s and 40 ms
latency in Chromium. The baseline here uses the first round's viewer
with the old 12 MiB cutoff for whole downloads. The new cutoff is
4 MiB. Each size used three fresh browser contexts
(two for the old single-page scan). The text files have 100 pages and
padding. The scans use grayscale JPEGs.

| Stored PDF | Whole file | Ranges |
|---|---:|---:|
| 4.04 MiB text | 1,931 ms | 485 ms |
| 8.04 MiB text | 3,639 ms | 486 ms |
| 11.04 MiB text | 4,910 ms | 489 ms |
| 7.19 MiB scan, 12 pages | 3,308 ms | 2,379 ms |
| 7.13 MiB scan, three pages | 3,384 ms | 1,861 ms |
| 7.05 MiB scan, one page | 3,590 ms | 3,791 ms |

The 8 MiB text file needed 0.29 MiB by first paint. On an unthrottled
local connection the gain was small (125 to 104 ms) and the 12-page
scan took longer (146 to 166 ms). The [disk cache](../dev/pdf_loading.md)
reuses the worker's bytes when ranges finish the file, as on the one-page
scan. A partial read still needs a background GET. The 12-page scan
transferred 11.38 MiB in all. The proxy still downloads whole files.

On a separate unmarked 300-page PDF at 1280 × 860, starting observers
outside their margins cut calls to `PdfPage` from 1,211 to 622 through
the first settled text layer. Empty text cleanups fell from 296 to zero.
Mounting markup only on nearby or marked pages left two live ink
subscriptions instead of 300. Jumping to page 150 and back restored
the text each way.

### Handwriting

Open 12 linked pages with a different 500-stroke drawing on each, wait
for the paths to appear and collect garbage after each navigation. In
the first round's build, before adding retention limits, the JavaScript
heap went from 27.6 to **132.7 MiB** across those pages.
With [retention limits](../dev/handwriting.md) it went from 27.4 to
**37.2 MiB**. Returning to the first page fetched the drawing again and
took 130 ms in this run, up from 49 ms with the drawing in memory.
The trim runs on view changes. It keeps active views and pending edits,
plus up to 16 spare files and 60,000 spare samples. The browser heap can
still grow with the amount of active work.

| Drawing operation | Before | After |
|---|---:|---:|
| Server merge, 500 strokes, 20 runs | 21.51 ms | 0.56 ms |
| Server merge, 2,000 cuts sent, five runs | 615.28 ms | 2.81 ms |
| Server merge, 2,000 cuts received, five runs | 478.81 ms | 3.49 ms |
| JavaScript merge, 2,000 cuts sent, seven runs | 39.02 ms | 1.71 ms |
| JavaScript merge, 2,000 cuts received, seven runs | 101.49 ms | 2.03 ms |
| Upload handler, 500 strokes, nine runs with storage stubbed | 32.93 ms | 24.91 ms |

Each cut splits one short stroke in two while the other writer adds one
stroke. Grouping pieces by their parent and additions by the gap where
they belong removes repeated searches in both implementations. The
server compares samples directly and reuses validated strokes. Merge
times exclude parsing, serialization and storage.

### Annotated PDF export

The export handler used a generated 120-page PDF with one highlight
and note per page and 384 KiB of padding per page (45 MiB total).
Three fresh processes per case, with storage lookup stubbed. Peak RSS
includes the interpreter and imports. The output sizes and hash prefixes
matched across all six fixtures, including the two unpadded PDFs.

| Layers | Time before | Time after | Peak RSS before | Peak RSS after |
|---|---:|---:|---:|---:|
| Marks only | 53 ms | 33 ms | 259 MiB | 169 MiB |
| Marks and margin notes | 113 ms | 51 ms | 351 MiB | 170 MiB |
| Marks and on-page notes | 707 ms | 287 ms | 597 MiB | 214 MiB |

The reader opens the stored file directly. Marks and notes share one
writer. Only on-page placement needs a snapshot of the marked pages to
find clear space. It builds the occupancy grid for one page at a time.
Without the padding, on-page notes went from 576 to 211 ms and from 322
to 118 MiB peak RSS. At this stage the finished PDF still passed through
memory. [Exporting scans](#exporting-scans) measures writing it to a file.

### Block search

Eleven alternating runs of the GET handler on warm in-memory SQLite
3.53.1 after `ANALYZE`, with 20,000 pages, 50,000 notes, shuffled edit
times and 5% of pages in the trash. Timings include ancestor lookup
and response construction, excluding HTTP, authentication and share
resolution. The one-page share had a fixed set of accessible pages.

| Request | Before | After |
|---|---:|---:|
| Ten recent suggestions | 16.97 ms | 0.15 ms |
| Ten matches for a word in every note | 37.53 ms | 0.24 ms |
| Look up three ids, one trashed | 4.58 ms | 0.02 ms |
| Three matches on a one-page share | 55.89 ms | 0.21 ms |
| Absent substring | 13.87 ms | 14.33 ms |
| Whole word `atom` when every note contains `atoms` | 69.06 ms | 58.10 ms |

The common case walks the edit-time index newest first, checks page
membership as it goes and stops when it has enough matches. SQL applies
share scope before the limit. Ancestor text comes from the walk up the
tree. Recent suggestions and backlinks now break edit-time ties by
descending `rowid`, like a typed search.

Misses may still visit the whole library. With 90% of pages trashed,
the whole-word miss above went from 7.94 to 59.35 ms, while ten common
hits went from 7.31 to 0.33 ms (five runs). When at most 1,000 live
blocks remain and there are more than 1,000 trashed blocks, the scan
starts from live pages. With one page left the common term took 0.22 ms,
down from 3.70 ms. Timed-out searches keep a continuation cursor.

### Mirror and upload cleanup

Seven alternating runs with 50,000 blocks in warm in-memory SQLite.
The local mirror scan found the same 39 missing uploads in the mixed
and highlight-heavy fixtures and none in the plain notes. Filtering
possible references in SQL and streaming the rows saved the cost of
building a second copy of the workspace in Python. The numbers exclude
network transfers.

| Work | Before | After |
|---|---:|---:|
| Mirror, mostly plain text | 124.91 ms | 12.66 ms |
| Mirror, mixed notes | 176.90 ms | 38.91 ms |
| Mirror, mostly highlights | 425.40 ms | 60.44 ms |
| Upload cleanup, mixed references | 139.14 ms | 86.78 ms |
| Upload cleanup, dense references | 264.93 ms | 165.30 ms |

Peak Python allocations during the highlight-heavy mirror scan fell
from 126.93 to 1.69 MiB in a separate `tracemalloc` run. Cleanup reads
visible and recovery-only references together. Checking one recently
dropped upload can skip the scan while the grace period protects it.
In a temporary directory of 20,000 files, getting just the names took
3.86 ms, down from 44.84 ms (nine runs). Only callers needing sizes or
dates ask for that metadata.

## Large libraries and scans

The comparison starts at `8ac057bb`, the merge of the December changes
above. Same machine and software, generated data in isolated workspaces.
Each table reports medians unless it names a different statistic.

### Opening long note pages

Open each page directly in five fresh Chromium contexts per build,
alternating builds. Time from the subtree response ending to the first
DOM update with all the rows and a layout read of the last note. The two
builds differ only in note rendering and the drag handle. The HTML inside
every rendered note and the bottom of the last row matched.

| Notes | Before | After | JS heap before | After |
|---|---:|---:|---:|---:|
| 100 plain paragraphs | 92 ms | 61 ms | 18.0 MiB | 16.9 MiB |
| 1,000 plain paragraphs | 402 ms | 254 ms | 51.4 MiB | 47.4 MiB |
| 4,000 plain paragraphs | 1,293 ms | 862 ms | 162.6 MiB | 150.3 MiB |
| 1,000 half plain, half formatted | 476 ms | 412 ms | 52.1 MiB | 50.1 MiB |
| 500 formatted | 303 ms | 294 ms | 33.7 MiB | 32.5 MiB |

Plain text included accents and Japanese. Formatted notes used emphasis,
lists, math and code. Heap was sampled after garbage collection.
Rendering a [plain paragraph](../dev/ui-design.md) as React text skipped
the Markdown pipeline. On its own that took 1,000 plain paragraphs from
401 to 285 ms. Drawing the six circles of a drag handle in one SVG path
saved another five DOM nodes per row, or 20,000 on the longest page.
In a separate comparison the handle alone took that page from 1,011 to
882 ms. At 14 and 16 px its pixels matched at 1×, 2× and 3×, with up to
3/255 difference in alpha at fractional scales (1.25× and 1.5×).

Typing at the end of a long page was cheaper. Before these rendering
changes, type 35 keys in the last note, discard five and time each
`beforeinput` through the next React commit. At 100, 1,000 and 4,000
notes this took 1.8, 2.6 and 4.8 ms. Adding 10,000 papers to the listing
gave 1.8, 2.4 and 5.0 ms (p95 at 4,000 notes was 6.8 ms). A change in
[App state ownership](../dev/frontend-refactor.md) has little headroom
on this path.

### Library previews

Time the root listing handler including JSON encoding, with authentication
and storage stubbed and SQLite warm in memory after `ANALYZE`. Each row
uses seven interleaved runs per version. Response bytes matched.

| Library | Before | Reuse the parent query | Reuse the preview query |
|---|---:|---:|---:|
| 20,000 empty pages | 314.9 ms | 84.0 ms | 83.6 ms |
| 20,000 pages, 50,000 notes | 371.0 ms | 140.6 ms | 119.8 ms |
| 1,000 pages, 50,000 text highlights | 95.2 ms | 84.3 ms | 3.3 ms |
| 1,000 pages, 50,000 mixed blocks | 42.5 ms | 30.7 ms | 5.6 ms |
| 1,000 pages, 50,000 notes | 19.8 ms | 7.8 ms | 6.2 ms |

Two costs stood out. SQLite recompiled the same preview query on almost
every page. Naming the index and keeping the limit of five in the SQL
took 100 lookups from 101 SELECT preparations to one on SQLite 3.53.1.
Then the parent index still made the query read every highlight looking
for the first note. The [partial index](../dev/user_db.md) holds just the
direct children that can supply preview text.

Building the index took 1–71 ms once. It occupied 4 KiB on the highlights
and 1.39 MiB on the 50,000 notes. With the regular parent index named for
sibling lookups, 20 edits on the 1,000-block fixture took 1.50 ms against
1.45 ms before, 50 recolours took 1.44 against 1.40 ms and 50 inserts took
1.23 against 1.37 ms (25 batches, `apply_ops` only).

A folder share now restricts the metadata read to its allowed page ids.
With the preview index in both versions, listing 50 of 20,000 pages took
5.9 ms against 27.8 ms before, 5,000 took 37.4 against 52.7 ms, and all
20,000 took 152.0 against 150.8 ms (five runs).

### Returning Home

Three pairs of fresh Chromium sessions, each with a real server and
10,000 generated papers carrying file metadata, citation fields and one
preview note apiece. Open a note and go Home six times at 20 Mbit/s with
40 ms latency. A second client adds a page before return five. Only
[HTTP revalidation](../dev/api.md) differs between builds.

| Listing request | Responses per build | Before | After | Wire bytes before | After |
|---|---:|---:|---:|---:|---:|
| Unchanged | 15 | 800 ms | 91 ms | 1,605,811 | 428 |
| Page added | 3 | 755 ms | 757 ms | 1,605,875 | 1,606,018 |

These are request durations from Resource Timing and encoded bytes
from Chromium's network events. All changed listings returned 200 and
showed the new page. The next return kept it with a 304. The browser
still decodes the 8.5 MB listing and the server still reads and encodes
it before comparing. No cache of server state or list of actions that
invalidate it is needed. The first unthrottled fetch took 184 versus
188 ms (three per build).

### Library search as you type

Use a generated listing of 10,000 papers, one in nine a sub-page, with
folder paths, labels, accented and Chinese titles. In production Chromium
alternate builds across three fresh contexts each. Dispatch input for
`cav`, `quantum`, `cavity`, `measurement`, `cavtiy` and `molecular`.
Discard the first cycle and time five more per context. Each input
synchronously changed the results. The first two rows agreed between
builds and stayed the same at the next animation frame.

| Input through the DOM update, 90 changes per build | Median before | Median after | p95 before | p95 after |
|---|---:|---:|---:|---:|
| Quick open | 32.5 ms | 8.9 ms | 37.3 ms | 11.4 ms |
| Home filter | 35.7 ms | 16.0 ms | 39.7 ms | 18.1 ms |

These times end before paint. Time to the next animation frame fell from
37.7 to 16.7 ms in quick open and 39.3 to 19.6 ms on Home. The work
folder's separate network search after typing settles is outside the test.

The [matcher](../dev/home_library.md) scans plausible typo candidates
as it goes. A first-letter edit costs double, so the great majority of
words can be skipped. Quick open also avoids preparing the same chips
twice. A separate comparison of 702,000 scores covered diacritics,
multiple terms, case and word boundaries, swaps, punctuation and
non-Latin text. Scores matched. The repeatable
[timing test](../../frontend/tests/perf/search.perf.mjs) uses a smaller
vocabulary and measures ranking alone.

### Browsing and finding work files

Time requests through TestClient, alternating versions nine times on
the [search fixture](../../backend/tests/test_search_scale.py). The
fixture starts with ten directories of 2,000 files. For a larger
directory, put all 20,000 files in one and use each file's random id as
its name so the rows are out of order. Each response matched byte for
byte. Directory reads (`GET /api/folders/{id}/pages`) return 200 rows.

| Directory and sort | Before | After |
|---|---:|---:|
| 2,000 files by name, first page | 5.75 ms | 2.44 ms |
| 2,000 files by name, last page | 7.48 ms | 2.61 ms |
| 20,000 files by name, first page | 13.57 ms | 3.15 ms |
| 20,000 files by name, last page | 37.61 ms | 3.66 ms |
| 20,000 files by size, last page | 41.19 ms | 39.41 ms |

The [directory name index](../dev/work_folders.md#columns-and-indexes)
lets SQLite read the files in either direction. Other sorts keep the
smaller directory index. Returning `OrjsonResponse` also moves JSON
encoding into the worker. Building the new index took 16 ms and it used
1.23 MiB. In 15 alternating in-memory batches of 500 writes, file inserts
took 4.97 versus 4.46 ms, moves 5.95 versus 4.89 ms, file title changes
2.91 versus 2.03 ms and note updates 6.39 versus 6.33 ms.

Quick open's file search (`GET /api/files`) on the original ten directories
returns 20 results and the full count. Compute each directory's score
once, retain only the best rows with `heapq.nsmallest`, then locate the
highlight spans on those rows.

| Query | Hits | Before | After |
|---|---:|---:|---:|
| `file` | 20,000 | 62.79 ms | 18.60 ms |
| `file tex` | 20,000 | 69.97 ms | 21.74 ms |
| `dir 1/file` | 2,000 | 32.22 ms | 15.53 ms |
| `file-0001` | 10 | 2.46 ms | 2.41 ms |
| `图` | 0 | 22.03 ms | 13.85 ms |
| `nothinghere` | 0 | 1.92 ms | 1.95 ms |

In separate `tracemalloc` runs, peak Python allocations for `file` fell
from 14.4 MiB to 0.41 MiB. The full result count, ranking and spans
also matched for 1,257 generated queries against 300 files, including
accented names, mixed scripts, separators and multi-segment paths.

### Document search in work folders

Nine alternating runs of `POST /api/document-search` through TestClient
using the [scale fixture](../../backend/tests/test_search_scale.py).
The workspace has 500 library PDFs and 20,000 text files in ten
directories. In the first comparison 2,000 files are indexed and the
rest are missing linked files. In the second, all 20,000 files are
indexed. The background indexing job was stubbed. Response bodies and
the sequence of file reachability checks matched.

| Selection | 18,000 pending before | After | Fully indexed folder before | After |
|---|---:|---:|---:|---:|
| Empty list | 38.2 ms | 1.4 ms | 37.7 ms | 1.3 ms |
| 50 file ids | 41.1 ms | 6.0 ms | 44.3 ms | 9.2 ms |
| 2,000-file directory | 56.9 ms | 26.8 ms | 56.2 ms | 26.6 ms |
| Only PDFs | 40.5 ms | 12.7 ms | 44.8 ms | 17.3 ms |
| All 20,000 in the folder | 107.3 ms | 100.3 ms | 94.0 ms | 96.0 ms |
| Whole workspace | 89.7 ms | 75.3 ms | 76.8 ms | 71.0 ms |

SQLite selects the scope and format before extracting document fields.
One query returns the first 200 linked names in missing-hash order.
Resolving and passing a very broad selection still costs time. The
fully indexed folder shows the tradeoff most clearly.

### Cold opens of scanned PDFs

Three cold Chromium opens per build and file with the manifest ready,
20 Mbit/s download and 40 ms latency. Count PDF response bytes received
by the viewer's first paint. The scans are generated JPEGs. Packing the
page dictionaries into object streams changes which ranges pdf.js needs.

| File | First paint before | After | MiB before | After |
|---|---:|---:|---:|---:|
| 9.96 MiB scan, 40 pages | 6,233 ms | 3,287 ms | 9.96 | 2.71 |
| Same scan, packed dictionaries | 723 ms | 622 ms | 0.71 | 0.33 |
| 7.19 MiB scan, 12 pages | 2,371 ms | 1,471 ms | 3.44 | 1.31 |
| 18.49 MiB scan, 24 pages | 4,297 ms | 2,377 ms | 6.74 | 2.24 |
| 9.81 MiB scan, 120 pages | 6,205 ms | 6,205 ms | 9.81 | 9.81 |
| 8.03 MiB padded text, 100 pages | 489 ms | 480 ms | 0.28 | 0.28 |

The [viewer](../dev/pdf_loading.md) uses 64 KiB chunks for multi-page
files averaging at least 192 KiB per page. Applying that size to every
file took the 120-page scan from 40 to 121 requests and from 6.22 to
8.77 seconds in an exploratory run. It keeps 256 KiB chunks.

**First paint and later navigation can pull in different directions.**
In two more runs per build, jump about 78% through the document 3.2 s
after paint and check the size and checksum of the final IndexedDB entry.
For the unpacked 40-page scan the jump took 487 ms against 191 ms before.
Total PDF traffic grew from 9.96 to 13.54 MiB because a partial read
leaves a separate download for the disk cache. On the 24-page scan the
jump went from 929 to 1,170 ms and traffic fell from 27.72 to 24.29 MiB.

Asking the worker for every missing byte saved the extra download but
blocked the jump on a 20 MiB text PDF for 8.19 s against 0.81 s. The
viewer keeps its separate download and skips it entirely above the
512 MiB cache limit. Whole downloads share a buffer between caches.

### Exporting scans

The input was a 123.78 MiB PDF with 144 grayscale JPEGs. Call
`annotated_page_pdf` with a local file, a stubbed storage lookup and
an empty SQLite database. Include the write to a temporary file on
tmpfs. Each case ran in five fresh processes per build. Peak RSS
includes imports, and timings exclude sending the response.

| Requested layers | Time before | After | Peak RSS before | After |
|---|---:|---:|---:|---:|
| No marks or cards to add | 104 ms | 33 ms | 327 MiB | 76 MiB |
| One mark per page | 106 ms | 86 ms | 328 MiB | 204 MiB |
| Marks and margin notes | 126 ms | 108 ms | 329 MiB | 205 MiB |
| Marks and on-page notes | 391 ms | 388 ms | 493 MiB | 369 MiB |

All three marked outputs had identical SHA-256 digests across builds.
An unmarked export now preserves the input bytes. HTTP downloads and
folder exports [write to a file](../dev/pdf_typesetting.md) and release
the writer's objects on the last write. Callers that request bytes still
pay for the output buffer. Seven consecutive exports of the same scan
in one process peaked at 706 versus 207 MiB for marks and 749 versus
370 MiB for on-page notes. The peaks of a batch depend on when garbage
collection runs.

### Workspace connections and backup review

Seven pairs of fresh Python processes held 128 newly opened `pages.db`
connections, the size of the idle pool. Increases in resident memory
after garbage collection fell from 49.7 to 35.4 MiB, and opening them
took 50.4 ms against 56.4 ms before. All passed SQLite's `quick_check`.
Running the schema as a script after migrations commit leaves one-time
setup statements out of the prepared statement cache.

With 200 extra seeded workspaces on tmpfs and the same OCR models, the
startup maintenance walk took 134 ms against 144 ms. Importing the whole
app took 716 ms against 723 ms. The server closes each connection during
this walk. RSS after the background engine check settled at about 152 MiB
in both builds, or 115 MiB with OCR disabled. A test with models available
to only one build made OCR's memory look like a database cost.

Backup review now reads the blocks of live pages by joining on
`page_id`. Five warm reads of 20,000 pages with 50,000 notes, including
JSON decoding, took 90 versus 92 ms with 95% of pages live, 7.4 versus
17.8 ms with 10% live and 0.01 versus 10.4 ms with just one live page.
With 1,000 pages and 95% live the same 50,000 notes took 69 versus 67 ms.
The review dictionaries matched.

### Search alternatives left out

- Scanning the newest 512 blocks first and choosing the next scan by
  live page count cut a whole-word miss (`atom` against `atoms`) from
  56.6 to 8.7 ms with 90% of pages trashed. With 95% live it took
  64.3 versus 60.4 ms and an absent substring took 19.3 versus 16.5 ms.
  The extra decision also cost about 1 ms with only one live page.
- Filtering FTS5 matches directly by document hash saved building a set
  of row ids. A rare term over 2,000 documents of 20 units each fell
  from 7.8 to 0.8 ms, but a term in every unit with five documents
  selected rose from 18.2 to 28.3 ms. The existing row-id query stays.
- Passing candidate text to Python for the whole-word check saved time
  on 50,000 short notes when `atom` only occurred in `atoms` (61.8 to
  52.1 ms). When all the matches were in the trash, the same change
  took 141 ms against 97 ms. Keep the check inside the SQLite query.

## Long documents and large folders

These follow-ups compare with the previous round (`1a864f70`). Timings
are medians on generated data. Compare each pair within its own run,
as browser and machine load varied between experiments.

The largest gains came from skipping work that scales with the entire
book or library. The [viewer](#finding-text-in-an-open-pdf) keeps two
coordinates per normalized character. [Home](#processing-a-refreshed-listing)
can reuse 10,000 display rows. [Document search](#searching-one-folder)
and [note search](#searching-notes-in-a-folder) can filter a folder
without passing every page id back and forth. The
[indexer](#searches-while-indexing) avoids repeating the tail of a job.

### Finding text in an open PDF

Nine alternating Chromium runs per production build on a 250-page PDF
with 1,018,557 characters. Search for a term on the last page, then for
one on the last two pages. Time from filling the input until the hit
count appears, including the 250 ms delay before search starts.

| Measurement | Before | After |
|---|---:|---:|
| First query | 771 ms | 593 ms |
| Second query | 267 ms | 269 ms |
| Extra backing storage after the first query | 11.83 MiB | 3.94 MiB |

The storage figure is the change in Chromium's backing storage after
garbage collection. [PDF search](../dev/pdf_loading.md) now stores the
run and offset directly for each normalized UTF-16 position. Short pages
can use two bytes per coordinate. The temporary input needs one start
offset per run. Printable ASCII skips Unicode normalization after the
punctuation and line-break rules. The last-page highlight matched in
every run.

A comparison of 10,000 mixed-script inputs matched across 4,888,161 PDF
positions. Another 7,000 pairs of text and query gave the same snippet
ranges. Mapping offsets in UTF-16 also fixes the highlight after a glyph
like U+FA6C, which expands into a surrogate pair when normalized. Its
[regression test](../../frontend/tests/textnorm.test.mjs) failed before
the change. Review found the reverse case as well. Folding a character
such as 𝟠 to 8 now keeps the whole source character in the highlight.
The viewer and snippets use the same offsets.

I also tried normalizing the whole page once and skipping per-character
normalization if the text was unchanged. In 200-page Chromium trials the
first query went from 637 to 610 ms in Greek, 470 to 454 ms in English
and 480 to 477 ms with three scripts. Chinese with full-width punctuation
needed both passes on every page and went from 543 to 553 ms. Five
alternating trials per variant in Greek and Chinese, seven in English
and the mixed case. The highlight stayed the same. The small and uneven
savings did not justify another pass over every page.

### Invisible controls on a long page

Repeat the [note opening experiment](#opening-long-note-pages) with
five alternating runs per production build. Only the icons skip layout
while the controls are hidden. The HTML of the notes and the height of
the list matched, including after 50 short scrolls and 30 larger jumps.

| Notes | Before | After |
|---|---:|---:|
| 1,000 plain | 266 ms | 236 ms |
| 1,000 half plain, half formatted | 441 ms | 399 ms |
| 4,000 plain | 979 ms | 917 ms |

Deferring entire rows with a guessed height moved the last note by
nearly 12,000 px. With `content-visibility: auto` on the controls, layout
was cheaper but short scrolls took 34 ms per frame against 19 ms on the
4,000-note page. Hiding button contents also cost the add button its
keyboard focus in WebKit. Hiding the SVG alone kept the button accessible.
Chromium, WebKit and Firefox checks covered focus, hover, a narrow pane,
comment counts, touch styles and the guide.

### Long first paragraphs in the library

Thirteen interleaved runs of the root listing handler through JSON encoding,
using an in-memory SQLite database. The response bytes matched.

| Contents | Before | After |
|---|---:|---:|
| 50,000 short notes on 20,000 pages | 127 ms | 125 ms |
| 1,000 pages with 10 KiB of prose each | 32.5 ms | 9.3 ms |
| 12 pages with a million characters of prose each | 36.9 ms | 1.1 ms |
| Same length with mixed scripts | 63.8 ms | 3.8 ms |

Only the first 240 words can contribute to a 240-character preview.
Splitting stops there and the join leaves out the tail. Peak Python
allocations for the last case fell from 14.86 to 3.95 MiB. SQLite still
returns the full block, and a single long word or whitespace alone took
the same time as before.

### Processing a refreshed listing

Repeat [the Home experiment](#returning-home) with the same 10,000
papers. This time measure the client from the call to `Response.json()`
until the next animation frame after the row comparison. This includes
reading and decoding the body. It excludes the wait for response headers
and stops before paint. Alternate three production builds in Chromium,
discarding the first return to Home in each. The intermediate build
still builds and compares each display row. The final version reuses
the list when the pages, folders and labels are unchanged. All 10,000
paper rows matched and each remote addition appeared in every build.

| Median time | Before | Faster row construction | With reuse |
|---|---:|---:|---:|
| Compare the incoming summaries | 12.9 ms | 8.8 ms | 8.9 ms |
| From reading to the next frame, nine unchanged returns | 77.1 ms | 51.3 ms | 38.4 ms |
| Same, four returns with a remote addition | 90.5 ms | 58.6 ms | 61.6 ms |

The [listing](../dev/home_library.md) compares values directly with
Gamma's existing JSON equality helper. A row resolves its own labels
and its top page's folders in one call. Document validation already
supplies defaults, and only long file names need counting by Unicode
code point for the 500-character limit. A separate comparison matched
on 30,000 generated document records, including invalid ones.

Each read still refreshes directories and tab summaries. Comparing
ordered label records catches changes in flag order. The tree collects
its flag labels once, which saves scanning every label for each flagged
page. Repeat with 2,000 labels, eight flags, two flags and one plain
label on every paper. Comparing the intermediate build against the
final one, time to the frame fell from 107.0 to 41.4 ms on seven
unchanged returns and from 110.7 to 72.6 ms on four with new pages.
All 10,000 rows and the flag order on each matched.

A separate comparison with `1a864f70` matched 139,440 displayed row
records across 1,400 generated reads. These covered folder renames,
changes to labels and documents, flag order, moving sub-pages, missing
parents, changes in page order and repeated unchanged reads.

When folders and labels outnumber the pages, comparing the trees can
cost more than rebuilding the rows. With 20,000 folders under one root
and 500 papers it took 6.0 ms to compare them and 0.9 ms to build and
compare the rows. Skipping the tree comparison in this case cut time
to the frame from 46.4 to 40.7 ms over eleven unchanged returns.

### Searching one folder

Repeat the [document search experiment](#document-search-in-work-folders)
with one folder chip. Without sub-pages SQLite checks the folder tree
while reading the metadata. This saves sorting the matching ids, passing
them through Python and feeding them back to SQLite. Combined chips and
inherited filing still use the existing scope rules.

| Selection | 18,000 pending before | After | Fully indexed folder before | After |
|---|---:|---:|---:|---:|
| All 20,000 files | 102.1 ms | 81.6 ms | 103.9 ms | 80.6 ms |
| 2,000-file directory | 26.3 ms | 21.2 ms | 27.4 ms | 22.7 ms |
| 50 ids within the folder | 22.5 ms | 5.9 ms | 25.1 ms | 9.3 ms |
| 50 ids without a folder chip | 5.8 ms | 5.7 ms | 9.3 ms | 9.2 ms |

In 1,360 generated comparisons, the page metadata and order matched
for folders, labels, alternatives, format filters, selected ids and
sub-pages. The work directory index alone missed a mirrored sub-page
under a file. That case stays on the inherited filing path.

### Searching notes in a folder

Note search uses the same folder query as document search, selecting
only page ids. It reads the filing and the matches in one snapshot.
Every page selected by a folder or label is already live in that
snapshot, saving one page lookup for every matching note.

Compare the POST handler with `1a864f70` on warm in-memory SQLite
after `ANALYZE`. Use 20,000 pages (5% trashed), 50,000 notes
with shuffled edit times and a limit of ten. Eleven interleaved runs per
case include response construction and exclude HTTP and authentication.
The common word appears in every note.

| Selection | Common word before | After | Absent word before | After |
|---|---:|---:|---:|---:|
| Folder with 19,000 live pages | 69.0 ms | 43.9 ms | 27.2 ms | 15.9 ms |
| Folder with 1,900 live pages | 10.8 ms | 8.1 ms | 5.9 ms | 4.9 ms |
| Folder with five pages | 3.5 ms | 3.5 ms | 3.5 ms | 3.4 ms |
| 50 ids in the largest folder | 9.7 ms | 1.3 ms | 9.5 ms | 1.2 ms |
| Label on 17,000 live pages | 59.6 ms | 47.0 ms | 21.5 ms | 21.5 ms |
| Largest folder with a sub-page | 73.1 ms | 58.8 ms | 30.2 ms | 30.2 ms |

Labels and inherited filing reuse the ids already resolved in Python.
All 5,061 generated GET and POST responses matched, including cursors,
secondary filings, sub-pages, shares and empty filters. A
[concurrent edit](../../backend/tests/test_shares.py) between the share
read and the scan now appears on the next search. Reading a snapshot
added 1–3 µs to lookups by id, recent suggestions and common word
searches without chips.

In a separate trial, checking the folder of each match in recency
order took just 0.3 ms for the common word in the largest folder.
In the five-page folder it took 40.0 ms instead of 3.5 ms for that
word and 16.3 ms instead of 3.2 ms for a miss. Keep the single query
for both sizes.

### Searches while indexing

The [indexing benchmark](../../backend/tests/test_search_scale.py)
exposed a race. A search read the last 1,000 pending files just as
the worker finished its 18,000 files. The search then started a second
job for those 1,000. That run replaced the first job's record. The
missing record made the test fail.

Across four traced repetitions of the first fix only one job started
per run, including one search that read 350 files as pending while the
job finished. Review found two more cases. The job may cover a different
folder, or a second search may start and finish a job during the read.
Search now rechecks the index before starting work when the workspace
is idle. It skips this second read when nothing is missing and never
probes linked files twice. The [regression tests](../../backend/tests/test_search.py)
control when each job finishes.

The previous job key was also shared by every workspace. A second
workspace could lose its request while the first indexed. Each workspace
now has its own key in the existing [job queue](../dev/tasks.md), with
one worker on the server as before. A final backup stops queued writers
and searches during the copy cannot start another one. A queued job
also checks that the workspace still exists before opening its files.

### Late pages in a directory

The [directory read](../dev/work_folders.md) sorts row ids first and
extracts summaries only for the requested page. The final sort of those
rows costs a little on indexed name reads. Nine runs per query with
20,000 files in one directory and 200 rows per response gave these times.

| Page | Before | After |
|---|---:|---:|
| First by name | 3.79 ms | 3.82 ms |
| Last by name | 3.88 ms | 4.10 ms |
| First by size | 17.0 ms | 16.5 ms |
| Last by size | 40.5 ms | 23.9 ms |
| Last by modification time | 43.1 ms | 23.1 ms |

All 192 response comparisons on a 2,000-file directory matched across
four sort keys, both directions, four page sizes and six offsets.

### Many directories

Only the directory's own ancestors can carry the mark identifying its
work folder. With 3,500 additional directories, reading that path took
the first page by name of a 2,000-file directory from 10.5 to 4.8 ms.
The owner matched the full tree for all 3,511 folders.

Quick open can wait for a filename match to read the tree unless a
folder filter or a share needs it up front. The tree now uses the same
property parser as the rest of the library. Nine interleaved TestClient
runs of `GET /api/files` over 20,000 files gave identical responses.

| Query | 3,511 folders before | After | 20,011 folders before | After |
|---|---:|---:|---:|---:|
| `nothing-here`, no matches | 6.5 ms | 2.0 ms | 26.7 ms | 2.0 ms |
| `图`, no matches | 18.3 ms | 14.0 ms | 38.6 ms | 13.8 ms |
| `file-0001`, 10 matches | 6.7 ms | 5.3 ms | 26.7 ms | 19.7 ms |
| `file`, all match | 22.8 ms | 21.8 ms | 43.7 ms | 37.2 ms |

### Scan request sizes and navigation

Keep the [64 KiB setting](#cold-opens-of-scanned-pdfs) for large page
images. Smaller reads helped when pdf.js fetched a page dictionary
beside each image. With many image strips per page or dictionaries
packed into object streams, extra round trips could erase that gain.

Two alternating cold opens per setting in Chromium. Each generated PDF
had JPEG images and a text layer. Jump about 78% through the book 3.2 s
after first paint, during the background download. Time to the target
page's text layer and check the size and checksum of the final cache
entry. Each row compares a smaller request with 64 KiB on the same file.

| Pages and layout | Smaller request | First paint, 64 KiB | Smaller | Jump, 64 KiB | Smaller |
|---|---:|---:|---:|---:|---:|
| **20 Mbit/s, 40 ms latency** | | | | | |
| 90, one image per page | 16 KiB | 6,744 ms | 5,051 ms | 495 ms | 511 ms |
| 14, 18 strips, packed | 16 KiB | 806 ms | 2,018 ms | 1,082 ms | 3,305 ms |
| 41, four strips, packed | 32 KiB | 692 ms | 843 ms | 724 ms | 979 ms |
| **10 Mbit/s, 90 ms latency** | | | | | |
| 90, one image per page | 48 KiB | 14,065 ms | 13,279 ms | 736 ms | 853 ms |
| 41, four strips | 48 KiB | 7,055 ms | 6,595 ms | 867 ms | 1,036 ms |
| 14, 18 strips | 48 KiB | 3,492 ms | 3,279 ms | 1,712 ms | 2,049 ms |
| 14, 18 strips, packed | 48 KiB | 1,665 ms | 1,739 ms | 2,044 ms | 2,308 ms |

On the 90-page file, 16 KiB cut the bytes to first paint from 5.76 to
1.64 MiB. On the packed 14-page file it raised the number of range
requests from 16 to about 193. At 90 ms latency, jumping with 48 KiB
took longer in all eight layouts tested. The mix of layouts in real
libraries is still unknown.

## Left open

By time still spent in the examples above, these are the next things
to measure. The frequency of each workload in real libraries is unknown.

1. **Cold opens of scanned books.** The slowest [high-latency
   trial](#scan-request-sizes-and-navigation) still took 14 seconds.
   Check real files across several layouts and measure navigation during
   the cache fill too. A smaller request can triple the time to jump.
2. **Very long note pages.** The [4,000-note page](#invisible-controls-on-a-long-page)
   still takes about 0.9 s and builds around 100,000 DOM nodes. Removing
   unnecessary elements is the simplest direction. Deferring off-screen
   rows needs reliable scroll positions, selection, keyboard navigation
   and dragging.
3. **Large libraries after a change.** The [10,000-paper listing](#returning-home)
   still transfers 1.6 MB on a change. Check how often a small remote
   edit triggers this. A partial refresh would need to cover changes to
   filing, previews and comments as well as the pages themselves.
4. **Broad searches.** Several chips and inherited filing still resolve
   ids in Python. Check how often those searches and whole-library
   misses with a large trash occur. Maintaining an additional search
   index costs work on every edit.
5. **Late directory pages.** Sorting by size or date still takes about
   23 ms for 20,000 files. Extra indexes would add storage and slow
   file writes. The [name sort](#late-pages-in-a-directory) already has
   an index.
