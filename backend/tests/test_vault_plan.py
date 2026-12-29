"""Review of Markdown merges over HTTP, including the plan's writer checks."""

import pytest

from conftest import account_of, fresh_client, login, make_page, make_user, token_for, workspace_of
from gamma import page_reading
from test_file_changes_disk import _decide, _open
from test_folder_links import _create, _sync, over_http  # noqa: F401
from test_remote_work_folders import _save
from test_vault_routes import _page_of, _put, disk  # noqa: F401

OWNER = "plan_server"


@pytest.fixture(scope="module")
def host(client):
    make_user("plan_host", "pw")
    return login("plan_host", "pw")


@pytest.fixture(scope="module")
def server(client):
    make_user(OWNER, "pw")
    return login(OWNER, "pw")


def _work(host, server, url, root, files, review):
    for name, text in files.items():
        _put(root / name, text)
    link = _create(host, new_folder=True, choose=True, path=str(root), push="everything", pull=True,
                   remote_url=url, token=token_for(server), external_review=review)
    _save(host, link, changes=[{"path": name, "on": True} for name in files])
    _round(host, link)
    return link


def _round(host, link, **params):
    status = _sync(host, link["id"], **params)
    assert not status["last_error"] and not status["kept"], status


@pytest.mark.parametrize("pref, path", [("ai-review", "notes.md"), ("file-review", "main.tex")])
def test_the_token_accounts_notes_and_file_modes_apply_independently(host, server, disk, over_http, pref, path):
    files = {"notes.md": "The first draft.\n", "main.tex": "The first line.\n"}
    link = _work(host, server, over_http, disk, files, "reviewing")
    server.put(f"/api/prefs/{pref}", json={"value": True}).raise_for_status()
    try:
        for name, text in files.items():
            _put(disk / name, text.replace("first", "second"))
        _round(host, link)
        rows = server.get("/api/ai/changes", params={"folder_id": link["folder_id"]}).json()["changes"]
        assert [row["path"] for row in rows] == [path]
        row, = _open(server, _page_of(link, path))
        assert row["source"] == "external"
    finally:
        server.put(f"/api/prefs/{pref}", json={"value": False}).raise_for_status()


def test_a_merge_follows_a_moved_block_for_review_but_a_force_does_not(host, server, disk, over_http):
    files = {"a.md": "First.\n\nA paragraph in motion.\n", "b.md": "Second.\n"}
    link = _work(host, server, over_http, disk, files, "always")
    a, b = _page_of(link, "a.md"), _page_of(link, "b.md")
    _put(disk / "a.md", "First revised.\n\nA paragraph in motion.\n")
    _round(host, link, force="push")
    assert not _open(server, a)
    first, moving = server.get(f"/api/blocks/{a}/subtree").json()["block"]["children"]
    assert first["content"] == "First revised."
    server.post(f"/api/blocks/{moving['id']}/reorder", json={"parent_id": b}).raise_for_status()
    _put(disk / "a.md", "First revised.\n\nA paragraph in motion, edited.\n")
    _round(host, link)
    assert not _open(server, a)
    row, = _open(server, b)
    assert (row["source"], row["block_id"], row["revert"]["before"]) == ("external", moving["id"], moving["content"])
    _decide(server, row["id"], "undo")
    _round(host, link)
    assert moving["content"] in (disk / "b.md").read_text() and not _open(server, b)


def test_a_session_plan_cannot_claim_external_credit_or_override_reading(host, server, disk, over_http):
    link = _work(host, server, over_http, disk, {"note.md": "An earlier draft.\n"}, "always")
    page = _page_of(link, "note.md")
    tree = server.get(f"/api/blocks/{page}/subtree").json()
    block = tree["block"]["children"][0]["id"]
    url = f"/api/pages/{page}/plan"
    body = {"client": "disk", "seq": tree["seq"], "review": "always",
            "ops": [{"op": "set", "id": block, "content": "The new draft."}]}
    ws, account = workspace_of(OWNER), account_of(OWNER)
    headers = {"Authorization": "Bearer " + token_for(server), "X-Gamma-Workspace": ws}
    other = fresh_client().post(url, headers=headers, json=body)
    assert other.status_code == 409 and other.json()["error"] == "not_keeper"
    page_reading.set_reading(ws, account, page, True)
    try:
        assert server.post(url, json=body).status_code == 423
    finally:
        page_reading.set_reading(ws, account, page, False)
    server.put("/api/prefs/ai-review", json={"value": True}).raise_for_status()
    try:
        server.post(url, json=body).raise_for_status()
        row, = _open(server, page)
        assert row["source"] == "person" and row["author"] == OWNER
    finally:
        server.put("/api/prefs/ai-review", json={"value": False}).raise_for_status()


def test_a_disk_token_has_no_external_credit_on_a_page_without_a_keeper(server):
    page = make_page(server)["id"]
    tree = server.get(f"/api/blocks/{page}/subtree").json()
    headers = {"Authorization": "Bearer " + token_for(server), "X-Gamma-Workspace": workspace_of(OWNER)}
    body = {"client": "disk", "seq": tree["seq"], "review": "always",
            "ops": [{"op": "insert", "id": "plan-unmarked", "parent": page, "content": "A new note."}]}
    fresh_client().post(f"/api/pages/{page}/plan", headers=headers, json=body).raise_for_status()
    assert not _open(server, page)
