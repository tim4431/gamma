"""One remote work folder through the keeper's HTTP requests. A round may
miss an answer, a file or a whole feed entry without losing either edit."""

import io
import json
import os
import stat

import pytest

from conftest import fresh_client
from gamma import file_changes, folder_links, gamma_sync, storage, text_editor, trash, upload_parts
from gamma.db import connect_pages_db, connect_vaults_db
from gamma.local_agents import runner
from gamma.storage import content_digest
from gamma.vault import disk as vault_disk, sources, store, sync
from gamma.vault.http_remote import HttpRemote, Unreachable
from test_file_changes_disk import _decide, _open
from test_folder_links import REAL_BACKGROUND
from test_page_text import _read, _write
from test_remote_work_folders import (OWNER, _mark, _pdf, _props, _put, _remote, _save, _saved, _sync, _token,
                                      disk, far, over_http, owner, settled, workspace_of)  # noqa: F401
from test_vault_http import faulty  # noqa: F401


BASE = b"top\nhere\nmiddle\nthere\nend\n"
ONLINE = BASE.replace(b"top", b"online")
LOCAL = BASE.replace(b"end", b"disk")
BOTH = ONLINE.replace(b"end", b"disk")
NAME = "main.tex"


def _tracked(owner, disk, server, name, data):
    link = _saved(owner, server, "", disk, {name: data},
                  changes=[{"path": name, "on": True}], external_review="off")
    key = link["id"]
    return key, store.get(key, name)["page_id"], disk / name


@pytest.fixture
def project(owner, disk, faulty, far):
    return _tracked(owner, disk, faulty[0], NAME, BASE)


@pytest.fixture
def binary(owner, disk, faulty, far):
    return _tracked(owner, disk, faulty[0], "fig.bin", b"\0original")


def _agreed(owner, key, page, path, data):
    row = store.get(key, path.name)
    assert row["page_id"] == page
    assert row["hash"] == content_digest(data) == _read(owner, page)["hash"]
    assert row["size"] == path.stat().st_size and row["mtime_ns"] == path.stat().st_mtime_ns
    assert store.source_base(row) == path.read_bytes() == data
    assert not folder_links.get_link(key)["state"].get("retry")


def _wake(key):
    REAL_BACKGROUND(key, wake="files")
    with folder_links._holding(key):
        link = folder_links.get_link(key)
        assert not link["status"]["last_error"]
        return link


def test_file_wakes_batch_recent_saves_without_a_scan_or_listing(owner, disk, faulty, far, monkeypatch):
    url, _, log = faulty
    names = [NAME, "other.tex", "unchanged.tex"]
    link = _saved(owner, url, "", disk, {name: BASE for name in names},
                  changes=[{"path": name, "on": True} for name in names])
    key = link["id"]
    first, second, quiet = [store.get(key, name)["page_id"] for name in names]
    scans, decoded = [], set()
    scan, decode = vault_disk.scan, store._row

    def record(values):
        row = decode(values)
        decoded.add(row["page_id"])
        return row

    monkeypatch.setattr(store, "_row", record)
    monkeypatch.setattr(vault_disk, "scan", lambda *a, **kw: scans.append(True) or scan(*a, **kw))
    monkeypatch.setattr(gamma_sync, "SETTLE_S", 3)
    monkeypatch.setattr(folder_links, "run_in_background", REAL_BACKGROUND)
    log.clear()
    with folder_links._holding(key):
        for page, data in [(first, LOCAL), (first, ONLINE), (second, BOTH)]:
            _write(owner, page, data.decode())
            folder_links.run_in_background(key, wake="files")
    with folder_links._holding(key):
        after = folder_links.get_link(key)
        assert int(after["cursor"]) > int(link["cursor"])
        assert not after["status"]["last_error"]
        assert after["status"]["annotations"] == link["status"]["annotations"]
        assert (disk / NAME).read_bytes() == ONLINE and (disk / names[1]).read_bytes() == BOTH
        assert [h["data"] for h in store.history(key, NAME)] == [BASE]
    assert log.count(("POST", "/api/pages/summaries")) == 1
    assert sum(path.startswith("/api/uploads/") for _, path in log) == 2
    assert log[0][1].startswith(f"/api/sync/changes?since={link['cursor']}&")
    # A second edit lands within the settling interval of our own write.
    _write(owner, first, BOTH.decode())
    _wake(key)
    _agreed(owner, key, first, disk / NAME, BOTH)
    assert not scans and quiet not in decoded
    assert not any(p.startswith(("/api/blocks/root", "/api/sync/folders")) for _, p in log)
    assert not any(m in ("PUT", "DELETE") for m, _ in log)


def test_file_wake_merges_a_local_edit_before_installing(owner, project, faulty):
    key, page, path = project
    _put(path, LOCAL)
    _write(owner, page, ONLINE.decode())
    link = _wake(key)
    assert link["status"]["counts"]["sent"] == 1
    _agreed(owner, *project, BOTH)


def test_file_wake_covers_other_changes_before_advancing_the_cursor(owner, project, faulty):
    key, page, path = project
    _put(path.with_name("note.md"), "before\n")
    _sync(owner, key)
    note = store.get(key, "note.md")["page_id"]
    owner.put(f"/api/blocks/{note}/children", json={"blocks": [{"content": "after"}]}).raise_for_status()
    _write(owner, page, ONLINE.decode())
    _wake(key)
    assert "after" in path.with_name("note.md").read_text()
    _agreed(owner, *project, ONLINE)


def test_exact_disk_bytes_then_online_edit_and_quiet_round(owner, project):
    key, page, path = project
    _agreed(owner, *project, BASE)
    # Windows exposes only the read-only flag. Keep its original mode there
    # and exercise executable and group bits on POSIX.
    mode = stat.S_IMODE(path.stat().st_mode) if os.name == "nt" else 0o751
    path.chmod(mode)
    exact = b"\xef\xbb\xbfnew\r\nline\n"
    _put(path, exact)
    assert not _sync(owner, key)["last_error"]
    _agreed(owner, *project, exact)
    _write(owner, page, "second\r\nline\n")
    assert not _sync(owner, key)["last_error"]
    _agreed(owner, *project, exact.replace(b"new", b"second"))
    assert stat.S_IMODE(path.stat().st_mode) == mode
    assert [h["data"] for h in store.history(key, NAME)] == [exact]
    assert not _open(owner, page)
    counts = _sync(owner, key)["counts"]
    assert counts["sent"] == counts["updated"] == 0


def test_upgraded_project_seeds_without_any_change_and_merges(owner, project):
    key, page, path = project
    state = folder_links.get_link(key)["state"]
    state.pop(folder_links.SOURCE_BASES)
    folder_links.keep_state(key, state)
    with connect_vaults_db() as conn:
        conn.execute("DELETE FROM vault_bases WHERE link_id = ?", (key,))
    assert not _sync(owner, key)["last_error"]
    _agreed(owner, *project, BASE)
    _put(path, LOCAL)
    _write(owner, page, ONLINE.decode())
    assert not _sync(owner, key)["last_error"]
    _agreed(owner, *project, BOTH)
    assert not _open(owner, page)


@pytest.fixture
def unkept(owner, disk, faulty, far):
    """An older host saw the new seq but never followed the stored document."""
    link = _saved(owner, faulty[0], "", disk, {NAME: BASE}, changes=[{"path": NAME, "on": True}], online_edit=False)
    key, folder = link["id"], link["folder_id"]
    page = store.get(key, NAME)["page_id"]
    with connect_pages_db(far) as conn:
        conn.execute("UPDATE unified_blocks SET properties = json_set(properties, '$.vault.keeper', '') WHERE id = ?",
                     (folder,))
    assert _mark(far, folder)["keeper"] == "" and not _mark(far, folder)["edit"]
    doc = _props(far, page)["doc"]
    storage.store_file(far, ONLINE, doc["ext"])
    op = {"op": "set", "id": page, "props": {"doc": {**doc, "hash": content_digest(ONLINE), "size": len(ONLINE)}}}
    headers = {"Authorization": "Bearer " + _token()["token"], "X-Gamma-Client": "sync"}
    r = fresh_client().post(f"/api/pages/{page}/ops", headers=headers, json={"ops": [op]})
    r.raise_for_status()
    assert _read(owner, page)["hash"] == content_digest(ONLINE)
    store.put(key, NAME, seq=r.json()["seq"])
    return key, page, disk / NAME


@pytest.mark.parametrize("changed", [False, True])
def test_claim_keeps_an_untrusted_server_version_out_of_the_file_and_merge(owner, unkept, far, changed):
    key, page, path = unkept
    if changed:
        _put(path, LOCAL)  # An ordinary merge would combine the two edits.
    status = _sync(owner, key)
    assert not status["last_error"] and status["counts"]["conflicts"] == 1
    _agreed(owner, *unkept, LOCAL if changed else BASE)
    link = folder_links.get_link(key)
    assert _mark(far, link["folder_id"])["keeper"] == link["token_id"]
    assert not folder_links.online_edit(link) and not link["state"].get("disk_wins")
    assert [h["data"] for h in store.history(key, NAME)] == [ONLINE]


def test_a_note_problem_does_not_hold_the_claim_open(owner, unkept):
    key, page, path = unkept
    _put(path.with_name("legacy.md"), b"caf\xe9\n")
    assert not _sync(owner, key)["last_error"]
    assert "not UTF-8" in store.get(key, "legacy.md")["problem"]
    _agreed(owner, *unkept, BASE)
    assert not folder_links.get_link(key)["state"].get("disk_wins")

    owner.patch(f"/api/folder-links/{key}", json={"online_edit": True}).raise_for_status()
    later = BASE.replace(b"middle", b"consented")
    _write(owner, page, later.decode())
    assert not _sync(owner, key)["last_error"]
    _agreed(owner, *unkept, later)


def test_lost_claim_and_incomplete_rounds_keep_the_disk_authoritative(owner, unkept, far, monkeypatch):
    key, page, path = unkept
    folder = folder_links.get_link(key)["folder_id"]
    owner.patch(f"/api/folder-links/{key}", json={"online_edit": True}).raise_for_status()
    assert not _mark(far, folder)["keeper"]
    send = HttpRemote.folder_op

    def lose(self, op):
        assert folder_links.get_link(key)["state"]["disk_wins"]
        send(self, op)
        raise Unreachable("lost claim reply")

    with monkeypatch.context() as patch:
        patch.setattr(HttpRemote, "folder_op", lose)
        assert "lost claim reply" in _sync(owner, key)["last_error"]
    assert _mark(far, folder)["keeper"]
    assert folder_links.get_link(key)["state"]["disk_wins"]
    for direction in ("push", "pull"):
        assert not folder_links.run_link(key, direction=direction)["last_error"]
        assert folder_links.get_link(key)["state"]["disk_wins"] and path.read_bytes() == BASE
    with monkeypatch.context() as patch:
        patch.setattr(HttpRemote, "read_upload", lambda *a, **kw: b"corrupt")
        assert folder_links.run_link(key)["counts"]["waiting"] == 1
    state = folder_links.get_link(key)["state"]
    assert state["disk_wins"] and state["retry"] == [page]
    assert not folder_links.run_link(key)["last_error"]
    _agreed(owner, *unkept, BASE)
    assert store.history(key, NAME)[0]["data"] == ONLINE
    _write(owner, page, LOCAL.decode())
    folder_links.run_link(key)
    _agreed(owner, *unkept, LOCAL)


def test_a_refused_claim_conflict_waits_for_sync_now_without_trusting_the_server(owner, unkept, faulty):
    key, page, path = unkept
    _, rules, log = faulty
    save = ("PUT", f"/api/pages/{page}/attachment")
    rules.append(lambda m, p, b: (507, b'{"detail":"full quota"}') if (m, p) == save else None)
    for _ in range(2):
        folder_links.run_link(key)
        state = folder_links.get_link(key)["state"]
        assert state["disk_wins"] and not state.get("retry")
        assert "full quota" in store.get(key, NAME)["problem"] and path.read_bytes() == BASE
    assert log.count(save) == 1
    rules.clear()
    _sync(owner, key)
    _agreed(owner, *unkept, BASE)
    assert [h["data"] for h in store.history(key, NAME)] == [ONLINE]


def test_stale_base_is_no_base_and_differences_are_suggested(owner, project):
    key, page, path = project
    with connect_vaults_db() as conn:
        conn.execute("UPDATE vault_bases SET hash = 'old' WHERE link_id = ?", (key,))
    _put(path, LOCAL)
    _write(owner, page, ONLINE.decode())
    assert not _sync(owner, key)["last_error"]
    _agreed(owner, *project, LOCAL)
    suggestions = _open(owner, page)
    assert len(suggestions) == 2 and all(c["source"] == "conflict" for c in suggestions)


@pytest.mark.parametrize("interrupt", ["none", "first", "second", "lost"])
def test_overlap_survives_interruption_then_reject_keeps_the_clean_edits(owner, project, monkeypatch, interrupt):
    key, page, path = project
    _write(owner, page, ONLINE.replace(b"middle", b"theirs").decode())
    _put(path, LOCAL.replace(b"middle", b"ours"))
    send = HttpRemote.put_text
    pushes = []

    class Killed(BaseException):
        pass

    def save(self, page_id, base, data, *, conflict=False, token=""):
        digest = send(self, page_id, base, data, conflict=conflict, token=token)
        pushes.append((data, conflict))
        if len(pushes) == 2 and interrupt == "lost":
            raise gamma_sync.Unreachable("lost the answer")
        if (len(pushes), interrupt) in ((1, "first"), (2, "second")):
            raise Killed
        return digest

    monkeypatch.setattr(HttpRemote, "put_text", save)
    if interrupt in ("first", "second"):
        with pytest.raises(Killed):
            sync.sync(folder_links.get_link(key, with_token=True))
    elif interrupt == "lost":
        _sync(owner, key)
    assert not _sync(owner, key)["last_error"]
    final = BOTH.replace(b"middle", b"ours")
    agreed = BOTH.replace(b"middle", b"theirs")
    _agreed(owner, *project, final)
    assert pushes == [(agreed, False), (final, True)]
    assert not _sync(owner, key)["last_error"]
    change, = _open(owner, page)
    assert change["source"] == "conflict"
    _decide(owner, change["id"], "undo")
    assert not _sync(owner, key)["last_error"]
    _agreed(owner, *project, agreed)
    assert not _open(owner, page) and len(pushes) == 2


@pytest.mark.parametrize("interrupt", [False, True])
def test_reject_between_conflict_saves_survives_a_retry(owner, project, monkeypatch, interrupt):
    key, page, path = project
    owner.patch(f"/api/folder-links/{key}", json={"external_review": "always"}).raise_for_status()
    online = ONLINE.replace(b"middle", b"theirs")
    _write(owner, page, online.decode())
    _put(path, LOCAL.replace(b"middle", b"ours"))
    send = HttpRemote.put_text
    saved = []

    def reject_first(self, page_id, base, data, *, conflict=False, token=""):
        assert token
        digest = send(self, page_id, base, data, conflict=conflict, token=token)
        saved.append((data, conflict))
        if len(saved) == 1:
            change, = _open(owner, page)
            assert change["source"] == "external"
            _decide(owner, change["id"], "undo")
            if interrupt:
                raise Unreachable("lost first reply")
        return digest

    monkeypatch.setattr(HttpRemote, "put_text", reject_first)
    if interrupt:
        assert "lost first reply" in _sync(owner, key)["last_error"]
    assert not _sync(owner, key)["last_error"]
    proposed = ONLINE.replace(b"middle", b"ours")
    _agreed(owner, *project, proposed)
    assert saved == [(BOTH.replace(b"middle", b"theirs"), False), (proposed, True)]
    change, = _open(owner, page)
    assert change["source"] == "conflict"
    _decide(owner, change["id"], "undo")
    _sync(owner, key)
    _agreed(owner, *project, online)
    assert not _open(owner, page)


@pytest.mark.parametrize("after", ["open", "reject", "revert", "reject_overlap"])
def test_lost_disk_save_answer_promotes_without_a_second_suggestion(owner, project, far, monkeypatch, after):
    key, page, path = project
    overlap = after == "reject_overlap"
    review = "always" if after in ("open", "reject") else "off"
    owner.patch(f"/api/folder-links/{key}", json={"external_review": review}).raise_for_status()
    _write(owner, page, "older version\n")
    _write(owner, page, (ONLINE.replace(b"middle", b"theirs") if overlap else BASE).decode())
    with connect_pages_db(far) as conn:  # The page log no longer goes back to zero.
        conn.execute("DELETE FROM page_ops WHERE page_id = ? AND seq = 1", (page,))
    send = gamma_sync.default_open
    calls = []

    def lose(method, url, headers, body=None):
        answer = send(method, url, headers, body)
        if method == "PUT" and url.endswith("/text"):
            calls.append(json.loads(body))
            if not overlap or calls[-1]["conflict"]:
                raise gamma_sync.Unreachable("lost answer")
        return answer

    _put(path, LOCAL.replace(b"middle", b"ours") if overlap else LOCAL)
    monkeypatch.setattr(gamma_sync, "default_open", lose)
    _sync(owner, key)
    assert store.source_base(store.get(key, NAME)) == (LOCAL if overlap else BASE)
    changes = _open(owner, page)
    assert len(changes) == (0 if after == "revert" else 1)
    if after == "revert":
        _write(owner, page, BASE.decode())
    elif after != "open":
        _decide(owner, changes[0]["id"], "undo")
    expected = BOTH.replace(b"middle", b"theirs") if overlap else BASE
    assert not _sync(owner, key)["last_error"]
    _agreed(owner, *project, LOCAL if after == "open" else expected)
    assert [c["review"] for c in calls] == (["off", "always"] if overlap else [review])
    assert _open(owner, page) == (changes if after == "open" else [])


def test_disk_save_during_install_respects_a_later_online_removal(owner, project, monkeypatch):
    key, page, path = project
    _put(path, LOCAL)
    _write(owner, page, ONLINE.decode())
    replace = vault_disk.replace_note

    def save_again(*args, **kw):
        _put(path, LOCAL.replace(b"middle", b"middle2"))
        return replace(*args, **kw)

    with monkeypatch.context() as patch:
        patch.setattr(vault_disk, "replace_note", save_again)
        _sync(owner, key)
    assert _read(owner, page)["hash"] == content_digest(BOTH)
    assert store.source_base(store.get(key, NAME)) == LOCAL
    _write(owner, page, ONLINE.decode())  # put "end" back after the merge landed
    _sync(owner, key)
    _agreed(owner, *project, ONLINE.replace(b"middle", b"middle2"))
    assert not _open(owner, page)


def test_reject_before_failed_overlap_install_retries(owner, project, monkeypatch):
    key, page, path = project
    local = LOCAL.replace(b"middle", b"ours")
    _put(path, local)
    _write(owner, page, ONLINE.replace(b"middle", b"theirs").decode())

    def held(*args, **kw):
        raise PermissionError("held open")

    with monkeypatch.context() as patch:
        patch.setattr(vault_disk, "replace_note", held)
        _sync(owner, key)
    assert store.source_base(store.get(key, NAME)) == path.read_bytes() == local
    assert folder_links.get_link(key)["state"]["retry"] == [page]
    change, = _open(owner, page)
    assert change["source"] == "conflict"
    _decide(owner, change["id"], "undo")
    assert _sync(owner, key)["counts"]["sent"] == 0
    _agreed(owner, *project, BOTH.replace(b"middle", b"theirs"))
    assert not _open(owner, page)


def test_reject_external_suggestion_with_online_editing_off(owner, project):
    key, page, path = project
    owner.patch(f"/api/folder-links/{key}", json={"external_review": "always", "online_edit": False}).raise_for_status()
    _put(path, LOCAL)
    _sync(owner, key)
    change, = _open(owner, page)
    assert change["source"] == "external"
    assert _write(owner, page, "new save", status=403)["detail"] == text_editor.ONLINE_OFF
    _decide(owner, change["id"], "undo")
    _sync(owner, key)
    _agreed(owner, *project, BASE)
    assert not _open(owner, page)


def test_edit_beats_a_confirmed_delete(owner, project):
    key, page, path = project
    path.unlink()
    _sync(owner, key)
    _write(owner, page, ONLINE.decode())
    status = _sync(owner, key)
    assert any("edited online" in k["why"] for k in status["kept"])
    _agreed(owner, *project, ONLINE)


def _select(owner, key, *, on):
    link = folder_links.get_link(key)
    _save(owner, link, "file", [{"path": NAME, "on": on}], base_hash=link["state"]["selection"])


def _refuse_delete(method, url, body):
    if method == "DELETE" and "?base=" in url:
        return 403, b'{"detail":"locked","conflict":"locked"}'


@pytest.mark.parametrize("deleted", [False, True])
def test_removing_a_file_during_a_claim_never_installs_the_old_server_copy(owner, unkept, far, deleted):
    key, page, path = unkept
    if deleted:
        path.unlink()
        folder_links.run_link(key, direction="push")  # first missing scan
    else:
        _select(owner, key, on=False)
    assert folder_links.run_link(key)["counts"]["removed"] == 1
    assert _props(far, page)["parent"] == "trash" and not folder_links.get_link(key)["state"].get("disk_wins")
    assert store.history(key, NAME)[0]["data"] == ONLINE
    if deleted:
        assert not path.exists()
        _put(path, BASE)
    else:
        assert path.read_bytes() == BASE
        _select(owner, key, on=True)
    folder_links.run_link(key)
    _agreed(owner, *unkept, BASE)


def _cut_short(faulty, page, how):
    """The first save of ``page``'s text fails: answered 503 alone, or the
    server gone from it on for the rest of the round (``outage``: 503,
    ``unreachable``: no connection). Return the save and the request log."""
    _, rules, log = faulty
    save = ("PUT", f"/api/pages/{page}/text")
    down = []

    def rule(m, p, b):
        if (m, p) != save and not (down and how != "503"):
            return None
        down.append(m)
        return gamma_sync.Unreachable("connection refused") if how == "unreachable" else (503, b'{"detail":"busy"}')
    rules.append(rule)
    return save, log


@pytest.mark.parametrize("interrupted", ["pull", "settling", "503", "outage", "unreachable", "online save"])
def test_reverting_a_reselected_edit_never_installs_the_pre_claim_copy(owner, unkept, faulty, monkeypatch, interrupted):
    key, page, path = unkept
    _select(owner, key, on=False)
    assert folder_links.run_link(key)["counts"]["removed"] == 1
    assert not folder_links.get_link(key)["state"].get("disk_wins")
    _put(path, LOCAL)
    _select(owner, key, on=True)
    if interrupted == "online save":  # its save meets an online edit just as the disk returns to the old copy
        _, rules, log = faulty
        save = ("PUT", f"/api/pages/{page}/text")

        def changed(m, p, b):
            if (m, p) != save or log.count(save) > 1:
                return None
            _put(path, BASE)
            body = {"detail": "The file changed.", "conflict": file_changes.FILE_CHANGED, "hash": content_digest(ONLINE)}
            return 409, json.dumps(body).encode()
        rules.append(changed)
    elif interrupted in ("503", "outage", "unreachable"):
        save, log = _cut_short(faulty, page, interrupted)
        folder_links.run_link(key)
        faulty[1].clear()
        assert log.count(save) == 1 and store.get(key, NAME)["hash"] == "", "no stored row keeps the old base"
        _put(path, BASE)
    else:
        _remote(key).restore(page)
        with monkeypatch.context() as patch:
            if interrupted == "settling":
                patch.setattr(gamma_sync, "SETTLE_S", 120)
            status = folder_links.run_link(key, direction="pull" if interrupted == "pull" else "both")
        assert status["counts"]["waiting"] and store.get(key, NAME) is None
        _put(path, BASE)
    status = folder_links.run_link(key)
    assert any("disk version won a clash" in k["why"] for k in status["kept"])
    _agreed(owner, *unkept, BASE)


def _reselect_edited_file(owner, key, page, path):
    _write(owner, page, ONLINE.decode())
    _put(path, LOCAL)
    _select(owner, key, on=False)
    assert folder_links.run_link(key, confirm=True)["counts"]["removed"] == 1
    _select(owner, key, on=True)


@pytest.mark.parametrize("cut_short", ["", "503", "unreachable"])
@pytest.mark.parametrize("pull_first", [False, True])
def test_reselecting_a_file_edited_on_both_sides_offers_the_online_edit_for_review(owner, project, faulty, pull_first,
                                                                                   cut_short):
    key, page, path = project
    _reselect_edited_file(owner, *project)
    if pull_first:  # A restore reached the server before the keeper brought the row back.
        _remote(key).restore(page)
        assert not folder_links.run_link(key, direction="pull")["last_error"]
        tomb, = store.tombstones(key)
        assert store.in_place(tomb) and tomb["page_id"] == page
        assert store.get(key, NAME) is None and path.read_bytes() == LOCAL
    if cut_short:  # The next round still offers it, the disk still edited.
        save, log = _cut_short(faulty, page, cut_short)
        folder_links.run_link(key)
        faulty[1].clear()
        assert log.count(save) == 1 and store.get(key, NAME)["hash"] == ""
    status = folder_links.run_link(key)
    assert not any("disk version won a clash" in k["why"] for k in status["kept"])
    _agreed(owner, *project, LOCAL)
    assert [c["source"] for c in _open(owner, page)] == ["conflict", "conflict"]
    assert sources.RESELECTED not in folder_links.get_link(key)["state"]


def _reselected_unsettled(owner, project, faulty):
    """Reselected after edits on both sides, its first save cut short."""
    key, page, path = project
    _reselect_edited_file(owner, *project)
    _cut_short(faulty, page, "503")
    folder_links.run_link(key)
    faulty[1].clear()
    assert folder_links.get_link(key)["state"][sources.RESELECTED] == {page: content_digest(BASE)}


def test_a_reselected_file_deselected_again_before_it_settles_still_offers_the_online_edit(owner, project, faulty):
    key, page, path = project
    _reselected_unsettled(owner, project, faulty)
    _select(owner, key, on=False)
    folder_links.run_link(key, confirm=True)
    assert [t["hash"] for t in store.tombstones(key)] == [""]
    _select(owner, key, on=True)
    status = folder_links.run_link(key)
    assert not any("disk version won a clash" in k["why"] for k in status["kept"])
    _agreed(owner, *project, LOCAL)
    assert [c["source"] for c in _open(owner, page)] == ["conflict", "conflict"]


def test_an_online_return_to_the_common_version_leaves_a_disk_edit_alone(owner, project, faulty):
    key, page, path = project
    _reselected_unsettled(owner, project, faulty)
    _write(owner, page, BASE.decode())
    status = folder_links.run_link(key)
    assert not status["counts"]["conflicts"] and not status["kept"]
    _agreed(owner, *project, LOCAL)
    assert _open(owner, page) == []


class _Quit(BaseException):
    """The app quitting mid-request: nothing in a round catches it."""


@pytest.mark.parametrize("stopped", ["503", "quit"])
@pytest.mark.parametrize("edited", [False, True])
def test_deleting_a_reselected_file_before_it_settles_never_brings_the_old_copy_back(owner, unkept, far, faulty,
                                                                                    edited, stopped):
    key, page, path = unkept
    _select(owner, key, on=False)
    assert folder_links.run_link(key)["counts"]["removed"] == 1
    if edited:
        _put(path, LOCAL)
    _select(owner, key, on=True)

    def first_save(m, p, b):
        if m == "PUT" and page in p:
            if stopped == "quit":
                raise _Quit()
            return 503, b'{"detail":"busy"}'
    faulty[1].append(first_save)
    if stopped == "quit":
        with pytest.raises(_Quit):
            folder_links.run_link(key)
        folder_links._write_status(key, {**folder_links.get_link(key)["status"], "running": False})  # a restart
    else:
        folder_links.run_link(key)
    faulty[1].clear()
    assert store.get(key, NAME)["hash"] == "" and _read(owner, page)["hash"] == content_digest(ONLINE)
    path.unlink()
    folder_links.run_link(key, direction="push")  # first missing scan
    status = folder_links.run_link(key)
    assert not path.exists() and _props(far, page)["parent"] == "trash"
    assert any("kept the server version in vault history" in k["why"] for k in status["kept"])
    assert ONLINE in [h["data"] for h in store.history(key, NAME)]


def test_a_reselected_file_s_mark_ends_when_recovery_settles_it(owner, project, monkeypatch):
    key, page, path = project
    _reselect_edited_file(owner, *project)
    real = gamma_sync.Server._send

    def send(srv, method, p, headers, body=None, **kw):
        out = real(srv, method, p, headers, body, **kw)
        if (method, p) == ("PUT", f"/api/pages/{page}/text"):
            raise _Quit()  # after the server took the save
        return out
    with monkeypatch.context() as patch:
        patch.setattr(gamma_sync.Server, "_send", send)
        with pytest.raises(_Quit):
            folder_links.run_link(key)
    folder_links._write_status(key, {**folder_links.get_link(key)["status"], "running": False})  # a restart
    assert page in folder_links.get_link(key)["state"][sources.RESELECTED]
    folder_links.run_link(key)
    assert store.get(key, NAME)["hash"] and sources.RESELECTED not in folder_links.get_link(key)["state"]


def test_a_reselected_file_s_mark_goes_with_its_purged_page(owner, project, faulty, far):
    key, page, path = project
    _reselected_unsettled(owner, project, faulty)
    _select(owner, key, on=False)
    folder_links.run_link(key, confirm=True)
    assert _props(far, page)["parent"] == "trash"
    assert trash.purge(workspace_of(OWNER), page) is not None
    folder_links.run_link(key)
    folder_links.run_link(key)
    assert store.tombstones(key) == [] and sources.RESELECTED not in folder_links.get_link(key)["state"]


def test_pull_restores_only_the_file_row_when_the_reselected_file_is_unreadable(owner, project):
    key, page, path = project
    _reselect_edited_file(owner, *project)
    _remote(key).restore(page)
    mode = stat.S_IMODE(path.stat().st_mode)
    path.chmod(0)
    try:
        if os.access(path, os.R_OK):
            pytest.skip("chmod cannot deny read access here")
        assert not folder_links.run_link(key, direction="pull")["last_error"]
        assert not path.with_name(NAME + ".md").exists()
        row, = store.files(key).values()
        assert (row["path"], row["kind"], row["page_id"], row["hash"]) == (NAME, "file", page, "")
    finally:
        path.chmod(mode)
    folder_links.run_link(key)
    _agreed(owner, *project, LOCAL)


@pytest.mark.parametrize("changed", [False, True])
def test_unticking_saves_an_unseen_edit_before_the_page_leaves(owner, project, far, faulty, changed):
    key, page, path = project
    _write(owner, page, ONLINE.decode())
    if changed:
        _put(path, LOCAL)
    _select(owner, key, on=False)
    status = folder_links.run_link(key, confirm=True)
    assert status["counts"]["removed"] == 1 and any(k["path"] == NAME for k in status["kept"])
    assert path.read_bytes() == (LOCAL if changed else ONLINE)
    assert [h["data"] for h in store.history(key, NAME)] == [ONLINE if changed else BASE]
    assert _props(far, page)["parent"] == "trash" and store.get(key, NAME) is None
    tomb, = store.tombstones(key)
    assert store.in_place(tomb) and tomb["page_id"] == page
    assert [url for method, url in faulty[2] if method == "DELETE"] == [
        f"/api/blocks/{page}?base={content_digest(data)}" for data in (BASE, ONLINE)]


def test_a_hand_edited_deselection_runs_on_the_first_push_after_a_refused_save(project, far, faulty):
    key, page, path = project
    _, rules, _ = faulty
    save = ("PUT", f"/api/pages/{page}/text")
    rules.append(lambda m, p, b: (507, b'{"detail":"full quota"}') if (m, p) == save else None)
    _put(path, LOCAL)
    folder_links.run_link(key, direction="push")
    rules.clear()
    assert "full quota" in store.get(key, NAME)["problem"]

    _put(path.parent / ".gammaignore", f"/{NAME}\n")
    direction = folder_links.due(folder_links.get_link(key))
    assert direction == "push"
    counts = folder_links.run_link(key, direction=direction)["counts"]
    assert counts["removed"] == 1 and counts["waiting"] == 0
    assert _props(far, page)["parent"] == "trash" and path.read_bytes() == LOCAL


@pytest.mark.parametrize("failure", ["download", "history", "new_edit", "refused"])
def test_unsuccessful_deselection_leaves_a_live_page_for_the_next_round(
        owner, project, far, faulty, monkeypatch, failure):
    key, page, path = project
    _, rules, log = faulty
    _write(owner, page, ONLINE.decode())
    _select(owner, key, on=False)
    trash = HttpRemote.trash

    def edit_again(self, page_id, *, base=None):
        if base == content_digest(ONLINE):
            _write(owner, page, BOTH.decode())
        return trash(self, page_id, base=base)

    def failed(*args, **kwargs):
        raise OSError("cannot write history")

    with monkeypatch.context() as patch:
        if failure == "download":
            patch.setattr(HttpRemote, "read_upload", lambda *a, **kw: b"corrupt")
        elif failure == "history":
            _put(path, LOCAL)
            patch.setattr(store, "keep", failed)
        elif failure == "refused":
            rules.append(_refuse_delete)
        else:
            patch.setattr(HttpRemote, "trash", edit_again)
        assert folder_links.run_link(key, confirm=True)["counts"]["removed"] == 0
    rules.clear()
    expected = BOTH if failure == "new_edit" else ONLINE
    assert _read(owner, page)["text"] == expected.decode()
    assert store.get(key, NAME)["page_id"] == page and not store.tombstones(key)
    link = folder_links.get_link(key)
    if failure == "refused":
        assert not link["state"].get("retry") and "locked" in store.get(key, NAME)["problem"]
    else:
        assert link["state"]["retry"] == [page] and folder_links.due(link) == "both"
    log.clear()
    assert folder_links.run_link(key, direction="push")["counts"]["waiting"] == 1
    assert not any(m == "GET" and url.startswith("/api/uploads/") for m, url in log)
    assert folder_links.due(folder_links.get_link(key)) == ("push" if failure == "refused" else "both")
    assert folder_links.run_link(key)["counts"]["removed"] == 1
    assert not folder_links.get_link(key)["state"].get("retry")
    assert _props(far, page)["parent"] == "trash"
    assert path.read_bytes() == (LOCAL if failure == "history" else expected)
    if failure == "history":
        assert store.history(key, NAME)[0]["data"] == ONLINE


def test_rename_does_not_publish_the_old_bytes(owner, project, far):
    key, page, path = project
    _put(path.parent / ".gammaignore", "# track all\n")
    _write(owner, page, ONLINE.decode())
    moved = path.rename(path.with_name("other.txt"))
    assert not _sync(owner, key)["last_error"]
    _agreed(owner, key, page, moved, ONLINE)
    assert _props(far, page)["doc"]["name"] == moved.name
    assert not path.exists() and not store.get(key, NAME)


def test_leading_space_is_not_an_unfinished_rename(owner, disk, over_http, far, monkeypatch):
    name = " main.tex"
    link = _saved(owner, over_http, "", disk, {name: BASE}, changes=[{"path": name, "on": True}])
    key = link["id"]
    page = store.get(key, name)["page_id"]
    props = _props(far, page)
    assert props["file_name"] == name and props["doc"]["name"] == NAME
    calls = []
    monkeypatch.setattr(HttpRemote, "replace_doc", lambda *a, **kw: calls.append(kw))
    for _ in range(3):
        assert _sync(owner, key)["counts"]["unchanged"] == 1
        _agreed(owner, key, page, disk / name, BASE)
    assert calls == []


@pytest.mark.parametrize("online", [True, False])
def test_a_new_or_rebuilt_pdf_pairs_with_an_existing_note(owner, disk, over_http, far, online):
    link = _saved(owner, over_http, "", disk, {"paper.md": "The paper\n"}, online_edit=online)
    key = link["id"]
    page = store.get(key, "paper.md")["page_id"]
    path = disk / "paper.pdf"
    for version in ("The paper", "Rebuilt paper"):
        if path.exists():
            path.unlink()
            _sync(owner, key)
            _sync(owner, key)
            assert not store.get(key, path.name)
        pdf = _pdf(version)
        _put(path, pdf)
        _sync(owner, key)
        row = store.get(key, path.name)
        assert row["page_id"] == page
        assert row["hash"] == _props(far, page)["doc"]["hash"] == content_digest(pdf)
        assert _sync(owner, key)["counts"]["sent"] == 0


@pytest.mark.parametrize("changed", [False, True])
def test_refused_pdf_pairing_waits_for_new_bytes_or_sync_now(owner, disk, faulty, far, changed):
    server, rules, log = faulty
    key = _saved(owner, server, "", disk, {"paper.md": "The paper\n"})["id"]
    path = _put(disk / "paper.pdf", _pdf("The paper"))
    rules.append(lambda m, p, b: (413, b'{"detail":"too large"}') if p.endswith("/attachment") else None)
    for _ in range(3):
        folder_links.run_link(key)
    row = store.get(key, path.name)
    assert sum(p.endswith("/attachment") for m, p in log) == 1
    assert not row["pending"] and "too large" in row["problem"]
    rules.clear()
    if changed:
        _put(path, _pdf("Smaller"), age=5)
        folder_links.run_link(key)
    else:
        _sync(owner, key)
    row = store.get(key, path.name)
    assert row["page_id"] == store.get(key, "paper.md")["page_id"] and not row["problem"]
    assert sum(p.endswith("/attachment") for m, p in log) == 2


@pytest.mark.parametrize("refusal", ["mark", "put"])
def test_keeper_changed_stops_the_link(owner, project, far, monkeypatch, refusal):
    key, page, path = project
    _put(path, LOCAL)
    if refusal == "mark":
        with connect_pages_db(far) as conn:
            conn.execute("UPDATE unified_blocks SET properties = json_set(properties, '$.vault.keeper', ?) "
                         "WHERE id = ?", ("different", folder_links.get_link(key)["folder_id"]))
    else:
        send = gamma_sync.default_open

        def refuse(method, url, headers, body=None):
            if method == "PUT" and url.endswith("/text"):
                return 409, {"Content-Type": "application/json"}, io.BytesIO(b'{"error":"not_keeper"}')
            return send(method, url, headers, body)

        monkeypatch.setattr(gamma_sync, "default_open", refuse)
    assert _sync(owner, key)["stopped"] == folder_links.NOT_KEEPER
    assert _read(owner, page)["hash"] == content_digest(BASE) and path.read_bytes() == LOCAL


@pytest.mark.parametrize("failure", ["locked", "corrupt", "saved"])
@pytest.mark.parametrize("wake", [False, True])
def test_failed_install_retries_past_the_cursor(owner, project, monkeypatch, failure, wake):
    key, page, path = project
    _write(owner, page, ONLINE.decode())
    replace = vault_disk.replace_note

    def busy(*args, **kw):
        if failure == "locked":
            raise PermissionError("held open")
        _put(path, LOCAL)
        return replace(*args, **kw)

    with monkeypatch.context() as patch:
        if failure == "corrupt":
            patch.setattr(HttpRemote, "read_upload", lambda *args, **kw: b"corrupt")
        else:
            patch.setattr(vault_disk, "replace_note", busy)
        if wake:
            before = folder_links.get_link(key)["cursor"]
            assert _wake(key)["cursor"] == before
        else:
            assert not _sync(owner, key)["last_error"]
    assert path.read_bytes() == (LOCAL if failure == "saved" else BASE)
    link = folder_links.get_link(key)
    assert link["state"]["retry"] == [page] and folder_links.due(link) == "both"
    assert store.source_base(store.get(key, NAME)) == BASE
    assert not _sync(owner, key)["last_error"]
    _agreed(owner, *project, BOTH if failure == "saved" else ONLINE)


@pytest.mark.parametrize("blocked", ["placeholder", "case"])
@pytest.mark.parametrize("wake", [False, True])
def test_unreadable_name_or_cloud_file_waits_for_the_next_whole_round(owner, project, monkeypatch, blocked, wake):
    key, page, path = project
    _write(owner, page, ONLINE.decode())
    before = store.get(key, NAME)["seq"]
    with monkeypatch.context() as patch:
        if blocked == "case":
            other = path.with_name("Main.tex")
            if other.exists():
                pytest.skip("needs a case-sensitive directory")
            _put(other, b"other\n")
        else:
            inode = path.stat().st_ino
            patch.setattr(vault_disk, "_placeholder", lambda st: st.st_ino == inode)
        status = _wake(key)["status"] if wake else folder_links.run_link(key)
        assert status["counts"]["waiting"] == 1 and path.read_bytes() == BASE
        link = folder_links.get_link(key)
        assert not link["state"].get("retry") and folder_links.due(link) == "push"
        assert store.get(key, NAME)["seq"] == before
        if blocked == "case":
            assert {f["path"] for f in status["refused"]} == {NAME, other.name}
            other.unlink()
    folder_links.run_link(key)
    _agreed(owner, *project, ONLINE)


def _refused_once(key, reason, *, name=NAME, base=BASE):
    for params in ({}, {"direction": "push"}, {"confirm": True}):
        assert not folder_links.run_link(key, **params)["last_error"]
        link = folder_links.get_link(key)
        assert not link["state"].get("retry") and folder_links.due(link) == "push"
        row = store.get(key, name)
        assert reason in row["problem"] and store.source_base(row) == base
        assert not row["pending"]


@pytest.mark.parametrize("online", [False, True])
def test_reading_does_not_block_the_keepers_disk_edit_or_merge(owner, project, faulty, online):
    key, page, path = project
    if online:
        _write(owner, page, ONLINE.decode())
    url = f"/api/pages/{page}/reading"
    owner.put(url, json={"on": True, "surface": "file"}).raise_for_status()
    _put(path, LOCAL)
    assert not _sync(owner, key)["last_error"]
    assert faulty[2].count(("PUT", f"/api/pages/{page}/text")) == 1
    _agreed(owner, *project, BOTH if online else LOCAL)
    assert not store.get(key, NAME)["problem"]


@pytest.mark.parametrize("online", ["none", "before", "after"])
def test_refused_save_waits_for_a_disk_or_server_change(owner, project, faulty, online):
    key, page, path = project
    if online == "before":
        _write(owner, page, ONLINE.decode())
    _put(path, LOCAL)
    _, rules, log = faulty
    save = ("PUT", f"/api/pages/{page}/text")
    rules.append(lambda m, p, b: (413, b'{"detail":"too large"}') if (m, p) == save else None)
    _refused_once(key, "too large")
    assert log.count(save) == 1
    rules.clear()
    if online == "after":
        _write(owner, page, ONLINE.decode())
        expected = BOTH
    else:
        _put(path, LOCAL + b"more\n")
        expected = (BOTH if online == "before" else LOCAL) + b"more\n"
    folder_links.run_link(key)
    _agreed(owner, *project, expected)
    assert log.count(save) == 2 and not store.get(key, NAME)["problem"]


@pytest.mark.parametrize("target", ["file", "merge", pytest.param(
    "directory", marks=pytest.mark.skipif(os.name != "posix", reason="POSIX directory permissions"))])
def test_read_only_target_waits_for_a_disk_change_or_sync_now(owner, project, monkeypatch, target):
    key, page, path = project
    if target == "merge":
        _put(path, LOCAL)
    base = path.read_bytes()
    blocked = path.parent if target == "directory" else path
    mode = stat.S_IMODE(blocked.stat().st_mode)
    _write(owner, page, ONLINE.decode())
    download, calls = HttpRemote.read_upload, []

    def count(self, name, **kw):
        calls.append(name)
        return download(self, name, **kw)

    monkeypatch.setattr(HttpRemote, "read_upload", count)
    blocked.chmod(0o555 if target == "directory" else 0o444)
    try:
        _refused_once(key, "read-only", base=base)
        assert len(calls) == 1 and path.read_bytes() == base
    finally:
        blocked.chmod(mode)
    if target == "directory":
        _sync(owner, key)
    else:
        _put(path, base, age=5)
        folder_links.run_link(key)
    _agreed(owner, *project, BOTH if target == "merge" else ONLINE)
    assert len(calls) == 2 and not store.get(key, NAME)["problem"]


def test_refused_conflict_save_does_not_retry_on_its_own_first_put(owner, project, faulty):
    key, page, path = project
    _write(owner, page, ONLINE.replace(b"middle", b"theirs").decode())
    _put(path, LOCAL.replace(b"middle", b"ours"))
    _, rules, log = faulty
    url = f"/api/pages/{page}/text"
    rules.append(lambda m, p, b: (507, b'{"detail":"full quota"}')
                 if p == url and m == "PUT" and json.loads(b)["conflict"] else None)
    _refused_once(key, "full quota", base=LOCAL)
    assert log.count(("PUT", url)) == 2
    assert _read(owner, page)["text"] == BOTH.replace(b"middle", b"theirs").decode()
    rules.clear()
    _put(path, path.read_bytes(), age=5)
    folder_links.run_link(key)
    _agreed(owner, *project, BOTH.replace(b"middle", b"ours"))
    assert log.count(("PUT", url)) == 3 and not store.get(key, NAME)["problem"]


@pytest.mark.parametrize("status", [413, 507])  # a refusal (400, 404 alike) and a full quota, never temporary
def test_a_refused_upload_waits_for_new_bytes(owner, binary, faulty, far, status):
    key, page, path = binary
    _, rules, log = faulty
    log.clear()
    upload = ("POST", "/api/upload-file")
    rules.append(lambda m, p, b: (status, b'{"detail":"refused upload"}') if (m, p) == upload else None)
    _put(path, b"\0changed")
    _refused_once(key, "refused upload", name=path.name, base=None)
    assert log.count(upload) == 1
    rules.clear()
    _put(path, b"\0changed again")
    folder_links.run_link(key)
    assert log.count(upload) == 2 and not store.get(key, path.name)["problem"]
    assert _props(far, page)["doc"]["hash"] == content_digest(path.read_bytes())


def test_sync_now_retries_a_full_quota_once_but_ticks_and_wakes_do_not(owner, project, faulty, monkeypatch):
    key, page, path = project
    _, rules, log = faulty
    save = ("PUT", f"/api/pages/{page}/text")
    rules.append(lambda m, p, b: (507, b'{"detail":"full quota"}') if (m, p) == save else None)
    _put(path, LOCAL)
    _refused_once(key, "full quota")
    assert log.count(save) == 1
    # A repeated refusal is still quiet after the manual round.
    _sync(owner, key)
    assert log.count(save) == 2 and not folder_links.get_link(key)["state"].get("retry")
    rules.clear()
    log.clear()
    monkeypatch.setattr(folder_links, "run_in_background", REAL_BACKGROUND)
    folder_links.tick()
    with folder_links._holding(key):
        assert log and save not in log
    folder_links.run_in_background(key, wake="sync")
    with folder_links._holding(key):
        assert save not in log and _read(owner, page)["text"] == BASE.decode()
        # Queue the desktop's request behind another round and a wake.
        owner.post(f"/api/folder-links/{key}/sync?direction=both").raise_for_status()
        folder_links.run_in_background(key, wake="sync")
    with folder_links._holding(key):
        assert log.count(save) == 1 and not store.get(key, NAME)["problem"]
        _agreed(owner, *project, LOCAL)


@pytest.mark.parametrize("failure", ["busy", "expired", "timeout", "server"])
def test_temporary_upload_failure_retries_without_another_edit(owner, binary, faulty, far, monkeypatch, failure):
    key, page, path = binary
    _, rules, _ = faulty
    _put(path, b"\0new version" * 20)
    if failure in ("busy", "expired"):
        monkeypatch.setattr(upload_parts, "PART_BYTES", 100)
    with monkeypatch.context() as patch:
        if failure == "busy":
            patch.setattr(upload_parts, "MAX_PER_WS", 0)
        elif failure == "expired":
            finish = upload_parts.finish

            def expire(session):
                upload_parts.discard(session)
                return finish(session)

            patch.setattr(upload_parts, "finish", expire)
        else:
            status = 408 if failure == "timeout" else 500
            rules.append(lambda m, p, b: (status, b'{"detail":"try later"}') if p == "/api/upload-file" else None)
        first = _sync(owner, key)
    assert not first["last_error"]
    if failure == "expired":
        assert first["counts"]["waiting"] == 1 and not store.get(key, path.name)["problem"]
    link = folder_links.get_link(key)
    assert link["state"]["retry"] == [page] and folder_links.due(link) == "both"
    assert _props(far, page)["doc"]["hash"] == content_digest(b"\0original")
    rules.clear()
    _sync(owner, key)
    assert _props(far, page)["doc"]["hash"] == content_digest(path.read_bytes())
    assert not folder_links.get_link(key)["state"].get("retry") and not store.get(key, path.name)["problem"]


def _guard_project(owner, server, disk, total=12):
    files = {NAME: BASE}
    files.update({f"part{i}.tex": BASE + str(i).encode() for i in range(1, total)})
    key = _saved(owner, server, "", disk, files, changes=[{"path": name, "on": True} for name in files])["id"]
    return key, list(files)


def _missing(key, disk, names):
    removed = {name: store.get(key, name)["page_id"] for name in names}
    for name in removed:
        (disk / name).unlink()
    status = folder_links.run_link(key, direction="push")  # first missing scan
    assert not status.get("held") and not status["last_error"]
    return removed


@pytest.mark.parametrize("count, response", [
    (4, (503, b'{"detail":"busy"}')),
    (4, (502, b"<html>bad gateway</html>")),
    (7, (502, b"<html>bad gateway</html>")),
])
def test_the_guard_counts_the_plan_even_if_the_first_delete_aborts_the_round(owner, disk, faulty, far, count, response):
    server, rules, log = faulty
    key, files = _guard_project(owner, server, disk)
    removed = _missing(key, disk, files[:count])
    confirm = count == 7
    if confirm:
        assert folder_links.run_link(key)["held"] == {"removals": 7, "total": 12}
    rules.append(lambda m, p, b: response if m == "DELETE" else None)
    log.clear()
    status = folder_links.run_link(key, confirm=confirm)
    aborted = response[0] == 502
    assert bool(status["last_error"]) == aborted
    assert sum(m == "DELETE" for m, _ in log) == (1 if aborted else count)
    assert folder_links.get_link(key)["state"]["removed"] == (0 if confirm else count)
    rules.clear()
    status = folder_links.run_link(key)
    assert not status.get("held") and status["counts"]["removed"] == count
    assert all(_props(far, page)["parent"] == "trash" for page in removed.values())
    assert folder_links.get_link(key)["state"]["removed"] == 0


def test_the_guard_allows_a_whole_round_to_restore_deletions_that_waited_for_pull(owner, disk, faulty, far):
    key, files = _guard_project(owner, faulty[0], disk)
    removed = _missing(key, disk, files[:4])
    for name, page in removed.items():
        _write(owner, page, ONLINE.decode() + name)
    assert folder_links.run_link(key, direction="push")["counts"]["waiting"] == 4
    link = folder_links.get_link(key)
    assert link["state"]["removed"] == 4 and folder_links.due(link) == "both"
    assert not folder_links.run_link(key).get("held")
    for name, page in removed.items():
        _agreed(owner, key, page, disk / name, ONLINE + name.encode())


def test_a_read_only_deselection_neither_recounts_nor_schedules_another_download(owner, disk, faulty, far):
    server, _, log = faulty
    key, _ = _guard_project(owner, server, disk)
    path = disk / NAME
    _write(owner, store.get(key, NAME)["page_id"], ONLINE.decode())
    _select(owner, key, on=False)
    mode = stat.S_IMODE(path.stat().st_mode)
    path.chmod(0o444)
    try:
        assert not folder_links.run_link(key).get("held")
        assert "read-only" in store.get(key, NAME)["problem"]
        assert folder_links.get_link(key)["state"]["removed"] == 1
        log.clear()
        for _ in range(8):
            link = folder_links.get_link(key)
            direction = folder_links.due(link)
            assert direction == "push" and not link["state"].get("retry")
            status = folder_links.run_link(key, direction=direction)
            assert not status.get("held") and not status["last_error"]
            assert folder_links.get_link(key)["state"]["removed"] == 0
        assert not any(m == "DELETE" or url.startswith("/api/uploads/") for m, url in log)
    finally:
        path.chmod(mode)
    assert _sync(owner, key)["counts"]["removed"] == 1 and path.read_bytes() == ONLINE


@pytest.mark.parametrize("failure", ["locked", "503"])
def test_the_guard_excludes_pending_deletions_from_the_quiet_total(owner, disk, faulty, far, failure):
    server, rules, _ = faulty
    key, files = _guard_project(owner, server, disk, total=24)
    _missing(key, disk, files[:12])
    if failure == "locked":
        rules.append(_refuse_delete)
    else:
        rules.append(lambda m, p, b: (503, b'{"detail":"busy"}') if m == "DELETE" else None)
    first = folder_links.run_link(key)
    assert not first.get("held") and first["counts"]["removed"] == 0
    rules.clear()
    quiet = folder_links.run_link(key)
    assert not quiet.get("held") and quiet["counts"]["removed"] == (0 if failure == "locked" else 12)
    state = folder_links.get_link(key)["state"]
    assert (state["removed"], state["total"]) == (0, 12)

    rest = _missing(key, disk, files[12:])
    assert folder_links.run_link(key)["held"] == {"removals": 12, "total": 12}
    assert all(_props(far, page)["parent"] != "trash" for page in rest.values())


def test_a_lingering_refusal_does_not_join_deletions_across_quiet_rounds(owner, disk, faulty, far):
    server, rules, _ = faulty
    key, files = _guard_project(owner, server, disk, total=20)
    _missing(key, disk, [NAME])
    rules.append(_refuse_delete)
    assert folder_links.run_link(key)["counts"]["removed"] == 0
    assert "locked" in store.get(key, NAME)["problem"]
    rules.clear()
    for i, name in enumerate(files[1:12], 1):
        _missing(key, disk, [name])
        status = folder_links.run_link(key)
        assert not status.get("held") and status["counts"]["removed"] == 1
        assert not folder_links.run_link(key).get("held")
        state = folder_links.get_link(key)["state"]
        assert (state["removed"], state["total"]) == (0, 19 - i)
    assert "locked" in store.get(key, NAME)["problem"]


def test_the_guard_counts_a_refused_removal_once_across_sync_now_and_ticks(owner, disk, faulty, far, monkeypatch):
    server, rules, log = faulty
    key, files = _guard_project(owner, server, disk)
    removed = _missing(key, disk, files[:4])
    rules.append(_refuse_delete)
    for count in (4, 0, 0):  # first refusal, then two manual retries of those same four files
        log.clear()
        status = _sync(owner, key)
        assert not status.get("held") and not status["last_error"]
        assert sum(method == "DELETE" for method, _ in log) == 4
        assert folder_links.get_link(key)["state"]["removed"] == count

    rules.clear()
    for name, page in removed.items():
        _write(owner, page, ONLINE.decode() + name)
    monkeypatch.setattr(folder_links, "run_in_background", REAL_BACKGROUND)
    for tick in range(2):
        folder_links.tick()
        with folder_links._holding(key):
            link = folder_links.get_link(key)
            assert not link["status"].get("held") and not link["status"]["last_error"]
            if tick == 0:
                assert link["state"]["retry"] == sorted(removed.values())
    for name, page in removed.items():
        _agreed(owner, key, page, disk / name, ONLINE + name.encode())
    assert not _sync(owner, key).get("held")
    assert folder_links.get_link(key)["state"]["removed"] == 0


@pytest.mark.parametrize("refusal", ["delete", "restore"])
@pytest.mark.parametrize("manual", [False, True])
def test_refused_removal_waits_for_a_page_change_or_sync_now(owner, project, faulty, monkeypatch, refusal, manual):
    key, page, path = project
    _, rules, log = faulty
    path.unlink()
    _sync(owner, key)
    block = f"/api/blocks/{page}"
    with monkeypatch.context() as patch:
        if refusal == "delete":
            rules.append(_refuse_delete)
        else:
            _write(owner, page, ONLINE.decode())
            patch.setattr(file_changes, "FILE_MAX", len(ONLINE) - 1)
        _sync(owner, key)
    assert store.get(key, NAME)["problem"] and not folder_links.get_link(key)["state"].get("retry")
    assert not path.exists()
    rules.clear()
    log.clear()
    for _ in range(2):
        assert not _sync(owner, key, direction="push")["last_error"]
    assert not any(url.startswith(("/api/sync/changes?since=", "/api/blocks/root/children", block)) for _, url in log)
    if manual:
        _sync(owner, key)
        assert log.count(("DELETE", f"{block}?base={content_digest(BASE)}")) == 1
        if refusal == "delete":
            assert store.get(key, NAME) is None and not path.exists()
        else:
            _agreed(owner, *project, ONLINE)
        return
    _write(owner, page, BOTH.decode())
    folder_links.run_link(key)
    assert folder_links.get_link(key)["state"]["retry"] == [page]
    folder_links.run_link(key)
    _agreed(owner, *project, BOTH)
    assert not store.get(key, NAME)["problem"]


@pytest.mark.parametrize("blocked", ["pull", "settling", "agent"])
def test_no_pull_over_a_local_edit(owner, project, monkeypatch, blocked):
    key, page, path = project
    _write(owner, page, ONLINE.decode())
    with monkeypatch.context() as patch:
        if blocked == "settling":
            patch.setattr(gamma_sync, "SETTLE_S", 120)
        if blocked == "agent":
            patch.setattr(runner, "at_work", lambda links: True)
        else:
            _put(path, LOCAL)
        _sync(owner, key, direction="pull" if blocked == "pull" else "both")
        assert path.read_bytes() == (BASE if blocked == "agent" else LOCAL)
        assert _read(owner, page)["hash"] == content_digest(ONLINE)
    assert not _sync(owner, key)["last_error"]
    _agreed(owner, *project, ONLINE if blocked == "agent" else BOTH)


@pytest.mark.parametrize("races", [1, 2])
def test_compare_and_swap_rereads_once(owner, project, monkeypatch, races):
    key, page, path = project
    _put(path, LOCAL)
    send = gamma_sync.default_open
    calls = []

    def race(method, url, headers, body=None):
        if method == "PUT" and url.endswith("/text"):
            calls.append(json.loads(body)["hash"])
            if len(calls) <= races:
                _write(owner, page, str(len(calls)) + ONLINE.decode())
        return send(method, url, headers, body)

    monkeypatch.setattr(gamma_sync, "default_open", race)
    _sync(owner, key)
    assert calls == [content_digest(BASE), content_digest(b"1" + ONLINE)]
    if races == 2:
        assert path.read_bytes() == LOCAL
        assert not _sync(owner, key)["last_error"]
    _agreed(owner, *project, str(races).encode() + BOTH)


@pytest.mark.parametrize("lookup", ["log", "document"])
def test_failed_confirmation_preserves_the_conflict_token_after_reject(owner, project, faulty, monkeypatch, lookup):
    key, page, path = project
    _, rules, log = faulty
    save = ("PUT", f"/api/pages/{page}/text")
    _write(owner, page, ONLINE.replace(b"middle", b"theirs").decode())
    _put(path, LOCAL.replace(b"middle", b"ours"))
    send = gamma_sync.default_open

    def lose(method, url, headers, body=None):
        answer = send(method, url, headers, body)
        if (method, url) == save and json.loads(body)["conflict"]:
            raise gamma_sync.Unreachable("lost reply")
        return answer

    with monkeypatch.context() as patch:
        patch.setattr(gamma_sync, "default_open", lose)
        assert "lost reply" in _sync(owner, key)["last_error"]
    pending = store.get(key, NAME)["pending"]
    assert pending["token"]
    change, = _open(owner, page)
    _decide(owner, change["id"], "undo")

    def busy(method, url, body):
        if url.startswith(f"/api/pages/{page}/ops?"):
            return (429, b'{"detail":"busy"}') if lookup == "log" else (410, b'{}')
        if lookup == "document" and url == f"/api/blocks/{page}":
            return 429, b'{"detail":"busy"}'

    rules.append(busy)
    assert "busy" in _sync(owner, key)["last_error"]
    assert store.get(key, NAME)["pending"] == pending
    rules.clear()
    assert not _sync(owner, key)["last_error"]
    _agreed(owner, *project, BOTH.replace(b"middle", b"theirs"))
    assert log.count(save) == 2 and not _open(owner, page)
