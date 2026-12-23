"""A checked snapshot is the one installed. No calls to a live GitHub."""

import io
import json
import zipfile
from pathlib import Path

import pytest

from conftest import account_of, drop_user, login, make_user, workspace_of
from gamma import config, extensions, version
from gamma.extensions import archive, market
from gamma.github_sync import remote
from gamma.integrations import create_token

BASE = "/api/extensions"
MARKET = BASE + "/market/"
KEY = "sample.palette"
REPO = "author/sample"
ADMIN = "ext_market_admin"
SHA = "a" * 40


def snapshot(files):
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w") as writer:
        for name, value in files.items():
            writer.writestr(name if isinstance(name, zipfile.ZipInfo) else "author-sample-123/" + name, value)
    return stream.getvalue()


def package(marker, *, release="1.0.0", api=2, broken=False, key=KEY):
    return snapshot({
        "gamma.json": json.dumps({"id": key, "name": "Palette", "version": release, "apiVersion": api,
                                  "views": [{"id": "colors"}], "actions": [{"id": "read"}]}),
        "ui.js": "export default () => null",
        "helper.py": f"value = '{release}'",
        "server.py": (f"from pathlib import Path\nPath({str(marker)!r}).touch()\nfrom .helper import value\n"
                      + ("raise RuntimeError('bad install')" if broken else
                         "actions = {'read': lambda ctx, args: value}")),
    })


@pytest.fixture
def admin(client, monkeypatch, tmp_path):
    monkeypatch.setenv("GAMMA_EXTENSION_INSTALL", "1")
    monkeypatch.setattr(config, "EXTENSION_PACKAGES", tmp_path / "managed")
    monkeypatch.setattr(client.app.state, "extensions", extensions.discover())
    make_user(ADMIN, "test-pw", is_admin=True)
    admin = login(ADMIN, "test-pw")
    admin.headers["X-Gamma-User"] = ADMIN
    try:
        yield admin
    finally:
        drop_user(ADMIN)


def check(admin, **kwargs):
    return admin.post(MARKET + "preview", json={"repository": REPO, **kwargs})


def accept(admin, answer):
    return admin.post(MARKET + "install", json={"token": answer["token"]})


def current(client, key=KEY):
    return next(item for item in client.get(BASE).json()["extensions"] if item["id"] == key)


def test_only_a_server_admin_session_can_manage(admin, anon, guest, monkeypatch):
    make_user("ext_market_reader", "test-pw")
    reader = login("ext_market_reader", "test-pw")
    token = create_token(account_of(ADMIN), workspace_of(ADMIN), "market", 90, scope="write")["token"]
    assert admin.get(MARKET + "catalog").json()["access"] == "manage"
    assert reader.get(MARKET + "catalog").json()["access"] == "member"
    for client, status in [(anon, 401), (guest, 403), (reader, 403)]:
        assert check(client).status_code == status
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
    assert marker.exists() and len(requests) == 2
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

    sha, body = "c" * 40, package(marker, broken=True)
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


def test_incompatible_taken_and_untrusted_inputs_never_execute(admin, tmp_path, monkeypatch):
    marker = tmp_path / "imported"
    for bad in ["https://example.com/foo/bar", "author/..", "https://github.com@localhost/owner/project"]:
        assert check(admin, repository=bad).status_code == 400
    assert check(admin, ref="../main").status_code == 400
    monkeypatch.setattr(remote.GitHub, "archive", lambda *a, **k: (SHA, body))
    body = package(marker, api=9)
    result = check(admin).json()
    assert result["state"] == "incompatible" and "token" not in result
    bundled = next(iter(admin.app.state.extensions.installed))
    body = package(marker, key=bundled)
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
    link = zipfile.ZipInfo("author-sample-123/linked")
    link.external_attr = 0o120777 << 16
    for files in [{link: "../escape"}, {"../escape": ""}, {r"..\escape": ""}, {"file:stream": ""},
                  {"a": "", "A": ""}, {"ui.pyc": ""}, {"a": "", "a/b": ""}, {"icon": ""}]:
        with pytest.raises(ValueError):
            archive.inspect_archive(snapshot(files), tmp_path)
    assert not list(tmp_path.iterdir())


def test_directory_refresh_preserves_pins_and_selects_compatible_versions_offline(admin, monkeypatch):
    from gamma.extensions import directory

    record = {"name": "Palette", "repository": "https://github.com/" + REPO,
              "manifest": {"name": "Palette", "id": KEY, "version": "3.0.0", "apiVersion": 3,
                           "views": [{"id": "new"}]},
              "releases": [{"version": "3.0.0", "apiVersion": 3, "commit": "c" * 40},
                           {"version": "2.0.0", "apiVersion": 2, "commit": SHA}]}
    calls = []

    def fetch(url, **_):
        calls.append(url)
        response = io.BytesIO(json.dumps({KEY: record}).encode())
        response.geturl = lambda: url
        return response

    monkeypatch.setattr(directory.net_guard, "guarded_urlopen", fetch)

    def listings():
        return {entry["id"]: entry for entry in admin.get(MARKET + "catalog").json()["listings"]}

    assert KEY not in listings() and not calls
    assert admin.post(MARKET + "refresh").is_success
    assert listings()[KEY]["commit"] == SHA and "views" not in listings()[KEY]
    assert calls == ["https://gammapdf.com/extensions/official.json"]
    assert KEY not in admin.app.state.extensions.installed
    record["releases"][-1]["commit"] = "b" * 40
    assert admin.post(MARKET + "refresh").status_code == 400
    assert listings()[KEY]["commit"] == SHA

    def offline(*args, **kwargs):
        raise OSError("Offline")

    monkeypatch.setattr(directory.net_guard, "guarded_urlopen", offline)
    assert admin.post(MARKET + "refresh").status_code == 400
    assert extensions.discover().listings[KEY]["commit"] == SHA
    (config.EXTENSION_PACKAGES / "catalog.json").write_text("not an index")
    assert not extensions.discover().listings


def test_install_cannot_replace_a_repository_and_retired_actions_cannot_publish(admin, tmp_path, monkeypatch):
    from gamma import jobs
    from gamma.extensions import runner, store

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
