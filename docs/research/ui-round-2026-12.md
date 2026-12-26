# A round over the whole UI (December 2026)

What made Gamma look dated next to current apps, what made it feel slow,
and what a round over every surface changed, on dev at c5a25298 in
December 2026. The rules as they now stand are in
[ui-design.md](../dev/ui-design.md) and the page of each surface; this note
keeps the reasons, what the owner turned down, the measurements and what was
left.

## The ten rules it was judged by

The owner gave one reference, a list of ten rules for interfaces that look
machine-made ("How to unslop your UI, part 1", gkurttech on X). Read against
Gamma:

| Rule | Where Gamma broke it |
|---|---|
| 1. No coloured bar down the left of a box | callouts, area snapshots, comment and inbox quotes (kept, see below), embeds |
| 2. No text that repeats the label | hints under self-explaining settings, "Link" over "Share link" |
| 3. No dialog over a dialog | the editors that open over Settings (left, see below) |
| 4. Plain words that name the thing | "Ask AI anything", "1 result — show it" |
| 5. Look again and delete more | icon tiles in pane heads, outlines round controls that stand in a row |
| 6. Badges only for the exception | a folder's own chip on every page in it |
| 7. Nothing moves by itself | strips arriving over a drawn list, a toolbar that wrapped as Select was pressed |
| 8. The whole row is the target, with an inset rounded hover | menus in three recipes, inbox items, the folded window bar (kept as it was) |
| 9. Do what known apps do | tabs, a reading column, arrow keys in lists and tabs |
| 10. One loading sign | "Searching…" lines beside spinners beside disabled buttons |

## What the owner kept and turned down

The round made 131 numbered changes, each shown with an approve and a reject
button. 31 were rejected. Read together they say what the ten rules do not:

- **What a tool has must stay in sight.** Export and Delete in a menu, drag
  dots that wait for the pointer, a comment button that waits for the pointer:
  all turned down. A header may fold its buttons only where it has no room.
- **What can be pressed looks pressed out.** Buttons without their shadow and
  the account as a plain row of the Settings list were turned down; both have
  the edge and the faint lift again
  ([ui-design.md](../dev/ui-design.md#what-can-be-pressed)).
- **Colour that carries meaning stays.** Folder and label chips with their
  boxes, the callout's and the area picture's coloured bar, the blue of the
  selected suggestion. Grey is for state and for choices, not for these.
- **Secondary text stays light.** One step darker made whole screens feel
  different, though it raised the contrast.
- **A list of what can be typed beats a cleverer line.** The search's filter
  dropdown stayed; suggestions in a line under the field went.

The largest lesson is about the shared token file: a step in it reaches every
screen and all seven themes at once, so a change of colours is a question of
its own, to be asked before it is built.

A second rule came with the answer: a change that only makes the app slightly
faster is not wanted if it makes the logic harder or may introduce bugs. Each
speed change was then measured again by itself:

| Change | Worth | |
|---|---|---|
| The status pill placed by classes, not by `:has()` rules on the page | a click into a note at 800 notes, once a pill had shown: 132 to 50 ms; a run of the wheel in a 60-page paper: 1.7 to 0.7 s of work | kept |
| One date formatter kept per format | 20 µs to 1 µs a date, at every redraw of every row | kept |
| The page a load opens asked for right after the session, the library not drawn before it | a note opened again: 659 to 457 ms at 100 ms to the server | kept |
| Note rows memoized, actions through one stable object | 1 to 6 ms an edit at 30 to 150 notes | out: a row told too little shows old text |
| A PDF's text layer scaled by a transform of its own | 4 ms a zoom step | out: a second way beside the variable |
| The sash drawn without the library's own rules | 10 to 25 ms on entering it, the drag no faster | out |
| `content-visibility` on library rows | nothing at 30 rows | out: guessed heights were off |
| Quick open's rows memoized | 1 ms a key | out |
| The packages in two chunks of their own | 2 to 25 ms after a release | out: build machinery |
| The library, the settings and the page asked for before the session is known | a round trip | out: needs the account guessed, checked and asked again |

The last one has a trap worth keeping: asked for beside the settings, a page's
tree may arrive before the reading positions do, and the page then opens at
its top. It did in 14 of 60 loads of a short note.

## What it cost to use, and why

Measured in headless Chromium on production builds. Three causes were behind
most of what was worth fixing:

- **`:has()` anchored high in the page.** Rules such as `.main:has(…)` for
  the status pill and the bottom bar made Chromium check every note row on
  every DOM change, and once a pill had shown they stayed armed. A class set
  by the component that knows replaces each, and the `has-container`
  convention refuses new ones.
- **A date formatter per date.** `new Intl.DateTimeFormat` costs 20 µs; one
  kept per format costs 1.
- **Drawing the library first.** A load that opens a page drew the whole
  library before it knew the page.

A slow rule breaks no test. **Compare the finished build with the one before,
action by action**: one selector written during the round
(`.searchRow + :not(:empty)`, no name on its last part) made every note added
or moved restyle its whole list, and the library, its filter cleared, drew
all 800 rows it had drawn before at once. Only that comparison found them.

The finished build against the one before the round, run in turn on the same
machine and data (medians, ms). *Loads* are to the content being drawn on a
100 ms, 20 Mbps connection; an *action* is the main thread's whole work for it.

| | before | after |
|---|---|---|
| Open the library again (first time) | 343 (1011) | 343 (1025) |
| Open a note again (first time) | 659 (1462) | 457 (1308) |
| Open a paper again (first time) | 715 (1797) | 512 (1866) |
| 800 notes: click into another note | 49 | 51 |
| the same once a status pill has shown | 132 | 50 |
| 800 notes: Enter / Tab / Backspace on an empty one | 102 / 69 / 146 | 85 / 65 / 76 |
| Library of 800 rows: a row's menu | 122 | 41 |
| Library of 800 rows: Ctrl+P / Settings | 192 / 119 | 100 / 82 |
| Library of 800 rows: ten steps of the chat splitter | 250 | 274 |
| Paper of 60 pages: a run of the wheel, all work / style work | 1698 / 1015 | 681 / 14 |
| Paper: twelve zoom steps | 552 | 468 |
| Paper beside chat: type 42 letters | 402 | 278 |
| Layout shift score as a paper opens | 0.3 to 0.5 | 0.1 |
| Startup CSS, Brotli | 81 KB | 75 KB |

## A control over text

To give text the whole width, the row's × and comment button had been laid
over the end of a note's first line. A click there, the ordinary way to put
the caret after the last word, deleted the note. **A control that appears on
hover needs room of its own**: an overlay looks tidy in a picture and takes
presses meant for what is under it.

## Tried, and left out

- **Hover moving the selection in the "/" menu**, as the palettes do: the
  pointer usually rests where the menu opens, so it would take the choice from
  the keyboard. The keyboard's row is the accent's and the pointer's grey.
- **Reserving the room of "n selected"** in the library's bar at all times: the
  bar then took two lines at rest at common widths. The title gives way
  instead, and a path of three or more folders has a line of its own.
- **No line over a highlight that has no note**: it looks tidier, but the
  editor needs that line, so each click on one moved everything under it.

## Still open

- The editors that open as a dialog over Settings (some forty, most behind an
  Add or Edit button; `ZoteroLinkDialog` and `BackupBucket` open a third
  level). Each wants its form inside the pane.
- A long nested list item loses its hanging indent while its note is edited;
  bullets always did, tasks now too.
- A lost highlight's row is indented by its hidden Move button, and a presence
  avatar in the Notes dock narrows the title.
- Body text in the solarized theme is paler than its secondary text, and some
  secondary text is under its minimum contrast in the light themes.
- Letters typed within about 200 ms of Ctrl+P are lost while the palette's
  chunk loads.
- Deleting a page from the list by keyboard asks first, and the focus does not
  come back to the list after the question. With an item selected, Enter on
  that question's Cancel also opens the item; it did before the round too.
- A menu opened from a button by keyboard keeps the focus on the button, so
  its rows are many Tabs away. All shared menus do this.
- A closed tab comes back when the page is reloaded at once, since the open
  tabs are saved after a delay.
- Drawn scroll bars were seen in Chromium on Linux only.
