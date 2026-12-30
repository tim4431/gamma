# Publish an extension

Your GitHub repository is the package, and a version is a tag in it. There
is nothing to upload. A server admin can already install a trusted package
with **Add from GitHub…** when installation is allowed. A
[directory listing](https://gammapdf.com/extensions/) helps other people
discover it. A maintainer approves the first listing and each community
update. Updates to official extensions are listed automatically after
checks. Each server admin still decides which releases to install.

[Build an extension](README.md) · [Starter](../../examples/gamma-extension/)
· [Compatibility and release standard](standard.md)
· [How maintainers review it](review.md)

| Step | What you do | What you get |
|---|---|---|
| [1. Prepare](#1-prepare-the-repository) | Put `gamma.json`, a README and a license at the top of a public repository | |
| [2. Check](#2-check-it) | Push, with the check from the starter | A green run, or a list of everything that is missing |
| [3. Tag](#3-tag-and-try-it) | `git tag v0.1.0`, `git push origin v0.1.0` | A run that ends with a link to the filled-in form |
| [4. Submit](#4-submit-it) | Open the link, tick three boxes and submit | The result as a comment, within a few minutes |
| [5. Approval](#5-approval) | Answer questions on the issue | A maintainer reviews the exact commit and can approve it for listing |
| [Later versions](#release-a-new-version) | Raise `version` and push its tag | After checks, official updates are listed automatically and community updates go to review |

## 1. Prepare the repository

Starting fresh with the [SDK](../../tools/extension-sdk/README.md#prepare-a-marketplace-submission)?
From a Gamma checkout, replace `acme` with the owner of your planned
GitHub repository. Use a new folder outside the checkout.

```sh
node tools/extension-sdk/create.mjs ../reading-tools --repository acme/reading-tools
```

The generator writes `acme.reading-tools` as the id, adds the check
workflow and describes the example in a README. Update the description
and README to match your code. Choose your license and put its text in
`LICENSE`. The first version is `0.1.0`, so use `v0.1.0` in the steps
below. For TypeScript or React, stop the watcher, run `npm run build`
and commit the generated `ui.js`.

The templates use API 2.7. Check the [version table](standard.md#what-each-version-added)
before publishing. The shared GitHub check runs from Gamma's `main`
branch. A feature in a development checkout may still be unavailable
there. The [reading counter starter](../../examples/gamma-extension/)
supports API 2.1 and later.

Use this checklist for any project. The automated checks inspect files
without running the extension. A maintainer checks the disclosures and
the code during review.

| What | Rule |
|---|---|
| Repository | Public, on GitHub, with `gamma.json` at the top. One package per repository |
| `gamma.json` | [Valid](../dev/extensions.md#author-a-package) for the current extension API, with a `description`, and at most 16 KiB |
| `id` | Your GitHub name in lower case, then a dot, then a name: `your-name.reading-tools`. It does not end in `.json`. An id cannot start with a digit, so a GitHub name that does gets `github.` in front: `github.3d-lab.viewer` |
| Entry files | `ui.js` for views, commands and `activate`, and `server.py` for actions. Gamma runs no build and installs no dependency, so commit the output of a bundler. Every `.py` file parses and is at most 1 MiB |
| `README.md` | A nonempty root file up to 256 KiB. The marketplace shows it. Say what the extension stores, which services it contacts, what it sends to the person's AI and what the server needs installed |
| License | A nonempty `LICENSE`, `LICENCE`, `COPYING` or `UNLICENSE` file at the top, with any extension |
| Tag | `v1.2.3` or `1.2.3`, equal to `version` in `gamma.json`, among the repository's 100 newest tags. Use the exact spelling you pushed. Avoid leading zeros such as `v01.2.3` |
| Size | At most 8 MiB as GitHub's archive, 32 MiB unpacked and 512 entries, folders included. No links, compiled Python or names that Windows refuses or that differ only in case |
| `.gitattributes` | GitHub's archive has every file as the commit has it, apart from line endings. No `export-subst`, `ident` or `working-tree-encoding`. `export-ignore` is fine |
| Layouts | A window `ext:<id>:<view>` is a dock view of this package or of another listed one |
| Not taken | No other listing has the id or the repository, and the version is newer than the listed ones |

**Choose the id before the first version.** It stays the same for good,
since everybody's settings and stored data belong to it. The dot after your
name is what keeps others from taking it, since no GitHub name has one.

**Keep the repository's address once it is listed.** Do not rename or
transfer it, or rename your account. A listing keeps its repository, and
servers do not install from one that moved.

## 2. Check it

**On every push.** Add this file as `.github/workflows/check.yml`. The
starter has it already.

```yaml
name: check

on: [push, pull_request]

permissions:
  contents: read

jobs:
  extension:
    uses: tim4431/Gamma/.github/workflows/check-extension.yml@main
```

It needs no secret and no setup. The run's summary lists every problem at
once. Only a mistake in `gamma.json` itself comes first, since the other
rules read that file. The check always uses the current rules and the
current directory, so it also says when an id is taken.

**On your computer.** In a checkout of
[Gamma](https://github.com/tim4431/Gamma), with Python 3.12 and Git:

```sh
python tools/extension_directory.py try ../reading-tools --repository acme/reading-tools --ref v0.1.0 --offline
python tools/extension_directory.py try ../reading-tools --repository acme/reading-tools --ref v0.1.0
```

The first command works offline. The second also checks the published
directory for name conflicts, versions and layout references. Both
check the Git archive, including Python entry points. With Node installed,
they also check JavaScript syntax and exports. Read any warnings about
skipped checks. Neither command contacts your repository or verifies a
remote tag. The submission check does that.

The snapshot includes current edits, committed or not. A file that
`.gitignore` names counts as missing unless you committed it anyway, since it
does not reach GitHub. The owner comes from the folder's `origin`. Before it has one, add
`--repository your-name/my-extension`. Omit `--ref` while developing to
see the suggested tag. Specify it for a release so that an already
listed version fails the check.

The check does not try your extension. Test it in a
[disposable server](README.md#open-it-in-a-disposable-gamma-server) and go
through the [release checklist](standard.md#release-checklist).

## 3. Tag and try it

Tag the commit that you tested with the version in `gamma.json`.

```sh
git tag v0.1.0
git push origin v0.1.0
```

Then install it once the way others will. On a
[disposable server without your folder](README.md#open-it-in-a-disposable-gamma-server),
open **Settings → Extensions → Add from GitHub…**, paste `owner/repo`, enter
the tag, review the commit and install. It starts disabled. Enable it, try
each contribution, then try an update from the previous version and
uninstalling.

## 4. Submit it

Open the link at the end of the tag's run. You can also choose **Publish an
extension…** in the marketplace, or use
[gammapdf.com/extensions/publish/](https://gammapdf.com/extensions/publish/).
All three open the same GitHub issue form with the repository and the tag
filled in. You need a GitHub account, and the issue is public.

Include the Gamma version, platform and steps you tested. Leave out
credentials, private notes and server logs containing personal data.
The check reads the repository at that tag and posts the exact commit,
entry points, permissions and assistant actions. For an update it also
links to the source diff and highlights changes in the manifest.
[If it refuses the version](#if-the-check-refuses-it), the comment lists
every problem.

## 5. Approval

For a first listing or a community update, a maintainer [reviews the
source](review.md) at the commit in the newest passing report. There is
no fixed review time. Answer questions in a
comment. Editing the submission triggers a fresh check. If the report
is stale, close and reopen the issue and wait for the new result.
After approval, the workflow checks that the published listing matches
the reviewed release and closes the issue with a link to it.
A Gamma server fetches the directory when somebody opens the marketplace and its copy
is over six hours old. An admin's **Check for updates** fetches it at once.
Gamma 0.5.3 and older don't get new listings. An admin of 0.5.3 can use
**Add from GitHub…** instead.

The listing is of that commit. Moving the tag or pushing to a branch
changes nothing for anybody.

## Release a new version

1. Raise `version` in `gamma.json`. Keep the id, and the ids of your views
   and commands.
2. If stored data changes shape, [migrate it](standard.md#migrate-package-data).
3. Push the commit, then its tag.

The daily scan checks the newest version tag of each active listing.
[Submit the tag](#4-submit-it) to start the check sooner and see the
result on GitHub.

- **Community** updates need a maintainer's approval. The scan opens a
  review issue for a new version that passes the checks.
- **Official** updates are listed automatically once the latest version
  passes the checks. The repository and package id must match the existing
  official listing. The workflow verifies the published commit.

If the scan rejects a tag, it logs the failure. Check the result in your
own repository or submit the tag for a detailed report.

Leave the tag of a listed version where it is. A correction is a new version.
Servers offer the newest listed version that fits their extension API. An
installation from a GitHub address that is in no directory follows what it
was installed from: a branch, or the newest version tag.

## If the check refuses it

Correct everything in the list, then have the new state checked. **If nobody
uses the version yet**, you can keep its number and move the tag. Close and
reopen the issue to check it again.

```sh
git tag -f v1.0.0
git push -f origin v1.0.0
```

Otherwise raise the version, push a new tag and edit the tag in the issue,
which checks it again too. An edit takes back an approval, since it may name
another version.

| The check says | What to do |
|---|---|
| **has no tag … among its 100 newest** | Push the tag: `git push origin v1.0.0`. `git push` alone sends no tags. The rest of the list is about the default branch |
| **The tag is … and gamma.json says …** | Commit the new `version` first, then tag that commit |
| **The id must start with the repository owner and a dot** | Use the name in your repository's address, in lower case. For an organization that is its name, not yours. Replace the id in `layouts` too |
| **The id … belongs to …** | Another repository has this id. After a rename or transfer, give the repository its old address back. If you cannot, publish under a new id and have the old one [withdrawn](#withdraw-it) |
| **The layout … places …** | The window is `ext:<id>:<view>`, with your id and a view whose `location` is `dock`. A layout may also place a window of another listed extension |
| **The package is not valid: unknown field(s)** | A misspelled field, or one of a newer extension API. The [reference](../dev/extensions.md#author-a-package) lists them, and the [schema](gamma.schema.json) marks them in your editor |
| **… needs "apiVersion": "^2.1.0"** | `permissions` and `chat` are newer than the version you ask for. Set `apiVersion` as it says. Older servers go on offering your [previous version](standard.md#what-each-version-added) |
| **The manifest requires ui.js** (or `server.py`) | The file is not at the top, or `.gitignore` names it. A built file must be committed |
| **… requires extension API …** | The published Gamma is older than `apiVersion` asks for. Lower it, or wait for that release |
| **GitHub's archive has another … than the commit** | Remove the rule for that file from `.gitattributes`. The check on a push and `try` cannot see this. **Add from GitHub…** and the check of a submission do |
| **larger than 8 MiB**, or **exceeds 512 entries or 32 MiB unpacked** | Leave `node_modules`, caches and large media out of the repository. Of a build, commit only the entry files |
| **… is compiled Python** | `git rm -r --cached __pycache__`, add `__pycache__/` to `.gitignore` and commit |
| **GitHub shows no public repository …** | Check the address, and make the repository public |

## Withdraw it

[Open an issue](https://github.com/tim4431/Gamma/issues) with the reason.
A withdrawn extension leaves the lists, and servers no longer install or
update it. A server that has it keeps its copy and shows the reason,
since Gamma never removes code by itself. The entry stays in the index, so
its id and its versions cannot be used for something else.

## Link to it

In your README, link to `https://gammapdf.com/extensions/<id>/`. A visitor
can enter the address of their server there and continue in Gamma.

For a known server, `https://gamma.example.org/?extension=<id>` opens a
listed extension, and
`https://gamma.example.org/?extension=owner%2Frepo&ref=v1.0.0` fills in the
GitHub dialog for any repository. Encode the repository and the ref as
separate URL parameters. Both links need a signed-in account, and neither
installs or enables anything by itself.
