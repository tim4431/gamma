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
builds. These templates use the React instance supplied by Gamma. All four
templates require extension API `^2.7.0`. The default id is `local.` plus
the folder name converted to lowercase letters, digits and hyphens.

Build the Gamma frontend, then activate the backend virtual environment.
In `backend/` run the following for the first example.

```sh
python -m gamma.extensions check ../my-notes
python -m gamma.extensions dev ../my-notes
```

Only preview trusted code. The preview uses a temporary account. Visit
**Settings → Extensions → Open playground** to try the widgets. In the
generated browser view, enter a title and select **Preview**. The Python
template provides a **Count words** action in Gamma's automatic form.

## Prepare a marketplace submission

Pass the public GitHub repository you plan to use when creating the
project. This works for all four templates. The generator runs locally
and leaves Git, GitHub and the choice of license to you.

```sh
node tools/extension-sdk/create.mjs ../my-notes --template react --repository Acme/Reading_Notes
```

The id comes from the repository, even when the local folder has a
different name. This example uses `acme.reading-notes`. For an owner
starting with a digit, `3D-Lab/Viewer` becomes `github.3d-lab.viewer`.
Use `--id acme.notes` to choose a different suffix. The id must start with
the owner's lowercase prefix, fit in 64 characters and avoid a `.json`
ending. Keep it stable so settings and data stay with the package.

1. Review the generated description and README. Update the instructions,
   storage, network, AI and dependency information as your package evolves.
   Choose a license and put its full text in a root `LICENSE` file.
2. For TS and React, stop the watcher and run `npm run build` in the
   package before committing `ui.js`. Gamma loads the committed bundle.
   Keep `.gitignore` and `.github/workflows/check.yml` in the repository.
3. Repeat the local `check` and `dev` steps for your package. Then run
   the directory check from the root of a Gamma checkout with Python
   3.12 and Git. It reads the published directory and checks the files
   Git would include. The tag argument must match `gamma.json`.

```sh
python tools/extension_directory.py try ../my-notes --repository Acme/Reading_Notes --ref v0.1.0
```

Append `--offline` to check just the local archive. Run again with the
directory available to check id conflicts, versions and references to
other extensions. Neither mode checks whether the tag exists on GitHub.

Commit the package at the repository root and push it. The generated
workflow checks each push and pull request. After a successful check,
tag the tested commit, push the tag and try installing that tag on a
disposable server. The tag run links to the prefilled submission form.
See the [publishing guide](https://github.com/tim4431/Gamma/blob/main/docs/extensions/publishing.md)
for review and later releases.

## Install locally

From `tools/extension-sdk/`, run `npm pack`. It copies the current
declarations, schema and submission workflow into the archive. From your project, install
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
