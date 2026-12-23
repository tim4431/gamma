# Synced folders: the architecture

For a repository on GitHub.com see [GitHub folders](github_folders.md). They use the same work-folder and text editing rules, with an explicit pull or commit to a branch. This page describes the computer-backed case.

A synced folder keeps a directory on a computer and a folder of a Gamma
workspace in step. The folder can live on the computer's own Gamma server
or on another one, such as a NAS. Anyone who edits the workspace can edit a
source file like `main.tex` in the browser, even while the computer is off.
When the disk and the browser both changed a file, the computer merges the
two, and a clash becomes a suggestion to accept or reject.

This page is the map. The mechanics are in [Synced vaults](synced_vaults.md)
and [Work folders](work_folders.md). The survey behind the choices is in
[Editing a synced folder's source files on any server](../research/remote-source-editing.md).

## Contents

- [The one rule](#the-one-rule)
- [Two kinds of folder](#two-kinds-of-folder)
- [Where the state lives](#where-the-state-lives)
- [Adding a folder](#adding-a-folder)
- [A round](#a-round)
- [When both sides changed a file](#when-both-sides-changed-a-file)
- [Unticking and ticking a file again](#unticking-and-ticking-a-file-again)
- [Editing in the browser](#editing-in-the-browser)
- [Who may write](#who-may-write)
- [How a wake reaches a computer](#how-a-wake-reaches-a-computer)
- [When things go wrong](#when-things-go-wrong)
- [Older parts](#older-parts)
- [Code map](#code-map)
- [Known limits](#known-limits)

## The one rule

> The **server** keeps what is saved. The **computer** keeps the paths and
> the merge base, and does every merge.

```mermaid
flowchart LR
  accTitle: Who takes part in a synced folder
  accDescr: On the computer, the desktop app starts a local Gamma server, the host, which keeps the link and reads and writes the directory. The folder's server holds the saved files. Browsers edit through that server. The host talks to the folder's server over HTTP, and the server wakes the host through a channel the host opens.
  browser["Browser tabs"]
  subgraph server["The folder's server<br/>this computer's or a NAS"]
    api["Folder, pages, saved files,<br/>suggestions, change feed"]
  end
  subgraph computer["The computer"]
    host["Host: the local Gamma server<br/>links, merge bases, rounds"]
    dir[("The directory<br/>main.tex, figures, notes")]
    app["Desktop app<br/>pickers, dialogs, tokens"]
  end
  browser <-->|"read and<br/>save text"| api
  api <-->|"HTTP: reads and<br/>compare-and-set writes"| host
  api -.->|"wake: files changed"| host
  host <-->|"scan, read,<br/>write"| dir
  app -->|"creates links,<br/>hands over a token"| host
```

What follows from the rule:

- **The server never merges.** Where a file has two copies, every save
  names the version it started from, and a stale save gets `409` with the
  current one. A computer that was off for a week catches up with one
  three-way merge.
- **Paths never leave the computer.** The server knows folder ids, never
  paths. The dialog that lists the directory is always the host's own page.
- **Nothing is lost silently.** Whatever a sync replaces goes to the
  computer's vault history first.
- **Wakes are hints.** If a wake is lost, the 60-second poll finds the
  change.
- **The editor knows only "text".** How `.tex` or `.py` is shown is one row
  of `editorProfiles.js`. Everything else treats all text the same.

## Two kinds of folder

```mermaid
flowchart TB
  accTitle: Where a source file's bytes live
  accDescr: In a folder on the computer's own server there is one copy, the file on disk, which the page reads in place. In a folder on another server the server stores the document and the disk holds a working copy; the host merges the two against a base.
  subgraph own["A folder on the computer's own server"]
    direction LR
    f1[("main.tex on disk")] ---|"the page reads it in place"| p1["Page"]
  end
  subgraph other["A folder on another server"]
    direction LR
    f2[("main.tex on disk<br/>a working copy")] <-->|"the host merges<br/>against a base"| p2["Page with its<br/>stored document"]
  end
```

| | Own server | Another server |
|---|---|---|
| Copies of a source file | One | Two |
| Edit while the computer is off | No | Yes |
| Merging | Not needed | Every round |

A Markdown file stays a **note** in both kinds. Notes merge block by block
and word by word. Where both sides changed the same words, the file wins
and Gamma's text is kept as a conflict record. The line merge and the
conflict suggestions below are for **source files** (every other text file)
in a folder on another server.

Three words recur:

- A **vault** is any link kept on disk, between a directory and a folder.
- A **work folder** is a vault of one folder that pushes every file. Each
  file is a page. Online editing exists only here.
- The **mark** is what the server knows about a work folder:
  `{pull, library, edit, keeper}` on the folder. `edit` is the maker's
  consent to online editing, and `keeper` names the token of the computer
  that syncs it.

## Where the state lives

A workspace backup or clone must never carry a path of someone's computer,
so everything about the disk stays on the host.

| On the host (the computer) | On the folder's server |
|---|---|
| `folder_links`: one row per link, with the path, the token, `state` (the engine's memory) and `status` (for the UI) | The folder's **mark** |
| `vaults.db` → `vault_files`: each file's base (its hash and the page version it matches) and journal entry | Pages, stored documents, the change log |
| `vaults.db` → `vault_bases`: the base's bytes, for merging | Suggestions and comments |
| `vaults.db` → `vault_history`: what a sync replaced, for 7 days | `computers`: which computer keeps which folder id |

The `state` keys worth knowing: `choosing` (the file dialog is not saved
yet), `online_edit` (the consent), `external_review` (the review policy),
`disk_wins` (claiming an older folder), `reselected` (files ticked again)
and `retry` (files to try again).

## Adding a folder

```mermaid
sequenceDiagram
  accTitle: Adding a directory to a folder on another server
  accDescr: The person picks a directory and a destination. The desktop app mints a write token on the remote server and hands it to the host, which creates the folder with its mark. The host's file dialog opens over the remote window, and saving it starts the first upload.
  actor P as The person
  participant A as Desktop app
  participant H as Host
  participant S as Remote server
  P->>A: Add a synced folder…
  A->>P: pick a directory
  A->>S: who am I, and where may I write?
  A->>P: where should it go?
  A->>S: mint a write token
  A->>H: create the link, with the token
  H->>S: create the folder, with its mark
  S-->>H: done, keeper = this token
  A->>P: the host's file dialog, over the remote window
  P->>H: save the selection
  H->>S: the first round uploads the ticked files
```

- **The token passes through.** The app hands it to the host at once and
  keeps no copy. The host keeps it sealed.
- **Only the host lists the directory.** The file dialog shows where the
  folder goes, what will upload and how big it is, files that may hold
  secrets, and the online-editing switch. Unticked files never leave the
  computer.
- **A quit cannot strand a half-made folder.** The app notes the link
  before the dialog opens, never the token, and settles it at the next
  launch.

## A round

A round is one pass that brings the directory and the folder level.

```mermaid
flowchart LR
  accTitle: What starts a round and what it does
  accDescr: A regular round checks the folder, recovers pending writes, scans, pushes and pulls. A local page edit can skip the scan. For online edits the host checks the change feed and pulls just the affected files when their disk copies are unchanged.
  t1["Timer or Sync now"] --> scan
  t2["Local page edit"] --> push
  t3["Online edit"] --> check{"Feed covers only tracked<br/>files unchanged on disk?"}
  check -->|Yes| pull
  check -->|No| scan
  scan["Recover pending writes<br/>and scan the disk"] --> push["Push<br/>disk to Gamma"]
  push --> pull["Pull<br/>Gamma to disk"]
  pull --> done["Done<br/>save state and status"]
```

- **When.** The computer checks the disk every 30 s and checks recently
  edited local pages every 2 s. It polls another server's change feed
  every 60 s. A new change there calls for a whole round.
- **Online edits.** A wake prompts an immediate feed check. If every change
  is to an existing source file whose disk copy still matches, the host
  can pull just those files. A local edit, move or pending write sends the
  batch through a whole round.
- **One at a time.** One round runs per link. A request made during a round
  joins the next one.
- **Push first.** Push sends everything: changes, merges, deletions. Pull
  only installs what the server changed or records what both sides already
  share.
- **No echo.** Neither side's own writes wake the other, so an edit never
  bounces back and forth.

### Surviving a crash

Before any write, the round stores the base the file is about to have as a
**pending** entry, under a random token that the server logs with the
write.

```mermaid
stateDiagram-v2
  accTitle: The journal entry around each write
  accDescr: A pending entry is stored before a write. It is promoted when the write lands and dropped when it is refused. After a crash the next round asks the server whether the token is in the page's log.
  [*] --> Pending: before the write
  Pending --> Promoted: the write landed
  Pending --> Dropped: the write was refused
  Pending --> Unknown: the app quit
  Unknown --> Promoted: token found in the page's log
  Unknown --> Dropped: token not found
  Promoted --> [*]
  Dropped --> [*]
```

### Removals need evidence

- A missing file is removed only if a scan 10 s later still misses it,
  which defeats editors that save by delete and rename.
- If more than half of a folder of 10 or more files vanishes, the round
  stops before any Gamma write until a person confirms. A branch switch or
  a failing disk looks like this.
- A file deleted on disk sends its page to Recently deleted. A file that
  comes back finds its page again, so switching a git branch away and back
  loses nothing.
- Source files are created, renamed and deleted only on the computer.
  Online, only a note can be made, renamed or deleted.

## When both sides changed a file

For a source file in a folder on another server, each round compares three
versions: the **disk**, the **server**, and the **base** (the last version
both agreed on).

```mermaid
flowchart LR
  accTitle: What a round does with one source file
  accDescr: The round asks how the disk and the server each changed since the base. Disk unchanged: nothing, or install the server's version. Disk changed: send it, or merge when the server changed too. Disk deleted: trash the page, or write the file back when someone edited it online.
  start(["Since the base,<br/>the disk is…"]) -->|unchanged| s1{"Server<br/>changed?"}
  start -->|changed| s2{"Server<br/>changed?"}
  start -->|deleted| s3{"Server<br/>changed?"}
  s1 -->|no| nothing["Nothing to do"]
  s1 -->|yes| inst["Install the server's<br/>version on disk"]
  s2 -->|no| send["Send the disk's version"]
  s2 -->|yes| merge["Merge both<br/>(disk wins if it cannot merge)"]
  s3 -->|no| trash["Page goes to<br/>Recently deleted"]
  s3 -->|yes| back["Online edit wins:<br/>the file is written back"]
```

Before any of this, if the disk and the server already hold the same bytes,
the round just records them as the new base.

*Cannot merge* means not UTF-8 text, over 1 MiB, a line over 10,000
characters, a secret or build output, or a clash too large for the review
journal. Then the server's version goes to the computer's history, and the
server keeps it for 30 days.

### The merge

Two edits stay apart only when an unchanged line lies between them.
Repeated lines can make the position ambiguous. The merge keeps those
changes together. Without a base, every difference is a clash.

```mermaid
flowchart LR
  accTitle: A merge with a clash becomes two saves and a suggestion
  accDescr: The three-way merge gives two results, first with Gamma's lines at each clash and final with the disk's lines. First is saved when the disk has clean edits, then final is saved as a conflict, which opens a suggestion. Accept keeps final. Reject brings Gamma's lines back, and the next round installs them on disk.
  base["Base"] & disk["Disk"] & srv["Server"] --> m3["merge3"]
  m3 --> first["first<br/>all clean edits,<br/>Gamma's lines at the clash"]
  m3 --> final["final<br/>all clean edits,<br/>disk's lines at the clash"]
  first --> s1["Save 1<br/>only if the disk has clean edits"]
  s1 --> s2["Save 2: final, as a conflict"]
  final --> s2
  s2 --> sug["Suggestion:<br/>Conflicting edit from the computer"]
  sug -->|Accept| keep["final stays"]
  sug -->|Reject| rej["Gamma's lines come back,<br/>the next round installs them"]
```

- **Why two saves.** Save 2's "before" is exactly what Reject should put
  back: Gamma's lines, with the disk's other edits still in place. So
  neither Accept nor Reject undoes unrelated work.
- **After an interruption.** The computer records each save separately.
  If someone rejects an edit between saves, a retry respects that decision.
  When repeated lines make a two-step merge unsafe to retry, the computer
  offers the two original versions for review.
- **Why a suggestion.** Conflict markers break a LaTeX build, and a
  conflicted copy is a file nobody opens. Gamma already has Accept, Reject
  and Undo.
- **On disk there are no markers.** The file holds *final*, the same bytes
  as the server, so a build always sees one consistent version.

### The review policy

Disk edits without a clash can also show as suggestions. The maker picks
this in the file dialog, under *Track external file changes*:

| Setting | A clean disk edit… |
|---|---|
| `off` | is applied directly |
| `reviewing` | becomes a suggestion while the account is Reviewing files |
| `always` | always becomes a suggestion |

A clash always becomes a suggestion, whatever the setting.

### Claiming an older folder

A work folder made before keepers existed has no keeper. No online edit
there was ever allowed, so a server version that differs from the disk has
nobody's consent behind it. While claiming such a folder, the host sets
`disk_wins`: each differing server version goes to history and the disk's
version replaces it.

## Unticking and ticking a file again

```mermaid
flowchart LR
  accTitle: A source file unticked and ticked again
  accDescr: Unticking leaves the file on disk and sends its page to Recently deleted, after saving any unseen online edit. Ticking it again restores the page with no base, keeping the last shared hash aside, until the next save settles it.
  tracked["Tracked"] -->|"unticked"| out["Unticked<br/>file stays on disk,<br/>page in Recently deleted"]
  out -->|"ticked again"| again["Back, with no base yet<br/>the last shared hash<br/>is kept aside"]
  again -->|"the next save<br/>settles it"| tracked
```

When a file is unticked, an online edit nobody has seen yet is saved first:
written into the file if the disk is unchanged, or kept in history.

Why no base: the restored page may be older than what the disk has, and
with a base the round would install it silently. Instead the round compares
both sides with the last shared hash:

| Since then, the disk… | and the server… | Result |
|---|---|---|
| changed | changed | Conflict suggestions |
| changed | did not | The disk's version goes out |
| went back to it | changed | The disk wins, the server's copy is kept |
| was deleted | changed | The server's copy is kept, the page goes |

## Editing in the browser

One text API serves both kinds of folder, and a text file stored outside
every folder ([documents.md](documents.md#viewers) "Editing a text
file"): `GET/PUT /api/pages/{id}/text`. The browser never knows whether
the file is read in place or stored.

```mermaid
sequenceDiagram
  accTitle: Two tabs saving one file
  accDescr: Tab A saves on version 1 and gets version 2, and the server wakes the keeping computer. Tab B also saved on version 1, gets 409, reads version 2, rebases its unsaved typing and saves again.
  participant A as Tab A
  participant B as Tab B
  participant S as Server
  participant H as Keeping computer
  A->>S: save, based on v1
  S-->>A: saved as v2
  S-)H: wake: files changed
  B->>S: save, based on v1
  S-->>B: 409, the file is now v2
  B->>S: read v2
  B->>B: rebase the unsaved typing
  B->>S: save, based on v2
```

- A tab saves 1.5 s after typing stops, and at least every 10 s while it
  goes on.
- The server decides whether a file is editable, and says why not.
- There are no live carets. Editors see each other's work at each save.

### Two surfaces, two modes

```mermaid
flowchart TB
  accTitle: A page's two editing surfaces
  accDescr: A page of a work folder has notes and a source file. Each has its own Editing or Reviewing setting and its own Reading lock.
  page["A page of a work folder"] --> notes["Notes<br/>blocks and highlights"]
  page --> file["Source file<br/>main.tex in the code view"]
  notes --> nm["Editing or Reviewing<br/>Reading lock"]
  file --> fm["Editing or Reviewing<br/>Reading lock"]
```

A co-author may want to track changes to `main.tex` while editing the notes
freely, so each surface has its own mode (`ai-review` and `file-review`)
and its own Reading lock. Comments stay open in every mode.

The page header's menu counts, steps through and decides note suggestions
only. The code view's review strip does the same for the file: its saved
suggestions and, in Reviewing, the typing not saved yet, each edit drawn
as a suggestion with its own buttons. The strip's Accept all and Reject
all save the typing first.

A save does not say which mode it was typed in, so a switch first saves
under the old mode:

```mermaid
flowchart LR
  accTitle: The order of a mode switch
  accDescr: Save the typing under the old mode, set the new mode, resend typing that only Editing accepts, then lift Reading last.
  a["Save typing<br/>under the old mode"] --> b["Set the new mode"]
  b --> c["Resend what only<br/>Editing accepts"]
  c --> d["Lift Reading last"]
  a -.->|"a save fails"| stop["No switch"]
```

The editor keeps its state through a switch: unsaved typing, the undo
history and open suggestions all survive.

## Who may write

```mermaid
flowchart LR
  accTitle: The checks on a person's save of a source file
  accDescr: The server checks that the person edits the workspace, that the folder is open to editing, and that the person has not locked that surface in Reading. Any no refuses the save.
  save(["A person<br/>saves main.tex"]) --> who{"An editor of<br/>the workspace?"}
  who -->|yes| open{"Folder open<br/>to editing?"}
  open -->|yes| rd{"Not in Reading<br/>on this surface?"}
  rd -->|yes| ok(["Saved"])
  who -->|no| no["Refused"]
  open -->|no| no
  rd -->|no| no
```

*Open* means, for a stored file, that the mark has `edit` on and a keeper.
For a file read in place, it means the vault is running (not paused) and no
local agent is working in the folder.

### The keeper

Online edits are safe only if the computer that syncs the folder merges
them instead of overwriting them. The server cannot see which engine a
computer runs, so the keeper is the proof. Only a host that merges sets
`edit` on the mark, and the server stamps that host's token as `keeper`.
From then on, every write the vault makes into the folder must come from
that token. A stale computer or a second one cannot overwrite the keeper's
merges. Another account can claim the folder only once the
keeper's token has expired or been deleted.

```mermaid
stateDiagram-v2
  accTitle: Who keeps a folder
  accDescr: A new folder is kept by the token that made it. Replacing the link's token hands the folder over. An older folder without a keeper is claimed with the disk winning. If another computer claims the folder, this link lets go for good.
  state "No keeper: an older folder" as none
  state "Kept by this computer" as mine
  state "Kept by another computer" as theirs
  [*] --> mine: folder created
  none --> mine: claimed, the disk wins
  mine --> mine: token replaced, handed over
  mine --> theirs: another computer claims it
  theirs --> [*]: this link lets go for good
```

## How a wake reaches a computer

The server never connects to a computer, which may be asleep or behind a
router. The host opens the connection and waits.

```mermaid
sequenceDiagram
  accTitle: Waking a computer the server cannot dial
  accDescr: The host opens a channel with a computer token and announces its folder ids, then holds a long poll. When a person saves a file, the server answers the poll with a wake, and the host runs a round. If the channel is down, the 60-second feed poll finds the change.
  participant H as Host
  participant S as Folder's server
  actor P as A person
  H->>S: open the channel, announce folder ids
  H->>S: long poll, up to 25 s
  P->>S: save main.tex
  S-->>H: wake: files changed in this folder
  H->>S: check changes since the last cursor
  H->>S: pull changed files or run a whole round
  Note over H,S: If the channel is down,<br/>the 60-second feed poll finds the change
```

The wake comes from a person's save or decision on a source file. The
keeper's own writes send none, which is what stops loops.

## When things go wrong

| What happens | What the round does |
|---|---|
| The server stops answering | Stops. The journal and the retry list carry the work to the next round |
| An answer is lost after the server took the save | Recovery finds the save's token in the page's log |
| Someone saved online between the read and the write | `409`: read both sides again and decide again |
| A file is refused for good (too large, quota full) | Skipped until the file changes |
| The app quits mid-round | The journal settles each file at the next round |
| More than half the folder vanished | Stops before any Gamma write until a person confirms |
| An agent is working in the folder | Waits for its turn to end |
| Another computer keeps the folder | This link lets go for good |

## Older parts

The computer gives up what it cannot prove, and older parts keep working:

- **An older folder** has no keeper, so it allows no online editing until
  it is claimed (with `disk_wins`).
- **An older host** cannot overwrite a folder open to online editing: its
  unconditional write gets `409`.
- **An older server** (no `source_files` in `whoami`) gets the old engine,
  where the disk wins, and offers no online editing.
- **Migration step 75** splits the single mode into notes and files. It is
  a local step, so the workspace format does not change.

## Code map

| Where | What |
|---|---|
| `backend/gamma/folder_links.py` | Links: creation, checks, scheduling, state, token handover |
| `backend/gamma/vault/sync.py` | A round: open, push, pull, done |
| `backend/gamma/vault/sources.py` | Source files on another server: the decision, merges, conflicts, ticking again |
| `backend/gamma/vault/text_merge.py` | `plan_merge` and `merge3` |
| `backend/gamma/vault/journal.py`, `store.py` | The journal and recovery; `vaults.db` |
| `backend/gamma/vault/http_remote.py`, `local_remote.py` | The other server over HTTP; this server in process |
| `backend/gamma/work_folders/marks.py` | The mark and the keeper |
| `backend/gamma/routers/page_text.py`, `backend/gamma/text_editor.py` | The text API and the edit checks, for a folder's files and a stored text document |
| `backend/gamma/file_changes.py`, `file_decisions.py`, `file_hunks.py` | The journal of suggestions; Reject, Undo and Redo of them; the line logic they share |
| `backend/gamma/computers/` | The channel and wakes |
| `frontend/src/documents/textSessions.js` | Edit sessions and saving |
| `frontend/src/editor/editingModes.js`, `pageReading.js` | The two modes and Reading |
| `frontend/src/editor/ReviewMode.jsx`, `frontend/src/documents/viewers/FileReviewStrip.jsx` | The two switchers, with the header's note suggestions; the code view's strip of file suggestions |
| `frontend/src/documents/editorProfiles.js` | How each text format is shown |
| `frontend/src/explorer/TrackDialog.jsx` | The file dialog |
| `desktop/lib/vaults.js`, `remoteFolders.js` | Adding folders from the desktop app, `remoteFolders.js` on another server |
| `backend/tests/test_vault_sources.py`, e2e group `remote-work` | The main tests: merges and conflicts, and the flow between two real servers |

## Known limits

- A clash too large for the review journal falls back to the disk winning,
  with the server's copy kept. There is no merge view for it.
- Binary files and files over 1 MiB cannot be edited online.
- A non-empty folder on another server cannot become a work folder.
- A file renamed and edited before a round sees it gets a new page, and
  its suggestions and comments stay on the old one.
- In two rare crash cases, a disk edit that someone rejected online can be
  sent again: when the server's log no longer reaches the save, and when
  the round stops between the two saves of a clash.
- When another computer takes over a folder, the notice says "detached".
- The remote flow is tested between two real servers, but not with the
  real desktop app.
