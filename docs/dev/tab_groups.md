# Tab groups

Pages side by side. The open tabs are arranged into groups, each group a
frame with its own tab strip over its page, as VS Code's editor groups
and SiYuan's panes are ([the survey](../research/tab-groups.md)). The
interface calls them panes; Chrome's tab groups, a named run of tabs
inside a strip, are [strip groups](strip_groups.md). A page can split
horizontally or vertically, with a strip and page buttons in each pane
([the original design](../research/split-panes.md)).
A reader keeps a PDF in one pane and a notes page of their own in the
other, and edits the notes while the paper stays in view (issue #153).
With one group nothing of this shows: the strip stays in the topbar and
the page fills the work area as it always did.

## What the user sees

- **Comparing papers.** Choose *Read side by side* on two selected
  library pages. For a single reference, use *Open in other pane* from
  the page menu, a search result or an internal link preview. The current
  page or library stays live. A reference already in another group opens
  there. Otherwise it goes to the next pane in reading order, wrapping
  around, or a new pane on the right. Each PDF offers zoom, selection,
  copying, translation and its own *Find in file* by the page counter.
- **Splitting.** Choose *Split right* or *Split down* on a tab or its
  strip, or in the command palette. This reopens the PDF of the tab
  being split and any paper revealed behind it, even if its PDF was
  previously closed. For the only tab in a group, the menu keeps the tab
  in place and opens the library beside it. A drag from a single pane
  puts the tab at the highlighted edge and the library on the other side
  if there are no tabs left. Drag a tab into the middle of another pane
  or onto its strip to move it. Moving the last tab closes its old pane.
  With two panes, the vacant top strip also accepts a tab for the other
  pane, just like *Move to the other pane* in the menu.
  Once split, *Arrange panes* offers further splits, swap, change direction
  and maximize. A swap exchanges the pane with its next sibling (previous
  at the end), including a nested split. Direction changes apply to the
  immediate parent split. *Restore panes* returns to the same arrangement.
- **Keeping tools with a paper.** *Keep tools on this paper* on the live
  PDF's tab or the Notes, Chat, Highlights or Outline window pins their
  shared editing session. Clicking in another PDF or selecting a PDF tab
  in a reference pane leaves the tools on the pinned page. Click the pin
  in the live pane to release it. Opening another page in the workbench,
  using a reference's page actions or joining the panes also releases it.
- **What splits.** The groups share the page's place, the middle of the
  work area. The [docked windows](ui-design.md#dock-windows) stand around the
  groups as they stand around the page with one group, at their own
  sizes, as VS Code's side bars stand outside its editor grid.
- **Voice.** [GPT-Live](ai.md#gpt-live) can navigate a visible reference
  PDF without taking the editing focus or redirecting a pinned chat.
  Window numbers follow the visible PDF groups in layout order. When
  two windows share the right edge, “right” needs clarification. “Top
  right” or the number on the PDF identifies one window. The same call
  survives splitting, joining and activating another tab.
- **The live group.** One group is live: its active tab is the page App
  has open, editable, with the viewer's tools. Every other group shows a
  view of its active tab drawn as the page itself would draw it: a page
  with a PDF shows the PDF with its highlights, handwriting, text boxes
  and pictures, at the page's own zoom and where it was left; a page in
  its notebook view shows its sheets; any other page, or one whose PDF is
  closed, shows its notes as the editor draws them. A press on a view, or
  on a tab in its strip, makes its group live, and nothing on screen
  moves: the groups, the windows, the paper's place and zoom and the
  notes' rows stay where they were, and only the tools of the page being
  edited come and go. A press on a note opens that note's editor with the
  caret where the press was, on the title the title's. The live pane has
  an accent line along the top of its strip, and the active
  tab of the other reads as quiet as the tabs beside it. The library and a page
  opened from it,
  from a link or from the palette land in the live group; a page already
  open in another group brings that group forward.
- **A pane's buttons.** While split, the topbar's page buttons stand at
  the end of each pane's strip and act on that pane's page: by default
  Search, Share and the View menu. Add, Background tasks and the Inbox
  stay on the top bar unless moved, and the sync pill, Extensions and the
  extensions' buttons always do, as the panes hold the tabs and what acts
  on their pages. In the live pane they
  are the buttons themselves, their panels hung from them. In the other,
  whose page is a view, a press makes that pane live and opens the
  button's panel there once its page is open: one press, as a press on a
  note edits it. Where each button stands while split is the user's: a
  right-click (or a held finger) on it offers *Show on the top bar* and
  *Show in each pane*, and Settings → Toolbars › Top bar has the same
  choice in each button's tile menu, *While side by side*, or a drag on its
  Side by side preview ([settings.md](settings.md#bars-order-and-modes)). A
  right-click on a pane's strip offers *Join panes*.
- **The Notes window.** It shows the notes of the page on screen when that
  page has a PDF (or a notebook). While the page on screen has its notes
  in its own group (a page without a PDF, or the library), it keeps the
  notes of the paper another group shows, the last one on screen, so it
  neither comes nor goes as presses move between a paper and the notes
  beside it, and the paper's highlights stay in view while the notes are
  written. A press on them makes the paper's group live.
- **Closing.** A tab closed in a group shows the group's latest-viewed
  tab still open, else the neighbour. The last tab closed takes its group
  away, and its room goes to the group beside it. An empty group that is
  not live says so and offers *Open a page here* and *Close this pane*.
  *Join panes* puts every tab back in one group, the open page still
  open.
- **Where it is kept.** The tabs themselves are the account's, synced as
  before (`open-tabs`, [settings.md](settings.md)). Their arrangement is
  this browser's, like the dock layout: `gamma-tab-layout:<user>@<ws>` in
  localStorage, read when the account and workspace are known and checked
  against the tabs then open. Another device shows the same tabs in one
  group until it splits them itself.
- **A phone** shows one view at a time: the arrangement is kept but not
  drawn, the strip stays in the topbar, and the split commands are
  absent.

## The model: `workspace/tabLayout.js`

A layout is `{root, active, seq}`. `root` is a group, `{type: "group",
id, tabs: [pageId…], active: pageId | null}`, or a split, `{type:
"split", id, dir: "row" | "col", children: [node…], sizes: [percent…]}`
(a row lays its children left to right). `active` is the live group's
id; `seq` numbers the next node id (`g7`, `s3`). A tab is in exactly one
group. Every function is pure and returns a new layout, or its argument
itself when nothing changed, so a caller compares identities.

- `singleLayout(tabIds, active)`: one group.
- `groupsOf`, `groupById`, `groupOf(layout, tabId)`, `activeGroup`,
  `tabOrder` (every tab, group by group), `isSingle`.
- `activate(layout, groupId, tabId?, focus = true)` selects a tab (null
  for the library). Passing false leaves the live group unchanged.
- `arrangePane(layout, groupId, action)` exchanges neighbours, changes
  direction or toggles the temporary `maximized` flag. Normalization
  drops the flag on reload. The other panes stay mounted and inert.
- `workspace/openBeside.js` computes the source and destination together.
  `besideTabs` registers missing tabs in the same update and handles a
  moved tab's named strip group just as a drag does.
- `reconcile(layout, tabIds, shownTabId)`: the arrangement follows the
  tabs list and the page on screen. Tabs the list lost leave their groups
  (a group emptied this way goes, as a close would take it), each group's
  tabs take the list's order among them, tabs no group holds join the
  live group at its end, and the shown tab becomes its group's active tab
  with that group live; `""` or null leaves the live group on the library.
- `moveTab(layout, tabId, toGroupId, index)`: within a group a reorder at
  the index named before the tab is taken out, as a strip's reorder
  names it; across groups the tab becomes the target's active tab, the
  live role follows the live page, and a group emptied goes.
  `reorderGroup(layout, groupId, ids)` is a strip's reorder as a whole.
  `moveTabs(layout, ids, toGroupId)` moves several to a group's end (a
  strip group moved to the other pane, [strip_groups.md](strip_groups.md)):
  the live page keeps showing, its role following it when it is among
  them, and the target keeps the page it showed.
- `splitGroup(layout, groupId, side, tabId?)`: a new group on the side
  (`left`, `right`, `top`, `bottom`), as one more child of a parent split
  of the same direction (the split group's room halved between them),
  else as a new split of two in the group's place. The tab moves into it
  as a move would; the only tab of the split group itself cannot be split
  off. Without a tab the new group is empty and live.
- `removeTab(layout, tabId, {prefer})`: a close. The group shows `prefer`
  when it still holds it, else the tab after the closed one; a group
  emptied goes while another remains, and a live group that goes hands
  the live role to the group nearest its place. `removeGroup(layout,
  groupId)` takes a group out, its tabs joining the group that takes its
  room.
- `resizeSplit(layout, splitId, sizes)`: the sizes a sash was dragged to,
  ignored within half a percent. `joinAll`: one group in reading order.
- `normalizeLayout(value, tabIds)`: a stored layout against the open
  tabs. An unknown shape, or nothing open across several groups, gives
  one group of every tab; else ids are renumbered, tabs not open dropped
  (a tab met twice kept where it was first), a group whose every tab is
  gone dropped (one saved empty stays), a split left with one child
  unwrapped, sizes made to fit, unplaced tabs added to the live group,
  and a live group that is gone replaced by the first.

`tests/tabLayout.test.mjs` covers each of these.

## The frames: `workspace/TabGroups.jsx`

`TabGroups` draws the tree inside the dock's middle slot (`slot-main`,
App's work area around it unchanged). A split is a `PanelGroup` of the dock's
react-resizable-panels, horizontal for a row, with a `Panel` per child
at the layout's size and a sash between. Keys follow the split and
group ids so swapping or turning panes preserves the mounted viewers.
`onLayout` reports a drag back as `onResize(splitId, sizes)`. A group is
a `GroupFrame`: its strip (`OpenTabs`, the topbar's component, with
`groupId` so a drag knows where it came from) over its body. At the end
of a strip that is not live stands `strip.actions(group)`, App's buttons
standing in for the topbar items placed in the panes; the live strip
keeps a slot there instead, and `liveBar`, the items themselves, is drawn
once on the page's body over it (`useLiveBar`, as `live` is drawn once
over the live body): a change of live pane moves the bar and remounts
nothing in it, so the search keeps its query and a pinned hit, and its
popovers hang from the bar's right end unclipped by the dock's panels and
no wider than the room left of it (`--bar-right`). The slot takes the
bar's width, and a strip too narrow for it hides the bar.
`strip.headPress()` is a strip's right-click, on the bar too. The tab
split's panels do not clip (their own style does): the strip's *All open
tabs* menu may reach over the other pane, and each body clips its page
instead. The live frame draws its line as a pseudo-element along its top
edge, above the host and under a drag's drop layers
(`.tabGroup.framed.live::after`, 2 px of `--accent-fill`).
Another group's body holds `renderPane(group)`. The live group's body
is the slot for `live`, App's page view (`div.main`). For a document it is
empty. An [extension tab](#extension-tabs) keeps its view in the slot.
The host is drawn once beside the tree, laid over that slot and clipped at its
edge as a group's body clips a view (`useLiveHost`: placed after every
render of the groups, on every resize of the slot or the root from a
resize observer, and on every move of a sash between groups from the
split's `onLayout`, through `HostPlacer`, in the commit of the panels'
new sizes: a sash move re-renders the panels alone, and a host placed
from the slot's observer callback would resize the page in it after it
had laid out, which the browser reports as a resize observer loop and the
viewer's fit then takes a frame late). The tree and the
host are the root's first and second children whatever the layout's
shape, so a change of live group, a split, a join or a group closed moves
the host and remounts nothing in it: the viewer keeps its document, zoom
and scroll, the notes their editor. `liveId` names the group the host
stands over (App's `shownGroupId`, below). With one group, or on a phone
(`single`), the one frame is unframed: no strip, the body alone (on a
phone the live group's).

**Drags.** Page tabs and dock tabs share `trackTabDrag` in
`shared/ui/tabDrag.js`. It captures the pointer, waits for it to move
past the drag threshold and scrolls overflowing strips at their ends.
Escape, a cancelled pointer or loss of focus clears the preview. Only a
release commits a move. A short press still opens the tab.

`workspace/pageTabDrag.js` uses the element under the pointer to choose
one destination for the preview and the drop. Strips and frames subscribe
to this preview. Over a pane's tab strip, a single marker shows the
insertion point between visible items or just after the last one. The
page stays clear. Over the page, the preview covers one half for a
split or the whole body for a move. In `tabLayout.js`,
`dropZoneAt` picks the nearest edge relative to its drop band or the
middle. `tabDropZone` then checks the layout. Dragging a pane's last
tab just across the divider into its neighbour merges them because
splitting on that edge would reproduce the existing split. The far edge
still swaps their positions. The drop uses the same split and move
operations as the menus, including removal of an empty source pane.

**Sizes.** The page view sizes itself to the window (`.main` in app.css);
in the host it fills the host (`.tabLiveHost > .main` in
`workspace.css`), which stacks under a drag's drop layers (they have a
z-index of their own). The dock's drop zones measure the work area, as
they always did.

## What a group shows: `workspace/PagePane.jsx`

App includes `PagePane` in its startup bundle so an open reader can
split without fetching another script, even after the server updates.
A secondary pane draws the page with the live page view's own components,
so a press making it live changes nothing on screen. What it shows is the live
page's rule: `documentView` (`documents/documentView.js`) over the page's
document (`pageDocument`), its sheets, its notebook view and its closed
pane, with `dock` forcing the notes; when the view shows a viewer,
`DocumentPane` draws the one it names (`pdf` or `notebook`), else the
notes. Unlike the live page, a closed PDF is not mounted here.

- **Its tree.** Read once per page shown (`/api/blocks/{id}/subtree`),
  laid over with the page's unsent edits through the collab session's
  `overlay`. A page this session left draws at once from what it held
  then (`keepPaneTree`, which `leaveCurrentPage` calls), before the
  answer comes. A restored tab without a saved tree can start its PDF
  from the library listing in parallel with that request. The returned
  tree supplies the marks and the current document. Load errors offer
  *Retry* in the affected pane without changing the active paper.
- **A PDF.** The viewer the live page uses, with its highlights (link
  highlights with their target) and its marks built from the tree the
  way the live page builds them (`groupsBySurface`, `textBoxesBySurface`,
  `picturesBySurface`, `useMarks`), the PDF's dark pages and embedded
  annotations as set. At the page's own zoom (`pageLayouts`), else the
  one on screen; a press hands the zoom the view shows over (`zoom`),
  which the page opens at, and a zoom the reader chooses in the view
  becomes the page's own (`onZoom`). At its place: where it was left this session (`tabScrollRef`,
  `{top, left, scale}`, applied as the boxes are laid out), else the top
  of the page last read (`readPos`), as App's coarse restore lands it.
  Its scroll, across too, is reported as it moves (`onScroll`) and again
  on every press, so the page opens exactly there (App restores `left`
  as well, and keeps it when a page is left). After restore the page
  under the middle of each viewer also feeds the account's reading
  progress, keyed by the page id.
- **Reading tools.** `usePaneReaders` scopes recent trees and find state
  to the account and workspace. Each `PdfPaneFind` uses its viewer's
  search and scroll refs. Only the query and match number survive a
  change of focus, and closing the tab clears them. The parsed documents
  remain in the PDF viewer's cache. Selection handlers verify both ends
  are in their viewer. A reference can translate selected text or a page
  using its own document URL and page id. Edits still go through the
  live workbench.
- **A notebook view** shows the sheets in `NotebookViewer`, read-only, at
  the page's zoom (its own once changed, `onZoom`) and its place on them
  (`tabScrollRef`'s `{place}`), which it reports as it scrolls.
- **Notes.** The notes window's markup (`div.main pdfHidden > .sidebar`
  with the title row, its labels and its buttons at rest, and the list)
  around `BlockTree` in its `preview`: the editable tree's look (the
  handle column, the room of the row's buttons, task boxes, sheets with
  their buttons) with nothing that edits; for an account that may not
  edit, or a page the account set to Reading (`PagePane`'s `canWrite` is
  `shared.canWrite && !useReading(pageId)`, its tree's `reading` known to
  the store, [ai.md](ai.md#reading-a-page)), the read-only tree its live
  notes are too. The view watches the page's suggestions and draws none of
  them. Every handler a row may call is
  a function that does nothing or makes the page live; the tree's view is
  the pane's own (folds toggle there, and go with a press, below). It
  lands where the page was left (`notesPlace`, App's `notesPlaceRef`,
  `{id, offset}`) and reports its place as it scrolls, and a page with
  sheets in its notes the place on them too (`{place}`, which App's
  notes land on after the row). Sheets are drawn among the notes unless
  the page's notebook view shows them, as the live notes do. A file
  dropped on a row goes on to App, which takes none on a view. In the
  dock (`dock`) the same view is the Notes window's body.
- **Its tools.** A read-only `PageToolsContext` with `preview`: nothing
  armed, `actions.onJump` and `onActivate` making the page live. Under
  `preview` a surface draws no one's strokes in progress, registers no
  surface size, never restores strokes from the ink journal and never
  drops a draft for the file its tree names (those are kept by PDF page
  number, which two documents share, or are the live page's to save, and
  a view's tree, read once, can predate this tab's own save:
  `MarkupLayers`, `InkLayer`'s `view`, `inkStore.inkFor`'s `restore`),
  and a sheet's buttons press through to `onActivate`.

**Presses.** A press makes the page live (`onActivate(target)`): the
primary button's or the first finger's, down and up within 8 px, decided
on its `click`, and never a control's own (a button, a link, an input).
A scroll, a drag, a text selection, a right-click and a press on a
scrollbar do not (`onScrollbar`: past the client box of the element
pressed, on a side it overflows; Windows and Linux draw scrollbars that
take presses). Windows sends a right-click's `contextmenu` after the
release, so a release that switched groups would open the menu over the
page made live. A press on a note goes through the row as it would in
the editor: the row maps it to a place in the note's source
(`clickPos`), and the preview hands it to `onStartEdit(id, true,
clickPos)`, which makes the page live with `{edit: {id, clickPos}}`; with
Open a note with: Double-click (`doubleClickEdits`, in `shared`) the view's
first press selects and the second hands the press over, as the live notes
open ([ui-design.md](ui-design.md#block-editor-interactions)); a mouse's
click on a note then leaves the page as it is (PagePane's `onClick`), since
the page made live would take the place of the view, and of the row the
first press recorded, before the second press comes; the
title gives `{title: true}`, the labels `{labels: true}`. The chevron beside
a wrapped title (`editor/PageTitle.jsx`) folds it to one line without
activating the group. The view keeps this fold under the page id in
`folds`. A press that activates the group carries all its folds along. The page opens
folded as the view had it, with the note to edit revealed (openBlock),
so no row below moves and the editor opens in sight. A highlight, link
or note badge on a viewer told nothing of them (PdfViewer hands its
pages those handlers only when it has them) lets the press through to
the page.

What a view still leaves out: editing until the press, a sub-page's
crumbs over its title, comment counts, the translated view, and changes
made elsewhere since it was read (it has no live socket). Making every group live at once is the page-session
extraction of [frontend-refactor.md](frontend-refactor.md); the model,
the frames and the host need no change for it, and `renderPane` is the
seam. The two-pane design, what it took from VS Code and Notability and
what it leaves for later, is
[research/split-panes.md](../research/split-panes.md).

## Extension tabs

A [package view](extensions.md#views-and-placement) with location `tab`
gets a local handle `ext:<package>:<view>`. It participates in the same
strip and split model as a page. `shownTabId` covers both kinds.
`focusedBlockId` always names a real page or is empty. Activating a view
flushes the previous page and sets the local extension tab. A press on
a secondary extension pane activates its group. The same slot stays in
the group's body as `inlineView`, so a pointer press and release reach
the same control and a focused field keeps its selection. The page host
carries only the status pill while that group is live. On a phone, the
main tab uses the view title and extension icon.

Back can return to that view after a command creates a library page.
The session records that handle separately. When a user moves the tab
to another group, Gamma places the same live React portal in the new
group's slot, keeping the component mounted.

`pageTabs` filters extension handles out of page summaries, pickers and
the synced tab preference. `withLocalTabs` merges the browser's own views
back into a server refresh. When a group has moved or changed its name,
views in that group follow it. An unrelated view goes outside a group
to keep the pages together. Opening or closing a local view alone sends
no tab preference write. The active account's catalog removes unavailable
handles after it loads. A disabled package never reopens because a local
tab was saved.

## App's side

`tabLayout` sits beside `openTabs` in App.jsx. `keepTabLayout` sets it and
writes this browser's copy in the same step, as `updateTabs` does with
the tabs, so an account switch cannot race a write into the wrong key;
the account-switch effect reads the copy back through `normalizeLayout`
against the cached tabs, and clears it with the tabs on sign-out. An
effect keeps the arrangement in step with the tabs and the page on
screen through `reconcile` (the picked tab stands in for the page while
it opens). Every change goes through `applyLayout`: the layout is kept,
the synced tabs take its order (`updateTabs`, which keeps pinned tabs
first), and the page on screen follows the live group's active tab
(`selectTab`, or `goHome` for an empty group). A press's target rides
along (`activateTabGroup(groupId, tabId, target)`, `applyLayout`,
`selectTab`) into `openBlock`: the view's `folds` open the page folded
alike, with the note to edit revealed; `{edit}` stages the note's editor
(`pendingFocusRef` with the press's offset, and the press itself for the
row's editor to take, `takeClickPos`), `{title}` and `{labels}` run as
the page's `then` actions once it is on screen. `closeTab` finds the next
page within the closed tab's group: the latest page still open there or
library view in the tab history, else the group's neighbour tab; a group
emptied goes and the neighbouring group's page comes forward. The strip's
reorder (`reorderGroupTabs`) moves the dragged tab to the target's place
among the group's tabs as shown, pinned first, never across the
pinned/unpinned boundary.

**What stays where.** `shownGroupId` is the group the page view stands
over: the group of the page App holds, else (the library) the live one.
A press on another group's view makes that group live at once, but its
view and the page on screen stay where they are until the pressed page's
tree lands, and the two change places in that commit, so neither shows
the other's page meanwhile. The live line follows `shownGroupId`, so it moves
with the page and not with the press. With pages side by side `openBlock` brings
back only what belongs to the page (its PDF closed or shown, its zoom),
never the page's saved window arrangement and sizes: the windows are the
groups' together. Leaving a page then keeps the arrangement it has saved
and takes only those two (`captureScrollPos`), so after a join each page
opens as it did before the split. `paneProps(pageId)` gives a view what it opens at and
`paneShared` what App lends it (ref labels, the library, file chips, the
notes' text size and keys, the PDF's looks, rights). `notesPaper` is the
page the docked Notes window shows while the page on screen has its
notes in its group. The lookups that took the first notes list or viewer
in the document take the open page's: the notes' landing and their place
(`liveNotesList`), the reading-position tracker and the recents snapshot
(`viewerWrapRef`), the ink zoom window's and ruler's visible part
(`visiblePart`), the tour's anchors (`[data-read-view]` skipped); a file
dropped on a view does nothing.

The topbar renders the strip while the layout is one group (or on a
phone), else an empty strip for the actions to stand right of; each
framed group's strip is `TabGroups`'s. A strip's *All open tabs* menu is
`openPopover` `"tabs"` in the topbar and `"tabs:<groupId>"` in a frame.
The tab and bar menus use `paneMenu` for the pane under the pointer.
The command palette offers `app.splitRight`, `app.splitDown` and
`app.joinGroups` in View. They call the same `splitTab` and
`joinTabGroups` actions as the menus.

**A pane's buttons.** `TOPBAR.place` takes `split` (`paneSplit`: two
groups or more, not a phone) and answers `"pane"` for an item shown whose
place is the panes ([settings.md](settings.md#bars-order-and-modes)). The
topbar renders the items at `"bar"` and `"menu"`, and the
`"pane"` ones stand in a `div.topbar.paneBar` (the topbar's class, as
the phone's bottom bar keeps it, so the buttons' styles hold). The
live pane's bar, `paneLiveBar`, is the items' own renderers, popovers and
all, handed to `TabGroups` as `liveBar`, so each item is drawn once and
its state (the search's query, the share target) is the live page's.
Another pane's, `paneStandIns(group)`, are stand-ins
(the item's glyph from `app/barIcons.js` in the same `BarItem`, no
`data-guide`, so a tour points at the live one): a press calls
`activateTabGroup(groupId, undefined, { then: id })`, which `selectTab`
hands to `openBlock` as the page's `then` action, and the pending-action
effect opens the item's popover (Share through `openPageShare`) once the
page is on screen, under the pane then live; an empty pane is made live
and the popover opened at once. A pane with nothing open shows no Share.
Each pane's head spreads the topbar's `barPress`, so a right-click there
opens [the bars' menu](settings.md#bars-order-and-modes): on a button,
stand-in or live, that item's, its places among its choices, and on the
strip itself the bar's, with *Join panes*.

## Tests

`frontend/tests/tabLayout.test.mjs` is the model. The browser group
`tab-groups` (`tests/e2e/scenarios/tabGroups.mjs`) splits a paper off
from the tab menu beside notes being edited and finds the page covering
its group's body with the dock beside the groups, makes the paper's group
live with a press and finds the notes drawn in theirs, drags the sash
between the groups and finds the paper on screen following its group
with no resize observer loop, turns Smooth wheel scrolling on and finds a
notch gliding over the paper's read view, rests on a link in that view and
finds its preview kept inside the view, turns Preview links on hover off and
finds a rest there opening nothing and a right-click still opening the card,
presses between the two and finds every
box where it was (the groups, the docked windows, the paper's first page
and its place, the notes' row, list and title) and the Notes window on
the paper's notes throughout, presses a note and finds its editor open,
unfolds a note in a view and presses its child and finds the child's
editor open where it was pressed, keeps the arrangement across a reload,
finds a drag's drop layer over the live group's page, drags a tab over
the other pane's lower edge to stack it, drops a tab in the middle to
move it, closes a group with its last tab, splits from the topbar's
right-click and finds the live pane alone marked, Search, Share and the
View menu at each strip and not on the top bar, opens the other pane's
Search and finds that pane live with the search under it and the bar
moved over its strip, finds a query typed there kept when the other pane
is made live, moves Search to the top bar and back from its right-click,
stacks panes, swaps and rotates a split, maximizes and restores a pane,
splits again, joins from a pane strip's right-click and opens an
empty group with the library in it and closes it from its view, and
leaves a view's group as it is on a right-click or a scrollbar press.
`tests/barLayout.test.mjs` and `tests/topbarItems.test.mjs` cover the
places. `comparePapers.mjs` exercises two PDFs, independent selections,
searches, zoom and progress, pinning and releasing tools, and opening
successive references from workspace search. It checks that a page
translation uses the reference's page id. `select.mjs` runs the
browser group for the model and the pane and every group
for the frames.
