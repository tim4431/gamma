# Build a Gamma extension

A Gamma extension is a directory with a `gamma.json` manifest, and usually
a public GitHub repository. A layout needs only the manifest. Add `ui.js`
for a browser view or command and `server.py` for a server action. A
schedule is optional.

| You want to… | Read |
|---|---|
| Build your first extension | This page, or copy the [starter](../../examples/gamma-extension/), which needs Gamma 0.5.6 or newer |
| **Publish it in the marketplace** | [Publish an extension](publishing.md) |
| Look up a manifest field or a service | [API reference](../dev/extensions.md#author-a-package) |
| Know which Gamma versions it works with, or change stored data | [Compatibility and release standard](standard.md) |
| Install extensions on a server | [Install, update and recover](../dev/extensions.md#install-update-and-recover) |
| Review a submission | [The directory](standard.md#the-directory), for Gamma's maintainers |

## Build your first tab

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

An id that you publish starts with your GitHub name, as in
`your-name.hello`, and stays the same for good. Keep the supplied React
instance. This example uses plain JavaScript, so no extension build is needed.

For completion in your editor, copy the [JSON Schema](gamma.schema.json)
beside your manifest and add `"$schema": "./gamma.schema.json"` to
`gamma.json`. The schema checks the shape of the manifest. Gamma also
checks unique ids, layout placement, the entry files and the extension API.
The [publishing check](publishing.md#2-check-it) does all of that without
running your code, on GitHub or on your computer. It also asks for what a
listing needs: a README, a license and a description.

### Open it in a disposable Gamma server

Try an extension on a server of its own, never on the one with your
library. Python modules in the package directory run as soon as the server
starts, even before anyone enables them.

**With Docker**, from the folder that contains `hello`. Everything is gone
when the container stops.

```sh
docker run --rm -p 127.0.0.1:9107:9001 \
  -v "$PWD/hello:/extensions/hello:ro" \
  -e GAMMA_EXTENSIONS_DIR=/extensions -e GAMMA_EXTENSION_INSTALL=1 \
  -e GAMMA_ADMIN_USER=reader ghcr.io/tim4431/gamma:latest
```

To try a version that you have tagged, run the same command without the
`-v` line and use **Add from GitHub…**. A mounted folder with the same id
blocks the installation.

**From a source checkout**, with `hello/` at the root of the repository
and the backend and frontend [set up](../dev/debugging.md). This is the
way to try an extension with changes to Gamma itself. The commands use a
POSIX shell. On Windows the interpreter is `venv\Scripts\python.exe`.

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

Press Ctrl+C to stop. The server reads a package once, when it starts, so
run the command again after an edit, for a fresh server and account. To try
a different placement, change `location` to `"dock"` or `"dialog"` in
`hello/gamma.json`. See [install, update and recover](../dev/extensions.md#install-update-and-recover)
for shared installations.

## Choose a starting point

| If you want to… | Use | Read or try |
|---|---|---|
| Rearrange existing windows | A `layouts` preset | [Placement and restore](../dev/extensions.md#views-and-placement) |
| Add a tool to the palette and share it between views | A `commands` entry and a named function | [Reading count](../../examples/gamma-extension/ui.js) |
| React to opening a page with no launcher | `activate` and `gamma.events.on` | [Browser services and cleanup](../dev/extensions.md#browser-entry-point) |
| Call a service and return JSON immediately | A named action and `gamma.backend.call` | [Server entry point](../dev/extensions.md#server-entry-point) |
| Ask the person's own AI model | `permissions` and `ctx.ai` | [Permissions](../dev/extensions.md#permissions), [requests](../dev/extensions.md#ask-the-persons-ai-model) and the starter's [digest](../../examples/gamma-extension/server.py) |
| Classify or score a text | `ctx.ai.decide` | [Decisions](../dev/extensions.md#decisions) (API 2.4.0) |
| Let the chat's assistant use the extension | `chat` on an action | [Actions for the assistant](../dev/extensions.md#actions-for-the-assistant) |
| Run work while the browser is closed | A background action and an optional trigger | [Jobs and recovery](../dev/extensions.md#jobs-and-recovery) |
| Split long work into steps, or go on later | `ctx.queue` and `ctx.progress` | [Follow-ups](../dev/extensions.md#follow-ups) (API 2.6.0) |
| Store a preference or a result | `gamma.configure`, `gamma.storage` or `ctx.storage` | [Storage and conflicts](../dev/extensions.md#storage) |
| Keep each finished piece of a long action | `ctx.save` | [Save during a long action](../dev/extensions.md#save-during-a-long-action) |
| Send a link to an extension view | `ctx.notify` and `navigation.target` | [Daily arXiv server](https://github.com/tim4431/gamma-daily-arxiv/blob/main/server.py) and [view](https://github.com/tim4431/gamma-daily-arxiv/blob/main/ui.js) |

## Troubleshooting

| Symptom | Check |
|---|---|
| No entry in Settings | Sign in with a personal account. Check the server's package directory and startup log. Each package must be an immediate child. Run the [manifest check](../dev/extensions.md#author-a-package). |
| **Incompatible version** | Compare the required API with the server's API. Select a [compatible release](standard.md#choose-a-compatible-release). Existing data remains available when the right package returns. |
| Enabled but no button | Turn on **Show on the top bar** in Settings. You can also launch from the account menu or **More** on phones. Listener-only packages have no launcher. |
| An edit seems to do nothing | Check which copy the server loaded. Restart the server and reload the browser after editing the installed copy. |
| `ctx.ai` is never available | The manifest has `permissions`, the person allowed it under **Options → Permissions**, and a model is set up in **Settings → AI**. An action with `"changes": false` cannot use it. |
| The assistant doesn't see an action | The action has `chat`, and the extension is attached to the chat with `@`. Look at **Read from extensions** and **Use extensions** in **Settings → AI**. |
| A stale write returns 409 | Read current settings and data again. Recompute the change before retrying. The error's `data.kind` says what changed: `settings`, `build` or `storage` ([conflicts](../dev/extensions.md#storage)). |
| A background action seems not to start | It may wait its turn behind another call of the package: see `state.waiting` and the task tray ([the line](../dev/extensions.md#what-the-page-sees)). `state.last.reason` says how the last call ended, and `state.last.followUp` why its follow-up didn't enter the line. |
| A broken view interferes with startup | Open Gamma with `?extensions=off` in that browser. For server-side recovery start with `GAMMA_EXTENSIONS_DIR=""`. |

When an extension exposes a reusable need, [improve the shared system in
the same change](../dev/extensions.md#evolving-the-host).

## Official extensions

Open **Extensions…** from the account menu or visit the
[public directory](https://gammapdf.com/extensions/). Search for a name,
repository owner, contribution or `@id:daily-arxiv`. The filters
`@installed`, `@enabled`, `@disabled`, `@official`, `@community` and
`@updates` combine with text. The same row represents an installed
package and its listing.

gammapdf.com keeps the one [register of extensions](standard.md#the-directory),
and every Gamma server asks it which ones exist. The register has two parts.
**Official** extensions are written or reviewed by Gamma's maintainers.
**Community** extensions are what [others publish](publishing.md). The same
check reads the files of both, and a maintainer approves each version. For a
community extension that is no audit of the code. Installation is an operator
decision either way, and a listing gives a package no extra permissions.

| Extension | What it adds | Versions | Source |
|---|---|---|---|
| **[Daily arXiv](https://github.com/tim4431/gamma-daily-arxiv#readme)** | New papers by the authors and on the topics you follow, and an optional daily Inbox reminder | [On gammapdf.com](https://gammapdf.com/extensions/daily-arxiv/) | [tim4431/gamma-daily-arxiv](https://github.com/tim4431/gamma-daily-arxiv) |

For a server still on API 1, the register also has
[Daily arXiv 0.1.0](https://github.com/tim4431/gamma-daily-arxiv/commit/0c95daaecb5570b0a0b564db1ac84b2c1c1e9f7c).
Use the [release lookup](standard.md#choose-a-compatible-release) to find
a compatible commit. The [Reading count starter](../../examples/gamma-extension/README.md)
is a teaching example. The [Gamma Connector](../dev/extension.md) runs
in a browser as a separate add-on.
