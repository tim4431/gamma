"""The directory only grows, its refresh is quiet, and updates and READMEs
come from where the package says. No calls to gammapdf.com or GitHub."""

import io
import json
import logging
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from PIL import Image

from conftest import fresh_client, login
from extension_market_fixtures import (KEY, MARKET, READER, REPO, SHA, admin, catalog, current, entry, hub,  # noqa: F401
                                       install, later, layout, reader, refresh, site)
from gamma import config, extensions, version
from gamma.extensions import directory, market
from gamma.github_sync import remote
from gamma.registry_http import BodyCache

NEXT, THIRD = "b" * 40, "c" * 40
CARDS = "lab.cards"


def names(rows):
    return {row["id"] for row in rows}


def listing(client, key, section="listings"):
    return next((row for row in catalog(client)[section] if row["id"] == key), None)


def png(size=(2, 2)):
    stream = io.BytesIO()
    Image.new("RGB", size, "white").save(stream, "PNG")
    return stream.getvalue()


# --- refreshing ---------------------------------------------------------------

def test_opening_refreshes_for_everyone_and_only_an_admin_asks(admin, reader, anon, site):
    guest = fresh_client()
    assert guest.post("/api/login-guest").is_success
    site.official[KEY] = entry(KEY, ("1.0.0", SHA), stars=42)
    assert catalog(reader)["stale"] and not site.calls
    # The last one names nobody, as a form on another site would not.
    for client, status in [(anon, 401), (guest, 403), (login(READER, "test-pw"), 403)]:
        assert refresh(client, ifStale=True).status_code == status
    assert reader.post(MARKET + "refresh?share=x", json={"ifStale": True}).status_code == 403
    assert refresh(reader).status_code == 403
    assert refresh(reader, ifStale="true").status_code == 422
    assert not site.calls
    answer = refresh(reader, ifStale=True).json()
    assert answer["access"] == "member" and answer["installs"] and answer["checkedAt"] and not answer["stale"]
    assert listing(reader, KEY)["stars"] == 42 and site.calls == 1
    assert refresh(reader, ifStale=True).is_success and refresh(admin).is_success
    assert site.calls == 1   # both answered from a copy of this minute
    later(admin, 90)
    assert refresh(reader, ifStale=True).is_success and site.calls == 1
    assert admin.post(MARKET + "refresh").json()["access"] == "manage" and site.calls == 2
    later(admin, 7 * 3600)
    assert catalog(reader)["stale"]
    assert refresh(reader, ifStale=True).is_success and site.calls == 3


def test_servers_that_must_not_ask_send_nothing(admin, reader, site, server_option, monkeypatch):
    site.official[KEY] = entry(KEY, ("1.0.0", SHA))

    def silent(asked):
        answer = refresh(reader, ifStale=True)
        assert answer.is_success and not answer.json()["online"] and not answer.json()["stale"]
        assert refresh(admin).status_code == asked and not site.calls

    for var, value in [("GAMMA_EXTENSIONS_DIR", ""), ("GAMMA_HOSTED", "1"), ("GAMMA_DEMO", "1")]:
        with monkeypatch.context() as m:
            m.setenv(var, value)
            silent(403)
    for channel in ("store", "mas", "app"):
        with monkeypatch.context() as m:
            m.setattr(version, "UPDATES", channel)
            silent(403)
    server_option("extension_directory", False)
    silent(200)
    server_option("extension_directory", True)
    # Browsing needs no permission to install.
    monkeypatch.setenv("GAMMA_EXTENSION_INSTALL", "0")
    answer = refresh(admin).json()
    assert (answer["access"], answer["installs"], answer["online"]) == ("operator", False, True)
    assert KEY in names(answer["listings"]) and site.calls == 1
    assert KEY in extensions.discover().directory.official


def test_one_refresh_runs_and_only_a_person_who_asked_waits_for_it(admin, site, monkeypatch):
    registry = admin.app.state.extensions
    assert refresh(admin).is_success
    later(admin, 7 * 3600)
    site.official[KEY] = entry(KEY, ("1.0.0", SHA))
    started, release = threading.Event(), threading.Event()

    def slow():
        started.set()
        assert release.wait(20)
        return site.download()

    monkeypatch.setattr(directory, "download", slow)
    with ThreadPoolExecutor(2) as workers:
        first = workers.submit(market.refresh, registry, force=False)
        try:
            assert started.wait(10)
            market.refresh(registry, force=False)   # returns although the first one runs
            assert not first.done() and KEY not in names(catalog(admin)["listings"])
            asked = workers.submit(market.refresh, registry, force=True)
        finally:
            release.set()
        first.result()
        asked.result()
    assert site.calls == 2 and KEY in names(catalog(admin)["listings"])


def test_the_first_opening_waits_for_a_refresh_that_runs_already(admin, reader, site, monkeypatch):
    # Without a copy there is nothing to show meanwhile. A dialog opened
    # right after another one would stay empty.
    site.official[KEY] = entry(KEY, ("1.0.0", SHA))
    started, release = threading.Event(), threading.Event()

    def slow():
        started.set()
        assert release.wait(20)
        return site.download()

    monkeypatch.setattr(directory, "download", slow)
    with ThreadPoolExecutor(2) as workers:
        first = workers.submit(market.refresh, admin.app.state.extensions, force=False)
        try:
            assert started.wait(10)
            second = workers.submit(refresh, reader, ifStale=True)
            time.sleep(0.2)
            assert not second.done()
        finally:
            release.set()
        first.result()
        answer = second.result().json()
    assert names(answer["listings"]) == {KEY} and not answer["stale"] and site.calls == 1


def test_a_list_read_while_a_refresh_ends_is_current_or_says_it_is_stale(admin, site, monkeypatch):
    # An empty list that calls itself current is never asked for again.
    registry, access = admin.app.state.extensions, market.access
    site.official[KEY] = entry(KEY, ("1.0.0", SHA))

    def ends_meanwhile():
        market.refresh(registry, force=False)
        return access()

    monkeypatch.setattr(market, "access", ends_meanwhile)
    answer = market.catalog(registry, False)
    assert site.calls == 1 and (answer["stale"] or names(answer["listings"]) == {KEY})


def test_a_server_that_never_read_the_directory_lists_nothing(admin, reader, site, monkeypatch):
    site.official[KEY] = entry(KEY, ("1.0.0", SHA))

    def offline():
        raise OSError("Offline")

    with monkeypatch.context() as m:
        m.setattr(directory, "download", offline)
        answer = refresh(reader, ifStale=True).json()
    assert (answer["listings"], answer["community"], answer["checkedAt"]) == ([], [], "")
    assert (answer["problem"], answer["stale"]) == ("offline", False)
    assert names(refresh(admin).json()["listings"]) == {KEY}


def test_a_failure_keeps_the_copy_and_pauses_automatic_refreshes(admin, reader, site, server_option, monkeypatch):
    site.official[KEY] = entry(KEY, ("1.0.0", SHA))
    assert refresh(admin).is_success
    later(admin, 7 * 3600)
    checked = catalog(admin)["checkedAt"]
    attempts = []

    def offline():
        attempts.append(1)
        raise OSError("Offline")

    with monkeypatch.context() as m:
        m.setattr(directory, "download", offline)
        answer = refresh(reader, ifStale=True).json()
        assert (answer["problem"], answer["stale"], answer["checkedAt"]) == ("offline", False, checked)
        assert KEY in names(answer["listings"])
        assert refresh(reader, ifStale=True).is_success and len(attempts) == 1
        assert refresh(admin).json()["problem"] == "offline" and len(attempts) == 2
        admin.app.state.extensions.retry_at = 0   # ten minutes later
        assert refresh(reader, ifStale=True).is_success and len(attempts) == 3
        # Nothing is amiss once an admin turns the directory off.
        server_option("extension_directory", False)
        assert [catalog(who)["problem"] for who in (admin, reader)] == ["", ""]
        server_option("extension_directory", True)
        assert catalog(reader)["problem"] == "offline"
    assert refresh(admin).json()["problem"] == ""


# --- what is accepted ---------------------------------------------------------

def test_refresh_preserves_pins_and_selects_compatible_versions_offline(admin, monkeypatch):
    record = entry(KEY, ("3.0.0", THIRD, 3), ("2.0.0", SHA))
    published = {KEY: record}
    calls = []

    def fetch(request, **_):
        assert request.get_header("User-agent") == "gamma-server"   # the site refuses Python's own
        calls.append(request.full_url)
        response = io.BytesIO(json.dumps({"schema": 1, "official": published, "community": {}}).encode())
        response.geturl = lambda: request.full_url
        return response

    def again():
        later(admin, 90)
        return refresh(admin).json()["problem"]

    monkeypatch.setattr(directory.net_guard, "guarded_urlopen", fetch)
    assert not listing(admin, KEY) and not calls
    assert refresh(admin).is_success
    assert listing(admin, KEY)["commit"] == SHA and "layouts" not in listing(admin, KEY)
    assert [row["compatible"] for row in listing(admin, KEY)["releases"]] == [False, True]
    assert calls == ["https://gammapdf.com/extensions/index.json"]
    assert KEY not in admin.app.state.extensions.installed
    # Forgetting a pin during a partial refresh would let it be rewritten
    # on the next one, including after a restart.
    published = {"sample.other": entry("sample.other", ("1.0.0", SHA), repo="author/other")}
    assert again() == "offline"
    admin.app.state.extensions = extensions.discover()
    assert listing(admin, KEY)["commit"] == SHA
    published = {KEY: record}
    record["releases"][-1]["commit"] = NEXT
    assert again() == "offline"
    assert listing(admin, KEY)["commit"] == SHA
    for damaged in ("not an index", "[]", '{"schema": 2, "official": {}, "community": {}}'):
        (config.EXTENSION_PACKAGES / "catalog.json").write_text(damaged)
        assert KEY not in directory.current(extensions.discover()).official


def test_a_release_for_a_newer_gamma_hides_nothing_this_one_can_run(admin, site):
    """It may have fields and permissions this server does not know. Asking
    for the API that has them is what keeps the directory readable."""
    def ahead(key, *releases, **more):
        published = entry(key, *releases, **more)
        published["manifest"].update(permissions={"files": "Reads them."}, actions=[{"id": "run", "stream": True}])
        return published

    site.official[KEY] = ahead(KEY, ("1.1.0", NEXT, "^2.99.0"), ("1.0.0", SHA))
    site.official["sample.new"] = ahead("sample.new", ("1.0.0", SHA, "^2.99.0"), repo="author/new")
    site.official["sample.other"] = entry("sample.other", ("1.0.0", SHA), repo="author/other")
    assert not refresh(admin).json()["problem"]
    assert (listing(admin, KEY)["version"], listing(admin, KEY)["commit"]) == ("1.0.0", SHA)
    assert listing(admin, "sample.new")["incompatible"] and not listing(admin, "sample.other").get("incompatible")
    # The same fields without that would cost everybody the whole index.
    site.official["sample.new"] = ahead("sample.new", ("1.0.0", SHA), repo="author/new")
    later(admin, 90)
    assert refresh(admin).json()["problem"] == "offline"


def test_a_listing_says_what_a_release_asks_for_and_offers_the_chat(admin, site):
    site.official[KEY] = entry(KEY, ("1.0.0", SHA, "^2.1.0"))
    site.official[KEY]["manifest"].update(permissions={"ai": "Writes a digest."}, actions=[
        {"id": "list", "chat": {"description": "Lists it", "changes": False}}, {"id": "run"}])
    site.official["sample.old"] = entry("sample.old", ("1.0.0", SHA), repo="author/old")
    assert not refresh(admin).json()["problem"]
    assert listing(admin, KEY)["permissions"] == {"ai": "Writes a digest."}
    assert [action["chat"] and action["chat"]["changes"] for action in listing(admin, KEY)["actions"]] == [False, None]
    assert listing(admin, "sample.old")["permissions"] == {}


def test_the_published_index_is_checked_for_what_older_servers_refuse(tmp_path):
    """The maintainers' tool runs by itself, without a server."""
    def check(api, **fields):
        published = entry(KEY, ("1.1.0", NEXT, api), ("1.0.0", SHA))
        published["manifest"].update(fields)
        path = tmp_path / "index.json"
        path.write_text(json.dumps({"schema": 1, "official": {KEY: published}, "community": {}}))
        tool = Path(__file__).resolve().parents[2] / "tools/extension_directory.py"
        done = subprocess.run([sys.executable, tool, "--index", path, "check"], capture_output=True, text=True)
        return done.returncode, done.stdout + done.stderr

    asks = {"permissions": {"ai": "Writes a digest."}}
    offers = {"actions": [{"id": "run", "chat": {"description": "Runs it"}}]}
    assert check("^2.1.0", **asks, **offers)[0] == 0
    for api in (2, "^2.0.0"):
        assert check(api)[0] == 0
        for field, value in {"permissions": asks, "chat": offers}.items():
            code, answer = check(api, **value)
            assert code == 1 and f'{field} needs "apiVersion": "^2.1.0"' in answer


def test_the_catalog_of_the_first_marketplace_keeps_its_pins(admin, site):
    config.EXTENSION_PACKAGES.mkdir()
    path = config.EXTENSION_PACKAGES / "catalog.json"
    path.write_text(json.dumps({KEY: entry(KEY, ("1.0.0", SHA))}))
    admin.app.state.extensions = extensions.discover()
    assert listing(admin, KEY)["commit"] == SHA
    assert catalog(admin)["checkedAt"] == "" and catalog(admin)["stale"]
    site.official[KEY] = entry(KEY, ("1.1.0", NEXT), ("1.0.0", THIRD))
    assert refresh(admin).json()["problem"] and listing(admin, KEY)["version"] == "1.0.0"
    site.official[KEY] = entry(KEY, ("1.1.0", NEXT), ("1.0.0", SHA))
    assert not refresh(admin).json()["problem"] and listing(admin, KEY)["version"] == "1.1.0"
    assert json.loads(path.read_bytes())["official"][KEY]["releases"][0]["commit"] == NEXT


def test_a_bad_community_entry_is_left_out_alone(admin, site, caplog):
    site.official[KEY] = entry(KEY, ("1.0.0", SHA))
    kept = {"lab.gone": entry("lab.gone", ("1.0.0", SHA), repo="lab/gone"),
            "lab.moved": entry("lab.moved", ("1.0.0", SHA), repo="lab/moved"),
            "lab.pulled": entry("lab.pulled", ("1.0.0", SHA), repo="lab/pulled", withdrawn="Broken.")}
    site.community = {**kept, "lab.promoted": entry("lab.promoted", ("1.0.0", SHA), repo="lab/promoted")}
    assert refresh(admin).is_success
    site.community = {
        CARDS: entry(CARDS, ("0.3.0", SHA), repo="lab/cards", stars=128, updated="2026-11-02T00:00:00Z"),
        "lab.moved": entry("lab.moved", ("1.1.0", NEXT), ("1.0.0", THIRD), repo="lab/moved"),
        "lab.pulled": entry("lab.pulled", ("1.0.0", SHA), repo="lab/pulled"),
        KEY: entry(KEY, ("9.0.0", THIRD), repo="lab/impostor"),
        "lab.copy": entry("lab.copy", ("1.0.0", THIRD)),
        "lab.typo": {**entry("lab.typo", ("1.0.0", THIRD), repo="lab/typo"), "stars": "many"},
        "lab.empty": None,
    }
    site.official["lab.promoted"] = entry("lab.promoted", ("1.1.0", NEXT), ("1.0.0", SHA), repo="lab/promoted")
    later(admin, 90)
    with caplog.at_level(logging.WARNING):
        assert not refresh(admin).json()["problem"]
    for left_out in ("lab.gone", "lab.moved", "lab.pulled", KEY, "lab.copy", "lab.typo", "lab.empty"):
        assert sum(f"entry {left_out!r}" in line for line in caplog.messages) == 1, left_out

    def accepted():
        # Released clients call every one of the listings official.
        answer = catalog(admin)
        assert {KEY, "lab.promoted"} <= names(answer["listings"])
        assert not names(answer["listings"]) & {CARDS, *kept}
        assert names(answer["community"]) == {CARDS, *kept}
        assert listing(admin, KEY)["repository"] == REPO
        assert listing(admin, "lab.moved", "community")["releases"][0]["commit"] == SHA
        assert listing(admin, "lab.pulled", "community")["withdrawn"] == "Broken."
        assert listing(admin, CARDS, "community")["channel"] == "community"

    accepted()
    # The refused entries were not stored either.
    admin.app.state.extensions = extensions.discover()
    accepted()
    # A promotion that changes a release is refused with the whole index.
    site.official[CARDS] = entry(CARDS, ("0.3.0", THIRD), repo="lab/cards")
    later(admin, 90)
    assert refresh(admin).json()["problem"]
    accepted()


# --- updates ------------------------------------------------------------------

def test_updates_follow_what_was_installed(admin, site, hub):
    # name: (installed ref, what the author pushes later as (version, API,
    # refs, tags), the expected (ref, version, compatible))
    cases = {
        "branch": ("main", [("1.0.0", 2, ("main",), ())], ("main", "1.0.0", True)),
        "default": ("", [("1.1.0", 9, ("HEAD",), ())], ("", "1.1.0", False)),
        "quiet": ("main", [("1.1.0", 2, ("next",), ("v1.1.0",))], None),
        "pinned": (SHA, [("1.1.0", 2, ("main",), ("v1.1.0",))], None),
        "tagged": ("v1.0.0", [("1.1.0", 2, (), ("v1.1.0", "nightly")), ("1.2.0", 9, (), ("v1.2.0",)),
                              ("0.9.0", 2, ("main",), ("v1.3.0",))], ("v1.1.0", "1.1.0", True)),
        "newer": ("v1.0.0", [("2.0.0", 9, (), ("v2.0.0",))], ("v2.0.0", "2.0.0", False)),
        "numbered": ("2.1.0", [("1.1.0", 2, ("2.1.0",), ())], ("2.1.0", "1.1.0", True)),
        "renamed": ("main", [("other", 2, ("main",), ())], None),
    }
    for name, (ref, _, _) in cases.items():
        hub.push("author/" + name, SHA, layout("sample." + name), "main", "HEAD", "2.1.0", tags=("v1.0.0",))
        install(admin, repository="author/" + name, ref=ref)
    commits = {}
    for n, (name, (_, pushes, _)) in enumerate(cases.items()):
        for m, (release, api, refs, tags) in enumerate(pushes):
            commits[name, release] = sha = f"{n}{m}" * 20
            manifest = layout("sample.other") if release == "other" else layout("sample." + name, release, api)
            hub.push("author/" + name, sha, manifest, *refs, tags=tags)
    hub.asked.clear()
    # Opening the marketplace never tells GitHub what is installed.
    assert refresh(admin, ifStale=True).json()["updates"] == [] and not hub.asked
    answer = refresh(admin).json()
    assert answer["problem"] == ""
    found = {row["id"].removeprefix("sample."): row for row in answer["updates"]}
    expected = {name: want for name, (_, _, want) in cases.items() if want}
    assert {name: (row["ref"], row["version"], row["compatible"]) for name, row in found.items()} == expected
    assert all(row["commit"] == commits[name, row["version"]] and not row["listed"] for name, row in found.items())
    assert not any("author/pinned" in url for url in hub.asked)
    # An answer is about the installed commit, and the update keeps the branch.
    row = found["branch"]
    install(admin, repository=row["repository"], ref=row["ref"], commit=row["commit"])
    assert current(admin, "sample.branch")["source"]["ref"] == "main"
    assert names(catalog(admin)["updates"]) == {"sample." + name for name in expected} - {"sample.branch"}


def test_a_listed_package_gets_its_listed_releases_only(admin, reader, site, hub, monkeypatch):
    hub.push(REPO, SHA, layout(KEY), "main")
    install(admin, ref="main")
    hub.push(REPO, "d" * 40, layout(KEY, "9.0.0"), "main")
    site.community[KEY] = entry(KEY, ("3.0.0", THIRD, 9), ("1.1.0", NEXT), ("1.0.0", SHA))
    hub.asked.clear()
    assert refresh(admin).json()["updates"] == [{
        "id": KEY, "repository": REPO, "ref": NEXT, "commit": NEXT, "version": "1.1.0", "apiVersion": 2,
        "compatible": True, "listed": True}]
    assert not hub.asked
    assert catalog(reader)["updates"] == []
    with monkeypatch.context() as m:
        m.setenv("GAMMA_EXTENSION_INSTALL", "0")
        assert catalog(admin)["updates"] == []
    hub.push(REPO, NEXT, layout(KEY, "1.1.0"))
    install(admin, commit=NEXT, ref=NEXT)
    assert [(row["version"], row["compatible"]) for row in catalog(admin)["updates"]] == [("3.0.0", False)]
    site.community[KEY]["withdrawn"] = "Taken over."
    later(admin, 90)
    assert refresh(admin).json()["updates"] == [] and not any("/commits/main" in url for url in hub.asked)


def test_an_update_belongs_to_one_installation(admin, site, hub):
    for repo in (REPO, "fork/sample"):   # a fork has the same commits
        hub.push(repo, SHA, layout(KEY), "main")
    install(admin, ref="main")
    hub.push(REPO, NEXT, layout(KEY, "1.1.0"), "main")
    assert names(refresh(admin).json()["updates"]) == {KEY}
    for again in ({"ref": SHA}, {"ref": "main", "repository": "fork/sample"}):
        assert admin.post(MARKET + "remove", json={"id": KEY, "commit": SHA}).is_success
        install(admin, **again)
        assert catalog(admin)["updates"] == [] and refresh(admin).json()["updates"] == []


def test_one_broken_repository_does_not_hide_the_others(admin, reader, site, hub, server_option, monkeypatch):
    for name in ("deleted", "good", "limited", "last"):
        hub.push("author/" + name, SHA, layout("sample." + name), "main")
        install(admin, repository="author/" + name, ref="main")
        hub.push("author/" + name, NEXT, layout("sample." + name, "1.1.0"), "main")
    hub.broken = {"author/deleted": remote.Problem("Not found", 403), "author/limited": remote.Problem("Later", 429)}
    hub.asked.clear()
    answer = refresh(admin).json()
    assert answer["problem"] == "limited" and names(answer["updates"]) == {"sample.good"}
    assert not any("author/last" in url for url in hub.asked)
    hub.broken["author/limited"] = remote.Unreachable("No answer", 502)
    hub.asked.clear()
    answer = refresh(admin).json()
    assert answer["problem"] == "github" and names(answer["updates"]) == {"sample.good"}
    assert not answer["stale"] and catalog(reader)["problem"] == ""
    assert not any("author/good" in url for url in hub.asked)   # checked a moment ago
    # The switch acts between two requests.
    hub.broken = {}
    hub.asked.clear()

    def switched_off(*args, **options):
        server_option("extension_directory", False)
        return hub.request(*args, **options)

    monkeypatch.setattr(remote, "_request", switched_off)
    assert refresh(admin).is_success and len(hub.asked) == 1


# --- READMEs ------------------------------------------------------------------

def readme(client, key=KEY):
    return client.get(MARKET + "readme", params={"id": key})


def media(client, path, build, key=KEY):
    return client.get(MARKET + "media", params={"id": key, "path": path, "build": build})


def test_readme_and_pictures_of_a_listed_package(admin, reader, anon, site, hub, server_option):
    guest = fresh_client()
    assert guest.post("/api/login-guest").is_success
    site.community[KEY] = entry(KEY, ("1.1.0", NEXT), ("1.0.0", SHA))
    assert readme(reader).status_code == 404
    assert refresh(admin).is_success
    hub.push(REPO, NEXT, layout(KEY, "1.1.0"), files={
        "readme.md": b"# Palette", "docs/a.png": png(), "docs/b.svg": b"<svg xmlns='http://www.w3.org/2000/svg'/>"})
    for client, status in [(anon, 401), (guest, 403)]:
        assert readme(client).status_code == status and media(client, "docs/a.png", NEXT).status_code == status
    assert reader.get(MARKET + "readme?share=x&id=" + KEY).status_code == 403
    assert reader.get(MARKET + f"media?share=x&id={KEY}&path=docs/a.png&build={NEXT}").status_code == 403
    assert readme(reader).json() == {"markdown": "# Palette", "repository": REPO, "commit": NEXT, "build": NEXT}
    picture = media(reader, "docs/a.png", NEXT)
    assert picture.content == png() and picture.headers["content-type"] == "image/png"
    assert "sandbox" in picture.headers["content-security-policy"] and "private" in picture.headers["cache-control"]
    asked = len(hub.asked)
    assert media(reader, "docs/a.png", NEXT).is_success and len(hub.asked) == asked
    for path, build in [("docs/a.png", SHA), ("docs/a.png", ""), ("docs/b.svg", NEXT), ("gamma.json", NEXT),
                        ("docs/c.png", NEXT), ("../a.png", NEXT), ("/docs/a.png", NEXT), ("docs//a.png", NEXT)]:
        assert media(reader, path, build).status_code == 404, path
    server_option("extension_directory", False)
    asked = len(hub.asked)
    assert readme(reader).status_code == 403 and media(reader, "docs/a.png", NEXT).status_code == 403
    assert len(hub.asked) == asked


def test_file_limits_apply_to_the_download_and_to_the_disk(admin, site, hub, monkeypatch):
    limits = []

    def limited(url, token, *, limit, **options):
        limits.append(limit)
        raise remote.Problem("The GitHub response exceeds the download limit.", 413)

    site.community[KEY] = entry(KEY, ("1.0.0", SHA))
    assert refresh(admin).is_success
    with monkeypatch.context() as m:
        m.setattr(remote, "_request", limited)
        assert readme(admin).status_code == media(admin, "a.png", SHA).status_code == 413
    assert limits == [256 << 10, 4 << 20]
    hub.push(REPO, SHA, layout(KEY), files={"README.md": b"x" * (256 << 10), "a.png": png() + bytes(4 << 20)})
    install(admin, ref=SHA)
    assert len(readme(admin).json()["markdown"]) == 256 << 10
    assert media(admin, "a.png", SHA).status_code == 413


def test_an_installed_package_is_read_from_its_own_files(admin, reader, site, hub, tmp_path):
    hub.push(REPO, SHA, layout(KEY), "main", files={"Readme.md": b"# Installed", "docs/a.png": png()})
    install(admin, ref="main")
    site.community[KEY] = entry(KEY, ("1.1.0", NEXT), ("1.0.0", SHA))
    assert refresh(admin).is_success
    hub.asked.clear()
    assert readme(reader).json() == {"markdown": "# Installed", "repository": REPO, "commit": SHA, "build": SHA}
    assert media(reader, "docs/a.png", SHA).content == png()
    assert media(reader, "docs/a.png", NEXT).status_code == 404
    # A link put there later leads nowhere.
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "a.png").write_bytes(png())
    folder = market.code_folder(KEY, SHA)
    (folder / "linked").symlink_to(outside)
    (folder / "b.png").symlink_to(outside / "a.png")
    assert media(reader, "linked/a.png", SHA).status_code == media(reader, "b.png", SHA).status_code == 404
    assert not hub.asked


def test_an_operators_folder_stays_private(admin, reader, site, hub, tmp_path, monkeypatch):
    folder = tmp_path / "operator" / "palette"
    folder.mkdir(parents=True)
    (folder / "gamma.json").write_text(json.dumps(layout(KEY)))
    (folder / "README.md").write_text("Our internal server")
    (folder / "plan.png").write_bytes(png((3, 3)))
    monkeypatch.setenv("GAMMA_EXTENSIONS_DIR", str(folder.parent))
    admin.app.state.extensions = extensions.discover()
    build = current(admin)["build"]
    assert readme(reader).json()["markdown"] == ""
    assert media(reader, "plan.png", build).status_code == media(reader, "plan.png", "").status_code == 404
    # The public package of the same id has its own page.
    site.community[KEY] = entry(KEY, ("1.0.0", SHA))
    hub.push(REPO, SHA, layout(KEY), files={"README.md": b"# Public"})
    assert refresh(admin).is_success
    assert readme(reader).json()["markdown"] == "# Public"
    assert media(reader, "plan.png", SHA).status_code == 404


def test_the_least_recently_read_file_leaves_the_cache_first():
    cache = BodyCache(100, 8)
    cache.put("a", bytes(40))
    cache.put("b", bytes(40))
    assert cache.get("a")
    cache.put("c", bytes(40))
    assert cache.get("a") and cache.get("c") and not cache.get("b")
