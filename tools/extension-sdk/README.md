# Gamma extension SDK

Use the generator from a source checkout, or build an installable
`@gamma/extension-sdk` package locally. The generator never installs
dependencies, runs an extension or replaces a nonempty folder.

## Create a project

From the Gamma repository root with Node 20 or newer, run one of these
commands. Replace the id with your own publisher and package name.

```sh
node tools/extension-sdk/create.mjs my-notes --id example.notes
node tools/extension-sdk/create.mjs my-tool --template ts
node tools/extension-sdk/create.mjs my-view --template react
node tools/extension-sdk/create.mjs word-count --template python
```

The JavaScript and Python templates are ready to check. For TypeScript
or React (TSX), run `npm install` and `npm run build` in the generated
folder. Keep `npm run dev` running there for source maps and incremental
builds. These templates use the React instance supplied by Gamma.

Build the Gamma frontend, then activate the backend virtual environment.
In `backend/` run the following for the first example.

```sh
python -m gamma.extensions check ../my-notes
python -m gamma.extensions dev ../my-notes
```

Only preview trusted code. The preview uses a temporary account. Visit
**Settings → Extensions → Open playground** to try the widgets.

## Install locally

From `tools/extension-sdk/`, run `npm pack`. It copies the current
declarations and schema into the archive. From your project, install
the resulting file and React types for editor completion.

```sh
npm install --save-dev /path/to/gamma-extension-sdk-2.7.0.tgz @types/react@19
npx create-gamma-extension new-tool --template react
```

Import public types using `import type { ViewProps, FormOptions } from
"@gamma/extension-sdk"`. For plain JavaScript, use
`/** @param {import("@gamma/extension-sdk").ViewProps} props */`.
The build output still consists of the extension's usual entry files.
Keep test helpers out of the production bundle.

## Test a command without Gamma

```js
import { test } from "node:test"
import assert from "node:assert/strict"
import { mockGamma } from "@gamma/extension-sdk/testing"
import { commands } from "./ui.js"

test("a title is counted only after submit", async () => {
  const gamma = mockGamma({
    answers: [null, "Methods"],
    actions: { count: ({ title }) => assert.equal(title, "Methods") },
    commands
  })
  await gamma.commands.execute("record")
  assert.equal(gamma.messages.size, 0)
  await gamma.commands.execute("record")
  assert.equal(gamma.messages.size, 1)
})
```

This test uses the Reading count starter. Mock answers are consumed in
order. Pass a promise to control completion or an Error for a rejection.
The client records service calls, holds messages until closed or replaced,
and supports in-memory storage, settings, stale write conflicts, page
events and injected actions. It does not render controls, run jobs, expire
notices on timers or connect to services. Use the preview for those tests.
