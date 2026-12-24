# Build a Gamma extension

A Gamma extension is a directory with a `gamma.json` manifest. It can be
a Git repository. A layout needs only the manifest. Add `ui.js` for a
browser view or command and `server.py` for a server action. A schedule
is optional.

[First tab](#build-your-first-tab) · [Working starter](../../examples/gamma-extension/)
· [Publish an extension](#publish-an-extension)
· [API reference](../dev/extensions.md#author-a-package)
· [Compatibility and release standard](standard.md)
· [Official extensions](#official-extensions)

## Official extensions

Open **Extensions…** from the account menu or visit the
[public directory](https://gammapdf.com/extensions/). Search for a name,
repository owner, contribution or `@id:daily-arxiv`. The filters
`@installed`, `@enabled`, `@disabled`, `@official`, `@community` and
`@updates` combine with text. The same row represents an installed
package and its listing.

The directory has two parts. Gamma maintainers review the source of
**official** extensions and pin each release in the
[release index](../../backend/gamma/builtin_extensions/official.json).
**Community** extensions come from other people. A check reads their
files and a maintainer approves the listing, which is no audit of the
code ([sites/community.json](../../sites/community.json)). Installation
is an operator decision either way, and a listing gives a package no
extra permissions.

| Extension | What it adds | Current package | Extension API | Source |
|---|---|---|---|---|
| **[Daily arXiv](../../backend/gamma/builtin_extensions/daily-arxiv/README.md)** | A reading-list tab, a manual refresh action and an optional daily Inbox reminder | [0.2.1](https://github.com/tim4431/gamma-daily-arxiv/commit/63ee216ca45546fdc4009df05b97d19f3ea01e9b) · bundled | 2 | [tim4431/gamma-daily-arxiv](https://github.com/tim4431/gamma-daily-arxiv) |

For a server still on API 1, the index also records
[Daily arXiv 0.1.0](https://github.com/tim4431/gamma-daily-arxiv/commit/0c95daaecb5570b0a0b564db1ac84b2c1c1e9f7c).
Use the [release lookup](standard.md#choose-a-compatible-release) to find
a compatible commit. The [Reading count starter](../../examples/gamma-extension/README.md)
is a teaching example. The [Gamma Connector](../dev/extension.md) runs
in a browser as a separate add-on.

## Build your first tab

Start with a Gamma source checkout and Python 3.12. The commands below
use a POSIX shell from the repository root. On Windows the backend
interpreter is `venv\Scripts\python.exe`. See [local setup](../dev/debugging.md)
for the backend environment and frontend dependencies.

Create a directory named `hello` containing these two files.

**`gamma.json`**

```json
{
  "id": "example.hello",
  "name": "Hello Gamma",
  "version": "0.1.0",
  "apiVersion": 2,
  "views": [{ "id": "welcome", "location": "tab" }]
}
```

**`ui.js`**

```js
export default function Welcome({ React, gamma, close }) {
  const h = React.createElement
  return h("section", null,
    h("h2", null, "Hello Gamma"),
    h("p", null, "Workspace " + gamma.workspace.id),
    h("button", { className: "uiBtn", onClick: close }, "Close tab"))
}
```

Use your own stable package id before publishing. Keep the supplied React
instance. This example uses plain JavaScript, so no extension build is needed.

### Check it offline

With `hello/` at the repository root, run these commands.

```sh
cd backend
venv/bin/python -m gamma.extensions check ../hello
cd ..
```

The checker reads the manifest and required entry files. It reports
the package id, release and supported extension API or exits nonzero
with an error. It runs no extension code and opens no Gamma database.
Use the [JSON Schema](gamma.schema.json) for editor completion. The
checker also verifies unique ids, layout placement and API compatibility.
For local completion, copy the schema beside your manifest and add
`"$schema": "./gamma.schema.json"` to `gamma.json`. A schema checks the
shape of the manifest. The CLI verifies it against this checkout's API.

### Open it in a disposable Gamma server

Use a temporary data directory for development. Python modules in the
package directory run during discovery, even before anyone enables them.
Install only code you trust. Keep the directory outside your library,
uploads and synced folders.

```sh
(
set -e
sandbox="$(mktemp -d)"
export GAMMA_DATA_DIR="$sandbox/data"
export GAMMA_EXTENSIONS_DIR="$sandbox/packages"
export GAMMA_STATIC_DIR="$sandbox/web"
export GAMMA_ADMIN_USER=reader
unset GAMMA_ADMIN_PASSWORD
mkdir -p "$GAMMA_EXTENSIONS_DIR"
cp -R hello "$GAMMA_EXTENSIONS_DIR/hello"
(cd frontend && npm run build -- --outDir "$GAMMA_STATIC_DIR")
cd backend
venv/bin/python -m uvicorn app:app --host 127.0.0.1 --port 9107
)
```

Visit `http://127.0.0.1:9107` and sign in as `reader` with the temporary
password printed on the first start. In **Settings → Extensions**, enable
**Hello Gamma** and choose **Open**. A tab should show your workspace id.
The account menu can reopen the tab. Turn on **Show on the top bar** to
add a button, then right-click it to change how it looks and behaves.
Hide it and verify that the tab stays open. Disable the extension and
confirm the tab closes.

Press Ctrl+C to stop. To try a different placement, change `location` to
`"dock"` or `"dialog"` in your original `hello/gamma.json`. Run the block
again for a fresh server and account. Keep the temporary folder only
while testing. The directory in `GAMMA_EXTENSIONS_DIR` replaces the bundled
directory. Unset it to return to the bundled packages. See
[install, update and recover](../dev/extensions.md#install-update-and-recover)
for shared installations.

## Publish an extension

The GitHub repository is the package, and a version is a tag in it. You
can share the repository with nothing more. A listing in the directory
puts it in the marketplace of every Gamma server.

### 1. Build it

Make the package directory the root of its own public repository, with

- `gamma.json`, with a description and an id that starts with the
  repository owner's GitHub name in lower case, such as
  `your-name.reading-tools` or `your-name-reading-tools`. An id cannot
  start with a digit, so a name that does gets `github.` in front:
  `github.3d-lab.viewer`. The id stays the same for good, so choose it
  before the first version.
- the ready-to-run entry files it needs. Gamma runs no build, package
  manager or dependency installer. If you use a bundler, commit its output
  at the entry paths. The server needs any Python dependencies in its own
  environment.
- a `README.md` with setup, data usage, network destinations and
  dependencies. The marketplace shows it.
- a `LICENSE` file.

Run the [offline checker](#check-it-offline), the package's own tests and
the [release checklist](standard.md#release-checklist).

### 2. Tag it

Tag the tested commit with the version in `gamma.json`.

```sh
git tag v1.0.0
git push origin v1.0.0
```

A published tag stays where it is. A correction is a new version.

### 3. Test it from GitHub

On a [test server that permits installation](../dev/extensions.md#install-from-the-marketplace),
open **Settings → Extensions → Add from GitHub…**, paste `owner/repo`,
enter the tag, review the commit and install. Confirm that the extension
starts disabled. Enable it, test your contributions, then test an update
from the previous version and uninstalling.

Gamma accepts a GitHub source archive up to 8 MiB, 512 entries including
directories and 32 MiB unpacked. Keep `gamma.json` within 128 KiB, or
16 KiB for a listing. Use portable names and regular files. Symlinks,
compiled Python caches and case-colliding paths are rejected.

### 4. Submit it

Choose **Publish an extension…** in the marketplace, or open
[gammapdf.com/extensions/publish/](https://gammapdf.com/extensions/publish/),
and enter the repository and the tag. Both open a GitHub issue form with
the fields filled in.

A check reads the repository at that tag without running it and posts the
result on the issue: what the package adds, whether it runs code on the
server, and the exact commit. If something is missing, correct it, tag a
new version and edit the issue, which checks it again. Then a maintainer
looks at that commit and approves it. The listing goes live when the
approval is merged. The [listing rules](standard.md#the-directory) say
what the check asks for.

### 5. Update it

Raise `version` in `gamma.json` and push a new tag. A daily check finds
newer version tags of listed packages and proposes them to the
maintainers. Submitting the new tag with the form is faster. Servers offer
the listed version that fits their extension API. An installation that is
in no directory follows what it was installed from: a branch, or the
newest version tag.

### 6. Withdraw it

[Open an issue](https://github.com/tim4431/Gamma/issues) with the reason.
A withdrawn extension leaves the lists, and servers no longer install or
update it. A server that has it keeps its copy and shows the reason,
since Gamma never removes code by itself. The entry stays in the index, so its
id and its versions cannot be used for something else.

### Link to a package

For a known server, a link such as
`https://gamma.example.org/?extension=owner%2Frepo&ref=v1.0.0` prefills
the GitHub dialog. Encode the repository and ref as separate URL search
parameters. A listed extension can use its id, as in `/?extension=daily-arxiv`.
Opening either link requires sign-in. Installation and account activation
take separate actions.

For a public README with no known server, link to the repository or the
listing at `https://gammapdf.com/extensions/<id>/`. A visitor can
enter their server address there. Desktop users can search the same id
inside Gamma.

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

## Choose a starting point

| If you want to… | Use | Read or try |
|---|---|---|
| Rearrange existing windows | A `layouts` preset | [Placement and restore](../dev/extensions.md#views-and-placement) |
| Add a tool to the palette and share it between views | A `commands` entry and a named function | [Reading count](../../examples/gamma-extension/ui.js) |
| React to opening a page with no launcher | `activate` and `gamma.events.on` | [Browser services and cleanup](../dev/extensions.md#browser-entry-point) |
| Call a service and return JSON immediately | A named action and `gamma.backend.call` | [Server entry point](../dev/extensions.md#server-entry-point) |
| Run work while the browser is closed | A background action and an optional trigger | [Jobs and recovery](../dev/extensions.md#jobs-and-recovery) |
| Store a preference or a result | `gamma.configure`, `gamma.storage` or `ctx.storage` | [Storage and conflicts](../dev/extensions.md#storage) |
| Send a link to an extension view | `ctx.notify` and `navigation.target` | [Daily arXiv server](../../backend/gamma/builtin_extensions/daily-arxiv/server.py) and [view](../../backend/gamma/builtin_extensions/daily-arxiv/ui.js) |

## Troubleshooting

| Symptom | Check |
|---|---|
| No entry in Settings | Sign in with a personal account. Check the server's package directory and startup log. Each package must be an immediate child. Run the offline checker. |
| **Incompatible version** | Compare the required API with the server's API. Select a [compatible release](standard.md#choose-a-compatible-release). Existing data remains available when the right package returns. |
| Enabled but no button | Turn on **Show on the top bar** in Settings. You can also launch from the account menu or **More** on phones. Listener-only packages have no launcher. |
| An edit seems to do nothing | Check which copy the server loaded. Restart the server and reload the browser after editing the installed copy. |
| A stale write returns 409 | Read current settings and data again. Recompute the change before retrying. |
| A broken view interferes with startup | Open Gamma with `?extensions=off` in that browser. For server-side recovery start with `GAMMA_EXTENSIONS_DIR=""`. |

Before publishing, follow the [release checklist](standard.md#release-checklist).
When an extension exposes a reusable need, [improve the shared system in
the same change](../dev/extensions.md#evolving-the-host).
