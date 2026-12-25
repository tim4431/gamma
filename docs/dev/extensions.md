# In-app extensions

**Extension API 2.0.0** · [Build an extension](../extensions/README.md)
· [Publish it](../extensions/publishing.md)
· [Compatibility and release standard](../extensions/standard.md)
· [Manifest schema](../extensions/gamma.schema.json)

Choose **Extensions…** in the account menu, **Browse extensions** in
**Settings → Extensions**, or **Browse extension marketplace** in the
command palette. The marketplace joins installed packages and the
[directory](#the-directory) by id. Each person decides which packages to enable. Use
**Open** there or choose a launcher from the account menu. The compact
layout lists launchers under **More**. Top bar buttons are opt-in.
The command palette lists views, commands and layout presets.

Gamma ships no extension and no list of them. It asks gammapdf.com which
ones exist, [official ones](../extensions/README.md#official-extensions)
included. [Daily arXiv](https://github.com/tim4431/gamma-daily-arxiv)
opens a workspace tab and runs Python on the server. The [starter](../../examples/gamma-extension/README.md)
runs entirely in the browser and contributes a dock window, dialog,
command and layout. Both are normal packages. The [Gamma Connector](extension.md)
is a separate browser add-on. See the [research note](../research/extension-marketplace.md)
for the marketplace and further editor integration proposals.

## Evolving the host

**Improve the shared extension system whenever building or updating an
extension reveals a more general design. Do it in the same change.** This
applies to first-party packages, personal tools and community contributions.

1. Identify the reusable operation behind the feature. For example, a
   search box needs a named action with arguments. A reminder needs an
   optional trigger and an Inbox target. A panel needs a place to mount.
2. Reuse an existing service when it fits. When it does not, extend the
   shared API at the point that owns the behavior. Keep every independent
   capability optional. A visual tool can work without Python, a server
   action without a view, and either without a schedule.
3. Keep provider URLs, result schemas, ranking, duplicate detection,
   chronology, retention and notification policy in the package. The host
   and its tests must work with no package installed. Never branch on a
   package id, or copy or import a package into this repository.
4. Demonstrate the improvement with a different use case. Test the shared
   behavior without the original package installed. Test policy in the
   package. Include disabling, failure or a stale response where relevant.
5. Update this guide, the starter or examples and the affected topic docs.
   Preserve existing data with a numbered migration. Document incompatible
   API changes and how to upgrade an independently installed checkout.

A single extension's unusual algorithm can stay in that extension. Add
a shared capability when a second, unrelated use can be explained.

## Install, update and recover

### Install from the marketplace

The direct-download desktop app lets its local server admin install
extensions. On a self-hosted instance, an admin first turns on **Settings →
Extensions → Allow installs**, which gives that power to **all server
admins**. Installing something while it is off asks the same question and
then goes on. No restart is needed.

The switch is the server option `extension_install`, off by default and
saved with `PUT /api/admin/settings`, which takes a signed-in admin and no
integration token. A change acts at once (`follow_switch` in
[market.py](../../backend/gamma/extensions/market.py)). One made with
`manage.py set-option extension_install on|off` acts within about a minute
(`follow_saved_switch`). Off, every GitHub package stops for everybody. Its
files, activations, settings, schedules and data stay, and all of it is
back when the switch is on again. A thread or process that a package
started by itself ends only when Gamma restarts.

`GAMMA_EXTENSION_INSTALL` on the server process overrides the switch, which
then shows as fixed. `0` is for an operator whose admins should only manage
accounts, and `1` for a server set up by script. Without the variable the
switch decides again, and it is off until an admin turns it on. In Docker,
set the variable on the Gamma service and recreate that container. Gamma
0.5.4 and older have no switch and need `1`.

Hosted and demo servers and the servers embedded in mobile and store
builds refuse GitHub installations. A web or mobile client connected to
a different server sees the capabilities of that server.

1. In **Extensions…**, select a listing and choose **Install…**,
   or use **Add from GitHub…**. Paste `owner/repo` or a public GitHub
   repository URL. A branch, tag or commit is optional. A GitHub
   `/tree/` link fills both fields. The package must be at the repository root.
2. **Check extension** resolves the reference once, downloads that exact
   commit and inspects the manifest and entry files. Inspect the linked
   source. The review lasts ten minutes and belongs to the requesting
   account. The server retains at most four unconfirmed reviews and drops
   that account's oldest first. A withdrawn package gets a reason instead
   of a review.
3. **Install on server** uses the checked bytes. Python module code runs
   immediately on install and again at startup. It has the server process's
   access to files, credentials and every account's data. JavaScript runs
   in the signed-in app after activation. Install only trusted code.
4. Choose **Enable and open** or turn on the account switch. Installing
   never activates the package for a new user. Listeners without a
   launcher show **Enable**.

**Update…** reviews a newer revision of the same repository
([which one](#updates)). The preview includes a comparison link. Updates replace
the code for everyone, refresh views and keep activations. An incompatible
manifest, failed import or stale review leaves the previous release in
place. **Reinstall…** puts the same commit back where the installed files
fail to load, and keeps those files if that fails too. Import-time side effects cannot be undone. Use the previous commit
to roll back only when the [data format allows it](../extensions/standard.md#migrate-package-data).
An update of Gamma never changes an installed extension. The marketplace never
overwrites operator folders or changes the source repository of a managed
installation.

### Server files and permissions

| Location | Contents |
|---|---|
| `GAMMA_DATA_DIR/extension-packages/code/` | Extracted GitHub revisions in separate directories |
| `GAMMA_DATA_DIR/extension-packages/catalog.json` | The directory as this server accepted it, and when it last asked |
| `GAMMA_DATA_DIR/users.db` → `settings` → `extension.install:<id>` | Server-wide repository, requested ref and active commit |
| `GAMMA_DATA_DIR/users.db` | [Per-account data](#storage), including settings, triggers and private storage |

Keep the managed directory writable only by the server and its operator,
outside any workspace, upload or synced folder. Use a single Gamma process
per data directory because the running registry and review tickets live in
that process. The server commits the active revision and the affected
account changes in one transaction before switching the running code.
If the transaction fails, Gamma keeps the previous release. One install or
removal runs at a time. The package is unpacked and imported outside the
lock every extension request takes, so a slow module holds up nobody else.
An interrupted install leaves an `.install-*` folder that the next start
removes. Other folders stay, since a restored database may need them.

Back up the managed directory with the database to preserve the code.
Restoring the database alone keeps the installation records and account
data. For a missing revision, restore the corresponding trusted code folder
and restart, or uninstall the unavailable entry and review a fresh install.
Gamma never downloads code automatically during recovery.

Every signed-in account can browse the marketplace. `preview`, `install`
and `remove` require a server admin session, the matching `X-Gamma-User`
header and an eligible server ([routes](#marketplace-routes)). Guests, share
links and integration tokens cannot use the marketplace. The existing per-account endpoints still handle activation,
settings, storage and actions. Clients include the displayed `build` and
account `revision` in configuration requests. If a server update changed
the build before the first activation, HTTP 409 asks the client to reload
and review the new version. Older clients can omit `build`.

### The directory

[The public index](https://gammapdf.com/extensions/index.json) has an
`official` and a `community` section, read from the
[database of gammapdf.com](../../sites/README.md#the-database). It is the only
register: Gamma ships no list, so a server lists nothing until it has read
the index once. After that it works from its own copy, also offline.
[directory.py](../../backend/gamma/extensions/directory.py) reads the index
and never downloads a package.

- **When.** Opening the marketplace or **Settings → Extensions** shows the
  copy on this server and refreshes it once it is six hours old. After a
  failure the next automatic try waits ten minutes. An admin's **Check for
  updates** asks at once, unless the last answer is under a minute old. One
  refresh runs at a time. The admin who asked waits for it, and so does
  everybody on a server without a copy.
- **What is accepted.** A published directory only grows. An entry keeps its
  repository, every release with its commit, and its `withdrawn` key. An
  official entry that breaks this rejects the whole index. A community entry
  that is malformed, breaks it or takes another entry's id or repository is
  logged and left out, and the entry accepted earlier stays. A community
  package can become official with the same repository and releases.
- **What is stored.** `catalog.json` holds the accepted entries, never the
  download, so a refused one does not return at the next start. The bare map
  of official packages an older server wrote is read with its pins.
- **Withdrawn.** An entry with a reason in `withdrawn` cannot be reviewed,
  installed or updated, by its id or its repository. The check runs again
  before an install. An installed copy keeps running and shows the reason.

The server option `extension_directory` (**Settings → Server → Online
services**) turns off the index, the update checks and the documentation of
packages that are not installed. **Add from GitHub…** still works. Hosted,
demo and store builds never contact either site
([policy.py](../../backend/gamma/extensions/policy.py)).

### Updates

| Installed | Follows |
|---|---|
| A package of the directory, by repository and id | Its listed releases: the newest compatible one, read from the copy on this server. Never a branch commit |
| From a branch, or with no reference | That branch, or the default branch. Any new commit is an update |
| From a version tag such as `v1.2.0` | The newest version tag whose manifest is compatible, looking at the three newest |
| From a commit | Nothing |

Packages outside the directory are checked on GitHub only when an admin
presses **Check for updates**, so opening a page never tells GitHub what is
installed. The version comes from `gamma.json` at the new commit and is a
hint. The review reads the real archive. An unreachable repository is logged
and skipped. A rate limit or no connection ends the check, which takes about
45 seconds at most ([updates.py](../../backend/gamma/extensions/updates.py)).
An update installs the exact commit that was found and keeps following the
same branch, or the new tag.

### READMEs

The marketplace shows the `README.md` at the top of a package. A GitHub
install is read from the files on this server, any other listed package
from GitHub at its listed commit. An operator's folder
is private and never served, even when it uses a listed id. A README can
have 256 KiB and each picture 4 MiB. Only PNG, JPEG, GIF and WebP pictures
inside the package are served. The answer names a `build`, and pictures are
requested with it, so a page never mixes two releases
([readme.py](../../backend/gamma/extensions/readme.py)).

### What the marketplace contacts

Opening **Settings → Extensions** or the marketplace lets the server read
the directory from gammapdf.com, at most every six hours. The request says
nothing about what is installed. GitHub is contacted in two cases. An admin
asks for it, with **Check for updates**, a review or an installation. Or
the page of a listed package whose files are not on the server is shown,
which then reads its README and pictures from the listed commit. On a wide
window the marketplace shows the first extension's page by itself.
The browser gets all of this from the Gamma server. An admin can turn the
directory off in **Settings → Server**, which leaves only reviews and
installations. A hosted, demo or store build contacts neither site.

### Operator folders

Install code once per server. Each immediate child of `GAMMA_EXTENSIONS_DIR`
can be a Git checkout containing `gamma.json`. From the root of a source
checkout, a development installation with the starter and Daily arXiv looks
like this.

```sh
export GAMMA_EXTENSIONS_DIR="$HOME/gamma-extensions"
mkdir -p "$GAMMA_EXTENSIONS_DIR"
cp -R examples/gamma-extension "$GAMMA_EXTENSIONS_DIR/reading-count"
git clone https://github.com/tim4431/gamma-daily-arxiv.git "$GAMMA_EXTENSIONS_DIR/daily-arxiv"
```

Keep a single copy per package id.
Set the environment variable on the actual server process. Restart Gamma
after changing installed code and reload the browser. In Docker, mount the
directory read-only, for example at `/opt/gamma-extensions`, and set the
variable to the container path. Keep operator checkouts outside the data
directory, uploads and synced folders. Pin reviewed revisions. This path
can also host code from private repositories. Managed GitHub installs
are discovered separately. A folder wins a duplicate id.

### Recovery

| Operation | Effect |
|---|---|
| Disable | Removes launchers and open views for the account, disposes listeners, stops scheduling, invalidates pending writes and archives Inbox items. Keeps preferences and storage. |
| Clear data | After disabling or removing a package, deletes preferences, storage and related Inbox entries. Existing workspace pages remain. Task summaries follow normal job retention. |
| Uninstall… | Removes managed code for everyone, turns off all account switches, cancels work and prevents late writes. Settings, private storage and schedules remain available after an explicit re-enable. |
| Remove a folder and restart | Stops discovery for everyone. Stored accounts appear as unavailable. Reinstalling with the same id restores access to the data. |
| Open with `?extensions=off` | Skips extension code in this browser tab. Server schedules continue. |
| Turn off **Allow installs** | Stops managed GitHub code for everyone and blocks new installations. Operator folders still run. Turning it on brings everything back, so uninstall a bad package first. |
| Start with `GAMMA_EXTENSION_INSTALL=0` | The same from the start, whatever the switch says, for a package that keeps Gamma from starting. |
| Start with `GAMMA_EXTENSIONS_DIR=""` | Disables discovery and scheduled invocations on the server. |

### After Gamma 0.5.3

Gamma 0.5.2 and 0.5.3 included a copy of Daily arXiv 0.2.1. Later versions
include no extension. An update replaces Gamma's own files, so that copy goes with it,
and Gamma never downloads an extension's code by itself, since that code
runs with the server's access. Everybody who had it on keeps their settings,
lists and schedule, listed under **Settings → Extensions → Saved data**. An
admin [installs it](#install-from-the-marketplace) once, then each person
turns it on again and has everything back. Until then the daily check
doesn't run. A self-hosted server needs [installs allowed](#install-from-the-marketplace) for that.
With the package in an [operator folder](#operator-folders) before the
update, it stays on for everybody.

The store editions and the servers inside the iPad and Android apps cannot
install extensions, so Daily arXiv is gone there. The same goes for hosted
and demo servers, unless their operator adds a folder. The saved data stays
until it is cleared.

## Author a package

API 2 uses one manifest per directory. Only declare the pieces you use.
This example exposes an interactive calculator and an optional background
action. A layout-only package needs only the manifest.

```json
{
  "id": "example.tools",
  "name": "Tools",
  "version": "1.0.0",
  "apiVersion": 2,
  "views": [{ "id": "calculator", "title": "Calculator", "location": "tab" }],
  "actions": [
    { "id": "add", "title": "Add" },
    { "id": "snapshot", "title": "Save total", "background": true, "schedule": true }
  ]
}
```

Use a stable lowercase id of 2–64 characters, starting with a letter and
ending with a letter or digit. Hyphens and single dots are allowed inside.
Versions use `x.y.z`. For `apiVersion`, use `2` for baseline API 2 or a
caret and the minimum compatible version in that major, such as
`"^2.0.0"`. See the [compatibility table](../extensions/standard.md#declare-compatibility).
Contribution ids are unique within their kind and
start with a letter, followed by letters, digits, dots, underscores or
hyphens, up to 64 characters. `description` is optional. `icon` can be
`book` or the default `grid`. Unknown fields are errors in API 2. Invalid packages are logged and skipped.
The first valid compatible folder for an id wins. Keep one installed
revision per id. Incompatible packages appear in Settings with the
required and available API versions. Discovery skips them before loading
executable code. A managed installation uses its full commit as the build
id for browser assets. A folder uses the entry point bytes and manifest. From `backend/`, run
`venv/bin/python -m gamma.extensions check ../examples/gamma-extension`
to use the same manifest reader without executing package code. The
[publishing check](../extensions/publishing.md#2-check-it) adds the rules for a listing.

| Field | What it contributes |
|---|---|
| `views` | An array of `{id, title?, location?}`. The first is the initial destination and receives Inbox targets. |
| `commands` | An array of `{id, title?}` implemented by the named exports in the `commands` object of `ui.js`. |
| `layouts` | An array of `{id, title?, left?, right?, bottom?}` dock arrangements. |
| `activate` | Set to `true` to run an optional `activate(gamma)` from `ui.js` when the account enables the package. |
| `actions` | An array of `{id, title?, background?, schedule?}` backed by the `actions` dictionary in `server.py`. |

### Views and placement

Gamma owns the launcher. Enabled packages with views, commands, actions
or layouts appear in the account menu and under **More**. Packages that
only run an activation hook have no launcher. A top bar button is a
separate choice in **Settings → Extensions**. **Options** on its page and
the button's context menu also offer display, order and click behavior.
Hiding the button preserves open views and activation. Disabling removes
the launcher and retains these preferences for the next activation.

**Opens** chooses a default destination for the button, the account
menu, **More** and **Open**. A view named explicitly by the palette,
the View menu or the package takes precedence. Inbox targets go to the
first view. If an update removes a preferred view, the first view takes
its place. Keep view ids stable. Use distinct titles to make the choice
clear. A button can optionally close an active tab or an open dock when
pressed again. Account menu entries always open or focus the view.

A view, command or activation hook requires `ui.js`. Optional `ui.css`
should scope rules to the package's own elements. Use a plain ES module
or bundle JSX/TypeScript to a single module with React external. Only
these two assets are served. All views use the default React function
component. Use `viewId` to choose which body to render. Without a custom
view, the host offers a dialog with controls for declared actions, commands
and layouts. A package with only an activation hook runs without any
launcher, palette entry or dialog. Its switch stays in Settings.
The default buttons supply empty arguments. A server-only package can
offer manual actions and optional schedules with just `gamma.json` and
`server.py`. The dialog provides a time zone and a cron field for each
schedulable action. A blank field leaves that action manual.

- **Tab** is the default. A launcher focuses an existing tab for the view.
  Tabs support pinning, reordering, splitting and local session restoration.
  They never create library pages or enter the synced page list. See
  [extension tabs](tab_groups.md#extension-tabs).
- **Dock** uses the same draggable, foldable windows as Chat and Files.
  The View menu can hide or show a dock. On compact screens it opens as a
  full-screen panel.
- **Dialog** has a host title, focus handling, Escape and a close control.

A layout preset lists existing dock ids such as `files`, `notes`, `comments`
and `chat`. A contributed dock uses `ext:<package>:<view>`. Use each id
at most once. Unmentioned windows keep their current side. Applying a
preset changes placement in the current dock layout and leaves visibility
to the user. Choose **View → Restore previous layout** to undo the preset
on that page during this session. Layouts are available in View and the
palette. The compact shell still shows one panel at a time.

### Browser entry point

```js
export default function Calculator({ React, gamma, busy }) {
  const [value, setValue] = React.useState("");
  async function add() {
    try { setValue(await gamma.backend.call("add", { a: 2, b: 3 })) }
    catch (error) { setValue(error.message) }
  }
  return React.createElement("button", { onClick: add, disabled: busy }, value || "Add 2 and 3")
}
```

The component receives the host's `React`, `locale`, `icons`, `viewId`,
`visible`, `close()`, `navigation`, `state`, `busy` and `gamma`. The
[view host](../../frontend/src/extensions/ExtensionWindow.jsx) supplies the
named icons, error boundary and job polling. A hidden tab remains mounted.
Pause expensive work while hidden and release resources on unmount.
An Inbox link or `gamma.views.open` can send `navigation.target` to a view
that is already open. React to the navigation object rather than reading it
only at mount.

The [client](../../frontend/src/extensions/client.js) shares these services
across the package's views and commands in the current workspace.

| API | Contract |
|---|---|
| `gamma.getState()` | Reads the same state views receive. Fields are `settings`, `revision`, `storageVersion`, `zone`, `schedules`, `running` and `error`. |
| `gamma.configure({ settings, zone, schedules }, expected?)` | Each field is optional. Pass the state at the start of an edit as `expected` to check its revision. A supplied settings object or schedule map replaces the previous one. Await completion before invoking an action with the new settings. |
| `gamma.backend.call(name, args = {})` | Resolves to the action's JSON value or `{job}` for background work. A rejected request throws. |
| `gamma.storage.list()`, `get(key)` | List `{key, updated}` records in key order or read a value. A missing key yields `undefined`. Watch `state.storageVersion` to refresh data. |
| `gamma.storage.set(key, value, expected?)`, `delete(key, expected?)`, `update({set, delete}, expected?)` | Write a key, remove it, or atomically apply an object of writes and a list of removals. |
| `gamma.views.open(id, target?)` | Open this package's named view. Use the component's `close()` to close the current view. |
| `gamma.commands.execute(id, args = {})` | Invoke a declared `commands[id](gamma, args)` from the same package. The palette also calls it with empty arguments. |
| `gamma.layouts.apply(id)` | Apply a declared dock preset. |
| `gamma.workspace.id`, `pageId`, `openPage(id)` | Current workspace id, active page id or null, and navigation to a library page. |
| `gamma.workspace.createPage(title)`, `importPdf(url)` | Use the normal library commands. Both are null when the workspace cannot be edited. |
| `gamma.events.on(name, handler)` | Subscribe to `page.opened` or `page.closed` events carrying `{id}`. Returns an unsubscribe function. |
| `gamma.showMessage(text)` | Show an ordinary status message. |

Browser code loads on demand unless the package declares `"activate": true`.
One client shares a module across its views and commands. A new account,
workspace or activation gets a fresh module. Keep per-view state in the
component. Save anything that should survive a restart in storage.
An activation hook can return a cleanup function, including asynchronously.
It is scoped to the enabled client in one workspace. Read the active page
from `gamma.workspace.pageId` for initial state.

Return a cleanup function for every listener, timer or external subscription
you start. Gamma disposes the client on disable, sign-out and workspace
changes. An [account event](collab.md) tells other windows to re-read the
catalog. Visible windows with active packages also check once a minute
and windows check again on focus. The server enforces activation on
requests even when a browser has missed an update.

```js
export function activate(gamma) {
  return gamma.events.on("page.opened", ({ id }) => {
    gamma.showMessage("Opened " + id)
  })
}
```

### Server entry point

A package with actions supplies `server.py`. Import other modules of the
package relatively, as in `from .counting import count_words`. The operator
installs any additional dependencies. The module is shared by all accounts, so keep
private state in the invocation context. Only declared names are callable.

```python
def add(ctx, args):
    total = args["a"] + args["b"]
    ctx.storage["total"] = total
    return total


def snapshot(ctx, args):
    ctx.storage["latest"] = {"total": ctx.storage.get("total", 0)}
    if ctx.scheduled:
        ctx.notify("Total saved", target="latest")


actions = {"add": add, "snapshot": snapshot}
```

`ctx.settings` is a copy. Optional `validate(settings)` normalizes the
settings object or raises `ValueError` with a correction. It must accept
an empty object on initial activation. `ctx.now` is a timezone-aware
datetime. `ctx.scheduled` identifies a scheduled invocation. `ctx.progress()`
reports progress and checks for cancellation in a background job.

`ctx.storage` is a mutable mapping. Assign values back after changing them.
`ctx.notify(message, target="")` creates a private Inbox item. Its opaque
target is delivered to the package's first view. A target is independent
of storage and can be empty or up to 256 characters. `ctx.dismiss(target)`
removes matching items, including ones staged earlier in this invocation.
Use `ctx.dismiss()` to clear only entries with no target. The package
chooses when to send and retire them.
`ctx.fetch_metadata(url, cache_seconds=0, min_interval=0, rate_group=None)`
fetches bytes from a public registry using Gamma's online services setting,
network guard and shared cache. Use a common rate group for provider hosts
sharing a request limit. Never cache private requests or credentials here.

### Storage

Code and data have separate lifetimes. The server keeps private configuration
and JSON data in `GAMMA_DATA_DIR/users.db`, keyed by immutable account and
package ids. `extension_accounts` holds activation, settings, the time zone
and revisions. `extension_schedules` holds only configured action triggers.
`extension_storage` holds arbitrary keys and their values and timestamps.
Account deletion removes all three.
Workspace backups and mirrors exclude them. The ordinary server backup includes them.
Keep a separate record of installed versions. Use a package-owned
[format marker](../extensions/standard.md#migrate-package-data) when data changes.

Settings are limited to 32 KiB. Each storage key has 1–256 characters.
An account can store 512 values per package with a total of 32 MiB and
1 MiB per value. Argument objects and interactive results also have a
1 MiB limit. This is general JSON storage. It provides no secret vault or
writable package filesystem. Keep credentials out of preferences and code.

An action stages its writes. Success commits storage, Inbox changes and any
schedule advancement together. Errors leave the previous data intact.
A settings change invalidates pending invocations. A concurrent storage
write also invalidates a stale action that only sends a notification.
Reload and recompute from current values after a conflict.

For a browser operation that depends on an earlier read, capture the
original state first and pass it to the write. The state is scoped to the
current package and account. A later poll can refresh the shared client
while a dialog still holds a draft.

```js
const before = await gamma.getState()
const count = (await gamma.storage.get("count")) ?? 0
await gamma.storage.set("count", count + 1, before)
```

Storage checks both `before.revision` and `before.storageVersion`.
For a settings form, keep `before` from when editing began and call
`await gamma.configure({ settings }, before)`. This checks the configuration
revision alone. Without an explicit state the client uses its current
snapshot. A stale request returns HTTP 409. Preserve the draft, show the
conflict and let the user reload before saving. A successful action
remains successful if the subsequent read fails. Retry the read to avoid
repeating side effects.

### Jobs and recovery

Actions are interactive by default. Use `"background": true` for a long
operation. Its job details contain the action name and status. Store any
durable output explicitly through `ctx.storage`. A package can use
multiple independent actions in the same minute without overwriting an
earlier result. One background job can run per account and package.
Two manual calls with empty arguments to the same action and revision
can share a job. A manual call that conflicts with a scheduled run or
another action returns 409. The [task tray](tasks.md) shows background
actions and lets the user stop them. When a due action finds the package
busy, Gamma checks the blocked time again as the active job ends. This
lets simultaneous triggers run in sequence, including at the end of a day.

Only background actions marked `"schedule": true` can be scheduled. Each
can have its own trigger. Set `schedules` to a map of action ids to
five-field numeric cron expressions and `zone` to an IANA time zone.
The fields are minute, hour, day of month, month and weekday. They accept
wildcards, comma-separated values, ranges and steps. Sunday is 0 or 7.
Each trigger invokes its action with empty arguments. The example below
runs at 08:00 on weekdays. A second call turns off all triggers.

```js
await gamma.configure({ schedules: { snapshot: "0 8 * * 1-5" }, zone: "America/Los_Angeles" })
await gamma.configure({ schedules: {} })
```

The [parser](../../backend/gamma/cron.py) is shared with backups. Each
feature owns its own limits and clock. The [extension runner](../../backend/gamma/extensions/runner.py)
checks at startup and every minute. Enabling or changing a trigger waits
for the next occurrence. A restart catches up the latest missed occurrence
today. A skipped daylight saving time runs at the first later minute and
a repeated time runs once. A failed occurrence can retry at 15-minute
intervals up to three attempts. A newer occurrence supersedes retries.
Stopping a scheduled job skips that occurrence. Design external side
effects to tolerate retries after a server crash.

## HTTP interface

Use the signed-in account's session. Guests, bearer tokens and share
links have no access. Writes supply the current configuration `revision`
(empty before first activation). Stale writes return 409.

| Method and path | Purpose |
|---|---|
| `GET /api/extensions` | Manifest summaries and this account's activation state. An incompatible entry includes `incompatible: true`, `apiVersion` and `hostApiVersion`. |
| `PUT /api/extensions/{id}` | Set `enabled`, optionally update `settings`, `zone` or `schedules`. Returns the catalog. |
| `GET /api/extensions/{id}` | Settings, time zone, schedules, storage version and job status. |
| `GET /api/extensions/{id}/assets/{file}?build=…` | Read an enabled browser module or stylesheet. |
| `POST /api/extensions/{id}/actions/{name}` | Invoke with `{revision, args}`. Returns `{result}` or `{job, task}` for the host. The browser API exposes the job id as `{job}`. |
| `GET /api/extensions/{id}/storage` | List keys and timestamps. Add `?name=…` for a single value. |
| `PATCH /api/extensions/{id}/storage` | Atomically update `{revision, version, set, delete}`. Use the latest `storageVersion` as `version`. |
| `DELETE /api/extensions/{id}` | Clear a disabled or missing package's data. |

### Marketplace routes

All are under `/api/extensions/market`. A `POST` also needs the matching
`X-Gamma-User` header.

| Method and path | Who | Purpose |
|---|---|---|
| `GET /catalog` | Personal accounts | `{access, installs, installSwitch, apiVersion, online, checkedAt, stale, problem, listings, community, updates}`. No network. |
| `POST /refresh` | `{ifStale: true}`: personal accounts. Without it, admins of a server that is not restricted | Refreshes the directory. Without `ifStale` an install-enabled server also checks the packages outside it. Answers with the caller's catalog, also after a failure. |
| `POST /preview` | Installing admins | `{repository, ref, expectedId, commit}`. Downloads `commit` when given and keeps `ref` as what the package follows. |
| `POST /install` | Installing admins | `{token}` of a review. |
| `POST /remove` | Installing admins | `{id, commit}`. |
| `GET /readme?id=` | Personal accounts | `{markdown, repository, commit, build}`. |
| `GET /media?id=&path=&build=` | Personal accounts | A picture of that build. 404 for another build. |

- `access` is `manage`, `operator` (no installs from GitHub), `restricted`
  (hosted, demo and store builds) or, for everyone but admins, `member`.
  `installs` says whether this server's admins can install.
- `installSwitch` says who decides that, to admins only: `admin` (the
  switch, which they can turn on while `access` is `operator`),
  `environment` (`GAMMA_EXTENSION_INSTALL`, saving the option answers 400)
  or `""` (a restricted server or the desktop app, and for everyone else).
- `listings` has the official entries only, since released clients call
  everything in it official. `community` has the rest. An entry carries
  `channel`, the newest compatible release, `releases` with `compatible`
  each, and `stars`, `updated` and `withdrawn` where set.
- `stale` says that a refresh is worth trying now. `problem` is what the
  last try ran into, or `""`: `"offline"` (the directory could not be read)
  for everybody, and `"github"` (no answer) or `"limited"` (its rate limit)
  only for an admin who can install.
- An update is `{id, repository, ref, commit, version, apiVersion,
  compatible, listed}`. Pass its `ref` and `commit` to `/preview`. The list is
  empty for members and on a server that does not install.
- A preview's `state` is `install`, `update` or `repair` with a `token`, or
  `installed`, `taken`, `incompatible` or `withdrawn` (with `reason`) without.

## Upgrade from API 1

Update external checkouts to API 2 alongside the server. API 1 packages
appear as incompatible. Their data remains available after an upgrade.
Keep the same id. Replace the single view flag with `views`, and replace
`run(ctx)` with named handlers in `actions`. Choose explicit storage keys,
retention and notification rules. Migration 78 preserves preferences,
schedules and old result values under their former date strings. Existing
Inbox targets still refer to those keys. A schedule with no prior action id
resumes only when the package declares exactly one schedulable action.
The host no longer builds a deduplication index for an extension.

Run the [host tests](../../backend/tests/test_extensions.py), package
tests and the [browser scenarios](../../frontend/tests/e2e/scenarios/extensions.mjs)
with `npm run e2e -- --group extensions` after building the frontend.
