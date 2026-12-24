# A general extension system for Gamma

December 2026 · Design research against `7fb62741`. The current implementation
is documented in [In-app extensions](../dev/extensions.md). The
[developer guide](../extensions/README.md) and [release standard](../extensions/standard.md)
cover installation, compatible versions and official releases. The broader
editor and community APIs below remain proposals.

## What ships in the development tree

The [marketplace](../dev/extensions.md#install-from-the-marketplace)
combines a searchable explorer, a public directory on gammapdf.com with
official and community packages, and explicit GitHub installs by server
admins. An operator can delegate installation of trusted code. The
isolation mechanisms described below are design proposals.

Two products shaped its second version:

| Taken from | What | Changed for Gamma |
| --- | --- | --- |
| VS Code's Extensions view | A list with inline **Install** and **Update** beside a page with README, features and versions; one search box with `@` filters; the publisher and an official mark on every row | An install changes the server for everyone, so the inline button opens a review of the commit instead of installing at once |
| Obsidian's *Community plugins* | The installed list in Settings with version, author, description, icon buttons and a switch per row; **Check for updates** and **Update all** | Enabling is per account and installing is per server, so members get the switch and admins the rest |
| Obsidian's [obsidian-releases](https://github.com/obsidianmd/obsidian-releases) | A package is a GitHub repository, submitted in public and listed in one file | A listing pins a commit per version. Obsidian takes whatever the release holds |
| Obsidian's removed plugins | A listing can be pulled with a reason | Gamma shows the reason and stops new installs. It never deletes code from a server by itself |

An outside review of the plan found the problems that are easy to miss
when adding such a directory to a self-hosted app:

* **An update has to keep what it follows.** Installing the exact commit
  that was reviewed used to replace the branch or tag in the record, which
  ends its updates. The commit and the followed ref are separate fields.
* **What is stored is what was accepted.** Saving the downloaded index would
  bring back on restart an entry the server had refused.
* **A directory only grows.** Entries, pins and withdrawals never disappear,
  so a copy that lacks one is old or damaged, whoever serves it.
* **Opening a page is not consent.** The automatic refresh reads the public
  index only. The names of unlisted repositories go to GitHub when an admin
  asks for a check.
* **An operator's folder is private.** A README is served from public
  packages alone, even when a private checkout uses a listed id.

Left out: ratings and comments, install counts, unattended updates, private
repositories and a hosted upload of archives. Stars and the last push stand
in for popularity and are read when the site is built, so a Gamma server
asks GitHub for neither.

The [API 2 guide](../dev/extensions.md) is authoritative for package authors.
It covers tab, dock and dialog views, commands, page events, dock layout
presets, named actions, optional cron triggers and private key/value storage.
The architecture below explores a wider set of contributions. The host has
no knowledge of how an individual extension ranks results, chooses keys or
expires data. When a new package reveals a reusable capability, improve
the host and exercise the capability outside that package in the same change.

The first test of the design was [Daily arXiv](../../backend/gamma/builtin_extensions/daily-arxiv/README.md).
It takes author-first matching, keywords and cross-list deduplication from
the workflow of [dailyarxiv_bot](https://github.com/AVKGitHub1/dailyarxiv_bot).
The new implementation reads a combined Atom feed and ranks it locally.
The reader gets a named button and a private, dated reading list. A
scheduled run can send one Inbox item. Saving a paper is explicit. This
keeps the reading list private even while a shared workspace is open.

The design discussion with Gemini Helium reinforced keeping the first
host small, with durable scheduling and account data outside the installed
code. The author gets a React component and a trusted Python entry point.
The tradeoff is full server trust for installed Python. Gamma reuses its
existing single-process job queue. Public installation of third-party
code needs a separate trust and distribution design. The
[starter](../../examples/gamma-extension/README.md) demonstrates the
UI-only case with two views, a command and a layout preset.

**Make a folder of code the unit of development.** Let a plugin add a
window, rearrange the editor, run every morning, search papers, or combine
all four. Give these plugins the same lifecycle and a way to call each
other. The marketplace is one way to get that folder.

The original provider-first proposal works for a lookup service. Requiring
a new manifest language for every behavior would make the author wait for
a Gamma release whenever a plugin needed a new algorithm. Keep the useful
provider contracts as optional services.

## One package with two optional entry points

| File | Role |
|---|---|
| `gamma.json` | Stable publisher and extension ID, version, compatible API range, optional entry points and enough metadata to list commands before loading code. |
| `ui.tsx` → `ui.js` | A browser module for React views, commands, menus, layout choices, editor behavior and settings. A UI-only package needs no server handler. |
| `server.py` | Python handlers for jobs, data sources and integrations on the Gamma server. A scheduled plugin can work with every tab closed and no UI module. |

Start on a self-hosted development server. Point Gamma once at a local
extensions directory. A folder there can contain either entry point or
both. In development, watch and rebuild the UI bundle against the host's
React and CodeMirror instances. Reload the browser registration as a unit.
Restart the development server for Python edits initially. Include an
example, local type definitions and a command for testing a handler with
fixture data. No registry account, signing ceremony or public release is
needed for the author's own code.

**Two levels of access are enough to start.** A server operator can load
trusted code directly. This permits ordinary React and Python, including
third-party libraries already installed on that server. In-process Python
has the server's authority and a faulty plugin can take it down. Limit that
path to operator-installed code. On a shared server, a member enabling an
installed extension chooses to use it for their account. They cannot
upload new server code. Keep an experimental API for the owner's deep
customizations, pinned to a Gamma build, alongside the supported API.

For community distribution, list the same packages with their execution
requirements. A data-only connector can run through a built-in driver.
Code requiring full trust needs explicit installation by the operator.
A signature identifies a release. It cannot isolate that code. Consider
a separate process with a constrained API once there is demand for running
third-party code without giving it full trust.

### The small public API

Use [VS Code's multiple hosts](https://code.visualstudio.com/api/advanced-topics/extension-host)
for the distinction between where things run and
[JupyterLab's services](https://jupyterlab.readthedocs.io/en/stable/extension/extension_dev.html)
for how extensions work together. The following names illustrate a proposed
API. The key rule is that **any number of triggers can invoke one action**.

| Mechanism | Examples | Rule |
|---|---|---|
| Actions | `lab.daily.collect`, `lab.daily.open` | One handler per ID. A palette command, toolbar button or schedule can target the same server action. Schedules can only call actions that work without a window. |
| Contributions | Window, page layout, menu item, shortcut, editor extension, settings section | Register a renderer or handler under a stable ID. Gamma owns placement, focus and cleanup. |
| Events and schedules | Page opened, selection changed, import completed, weekdays at 08:00 | UI events belong to a view. A durable trigger runs once per intended occurrence on the authoritative server, with retries handled below. |
| Services | `papers.source/v1`, `papers.rank/v1`, `storage.target/v1` | Any extension can provide a versioned interface or consume one. Choose among several providers in settings. Disable only the dependent feature when its provider is missing. |
| State | Device layout, account preferences, workspace settings, private checkpoints | Gamma supplies namespaced stores and versioned migrations. Keep document content in standard pages and blocks wherever possible. |

Load enabled packages into a registry. Each activation gets a context with
the current account and workspace, cleanup handles and a cancellation signal.
Register server definitions once and pass the authorized user and workspace
into each call. Never cache a user's context in a global module. Browser to
server calls carry an action ID and serializable input. A long call returns
a job ID. Disable or reload cancels pending work where possible, removes
commands and listeners, and ignores results from the old activation.
Register a built-in window and a built-in paper source through the same
interfaces early, so third-party authors can see a complete working example.

For example, a plugin author could write the following. These are sketches
of the browser and server APIs. Neither module imports Gamma internals.

```tsx
// ui.tsx
export function activate(g) {
  g.windows.register("today", { title: "Today", defaultDock: "right", render: Today })
  g.commands.register("refresh", {
    title: "Find today's papers",
    run: () => g.server.run("collect")
  })
}
```

```python
# server.py
def activate(g):
    g.actions.register("collect", collect)
    g.schedules.offer("morning", action="collect", default_cron="0 8 * * *")
```

Gamma qualifies local IDs with the package ID. The author implements
`Today` and `collect`. The latter receives the run context and calls the
selected paper sources. The schedule is a suggested default, enabled and
edited by the reader. Removing the browser module leaves the daily job
usable through the host's generic settings and Inbox.

## Example 1 — change the editor layout

The UI design was discussed with Claude Opus 5.5. The most useful distinction
was between arranging windows, placing the editor's live surfaces and
changing how text is edited.

1. **Window or preset.** An extension adds an Outline window and a Reading
   layout with Outline left, the PDF in the center, Notes right and Chat
   folded below. Use the existing [dock windows](../dev/ui-design.md#dock-windows)
   for drag, resize, fold and close. Make the preset a choice applied once.
   A user who later moves Notes should keep that choice.
2. **Custom page layout.** A trusted plugin can supply a named layout
   function for arrangements the three dock slots cannot express, such as
   Notes above the PDF. Give it available dimensions and live surface IDs.
   It returns regions, sizes and placements. Gamma keeps the mounted editors,
   undo history, selection, collaboration and saves. Place each surface at
   most once. Unplaced tools remain accessible through View. The existing
   [tab groups](../dev/tab_groups.md) still decide which page is live.
3. **Editor behavior.** Offer commands, slash entries, selection actions,
   block decorations and a trusted CodeMirror extension compartment.
   [BlockCmEditor](../../frontend/src/editor/BlockCmEditor.jsx) mounts an editor
   for the active block, while the [file editor](../../frontend/src/documents/viewers/useFileEditor.js)
   has its own configuration. Register against a named editor type. A
   permanent gutter for every note also needs a block-row contribution.
   For a radical redesign, allow an alternate React view of a page backed
   by Gamma's normal document operations, selectable alongside the default.

**Where the controls go.** *Settings → Extensions* lists local and catalog
sources together, with Enable, Settings and a ⋯ menu for Reload, Logs,
Disable and Remove. A watched folder is enough for development. Show its
location on the server so a browser user knows which computer owns it.
*View → Layout* and the page's ⋯ share the same choices with *Default*
first. Windows also appear in View and commands in the palette and
Keyboard settings. Use the existing compact overlay and More menu when
the requested geometry cannot fit. Keep the saved wide layout intact.

**What has to change.** [App.jsx](../../frontend/src/app/App.jsx) hardcodes
the four windows, their visibility, menu actions and compact overlays.
The [command list](../../frontend/src/app/commands.js) is also built once.
Extract observable catalogs that those consumers share. Make each window
declare whether its placement follows the page or stays with the browser.
In a Node check, [layoutKeeping](../../frontend/src/explorer/useFilesWindow.js)
restored Files but dropped a synthetic Outline window from a previous
layout. Preserving its ID too retained both. Generalize the rule to a set.

Keep stable mount targets and move the layout with CSS where possible.
[React recreates a portal's children](https://react.dev/reference/react-dom/createPortal)
when its destination node changes. Test switching with an unsaved edit,
active text composition, a scrolled PDF and two panes. An invalid placement
or broken renderer falls back to Default. Give each extension window
a local error boundary with Reload and Disable. Keep a browser start option
that skips UI extensions and a server startup flag that skips Python plugins.

## Example 2 — a daily arXiv briefing

A single *Daily Papers* plugin exercises the whole design. The owner picks
topics, favorite authors, an optional ranking prompt, destination and time.
For example, every morning at 08:00 in the selected time zone, send one
Inbox item opening a dated page in a personal workspace. *Run now* calls
the same action. A UI plugin can separately add a Today window displaying
the latest page.

```text
Schedule ────┐
Run now ─────┴── collect → paper sources → rank → dated page → Inbox
                                                      ↑
                                      Today window ───┘
```

* **Find new work.** Ask the configured sources for the interval since
  the last successful check, with overlap for delayed indexing. For arXiv
  use a [time-ordered, paged query](https://info.arxiv.org/help/api/user-manual.html)
  and a shared cache and queue respecting [arXiv's request limits](https://info.arxiv.org/help/api/tou.html).
  In an isolated Atom fixture, [Gamma's parser](../../backend/gamma/routers/metadata.py)
  retained the abstract and stripped the version from the ID, but dropped
  the update timestamp. Keep full timestamps, versions and categories in
  the source adapter. The current relevance search also returns an empty
  list on failure. A scheduled source must distinguish failure from no matches.
* **Decide what is good.** Deduplicate by canonical arXiv ID and DOI,
  remove already saved or dismissed work, then score topic and author
  matches. Optionally ask the user's configured AI to rank a shortlist
  against their prompt using only the supplied titles and abstracts.
  Show up to five matches with a link, one specific reason and actions
  to save or dismiss. Preserve the source link if the plugin is removed.
  An unavailable model can fall back to deterministic ranking.
* **Deliver once.** Write ordinary blocks to a dated page via the
  [collaboration path](../dev/collab.md). Keep a stable run-to-page
  association and insert missing results by ID on retry. Never overwrite
  the reader's own edits. Add a recipient-only notification type to
  [Inbox](../../backend/gamma/inbox.py) linking to that page, with a mute
  option per plugin. [Background tasks](../dev/tasks.md) show progress.
  Persistent failures point to the plugin's settings. The daily page
  survives job cleanup. Let the reader choose whether an empty day gets a
  “No new matches” item.
* **Keep the clock in Gamma.** A single [server timer](../../backend/gamma/app.py)
  checks durable schedule rows and submits work to [jobs](../../backend/gamma/jobs.py).
  The current queue deduplicates live jobs and fails interrupted jobs
  on restart. Add a persistent run key per installation, schedule and
  intended occurrence, with a lease for recovery. Use a local date for
  a once-daily schedule. Claim before dispatch and checkpoint each source
  only after its results are saved. Retry a failed Inbox delivery against
  the existing page. Do not assume one transaction spans workspace and
  account databases.
* **Define missed runs.** Store an [IANA time zone](https://docs.python.org/3/library/zoneinfo.html)
  with the local schedule. An isolated check of Gamma's [UTC backup scheduler](../../backend/gamma/backup_schedule.py)
  at 16:00 UTC yielded 08:00 Los Angeles time in January and 09:00 in July.
  Run a skipped local time at the next valid minute and a repeated one
  once. A running Gamma server works with the browser closed. A sleeping
  device-only server should produce one catch-up briefing after wake.
  Show the responsible server, next run, last result, Pause and Run now
  in the plugin's settings.

This design lets a new source feed the briefing, a new ranker change the
recommendations and a new view display them. None needs a new scheduler or a
new extension category.

## What the reference products actually do

| Decision | VS Code | Obsidian | Choice for Gamma |
|---|---|---|---|
| How a command appears | The [manifest](https://code.visualstudio.com/api/references/extension-manifest) declares contributions. [Activation](https://code.visualstudio.com/api/references/activation-events) can wait for invocation. | The [sample plugin](https://github.com/obsidianmd/obsidian-sample-plugin/blob/main/src/main.ts) registers commands and handlers in `onload`. | Read labels, contexts and required access from a manifest. Gamma renders the menu even before any code runs. |
| Who publishes | A registered publisher packages a VSIX and can [publish with the CLI](https://code.visualstudio.com/api/working-with-extensions/publishing-extension). | Authors [submit the initial listing](https://docs.obsidian.md/plugins/releasing/submit-plugin) through the Community directory. The [public index](https://github.com/obsidianmd/obsidian-releases#how-community-plugins-are-pulled) points to GitHub releases. | Begin with a repository, a submission template and a validator. Generate a static index and retain the approved bytes. |
| Which version works | The publisher and name identify an extension. The manifest specifies a version and `engines.vscode` range. | The [manifest](https://docs.obsidian.md/Reference/Manifest) has `minAppVersion` and `isDesktopOnly`. [versions.json](https://docs.obsidian.md/Reference/Versions) can lead older clients to a compatible release. | Give the extension API its own version. Keep previous releases available for older self-hosted servers and clients. |
| Who controls updates | The [extension manager](https://code.visualstudio.com/docs/configure/extensions/extension-marketplace) supports workspace disablement, specific versions and configurable automatic updates. | [Install and Enable](https://obsidian.md/help/community-plugins) are separate. Updates are manual, individually or together. | Separate install from enable. Start with explicit updates, a change summary and rollback. |
| How releases are checked | [Marketplace protections](https://code.visualstudio.com/docs/configure/extensions/extension-runtime-security) include scans, package signatures checked on install and a block list. The desktop extension host has the app's permissions. | The [directory checks each release](https://docs.obsidian.md/community-directory/manage-entry), including source and build consistency. [Restricted Mode](https://obsidian.md/help/plugin-security) disables community plugins. Enabled plugins inherit app access. | Review each exact release, provide a recovery switch and enforce data access in Gamma. A verified publisher identifies the publisher. It cannot constrain what code does. |

Use the design patterns with a Gamma-specific format. [Microsoft limits
Marketplace access](https://code.visualstudio.com/docs/supporting/faq) to the
Visual Studio family. [Open VSX](https://projects.eclipse.org/projects/ecd.openvsx)
can be self-hosted, but its registry, publisher tools and packages target VS
Code. Running it would still leave Gamma to implement the APIs that those
extensions call. Obsidian plugins likewise expect Obsidian's vault, editor
and workspace objects.

## How paper and sync extensions fit

These examples use the optional provider interfaces. A trusted extension
can implement them directly in code. A built-in adapter can implement
the same interface for a simpler data-only package. For instance, a
`paper.search` mapping supplies the search method of `papers.source/v1`.
A digest can select providers that also support a time window and paging.

[Zotero translators](https://www.zotero.org/support/dev/translators) separate
identifier lookup, website capture, import and export. Their
[test cases](https://www.zotero.org/support/dev/translators/testing) pair an
input with expected records. [Joplin's sync engine](https://joplinapp.org/help/dev/spec/sync/)
handles synchronization while each storage target provides configuration
and a file API. These are useful precedents for two different authoring
models in Gamma.

| Contribution | What the author supplies | What Gamma controls |
|---|---|---|
| `paper.search` | Approved HTTPS endpoint, query parameters, JSON field map and response fixtures | Explicit query, request limits, result preview and decision to save |
| `paper.lookup` | Accepted identifiers such as DOI or PMID, mapping to a candidate record | When an ID may leave Gamma, matching the current paper and confirming metadata changes |
| `folder.export` | Settings and a supported storage driver, initially built into Gamma | Credential, selected notes, preview, write preconditions and retry log |
| `folder.sync` | A driver with listing, stable identity, change detection and conditional writes | Scope, scheduling, saved versions, conflict review, recovery and disconnect |

The existing [browser Connector](../dev/extension.md) clips papers into
Gamma. The [assistant plugins](../../plugins/gamma/README.md) expose Gamma
to other apps. Keep both independent. For marketplace installation, reuse
the [citation-style installer](../../backend/gamma/routers/citations.py)
and [Settings UI](../../frontend/src/settings/CitationStyles.jsx) patterns
for a cached index, admin network controls, validated files and account
ownership. Give catalog downloads, provider requests and background jobs
separate switches. An operator may want a private catalog and public search.

### Search Europe PMC

A reader enables the provider in *Settings → Extensions* and chooses
*Search Europe PMC*. The dialog identifies the recipient and says
“Only your search terms go to Europe PMC.” The reader submits the query,
previews title, authors, year, journal and DOI, and can choose *Save to
library*. That separate action may contact the publisher and fetch a PDF.
Installation, opening a PDF and opening the search dialog send no query.

This sample manifest describes a new format. A reviewer can see the full
request and its mapping. A second service with the same request shape
should be installable without rebuilding Gamma.

```json
{
  "manifestVersion": 1,
  "id": "lab.europe-pmc",
  "name": "Search Europe PMC",
  "version": "1.0.0",
  "gammaApi": "^1.0.0",
  "contributes": {
    "paper.search": {
      "endpoint": "https://www.ebi.ac.uk/europepmc/webservices/rest/search",
      "queryParam": "query",
      "fixedParams": { "format": "json" },
      "records": ["resultList", "result"],
      "fields": {
        "source": "source",
        "id": "id",
        "title": "title",
        "authorsDisplay": "authorString",
        "year": "pubYear",
        "venue": "journalTitle",
        "doi": "doi"
      }
    }
  }
}
```

**Request.** The client passes just provider ID and query to a proposed
`POST /api/extensions/papers/search`. The server checks the active grant,
[paper lookup policy](../dev/paper_metadata.md) and reviewed manifest. The
first contract permits a single GET with a fixed HTTPS host and path,
URL-encoded query and approved constant parameters. No arbitrary headers,
templates, executable expressions or follow-up URLs. Reuse the DNS and
proxy protections in [net_guard](../../backend/gamma/net_guard.py) with a
dedicated transport that rejects redirects and carries no browser session,
publisher cookies or Gamma token. The current helper can follow redirects
to other public hosts. Limit query length, response bytes, time, result
count and requests per account. Redact query strings from logs.

**Response.** Read only the named JSON fields. Keep display authors separate
from structured names. Validate IDs and DOIs, render plain text and retain
the provider, source and record ID. Show a clear empty or unavailable state
instead of forwarding the search to another service. The pilot offers
Gamma's save action for valid DOIs. Keep other records available for
inspection. New services should supply fixtures for missing fields,
malformed data, duplicates, rate limits and a changed response shape.

**Where to integrate.** [Scholarly search](../../backend/gamma/ai_web.py)
currently calls OpenAlex, Crossref and arXiv. Extract the common record
handling for the new dialog. Keep the pilot out of automatic PDF metadata
lookup, which can use text extracted from the file. Require separate opt-in
for [AI search](../../backend/gamma/ai_tools/web.py), where an agent may
construct a query from private context. Preserve the existing separation
between search and save. A search provider never writes metadata directly.

### What the sample exposed

The [public Europe PMC example response](https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=malaria&format=json)
used `resultList.result` and included escaped inline tags in a title. The
sample manifest mapped all seven fields from the first record in that
`lite` response. This checked one response against the proposed mapping.
There is no provider loader in Gamma yet.

In an isolated Python check with synthetic
records, [Gamma's text cleaner](../../backend/gamma/textnorm.py) turned
`x&lt;sub&gt;2&lt;/sub&gt;` into literal `x<sub>2</sub>`. Decoding that
provider's entities before cleaning yielded `x2`. Always render the
result as text.

The existing `ai_web._merge` matched DOIs case-insensitively and filled
a missing venue, but dropped the second source's provider ID. It also
combined two synthetic records with identical titles and **different
DOIs**. Keep distinct DOI records separate and preserve all source IDs
before mixing community results with built-in ones. Displaying a single
provider's results first makes this easy to test independently.

### Export selected notes to Nextcloud

Start with an explicit **Export changes** action for one folder in a personal
workspace. It produces Markdown files that other apps can read. This tests
authorization and repeatable writes while keeping edits in Nextcloud
separate from edits in Gamma.

1. **Connect.** An owner chooses an approved HTTPS Nextcloud instance,
   account and destination directory. Use a revocable
   [app password](https://docs.nextcloud.com/server/latest/user_manual/en/files/access_webdav.html)
   and test the connection. For private network instances, require an
   explicit operator configuration. A catalog entry cannot grant access to
   the server's LAN. Follow [GitHub folders](../dev/github_folders.md) for
   encrypting secrets in `users.db`, binding them to owner and destination,
   keeping them out of backups and clearing them on loss of access.
   A directory choice inside Gamma limits what the driver may do. The
   remote credential itself may have wider access.
2. **Preview.** Use [folder manifests and note versions](../../backend/gamma/folder_sync.py)
   and filter the chosen pages on the server. Show exact filenames and
   outgoing text. The current vault export can include `gamma_id`, tags,
   links and attachment references. Define a text-only projection with
   internal IDs removed and omitted content visible in the preview.
   Exclude PDF bytes, attachments and comment threads. Recheck the source
   versions, membership and destination before sending.
3. **Write.** A Gamma-owned [WebDAV driver](https://docs.nextcloud.com/server/latest/developer_manual/client_apis/WebDAV/basic.html)
   maps each link and page ID to a stable remote path, last exported
   digest and remote version. Use [HTTP preconditions](https://www.rfc-editor.org/rfc/rfc9110.html#section-13.1)
   for creates (`If-None-Match: *`) and replacements (`If-Match` with a
   strong ETag). Verify that the target actually enforces both in an
   integration test. Where support is missing, refuse automatic replacement.
4. **Recover.** Skip unchanged notes. If a reply is lost, compare the
   remote bytes against the pending digest before retry. Save progress per
   confirmed file. Stop on unexpected edits or missing remote files and
   offer a comparison or save a new copy. Never propagate deletions in this
   pilot. Disconnect cancels queued work and forgets the credential. Explain
   that remote copies remain and the owner can revoke the app password at
   Nextcloud.

For a prototype outside Gamma, a trusted operator can already use
[the folder and notes routes](../../backend/gamma/routers/sync.py) with a
read token. [The token](../../backend/gamma/integrations.py) can read the
whole workspace. Filtering one folder in that client provides no access
boundary. A marketplace extension should receive only the approved payload,
with no Gamma token.

### What two-way sync adds

Keep the last common version, a journal of pending changes, a per-link
cursor where supported and explicit deletion records. Distinguish a partial
listing or lost permission from an actual deletion. Compare both sides to
the last common version, preview conflicting edits and use Gamma's
[normal write path](../dev/collab.md) after approval. Test interruption,
concurrent changes, disconnect mid-run, restore and two linked destinations.
[Gamma's clock](../../backend/gamma/sync_clock.py) already schedules per
workspace. Multiple links need separate progress and locking within it.

[Zotero's versioned objects](https://www.zotero.org/support/dev/web_api/v3/syncing)
and [Gamma's Zotero reconciliation](../dev/zotero_sync.md) have semantics
that a file API cannot express. Preserve those rules and the GitHub
commit checks in their own adapters. For novel protocols, evaluate an
administrator-deployed service with a small, audited interface, as in
[Nextcloud's external apps](https://docs.nextcloud.com/server/stable/admin_manual/exapps_management/AppAPIAndExternalApps.html).
Keep third-party Python outside Gamma's FastAPI process.

## Later community distribution

The community directory covers steps 1, 3, 4 and most of 6 with plain
GitHub tools ([release standard](../extensions/standard.md)), and authors run
its check in [their own repository](../extensions/publishing.md#2-check-it). Signing,
per-account installs and grants remain open. The
following lifecycle is for the public catalog, illustrated with a
data-only connector. A local author can skip it. Use the same package
identity and API version for both sources. Keep their installations and
approvals separate.

Keep the public catalog separate from each installation. The public host
serves the same files to everyone. The Gamma server knows who installed
what. The client knows which actions make sense in the current view.

```mermaid
flowchart TD
    accTitle: How a reviewed extension reaches a reader
    A[Author submission]
    B[Validation and maintainer review]
    C[Signed catalog and provider manifests]
    D[Gamma server]
    E[Account installs in users.db]
    F[Gamma checks grants and runs the driver]
    G[Approved paper or storage service]
    A --> B --> C
    C -->|Verified download| D
    D --> E
    E -->|Reader enables and invokes| F
    F -->|Approved fields only| G
```

1. **Publish.** Give authors the schema, example providers, a local validator
   and a preview against saved responses. A publisher submits a pull request
   with the manifest, fixtures, license, source revision, privacy policy,
   service terms, requested destinations and release notes.
   Maintainers verify namespace ownership, reserve `gamma.*`, and review
   transfers and each version. CI validates untrusted data without executing
   author scripts. Only the protected release job can sign or publish.
2. **Distribute.** Generate a static index and immutable, versioned files
   from reviewed inputs. Bind each ID and version to its API range, supported
   hosts, byte count and digest. Sign the catalog with version and expiry
   metadata, and verify against a trusted root shipped with Gamma.
   [The Update Framework](https://theupdateframework.io/docs/overview/)
   provides a model for key rotation, freshness and rollback protection.
   A digest copied from an untrusted download alone proves no authorship.
3. **Discover.** Add *Settings → Extensions* with *Browse*, *Installed* and
   *Updates*. Show author, source, compatibility, release notes, reporting
   link, destination, data sent, retention policy and whether the service
   charges or needs a key. Fetch the index on demand through Gamma's
   [guarded network path](../../backend/gamma/net_guard.py) from an approved
   origin. Search locally on the server. No query, page title, workspace ID
   or installed list needs to go to a public registry. Fetching a package
   still reveals the requested file to its host.
4. **Install.** The client sends ID and version to the server. The server
   resolves them against the verified catalog, checks compatibility, quota,
   bytes and schema, then stores the verified manifest disabled in
   [users.db](../dev/user_db.md) for that account on that server. An admin
   can turn off downloads or all extensions. An imported file cannot
   silently replace an official install or inherit its grants.
5. **Enable.** Let the person opt in for the current workspace. Store their
   choice separately from the shared document. Never activate from a shared
   page, backup, clone or another member's settings. Use
   [personal-session checks](../../backend/gamma/auth.py) for management,
   exclude guests, share links and integration tokens, and enforce
   [workspace roles](../dev/workspaces.md) on each operation. Show *Connect*
   only for a provider needing credentials. Test the connection from Gamma
   and expose only a masked status. Recheck grants on each job, discard
   stale results on workspace switch and stop jobs on disable or revocation.
6. **Update or recover.** Offer the newest compatible, unrevoked release.
   Show changed behavior and request any new grants before switching.
   Validate and stage first, switch atomically, retain the last good version.
   Failed updates leave the old version active. A verified revocation stops
   the affected version and prevents rollback to it. Disconnected servers
   learn about revocations only on refresh. Suspend outbound operations
   when trusted catalog metadata expires.
   Provide a start-with-extensions-off path independent of normal loading.
   Uninstall disconnects links and clears credentials, grants and
   registrations. Keep saved papers and notes. Clean up account records
   on account deletion.

The tradeoff is reviewer time on every release. Track the time from
submission to publication and the most common rejections. If routine
updates queue up, automate checks on changes to known providers first.
A dedicated publishing service becomes useful when
maintainers need private submissions, delegated ownership or a review queue
that repository tools cannot handle.

## Suggested build order

1. **Local extensions.** Load a watched folder, list enabled packages in
   Settings and register a command, a React window and a layout preset.
   Use *Reading Layout* as the test. Confirm that dragging the window,
   switching pages, reloading and disabling preserve the draft and the
   reader's own arrangements. Add the trusted layout function for Notes
   above PDF after the preset works.
2. **Headless actions.** Build *Daily Papers* as a second package. First
   run it manually against a fixture, then schedule it with all tabs closed.
   Exercise a restart after page creation, a repeated clock hour and a
   fetch failure. Verify one intact page and one Inbox entry.
3. **Composition.** Install a second paper source separately. Let the user
   select it in Daily Papers without editing the briefing code. Remove it
   again while the window is open. The remaining sources should work and
   the settings should explain the unavailable choice. Use Nextcloud to
   test work that writes outside Gamma.
4. **Community.** Add Browse and Updates to the same manager. Publish a
   reviewed search provider and update it. Test compatibility, revoked
   releases, changed destinations and rollback. Defer a dedicated
   publisher portal until the review workload warrants it.

### Distribution beyond the self-hosted web pilot
* **Packaged apps.** Treat the distribution channel as a separate gate,
  including when the shell connects to a newer remote server. [Joplin](https://joplinapp.org/help/apps/plugins/)
  limits iOS installation to recommended plugins. [Apple's guidelines](https://developer.apple.com/app-store/review/guidelines/)
  §§2.4.5(iv), 2.5.2 and 4.7–4.7.5 cover Mac App Store downloads and
  conditions for plug-ins, including moderation, consent, native APIs,
  universal links and age controls. [Google Play](https://support.google.com/googleplay/android-developer/answer/9888379?hl=en)
  distinguishes interpreted code from downloaded binaries and still
  requires policy compliance. [Microsoft Store](https://learn.microsoft.com/en-us/windows/apps/publish/store-policies)
  limits dynamic changes to advertised functionality. Check each build
  before enabling distribution there. A data format alone cannot guarantee
  store approval.
