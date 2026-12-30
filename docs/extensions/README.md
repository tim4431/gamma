# Build a Gamma extension

A Gamma extension is a directory with a `gamma.json` manifest, and usually
a public GitHub repository. A layout needs only the manifest. Add `ui.js`
for a browser view or command and `server.py` for a server action. A
schedule is optional.

| You want to… | Read |
|---|---|
| Build your first extension | This page, or copy the [starter](../../examples/gamma-extension/), which needs Gamma 0.5.6 or newer |
| Add an input, open a dialog or show a message | [Forms, dialogs and messages](#forms-dialogs-and-messages) |
| Build a multi-field form or custom React dialog | [Validation, return values and nested questions](forms.md) |
| Generate a JS, TS, React or Python project and test it in memory | [Local SDK and scaffolding](../../tools/extension-sdk/README.md) |
| Experiment with live examples and copy code | [Widget playground](development.md#widget-playground) |
| Style a view or add a form | [Widgets and customization](widgets.md) |
| Check code, watch files and inspect failures | [Local development](development.md) |
| **Publish it in the marketplace** | [Publish an extension](publishing.md) |
| Look up a manifest field or a service | [API reference](../dev/extensions.md#author-a-package) |
| Know which Gamma versions it works with, or change stored data | [Compatibility and release standard](standard.md) |
| Install extensions on a server | [Install, update and recover](../dev/extensions.md#install-update-and-recover) |
| Review a submission | [Maintainer checklist](review.md) · [List or withdraw a release](standard.md#list-update-and-withdraw-an-extension) |

## Build your first tab

Choose one starting point. Both use a folder called `hello` at the root
of a Gamma source checkout.

- **Try the current UI.** Run `node tools/extension-sdk/create.mjs hello`
  for a working input and message on API 2.7. Add `--repository your-name/hello`
  if you plan to [publish](publishing.md). The [generator](../../tools/extension-sdk/README.md)
  includes the manifest and entry files. Go straight to the
  [preview](#open-it-in-a-disposable-gamma-server) using the source checkout.
- **Try a minimal tab on API 2.** Create `hello` yourself and save the
  two files below. This version shows the current workspace id.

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

**From a source checkout**, put `hello/` at the repository root and
[set up Gamma](../dev/debugging.md). Build the web app once, then use
the backend virtual environment to [start a preview](development.md).

```sh
(cd frontend && npm run build)
cd backend
python -m gamma.extensions check ../hello
python -m gamma.extensions dev ../hello
```

Open the printed URL (Docker uses `http://127.0.0.1:9107`). Sign in as `reader` with the temporary
password printed on the first start. In **Settings → Extensions**, enable
your extension and choose **Open**.

| Project | What to try |
|---|---|
| Generated **hello** | Type a title under **Notebook** and choose **Preview**. Check that the message contains your title. Edit the label in `ui.js` and save. In the live preview your draft should still be there. |
| Handwritten **Hello Gamma** | Check the workspace id, close the tab with its button and reopen it. |

The account menu can reopen the tab. Turn on **Show on the top bar** to
add a button, then right-click it to change how it looks and behaves.
Hide it and verify that the tab stays open. Disable the extension and
confirm the tab closes.

Press Ctrl+C to stop. With `dev`, saving a valid change updates the
extension in place and keeps your account until you stop the preview. With Docker,
restart the container to pick up changes to a mounted folder. To try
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

## Forms, dialogs and messages

A palette command can ask for input without opening a view. Try **Count
with a title** in the [starter](../../examples/gamma-extension/ui.js).
The command and its button call the same function. The browser services
and [26 view widgets](widgets.md) are available from API 2.7.0. Check for
them in older clients.

```js
async function count(gamma) {
  if (!gamma.ui) return gamma.showMessage("Update Gamma to enter a title.")
  const title = await gamma.ui.prompt({ label: "Page title", required: true })
  if (title === null) return
  const progress = gamma.ui.progress("Counting…")
  try {
    await gamma.backend.call("count", { title })
    gamma.ui.message({ text: "Page counted", level: "success",
      action: { label: "Show summary", run: () => gamma.views.open("summary") } })
  } finally {
    progress.close()
  }
}
```

For a yes or no answer use `await gamma.ui.confirm("Continue?")`. To choose
one value use `await gamma.ui.pick({ items: ["Today", "Tomorrow"] })`.
See the [service options and cancellation rules](../dev/extensions.md#questions-and-feedback).
For server jobs use `ctx.progress` in the task tray and `ctx.notify` for the Inbox.

For several values, [`gamma.ui.form` and `gamma.ui.dialog`](forms.md)
support typed fields, validation and custom React content. For example,
this form returns an object when submitted and `null` on cancel.

```js
const task = await gamma.ui.form({
  title: "Reading task",
  fields: {
    title: { type: "text", label: "Title", required: true },
    priority: { type: "select", label: "Priority", options: ["High", "Medium", "Low"] },
    deadline: { type: "date", label: "Due date" },
    notify: { type: "toggle", label: "Notify me", default: true }
  }
})
```

### Generate a form without JavaScript

For a package with just `server.py` and a manifest, set
`"apiVersion": "^2.7.0"` and include this action in `gamma.json`.

```json
{
  "actions": [{
    "id": "count", "title": "Count a page",
    "inputs": {
      "title": { "type": "string", "description": "Page title", "required": true }
    }
  }]
}
```

Gamma supplies the dialog and passes the submitted title to your Python
handler as `args["title"]`. Validate it there too. Scheduled runs and older
apps can send an empty object. A button without `inputs` still sends `{}`.
Only a separate `chat` declaration offers an action to the assistant.

### Customize a view

Declare a tab, dock or dialog and supply your own React layout.
Set `"size": "compact"` or `"size": "wide"` on a dialog in API 2.7.0.
Open a named view with `gamma.views.open("summary")` and use `close()`
inside it. Opening another extension dialog replaces the first.
Questions keep the underlying view and its draft.

When you declare views, render your controls in those views. Reuse
`ui.ActionForm` and `ui.ScheduleForm` where you need them. Set
[`"cssScope": "view"`](widgets.md#layout-and-customization) in API 2.7.0
to scope styles automatically. By default your stylesheet shares a document
with Gamma and other extensions. Prefix selectors with your own root, as
in the [starter stylesheet](../../examples/gamma-extension/ui.css).
The [starter types](../../examples/gamma-extension/gamma.d.ts) give your
editor completion for the browser services and view props.

## Troubleshooting

| Symptom | Check |
|---|---|
| No entry in Settings | Sign in with a personal account. Check the server's package directory and startup log. Each package must be an immediate child. Run the [manifest check](../dev/extensions.md#author-a-package). |
| **Incompatible version** | Compare the required API with the server's API. Select a [compatible release](standard.md#choose-a-compatible-release). Existing data remains available when the right package returns. |
| Enabled but no button | Turn on **Show on the top bar** in Settings. You can also launch from the account menu or **More** on phones. Listener-only packages have no launcher. |
| An edit seems to do nothing | Use the [development server](development.md) to watch changes. On an installed server restart it and refresh the page after editing the installed copy. |
| The manifest check passes but the view fails to load | Check the browser's Network panel for the extension's `ui.js` request. Check JavaScript syntax and the default function export. Bundle dependencies into that file. Select **Retry** for a fresh import. Visit `/?extensions=debug` and open **Settings → Extensions** for the log and **Reload extension**. |
| The view fails to render | Check the browser console for the original error. Catch rejections in your own event handlers. **Settings → Help & diagnostics** includes status messages and uncaught errors. For a missing server action, an admin can search the server log for `[extensions]` and check the keys in `server.py`'s `actions` dictionary. |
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
Gamma's maintainers approve new listings and decide which extensions are
**official**. After that, updates from the registered official repository
are listed automatically when they pass the checks. **Community** extensions
go through the same checks and [maintainer review](review.md) for each
release. A listing gives a package no extra permissions. A server admin
still decides which commits to install.

| Extension | What it adds | Versions | Source |
|---|---|---|---|
| **[Daily arXiv](https://github.com/tim4431/gamma-daily-arxiv#readme)** | New papers by the authors and on the topics you follow, and an optional daily Inbox reminder | [On gammapdf.com](https://gammapdf.com/extensions/daily-arxiv/) | [tim4431/gamma-daily-arxiv](https://github.com/tim4431/gamma-daily-arxiv) |

For a server still on API 1, the register also has
[Daily arXiv 0.1.0](https://github.com/tim4431/gamma-daily-arxiv/commit/0c95daaecb5570b0a0b564db1ac84b2c1c1e9f7c).
Use the [release lookup](standard.md#choose-a-compatible-release) to find
a compatible commit. The [Reading count starter](../../examples/gamma-extension/README.md)
is a teaching example. The [Gamma Connector](../dev/extension.md) runs
in a browser as a separate add-on.
