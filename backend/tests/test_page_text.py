"""A stored text file through /pages/{id}/text: a work folder's, whose
vault uses a write token, and a text document stored outside every work
folder (an upload, a detached folder's file, a duplicated page's), which
the workspace's editors alone save. The version and review decisions
must commit together."""

import base64
import sqlite3
import time
from types import SimpleNamespace

import pytest

from conftest import account_of, doc_props, fresh_client, login, make_page, make_user, token_for, work_props
from gamma import (agent_changes, file_changes, file_hunks, page_reading, storage, sync_engine, text_editor,
                   upload_gc, workspaces)
from gamma.blocks_store import new_block_id, page_for_file
from gamma.db import connect_pages_db, page_now
from gamma.documents.model import document, stored_name, upload_url
from gamma.routers import pages
from gamma.storage import content_digest
from test_ai_changes import _nudges
from test_file_changes_disk import OWNER, _decide, _doc_hash, _open, lab  # noqa: F401


def _read(who, page, status=200) -> dict:
    r = who.get(f"/api/pages/{page}/text")
    assert r.status_code == status, r.text
    return r.json()


def _write(who, page, text=None, base=None, status=200, **fields) -> dict:
    if base is None:
        base = _read(who, page)["hash"]
    if text is not None:
        fields["text"] = text
    r = who.put(f"/api/pages/{page}/text", json={"hash": base, **fields})
    assert r.status_code == status, r.text
    return r.json()


@pytest.fixture
def reviewing(lab):
    assert lab.owner.put("/api/prefs/file-review", json={"value": True}).is_success
    yield
    lab.owner.put("/api/prefs/file-review", json={"value": False})


def _disk(lab):
    token = token_for(lab.owner, "write", "Vault")
    client = fresh_client()
    client.headers.update({"Authorization": f"Bearer {token}", "X-Gamma-Workspace": lab.ws, "X-Gamma-Client": "disk"})
    return client


@pytest.fixture(scope="module")
def keeper(lab):
    return _disk(lab)


def _file(lab, keeper, data=b"old\n", *, edit=True, listed=False, format="text"):
    """One stored Makefile, a text document even though uploaded as .bin."""
    folder = new_block_id()
    mark = {"pull": True, "library": False}
    if edit is not None:
        mark["edit"] = edit
    r = keeper.post("/api/pages/folders/ops", json={"ops": [
        {"op": "insert", "parent": "folders", "id": folder, "content": folder, "props": {"vault": mark}}]})
    assert r.is_success, r.text
    if not listed:
        storage.store_file(lab.ws, data, ".bin")
    doc = document("" if listed else content_digest(data), name="Makefile", ext=".bin", format=format,
                   at="listed" if listed else "store", size=(128 << 20) if listed else len(data))
    props = {**work_props(folder, "Makefile", doc=doc), "meta_error": "keep", "original_filename": "draft.md"}
    r = keeper.post("/api/pages", json={"title": "Untitled", "properties": props})
    assert r.is_success, r.text
    return r.json()["id"]


def _log(who, page):
    return who.get(f"/api/pages/{page}/ops").json()["batches"]


def test_plain_save_without_suggestions_skips_the_line_diff(lab, keeper, monkeypatch):
    page = _file(lab, keeper)
    monkeypatch.setattr(file_hunks, "folded", lambda *a, **kw: pytest.fail("unexpected diff"))
    _write(lab.owner, page, "online\n")
    _write(keeper, page, "disk\n", review="off")
    assert _read(lab.owner, page)["text"] == "disk\n"
    assert not _open(lab.owner, page)


def test_only_the_keeper_can_name_a_text_saves_log_batch(lab, keeper):
    page = _file(lab, keeper)
    _write(keeper, page, "disk\n", token="save-1")
    _write(lab.owner, page, "online\n", token="save-2")
    disk, person = _log(lab.owner, page)
    assert (disk["client"], disk["batch"]) == ("disk", "save-1")
    assert person["batch"] == ""


def test_only_the_bytes_change_and_a_lost_answer_costs_no_second_suggestion(lab, keeper, reviewing, monkeypatch):
    before, after = b"\xef\xbb\xbfhello\r\n", b"\xef\xbb\xbfhello world\r\n"
    page = _file(lab, keeper, before)
    base, new = content_digest(before), content_digest(after)
    assert _read(lab.editor, page) == {"text": "hello\r\n", "hash": base, "editable": True}
    # The same bytes already in the library do not hold up a project file.
    name, _ = storage.store_file(lab.ws, after, ".bin")
    assert lab.owner.post("/api/pages/by-file", json={"file": name, "name": "Makefile"}).is_success
    told = _nudges(monkeypatch)
    # A person cannot choose external attribution or suppress Reviewing.
    assert _write(lab.owner, page, "hello world\n", base, review="off") == {"hash": new, "noop": False}
    (row,) = _open(lab.editor, page)
    assert (row["source"], row["author"], row["revert"]["hash"]) == ("person", OWNER, new)
    retry = _write(lab.owner, page, "hello world\n", base, status=409)
    assert retry["conflict"] == "file_changed" and retry["hash"] == new
    assert _write(lab.owner, page, "hello world\n", new) == {"hash": new, "noop": True}
    assert _open(lab.owner, page) == [row]
    assert told == [([page], {"t": "ai_changes", "ws": lab.ws, "page_id": page}, (lab.user,))]
    (batch,) = _log(lab.owner, page)
    doc = document(new, name="Makefile", ext=".bin", format="text", at="store", size=len(after))
    assert batch["ops"] == [{"op": "set", "id": page, "props": {"doc": doc}}]
    assert storage.find_upload_file(name, lab.ws).read_bytes() == after
    with connect_pages_db(lab.ws) as conn:
        assert conn.execute("SELECT keep_s FROM upload_retention WHERE name = ?",
                            (stored_name(base, ".bin"),)).fetchone() == (3600,)


def test_reject_undo_and_redo_write_versions_but_accept_writes_none(lab, keeper, reviewing):
    page = _file(lab, keeper)
    saved = _write(lab.owner, page, "first\n")
    (row,) = _open(lab.owner, page)
    share = lab.owner.post(f"/api/share/{page}", json={"role": "edit"}).json()["token"]
    r = lab.editor.post(f"/api/ai/changes/{row['id']}", params={"share": share}, json={"decision": "undo"})
    assert r.status_code == 403
    assert _decide(lab.owner, row["id"], "undo")["state"] == "undone"
    assert _read(lab.owner, page)["text"] == "old\n" and _open(lab.owner, page) == []
    assert _decide(lab.owner, row["id"], "redo")["state"] == "kept"
    assert _doc_hash(lab, page) == saved["hash"] and _open(lab.owner, page) == []
    _write(lab.owner, page, "second\n")
    (second,) = _open(lab.editor, page)
    before = _log(lab.owner, page)
    assert _decide(lab.editor, second["id"], "keep")["state"] == "kept"
    assert _log(lab.owner, page) == before and _read(lab.owner, page)["text"] == "second\n"
    assert _decide(lab.editor, second["id"], "undo")["state"] == "undone"
    assert _doc_hash(lab, page) == saved["hash"] and _open(lab.owner, page) == []


def test_a_stored_files_reject_and_accept_reopen_as_they_do_on_disk(lab, keeper, reviewing):
    page = _file(lab, keeper)
    saved = _write(lab.owner, page, "first\n")
    (row,) = _open(lab.owner, page)
    rejected = _decide(lab.owner, row["id"], "undo", open_only=True)
    assert _read(lab.owner, page)["text"] == "old\n"
    assert _decide(lab.owner, row["id"], "reopen", stamp=rejected["stamp"])["state"] == "open"
    assert _doc_hash(lab, page) == saved["hash"] and [r["id"] for r in _open(lab.owner, page)] == [row["id"]]
    kept = _decide(lab.owner, row["id"], "keep")
    before = _log(lab.owner, page)
    assert _decide(lab.owner, row["id"], "reopen", stamp=kept["stamp"])["state"] == "open"
    assert _log(lab.owner, page) == before and _read(lab.owner, page)["text"] == "first\n"
    assert [r["id"] for r in _open(lab.owner, page)] == [row["id"]]


def _decided_conflict(lab, keeper, action, current, inverse):
    """A kept or rejected conflict that ``action`` would reverse."""
    before, after = (inverse, current) if action == "undo" else (current, inverse)
    page = _file(lab, keeper, before.encode())
    _write(keeper, page, after, review="always", conflict=True)
    change, = _open(lab.owner, page)
    if action == "undo":
        _decide(lab.owner, change["id"], "keep")
        return page, change["id"], {}
    stamp = _decide(lab.owner, change["id"], "undo", open_only=True)["stamp"]
    return page, change["id"], {"stamp": stamp} if action == "reopen" else {}


@pytest.mark.parametrize("action, short, full", [
    ("undo", "A\n", "A\nX\n"),
    ("undo", "A\n", "A\nX"),
    ("redo", "A\n", "X\nA\n"),
    ("reopen", "A\nB\n", "A\nX\nB\n"),
])
def test_a_stale_conflict_decision_cannot_insert_lines_twice(lab, keeper, action, short, full):
    page, change, options = _decided_conflict(lab, keeper, action, short, full)
    _write(lab.editor, page, full)
    log = _log(lab.owner, page)
    assert _decide(lab.owner, change, action, 409, **options)["conflict"] == "file_changed"
    assert _read(lab.owner, page)["text"] == full and _log(lab.owner, page) == log
    assert not _open(lab.owner, page)


@pytest.mark.parametrize("action", ["undo", "redo", "reopen"])
def test_an_old_decision_cannot_overwrite_a_new_conflict_on_the_same_bytes(lab, keeper, action):
    page, first, options = _decided_conflict(lab, keeper, action, "disk\n", "old\n")
    _write(lab.editor, page, "newer\n")
    _write(keeper, page, "disk\n", review="always", conflict=True)
    second, = _open(lab.owner, page)
    assert _decide(lab.owner, first, action, 409, **options)["conflict"] == "file_changed"
    assert _read(lab.owner, page)["text"] == "disk\n" and _open(lab.owner, page) == [second]
    _decide(lab.editor, second["id"], "undo", open_only=True)
    assert _read(lab.owner, page)["text"] == "newer\n"


def test_undo_preserves_repeated_lines_and_an_independent_open_edit(lab, keeper):
    page = _file(lab, keeper, b"A\nX\nX\nB\nC\n")
    _write(keeper, page, "A\nX\nB\nC\n", review="always", conflict=True)
    first, = _open(lab.owner, page)
    _decide(lab.owner, first["id"], "keep")
    _write(keeper, page, "A\nX\nB\nD\n", review="always", conflict=True)
    second, = _open(lab.owner, page)
    _decide(lab.owner, first["id"], "undo")
    assert _read(lab.owner, page)["text"] == "A\nX\nX\nB\nD\n"
    remaining, = _open(lab.owner, page)
    assert remaining["id"] == second["id"]


@pytest.mark.parametrize("decision", [False, True])
def test_a_failed_journal_write_rolls_back_the_document_and_op(lab, keeper, reviewing, decision):
    page = _file(lab, keeper)
    if decision:
        _write(lab.owner, page, "about to reject\n")
    rows, before, log = _open(lab.owner, page), _read(lab.owner, page), _log(lab.owner, page)
    operation = "UPDATE OF undone_at" if decision else "INSERT"
    with connect_pages_db(lab.ws) as conn:
        conn.execute(f"CREATE TRIGGER stop_journal BEFORE {operation} ON agent_changes "
                     "BEGIN SELECT RAISE(ABORT, 'journal unavailable'); END")
    try:
        with pytest.raises(sqlite3.IntegrityError, match="journal unavailable"):
            if decision:
                _decide(lab.owner, rows[0]["id"], "undo")
            else:
                _write(lab.owner, page, "suggestion\n")
    finally:
        with connect_pages_db(lab.ws) as conn:
            conn.execute("DROP TRIGGER stop_journal")
    assert _read(lab.owner, page) == before and _log(lab.owner, page) == log
    assert _open(lab.owner, page) == rows


def test_an_accept_after_planning_keeps_the_accepted_lines_as_the_new_base(lab, keeper, reviewing, monkeypatch):
    page = _file(lab, keeper)
    _write(lab.owner, page, "accepted\n")
    (first,) = _open(lab.owner, page)
    lock = pages.write_lock

    def accept_before_lock(conn):
        # Another writer committed after the fold was planned.
        monkeypatch.setattr(pages, "write_lock", lock)
        conn.execute("UPDATE agent_changes SET kept_at = ? WHERE id = ?", (page_now(), first["id"]))
        conn.commit()
        lock(conn)

    monkeypatch.setattr(pages, "write_lock", accept_before_lock)
    _write(lab.owner, page, "second\n")
    (next_row,) = _open(lab.owner, page)
    assert agent_changes.states(lab.ws, [first["id"]]) == {first["id"]: "kept"}
    assert next_row["revert"]["before"] == "accepted\n"
    assert len(_log(lab.owner, page)) == 2


def test_the_file_lock_is_checked_again_at_commit_and_notes_reading_allows_saving(lab, keeper, monkeypatch):
    page = _file(lab, keeper)
    c, url = lab.editor, f"/api/pages/{page}"
    store = storage.store_file

    def switch_to_reading(ws, data, ext):
        result = store(ws, data, ext)
        page_reading.set_reading(ws, lab.user, page, True, surface="file")
        return result

    with monkeypatch.context() as m:
        m.setattr(storage, "store_file", switch_to_reading)
        r = lab.owner.put(url + "/text", json={"text": "blocked\n", "hash": content_digest(b"old\n")})
    assert r.status_code == 423 and r.json()["error"] == "page_reading" and r.json()["page_id"] == page
    assert r.headers["X-Gamma-Page-Reading"] == page and r.headers["X-Gamma-Reading-Surface"] == "file"
    assert _read(c, page)["text"] == "old\n"
    _write(keeper, page, "on disk\n", content_digest(b"old\n"), review="always")
    (change,) = _open(lab.owner, page)
    for decision in ("keep", "undo"):
        assert _decide(lab.owner, change["id"], decision, status=403)["error"] == "page_reading"
    assert _read(c, page)["text"] == "on disk\n"
    assert c.put(url + "/reading", json={"on": True}).is_success
    _write(c, page, "edited\n")
    assert _read(c, page)["text"] == "edited\n"


def _turn_editing_off(keeper, folder):
    op = {"op": "set", "id": folder, "props": {"vault": {"pull": True, "edit": False}}}
    r = keeper.post("/api/pages/folders/ops", json={"ops": [op]})
    assert r.is_success, r.text


@pytest.mark.parametrize("conflict", [False, True])
def test_a_disk_change_can_be_rejected_and_redone_with_online_editing_off(lab, keeper, conflict):
    page = _file(lab, keeper)
    _write(keeper, page, "disk\n", review="always", conflict=conflict)
    (change,) = _open(lab.owner, page)
    folder = lab.owner.get(f"/api/blocks/{page}").json()["properties"]["work_folder"]
    _turn_editing_off(keeper, folder)
    assert _write(lab.owner, page, "online\n", status=403)["detail"] == text_editor.ONLINE_OFF
    _decide(lab.owner, change["id"], "undo")
    assert _read(lab.owner, page)["text"] == "old\n"
    _decide(lab.owner, change["id"], "redo")
    assert _read(lab.owner, page)["text"] == "disk\n"


def test_an_editor_cannot_redo_a_rejected_online_edit_after_editing_is_turned_off(lab, keeper):
    page = _file(lab, keeper)
    assert lab.editor.put("/api/prefs/file-review", json={"value": True}).is_success
    try:
        _write(lab.editor, page, "editor text\n")
    finally:
        lab.editor.put("/api/prefs/file-review", json={"value": False})
    (change,) = _open(lab.owner, page)
    assert change["source"] == "person"
    _decide(lab.owner, change["id"], "undo")
    folder = lab.owner.get(f"/api/blocks/{page}").json()["properties"]["work_folder"]
    _turn_editing_off(keeper, folder)
    refused = _decide(lab.editor, change["id"], "redo", status=403)
    assert refused["detail"] == text_editor.ONLINE_OFF
    assert _read(lab.editor, page)["text"] == "old\n"


def test_the_keeper_can_turn_editing_off_while_a_save_is_being_prepared(lab, keeper, monkeypatch):
    page = _file(lab, keeper)
    folder = lab.owner.get(f"/api/blocks/{page}").json()["properties"]["work_folder"]
    store = storage.store_file

    def disable_editing(ws, data, ext):
        result = store(ws, data, ext)
        _turn_editing_off(keeper, folder)
        return result

    monkeypatch.setattr(storage, "store_file", disable_editing)
    _write(lab.owner, page, "too late\n", status=403)
    assert _read(lab.owner, page)["text"] == "old\n" and not _log(lab.owner, page)


def test_viewers_share_editors_and_other_tokens_cannot_save_but_public_editors_can(lab, keeper):
    page = _file(lab, keeper)
    url, base = f"/api/pages/{page}/text", content_digest(b"old\n")
    share = lab.owner.post(f"/api/share/{page}", json={"role": "edit"}).json()["token"]
    for who, params, headers in ((lab.viewer, {}, {}), (lab.editor, {"share": share}, {}),
                                 (keeper, {}, {"X-Gamma-Client": "sync"})):
        assert who.get(url, params=params, headers=headers).status_code == 403
        assert who.put(url, params=params, headers=headers, json={"text": "no", "hash": base}).status_code == 403
    make_user("pt_public", "password")
    public = login("pt_public", "password")
    public.headers["X-Gamma-Workspace"] = lab.ws
    workspaces.set_access(lab.ws, "public", "editor")
    try:
        _write(public, page, "yes\n", base)
    finally:
        workspaces.set_access(lab.ws, "private", "viewer")
    assert _read(lab.owner, page)["text"] == "yes\n"


@pytest.mark.parametrize("clone", [False, True])
def test_a_legacy_folder_or_a_clone_is_read_only(lab, keeper, monkeypatch, clone):
    page = _file(lab, keeper, edit=True if clone else None)
    if clone:
        monkeypatch.setattr(sync_engine, "get_mirror", lambda ws: {"page_filter": None})
    snap = _read(lab.editor, page)
    assert snap["editable"] is False and snap["reason"] and snap["text"] == "old\n"
    if not clone:
        assert snap["reason"] == ("Update Gamma on the computer that keeps this folder, or turn on editing there, "
                                  "to edit its files here.")
    _write(lab.owner, page, "no\n", snap["hash"], status=403)
    assert _read(lab.owner, page) == snap


def test_the_stored_document_must_be_editable_text(lab, keeper):
    _read(lab.owner, _file(lab, keeper, format="binary"), status=404)
    for data, reason in ((b"x" * (file_changes.FILE_MAX + 1), "too_large"), (b"x\x00", "binary"),
                         (b"x" * (file_hunks.LINE_MAX + 1), "long_line")):
        page = _file(lab, keeper, data)
        assert _read(lab.owner, page, status=400)["reason"] == reason
        assert _write(lab.owner, page, "short", content_digest(data), status=400)["reason"] == reason


def test_a_listed_file_has_no_editable_bytes_and_its_empty_hash_is_a_real_base(lab, keeper):
    page = _file(lab, keeper, listed=True)
    assert _read(lab.owner, page, status=400)["reason"] == "too_large"
    assert _write(lab.owner, page, "short", base="", status=400)["reason"] == "too_large"
    name, _ = storage.store_file(lab.ws, b"small again", ".bin")
    url = f"/api/pages/{page}/attachment"
    body = {"file": name, "original_filename": "Makefile"}
    refused = keeper.put(url, json=body)
    assert refused.status_code == 409 and refused.json()["hash"] == ""
    assert keeper.put(url, json={**body, "base": ""}).is_success
    assert _read(lab.owner, page)["text"] == "small again"


def test_a_removal_on_disk_cannot_trash_a_newer_online_edit(lab, keeper):
    page = _file(lab, keeper)
    url, base = f"/api/blocks/{page}", _read(keeper, page)["hash"]
    current = _write(lab.editor, page, "saved online\n", base)["hash"]
    assert _disk(lab).delete(url, params={"base": base}).json() == {"error": "not_keeper"}
    for stale in (base, ""):
        r = keeper.delete(url, params={"base": stale})
        assert r.status_code == 409 and r.json()["conflict"] == "file_changed" and r.json()["hash"] == current
    assert _read(lab.editor, page)["text"] == "saved online\n"
    r = keeper.delete(url, params={"base": current})
    assert r.is_success and r.json()["trashed"]["deleted_by_vault"]


def test_a_sync_token_cannot_change_a_kept_document_with_online_editing_off(lab, keeper):
    page = _file(lab, keeper, edit=False)
    props = lab.owner.get(f"/api/blocks/{page}").json()["properties"]
    token = token_for(lab.editor)
    mirror = fresh_client()
    mirror.headers.update({"Authorization": "Bearer " + token, "X-Gamma-Client": "sync"})
    data = b"replacement\n"
    name, _ = storage.store_file(lab.ws, data, ".bin")
    doc = {**props["doc"], "hash": content_digest(data), "size": len(data)}
    url = f"/api/pages/{page}"
    for r in (
        mirror.post(url + "/ops", json={"ops": [{"op": "set", "id": page, "props": {"doc": doc}}]}),
        mirror.put(url + "/attachment", json={"file": name, "original_filename": "Makefile"}),
        mirror.delete(url + "/attachment"),
    ):
        assert r.status_code == 403 and r.json()["conflict"] == "locked", r.text
    assert _read(lab.editor, page)["text"] == "old\n" and not _log(lab.owner, page)


def test_only_the_keeper_replaces_bytes_and_attachment_also_requires_the_current_hash(lab, keeper):
    page = _file(lab, keeper)
    other = _disk(lab)
    base, data = content_digest(b"old\n"), b"replacement\n"
    name, _ = storage.store_file(lab.ws, data, ".bin")
    url = f"/api/pages/{page}/attachment"
    body = {"file": name, "original_filename": "Makefile"}
    assert _write(other, page, "no", base, status=409, review="off") == {"error": "not_keeper"}
    r = other.put(url, json={**body, "base": base})
    assert r.status_code == 409 and r.json() == {"error": "not_keeper"}
    r = other.put(url, json={**body, "base": base}, headers={"X-Gamma-Client": "sync"})
    assert r.status_code == 403, r.text
    for fields in ({}, {"base": content_digest(b"stale")}):
        r = keeper.put(url, json={**body, **fields})
        assert r.status_code == 409 and r.json()["conflict"] == "file_changed" and r.json()["hash"] == base
    assert _doc_hash(lab, page) == base
    r = keeper.put(url, json={**body, "base": base})
    assert r.is_success, r.text
    assert _doc_hash(lab, page) == content_digest(data)


def test_disk_writes_are_byte_exact_and_reviewing_uses_the_token_accounts_file_mode(lab, keeper, reviewing):
    page = _file(lab, keeper)
    raw = b"\xef\xbb\xbfon disk\r\n"
    saved = _write(keeper, page, base=content_digest(b"old\n"), data_b64=base64.b64encode(raw).decode(), review="off")
    assert saved["hash"] == content_digest(raw) and _open(lab.owner, page) == []
    assert _read(lab.owner, page)["text"] == "on disk\r\n"
    now = _write(keeper, page, "unix\n", saved["hash"], review="reviewing")
    assert now["hash"] == content_digest(b"unix\n")
    (row,) = _open(lab.owner, page)
    assert row["source"] == "external" and row["author"] == ""
    assert lab.owner.put("/api/prefs/file-review", json={"value": False}).is_success
    _write(keeper, page, "editing\n", now["hash"], review="reviewing")
    assert _open(lab.owner, page) == []


@pytest.mark.parametrize("prior_conflict, disk", [(False, "other\n"), (False, "old\n"), (True, "third\n")])
def test_a_conflict_starts_its_own_suggestion_even_when_putting_an_edit_back(lab, keeper, prior_conflict, disk):
    page = _file(lab, keeper)
    server = _write(keeper, page, "server\n", content_digest(b"old\n"), review="always", conflict=prior_conflict)
    (first,) = _open(lab.owner, page)
    _write(keeper, page, disk, server["hash"], review="always", conflict=True)
    (clash,) = _open(lab.owner, page)
    assert clash["source"] == "conflict" and clash["id"] != first["id"]
    assert (clash["revert"]["before"], clash["revert"]["after"]) == ("server\n", disk)
    folder = lab.owner.get(f"/api/blocks/{page}").json()["properties"]["work_folder"]
    listed = lab.owner.get("/api/ai/changes", params={"folder_id": folder}).json()["changes"]
    assert [row["id"] for row in listed] == [clash["id"]]
    _decide(lab.owner, clash["id"], "undo")
    assert _doc_hash(lab, page) == server["hash"]


# --- a text document stored outside every work folder ----------------------------------

def _upload(lab, data=b"\\section{Uploaded}\n", name="up.tex"):
    """A library page whose document is ``data`` stored as the text file
    ``name``, as a drop on the library makes one: ``(page id, hash)``."""
    stem = content_digest(data)
    storage.put_upload(lab.ws, stored_name(stem, ".tex"), data)
    page = make_page(lab.owner, name, properties=doc_props(stem, name=name, format="text", ext=".tex",
                                                           size=len(data)))["id"]
    return page, stem


def _doc(lab, page) -> dict:
    return lab.owner.get(f"/api/blocks/{page}").json()["properties"]["doc"]


def _retained(ws, name):
    with connect_pages_db(ws) as conn:
        return conn.execute("SELECT keep_s FROM upload_retention WHERE name = ?", (name,)).fetchone()


def test_an_uploaded_text_file_is_its_editors_to_save(lab, keeper):
    page, stem = _upload(lab)
    assert _read(lab.editor, page) == {"text": "\\section{Uploaded}\n", "hash": stem, "editable": True}
    edited = b"\\section{Edited}\n"
    new = content_digest(edited)
    assert _write(lab.editor, page, edited.decode(), stem) == {"hash": new, "noop": False}
    assert _read(lab.owner, page)["text"] == edited.decode()
    (batch,) = _log(lab.owner, page)[-1:]
    assert batch["client"] == "text"
    assert batch["ops"] == [{"op": "set", "id": page, "props": {"doc": document(
        new, name="up.tex", ext=".tex", format="text", at="store", size=len(edited))}}]
    assert lab.owner.get(f"/api/blocks/{page}").json()["content"] == "up.tex"
    assert _retained(lab.ws, stored_name(stem, ".tex")) == (3600,)
    url, body = f"/api/pages/{page}/text", {"hash": new, "text": "no\n"}
    assert lab.viewer.get(url).status_code == 403
    assert lab.viewer.put(url, json=body).status_code == 403
    script = fresh_client()
    script.headers.update({"Authorization": f"Bearer {token_for(lab.owner, 'write', 'Script')}",
                           "X-Gamma-Workspace": lab.ws})
    assert script.put(url, json=body).status_code == 403
    # a vault's token meets the 404 of a page with no file of its own, which
    # a released vault reads as that file's problem, never its token refused
    for r in (keeper.get(url), keeper.put(url, json={**body, "review": "off"})):
        assert r.status_code == 404, r.text
    assert _read(lab.owner, page)["hash"] == new


def test_a_guest_is_refused_the_text_api_on_its_own_upload():
    guest = fresh_client()
    assert guest.post("/api/login-guest").is_success
    ws = guest.get("/api/session").json()["default_workspace"]
    page, stem = _upload(SimpleNamespace(ws=ws, owner=guest), name="guest.tex")
    url = f"/api/pages/{page}/text"
    assert guest.get(url).status_code == 403
    assert guest.put(url, json={"hash": stem, "text": "no\n"}).status_code == 403
    assert guest.get(f"/api/uploads/{stored_name(stem, '.tex')}").content == b"\\section{Uploaded}\n"


def test_a_reviewing_save_on_an_upload_is_a_suggestion_its_undo_puts_back(lab, reviewing):
    page, stem = _upload(lab, b"one\ntwo\n", "notes.tex")
    saved = _write(lab.owner, page, "one\nTWO\n", stem)
    (row,) = _open(lab.owner, page)
    assert (row["source"], row["author"], row["revert"]["path"]) == ("person", OWNER, "notes.tex")
    assert _decide(lab.editor, row["id"], "undo")["state"] == "undone"
    assert _read(lab.owner, page) == {"text": "one\ntwo\n", "hash": stem, "editable": True}
    assert saved["hash"] != stem and _open(lab.owner, page) == []


def test_a_duplicated_pages_save_owns_its_new_version_and_leaves_the_original(lab):
    original, stem = _upload(lab, b"base\n", "dup.tex")
    copy = make_page(lab.owner, "dup.tex (copy)", properties=doc_props(
        url=upload_url(stored_name(stem, ".tex")), name="dup.tex", format="text", ext=".tex", size=5))["id"]
    assert _doc(lab, copy)["copy"] is True
    assert _write(lab.owner, copy, "base\n", stem) == {"hash": stem, "noop": True}
    assert _doc(lab, copy)["copy"] is True, "a save that changes nothing leaves the copy as it is"
    saved = _write(lab.owner, copy, "changed\n", stem)
    doc = _doc(lab, copy)
    assert "copy" not in doc and doc["hash"] == saved["hash"] and doc["name"] == "dup.tex"
    assert _doc(lab, original)["hash"] == stem and _read(lab.owner, original)["text"] == "base\n"
    with connect_pages_db(lab.ws) as conn:
        assert page_for_file(conn, saved["hash"], ".tex")[0] == copy
    assert _retained(lab.ws, stored_name(stem, ".tex")) is None  # the original still shows it
    _write(lab.owner, original, "changed in the original\n", stem)
    assert _retained(lab.ws, stored_name(stem, ".tex")) == (upload_gc.SHORT_S,)  # its own save let it go


@pytest.mark.parametrize("clone", [False, True])
def test_a_clone_shows_an_upload_read_only(lab, monkeypatch, clone):
    page, stem = _upload(lab, b"c\n", f"clone-{clone}.tex")
    if clone:
        monkeypatch.setattr(sync_engine, "get_mirror", lambda ws: {"page_filter": None})
    snap = _read(lab.owner, page)
    assert snap["editable"] is not clone and snap["text"] == "c\n"
    if clone:
        assert snap["reason"] == "This workspace is a copy of another server's: edit this file there."
        _write(lab.owner, page, "no\n", stem, status=403)
        assert _read(lab.owner, page) == snap
    else:
        _write(lab.owner, page, "yes\n", stem)


def test_a_work_folders_file_detached_with_keep_is_edited_as_an_upload(lab, keeper):
    page = _file(lab, keeper, b"kept\n", edit=False)
    snap = _read(lab.owner, page)
    assert snap["editable"] is False and snap["reason"] == text_editor.ONLINE_OFF
    folder = lab.owner.get(f"/api/blocks/{page}").json()["properties"]["work_folder"]
    r = lab.owner.post(f"/api/folders/{folder}/detach", json={"pages": "keep"})
    assert r.status_code == 200, r.text
    after = _read(lab.owner, page)
    assert after == {"text": "kept\n", "hash": snap["hash"], "editable": True}
    _write(lab.owner, page, "kept and edited\n", snap["hash"])
    assert _read(lab.editor, page)["text"] == "kept and edited\n"


@pytest.mark.parametrize("upload", [False, True])
def test_a_save_read_before_its_page_changed_class_is_refused(lab, keeper, upload):
    """The class a save was read as is checked again in its transaction: a
    work folder's file detached since, or an upload whose document was
    detached since, refuses it with words for what changed."""
    if upload:
        page, base = _upload(lab, b"w\n", "detached.tex")
    else:
        page = _file(lab, keeper, b"w\n", edit=True)
        base = content_digest(b"w\n")
    with connect_pages_db(lab.ws) as conn:
        source = text_editor.Source.read(conn, page)
    if upload:
        assert source.folder == "" and lab.owner.delete(f"/api/pages/{page}/attachment").is_success
    else:
        assert lab.owner.post(f"/api/folders/{source.folder}/detach", json={"pages": "keep"}).is_success
    with pytest.raises(file_changes.Refused) as e:
        text_editor.store_text(lab.ws, page, source, file_hunks.Text.of("w\n", base), b"x\n", account=lab.user,
                               by=file_hunks.Author.person(lab.user, False))
    assert e.value.conflict == file_changes.VAULT_REFUSED
    assert e.value.detail == ("This page no longer holds a text file Gamma edits." if upload
                              else "This file is no longer in the synced folder.")


def test_a_save_places_an_uploads_ranges_as_a_replacement_does(lab):
    from test_text_relocation import ABOVE, MAIN, SPANS, _props, _text_page
    page, old, (intro, _spectrum, _gone) = _text_page(lab.owner, MAIN, SPANS)
    lines = _read(lab.owner, page)["text"].split("\n")
    saved = _write(lab.owner, page, "\n".join(lines[:1] + ABOVE + lines[1:]), old)
    pos = _props(lab.owner, intro)["text_position"]
    assert (pos["line"], pos["hash"]) == (7, saved["hash"]) and "lost" not in pos


def test_an_editing_sessions_replaced_versions_are_purged_past_the_cap(lab, monkeypatch):
    """Each save replaces a version kept an hour (``upload_gc.retain``): a
    long session makes hundreds, which the purge's cap does not hold."""
    owner = login(OWNER, f"pw-{OWNER}")
    owner.headers["X-Gamma-Workspace"] = ws = workspaces.create("Autosaves", account_of(OWNER), kind="shared")["id"]
    lab = SimpleNamespace(ws=ws, owner=owner)
    page, base = _upload(lab, b"v0\n", "many.tex")
    names = [stored_name(base, ".tex")]
    for n in range(1, 13):
        base = _write(owner, page, f"v{n}\n", base)["hash"]
        names.append(stored_name(base, ".tex"))
    monkeypatch.setattr(upload_gc, "PURGE_MAX", 2)
    monkeypatch.setattr(upload_gc, "PURGE_FLOOR", 2)
    later = time.time() + 2 * 3600
    monkeypatch.setattr(upload_gc.time, "time", lambda: later)
    out = upload_gc.reconcile(ws)
    assert sorted(out["purged"]) == sorted(names[:-1]) and out["left"] == 0 and out["blocked"] == ""
    assert storage.exists(ws, names[-1]) and _read(owner, page)["text"] == "v12\n"
