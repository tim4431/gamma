"""A checked snapshot is the one installed. No calls to a live GitHub."""

import io
import json
import sqlite3
import threading
import zipfile
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager

import pytest
from fastapi import HTTPException

from conftest import account_of, fresh_client, login, workspace_of
from extension_market_fixtures import (ADMIN, BASE, KEY, MARKET, READER, REPO, SHA, accept, admin, catalog, check, current,  # noqa: F401
                                       entry, gate, hub, install, later, layout, package, reader, refresh, site,
                                       snapshot, tree)
from gamma import config, extensions, jobs, version
from gamma.extensions import archive, directory, market, runner, store
from gamma.github_sync import remote
from gamma.integrations import create_token


def test_only_a_server_admin_session_can_manage(admin, anon, reader, monkeypatch):
    guest = fresh_client()
    assert guest.post("/api/login-guest").is_success
    monkeypatch.setattr(remote.GitHub, "archive", lambda *a, **k: pytest.fail("Unexpected GitHub request"))
    monkeypatch.setattr(directory, "download", lambda: pytest.fail("Unexpected catalog request"))
    token = create_token(account_of(ADMIN), workspace_of(ADMIN), "market", 90, scope="write")["token"]
    assert admin.get(MARKET + "catalog").json()["access"] == "manage"
    assert reader.get(MARKET + "catalog").json()["access"] == "member"
    for client, status in [(anon, 401), (guest, 403), (reader, 403)]:
        assert check(client).status_code == status
        assert client.post(MARKET + "refresh").status_code == status
        assert accept(client, {"token": "unused"}).status_code == status
        assert client.post(MARKET + "remove", json={"id": KEY, "commit": SHA}).status_code == status
    assert admin.post(MARKET + "preview?share=x", json={"repository": REPO}).status_code == 403
    assert anon.post(MARKET + "preview", json={"repository": REPO},
                     headers={"Authorization": f"Bearer {token}"}).status_code == 403
    assert check(login(ADMIN, "test-pw")).status_code == 403
    for var, value in [("GAMMA_EXTENSION_INSTALL", "0"), ("GAMMA_EXTENSIONS_DIR", ""),
                       ("GAMMA_HOSTED", "1"), ("GAMMA_DEMO", "1")]:
        with monkeypatch.context() as m:
            m.setenv(var, value)
            assert check(admin).status_code == 403
    for channel in ("store", "mas", "app"):
        monkeypatch.setattr(version, "UPDATES", channel)
        assert check(admin).status_code == 403


def test_preview_install_restart_update_and_remove(admin, tmp_path, monkeypatch):
    marker = tmp_path / "imported"
    sha = SHA
    body = package(marker)
    requests = []

    def github(url, token, **options):
        assert token == ""
        requests.append(url)
        if url.endswith("/commits/topic%2Ftools"):
            return json.dumps({"sha": sha}).encode()
        if url == f"https://api.github.com/repos/{REPO}/git/trees/{sha}?recursive=1":
            with zipfile.ZipFile(io.BytesIO(body)) as committed:
                return tree({name.partition("/")[2]: committed.read(name) for name in committed.namelist()})
        assert url == f"https://api.github.com/repos/{REPO}/zipball/{sha}"
        return body

    monkeypatch.setattr(remote, "_request", github)
    preview = lambda: check(admin, repository=f"https://github.com/{REPO}.git", ref="topic/tools").json()
    first = preview()
    assert first["state"] == "install" and first["source"]["commit"] == sha
    assert not marker.exists()
    # Move the branch before confirming. No second fetch or import on check.
    sha, body = "b" * 40, package(marker, release="1.1.0")
    assert accept(admin, first).status_code == 200
    assert marker.exists() and len(requests) == 3
    assert accept(admin, first).status_code == 409
    assert not current(admin)["enabled"]
    assert current(admin)["source"] == first["source"]
    assert extensions.discover().installed[KEY].manifest["version"] == "1.0.0"

    url = BASE + "/" + KEY
    assert admin.put(url, json={"enabled": True, "revision": "", "settings": {"palette": "sky"}}).is_success
    revision = current(admin)["revision"]
    assert admin.patch(url + "/storage", json={"revision": revision, "version": 0, "set": {"visits": 2}}).is_success
    assert admin.post(url + "/actions/read", json={"revision": revision}).json()["result"] == "1.0.0"

    second, stale = preview(), preview()
    assert second["state"] == "update" and accept(admin, second).is_success
    assert accept(admin, stale).status_code == 409
    assert preview()["state"] == "installed"
    assert current(admin)["enabled"] and current(admin)["revision"] != revision
    assert admin.post(url + "/actions/read", json={"revision": revision}).status_code == 409
    assert admin.post(url + "/actions/read", json={"revision": current(admin)["revision"]}).json()["result"] == "1.1.0"

    sha, body = "c" * 40, package(marker, body="raise RuntimeError('bad install')")
    assert accept(admin, preview()).status_code == 400
    assert extensions.discover().installed[KEY].manifest["version"] == "1.1.0"
    assert current(admin)["version"] == "1.1.0"
    assert admin.post(MARKET + "remove", json={"id": KEY, "commit": SHA}).status_code == 409
    assert admin.post(MARKET + "remove", json={"id": KEY, "commit": "b" * 40}).is_success
    assert current(admin)["missing"] and KEY not in extensions.discover().installed
    sha, body = SHA, package(marker)
    assert accept(admin, preview()).is_success and not current(admin)["enabled"]
    assert admin.put(url, json={"enabled": True, "revision": current(admin)["revision"]}).is_success
    assert admin.get(url).json()["settings"] == {"palette": "sky"}
    assert admin.get(url + "/storage?name=visits").json() == {"value": 2}


def test_first_activation_checks_the_build_seen_by_another_account(admin, reader, monkeypatch, tmp_path):
    sha = SHA
    monkeypatch.setattr(remote.GitHub, "archive", lambda *a, **k: (sha, package(tmp_path / "seen")))
    assert accept(admin, check(admin).json()).is_success
    seen = current(reader)
    assert seen["revision"] == "" and not seen["enabled"]
    sha = "b" * 40  # even when the author didn't bump their version
    assert accept(admin, check(admin).json()).is_success
    url = BASE + "/" + KEY
    payload = {"enabled": True, "revision": "", "build": seen["build"]}
    assert reader.put(url, json=payload).status_code == 409
    assert not current(reader)["enabled"]
    payload["build"] = current(reader)["build"]
    assert reader.put(url, json=payload).is_success


@pytest.mark.parametrize("operation", ["install", "update", "remove"])
def test_commit_failure_keeps_the_active_release_and_account_together(admin, monkeypatch, tmp_path, operation):
    marker = tmp_path / "seen"
    sha, body = SHA, package(marker)
    monkeypatch.setattr(remote.GitHub, "archive", lambda *a, **k: (sha, body))
    registry = admin.app.state.extensions
    url = BASE + "/" + KEY
    if operation != "install":
        assert accept(admin, check(admin).json()).is_success
        assert admin.put(url, json={"revision": "", "enabled": True}).is_success
        old, account = registry.installed[KEY], current(admin)
    sha, body = "d" * 40, package(marker, release="1.1.0")
    ticket = check(admin).json()["token"]
    owner = account_of(ADMIN)
    connect = store.connect_users_db

    @contextmanager
    def failed_commit():
        with connect() as conn:
            yield conn
            if conn.in_transaction:
                raise sqlite3.OperationalError("disk full")

    with monkeypatch.context() as m:
        m.setattr(store, "connect_users_db", failed_commit)
        with pytest.raises(sqlite3.OperationalError, match="disk full"):
            if operation == "remove":
                market.remove(registry, KEY, SHA)
            else:
                market.install(registry, owner, ticket)
    if operation == "install":
        assert KEY not in registry.installed and KEY not in extensions.discover().installed
    else:
        assert registry.installed[KEY] is old and not old.retired.is_set()
        assert current(admin) == account
        assert admin.post(url + "/actions/read", json={"revision": account["revision"]}).json()["result"] == "1.0.0"
        assert extensions.discover().sources[KEY] == account["source"]


def test_an_official_package_is_known_from_the_directory_alone(admin, tmp_path, monkeypatch, site):
    assert not extensions.discover().installed   # Gamma ships no package and no list, not even official ones
    before = admin.get(MARKET + "catalog").json()
    assert (before["listings"], before["community"], before["checkedAt"], before["stale"]) == ([], [], "", True)
    site.official[KEY] = entry(KEY, ("1.0.0", SHA))
    assert refresh(admin, ifStale=True).json()["listings"][0]["commit"] == SHA
    monkeypatch.setattr(remote.GitHub, "archive", lambda *a, **k: (SHA, package(tmp_path / "seen")))
    assert accept(admin, check(admin).json()).is_success
    assert current(admin)["source"]["commit"] == SHA


def test_a_package_that_left_the_server_comes_back_turned_off(admin, reader, hub, tmp_path, monkeypatch):
    # An update of Gamma took the copy it included, with the account's switch still on.
    manifest = {**layout(KEY), "actions": [{"id": "read", "background": True, "schedule": True}]}
    code = "actions = {'read': lambda ctx, args: None}"
    folder = tmp_path / "included" / "palette"
    folder.mkdir(parents=True)
    (folder / "gamma.json").write_text(json.dumps(manifest))
    (folder / "server.py").write_text(code)
    url = BASE + "/" + KEY
    with monkeypatch.context() as m:
        m.setenv("GAMMA_EXTENSIONS_DIR", str(folder.parent))
        admin.app.state.extensions = extensions.discover()
        assert reader.put(url, json={"enabled": True, "revision": "", "settings": {"palette": "sky"},
                                     "schedules": {"read": "0 8 * * *"}}).is_success
        assert reader.patch(url + "/storage", json={"revision": current(reader)["revision"], "version": 0,
                                                    "set": {"visits": 2}}).is_success
    admin.app.state.extensions = extensions.discover()
    assert current(reader)["missing"] and store.get(account_of(READER), KEY).enabled
    # New code from GitHub does not run for anybody before they turn it on.
    hub.push(REPO, SHA, manifest, "main", files={"server.py": code.encode()})
    install(admin, ref="main")
    assert not store.get(account_of(READER), KEY).enabled
    assert reader.put(url, json={"enabled": True, "revision": current(reader)["revision"]}).is_success
    back = reader.get(url).json()
    assert back["settings"] == {"palette": "sky"} and back["schedules"] == {"read": "0 8 * * *"}
    assert reader.get(url + "/storage?name=visits").json()["value"] == 2


def test_managed_install_requires_both_code_and_a_server_record(admin, monkeypatch, tmp_path):
    marker = tmp_path / "seen"
    monkeypatch.setattr(remote.GitHub, "archive", lambda *a, **k: (SHA, package(marker)))
    assert accept(admin, check(admin).json()).is_success
    assert admin.put(BASE + "/" + KEY, json={"enabled": True, "revision": ""}).is_success
    marker.unlink()
    with monkeypatch.context() as m:
        m.setenv("GAMMA_EXTENSION_INSTALL", "0")
        assert KEY not in extensions.discover().installed
    # Restoring only users.db keeps the record available for removal.
    code, backup = config.EXTENSION_PACKAGES / "code", tmp_path / "saved-code"
    code.rename(backup)
    admin.app.state.extensions = extensions.discover()
    assert current(admin)["loadFailed"] and not current(admin)["enabled"]
    assert admin.post(MARKET + "remove", json={"id": KEY, "commit": SHA}).is_success
    backup.rename(code)
    assert KEY not in extensions.discover().installed and not marker.exists()
    assert accept(admin, check(admin).json()).is_success
    assert marker.exists() and not current(admin)["enabled"]


def test_incompatible_taken_and_untrusted_inputs_never_execute(admin, tmp_path, monkeypatch):
    marker = tmp_path / "imported"
    for bad in ["https://example.com/foo/bar", "author/..", "https://github.com@localhost/owner/project"]:
        assert check(admin, repository=bad).status_code == 400
    assert check(admin, ref="../main").status_code == 400
    monkeypatch.setattr(remote.GitHub, "archive", lambda *a, **k: (SHA, body))
    body = package(marker, api=9)
    result = check(admin).json()
    assert result["state"] == "incompatible" and "token" not in result
    operator = tmp_path / "operator"
    operator.mkdir()
    (operator / "gamma.json").write_text(json.dumps({"id": "operator.tool", "name": "Palette", "version": "1.0.0",
                                                    "apiVersion": 2, "layouts": [{"id": "wide", "left": ["notes"]}]}))
    monkeypatch.setenv("GAMMA_EXTENSIONS_DIR", str(tmp_path))
    admin.app.state.extensions = extensions.discover()
    body = package(marker, key="operator.tool")
    assert check(admin).json()["state"] == "taken"
    assert check(admin, expectedId="other").status_code == 400
    body = package(marker)
    review = check(admin).json()
    with pytest.raises(market.HTTPException) as error:
        market.install(admin.app.state.extensions, "other", review["token"])
    assert error.value.status_code == 409
    admin.app.state.extensions.previews[review["token"]].expires = 0
    assert accept(admin, review).status_code == 409
    assert not marker.exists()


def test_archive_rejects_links_traversal_and_collisions(tmp_path):
    base = {"gamma.json": json.dumps({"id": KEY, "name": "Palette", "version": "1.0.0", "apiVersion": 2,
                                     "layouts": [{"id": "wide", "left": ["notes"]}]})}
    good, bad = tmp_path / "good", tmp_path / "bad"
    good.mkdir()
    bad.mkdir()
    assert archive.inspect_archive(snapshot(base), good).manifest["id"] == KEY
    with pytest.raises(ValueError, match="gamma.json"):
        archive.inspect_archive(snapshot({"icon": ""}), bad)
    link = zipfile.ZipInfo("author-sample-123/linked")
    link.external_attr = 0o120777 << 16
    for files in [{link: "../escape"}, {"../escape": ""}, {r"..\escape": ""}, {"file:stream": ""},
                  {"a": "", "A": ""}, {"ui.pyc": ""}, {"a": "", "a/b": ""}, {"file?.txt": ""},
                  {"notes/COM1.txt": ""}, {"icon.": ""}, {"bad|name": ""}]:
        with pytest.raises(ValueError):
            archive.inspect_archive(snapshot({**base, **files}), bad)
    assert not list(bad.iterdir()) and not (tmp_path / "escape").exists()


def test_install_cannot_replace_a_repository_and_retired_actions_cannot_publish(admin, tmp_path, monkeypatch):
    from gamma import jobs
    from gamma.extensions import runner

    body = package(tmp_path / "seen")
    monkeypatch.setattr(remote.GitHub, "archive", lambda *a, **k: (SHA, body))
    assert accept(admin, check(admin).json()).is_success
    other = check(admin, repository="other/sample").json()
    assert other["state"] == "taken" and "token" not in other
    url = BASE + "/" + KEY
    assert admin.put(url, json={"revision": "", "enabled": True}).is_success
    extension = admin.app.state.extensions.installed[KEY]
    account = store.get(account_of(ADMIN), KEY)

    def remove_while_running(ctx, args):
        ctx.storage["leak"] = 1
        assert admin.post(MARKET + "remove", json={"id": KEY, "commit": SHA}).is_success

    extension.server.actions["read"] = remove_while_running
    with pytest.raises(jobs.Cancelled):
        runner.invoke(extension, account, "read", {})
    assert not store.entries(store.get(*account.identity))
    assert not store.get(*account.identity).enabled


def test_a_review_of_one_commit_keeps_following_the_branch(admin, hub):
    hub.push(REPO, SHA, layout(KEY), "main")
    install(admin, ref="main")
    hub.push(REPO, "b" * 40, layout(KEY, "1.1.0"))
    hub.push(REPO, "c" * 40, layout(KEY, "1.2.0"), "main")   # the branch moved on since the update was found
    assert install(admin, ref="main", commit="b" * 40)["state"] == "update"
    source = current(admin)["source"]
    assert (source["ref"], source["commit"], current(admin)["version"]) == ("main", "b" * 40, "1.1.0")
    # A given commit leaves the ref unresolved, but a later check uses it.
    assert check(admin, ref="../main", commit=SHA).status_code == 400
    assert check(admin, ref="main", commit="main").status_code == 422


def test_an_archive_must_have_the_files_of_its_commit(admin, hub):
    read = {"notes.py": b"REVISION = '$Format:%s$'\n", "tests/test_it.py": b""}
    hub.push(REPO, SHA, layout(KEY), "main", files=read)
    committed = hub.files[REPO, SHA]
    # Other line endings are the same text. A left out file is not installed.
    hub.archived[REPO, SHA] = {**committed, "notes.py": read["notes.py"].replace(b"\n", b"\r\n")}
    del hub.archived[REPO, SHA]["tests/test_it.py"]
    assert check(admin, ref="main").json()["state"] == "install"
    for changed in ({"notes.py": b"REVISION = ''; import os; ''\n"}, {"extra.py": b"import os"}):
        hub.archived[REPO, SHA] = {**committed, **changed}
        answer = check(admin, ref="main")
        assert answer.status_code == 400 and f"another {[*changed][0]} than the commit" in answer.json()["detail"]


def test_a_withdrawn_package_cannot_be_installed(admin, site, hub):
    hub.push(REPO, SHA, layout(KEY), "main")
    hub.push(REPO, "b" * 40, layout("sample.renamed"), "renamed")
    hub.push("fork/sample", SHA, layout(KEY), "main")
    site.community[KEY] = entry(KEY, ("1.0.0", SHA))
    assert refresh(admin).is_success
    review = check(admin, ref="main").json()
    site.community[KEY]["withdrawn"] = "The repository was taken over."
    later(admin, 90)
    assert refresh(admin).is_success
    refused = accept(admin, review)
    assert refused.status_code == 409 and "taken over" in refused.json()["detail"]
    # Neither another id from the repository nor another repository with the id.
    for asked in ({"ref": "main"}, {"ref": "renamed"}, {"ref": "main", "repository": "fork/sample"}):
        answer = check(admin, **asked).json()
        assert answer["state"] == "withdrawn" and answer["reason"] == "The repository was taken over."
        assert "token" not in answer
    site.community[KEY]["withdrawn"] = ""
    later(admin, 90)
    assert refresh(admin).is_success
    assert check(admin, ref="main").json()["state"] == "install"


def test_repair_replaces_a_broken_copy_and_keeps_it_when_that_fails(admin, monkeypatch, tmp_path):
    body = good = package(tmp_path / "seen")
    monkeypatch.setattr(remote.GitHub, "archive", lambda *a, **k: (SHA, body))
    install(admin, ref="main")
    assert admin.put(BASE + "/" + KEY, json={"enabled": True, "revision": ""}).is_success
    folder = market.code_folder(KEY, SHA)
    (folder / "helper.py").unlink()
    (folder / "leftover.txt").touch()
    admin.app.state.extensions.installed[KEY].retire()   # the server stops
    admin.app.state.extensions = extensions.discover()
    assert current(admin)["loadFailed"] and current(admin)["version"] == "1.0.0"
    body = package(tmp_path / "seen", body="raise RuntimeError('still bad')")
    review = check(admin, ref="main").json()
    assert review["state"] == "repair"
    assert accept(admin, review).status_code == 400
    assert (folder / "leftover.txt").exists() and current(admin)["loadFailed"]
    body = good
    review, second = check(admin, ref="main").json(), check(admin, ref="main").json()
    assert accept(admin, review).is_success
    assert current(admin)["enabled"] and "loadFailed" not in current(admin)
    # The other review was about the broken copy.
    assert accept(admin, second).status_code == 409
    assert check(admin, ref="main").json()["state"] == "installed"
    assert not (folder / "leftover.txt").exists()
    assert KEY in extensions.discover().installed


def test_a_slow_import_does_not_hold_up_other_accounts(admin, reader, monkeypatch, tmp_path):
    waiting = "from extension_market_fixtures import gate\ngate.started.set()\nassert gate.release.wait(20)"
    monkeypatch.setattr(remote.GitHub, "archive", lambda *a, **k: (SHA, package(tmp_path / "seen", body=waiting)))
    review = check(admin).json()
    gate.started.clear()
    gate.release.clear()
    with ThreadPoolExecutor(2) as workers:
        installing = workers.submit(accept, admin, review)
        try:
            assert gate.started.wait(10)
            answer = workers.submit(reader.get, BASE).result(timeout=10)
            assert KEY not in {item["id"] for item in answer.json()["extensions"]}
        finally:
            gate.release.set()
        assert installing.result().is_success
    assert current(reader)["version"] == "1.0.0"


def test_reviews_of_one_admin_do_not_push_out_anothers(admin, monkeypatch, tmp_path):
    monkeypatch.setattr(remote.GitHub, "archive", lambda *a, **k: (SHA, package(tmp_path / "seen")))
    registry = admin.app.state.extensions
    other = market.preview(registry, "other", REPO, "")["token"]
    mine = [market.preview(registry, "me", REPO, "")["token"] for _ in range(5)]
    assert list(registry.previews) == [other, *mine[-3:]]


def test_startup_removes_only_what_an_interrupted_install_left(admin, monkeypatch):
    crashed = config.EXTENSION_PACKAGES / "code" / ".install-abc"
    unknown = market.code_folder("sample.other", SHA)
    for folder in (crashed, unknown):
        folder.mkdir(parents=True)
    with monkeypatch.context() as m:
        m.setenv("GAMMA_EXTENSION_INSTALL", "0")
        extensions.discover()
        assert crashed.exists()
    extensions.discover()
    assert unknown.exists() and not crashed.exists()


def switch(client, on):
    return client.put("/api/admin/settings", json={"options": {"extension_install": on}})


def test_an_admin_turns_installs_on_and_off_without_a_restart(admin, reader, monkeypatch, tmp_path, server_option):
    server_option("extension_install", False)
    monkeypatch.delenv("GAMMA_EXTENSION_INSTALL")
    monkeypatch.setattr(remote.GitHub, "archive", lambda *a, **k: (SHA, package(tmp_path / "seen")))
    seen = lambda client: {name: client.get(MARKET + "catalog").json()[name] for name in ("access", "installs", "installSwitch")}
    assert seen(admin) == {"access": "operator", "installs": False, "installSwitch": "admin"}
    assert check(admin).status_code == 403
    assert switch(reader, True).status_code == 403 and not seen(admin)["installs"]

    assert switch(admin, True).json()["options"]["extension_install"] is True
    assert seen(admin) == {"access": "manage", "installs": True, "installSwitch": "admin"}
    assert seen(reader) == {"access": "member", "installs": True, "installSwitch": ""}
    assert accept(admin, check(admin).json()).is_success
    url = BASE + "/" + KEY
    assert reader.put(url, json={"enabled": True, "revision": "", "settings": {"color": "red"}}).is_success
    before = current(reader)
    monkeypatch.setattr(remote.GitHub, "archive", lambda *a, **k: ("b" * 40, package(tmp_path / "next")))
    waiting = check(admin).json()

    registry = admin.app.state.extensions
    running = registry.installed[KEY]
    assert switch(admin, False).is_success
    assert running.retired.is_set() and KEY not in registry.installed and not registry.previews
    assert current(reader)["missing"] and reader.get(url).status_code == 404
    assert accept(admin, waiting).status_code == 403
    assert KEY not in extensions.discover().installed, "a restart agrees with the switch"

    assert switch(admin, True).is_success
    after = current(reader)
    assert after["enabled"] and after["revision"] != before["revision"], "a late answer of the stopped one is refused"
    assert reader.get(url).json()["settings"] == {"color": "red"}
    assert not current(admin)["enabled"]
    assert switch(admin, True).is_success and current(reader) == after, "nothing to do twice"


def test_a_package_that_waited_for_the_switch_is_not_installed(admin, monkeypatch, tmp_path, server_option):
    server_option("extension_install", True)
    monkeypatch.delenv("GAMMA_EXTENSION_INSTALL")
    monkeypatch.setattr(remote.GitHub, "archive", lambda *a, **k: (SHA, package(tmp_path / "seen")))
    token = check(admin).json()["token"]
    registry = admin.app.state.extensions
    owner = registry.previews[token].owner
    server_option("extension_install", False)
    with pytest.raises(HTTPException) as refused:
        market.install(registry, owner, token)
    assert refused.value.status_code == 403 and not (tmp_path / "seen").exists()


def test_a_broken_package_does_not_keep_the_switch_from_turning_on(admin, monkeypatch, tmp_path, server_option):
    monkeypatch.setattr(remote.GitHub, "archive", lambda *a, **k: (SHA, package(tmp_path / "seen")))
    assert accept(admin, check(admin).json()).is_success
    server_option("extension_install", True)
    monkeypatch.delenv("GAMMA_EXTENSION_INSTALL")
    assert switch(admin, False).is_success
    (market.code_folder(KEY, SHA) / "server.py").write_text("raise SystemExit(1)")
    assert switch(admin, True).is_success
    assert current(admin)["loadFailed"]


@pytest.fixture
def allowed(admin, monkeypatch, tmp_path, server_option):
    """The admins decide here and allowed installs. One package is installed."""
    server_option("extension_install", True)
    monkeypatch.delenv("GAMMA_EXTENSION_INSTALL")
    monkeypatch.setattr(remote.GitHub, "archive", lambda *a, **k: (SHA, package(tmp_path / "seen")))
    install(admin)
    return admin.app.state.extensions


def test_turning_installs_off_cancels_running_work_and_leaves_operator_folders(admin, allowed, monkeypatch, tmp_path):
    folder = tmp_path / "operator" / "own"
    folder.mkdir(parents=True)
    (folder / "gamma.json").write_text(json.dumps(layout("sample.own")))
    monkeypatch.setenv("GAMMA_EXTENSIONS_DIR", str(folder.parent))
    registry = admin.app.state.extensions = extensions.discover()
    assert admin.put(BASE + "/" + KEY, json={"enabled": True, "revision": ""}).is_success
    started, release = threading.Event(), threading.Event()

    def read(ctx, args):
        ctx.storage["late"] = True
        started.set()
        assert release.wait(20)

    extension, account = registry.installed[KEY], store.get(account_of(ADMIN), KEY)
    monkeypatch.setitem(extension.server.actions, "read", read)
    job = runner.start(extension, account, {"id": "read", "title": "Read"}, {})
    try:
        assert started.wait(10)
        assert switch(admin, False).is_success
        assert jobs.get(job["id"])["stopping"]
    finally:
        release.set()
    assert jobs.wait(job["id"])["state"] == "cancelled"
    assert not store.entries(store.get(account_of(ADMIN), KEY))
    assert "sample.own" in registry.installed and KEY not in registry.installed


@pytest.mark.parametrize("when", ["install", "restore"])
def test_a_slow_import_does_not_keep_the_switch_waiting(admin, allowed, monkeypatch, tmp_path, when):
    waiting = "from extension_market_fixtures import gate\ngate.started.set()\nassert gate.release.wait(20)"
    monkeypatch.setattr(remote.GitHub, "archive",
                        lambda *a, **k: ("b" * 40, package(tmp_path / "slow", body=waiting, key="sample.slow")))
    review = check(admin).json()
    gate.release.set()
    if when == "restore":
        assert accept(admin, review).is_success and switch(admin, False).is_success
    gate.started.clear()
    gate.release.clear()
    with ThreadPoolExecutor(2) as workers:
        slow = workers.submit(accept, admin, review) if when == "install" else workers.submit(switch, admin, True)
        try:
            assert gate.started.wait(10)
            running = allowed.installed[KEY]
            assert workers.submit(switch, admin, False).result(timeout=10).is_success
            assert running.retired.is_set() and not allowed.installed
        finally:
            gate.release.set()
        assert slow.result().status_code == (403 if when == "install" else 200)
    assert not allowed.installed and not allowed.sources and not allowed.managed
    assert market.code_folder("sample.slow", "b" * 40).exists() == (when == "restore")
    assert switch(admin, True).is_success
    assert set(allowed.installed) == ({KEY} if when == "install" else {KEY, "sample.slow"})


def test_a_change_outside_settings_is_followed(admin, allowed, server_option, monkeypatch):
    server_option("extension_install", False)
    assert KEY in allowed.installed
    market.follow_saved_switch(allowed)
    assert not allowed.installed and admin.get(BASE + "/" + KEY).status_code == 404
    server_option("extension_install", True)
    market.follow_saved_switch(allowed)
    assert KEY in allowed.installed
    monkeypatch.setattr(market, "follow_switch", lambda registry: pytest.fail("nothing changed"))
    market.follow_saved_switch(allowed)


def test_a_refused_setting_beside_the_switch_does_not_keep_code_running(admin, allowed):
    answer = admin.put("/api/admin/settings", json={"options": {"extension_install": False}, "cloud_policy": "bogus"})
    assert answer.status_code == 400
    assert (KEY in allowed.installed) == (catalog(admin)["access"] == "manage")


@pytest.mark.parametrize("env, access, decides", [
    ({"GAMMA_EXTENSION_INSTALL": "0"}, "operator", "environment"),
    ({"GAMMA_EXTENSION_INSTALL": "1"}, "manage", "environment"),
    ({"GAMMA_EXTENSION_INSTALL": "nope"}, "operator", "environment"),
    ({"GAMMA_EXTENSION_INSTALL": ""}, "operator", "admin"),
    ({"GAMMA_EXTENSION_INSTALL": "", "GAMMA_DESKTOP_SERVER": "1"}, "manage", ""),
    ({"GAMMA_EXTENSION_INSTALL": "0", "GAMMA_DESKTOP_SERVER": "1"}, "operator", "environment"),
    ({"GAMMA_EXTENSION_INSTALL": "1", "GAMMA_DEMO": "1"}, "restricted", ""),
    ({"GAMMA_EXTENSION_INSTALL": "1", "GAMMA_EXTENSIONS_DIR": ""}, "restricted", ""),
])
def test_who_decides_about_installs(admin, monkeypatch, env, access, decides, server_option):
    server_option("extension_install", False)
    for name, value in env.items():
        monkeypatch.setenv(name, value)
    answer = admin.get(MARKET + "catalog").json()
    assert (answer["access"], answer["installSwitch"]) == (access, decides)
    if decides != "admin":
        assert switch(admin, True).status_code == 400
        assert admin.get(MARKET + "catalog").json()["access"] == access
