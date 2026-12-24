# Gamma extension compatibility and release standard

**Current extension API 2.0.0** · [Quickstart](README.md) ·
[API reference](../dev/extensions.md) · [Release index](../../backend/gamma/builtin_extensions/official.json)

This standard applies to official, community and personal extensions.
The goal is for a maintainer to update Gamma independently of an extension,
and for a server operator to know exactly which code can run.

## Keep four versions separate

| Version | Owner | Where to find it | What changes it |
|---|---|---|---|
| Gamma application | Gamma maintainers | Server build | Any application release |
| Extension API | Gamma maintainers | [Host contract](../../backend/gamma/extensions/manifest.py) | A change to the public extension interface |
| Extension package | Extension author | `version` in `gamma.json` | A new package release |
| Extension data format | Extension author | A field or key in private storage, when needed | A change to how the package reads its data |

The manifest's `apiVersion` declares which **extension API** the package
requires. The application version does not participate in the check.
An extension may ship dozens of releases with the same API requirement.

## Declare compatibility

Keep the package id stable across releases, repository moves and API
upgrades. New public packages should use a publisher prefix such as
`alba.reading-tools`. The [directory](#the-directory) requires the GitHub
name of the repository's owner there. A fork that needs its own settings and storage must
use a new id. Saved tabs, layouts, preferred launch views and schedules
refer to contribution ids. Keep those ids stable when changing titles or
moving a view. The first view receives Inbox targets and serves as the
fallback when a previously selected view disappears.

```json
{
  "id": "alba.reading-tools",
  "name": "Reading tools",
  "version": "1.4.2",
  "apiVersion": 2,
  "views": [{ "id": "summary", "location": "tab" }]
}
```

Use the lowest API version that supplies every **required** capability.
Detect an optional capability at the point of use. For example, check
`gamma.workspace.createPage` before offering a button that writes to a
library. A workspace can also withhold that capability because of its
permissions.

| Manifest value | Meaning | Host 2.0.0 | Host 2.4.0 | Host offering only 3.0.0 |
|---|---|---|---|---|
| `2` | Any API 2 host, equivalent to `"^2.0.0"` | Yes | Yes | No |
| `"^2.3.1"` | At least 2.3.1 within major 2 | No | Yes | No |
| `3` | Any API 3 host | No | No | Yes |

The later host versions in the table are examples. Use a positive JSON
integer or a caret followed by three numeric components. Bare strings
such as `"2"`, partial versions, wildcards, comparators, prerelease suffixes
and ranges spanning majors are unsupported. Package releases use
`MAJOR.MINOR.PATCH` with no leading zeroes except zero itself.

**On a mismatch**, Gamma skips the package before importing Python or
serving browser assets. Settings shows the requirement and the server API.
Existing activation, configuration, triggers and private storage stay in
place. Jobs do not run. Restoring a compatible package under the same id
and restarting the server restores the previous activation. **Clear data**
permanently deletes that state.

## Evolve the public API

Gamma maintainers use [Semantic Versioning](https://semver.org/spec/v2.0.0.html)
for the extension interface. The contract includes manifest fields,
exports, browser services, server context, action and event payloads,
error behavior and persistence guarantees in the [reference](../dev/extensions.md).

| Change | Example | Required action |
|---|---|---|
| Patch | Correct a bug to match documented behavior | Keep valid packages working. Add a regression test. |
| Minor | Add an optional event, view property or service | Keep existing defaults. Document the first version providing the addition. |
| Major | Remove a service, change a callback signature or reinterpret a stored value | Deprecate first, provide a migration path and test old and new packages. |

**Generalize while building the extension.** When a feature exposes a
reusable operation, improve the shared API in the same change. Exercise
it with a second use case. Keep the provider's URLs, ranking, result
shape, retention and delivery decisions in its package. Never select a
code path in the host by package id. Follow the
[host contribution rules](../dev/extensions.md#evolving-the-host).

### Before the next breaking change

1. Publish a replacement and a migration example in a compatible release.
   Mark the old interface deprecated and state when support will end.
2. Plan to support both the new and previous major during the transition.
   Test the old manifest, frontend callbacks and server actions through a
   compatibility adapter. A higher version number alone proves nothing.
3. Test existing official releases and an unrelated fixture against each
   advertised API. Include saved state, disable and rollback. Update the
   checker, editor schema, starter, API reference and compatibility table.
4. Announce the last release for the old major and the first for the new
   one. Retain the older release pins.

This is the policy for the next transition. The current host exposes API 2
only. The [API 1 migration](../dev/extensions.md#upgrade-from-api-1)
preserves data but requires updated extension code.

## Choose a compatible release

Run the following commands from `backend/` in a Gamma checkout.

```sh
venv/bin/python -m gamma.extensions resolve gamma/builtin_extensions/official.json daily-arxiv
venv/bin/python -m gamma.extensions resolve gamma/builtin_extensions/official.json daily-arxiv --api 1.0.0
```

The first command targets this checkout's extension API. The second looks
up a release for a different server. The resolver filters by the declared
requirement, then compares package versions numerically. The highest
compatible release wins, regardless of file order. The result includes the
repository URL and full commit id. An unknown id, malformed entry,
duplicate release or lack of a compatible version exits nonzero.

This is an offline lookup. It does not contact GitHub, install code,
change a checkout or add API 1 support to a server. The operator chooses
and installs the revision. For example, to inspect the API 2 release of
Daily arXiv in a new directory, use the repository and commit returned by
the first command.

```sh
stage="$(mktemp -d)"
git clone --no-checkout https://github.com/tim4431/gamma-daily-arxiv.git "$stage/daily-arxiv"
git -C "$stage/daily-arxiv" checkout --detach 63ee216ca45546fdc4009df05b97d19f3ea01e9b
venv/bin/python -m gamma.extensions check "$stage/daily-arxiv"
```

Review the source and run its tests in isolation. A commit id identifies
the revision. It does not establish who reviewed it. Do not install
unreviewed Python on a shared server.

## Migrate package data

Use a package-owned marker such as `dataVersion` **inside a stored value**.
The host does not run migration hooks from a manifest field. The host's
`storageVersion` detects concurrent writes, and `revision` detects
configuration changes. Neither describes the package's data format.

The example below upgrades an old integer counter on the first write.
An unknown future format is left untouched.

```python
def increment(ctx, args):
    old = ctx.storage.get("counter", 0)
    if type(old) is int:
        value = old
    elif isinstance(old, dict) and old.get("dataVersion") == 2:
        value = old["count"]
    else:
        raise ValueError("Install a release that understands this counter.")
    ctx.storage["counter"] = {"dataVersion": 2, "count": value + 1}
    return value + 1


actions = {"increment": increment}
```

Run the conversion and its marker in the same action. Gamma commits
staged storage writes together on success. Browser-only packages can
use `gamma.storage.update({ set, delete }, before)` for a single atomic
write. Capture `before` with `await gamma.getState()` before reading
the data. See [concurrency and retries](../dev/extensions.md#storage).
Test a fresh account, every supported old shape, reopening converted
data, interrupted conversion and an unknown newer shape. Design remote
side effects to tolerate a retry.

## Update and roll back

1. Record the installed repository and commit, server API, configuration
   and data format. Before a format change take a restorable server
   backup. Private extension state lives in `users.db` and is excluded
   from workspace exports.
2. Test the candidate against a disposable copy. Check old settings,
   actions, schedules and the previous version's ability to read the
   resulting data. Keep the previous checkout outside the discovery root.
3. For a managed install, use **Update…** and
   inspect the source comparison before accepting. For an operator
   folder, stop the server, replace the package, restart and reload the
   browser. Leave only one directory per id. Check Settings and run a
   representative action.
4. If the update fails, restore the previous revision
   only if it can read the current data. Otherwise apply a tested reverse
   migration or recover the affected data from backup. A whole-server
   restore can overwrite other accounts' newer work. Gamma does not
   perform an automatic downgrade.

## Release checklist

- [ ] Keep the package and contribution ids stable. Bump the package
  version. Publish a new commit for a correction and leave past release
  pins unchanged.
- [ ] State the minimum extension API and test it on the oldest supported
  host and the current one. Validate `gamma.json` with the
  [editor schema](gamma.schema.json) and `python -m gamma.extensions check`.
- [ ] Test a clean installation, an upgrade, a disable and a recovery.
  Exercise a second account for private data, a read-only workspace for
  write commands and a narrow window for views, where applicable.
- [ ] Document installation, dependencies, network destinations, data
  retention, credentials, upgrade steps and rollback limits. Keep local
  data, secrets and build caches out of the repository.
- [ ] Publish the reviewed files at an immutable revision. A Git tag such
  as `v1.4.2` can point to it. Record the full commit in the release index.

## The directory

`https://gammapdf.com/extensions/index.json` is what servers read and the
[website](https://gammapdf.com/extensions/) shows. It has two parts.

```
{"schema": 1, "official": {id: entry}, "community": {id: entry}}
entry = {"name", "repository", "manifest", "releases": [{"version", "apiVersion", "commit"}],
         "stars"?, "updated"?, "withdrawn"?}
```

`official` comes from [official.json](../../backend/gamma/builtin_extensions/official.json)
and `community` from [sites/community.json](../../sites/community.json).
The part an entry is in says what it is, so no field of a package can claim
to be official. The website's build adds `stars` and `updated`, the last
push, from GitHub when it can.

**The directory only grows.** An entry, a release, its commit and the
`withdrawn` field never change or disappear, and an entry keeps its
repository. Servers rely on it: a copy without something they have seen is
an old or damaged one, and they keep what they had. A community entry may
move to `official` with the same repository and releases.

### Rules for a listing

[tools/extension_directory.py](../../tools/extension_directory.py) checks a
package for a submission, for the daily update and by hand. It reads the
files and never imports or runs them.

| Rule | Detail |
|---|---|
| Source | A public GitHub repository, at a tag `v1.2.3` or `1.2.3` that equals the manifest's `version` |
| Package | The [archive limits](README.md#3-test-it-from-github), a manifest the current extension API accepts, with its entry files, and every `.py` file parses and is at most 1 MiB |
| Top of the repository | `README.md` and a license file (`LICENSE`, `LICENCE`, `COPYING`, `UNLICENSE`, with any extension) |
| Manifest | A description, and at most 16 KiB |
| Id | Starts with the repository owner's GitHub name in lower case and `-` or `.`, and does not end in `.json`. For a name that starts with a digit, put `github.` in front: `github.3d-lab.viewer` |
| Not taken | No other entry has the id or the repository, and the version is newer than the listed ones |

`python tools/extension_directory.py check` runs the rules that need no
network over both files, and keeps the index within 4 MiB. With `--against`
and the published index it also refuses anything the directory would lose.
The website's workflow does that before every deployment
([github_actions.md](../dev/github_actions.md#siteyml)), so a branch
that is behind `main` cannot bring a withdrawn extension back.
After a branch with a new official release was deployed, merge it before
`main` deploys again.

### List, update and withdraw a community extension

A [submission](README.md#4-submit-it) is a GitHub issue. The
[extension-directory workflow](../dev/github_actions.md#extension-directoryyml)
posts the result of the check on it. To approve it, read the source at the
commit in the newest result, then add the label `extension-approved`. That
opens a pull request listing exactly this commit. Compare the commit it
shows with the one you read before merging, and merge only pull requests
that the workflow opened from this repository, never one from a fork. An edit of the issue
removes the label, since the new text may name another version. Merging the
pull request deploys the website. The daily pull request with newer
versions is reviewed the same way, through its compare links.

The same steps by hand, from the repository's root with Python 3.12:

```sh
python tools/extension_directory.py add owner/repo --ref v1.0.0
python tools/extension_directory.py update               # or the ids to look at
python tools/extension_directory.py withdraw owner-tool "Why it left"
python tools/extension_directory.py check
```

`withdraw` works for official and community extensions. The reason is
shown to everybody who has the extension, so write it for them. An empty
reason lists the extension again and keeps the field. While an entry is
withdrawn, `add`, `update` and submissions leave it alone.

### Add an official extension

Gamma maintainers review the package and its tests. For a bundled package,
place the reviewed files under `backend/gamma/builtin_extensions/<id>/`
and verify they match the pinned repository revision. Add the name,
repository and release history to [official.json](../../backend/gamma/builtin_extensions/official.json) and a
row to the [official list](README.md#official-extensions). Keep historical
entries so operators of older servers can select a compatible release.
The index is maintained in Gamma. A package cannot declare itself official.

Each key in the index is the stable package id. Its object contains
`name`, an HTTPS GitHub `repository` and a `releases` array. Each release has the
manifest's `version` and `apiVersion`, plus the complete 40-character Git
`commit`. Use one entry per version. Before merging a new release, confirm
the commit is published, check its manifest against the index and compare
any bundled files with that commit. A Git branch can move after review.

For a package listed without bundling it, include the reviewed
`gamma.json` object as `manifest` beside `releases`. For a bundled
package omit it. Gamma and the website read the bundled manifest directly.
The [directory build](../../sites/README.md#extension-directory) generates
one listing page per id and attaches these manifests to the public index.
Run `node build.mjs --strict` from `sites/` with its dependencies installed.
Include these checks in the release review.

- The published commit matches the version, entry files and API requirement.
- Both the website and Gamma show the intended name, description and
  contributions. An older supported host selects its own compatible commit.
- No existing version changes repository or commit. Release corrections use
  a new version. Admins refresh metadata and review each code update separately.

The backend test suite runs Python `unittest` discovery in each bundled
folder with top-level `test_*.py` files. Keep those tests offline and
independent of the host. The package should also explain how to run them
in its own repository.

From `backend/`, run `venv/bin/python -m pytest tests/test_extension_manifest.py
tests/test_extension_market.py tests/test_extension_directory.py tests/test_extensions.py -q`,
and from the repository's root `python tools/extension_directory.py check`. Run the package's own tests and the
[extension browser scenarios](../../frontend/tests/e2e/scenarios/extensions.mjs)
before merging.
