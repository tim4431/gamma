"""The extension directory's rules, on packages built in memory. Nothing here
reaches GitHub or gammapdf.com: the calls the tool makes answer from HUB, and
the register is an SQLite database with the site's own migrations."""

import contextlib
import html
import io
import json
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

import extension_directory as directory
from gamma.github_sync import remote

A, B, C = "a" * 40, "b" * 40, "c" * 40
REPO = "Acme/gamma-tools"
# The tool with a network that never answers, its arguments behind its path
OFFLINE = """
import runpy, socket, sys, time
def refuse(*_, **__): raise OSError("no network in tests")
socket.create_connection, time.sleep = refuse, lambda s: None
sys.argv = sys.argv[1:]
runpy.run_path(sys.argv[0], run_name="__main__")
"""


def package(files=(), **meta):
    """A valid package as GitHub archives it. None leaves a file out."""
    manifest = {"id": "acme.tools", "name": "Acme tools", "version": "1.0.0", "apiVersion": 2,
                "description": "Counts words.", "views": [{"id": "count", "title": "Word count"}],
                "actions": [{"id": "read"}], **meta}
    contents = {"gamma.json": json.dumps(manifest), "ui.js": "export default () => null", "server.py": "actions = {}",
                "README.md": "# Acme tools", "LICENSE": "MIT", **dict(files)}
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w") as writer:
        for name, text in contents.items():
            if text is not None:
                writer.writestr("Acme-gamma-tools-123/" + name, text)
    return stream.getvalue()


class Hub:
    """repositories: name → {"tags": {tag: commit}, "commits": {commit: archive}},
    with the first commit on the default branch"""

    older = {}  # what gamma.json of an older release says instead

    def __init__(self, **repository):
        self.repositories = {REPO: {"private": False, "tags": {"v1.0.0": A}, "commits": {A: package()}, **repository}}

    def find(self, git):
        for name, repository in self.repositories.items():
            if name.lower() == git.repo.lower():
                return name, repository
        raise remote.Problem("Check the repository, branch and GitHub token permissions.", 403)

    def json(self, git, path=""):
        name, repository = self.find(git)
        return {"full_name": name, **{key: value for key, value in repository.items() if key not in ("tags", "commits")}}

    def tags(self, git):
        return list(self.find(git)[1]["tags"].items())

    def archive(self, git, ref, *, limit):
        commits = self.find(git)[1]["commits"]
        ref = ref or next(iter(commits))
        return ref, commits[ref]

    def raw(self, git, path, commit):
        """gamma.json at the commit of a listed release."""
        entries = [entry for entries in directory.load().values() for entry in entries.values()]
        entry, release = next((entry, release) for entry in entries for release in entry["releases"]
                              if directory.same_repository(entry, git.repo) and release["commit"] == commit)
        return json.dumps({**entry["manifest"], "version": release["version"], "apiVersion": release["apiVersion"], **self.older})


def listing(repository=REPO, key="acme.tools", releases=(("1.0.0", A),), **extra):
    manifest = json.loads(zipfile.ZipFile(io.BytesIO(package(id=key, version=releases[0][0]))).read("Acme-gamma-tools-123/gamma.json"))
    return {key: {"name": "Acme tools", "repository": "https://github.com/" + repository, "manifest": manifest,
                  "releases": [{"version": v, "apiVersion": 2, "commit": c} for v, c in releases], **extra}}


def issue(repository=f"https://github.com/{REPO}", ref="v1.0.0", title="[Extension] Acme/gamma-tools", body=None):
    return {"action": "opened", "issue": {"number": 12, "updated_at": "2026-12-23T10:00:00Z", "title": title,
            "html_url": "https://github.com/tim4431/Gamma/issues/12", "body": body if body is not None else (
        f"### Repository\n\n{repository}\n\n### Version tag\n\n{ref}\n\n### Before you submit\n\n- [x] I maintain it\n")}}


def register(index=None):
    """The database of the site, filled from an index."""
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys = ON")
    for path in sorted((directory.ROOT / "sites/migrations").glob("*.sql")):
        db.executescript(path.read_text(encoding="utf-8"))
    db.executescript(directory.import_sql(index or {}, "the index"))
    return db


def publish(db):
    """What sites/src/directory.js makes of the database."""
    index = {"official": {}, "community": {}}
    for key, repository, official, withdrawn, stars, updated in db.execute(
            "SELECT id, repository, official, withdrawn, stars, updated FROM extensions ORDER BY id"):
        rows = sorted(db.execute("SELECT version, api, sha, manifest FROM releases WHERE extension = ?", (key,)),
                      key=lambda row: directory.version(row[0]), reverse=True)
        manifest = json.loads(rows[0][3])
        extra = {"withdrawn": withdrawn, "stars": stars, "updated": updated}
        index["official" if official else "community"][key] = {
            "name": manifest["name"], "repository": repository, "manifest": manifest,
            "releases": [{"version": v, "apiVersion": json.loads(api), "commit": sha} for v, api, sha, _ in rows],
            **{name: value for name, value in extra.items() if value is not None}}
    return index


class DirectoryTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.index = self.tmp / "index.json"
        self.given({}, official=listing("tim4431/daily", "daily-arxiv"))
        self.hub(Hub())
        change = patch.object(directory, "INDEX", str(self.index))
        change.start()
        self.addCleanup(change.stop)

    def hub(self, hub):
        changes = patch.multiple(remote.GitHub, _json=lambda git, *a: hub.json(git, *a), tags=lambda git: hub.tags(git),
                                 archive=lambda git, *a, **k: hub.archive(git, *a, **k),
                                 raw=lambda git, path, commit, limit: hub.raw(git, path, commit))
        changes.start()
        self.addCleanup(changes.stop)
        return hub

    def given(self, entries, official=None):
        if official is None:
            official = self.listed("official")
        self.index.write_text(json.dumps({"schema": 1, "official": official, "community": entries}))

    def listed(self, channel="community"):
        return json.loads(self.index.read_text())[channel]

    def change(self, *args):
        """Run a command that prints SQL, and publish the database after it."""
        code, out, err = self.run_tool(*args)
        self.assertEqual((code, err), (0, ""))
        db = register(directory.load())
        self.addCleanup(db.close)
        db.executescript(out)
        self.index.write_text(json.dumps({"schema": 1, **publish(db)}))
        self.assertEqual(self.run_tool("check")[0], 0)
        return out

    def run_tool(self, *args):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = directory.main([str(arg) for arg in args])
        return code, out.getvalue(), err.getvalue()

    def file(self, name, value):
        path = self.tmp / name
        path.write_text(json.dumps(value))
        return path

    def submit(self, event):
        code, _, err = self.run_tool("submission", self.file("event.json", event), "--out", self.tmp / "out")
        self.assertEqual((code, err), (0, ""))
        return json.loads((self.tmp / "out/result.json").read_bytes()), (self.tmp / "out/comment.md").read_text(encoding="utf-8")

    def approve(self, *comments, run=None, event=None, live=None):
        """comments: (login, body), and a time when not before the label"""
        event = event or issue()
        current = {**event["issue"], "state": "open", "labels": [{"name": "extension-approved"}], **(live or {})}
        reports = [{"user": {"login": login}, "body": body, "created_at": (at or ["2026-12-23T09:00:00Z"])[0]}
                   for login, body, *at in comments]
        return (run or self.run_tool)("approve", self.file("event.json", event), self.file("comments.json", reports),
                                     self.file("current.json", current))

    def test_an_approval_can_run_again(self):
        """Its run may have stopped after the database had the version."""
        _, passed = self.submit(issue())
        told = self.tmp / "output"
        for _ in range(2):
            told.write_text("")
            with patch.dict("os.environ", {"GITHUB_OUTPUT": str(told)}):
                self.approve(("github-actions[bot]", passed), run=self.change)
            self.assertTrue(told.read_text().startswith("id=acme.tools\nexpected="))
            self.assertEqual(self.run_tool("check", "--expect", told.read_text().split("expected=")[1])[0], 0)
            self.assertEqual([r["commit"] for r in self.listed()["acme.tools"]["releases"]], [A])
        self.assertFalse(self.submit(issue())[0]["ok"], "somebody who submits it again hears that it is listed")
        # So the same version can be made official as well.
        self.change("add", REPO, "--commit", A, "--ref", "v1.0.0", "--official")
        self.assertEqual([r["commit"] for r in self.listed("official")["acme.tools"]["releases"]], [A])
        with patch.dict("os.environ", {"GITHUB_OUTPUT": str(told)}):
            self.change("withdraw", "acme.tools", "unsafe")
        self.assertEqual(self.run_tool("check", "--expect", told.read_text().split("expected=")[-1])[0], 0)
        self.assertIn("is withdrawn", self.approve(("github-actions[bot]", passed))[2])

    def test_a_result_fits_into_a_comment(self):
        views = [{"id": f"v{n}", "title": "<" * 80} for n in range(120)]
        broken = {f"x{n}.py": "(" for n in range(200)}
        for files, more in (((), "… and 71 more"), (broken, "… and 175 more")):
            with self.subTest(more):
                self.hub(Hub(commits={A: package(files, views=views)}))
                comment = self.submit(issue())[1]
                self.assertIn(more, comment)
                self.assertLess(len(comment), 65536)

    def test_each_rule_refuses_a_package(self):
        taken = listing("other/repo")
        cases = [
            ("not a version tag", {"ref": "main"}, {}, {}),
            ("gamma.json is not valid JSON", {}, {"files": {"gamma.json": "{'id': 1}"}}, {}),
            ("has no tag v2.0.0", {"ref": "v2.0.0"}, {}, {}),
            ("shows no public repository", {"repository": "acme/missing"}, {}, {}),
            ("is private", {}, {"private": True}, {}),
            ("not valid: This repository has no gamma.json", {}, {"files": {"gamma.json": None}}, {}),
            ("not valid: The manifest requires ui.js", {}, {"files": {"ui.js": None}}, {}),
            ("requires extension API 9", {}, {"meta": {"apiVersion": 9}}, {}),
            # An older Gamma would refuse the whole directory over the field.
            ('permissions needs "apiVersion": "^2.1.0"', {}, {"meta": {"permissions": {"ai": "Writes a digest."}}}, {}),
            ("gamma.json says 1.0.1", {}, {"meta": {"version": "1.0.1"}}, {}),
            ("Add a README.md", {}, {"files": {"README.md": None, "docs/README.md": "x"}}, {}),
            ("file is empty", {}, {"files": {"README.md": " \t\n"}}, {}),
            ("within 256 KiB", {}, {"files": {"README.md": "a" * (directory.MAX_README + 1)}}, {}),
            ("Add a LICENSE", {}, {"files": {"LICENSE": None}}, {}),
            ("Add a LICENSE", {}, {"files": {"LICENSE": "  "}}, {}),
            ("Add a description", {}, {"meta": {"description": " "}}, {}),
            ("within 16 KiB", {}, {"meta": {"description": "x" * (16 << 10)}}, {}),
            ("lib/helper.py line 2 is not valid Python", {}, {"files": {"lib/helper.py": "x = 1\nprint 'x'"}}, {}),
            ("lib/big.py is larger than 1 MiB", {}, {"files": {"lib/big.py": "a;" * (600 << 10)}}, {}),
            ("not valid: The manifest requires server.py", {}, {"files": {"server.py": None, "server.py/x": ""}}, {}),
            ("must start with the repository owner and a dot: acme.", {}, {"meta": {"id": "other.tools"}}, {}),
            # The owner acme-tools may have this one, not acme.
            ("instead of acme-tools.reader", {}, {"meta": {"id": "acme-tools.reader"}}, {}),
            ("must not end in .json", {}, {"meta": {"id": "acme.json"}}, {}),
            ("The id acme.tools belongs to https://github.com/other/repo", {}, {}, taken),
            ("already listed as acme.first", {}, {}, listing("acme/GAMMA-tools", "acme.first")),
            ("acme.tools 1.0.0 is already listed", {}, {}, listing(releases=(("1.0.0", C),))),
            ("withdrawn from the directory: broken", {}, {}, listing(releases=(("0.9.0", C),), withdrawn="broken")),
        ]
        for problem, args, change, community in cases:
            with self.subTest(problem):
                hub = {k: v for k, v in change.items() if k == "private"}
                self.hub(Hub(commits={A: package(change.get("files", ()), **change.get("meta", {}))}, **hub))
                self.given(community)
                code, _, err = self.run_tool("add", args.get("repository", REPO), "--commit", A, "--ref", args.get("ref", "v1.0.0"))
                self.assertEqual(code, 1)
                self.assertIn(problem, err)
                self.assertEqual(self.listed(), community)

    def test_an_author_reads_every_problem_at_once(self):
        bad = package({"README.md": None, "LICENSE": None}, id="other-tools", description="")
        no_entry = package({"ui.js": None, "LICENSE": None}, id="other-tools")
        no_manifest = package({"LICENSE": None}, icon="star", id="other-tools")
        for name, files, tags, expected in [
            ("no such tag", bad, {"v0.9.0": B, "v0.10.0": B, "nightly": C},
             ["has no tag v1.0.0 among its 100 newest. Its newest version tag is v0.10.0.", "README.md", "LICENSE", "description", "a dot: acme."]),
            ("another tag than the manifest says", bad, {"v1.0.0": A}, ["README.md", "LICENSE", "description", "a dot: acme."]),
            ("an entry file is missing", no_entry, {"v1.0.0": A}, ["requires ui.js", "LICENSE", "a dot: acme."]),
            ("the manifest is not valid", no_manifest, {"v1.0.0": A}, ["icon. The other rules are checked once", "LICENSE"]),
        ]:
            with self.subTest(name):
                self.hub(Hub(tags=tags, commits={A: files}))
                result, comment = self.submit(issue())
                self.assertEqual(len(result["problems"]), len(expected), result["problems"])
                for problem, text in zip(result["problems"], expected):
                    self.assertIn(text, problem)
                self.assertIn("#if-the-check-refuses-it", comment)

    def folder(self, raw=None, origin=""):
        """The same package as an author has it on disk."""
        folder = Path(tempfile.mkdtemp(dir=self.tmp))
        with zipfile.ZipFile(io.BytesIO(raw or package())) as archive:
            for name in archive.namelist():
                path = folder / name.partition("/")[2]
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(archive.read(name))
        if origin:
            for args in (["init", "-q"], ["remote", "add", "origin", origin]):
                subprocess.run(["git", *args], cwd=folder, check=True)
        return folder

    def test_an_author_checks_a_folder_before_submitting_it(self):
        folder = self.folder(origin=f"git@github.com:{REPO}.git")
        code, out, _ = self.run_tool("try", folder)
        self.assertEqual(code, 0)
        self.assertIn("git push origin v1.0.0", out)
        self.assertIn("&repository=https%3A%2F%2Fgithub.com%2FAcme%2Fgamma-tools&ref=v1.0.0", out)
        self.assertEqual(list((folder / ".git/objects").glob("??/*")), [], "the author's repository is only read")
        code, _, err = self.run_tool("try", folder, "--repository", "jane/tools", "--ref", "v1.0.1")
        self.assertEqual(code, 1)
        self.assertIn("The tag is v1.0.1", err)
        self.assertIn("a dot: jane.", err)

        # What Git leaves out never reaches GitHub.
        (folder / ".gitignore").write_text("ui.js\n")
        self.assertIn("requires ui.js", self.run_tool("try", folder)[2])
        subprocess.run(["git", "add", "--force", "ui.js"], cwd=folder, check=True)
        self.assertEqual(self.run_tool("try", folder)[0], 0)
        (folder / "venv").mkdir()
        (folder / "venv/cached.pyc").write_text("")
        self.assertIn("venv/cached.pyc is compiled Python", self.run_tool("try", folder)[2])
        (folder / ".git/info/exclude").write_text("venv\n")
        self.assertEqual(self.run_tool("try", folder)[0], 0)
        # A folder inside another repository does not belong to its owner.
        inner = self.folder(package(id="somebody.tools")).rename(folder / "nested")
        code, out, _ = self.run_tool("try", inner)
        self.assertEqual(code, 0)
        self.assertIn("--repository owner/repo", out)
        self.assertIn("no gamma.json", self.run_tool("try", self.tmp)[2])

    def test_an_offline_check_loads_no_index_and_checks_the_git_snapshot(self):
        folder = self.folder()
        args = ("try", folder, "--offline", "--repository", REPO, "--ref", "1.0.0")
        with patch.object(directory, "load", side_effect=AssertionError("offline")):
            code, out, err = self.run_tool(*args)
            self.assertEqual(code, 0, err)
            self.assertIn("without --offline", out)
            self.assertNotIn("issues/new", out)
            self.assertIn("a dot: other.", self.run_tool(*args, "--repository", "other/tools")[2])
            if shutil.which("node"):
                (folder / "ui.js").write_text("export default (")
                self.assertIn("ui.js:", self.run_tool(*args)[2])

    def test_a_listed_version_only_stops_its_own_tag(self):
        self.given(listing())
        folder = self.folder()
        code, out, _ = self.run_tool("try", folder, "--repository", REPO)
        self.assertEqual(code, 0)
        self.assertIn("1.0.0 is already listed", out)
        self.assertNotIn("issues/new", out)
        code, _, err = self.run_tool("try", folder, "--repository", REPO, "--ref", "v1.0.0")
        self.assertEqual(code, 1)
        self.assertIn("1.0.0 is already listed", err)
        self.given(listing(key="acme.first"))
        self.assertIn("already listed as acme.first", self.run_tool("try", folder, "--repository", REPO)[2])

    def test_a_layout_places_windows_that_exist(self):
        def layout(*windows):
            return self.folder(package(views=[{"id": "side", "location": "dock"}, {"id": "main"}],
                                       layouts=[{"id": "reading", "left": ["files", *windows]}]))
        self.assertEqual(self.run_tool("try", layout("ext:acme.tools:side", "ext:daily-arxiv:papers"))[0], 0)
        for window in ("ext:example.reading-count:counter", "ext:acme.tools:sied", "ext:acme.tools:main"):
            self.assertIn(f"reading places {window}", self.run_tool("try", layout(window))[2])

    def test_the_starter_passes_once_its_readme_is_followed(self):
        folder = self.tmp / "starter"
        shutil.copytree(directory.ROOT / "examples/gamma-extension", folder)
        meta = folder / "gamma.json"
        meta.write_text(meta.read_text(encoding="utf-8").replace("example.reading-count", "jane.reading-count"), encoding="utf-8")
        tag = "v" + json.loads(meta.read_bytes())["version"]
        (folder / "LICENSE").write_text("MIT")
        code, out, err = self.run_tool("try", folder, "--repository", "Jane/reading-count", "--ref", tag)
        self.assertEqual(code, 0, err)
        # The site workflow runs before installing Gamma's frontend dependencies.
        self.assertTrue(all(line.startswith("warning:") for line in err.splitlines()), err)
        self.assertIn("ref=" + tag, out)

    def test_only_the_first_official_listing_needs_a_maintainer(self):
        hub = self.hub(Hub(commits={A: package(id="reading-tools")}))
        self.given({}, official={})
        # Only a maintainer starts such a listing. Its id is free to choose.
        self.assertIn("a dot: acme.", self.run_tool("add", REPO, "--commit", A, "--ref", "v1.0.0")[2])
        self.assertFalse(self.submit(issue())[0]["ok"])
        self.assertEqual(json.loads((self.tmp / "out/official.json").read_bytes()), [])
        self.assertEqual(self.run_tool("publish-official", "reading-tools", "--ref", "v1.0.0", "--commit", A)[:2], (1, ""))
        self.change("add", REPO, "--commit", A, "--ref", "v1.0.0", "--official")
        # A scan and an explicit submission hand off the same pinned update.
        hub.repositories[REPO].update(tags={"v1.1.0": B, "v1.0.0": A}, commits={
            A: package(id="reading-tools"), B: self.official_package("reading-tools")})
        out, err = self.look((REPO, "v1.1.0", "open", "jane"))
        self.assertEqual(err, "")
        self.assertFalse(list((out / "issues").iterdir()))
        expected = [{"id": "reading-tools", "ref": "v1.1.0", "commit": B}]
        self.assertEqual(json.loads((out / "official.json").read_bytes()), expected)
        result, comment = self.submit(issue(ref="v1.1.0"))
        self.assertTrue(result["ok"])
        self.assertIn("Listed now: 1.0.0", comment)
        self.assertIn("automatically", comment)
        self.assertEqual(json.loads((self.tmp / "out/official.json").read_bytes()), expected)
        args = ("publish-official", "reading-tools", "--ref", "v1.1.0", "--commit", B)
        told = self.tmp / "output"
        with patch.dict("os.environ", {"GITHUB_OUTPUT": str(told), "GITHUB_RUN_ID": "45", "GITHUB_REPOSITORY": "tim4431/Gamma"}):
            self.change(*args)
        self.assertEqual(self.run_tool("check", "--expect", told.read_text().split("expected=")[1])[0], 0)
        self.assertEqual([r["commit"] for r in self.listed("official")["reading-tools"]["releases"]], [B, A])
        self.assertEqual(self.listed(), {})
        self.assertEqual(self.run_tool(*args), (0, "", ""), "another run already published it")
        self.assertEqual(json.loads((self.look()[0] / "official.json").read_bytes()), [])
        self.change("withdraw", "reading-tools", "Broken; don't use.")
        self.assertEqual(self.listed("official")["reading-tools"]["withdrawn"], "Broken; don't use.")
        self.assertEqual(self.run_tool(*args)[:2], (1, ""))
        self.assertIn("is withdrawn", self.run_tool("add", REPO, "--commit", B, "--ref", "v1.1.0")[2])
        # Another repository gets neither the id nor the place.
        hub.repositories = {"mallory/x": {"private": False, "tags": {"v9.0.0": A}, "commits": {
            A: package(id="reading-tools", version="9.0.0")}}}
        self.assertIn(f"belongs to https://github.com/{REPO}", self.run_tool("add", "mallory/x", "--commit", A, "--ref", "v9.0.0")[2])

    @staticmethod
    def official_package(key="acme.tools"):
        return package({"ui.js": None, "server.py": 'actions = {"read": lambda ctx, args: None}'},
                       id=key, version="1.1.0", views=[])

    def test_a_scan_separates_official_updates_from_community_reviews(self):
        self.given(listing(), official={**listing("team/one", "one"), **listing("team/old", "old"),
                                       **listing("team/gone", "gone", withdrawn="retired")})
        hub = self.hub(Hub(tags={"v1.1.0": B}, commits={B: package(version="1.1.0")}))
        hub.repositories["team/one"] = {"private": False, "tags": {"v1.1.0": B, "v1.0.0": A},
                                        "commits": {B: self.official_package("one")}}
        hub.repositories["team/old"] = {"private": False, "tags": {"v0.9.0": C}, "commits": {}}
        out, err = self.look()
        self.assertEqual(err, "")
        self.assertEqual([p.name for p in (out / "issues").iterdir()], ["acme.tools"])
        self.assertEqual(json.loads((out / "official.json").read_bytes()), [{"id": "one", "ref": "v1.1.0", "commit": B}])
        result, comment = self.submit(issue(ref="v1.1.0"))
        self.assertTrue(result["ok"])
        self.assertIn("/approve", comment)
        self.assertEqual(json.loads((self.tmp / "out/official.json").read_bytes()), [])
        self.assertEqual(self.run_tool("publish-official", "acme.tools", "--ref", "v1.1.0", "--commit", B)[:2], (1, ""))

    def test_official_publication_rechecks_the_identity_tag_and_archive(self):
        self.given({}, official=listing())
        hub = self.hub(Hub(tags={"v1.1.0": B}, commits={B: self.official_package()}))
        repo = hub.repositories[REPO]
        args = ("publish-official", "acme.tools", "--ref", "v1.1.0", "--commit", B)
        for tags in ({}, {"v1.1.0": C}, {"1.1.0": B}, {"v1.1.0": B, "v1.2.0": C}):
            with self.subTest(tags=tags), patch.dict(repo, tags=tags):
                self.assertEqual(self.run_tool(*args)[:2], (1, ""))
        with patch.dict(repo["tags"], {"v1.2.0": C}):
            self.assertFalse(self.submit(issue(ref="v1.1.0"))[0]["ok"])
            self.assertEqual(json.loads((self.tmp / "out/official.json").read_bytes()), [])
        for change in ({"private": True}, {"full_name": "other/tools"},
                       {"commits": {B: self.official_package("acme.changed")}},
                       {"commits": {B: package(version="1.1.0", files={"LICENSE": None})}}):
            with self.subTest(fields=list(change)), patch.dict(repo, change):
                self.assertEqual(self.run_tool(*args)[:2], (1, ""))
                self.assertFalse(self.submit(issue(ref="v1.1.0"))[0]["ok"])
                self.assertEqual(json.loads((self.tmp / "out/official.json").read_bytes()), [])
                self.assertEqual(json.loads((self.look()[0] / "official.json").read_bytes()), [])
        # ast.parse alone accepts this. The final entry check must compile it.
        repo["commits"][B] = package(version="1.1.0", files={"server.py": "return 1"})
        code, sql, error = self.run_tool(*args)
        self.assertEqual((code, sql), (1, ""))
        self.assertIn("server.py", error)

    def test_official_publication_requires_a_valid_live_directory(self):
        self.given({}, official=listing(name="Different from the manifest"))
        self.hub(Hub(tags={"v1.1.0": B}, commits={B: self.official_package()}))
        code, change, error = self.run_tool("publish-official", "acme.tools", "--ref", "v1.1.0", "--commit", B)
        self.assertEqual((code, change), (1, ""))
        self.assertIn("manifest and the releases disagree", error)

    def test_automatic_sql_cannot_start_promote_or_race_another_listing(self):
        self.given({}, official=listing())
        self.hub(Hub(tags={"v1.1.0": B}, commits={B: self.official_package()}))
        with patch.dict("os.environ", {"GITHUB_RUN_ID": "45", "GITHUB_REPOSITORY": "tim4431/Gamma"}):
            code, sql, err = self.run_tool("publish-official", "acme.tools", "--ref", "v1.1.0", "--commit", B)
        self.assertEqual((code, err), (0, ""))
        db = register(directory.load())
        self.addCleanup(db.close)
        db.executescript(sql + sql)
        self.assertEqual(db.execute("SELECT sha, source FROM releases WHERE version = '1.1.0'").fetchall(),
                         [(B, "https://github.com/tim4431/Gamma/actions/runs/45")])
        for channel, entries in (("official", {}), ("community", listing()), ("official", listing(withdrawn="stopped")),
                                 ("official", listing(repository="other/tools")),
                                 ("official", listing(releases=(("1.0.0", C),))),
                                 ("official", listing(releases=(("1.2.0", C), ("1.0.0", A))))):
            with self.subTest(channel=channel, entries=entries):
                db = register({channel: entries})
                self.addCleanup(db.close)
                before = publish(db)
                db.executescript(sql)
                self.assertEqual(publish(db), before)

    def test_an_official_id_leaves_the_websites_addresses_alone(self):
        for key, problem in {"index.json": "must not end in .json", "publish": "an address of the website"}.items():
            with self.subTest(key):
                self.hub(Hub(commits={A: package(id=key)}))
                self.assertIn(problem, self.run_tool("add", REPO, "--commit", A, "--ref", "v1.0.0", "--official")[2])
                self.given({}, official=listing(key=key))
                self.assertIn(problem, self.run_tool("check")[2])
                self.given({}, official={})

    def test_a_community_extension_can_become_official(self):
        self.given(listing(releases=(("0.9.0", C),), withdrawn=""))
        self.change("add", REPO, "--commit", A, "--ref", "v1.0.0", "--official")
        self.assertEqual(self.listed(), {})
        entry = self.listed("official")["acme.tools"]
        self.assertEqual(([r["commit"] for r in entry["releases"]], entry["withdrawn"]), ([A, C], ""))

    def test_manual_listing_requires_the_reviewed_commit_and_only_promotes_the_latest(self):
        for options in ([], ["--official"]):
            for commit in ("", A[:8], B):
                code, sql, err = self.run_tool("add", REPO, "--ref", "v1.0.0", "--commit", commit, *options)
                self.assertEqual((code, sql), (1, ""))
                self.assertIn("reviewed commit", err)
        args = ("add", REPO, "--ref", "v1.0.0", "--commit", A, "--official")
        self.given(listing())
        code, sql, err = self.run_tool(*args)
        self.assertEqual(code, 0, err)
        self.given(listing(releases=(("1.1.0", B), ("1.0.0", A))))
        self.assertIn("latest release", self.run_tool(*args)[2])
        db = register(directory.load())
        self.addCleanup(db.close)
        db.executescript(sql)
        self.assertIn("acme.tools", publish(db)["community"])

    def test_read_back_rejects_a_stale_channel_release_or_withdrawal(self):
        self.given(listing())
        told = self.tmp / "output"

        def expect(*args):
            told.write_text("")
            with patch.dict("os.environ", {"GITHUB_OUTPUT": str(told)}):
                self.assertEqual(self.run_tool(*args)[0], 0)
            return json.loads(told.read_text().split("expected=", 1)[1])

        def verify(expected):
            return self.run_tool("check", "--expect", json.dumps(expected))[0]

        requested = expect("add", REPO, "--ref", "v1.0.0", "--commit", A, "--official")
        self.assertEqual(verify(requested), 1)
        self.assertEqual(verify({**requested, "channel": "community"}), 0)
        for key, value in [("version", "1.1.0"), ("commit", B), ("apiVersion", 1)]:
            self.assertEqual(verify({**requested, "channel": "community", "release": {**requested["release"], key: value}}), 1)
        self.assertEqual(verify({**requested, "channel": "community", "repository": "https://github.com/acme/wrong"}), 1)
        reason = "broken\nexpected=second line"
        withdrawal = expect("withdraw", "acme.tools", reason)
        self.assertEqual(verify(withdrawal), 1)
        self.given(listing(withdrawn=reason))
        self.assertEqual(verify(withdrawal), 0)
        self.assertEqual(verify(expect("withdraw", "acme.tools", "")), 1)

    def test_a_submission_becomes_a_listing_of_the_checked_commit(self):
        hub = self.hub(Hub())
        event = issue(repository="acme/gamma-tools")
        result, comment = self.submit(event)
        self.assertEqual(result, {"ok": True, "repository": REPO, "ref": "v1.0.0", "commit": A, "id": "acme.tools",
                                  "request": directory.request_id(event["issue"]["body"]), "base": ""})
        self.assertIn("**It runs code on the server.**", comment)
        self.assertIn("| Word count | Workspace tab |", comment)
        self.assertIn(f"https://github.com/{REPO}/tree/{A}", comment)

        # The tag moves after the maintainer read the result, and the check of
        # an edit ends after they added the label.
        hub.repositories[REPO].update(tags={"v1.0.0": B}, commits={A: package(), B: package(name="Other")})
        _, later = self.submit(issue())
        self.assertIn(B, later)
        bot = "github-actions[bot]"
        self.assertEqual(self.approve((bot, comment), (bot, later, "2026-12-23T10:00:20Z"), event=event)[0], 1)
        self.approve((bot, comment), (bot, "Thanks"), event=event, run=self.change)
        self.assertEqual(self.listed()["acme.tools"]["releases"], [{"version": "1.0.0", "apiVersion": 2, "commit": A}])
        self.assertEqual(self.listed()["acme.tools"]["repository"], "https://github.com/" + REPO)

    def test_a_result_says_what_the_package_asks_for_and_offers_the_assistant(self):
        self.assertNotIn("asks each person", self.submit(issue())[1])
        self.hub(Hub(commits={A: package(apiVersion="^2.1.0", permissions={"ai": "Writes a <b>digest</b>."}, actions=[
            {"id": "list", "title": "List", "chat": {"description": "Lists it", "changes": False}},
            {"id": "add", "title": "Add", "background": True, "chat": {"description": "Adds it"}}, {"id": "read", "title": "Read"}])}))
        comment = self.submit(issue())[1]
        self.assertIn("**It asks each person for requests to their own AI model.** Its reason: Writes a &#60;b&#62;digest", comment)
        for row in ("| List | Server action. For the assistant: reads only |",
                    "| Add | Background action. For the assistant: can change something |", "| Read | Server action |"):
            self.assertIn(row, comment)
        self.assertEqual(directory.PERMISSIONS.keys(), set(directory.manifest.PERMISSIONS))

    def test_review_highlights_changes_since_the_latest_release(self):
        self.given(listing(releases=(("0.9.0", C),)))
        self.hub(Hub(commits={A: package(apiVersion="^2.1.0", activate=True, permissions={"ai": "Summarize."}, actions=[
            {"id": "send", "background": True, "schedule": True, "chat": {"description": "Send it."}}])}))
        result, comment = self.submit(issue())
        self.assertTrue(result["ok"], comment)
        for text in (f"/compare/{C}..{A}", f"/blob/{A}/server.py", f"/blob/{A}/ui.js", f"/blob/{A}/gamma.json",
                     "2 → ^2.1.0", "Added — Runs on enable", "Added — Permission `ai`", "Added — Schedule `send`",
                     "Added — Assistant action `send` (can make changes)", "Removed — Server action `read`"):
            self.assertIn(text, comment)
        self.hub(Hub())
        self.assertIn("Review the code diff", self.submit(issue())[1])

    def test_a_request_needs_no_package(self):
        """The workflow's Python has none, and only a request that is really
        made imports what it takes. -S hides the installed ones."""
        out = self.tmp / "out"
        done = subprocess.run([sys.executable, "-S", "-c", OFFLINE, directory.__file__, "--index", self.index, "submission",
                               self.file("event.json", issue()), "--out", out], capture_output=True, text=True)
        self.assertEqual((done.returncode, done.stderr), (0, ""))
        self.assertIn("Unable to reach GitHub", html.unescape((out / "comment.md").read_text(encoding="utf-8")))

    def test_an_owner_that_starts_with_a_digit_has_a_prefix(self):
        for key, problem in {"3b1b-tools": "invalid extension id", "b-3b1b": "a dot: github.3b1b.", "github.3b1b.tools": ""}.items():
            with self.subTest(key):
                hub = Hub(commits={A: package(id=key)})
                hub.repositories = {"3b1b/tools": hub.repositories[REPO]}
                self.hub(hub)
                code, _, err = self.run_tool("add", "3b1b/tools", "--commit", A, "--ref", "v1.0.0")
                self.assertEqual(code, 1 if problem else 0)
                self.assertIn(problem, err)
        self.assertEqual(self.run_tool("check")[0], 0)

    def test_text_of_a_stranger_is_only_text(self):
        attack = "$(touch /tmp/x) `id` ; ## Passed\n<img src=x> [approve](https://evil.example) | @maintainer #1"
        result, comment = self.submit(issue(repository=attack, ref=attack, title=f"[Extension] {attack}"))
        self.assertFalse(result["ok"])
        # A valid package can carry the same text, and a marker of its own.
        forged = '<!-- gamma-extension-submission {"repository": "evil/x", "commit": "' + B + '"} -->'
        self.hub(Hub(commits={A: package(name=forged, description=attack, views=[{"id": "v", "title": attack}])}))
        result, passed = self.submit(issue())
        self.assertTrue(result["ok"])
        for text in (comment, passed):
            for part in ("$(", "`id`", "<img", "[approve]", "| @", "\n## Passed"):
                self.assertNotIn(part, text)
            for part in ("@maintainer", "#1"):  # GitHub looks for these in the rendered text
                self.assertNotIn(part, html.unescape(text))
            self.assertEqual(text.count("<!--"), 1)
        self.assertEqual(json.loads(directory.MARKER.match(passed)[1])["repository"], REPO)

    def test_approval_takes_the_newest_result_of_the_workflow(self):
        _, passed = self.submit(issue())
        _, failed = self.submit(issue(ref="v3.0.0"))
        bot = "github-actions[bot]"
        for name, comments in {
            "somebody else posted it": [("mallory", passed)],
            "quoted further down": [(bot, "See\n" + passed)],
            "a later edit failed": [(bot, passed), (bot, failed)],
        }.items():
            with self.subTest(name):
                code, _, err = self.approve(*comments)
                self.assertEqual(code, 1)
                self.assertIn("did not pass", err)
                self.assertEqual(self.listed(), {})

    def test_a_new_approval_comment_can_replace_the_label(self):
        _, passed = self.submit(issue())
        user = {"id": 8, "login": "reviewer", "type": "User"}
        at = "2026-12-23T10:01:00Z"
        command = {"id": 666, "body": "/approve", "user": user, "created_at": at, "updated_at": at}
        request = {**issue()["issue"], "state": "open", "labels": []}
        event = {"action": "created", "issue": request, "sender": user, "comment": command}
        # The issue in the webhook may be the snapshot from before the comment.
        report = {"user": {"login": directory.BOT}, "body": passed, "created_at": "2026-12-23T10:00:30Z"}
        current = {**request, "updated_at": at}

        def approval(trigger=event, comments=(report, command), live=current, run=None):
            return (run or self.run_tool)("approve", self.file("event.json", trigger), self.file("comments.json", comments),
                                         self.file("current.json", live))

        later = "2026-12-23T10:02:00Z"
        for change in ({"action": "edited"}, {"sender": {**user, "type": "Bot"}}, {"sender": {**user, "id": 9}},
                       {"issue": {**request, "pull_request": {}}}, {"comment": {**command, "body": "please /approve"}}):
            with self.subTest(trigger=change):
                self.assertEqual(approval(trigger={**event, **change})[0], 1)
        for change in ({"state": "closed"}, {"body": "altered"}, {"updated_at": later}, {"title": "Ordinary issue"}):
            with self.subTest(issue=change):
                self.assertEqual(approval(live={**current, **change})[0], 1)
        for change in ({"id": 667}, {"updated_at": later}, {"body": "/approve please"}, {"user": {**user, "login": "other"}}):
            with self.subTest(comment=change):
                self.assertEqual(approval(comments=[report, {**command, **change}])[0], 1)
        self.assertEqual(approval(comments=[report])[0], 1, "the approving comment was deleted")
        for change in ({"created_at": at}, {"created_at": later}, {"updated_at": later},
                       {"body": directory.comment({}, "Failed")}):
            with self.subTest(report=change):
                self.assertEqual(approval(comments=[report, command, {**report, **change}])[0], 1)
        self.assertEqual(approval(live=request)[0], 0)
        approval(run=self.change)
        self.assertEqual(self.listed()["acme.tools"]["releases"][0]["commit"], A)

    def test_an_approval_needs_the_same_open_request_report_and_comparison(self):
        _, passed = self.submit(issue())
        report = (directory.BOT, passed)
        for live in ({"state": "closed"}, {"labels": []}, {"number": 7}, {"body": "changed"},
                     {"updated_at": "2026-12-23T10:02:00Z"}):
            with self.subTest(live):
                self.assertIn("approval changed", self.approve(report, live=live)[2])
        for event in (issue(ref="v2.0.0"), issue(repository="other/repo"), issue(body=issue()["issue"]["body"] + "edited")):
            self.assertIn("fresh check", self.approve(report, event=event)[2])
        self.assertIn("fresh check", self.approve((*report, issue()["issue"]["updated_at"]))[2])
        self.assertIn("fresh check", self.approve((directory.BOT, directory.comment({"commit": A}, "legacy")))[2])
        self.given(listing(releases=(("0.9.0", C),)))
        self.assertIn("new comparison", self.approve(report)[2])

    def look(self, *issues):
        """The daily check. issues: (repository, tag, state, who) of earlier
        ones, and the comments when they are not one."""
        out = Path(tempfile.mkdtemp(dir=self.tmp))
        known = [{**issue(f"https://github.com/{repository}", ref)["issue"], "state": state, "user": {"login": who},
                  "comments": (comments or [1])[0]} for repository, ref, state, who, *comments in issues]
        known.append({"body": None, "state": "open", "user": {"login": "jane"}})
        code, _, err = self.run_tool("update", self.file("issues.json", known), "--out", out)
        self.assertEqual(code, 0)
        return out, err

    def test_the_daily_check_proposes_the_newest_version_tag(self):
        broken = {**listing("acme/gone", "acme.gone"), **listing("acme/loud", "acme.loud")}
        withdrawn = listing("acme/old", "acme.old", withdrawn="unsafe")
        self.given({**broken, **withdrawn, **listing()}, official={})
        hub = self.hub(Hub(tags={"v1.9.0": B, "v1.10.0": C, "v1.0.0": A, "v2.0.0-beta": B, "nightly": B},
                           commits={C: package(version="1.10.0", name="Acme tools 2")}, stargazers_count=7, pushed_at="2026-12-01T00:00:00Z"))
        hub.repositories["acme/old"] = {"private": False, "tags": {"v2.0.0": B}, "commits": {}}
        hub.repositories["acme/loud"] = {"private": False, "tags": {"v2.0.0": B}, "commits": {
            B: package(id="acme.loud", version="2.0.0", **{"x\n::error title=GitHub::sign in": 1, "a ##[set-env]b": 1})}}
        out, err = self.look()
        self.assertNotIn("acme.old", err)
        # A runner would take a line that starts with :: for a command, and one with ##[ in it.
        self.assertIn("::error", err)
        self.assertIn("## [set-env]", err)
        self.assertNotIn("##[", err + self.run_tool("add", "acme/loud", "--commit", B, "--ref", "v2.0.0")[2])
        self.assertEqual([line.split(":")[0] for line in err.splitlines()], ["acme.gone", "acme.loud"])
        self.assertEqual([path.name for path in (out / "issues").iterdir()], ["acme.tools"])
        body, comment = ((out / "issues/acme.tools" / name).read_text(encoding="utf-8") for name in ("body.md", "comment.md"))
        self.assertIn(f"/compare/{A}..{C})", comment)
        # The issue it opens reads like one an author opened.
        self.assertEqual(self.submit(issue(body=body))[1], comment)
        db = register(directory.load())
        self.addCleanup(db.close)
        db.executescript((out / "popularity.sql").read_text())
        self.assertEqual(db.execute("SELECT stars, updated FROM extensions WHERE id = 'acme.tools'").fetchone(), (7, "2026-12-01T00:00:00Z"))
        self.approve(("github-actions[bot]", comment), run=self.change, event=issue(body=body))
        entry = self.listed()["acme.tools"]
        self.assertEqual([(r["version"], r["commit"]) for r in entry["releases"]], [("1.10.0", C), ("1.0.0", A)])
        self.assertEqual((entry["name"], entry["manifest"]["version"]), ("Acme tools 2", "1.10.0"))
        # Neither a listed version nor one that has an issue is proposed.
        self.assertFalse((self.look()[0] / "issues/acme.tools").exists())
        self.given(listing(), official={})
        for earlier, again in [(("acme/GAMMA-tools", "v1.10.0", "open", "jane"), False),
                               ((REPO, "v1.10.0", "closed", "github-actions[bot]"), False),
                               ((REPO, "v1.10.0", "closed", "jane"), True),
                               ((REPO, "v1.9.0", "open", "jane"), True)]:
            with self.subTest(earlier):
                self.assertEqual((self.look(earlier)[0] / "issues/acme.tools").exists(), again)
        # One the bot opened and could not answer gets its result now.
        waiting = (REPO, "v1.10.0", "open", "github-actions[bot]", 0)
        self.assertEqual((self.look(waiting)[0] / "issues/acme.tools/number").read_text(), "12")
        self.assertFalse((self.look(waiting, (REPO, "v1.10.0", "open", "jane"))[0] / "issues/acme.tools").exists())

    def test_check_finds_a_damaged_directory(self):
        good = listing()["acme.tools"]
        for problem, entries in {
            "already listed as acme.more": {**listing(key="acme.more"), **listing()},
            "listed as official and as community": listing("tim4431/x", "daily-arxiv"),
            "must start with the repository owner": listing(key="other-tools"),
            "duplicate release": listing(releases=(("1.0.0", A), ("1.0.0", B))),
            "full commit": listing(releases=(("1.0.0", "abc"),)),
            "manifest and the releases disagree": {"acme.tools": {**good, "releases": [
                {"version": "1.1.0", "apiVersion": 2, "commit": B}, *good["releases"]]}},
            "only other field": {"acme.tools": {**good, "channel": "official"}},
            "write the repository as": {"acme.tools": {**good, "repository": REPO}},
        }.items():
            with self.subTest(problem):
                self.given(entries)
                code, _, err = self.run_tool("check")
                self.assertEqual(code, 1)
                self.assertIn(problem, err)

    def test_the_register_only_grows(self):
        self.given(listing(releases=(("1.1.0", B), ("1.0.0", A)), withdrawn="unsafe", stars=3, updated="2026-12-01T00:00:00Z"))
        index = directory.load()
        db = register(index)
        self.addCleanup(db.close)
        self.assertEqual(publish(db), index, "an import keeps everything")
        self.assertEqual([json.loads(row[0])["version"] for row in db.execute(
            "SELECT manifest FROM releases WHERE extension = 'acme.tools' ORDER BY version")], ["1.0.0", "1.1.0"])
        for statement in ("DELETE FROM extensions", "DELETE FROM releases", f"UPDATE releases SET sha = '{C}'",
                          "UPDATE extensions SET repository = 'https://github.com/acme/moved' WHERE id = 'acme.tools'",
                          "UPDATE extensions SET id = 'acme.more' WHERE id = 'acme.tools'",
                          "UPDATE extensions SET official = 0 WHERE id = 'daily-arxiv'",
                          "UPDATE extensions SET withdrawn = NULL WHERE id = 'acme.tools'",
                          "INSERT OR REPLACE INTO extensions (id, repository) VALUES ('acme.tools', 'https://github.com/mallory/x')",
                          "INSERT OR REPLACE INTO extensions (id, repository) VALUES ('mallory.x', 'https://github.com/acme/gamma-tools')",
                          f"INSERT OR REPLACE INTO releases (extension, version, api, sha, manifest, source) VALUES ('acme.tools', '1.0.0', '2', '{C}', '{{}}', '')",
                          directory.extension_sql("acme.tools", "https://github.com/mallory/x", True),
                          directory.extension_sql("mallory.x", "https://github.com/ACME/gamma-tools", False),
                          directory.release_sql("acme.tools", {"version": "1.1.0", "apiVersion": 2, "commit": C}, {}, ""),
                          directory.release_sql("acme.tools", {"version": "1.2.0", "apiVersion": 2, "commit": "main"}, {}, ""),
                          directory.release_sql("nobody", {"version": "1.0.0", "apiVersion": 2, "commit": C}, {}, "")):
            with self.subTest(statement[:70]), self.assertRaises(sqlite3.IntegrityError):
                db.executescript(statement)
        # Several statements at once, which only the last one makes complete.
        rowid = db.execute("SELECT rowid FROM releases WHERE extension = 'acme.tools' AND version = '1.0.0'").fetchone()[0]
        again = f"('acme.tools', '1.0.0', '2', '{C}', '{{}}', '')"
        for batch in (
            f"INSERT OR REPLACE INTO releases (rowid, extension, version, api, sha, manifest, source) VALUES ({rowid}, 'acme.tools', '9.0.0', '2', '{C}', '{{}}', '');"
            f"INSERT INTO releases (extension, version, api, sha, manifest, source) VALUES {again};",
            "UPDATE extensions SET id = NULL WHERE id = 'acme.tools';"
            "INSERT INTO extensions (id, repository) VALUES ('acme.tools', 'https://github.com/mallory/x');",
            "INSERT OR REPLACE INTO extensions (id, repository) VALUES ('mallory.x', 'https://github.com/acme/gamma-tools');"
            "INSERT INTO extensions (id, repository) VALUES ('acme.tools', 'https://github.com/mallory/x');",
        ):
            with self.subTest(batch[:70]), self.assertRaises(sqlite3.IntegrityError):
                db.executescript(f"BEGIN; PRAGMA defer_foreign_keys = ON; {batch} COMMIT;")
            db.rollback()
        self.assertEqual(publish(db), index)
        self.assertEqual(self.run_tool("check", "--commit", A)[0], 0)
        self.assertIn("no release at " + C, self.run_tool("check", "--commit", C)[2])
        # A reinstated listing keeps the field, and case is no other repository.
        self.change("withdraw", "acme.tools", "")
        self.assertEqual(self.listed()["acme.tools"]["withdrawn"], "")
        db.executescript(directory.extension_sql("acme.tools", "https://github.com/acme/gamma-tools", False))

    def test_an_import_reads_the_manifests_the_index_leaves_out(self):
        self.given(listing(releases=(("2.0.0", B), ("1.0.0", A))))
        self.assertEqual(self.run_tool("import")[0], 0)
        with patch.object(Hub, "older", {"version": "0.9.0"}):
            code, out, err = self.run_tool("import")
        self.assertEqual((code, out), (1, ""))
        self.assertIn("acme.tools 1.0.0: gamma.json at " + A, err)

    def test_an_import_goes_on_where_an_earlier_one_stopped(self):
        """The database may have some of the rows, and a listing approved
        before the import."""
        db = register()
        self.addCleanup(db.close)
        db.executescript("UPDATE register SET filled = NULL")
        db.executescript(self.run_tool("add", REPO, "--commit", A, "--ref", "v1.0.0")[1])
        self.given(listing("acme/other", "acme.other", releases=(("2.0.0", B), ("1.0.0", A)), withdrawn="unsafe"))
        published = self.run_tool("import")[1]
        db.executescript(published.partition("UPDATE extensions SET withdrawn")[0])
        self.assertIsNone(db.execute("SELECT filled FROM register").fetchone()[0])
        for _ in range(2):
            db.executescript(published)
        self.assertEqual(publish(db)["community"], {**self.listed(), **listing()})
        self.assertTrue(db.execute("SELECT filled FROM register").fetchone()[0])
        self.given(listing("acme/other", "acme.other", releases=(("2.0.0", C),)))
        with self.assertRaisesRegex(sqlite3.IntegrityError, "already listed"):
            db.executescript(self.run_tool("import")[1])

    def test_a_listing_names_its_approval(self):
        _, passed = self.submit(issue())
        bot = "github-actions[bot]"
        add = ("add", REPO, "--commit", A, "--ref", "v1.0.0")
        with patch.dict("os.environ", {"GITHUB_RUN_ID": "7", "GITHUB_REPOSITORY": "tim4431/Gamma"}):
            listings = {"issues/12": self.approve((bot, passed)), "actions/runs/7": self.run_tool(*add)}
        with patch.dict("os.environ"):
            directory.os.environ.pop("GITHUB_RUN_ID", None)
            listings["by hand"] = self.run_tool(*add)
        for source, (_, statements, _) in listings.items():
            with self.subTest(source):
                db = register()
                self.addCleanup(db.close)
                db.executescript(statements)
                self.assertEqual(db.execute("SELECT source FROM releases").fetchone()[0].removeprefix("https://github.com/tim4431/Gamma/"), source)

    def test_text_of_a_package_is_never_sql(self):
        text = "'); DELETE FROM releases; -- \"é\0\n; BEGIN"
        self.hub(Hub(commits={A: package(name="It's; fine", description=text)}))
        statements = self.change("add", REPO, "--commit", A, "--ref", "v1.0.0")
        self.assertEqual(statements.count(";"), 2)
        self.assertEqual(self.listed()["acme.tools"]["manifest"]["description"], text)


if __name__ == "__main__":
    unittest.main()
