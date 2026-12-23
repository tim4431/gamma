# Build a Gamma extension

A Gamma extension is a directory with a `gamma.json` manifest. It can be
a Git repository. A layout needs only the manifest. Add `ui.js` for a
browser view or command and `server.py` for a server action. A schedule
is optional.

[First tab](#build-your-first-tab) · [Working starter](../../examples/gamma-extension/)
· [API reference](../dev/extensions.md#author-a-package)
· [Compatibility and release standard](standard.md)
· [Official extensions](#official-extensions)

## Official extensions

Gamma maintainers review the source and pin each official release in the
[release index](official.json). Installation is an operator decision.
Listing a package here gives it no extra permissions.

| Extension | What it adds | Current package | Extension API | Source |
|---|---|---|---|---|
| **[Daily arXiv](../../backend/gamma/builtin_extensions/daily-arxiv/README.md)** | A reading-list tab, a manual refresh action and an optional daily Inbox reminder | [0.2.0](https://github.com/tim4431/gamma-daily-arxiv/commit/3267b693ef1c0c7d7f848cda51fcf7cc631a9a2a) · bundled | 2 | [tim4431/gamma-daily-arxiv](https://github.com/tim4431/gamma-daily-arxiv) |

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
password printed on the first start. Choose **Settings → Extensions →
Enable Hello Gamma → Open**. A tab should show your
workspace id. Click the launcher again to focus that tab. Close it,
disable the extension and confirm the launcher disappears.

Press Ctrl+C to stop. To try a different placement, change `location` to
`"dock"` or `"dialog"` in your original `hello/gamma.json`. Run the block
again for a fresh server and account. Keep the temporary folder only
while testing. The directory in `GAMMA_EXTENSIONS_DIR` replaces the bundled
directory. Unset it to return to the bundled packages. See
[install, update and recover](../dev/extensions.md#install-update-and-recover)
for shared installations.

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
| Enabled but no button | A listener-only package has no launcher. The first launcher gets the top bar. See the account menu, **More** on phones or **Open** in Settings. |
| An edit seems to do nothing | Check which copy the server loaded. Restart the server and reload the browser after editing the installed copy. |
| A stale write returns 409 | Read current settings and data again. Recompute the change before retrying. |
| A broken view interferes with startup | Open Gamma with `?extensions=off` in that browser. For server-side recovery start with `GAMMA_EXTENSIONS_DIR=""`. |

Before publishing, follow the [release checklist](standard.md#release-checklist).
When an extension exposes a reusable need, [improve the shared system in
the same change](../dev/extensions.md#evolving-the-host).
