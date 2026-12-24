# Gamma extension starter

This is a working UI-only extension for Gamma API 2. It adds a reading
counter, a summary dialog, a palette command and a dock layout. It needs
no build step, Python module or schedule.

## Try it

Place the checkout in a directory of trusted packages and set
`GAMMA_EXTENSIONS_DIR` on the Gamma server to its parent. Restart the
server and enable **Reading count** in **Settings → Extensions**. Choose
**Open**, press **I finished a page** and select **Show summary**.
Try **Count a finished page** and **Reading layout** in the command
palette. Reload and reopen the dock to check the saved count.

From a Gamma checkout, check this package without running its code.

```sh
cd backend
venv/bin/python -m gamma.extensions check ../examples/gamma-extension
```

See `docs/extensions/README.md` in the Gamma checkout for a disposable test server.

## Make your own

1. Copy this directory to a new repository. Change the package `id`, name
   and description in `gamma.json`. Replace the package id in any dock
   references such as `ext:example.reading-count:counter`.
2. Remove the contributions you do not need. A single view needs only
   `views: [{ "id": "main", "location": "tab" }]` alongside the basic
   package id, name, version and `apiVersion`. Locations include `tab`,
   `dock` and `dialog`. The first view opens from the launcher.
3. Export a React function from `ui.js`. Use the supplied React instance
   and scope optional CSS rules to your own elements. The example uses
   `viewId` to switch between components. Its button and palette entry
   share one command.
4. Keep the package id stable between releases. `gamma.storage` belongs to
   this package and the signed-in account. Settings and storage live
   outside the checkout. Other open views can refresh when
   `state.storageVersion` changes. The increment command saves against
   the state it read before counting. Another browser's update can
   produce a conflict. Refresh the value before trying again.

If a feature needs a new general capability, improve the shared API while
building the extension. Keep domain-specific decisions in your package.
Verify the shared behavior with a different use case and document it in
Gamma's `docs/dev/extensions.md`.

## Version a release

Use a new numeric `version` for each release. Keep `apiVersion` at `2`
while all required services are available in API 2.0.0. If a future
service needs API 2.3.0, require `"^2.3.0"` or check whether the service
exists and provide a fallback. Follow the
release standard in Gamma’s `docs/extensions/standard.md` for data upgrades
and rollback. Copy `docs/extensions/gamma.schema.json` from the same
checkout into this folder and add `"$schema": "./gamma.schema.json"` to
`gamma.json` for editor completion.

## Optional Python actions

Declare `"actions": [{ "id": "add", "title": "Add" }]` in the manifest
and put the following in a new `server.py` at the package root.

```python
def add(ctx, args):
    return args["a"] + args["b"]


actions = {"add": add}
```

From the view call `await gamma.backend.call("add", { a: 2, b: 3 })`.
The returned number is available immediately. Use a background action
when work should continue after a view closes. Save durable output under
keys you choose using `ctx.storage`. For a server-only extension, drop
the browser contributions and `ui.js`. Gamma supplies a dialog with
buttons that call actions with empty arguments. Set `"background": true`
and `"schedule": true` on an action to offer an optional cron field there.

Install only code you trust. Python runs inside the Gamma server and
JavaScript runs in the signed-in app. Keep credentials out of the
checkout, settings and ordinary storage.
