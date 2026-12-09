# Flags: marking a paper as an email is flagged

The ask: a flag on a paper, like a flagged email, with an icon one chooses
(a star, a to-do), shown in the folder view and on the tabs, so that while
reading one sees "this is a good paper" and switches to it, and in a folder
of papers read long ago finds the one wanted at a glance. What other
products do, the shape Gamma took and why, and the review of the plan.
How it works now: [dev/home_library.md](../dev/home_library.md#flags).

## How others mark an item

| Product | What a mark is | How many on an item | How it is set | Whose |
|---|---|---|---|---|
| Gmail | a star or a symbol: twelve (six coloured stars; a red and a yellow "!", an orange "»", a green check, a blue "i", a purple "?"), the ones in use chosen in Settings → Stars | one | a click on the row's star cycles through the stars in use, in their order | the account's |
| Apple Mail | a flag in one of seven colours, each renamable in the Flagged mailbox | one | the toolbar's Flag button, or the menu for a colour | the account's |
| Outlook | a follow-up flag (with a due date); colour categories beside it | one flag, many categories | a click on the row's flag column; a "Quick Click" category a single click sets | the account's |
| Zotero | a coloured tag: any tag given a colour and a place 1–9 in the tag selector; an emoji tag shows as its emoji | several | the place's number key toggles it on the selected items | the library's, the colours a setting synced with it (a group library's shared) |
| Finder | a coloured tag, named | several | the menu, or a drop on the tag in the sidebar | the file's |
| Paperpile, Mendeley | a star (favourite) beside coloured labels or folders | one star | a click on the row's star | the account's library |

Three things recur. A mark is **drawn as an icon, never as a word**, in a
fixed place on the row (Gmail's star before the sender, Outlook's flag
column, Zotero's dots after the title). **One click sets the common one**
(Gmail's first star, Outlook's flag and Quick Click). And the marks are
**a small set the user configures** (Gmail's stars in use, Mail's names,
Zotero's nine places). Zotero, the closest to a paper library, does not
add a new kind of thing: a coloured tag is a tag with a look, so
everything a tag does (searching, syncing, sharing in a group) it does
too.

## The shape Gamma took

**A flag is a label with an icon**: a label block whose `properties.flag`
is `{icon, color}`, as a Zotero coloured tag is a tag with a colour.

- Pages carry a flag in `properties.labels`, so the label views and
  counts, the filter box, Ctrl+P, search (`label:Starred`), folder shares,
  mirrors, Gamma exports, the Zotero link (a tag by name), the agent's
  label tools and their revert all reach flags with no code of their own.
  No migration, no endpoint: the property is written by the label tree's
  existing ops and returned by the listing, and an older app shows a flag
  as a plain label chip.
- A separate store was weighed and declined. A third tree beside folders
  and labels would copy the labels' every path; a per-account table (the
  email model) would bring its own sync, views, search and agent tools,
  and the 64 KB profile is too small for a large library's marks.
- So a flag is the workspace's, like a label and a pin: every member sees
  it, and a viewer cannot set one. Personal flags in a shared workspace
  are left open (below).
- Several flags on a page, as Zotero and Finder allow: a good paper can
  also be one to read again. The first flag of the label tree is the
  default, the one a click sets (Outlook's Quick Click); Make it the
  default flag moves a flag there.
- Ten glyphs and the strip groups' nine colours, picked independently, a
  new flag taking the next glyph with its own colour and name (Starred,
  Flagged, To read, Done, Important, Question, Favorite, Bookmarked, Idea,
  Later), so no one has to configure anything to start. The colours are
  the ones the tab strip already draws in both schemes, with their ink for
  a glyph's inner mark.
- Where it shows: a row's slot in the trailing columns beside the pin (an
  email's flag column; right-aligned, so a row with several flags moves
  no column after it), a card's cover corner beside the pin, a tab and
  the all-tabs list after the title, quick open, and the open page's
  header. The slot is the pin's twin: an outline on hover sets the
  default, a mark pressed takes its flag off, a right-click or a held
  finger opens the Flag menu.
- Keys 1–9, Zotero's: with pages selected in the library, the flag at
  that place goes on them or comes off. Added after the first build at
  the owner's word, with the flags' order made draggable in the editor,
  since a flag's place is now its key (as Zotero's coloured tag has a
  position). They are a widget key of the library's selection, not a
  command: a catalog chord may not be a bare digit (`bindable`), and on a
  page the digits already belong to the text highlighters and the markup
  strip, so the open page keeps its one-click star.

## The plan's review

The plan went to GPT-6 Astra (the `plan-review` skill) before the build.
What changed:

- The open page's flags were to be a configurable button of the page
  header's bar. Hidden, the page header would show no flags at all, and an
  older app editing the bar's layout would drop the unknown item: the slot
  now leads the header's buttons, always shown, no item of the bar.
- `is:flagged` was left out: a qualifier naming many labels was a
  predicate over the listing, which leaves out a work folder's file not in
  the library (built in the second build, below).
- A slot shows at most three marks, two and "+n" past that, which opens
  the Flag menu; the phone's grid layouts of the library's rows and a work
  folder's tree each gained the slot's column (`library.css`,
  `explorer/tree.css`).
- The first one-click reads the listing again before making the default
  flag, so a flag another tab made since this one read the trees is used
  rather than a second Starred made.
- A change of the open page's labels from its socket naming a label the
  trees lack (a flag someone made and put on it) reads the listing again,
  so its mark shows.
- `fileOpenPage` shows its change only while its page is still the open
  one: a flag made first, on the server, may land after another page was
  opened, which would have been shown the first page's labels.
- The editor writes the one field picked over the value as stored, so a
  glyph or colour a later release adds survives a change of the other
  here.
- The docs say a Markdown or Obsidian export and a synced vault carry a
  flag as its name.

Declined, each in one line:

- Whole-list writes of `labels` racing a write from another tab or
  device: every filing wrote so (`refilePages`, `filePage`); deltas came
  in the second build, below.
- Two stale tabs or mirrors each making a label of one name: `makeLabel`
  does the same for any label; the first flag's fresh read narrows the
  one case a single click starts.
- A copy into a workspace with a plain label of a flag's name (or a flag
  of a plain label's) joins that workspace's label, its look included:
  the merge keeps the target's label of that name as it keeps its folder
  of that name (`ws_backup._merge_trees`); a label it adds keeps its
  properties, the flag among them.
- Two people changing one flag's icon and colour at once: the last write
  wins with a look one of them chose, as a folder's rename does.
- A listing read that fails after a flag is made: the library says it
  could not be read, and every name-made label is in the same state.
- Delete flag…'s count of the pages carrying it, which leaves out files
  the listing does not carry: `deleteLabel`'s count for every label.
- A failed open-page write putting back a snapshot over a later remote
  change: the label field's own path then (undone by its delta since).
- Zotero's resolver folding "Straße" and "STRASSE" into one: the label
  name rule for every label; flags add no names of their own.
- An agent's deleted flag whose undo meets a new Starred of the same name:
  `ai_revert` says so, as for any label made again by hand.
- Sharing the star and flag paths with `Icons.jsx`: a mark is filled with
  an ink drawn over it, a glyph table of its own as `fileIcons.js` keeps
  the file kinds' marks.

## The second build

Three of the open items were built after the first, at the owner's word,
with a plan Astra reviewed again; flags of one's own were left out, the
workspace's flags being what the owner wanted.

- **Filing as a delta.** A properties write may give `folders` or
  `labels` as `{add, remove}`, which the server resolves against the page
  under its write lock (`ops._filing_patch`; [api.md](../dev/api.md)
  "Filing a page"); the op log, the echo and the mirrors carry the list it
  came to, so no reader learns a new shape. The app sends one for every
  label or flag put on or taken off, to every page acted on (one the
  listing showed as carrying it included); the extension's clip route
  sends one, so a released extension gains it too. Folder moves keep whole
  lists: a move is a replacement, and its work-folder rules read the list.
- **The search.** A scope element may be a list of ids, the pages of any
  of them (`blocks_store.pages_in_scope`), so `label:a,b`, a
  several-folder `folder:` and `is:flagged` (the group of the workspace's
  flags) go to the server and reach a work folder's files. `is:` is the
  box's key for what a page is (`is:pdf`, `is:pinned`), as Gmail's
  `is:starred` is. A specific flag was `label:Starred` already; `flag:`
  came after, at the owner's word, for someone who thinks "flag" rather
  than "label": `label:` kept to the flags, completing the flags alone
  with their marks (Gmail's pair is `is:starred` and `has:yellow-star`).
  It reads a flag's name, not its glyph: `flag:star` would otherwise name
  either the flag called Starred or the star glyph.
- **Zotero's coloured tags.** One pass per round merges the library's
  `tagColors` with the flags three ways, by name as the tag sync matches
  them; which, their order and their colour travel, the glyph stays
  Gamma's ([zotero_sync.md](../dev/zotero_sync.md#coloured-tags-and-flags)).
  Eight of Zotero's nine tag colours are swatches of the strip groups'
  nine; Gamma's yellow, which Zotero's palette lacks, goes as Zotero's
  highlight yellow, and Zotero's navy, like a custom hex, reads as the
  nearest of the nine and is kept as it was until Gamma changes it.

The review's findings that changed the build:

- Bases stored as `{"entries": […]}`: the rows' reader drops a list.
- Two durable stages: Gamma's side and Zotero's value first, both bases
  and the queue entry only once Zotero has the write, so a write that
  fails stays pending.
- Zotero's one-setting DELETE checks no version: the multi-setting one,
  against the library version, after the value is read again; a setting
  gone is version 0 again.
- A mirror's round merged `labels` as one value: it applies the remote's
  refiling as a delta (`sync_engine._refiled_as_delta`).
- A synced vault resolved a note's new tags to a whole list once, before
  its plan's tries: it now reads them on each try after the page, so a
  flag put on meanwhile stays (`vault/pages.py`).
- The clip route's re-filing sends a delta.
- A restored backup's flags read as changed here (Gamma's base blanked)
  and win over Zotero's later changes, as a restored item does.
- A Zotero colour none of the nine is never read as a Gamma edit: the
  merge compares Gamma in its own colours.
- Zotero colours a tag by its exact spelling: a result keeps Zotero's.
- What Zotero cannot hold (a 256-character name, a tenth coloured tag,
  past 30,000 characters) stays Gamma's alone, never read as taken off
  there, and Zotero's own coloured tags go first.
- A refiling sent to every page acted on, not only those the listing
  showed without it.
- A failed write to the open page undoes only its own change
  (`libraryUtils.undoFiling`), not a snapshot over another writer's.
- The open page the listing lacks is kept to the search's filters by its
  own page, so its PDF's matches show.

Declined or left as they are, each in one line:

- Ambiguous labels (`Todo` and `todo`): the first in the tree is the flag,
  as the item sync files a page that carries neither.
- A coloured tag renamed in Zotero arrives as a new flag, as a renamed tag
  arrives as a new label; matching renames by place and colour would guess.
- A coloured automatic tag files pages only on a link bringing automatic
  tags, the link's setting for every automatic tag.
- A flag Zotero recolours reaches an open library view with its next
  listing read, as any other writer's label tree change does.
- Negated and mixed clauses (`-is:flagged`, `is:pdf,flagged`) stay
  predicates over the listing: the server has no NOT.
- A search of filters alone, with no text, lists the listing's pages, as
  a label view does.
- A tab left open across a downgrade sends deltas the older server
  refuses (400): the status says the page could not be filed, nothing is
  written. An older app's whole lists still go to a newer server.

## Still open

- Flags of one's own in a shared workspace, per account as the recents
  are, beside the workspace's.
- A server listing of a scope's pages, so a search of filters alone and
  a label view reach a work folder's files the library leaves out.
- A NOT in the server's scope, for negated clauses.
- Conflict cards for a coloured tag both sides changed (a log line now).
