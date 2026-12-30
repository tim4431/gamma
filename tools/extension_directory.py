"""The extension directory: checks packages and writes the register.

The register is the database of gammapdf.com (sites/migrations/). This tool
reads it as everybody does, from the published index, and prints what to
change as SQL. It has no access of its own: the workflow, or a maintainer,
hands the statements to ``wrangler d1 execute`` (sites/README.md).

A package is read as data. Nothing here imports or runs its code, so the
workflow can check a repository anybody submits
(.github/workflows/extension-directory.yml). ``try`` gives an author the same
answer before that, by hand or on every push
(.github/workflows/check-extension.yml). The rules for authors:
docs/extensions/publishing.md. Needs Python 3.12 and Git for ``try``. The
entry checks use Node.js and Gamma's frontend parser when available.

    python tools/extension_directory.py try <folder> [--repository owner/repo] [--ref v1.0.0] [--offline]
    python tools/extension_directory.py check
    python tools/extension_directory.py add owner/repo --ref v1.0.0 --commit <reviewed-sha> [--official]
    python tools/extension_directory.py withdraw <id> "<reason>"
    python tools/extension_directory.py import
    python tools/extension_directory.py update issues.json --out <dir>
    python tools/extension_directory.py publish-official <id> --ref v1.0.0 --commit <checked-sha>
    python tools/extension_directory.py submission event.json --out <dir>
    python tools/extension_directory.py approve event.json comments.json issue.json

``add``, ``approve``, ``publish-official``, ``withdraw`` and ``import`` print SQL. ``--index`` before
the command names another published index, as an address or a file.
GITHUB_TOKEN, when set, raises GitHub's rate limit. It needs no permission.
"""

import argparse
import ast
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import urllib.parse
import urllib.request
import warnings
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "backend"))
if not os.environ.get("GAMMA_DATA_DIR"):
    # Importing gamma must never reach the developer's own library.
    _data = tempfile.TemporaryDirectory(prefix="gamma-directory-")
    os.environ["GAMMA_DATA_DIR"] = _data.name

from gamma.extensions import archive, manifest  # noqa: E402
from gamma.extensions.manifest import version  # noqa: E402
from gamma.github_sync import remote  # noqa: E402

# The system's proxy, as urllib finds it. A server's own setting takes
# packages to read, and there is no server here.
remote.make_opener = urllib.request.build_opener

INDEX = "https://gammapdf.com/extensions/index.json"
CHANNELS = ("official", "community")
GITHUB = "https://github.com/"
FORM = GITHUB + "tim4431/Gamma/issues/new?template=extension_submission.yml"
FIXES = GITHUB + "tim4431/Gamma/blob/main/docs/extensions/publishing.md#if-the-check-refuses-it"
MAX_MANIFEST = 16 << 10
MAX_README = 256 << 10  # the limit of gamma.extensions.readme, without importing the server
MAX_PYTHON = 1 << 20  # a file; parsing one takes up to a thousand times its size
MAX_INDEX = 4 << 20
FIELDS = {"name", "repository", "manifest", "releases"}
EXTRA = {"withdrawn", "stars", "updated"}
PIN = {"version", "apiVersion", "commit"}
PLAIN = re.compile(r"[a-zA-Z0-9_./: -]*")
LICENSE = re.compile(r"((un)?licen[cs]e|copying)([.-].*)?", re.I)
BOT = "github-actions[bot]"
# The first line of every result the workflow posts. Text from a package
# comes after it, so a package cannot write one.
MARKER = re.compile(r"<!-- gamma-extension-submission (\{.*?\}) -->")


class Refused(ValueError):
    def __init__(self, problems):
        self.problems = problems
        super().__init__(" ".join(problems))


@dataclass(frozen=True)
class Candidate:
    repository: str
    ref: str
    commit: str
    manifest: dict  # gamma.json as published
    info: dict  # the same, normalized

    @property
    def id(self):
        return self.info["id"]

    @property
    def server(self):
        return bool(self.info["actions"])

    @property
    def tree(self):
        return f"{GITHUB}{self.repository}/tree/{self.commit}"


def one_line(text):
    """For a log: a runner reads a line that starts with :: as a command, and
    one that has ##[ anywhere."""
    return " ".join(str(text).split()).replace("##[", "## [")


def dump(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()


def load(source=""):
    """The published directory, as every server reads it."""
    source = source or INDEX
    try:
        if re.match(r"https?://", source):
            request = urllib.request.Request(source, headers={"User-Agent": "Gamma-extension-directory"})
            with urllib.request.urlopen(request, timeout=30) as response:
                index = json.loads(response.read())
        else:
            index = json.loads(Path(source).read_bytes())
        return {channel: dict(index[channel]) for channel in CHANNELS}
    except (OSError, ValueError, KeyError, TypeError) as exc:
        raise ValueError(f"Cannot read the extension directory at {source}: {exc}") from exc


def channel_of(index, key):
    """The list that has this id, or an empty string."""
    return next((channel for channel, entries in index.items() if key in entries), "")


def newest(entry):
    return max(entry["releases"], key=lambda release: version(release["version"]))


def same_repository(entry, repository):
    return entry["repository"].lower() == (GITHUB + repository).lower()


def own_id(key, repository, official=False):
    """Its owner's name and a dot come first, so nobody takes another's id:
    a hyphen can be part of a name, a dot cannot. Maintainers choose the id of
    an official extension."""
    owner = repository.split("/")[0].lower()
    if owner[0].isdigit():
        owner = "github." + owner  # an id starts with a letter
    if not official and not key.startswith(owner + "."):
        return f"The id must start with the repository owner and a dot: {owner}.… instead of {key}."
    # /extensions/index.json is the published index, /extensions/publish/ a page.
    if key.endswith(".json"):
        return "The id must not end in .json."
    if key == "publish":
        return "The id publish is an address of the website."
    return ""


# ---- One package ----

def version_tag(ref):
    try:
        return version(ref.removeprefix("v"))
    except ValueError:
        raise ValueError(f"{ref} is not a version tag. Use a tag such as v1.0.0.") from None


def newest_tag(tags):
    """The newest version tag as (version, tag, commit), or None."""
    found = []
    for tag, commit in tags:
        try:
            found.append((version_tag(tag), tag, commit))
        except ValueError:
            continue
    return max(found, default=None)


def github(name):
    git = remote.GitHub(name, "", follow=False)
    # Past the constructor's check for a token somebody typed: an Actions
    # token is longer than that allows.
    git._token = os.environ.get("GITHUB_TOKEN", "")
    return git


def missing_tag(repository, ref, tags):
    try:
        version_tag(ref)
        problem = f"{repository} has no tag {ref} among its 100 newest."
    except ValueError as exc:
        problem = str(exc)
    last = newest_tag(tags)
    return problem + (f" Its newest version tag is {last[1]}." if last else "") + " The default branch was checked instead."


def download(name, ref, commit=""):
    """The repository's name, a commit, its archive, and what is wrong with
    the tag. Without that tag it is the default branch, so the author reads
    about everything else in the same answer."""
    git, problem = github(name), ""
    try:
        about = git._json()
        if about.get("private") is not False:
            raise ValueError(f"{git.repo} is private. The directory lists public repositories.")
        if not commit:
            tags = git.tags()
            commit = dict(tags).get(ref, "")
            problem = "" if commit else missing_tag(git.repo, ref, tags)
        return remote.repository(about["full_name"]), *git.archive(commit, limit=archive.MAX_ARCHIVE), problem
    except remote.Problem as exc:
        reason = {403: f"GitHub shows no public repository {git.repo} with this version.",
                  413: archive.TOO_LARGE}.get(exc.status, str(exc))
        raise Refused([problem, reason] if problem else [reason]) from exc


def snapshot(folder):
    """The archive GitHub would make of a folder if it were committed as it
    is now, so without the files .gitignore names. Git builds it in a
    repository of its own and only reads the folder's."""
    if not (folder / "gamma.json").is_file():
        raise ValueError(f"{folder} has no gamma.json at its top.")
    env = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
    env["GIT_LFS_SKIP_SMUDGE"] = "1"  # GitHub's archive has the pointers too
    with tempfile.TemporaryDirectory() as tmp:
        def run(*args, **options):
            return subprocess.run(["git", *args], cwd=folder, env=env, check=True, capture_output=True, **options).stdout

        def git(*args, **options):
            return run("--git-dir", tmp, "--work-tree", ".", *args, **options)
        try:
            git("init", "--quiet")
            # The folder's own repository knows which ignored files are
            # committed all the same, and what only it leaves out.
            own = run if (folder / ".git").exists() else git
            names = own("ls-files", "-z", "--cached", "--others", "--exclude-standard").split(b"\0")
            kept = [name for name in names if name and os.path.lexists(folder / os.fsdecode(name))]
            git("--literal-pathspecs", "add", "--force", "--pathspec-from-file=-", "--pathspec-file-nul", input=b"\0".join(kept))
            raw = git("archive", "--format=zip", "--prefix=package/", git("write-tree").decode().strip())
        except subprocess.CalledProcessError as exc:
            raise ValueError(f"Git cannot read {folder}: {exc.stderr.decode(errors='replace')}") from exc
    if len(raw) > archive.MAX_ARCHIVE:
        raise ValueError(archive.TOO_LARGE)
    return raw


def origin(folder):
    """The GitHub repository a checkout came from, or an empty string."""
    if not (folder / ".git").exists():
        return ""  # a repository around it is not the package's
    url = subprocess.run(["git", "remote", "get-url", "origin"], cwd=folder, capture_output=True, text=True).stdout
    try:
        return remote.repository(url)
    except remote.Problem:
        return ""


def file_problems(folder):
    top = {path.name for path in folder.iterdir() if path.is_file()}
    readme = next((folder / name for name in ("README.md", "readme.md") if name in top), None)
    if not readme:
        yield "Add a README.md at the top of the repository."
    elif readme.stat().st_size > MAX_README:
        yield "Keep README.md within 256 KiB so Gamma can display it."
    elif not readme.read_bytes().strip():
        yield "Describe the extension in README.md. The file is empty."
    if not any(LICENSE.fullmatch(name) and (folder / name).read_bytes().strip() for name in top):
        yield "Add a LICENSE file at the top of the repository."
    for path in sorted(path for path in folder.rglob("*.py") if path.is_file()):
        name = path.relative_to(folder).as_posix()
        if path.stat().st_size > MAX_PYTHON:
            yield f"{name} is larger than 1 MiB."
            continue
        try:
            with warnings.catch_warnings():
                warnings.simplefilter("ignore")
                ast.parse(path.read_bytes())
        except (SyntaxError, ValueError, RecursionError, MemoryError) as exc:
            line = f" line {exc.lineno}" if getattr(exc, "lineno", None) else ""
            yield f"{name}{line} is not valid Python."


def name_problems(index, item, official=False):
    """The id is not the owner's to take, or another entry has it or this
    repository."""
    if problem := own_id(item.id, item.repository, official or item.id in index["official"]):
        yield problem
    for entries in index.values():
        for key, entry in entries.items():
            same = same_repository(entry, item.repository)
            if key != item.id and same:
                yield f"This repository is already listed as {key}."
            elif key == item.id and not same:
                yield f"The id {key} belongs to {entry['repository']}."


def release_problems(index, item):
    """The package's own entry does not take this version."""
    for entries in index.values():
        entry = entries.get(item.id)
        if not entry or not same_repository(entry, item.repository):
            continue
        if entry.get("withdrawn"):
            yield f"{item.id} is withdrawn from the directory: {entry['withdrawn']}"
        elif version(item.info["version"]) <= version(newest(entry)["version"]):
            yield f"{item.id} {newest(entry)['version']} is already listed. Publish a newer version."


def is_listed(index, item):
    """Exactly this version is there already, so an approval whose run
    stopped after the change can be run again."""
    entry = index.get(channel_of(index, item.id), {}).get(item.id)
    return bool(entry) and same_repository(entry, item.repository) and not entry.get("withdrawn") and any(
        (release["version"], release["commit"]) == (item.info["version"], item.commit) for release in entry["releases"])


def window_problems(index, item):
    """A layout names windows by package, and a copied package by the old id."""
    docks = {f"ext:{item.id}:{view['id']}" for view in item.info["views"] if view["location"] == "dock"}
    others = {key for entries in index.values() for key in entries if key != item.id}
    for layout in item.info["layouts"]:
        for window in (window for slot in layout["slots"].values() for window in slot):
            if window.startswith("ext:") and window not in docks and window.split(":")[1] not in others:
                yield f"The layout {layout['id']} places {window}, which is no dock window of this package."


def inspect(raw, repository="", ref="", commit="", *, check_entries=False):
    """Unpack a package and apply every rule about its own files. Returns it,
    or None when its manifest is not valid, and the problems."""
    problems = []
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        try:
            archive.inspect_archive(raw, folder)
        except ValueError as exc:
            problems.append(f"The package is not valid: {str(exc).removesuffix('.')}.")
        if any(folder.iterdir()):  # an archive that was refused is not unpacked
            problems += file_problems(folder)
        try:  # a missing entry file leaves a manifest to look at
            published = json.loads((folder / "gamma.json").read_bytes())
            item = Candidate(repository, ref, commit, published, manifest.manifest_info(published))
        except (OSError, ValueError, RecursionError):
            problems[0] += " The other rules are checked once that is corrected."
            return None, problems
        if check_entries and not problems:
            from gamma.extensions.checks import check_package
            try:
                check_package(folder)
            except ValueError as exc:
                problems.append(str(exc))
    if ref and ref.removeprefix("v") != item.info["version"]:
        problems.append(f"The tag is {ref} and gamma.json says {item.info['version']}.")
    if not item.info["description"].strip():
        problems.append("Add a description to gamma.json.")
    if len(dump(published)) > MAX_MANIFEST:
        problems.append("Keep gamma.json within 16 KiB.")
    return item, problems


def examine(index, name, ref, commit="", *, official=False, again=False, check_entries=False):
    """Read one version of a package from GitHub and apply every rule. The
    commit is the tag's, unless an earlier check settled it. With again,
    listing what is listed already is no problem."""
    repository, commit, raw, problem = download(name, ref, commit)
    item, problems = inspect(raw, repository, "" if problem else ref, commit, check_entries=check_entries)
    if problem:
        problems.insert(0, problem)
    if item:
        problems += [*window_problems(index, item), *name_problems(index, item, official)]
        if not (again and is_listed(index, item)):
            problems += release_problems(index, item)
    if problems:
        raise Refused(problems)
    return item


def form_url(repository, ref):
    """The issue form, filled in. The parameters are its field ids."""
    return FORM + "&" + urllib.parse.urlencode(
        {"title": "[Extension] " + repository, "repository": GITHUB + repository, "ref": ref})


def attempt(index, folder, name="", ref=""):
    """What a submission would be told, for a folder on this computer.
    Without a tag it is no problem that the version is listed already: work
    on the next one starts there."""
    name = remote.repository(name) if name else origin(folder)
    item, problems = inspect(snapshot(folder), name, ref, check_entries=True)
    unnamed = "The id was not compared with the repository's owner. Name the repository with --repository owner/repo."
    listed = []
    if item and index is not None:
        problems += window_problems(index, item)
    if item and name:
        problems += name_problems(index if index is not None else {"official": {}}, item)
        if index is not None:
            listed = list(release_problems(index, item))
    if problems or (ref and listed):
        raise Refused([*problems, *listed, *([] if name else [unnamed]), f"How to correct it: {FIXES}"])
    tag = ref or "v" + item.info["version"]
    print(f"{item.id} {item.info['version']} passes the local package checks. GitHub and the remote tag were not checked.\n")
    if not name:
        print(unnamed)
    if index is None:
        print("Offline. Run again without --offline to check directory conflicts, versions and layout references.")
    elif listed:
        print("\n".join(listed))
    elif name:
        if not ref:
            print(f"Once this state is committed, tag that commit and push the tag:\n\n    git tag {tag}\n    git push origin {tag}\n")
        print(f"Submit {tag} with this form:\n{form_url(name, tag)}")


# ---- What to change, as SQL ----

def sql(statement, *values):
    """One statement with its values written in. Text from a package is hex,
    so nothing in it is SQL, whoever splits or quotes the statements next."""
    def literal(value):
        if value is None:
            return "NULL"
        if isinstance(value, int):
            return str(int(value))
        return f"'{value}'" if PLAIN.fullmatch(value) else f"CAST(X'{value.encode().hex()}' AS TEXT)"
    first, *rest = statement.split("?")
    if len(rest) != len(values):
        raise ValueError("The statement takes another number of values.")
    return first + "".join(literal(value) + part for value, part in zip(values, rest)) + ";\n"


def release_sql(key, release, manifest, source):
    """Nothing when it is listed already. The database refuses the version
    at another commit."""
    same = (key, release["version"], release["commit"])
    return sql("INSERT INTO releases (extension, version, sha, api, manifest, source) SELECT ?, ?, ?, ?, ?, ? "
               "WHERE NOT EXISTS (SELECT 1 FROM releases WHERE extension = ? AND version = ? AND sha = ?)",
               *same, json.dumps(release["apiVersion"]), dump(manifest).decode(), source, *same)


def extension_sql(key, repository, official):
    """The database refuses another repository under a listed id, and stays
    official what was."""
    return sql("INSERT INTO extensions (id, repository, official) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE "
               "SET repository = excluded.repository, official = max(official, excluded.official)",
               key, repository, bool(official))


def by_hand():
    """The source of a listing that no issue asked for."""
    run = os.environ.get("GITHUB_RUN_ID")
    return f"{GITHUB}{os.environ['GITHUB_REPOSITORY']}/actions/runs/{run}" if run else "by hand"


def register(index, item, source, official=False):
    """Promote only after the reviewed release exists. Never upgrade a whole
    package on the strength of an old tag or a stale copy of the index."""
    release = {"version": item.info["version"], "apiVersion": item.info["apiVersion"], "commit": item.commit}
    channel = channel_of(index, item.id)
    entry = index.get(channel, {}).get(item.id)
    repository = GITHUB + item.repository
    change = extension_sql(item.id, repository, official=False) + release_sql(item.id, release, item.manifest, source)
    if official and channel != "official":
        if entry and version(newest(entry)["version"]) > version(release["version"]):
            raise ValueError("Review the latest release before promoting this extension to official.")
        # Releases are immutable. If another writer added a version since the
        # review, leave the channel alone and let the read-back fail.
        count = (len(entry["releases"]) if entry else 0) + int(not is_listed(index, item))
        change += sql("UPDATE extensions SET official = 1 WHERE id = ? AND coalesce(withdrawn, '') = '' "
                      "AND (SELECT count(*) FROM releases WHERE extension = ?) = ? "
                      "AND EXISTS (SELECT 1 FROM releases WHERE extension = ? AND version = ? AND sha = ?)",
                      item.id, item.id, count, item.id, release["version"], item.commit)
    tell(item.id, channel="official" if official else channel or "community", repository=repository, release=release)
    return change


def publish_official(index, key, ref, commit):
    """Only the newest tag of an active official repository. Derive the
    repository from the directory again in the job that can publish."""
    if problems := list(directory_problems(index)):
        raise Refused(problems)
    entry = index["official"].get(key)
    if not entry or entry.get("withdrawn") or key in index["community"]:
        raise ValueError(f"{key} is not an active official extension.")
    name = remote.repository(entry["repository"])
    latest = newest_tag(github(name).tags())
    if not latest or latest[1:] != (ref, commit) or not re.fullmatch("[0-9a-f]{40}", commit):
        raise ValueError("The checked commit must still be the newest version tag.")
    item = examine(index, name, ref, commit, again=True, check_entries=True)
    if item.id != key or not same_repository(entry, item.repository) or item.commit != commit:
        raise ValueError("The checked repository, extension id or commit changed.")
    release = {"version": item.info["version"], "apiVersion": item.info["apiVersion"], "commit": commit}
    tell(key, channel="official", repository=entry["repository"], release=release)
    if is_listed(index, item):
        return ""  # A concurrent run published it. Still verify the public entry.
    # The register is append-only. Test the baseline and channel in the
    # INSERT itself, so a concurrent withdrawal or update stops this write.
    base = newest(entry)
    return sql("INSERT INTO releases (extension, version, sha, api, manifest, source) "
               "SELECT id, ?, ?, ?, ?, ? FROM extensions WHERE id = ? AND repository = ? "
               "AND official = 1 AND coalesce(withdrawn, '') = '' "
               "AND (SELECT count(*) FROM releases WHERE extension = ?) = ? "
               "AND EXISTS (SELECT 1 FROM releases WHERE extension = ? AND version = ? AND sha = ?)",
               release["version"], commit, json.dumps(release["apiVersion"]), dump(item.manifest).decode(),
               by_hand(), key, entry["repository"], key, len(entry["releases"]), key, base["version"], base["commit"])


def older_manifest(key, entry, release):
    """gamma.json of a release whose manifest the index leaves out. It may be
    for an extension API that this checkout no longer reads."""
    name = entry["repository"].removeprefix(GITHUB)
    published = json.loads(github(name).raw("gamma.json", release["commit"], 2 * MAX_MANIFEST))
    if any(published.get(k) != v for k, v in (("id", key), ("version", release["version"]), ("apiVersion", release["apiVersion"]))):
        raise ValueError(f"{key} {release['version']}: gamma.json at {release['commit']} is of another version.")
    return published


def import_sql(index, source):
    """The rows of a whole published index, for a new database. It may have
    some of them, or a listing approved meanwhile."""
    rows = []
    for channel, entries in index.items():
        for key, entry in entries.items():
            rows.append(extension_sql(key, entry["repository"], channel == "official"))
            rows += [release_sql(key, release, entry["manifest"] if release == newest(entry) else older_manifest(key, entry, release), source)
                     for release in entry["releases"]]
            rows += [sql(f"UPDATE extensions SET {name} = ? WHERE id = ? AND {name} IS NULL", entry[name], key)
                     for name in sorted(EXTRA) if name in entry]
    return "".join(rows) + sql("UPDATE register SET filled = CURRENT_TIMESTAMP")


def tell(key, **expected):
    """What the change is about, for the later steps of a workflow."""
    if output := os.environ.get("GITHUB_OUTPUT"):
        with open(output, "a", encoding="utf-8") as file:
            file.write(f"id={key}\nexpected={json.dumps(dict(id=key, **expected))}\n")


def changes_url(repository, before, commit):
    """What is different between two versions. With two dots: three would
    leave out what the older version removed and the newer one has again."""
    return f"{GITHUB}{repository}/compare/{before}..{commit}"


# ---- The whole directory ----

def check_entry(channel, key, entry):
    manifest.package_id(key)
    if not isinstance(entry, dict) or not FIELDS <= entry.keys() <= FIELDS | EXTRA:
        raise ValueError("expected name, repository, manifest and releases, with withdrawn, stars and updated as the only other fields")
    repository = remote.repository(entry["repository"])
    if entry["repository"] != GITHUB + repository:
        raise ValueError(f"write the repository as {GITHUB}{repository}")
    if not isinstance(entry.get("withdrawn", ""), str):
        raise ValueError("expected a reason as withdrawn")
    try:
        manifest.resolve({key: entry}, key)
    except manifest.NoCompatibleRelease:
        pass  # it was listed for an earlier extension API
    if not entry["releases"] or any(release.keys() != PIN for release in entry["releases"]):
        raise ValueError("expected releases with version, apiVersion and commit")
    try:
        info = manifest.manifest_info(entry["manifest"])
    except manifest.Incompatible as exc:
        info = exc.info
    if (info["id"], info["name"]) != (key, entry["name"]) or any(
            newest(entry)[k] != info[k] for k in ("version", "apiVersion")):
        raise ValueError("the manifest and the releases disagree")
    if problem := own_id(key, repository, channel == "official"):
        raise ValueError(problem)
    if len(dump(entry["manifest"])) > MAX_MANIFEST:
        raise ValueError("the manifest exceeds 16 KiB")


def directory_problems(index):
    repositories = {}
    for channel, entries in index.items():
        for key, entry in entries.items():
            try:
                check_entry(channel, key, entry)
            except (ValueError, TypeError, AttributeError, remote.Problem) as exc:
                yield f"{key}: {exc}"
                continue
            other = repositories.setdefault(entry["repository"].lower(), key)
            if other != key:
                yield f"{key}: {entry['repository']} is already listed as {other}"
    for key in index["official"].keys() & index["community"].keys():
        yield f"{key}: listed as official and as community"
    if len(dump({"schema": 1, **index})) > MAX_INDEX:
        yield "the published index would exceed 4 MiB"


def check(index, commit="", expected=None):
    problems = list(directory_problems(index))
    if commit and not any(release["commit"] == commit for entries in index.values() for entry in entries.values() for release in entry["releases"]):
        problems.append(f"The published directory has no release at {commit}.")
    if expected is not None:
        key = expected["id"]
        entry = index[expected["channel"]].get(key)
        if not entry or entry["repository"].lower() != expected["repository"].lower():
            problems.append(f"The published repository or channel for {key} does not match the change.")
        elif "withdrawn" in expected:
            if entry.get("withdrawn") != expected["withdrawn"]:
                problems.append(f"The withdrawal status of {key} does not match the change.")
        elif entry.get("withdrawn") or expected["release"] not in entry["releases"]:
            problems.append(f"The approved release of {key} is missing or withdrawn.")
    if problems:
        raise Refused(problems)
    print(f"{len(index['official'])} official and {len(index['community'])} community extensions pass.")


def withdraw(index, key, reason):
    """An empty reason lists it again and keeps the field."""
    channel = channel_of(index, key)
    if not channel:
        raise ValueError(f"No extension {key} in the directory.")
    tell(key, channel=channel, repository=index[channel][key]["repository"], withdrawn=reason.strip())
    return sql("UPDATE extensions SET withdrawn = ? WHERE id = ?", reason.strip(), key)


# ---- Submissions on GitHub ----

def plain(text, limit=300):
    """Text from a package or an issue inside a comment by the bot. Every
    mark becomes an entity, so none of it is Markdown or HTML. The space of
    no width keeps @name from notifying anybody and #1 from linking."""
    text = "".join(c if c.isprintable() else " " for c in text).strip()
    text = text if len(text) <= limit else text[:limit] + "…"
    return "".join(c if c.isalnum() or c == " " else f"&#{ord(c)};" + "\u200b" * (c in "@#") for c in text)


def field(body, label):
    match = re.search(rf"^### {label}\s*\n+([^\n]*)", (body or "").replace("\r\n", "\n"), re.M)
    value = match[1].strip() if match else ""
    return "" if value == "_No response_" else value


def additions(info):
    places = {"tab": "Workspace tab", "dialog": "Dialog", "dock": "Dock window"}
    yield from ((view["title"], places[view["location"]]) for view in info["views"])
    yield from ((command["title"], "Command") for command in info["commands"])
    yield from ((layout["title"], "Layout preset") for layout in info["layouts"])
    for action in info["actions"]:
        kind = ("Background action with optional schedule" if action["schedule"]
                else "Background action" if action["background"] else "Server action")
        if chat := action["chat"]:
            kind += ". For the assistant: " + ("can change something" if chat["changes"] else "reads only")
        yield action["title"], kind
    if info["activate"]:
        yield "Activation hook", "Runs when enabled"


# What a permission allows, as "It asks each person for …".
PERMISSIONS = {"ai": "requests to their own AI model"}


def most(lines, limit, more):
    """GitHub refuses a comment of more than 65,536 characters."""
    return lines if len(lines) <= limit else [*lines[:limit], more.format(len(lines) - limit)]


def review_points(info):
    """Only declarations. The code behind an unchanged entry can still change."""
    points = {}
    if info["views"] or info["commands"] or info["activate"]:
        points["Browser code"] = True
    if info["activate"]:
        points["Runs on enable"] = True
    for name, reason in info["permissions"].items():
        points[f"Permission `{name}`"] = reason
    for action in info["actions"]:
        name = action["id"]
        points[f"Server action `{name}`"] = action.get("inputs") or True
        if action["background"]:
            points[f"Background task `{name}`"] = True
        if action["schedule"]:
            points[f"Schedule `{name}`"] = True
        if chat := action["chat"]:
            kind = "can make changes" if chat["changes"] else "declared read-only"
            points[f"Assistant action `{name}` ({kind})"] = chat
    return points


def review_summary(item, listed):
    current = review_points(item.info)
    before = {}
    if listed:
        try:
            before = review_points(manifest.manifest_info(listed["manifest"]))
        except manifest.Incompatible:
            return "The previous API is unsupported here. Review the full package."
    lines = []
    for key, value in current.items():
        if key not in before:
            lines.append(f"- Added — {key}")
        elif value != before[key]:
            lines.append(f"- Changed — {key}")
    lines.extend(f"- Removed — {key}" for key in before if key not in current)
    if not lines:
        return ("No changes to the listed execution and permission declarations. Review the code diff."
                if listed else "This manifest contributes layouts only. Check the window references.")
    return "\n".join(most(lines, 25, "- … and {} more. Read the full manifest."))


def request_id(body):
    # GitHub and local files may use different newlines.
    return hashlib.sha256((body or "").replace("\r\n", "\n").rstrip("\n").encode()).hexdigest()


def report(index, item, body):
    listed = index.get(channel_of(index, item.id), {}).get(item.id)
    marker = {"repository": item.repository, "ref": item.ref, "commit": item.commit, "id": item.id,
              "request": request_id(body), "base": newest(listed)["commit"] if listed else ""}
    files = f"{GITHUB}{item.repository}/blob/{item.commit}"
    links = [f"[gamma.json]({files}/gamma.json)"]
    if item.server:
        links.append(f"[server.py]({files}/server.py)")
    if any(item.info[k] for k in ("views", "commands", "activate")):
        links.append(f"[ui.js]({files}/ui.js)")
    api = str(item.info["apiVersion"])
    if listed and newest(listed)["apiVersion"] != item.info["apiVersion"]:
        api = f"{newest(listed)['apiVersion']} → {api}"
    changes = (f"\nListed now: {newest(listed)['version']}. "
               f"[Compare both commits]({changes_url(item.repository, newest(listed)['commit'], item.commit)})\n"
               if listed else "\nFirst listing. Review the full package.\n")
    server = ("**It runs code on the server.** `server.py` has the same access as the Gamma server itself."
              if item.server else "**It runs no code on the server.**")
    browser = ("Its `ui.js` runs in the browser of everybody who enables it."
               if any(item.info[k] for k in ("views", "commands", "activate")) else "It has no browser entry point.")
    asks = "".join(f"\n**It asks each person for {PERMISSIONS[name]}.** Its reason: {plain(reason)}\n"
                   for name, reason in item.info["permissions"].items())
    rows = "\n".join(most([f"| {plain(title, 80)} | {kind} |" for title, kind in additions(item.info)], 50, "| … and {} more | |"))
    next_step = ("Gamma will recheck the newest tag and publish this official update automatically."
                 if item.id in index["official"] else
                 "After reviewing this commit, a maintainer with write access can comment `/approve` "
                 "or add the `extension-approved` label. Editing the issue checks it again.")
    return marker, f"""### `{item.id}` {item.info['version']} passes the checks

**{plain(item.info['name'], 80)}**: {plain(item.info['description'])}

Commit [{item.commit}]({item.tree}), the tag `{item.ref}` of [{item.repository}]({GITHUB}{item.repository}).
{changes}
Extension API `{api}` · {" · ".join(links)}

{server} {browser}
{asks}
#### What to review

{review_summary(item, listed)}

These declarations come from the author. Check actual data access and external requests against the README.
[Review guide]({GITHUB}tim4431/Gamma/blob/main/docs/extensions/review.md)

| It adds | Kind |
|---|---|
{rows}

The checks read the files and ran nothing. {next_step}
"""


def official_updates(out, items):
    """Pass only checked ids, tags and commits to the publishing job."""
    out.mkdir(parents=True, exist_ok=True)
    updates = [{"id": item.id, "ref": item.ref, "commit": item.commit} for item in items]
    (out / "official.json").write_bytes(dump(updates))


def submission(index, event, out):
    issue = event["issue"]
    result = {"ok": False}
    automatic = []
    try:
        repository, ref = field(issue["body"], "Repository"), field(issue["body"], "Version tag")
        if not repository or not ref:
            raise ValueError("The issue names no repository or no version tag.")
        item = examine(index, repository, ref)
        if item.id in index["official"]:
            latest = newest_tag(github(item.repository).tags())
            if not latest or latest[1:] != (item.ref, item.commit):
                raise ValueError("Submit the newest version tag of this official extension.")
        marker, text = report(index, item, issue["body"])
        if item.id in index["official"]:
            automatic.append(item)
        result = {"ok": True, **marker}
    except (ValueError, remote.Problem) as exc:
        result["problems"] = getattr(exc, "problems", [str(exc)])
        text = ("### This version did not pass the checks\n\n"
                + "\n".join(most(["- " + plain(problem) for problem in result["problems"]], 25, "- … and {} more"))
                + f"\n\n[How to correct it]({FIXES}). Edit this issue, or close and reopen it, to have it checked again.\n")
        marker = {}
    official_updates(out, automatic)
    (out / "result.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    (out / "comment.md").write_text(comment(marker, text), encoding="utf-8")


def comment(marker, text):
    return f"<!-- gamma-extension-submission {json.dumps(marker)} -->\n{text}"


def approval_time(event, comments, current):
    """A label or a new, still present /approve from the user the workflow authorized."""
    issue = event["issue"]
    if (current["number"] != issue["number"] or current["state"] != "open"
            or "pull_request" in current or "pull_request" in issue or request_id(current["body"]) != request_id(issue["body"])):
        raise ValueError("The issue or approval changed. Review the open issue and approve again.")
    labels = {label["name"] for label in current["labels"]}
    if "comment" not in event:
        if "extension-approved" not in labels or current["updated_at"] != issue["updated_at"]:
            raise ValueError("The issue or approval changed. Review the open issue and apply the approval label again.")
        return issue["updated_at"]

    command = event["comment"]
    sender = event["sender"]
    at = command["created_at"]
    live = next((note for note in comments if note.get("id") == command["id"]), None)

    def unchanged(note):
        return (note["body"] == "/approve" and note["created_at"] == note["updated_at"] == at
                and all(note["user"][key] == sender[key] for key in ("login", "id", "type")))

    # The event's issue snapshot can predate its comment. The comment, not
    # the issue's last activity, determines which reports it can approve.
    if (event["action"] != "created" or sender["type"] != "User" or issue["state"] != "open"
            or not (current["title"].startswith("[Extension]") or "extension-submission" in labels)
            or current["updated_at"] not in (issue["updated_at"], at)
            or not live or not unchanged(command) or not unchanged(live)):
        raise ValueError("Expected a new, unedited /approve comment from the approving maintainer on an open extension issue.")
    return at


def approve(index, event, comments, current):
    """Only the latest, unedited check of this exact request can be approved."""
    issue = event["issue"]
    approved = approval_time(event, comments, current)
    result = next(((comment, json.loads(match[1])) for comment in reversed(comments)
                   if comment["user"]["login"] == BOT and (match := MARKER.match(comment["body"]))), None)
    if not result or not result[1]:
        raise ValueError("The newest check before approval did not pass.")
    posted, marker = result
    # GitHub exposes seconds. A report in the approval's second might be newer.
    if (posted["created_at"] >= approved or posted.get("updated_at", posted["created_at"]) != posted["created_at"]
            or marker.get("request") != request_id(issue["body"])):
        raise ValueError("This check does not cover the approved request. Reopen the issue for a fresh check and approve again.")
    item = examine(index, marker["repository"], marker["ref"], marker["commit"], again=True)
    if (item.id, item.commit) != (marker["id"], marker["commit"]):
        raise ValueError("GitHub returned another package than the one checked.")
    listed = index.get(channel_of(index, item.id), {}).get(item.id)
    if marker.get("base") != (newest(listed)["commit"] if listed else "") and not is_listed(index, item):
        raise ValueError("The listed version changed. Reopen the issue and review the new comparison.")
    return register(index, item, issue["html_url"])


def proposed(issues):
    """The versions that have an issue, {(repository, tag): number}. The
    number is 0 when there is nothing to do for it, and otherwise that of one
    the bot opened and could not answer. A closed one of the bot's counts: a
    maintainer said no. Anybody can close their own."""
    known = {}
    for issue in issues:
        bot, closed = issue["user"]["login"] == BOT, issue["state"] == "closed"
        if closed and not bot:
            continue
        try:
            version = remote.repository(field(issue["body"], "Repository")).lower(), field(issue["body"], "Version tag")
        except remote.Problem:
            continue
        unanswered = bot and not closed and not issue["comments"]
        known[version] = min(known.get(version, issue["number"]), issue["number"] if unanswered else 0)
    return known


def update(index, issues, out):
    """Check the newest tags. Only community updates need review issues."""
    known, statements, automatic = proposed(issues), [], []
    (out / "issues").mkdir(parents=True, exist_ok=True)
    for key, entry in {key: entry for entries in index.values() for key, entry in entries.items()}.items():
        if entry.get("withdrawn"):
            continue
        name = entry["repository"].removeprefix(GITHUB)
        try:
            git = github(name)
            about = git._json()
            stars, pushed = about.get("stargazers_count"), about.get("pushed_at")
            statements.append(sql("UPDATE extensions SET stars = ?, updated = ? WHERE id = ?",
                                  stars if type(stars) is int else None, pushed if isinstance(pushed, str) else None, key))
            last = newest_tag(git.tags())
            if not last or last[0] <= version(newest(entry)["version"]):
                continue
            if key in index["official"]:
                # An open issue, even one submitted by a stranger, must not
                # prevent a checked update of the official repository.
                item = examine(index, name, *last[1:])
                if item.id != key or not same_repository(entry, item.repository):
                    raise ValueError("The official repository or extension id changed.")
                automatic.append(item)
                continue
            number = known.get((name.lower(), last[1]))
            if number == 0:
                continue
            item = examine(index, name, *last[1:])
            folder = out / "issues" / key
            folder.mkdir()
            if number:
                (folder / "number").write_text(str(number), encoding="utf-8")
            (folder / "title").write_text(f"[Extension] {name} {item.ref}", encoding="utf-8")
            body = (f"### Repository\n\n{GITHUB}{name}\n\n### Version tag\n\n{item.ref}\n\n"
                    "The daily check found this newer version of a listed extension.\n")
            (folder / "body.md").write_text(body, encoding="utf-8")
            (folder / "comment.md").write_text(comment(*report(index, item, body)), encoding="utf-8")
        except (ValueError, remote.Problem) as exc:
            # One broken repository does not hold the others up.
            print(one_line(f"{key}: {exc}"), file=sys.stderr)
    official_updates(out, automatic)
    (out / "popularity.sql").write_text("".join(statements), encoding="utf-8")


def main(argv=None):
    parser = argparse.ArgumentParser(description="Check and maintain the extension directory.")
    parser.add_argument("--index", default="", metavar="URL_OR_FILE", help="the published directory, when not " + INDEX)
    commands = parser.add_subparsers(dest="command", required=True)
    one = commands.add_parser("try", help="check a package in a folder before it is submitted")
    one.add_argument("folder", type=Path)
    one.add_argument("--repository", default="", metavar="OWNER/REPO", help="where it is published, when its Git remote does not say so")
    one.add_argument("--ref", default="", help="the version tag it has, such as v1.0.0")
    one.add_argument("--offline", action="store_true", help="skip the published directory and check the local archive only")
    one = commands.add_parser("check", help="check every listing")
    one.add_argument("--commit", default="", help="a commit that has to be listed")
    one.add_argument("--expect", type=json.loads, help="the exact listing or withdrawal expected by the workflow")
    one = commands.add_parser("add", help="print the SQL that lists a version of a package on GitHub")
    one.add_argument("repository")
    one.add_argument("--ref", required=True, help="its version tag, such as v1.0.0")
    one.add_argument("--commit", required=True, help="the full SHA of the reviewed commit")
    one.add_argument("--official", action="store_true", help="list it as official, also when it is a community one now")
    commands.add_parser("import", help="print the SQL that fills an empty database with the whole directory")
    one = commands.add_parser("update", help="look for newer version tags of the listed packages")
    one.add_argument("issues", type=Path)
    one.add_argument("--out", type=Path, required=True)
    one = commands.add_parser("publish-official", help="print SQL for a checked update of an existing official extension")
    one.add_argument("id")
    one.add_argument("--ref", required=True)
    one.add_argument("--commit", required=True)
    one = commands.add_parser("withdraw", help="print the SQL that withdraws a listing, or reinstates it with an empty reason")
    one.add_argument("id")
    one.add_argument("reason")
    one = commands.add_parser("submission", help="check the package an issue names")
    one.add_argument("event", type=Path)
    one.add_argument("--out", type=Path, required=True)
    one = commands.add_parser("approve", help="print the SQL that lists the commit an issue's newest check passed")
    one.add_argument("event", type=Path)
    one.add_argument("comments", type=Path)
    one.add_argument("current", type=Path, help="the current issue from GitHub")
    args = parser.parse_args(argv)
    try:
        index = None if args.command == "try" and args.offline else load(args.index)
        if args.command == "try":
            attempt(index, args.folder, args.repository, args.ref)
        elif args.command == "check":
            check(index, args.commit, args.expect)
        elif args.command == "add":
            if not re.fullmatch("[a-fA-F0-9]{40}", args.commit):
                raise ValueError("Provide the full 40-character SHA of the reviewed commit.")
            item = examine(index, args.repository, args.ref, official=args.official, again=True)
            if item.commit != args.commit.lower():
                raise ValueError("The tag does not point to the reviewed commit. Check the new tag before listing it.")
            print(register(index, item, by_hand(), args.official), end="")
        elif args.command == "import":
            print(import_sql(index, args.index or INDEX), end="")
        elif args.command == "update":
            update(index, json.loads(args.issues.read_bytes()), args.out)
        elif args.command == "publish-official":
            print(publish_official(index, args.id, args.ref, args.commit), end="")
        elif args.command == "withdraw":
            print(withdraw(index, args.id, args.reason), end="")
        elif args.command == "submission":
            submission(index, json.loads(args.event.read_bytes()), args.out)
        else:
            print(approve(index, json.loads(args.event.read_bytes()), json.loads(args.comments.read_bytes()),
                          json.loads(args.current.read_bytes())), end="")
    except (ValueError, OSError, remote.Problem) as exc:
        problems = getattr(exc, "problems", [str(exc)])
        print("\n".join(one_line("- " + problem) for problem in problems), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
