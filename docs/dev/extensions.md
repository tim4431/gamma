# In-app extensions

**Extension API 2.7.0** · [Build an extension](../extensions/README.md)
· [Publish it](../extensions/publishing.md)
· [Debug it](../extensions/development.md)
· [Review a submission](../extensions/review.md)
· [Compatibility and release standard](../extensions/standard.md)
· [Manifest schema](../extensions/gamma.schema.json)

Choose **Extensions…** in the account menu, **Browse extensions** in
**Settings → Extensions**, or **Browse extension marketplace** in the
command palette. The marketplace joins installed packages and the
[directory](#the-directory) by id. Each person decides which packages to enable. Use
**Open** there or choose a launcher from the top bar's
[**Extensions** button](#views-and-placement). The compact
layout lists launchers under **More**. An extension's own top bar button is
opt-in.
The command palette lists views, commands and layout presets.

Gamma ships no extension and no list of them. It asks gammapdf.com which
ones exist, [official ones](../extensions/README.md#official-extensions)
included. [Daily arXiv](https://github.com/tim4431/gamma-daily-arxiv)
opens a workspace tab and runs Python on the server. The [starter](../../examples/gamma-extension/README.md)
contributes a dock window, dialog, command and layout, two actions for the
chat's assistant and one that asks an AI model. Both are normal packages. The [Gamma Connector](extension.md)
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
6. **A package author should be able to predict and debug what Gamma does
   with their package without knowing Gamma's internals:** plain data in
   and out, rules the docs state in a sentence, what Gamma does visible in
   the page's state and the task tray, errors with a kind and a sentence,
   and new pieces a package's unit tests can fake in a few lines. Hold each
   new piece of the API to five tests.
   - **Explicit over implicit.** What Gamma does with a call follows a rule
     this guide states in a sentence. Gamma never preempts, restarts,
     merges or removes a package's call where the package can't see it.
   - **Plain data.** Dicts, lists, numbers and strings go in and out.
   - **Visible.** What Gamma does with an action is in the page's state and
     in the [task tray](tasks.md).
   - **Errors say what happened** in a sentence, plus a one-word `kind` a
     program can test.
   - **Fakeable.** A package's unit tests can fake each new piece in a few
     lines, as a `SimpleNamespace` fakes `ctx` ([an example](#a-fake-for-unit-tests)).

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
   commit and inspects the manifest and entry files. It refuses an archive
   with another content than the commit has, which `export-subst` in
   `.gitattributes` can cause. Inspect the linked source. The review lasts
   ten minutes and belongs to the requesting account. The server retains at
   most four unconfirmed reviews and drops that account's oldest first. A
   withdrawn package gets a reason instead of a review.
3. **Install on server** uses the checked bytes. Python module code runs
   immediately on install and again at startup. It has the server process's
   access to files, credentials and every account's data. JavaScript runs
   in the signed-in app after activation, with every right of the account
   that enabled it. For an admin that includes managing the server. Install
   only trusted code.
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
A package's `validate` runs outside it too.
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

Listing, installation and enabling are separate decisions. A maintainer
[reviews](../extensions/review.md) new listings and each community release.
Updates to official extensions are listed automatically after checks.
A server admin decides which code to install. Each person decides which
installed extensions to enable. A server module can already run during
installation. Verify the source before installing, even for a listed package.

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
| Disable | Removes launchers and open views for the account, disposes listeners, stops scheduling, invalidates pending writes and archives Inbox items. Keeps preferences, [permissions](#permissions) and storage. |
| Clear data | After disabling or removing a package, deletes preferences, permissions, storage and related Inbox entries. Existing workspace pages remain. The package's ended calls leave the task tray, so `state.last` starts afresh. |
| Uninstall… | Removes managed code for everyone, turns off all account switches, cancels work and prevents late writes. Settings, private storage and schedules remain available after an explicit re-enable. Everybody's permissions are forgotten, since another package may come under the same id. |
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
`"^2.1.0"`, which `permissions` and `chat` need. See the [compatibility table](../extensions/standard.md#declare-compatibility).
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
to validate the manifest and compile the entry points without running
package code. JavaScript checks need Node.js on the path. Use
`python -m gamma.extensions dev ../examples/gamma-extension` for a
[disposable preview with automatic reload](../extensions/development.md).
The [publishing check](../extensions/publishing.md#2-check-it) adds the rules for a listing.

| Field | What it contributes |
|---|---|
| `views` | An array of `{id, title?, location?, size?}`. The first is the initial destination and receives Inbox targets. Only dialogs accept `size` (API 2.7.0). |
| `cssScope` | Set to `"view"` to wrap `ui.css` in [native CSS scope](../extensions/widgets.md#layout-and-customization) for this package. Requires `"^2.7.0"`. By default the stylesheet is shared. |
| `commands` | An array of `{id, title?}` implemented by the named exports in the `commands` object of `ui.js`. |
| `layouts` | An array of `{id, title?, left?, right?, bottom?}` dock arrangements. |
| `activate` | Set to `true` to run an optional `activate(gamma)` from `ui.js` when the account enables the package. |
| `actions` | An array of `{id, title?, background?, schedule?, inputs?, chat?}` backed by the `actions` dictionary in `server.py`. `inputs` generates a [manual form](#manual-inputs) (API 2.7.0). `chat` offers an action to the [chat's assistant](#actions-for-the-assistant). |
| `permissions` | An object of names and reasons: what the package [asks each person for](#permissions). |

### Manual inputs

Use [`actions[].inputs`](../extensions/README.md#generate-a-form-without-javascript)
with `"apiVersion": "^2.7.0"`. Each action can declare 1–12 fields
using the same format as [`chat.arguments`](#actions-for-the-assistant).
Each field has a `description` for its label and a `type` of `string`,
`integer`, `number`, `boolean` or `strings`. Set `required: true` to block
an empty submission. For either string type, `choices` supplies up to
30 unique values. A free-form list takes one item per line.

With no declared view the host renders the form. In a custom view pass
the action to [`ui.ActionForm`](../extensions/widgets.md). Blank optional
fields are omitted. Zero and false are values. Validate inputs in
`server.py` before making changes. These rules apply to the manual form
only. Older apps and schedules can still send `{}`, and programmatic
calls supply their own arguments. Offering an action in chat requires a
separate `chat` declaration.

### Views and placement

Gamma owns the launcher. Enabled packages with views, commands, actions
or layouts appear in the menu of the top bar's **Extensions** button
([ExtensionsMenu.jsx](../../frontend/src/extensions/ExtensionsMenu.jsx)),
which shows while there is one to open. Each row opens its extension, and
the pin beside it gives the extension a button of its own. **Browse
extensions…** and **Extension settings…** stand at the bottom. While that
button is off the bar the launchers are rows of the account menu, on a
phone of **More**. Packages that only run an activation hook have no
launcher.

An extension's own button is an item of the top bar like the built-in
ones: moved, hidden and arranged by the same menu and the same Settings
tiles, and crowded out into the Extensions menu on a narrow bar
([Bars: order and modes](settings.md#bars-order-and-modes)). Its menu and
**Options** on the extension's page add display, destination and click
behavior; **Settings → Extensions** has the switch for the button too.
Hiding the button preserves open views and activation. Disabling removes
the launcher and retains these preferences for the next activation.

**Opens** chooses a default destination for the button, the Extensions
menu, the account menu, **More** and **Open**. A view named explicitly by the palette,
the View menu or the package takes precedence. Inbox targets go to the
first view. If an update removes a preferred view, the first view takes
its place. Keep view ids stable. Use distinct titles to make the choice
clear. A button can optionally close an active tab or an open dock when
pressed again. Menu rows always open or focus the view.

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
  With `"apiVersion": "^2.7.0"`, choose `"compact"`, `"regular"` (default)
  or `"wide"` for `size`. The available screen width limits all three.
  Use the [`confirmClose` prop](../extensions/widgets.md#layout-and-customization)
  to ask before discarding a draft on Escape or a close click.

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
`visible`, `close()`, `navigation`, `state`, `busy` and `gamma`. API 2.7.0
adds `actions` (the declared actions) and `ui` (the [widget set](../extensions/widgets.md)).
See [ViewProps](../../examples/gamma-extension/gamma.d.ts) for editor types. The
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
| `gamma.getState()` | Reads the same state views receive. Fields are `settings`, `permissions`, `revision`, `storageVersion`, `zone`, `schedules`, `running` and `error`. `permissions.ai` says whether this person [allows it now](#permissions). Since API 2.6.0 also `job`, `waiting` and `last` ([what runs, waits and ended](#what-the-page-sees)), `host: {apiVersion}`, and `ai` ([the model and today's use](#before-a-request)) for a package that asks for `ai`. `running` is true while a call of the current settings runs or waits and is due, and `error` is the newest such call's error, as before. |
| `gamma.configure({ settings, zone, schedules }, expected?)` | Each field is optional. Pass the state at the start of an edit as `expected` to check its revision. A supplied settings object or schedule map replaces the previous one. Other fields are ignored. Await completion before invoking an action with the new settings. |
| `gamma.backend.call(name, args = {})` | Resolves to the action's JSON value or `{job, queued}` for background work. `queued` is true when the call [waits its turn](#jobs-and-recovery) behind another of the package's calls. A rejected request throws an error with `status` and, for a JSON answer, `data`: a 409 has `data.kind`, `settings`, `build` or `storage` ([conflicts](#storage)). The state is read again either way, since a failed action keeps what it [saved](#save-during-a-long-action). In an app older than API 2.6.0 `queued` is undefined. |
| `gamma.backend.stop(id)` | Stops one of this package's own calls by its job id, from `{job}`, `state.job.id` or `state.waiting[].id`: a waiting one at once, a running one at its next [checkpoint](#stop). Another job id is refused. New in API 2.6.0, and missing in an older app: call it as `gamma.backend.stop?.(id)`. |
| `gamma.permissions.request(name)` | Asks the person for a declared [permission](#permissions) and resolves to whether they allow it. New in API 2.1.0, and missing in an older app: call it as `gamma.permissions?.request("ai")`. |
| `gamma.storage.list()`, `get(key)` | List `{key, updated}` records in key order or read a value. A missing key yields `undefined`. Watch `state.storageVersion` to refresh data. |
| `gamma.storage.set(key, value, expected?)`, `delete(key, expected?)`, `update({set, delete}, expected?)` | Write a key, remove it, or atomically apply an object of writes and a list of removals. |
| `gamma.views.open(id, target?)` | Opens this package's named view immediately. An unknown explicit id throws in API 2.7.0. Use the component's `close()` to close the current view. |
| `gamma.commands.execute(id, args = {})` | Invoke a declared `commands[id](gamma, args)` from the same package. The palette also calls it with empty arguments. |
| `gamma.layouts.apply(id)` | Apply a declared dock preset. |
| `gamma.workspace.id`, `pageId`, `openPage(id)` | Current workspace id, active page id or null, and navigation to a library page. Since API 2.1.0, `openPage` resolves once the page is open. |
| `gamma.workspace.papers()` | The papers of the current workspace's library, in its order: every page with a paper record or a PDF of its own, not plain notes or files read in place. Resolves to `[{id, title, authors, year, doi, arxivId, url, folders, added}]`: `id` is the page's, for `openPage`, `authors` have the given name first, `folders` the paths it is filed under, such as `"Reading / Cooling"`, and `added` an ISO time. What a page doesn't have is `""` or `[]`. Each call reads the library again and changes nothing. New in API 2.2.0: check for it before you offer it. |
| `gamma.workspace.createPage(title)`, `importPdf(url)` | Use the normal library commands. Both are null when the workspace cannot be edited. |
| `gamma.events.on(name, handler)` | Subscribe to `page.opened` or `page.closed` events carrying `{id}`. Returns an unsubscribe function. |
| `gamma.chat.quote(text)` | Opens the chat with `text`, Markdown, as a quote in its composer, for the person to ask about. They can remove it, and nothing is sent until they send it. So it needs no permission. A message takes 6 quotes of up to 8,000 characters each. A dialog of the extension closes. The quote goes to the chat on screen, and opening a page changes that: to quote about a page, `await gamma.workspace.openPage(id)` first. New in API 2.1.0. |
| `gamma.showMessage(text)` | Show an ordinary status message. |
| `gamma.workspace.pages()` | Returns the current library's pages, including notes, in library order as `[{ id, title, folders }]`. Each folder is a path. Use with `ui.PagePicker` (API 2.7.0). |
| `gamma.ui.prompt(options)`, `confirm(options)`, `pick(options)` | [Ask for a value](#questions-and-feedback) from a command, view or activation hook (API 2.7.0). |
| `gamma.ui.form(options)`, `gamma.ui.dialog(options)` | [Ask for several values or render React content](../extensions/forms.md). Both return promises and resolve to `null` on cancel (API 2.7.0). |
| `gamma.ui.message(options)`, `progress(text)` | Post feedback and get a handle to close it (API 2.7.0). |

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

### Questions and feedback

Check for `gamma.ui` in older browsers. Each question returns a promise.
Questions wait in order across enabled packages in the workspace. The
host identifies the package, handles focus and Escape, and leaves any
open view in place. Disabling or reloading a package, leaving the
workspace or signing out cancels its outstanding questions.

The three single-question methods accept `title`, `message`, `confirmLabel`, `cancelLabel` and
`danger` in an options object.

| Method | Options and answer |
|---|---|
| `prompt("Title")` | The short form sets `label`. The object form also accepts an initial `value`, `placeholder`, `required`, `multiline` and a positive integer `maxLength`. Returns the entered string or `null` on cancel. Required text must contain a non-space character. Enter in a multiline field adds a line. |
| `confirm("Remove it?")` | A string sets `message`. Cancel receives focus first. Returns `true` on confirmation and `false` on cancel. |
| `pick({ items })` | Pass strings or `{ label, value, description?, disabled? }` entries. Use unique string values and at least one enabled item. Set `label` for the list, `value` for its initial selection and `placeholder` for search, which appears above eight choices. Clicking returns the chosen value immediately unless you set `confirmLabel` or `danger`. Cancel returns `null`. |

`gamma.ui.message("Saved")` also accepts
`{ text, level?, duration?, action? }`. The levels are `info` (default),
`success`, `warning` and `error`. Set `action` to `{ label, run }` for a
one-use button. The default duration is 3000 ms, or 8000 ms with an
action or error. Zero keeps the message visible until the person dismisses
it, the package calls `close()` on its handle, the client posts another
message or the extension unloads. Newer notices can appear over it.

`gamma.ui.progress(text)` returns `{ update(text), close() }`. Close the
handle in `finally` as in the [example](../extensions/README.md#forms-dialogs-and-messages).
Each handle owns a separate entry in the shared status area, which shows
one entry at a time. For a background job, report progress from Python
with `ctx.progress` so it stays with the job.

Open `/?extensions=debug` and go to **Settings → Extensions** to inspect
the build, queue and recent events, reload one client or open the
[widget playground](../extensions/development.md#widget-playground). **Retry** in
a broken view also restarts that package, including its activation hook
and open views. Save drafts before reloading. See [diagnostics](../extensions/development.md#diagnose-a-failure).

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
datetime: for a scheduled run, the time of its occurrence, also when it
waited its turn. `ctx.scheduled` identifies a scheduled invocation.

`ctx.storage` is a mutable mapping. Assign values back after changing them.
`ctx.notify(message, target="")` creates a private Inbox item. Its opaque
target is delivered to the package's first view. A target is independent
of storage and can be empty or up to 256 characters. `ctx.dismiss(target)`
removes matching items, including ones staged earlier in this invocation.
Use `ctx.dismiss()` to clear only entries with no target. The package
chooses when to send and retire them.
`ctx.fetch_metadata(url, cache_seconds=0, min_interval=0, rate_group=None)`
fetches bytes from a public registry using Gamma's online services setting,
network guard and shared cache. Since API 2.2.0 the request carries Gamma's name,
without which some providers, such as Wikidata, answer 403. Use a common rate
group for provider hosts sharing a request limit. Never cache private requests or credentials here.
A failure raises [`ctx.FetchError`](#fetch-errors).

| Member | Contract |
|---|---|
| `ctx.progress(done=None, total=None, message=None)` | Shows how far a background action got in the [task tray](tasks.md) and in `state.job.progress`, such as `ctx.progress(12, 40, "12 of 40 names")`. `done` and `total` are finite numbers, not `True` or `False`. `message` is one line of text: newlines become spaces, and the tray shows its first 200 characters, one line of the tray. A field left out keeps its last value. Anything else raises `ValueError("ctx.progress takes numbers for done and total and one line of text for message.")`. It is also where the action [stops](#stop), in an interactive one too. Before API 2.6.0 it took Gamma's own keywords; there `message` is stored and never shown. |
| `ctx.queue(action, args=None, *, after=0)` | Lines up one [follow-up](#follow-ups) of this package's background `action`, which enters the line once this run's results are stored, `after` seconds later. Background actions only. New in API 2.6.0: `getattr(ctx, "queue", None)`. |
| `ctx.action` | This run's action id. New in API 2.6.0. |
| `ctx.queued_by` | The action whose `ctx.queue` lined this run up, `""` for a call from the page, the chat or a schedule. New in API 2.6.0. |
| `ctx.api_version` | The extension API of the server that runs the action, such as `"2.6.0"`: for behaviour `getattr` can't tell apart, such as 2.3.0's sizes or 2.5.0's AI cap, and for a log line. The page has it as `state.host.apiVersion`. New in API 2.6.0: `getattr(ctx, "api_version", "")`. |
| `ctx.FetchError` | The class of what `ctx.fetch_metadata` raises. New in API 2.6.0. |

#### Fetch errors

`ctx.fetch_metadata` raises `FetchError`, a `ValueError`, so an action that
lets it escape fails with its sentence (an interactive one answers 400), and
`except ValueError` keeps working. Its fields are `kind`, `host` (the host the
URL names, which Gamma paces by, not a redirect's), `status` (the HTTP status
or `None`) and `retry_after` (the seconds of a numeric `Retry-After` header, else
`None`). The original exception is its `__cause__`.

| `kind` | Sentence, for `export.arxiv.org` | When |
|---|---|---|
| `off` | Paper lookups are off in Settings → Server → Online services. | The server option is off. Nothing is sent. |
| `status` | export.arxiv.org answered 503. | Any HTTP error status, with `status` and `retry_after`. |
| `timeout` | export.arxiv.org didn't answer within 20 seconds. | 20 seconds without an answer: a silent server holds the provider's turn, and so every other caller of that provider. |
| `unreachable` | Could not reach export.arxiv.org. Check the server's connection. | The name doesn't resolve, or the connection failed or was reset. |
| `broken` | export.arxiv.org broke off its answer. | The answer ended before its stated length or was malformed. It is never cached. |
| `too_large` | The answer of export.arxiv.org is larger than 12 MB. | The body is held whole in server memory and may be cached there. |
| `invalid` | Gamma fetches only http and https addresses. | An address Gamma doesn't fetch: another scheme, an internal address ("… is not a public address, so Gamma doesn't fetch it."), a path that isn't ASCII or a malformed host. Nothing is sent. |

Before API 2.6.0 every failure read "Could not read
{host}. Check your connection and try again.", with the cause only in
`__cause__`, and a broken answer could escape as itself.

`ctx.configure(settings)` (API 2.1.0) replaces the account's settings from an
action, for example to keep a choice the person made in the chat. It runs
`validate`, and `ctx.settings` has the new value at once. The settings are
stored when the action succeeds, together with its other changes, and give
the account a new revision. As after a change by hand, other work of the old
revision ends and a settings form that is open gets a 409. Schedules and
permissions stay as they are.

### Permissions

A package says in its manifest what it asks each person for, and why. `ai`
is the only permission so far. It needs at least `"apiVersion": "^2.1.0"`.

```json
{ "permissions": { "ai": "Writes a short digest of what you read." } }
```

The reason is 1 to 200 characters, and people read it before they answer.
An unknown name is an error.

- **Asking.** Gamma asks when somebody turns the package on and there is no
  answer yet. Nothing is allowed before. They can turn it on without
  allowing anything, so the package has to work without.
- **Changing the answer.** **Options → Permissions** on the extension's page
  has the switch, the model its requests go to, and today's requests,
  tokens and, where the model has a public price, estimated cost.
  A model picked here handles all three methods. With no pick or when it
  disappears, `text` and `json` use the account's chat model and `decide`
  uses its decision model. A change acts at once and never runs the package's
  code. Like a change of the settings, it ends what the package is doing.
- **After an update.** A permission that the new version adds is off and
  marked **New permission** there. **Update all** leaves such a version for a
  review of its own.
- **Asking again.** `await gamma.permissions?.request("ai")` opens the
  question from the package. Call it from a click, never by itself. It
  resolves to `true` when the person allows it or already did, and to `false`
  after a no, or when the question is closed or the extension turned off. For
  a name the manifest doesn't have it rejects. `state.permissions.ai` has the
  current answer, and views get a new state when it changes.
- **Older apps.** `apiVersion` is about the server. An app that is older than
  its server, such as a window that was open during the update, has no
  `gamma.permissions` and asks nothing when the package is turned on.
- **Keeping it.** The answers stay when the package is turned off or updated.
  Uninstalling it and **Clear data** forget them.

**A permission is the person's consent to one part of Gamma's own API. It is
not a sandbox.** `ctx.ai` refuses without it, and that is all it does. The
Python of a package runs in the server process, with its files, credentials
and every account's data, and its JavaScript runs in the signed-in app, so a
package that means harm can go around the question. Install only code you
trust.

### Ask the person's AI model

`ctx.ai` sends a request to the AI model of the account the action runs for,
if that person [allows it](#permissions). The package never sees a key.

```python
def digest(ctx, args):
    titles = "\n".join(ctx.storage.get("titles", []))
    text = titles
    if ctx.ai.available:
        try:
            text = ctx.ai.text("Sum these pages up in two sentences:\n" + titles)
        except ctx.ai.Error as exc:
            ctx.notify(f"No digest by AI today. {exc}")
    ctx.save("digest", lambda old: text)
```

A request takes a while. [`ctx.save`](#save-during-a-long-action) stores the
result also when something else was stored in the meantime.

| Call | Result |
|---|---|
| `ctx.ai.available` | Whether `text` or `json` can run now: `ctx.ai.status("chat")["ready"]`. The action needs permission, a chat model and a writable server. |
| `ctx.ai.decisions_available` | The same for `decide`: `ctx.ai.status("decision")["ready"]`. A decision model or a chat model can answer (API 2.4.0). |
| `ctx.ai.status(task)` | Whether a request of `task`, `"chat"` (`text` and `json`) or `"decision"`, has a chance now, why not, and on which model. See [before a request](#before-a-request) (API 2.6.0). |
| `ctx.ai.text(prompt, system="")` | The answer as text. |
| `ctx.ai.json(prompt, system="")` | The object or array in the answer, also when it stands in a code fence or between sentences. Without one it asks a second time, for JSON only. Describe the shape in the prompt and check what comes back. |
| `ctx.ai.decide(input, questions)` | One typed answer per question about a text or a list of messages with text, JSON and pictures, including any refusals. See [Decisions](#decisions) (API 2.4.0; messages and pictures since 2.6.0). |
| `ctx.ai.limits` | A dict of what one decision request may hold. See [limits](#limits) (API 2.6.0). |
| `ctx.ai.usage` | A dict of this run's requests, tokens and cost so far. See [what counts](#what-counts) (API 2.6.0). |
| `ctx.ai.today` | The same dict for this package and account since 00:00 UTC (API 2.6.0). |
| `ctx.ai.Error` | What the methods raise when a request fails. |

`text` and `json` take text only. Gamma keeps no answers and no
conversation, so each request says everything it needs. The new members are
missing on an older server: `getattr(ctx.ai, "status", None)`,
`getattr(ctx.ai, "limits", None)`.

#### Before a request

`ctx.ai.status(task)` is a dict, and the page has the same for both tasks as
`state.ai`, so a view can explain a switch before any run.

```python
ctx.ai.status("decision")
# {"ready": False, "why": "not_configured", "message": "Set up an AI model in Settings → AI first.", "model": None}
# {"ready": True, "why": "", "message": "",
#  "model": {"label": "gpt-6-luna", "provider": "OpenAI", "mode": "native",
#            "images": True, "context": 400000, "reply": None}}
```

- **`why`** is `""` when ready, else the [kind](#errors) a request would
  raise now: `permission`, `read_only`, `not_configured`,
  `model_unavailable` or `allowance`, or `changes_nothing` for an action
  with `"changes": false`, which can't use `ctx.ai`. `message` is that
  error's sentence.
- **`model`** is `None` until the person allows the package and a model
  answers the task. `label` is the model's name as Settings shows it,
  `provider` the connection's name, `mode` `native` (a Decisions API) or
  `chat`. `images` says whether the model reads pictures, `context` its
  context window and `reply` the reply cap Gamma sends, in tokens. `reply`
  is `None` for a native decision and where Gamma sends no cap, as with
  ChatGPT sign-in.
- **`None` means unknown, never "no".** The facts come from Gamma's model
  catalog, and reading the state never waits on the network: a fact the
  catalog doesn't have yet is `None`, and a later read has it once Gamma
  looked it up.
- **Never a key, a base URL, an account id or a price**, nor the figures of
  the server's shared allowance. `allowance` is the one of the connection the
  request would go to, so an extension model with its own key is ready when
  the shared allowance is used up.
- **Read when asked.** The account's own Chat and Decisions picks can change
  without a new [revision](#jobs-and-recovery), and each request reads the
  current pick again. Read `status` where the request is made, not once a run.

`state.ai` is `{chat, decision, today}` for a package whose manifest asks for
`ai`, with `chat` and `decision` as `status` gives them and `today` as
`ctx.ai.today`. Without the permission both read `why: "permission"`, and
`model` and `today` are `null`: a package learns neither the model nor the
spending without it. An older server has no `state.ai`: read
`state.ai?.decision`.

#### Errors

`ctx.ai.Error` is a `ValueError`. Its text is a sentence for the person, so an
action that doesn't catch it fails with a message they understand. The
provider's own words are only in the server log. `exc.kind` is one of these.

| `kind` | Why |
|---|---|
| `permission` | The person doesn't allow it. |
| `limit` | Only from a server before API 2.5.0: the package has used its 200 requests for today. |
| `read_only` | The server takes no changes at the moment. |
| `not_configured`, `auth`, `blocked`, `bad_endpoint` | No model is set up, or its connection has to be corrected in Settings → AI. |
| `model_unavailable` | The account's selected decision model is missing and the extension has no available override. Choose another model before trying again. |
| `allowance` | The server's shared AI allowance is used up for the connection the request goes to. The sentence gives no figures. |
| `rate` | Too many requests at once, at the provider or here. |
| `overloaded`, `unreachable` | The provider has a problem or did not answer. |
| `too_long` | The prompt is too long for the model. Before API 2.6.0 Gamma also refused one past 200,000 characters. |
| `cut_off` | The answer reached its length limit, also when nothing came before the cut. A part of an answer is never returned. Since API 2.6.0 `decide` on a chat model raises it too, where it raised `unreadable`, and `text` where it raised `other` for an empty answer. |
| `images` | The model doesn't read pictures, so `decide` sent nothing and counted nothing. Ask without them, or let the person choose another model (API 2.6.0). |
| `invalid` | The questions or the input of `decide` break a [rule](#limits), and the sentence names the place, as in "Decision question 3 ('fit'): at most 255 choices.". Nothing is sent or counted. Before API 2.6.0 a plain `ValueError`. |
| `unreadable` | `ctx.ai.json` found no JSON in the second answer either, or a decision response failed validation. |
| `other` | Anything else. |

Before each request Gamma checks that the package is still on and allowed. If
the person stops the job, or changes the package's settings or permissions
meanwhile, the action ends there and stores nothing more. `except Exception`
doesn't catch that.

#### What counts

Gamma sets no cap on how many requests a package makes. It counts them for
each person and package, and **Options → Permissions** shows today's
requests, tokens and estimated cost.
[Before API 2.5.0](../extensions/standard.md#what-each-version-added) a
package had 200 requests a day. The provider's own rate limits and the server's
shared AI allowance still apply, as `rate` and `allowance`.

`ctx.ai.usage` (this run) and `ctx.ai.today` (this package and account since
00:00 UTC) are dicts of the same shape, and a new one at each read:

```python
{"requests": 3, "input": 5120, "output": 410, "cost": 0.0123, "unpriced": 0}
```

- **`requests`** is every request that Gamma sends, a failed one too. The
  second try of `ctx.ai.json` is one more, and so is a repetition (below). A
  request without permission, refused by the server's AI allowance, refused
  for pictures or invalid, or without a free place doesn't count.
- **`input` and `output`** are the tokens the provider reported. **`cost`** is
  their estimate in US dollars at the model's public price, `None` when no
  request had a price. **`unpriced`** counts the requests paid per token
  whose model has no known price, so a day with any costs at least `cost`.
  A request under a subscription, through the server's shared connection or
  to a local model spends nothing per token: it adds tokens, and neither
  cost nor `unpriced`. **Settings → AI → Usage** counts them the same way.
- **Both need the permission now**, read when asked: without it they raise
  `ctx.ai.Error` with kind `permission`.
- **The day** begins at midnight UTC for both. `requests` is
  the package's own counter, which **Clear data** resets. Tokens and cost
  come from the person's usage in **Settings → AI → Usage**, under the
  extension's name, which **Reset token usage** there clears.

A background action repeats a request once, about five seconds later, after
`rate` or `overloaded`, and after `unreachable` only when the request was
never delivered (the connection failed before it was sent). A request that
timed out after it was sent isn't repeated, since the provider may have
answered and billed it. An interactive action repeats nothing.

#### Limits

Read `ctx.ai.limits` rather than copying its numbers. A package that needs
to split work reads it, and the model's `context` and `reply` from
[`status`](#before-a-request).

```python
{"questions": 400, "choices": 255, "levels": 10, "label": 1048576, "text": 10485760,
 "messages": 131072, "parts": 16384, "json": {"depth": 32, "values": 10000, "bytes": 262144},
 "image": {"formats": ["image/png", "image/jpeg", "image/gif", "image/webp"], "side": 1568, "chars": 10000000},
 "prompt": None}
```

| Field | What it bounds, and why |
|---|---|
| `questions`, `choices`, `levels` | Questions a request, choices a question, levels a score: the Decisions protocol's own bounds ([OpenAI's reference](../research/decision-models.md#the-protocols-bounds)), so a request fits whichever decision model the person picks. |
| `label` | Characters of instructions, a name, a choice value, a level label or a description. The protocol's bound. |
| `text` | Characters of an input string or an `input_text` part. The protocol's bound. |
| `messages`, `parts` | Input messages, and parts of one message. The protocol's bounds. |
| `json` | What the protocol takes in one `input_json` part: container levels, values and bytes of compact UTF-8 JSON. Gamma doesn't check them, since a chat model has no such bound; a native provider refuses past them. |
| `image.formats`, `image.chars` | The formats providers take inline, and the base64 characters of a picture as Gamma sends it: Anthropic takes 10 MB of it. That is the scaled copy, or the picture as given with `"detail": "original"`, so a larger photo is fine as long as its scaled copy fits. |
| `image.side` | The long side, in pixels, Gamma scales a picture to, as the chat does: every provider scales down past it. `"detail": "original"` keeps a picture as it is. |
| `prompt` | `None`: Gamma sets no total. The model's context window decides, and the provider answers `too_long` past it. |

Before API 2.6.0 the bounds were stricter: 1,024 characters a label, 200,000
a text, 256 messages and 128 parts, and 200,000 characters a prompt for
extensions.

| Other limit | |
|---|---|
| At once | 3 for each person and package, so that their chat still gets through. An interactive action is refused when no place is free. A background one waits up to a minute |
| Chat answer | The reply cap Gamma sends for that model, as many tokens as the chat allows, usually 8,192 or more: `status("chat")["model"]["reply"]` |
| Waiting for the provider | 60 seconds in an interactive action, 120 in a background one. Use a background action for anything long |

#### Decisions

Use `"apiVersion": "^2.4.0"` when the action needs `ctx.ai.decide`. For
an optional feature on earlier API 2 servers, check
`getattr(ctx.ai, "decisions_available", False)` before calling it. It uses the same
`ai` permission, model override and limits as `ctx.ai.text`. A group of
questions in a single call counts as one request.

Users with a chat model can run the action without setting up a dedicated
model. By default, Decisions follows Chat. A model chosen for the extension
overrides both tasks. Gamma validates the same answer fields for native
and chat calls, so the action needs no separate chat fallback. Check
[model routing](ai.md#decision-models-and-providers) before relying on
score thresholds across providers.

```python
def classify(ctx, args):
    answers = ctx.ai.decide(args["abstract"], [
        {"name": "review", "type": "predicate", "instructions": "Is this a literature review?"},
        {"name": "method", "type": "choice", "instructions": "What is the main method?",
         "choices": [{"value": "theory"}, {"value": "experiment"}, {"value": "other"}]},
    ])
    return {a["name"]: a for a in answers if a["type"] != "refusal"}
```

Pass a string or a list of messages as `input`, and a list of question
dictionaries, at most `ctx.ai.limits["questions"]`. Each has a `type`, text
`instructions` and an optional unique `name`. Input that breaks a rule raises
`ctx.ai.Error` with kind `invalid` before spending a request.

| Question type | Additional fields | Answer |
|---|---|---|
| `predicate` | None | `probability` between 0 and 1 |
| `choice` | `choices` with 2 to 255 distinct options, each with a string or boolean `value` and optional `description` | `choice`, one of those values |
| `score` | `levels` with 2 to 10 ordered levels, each with a distinct `label` and optional `description` | `score`, a number from 0 to the last level's zero-based index |

The answer list follows question order. Every answer has the question's
`name` (`None` if omitted) and its `type` or `"refusal"`. Check the type
before using the answer. Additional fields like `confidence` and
`probabilities` depend on the model.

**Messages and pictures** (API 2.6.0). A list takes OpenAI's Decisions input
shape. Each message has a `role` (`user`, `assistant`, `system` or
`developer`) and `content`, text or, in a user message only, a list of parts:
`input_text` with `text`, `input_json` with `data` (an object or a list of
objects), and `input_image` with an `image_url` and an optional `detail`
(`low`, `high`, `auto` or `original`).

```python
model = ctx.ai.status("decision")["model"]
if model and model["images"] is not False:
    answers = ctx.ai.decide([{"role": "user", "content": [
        {"type": "input_text", "text": "Paper 1: " + title},
        {"type": "input_json", "data": {"figures": captions}},
        {"type": "input_image", "image_url": "data:image/png;base64," + b64}]}], questions)
```

- **A picture is an inline base64 data URL** of a PNG, JPEG, GIF or WebP,
  and the type it declares must match its bytes. Gamma never fetches a URL
  for the model: fetch the bytes with `ctx.fetch_metadata`.
- **Gamma checks each part as you gave it**, a picture's size apart. Then,
  once the permission and the model are checked, it scales a copy of each
  picture to 1,568 pixels on its long side, as the chat does, and checks
  each picture it sends against `image.chars`. Your list stays as it was.
- **`detail`** steers that scaling on both paths: `"original"` keeps the
  picture as it is. A native Decisions model also gets it, while a chat model
  reads every picture at its provider's default detail.
- **A model that doesn't read pictures** gets nothing: `decide` raises kind
  `images` and counts nothing. When the catalog doesn't know (`images` is
  `None`), the pictures are sent.
- **On API 2.5.0 and older**, a message list raises a plain `ValueError`
  before anything is spent. Look for `getattr(ctx.ai, "limits", None)` first.

### Actions for the assistant

An action with `chat` can be used by the assistant in the chat. Without it
the assistant never learns that the action exists. It needs
`"apiVersion": "^2.1.0"`.

```json
{
  "actions": [
    { "id": "list", "title": "List counted pages",
      "chat": { "description": "The pages counted as read, newest first.", "changes": false,
                "arguments": { "limit": { "type": "integer", "description": "How many, 20 by default" } } } },
    { "id": "count", "title": "Count a page",
      "chat": { "description": "Add a page to the reading count.",
                "arguments": { "title": { "type": "string", "description": "Its title", "required": true } } } }
  ]
}
```

| Field of `chat` | |
|---|---|
| `description` | What the action does, for the assistant. 1 to 500 characters |
| `changes` | Whether it changes something. `true` when left out, so an action that says nothing asks first |
| `arguments` | At most 12, by name: a letter, then letters, digits and underscores, up to 40 characters |

An argument has a `type` and a `description` of 1 to 300 characters. The
type is `string`, `integer`, `number`, `boolean` or `strings`, a list of
text. `"required": true` is optional. `choices` lists 1 to 30 values that a
`string` or `strings` may have. The `chat` fields of one package take at most
8,000 characters together as JSON, counted with the defaults filled in, since
the assistant reads them with every message.

**An action with `"changes": false` is held to it.** Whoever calls it, a write
to `ctx.storage`, `ctx.save`, `ctx.configure`, `ctx.notify` and `ctx.dismiss`
raise `ValueError`. So does `ctx.ai`, since a request spends the person's
money. Both `ctx.ai.available` and `ctx.ai.decisions_available` are false.
Gamma sees only its own API, so an
action that changes something on another service must not say `false`. A
background action always counts as changing something, and `"changes": false`
on one is an error.

How the assistant comes to use one:

1. The person types `@` in the chat and picks the extension, at most three at
   a time. It stays attached for the messages that follow. The assistant sees
   nothing of an extension that isn't attached.
2. It reads the titles, descriptions and arguments from the manifest, and
   calls an action through one of two tools: `extension_read` for those that
   change nothing, `extension_act` for the others
   ([ai_tools.md](ai_tools.md#extension_read--extension_act-both-scopes)).
   Their permissions in Settings → AI are **Read from extensions**, allowed
   by default, and **Use extensions**, which asks by default.
3. Before an action that asks, a card shows its title and each argument's
   value with the argument's `description`. So the person reads those too.
   Gamma cannot undo what the action does.
4. Gamma checks the arguments against the manifest: an unknown or missing one
   or a wrong type goes back to the assistant and the action doesn't run. A
   call from your own `ui.js` isn't checked this way, so an action still
   checks what it gets.
5. The action runs as it does from a view. The chat waits up to 90 seconds for
   a background one, which then goes on in the [task tray](tasks.md). Views
   of the extension that are open read the new state. After **Stop**, an
   interactive action stores nothing more, except what it already saved with
   `ctx.save`.

Return what the assistant needs, as JSON, and keep it short: it gets at most
20,000 characters. The text of a `ValueError` goes to it too, so say what to
do instead.

**The result is private and is not saved with the chat.** The saved step only
says that the action ran or failed, and the assistant calls it again when it needs the
data later. What the assistant **writes** from a result is part of the chat
like any answer, for everybody who can read that chat. The result also goes to
the person's AI provider, as everything in a chat does. Say so in your README
if your data is sensitive.

Only a person signed in to their own account can attach an extension. Guests,
share links, integration tokens, agents on a computer and MCP clients have
neither tool.

### Storage

Code and data have separate lifetimes. The server keeps private configuration
and JSON data in `GAMMA_DATA_DIR/users.db`, keyed by immutable account and
package ids. `extension_accounts` holds activation, settings, the time zone,
revisions, [permissions](#permissions), the chosen AI model and today's number
of AI requests. `extension_schedules` holds only configured action triggers.
`extension_storage` holds arbitrary keys and their values and timestamps.
Account deletion removes all three.
Workspace backups and mirrors exclude them. The ordinary server backup includes them.
Keep a separate record of installed versions. Use a package-owned
[format marker](../extensions/standard.md#migrate-package-data) when data changes.

Gamma sets no size limit on settings, values, arguments or results, and none
on the number of keys. [Before API 2.3.0](../extensions/standard.md#what-each-version-added)
it did. A value is read and written whole, so split data that grows over
several keys, such as one for each month. Everything is in the one database
that all accounts of the server share. Each storage key has 1–256 characters.

This is general JSON storage. It provides no secret vault or
writable package filesystem. Keep credentials out of preferences and code.

An action stages its writes. Success commits storage, settings, Inbox changes and any
schedule advancement together. Errors leave the previous data intact,
apart from what [`ctx.save`](#save-during-a-long-action) stored.
A settings change ends the package's calls, running and waiting
([how](#settings-disabling-and-the-server)). A concurrent storage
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
conflict and let the user reload before saving.

Since API 2.6.0 every 409 of the extension routes says what changed in a
word, beside its sentence: the body is `{detail, kind}`, and in the browser
the thrown error has `status` 409 and `data.kind`.

| `kind` | What changed since the page read the state |
|---|---|
| `settings` | The account's settings, zone, schedules, permissions or AI model: a new revision. Read the state again, then call for the new settings. |
| `build` | The extension was updated before its first activation. Review the new version. |
| `storage` | Another write changed the package's storage. Read the values again and recompute. |
 A successful action
remains successful if the subsequent read fails. Retry the read to avoid
repeating side effects. The client also reads the state again after an
action that failed, because `ctx.save` may have kept part of its work.

#### Save during a long action

Writes to `ctx.storage` are stored at the end, and only if nothing else was
stored since the action began. For an action that takes a minute, that means
a click in a view can throw its work away. `ctx.save(key, change)` (API 2.1.0)
stores one value now.

```python
def digest_all(ctx, args):
    for day in args["days"]:
        text = ctx.ai.text("Sum up this day:\n" + ctx.storage[f"pages:{day}"])
        ctx.save("digests", lambda old: {**(old or {}), day: text})
```

- **`change` gets the current value**, or `None`, and returns the new one, or
  `None` to remove it. It may run again when something else was stored in the
  meantime, so neither write is lost. Compute the value from its argument, and
  do nothing else in it. After 20 tries the action fails with a conflict.
- **What it stored stays**, also when the action fails or is stopped later. A
  scheduled action that failed [runs again](#jobs-and-recovery), so a piece has
  to bear being saved twice. Put a result under a key of its own, such as its
  day, rather than append to a list or add to a number.
- **An action uses either this or writes to `ctx.storage`, never both.** The
  second kind raises `ValueError`. Reading `ctx.storage` works with both and
  shows what was saved.
- **Notices and `ctx.configure` still wait for the end.** After a `ctx.save`
  they are stored even if other data changed meanwhile.

An open view sees each piece the next time the state is read, about every
five seconds while the job runs.

### Jobs and recovery

Actions are interactive by default. Use `"background": true` for a long
operation. Its job details contain the action name and status. Store any
durable output explicitly through `ctx.storage`. A package can use
multiple independent actions in the same minute without overwriting an
earlier result. An interactive action runs at once, in its request, and
takes no part in the line below.

> Each account has one line per package, and one background action of a package runs at a time.
> - **Calls.** A background call that finds the package busy goes to the end of the line, and its
>   answer says `queued: true`. Every call is its own entry: two identical calls run twice.
> - **Schedules.** A due action that already has a scheduled call running or waiting adds nothing;
>   a later tick picks up the newest occurrence.
> - **Follow-ups.** A background run can line up one follow-up with
>   `ctx.queue(action, args, after=seconds)`. It enters the line only when this run's results are
>   stored. One with `after` waits until its time without holding up the calls behind it.
> - **Settings.** A call belongs to the settings it was made under. Changing them (settings, zone,
>   schedules, a permission, the extension's AI model) stops the package's calls, running and waiting,
>   with the reason "settings". Call again for the new settings.
> - **Stopping.** Stop ends one call. Disabling, updating or removing the package ends them all.
> - **Restart.** The line lives in the server process. A restart ends it; those calls read
>   "interrupted".
> - **What the page sees.** `state.job` (what runs, and its progress line), `state.waiting` (what
>   waits, and for what) and `state.last` (the newest finished call the task tray still keeps: how it
>   ended, and why).

Gamma joins no calls, preempts none, restarts none and has no priorities.
Each call, a waiting one too, is a row of the [task tray](tasks.md) with its
own Stop, and waits there as "Waiting for its turn…", or "Starts at 14:05"
for a follow-up set for later.

- **How many.** The server runs a few extension calls at once, of all
  accounts, since a package's action may hang ([how many](tasks.md#jobs-on-the-server-gammajobspy)).
  A call that waits for a place reads `waitsFor: "server"`. An account may
  have 20 calls from pages and the chat running or waiting, so one account
  can't fill the server's memory and threads with waiting work; past that a
  call answers 429. Scheduled calls and follow-ups don't count, so a busy
  account never loses an occurrence.
- **Before API 2.6.0** a call that found the package busy got a 409,
  "Another action is running. Try again shortly.", except a call with empty
  arguments to the same action, which shared the running job. Since 2.6.0
  it waits its turn and runs on its own.
- **The chat's assistant** waits up to 90 seconds for a background call,
  its wait in the line included.

#### Follow-ups

`ctx.queue(action, args=None, *, after=0)` lines up one more call of this
package's background `action`, as plain data that a test can record.

```python
def match(ctx, args):
    names = args.get("names") or ctx.storage.get("pending", [])
    batch, rest = names[:20], names[20:]
    for i, name in enumerate(batch):
        ctx.progress(i, len(batch), f"{i} of {len(batch)} names")
        found = look_up(ctx, name)
        ctx.save("match:" + name, lambda old: found)
    if rest:
        ctx.queue("match", {"names": rest})
```

- **Checked at once.** It works in a background action only, else
  `ValueError("ctx.queue works in background actions; call the action from
  the page instead.")`. `action` is
  one of this package's background actions, `args` a dict (`None` is `{}`)
  and `after` a number of seconds, 0 or more. `args` are copied as JSON now,
  so a later change to the dict doesn't reach the follow-up.
- **One a run.** A second call replaces the first, and `ctx.queue(None)`
  withdraws it.
- **Only after success.** The follow-up enters the line when this run's
  results are stored. An error, a Stop or a settings change before that
  drops it. If it can't enter then (the package was disabled meanwhile, the
  server turned read-only), the run still succeeded, and its
  `state.last.followUp` says why, as in "The follow-up match was not lined
  up. The extension was disabled.".
- **`after`** counts from then. Calls made meanwhile go ahead of it, and it
  holds up none of them.
- **Nothing is copied** from this run, `ctx.scheduled` included: the
  follow-up has `ctx.scheduled` false and `ctx.queued_by` set to this run's
  action. Pass what it needs to know of the chain's origin in `args`.
- **A chain** has no count limit. Each link is its own row of the tray,
  kept 24 hours, so make a link a matter of minutes, not seconds. A chain
  ends where it is stopped.

#### Stop

Stop in the tray, or `gamma.backend.stop(id)` from the page, ends one call.
A waiting call leaves the line at once. A running call ends at its next
checkpoint: `ctx.progress()`, `ctx.save`, an AI request or
`ctx.fetch_metadata`. An action that goes on for five seconds after Stop
is left behind: its job ends, and what it stores or sends to the Inbox later
is discarded. Its thread, with any other effect it has, lasts until it
returns or Gamma restarts. A call made during those five seconds waits
behind the stopping one. A stopped call lines up no follow-up. A call that
is already storing its results can't stop any more: Stop leaves it to end
as it will, and `state.job` shows it running until then.

#### What the page sees

```js
state.job = { id, action, state: "running" | "stopping", started, scheduled, queuedBy,
              progress: { done, total, message } } | null
state.waiting = [ { id, action, scheduled, queuedBy, after /* ISO time in UTC, or null */,
                    waitsFor: "line" | "server" | "time" } ]          // in line order
state.last = { id, action, state: "done" | "failed" | "cancelled",
               reason: "" | "error" | "stopped" | "settings" | "disabled" | "updated" | "read_only" | "interrupted",
               error, finished, followUp } | null
```

- **`state.job`** is the call that runs, also while it stops after a
  settings change, with the progress its `ctx.progress` reported. A call
  that waits is in `state.waiting`, the first one too.
- **`waitsFor`** says why a call hasn't started: `line` (a call of this
  package runs, or one that is due is ahead of it), `server` (the server's
  limit of extension calls running at once is reached) or `time` (its
  `after` hasn't come).
- **`state.last`** is the newest call that ended and that the tray still
  keeps, of any action. `reason` says how: `""` (done), `error` (its error
  is `error`), `stopped` (a person's Stop), `settings`, `disabled`,
  `updated`, `read_only` (below) or `interrupted` (a restart). **Clear data**
  removes the package's ended calls, so it never shows an earlier install's.
  `followUp` is `""`, or why the [follow-up](#follow-ups) that call lined up
  didn't enter the line.
- **Arguments** show nowhere, since they may be private.

The view reads the state every five seconds while a call runs or waits its
turn. A call that waits only for its `after` is read again at that time, at
most a minute apart, and the state is read again when a call ends. In an app older than API 2.6.0 `queued` and
`gamma.backend.stop` are missing, while the state, which comes from the
server, has every field.

#### Settings, disabling and the server

| What happens | Calls of the package, running and waiting | Their `reason`, and the tray's sentence |
|---|---|---|
| A change of the settings, zone, schedules, a permission or the extension's AI model, by hand or with `ctx.configure` | End | `settings`: "Stopped because the extension's settings changed." |
| Disable | End | `disabled`: "The extension was disabled." |
| Update, uninstall, a switch of the managed installs | End | `updated`: "The extension was updated or removed." |
| The account's own Chat or Decisions pick | Go on: no new revision, and each AI request reads the current pick | |
| A read-only server | Nothing is admitted (423). A waiting call that reaches its start ends | `read_only`: "Stopped because this server is read-only." |
| A restart | End | `interrupted` |

A run that calls `ctx.configure` and `ctx.queue` ends the calls waiting
behind it, made under the old settings, and its follow-up runs under the
new ones. A call that arrives with an older revision than the account's
gets a 409 with `kind: "settings"`. The line lives in the server process,
so a restart loses waiting calls and follow-ups, and a follow-up's
`after`. Storage and schedules stay. Design external side effects to
tolerate a restart or a retry.

#### Schedules and retries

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
a repeated time runs once.

- **A due occurrence enters the line**, unless a scheduled call of the
  same action runs or waits; then a later tick picks up the newest
  occurrence. Simultaneous triggers, such as several at midnight, run one
  after another.
- **`ctx.now`** of a scheduled run is the time of its occurrence, the day it
  was meant for, also when it waited its turn.
- **A failed occurrence** can retry at 15-minute intervals up to three
  attempts, counted from when its run began, not from its tick. A newer
  occurrence supersedes retries.
- **Stopping a scheduled call** skips that occurrence, a waiting one too.
  One that a settings change ended, or that a read-only server didn't start,
  isn't marked done.

#### A fake for unit tests

Every piece is plain data, so a package's tests need no Gamma. A
`SimpleNamespace` stands in for `ctx`, and a list records what it lined up.

```python
from datetime import datetime, timezone
from types import SimpleNamespace


class Ctx(SimpleNamespace):
    def __init__(self, **given):
        super().__init__(**{"storage": {}, "settings": {}, "scheduled": False, "action": "", "queued_by": "",
                            "api_version": "2.6.0", "now": datetime.now(timezone.utc), "ai": None,
                            "queued": [], "reports": [], **given})

    def progress(self, done=None, total=None, message=None):
        self.reports.append((done, total, message))

    def queue(self, action, args=None, *, after=0):
        self.queued[:] = [] if action is None else [(action, dict(args or {}), after)]

    def save(self, key, change):
        self.storage[key] = change(self.storage.get(key))


ctx = Ctx(action="match")
match(ctx, {"names": names})
assert ctx.queued == [("match", {"names": names[20:]}, 0)]
```

A Stop is a `progress` that raises, and a page's test hands its view
`{job: null, waiting: [], last: null}` or a `waiting` list of its own.

## HTTP interface

Use the signed-in account's session. Guests, bearer tokens and share
links have no access. Writes supply the current configuration `revision`
(empty before first activation). Stale writes return 409 with
`{detail, kind}` ([the kinds](#storage)): the routes raise `store.Changed`,
which one exception handler in `app.py` answers.

| Method and path | Purpose |
|---|---|
| `GET /api/extensions` | Manifest summaries and this account's activation state. A package that asks for a permission also has `grants` (the answers, without a name that was never asked), `aiModel` (`""` follows the account's chat and decision models) and `aiToday: {used, input, output, cost, unpriced}`: since midnight UTC the requests, the reported tokens, the estimated cost in USD (`null` when no request had a price) and the requests paid per token without a price, as [`ctx.ai.today`](#what-counts) counts them. Before API 2.6.0 `aiToday` had only `used`, and before API 2.5.0 also `limit`, 200. An incompatible entry includes `incompatible: true`, `apiVersion` and `hostApiVersion`. |
| `PUT /api/extensions/{id}` | Set `enabled`, optionally update `settings`, `zone`, `schedules`, `grants` or `aiModel`. What is left out stays. With only `grants` or `aiModel` on an enabled package, none of its code runs. Returns the catalog. |
| `GET /api/extensions/{id}` | The state: settings, `permissions` (what is allowed now), time zone, schedules, storage version, `running`, `error`, and since API 2.6.0 `job`, `waiting`, `last` ([the line](#what-the-page-sees)), `host` and `ai` ([before a request](#before-a-request)). |
| `GET /api/extensions/{id}/assets/{file}?build=…` | Read an enabled browser module or stylesheet. |
| `POST /api/extensions/{id}/actions/{name}` | Invoke with `{revision, args}`. Returns `{result}`, or for a background action `{job, task, queued}`: `queued` is true when the call waits its turn. The browser API exposes `{job, queued}`. 429 past 20 calls of the account waiting or running. |
| `POST /api/extensions/{id}/jobs/{job}/stop` | Stop one of this account's calls of this package (API 2.6.0): a waiting one at once, a running one at its next checkpoint. Returns `{task}`, the call as it reads then: one already storing its results answers 200 with `state: "running"` and `stoppable: false`, and ends as it will. 404 for any other job, another package's or an export. |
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
