# Editing a synced folder's source files on any server

Asked 2026-12-14: a synced folder should work like an Overleaf project on
any Gamma server. Someone on a remote workspace (a NAS, opened from
Windows) adds a local directory, chooses which files go up, and the
workspace's editors then edit `main.tex` in a browser, with the same
editor, autosave, revisions, review, comments and conflict handling as a
local folder, while the computer is off too. The computer's directory and
the server stay in step both ways, with no silent overwrite, loop or
duplicate. Notes and source files each get their own Editing / Reviewing /
Reading mode.

Status: **built**, in four backend phases (B1 to B4) with the desktop and
web sides beside them, after a review of the plan by GPT-6.3 Astra (83
findings, folded into the plan or declined with a reason) and adversarial
reviews of each phase. The mechanics as built are
[dev/work_folders.md](../dev/work_folders.md) ("Editing a text file",
"Work folders of another server", "The mark"),
[dev/synced_vaults.md](../dev/synced_vaults.md) ("A vault on another
server", "A round", "Conflicts"), [dev/ai.md](../dev/ai.md#reviewing-changes)
(the two modes), [dev/documents.md](../dev/documents.md) (the code view),
[dev/computers.md](../dev/computers.md) (the `files:<folder_id>` wake) and
desktop/docs/architecture.md (the creation flow and the overlay). It
reverses decision 3 of [file-explorer.md](file-explorer.md) (files other
than notes read-only in Gamma) for text files, and the one shared mode of
[file-review.md](file-review.md). Since 2026-12-16 the same API edits a
text document stored outside every work folder, such as an upload
([dev/documents.md](../dev/documents.md#viewers) "Editing a text file").

## The answer in short

- **The server a synced folder lives on holds each tracked file's
  committed version; the directory is a working copy** the desktop
  reconciles with it. A folder of the desktop's own server keeps reading
  its files in place (one copy: no doubled repository, no delay for a
  compiler watching the file). A folder of another server keeps each file
  as the page's stored document, so it can be edited while the computer is
  off.
- **One text API on every server**, `GET/PUT /api/pages/{id}/text`, with
  compare-and-set on the content hash. The same editor, journal,
  Accept/Reject/Undo and recovery serve both stores. A retried save whose
  first answer was lost meets a 409 naming its own hash, which reads as
  done: no server-side revision table or mutation ids are needed.
- **The computer keeps the merge base**: the bytes of each file's last
  synced version (`vault_bases`). Per file and round: push when only the
  disk changed, pull when only the server changed, a strict line merge
  when both did. Where both sides touch the same lines, the disk's side
  is posted as an open suggestion on the server (*Conflicting edit from
  the computer*): Accept keeps the computer's lines, Reject the online
  ones, and the next round writes the outcome to disk. No conflict markers
  and no conflicted copies.
- **Consent and a keeper.** Online editing is the folder maker's choice
  (`online_edit`, on for a folder made by this version, off for older ones
  until turned on), carried to the server in the folder's mark as `edit`.
  The mark also names the token of the computer that keeps the folder
  (`keeper`), so a second computer, or a stale one, cannot write into it.
- **Two independent modes**: the notes' (`ai-review`, `page_reading`) and
  the source files' (`file-review`, `file_reading`), migrated from the one
  shared mode in step 75. The code view has its own switcher with the same
  design and words.
- **Creation in the window you are in**: *Add a synced folder…* makes the
  folder on the server the window shows (an *Into* choice of its
  workspaces, or *This computer*), and *Choose files* opens over the
  window instead of navigating to the computer's server and back.

## What Gamma had

A survey of the code before the redesign (eight maps of the creation path,
the sync engine, the text editor, the editing modes, documents and storage,
security and collaboration, the desktop shell and the test harness) found
these causes:

| Problem | Cause | Kind |
|---|---|---|
| *Add a synced folder…* always landed on a local server | the shell's `vaultPlace` had no remote branch, and the backend refused `new_folder` with `remote_url` | a shortcut: the remote branch was never written |
| A remote synced folder started from an empty folder made there by hand | `create_remote_link` took an existing folder only | a shortcut |
| Choosing files navigated the window to the local server | the dialog's routes read the directory, so they live on the computer; the shell had one content view | the listing staying on the computer is a real constraint; the navigation was a shortcut |
| A `.tex`-only project got a pull-only dialog | `firstPush` made a work folder only of a directory with notes or PDFs | a shortcut |
| Source files read-only on a remote server | the only text routes wrote a local work folder's disk; a person's batch could not change a file's document | intentional ("Gamma is a feedback window"), reversed here for text |
| The filesystem was the only authority | `_push_doc` replaced the remote document whenever the disk's bytes differed, never comparing with a base | intentional for a local folder, a silent overwrite for a remote one |
| Notes and files shared one mode | one account pref and one Reading row per page, read by every path | intentional, reversed here |

The constraints kept: only the desktop shell names a path; a directory
listing never reaches another server; a token the shell mints is the
vault's only credential there; a workspace data format that differs
pauses a vault.

## How others do it

Surveyed 2026-12-14 from official docs and, where they say nothing, the
open source code (Overleaf, git, GNU diffutils, Syncthing); the git and
diff3 behaviour was run locally (git 2.53.0, diffutils 3.12).

- **Overleaf's git bridge** keeps Overleaf as the authority and rejects a
  push built on an old version (a `latestVerId` compare-and-set, seen by
  git as a non-fast-forward): the person merges locally with markers.
  Its docs warn that pushes can lose tracked changes and comments, and a
  rename arrives as a delete and a create. GitHub sync is manual and
  answers a conflict with a dated branch. Dropbox sync has no merge base:
  an incoming file is diffed against the current text and applied, which
  is last write wins per file (its `UpdateMerger` and document-updater
  `setDoc`); since July 2026 its code applies such updates as tracked
  changes when the user tracks changes, undocumented.
  ([git integration](https://docs.overleaf.com/integrations-and-add-ons/git-integration-and-github-synchronization/git-integration),
  [GitHub sync](https://docs.overleaf.com/integrations-and-add-ons/git-integration-and-github-synchronization/github-synchronization),
  [Dropbox](https://docs.overleaf.com/integrations-and-add-ons/dropbox),
  [source](https://github.com/overleaf/overleaf))
- **Obsidian Sync** merges Markdown with diff-match-patch, character by
  character and fuzzy, which its help admits can duplicate text; every
  other file is last modified wins; since 1.9.7 a device may ask for a
  conflict file instead.
  ([troubleshooting](https://obsidian.md/help/sync/troubleshoot))
- **Syncthing** tells concurrent changes apart with version vectors, never
  merges, and keeps the older copy as `.sync-conflict-…`. **Dropbox**
  keeps a synced tree as its base and never merges either: the last save
  becomes a *conflicted copy*. **Unison** is the closest to this design:
  an archive of the last synced state, a conflict only when both sides
  changed differently (identical changes are a "false conflict"), and an
  optional `diff3` merge when the base's bytes are kept.
  ([Syncthing](https://docs.syncthing.net/users/syncing.html),
  [Dropbox engine](https://dropbox.tech/infrastructure/-testing-our-new-sync-engine),
  [conflicted copies](https://help.dropbox.com/organize/conflicted-copy),
  [Unison manual](https://raw.githubusercontent.com/bcpierce00/unison/documentation/unison-manual.pdf))
- **git merge-file** keeps two changes apart only when an unchanged line
  lies between them (touching hunks are one conflict, `xdiff/xmerge.c`),
  merges identical changes once, and compares raw bytes: a side that only
  converts line endings makes the whole file one conflict. GNU `diff3 -m`
  is stricter still: identical changes conflict too.
- **Conflicts shown as tracked changes**: Word's co-authoring saves
  conflicting changes "as tracked changes attributed to Microsoft Word",
  to accept or reject on the Review tab
  ([Word](https://support.microsoft.com/en-us/word/troubleshoot-common-coauthoring-errors)).
  VS Code draws buttons over git's markers, which stay in the file.
- **Delete against edit**: git keeps the edited file (modify/delete
  conflict); Unison asks; Syncthing lets the newer time win and keeps a
  conflict copy; Dropbox says losing data "must be avoided at all costs".

## The design picked, and why

- **A base per file and a strict line merge**, as Unison and git do. The
  rule (an unchanged line between changes; identical changes merge once)
  is git's, and the one the code view's own rebase already used
  (`textEdit.js`), so a merge in a round and a merge in the editor agree.
  A whole-file line-ending or BOM change travels with its side instead of
  making the file one conflict, which git does not do by default. A file
  with no base yet (a row from before this release) treats every
  difference as a clash.
- **A clash becomes a suggestion**, Word's precedent rather than markers
  or copies: markers break a LaTeX build and a copy is a file nobody looks
  at, while Gamma already has a review surface where each clash is
  attributed, accepted or rejected, and undone. The server holds the
  computer's side while it is open, and so does the disk, so a build runs
  on one consistent version; Reject puts Gamma's lines back on both sides
  at the next round.
- **What cannot be merged, the disk wins** (a binary file, a secrets file,
  build output, a side past the editor's limits), but only after the
  server's version is kept in the computer's history and on the server
  for 30 days: never a silent overwrite.
- **Delete against an online edit: the edit wins**, written back to disk
  with a line in the link's status, as git keeps the edited file. A rename
  on disk keeps the server's current document and reconciles its content
  in the same round.
- **Compare-and-set everywhere**, as Overleaf's bridge does: a push names
  the base hash, a 409 carries the current one, and every retried write is
  idempotent, so a round that dies between two writes converges by
  recomputing.
- **The server never merges.** It journals and answers conditional
  writes; the computer, which holds the base, merges. A server needs no
  history of its own to serve a computer that was off for a week.
- **Wakes are hints.** A person's save on the server wakes the computers
  that keep its folder (`files:<folder_id>`). Only that folder's active
  vaults run. The 60-second feed poll stays the fallback, and a wake
  never runs a paused or choosing folder.
- **Format specifics stay out of the editor.** The text API, the session
  and the merge work for any UTF-8 text file. How the code view presents
  a format (its grammar, whether lines wrap by default, its indent) is one
  row of frontend `documents/editorProfiles.js`, so a `.bib`, `.py`,
  `.json` or `.csv` source edits the same way as `.tex`. A Markdown file
  of a synced folder stays a note, edited through the notes.

## Rejected

- **A server-side revision table, mutation ids and receipts** (a
  "protocol v2"): the content hash already makes writes idempotent, and
  the computer's base makes the three-way merge possible without server
  history.
- **Storing a local folder's files on its own server too**: twice the
  disk for a repository, and a delay for a compiler watching the file, for
  no gain on a server only this computer reaches.
- **Conflict markers, conflicted copies or branches**: see above.
- **A character-level fuzzy merge** (diff-match-patch): it can duplicate
  text, as Obsidian's help says; a clash should be visible, not guessed.
- **Last write wins by modification time**: clocks differ between a NAS
  and a laptop, and the loser vanishes.

## Still open

- Renames that keep a file's open suggestions and comments with it
  across the rename on disk (the page follows; a suggestion's lines are
  measured on the old version).
- A real-Electron run of the remote flow: the e2e runs it between two
  real servers (`remoteWork.mjs`), and the overlay was checked with the
  shell's fake windows and the e2e's dialog page.
- A clash on a file the journal cannot hold (past its size) falls back to
  the disk winning, with the server's version kept; a merge view for it
  would need a design of its own.
- Online editing of binary files (figures) and of files past 1 MiB.
