"""The account's GitHub connection: made once, by a code entered at GitHub
or a pasted token, then used to list repositories and to sync folders."""

import itertools
import threading
import time

import cloud_fake
import pytest
from conftest import account_of, login, make_user
from github_fake import Repository, SignIn

from gamma import cloud_http
from gamma.db import connect_users_db, get_pref, set_pref
from gamma.github_sync import account, remote

ROOT = "/api/github"
IDS = itertools.count(5001)


@pytest.fixture
def repo(monkeypatch):
    fake = Repository({"main.tex": b"\\section{One}\n", "notes/a.md": b"# A\n"}, next(IDS))
    monkeypatch.setattr(remote, "_request", fake.request)
    return fake


@pytest.fixture
def github(monkeypatch, repo):
    monkeypatch.setenv("GAMMA_GITHUB_CLIENT_ID", "Iv1.test")
    monkeypatch.setenv("GAMMA_GITHUB_APP", "gamma-test")
    return cloud_fake.install(monkeypatch, SignIn(repo))


@pytest.fixture
def me(client):
    name = f"gh_account_{next(IDS)}"
    make_user(name, "pw-" + name)
    person = login(name, "pw-" + name)
    person.id = account_of(name)
    return person


def _ok(response, status=200):
    assert response.status_code == status, response.text[:500]
    assert "ghu_" not in response.text and "ghr_" not in response.text and "github_pat" not in response.text
    return response.json()


def _poll(me):
    account._waiting[me.id].next_ask_at = 0
    return _ok(me.post(ROOT + "/account/poll"))


def _sign_in(me, github):
    _ok(me.post(ROOT + "/account/connect"))
    github.answer = "allowed"
    return _poll(me)


def _expire(me, left=-1):
    value, _ = get_pref(me.id, account.PREF_KEY)
    set_pref(me.id, account.PREF_KEY, {**value, "expires_at": time.time() + left})


def test_one_sign_in_lists_repositories_and_syncs_a_folder(me, github, repo):
    repo.others = [{"full_name": "lab/old-notes", "private": False, "archived": True, "default_branch": "trunk",
                    "pushed_at": "2020-01-01T00:00:00Z", "permissions": {"push": True}}]
    assert _ok(me.get(ROOT + "/account"))["available"]
    waiting = _ok(me.post(ROOT + "/account/connect"))
    assert waiting["pending"]["user_code"] == "WDJB-MJHT"
    assert waiting["pending"]["verification_url"] == "https://github.com/login/device"
    assert _poll(me)["pending"] and _ok(me.get(ROOT + "/repositories"), 409)
    github.answer = "allowed"
    state = _poll(me)
    assert (state["connected"], state["login"], state["via"], state["pending"]) == (True, "mona", "app", None)
    assert state["choose_url"] == "https://github.com/apps/gamma-test/installations/new"

    found = _ok(me.get(ROOT + "/repositories"))
    assert [(r["repo"], r["private"], r["push"]) for r in found["repositories"]] == [
        ("lab/paper", True, True), ("lab/old-notes", False, False)]
    assert _ok(me.post(ROOT + "/branches", json={"repo": "lab/paper"}))["branches"] == ["main", "old"]

    source = {"repo": "lab/paper"}
    preview = _ok(me.post(ROOT + "/preview", json=source))
    folder = _ok(me.post(ROOT + "/folders", json={**source, "repo_id": preview["repo_id"], "head": preview["head"]}))
    assert folder["access"] == "account"
    with connect_users_db() as conn:
        assert not conn.execute("SELECT 1 FROM github_tokens WHERE owner=?", (me.id,)).fetchone()
        kept = conn.execute("SELECT value FROM user_prefs WHERE user_id=? AND key=?", (me.id, account.PREF_KEY)).fetchone()[0]
    assert "ghu_" not in kept and "ghr_" not in kept
    _ok(me.post(f"{ROOT}/folders/{folder['folder']}/check"))
    assert repo.requests[-1][1] == "ghu_1"


def test_an_expired_sign_in_is_renewed_once_for_requests_side_by_side(me, github, repo):
    _sign_in(me, github)
    _expire(me)
    answer, answers = github.handle, []

    def slow(*args):  # long enough for the others to ask as well
        time.sleep(0.05)
        return answer(*args)

    github.handle = slow
    threads = [threading.Thread(target=lambda: answers.append(account.token(me.id))) for _ in range(6)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert answers == ["ghu_2"] * 6 and github.issued == 2
    _expire(me)  # the refresh token kept is the new one
    assert account.token(me.id) == "ghu_3"


def test_a_sign_in_github_ended_asks_to_connect_again_and_an_outage_does_not(me, github, repo, monkeypatch):
    _sign_in(me, github)
    _expire(me)
    tries = []
    with monkeypatch.context() as patch:
        def down(*args, **kwargs):
            tries.append(args)
            raise cloud_http.CloudUnreachable("github.com could not be reached")
        patch.setattr(cloud_http, "_request", down)
        assert _ok(me.get(ROOT + "/repositories"), 502)
        assert len(tries) == 1  # the person is waiting
        _expire(me, left=account.MARGIN_S / 2)
        assert account.token(me.id) == "ghu_1"
    _expire(me)
    github.refresh = "revoked"
    assert "connect GitHub again" in _ok(me.get(ROOT + "/repositories"), 403)["detail"]
    github.answer = "authorization_pending"
    assert _sign_in(me, github)["connected"]
    assert _ok(me.get(ROOT + "/repositories"))["repositories"]


@pytest.mark.parametrize("change", ["disconnect", "connect again"])
def test_a_renewal_never_brings_back_a_connection_that_changed(me, github, repo, monkeypatch, change):
    _sign_in(me, github)
    _expire(me)
    refresh = account.cloud_oauth.refresh

    def meanwhile(*args, **kwargs):
        answer = refresh(*args, **kwargs)
        if change == "disconnect":
            account.disconnect(me.id)
        else:
            repo.logins["github_pat_mine"] = "hubot"
            account.connect_token(me.id, "github_pat_mine")
        return answer

    monkeypatch.setattr(account.cloud_oauth, "refresh", meanwhile)
    with pytest.raises(remote.Problem) as refused:
        account.token(me.id)
    assert refused.value.status == 409
    assert account.token(me.id) == ("" if change == "disconnect" else "github_pat_mine")


@pytest.mark.parametrize(("answer", "words"), [("access_denied", "not allowed"), ("expired_token", "expired"),
                                               ("device_flow_disabled", "Device Flow")])
def test_a_sign_in_that_did_not_complete_says_why(me, github, answer, words):
    _ok(me.post(ROOT + "/account/connect"))
    github.answer = answer
    state = _poll(me)
    assert words in state["error"] and not state["pending"] and not state["connected"]
    assert not _ok(me.delete(ROOT + "/account/connect"))["error"]


def test_a_sign_in_cancelled_while_github_answers_does_not_connect(me, github, repo, monkeypatch):
    _ok(me.post(ROOT + "/account/connect"))
    github.answer = "allowed"

    def cancelled(url, token, **kwargs):
        account.cancel(me.id)
        return repo.request(url, token, **kwargs)

    monkeypatch.setattr(remote, "_request", cancelled)
    state = _poll(me)
    assert not state["connected"] and not state["pending"] and not state["error"]


def test_a_pasted_token_connects_without_an_app(me, repo):
    assert not _ok(me.get(ROOT + "/account"))["available"]
    _ok(me.post(ROOT + "/account/connect"), 409)
    _ok(me.put(ROOT + "/account", json={"token": "github_pat_wrong"}), 403)
    _ok(me.put(ROOT + "/account", json={"token": ""}), 400)
    repo.logins["github_pat_mine"] = "hubot"
    state = _ok(me.put(ROOT + "/account", json={"token": "github_pat_mine"}))
    assert (state["login"], state["via"], state["choose_url"]) == ("hubot", "token", "")
    assert [r["repo"] for r in _ok(me.get(ROOT + "/repositories"))["repositories"]] == ["lab/paper"]
    assert not _ok(me.delete(ROOT + "/account"))["connected"]
    _ok(me.get(ROOT + "/repositories"), 409)


def test_a_long_list_of_repositories_is_read_to_its_end_or_says_there_are_more(me, repo, monkeypatch):
    repo.others = [{**repo.listed(), "full_name": f"lab/notes-{i}"} for i in range(150)]
    repo.logins["github_pat_mine"] = "hubot"
    _ok(me.put(ROOT + "/account", json={"token": "github_pat_mine"}))
    found = _ok(me.get(ROOT + "/repositories"))
    assert (len(found["repositories"]), found["more"]) == (151, False)
    monkeypatch.setattr(remote, "MAX_LISTED", remote.PAGE)
    found = _ok(me.get(ROOT + "/repositories"))
    assert (len(found["repositories"]), found["more"]) == (remote.PAGE, True)


def test_the_connection_is_its_accounts_alone(me, github, anon, guest):
    _sign_in(me, github)
    assert me.get("/api/prefs/github-account").status_code in (400, 403, 404)
    assert me.get(ROOT + "/account?share=x").status_code == 403
    assert anon.get(ROOT + "/account").status_code in (401, 403)
    assert guest.get(ROOT + "/account").status_code == 403
