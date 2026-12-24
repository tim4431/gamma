# Gamma extension starter

This is a working UI-only extension for Gamma API 2. It adds a reading
counter, a summary dialog, a palette command and a dock layout. It needs
no build step, Python module or schedule.

[Build an extension](https://github.com/tim4431/Gamma/blob/main/docs/extensions/README.md)
· [Publish it](https://github.com/tim4431/Gamma/blob/main/docs/extensions/publishing.md)
· [API reference](https://github.com/tim4431/Gamma/blob/main/docs/dev/extensions.md#author-a-package)

## Make it yours

1. Copy this directory to the top of a new public GitHub repository,
   with its hidden `.github` and `.gitignore`.
2. Replace `example.reading-count` with your own id **everywhere**.
   `gamma.json` has it twice: as the `id`, and in the layout's window
   `ext:example.reading-count:counter`. The id starts with your GitHub name
   in lower case, such as `your-name.reading-count`. It never changes after
   the first version, since settings and stored data belong to it.
3. Change the name, the description and the version in `gamma.json`.
4. Add a `LICENSE` file, and write your own README. The marketplace shows it.
   Say what the extension stores, which services it contacts and what it
   needs installed.

## Try it

The [guide](https://github.com/tim4431/Gamma/blob/main/docs/extensions/README.md#open-it-in-a-disposable-gamma-server)
starts a temporary Gamma server with your folder in it. Enable **Reading
count** in **Settings → Extensions** and choose **Open**. Press **I
finished a page** and select **Show summary**. Try **Count a finished
page** and **Reading layout** in the command palette. Reload and reopen the
dock to check the saved count.

## Publish it

`.github/workflows/check.yml` runs the checks of the extension directory on
every push. It lists everything that is missing. When it is green, tag the
version that `gamma.json` names.

```sh
git tag v0.2.0
git push origin v0.2.0
```

The summary of that run links to the submission form with your repository
and tag filled in. For a later version, raise `version` in `gamma.json` and
push its tag. The [publishing guide](https://github.com/tim4431/Gamma/blob/main/docs/extensions/publishing.md)
has every step.

## How it works

- `ui.js` exports a React function and uses the React instance it is given.
  `viewId` tells its two views apart. Its button and its palette entry share
  one command. Keep the rules in `ui.css` to your own elements.
- Remove the contributions you do not need. A single view needs only
  `views: [{ "id": "main", "location": "tab" }]` beside the id, name, version
  and `apiVersion`. A location is `tab`, `dock` or `dialog`. The first view
  opens from the launcher.
- `gamma.storage` belongs to this package and the signed-in account.
  Settings and storage live outside the package. Other open views can
  refresh when `state.storageVersion` changes. The increment command saves
  against the state it read before counting. Another browser's update can
  produce a conflict. Refresh the value before trying again.
- Keep `apiVersion` at `2` while everything you need is in API 2.0.0. If a
  later service needs API 2.3.0, require `"^2.3.0"`, or check whether the
  service exists and provide a fallback. The
  [release standard](https://github.com/tim4431/Gamma/blob/main/docs/extensions/standard.md)
  covers data upgrades and rollback.
- For editor completion, copy
  [gamma.schema.json](https://github.com/tim4431/Gamma/blob/main/docs/extensions/gamma.schema.json)
  into this folder and add `"$schema": "./gamma.schema.json"` to `gamma.json`.

If a feature needs a new general capability, improve the shared API while
building the extension. Keep domain-specific decisions in your package.
Verify the shared behavior with a different use case and document it in
Gamma's [API reference](https://github.com/tim4431/Gamma/blob/main/docs/dev/extensions.md#evolving-the-host).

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
repository, settings and ordinary storage.
