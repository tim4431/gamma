# Editing a GitHub project in Gamma

Surveyed 2026-12-17, account connection 2026-12-23. See [GitHub folders](../dev/github_folders.md) for the implementation and [the user guide](../user_guide/user_guide.md#github-repositories) for the controls.

## Who should own a save?

[Overleaf's GitHub synchronization](https://docs.overleaf.com/integrations-and-add-ons/git-integration-and-github-synchronization/github-synchronization) separates collaborative edits from publications. The GitHub integration checks the branch, and a person pulls or pushes. In the event of a conflict, Overleaf can put its version on another branch for the author to merge.

For Gamma, a document already has a saved version, review decisions, anchors and a history. Keeping that version in a [work folder](../dev/work_folders.md) lets collaborators keep editing while GitHub is unavailable. A project can include a paper, bibliography and figures, so an author needs to send several files together. Another legitimate use is to publish one chapter while holding back a work in progress. A commit per save would defeat both.

A branch change is worth showing before someone tries to publish. A periodic lookup in a visible editor is inexpensive compared with polling a file tree, although anonymous GitHub requests [share a per-IP allowance](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api). Explicit review of incoming changes keeps outside edits from moving a person's cursor without warning.

## Where to put the repository boundary

| Approach | Benefit | Cost for Gamma |
|---|---|---|
| Checkout on a computer | Native Git, arbitrary build tools, existing SSH keys | The computer must be available for sync. Gamma already supports this through [desktop folders](../dev/synced_folders.md). |
| Checkout on the Gamma server | Native merge and rename handling | Requires persistent working directories, isolated credentials, cleanup, and a policy for Git configuration and special files. |
| GitHub objects and an atomic branch commit | Uses stored documents, has an explicit head check and supports selected files in one commit | GitHub.com only. Restrict the editable set to ordinary files and handle merges, limits and exclusions explicitly. |

The third approach fits a self-hosted library. [Get a reference](https://docs.github.com/en/rest/git/refs#get-a-reference) resolves a single branch, including a name containing slashes. [Git trees](https://docs.github.com/en/rest/git/trees#get-a-tree) expose path, object type, mode, size and object ID. A recursive tree can be truncated. A partial listing must never be the input to deletion detection.

For small changes, [Get a blob](https://docs.github.com/en/rest/git/blobs#get-a-blob) can return raw bytes for a specific object. For a larger import, [the zip archive endpoint](https://docs.github.com/en/rest/repos/contents#download-a-repository-archive-zip) takes a commit ID and redirects to a download URL. Discard authorization before following the one allowed redirect. Compare each member with the tree's Git object ID before trusting it. This also catches export substitutions and omitted files. A manual, token-free read against the [scientific thesis template](https://github.com/latextemplates/scientific-thesis-template/tree/8def30052920417ddeccf88eb9209eb0f1e76a6e) verified 95 regular files, 2,018,525 bytes in total. Six paths were excluded. Gamma opened the selected source as editable text. The source download retained all 95 paths and file sizes. The editor found eight citation keys and 67 labels.

In a separate 1,000-file test repository, a pull replaced 999 files and retained all page IDs. A subsequent check rejected a 1,001st file and left the saved project untouched.

The REST Contents API acts on individual paths. GitHub's GraphQL [CreateCommitOnBranchInput](https://docs.github.com/en/graphql/reference/commits#createcommitonbranchinput) accepts one expected head and a set of [additions and deletions](https://docs.github.com/en/graphql/reference/git#filechanges). This closes the race between the last check and the actual write. If a response disappears after a successful write, a new comparison can recognize equal content and adopt the new head. No forced updates or blind retries.

## Changes on both sides

Store the Git blob ID and the Gamma digest representing the last common bytes. Compare each side with that base independently. An absent page alone is insufficient evidence that someone deleted the file. Require an explicit deletion record. Distinguish a rename that uniquely preserves content from a guess about two edited files.

Gamma's [existing three-way merger](remote-source-editing.md) already understands text encoding, line endings, repeated lines and independent edits. Its two outputs preserve independent work in both alternatives. Equal outputs are safe to apply. For a disagreement, show the difference between the choices, including word changes within long paragraphs, and ask which to keep. Deletion versus modification also needs a choice. A conflict should never inject Git markers into a paper or create a branch in someone else's repository without asking.

A download of the saved sources lets the author keep a copy of the working project before pulling.

## Editing references

[Overleaf's citation search](https://docs.overleaf.com/citing-and-references/adding-citations-and-references) draws on project bibliographies. Gamma's document outline already reads BibTeX entry keys and short titles. [CodeMirror completion sources](https://codemirror.net/examples/autocompletion/) can request these asynchronously and filter the answers as the user types. Limit completion to recognized arguments, such as the current key in `\cite{one, tw`. Fetch the index only for references and use the local file list for paths. This works offline from GitHub and leaves prose and general code editing alone.

## Connecting an account

Added 2026-12-23. The first version asked for a token for each repository. A person with several projects made several tokens, and had to know each repository's address.

| Way to connect | Benefit | Cost for Gamma |
|---|---|---|
| A token per repository | Smallest reach, no registration | Made and pasted again for every project, and nothing to choose from |
| One token for the account | Nothing to register, works on any server | The person makes it at GitHub and renews it when it expires |
| An OAuth app | Familiar sign-in | Its [`repo` scope](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps) covers every repository the person can reach, and the web flow needs a secret and a registered address |
| A GitHub App with the web flow | The person picks repositories, short-lived tokens | Needs a client secret, and each self-hosted server's own callback address |
| A GitHub App with the [device flow](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app#using-the-device-flow-to-generate-a-user-access-token) | The same, with no secret and no callback, so one public app serves every server | The person types a code, and [installs the app](https://docs.github.com/en/apps/using-github-apps/installing-a-github-app-from-a-third-party) as a second step |

The last one is what Gamma signs in with, and the token for the account is the other choice. Findings that shaped it:

- Signing in and installing are separate. A person who only entered the code has a working token that lists no repositories, so the dialog has to say that a step is left.
- [User access tokens](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/refreshing-user-access-tokens) last eight hours and their refresh tokens six months. A refresh ends both old ones, so the new pair must be saved together.
- Ending a grant through the API takes the client secret. A client without one can only forget its tokens and link to the person's GitHub settings.
- An outside collaborator cannot use a fine-grained token for the repository they were invited to. Only a [classic token](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens) works there, which is why a folder can keep a token of its own.
- A repository answers under its ID (`/repositories/{id}`) after a rename or transfer, and under its old name with a redirect until somebody takes that name.

## Credentials and untrusted input

[GitHub Apps](https://docs.github.com/en/apps/creating-github-apps/about-creating-github-apps/about-creating-github-apps) can grant selective repository access with short-lived credentials. They require registration, installation and a server credential lifecycle ([above](#connecting-an-account)). For self-hosted servers, a [fine-grained personal token](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens) scoped to the repository also works with [GitHub's GraphQL API](https://github.blog/changelog/2023-04-27-graphql-improvements-for-fine-grained-pats-and-github-apps/). Bind each token to one owner, store it encrypted, and show the workspace disclosure before copying a private project. A Gamma editor's right to collaborate must never imply the right to publish with another person's credentials.
