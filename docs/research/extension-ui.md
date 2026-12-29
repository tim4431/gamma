# Building a Gamma extension UI

28 December 2026 · In-app Extension API 2.6.0 in development, Gamma
`deae28247`. See the [author guide](../extensions/README.md#forms-dialogs-and-messages)
for current usage and the [API reference](../dev/extensions.md#browser-entry-point)
for the contract.

**Follow-up, 29 December.** This report records the 2.6 baseline.
The 2.7 worktree adds [questions and feedback](../dev/extensions.md#questions-and-feedback),
[widgets](../extensions/widgets.md), [manual inputs](../dev/extensions.md#manual-inputs),
and [offline checks, live preview and diagnostics](../extensions/development.md).
The eight-package exercise below describes the original failure modes.

**In 2.6, opening a tool took one manifest entry. Asking for a title
required a custom form.** A package could draw a feed, run a command
without a view and send a result to the Inbox. For a single title, a
palette command had to arrange its own input and continuation. This
made short interactions and actionable load errors the first priorities.

## What authors can reuse

| Task | What Gamma supplies | Work left to the author |
|---|---|---|
| Open a tool | A tab, movable dock or dialog. Tab and dock content keeps its React instance when moved. The dialog supplies its title, focus handling, Escape, backdrop and close button. | Declare the view and branch on `viewId`. `gamma.views.open(id, target)` navigates and returns `undefined`. The destination gets `navigation.target`. A second extension dialog replaces the first. Implement submit, cancel results and draft protection yourself. |
| Ask for text, a choice or confirmation | React, locale, ten named icons, `busy`, state, visibility, navigation, `close` and the client. One specialized question, `gamma.permissions.request("ai")`, already returns a boolean. | Build the input, labels, validation, keyboard behavior, errors and confirmation flow. No general prompt, confirm, picker or public component collection reaches the view. Commands receive `gamma` and arguments only. |
| Offer actions without a view | Buttons for commands, actions and layouts, a JSON result for interactive calls, error text, time zone and cron fields for scheduled actions. | Buttons pass empty arguments. A custom view takes over all those controls, including schedules. An activation hook alone has no launcher. |
| Give feedback | `gamma.showMessage(text)` posts a shared status and logs it. A server action can send an Inbox item with `ctx.notify`. Background jobs support progress and Stop in the task tray. | Handle rejected event handlers and persistent inline errors. No public severity, action button, lifetime or dismissal handle for status. The host infers progress from a trailing ellipsis. |
| Customize the experience | Plain ES module with injected React, optional stylesheet, view titles and layout presets. The user can pin and place a top bar button, choose its label mode and default destination, and toggle a tab or dock on repeat. | Bundle JSX or TypeScript into one `ui.js` using the host React. Only `ui.js` and `ui.css` are served. Author controls for the launcher icon stop at `grid` and `book`. No manifest slots for editor menus, arbitrary toolbar controls or a settings pane. |

Sources include the [view host](../../frontend/src/extensions/ExtensionWindow.jsx#L19-L169),
[client](../../frontend/src/extensions/client.js#L129-L206),
[view routing](../../frontend/src/extensions/useExtensions.js#L126-L135),
[button options](../../frontend/src/extensions/ExtensionButton.jsx#L65-L90)
and [manifest reader](../../backend/gamma/extensions/manifest.py#L51-L63).

### Where customization costs time

The starter uses `uiBtn` and [theme variables](../../examples/gamma-extension/ui.css).
The public API does not version the whole set of internal classes or React
props. The [host component catalogue](../dev/ui-design.md)
includes fields, searchable menus, notices and pickers that a package
cannot import through the extension API. Copying a class gives a button its
appearance. It does little for focus, validation or a menu's placement.

A stylesheet is active across the document. A plain `[data-extension="…"]`
selector can even catch the [top bar button](../../frontend/src/extensions/ExtensionButton.jsx#L23-L25).
Tabs and docks have `data-extension-view`. Dialogs lack it. Give the
package content a unique root class. [Dialog CSS](../../frontend/src/extensions/extensions.css#L36-L44)
caps the desktop frame at 850 × 780 CSS pixels, hides overflow and
[uses the full area](../../frontend/src/extensions/extensions.css#L82-L107)
on narrow screens. A long form needs its own scrollable content area.
A compact dock also occupies the screen. Test a narrow container as well
as a narrow viewport.

## Where packages repeat the work

* The [Reading Count starter](../../examples/gamma-extension/ui.js#L11-L57)
  and [Reading Digest fixture](../../frontend/tests/e2e/packages/reading-digest/ui.js#L4-L26)
  both watch `storageVersion`, guard late reads, wrap async buttons and
  display errors. The starter's quick button increments the count.
  Its [server digest](../../examples/gamma-extension/server.py#L10-L33)
  needs titles, currently demonstrated through the assistant. A second
  command to enter a title and call `count` would exercise an input service
  without changing quick counting.
* [Reading List](../../frontend/tests/e2e/packages/reading-list/ui.js#L3-L50)
  builds a topic form, day selector and search field. It snapshots the
  revision so a remote edit can offer a reload while preserving the draft.
  Its [scheduled action](../../frontend/tests/e2e/packages/reading-list/gamma.json)
  has no scheduling controls in the custom view. An author should be able
  to reuse just the schedule fields.
* In the official Daily arXiv package the
  [correction field](https://github.com/tim4431/gamma-daily-arxiv/blob/24680711e644db4df08d711b83eb8395a20e9ca2/ui.js#L1167-L1186)
  handles busy state, failure, refocus, Enter, composition and Escape in
  20 lines. Its [multi-value editor](https://github.com/tim4431/gamma-daily-arxiv/blob/24680711e644db4df08d711b83eb8395a20e9ca2/ui.js#L668-L715)
  also understands pasted lists and several separators. Share input and
  submission behavior. Keep those parsing decisions with the package.

These examples show recurring work. They do not estimate how often all
marketplace authors encounter it.

## A debugging exercise

The [manifest schema](../extensions/gamma.schema.json), no-build
[Hello tab](../extensions/README.md#build-your-first-tab), state snapshots,
409 error kinds, task history and
[safe start](../dev/extensions.md#recovery) help with setup and server
actions. The gap between a valid manifest and a working view is harder to
diagnose. The starter has a publication check. The checkout has no
extension `.d.ts` or standalone browser test kit for authors. For a
[local package](../dev/extensions.md#operator-folders), the edit cycle
requires restarting the server and reloading the browser. When using the
source tutorial, edit the installed copy or copy your changes again.

I used the [isolated browser harness](../../frontend/tests/e2e/harness.mjs)
on Windows with a production frontend build, Chromium, a temporary account
and eight local packages. Each had a distinct id and API `^2.6.0`.
Six declared dialog views and two declared actions alone. I ran
`python -m gamma.extensions check <folder>` from `backend/` on each before
starting the server. These are observations from that build.

| Change in the test package | Observed outcome |
|---|---|
| Add `width: 400` to a view | The CLI refused the unknown field. The other seven packages passed the check. |
| Put a syntax error in `ui.js` | The dialog said “Could not load the extension. Reload Gamma and try again.” Editing the installed file while the server was running still served the old bytes on a fresh HTTP request. |
| Export only a named constant | Same load error as the syntax error. No in-dialog retry in either case. |
| Throw from the default component | “This extension failed to render.” The original exception appeared in the browser console. |
| Declare an action but export `actions = {}` in Python | Server discovery skipped the package and logged the missing action mapping. |
| Intercept just the first request for a working `ui.js` with HTTP 503 | Opening the dialog twice made **one** module request. Reloading the browser tab and opening again made request two and succeeded. |
| Declare a required `title` in `chat.arguments` on a server-only action that echoes its arguments | Zero input fields. Pressing the button returned `{}` as the received arguments. |
| Add a second view, status buttons and a stylesheet to a working package | The second dialog received the target and replaced the first. A misspelled view id opened the marketplace. A CSS variable on `body` reached the document. The spinner from `showMessage("Probe working...")` was still there 2.1 seconds after closing the dialog. A final message was gone after 1.65 seconds. |

Three details explain the results.

1. [Inspection](../../backend/gamma/extensions/manifest.py#L205-L225)
   checks the manifest and reads entry bytes. The separate
   [directory check](../../tools/extension_directory.py#L260-L276) also
   parses Python. [Discovery](../../backend/gamma/extensions/__init__.py#L61-L80)
   imports it and checks action handlers. The
   [asset route](../../backend/gamma/routers/extensions.py#L152-L158)
   serves the bytes captured at discovery.
2. The [client](../../frontend/src/extensions/client.js#L70-L104)
   caches even a failed import promise. Reopening a view keeps the same
   client. The [load handler](../../frontend/src/extensions/ExtensionWindow.jsx#L93-L117)
   discards the cause. Its Reload button on a state read error refreshes
   state. The [render boundary](../../frontend/src/extensions/Boundary.jsx)
   has a separate fallback. Invalid view ids follow the
   [launcher fallback](../../frontend/src/extensions/useExtensions.js#L126-L134)
   while bad command ids throw.
3. [Status handling](../../frontend/src/app/App.jsx#L2449-L2501)
   starts fading a final message after 1 second and clears it after 1.4.
   An ellipsis leaves the shared status channel active until replaced.
   The [session log](../../frontend/src/app/App.jsx#L2411-L2428) keeps
   messages and uncaught errors. Admins can separately filter the
   [server log](../../frontend/src/settings/SettingsServer.jsx#L460-L519)
   for `[extensions]`.

### A Windows test failure that obscured other results

The [queue test](../../backend/tests/test_extensions.py#L1116-L1127)
schedules a job with a delay of twice `threading.TIMEOUT_MAX` and
expects a date after 2500.
Here Python 3.14 reported 4,294,967 seconds. Twice that is about 99 days,
so the scheduled date was in April 2027. The assertion skipped the Stop
call. The same queued job caused six teardown errors including the
original test. The following five tests passed in isolation. Compare
the scheduled timestamp with the requested delay and use `finally`
to stop the job even if the check fails.

## What to change first

These proposals describe the work from the 2.6 baseline. The
[2.7 client](../../frontend/src/extensions/client.js) implements `gamma.ui`.

### 1. Help an author finish one command and diagnose one failure

Expose small async services on the existing per-workspace client, usable
from a command without declaring a view. As a trial, give the starter an
optional second command for counting a titled page.

```js
async function countWithTitle(gamma) {
  const title = await gamma.ui.prompt({ label: "Page title", required: true })
  if (title === null) return
  await gamma.backend.call("count", { title })
  gamma.ui.message({ text: "Page counted", level: "success" })
}
```

* Add `prompt`, `confirm` and a single-choice `pick`. Keep empty text
  distinct from cancellation. Resolve once on submit, Escape, close,
  disable or workspace change. Return `null` on dismissal for input and
  choice, `false` for confirmation. Queue simultaneous questions and
  restore focus to the caller. Keep the originating dialog mounted and
  identify the asking extension. Permission prompts stay host-owned.
* Keep `showMessage(text)` working. Allow an explicit level, lifetime,
  optional action and a dismissible progress handle in the new service.
  Reuse the host's single visible pill. Key entries by client and handle
  so an old operation cannot clear another's message. Clear pending
  handles on disposal. Continue to use the task tray for server jobs.
* In development, retain the cause, package id, build, contribution id
  and phase for discovery, import, missing export, render and invocation
  failures. Offer a copyable diagnostic without credentials, user data
  or action arguments. Keep server traces admin-only. Flag unknown view
  ids at the API call while preserving existing launcher behavior.
  A module retry needs a fresh import URL and a reset boundary. Dispose
  old listeners first. Never replay a write to recover from a failed read.

**Acceptance test.** A palette command takes a title without a custom
view. Escape performs no write. A failed import can be retried after the
first 503 without reloading Gamma. A bad export names the missing symbol.

### 2. Make one form reusable across all three placements

Inject an optional `ui` view prop with small documented adapters for
`Field`, `TextInput`, `TextArea`, `Select`, `Toggle`, `Button` and
`FormNotice`. Reuse [Field and draft handling](../../frontend/src/settings/DialogKit.jsx#L81-L180),
[menu behavior](../../frontend/src/shared/ui/Menus.jsx#L424-L459) and
[notices](../../frontend/src/settings/SettingsKit.jsx#L324-L334).
Allow controlled values, change callbacks, hints, validation messages,
disabled and busy states, and custom children where useful. Give each
placement a consistent content root and document a small set of semantic
theme variables. Keep raw React and locally scoped CSS available.
Offer guarded close and compact or regular dialog sizes that fit the
available space.

Extract the schedule fields from the default controls. Consider opt-in
action forms only after validating those adapters. Keep manual input
independent of an assistant's access to the action. A package should be
able to ask for a title without offering the action to chat.

**Acceptance test.** Exercise Reading List's editable topic and an unrelated
action form. Check keyboard focus, Chinese IME submission, touch, dark mode,
a long dialog and a stale revision. Preserve typed text on failure.
Check that two installed packages can style their own fields independently.

### 3. Shorten the edit and test cycle

Ship the service and component types with the examples, plus a fake
client for success, cancellation, a 409 and a late response. Add a
single-file JSX/TypeScript example with source maps in the development build.
Keep the plain JavaScript path. Extend offline checks with syntax checks
and likely missing exports. Run executable smoke tests only for a trusted
checkout in a disposable environment.

A cross-platform development command could start an isolated server on
a free local port, print the loaded path and build, and watch one package.
Reuse the account and test data during that session. Refresh a changed
browser module with a new client. Restart the isolated backend on Python
changes. Revalidate the manifest on edits and identify the last working
build on failure. A useful target is one save to see a CSS change with
no sign-in, reinstall or manual restart.

Follow the [release standard](../extensions/standard.md#evolve-the-public-api).
Ship optional browser additions in a minor release and feature-detect
them. A server's API version cannot tell a package which browser services
are present. Keep a view-based path for older apps. New manifest fields
also require a minimum API version, schema changes and directory checks.
