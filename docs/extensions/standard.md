# Gamma extension compatibility and release standard

**Current extension API 2.7.0** · [Build](README.md) · [Publish](publishing.md) ·
[API reference](../dev/extensions.md) · [The directory](#the-directory)

This standard applies to official, community and personal extensions.
The goal is for a maintainer to update Gamma independently of an extension,
and for a server operator to know exactly which code can run.

## Keep four versions separate

| Version | Owner | Where to find it | What changes it |
|---|---|---|---|
| Gamma application | Gamma maintainers | Server build | Any application release |
| Extension API | Gamma maintainers | [Host contract](../../backend/gamma/extensions/manifest.py) | A change to the public extension interface |
| Extension package | Extension author | `version` in `gamma.json` | A new package release |
| Extension data format | Extension author | A field or key in private storage, when needed | A change to how the package reads its data |

The manifest's `apiVersion` declares which **extension API** the package
requires. The application version does not participate in the check.
An extension may ship dozens of releases with the same API requirement.

## Declare compatibility

Keep the package id stable across releases and API upgrades. New public
packages should use a publisher prefix such as `alba.reading-tools`. The
[directory](publishing.md#1-prepare-the-repository) requires the GitHub name
of the repository's owner there. A fork that needs its own settings and
storage must use a new id. Saved tabs, layouts, preferred launch views and schedules
refer to contribution ids. Keep those ids stable when changing titles or
moving a view. The first view receives Inbox targets and serves as the
fallback when a previously selected view disappears.

```json
{
  "id": "alba.reading-tools",
  "name": "Reading tools",
  "version": "1.4.2",
  "apiVersion": 2,
  "views": [{ "id": "summary", "location": "tab" }]
}
```

Use the lowest API version that supplies every **required** capability.
Detect an optional capability at the point of use. For example, check
`gamma.workspace.createPage` before offering a button that writes to a
library. A workspace can also withhold that capability because of its
permissions.

| Manifest value | Meaning | Host 2.0.0 | Host 2.1.0 to 2.3.0 | Host 2.4.0 or 2.5.0 | Host 2.6.0 | Host 2.7.0 | Host offering only 3.0.0 |
|---|---|---|---|---|---|---|---|
| `2` | Any API 2 host, equivalent to `"^2.0.0"` | Yes | Yes | Yes | Yes | Yes | No |
| `"^2.1.0"` | At least 2.1.0 within major 2 | No | Yes | Yes | Yes | Yes | No |
| `"^2.4.0"` | At least 2.4.0 within major 2 | No | No | Yes | Yes | Yes | No |
| `"^2.6.0"` | At least 2.6.0 within major 2 | No | No | No | Yes | Yes | No |
| `"^2.7.0"` | At least 2.7.0 within major 2 | No | No | No | No | Yes | No |
| `3` | Any API 3 host | No | No | No | No | No | Yes |

There is no API 3 yet. Use a positive JSON
integer or a caret followed by three numeric components. Bare strings
such as `"2"`, partial versions, wildcards, comparators, prerelease suffixes
and ranges spanning majors are unsupported. Package releases use
`MAJOR.MINOR.PATCH` with no leading zeroes except zero itself.

### What each version added

| API | Gamma | New |
|---|---|---|
| 2.0.0 | 0.5.2 to 0.5.5 | Named actions, several views, commands, layouts, private storage and a schedule for each action |
| 2.1.0 | 0.5.6 | The manifest fields [`permissions`](../dev/extensions.md#permissions) and [`chat`](../dev/extensions.md#actions-for-the-assistant), [`ctx.ai`](../dev/extensions.md#ask-the-persons-ai-model), [`ctx.save`](../dev/extensions.md#save-during-a-long-action), [`ctx.configure`](../dev/extensions.md#server-entry-point), `state.permissions`, `gamma.permissions.request` and [`gamma.chat.quote`](../dev/extensions.md#browser-entry-point) |
| 2.2.0 | 0.5.7 | [`gamma.workspace.papers`](../dev/extensions.md#browser-entry-point), which lists the papers in the library. An optional service: a package that checks for it can go on asking for an earlier version |
| 2.3.0 | 0.5.8 | No size limits on [what a package stores](../dev/extensions.md#storage), nor on arguments and results. A package for an older Gamma has to live with 32 KiB of settings, 1 MiB per value, argument object and interactive result, 512 values and 32 MiB in all there |
| 2.4.0 | 0.5.8 | [`ctx.ai.decide` and `ctx.ai.decisions_available`](../dev/extensions.md#decisions) for questions about a text using the existing `ai` permission. |
| 2.5.0 | 0.5.9 | No daily cap on a package's [AI requests](../dev/extensions.md#ask-the-persons-ai-model). Gamma still counts them, and the error kind `limit` is gone. A package for an older Gamma has to live with 200 requests a day for each person there |
| 2.6.0 | In development | [A line of calls](../dev/extensions.md#jobs-and-recovery) for each account and package: a background call that finds the package busy waits its turn and answers `queued: true`, where it got a 409 "Another action is running", and calls no longer share a running job. [`ctx.queue`](../dev/extensions.md#follow-ups) for a follow-up, `ctx.progress(done, total, message)` shown in the tray (Gamma's own keywords are gone), `ctx.action`, `ctx.queued_by` and `ctx.api_version`. `state.job`, `state.waiting`, `state.last` with the reason a call ended and why a follow-up didn't line up, `state.host`, `state.ai`, `gamma.backend.stop` and a `kind` on every 409. [`ctx.ai.status`, `limits`, `usage` and `today`](../dev/extensions.md#ask-the-persons-ai-model), `decide` with messages and pictures, the error kinds `images` and `invalid`, and `cut_off` for a cut decision. The decision bounds of the protocol, and no prompt cap of Gamma's own. [`ctx.FetchError`](../dev/extensions.md#fetch-errors) with a `kind` for each failure. No new manifest field: a package that checks for these can go on asking for an earlier version, and there meets the 409 and the old limits |
| 2.7.0 | In development | [Questions and feedback](../dev/extensions.md#questions-and-feedback), [forms and custom dialogs](forms.md), [view widgets](widgets.md), `actions`, `confirmClose` and `gamma.workspace.pages()`. New manifest fields for manual inputs, scoped styles and dialog sizes. [Live preview, playground and diagnostics](development.md). |

**A manifest with `permissions` or `chat` must require at least API 2.1.0**,
also when the package works without them. An older Gamma refuses a field it
doesn't know, but looks at the version first. So it calls that release
incompatible and offers the newest one it can run. Keep that release working,
and correct it if you must, since these servers stay on it.

To support older servers with the same release, leave both fields out, say
`2`, and look for the rest when you need it, as with
`getattr(ctx, "save", None)`. A package that declares no permission has none,
so `ctx.ai` is never available to it.

**A manifest with `actions[].inputs`, `views[].size` or `cssScope` must require at
least API 2.7.0**. Check for `gamma.ui` and the `ui` prop in older clients.
Validate manual arguments in Python too. A browser predating the form
can still send an empty object to the action.

`apiVersion` is about the server. The app in the browser can be older, such as
a window that was open during an update or a phone's app that connects to the
server. Check for what the browser API gained later, as with
`gamma.permissions?.request("ai")`. In a window older than API 2.6.0, the
answer of `gamma.backend.call` has no `queued` and `gamma.backend.stop` is
missing: call it as `gamma.backend.stop?.(id)`. The state comes from the
server, so `state.job` and the other new fields are there.

**On a mismatch**, Gamma skips the package before importing Python or
serving browser assets. Settings shows the requirement and the server API.
Existing activation, configuration, triggers and private storage stay in
place. Jobs do not run. Restoring a compatible package under the same id
and restarting the server restores the previous activation. **Clear data**
permanently deletes that state.

## Evolve the public API

Gamma maintainers use [Semantic Versioning](https://semver.org/spec/v2.0.0.html)
for the extension interface. The contract includes manifest fields,
exports, browser services, server context, action and event payloads,
error behavior and persistence guarantees in the [reference](../dev/extensions.md).

| Change | Example | Required action |
|---|---|---|
| Patch | Correct a bug to match documented behavior | Keep valid packages working. Add a regression test. |
| Minor | Add an optional event, view property or service | Keep existing defaults. Document the first version providing the addition. A new manifest field also needs a rule in the [manifest reader](../../backend/gamma/extensions/manifest.py) (`_needs`) and in the [schema](gamma.schema.json): a package that uses it has to ask for that version, such as `^2.1.0`. The loader and the [directory's check](#rules-for-a-listing) share that reader. An older server refuses fields it does not know, and one such official entry makes it refuse the whole directory. |
| Major | Remove a service, change a callback signature or reinterpret a stored value | Deprecate first, provide a migration path and test old and new packages. |

**Generalize while building the extension.** When a feature exposes a
reusable operation, improve the shared API in the same change. Exercise
it with a second use case. Keep the provider's URLs, ranking, result
shape, retention and delivery decisions in its package. Never select a
code path in the host by package id. Follow the
[host contribution rules](../dev/extensions.md#evolving-the-host).

### Before the next breaking change

1. Publish a replacement and a migration example in a compatible release.
   Mark the old interface deprecated and state when support will end.
2. Plan to support both the new and previous major during the transition.
   Test the old manifest, frontend callbacks and server actions through a
   compatibility adapter. A higher version number alone proves nothing.
3. Test existing official releases and an unrelated fixture against each
   advertised API. Include saved state, disable and rollback. Update the
   checker, editor schema, starter, API reference and compatibility table.
4. Announce the last release for the old major and the first for the new
   one. Retain the older release pins.

This is the policy for the next transition. The current host exposes API 2
only. The [API 1 migration](../dev/extensions.md#upgrade-from-api-1)
preserves data but requires updated extension code.

## Choose a compatible release

Run the following commands from `backend/` in a Gamma checkout.

```sh
curl -fsS https://gammapdf.com/extensions/official.json -o /tmp/official.json
venv/bin/python -m gamma.extensions resolve /tmp/official.json daily-arxiv
venv/bin/python -m gamma.extensions resolve /tmp/official.json daily-arxiv --api 1.0.0
```

The first `resolve` targets this checkout's extension API. The second looks
up a release for a different server. The resolver filters by the declared
requirement, then compares package versions numerically. The highest
compatible release wins, regardless of file order. The result includes the
repository URL and full commit id. An unknown id, malformed entry,
duplicate release or lack of a compatible version exits nonzero.

The lookup itself works offline, on that copy. It does not contact GitHub, install code,
change a checkout or add API 1 support to a server. The operator chooses
and installs the revision. For example, to inspect the API 2 release of
Daily arXiv in a new directory, use the repository and commit that the
first `resolve` returned.

```sh
stage="$(mktemp -d)"
git clone --no-checkout https://github.com/tim4431/gamma-daily-arxiv.git "$stage/daily-arxiv"
git -C "$stage/daily-arxiv" checkout --detach "<commit>"
venv/bin/python -m gamma.extensions check "$stage/daily-arxiv"
```

Review the source and run its tests in isolation. A commit id identifies
the revision. It does not establish who reviewed it. Do not install
unreviewed Python on a shared server.

## Migrate package data

Use a package-owned marker such as `dataVersion` **inside a stored value**.
The host does not run migration hooks from a manifest field. The host's
`storageVersion` detects concurrent writes, and `revision` detects
configuration changes. Neither describes the package's data format.

The example below upgrades an old integer counter on the first write.
An unknown future format is left untouched.

```python
def increment(ctx, args):
    old = ctx.storage.get("counter", 0)
    if type(old) is int:
        value = old
    elif isinstance(old, dict) and old.get("dataVersion") == 2:
        value = old["count"]
    else:
        raise ValueError("Install a release that understands this counter.")
    ctx.storage["counter"] = {"dataVersion": 2, "count": value + 1}
    return value + 1

actions = {"increment": increment}
```

Run the conversion and its marker in the same action. Gamma commits
staged storage writes together on success. Browser-only packages can
use `gamma.storage.update({ set, delete }, before)` for a single atomic
write. Capture `before` with `await gamma.getState()` before reading
the data. See [concurrency and retries](../dev/extensions.md#storage).
Test a fresh account, every supported old shape, reopening converted
data, interrupted conversion and an unknown newer shape. Design remote
side effects to tolerate a retry.

## Update and roll back

1. Record the installed repository and commit, server API, configuration
   and data format. Before a format change take a restorable server
   backup. Private extension state lives in `users.db` and is excluded
   from workspace exports.
2. Test the candidate against a disposable copy. Check old settings,
   actions, schedules and the previous version's ability to read the
   resulting data. Keep the previous checkout outside the discovery root.
3. For a managed install, use **Update…** and
   inspect the source comparison before accepting. For an operator
   folder, stop the server, replace the package, restart and reload the
   browser. Leave only one directory per id. Check Settings and run a
   representative action.
4. If the update fails, restore the previous revision
   only if it can read the current data. Otherwise apply a tested reverse
   migration or recover the affected data from backup. A whole-server
   restore can overwrite other accounts' newer work. Gamma does not
   perform an automatic downgrade.

## Release checklist

- [ ] Keep the package and contribution ids stable. Bump the package
  version. Publish a new commit for a correction and leave past release
  pins unchanged.
- [ ] State the minimum extension API and test it on the oldest supported
  host and the current one. Validate `gamma.json` with the
  [editor schema](gamma.schema.json) and the [check](publishing.md#2-check-it).
- [ ] Test a clean installation, an upgrade, a disable and a recovery.
  Exercise a second account for private data, a read-only workspace for
  write commands and a narrow window for views, where applicable.
- [ ] Try it without each [permission](../dev/extensions.md#permissions) it
  asks for, with none answered and with one taken back.
- [ ] Document installation, dependencies, network destinations, data
  retention, credentials, upgrade steps and rollback limits. Keep local
  data, secrets and build caches out of the repository.
- [ ] Publish the reviewed files at an immutable revision. A Git tag such
  as `v1.4.2` can point to it. The directory records the full commit.

## The directory

gammapdf.com holds the one register of extensions, in a
[database](../../sites/migrations/0001_extensions.sql). An extension is a row,
and so is each of its releases. Servers read
`https://gammapdf.com/extensions/index.json`, and the
[website](https://gammapdf.com/extensions/) shows the same rows. Both follow
the database at each request, so a new listing needs no new version of the
website or of Gamma. This repository has the rules and no list. The
index has two parts.

```
{"schema": 1, "official": {id: entry}, "community": {id: entry}}
entry = {"name", "repository", "manifest", "releases": [{"version", "apiVersion", "commit"}],
         "stars"?, "updated"?, "withdrawn"?}
```

Both use the same package checks. Their approval rules differ.
The part an entry is in says what it is, so no field of a package can claim
to be official. A daily job writes `stars` and `updated`, the last push, from
GitHub.

**The directory only grows.** An entry keeps its repository and every
release keeps its commit. Once present, the `withdrawn` field stays even
when its reason is cleared. Servers keep their last copy if a new one
loses any of these. The database refuses such a change, whoever writes it.
A community entry may move to `official` with the same repository and
releases.

### Rules for a listing

[What a listed package needs](publishing.md#1-prepare-the-repository) is
one set of rules in [tools/extension_directory.py](../../tools/extension_directory.py).
It checks a submission, the daily update and a maintainer's `add`, for both
parts. One rule differs: an official id need not start with the owner's
name. `try` gives the author the same answer for a folder. It reads the files and
never imports or runs them. Authors run it on every push through
[check-extension.yml](../dev/github_actions.md#check-extensionyml), with the
rules of `main`. A stricter rule there turns their runs red, so change the
[table for authors](publishing.md#1-prepare-the-repository) with it.

`python tools/extension_directory.py check` reads the published index, runs
the rules that need no network over every entry, and keeps the index within
4 MiB.

### List, update and withdraw an extension

The [extension-directory workflow](../dev/github_actions.md#extension-directoryyml)
checks a [submission](publishing.md#4-submit-it) when the issue opens.
It also scans the newest version tags daily or when a maintainer chooses
**Run workflow → look for new versions**. It skips withdrawn entries.

- **First listings and community updates** require [maintainer review](review.md).
  The scan opens a review issue for a new community version that passes.
  The report links to the checked commit and, for an update, compares it
  with the newest listed release.
- **Official updates** can be listed automatically by either route. The
  newest version tag must pass the checks and match the id and repository
  of an existing official listing. The workflow pins the checked commit.

**Approve on the issue.** Wait for the newest check on the current
request to pass and review that commit. A maintainer with write access
can post a new comment containing only `/approve` or add the
`extension-approved` label. Either action starts publication immediately.
The workflow verifies that the issue remains open and the request and
approval still match. Editing a comment to add the command has no effect.
After a submission edit, review the new report and approve again.

**List by hand.** Under **Actions → extension-directory → Run workflow**,
choose **list**. Give `owner/repo`, the version tag and the full
40-character commit SHA you reviewed. If the tag has moved, check the
new commit before trying again. The listing records the workflow run.

**Withdraw.** In the same form choose **withdraw** and give the package
id and a reason for the people who have it installed. Their servers keep
the installed code. Submissions and the daily check leave the entry
alone. An empty reason lists the extension again.

The workflow reads back the listing or withdrawal from the published
index. On success it closes a submission issue with a link to the
listing. If the run stops after writing, check the index before retrying.
Once published, a release stays listed even if the approval is removed.

The tool prints the change as SQL and has no access to the database.
To inspect a proposed change, run it from the repository's root with
Python 3.12 and substitute the reviewed SHA.

```sh
python tools/extension_directory.py add owner/repo --ref v1.0.0 --commit "<full commit SHA>"
python tools/extension_directory.py withdraw owner.tool "Why it left"
```

The [website's guide](../../sites/README.md#the-database) says how a
maintainer runs a statement, keeps a copy and restores one.

### Add an official extension

Gamma's maintainers write or review official extensions. Review the
package and its tests, then choose **list as official** with `owner/repo`,
the version tag and the full reviewed SHA. The same choice promotes a
community entry. A promotion requires the newest version, since the
designation applies to the whole entry, including older releases. Add a
row to the [official list](README.md#official-extensions). Neither the
package nor an issue can give it that designation. Granting official
status lets future releases from that repository enter the directory
automatically after checks.

Each key in the index is the stable package id. Its object contains
`name`, an HTTPS GitHub `repository`, the `gamma.json` of the newest release
as `manifest` and a `releases` array, newest first. Each release has the
manifest's `version` and `apiVersion`, plus the complete 40-character Git
`commit`, since a tag or a branch can move after the check. Older releases
stay, so a server with an older extension API still finds a compatible one.

The [website](../../sites/README.md#extension-directory) draws one listing
page per id. Include these checks in the release review.

- The published commit matches the version, entry files and API requirement.
- Both the website and Gamma show the intended name, description,
  contributions, chat actions and permissions. An older supported host
  selects its own compatible commit.
- The reason for a permission is true. A chat action with `"changes": false`
  changes nothing on another service either, which Gamma cannot see.
- No existing version changes repository or commit. Release corrections use
  a new version. Admins refresh metadata and review each code update separately.

A package's own tests live in its repository, which explains how to run
them. Keep them offline and independent of the host.

From `backend/`, run `venv/bin/python -m pytest tests/test_extension_manifest.py
tests/test_extension_market.py tests/test_extension_directory.py tests/test_extensions.py -q`,
from the repository's root `python -m unittest discover -s tools -p 'test_extension_directory.py'`,
and `npm test` from `sites/`. Run the package's own tests and the
[extension browser scenarios](../../frontend/tests/e2e/scenarios/extensions.mjs)
before merging.
