# Reviewing an agent's changes to a synced folder's files

Asked 2026-12-06: when Gamma works on a synced folder with a local agent
(Codex, Claude Code), can the `.tex` viewer, and the other viewers, show a
git-style diff of what the agent changed and have a review mode, as the
notes have? Or should review be a global setting?

Status: **steps 1 to 3 are built** ("As built" says where they differ),
after one review of the plan by GPT-6 Astra ("Review" at the end); the
owner decided the three open questions as recommended (2026-12-06). A
second round (2026-12-14: live drawing, a line-by-line layout, undoable
decisions, the jump) is "Live review, line by line, undoable decisions". The
mechanics as built are [dev/ai.md](../dev/ai.md#reviewing-changes) "An
agent's change to a work folder's file",
[dev/local_agents.md](../dev/local_agents.md) and
[dev/documents.md](../dev/documents.md) "An agent's changes to the file".
It builds on [ai-change-review.md](ai-change-review.md) (how
Cursor, Copilot, Claude Code and the suggestion editors review an AI's
change, and the one change record Gamma took),
[agent-collab.md](agent-collab.md) (*View diff* and *Revert* left for "a
decision first", its steps 3a and 3c) and
[file-explorer.md](file-explorer.md) (decision 3: files other than notes
are read-only in Gamma). The mechanics it extends are
[dev/ai.md](../dev/ai.md#reviewing-changes),
[dev/local_agents.md](../dev/local_agents.md),
[dev/documents.md](../dev/documents.md) "Viewers" and
[dev/work_folders.md](../dev/work_folders.md).

**Update, 2026-12-15 (migration step 75).** The one mode chosen below was
split: [notes and files have independent modes](../dev/ai.md#reviewing-changes).
The page header controls notes (`ai-review`) and the code view controls
source files (`file-review`). Both use the same journal. The header's menu
counts, steps through and decides note suggestions only. A file's hunks,
and the typing drawn as suggestions, belong to the code view's review
strip, which steps through the heads its view draws
(`viewers/useHeadSteps.js`). Where this page says the header steps to a
hunk, read the strip.

## The answer in short

- **The original choice was one mode.** The page header's menu set
  `ai-review` for both notes and files. In Reviewing, a local agent's
  changes to a work folder's text file became suggestions. In Editing,
  Gamma kept them with a diff and an Undo in the chat. Since step 75 the
  same choices apply to files through `file-review`.
- **The base is the turn, not git.** A suggestion is what one turn of the
  agent changed: the file as the turn found it (a copy Gamma takes as the
  turn starts) against the file as the turn left it. Git's index or HEAD
  says what changed since a commit, by anyone. An agent may commit its own
  work, a folder synced from Overleaf or a cloud drive may hold no
  repository, and the person's own saves would read as the agent's. A diff
  against the last commit is a view of its own, for later (step 8).
- **One suggestion per hunk, in the one journal.** Each changed run of
  lines is an `agent_changes` row on the file's page (source `computer`,
  kind `file`), its record the lines before and after with the lines
  around them. Every surface the notes' suggestions have takes it: the
  page header's count, Previous and Next, Accept all and Reject all, the
  store in `chat/noteReview.js` and its buttons, and the turn's card in the
  chat.
- **The code view draws it as git does.** The removed lines struck out in
  red above the lines that replaced them, tinted green, the changed words
  marked, ✓ Accept and ✗ Reject at the hunk's head.
- **Reject puts the old lines back in the file.** The one decision this
  needs from the owner: Gamma writes a work folder's file that is no note,
  only to put back what a turn of an agent changed, at the one place its
  exact text stands, written as the vault writes a note (atomically, the
  bytes it replaced kept in the vault's history), never while an agent
  works there.
- **The other viewers draw the same rows their own way, later.** A
  Markdown note's change through the notes' own tracked changes, a
  picture's in one compare frame with Accept and Reject of the whole file.
  A PDF is built from the sources, and the sources are what is reviewed.

| A work folder's file | Its change drawn | Decided | Here |
|---|---|---|---|
| text (`.tex`, `.bib`, `.py`, `.json`, `.csv`, a `.md` read as text) | in the code view, hunk by hunk | per hunk | steps 1 to 3 |
| a Markdown note | the notes' tracked changes, block by block | per block | step 4 |
| a picture | before and after in one frame | the whole file | step 5 |
| a PDF | not reviewed: a build of the sources ("The PDF was rebuilt") | | |
| audio, video, any other | named in the turn's card | the whole file | step 5 |

## What exists, and where it stops

- **The notes' review.** The account pref `ai-review`
  (`agent_changes.REVIEW_PREF_KEY`) is Reviewing when true.
  `editor/ReviewMode.jsx` sets it from the page header, on every page that
  is not view-only. In Reviewing a tracked agent change and a person's own
  edit are journaled open in pages.db `agent_changes` and drawn where they
  landed with `editor/ReviewButtons.jsx`; `chat/noteReview.js` is the one
  store, its changes keyed by block. The journal is shaped for blocks:
  `KINDS` are a note's or a placed block's (`edit`, `create`, `move`,
  `delete`, `made`, `props`), and `agent_changes.undo` takes a change back
  through `ai_revert.revert_change`, which plans ops under the pages.db
  write lock. Its table already has every column a file's change needs:
  `source`, `agent`, `tool`, `kind`, `block_id`, `page_id`, `summary`,
  `revert`, `kept_at`, `undone_at`.
- **A work folder's text file** is a page whose document is read where it
  is (`doc.at` `path`; `vault/kinds.py` `_File`), shown read-only by the
  code view (`documents/viewers/TextViewer.jsx`). Its highlights
  (`text_position`) are placed again by the server when the file changes
  (`routers/pages.replace_attachment`, `_relocate_text`,
  `documents/text_anchors.relocate`, which checks the page's document and
  each range under the write lock before it writes), and the client draws
  a range only on the version it was measured on. `documents/text.split_lines`
  is the line numbering both sides count in.
- **A local agent's turn** snapshots the stats of its directory before and
  after (`runner._snapshot`, `_changed_files`) and writes the changed paths
  in its message (`changes`, `changed`, `built`), which the chat lists
  (`chat/AgentChanges.jsx` `FileChanges`). It keeps no bytes.
  [local_agents.md](../dev/local_agents.md) says "there is no diff or
  Revert yet".
- **Gamma writes a work folder's notes** (`folder_links.write_note`: the
  vault's lock, a hash check, `vault_disk.replace_note`, the bytes it
  replaced kept in `vault_history`) and no other file. A round never writes
  a file of class `file`: it reads it, and a change on disk replaces the
  page's document.
- **So in Reviewing today** a turn's edit of a `.tex` file lands
  untracked: nothing is drawn and nothing can be rejected, while the
  header on that file's page says Reviewing.

## Where review lives

Three shapes were weighed.

1. **A switch in each viewer** (the code view's bar, the picture's, the
   notes'). One turn edits `main.tex`, `refs.bib` and a figure: what
   becomes a suggestion would depend on which viewers had their switch on.
   The person decides one thing ("do I review what my agent does?") in
   three places, and the header's mode disagrees with the viewer's.
2. **A setting for files** (Settings → AI → Local agents, "Review changes
   to files"). One switch, but beside the mode: the header says Reviewing
   on a `.tex` page whose changes are not suggestions, and an agent's
   highlight on that page (a suggestion in Reviewing already) and its edit
   of the file under it follow two rules.
3. **The account's mode** (chosen). It is the global setting already: one
   pref an account has, heard by each of its tabs and devices
   (`{t: "review_mode"}`), set from any page. Extending it changes no word
   of its menu ("Your edits and AI edits become suggestions others can
   accept or reject"); it makes the words true on a file's page.

What (3) costs: Reviewing also makes the person's own note edits
suggestions, so a person who wants their agent's file edits reviewed and
their own note edits not cannot have both. That is the mode's design for
notes too. A finer split (whose edits are suggestions) would be a change
of the mode, for notes and files alike, not a switch for files.

## What the base is

1. **Git.** The diff of the working tree against the index; Accept stages
   a hunk, Reject checks it out. Every writer's change is a hunk, the
   agent's and the person's alike. An agent that commits (both CLIs do
   when asked) empties the review. A folder synced from Overleaf or a cloud
   drive has no repository. Accept writes the person's index, which is
   theirs. And no server but the computer's can read it.
2. **A reviewed version of each file** (Zed's action log, Copilot's
   working set): Gamma keeps each file as last reviewed, the diff is that
   against the file now, Accept moves it on and Reject writes it back. The
   person's own saves read as suggestions unless each save is merged into
   the kept version; a change names no turn and no agent; and a copy of
   every tracked file is kept.
3. **The turn** (chosen). A turn is Gamma's own unit: Gamma starts it and
   ends it, and knows whose request it was and which agent ran it. The
   file as the turn found it and as it left it is the change, hunk by
   hunk, with its author. Gamma holds the copy for the turn's length, and
   each row keeps the lines it needs. Cursor's checkpoints and Claude
   Code's rewind are this shape.

## What the person sees

1. In Reviewing, a turn edits `main.tex` in two places. The turn's card
   lists `main.tex  +2 −2  2 suggestions`. On the file's page the header
   reads Reviewing and its menu "2 suggestions on this page", with
   Previous, Next, Accept all and Reject all. The code view draws both
   hunks. ✓ on one keeps it (drawn plain from then on); ✗ on the other
   puts its old lines back in the file, and the view reloads with them.
2. In Editing, the same turn's changes are kept and nothing is drawn. The
   card's row for the file has *Show the changes*, which unfolds its hunks
   as a small diff, each with its own Undo, and an Undo of the file's.
3. A second turn of the same account changes a line of a suggestion: one
   suggestion, from the lines before the first turn to the lines after the
   second. A co-author's turn that changes it takes it as it stands: the
   first closes as kept, and the co-author's change is a suggestion of its
   own, from the first one's lines.
4. The person edits a suggested line in their own editor: that suggestion
   closes as kept, as a person's typing into a note closes the
   suggestions on it. One they put back by hand closes as undone.
5. Reject after the lines changed on disk: refused, "The file changed
   there since; nothing was put back", and the suggestion settles (4).
6. Reject while an agent works in the folder: refused, "Codex is working
   in this folder: decide this once its turn ends". Accept works.
7. Reject while the synced folder is paused, choosing its files, not on
   this computer, or kept by a maker who no longer edits the workspace:
   refused, saying which.
8. A file over 1 MiB, not UTF-8, changed on a line too long for the code
   view to show, or added, deleted or renamed by the turn: listed in the
   card as today, with no suggestion.
9. A viewer of the workspace, a share link: the file as it is, no diff.
10. A page the person set to Reading: the hunks drawn, their buttons
    saying who made them, as a Reading page's note suggestions are.
11. A tab group's view of the file: the diff drawn, no buttons.
12. A phone: the same, the lines wrapped.
13. Gamma closed while a turn works: the turn stops as today, and its
    changes so far are journaled before the server exits.

## The design

### 1. A copy before the turn

`gamma/file_changes.py` `checkpoint(ws, link, root, first)`, called by the
runner after `_snapshot` and before the agent starts:

- **What it copies.** The work folder's tracked text files: the vault's
  rows of class `file` whose page's stored document is of format `text`
  (one read of the work folder's pages; a file sniffed as text keeps its
  format, `vault/kinds.py` `file_format`), each at most `FILE_MAX` (1 MiB),
  the file the conversation is about first (`first`), then the most
  recently changed first, until `COPY_MAX` (64 MiB) or `COPY_S` (3 s). A
  cloud placeholder is never read (`vault_disk._placeholder`), so the copy
  brings no bytes down. Each file's bytes, hash and stat when read
  (`size`, `mtime_ns`, `read_at`) are kept.
- **Where.** In the turn's memory, compressed, dropped at its end: nothing
  is stored.
- **Under the vault's file lock** (`file_changes`' own lock per link, not
  the round's, which a round holds while it syncs): the lock every write
  of a decision takes (section 5), so a Reject is either before the copy
  or refused as the agent works.
- **Only a turn in a work folder of this server** takes one
  (`folder_links.work_folder_link`); a turn in an offered directory, in
  one of its own, or for another server's page does not (step 7).

### 2. The rows

At the turn's end, before the end is judged (a failed or stopped turn
changes files too), `file_changes.journal` compares each file of the copy
with the disk: its stat again, and its bytes where the stat moved or was
racy (`vault_disk.moved`, `racy`), whatever `_changed_files` listed (that
snapshot stops at its own limits). A changed file still there yields:

- **The texts.** Both sides strict UTF-8, a UTF-8 byte-order mark kept
  aside; UTF-16, bytes that are not UTF-8, and a build output
  (`runner.BUILD_OUTPUTS`) journal nothing.
- **The lines.** A lossless split: each line with its own end (`\r\n`,
  `\r`, `\n`, or none for a last line), so every byte of the file is in
  exactly one line. Two lines are the same when their text and whether
  they end are (a last line that gained an end differs, as git says "No
  newline at end of file"; a file that only changed `\r\n` for `\n` has no
  hunk). The numbering is `split_lines`', the viewer's.
- **The hunks.** The common head and tail lines set aside, difflib's
  `SequenceMatcher` (no autojunk) over the rest; each run of changed lines
  is one hunk. Past `MAX_HUNKS` (200) a file, or a middle longer than
  `MAX_LINES` (5,000) lines, the file's change is one hunk from its first
  changed line to its last. A hunk with a line past `VIEW_LINE_CHARS`
  (10,000 characters, where the code view cuts a line) is not journaled.
- **A row per hunk** in `agent_changes`: `source` `computer`
  (`agent_changes.COMPUTER`), `kind` `file` (added to `KINDS`), `tool`
  `edit_file`, `block_id` and `page_id` the file's page (the vault's row
  for the path), `account` the account the turn is for (its owner or a
  co-author), `agent` the agent's stamp (`agents.stamp(agents.here(name,
  person), username)`), `token_id` `""`, `summary` "Edited lines 12–14 of
  main.tex". `kept_at` is empty when the account the turn is for was
  Reviewing as the turn started (read once then, as a chat request reads
  it once), else the row's time.
- **Its record** (`revert`): `{path, hash, line, before, after, above,
  below, turns}`. `hash` is the version it was measured on, the
  document's stem (`storage.content_digest` of the file's bytes); `line`
  where `after` starts in it, 1-based (for a deletion, the line after it);
  `before` and `after` the lines exactly, their ends included (`""` for an
  insertion or a deletion); `above` and `below` up to three unchanged lines
  on either side, cut where another hunk of the file begins, so a
  neighbour put back never moves a hunk's context; `turns` the turns that
  made it, `[{turn, conversation, agent}]`, oldest first. `path` is what
  the card names; the file is always found by its page (section 5).
- **Limits.** A record past `RECORD_MAX` (1,000,000 characters) is not
  journaled; a turn journals at most `KEEP_PER_CONNECTION` (500) rows, so
  the journal's prune of the account's `computer` rows never takes the
  turn's own; the rest of its files are listed as too large a change to
  review here.
- **Not journaled** (the card lists them as today): a file the copy does
  not hold (over its limits, untracked), a file the turn added, deleted or
  renamed, and a Markdown note (steps 4 to 6).

### 3. A later turn folds in

A region of a file has at most one open suggestion of an account. Before
it writes, `journal` reads the page's open `file` rows and places each in
the copy (section 4).

- **The review base** is the copy with each placed open row of the turn's
  account put back to its `before`; the hunks are those of the review base
  against the turn's text.
- **Rows and hunks.** In the file's order, each hunk takes the oldest
  open row of the account it meets that no earlier hunk took (its record
  replaced, the turn added to `turns`, its id, author and time kept), else
  a new id; so a suggestion the turn split in two keeps its id on its
  first part, and its other part is a new row. A row met and not taken
  (two suggestions the turn joined) is dropped. A placed row that no hunk
  meets was put back by the agent itself, and is dropped: it changes
  nothing now. A row the copy does not place is left as it is, for
  `settle`.
- **Another author's suggestion** that a hunk runs over is closed kept:
  the turn took it as it stood, and its change, the hunk's `before` being
  that suggestion's lines, is a suggestion of its own, so a Reject never
  takes another author's work with it (`change_tracking._Journal._foldable`'s
  rule for a person's rows). The meet for another author's row is
  stricter than for the account's own (`_takes`, not `_meet`): two runs
  of lines must overlap, an insertion must fall strictly inside the row,
  and a row that is a seam is met strictly inside the hunk, or where the
  two would be seams at one place (both insertions there, or a deletion
  reaching it, else Reject would put their lines back in either order).
  A hunk beside another author's row leaves it open, and the fold says
  where it moved (`Fold.moved`), so `settle` need not place it by context
  again. An author is `(account, source)`, so a person's typing in
  Gamma's text editor never joins their agent's row. A hand write (an
  external save, a person's save) that puts another author's row back
  closes it undone: the hunks of a base with that row put back too leave
  its lines alone. A turn putting it back keeps the rule above.
- **In Editing** a hunk that meets an open row still folds into it, which
  stays a suggestion until it is decided, as the notes' do; one that meets
  none is kept. A kept row never folds: its Undo stays the change it was.
- **Written once.** The plan is made outside the write lock, on texts in
  memory, and checked under it: the open rows read again and the plan made
  again when one moved. The rows are written in one transaction, and the
  page is nudged (`agent_changes.nudge`).

### 4. Where a hunk stands: the server measures it

`place(lines, record, side)`, pure, finds `side` (`after` to draw, keep or
reject a hunk; `before` to redo one). Each rule takes one place or none:
two places a rule allows are no place.

1. On the version it was measured on (`hash`), at `line`, its lines
   checked.
2. Else its lines exactly (an empty side: the seam between `above`'s last
   line and `below`'s first) where `above` or `below` stands whole beside
   them; of several places, the one whose context matches the most lines,
   then the one strictly nearest `line` (two as near are none).
3. Else its lines alone (a side with lines), once within `NEAR` (50) lines
   of `line`.
4. Else nowhere.

`settle(ws, page_id, done=False)` measures the page's open `file` rows on
the version the page shows. It runs where a text file's page is replaced
by another version (`replace_attachment`, beside `_relocate_text`, on the
bytes that run reads), and at the turn's end after `journal`, with
`done`.

- **Each row**: `after` placed, its `hash`, `line`, `above` and `below`
  are written for the new version, even where its line did not move;
  `after` nowhere and `before` placed, its lines were put back (by hand, or
  by a Reject the server did not live to record), and it closes undone;
  both nowhere, its lines were edited since, and it closes kept, as a
  person's own edit closes the suggestions on a note
  ([dev/ai.md](../dev/ai.md#reviewing-changes) "What every other batch
  settles").
- **Never on a stale read.** It reads the page's file and does nothing when
  the bytes do not hash to the page's document (a round is on its way and
  settles then). Its write is a compare-and-update under the write lock,
  as `text_anchors.relocate`'s is: the page's document and each row's
  record checked to be what it measured, else measured once more.
- **Beside an agent** (`runner.at_work`) it moves rows and closes none:
  the turn's end folds what it touched, and settles with `done`, since the
  turn still reads at work until its worker lets it go.
- One transaction, the page nudged when a row moved or closed. So the
  client never places a hunk itself, as it never places a range.

### 5. Accept, Reject, Undo and Redo

- **Accept** is the journal's keep (`agent_changes.keep`), as for any row.
- **Reject** of an open row, and **Undo** of a kept one, put its `before`
  back; **Redo** of an undone one puts its `after` back.
  `agent_changes.undo` hands a `file` row to `file_decisions.revert`, never
  to `ai_revert`, whose plans are pages.db ops under its write lock. A
  file is written under the vault's file lock, the journal after it:
  1. **Refused** (409, with a conflict kind of the file's own, none of
     them forceable: `file_changed`, `agent_working`, `vault_paused`,
     `vault_unusable`) when the page is no file of a work folder of this
     server, the vault is paused or choosing its files, it fails
     `folder_links.check_vault` (its maker no longer edits the workspace,
     `may_edit`, among its refusals), its directory is not its own
     (`vault_disk.check_marker`), the file is a cloud placeholder, or an
     agent works in the vault (`runner.at_work`, asked under the file
     lock): Gamma never writes beside an agent.
  2. **Under the file lock** the row is read again (decided meanwhile:
     `noop` and its state), and the page set to Reading by the decider is
     refused (403, as for a note). The file is the page's (the vault's row
     for the page, `folder_links._page_files`, wherever it moved since),
     read, and the side placed on its bytes as they are now (section 4);
     placed nowhere: 409 `file_changed`, and the page settled.
  3. **The write**: the hunk's lines replaced, every other byte as it was,
     the byte-order mark kept; written by the vault's atomic replace
     (`vault_disk.replace_note`, given the file's mode, which it copies to
     the new file so an executable stays one); the vault's history keeps
     the first bytes a burst of writes replaced (`vault_store.keep`'s
     rule, so a Reject all keeps the version before it). When the bytes it
     replaced are not those it read (a save in the moment between), it
     writes them back, keeps them in the history (`always`) and answers
     409 `file_changed`.
  4. **The state**: `undone_at` (or `kept_at` for a redo) written, and the
     page nudged; the file is what it says, so a Reject's state stands
     over an Accept another tab made of the same row meanwhile. The round
     is marked (`folder_links.mark(at_once=True)`): it replaces the page's
     document, which settles the page's other rows. A crash between the
     write and the state leaves the row open with its `before` in the
     file, which the next settle closes undone.
- **Only a person's session decides a `file` row**: an integration
  token's decision on one is 403 (`auth.TOKEN_REFUSAL`), the turn's own
  token included, since it writes the computer's disk.
- **Accept all and Reject all** of the header decide the page's `file`
  rows with its notes', Reject newest first, one write each: a turn's rows
  are made top to bottom, so the lines above a hunk put back never move,
  and the context rule of section 2 keeps a hunk's context where its
  neighbours were put back. The store sends at most `MAX_IDS` (500) ids a
  request, as many requests as it takes.

### 6. The code view

- **`documents/viewers/textDiff.js`**, without React, so node tests it as
  it tests `textMarks.js`: a state field fed by `setDiff({changes, hash,
  active, flash})`. Of `changes` (the page's file changes, from the
  store), each measured on the version shown (`hash` the text's) gets a
  line decoration on each line it added (`docDiffAdd`) and a block widget
  above them holding the lines it removed (`docDiffDel`) and the hunk's
  head; the changed words on both sides marked through
  `shared/lib/wordDiff.js` `diffIndices`, whose table is bounded; a
  deletion's widget at its seam. A change measured on another version
  draws nothing until the server measures it again, as a range measured on
  another version reads pending.
- **`TextViewer.jsx`** reads the page's file changes (`useFileChanges`,
  by the surface's `pageId`, which it is given already and does not read),
  feeds the field, and draws `ReviewButtons` into each hunk's head through
  a portal (the widget's `toDOM` registers its head, `destroy` lets it
  go): its ✓ and ✗, who made it, and why one stopped, as on a note. The
  surface gains App's `review` (`decide`, `draw` on a Reading page, none
  for a viewer or a share link), which `readOnly` cannot say: a tab
  group's view (`preview`) and `draw` draw the diff with the buttons
  saying who made it.
- **A jump to a hunk** (the header's Previous and Next, a file's row in
  the chat) goes through the viewer's `scrollRef`, given `{change: id}`:
  its first line centred unless it is in view, and flashed; asked before
  its version's text is in, it waits, as a range's jump does.
- **The file's text is as before.** The removed lines and a hunk's head
  are `user-select: none`, and the popup's and the chat's selection
  (`inCode`, `TextTip`) take the file's text alone; Find, the ranges and
  the comment column are the file's text as before.

### 7. The store, the header, the chat's card, the agent

- **The store** (`chat/noteReview.js`). A `file` row is a change of its
  own, keyed `file:<id>` since no block holds it, of type `file`,
  `{pageId, line, before, after, hash}`, its authors the stamps of its
  `turns`. `pageChanges` takes it with the notes' changes, so
  `usePageChanges`, `acceptPage` and `rejectPage` take it unchanged;
  `accept` sends its ids in requests of at most 500. `useFileChanges(pageId)`
  gives a page's in line order; `changeLanding` of one is `{pageId,
  change: id}`; `ReviewButtons`' words for it are "Edited by {agent}"; a
  `file` row's refusal is worded by its own conflict kinds, with no force
  button (`aiRevert.js` `refusalCopy`).
- **The header** (`ReviewMode.jsx`): Previous and Next take a page's notes
  in its tree's order, then its file's hunks by line (`inTreeOrder`).
  App's `landOnChange` gains a hunk's branch, the code view's jump.
- **The turn's card** (`FileChanges`). The message gains `files`, written
  at the turn's end: `[{path, page_id, ids, added, removed, hunks, more}]`,
  `hunks` the records' lines, at most `CARD_CHARS` (64 KB) a message
  (`more`, how many hunks it left out, which the file's page shows). Each
  journaled file's row has its `+3 −1` and its hunks' states counted
  (*2 suggestions*, *1 kept*, *1 undone*, by `useChangeState`), Accept and
  Reject of its open hunks while it has some, else Undo of its kept ones
  or Redo of its undone ones, why one stopped under it (as a note change's
  row has), and *Show the changes*, which unfolds its hunks as a small
  unified diff, each with its own state and button. A hunk the journal no
  longer holds (decided and pruned, joined into another) shows its lines
  and no button. The path's link opens the file at its first hunk. The
  card's head has Accept all for the turn's open hunks.
- **The agent.** In Reviewing, the prompt's *How to work* in a vault says:
  "{owner} reviews your changes to the files in Gamma: each stands as you
  wrote it until {owner} accepts or rejects it, and a rejected one is put
  back in the file as it was. Make each change once." A turn whose
  conversation's changes were rejected since its last turn is told where,
  `file:line` alone, in a JSON block as the selections are (`prompt.py`):
  no line of any file, so nothing of a file `documents/text.is_secret`
  names reaches the model; the agent reads the files itself.
- **Gamma closing** (`runner.shutdown`) stops the turns as today, then
  waits a few seconds for their ends, so a turn's changes so far are
  journaled and its message ended before the server exits.

### 8. Who sees and decides

As for any suggestion: a member who edits the workspace sees a page's
`file` rows and decides them from a signed-in session; a viewer and a
share link read none; a page the decider set to Reading draws them and
decides none. Reject writes into the directory of the vault's maker, as a
member's note edit there already does when the vault pulls, and only
while that maker still edits the workspace.

## Stored data and released clients

- **No migration.** `agent_changes` keeps its columns; `file` and
  `computer` are new values. vaults.db is not touched: the copy is the
  turn's memory alone.
- **The journal stays the copy's own** (`ws_backup.PRIVATE_TABLES`): no
  backup, mirror or clone carries a `file` row, and a page deleted for good
  takes its rows (`ops._purge`). A backup restored over the workspace keeps
  every open note suggestion as kept (`keep_open`), since the notes are the
  backup's now; a `file` row stays open while its page is in the restored
  copy (its lines are the disk's, which a restore leaves alone, and the
  next round settles it), and closes kept when its page is not. The decided
  `computer` rows of an account are pruned to the newest
  `KEEP_PER_CONNECTION` (500, their `token_id` `""`), none older than
  `KEEP_DAYS`.
- **A web app older than the change**, a tab left open over an upgrade,
  reads a `file` row as a tool no note draws (`changeKind` answers `""`):
  nothing drawn, nothing counted, nothing lost; the row waits for a newer
  tab. The desktop, iPad and Android shells and the extension never read
  the journal, and each serves or loads the web app of its own server.

## Tests

Backend:

- `tests/test_file_hunks.py`, the pure parts: the lossless split and
  the hunks of a CRLF file, of mixed line ends, of a last line gaining an
  end, of a byte-order mark, an insertion at the end and a deletion at the
  start, a change of line ends alone; the context cut where the next hunk
  begins; `place`'s ladder (the version it was measured on, lines moved
  down, one side's context changed, both changed with the lines standing
  once near, the lines gone, two copies with their context: the one its
  context matches most, then the nearer, two as near nowhere); the
  fold (a second turn extending a suggestion, a region put back by the
  agent dropped, a change joining two suggestions, a change splitting one,
  a co-author's turn on a suggestion closing it kept, an Editing turn on
  an open suggestion leaving it open).
- `tests/test_file_changes_disk.py`, on disk: `settle` moving a row and
  re-measuring one that did not move, closing one whose lines were edited
  kept and one whose lines were put back undone, doing nothing while the
  disk is ahead of the page's document, moving and not closing while an
  agent works, its compare-and-update against a replacement landing
  meanwhile.
- `tests/test_file_decisions.py`, on disk: `revert` writing the old lines
  with the history keeping the version before a Reject all of three
  neighbouring hunks, an executable file staying executable (POSIX), a
  save between the read and the write written back and refused, a file
  changed there since, a paused vault, a maker who is a viewer now, an
  agent at work (each 409), Undo of a kept row and Redo of an undone one,
  two Rejects of one row at once making one write.
- `tests/test_local_agents_runner.py`: a fake Codex turn
  (`tests/fake_agents/fake_codex.py` `edits`) editing a tracked `.tex` in
  Reviewing journals open rows with the turn's stamp and the message's
  `files`; in Editing, kept rows; an untracked file, a file over
  `FILE_MAX` and a stopped turn as section 2 says; a turn in an offered
  directory journals nothing; a Reject sent as a turn claims its folder,
  refused, or before the copy, which reads the file after it; a save
  between the turn's end and its journal settled; a turn stopped by
  `shutdown` journaled.
- `tests/test_agent_changes*.py` (the routes): an editor reads a page's
  `file` rows and a viewer none; an integration token's decision on one is
  403; a page set to Reading refuses one; Accept all of 600 ids.
- `tests/test_ws_backup*.py`: a restore leaves a live file page's open row
  open.

Frontend:

- `tests/noteReview.test.mjs`: a `file` row is a change of its own,
  counted by `usePageChanges`, accepted and rejected, landed on; an
  accept of 600 ids sent in two requests.
- `tests/textDiff.test.mjs`: the decorations on a CodeMirror state in
  node: the added lines' classes, the widget of an insertion and of a
  deletion at the end of the file, a change measured on another version
  not drawn.
- The browser suite's `local-agents` group
  (`tests/e2e/scenarios/localAgents.mjs`, whose work folder of the SyncTeX
  paper tracks its `.tex` sources): Reviewing, a fake Codex turn editing
  two places of `main.tex`; the code view draws two hunks and the header
  counts two; Accept one, Reject the other; the file on disk holds the
  first change and not the second; a selection across a hunk takes the
  file's text alone. Then Editing: a turn, its card's *Show the changes*
  and Undo, and the file on disk put back.

## In steps

1. **The backend:** `gamma/file_hunks.py` (the hunks, the fold, `place`),
   `gamma/file_changes.py` (the copy, `journal`, `settle`),
   `gamma/file_decisions.py` (`revert`),
   the journal's kind and source,
   `keep_open`'s file rows, the runner's copy, journal and end on
   shutdown, the message's `files`, the prompt, the routes' token rule,
   `replace_note` keeping a file's mode; its tests.
2. **The client:** the store, `textDiff.js` and the code view, the
   surface's `review`, the header, the card, the catalogs (en, zh); its
   unit tests and the browser scenario.
3. **The docs:** [dev/ai.md](../dev/ai.md#reviewing-changes),
   [dev/local_agents.md](../dev/local_agents.md),
   [dev/documents.md](../dev/documents.md) "Viewers",
   [dev/work_folders.md](../dev/work_folders.md) (Gamma writes a file to
   put a turn's change back), [dev/api.md](../dev/api.md),
   [design/ai.md](../design/ai.md) "Editing, Reviewing or Reading", the
   Help topic *Editing, reviewing and reading*.

Later, each a plan of its own:

4. **A Markdown note of a work folder.** The vault's pull of a note a turn
   changed, journaled as the agent's suggestions block by block, so the
   notes' own tracked changes draw it.
5. **Pictures and the other files.** A row of the whole file, the bytes
   before kept with it while it is open, drawn in the notes' picture
   compare; Reject writes them back.
6. **Files a turn adds, deletes or renames.**
7. **A work folder of another server:** a far turn's rows written on that
   server, a Reject carried to the computer over its channel.
8. **Compare with the last commit:** in the code view's bar where the
   folder is a git work tree on this computer, the diff against `HEAD`,
   read only, drawn by the same field without buttons. It shows what no
   turn of Gamma's made: the person's own editor, an agent in a terminal.
9. **Reading honoured by the agents:** a turn told not to change a file
   whose page its account set to Reading.

## Decided (2026-12-06)

The owner took the three recommendations:

1. **Gamma writes a work folder's file to put back a turn's change**
   (Reject, Undo, Redo). This reverses decision 3 of
   [file-explorer.md](file-explorer.md) for this one case: a review whose
   Reject cannot reject is no review, and the write is narrow.
2. **The account's mode governs files**, with no switch of their own
   (Where review lives).
3. **A hunk whose lines were edited since closes as kept**, as a note's
   suggestion does when its account types into it, one whose lines were
   put back as undone, and a co-author's turn on a suggestion takes it as
   it stands.

## Left out

The first item below describes the original agent-only design. Local
work folders now support [reviewing external edits](../dev/work_folders.md#reviewing-external-edits)
by comparing successive synced versions, including in folders without Git.

- **Changes no turn of Gamma's made** (the person's editor, an agent in a
  terminal after *Continue in a terminal*, a `git pull`): only a turn
  knows its before. Step 8 shows them against the last commit. Gamma's
  Reject does not wait for such a program, as it waits for its own
  agents; its write is atomic and refuses a save it meets (section 5).
- **The person's own saves into the same files during a turn** read as
  the agent's.
- **A turn the server could not end** (the computer lost power, the
  server was killed) journals nothing: its changes stand unreviewed, and
  its message fails at the next start, as today. Keeping the copy on disk
  for such a turn is the next step if it matters.
- **The build after a Reject.** A Reject changes the sources, not what was
  built from them: the PDF reads as built until the next build (the
  person's own, or the agent's next turn). Gamma builds nothing
  ([file-explorer.md](file-explorer.md) decision 4).
- **A turn's card on a page off screen** reads its hunks' states once, as
  a note change's row in the chat does; the page reads them again when it
  opens.
- Markdown notes, pictures and other files, files added, deleted or
  renamed, another server's work folders (steps 4 to 7). Files that are
  not UTF-8, over 1 MiB, or changed on a line past 10,000 characters (a
  long unchanged line beside a change only cuts its context). A file past
  the copy's limits is the turn's only where its review base still is
  the version the copy left out (external review on); otherwise its change
  is accounted for unreviewed. A file's ACLs and extended attributes,
  which the atomic replace does not carry (its mode it does).

## Risks

- **Writing the person's files.** Only a hunk's lines are touched, at the
  one place its exact text stands; the write is the vault's atomic replace,
  the bytes it replaced kept in the vault's history for a week, a save met
  in the moment between written back; it is refused while an agent works
  there, while the vault is paused or choosing, while its directory is not
  its own, while its maker cannot write the workspace, and on a cloud
  placeholder.
- **The copy's cost** in a large repository: bounded by `COPY_MAX` and
  `COPY_S`, the file the conversation is about and the most recently
  changed first. A copy kept from turn to turn, read again only where a
  file's stat changed, is the next step if a turn's start is slow.
- **difflib's cost**: the common head and tail set aside first, the rest
  capped by `MAX_LINES` and `FILE_MAX`. To measure on a slow disk before
  the merge.
- **A hunk closed though its lines stand**, when both sides of its
  context changed and its lines stand twice near it: it reads as kept.
  `place`'s tests pin the ladder.

## As built (steps 1 to 3)

Where the build differs from the design above:

- **`place`'s second rule is two.** Its lines with both sides of their
  context standing, once in the file; else with one side, once. Each takes
  one place or none, as the plan says of every rule.
- **An empty side of the context is no constraint**, not the file's edge:
  measured anew, a record's context is cut where a neighbouring
  suggestion's lines begin, which can leave it empty in the middle of a
  file, and an edge read there made a deletion next to another suggestion
  stand nowhere. An empty side with no context at all is a whole file's.
- **A turn's end settles its pages in its journal's transaction**, on the
  version it left, in place of `settle(done=True)`: the page's document
  names the version before the turn until the vault's round takes the new
  one, so a settle on the page's document did nothing then, and a
  suggestion whose lines the person edited just before the turn stayed
  counted.
- **The copy's lock is `file_changes`' own**, one per vault, never the
  round's (`folder_links._lock`), which a round holds while it syncs: a
  round writes no file of class `file`, so only the copy and the
  decisions' writes need to exclude each other.
- **A suggestion the turn left as it was is not written**: its hunk's
  lines are its own, so its record and its `turns` stay; `settle` measures
  it on the new version. The plan's fold would have rewritten it with the
  turn added.
- **A turn that only put a suggestion back** writes the drop with no row
  of its own; the card lists the file as changed, as before.
- **A hunk's jump is App's `pageTarget`** of kind `hunk`, not the viewer's
  `scrollRef`: a target is state, so it lands after the page opens and the
  code view's chunk mounts, which a ref set by the viewer cannot wait for.
- **One text model for a hunk on the client**, `documents/fileHunks.js`,
  which the code view and the chat's card share, so the chat never loads
  CodeMirror for a diff.
- **The card's hunk places link only while open**: a kept or undone hunk
  is not drawn in the file, so a press would land nowhere.
- **The card's head has Accept all only for several files**: with one,
  the file's own row accepts the same hunks.
- **What it shares** (after the branch review): a file's lookup and its
  placeholder check are the file editor's (`folder_links.page_file`,
  `not_in_the_cloud`), the read of a page's checked version is the text
  ranges' run's (`text_anchors.version_bytes`), the strict UTF-8 rule is
  `documents/text.decode`'s, the noop rule of an undo is the journal's
  (`agent_changes.noop`), the card's Accept all is a reply's
  (`AcceptAll`), and the tints are tokens (`tokens.css` `--diff-*`). A
  replacement with open file rows still reads its version twice, once for
  the ranges and once for the hunks.
- **The browser step learned two things of the app as it is**: the vault
  takes a file written less than `gamma_sync.SETTLE_S` ago at a later
  round, so the page is opened once its document names the turn's bytes
  (before, it names bytes the disk no longer holds, a 404); and a work
  folder's file opens with its chat shown, whose panel comes with its lazy
  chunk, so the scenario's `openChat`, which toggles the chat, waits for it
  first.
- **Not built of step 3**: the Help topic *Editing, reviewing and reading*
  is unchanged (still true; its clip is the notes').
- **The code view draws a hunk in the text as Overleaf does** (2026-12-14,
  in place of "draws it as git does" above): what came marked green where
  it is, what went struck in red at the place it went, whole lines as
  struck rows between the lines, no line tinted; the chat's card draws the
  same rows. Since the round below this is the default layout, "In the
  text", beside a git-style "Line by line". Overleaf's editor marks an insertion over the live text and a
  deletion as a bar, its deleted text only in the review panel's card
  (`source-editor/extensions/ranges.ts`); its history view, which Gamma
  follows for what went, shows the deleted text struck in place
  (`history/extensions/highlights.ts`). Gamma's code view has no per-change
  panel, so a bar alone would hide what went. The mechanics are
  [dev/documents.md](../dev/documents.md) "An agent's changes to the file".

Tests: `backend/tests/test_file_hunks.py` (the pure parts),
`test_file_changes_disk.py` (a work folder on disk: the journal and what
it leaves out, settle through the vault's round and not before it, a turn
of the stand-in Codex and what its next turn is told, one Gamma's closing
stops, a backup restored over the workspace) and `test_file_decisions.py`
(every decision through the API, a byte-order mark and CRLF kept, two
Rejects at once);
`frontend/tests/textDiff.test.mjs`, `textMarks.test.mjs` (a selection's
end in a hunk's removed lines), `noteReview.test.mjs` (a hunk a change of
its own, Accept of 600 ids in two requests, one whose second part fails)
and `computerChat.test.mjs` (`turnChanges`' `reviewed`); the browser
suite's `local-agents` group, its step "in Reviewing a turn's edits of
main.tex are suggestions its code view draws as a diff" (the header's
count and Next, Reading, Accept and Reject, the card's Show the changes
and Undo).

## Live review, line by line, undoable decisions (2026-12-14)

Asked 2026-12-14, of a work folder's text file in the code view: draw the
review while typing in Reviewing; offer a git-style line diff beside the
Overleaf drawing; let Accept and Reject be undone (Ctrl+Z, the editor's
own Undo, and a notice with Undo); and fix Next and Previous, which
skipped or stalled. Built as decided; the mechanics are
[dev/ai.md](../dev/ai.md#reviewing-changes) and
[dev/documents.md](../dev/documents.md) "An agent's changes to the file".

- **The live drawing is the client's alone.** The reader's unsaved
  typing is drawn as their suggestion, each edit with its head and
  buttons, from the session's base and the rows measured on it
  (`documents/pendingEdits.js`, `viewers/pendingDiff.js`). How it joins
  other suggestions waits for the save, as before: predicting the
  server's fold on the client was dropped. So a press on it saves first
  and decides what the save made of the edit, matched by its lines'
  contents (`sameEdit`), the reader's own, on the saved version; a match
  by line overlap was dropped (a merge with a neighbour, a deletion's
  seam, another author's identical save would each decide the wrong row),
  and so was a server receipt of the rows a save made (a protocol change
  for a race the match already refuses). ✗ before anything is sent is the
  editor's own revert, no request.
- **Undo reopens by stamp.** Each Accept and Reject answers the time it
  wrote, and `{decision: "reopen", stamp}` is a compare-and-set on it, so
  only the decider's own decision, untouched since, is undone. A Reject
  of a file keeps its exact splice so its Undo writes the same bytes
  back. The tab keeps one decision log per page, which the keys and the
  notice share, ordered against the file's and the notes' typing by their
  history depths rather than markers in either history.
- **One review cursor per page** (`chat/reviewOrder.js`), which the
  header steps from, set by every landing and by the caret; a decided
  suggestion steps by its place, so none is skipped. The code view's
  strip steps through the heads its view draws, from its own last landing
  or the caret (`viewers/useHeadSteps.js`).
- **The layout is a preference** (`fileDiffLayout`, "In the text" or
  "Line by line"), account-wide, which the code view, its strip and the
  chat's card follow.

GPT-6.3 Astra reviewed the plan (69 findings). Its findings on the live
fold and reopen safety cut the client fold and narrowed Undo to the stamp
of one's own decision; it also led to a check on Redo of a deletion (it
deleted a changed subtree unchecked), no Undo for a forced Reject, and
prune measured from the decision. Declined: a client fold, the
large-file fix and predictions that the cut fold made moot.

Deferred: the large-file "island" bug. In a file near 1 MiB,
`file_hunks.hunks` collapses the middle into one hunk past
`MAX_LINES` / `MAX_HUNKS`, so every Reviewing save there is refused `untrackable`. Its
fix needs a bounded partition and a per-turn budget, a change of its own.

## Review

GPT-6 Astra (`codex exec -m gpt-6-astra`, read-only, xhigh) read the first
version of this plan on 2026-12-06 and raised 34 findings. Each was checked
against the code.

Changed the plan:

- A save between a Reject's read and its rename was overwritten: the bytes
  replaced are now compared with those read, and written back when they
  differ (section 5).
- A crash between a Reject's write and its state left a row open with its
  lines put back: `settle` closes such a row undone (section 4).
- `at_work` alone let a turn start during a Reject: the copy and every
  write of a decision take one lock per vault, `at_work` asked under it
  (sections 1 and 5).
- A Reject could write a vault whose maker no longer edits the workspace,
  which its rounds then refuse: `check_vault` (with `may_edit`) refuses it
  (section 5).
- `place` could revert the wrong copy of a stanza: each rule takes one
  place or none (section 4).
- Folding across accounts put a co-author's work under another's name and
  rejected both: a fold is the account's own, and another account's
  suggestion the turn met closes kept (section 3).
- A fold reused ids and lost the turns' history: `turns` is a list, a
  kept row never folds, a split keeps the id on its first part (section
  3); a card shows a hunk the journal no longer holds without a button
  (section 7).
- `settle` left an unmoved row's old `hash`, so the viewer stopped drawing
  it: every row is measured for each new version; its write is a
  compare-and-update (section 4).
- The turn's own end read as an agent at work: `journal` settles with
  `done` (section 4).
- `split_lines` drops line ends: the hunks use a lossless split, and
  `split_lines` only numbers (section 2).
- Stat-only discovery missed changes past the snapshot's limits or with a
  coarse time: each copied file is compared on its own stat, racy ones by
  their bytes (section 2).
- The file's format came from its name alone: it is the page's stored
  format (section 1).
- The note writer drops a file's mode: `replace_note` copies it (section
  5).
- A restore kept every open file row though the disk was untouched: a
  file row of a live page stays open (Stored data).
- The rejected changes told to the next turn could carry a secret file's
  lines: they are told by place alone (section 7).
- Accept all of more than 500 ids failed: the store sends them in parts
  (sections 5 and 7).
- One large turn could prune its own rows: a turn journals at most 500
  (section 2).
- A Reject all stored a history entry per hunk: the history's own rule
  keeps the version before the burst (section 5).
- The message's copy of the hunks was unbounded: 64 KB a message (section
  7).
- A card had no state for a file partly kept and partly undone: it counts
  each state and lists each hunk with its own (section 7).
- The note conflict's force button would show for a file: file refusals
  have their own kinds, none forceable (sections 5 and 7).
- A hunk on a line the view cuts could not be read: such a hunk is not
  journaled (section 2).
- Removed lines could enter a selection: they are `user-select: none` and
  the tip reads the file's text alone (section 6).
- Gamma closing could cut a turn's end: `shutdown` waits for it (section
  7).
- Reuse taken: `diffIndices` for the words, App's `review` through the
  surface, `text_anchors.relocate`'s compare-and-update, `check_vault` and
  `vault_disk.moved` / `racy`.

Declined:

- A durable copy for a turn the server could not end (the crash case of
  finding 3): Gamma closing is handled; a killed server leaves the changes
  on disk unreviewed and the turn failed, as today (Left out).
- A lease shared with *Continue in a terminal* (finding 5): that session
  is the person's own program, as their editor is; the atomic write and its
  check of what it replaced cover a save it meets.
- A reservation ordering Accept, Reading and a restore against a Reject
  (finding 6): the file is what the state says, so a Reject's state
  stands; Reading is checked under the file lock (section 5).
- A revision sent with a Reject to tell it from an Undo (finding 7): the
  notes' suggestions decide the change as it stands too, redrawn on every
  nudge; the file rows follow them.
- A file identity beyond the page (finding 9): the plan resolves the file
  by its page through the vault's rows, wherever it moved; `path` only
  names it in the card (section 2).
- A viewer reading their own row's lines (finding 22): a viewer reads the
  workspace's files.
- Fresh states for cards of pages off screen (finding 27), capability
  negotiation for an old tab (finding 31), a rebuild after a Reject
  (finding 34): as the notes' rows, a tab's next load, and Gamma building
  nothing (Left out).
- `ai_revert`'s three-way merge for the inverse (Reuse): it needs the
  whole version the change was measured on, which the row does not keep;
  a hunk's lines and context are its inverse.
