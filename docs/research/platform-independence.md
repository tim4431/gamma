# Where Gamma's apps disagree

Survey of `dev` at `37d19054`, 2026-12-12. The starting point was
[One app on every device](../design/interaction.md#one-app-on-every-device).
Gamma already shares the reader, editor, server and most of the controls.
The clearest exceptions turned up where two callers decide independently
whether an action is available or what happened after it ran.

## Implementation

The observations below describe the original revision. The changes cover
all six findings.

* The three shells run the same [recovery cases](../../tests/shared/kept.json).
  A definite refusal releases the unused token. An uncertain outcome keeps
  it, even if a first read sees no clone. A workspace match still cannot
  identify which concurrent request created it.
* [The picker](../../frontend/src/shared/lib/pickFiles.js) checks relative
  paths and extension filtering separately. [Agent sections](../../frontend/src/chat/agents.js)
  drive the pane, both searches and prefetch.
* [Shell presentation](../../desktop/ui/shell.js) supplies shortcut hints
  from the menu accelerators. The pages check bridge operations separately.
* [Zoom](../../frontend/src/ink/useInkZoom.js) measures the viewer, with
  320 × 480 CSS pixels as the minimum. [Server configuration](../../backend/gamma/config.py)
  separates the desktop role from storage. Local agents still need both.

## Offline copies can open with sync already broken

The [server](../../backend/gamma/sync_engine.py) commits the mirror and
its token before the [route](../../backend/gamma/routers/mirrors.py)
returns. If the reply is lost, the mirror can already exist.
[Desktop](../../desktop/main.js) handles every failed create in
`keepOffline` as if the server refused it. When `reconcileMirrors` finds
the copy, desktop revokes the new token and opens that copy. When the
list itself fails, the outer error handler also revokes the token.

I ran `keepOffline` with the [desktop server doubles](../../desktop/test/shellHarness.js).
For the lost reply, the fake recorded the new mirror before throwing on
the POST. The remote recorded every request to revoke its token.

| Local result | What desktop did | What the copy needs |
|---|---|---|
| Created, reply delivered | Opened it and kept the token | Keep |
| Refused, no copy | Reported failure and revoked the token | Revoke |
| Created, reply lost, list shows the new copy | Opened it and revoked the token | Keep |
| Created, reply lost, list unavailable | Reported failure and revoked the token | Keep pending verification |

[Android](../../android/app/src/main/kotlin/com/gammapdf/gamma/app/Clones.kt)
and [iPad](../../ipad/GammaIPad/App/Clones.swift) distinguish refusal from
an unanswered request. They check for an existing copy before minting
and preserve the token if the reply and the follow-up read both fail.
They also preserve it when the read finds a matching copy. A workspace
match alone cannot distinguish a concurrent create from this attempt.

**First change.** Give all three shells the same recovery cases. Extend
the [shared fixtures](../../tests/shared/kept.json) with inputs and
expected actions for refusal, a concurrent create, a lost reply and a
failed follow-up read. Revoke only when the token is known to be unused.
For a definitive answer after a race, let the server recognize a retried
create by an operation ID. The shells can keep their own cookie stores,
server startup and window navigation.

## Three smaller inconsistencies

**Folder uploads.** In the Android shell at 1280 × 800, *Import → Zotero
library* offered a zip and no folder. In the same window, *Add → Upload
folder* requested a directory. [Android's picker](../../android/app/src/main/kotlin/com/gammapdf/gamma/shell/FileTypes.kt)
maps a folder request to multiple documents. The upload then has no
relative paths from which to reconstruct the folders.
[Import](../../frontend/src/transfers/ImportExport.jsx) checks
[`canPickFolder`](../../frontend/src/transfers/folderZip.js). The
[Add menu](../../frontend/src/app/App.jsx) skips it, while the note
importer uses the same check to decide whether extension filters work.
Use one directory-picking rule beside [the picker](../../frontend/src/shared/lib/pickFiles.js)
for both menus. Decide extension filtering separately. Keep *Upload files*
and folder drops available wherever each works.

**Agent settings.** With an Electron user agent, a server reporting
`here: false` and one linked computer, the [pane](../../frontend/src/settings/SettingsAgents.jsx)
showed the linked computer. [Search](../../frontend/src/settings/settingsSearch.js)
also offered *Other servers using these agents*, a section absent from
that pane. [Prefetch](../../frontend/src/settings/settingsReads.js) requested
`/computer-links` and `/local-agents/people` and received two 404s.
The [Electron check](../../frontend/src/shared/lib/connector.js) tells
neither where the server runs nor which sections this account can see.
Use the same listing and account rules for the pane, search and reads.
Keep the shell check for actions that actually ask the local app.

**Mac shortcuts.** With `gammaShell.platform` set to `darwin`, the
[bar](../../desktop/ui/bar.html) showed Ctrl+Shift+L and Ctrl+R.
[Electron's menu](../../desktop/main.js) registers `CmdOrCtrl`, so on
a Mac these are ⇧⌘L and ⌘R. The bar chooses its shortcuts by membership
in the same two-platform table that selects touch spacing. The
[launcher](../../desktop/ui/launcher.html) repeats that table, and
[CSS](../../desktop/ui/theme.css) uses touch spacing to hide disk actions.
Derive the hints from the registered shortcuts and keep sizing separate
from available actions. Add Darwin to the [bar scenarios](../../frontend/tests/e2e/scenarios/android.mjs).

## Two design choices worth revisiting

* **Does the handwriting panel fit?** In Android tablet emulation I opened
  *Zoom window* over a PDF in landscape. Rotating to portrait changed the
  viewer from 918 × 750 to 800 × 1179 CSS pixels. The panel closed, its
  menu item disappeared and Z could no longer open it. This follows the
  documented [compact layout](../dev/ipad.md#layout-by-orientation).
  [Layout](../../frontend/src/app/useIsPhone.js) decides how the docks fit.
  [The toolbar](../../frontend/src/markup/MarkupToolbar.jsx) and
  [zoom hook](../../frontend/src/ink/useInkZoom.js) also treat that answer
  as a limit on handwriting. Measure the viewer space needed by the panel
  and its controls before deciding whether to keep this restriction.
* **What kind of server is this?** The [desktop launcher](../../desktop/lib/sidecar.js)
  sets `GAMMA_FOLDER_LINKS`. Along with their other checks,
  [local agents](../../backend/gamma/local_agents/__init__.py),
  [certificate pins](../../backend/gamma/tls_trust.py) and
  [Zotero sign-in](../../backend/gamma/routers/zotero.py) use it as evidence
  that the server belongs to the desktop app. This is intentional today.
  Before enabling folders on another host, separate the server's role
  from disk support and preserve the current restrictions by default.

## What to keep

The [save path](../../frontend/src/shared/lib/saveFile.js) already asks
the host whether it handles saves. The [pointer helper](../../frontend/src/shared/lib/pointer.js)
lets a touch laptop change hover behavior as the person changes inputs.
Both give feature code a narrow question it can use. A proven workaround
such as [WebKit microphone capture](../../frontend/src/recording/recorder.js)
can stay with the implementation that needs it.

These were focused checks with a temporary build, Chromium, a disposable
server and test doubles. The tablet used the Android host script. The
shortcut check varied the shell platform in the bundled bar. Native picker
behavior and Swift and Kotlin recovery were read from source. No physical
device or macOS run was involved.
