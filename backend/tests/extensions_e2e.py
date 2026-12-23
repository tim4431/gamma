"""Isolated browser suite. Replace remote repositories and paper feeds."""

import io
import json
import zipfile

from gamma import registry_http
from gamma.app import app
from gamma.extensions import directory
from gamma.github_sync import remote

TIMER = {"id": "sample.timer", "name": "Reading timer", "description": "Time a reading session.",
         "version": "1.0.0", "apiVersion": 2, "views": [{"id": "timer"}]}
TIMER_COMMIT = "b" * 40
UPDATED_TIMER = {**TIMER, "version": "1.1.0"}
UPDATED_COMMIT = "c" * 40


def listing():
    return json.dumps({TIMER["id"]: {
        "name": TIMER["name"], "repository": "https://github.com/sample/reading-timer", "manifest": UPDATED_TIMER,
        "releases": [{"version": item["version"], "apiVersion": item["apiVersion"], "commit": sha}
                     for item, sha in [(UPDATED_TIMER, UPDATED_COMMIT), (TIMER, TIMER_COMMIT)]],
    }}).encode()


def github(self, ref, **_):
    if self.repo != "sample/reading-timer" or ref not in ("v1.0.0", TIMER_COMMIT, UPDATED_COMMIT):
        raise remote.Problem("Check the public GitHub repository and branch, tag or commit.", 403)
    updated = ref == UPDATED_COMMIT
    label = "Start a reading session" if updated else "Time your reading"
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w") as archive:
        archive.writestr("timer-123/gamma.json", json.dumps(UPDATED_TIMER if updated else TIMER))
        archive.writestr("timer-123/ui.js", f'export default ({{ React }}) => React.createElement("p", null, "{label}");')
    return UPDATED_COMMIT if updated else TIMER_COMMIT, stream.getvalue()


remote.GitHub.archive = github
directory.download = listing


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
