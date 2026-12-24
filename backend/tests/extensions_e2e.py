"""Isolated browser suite. Replace remote repositories and paper feeds.

The directory lists an official package with an update, a community one with
a README and a withdrawn one. A fourth package is on GitHub only, and its
branch moves on once somebody installed it."""

import io
import json
import zipfile

from PIL import Image, ImageDraw

from gamma import registry_http
from gamma.app import app
from gamma.extensions import directory
from gamma.github_sync import remote

TIMER = {"id": "sample.timer", "name": "Reading timer", "description": "Time a reading session.",
         "version": "1.0.0", "apiVersion": 2, "views": [{"id": "timer"}]}
TIMER_COMMIT = "b" * 40
UPDATED_TIMER = {**TIMER, "version": "1.1.0"}
UPDATED_COMMIT = "c" * 40
CARDS = {"id": "lab-tools.flash-cards", "name": "Flash cards", "description": "Turn highlights into cards to repeat.",
         "version": "0.3.0", "apiVersion": 2, "icon": "book",
         "views": [{"id": "cards", "title": "Cards", "location": "dock"}]}
CARDS_COMMIT, OLD_CARDS_COMMIT = "d" * 40, "e" * 40
OLD_NOTES = {"id": "north-lab.old-notes", "name": "Old notes", "description": "Show the notes of last year.",
             "version": "1.0.0", "apiVersion": 2, "views": [{"id": "notes"}]}
OLD_NOTES_COMMIT = "f" * 40
FIELD_NOTES = {"id": "sample.field-notes", "name": "Field notes", "description": "Keep a log of each day outside.",
               "version": "1.0.0", "apiVersion": 2, "views": [{"id": "log"}]}
FIELD_COMMIT, NEXT_FIELD_COMMIT = "1" * 40, "2" * 40

CARDS_README = b"""# Flash cards

Turn the highlights of a paper into cards and repeat them.
See the [guide](docs/guide.md) for the keys.

| Key | Action |
| --- | --- |
| Space | Turn the card |
| Enter | Next card |

![Two cards](docs/cards.png)

<script>document.body.dataset.readmeScript = "ran"</script>
"""


def drawing():
    picture = Image.new("RGB", (240, 120), "white")
    pen = ImageDraw.Draw(picture)
    pen.rectangle((20, 20, 110, 100), fill="#dbe7ff", outline="#3559a8", width=3)
    pen.rectangle((130, 20, 220, 100), fill="#ffe9c7", outline="#a86a1c", width=3)
    stream = io.BytesIO()
    picture.save(stream, "PNG")
    return stream.getvalue()


def package(manifest, text, files=None):
    return {"gamma.json": json.dumps(manifest).encode(), "README.md": f"# {manifest['name']}\n\n{text}.\n".encode(),
            "ui.js": f'export default ({{ React }}) => React.createElement("p", null, "{text}");'.encode(), **(files or {})}


COMMITS = {
    ("sample/reading-timer", TIMER_COMMIT): package(TIMER, "Time your reading"),
    ("sample/reading-timer", UPDATED_COMMIT): package(UPDATED_TIMER, "Start a reading session"),
    ("lab-tools/flash-cards", CARDS_COMMIT): package(CARDS, "Turn the card", {
        "README.md": CARDS_README, "docs/cards.png": drawing(), "docs/guide.md": b"# Guide\n"}),
    ("lab-tools/flash-cards", OLD_CARDS_COMMIT): package({**CARDS, "version": "0.2.0"}, "Turn the old card"),
    ("north-lab/old-notes", OLD_NOTES_COMMIT): package(OLD_NOTES, "Notes of last year"),
    ("sample/field-notes", FIELD_COMMIT): package(FIELD_NOTES, "Write what you saw"),
    ("sample/field-notes", NEXT_FIELD_COMMIT): package({**FIELD_NOTES, "version": "1.0.1"}, "Write where you were"),
}
TAGS = {
    "sample/reading-timer": {"v1.1.0": UPDATED_COMMIT, "v1.0.0": TIMER_COMMIT},
    "lab-tools/flash-cards": {"v0.3.0": CARDS_COMMIT, "v0.2.0": OLD_CARDS_COMMIT},
    "north-lab/old-notes": {"v1.0.0": OLD_NOTES_COMMIT},
    "sample/field-notes": {"v1.0.0": FIELD_COMMIT},
}


def entry(manifest, repository, *releases, **live):
    return {"name": manifest["name"], "repository": "https://github.com/" + repository, "manifest": manifest,
            "releases": [{"version": number, "apiVersion": 2, "commit": sha} for number, sha in releases], **live}


def index():
    return json.dumps({
        "schema": 1,
        "official": {
            TIMER["id"]: entry(UPDATED_TIMER, "sample/reading-timer", ("1.1.0", UPDATED_COMMIT), ("1.0.0", TIMER_COMMIT),
                               stars=42, updated="2026-10-12T00:00:00Z"),
        },
        "community": {
            CARDS["id"]: entry(CARDS, "lab-tools/flash-cards", ("0.3.0", CARDS_COMMIT), ("0.2.0", OLD_CARDS_COMMIT),
                               stars=128, updated="2026-11-02T00:00:00Z"),
            OLD_NOTES["id"]: entry(OLD_NOTES, "north-lab/old-notes", ("1.0.0", OLD_NOTES_COMMIT),
                                   stars=9, updated="2026-02-01T00:00:00Z", withdrawn="The repository was taken over."),
        },
    }).encode()


def missing():
    return remote.Problem("Check the public GitHub repository and branch, tag or commit.", 403)


def commit(self, ref):
    tags = TAGS.get(self.repo, {})
    if self.repo == "sample/field-notes" and FIELD_NOTES["id"] in app.state.extensions.sources:
        # The author pushes again once somebody installed the package.
        heads = NEXT_FIELD_COMMIT
    else:
        heads = next(iter(tags.values()), "")
    sha = heads if ref in ("", "main") else tags.get(ref, ref)
    if (self.repo, sha) not in COMMITS:
        raise missing()
    return sha


def archive(self, ref, **_):
    sha = self.commit(ref)
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w") as writer:
        for name, content in COMMITS[self.repo, sha].items():
            writer.writestr("package-123/" + name, content)
    return sha, stream.getvalue()


def raw(self, path, sha, limit):
    try:
        return COMMITS[self.repo, sha][path]
    except KeyError:
        raise missing() from None


def refuse(url, *_, **__):
    raise AssertionError("This suite answers every GitHub request itself: " + url)


remote.GitHub.commit = commit
remote.GitHub.archive = archive
remote.GitHub.raw = raw
remote.GitHub.tags = lambda self: list(TAGS.get(self.repo, {}).items())
remote._request = refuse
directory.download = index


def feed(url, **_):
    if url.endswith("/cs.AI"):
        raise ValueError("Feed temporarily unavailable.")
    return b"""<feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom"
      xmlns:dc="http://purl.org/dc/elements/1.1/">
      <updated>2026-05-11T00:00:00Z</updated>
      <entry>
        <id>oai:arXiv.org:2605.01234v1</id><title>Coherent control of individual atoms in optical tweezers</title>
        <dc:creator>Ada Stone, Tom Yu, Helen Smith</dc:creator><arxiv:announce_type>new</arxiv:announce_type>
        <summary>arXiv:2605.01234v1 Announce Type: new
Abstract: We present a model for highly selective control in a two-dimensional array.</summary>
        <category term="physics.atom-ph"/>
      </entry>
      <entry>
        <id>oai:arXiv.org:2605.04567v1</id><title>Quantum correlations in coupled cavities</title>
        <dc:creator>Lin Bao, Alexander Chan</dc:creator><arxiv:announce_type>cross</arxiv:announce_type>
        <summary>Optical cavities with a tunable interaction.</summary><category term="quant-ph"/>
      </entry>
    </feed>"""


registry_http.fetch_metadata = feed


def two_editions():
    """Simulate the server running on two mornings with no browser open."""
    from datetime import datetime, timedelta, timezone

    from gamma import jobs
    from gamma.db import account_id, connect_users_db
    from gamma.extensions import runner, store

    with connect_users_db() as db:
        owner = account_id(db, "ext-digest")
    package = app.state.extensions.installed["daily-arxiv"]
    morning = datetime(2031, 5, 12, 7, tzinfo=timezone.utc)
    store.save(package, store.get(owner, package.id), enabled=True, schedules={"refresh": "0 8 * * *"}, at=morning,
               settings={"authors": ["Ada Stone"], "topics": ["quantum"]})
    for day, prefix in enumerate((b"3105.", b"3106.")):
        registry_http.fetch_metadata = lambda url, **opts: feed(url).replace(b"2605.", prefix)
        runner.tick(app.state.extensions.installed, morning + timedelta(days=day, hours=2))
        assert jobs.wait(jobs.latest(owner, store.KIND, package.id)["id"])["state"] == "done"
