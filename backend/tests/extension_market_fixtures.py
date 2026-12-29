"""An admin and a member of a server that installs from GitHub, and the
GitHub and gammapdf.com it asks. No calls to a live site."""

import io
import json
import re
import threading
import zipfile
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from urllib.parse import unquote

import pytest

from conftest import login, make_user
from gamma import extensions
from gamma.db import format_stamp
from gamma.extensions import directory, readme
from gamma.github_sync import remote

BASE = "/api/extensions"
MARKET = BASE + "/market/"
KEY = "sample.palette"
REPO = "author/sample"
ADMIN = "ext_market_admin"
READER = "ext_market_reader"
SHA = "a" * 40
# A package can wait here while the server imports it.
gate = SimpleNamespace(started=threading.Event(), release=threading.Event())


def snapshot(files):
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w") as writer:
        for name, value in files.items():
            writer.writestr(name if isinstance(name, zipfile.ZipInfo) else "author-sample-123/" + name, value)
    return stream.getvalue()


def tree(files):
    """GitHub's list of a commit's files."""
    return json.dumps({"truncated": False, "tree": [
        {"path": path, "type": "blob", "sha": remote.blob_id(data)} for path, data in files.items()]}).encode()


def package(marker, *, release="1.0.0", api=2, body="", key=KEY):
    return snapshot({
        "gamma.json": json.dumps({"id": key, "name": "Palette", "version": release, "apiVersion": api,
                                  "views": [{"id": "colors"}], "actions": [{"id": "read"}]}),
        "ui.js": "export default () => null",
        "helper.py": f"value = '{release}'",
        "server.py": f"from pathlib import Path\nPath({str(marker)!r}).touch()\nfrom .helper import value\n{body}\n"
                     "actions = {'read': lambda ctx, args: value}",
    })


def layout(key, release="1.0.0", api=2):
    """The manifest of a package without code."""
    return {"id": key, "name": "Palette", "version": release, "apiVersion": api,
            "layouts": [{"id": "wide", "left": ["notes"]}]}


def entry(key, *releases, repo=REPO, **live):
    """A published entry. Each release is ``(version, commit)`` or
    ``(version, commit, api)``, the newest first."""
    rows = [{"version": row[0], "commit": row[1], "apiVersion": row[2] if len(row) > 2 else 2} for row in releases]
    return {"name": "Palette", "repository": "https://github.com/" + repo, "releases": rows,
            "manifest": layout(key, rows[0]["version"], rows[0]["apiVersion"]), **live}


class Site:
    """What gammapdf.com publishes."""

    def __init__(self):
        self.official, self.community = {}, {}
        self.calls = 0

    def download(self):
        self.calls += 1
        return json.dumps({"schema": 1, "official": self.official, "community": self.community}).encode()


class Hub:
    """GitHub as the marketplace asks it, at the transport."""

    def __init__(self):
        self.files, self.refs, self.tags, self.broken = {}, {}, {}, {}
        self.archived = {}   # a commit's files as its archive has them, where that differs
        self.asked = []

    def push(self, repo, sha, manifest, *refs, tags=(), files=None):
        self.files[repo, sha] = {"gamma.json": json.dumps(manifest).encode(), **(files or {})}
        self.refs.update({(repo, ref): sha for ref in (*refs, *tags)})
        self.tags.setdefault(repo, {}).update({tag: sha for tag in tags})

    def request(self, url, token, **_):
        assert token == ""
        self.asked.append(url)
        host, repo, path = re.fullmatch(
            r"https://(api\.github\.com/repos|raw\.githubusercontent\.com)/([^/]+/[^/]+)/(.+)", url).groups()
        if repo in self.broken:
            raise self.broken[repo]
        kind, _, name = unquote(path).partition("/")
        if host.startswith("raw"):
            return self._file(repo, kind, name)
        if kind == "tags?per_page=100":
            return json.dumps([{"name": tag, "commit": {"sha": sha}} for tag, sha in self.tags[repo].items()]).encode()
        if kind == "zipball":
            return snapshot(self.archived.get((repo, name)) or self.files[repo, name])
        if kind == "git":
            return tree(self.files[repo, re.fullmatch(r"trees/([0-9a-f]{40})\?recursive=1", name)[1]])
        sha = self.refs.get((repo, name), name)
        self._file(repo, sha, "gamma.json")
        return json.dumps({"sha": sha}).encode()

    def _file(self, repo, sha, name):
        try:
            return self.files[repo, sha][name]
        except KeyError:
            raise remote.Problem("Check the repository, branch and GitHub token permissions.", 403) from None


@pytest.fixture
def admin(client, monkeypatch, data_dir):
    monkeypatch.setenv("GAMMA_EXTENSION_INSTALL", "1")
    make_user(ADMIN, "test-pw", is_admin=True)
    admin = login(ADMIN, "test-pw")
    admin.headers["X-Gamma-User"] = ADMIN
    # Starlette stores state outside __dict__, so pytest 9.2's setattr
    # teardown would delete the session's registry. Tests assign their own
    # and this puts the first one back.
    state = client.app.state
    original = state.extensions
    state.extensions = extensions.discover()
    try:
        yield admin
    finally:
        state.extensions = original


@pytest.fixture
def reader(admin):
    make_user(READER, "test-pw")
    member = login(READER, "test-pw")
    member.headers["X-Gamma-User"] = READER
    return member


@pytest.fixture
def site(monkeypatch):
    site = Site()
    monkeypatch.setattr(directory, "download", site.download)
    return site


@pytest.fixture
def hub(monkeypatch):
    hub = Hub()
    monkeypatch.setattr(remote, "_request", hub.request)
    monkeypatch.setattr(readme, "_cache", readme.BodyCache(1 << 20, 64))
    return hub


def check(admin, **kwargs):
    return admin.post(MARKET + "preview", json={"repository": REPO, **kwargs})


def accept(admin, answer):
    return admin.post(MARKET + "install", json={"token": answer["token"]})


def install(admin, **kwargs):
    answer = check(admin, **kwargs).json()
    response = accept(admin, answer)
    assert response.is_success, response.text
    return answer


def current(client, key=KEY):
    return next(item for item in client.get(BASE).json()["extensions"] if item["id"] == key)


def catalog(client):
    return client.get(MARKET + "catalog").json()


def refresh(client, **body):
    return client.post(MARKET + "refresh", json=body)


def later(client, seconds):
    """As if the last refresh was this long ago."""
    registry = client.app.state.extensions
    checked = datetime.now(timezone.utc) - timedelta(seconds=seconds)
    registry.directory = replace(registry.directory, checked=format_stamp(checked))
