# Develop and debug an extension

Use `check` on a package you want to inspect. Use `dev` only for code you
trust. The preview has a temporary library and a separate session cookie.
Python still runs on your computer, including module-level code before you
enable the extension. JavaScript runs inside the signed-in page.

## Start a preview

In a [source checkout](../dev/debugging.md#run-it), install the backend
and frontend dependencies. Build Gamma once with `npm run build` in
`frontend/`. You can skip the build if `frontend/dist` is current. Start
in `backend/` with its virtual environment active.

```sh
python -m gamma.extensions check ../examples/gamma-extension
python -m gamma.extensions dev ../examples/gamma-extension
```

Replace the folder with the one containing your `gamma.json`. On Windows
you can use `venv\Scripts\python.exe` in place of `python`. To reuse a
different build, append `--static-dir PATH` to the second command. Use a
build from the same version of Gamma as the server.

1. Open the printed `http://127.0.0.1` URL, including its port. Sign in as
   `reader` with the random password shown once in the terminal.
2. Enable and open your package. You can find it under **Settings →
   Extensions**. No copy, repository or marketplace install is required.
3. Save `ui.js`, `ui.css`, `gamma.json` or a Python file in the package.
   Gamma checks the change and updates the extension in the open page.
   A failed check or Python import leaves the previous build running.
   Read the error under **Settings → Extensions → Extension diagnostics**
   or in the terminal, correct it and save again.
4. Press Ctrl+C to stop and discard the temporary account and library.
   Your package files stay where you edited them.

The preview binds an available loopback port and loads only the named
folder. Gamma starts with online lookups and install discovery off. The
extension can still make its own network requests. Each run has fresh data
and ignores any existing `GAMMA_DATA_DIR` and `GAMMA_EXTENSIONS_DIR`.

Keep the package id stable to retain activation, settings and storage.
An older Gamma web build may refresh the whole page after an edit.

| File saved | What changes in the current web app |
|---|---|
| `ui.css` | The stylesheet updates in place. An open view keeps its React state. |
| `ui.js` | A new browser client loads the module and runs activation again. Use `ui.useDraft` to preserve a field in an open view. Browser edits leave Python jobs running. |
| `gamma.json`, `server.py` or another `.py` file | Gamma replaces the package, including its Python module, and stops its jobs. The watcher includes subdirectories and skips hidden directories, `node_modules`, `venv` and `__pycache__`. |

For example, try this in a view and change the label in `ui.js` while
typing a name. Keep the draft key stable across edits. The preview
transfers the value only within that view. Use `gamma.storage` for data
that should survive closing the view or refreshing the page.

```js
export default function View({ React, ui }) {
  const [value, setValue] = ui.useDraft("name", "")
  return React.createElement(ui.Input, { label: "Name", value, onChange: setValue })
}
```

Import Python helpers with relative names such as `from .tools import count`.
Restart `dev` after changing dependencies outside the package or starting
persistent threads in its code. If you write JSX or TypeScript, have your
bundler write the finished module to `ui.js`.

## Try TypeScript and JSX

In a copy of the [Hello Gamma example](README.md#build-your-first-tab),
place [gamma.d.ts](../../examples/gamma-extension/gamma.d.ts),
[forms.d.ts](../../examples/gamma-extension/forms.d.ts) and
[widgets.d.ts](../../examples/gamma-extension/widgets.d.ts) beside
`view.tsx`. This version uses Gamma's React and its button.

```tsx
import type { ViewProps } from "./gamma"

export default function Hello({ React, ui, gamma }: ViewProps) {
  if (!ui || !gamma.ui) return <p>Update Gamma to try this tool.</p>
  const feedback = gamma.ui
  return <ui.Section title="Welcome">
    <ui.AsyncButton run={async () => {
      const name = await feedback.prompt({ label: "Your name", required: true })
      if (name !== null) feedback.message("Hello " + name)
    }}>Say hello</ui.AsyncButton>
  </ui.Section>
}
```

With `esbuild`, `typescript` and `@types/react` 19 installed as development
dependencies, run these commands in the example directory. Use a second
terminal for `dev`. The classic JSX transform uses the supplied React
instance and keeps React out of your bundle.

```sh
npx tsc --noEmit --strict --jsx react --target es2022 --module esnext --moduleResolution bundler view.tsx
npx esbuild view.tsx --bundle --format=esm --jsx=transform --sourcemap=inline --outfile=ui.js --watch
```

The inline map lets browser tools show the original source. Omit
`--sourcemap=inline` and `--watch` for the release build. Plain JavaScript
packages can skip both commands.

## Widget playground

Run the preview or open `/?extensions=debug`. In **Settings → Extensions**
choose **Open playground**. Select a widget and edit its JSON properties.
The example uses local fixtures, so submitting a form leaves your account
untouched. Change theme, switch to a phone-sized preview, or edit the CSS
declarations on the preview wrapper. Try a loading, empty, network error
or permission state with **Simulate**. These scenarios change the preview
only. Test real requests and touch behavior in the running app.

**Copy code** copies a whole ES module with the edited properties and
sample handlers. The schedule editor uses your actual actions and settings
in the copied module. Save the result as `ui.js` in a package with a view.
To generate a project or run a command against `mockGamma()`, see the
[SDK](../../tools/extension-sdk/README.md).

## Test a command

Import the command from `ui.js` and pass just the services it uses.
For the [starter](../../examples/gamma-extension/ui.js), save this as
`command.test.mjs` beside the module and run `node --test command.test.mjs`
with Node 24.

```js
import assert from "node:assert/strict"
import { test } from "node:test"
import { commands } from "./ui.js"

test("cancel leaves the count alone", async () => {
  await commands.record({ ui: { prompt: async () => null } })
})

test("a conflict reaches the caller without claiming success", async () => {
  const conflict = Object.assign(new Error("Reload"), { status: 409 })
  const gamma = {
    ui: { prompt: async () => "A title", message: () => assert.fail() },
    backend: { call: async () => { throw conflict } }
  }
  await assert.rejects(commands.record(gamma), { status: 409 })
})
```

See [client tests](../../frontend/tests/extensionInteractions.test.mjs)
for a successful command, late responses and disabling a package while
a question is open.

## Diagnose a failure

Open **Settings → Extensions → Extension diagnostics**. The preview
enables this automatically. On a regular server, add `?extensions=debug`
to the app URL to inspect the current workspace in that tab. This flag
enables diagnostics only. It doesn't watch files or start a preview.

| Symptom | Where to look |
|---|---|
| The browser is still showing old code | Compare the build in diagnostics with the terminal. If the build is current, **Reload extension** creates a new browser client for that package. |
| A view fails to load or render | Find the package id and phase in diagnostics. Read the original exception in the browser console, then use **Retry**. |
| An action fails or waits | Check the HTTP status, settings or storage conflict, and queue count. In **Settings → Server → Log**, admins can filter for `[extensions]`. |
| The app fails to open | Visit `/?extensions=off` to skip browser activation in that tab. Stop the preview to stop its Python code. |

The copyable log holds up to 200 events for this workspace in memory.
It includes the build id, operation, result and elapsed milliseconds for
traced calls. When the browser stack identifies a source position, the log
includes the line and column in `ui.js`. Times for prompts and commands
include time spent waiting for the person. Arguments, storage keys,
question answers and exception text stay out of this log.
Capture it before refreshing. Check console messages and Python tracebacks
for private data before sharing them.

## What the offline check covers

`check` reads the manifest and its required entry files without evaluating
the package. It parses and compiles `server.py` and warns about a missing
`actions` mapping or missing keys in a final literal dictionary.

With Node.js on the path, Gamma checks `ui.js` as an ES module and looks
for required exports in a self-contained bundle. Install the frontend's
dependencies in the Gamma checkout for additional checks. Gamma can then
point to literal mistakes such as `export default 42`, a non-function
`activate` or a spelling mismatch between `gamma.json` and a plain
`commands` object. A warning indicates any skipped checks.

The checker leaves computed names, factories and dynamically populated
objects to the running app. Try each command in the palette and verify the
view with its actual permissions.

Try the [widgets](widgets.md) with real input and cancellation, then run
the [publishing check](publishing.md#2-check-it) before submitting a release.
