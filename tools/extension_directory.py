"""The extension directory: checks packages and keeps sites/community.json.

A package is read as data. Nothing here imports or runs its code, so the
workflow can check a repository anybody submits
(.github/workflows/extension-directory.yml). The rules for authors:
docs/extensions/standard.md. Needs Python 3.12 and no packages.

    python tools/extension_directory.py check [--against URL_OR_FILE]
    python tools/extension_directory.py add owner/repo --ref v1.0.0
    python tools/extension_directory.py update [id ...]
    python tools/extension_directory.py withdraw <id> "<reason>"
    python tools/extension_directory.py submission event.json --out <dir>
    python tools/extension_directory.py approve event.json comments.json

GITHUB_TOKEN, when set, raises GitHub's rate limit. It needs no permission.
"""

import argparse
import ast
import json
import os
import re
import sys
import tempfile
import urllib.error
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

COMMUNITY = ROOT / "sites" / "community.json"
OFFICIAL = manifest.BUILTIN / "official.json"
GITHUB = "https://github.com/"
FORM = GITHUB + "tim4431/Gamma/issues/new?template=extension_submission.yml"
MAX_MANIFEST = 16 << 10
MAX_PYTHON = 1 << 20  # a file; parsing one takes up to a thousand times its size
MAX_INDEX = 4 << 20
FIELDS = {"name", "repository", "manifest", "releases"}
PIN = {"version", "apiVersion", "commit"}
LICENSE = re.compile(r"((un)?licen[cs]e|copying)([.-].*)?", re.I)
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
    server: bool

    @property
    def id(self):
        return self.info["id"]

    @property
    def tree(self):
        return f"{GITHUB}{self.repository}/tree/{self.commit}"


def dump(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()


def load():
    official = json.loads(OFFICIAL.read_bytes())
    for key, entry in official.items():
        if "manifest" not in entry:
            entry["manifest"] = json.loads((manifest.BUILTIN / key / "gamma.json").read_bytes())
    return {"official": official, "community": json.loads(COMMUNITY.read_bytes())}


def save(path, entries):
    path.write_text(json.dumps(entries, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def newest(entry):
    return max(entry["releases"], key=lambda release: version(release["version"]))


def same_repository(entry, repository):
    return entry["repository"].lower() == (GITHUB + repository).lower()


def own_id(key, repository):
    """Its owner's name comes first, so nobody takes another's id."""
    owner = repository.split("/")[0].lower()
    if owner[0].isdigit():
        owner = "github." + owner  # an id starts with a letter
    if not key.startswith((owner + "-", owner + ".")):
        return f"The id must start with the repository owner: {owner}-… or {owner}.… instead of {key}."
    if key.endswith(".json"):
        # /extensions/index.json is the published index.
        return "The id must not end in .json."
    return ""


# ---- One package on GitHub ----

def version_tag(ref):
    try:
        return version(ref.removeprefix("v"))
    except ValueError:
        raise ValueError(f"{ref} is not a version tag. Use a tag such as v1.0.0.") from None


def github(name):
    git = remote.GitHub(name, "", follow=False)
    # Past the constructor's check for a token somebody typed: an Actions
    # token is longer than that allows.
    git._token = os.environ.get("GITHUB_TOKEN", "")
    return git


def download(name, ref, commit):
    git = github(name)
    try:
        about = git._json()
        if about.get("private") is not False:
            raise ValueError(f"{git.repo} is private. The directory lists public repositories.")
        commit = commit or dict(git.tags()).get(ref)
        if not commit:
            raise ValueError(f"{git.repo} has no tag {ref} among its 100 newest.")
        return remote.repository(about["full_name"]), *git.archive(commit, limit=archive.MAX_ARCHIVE)
    except remote.Problem as exc:
        if exc.status == 403:
            raise ValueError(f"GitHub shows no public repository {git.repo} with this version.") from exc
        raise


def file_problems(folder):
    top = {path.name for path in folder.iterdir() if path.is_file()}
    if not top & {"README.md", "readme.md"}:
        yield "Add a README.md at the top of the repository."
    if not any(LICENSE.fullmatch(name) for name in top):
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


def listing_problems(index, item):
    """What the directory already says about this id or repository."""
    for channel, entries in index.items():
        for key, entry in entries.items():
            same = same_repository(entry, item.repository)
            if key != item.id:
                if same:
                    yield f"This repository is already listed as {key}."
            elif not same:
                yield f"The id {key} belongs to {entry['repository']}."
            elif channel == "official":
                yield f"{key} is an official extension. Gamma's maintainers list its versions."
            elif entry.get("withdrawn"):
                yield f"{key} is withdrawn from the directory: {entry['withdrawn']}"
            elif version(item.info["version"]) <= version(newest(entry)["version"]):
                yield f"{key} {newest(entry)['version']} is already listed. Publish a newer version."


def examine(index, name, ref, commit=""):
    """Read one version of a package from GitHub and apply every rule. The
    commit is the tag's, unless an earlier check settled it."""
    number = version_tag(ref)
    repository, commit, raw = download(name, ref, commit)
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        try:
            package = archive.inspect_archive(raw, folder)
        except ValueError as exc:
            raise ValueError(f"The package is not valid: {exc}") from exc
        published = json.loads((folder / "gamma.json").read_bytes())
        problems = list(file_problems(folder))
    item = Candidate(repository, ref, commit, published, package.manifest, package.server is not None)
    if version(item.info["version"]) != number:
        problems.append(f"The tag is {ref} and gamma.json says {item.info['version']}.")
    if not item.info["description"].strip():
        problems.append("Add a description to gamma.json.")
    if len(dump(published)) > MAX_MANIFEST:
        problems.append("Keep gamma.json within 16 KiB.")
    if problem := own_id(item.id, repository):
        problems.append(problem)
    problems += listing_problems(index, item)
    if problems:
        raise Refused(problems)
    return item


def add_release(index, item):
    """Put an examined version first in its entry. Returns the one before it."""
    entry = index["community"].get(item.id, {"repository": GITHUB + item.repository, "releases": []})
    before = newest(entry) if entry["releases"] else None
    release = {"version": item.info["version"], "apiVersion": item.info["apiVersion"], "commit": item.commit}
    index["community"][item.id] = {"name": item.info["name"], "repository": entry["repository"],
                                   **{k: entry[k] for k in ("withdrawn",) if k in entry},
                                   "manifest": item.manifest, "releases": [release, *entry["releases"]]}
    return before


def changes_url(repository, before, commit):
    """What is different between two versions. With two dots: three would
    leave out what the older version removed and the newer one has again."""
    return f"{GITHUB}{repository}/compare/{before}..{commit}"


def record(index, changes, *closing):
    """Write the file, and print the commit message and pull request text."""
    save(COMMUNITY, dict(sorted(index["community"].items())))
    first, before = changes[0]
    title = (f"Update {len(changes)} extensions" if len(changes) > 1
             else f"Update {first.id} to {first.info['version']}" if before else f"List {first.id} {first.info['version']}")
    lines = []
    for item, before in changes:
        since = (f"after {before['version']} · [changes]({changes_url(item.repository, before['commit'], item.commit)})"
                 if before else "new listing")
        lines.append(f"- [{item.id} {item.info['version']}]({item.tree}) at `{item.commit[:8]}`, {since}")
    print("\n".join([title, "", *lines, *closing]))


# ---- The whole directory ----

def check_entry(channel, key, entry):
    manifest.package_id(key)
    if not isinstance(entry, dict) or not FIELDS <= entry.keys() <= FIELDS | {"withdrawn"}:
        raise ValueError("expected name, repository, manifest and releases, with withdrawn as the only other field")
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
    # An official listing can run ahead of the copy that Gamma bundles.
    described = [newest(entry)] if channel == "community" else entry["releases"]
    if (info["id"], info["name"]) != (key, entry["name"]) or not any(
            all(release[k] == info[k] for k in ("version", "apiVersion")) for release in described):
        raise ValueError("the manifest and the releases disagree")
    if channel == "community":
        if problem := own_id(key, repository):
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
    if list(index["community"]) != sorted(index["community"]):
        yield "sites/community.json: sort the entries by id"
    if len(dump({"schema": 1, **index})) > MAX_INDEX:
        yield "the published index would exceed 4 MiB"


def losses(before, index):
    """A published directory only grows. A server keeps every release and
    withdrawal it has seen, and takes a copy without one for an old copy."""
    for channel in ("official", "community"):
        for key, old in before[channel].items():
            entry = index["official"].get(key) or (index["community"].get(key) if channel == "community" else None)
            if not entry:
                yield f"{key}: the published directory has it as {channel}"
                continue
            if entry["repository"].lower() != old["repository"].lower():
                yield f"{key}: its repository was {old['repository']}"
            for release in old["releases"]:
                if release not in entry["releases"]:
                    yield f"{key}: the published {release['version']} at {release['commit']} is missing or changed"
            if "withdrawn" in old and "withdrawn" not in entry:
                yield f"{key}: its withdrawn field is gone. Reinstate it with an empty reason"


def published(source):
    if not re.match(r"https?://", source):
        return json.loads(Path(source).read_bytes())
    request = urllib.request.Request(source, headers={"User-Agent": "Gamma-extension-directory"})
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.loads(response.read())
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            return None  # nothing is published yet
        raise


def check(against=""):
    index = load()
    problems = list(directory_problems(index))
    if not problems and against and (before := published(against)):
        problems = list(losses(before, index))
        if problems:
            problems.append("The published directory has more than this checkout. On a branch, merge main into it first. "
                            "On main, merge the branch that was deployed last.")
    if problems:
        raise Refused(problems)
    print(f"{len(index['official'])} official and {len(index['community'])} community extensions pass.")


def update(ids):
    index = load()
    unknown = [key for key in ids if key not in index["community"]]
    if unknown:
        raise ValueError("Not in sites/community.json: " + ", ".join(unknown))
    changes = []
    for key in ids or list(index["community"]):
        entry = index["community"][key]
        if entry.get("withdrawn"):
            continue
        name = entry["repository"].removeprefix(GITHUB)
        try:
            tags = {}
            for tag, commit in github(name).tags():
                try:
                    tags[version_tag(tag)] = tag, commit
                except ValueError:
                    continue
            if tags and max(tags) > version(newest(entry)["version"]):
                item = examine(index, name, *tags[max(tags)])
                changes.append((item, add_release(index, item)))
        except (ValueError, remote.Problem) as exc:
            # One broken repository does not hold the others up.
            # On one line: a runner reads a line of its own as a command.
            print(f"{key}: {' '.join(str(exc).split())}", file=sys.stderr)
    if changes:
        record(index, changes)


def withdraw(key, reason):
    """An empty reason lists it again and keeps the field."""
    for path in (OFFICIAL, COMMUNITY):
        entries = json.loads(path.read_bytes())
        if key in entries:
            entries[key]["withdrawn"] = reason.strip()
            return save(path, entries)
    raise ValueError(f"No extension {key} in the directory.")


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
        yield action["title"], ("Background action with optional schedule" if action["schedule"]
                                else "Background action" if action["background"] else "Server action")
    if info["activate"]:
        yield "Activation hook", "Runs when enabled"


def report(index, item):
    marker = {"repository": item.repository, "ref": item.ref, "commit": item.commit, "id": item.id}
    listed = index["community"].get(item.id)
    changes = (f"\nListed now: {newest(listed)['version']}. "
               f"[Changes since]({changes_url(item.repository, newest(listed)['commit'], item.commit)})\n" if listed else "")
    server = ("**It runs code on the server.** `server.py` has the same access as the Gamma server itself."
              if item.server else "**It runs no code on the server.**")
    browser = ("Its `ui.js` runs in the browser of everybody who enables it."
               if any(item.info[k] for k in ("views", "commands", "activate")) else "It has no browser code either.")
    rows = "\n".join(f"| {plain(title, 80)} | {kind} |" for title, kind in additions(item.info))
    return marker, f"""### `{item.id}` {item.info['version']} passes the checks

**{plain(item.info['name'], 80)}**: {plain(item.info['description'])}

Commit [{item.commit}]({item.tree}), the tag `{item.ref}` of [{item.repository}]({GITHUB}{item.repository}).
{changes}
{server} {browser}

| It adds | Kind |
|---|---|
{rows}

The checks read the files and ran nothing. A maintainer looks at this commit next and lists it with the label `extension-approved`. Editing the issue checks it again.
"""


def submission(event, out):
    issue = event["issue"]
    result = {"ok": False}
    try:
        repository, ref = field(issue["body"], "Repository"), field(issue["body"], "Version tag")
        if not repository or not ref:
            raise ValueError("The issue names no repository or no version tag.")
        index = load()
        marker, text = report(index, examine(index, repository, ref))
        result = {"ok": True, **marker}
    except (ValueError, remote.Problem) as exc:
        result["problems"] = getattr(exc, "problems", [str(exc)])
        text = ("### This version did not pass the checks\n\n"
                + "\n".join("- " + plain(problem) for problem in result["problems"])
                + "\n\nIf the files need a change, publish it as a new version with its own tag. "
                  f"Editing this issue checks it again. A new submission starts from [this form]({FORM}).\n")
        marker = {}
    out.mkdir(parents=True, exist_ok=True)
    (out / "result.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    (out / "comment.md").write_text(f"<!-- gamma-extension-submission {json.dumps(marker)} -->\n{text}", encoding="utf-8")


def approve(event, comments):
    """List the commit of the newest result a maintainer could have read when
    they added the label. The issue's text, and later results, may differ."""
    labeled = event["issue"]["updated_at"]
    markers = [json.loads(match[1]) for comment in comments
               if comment["user"]["login"] == "github-actions[bot]" and comment["created_at"] <= labeled
               and (match := MARKER.match(comment["body"]))]
    if not markers or not markers[-1]:
        raise ValueError("The newest check before the label was added did not pass.")
    marker = markers[-1]
    index = load()
    item = examine(index, marker["repository"], marker["ref"], marker["commit"])
    if (item.id, item.commit) != (marker["id"], marker["commit"]):
        raise ValueError("GitHub returned another package than the one checked.")
    record(index, [(item, add_release(index, item))], "", f"Closes #{event['issue']['number']}")


def main(argv=None):
    parser = argparse.ArgumentParser(description="Check and maintain the extension directory.")
    commands = parser.add_subparsers(dest="command", required=True)
    one = commands.add_parser("check", help="check every listing")
    one.add_argument("--against", default="", metavar="URL_OR_FILE", help="a published index.json that this one may only add to")
    one = commands.add_parser("add", help="list a version of a package on GitHub")
    one.add_argument("repository")
    one.add_argument("--ref", required=True, help="its version tag, such as v1.0.0")
    one = commands.add_parser("update", help="list newer version tags of listed packages")
    one.add_argument("ids", nargs="*")
    one = commands.add_parser("withdraw", help="withdraw a listing, or reinstate it with an empty reason")
    one.add_argument("id")
    one.add_argument("reason")
    one = commands.add_parser("submission", help="check the package an issue names")
    one.add_argument("event", type=Path)
    one.add_argument("--out", type=Path, required=True)
    one = commands.add_parser("approve", help="list the commit an issue's newest check passed")
    one.add_argument("event", type=Path)
    one.add_argument("comments", type=Path)
    args = parser.parse_args(argv)
    try:
        if args.command == "check":
            check(args.against)
        elif args.command == "add":
            index = load()
            item = examine(index, args.repository, args.ref)
            record(index, [(item, add_release(index, item))])
        elif args.command == "update":
            update(args.ids)
        elif args.command == "withdraw":
            withdraw(args.id, args.reason)
        elif args.command == "submission":
            submission(json.loads(args.event.read_bytes()), args.out)
        else:
            approve(json.loads(args.event.read_bytes()), json.loads(args.comments.read_bytes()))
    except (ValueError, OSError, remote.Problem) as exc:
        print("\n".join(getattr(exc, "problems", [str(exc)])), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
