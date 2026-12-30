# Review an extension for the directory

Maintainers review first listings, every community update and requests
for official status. Once an extension is official, the workflow lists
new versions from its registered repository automatically after the
[package checks](standard.md#rules-for-a-listing). A listing gives the
package no extra permissions. Each server's admin still decides whether
to install it.

## Start with the commit

Wait for the newest check on the [submission](publishing.md#4-submit-it)
to pass. Match the repository and tag to the request. Check the package
id and version in `gamma.json` at the linked commit. A tag can move.

For a first release, read the whole package. For an update, start with
the comparison against the newest listed release. Check that the two
commits are still the ones you mean to compare. Read the changed files
in context, including the JavaScript bundle that Gamma will serve and
any Python modules the entry point imports.

The check reads files without running the package. Its summary of
permissions and actions comes from the author's manifest. Even with no
change to that summary, a new version can start sending notes to another
service. Compare the code with the README and the reasons shown to users.

## Decide what to examine

For a layout or a README correction, first verify that the change really
stops there. For executable code, follow the data from the first call
to each place it is stored or sent. Use every row that applies.

| What ships | What to check |
|---|---|
| Layouts only | Confirm that the manifest loads no code and that the presets open the intended windows, including those from other packages. |
| Views, commands or an activation hook | JavaScript runs with the signed-in account's rights, even an admin's. Check what runs on enable, which clicks write to the workspace and where browser requests send data. |
| Server actions | Python runs at install and startup with access to the server's files, credentials and account data. Read import-time code first. Trace stored values, external requests and writes across accounts, schedules and retries. |
| AI or assistant actions | Check what text and images leave the server. Verify the reason for each permission and what happens after a refusal. An action marked `"changes": false` must also leave remote services unchanged. |

For example, an action that fetches messages and marks them as read
changes the mailbox. Ask the author to correct the declaration or the
behavior before approving. [Permissions](../dev/extensions.md#permissions)
govern specific Gamma calls. They cannot confine Python or JavaScript.

If you need to run code or tests, use an isolated machine with sample
data and no real credentials. A [local preview](development.md) runs
trusted code with your own access. For an upgrade, try existing settings
and stored data as well as a fresh install.

## Record the decision

Leave a short note on the issue with the commit you read, what you tried
and any questions. Wait for answers before approving. After a correction,
wait for the new check and review that commit.
To decline, explain why and close the issue without approving it.

When ready, follow the [listing steps](standard.md#list-update-and-withdraw-an-extension).
With write access, post a new comment containing only `/approve` or add
the `extension-approved` label. Either action starts publication immediately.
To [grant official status](standard.md#add-an-official-extension), review
the package and its tests and use the manual workflow. A community listing
carries no assurance of a full code audit.
