"""Real workspace, editor, review and sync routes against a fake GitHub."""

import io
import itertools
import urllib.error
import zipfile
from types import SimpleNamespace

import pytest

from conftest import account_of, folder_names, fresh_client, login, make_folder, make_user, token_for
from gamma import blocks_store, folder_links, workspaces
from gamma.db import connect_pages_db, connect_users_db
from gamma.github_sync import project, remote, sync
from github_fake import Repository
from test_page_text import _read, _write, reviewing  # noqa: F401

TOKEN = "github_pat_example"
ROOT = "/api/github/folders"
SOURCE = {"repo": "https://github.com/lab/paper.git", "token": TOKEN}
IDS = itertools.count(1)
MAIN = b"\\documentclass{article}\n\\begin{document}\n\\input{sections/a}\n\\end{document}\n"


@pytest.fixture(scope="module")
def lab(client):
    members = {}
    for role in ("owner", "editor", "viewer"):
        user = "gh_sync_" + role
        make_user(user, "pw-" + user)
        members[role] = login(user, "pw-" + user)
    owner = account_of("gh_sync_owner")
    ws = workspaces.create("GitHub sync", owner, kind="shared")["id"]
    for role, member in members.items():
        if role != "owner":
            workspaces.set_member(ws, account_of("gh_sync_" + role), role, by=owner)
        member.headers["X-Gamma-Workspace"] = ws
    return SimpleNamespace(ws=ws, user=owner, editor_id=account_of("gh_sync_editor"), **members)


@pytest.fixture
def repo(monkeypatch):
    fake = Repository({"main.tex": MAIN, "sections/a.tex": b"one\ntwo\nthree\n", "README.md": b"intro\n",
                       ".env": b"private", ".github/workflows/test.yml": b"ignored", "symlink": b"main.tex"},
                      next(IDS), "draft/december")
    fake.modes["symlink"] = "120000"
    monkeypatch.setattr(remote, "_request", fake.request)
    return fake


def _post(client, endpoint, status=200, **payload):
    response = client.post(endpoint, json=payload)
    assert response.status_code == status, response.text[:1000]
    assert TOKEN not in response.text
    return response.json()


def _connect(lab, repo, **fields):
    source = {**SOURCE, **fields}
    preview = _post(lab.owner, "/api/github/preview", **source)
    project = _post(lab.owner, ROOT, **source, repo_id=preview["repo_id"], head=preview["head"])
    assert project["branch"] == repo.branch and project["head"] == repo.head
    return ROOT + "/" + project["folder"], project


def _page(project, path="sections/a.tex"):
    return next(item["page"] for item in project["files"] if item["path"] == path)


def test_import_edit_push_and_detach(lab, repo):
    repo.commit(**{f"figures/data{i}.csv": b"x,y\n1,2\n" for i in range(6)})
    url, project = _connect(lab, repo)
    folder, page = project["folder"], _page(project)
    assert project["connected"]
    assert set(project["skipped"]) == {".env", ".github/workflows/test.yml", "symlink"}
    assert not project["local"] and len(project["files"]) == 9
    assert _read(lab.owner, _page(project, "README.md"))["text"] == "intro\n"
    assert lab.owner.get(f"/api/folders/{folder}/at", params={"path": "sections/a.tex"}).is_success
    with connect_users_db() as conn:
        sealed = conn.execute("SELECT token FROM github_tokens WHERE folder_id=?", (folder,)).fetchone()[0]
        assert sealed and TOKEN not in sealed
    with connect_pages_db(lab.ws) as conn:
        assert TOKEN not in str(conn.execute("SELECT * FROM github_repos").fetchall())
    _write(lab.editor, page, "changed\n")
    _write(lab.owner, _page(project, "README.md"), "# Draft\n")
    state = _post(lab.owner, url + "/check")
    assert len(state["local"]) == 2 and not state["incoming"]
    assert "+changed" in _post(lab.owner, url + "/diff", revision=state["revision"], path="sections/a.tex")["diff"]
    edited = state
    state = _post(lab.owner, url + "/push", revision=state["revision"], message="First\n\nDetails",
                  paths=["sections/a.tex"])
    assert state["local"] == [{"path": "README.md", "kind": "modified"}]
    assert edited["revision"] != project["revision"] and edited["revision"] != state["revision"]
    assert repo.blobs[repo.files["sections/a.tex"]] == b"changed\n"
    assert repo.commits[0]["message"] == {"headline": "First", "body": "Details"}
    assert all(token == TOKEN for _, token in repo.requests)
    assert _post(lab.owner, f"/api/folders/{folder}/detach", pages="keep")["kept"] == 9
    assert lab.owner.get(url).status_code == 404
    assert _read(lab.owner, page)["text"] == "changed\n"
    with connect_users_db() as conn:
        assert not conn.execute("SELECT token FROM github_tokens WHERE folder_id=?", (folder,)).fetchone()


def test_detach_rolls_back_before_release_and_allows_reconnect(lab, repo, monkeypatch):
    url, state = _connect(lab, repo)
    folder = state["folder"]
    detach = f"/api/folders/{folder}/detach"

    def interrupted(*args):
        raise remote.Problem("Unexpected failure after removing the folder mark.", 409)

    with monkeypatch.context() as patch:
        patch.setattr(project, "_prune", interrupted)
        _post(lab.owner, detach, 409, pages="remove")
    assert lab.owner.get(url).json() == state
    assert _post(lab.owner, detach, pages="remove")["trashed"] == len(state["files"])
    assert folder not in folder_names(lab.owner)
    with connect_users_db() as conn:
        assert not conn.execute("SELECT 1 FROM github_tokens WHERE folder_id=?", (folder,)).fetchone()
    new_url, fresh = _connect(lab, repo, token="")
    assert new_url != url and not fresh["connected"]


def test_a_concurrent_sync_blocks_only_its_own_folder(lab, repo):
    url, state = _connect(lab, repo)
    with project.syncing(lab.ws, state["folder"]):
        _post(lab.owner, url + "/files", 409, action="add", path="data.csv", revision=state["revision"])
        other, second = _connect(lab, repo, directory="sections")
        _post(lab.owner, other + "/files", action="add", path="data.csv", revision=second["revision"])
    _post(lab.owner, url + "/files", action="add", path="data.csv", revision=state["revision"])


def test_only_owner_can_sync_no_impersonation(lab, repo):
    url, project = _connect(lab, repo)
    folder = project["folder"]
    for client in [lab.viewer, lab.editor]:
        _post(client, url + "/check", 403)
        _post(client, "/api/github/preview", 403, **SOURCE)
        _post(client, f"/api/folders/{folder}/detach", 403, pages="remove")
    _post(lab.owner, url + "/check?share=x", 403)
    disk = fresh_client()
    disk.headers.update({"Authorization": "Bearer " + token_for(lab.owner), "X-Gamma-Workspace": lab.ws,
                         "X-Gamma-Client": "disk"})
    _post(disk, url + "/check", 403)
    _post(disk, "/api/pages/folders/ops", 409, ops=[{"op": "set", "id": folder, "props": {"vault": {"edit": True}}}])
    assert not lab.editor.get(url).json()["connected"]
    _read(lab.viewer, _page(project), 403)
    repo.identity += 1000
    _post(lab.owner, url + "/check", 409)


def test_new_files_rename_delete_and_directory_boundaries(lab, repo):
    repo.commit(**{"sections/.github/workflows/check.yml": b"omitted"})
    url, state = _connect(lab, repo, directory="sections", token="")
    assert state["skipped"] == [".github/workflows/check.yml"]
    assert not state["connected"]
    page = _page(state, "a.tex")
    assert lab.owner.put(url + "/token", json={"token": TOKEN}).json()["connected"]
    for path in ("../file.tex", "/outside", ".git/config", "a.tex", "A.tex", "abc\\.txt", ".env"):
        r = lab.owner.post(url + "/files", json={"revision": state["revision"], "action": "add", "path": path})
        assert r.status_code in (400, 409)
    state = _post(lab.owner, url + "/files", action="rename", revision=state["revision"], path="a.tex",
                  target="sub/b.tex")
    assert _page(state, "sub/b.tex") == page
    state = _post(lab.owner, url + "/files", action="add", revision=state["revision"], path="refs.bib")
    _write(lab.owner, _page(state, "refs.bib"), "new\n")
    state = lab.owner.get(url).json()
    state = _post(lab.owner, url + "/push", revision=state["revision"], message="Move and add",
                  paths=[row["path"] for row in state["local"]])
    assert not state["local"] and "sections/a.tex" not in repo.files
    assert repo.blobs[repo.files["sections/refs.bib"]] == b"new\n"
    assert repo.blobs[repo.files["sections/sub/b.tex"]] == b"one\ntwo\nthree\n"
    state = _post(lab.owner, url + "/files", action="delete", revision=state["revision"], path="refs.bib")
    assert state["local"] == [{"path": "refs.bib", "kind": "deleted"}]


@pytest.mark.parametrize(("path", "mode"), [("papers/thesis", "100644"), ("papers", "120000")])
def test_remote_file_at_linked_directory_cannot_erase_the_project(lab, repo, path, mode):
    main = "papers/thesis/main.tex"
    repo.commit(**{main: MAIN})
    url, state = _connect(lab, repo, directory="papers/thesis")
    repo.modes[path] = mode
    repo.commit(**{main: None, path: b"replacement"})
    assert "directory" in _post(lab.owner, url + "/check", 409)["detail"]
    _post(lab.owner, url + "/pull", 409, revision=state["revision"], remote=repo.head)
    assert lab.owner.get(url).json()["revision"] == state["revision"]
    assert _read(lab.owner, _page(state, "main.tex"))["text"] == MAIN.decode()
    assert not repo.commits


@pytest.mark.parametrize("incoming", [False, True])
def test_removing_a_library_file_drops_only_its_repository_filing(lab, repo, anon, incoming):
    contents = f"Keep the library copy for repository {repo.identity}."
    repo.commit(**{"sections/a.tex": contents.encode()})
    url, state = _connect(lab, repo)
    page = _page(state)
    block = f"/api/blocks/{page}"
    filed = make_folder(lab.owner, "Reading")
    [directory] = lab.owner.get(block).json()["properties"]["folders"]
    patch = {"library": True, "folders": [directory, filed]}
    added = lab.owner.put(block, json={"properties": patch})
    assert added.is_success, added.text
    share = _post(lab.owner, "/api/share/folder/" + state["folder"], audience="anyone", role="view")
    access = {"share": share["token"]}
    assert anon.get(block, params=access).status_code == 200

    if incoming:
        repo.commit(**{"sections/a.tex": None})
        _post(lab.owner, url + "/pull", revision=state["revision"], remote=repo.head)
    else:
        _post(lab.owner, url + "/files", revision=state["revision"], action="delete", path="sections/a.tex")

    assert anon.get(block, params=access).status_code == 403
    props = lab.owner.get(block).json()["properties"]
    assert props["folders"] == [filed] and "work_folder" not in props
    assert directory not in folder_names(lab.owner)
    assert _read(lab.owner, page)["text"] == contents


def test_pull_merge_conflict_and_compare_again(lab, repo):
    url, original = _connect(lab, repo)
    page = _page(original)
    _write(lab.owner, page, "local\ntwo\nthree\n")
    repo.commit(**{"sections/a.tex": b"one\ntwo\nremote\n", "new.tex": b"new", "README.md": None})
    state = _post(lab.owner, url + "/check")
    assert {item["kind"] for item in state["incoming"]} == {"added", "deleted", "merged"}
    state = _post(lab.owner, url + "/pull", revision=state["revision"], remote=repo.head)
    assert _page(state) == page and _read(lab.owner, page)["text"] == "local\ntwo\nremote\n"
    repo.commit(**{"sections/a.tex": b"theirs\ntwo\nremote\n"})
    state = _post(lab.owner, url + "/check")
    assert state["incoming"][0]["conflict"]
    _post(lab.owner, url + "/pull", 409, revision=state["revision"], remote=repo.head)
    choice = {"sections/a.tex": "remote"}
    _write(lab.editor, page, "other\ntwo\nremote\n")
    _post(lab.owner, url + "/pull", 409, revision=state["revision"], remote=repo.head, choices=choice)
    revision = lab.owner.get(url).json()["revision"]
    old = repo.head
    repo.commit(**{"new.tex": b"newer"})
    _post(lab.owner, url + "/pull", 409, revision=revision, remote=old, choices=choice)
    assert _read(lab.owner, page)["text"] == "other\ntwo\nremote\n"
    result = _post(lab.owner, url + "/pull", revision=revision, remote=repo.head, choices=choice)
    assert not result["local"] and _read(lab.owner, page)["text"].startswith("theirs")


def test_delete_against_edit_and_push_races(lab, repo):
    url, state = _connect(lab, repo)
    page = _page(state)
    _write(lab.owner, page, "keep")
    repo.commit(**{"sections/a.tex": None})
    state = _post(lab.owner, url + "/check")
    assert state["incoming"][0]["conflict"]
    result = _post(lab.owner, url + "/pull", revision=state["revision"], remote=repo.head,
                   choices={"sections/a.tex": "local"})
    assert result["local"] == [{"path": "sections/a.tex", "kind": "added"}]
    push = {"revision": result["revision"], "message": "Restore", "paths": ["sections/a.tex"]}
    repo.reject = True
    _post(lab.owner, url + "/push", 409, **push)
    assert lab.owner.get(url).json()["head"] == repo.head
    repo.reject = False
    repo.on_push = lambda: _write(lab.editor, page, "still typing")
    result = _post(lab.owner, url + "/push", **push)
    assert result["local"] and repo.blobs[repo.files["sections/a.tex"]] == b"keep"
    assert _read(lab.owner, page)["text"] == "still typing"
    _post(lab.owner, url + "/push", 409, **push)


def test_atomic_pull_and_incomplete_tree(lab, repo, monkeypatch):
    url, state = _connect(lab, repo)
    repo.commit(**{"sections/a.tex": b"replacement", "README.md": None, "z.tex": b"new file"})
    repo.truncated = True
    _post(lab.owner, url + "/check", 413)
    repo.truncated = False
    with monkeypatch.context() as patch:
        def broken(*args, **kwargs):
            raise remote.Problem("interrupted", 409)
        patch.setattr(blocks_store, "insert_page_tree", broken)
        _post(lab.owner, url + "/pull", 409, revision=state["revision"], remote=repo.head)
    assert lab.owner.get(url).json() == state
    assert _read(lab.owner, _page(state))["text"] == "one\ntwo\nthree\n"


def test_transport_restricts_redirects_and_credentials(monkeypatch):
    seen = []
    class Opener:
        def open(self, request, timeout):
            seen.append(request)
            location = "https://codeload.github.com/lab/paper" if len(seen) == 1 else "https://example.com/"
            raise urllib.error.HTTPError(request.full_url, 302, "redirect", {"Location": location}, None)
    monkeypatch.setattr(remote.net_proxy, "build_opener", lambda *args: Opener())
    with pytest.raises(remote.Problem):
        remote._request(remote.API + "/repos/lab/paper/zipball/abc", TOKEN)
    assert len(seen) == 2 and seen[0].get_header("Authorization") and not seen[1].get_header("Authorization")
    for bad in ("https://github.com.evil/x/y", "foo/../bar", "https://token@github.com/lab/paper", "x/."):
        with pytest.raises(remote.Problem):
            remote.GitHub(bad, TOKEN)


def test_a_moved_repository_is_named_and_a_raw_file_takes_no_token(monkeypatch):
    seen = []

    class Opener:
        def open(self, request, timeout):
            seen.append(request)
            raise urllib.error.HTTPError(request.full_url, 301, "moved", {"Location": remote.API + "/x"}, None)

    client = remote.GitHub("lab/paper", TOKEN)
    with monkeypatch.context() as m:
        m.setattr(remote.net_proxy, "build_opener", lambda *args: Opener())
        for ask in (client.tags, client.info, lambda: client.raw("docs/a b.png", "a" * 40, 10)):
            with pytest.raises(remote.Problem, match="renamed or moved"):
                ask()
    assert len(seen) == 3 and seen[0].get_header("Authorization") and not seen[2].get_header("Authorization")
    assert seen[2].full_url == f"https://raw.githubusercontent.com/lab/paper/{'a' * 40}/docs/a%20b.png"
    for body in (b"no json", b'{"message": "Not a list"}', b'[{"name": "v1.0.0"}]'):
        monkeypatch.setattr(remote, "_request", lambda *a, **k: body)
        with pytest.raises(remote.Problem, match="incomplete"):
            client.tags()


def test_archive_substitution_falls_back_to_verified_git_bytes(repo):
    client = remote.GitHub("lab/paper", "")
    # Git's object ID for the empty blob, independent of the test fixture.
    empty = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391"
    names = {f"files/{i}.txt": b"x" * i for i in range(7)}
    repo.commit(**names)
    snap = client.snapshot(repo.head)
    assert snap.files["files/0.txt"] == empty
    repo.history[snap.head]["files/0.txt"] = repo.files["main.tex"]
    assert client.download(snap, set(names)) == names
    assert repo.requests[-1][0].endswith("/git/blobs/" + empty)
    repo.blobs[empty] = b"changed"
    with pytest.raises(remote.Problem, match="incomplete"):
        client.download(snap, set(names))


def test_each_owner_controls_only_their_own_token(lab, repo):
    url, state = _connect(lab, repo)
    editor = lab.editor_id
    workspaces.set_member(lab.ws, editor, "owner", by=lab.user)
    assert not lab.editor.get(url).json()["connected"]
    _post(lab.editor, url + "/check")
    assert repo.requests[-1][1] == ""
    assert lab.editor.put(url + "/token", json={"token": "github_pat_second"}).json()["connected"]
    _post(lab.editor, url + "/check")
    assert repo.requests[-1][1] == "github_pat_second"
    _post(lab.owner, url + "/check")
    assert repo.requests[-1][1] == TOKEN
    assert not lab.editor.put(url + "/token", json={"token": ""}).json()["connected"]
    assert lab.owner.get(url).json()["connected"]
    assert lab.editor.put(url + "/token", json={"token": "other"}).json()["connected"]
    workspaces.set_member(lab.ws, editor, "editor", by=lab.user)
    with connect_users_db() as conn:
        tokens = conn.execute("SELECT owner FROM github_tokens WHERE folder_id=?", (state["folder"],)).fetchall()
        assert [row[0] for row in tokens] == [lab.user]
    _post(lab.owner, ROOT, 422, token=TOKEN, repo=SOURCE["repo"])  # no token in validation failures


def test_connect_checks_identity_unique_link_and_local_keeper(lab, repo, tmp_path):
    preview = _post(lab.owner, "/api/github/preview", **SOURCE)
    repo.commit(**{"notes.txt": b"notes"})
    _post(lab.owner, ROOT, 409, **SOURCE, repo_id=preview["repo_id"], head=preview["head"])
    url, state = _connect(lab, repo)
    _post(lab.owner, ROOT, 409, **SOURCE, repo_id=repo.identity, head=repo.head)
    with connect_users_db() as conn:
        assert conn.execute("SELECT count(*) FROM github_tokens WHERE workspace_id=? AND json_extract(scope, '$[1]')=?",
                            (lab.ws, repo.identity)).fetchone()[0] == 1
    with pytest.raises(folder_links.LinkError, match="GitHub"):
        folder_links.create_link(lab.ws, state["folder"], str(tmp_path), True, lab.user, push="everything")
    assert lab.owner.get(url).json()["revision"] == state["revision"]


def test_unambiguous_remote_move_keeps_page_and_prunes_empty_dirs(lab, repo):
    url, state = _connect(lab, repo)
    old = _page(state)
    repo.commit(**{"sections/a.tex": None, "Sections/new.tex": b"one\ntwo\nthree\n"})
    result = _post(lab.owner, url + "/pull", revision=state["revision"], remote=repo.head)
    assert _page(result, "Sections/new.tex") == old
    assert not result["local"]
    tree = lab.owner.get("/api/blocks/folders/subtree").json()["block"]["children"]
    folder = next(f for f in tree if f["id"] == state["folder"])
    assert [child["content"] for child in folder["children"]] == ["Sections"]
    assert _read(lab.owner, old)["text"] == "one\ntwo\nthree\n"


def test_local_delete_remote_edit_and_lost_commit_answer(lab, repo, monkeypatch):
    url, state = _connect(lab, repo)
    path = "sections/a.tex"
    state = _post(lab.owner, url + "/files", revision=state["revision"], action="delete", path=path)
    repo.commit(**{path: b"changed"})
    preview = _post(lab.owner, url + "/check")
    assert preview["incoming"][0]["deleted"] == "local"
    state = _post(lab.owner, url + "/pull", revision=state["revision"], remote=repo.head, choices={path: "remote"})
    assert not state["local"]
    _write(lab.owner, _page(state), "revision")
    rev = lab.owner.get(url).json()["revision"]
    diff = _post(lab.owner, url + "/diff", revision=rev, path=path)
    assert "-changed\n" in diff["diff"] and "\n+revision\n" in diff["diff"]

    def lost(*args, **kwargs):
        answer = repo.request(*args, **kwargs)
        if kwargs.get("body"):
            raise remote.Problem("No response", 502)
        return answer

    monkeypatch.setattr(remote, "_request", lost)
    _post(lab.owner, url + "/push", 502, revision=rev, message="revise", paths=[path])
    state = _post(lab.owner, url + "/pull", revision=rev, remote=repo.head)
    assert not state["local"] and len(repo.commits) == 1


def test_suggestions_block_publication_and_overwrite(lab, repo, reviewing):
    url, state = _connect(lab, repo)
    _write(lab.owner, _page(state), "suggested\n")
    state = lab.owner.get(url).json()
    assert next(f for f in state["files"] if f["path"] == "sections/a.tex")["review"]
    _post(lab.owner, url + "/push", 409, revision=state["revision"], message="Test", paths=["sections/a.tex"])
    repo.commit(**{"sections/a.tex": b"replacement"})
    _post(lab.owner, url + "/pull", 409, revision=state["revision"], remote=repo.head, choices={"sections/a.tex": "remote"})
    assert _read(lab.owner, _page(state))["text"] == "suggested\n"
    assert not repo.commits


def test_a_save_during_pull_aborts_the_entire_pull(lab, repo, monkeypatch):
    url, state = _connect(lab, repo)
    repo.commit(**{"main.tex": MAIN + b"% new\n"})
    original = remote.GitHub.download

    def during(*args):
        answer = original(*args)
        _write(lab.editor, _page(state), "still editing")
        return answer

    monkeypatch.setattr(remote.GitHub, "download", during)
    _post(lab.owner, url + "/pull", 409, revision=state["revision"], remote=repo.head)
    assert _read(lab.owner, _page(state, "main.tex"))["text"].encode() == MAIN
    assert _read(lab.owner, _page(state))["text"] == "still editing"


def test_existing_databases_gain_only_additive_tables(tmp_path):
    import sqlite3
    from gamma import db

    users, pages = str(tmp_path / "users.db"), str(tmp_path / "pages.db")
    for path, stmts, table in ((users, db.USERS_SCHEMA, "github_tokens"), (pages, db.PAGES_SCHEMA, "github_repos")):
        conn = sqlite3.connect(path)
        db.register_functions(conn)
        for stmt in stmts:
            if table not in stmt:
                conn.execute(stmt)
        conn.execute(f"PRAGMA user_version={db.SCHEMA_VERSION}")
        conn.commit()
        conn.close()
        for _ in range(2):
            conn = db._open_users_db(path, "") if path == users else db._open_ws_db(path, "ws", db.PAGES_SCHEMA, True)
            try:
                assert conn.execute("SELECT name FROM sqlite_master WHERE name=?", (table,)).fetchone()
                assert conn.execute("PRAGMA user_version").fetchone()[0] == db.SCHEMA_VERSION
            finally:
                conn.close()


def test_review_selected_file_then_mix_independent_conflict_choices(lab, repo):
    paths = [f"part{i}.tex" for i in range(7)]
    repo.commit(**{p: b"\xef\xbb\xbfOne\r\ncommon\r\nThree\r\n" for p in paths})
    url, state = _connect(lab, repo)
    for p in paths:
        _write(lab.owner, _page(state, p), "My 1\ncommon\nMy 3\n")
    repo.commit(**{p: b"\xef\xbb\xbfTheir 1\r\ncommon\r\nTheir 3\r\n" for p in paths})
    repo.requests.clear()
    check = _post(lab.owner, url + "/check")
    assert all(item["conflict"] for item in check["incoming"])
    assert len([u for u, _ in repo.requests if "/zipball/" in u]) == 2
    version = {"remote": repo.head, "revision": check["revision"]}
    repo.requests.clear()
    diff = _post(lab.owner, url + "/diff", **version, path=paths[0])
    assert diff["separate"] and diff["diff"].count("\n@@ ") == 2
    assert "My 1" in diff["diff"] and "Their 3" in diff["diff"]
    assert len([u for u, _ in repo.requests if "/git/blobs/" in u]) == 2
    assert not any("/zipball/" in u for u, _ in repo.requests)
    choices = {p: "remote" for p in paths}
    choices[paths[0]] = ["local"]
    _post(lab.owner, url + "/pull", 409, **version, choices=choices)
    assert lab.owner.get(url).json()["head"] == state["head"]
    repo.requests.clear()
    choices[paths[0]] = ["local", "remote"]
    result = _post(lab.owner, url + "/pull", **version, choices=choices)
    assert result["local"] == [{"path": paths[0], "kind": "modified"}]
    assert _read(lab.owner, _page(result, paths[0]))["text"].splitlines() == ["My 1", "common", "Their 3"]
    assert len([u for u, _ in repo.requests if "/zipball/" in u]) == 2
    _post(lab.owner, url + "/push", message="Mix both", revision=result["revision"], paths=paths[:1])
    assert repo.blobs[repo.files[paths[0]]] == b"\xef\xbb\xbfMy 1\r\ncommon\r\nTheir 3\r\n"


def test_diff_bounds_and_preservation_of_all_bytes():
    from gamma.github_sync import comparison

    for data in (b"\n" * 100_000, b"a\0b", b"\xff\xfe"):
        assert comparison.render("file", b"old", data)["binary"]
        with pytest.raises(remote.Problem):
            comparison.resolve((b"old", data), ["remote", "local"])
    pair = b"\xef\xbb\xbfone\nshared\ntwo", b"one\r\nshared\nthree\n"
    patch = comparison.render("file", *pair)
    assert patch["separate"] and "BOM" in patch["diff"] and "No newline" in patch["diff"]
    assert comparison.resolve(pair, ["local", "local"]) == pair[0]
    assert comparison.resolve(pair, ["remote", "remote"]) == pair[1]
    assert comparison.resolve(pair, ["remote", "local"]) == b"one\r\nshared\ntwo"
    assert comparison.resolve(pair, ["local", "remote"]) == b"\xef\xbb\xbfone\nshared\nthree\n"


def test_partial_commits_never_replace_other_files_or_excluded_trees(lab, repo):
    repo.commit(**{"settings/.env": b"secret"})
    url, state = _connect(lab, repo)
    version = state["revision"]
    for path in ("settings", "SETTINGS", "symlink/nested.tex"):
        _post(lab.owner, url + "/files", 409, action="add", path=path, revision=version)
    state = _post(lab.owner, url + "/files", action="rename", path="sections/a.tex", target="sections",
                  revision=version)
    commit = {"message": "Flatten the directory", "revision": state["revision"]}
    _post(lab.owner, url + "/push", 409, paths=["sections"], **commit)
    assert not repo.commits
    result = _post(lab.owner, url + "/push", paths=["sections", "sections/a.tex"], **commit)
    assert not result["local"]
    assert "settings/.env" in repo.files and "sections/a.tex" not in repo.files


def test_growing_text_files_over_the_limit_rejects_bulk_reads_but_allows_recovery(lab, repo, monkeypatch):
    url, state = _connect(lab, repo)
    names = ["sections/a.tex", "README.md"]
    for name in names:
        _write(lab.owner, _page(state, name), "x" * 150)
    state = lab.owner.get(url).json()
    monkeypatch.setattr(project, "MAX_PROJECT", 200)
    monkeypatch.setattr(sync, "MAX_PROJECT", 200)
    monkeypatch.setattr(sync, "MAX_PUSH", 160)
    with monkeypatch.context() as guard:
        guard.setattr(project.File, "read", lambda *a: pytest.fail("unbounded local file read"))
        _post(lab.owner, url + "/push", 413, message="Both", paths=names, revision=state["revision"])
        _post(lab.owner, url + "/push", 409, message="One", paths=names[:1], revision=state["revision"])
        repo.commit(**{p: b"remote" for p in names})
        _post(lab.owner, url + "/check", 413)
    for name in names:
        state = _post(lab.owner, url + "/files", action="delete", path=name, revision=state["revision"])
    assert [f["path"] for f in state["files"]] == ["main.tex"] and not repo.commits


def test_local_status_observes_another_editor_without_github_requests(lab, repo):
    url, state = _connect(lab, repo)
    repo.requests.clear()
    poll = url + "?since=" + state["revision"]
    assert lab.owner.get(poll).json() == {"unchanged": True}
    _write(lab.editor, _page(state, "README.md"), "Another chapter\n")
    changed = lab.owner.get(poll).json()
    assert changed["revision"] != state["revision"]
    assert len(changed["local"]) == 1 and not repo.requests


def test_download_only_working_sources_without_any_github_access(lab, repo):
    url, state = _connect(lab, repo)
    repo.requests.clear()
    _write(lab.editor, _page(state), "Not published\n")
    state = lab.editor.get(url).json()
    _post(lab.owner, url + "/files", action="delete", path="README.md", revision=state["revision"])
    response = lab.editor.post(url + "/archive")
    assert response.status_code == 200 and "no-store" in response.headers["cache-control"]
    assert response.headers["content-type"] == "application/zip"
    with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
        assert sorted(archive.namelist()) == ["main.tex", "sections/a.tex"]
        assert archive.read("sections/a.tex") == b"Not published\n"
        assert archive.read("main.tex") == MAIN
    _post(lab.viewer, url + "/archive", 403)
    _post(lab.owner, url + "/archive?share=x", 403)
    assert not repo.requests


def test_reference_suggestions_are_local_and_respect_comments_and_keys(lab, repo):
    repo.commit(**{"refs.bib": b"@string{x=ignored}\n@book{atlas,\ntitle={The {Atlas}},\n}\n@article{second,\n}\n",
                   "sections/a.tex": b"\\label{fig:paper} % \\label{ignored}\n\\% \\label{eq:two}\n"
                                     b"\\\\label{not-a-label}\n\\bibitem[See]{manual}\n\\label{a,b}"})
    url, state = _connect(lab, repo)
    repo.requests.clear()
    refs = lab.editor.get(url + "/references").json()
    assert [row["key"] for row in refs["ref"]] == ["fig:paper", "eq:two"]
    assert [row["key"] for row in refs["cite"]] == ["atlas", "second", "manual"]
    assert refs["cite"][0] == {"key": "atlas", "title": "The Atlas", "path": "refs.bib"}
    assert lab.viewer.get(url + "/references").status_code == 403
    assert not repo.requests


def test_a_remote_lfs_conversion_cannot_be_silently_overwritten(lab, repo):
    url, state = _connect(lab, repo)
    path = "sections/a.tex"
    _write(lab.owner, _page(state), "ours")
    repo.commit(**{path: b"version https://git-lfs.github.com/spec/v1\noid sha256:1234\nsize 321\n"})
    assert "LFS" in _post(lab.owner, url + "/check", 400)["detail"]
    state = lab.owner.get(url).json()
    _post(lab.owner, url + "/pull", 400, revision=state["revision"], remote=repo.head, choices={path: "local"})
    assert _read(lab.owner, _page(state))["text"] == "ours" and not repo.commits
