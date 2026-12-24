"""The extension directory's rules, on packages built in memory. Nothing here
reaches GitHub: the three calls the tool makes answer from HUB."""

import contextlib
import html
import io
import json
import shutil
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

import extension_directory as directory
from gamma.github_sync import remote

A, B, C = "a" * 40, "b" * 40, "c" * 40
REPO = "Acme/gamma-tools"


def package(files=(), **meta):
    """A valid package as GitHub archives it. None leaves a file out."""
    manifest = {"id": "acme-tools", "name": "Acme tools", "version": "1.0.0", "apiVersion": 2,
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
    """repositories: name → {"tags": {tag: commit}, "commits": {commit: archive}}"""

    def __init__(self, **repository):
        self.repositories = {REPO: {"private": False, "tags": {"v1.0.0": A}, "commits": {A: package()}, **repository}}

    def find(self, git):
        for name, repository in self.repositories.items():
            if name.lower() == git.repo.lower():
                return name, repository
        raise remote.Problem("Check the repository, branch and GitHub token permissions.", 403)

    def json(self, git, path=""):
        name, repository = self.find(git)
        return {"full_name": name, "private": repository["private"]}

    def tags(self, git):
        return list(self.find(git)[1]["tags"].items())

    def archive(self, git, ref, *, limit):
        return ref, self.find(git)[1]["commits"][ref]


def listing(repository=REPO, key="acme-tools", releases=(("1.0.0", A),), **extra):
    manifest = json.loads(zipfile.ZipFile(io.BytesIO(package(id=key, version=releases[0][0]))).read("Acme-gamma-tools-123/gamma.json"))
    return {key: {"name": "Acme tools", "repository": "https://github.com/" + repository, "manifest": manifest,
                  "releases": [{"version": v, "apiVersion": 2, "commit": c} for v, c in releases], **extra}}


def issue(repository=f"https://github.com/{REPO}", ref="v1.0.0", title="[Extension] Acme/gamma-tools", body=None):
    return {"action": "opened", "issue": {"number": 12, "updated_at": "2026-12-23T10:00:00Z", "title": title, "body": body if body is not None else (
        f"### Repository\n\n{repository}\n\n### Version tag\n\n{ref}\n\n### Before you submit\n\n- [x] I maintain it\n")}}


class DirectoryTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)
        self.community = self.tmp / "community.json"
        self.given({})
        self.hub(Hub())
        change = patch.object(directory, "COMMUNITY", self.community)
        change.start()
        self.addCleanup(change.stop)

    def hub(self, hub):
        changes = patch.multiple(remote.GitHub, _json=lambda git, *a: hub.json(git, *a), tags=lambda git: hub.tags(git),
                                 archive=lambda git, *a, **k: hub.archive(git, *a, **k))
        changes.start()
        self.addCleanup(changes.stop)
        return hub

    def given(self, entries):
        self.community.write_text(json.dumps(entries))

    def listed(self):
        return json.loads(self.community.read_text())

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
        return json.loads((self.tmp / "out/result.json").read_text()), (self.tmp / "out/comment.md").read_text()

    def approve(self, *comments):
        """comments: (login, body), and a time when not before the label"""
        return self.run_tool("approve", self.file("event.json", issue()), self.file("comments.json", [
            {"user": {"login": login}, "body": body, "created_at": (at or ["2026-12-23T09:00:00Z"])[0]} for login, body, *at in comments]))

    def test_each_rule_refuses_a_package(self):
        taken = listing("other/repo")
        cases = [
            ("not a version tag", {"ref": "main"}, {}, {}),
            ("has no tag v2.0.0", {"ref": "v2.0.0"}, {}, {}),
            ("shows no public repository", {"repository": "acme/missing"}, {}, {}),
            ("is private", {}, {"private": True}, {}),
            ("not valid: This repository has no gamma.json", {}, {"files": {"gamma.json": None}}, {}),
            ("not valid: The manifest requires ui.js", {}, {"files": {"ui.js": None}}, {}),
            ("requires extension API 9", {}, {"meta": {"apiVersion": 9}}, {}),
            ("gamma.json says 1.0.1", {}, {"meta": {"version": "1.0.1"}}, {}),
            ("Add a README.md", {}, {"files": {"README.md": None, "docs/README.md": "x"}}, {}),
            ("Add a LICENSE", {}, {"files": {"LICENSE": None}}, {}),
            ("Add a description", {}, {"meta": {"description": " "}}, {}),
            ("within 16 KiB", {}, {"meta": {"description": "x" * (16 << 10)}}, {}),
            ("lib/helper.py line 2 is not valid Python", {}, {"files": {"lib/helper.py": "x = 1\nprint 'x'"}}, {}),
            ("lib/big.py is larger than 1 MiB", {}, {"files": {"lib/big.py": "a;" * (600 << 10)}}, {}),
            ("not valid: The manifest requires server.py", {}, {"files": {"server.py": None, "server.py/x": ""}}, {}),
            ("must start with the repository owner: acme-", {}, {"meta": {"id": "other-tools"}}, {}),
            ("must not end in .json", {}, {"meta": {"id": "acme.json"}}, {}),
            ("The id acme-tools belongs to https://github.com/other/repo", {}, {}, taken),
            ("already listed as acme-first", {}, {}, listing("acme/GAMMA-tools", "acme-first")),
            ("acme-tools 1.0.0 is already listed", {}, {}, listing()),
            ("withdrawn from the directory: broken", {}, {}, listing(releases=(("0.9.0", C),), withdrawn="broken")),
        ]
        for problem, args, change, community in cases:
            with self.subTest(problem):
                hub = {k: v for k, v in change.items() if k == "private"}
                self.hub(Hub(commits={A: package(change.get("files", ()), **change.get("meta", {}))}, **hub))
                self.given(community)
                code, _, err = self.run_tool("add", args.get("repository", REPO), "--ref", args.get("ref", "v1.0.0"))
                self.assertEqual(code, 1)
                self.assertIn(problem, err)
                self.assertEqual(self.listed(), community)

    def test_an_official_package_is_not_a_community_one(self):
        official = "tim4431/gamma-daily-arxiv"
        hub = Hub(commits={A: package(id="daily-arxiv", version="9.0.0")}, tags={"v9.0.0": A})
        hub.repositories = {official: hub.repositories[REPO]}
        self.hub(hub)
        code, _, err = self.run_tool("add", official, "--ref", "v9.0.0")
        self.assertEqual(code, 1)
        self.assertIn("is an official extension", err)

    def test_a_submission_becomes_a_listing_of_the_checked_commit(self):
        hub = self.hub(Hub())
        result, comment = self.submit(issue(repository="acme/gamma-tools"))
        self.assertEqual(result, {"ok": True, "repository": REPO, "ref": "v1.0.0", "commit": A, "id": "acme-tools"})
        self.assertIn("**It runs code on the server.**", comment)
        self.assertIn("| Word count | Workspace tab |", comment)
        self.assertIn(f"https://github.com/{REPO}/tree/{A}", comment)

        # The tag moves after the maintainer read the result, and the check of
        # an edit ends after they added the label.
        hub.repositories[REPO].update(tags={"v1.0.0": B}, commits={A: package(), B: package(name="Other")})
        _, later = self.submit(issue())
        self.assertIn(B, later)
        bot = "github-actions[bot]"
        code, message, _ = self.approve((bot, comment), (bot, "Thanks"), (bot, later, "2026-12-23T10:00:20Z"))
        self.assertEqual(code, 0)
        self.assertEqual(self.listed()["acme-tools"]["releases"], [{"version": "1.0.0", "apiVersion": 2, "commit": A}])
        self.assertEqual(message.splitlines()[0], "List acme-tools 1.0.0")
        self.assertIn(f"at `{A[:8]}`, new listing", message)
        self.assertIn("Closes #12", message)
        self.assertEqual(self.run_tool("check")[0], 0)

    def test_an_owner_that_starts_with_a_digit_has_a_prefix(self):
        for key, problem in {"3b1b-tools": "invalid extension id", "b-3b1b": "owner: github.3b1b-", "github.3b1b.tools": ""}.items():
            with self.subTest(key):
                hub = Hub(commits={A: package(id=key)})
                hub.repositories = {"3b1b/tools": hub.repositories[REPO]}
                self.hub(hub)
                code, _, err = self.run_tool("add", "3b1b/tools", "--ref", "v1.0.0")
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

    def test_update_takes_the_newest_version_tag(self):
        broken = {**listing("acme/gone", "acme-gone"), **listing("acme/loud", "acme-loud")}
        withdrawn = listing("acme/old", "acme-old", withdrawn="unsafe")
        self.given({**broken, **withdrawn, **listing()})
        hub = self.hub(Hub(tags={"v1.9.0": B, "v1.10.0": C, "v1.0.0": A, "v2.0.0-beta": B, "nightly": B},
                           commits={C: package(version="1.10.0", name="Acme tools 2")}))
        hub.repositories["acme/old"] = {"private": False, "tags": {"v2.0.0": B}, "commits": {}}
        hub.repositories["acme/loud"] = {"private": False, "tags": {"v2.0.0": B}, "commits": {
            B: package(id="acme-loud", version="2.0.0", **{"x\n::error title=GitHub::sign in": 1})}}
        code, message, err = self.run_tool("update")
        self.assertEqual(code, 0)
        self.assertIn("acme-gone: ", err)
        self.assertNotIn("acme-old", err)
        # A runner would take a line that starts with :: for a command.
        self.assertIn("::error", err)
        self.assertEqual([line.split(":")[0] for line in err.splitlines()], ["acme-gone", "acme-loud"])
        entry = self.listed()["acme-tools"]
        self.assertEqual([(r["version"], r["commit"]) for r in entry["releases"]], [("1.10.0", C), ("1.0.0", A)])
        self.assertEqual((entry["name"], entry["manifest"]["version"]), ("Acme tools 2", "1.10.0"))
        self.assertEqual(message.splitlines()[0], "Update acme-tools to 1.10.0")
        self.assertIn(f"/compare/{A}..{C})", message)
        self.assertEqual(self.run_tool("check")[0], 0)
        # Nothing newer: no message, so the workflow opens nothing.
        self.assertEqual(self.run_tool("update", "acme-tools")[:2], (0, ""))

    def test_check_finds_a_damaged_directory(self):
        good = listing()["acme-tools"]
        for problem, entries in {
            "sort the entries": {**listing("b/x", "b-x"), **listing()},
            "already listed as acme-more": {**listing(key="acme-more"), **listing()},
            "listed as official and as community": listing("tim4431/x", "daily-arxiv"),
            "must start with the repository owner": listing(key="other-tools"),
            "duplicate release": listing(releases=(("1.0.0", A), ("1.0.0", B))),
            "full commit": listing(releases=(("1.0.0", "abc"),)),
            "manifest and the releases disagree": {"acme-tools": {**good, "releases": [
                {"version": "1.1.0", "apiVersion": 2, "commit": B}, *good["releases"]]}},
            "only other field": {"acme-tools": {**good, "channel": "official"}},
            "write the repository as": {"acme-tools": {**good, "repository": REPO}},
        }.items():
            with self.subTest(problem):
                self.given(entries)
                code, _, err = self.run_tool("check")
                self.assertEqual(code, 1)
                self.assertIn(problem, err)

    def test_a_published_directory_only_grows(self):
        before = {"schema": 1, "official": {}, "community": listing(releases=(("1.1.0", B), ("1.0.0", A)), withdrawn="unsafe")}
        against = self.file("index.json", before)
        entry = before["community"]["acme-tools"]
        for problem, entries in {
            "has it as community": {},
            "its repository was": listing("acme/moved", releases=(("1.1.0", B), ("1.0.0", A)), withdrawn=""),
            f"1.0.0 at {A} is missing or changed": {"acme-tools": {**entry, "releases": [entry["releases"][0]]}},
            f"1.1.0 at {B} is missing or changed": listing(releases=(("1.1.0", C), ("1.0.0", A)), withdrawn="unsafe"),
            "withdrawn field is gone": listing(releases=(("1.1.0", B), ("1.0.0", A))),
        }.items():
            with self.subTest(problem):
                self.given(entries)
                self.assertEqual(self.run_tool("check")[0], 0)
                code, _, err = self.run_tool("check", "--against", against)
                self.assertEqual(code, 1)
                self.assertIn(problem, err)
        # A newer version and a reinstated listing are growth.
        self.given(listing(releases=(("1.2.0", C), ("1.1.0", B), ("1.0.0", A)), withdrawn="unsafe"))
        self.assertEqual(self.run_tool("withdraw", "acme-tools", "")[0], 0)
        self.assertEqual(self.listed()["acme-tools"]["withdrawn"], "")
        self.assertEqual(self.run_tool("check", "--against", against)[0], 0)
        # An official entry may not come back as a community one.
        self.file("index.json", {"official": before["community"], "community": {}})
        self.assertEqual(self.run_tool("check", "--against", against)[0], 1)


if __name__ == "__main__":
    unittest.main()
