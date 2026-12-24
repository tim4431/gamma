# GitHub folders

[Connect and edit a project](../user_guide/user_guide.md#github-repositories) · [Sync design](../design/sync.md#github) · [Research](../research/github-folders.md)

A GitHub folder pairs one workspace folder with one GitHub.com repository, branch and optional directory. Each file is a Gamma page. Gamma stores the working copy and uses the same [text editor](documents.md) as other [work folders](work_folders.md). Only an explicit push changes GitHub. A desktop computer can be offline throughout.

## Identity and data

- `backend/gamma/routers/github.py` accepts signed-in account sessions. Every operation requires workspace write access, including reading project status. Editors can download the project and use normal page text and review operations. Workspace owners can connect, change the file tree, pull, and push. Share links, guests and integration tokens cannot use the GitHub routes. Clones and Zotero-linked workspaces cannot connect.
- The folder carries the reserved `vault.keeper` value `github`. The mark allows online editing and keeps the file paths under the control of the sync service. A computer cannot take over the mark by claiming an expired connection. Ordinary library membership, comments, annotations and file suggestions keep their existing rules.
- `pages.db` holds `github_repos`. The repository ID guards against a changed owner/name pointing to a different repository. The baseline records the branch head, excluded paths and, for each tracked path, the Git blob ID, Gamma digest and working page ID. An empty blob ID denotes a local addition. An empty page ID denotes an explicit local deletion. An unexpectedly missing file stops sync. The project metadata is local to the original server. A mirror does not exchange it.
- `users.db` holds `github_tokens`. The key is the workspace, folder and owner's account ID. The scope must also match repository name, ID, branch and directory. Tokens are encrypted with Gamma's server key, separate from workspace backups. The API only returns whether the calling owner has a credential. A demotion, membership removal or account deletion forgets that account's tokens. Detach and workspace deletion remove all credentials for the link. Both tables are additive and created on opening the respective database.
- The existing **Stop syncing…** operation can keep the pages or send non-library files to Recently deleted. A single workspace transaction updates the pages and removes the folder mark and baseline. Credentials are removed before that transaction commits, so an interruption can require a new token while leaving the folder connected. GitHub is unchanged. Revoking a token on GitHub stops future authenticated operations. Removing it here leaves private files already imported in the workspace.

## Reads, edits and commits

`github_sync/remote.py` accepts GitHub.com URLs, `git@github.com:owner/name.git` and `owner/name`. All API calls use the fixed HTTPS GitHub endpoint through Gamma's network settings. The zipball endpoint may redirect to HTTPS `codeload.github.com` without forwarding the Authorization header. No other redirect is followed: a renamed or moved repository asks for its new address, since the old name can come to belong to somebody else. [Extensions](extensions.md#updates) also read single public files from `raw.githubusercontent.com`, always without a token. Avoid logging headers, raw errors or signed download URLs.

Resolve the default branch when omitted. Read the exact branch ref, then the tree at that immutable commit. A truncated tree fails the check. If a file, symlink or submodule replaces the linked directory or any ancestor, sync stops before treating the project as deleted. The preview and connect steps must agree on repository ID and commit. Verify each downloaded blob by hashing its Git header and bytes. Large batches use a bounded zip read with no filesystem extraction. Export-ignored or substituted entries fall back to individual blob reads.

| Operation | Routes under `/api/github` | Effect |
|---|---|---|
| Connect | `POST /preview`, `POST /folders` | Inspect names and sizes, then confirm the same version and install its files. |
| Inspect | `GET /folders/{id}` | Return saved files, local changes and the working revision without contacting GitHub. The visible editor refreshes local status once a minute and when the tab becomes visible. With a matching `since` revision the response is just `{"unchanged": true}`. |
| Compare | `POST /folders/{id}/head`, `/check`, `/diff` | Read a branch tip, plan a pull, or show the selected file's comparison. Opening Changes runs a check. An owner's visible editor checks the tip approximately every ten minutes. |
| Complete | `GET /folders/{id}/references` | List citation keys, short titles and labels in saved source files. Paths come from the file list. |
| Download | `POST /folders/{id}/archive` | Download the current working sources with their exact relative paths, without consulting GitHub. |
| Edit | `POST /folders/{id}/files` | Add, upload, rename or delete. A move retains the file page. Use the regular `/api/pages/{id}/text` route to edit contents. |
| Sync | `POST /folders/{id}/pull`, `/push` | Apply a reviewed remote head or commit selected saved changes in one operation. |
| Authorize | `PUT /folders/{id}/token` | Check and save the caller's token or remove it with an empty value. |

`github_sync/sync.py` compares each side to the saved baseline. The [existing text merger](synced_folders.md#when-both-sides-changed-a-file) combines independent edits into both alternatives. Overlaps, binary changes and edit/delete conflicts need a choice. Comparison fetches just the selected file from the remote and baseline commits. During a pull, files edited on both sides are fetched in batches per commit and the plan reuses those bytes. For text with multiple overlapping edits, `comparison.py` shows and resolves the same bounded line runs. A person can pick one side per file or submit an ordered list of sides. The server reconstructs each choice from the verified bytes, preserving original line endings. Files with more than 50,000 line breaks get a size comparison, and more than 200 differences use whole-file choices. No conflict marker is written into the working copy. A unique exact-blob rename on the remote can reuse the old page when the local file is unchanged. Ambiguous moves are separate additions and deletions.

`github_sync/project.py` validates paths and stages content-addressed uploads through the ordinary quota checks. It rechecks the working revision under the database write lock and applies all file, directory and baseline changes in one transaction. Unclaimed uploads use the normal garbage collector. Replacement uses the page attachment helpers for text and PDF anchors. Open suggestions block replacement, removal and publication of the affected file. Deleting a file that also belongs to the library removes its repository filing and keeps the other filings on the same page.

No SQLite write lock spans a network operation. A push uses GraphQL `createCommitOnBranch` with `expectedHeadOid`. Changing the branch between check and mutation causes a rejection. The selected tree must fit the project limits, retain unselected paths and avoid collisions with excluded files or their directories. Publishing advances only the baseline, so typing saved during a push remains a local change. After an uncertain result, check and pull to recognize already-published content. A protected branch may refuse a direct commit.

## Limits

The integration supports normal `100644` files, up to 1,000 files, 16 MiB per file, 64 MiB in a project and 16 MiB of additions per commit. The existing text editor accepts suitable UTF-8 text up to 1 MiB. Markdown is editable source. Choose a directory for a larger repository. If text edits grow the working folder past 64 MiB, the owner can still remove files one at a time to bring it back within the limit. Git LFS pointers stop import. Executables, symlinks, submodules, workflows, recognized secret filenames and unsafe paths are excluded. This filename filter cannot detect every secret. Check the preview before importing. Case or Unicode normalization collisions between live paths are refused. Only tracked files and explicit additions participate in a push.

## Editing support

The editor loads a list of saved citations and labels only when a `\cite` or `\ref` argument needs it. The list belongs to the current user's workspace session and project revision. It includes up to 4,000 keys of each kind, scanning `.tex`, `.ltx` and `.bib` files of up to 4 MiB each. The reader skips bibliographies with more than 200,000 carriage returns and line feeds combined. The [code editor](latex_editing.md#live-rendering-in-the-code-view) also completes input, figure and bibliography paths from the working tree. None of these lookups run TeX or require GitHub.

An editor can download the saved project using the ordinary [temporary download](import_export.md#temporary-downloads) lifecycle. The ZIP contains the known working files read by digest. It omits deleted and excluded paths, notes and credentials.

## Verification

From `backend/` run `venv/bin/python -m pytest -q tests/test_github_sync.py`. From `frontend/` build the application, then run `npm run e2e -- --group github --jobs 1`. The test server substitutes a GitHub HTTP fixture and uses temporary data. Neither suite needs credentials or writes to GitHub.
