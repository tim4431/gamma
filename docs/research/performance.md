# Speed and memory after the PDF-loading work: a survey, and what was built

See the [December follow-up](#december-2026) for measurements and changes since this survey.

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
to 118 MiB peak RSS. The finished PDF still passes through memory.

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

## Left open

- Measure large scanned PDFs on ordinary connections before adjusting
  the cutoff again. Partial range reads still duplicate some traffic.
  For very large exports, measure the remaining cost of holding the
  finished PDF in memory with real page images.
- Check how often users hit whole-library misses with a large trash.
  The current scan favours early matches. A persistent search index
  would add maintenance on every edit.
- Profile the startup walk across many workspaces separately from
  upload cleanup. Opening a live workspace also checks its schema.
- App still renders on each edit. The next candidate for unusually
  long pages is smaller [state owners](../dev/frontend-refactor.md).
