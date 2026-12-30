# GitHub folders

[Connect and edit a project](../user_guide/user_guide.md#github-repositories) · [Sync design](../design/sync.md#github) · [Research](../research/github-folders.md)

A GitHub folder pairs one workspace folder with one GitHub.com repository, branch and optional directory. Each file is a Gamma page. Gamma stores the working copy and uses the same [text editor](documents.md) as other [work folders](work_folders.md). Only an explicit push changes GitHub. A desktop computer can be offline throughout.

With a public repository URL an owner can preview, import and pull without a GitHub account connection. Gamma reads a snapshot over HTTPS and stores the selected subtree as pages, without a Git checkout or local commit history. For private repositories and publishing, a person can connect their GitHub account once and choose repositories from it.

## The account's connection

`backend/gamma/github_sync/account.py` keeps one connection per Gamma account. It is made in one of two ways.

- **Signing in at GitHub** uses Gamma's [GitHub App](#the-github-app) and OAuth's device flow, through `cloud_oauth.DeviceSignIn`, the same class the [backup destinations](backups.md#cloud-destinations) use. GitHub gives a short code, the person enters it at github.com, and the dialog asks the server until GitHub says yes. The server needs no public address and no client secret. The person then chooses at GitHub which repositories the app may use. Until they do, the list is empty and the dialog shows the link.
- **An access token** made at GitHub is kept as pasted, once GitHub says whose it is. It reaches what the person gave it. This is the only way on a server without a GitHub App.

The connection is the account-wide preference `github-account`: `{login, via, token, refresh, expires_at, client_id, connected_at}`, with `via` either `app` or `token` and both tokens sealed with the data directory's key. `/api/prefs` refuses the key, the synced profile leaves it out, and no route returns a token.

The app's access token lasts eight hours and its refresh token six months. `account.token` renews an access token that has less than five minutes left. GitHub ends both old tokens as it answers the new ones, so the two are saved together, and one lock per account keeps two requests from renewing at once. A person is waiting, so a renewal is tried once, and while GitHub is out of reach the old token serves for as long as it lasts. If the person disconnected or connected again during a renewal, its result is dropped and the request answers 409. A refresh token GitHub refuses asks the person to connect again.

*Disconnect* forgets the tokens here. GitHub lets only a client with a secret end a grant, so the menu links to the GitHub page where the person can remove Gamma. The folders stay. A public repository can still be read without a connection.

`Link.remote` decides what a request to GitHub carries: the token this owner keeps for the folder alone, else their connection, else nothing. The folder's own token serves a repository the connection cannot reach, such as one the person was invited to as an outside collaborator, where GitHub accepts only a classic token.

`remote.repositories` lists what a connection reaches, newest push first and at most 1,000. For the app these are the repositories of each account it is installed on. The dialog searches the list in the browser. A repository it does not name can be entered as a URL.

### The GitHub App

`config.GITHUB_APP` holds the client ID and name of Gamma's own app. Both are public. While they are empty, only the access token is offered. `GAMMA_GITHUB_CLIENT_ID` and `GAMMA_GITHUB_APP`, the name in `github.com/apps/<name>`, put another app in its place, to try one out or for a server that wants its own.

To register one, open GitHub → Settings → Developer settings → GitHub Apps → New GitHub App:

1. Give it a name and a homepage URL. Leave the callback URL empty.
2. Keep *Expire user authorization tokens* on, and turn on *Enable Device Flow*.
3. Turn off *Active* under Webhook.
4. Under Repository permissions, set *Contents* to read and write. *Metadata* becomes read-only by itself. Ask for nothing else.
5. Under *Where can this GitHub App be installed?* choose *Any account*.

The app's page then shows the client ID (`Iv…`), and its address ends in the name. No client secret or private key is needed, so make neither. Changing the permissions later asks everyone who installed the app to accept them.

Set both environment variables on the Gamma backend that holds the workspace (see [the Compose example](../../docker-compose.yml.example)) and restart it, recreating the container for Compose. Open **Settings → Workspaces → GitHub**. If you haven't connected GitHub yet, you should see **Connect → Sign in at GitHub…**. This connection is separate from signing in to Gamma Cloud. Each user authorizes the app and chooses repositories on GitHub.

## Identity and data

- `backend/gamma/routers/github.py` accepts signed-in account sessions. The connection, the repository list and the branches belong to the account. Every operation on a folder requires workspace write access, including reading project status. Editors can download the project and use normal page text and review operations. Workspace owners can connect, change the file tree, pull, and push. Share links, guests and integration tokens cannot use the GitHub routes. Clones and Zotero-linked workspaces cannot connect.
- The folder carries the reserved `vault.keeper` value `github`. The mark allows online editing and keeps the file paths under the control of the sync service. A computer cannot take over the mark by claiming an expired connection. Ordinary library membership, comments, annotations and file suggestions keep their existing rules.
- `pages.db` holds `github_repos`. Requests address the repository by its ID, so a renamed or transferred one keeps working and another repository that takes over the old name is never touched. A check saves the new name. The baseline records the branch head, excluded paths and, for each tracked path, the Git blob ID, Gamma digest and working page ID. An empty blob ID denotes a local addition. An empty page ID denotes an explicit local deletion. An unexpectedly missing file stops sync. The project metadata is local to the original server. A mirror does not exchange it.
- `users.db` holds `github_tokens`, the tokens kept for one folder alone. The key is the workspace, folder and owner's account ID, and the repository ID must match as well. Tokens are encrypted with Gamma's server key, separate from workspace backups. The API only returns `access`: whether the calling owner goes through the folder's token (`folder`), their connection (`account`) or neither. A demotion, membership removal or account deletion forgets that account's tokens. Detach and workspace deletion remove all credentials for the link. Both tables are additive and created on opening the respective database.
- The existing **Stop syncing…** operation can keep the pages or send non-library files to Recently deleted. A single workspace transaction updates the pages and removes the folder mark and baseline. The folder's tokens are removed before that transaction commits, so an interruption can require a new one while leaving the folder connected. The account's connection stays. GitHub is unchanged. Revoking a token on GitHub stops future authenticated operations. Removing it here leaves private files already imported in the workspace.

## Reads, edits and commits

`github_sync/remote.py` accepts GitHub.com URLs, `git@github.com:owner/name.git` and `owner/name`. All API calls use the fixed HTTPS GitHub endpoint through Gamma's network settings. The zipball endpoint may redirect to HTTPS `codeload.github.com` without forwarding the Authorization header. A read of a renamed repository may redirect to its address by ID. No other redirect is followed. [Extensions](extensions.md#updates) refuse a renamed repository and ask for its new address, because a package is known by its repository's name and somebody else can take the old one. They also read single public files from `raw.githubusercontent.com`, always without a token. Avoid logging headers, raw errors or signed download URLs.

A read is tried once more after a server error or a broken connection. A commit is not. A refusal is reported in Gamma's words: a rate limit says how many minutes to wait, and an organization's single sign-on, a refused token and a missing permission each say what to do. A refused credential answers 403, because the app reads a 401 as being signed out of Gamma.

Resolve the default branch when omitted. Read the exact branch ref, then the tree at that immutable commit. A truncated tree fails the check. If a file, symlink or submodule replaces the linked directory or any ancestor, sync stops before treating the project as deleted. The preview and connect steps must agree on repository ID and commit. Verify each downloaded blob by hashing its Git header and bytes. Large batches use a bounded zip read with no filesystem extraction. Export-ignored or substituted entries fall back to individual blob reads, four at a time.

| Operation | Routes under `/api/github` | Effect |
|---|---|---|
| Account | `GET`, `PUT`, `DELETE /account`; `POST`, `DELETE /account/connect`; `POST /account/poll` | Read the connection, connect a token, disconnect; ask for a code, cancel it, ask whether it was entered. |
| Choose | `GET /repositories`, `POST /branches` | List the repositories the connection reaches and a repository's branches. |
| Connect | `POST /preview`, `POST /folders` | Inspect names and sizes, then confirm the same version and install its files. |
| Inspect | `GET /folders/{id}` | Return saved files, local changes and the working revision without contacting GitHub. The visible editor refreshes local status once a minute and when the tab becomes visible. With a matching `since` revision the response is just `{"unchanged": true}`. |
| Compare | `POST /folders/{id}/head`, `/check`, `/diff` | Read a branch tip, plan a pull, or show the selected file's comparison. Opening Changes runs a check, which also saves the repository's current name. An owner's visible editor checks the tip approximately every ten minutes. |
| Complete | `GET /folders/{id}/references` | List citation keys, short titles and labels in saved source files. Paths come from the file list. |
| Download | `POST /folders/{id}/archive` | Download the current working sources with their exact relative paths, without consulting GitHub. |
| Edit | `POST /folders/{id}/files` | Add, upload, rename or delete. A move retains the file page. Use the regular `/api/pages/{id}/text` route to edit contents. |
| Sync | `POST /folders/{id}/pull`, `/push` | Apply a reviewed remote head or commit selected saved changes in one operation. |
| Authorize | `PUT /folders/{id}/token` | Check and save the caller's token for this folder alone, or remove it with an empty value. |
| Follow | `GET /folders/{id}/branches`, `PUT /folders/{id}/branch` | List the branches and follow another one. |

**What was reviewed.** Diff, pull, push and the file and branch edits send `base`, the link's version as the status gave it, and `hashes`, the hash of each file they touch as the person saw it. A changed link or a changed file among them answers 409. A save to any other file does not, so one person can push while another writes. `Working.check` does this before the work, and `install` compares the same files again under the database's write lock. In Changes, a choice is tied to its file's hash, so a file saved again asks again and the other choices stay (`frontend/src/github/choices.js`).

**Following another branch** moves the link and nothing else. The baseline stays, so the next check compares the new branch with the last common version and shows the difference as an ordinary pull. A branch without supported files in the linked directory is refused, because its pull would only offer to delete everything.

`github_sync/sync.py` compares each side to the saved baseline. The [existing text merger](synced_folders.md#when-both-sides-changed-a-file) combines independent edits into both alternatives. Overlaps, binary changes and edit/delete conflicts need a choice. Comparison fetches just the selected file from the remote and baseline commits. During a pull, files edited on both sides are fetched in batches per commit and the plan reuses those bytes. For text with multiple overlapping edits, `comparison.py` shows and resolves the same bounded line runs. A person can pick one side per file or submit an ordered list of sides. The server reconstructs each choice from the verified bytes, preserving original line endings. Files with more than 50,000 line breaks get a size comparison, and more than 200 differences use whole-file choices. No conflict marker is written into the working copy. A unique exact-blob rename on the remote can reuse the old page when the local file is unchanged. Ambiguous moves are separate additions and deletions.

`github_sync/project.py` validates paths and stages content-addressed uploads. It asks the quota about all of an import's new files before it stores the first. It rechecks the link and the files it touches under the database write lock and applies all file, directory and baseline changes in one transaction. A second connection of the same branch and directory is refused before its download, and one that is still importing answers that a sync is running. Unclaimed uploads use the normal garbage collector. Replacement uses the page attachment helpers for text and PDF anchors. Open suggestions block replacement, removal and publication of the affected file. Deleting a file that also belongs to the library removes its repository filing and keeps the other filings on the same page. A page that a pull or *Delete* moved to Recently deleted can be restored as a library page. A file that returns on GitHub is added as a new page.

A PDF in a GitHub folder is stored exactly as GitHub has it. The [import of embedded annotations](import_export.md#importing-annotations-embedded-in-a-pdf) makes its highlights as usual but leaves the annotations in the file, since the changed bytes would read as an edit to push.

No SQLite write lock spans a network operation. A push uses GraphQL `createCommitOnBranch` with `expectedHeadOid`. Changing the branch between check and mutation causes a rejection. The selected tree must fit the project limits, retain unselected paths and avoid collisions with excluded files or their directories. Publishing advances only the baseline, so typing saved during a push remains a local change. When a push's answer is lost, the server reads the branch again. If the new tip holds exactly what was pushed and no excluded file came or went, the push counts as done. Otherwise check and pull to recognize already-published content. A commit names the repository, so a push after a rename asks for a check first. A protected branch may refuse a direct commit.

## Limits

The integration supports normal `100644` files, up to 1,000 files, 16 MiB per file, 64 MiB in a project and 16 MiB of additions per commit. The existing text editor accepts suitable UTF-8 text up to 1 MiB. Markdown is editable source. Choose a directory for a larger repository. If text edits grow the working folder past 64 MiB, the owner can still remove files one at a time to bring it back within the limit. Git LFS pointers stop import. Executables, symlinks, submodules, workflows, recognized secret filenames and unsafe paths are excluded. This filename filter cannot detect every secret. Check the preview before importing. Case or Unicode normalization collisions between live paths are refused. Only tracked files and explicit additions participate in a push.

## Editing support

The editor loads a list of saved citations and labels only when a `\cite` or `\ref` argument needs it. The list belongs to the current user's workspace session and project revision. It includes up to 4,000 keys of each kind, scanning `.tex`, `.ltx` and `.bib` files of up to 4 MiB each. The reader skips bibliographies with more than 200,000 carriage returns and line feeds combined. The [code editor](latex_editing.md#live-rendering-in-the-code-view) also completes input, figure and bibliography paths from the working tree. None of these lookups run TeX or require GitHub.

An editor can download the saved project using the ordinary [temporary download](import_export.md#temporary-downloads) lifecycle. The ZIP contains the known working files read by digest. It omits deleted and excluded paths, notes and credentials.

## Verification

From `backend/` run `venv/bin/python -m pytest -q tests/test_github_sync.py tests/test_github_account.py`. From `frontend/` build the application, then run `npm run e2e -- --group github --jobs 1`. The test server substitutes a GitHub HTTP fixture (`tests/github_fake.py`), signs in to a fake GitHub App and uses temporary data. `POST /api/e2e/github?did=allow` stands for the person entering the code, `did=install` for choosing the repositories and `did=rename` for renaming one. Neither suite needs credentials or writes to GitHub.
