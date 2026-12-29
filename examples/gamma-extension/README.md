# Gamma extension starter

This is a working extension for Gamma's extension API 2.1, which is in the
versions after Gamma 0.5.5. It counts the pages you have read, in a dock
window, a summary dialog and a palette command. The chat's assistant can count
a page and list them. A background action writes a short digest with your own
AI model, or without one. It needs no build step.

On an API 2.7 browser, try **Count with a title** in the command palette
before opening the dock. Cancel once, then enter a title. Choose **Show
summary** in the success message. The same command runs from a Gamma
`AsyncButton` in the dock. Older clients keep the original counter and
show an update hint for the new command.

From a Gamma source checkout with the web app built, run
`python -m gamma.extensions dev ../examples/gamma-extension` in the
backend virtual environment from `backend/`. The terminal prints the
preview URL and a temporary password. Save an edit to update the extension.
Use **Settings → Extensions** to inspect the log or reload the client.
Keep [gamma.d.ts](gamma.d.ts), [forms.d.ts](forms.d.ts) and [widgets.d.ts](widgets.d.ts) beside
`ui.js` for editor completion with `@types/react` 19.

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
   Say what the extension stores, which services it contacts, what goes
   to the user's AI model and what the server needs installed. For this
   example, explain that the digest can send the recorded page titles to
   the user's model when they allow it.

## Try it

The [guide](https://github.com/tim4431/Gamma/blob/main/docs/extensions/README.md#open-it-in-a-disposable-gamma-server)
starts a temporary Gamma server with your folder in it. Enable **Reading
count** in **Settings → Extensions**. Gamma asks whether it may use your AI.
Choose **Open**, press **I finished a page** and select **Show summary**. Try
**Count a finished page** and **Reading layout** in the command palette.
Reload and reopen the dock to check the saved count.

Set up a model in **Settings → AI**, type `@` in the chat and pick **Reading
count**. Ask the assistant to count a page with a title, which asks you
first, then to list your pages. **Write a digest** in the summary uses these
titles. Turn the permission off under **Options → Permissions** of the
extension: the digest is then the plain list.

## Publish it

From the Gamma checkout, check the files Git would include. Replace the
path and repository with your own. Add `--offline` to skip the directory
lookup while you work.

```sh
python tools/extension_directory.py try ../reading-count --repository your-name/reading-count --ref v0.3.0
```

`.github/workflows/check.yml` runs the checks of the extension directory on
every push. It lists everything that is missing. When it is green, tag the
version that `gamma.json` names.

```sh
git tag v0.3.0
git push origin v0.3.0
```

The summary of that run links to the submission form with your repository
and tag filled in. For a later version, raise `version` in `gamma.json` and
push its tag. The [publishing guide](https://github.com/tim4431/Gamma/blob/main/docs/extensions/publishing.md)
has every step.

## How it works

- `ui.js` exports a React function and uses the React instance it is given.
  `viewId` tells its two views apart. Its button and its palette entry share
  one command. Keep the rules in `ui.css` to your own elements.
- `server.py` has a function for each action in `gamma.json`. It runs inside
  the Gamma server, for the account that called it. `ctx.storage` is the same
  storage that `gamma.storage` reads in the browser.
- `chat` in `gamma.json` offers an action to the assistant. `list` says
  `"changes": false`, so it runs without a question, and Gamma refuses any
  write in it. `count` changes something, so a card asks first. `digest` has
  no `chat`, and the assistant doesn't know it. What an action returns goes to
  the assistant and isn't saved with the chat. What the assistant writes is.
- `permissions` asks each person for the use of their AI, with a reason. They
  can say no, so the digest works without. This is a question about Gamma's
  own API and not a sandbox.
- For questions with fixed answers, such as which topic fits a group of
  titles, [`ctx.ai.decide`](https://github.com/tim4431/Gamma/blob/main/docs/dev/extensions.md#decisions)
  uses the same permission. Set `"apiVersion": "^2.4.0"` if your code needs
  it. To keep this starter's compatibility, check
  `getattr(ctx.ai, "decisions_available", False)` before calling it.
- `ctx.save` stores the digest at once, so counting a page while the model
  answers doesn't throw it away. The action replaces the whole value, so it
  can run twice.
- Remove the contributions you do not need. A single view needs only
  `views: [{ "id": "main", "location": "tab" }]` beside the id, name, version
  and `apiVersion`. A location is `tab`, `dock` or `dialog`. The first view
  opens from the launcher. Without `server.py`, also remove `actions` and
  `permissions`, and the digest in `ui.js`.
- `gamma.storage` belongs to this package and the signed-in account.
  Settings and storage live outside the package. Other open views can
  refresh when `state.storageVersion` changes. The increment command saves
  against the state it read before counting. Another browser's update can
  produce a conflict, an error with `status` 409 and `data.kind` `"storage"`.
  Refresh the value before trying again.
- `apiVersion` is `"^2.1.0"`, since `permissions` and `chat` need it. Without
  them, `ctx.ai` and `ctx.save`, set it to `2`, which works on every Gamma
  from 0.5.2 on. A server older
  than its requirement offers the last release it can run. The
  [release standard](https://github.com/tim4431/Gamma/blob/main/docs/extensions/standard.md)
  covers versions, data upgrades and rollback.
- For editor completion, copy
  [gamma.schema.json](https://github.com/tim4431/Gamma/blob/main/docs/extensions/gamma.schema.json)
  into this folder and add `"$schema": "./gamma.schema.json"` to `gamma.json`.

If a feature needs a new general capability, improve the shared API while
building the extension. Keep domain-specific decisions in your package.
Verify the shared behavior with a different use case and document it in
Gamma's [API reference](https://github.com/tim4431/Gamma/blob/main/docs/dev/extensions.md#evolving-the-host).

## More about actions

From a view, `await gamma.backend.call("list", { limit: 5 })` returns what the
Python function returned. A background action returns `{ job }` at once and
goes on after the view closes, so it stores its result. Since API 2.6.0 the
answer also has `queued`, true when the call waits its turn behind another
of the extension's calls, and `state.job` and `state.waiting` show what runs
and waits. `ctx.progress(done, total, message)` puts a line in the task tray. For a server-only
extension, drop the browser contributions and `ui.js`. Gamma then supplies a
dialog with a button for each action, which calls it without arguments. Add `"schedule": true` to a background
action to offer an optional cron field there.

Install only code you trust. Python runs inside the Gamma server and
JavaScript runs in the signed-in app. Keep credentials out of the
repository, settings and ordinary storage.
