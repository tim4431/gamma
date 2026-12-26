"""Trusted extension installation, per-account activation, actions and optional triggers."""

import json
import sys
import threading
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import datetime, timedelta, timezone

import pytest

from conftest import account_of, login, make_user, workspace_of
from gamma import extensions, jobs, migrations, registry_http as metadata, workspaces
from gamma.db import connect_users_db
from gamma.extensions import runner, store
from gamma.integrations import create_token

KEY = "example.tools"
BASE = "/api/extensions"
URL = f"{BASE}/{KEY}"
NOW = datetime(2031, 1, 15, 7, 0, tzinfo=timezone.utc)


def account(name):
    make_user(name, "test-pw")
    return login(name, "test-pw"), account_of(name)


def listing(client):
    return next(item for item in client.get(BASE).json()["extensions"] if item["id"] == KEY)


def configure(client, **changes):
    revision = listing(client)["revision"]
    answer = client.put(URL, json={"revision": revision, "enabled": True, **changes})
    assert answer.status_code == 200, answer.text
    return listing(client)["revision"]


def running(client, revision):
    response = client.post(URL + "/actions/build", json={"revision": revision})
    assert response.status_code == 200, response.text
    return response.json()["job"]


def inbox(client):
    return client.get("/api/inbox?filter=all").json()["items"]


@pytest.fixture(autouse=True)
def package(client, tmp_path, monkeypatch):
    root = tmp_path / "installation"
    root.mkdir()
    install(root, KEY, {"views": [{"id": "tools"}, {"id": "info", "location": "dialog"}],
                        "actions": [{"id": "build", "background": True, "schedule": True},
                                    {"id": "report", "background": True, "schedule": True},
                                    {"id": "add"}, {"id": "read"}]},
            **{"ui.js": "export default () => null", "ui.css": "",
               "server.py": """
def validate(settings):
    if settings.get('invalid'):
        raise ValueError('Invalid settings')
    return settings

def add(ctx, args):
    ctx.storage['count'] = ctx.storage.get('count', 0) + args['value']
    if args.get('fail'):
        ctx.notify('Should roll back')
        raise ValueError('Cannot add')
    return ctx.storage['count']

actions = {'build': lambda ctx, args: None, 'report': lambda ctx, args: None, 'add': add, 'read': lambda ctx, args: dict(ctx.storage),
           'private': lambda ctx, args: None}
"""})
    monkeypatch.setenv("GAMMA_EXTENSIONS_DIR", str(root))
    packages = extensions.discover()
    # Starlette stores state outside __dict__, so pytest 9.2's setattr
    # teardown would delete the session's registry after the first test.
    state = client.app.state
    original = state.extensions
    state.extensions = packages
    try:
        yield packages.installed[KEY]
    finally:
        state.extensions = original


def install(tmp_path, name, manifest, **files):
    folder = tmp_path / name
    folder.mkdir()
    (folder / "gamma.json").write_text(json.dumps({"id": name, "name": name, "version": "1.0.0",
                                                  "apiVersion": 2, **manifest}))
    for filename, content in files.items():
        (folder / filename).write_text(content)


def test_operator_directory_and_broken_packages(tmp_path, monkeypatch):
    monkeypatch.setenv("GAMMA_EXTENSIONS_DIR", str(tmp_path))
    install(tmp_path, "writer", {"actions": [{"id": "echo"}]},
            **{"server.py": "actions = {'echo': lambda ctx, args: args}"})
    install(tmp_path, "viewer", {"views": [{"id": "main"}]},
            **{"ui.js": "export default () => null", "private.txt": "secret"})
    install(tmp_path, "arrange", {"layouts": [{"id": "wide", "bottom": ["chat"]}]})
    install(tmp_path, "invalid", {"layouts": [{"id": "wide", "bottom": ["chat"], "left": ["chat"]}]})
    install(tmp_path, "broken", {"actions": [{"id": "build"}]}, **{"server.py": "raise ValueError('broken')"})
    install(tmp_path, "missing", {"actions": [{"id": "build"}]}, **{"server.py": "actions = {}"})
    install(tmp_path, "bad", {"actions": [{"id": "build", "schedule": True}]},
            **{"server.py": "actions = {'build': lambda ctx, args: None}"})
    install(tmp_path, "zzdup", {"id": "writer", "actions": [{"id": "echo"}]},
            **{"server.py": "from pathlib import Path\nPath(__file__).with_name('executed').touch()"})
    install(tmp_path, "newer", {"apiVersion": 9, "views": [{"id": "main"}]}, **{"ui.js": "ignored"})
    install(tmp_path, "bad-id", {"id": "../x", "views": [{"id": "main"}]}, **{"ui.js": "export default () => null"})
    registry = extensions.discover()
    assert not (tmp_path / "zzdup" / "executed").exists()
    assert set(registry.incompatible) == {"newer"}
    found = registry.installed
    assert set(found) == {"writer", "viewer", "arrange"}
    assert list(found["viewer"].assets) == ["ui.js"]
    assert found["writer"].server.actions["echo"](None, {"test": True}) == {"test": True}
    monkeypatch.setenv("GAMMA_EXTENSIONS_DIR", "")
    assert extensions.discover() == extensions.Registry()


def test_incompatible_update_never_executes_or_loses_account_data(client, tmp_path, monkeypatch):
    user, owner = account("ext_compat")
    revision = configure(user, settings={"base": 7}, schedules={"report": "0 8 * * *"})
    assert user.patch(URL + "/storage", json={
        "revision": revision, "version": 0, "set": {"value": 12},
    }).status_code == 200
    root = tmp_path / "upgrade"
    root.mkdir()
    install(root, KEY, {"apiVersion": "^99.0.0", "actions": [{"id": "run"}]},
            **{"server.py": "from pathlib import Path\nPath(__file__).with_name('executed').touch()"})
    current = client.app.state.extensions
    monkeypatch.setenv("GAMMA_EXTENSIONS_DIR", str(root))
    client.app.state.extensions = extensions.discover()
    rejected = listing(user)
    assert rejected["incompatible"] and not rejected["enabled"]
    assert rejected["apiVersion"] == "^99.0.0" and rejected["hostApiVersion"]
    assert not (root / KEY / "executed").exists()
    assert user.get(URL).status_code == 404
    assert user.post(URL + "/actions/run", json={"revision": revision}).status_code == 404
    runner.tick(client.app.state.extensions.installed, NOW + timedelta(days=1, hours=2))
    assert jobs.latest(owner, store.KIND, KEY) is None
    client.app.state.extensions = current
    assert listing(user)["enabled"] and listing(user)["revision"] == revision
    restored = user.get(URL).json()
    assert restored["settings"] == {"base": 7} and restored["schedules"] == {"report": "0 8 * * *"}
    assert user.get(URL + "/storage?name=value").json()["value"] == 12
    configure(user, schedules={})


def test_account_scope_settings_and_assets(anon, guest):
    own, owner = account("ext_own")
    other, _ = account("ext_other")
    assert anon.get(BASE).status_code == 401
    assert guest.get(BASE).status_code == 403
    assert own.get(BASE + "?share=unrelated").status_code == 403
    token = create_token(owner, workspace_of("ext_own"), "extension scope", 90, scope="write")["token"]
    assert anon.get(BASE, headers={"Authorization": f"Bearer {token}"}).status_code == 403
    assert own.get(URL).status_code == 403
    revision = configure(own, settings={"label": "Private Name"})
    assert "Private Name" in own.get(URL).text
    assert "Private Name" not in other.get(BASE).text
    assert not listing(other)["enabled"]
    assert other.get(URL).status_code == 403
    asset = URL + "/assets/{}?build=" + listing(own)["build"]
    assert own.get(asset.format("ui.js")).headers["content-type"].startswith("text/javascript")
    assert own.get(asset.format("ui.css")).status_code == 200
    assert other.get(asset.format("ui.js")).status_code == 403
    assert own.get(asset.format("server.py")).status_code == 404
    assert own.get(URL + "/assets/ui.js?build=old").status_code == 404
    assert own.put(URL, json={"enabled": True, "revision": ""}).status_code == 409
    assert own.request("DELETE", URL, json={"revision": revision}).status_code == 409
    for invalid in ({"schedules": {"build": "0 24 * * *"}}, {"zone": "Unknown/City"},
                    {"schedules": {"read": "0 8 * * *"}}, {"settings": {"invalid": True}}):
        assert own.put(URL, json={"revision": revision, "enabled": True, **invalid}).status_code == 400
    assert listing(own)["revision"] == revision
    assert own.get(URL).json()["schedules"] == {}


def test_manual_job_deduplicates_and_disable_during_a_fetch(package, monkeypatch):
    client, owner = account("ext_manual")
    started, proceed = threading.Event(), threading.Event()

    def wait(ctx, args):
        started.set()
        assert proceed.wait(10)
        ctx.storage["item"] = "should not be published"
        ctx.notify("New")

    monkeypatch.setitem(package.server.actions, "build", wait)
    revision = configure(client)
    first = running(client, revision)
    try:
        assert started.wait(5)
        assert running(client, revision) == first
        assert client.get(URL).json()["running"]
        assert client.post(URL + "/actions/build", json={"revision": revision, "args": {"x": 1}}).status_code == 409
        configure(client, enabled=False)
    finally:
        proceed.set()
    assert jobs.wait(first)["state"] == "cancelled"
    assert not store.get(owner, KEY).enabled
    revision = configure(client)
    assert not client.get(URL + "/storage").json()["entries"]
    assert not inbox(client)
    monkeypatch.setitem(package.server.actions, "build", lambda ctx, args: ctx.storage.update(item=["saved"]))
    assert jobs.wait(running(client, revision))["state"] == "done"
    assert client.get(URL + "/storage?name=item").json()["value"] == ["saved"]
    assert not inbox(client)


def test_a_package_that_exits_fails_only_its_own_call(package, monkeypatch):
    client, _ = account("ext_exit")
    revision = configure(client)
    monkeypatch.setitem(package.server.actions, "read", lambda ctx, args: sys.exit(0))
    with pytest.raises(RuntimeError, match="unexpectedly"):
        client.post(URL + "/actions/read", json={"revision": revision})
    monkeypatch.setattr(package.server, "validate", lambda settings: sys.exit(0))
    with pytest.raises(RuntimeError, match="unexpectedly"):
        client.put(URL, json={"revision": revision, "enabled": True})
    assert listing(client)["revision"] == revision


def test_slow_validation_holds_up_nobody_and_never_enables_a_replaced_package(client, package, monkeypatch):
    user, _ = account("ext_slow_validate")
    other, _ = account("ext_not_waiting")
    started, proceed = threading.Event(), threading.Event()

    def validate(settings):
        started.set()
        assert proceed.wait(20)
        return settings

    monkeypatch.setattr(package.server, "validate", validate)
    with ThreadPoolExecutor(2) as workers:
        saving = workers.submit(user.put, URL, json={"revision": "", "enabled": True})
        try:
            assert started.wait(10)
            assert workers.submit(other.get, BASE).result(timeout=10).is_success
            monkeypatch.setitem(client.app.state.extensions.installed, KEY, replace(package))
        finally:
            proceed.set()
        assert saving.result().status_code == 409
    assert not listing(user)["enabled"]


def test_stop_frees_an_action_that_never_reports(package, monkeypatch):
    client, _ = account("ext_hung")
    revision = configure(client)
    started, proceed = threading.Event(), threading.Event()
    left = []

    def hang(ctx, args):
        left.append(threading.current_thread())
        started.set()
        assert proceed.wait(20)
        ctx.storage["late"] = True
        ctx.notify("Late")

    monkeypatch.setattr(runner, "STOP_GRACE_S", 0.1)
    monkeypatch.setitem(package.server.actions, "build", hang)
    hung = running(client, revision)
    try:
        assert started.wait(5)
        assert client.post(f"/api/jobs/{hung}/cancel").is_success
        assert jobs.wait(hung)["state"] == "cancelled"
        # It writes nothing: a newer storage version would refuse the late write by itself.
        monkeypatch.setitem(package.server.actions, "build", lambda ctx, args: None)
        assert jobs.wait(running(client, revision))["state"] == "done"
    finally:
        proceed.set()
    left[0].join(10)
    assert not left[0].is_alive()
    assert client.get(URL + "/storage").json()["entries"] == []
    assert not inbox(client)


def _schedule(package, owner, at=NOW, daily="08:00", zone="UTC"):
    hour, minute = map(int, daily.split(":"))
    store.save(package, store.get(owner, KEY), enabled=True, at=at, zone=zone, schedules={"build": f"{minute} {hour} * * *"})


def _latest(owner):
    return jobs.wait(jobs.latest(owner, store.KIND, KEY)["id"])


def test_scheduled_notification_rejects_manual_overlap_and_retries_a_stale_read(package, monkeypatch):
    user, owner = account("ext_notice_race")
    _schedule(package, owner)
    revision = listing(user)["revision"]
    started, proceed = threading.Event(), threading.Event()

    def notify(ctx, args):
        assert ctx.scheduled
        ctx.notify(ctx.storage.get("label", "old"))
        started.set()
        assert proceed.wait(10)

    monkeypatch.setitem(package.server.actions, "build", notify)
    due = NOW + timedelta(hours=1)
    runner.tick({KEY: package}, due)
    try:
        assert started.wait(5)
        manual = user.post(URL + "/actions/build", json={"revision": revision})
        write = user.patch(URL + "/storage", json={"revision": revision, "version": 0, "set": {"label": "new"}})
        assert write.status_code == 200
    finally:
        proceed.set()
    job = _latest(owner)
    assert manual.status_code == 409
    assert job["state"] == "failed" and "data changed" in job["error"]
    assert not inbox(user)
    runner.tick({KEY: package}, due + timedelta(minutes=15))
    assert _latest(owner)["state"] == "done"
    assert [item["snippet"] for item in inbox(user)] == [f"{KEY} · new"]
    configure(user, schedules={})


def test_schedule_publish_history_inbox_and_clear(package, monkeypatch):
    user, owner = account("ext_reader")
    other, _ = account("ext_other_reader")
    _schedule(package, owner)
    invocations = []

    def collect(ctx, args):
        assert ctx.scheduled and args == {}
        invocations.append(ctx.now.date().isoformat())
        key = f"report:{len(invocations)}"
        ctx.storage[key] = {"name": key}
        ctx.notify("New report", key)
        if len(ctx.storage) > 2:
            del ctx.storage["report:1"]
            ctx.dismiss("report:1")

    monkeypatch.setitem(package.server.actions, "build", collect)
    runner.tick({KEY: package}, NOW)
    assert not jobs.latest(owner, store.KIND, KEY)
    for index in range(3):
        at = NOW + timedelta(days=index, hours=2)
        runner.tick({KEY: package}, at)
        assert _latest(owner)["state"] == "done"
        runner.tick({KEY: package}, at + timedelta(minutes=3))
    assert invocations == ["2031-01-15", "2031-01-16", "2031-01-17"]
    assert [entry["key"] for entry in user.get(URL + "/storage").json()["entries"]] == ["report:2", "report:3"]
    assert user.get(URL + "/storage?name=report:2").json()["value"] == {"name": "report:2"}
    items = inbox(user)
    assert len(items) == 2 and items[0]["kind"] == "extension" and items[0]["workspace_id"] == ""
    assert items[0]["snippet"] == f"{KEY} · New report" and items[0]["block_id"] == KEY
    assert [item["thread_id"] for item in items] == ["report:3", "report:2"]
    assert user.post("/api/inbox/mark", json={"ids": [items[0]["id"]], "read": True}).json()["unread"] == 1
    assert not inbox(other)
    revision = configure(user, enabled=False)
    assert not inbox(user)
    assert user.request("DELETE", URL, json={"revision": revision}).status_code == 200
    assert not user.get("/api/inbox?filter=archived").json()["items"]
    assert not listing(user)["revision"]
    configure(user)
    assert not user.get(URL + "/storage").json()["entries"]


@pytest.mark.parametrize("date,clock,first,second", [
    ("2031-03-09", "02:30", "10:00", "11:00"),  # the first minute after the gap
    ("2031-11-02", "01:30", "08:30", "09:30"),  # 01:30 occurs twice
])
def test_wall_clock_schedule(package, monkeypatch, date, clock, first, second):
    _, owner = account("ext_dst" + date[5:7])
    before = datetime.fromisoformat(date + "T07:00+00:00")
    _schedule(package, owner, before, clock, "America/Los_Angeles")
    monkeypatch.setitem(package.server.actions, "build", lambda ctx, args: ctx.storage.update(last=ctx.now.date().isoformat()))
    instant = datetime.fromisoformat(date + "T" + first + "+00:00")
    runner.tick({KEY: package}, instant - timedelta(minutes=1))
    assert not jobs.latest(owner, store.KIND, KEY)
    runner.tick({KEY: package}, instant)
    job = _latest(owner)
    assert job["state"] == "done" and store.Storage(store.get(owner, KEY))["last"] == date
    runner.tick({KEY: package}, datetime.fromisoformat(date + "T" + second + "+00:00"))
    assert _latest(owner)["id"] == job["id"]
    configure(login("ext_dst" + date[5:7], "test-pw"), enabled=False)


def test_retries_keep_the_previous_data_and_account_deletion_clears_it(package, monkeypatch):
    user, owner = account("ext_retry")
    _schedule(package, owner)
    monkeypatch.setitem(package.server.actions, "build", lambda ctx, args: ctx.storage.update(last="keep"))
    due = NOW + timedelta(hours=1)
    runner.tick({KEY: package}, due)
    assert _latest(owner)["state"] == "done"

    def fail(ctx, args):
        ctx.storage["last"] = "discard"
        raise ValueError("Service unavailable")

    monkeypatch.setitem(package.server.actions, "build", fail)
    for minutes in (0, 1, 15, 30, 45):
        runner.tick({KEY: package}, due + timedelta(days=1, minutes=minutes))
        assert _latest(owner)["state"] == "failed"
    with connect_users_db() as conn:
        assert conn.execute("SELECT attempts FROM extension_schedules WHERE user_id = ?", (owner,)).fetchone()[0] == 3
    state = user.get(URL).json()
    assert user.get(URL + "/storage?name=last").json()["value"] == "keep" and state["error"] == "Service unavailable"
    assert not inbox(user)
    workspaces.delete_account(owner)
    with connect_users_db() as conn:
        for table in ("extension_accounts", "extension_storage", "extension_schedules"):
            assert not conn.execute(f"SELECT 1 FROM {table} WHERE user_id = ?", (owner,)).fetchone()


def test_a_stopped_occurrence_is_skipped_even_when_the_action_fails(package, monkeypatch):
    user, owner = account("ext_stop_scheduled")
    _schedule(package, owner)
    started, proceed = threading.Event(), threading.Event()

    def fetch(ctx, args):
        started.set()
        assert proceed.wait(10)
        raise ValueError("Service unavailable")

    monkeypatch.setitem(package.server.actions, "build", fetch)
    due = NOW + timedelta(hours=1)
    runner.tick({KEY: package}, due)
    stopped = jobs.latest(owner, store.KIND, KEY)["id"]
    try:
        assert started.wait(5)
        assert user.post(f"/api/jobs/{stopped}/cancel").is_success
    finally:
        proceed.set()
    assert jobs.wait(stopped)["state"] == "cancelled"
    runner.tick({KEY: package}, due + timedelta(minutes=16))
    assert jobs.latest(owner, store.KIND, KEY)["id"] == stopped
    configure(user, schedules={})


def test_public_fetch_obeys_server_setting_cache_and_limits(monkeypatch, server_option):
    from io import BytesIO
    from types import SimpleNamespace
    requests = []
    waits = []
    monkeypatch.setattr(metadata, "time", SimpleNamespace(monotonic=lambda: 100, sleep=waits.append))
    monkeypatch.setattr(metadata, "_cache", metadata.BodyCache(1 << 20, 8))
    monkeypatch.setattr(metadata, "_last", {})

    def load(request, **_):
        requests.append(request.full_url)
        assert "python" not in request.get_header("User-agent").lower()   # Wikidata refuses that name
        return BytesIO(b"public")

    monkeypatch.setattr(metadata.net_guard, "guarded_urlopen", load)
    url = "https://news.example.com/items"
    assert metadata.fetch_metadata(url, cache_seconds=30, min_interval=3, rate_group="provider") == b"public"
    assert metadata.fetch_metadata(url, cache_seconds=30, min_interval=3, rate_group="provider") == b"public"
    assert requests == [url]
    with metadata.request_slot("https://api.example.com/query", 3, "provider"):
        assert waits == [3]  # two origins can share one limit
    monkeypatch.setattr(metadata, "_MAX_BODY", 2)
    with pytest.raises(ValueError, match="too large"):
        metadata.fetch_metadata(url)
    server_option("metadata_lookup", False)
    with pytest.raises(ValueError, match="lookups are off"):
        metadata.fetch_metadata(url, cache_seconds=30, min_interval=3, rate_group="provider")


def test_public_fetch_isolates_providers_and_combines_simultaneous_cache_misses(monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from io import BytesIO

    started = threading.Event()
    release = threading.Event()
    requests = []
    slow = "https://slow.example.com/items"
    fast = "https://fast.example.com/items"

    def load(request, **_):
        url = request.full_url
        requests.append(url)
        if url == slow:
            started.set()
            assert release.wait(5)
        return BytesIO(url.encode())

    monkeypatch.setattr(metadata, "_cache", metadata.BodyCache(1 << 20, 8))
    monkeypatch.setattr(metadata.net_guard, "guarded_urlopen", load)
    with ThreadPoolExecutor(3) as workers:
        one = workers.submit(metadata.fetch_metadata, slow, cache_seconds=30)
        try:
            assert started.wait(2)
            two = workers.submit(metadata.fetch_metadata, slow, cache_seconds=30)
            other = workers.submit(metadata.fetch_metadata, fast, cache_seconds=30)
            assert other.result(timeout=2) == fast.encode()
        finally:
            release.set()
        assert one.result() == two.result() == slow.encode()
        assert requests == [slow, fast]


def test_inbox_targets_are_independent_of_storage_and_can_be_replaced(package, monkeypatch):
    user, _ = account("ext_inbox")
    revision = configure(user)

    def notices(ctx, args):
        if args:
            ctx.dismiss()
            ctx.dismiss("status")
            ctx.notify("Current status", "status")
        else:
            ctx.notify("Welcome")
            ctx.notify("Old status", "status")
            ctx.notify("No longer needed", "transient")
            ctx.dismiss("transient")

    monkeypatch.setitem(package.server.actions, "read", notices)
    for args, count in [({}, 2), ({"replace": True}, 1)]:
        answer = user.post(URL + "/actions/read", json={"revision": revision, "args": args})
        assert answer.status_code == 200
        assert len(inbox(user)) == count
    assert "Current status" in inbox(user)[0]["snippet"]
    assert user.get(URL + "/storage").json()["entries"] == []


def test_named_interactive_actions_and_optimistic_writes():
    user, owner = account("ext_action")
    other, _ = account("ext_action2")
    revision = configure(user)
    configure(other)

    def call(name, **args):
        return user.post(URL + "/actions/" + name, json={"revision": revision, "args": args})

    assert call("private").status_code == 404
    assert call("add", value=5).json() == {"result": 5}
    assert call("add", value=7).json() == {"result": 12}
    assert call("add", value=1, fail=True).status_code == 400
    assert call("read").json()["result"] == {"count": 12}
    assert not inbox(user)
    assert jobs.latest(owner, store.KIND, KEY) is None
    assert other.get(URL + "/storage?name=count").json() == {}
    version = user.get(URL).json()["storageVersion"]
    data = {"version": version, "revision": revision, "set": {"custom/key": [1, True], "null": None},
            "delete": ["count"]}
    assert user.patch(URL + "/storage", json=data).status_code == 200
    assert user.patch(URL + "/storage", json=data).status_code == 409
    assert call("read").json()["result"] == {"custom/key": [1, True], "null": None}
    data.update(version=version + 1)
    for invalid in ("", "x" * 257):
        assert user.patch(URL + "/storage", json={**data, "set": {invalid: True}}).status_code == 400
    assert user.get(URL + "/storage?name=null").json() == {"value": None}
    configure(user, enabled=False)
    assert user.get(URL + "/storage").status_code == 403
    assert call("add", value=1).status_code == 403


def test_migration_keeps_previous_results_and_schedule():
    import sqlite3
    with sqlite3.connect(":memory:") as conn:
        migrations._v77_extensions(conn)
        conn.execute("INSERT INTO extension_accounts (user_id, extension_id, revision, enabled, settings, zone, daily, "
                     "due_day, attempt_day, attempts, retry_after) VALUES "
                     "('one', 'tools', 'rev', 1, '{}', 'UTC', '09:00', '2030-01-02', '2030-01-02', 1, 123)")
        conn.execute("INSERT INTO extension_results VALUES ('one', 'tools', '2030-01-01', 'stamp', '[42]', '[]')")
        migrations._v78_extension_storage(conn)
        migrations._v78_extension_storage(conn)
        assert conn.execute("SELECT key, updated, data FROM extension_storage").fetchall() == [
            ("2030-01-01", "stamp", "[42]")]
        assert conn.execute("SELECT revision, storage_version FROM extension_accounts").fetchone() == ("rev", 0)
        assert conn.execute("SELECT action, cron, last, attempted, attempts, retry_after FROM extension_schedules"
                            ).fetchone() == ("", "0 9 * * *", "2030-01-02", "2030-01-02T09:00", 1, 123)


def test_concurrent_background_change_never_overwrites_a_browser_write(package, monkeypatch):
    user, _ = account("ext_race")
    revision = configure(user)
    started, proceed = threading.Event(), threading.Event()

    def build(ctx, args):
        ctx.storage["draft"] = args["text"]
        ctx.storage["other"] = 1
        ctx.notify("Done", "draft")
        started.set()
        assert proceed.wait(10)

    monkeypatch.setitem(package.server.actions, "build", build)
    response = user.post(URL + "/actions/build", json={"revision": revision, "args": {"text": "private input"}})
    try:
        assert started.wait(5)
        assert user.get(URL + "/storage?name=draft").json() == {}
        write = user.patch(URL + "/storage", json={"revision": revision, "version": 0, "set": {"draft": "new"}})
        assert write.status_code == 200
    finally:
        proceed.set()
    job = jobs.wait(response.json()["job"])
    assert job["state"] == "failed" and "data changed" in job["error"]
    assert "private input" not in json.dumps(job)
    assert user.get(URL + "/storage?name=draft").json()["value"] == "new"
    assert user.get(URL + "/storage?name=other").json() == {}
    assert not inbox(user)


def test_refused_write_rolls_back_and_package_storage_is_independent(client, package, monkeypatch, tmp_path):
    user, owner = account("ext_rollback")
    revision = configure(user)
    install(tmp_path, "local", {"views": [{"id": "test"}]}, **{"ui.js": "export default () => null"})
    monkeypatch.setenv("GAMMA_EXTENSIONS_DIR", str(tmp_path))
    other = extensions.discover().installed["local"]
    monkeypatch.setitem(client.app.state.extensions.installed, "local", other)
    store.save(other, store.get(owner, "local"), enabled=True)

    def unsendable(ctx, args):
        ctx.storage["key"] = "lost"
        ctx.notify("\ud800")     # the database refuses it, after the storage was written

    monkeypatch.setitem(package.server.actions, "read", unsendable)
    assert user.post(URL + "/actions/read", json={"revision": revision}).status_code == 400
    write = {"version": 0, "revision": revision, "set": {"key": "kept", "": 2}}
    assert user.patch(URL + "/storage", json=write).status_code == 400
    assert user.get(URL + "/storage").json()["entries"] == []
    assert user.get(URL).json()["storageVersion"] == 0
    write["set"].pop("")
    assert user.patch(URL + "/storage", json=write).status_code == 200
    assert user.get(BASE + "/local/storage?name=key").json() == {}
    assert user.get(URL + "/storage?name=key").json() == {"value": "kept"}


def test_large_data_has_no_limit(package, monkeypatch):
    user, _ = account("ext_large")
    large = "é" * 1024 * 1024
    settings = {"names": ["name"] * 10_000}
    revision = configure(user, settings=settings)
    assert user.get(URL).json()["settings"] == settings
    many = {f"key.{n}": n for n in range(600)}
    write = {"version": 0, "revision": revision, "set": {**many, "large": large}}
    assert user.patch(URL + "/storage", json=write).status_code == 200
    assert user.get(URL + "/storage?name=large").json() == {"value": large}
    assert len(user.get(URL + "/storage").json()["entries"]) == 601

    def echo(ctx, args):
        ctx.storage["copy"] = args["text"]
        ctx.configure({"text": args["text"]})
        return args["text"]

    monkeypatch.setitem(package.server.actions, "read", echo)
    answer = user.post(URL + "/actions/read", json={"revision": revision, "args": {"text": large}})
    assert answer.json() == {"result": large}
    assert user.get(URL + "/storage?name=copy").json() == {"value": large}
    assert user.get(URL).json()["settings"] == {"text": large}


def test_what_is_not_json_is_refused(package, monkeypatch):
    user, _ = account("ext_not_json")
    revision = configure(user)
    for value in (object(), float("nan"), "\ud800"):
        monkeypatch.setitem(package.server.actions, "read", lambda ctx, args, value=value: value)
        answer = user.post(URL + "/actions/read", json={"revision": revision})
        assert answer.status_code == 400 and "must be JSON" in answer.json()["detail"]


def test_simultaneous_actions_drain_at_midnight_even_after_failure(package, monkeypatch):
    user, owner = account("ext_midnight")
    due = NOW.replace(hour=23, minute=59)
    timers = {"build": "* * * * *", "report": "59 23 * * *"}
    store.save(package, store.get(owner, KEY), enabled=True, at=NOW, schedules=timers)
    release = threading.Event()
    fired = []

    def fail(ctx, args):
        assert release.wait(10)
        raise ValueError("No service")

    def report(ctx, args):
        fired.append(ctx.now)

    monkeypatch.setitem(package.server.actions, "build", fail)
    monkeypatch.setitem(package.server.actions, "report", report)
    try:
        runner.tick({KEY: package}, due)
        first = jobs.latest(owner, store.KIND, KEY)
        runner.tick({KEY: package}, due + timedelta(minutes=1))
    finally:
        release.set()
    assert jobs.wait(first["id"])["state"] == "failed"
    # The next day has begun. The first worker hands off the original slot.
    assert _latest(owner)["state"] == "done"
    assert fired == [due]
    configure(user, schedules={})


def test_two_independent_cron_actions_with_multiple_results_on_one_day(package, monkeypatch):
    user, owner = account("ext_timers")
    fired = []
    timers = {"build": "*/15 8 * * 1-5", "report": "30 9 * * 1-5"}
    store.save(package, store.get(owner, KEY), enabled=True, at=NOW, schedules=timers)
    assert user.get(URL).json()["schedules"] == timers

    def record(name):
        def add(ctx, args):
            fired.append(name)
            ctx.storage[f"{name}.{len(fired)}"] = ctx.now.isoformat()
        return add

    for name in timers:
        monkeypatch.setitem(package.server.actions, name, record(name))
    for minute in (0, 1, 15, 49, 49, 60, 90):
        runner.tick({KEY: package}, NOW + timedelta(hours=1, minutes=minute))
        _latest(owner)
    assert fired == ["build", "build", "build", "report"]
    assert len(user.get(URL + "/storage").json()["entries"]) == 4
    # Saturday runs neither weekday trigger. Replacing the map clears both.
    saturday = NOW + timedelta(days=3, hours=3)
    assert saturday.weekday() == 5
    runner.tick({KEY: package}, saturday)
    _latest(owner)
    configure(user, schedules={})
    runner.tick({KEY: package}, NOW + timedelta(days=5, hours=3))
    _latest(owner)
    assert fired == ["build", "build", "build", "report"]
