# Who made a block or drew a stroke: what mature systems record, and why Gamma keeps the name on the thing

Survey 2026-12, for issue 197 ("Drawn by" and the original date and time
on a selected stroke) and the request that one mechanism cover every
block: notes, highlights, text boxes, pictures, sheets, pages, drawing
groups, and every stroke inside a group. The rule it led to is
[design/blocks.md](../design/blocks.md) "Who made a block" and
[design/reading.md](../design/reading.md#handwriting); the mechanics are
[dev/block_centric.md](../dev/block_centric.md) "Who made a block" and
[dev/handwriting.md](../dev/handwriting.md#who-drew-a-stroke).

Sources are official documentation, specifications, API schemas and
source code. Each claim is tagged **[verified]** when a primary source
states it or its code shows it, and **[inferred]** when it is a reading
of names or behaviour, or comes from a secondary source such as a
community thread. A fact-check pass went over every claim: what it could
not support is left out, and the four claims it refuted appear here only
in their corrected form.

## What mature systems record

### One small record on the object

- **Per object, strokes included.** Miro gives every board item, each
  freehand pen stroke included, read-only `createdBy`, `modifiedBy`,
  `createdAt` and `modifiedAt`. Its Web SDK lists strokes as
  "unsupported" items and still exposes the four fields
  (https://developers.miro.com/docs/unsupported_unsupported-1). The REST
  item model holds `createdBy` and `modifiedBy` as `{id, type:'user'}`,
  ids only (https://developers.miro.com/reference/rest-api-item-model).
  **[verified]**
- **Mural** requires `createdBy` and `createdOn` on every widget, and
  adds `updatedBy` ("the collaborator who last updated the widget") and
  `contentEditedBy` ("who last edited content on the widget"). Each is a
  member `{id, firstName, lastName}` or a visitor `{id, alias}`
  (https://developers.mural.co/public/reference/getmuralwidget). Mural
  has no drawing or ink widget type. **[verified]**
- **Notion** blocks, pages and rows carry `created_by`, `created_time`,
  `last_edited_by` and `last_edited_time`. The `*_by` fields hold ids
  only (https://developers.notion.com/reference/block), and API writes
  must leave them out: "Notion sets this read-only value"
  (https://developers.notion.com/reference/page-property-values). Times
  have been rounded down to the minute since 1 July 2021. **[verified]**
- **Confluence** stores `authorId`, "the account ID of the user who
  created this page originally", and no request body in its spec can
  set it. Each version has its own `authorId`
  (https://dac-static.atlassian.com/cloud/confluence/openapi-v2.v3.json).
  **[verified]**
- **Excalidraw** records no author, but its `created` time is write-once
  in the types ("Preserved for this element's lifetime, including edits
  and undo/redo… Duplicating an element starts a new lifetime")
  (https://raw.githubusercontent.com/excalidraw/excalidraw/master/packages/element/src/types.ts).
  **[verified]**
- **The counter-examples attribute a whole drawing.** Craft's drawing is
  one block with block-level metadata only, and no per-stroke data
  (https://connect.craft.do/api-docs/documents/). A PDF Ink annotation's
  `/InkList` holds many paths under one `/T` and one `/CreationDate`.
  **[verified]**
- **A write-once creator sits beside a mutable last editor** almost
  everywhere: Notion, Miro, Zotero, Nutrient, Linear, Confluence, git's
  author and committer, and OneNote's `AuthorOriginal` and
  `AuthorMostRecent`
  (https://learn.microsoft.com/en-us/openspecs/office_file_formats/ms-one/d47760a6-6f1f-4fd5-b2ad-a51fe5a72c21).
  OneNote's two fields point at a shared author record that holds only a
  name string, with no account id. **[verified]**

### Who writes it

- **The server, from the session.** Nutrient's `createdBy` is "assigned
  by Document Engine from the authenticated session, so a client cannot
  cause a different author to be recorded", and a value set locally "is
  not serialized"; its client-set `creatorName` "can easily be spoofed"
  (https://www.nutrient.io/api/web/classes/NutrientViewer.Annotations.StampAnnotation.html).
  Zotero's dataserver sets `createdByUserID` from the authenticated user
  on insert (https://github.com/zotero/dataserver/blob/master/model/Item.inc.php).
  Linear's create inputs have no `creatorId`
  (https://raw.githubusercontent.com/linear/linear/master/packages/sdk/src/schema.graphql).
  Zero's example says "User cannot control ctx.userID, so this enforces
  authorship of created issue" (https://zero.rocicorp.dev/docs/mutators).
  **[verified]**
- **Fluid** takes the user from the server's quorum and the time from the
  sequenced message, not from the editor
  (https://raw.githubusercontent.com/microsoft/FluidFramework/main/packages/framework/attributor/src/attributor.ts).
  Y/hub stamps the connection's authenticated user id, and anonymous
  callers cannot write because "attributions carry the userid"
  (https://github.com/yjs/yhub/blob/master/src/y-utils.js). **[verified]**
- **The client stamps, the server checks.** Etherpad's client stamps its
  own id, and the server rejects insert and delete ops that name another
  author; delete ops are checked because their attributes would enter the
  pad's pool and let a fabricated author past the next rule. Attribute
  changes may name another author only if that author is already in the
  pool, so undoing "clear authorship" works
  (https://raw.githubusercontent.com/ether/etherpad-lite/develop/src/node/handler/PadMessageHandler.ts).
  Replicache warns to verify that a pushed client id belongs to the user,
  "if not… a user could push mutations on behalf of another user".
  **[verified]**
- **Client claims can be forged.** PDF `/T` "shall identify the user who
  added the annotation" and nothing authenticates it **[inferred]**.
  Acrobat's `annot.author` is read/write, and Word's user name can be
  anything the user types. Yjs v13's PermanentUserData lets any writer
  claim any user
  (https://raw.githubusercontent.com/yjs/yjs/v13/src/utils/PermanentUserData.js).
  tldraw stamps on the client and warns to stamp only `source ===
  'user'` changes, "so in a multiplayer document you don't overwrite the
  real author with the local user" (https://tldraw.dev/sdk-features/attribution).
  **[verified]**

### Attribution derived from history loses it

- **Google Docs** stores no author on a text run; "Show editors" derives
  it from the revision log. Revisions "may be merged", owners can delete
  versions, and named versions are capped at 40 per document and 15 per
  spreadsheet (https://developers.google.com/workspace/drive/api/guides/manage-revisions).
  Restoring a Sheets version "clears the cell-by-cell edit history".
  **[verified]**
- **Retention.** Notion's version history "won't capture every single
  change" below Enterprise
  (https://www.notion.com/help/duplicate-delete-and-restore-content).
  Miro's Activity keeps only the latest change per object, records no
  moves and keeps 90 days
  (https://help.miro.com/hc/en-us/articles/360017730913-Board-history-activity).
  **[verified]**
- **Engines.** Fluid's attribution is off unless a container opts in, a
  runtime without the attributor "may lose" it, and the API is alpha.
  Etherpad's compaction loses who and when per revision, while the
  per-character authors survive because they sit on the content.
  Y/hub keeps its attributions in a side table beside a second,
  non-garbage-collected copy of every document. **[verified]**

### Time

- **Server clocks.** Etherpad writes each revision's timestamp from the
  server's `Date.now()`, and characters carry no time. Y/hub's times are
  stream time ("It says who, never when") **[verified]**, so an offline
  edit gets the time it synced **[inferred]**.
- **Client clocks are advisory.** Excalidraw's `created` is "not an
  ordering clock". Automerge's time is optional, and its spec and its JS
  docs disagree on the unit. Replicache's mutation timestamp is "not
  currently used by the protocol". **[verified]**
- **Linear** accepts an earlier `createdAt` only "for imported issues.
  Must be in the past". Word later added `w16du:dateUtc` to make its
  revision times explicitly UTC. **[verified]**

### Moves, restyles and pieces

- **A move keeps the id.** tldraw's `moveShapesToPage` keeps ids: "it's
  not a duplicate and the hook must not run". Figma stores the parent
  link and position as one property, and rejected delete-and-recreate
  because "concurrent edits would be dropped"
  (https://www.figma.com/blog/how-figmas-multiplayer-technology-works/).
  **[verified]**
- **A move made of a delete and an insert credits the mover.** Etherpad
  re-stamps inserted text to whoever pastes it **[verified]**; Yjs has no
  move op **[verified]**, so the mover is credited, as in Fluid
  **[inferred]**.
- **A restyle never changes who made it.** Etherpad adds only the style
  attribute; Peritext keeps formatting as separate ops
  (https://www.inkandswitch.com/peritext/); Fluid's insert-only policy and
  Y/hub's separate format attribution leave the inserter alone; Word
  records a restyle in `rPrChange` without touching the insertion's
  author. **[verified]**
- **An edit keeps the creator.** In FigJam, editing a sticky's existing
  text keeps its author; only clearing all the text, or typing into an
  empty note, re-stamps it
  (https://help.figma.com/hc/en-us/articles/1500004414322-Sticky-notes-in-FigJam).
  **[verified]**
- **Nobody documents how a partial erase attributes its pieces.**
  tldraw's and Excalidraw's erasers delete whole shapes
  (https://raw.githubusercontent.com/tldraw/tldraw/main/packages/tldraw/src/lib/tools/EraserTool/childStates/Erasing.ts).
  Microsoft Whiteboard, Lucidspark and Zoom have pixel erasers whose
  attribution is not documented. **[verified]**
- **Split.** In Notion, Enter creates a new block **[verified]** whose
  creator is presumably the splitter; Backspace-merge loses the second
  block's creator **[inferred]**.

### Copies

- **The evidence is split.** The copier is credited in tldraw (its note
  re-stamps a copy to the duplicator "so we don't forge the original
  author's identity"), Excalidraw (a new lifetime), Etherpad (pasted
  text is re-stamped), Fluid (the submitter), Peritext ("Insert
  operations are generated when the user types or pastes") and Zotero
  (`copyChildItems` makes the copier the creator and freezes another
  user's name into `annotationAuthorName`). In a 2024 Lucid poll, users
  were "fairly unanimous" that the copier should be credited.
  **[verified]**
- **The original is kept** by Nutrient's page and document duplicates
  (https://www.nutrient.io/guides/web/instant-synchronization/permissions/content-ownership/)
  and by Dropbox Paper for content copied from another Paper doc, whose
  help warns that the name shown "might not be the original writer"
  (https://help.dropbox.com/view-edit/doc-collaboration). **[verified]**
  FigJam and Miro stickies keep it too, and facilitators exploit that by
  pre-making stacks of stickies. **[inferred]**
- **Cut and paste that keeps ids is a move**, by tldraw's `preserveIds`
  rule. One that mints ids is a copy. **[verified]**

### Undo and restore

- **The original record comes back.** When a key in Zotero's delete log
  is created again, the server restores its previous `createdByUserID`
  and records the restorer as last modifier. Miro's restored objects
  "reappear… exactly where they were". In Figma the client that undoes a
  delete is "responsible for restoring all properties". Notion's trash
  flips `in_trash` on the same record. **[verified]**
- **The undoer is credited** by Yjs, whose redo creates a new item under
  the undoer's client id, and by Y/hub's rollback and Liveblocks'
  restore, which are new changes by the restorer. **[verified]**

### Identity

- **Ids, resolved when shown.** Notion, Miro, Linear, Zotero and Y/hub
  store ids. Confluence references a user key, so renames and
  anonymisation "apply everywhere". Apryse advises storing a user id as
  the author because "otherwise, you would have to update the XFDF data
  for every annotation… anytime the username changes"
  (https://docs.apryse.com/web/guides/annotation/annotationmanager/permissions).
  **[verified]**
- **Frozen names go stale.** PDF `/T`, Word's `w:author`, FigJam's
  `authorName` and OneNote's author record are names. Word 2013 and later
  can keep an id beside the name in a people part, not on each revision
  (https://learn.microsoft.com/en-us/openspecs/office_standards/ms-docx/decfeb01-8545-446a-974d-be3c5656ed85).
  Graph's cached `displayName` "might not always be available or up to
  date" (https://learn.microsoft.com/en-us/graph/api/resources/identity?view=graph-rest-1.0).
  **[verified]**
- **An id plus a name that travels.** tldraw's clipboard and `.tldr`
  files carry the referenced user records, and names resolve live with
  the stored record as fallback. Etherpad's `.etherpad` file carries its
  author table. Zotero freezes `annotationAuthorName` and flags whether a
  name came from the account. Mural's sticky names follow a rename
  automatically. **[verified]**
- **A deleted account gets a placeholder and its content stays.** Notion
  shows "Deleted User"
  (https://www.notion.com/help/managed-users-dashboard), Confluence Cloud
  "Former user", Confluence Data Center a stable alias such as
  "user-38782" while keeping the user row
  (https://confluence.atlassian.com/confkb/how-to-rename-the-user-unknown-user-as-the-content-creator-caused-by-user-deletion-740001947.html),
  Teams "Unknown User", Slack `@deactivateduser`, GitHub "ghost", and
  Mural "Former collaborator" for an unknown original editor.
  **[verified]**
- **Deleted is not unknown.** Linear and Nutrient null the field, which
  makes a deleted account indistinguishable from "never recorded"; Drive
  Activity keeps `deletedUser` apart from `unknownUser`
  (https://developers.google.com/workspace/drive/activity/v2/reference/rest/v2/activity/user).
  On SQLite, `REPLACE` on a users row fires `ON DELETE SET NULL` on rows
  that reference it, which `INSERT … ON CONFLICT DO UPDATE` does not
  (https://www.sqlite.org/lang_conflict.html; checked on SQLite 3.53.2).
  **[verified]**

### Guests, agents and imports

- **Guests are labelled, not identified.** A Mural visitor is `{id,
  alias}` and shows its entered name or "Visiting Fox"; a Miro visitor
  reads "visitor" or a random name such as "Visiting Inventor"; people on
  a no-sign-in Office link appear as "Guest". Google's anonymous animals
  are presence only (https://support.google.com/docs/answer/2494888).
  Lucidspark "doesn't track which Guest Collaborator made which changes".
  **[verified]**
- **Agents are named with the person they act for.** Confluence shows
  "[Agent] with [Human]"
  (https://support.atlassian.com/confluence-cloud/docs/agentic-attribution-in-confluence/).
  Copilot content is "clearly marked with the Copilot name and icon,
  along with the name of the person who prompted it". GitHub shows the
  user's avatar with the app's badge, and Linear "User (via
  Application)". Miro credits "Miro AI" and keeps a "Last AI edit" time
  that survives later human edits
  (https://help.miro.com/hc/en-us/articles/37946304349714-Miro-AI-attribution-and-transparency).
  Figma is the negative example: "the note doesn't show the agent as its
  author". **[verified]**
- **Imports are claims, or nothing.** Zotero imports a PDF's own
  annotations as read-only external items that keep `/T` as
  `authorName`. Nutrient makes every creator null on upload, and its
  Instant JSON import "doesn't assign ownership". Y/hub credits the
  importer and tags the content `source:import`. An Etherpad import gives
  inserts without an author to the system author, never to the importer.
  Notion says imported system dates "look wrong… expected", and shows
  other people's Google Docs comments as "Notion importer"
  (https://www.notion.com/help/import-data-into-notion). GitHub's
  importer creates "mannequins" a person can later claim. **[verified]**

### PDF annotations

- **`/T` is a display name, one per annotation.** It "shall identify the
  user who added the annotation"; every path in an Ink annotation shares
  it; `/NM` is unique only among the annotations on its page; there is
  no user-id key and no last-modified-by key
  (https://opensource.adobe.com/dc-acrobat-sdk-docs/pdfstandards/PDF32000_2008.pdf).
  **[verified]**
- **Readers treat it as a claim.** Acrobat lets a user retype the author
  in Properties. Zotero writes `/T` from `annotationAuthorName`, else the
  creator's current name. Apryse's export that turns ids into names
  cannot be undone. **[verified]**

### Display

- **On selection or click.** In Copilot Pages, selecting text shows an
  avatar "if author information is available", "+N" for further
  contributors, and selecting the avatar shows the date and time
  (https://support.microsoft.com/en-us/microsoft-365-copilot/identify-authors-in-microsoft-365-copilot-pages).
  Loop shows who wrote what "when you click or tap any part". Miro's Info
  and Mural's Show info work on one object. Google's "Show editors" on a
  range lists each editor with their latest edit. **[verified]**
- **Mixed selections.** No product documents a summary for a selection
  of objects with mixed authors. Y/hub's activity reports a deduplicated
  `by` list with null for no recorded author. **[verified]**
- **"You".** Google marks the viewer's own posts (`PostAuthor.me`) and
  Drive its own actions (`isCurrentUser`). **[verified]**

### Publication and privacy

- **Published copies leave authors out.** Coda's copy can leave out
  "comments, suggestions, and page authors", and copies of published
  docs purge them automatically
  (https://help.superhuman.com/hc/en-us/articles/46210119177741-Copy-pages-and-entire-docs).
  Lucidspark's help says "Showing authors is not available on published
  documents". **[verified]**
- **Erasure** is a separate act. Etherpad's `anonymizeAuthor` nulls the
  name and leaves content and revisions intact; Slack keeps a deleted
  profile's messages; Word's Document Inspector strips names on save.
  Automerge never truncates history, and Upwelling notes there is "no way
  to excise names". **[verified]**
- **No opt-out.** None of the products examined lets a person hide their
  creator credit from collaborators outside an anonymity mode, and Miro
  calls its private mode "not a data protection feature". **[verified]**

## What Gamma had

Checked against the code in December 2026, before this was built.

- **A block row stored no author.** An insert writes `created_at` and
  `updated_at` as the batch's server time. The writer was recorded only
  in the op log, which keeps 300 rows, 24 hours or 2 MB per page, and in
  `page_changes`, which keeps the last writer of each page. `created_at`
  is reset by every re-insert. None of these could say who made a block.
- **The agent stamp was the precedent, with holes.** An agent's block
  carries `properties.agent = {id, name, on?, for, owner?}`. `agent` was
  the one server key, stripped by `client_ops` at `POST /pages/{id}/ops`
  only: the REST block routes let a session write it. A deleted block's
  stamp is kept with its text in `agent_stamps` and returns when the same
  id is inserted with the same text.
- **Properties are the only data that reaches every copy path**: the op
  echo, catch-up, the mirror, the Gamma export, and backup merge and
  replace.
- **A drawing group is one content-addressed `gamma-ink` v2 file.** On
  pagehide the save can land before the file. The upload route parses
  every file; a later save read the file again only to merge, and a save
  naming a file the workspace did not hold was stored and read as empty.
- **Stroke ids are unique per file only.** A partial erase cuts a stroke
  into new ids that name their root in `from`. Duplicate, paste and
  cut-paste minted new ids and kept the original's `t0`. Merge into note
  and New note keep ids. Every edit helper keeps a stroke's unknown keys.
  An unknown key makes a released client show "Some handwriting here
  comes from a newer Gamma" once per page visit.
- **Groups mix authors** through Merge into note, New note, another
  person's erase, move or restyle, an undo by someone else, and a block
  Duplicate that shares the file.
- **Identity.** An account id is never reused; a username is unique.
  Account ids differ between a clone and its origin, which share pages.
  Mentions and the agent stamp's `for` store a username.

## The design Gamma took

- **The name lives on the thing.** A block gets `properties.made = {by,
  at}`; a stroke gets `by` in its group's file. Miro, Mural and Notion
  keep the record on the object, and every history-derived scheme above
  loses it. Properties and the ink file are what every copy path already
  carries, so the mirror, exports and backups needed no code.
- **A block's record is the server's, written once.** The op path writes
  it on insert from the authenticated writer; `client_ops` drops `made`
  from every person's insert and set, removals included, at every route
  that takes or builds ops (Nutrient's, Zotero's and Linear's rule;
  Etherpad checks its deletes too because one unchecked path lets a
  forged author in). Only the mirror's batch, which copies blocks whole,
  keeps it.
- **A stroke's name is the client's claim, checked by the server**
  (Etherpad's model). Every edit helper in the ink code already carries a
  stroke's keys, so a move, resize, recolour, restyle, a partial erase's
  pieces, undo, New note and Merge into note keep the author with no new
  code, where a record beside the strokes (a list on the group, a side
  table) would have to follow each of those by hand. The server checks
  each write against what it knows: a stroke the group holds keeps its
  author, a piece its root's, a stroke seen going into or out of a group
  the author it was seen with (pages.db `stroke_authors`, for moves
  between groups and undo), and a new stroke may claim only its writer's
  own name. A stroke that claims no one stays no one's, and the writer's
  base file lends no names. A file a group here holds, or the one a
  deleted block held, is taken as it is by an insert that names it (a
  copy, an undo). A wrong claim is corrected in a copy of the file, which
  the client adopts as it adopts a merge.
- **A move keeps the author; a copy is the copier's.** Within a group a
  move keeps the id, as in tldraw and Figma. A cut's first paste is a
  move. A duplicate or paste is a new stroke, drawn by the copier, now:
  tldraw re-stamps "so we don't forge the original author's identity",
  Lucid's users asked for it, and keeping the original on a paste would
  let any editor credit work to anyone.
- **Undo brings back the first record.** A deleted block's `made` is
  kept by its id (`made_stamps`, seven days, as `agent_stamps`), and any
  return of the id takes it, whatever its text: the record says who made
  the block, not who wrote its words. A block that had none gets none.
  Strokes that come back are in the ledger (a group deleted whole
  records its strokes leaving with it), or in the file the deleted group
  held. Yjs's redo, which credits the undoer, is the behaviour avoided.
- **The block's time is the server's**, when the record was first
  written. A stroke's time is its `t0`, the drawing device's clock, which
  the replay already reads; a copy takes a fresh one.
- **A name, not an account id.** A clone and its origin share strokes but
  not accounts, so a record names the username, as mentions do; a clone's
  owner writes as the name the origin knows them by. A share-link visitor
  is `link:<name>`, shown "Sam (via link)", since a link's name is a
  label, not an identity.
- **Old data reads Unknown and is never backfilled**, as Excalidraw keeps
  legacy values null, Copilot shows an author only "if author information
  is available" and Figma's pre-2022 stamps return null. tldraw's
  example, which credits unattributed shapes to whoever loads the
  document, is the anti-pattern.
- **Display on selection, never on hover.** Selecting strokes shows
  "Drawn by alice · Dec 3, 2026, 14:05" under the ink menu, the authors
  by count for several, and the group's Properties shows the same for a
  reader. Every block's Properties shows *Made by*.

## What Gamma declined

- **Attribution per op or per character** (Fluid, Y/hub, Etherpad,
  Yjs's PermanentUserData). It needs a side store, retained history and a
  renderer, and Gamma's strokes and blocks are atomic.
- **Deriving authors from the op log or history.** Gamma's log is
  bounded by design, and Google, Notion and Etherpad show how merging and
  retention lose what was derived.
- **A record beside the strokes** (a list of stroke ids per author on
  the group, or a table keyed by stroke). It was the first design: no
  client claim, no released-client notice. It lost because every move of
  strokes between groups, every piece and every undo would need code to
  keep it in step, on both sides of a mirror, where the key on the stroke
  is carried by code that exists.
- **An account id plus a name snapshot.** Ids do not travel between a
  clone and its origin; a rename keeps the old name in records, as
  mentions do.
- **A copy keeping the original author** (Nutrient, Dropbox Paper,
  sticky products). Users call it a bug where it happens, and it forges.
  A Duplicate of a whole note shares its drawing's file, so those strokes
  keep their drawers while the note is the copier's.
- **A last-edited-by.** The issue asks for who made a thing.
- **Display toggles and an anonymity mode.** A toggle is cosmetic
  (FigJam, OneNote), and anonymity has to be decided when content is
  written (Mural, Miro), which is a feature of its own.
- **A ledger that vouches for shapes.** The ledger knows a stroke by its
  id. A crafted write that reuses one for a new shape credits the person
  who drew that id here. Keying the ledger to the geometry, or to the
  group that holds the stroke, would break the moves and copies that keep
  an author. The app's own writers give each stroke they draw an id of its
  own (an agent's drawing too), so they never send such a write.
- **Recording at every import.** An import or a backup's merge writes
  rows and files directly, by many paths. Their strokes reach the ledger
  the first time a check sees them leave a group (or the group is
  deleted), and a copy or an undo of their group takes its file as it is.
- **Namespacing names from a publication's share host.** A name written
  there (a visitor's cloud username) comes back to the publishing server
  bare and reads as the account here with that name, if any, as a
  mention does. Prefixing names by where they were written is a change to
  every name the records hold, for a case that needs edit access to a
  publication and a matching username.
- **Left for later**: one PDF `/T` per author on export (ink annotations
  are signed by the exporter today), reading an imported PDF's `/T` as a
  claim, naming people in the highlight tooltip, and a colour-by-author
  view.
