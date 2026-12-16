"""The decisions on an agent's changes to a text file of a work folder of
this computer (gamma/file_decisions.py; docs/dev/ai.md "Reviewing
changes"), through the API: Reject all and Undo and Redo, Accept and
Reject reopened by their stamps, the refusals (an agent at work, a paused
vault, a maker who cannot write, a token, a page set to Reading, the lines
changed since) and each change's kind on one page decided under its own
Reading, a save met between the read and the write kept, a byte-order
mark and CRLF kept, two Rejects at once one write, an executable kept
executable, line ends an editor rewrote, and the round taking a Reject's
bytes at once. The rows are journaled as test_file_changes_disk.py's; the
decisions on a stored file are test_page_text.py's."""

import os
import stat
import sys
from concurrent.futures import ThreadPoolExecutor

import pytest

from conftest import fresh_client, token_for
from gamma import agent_changes, file_decisions, file_hunks, folder_links, gamma_sync, page_reading
from gamma.local_agents import runner
from gamma.storage import content_digest
from gamma.vault import disk as vault_disk, store as vault_store
from test_file_changes_disk import MAIN, _agent, _decide, _doc_hash, _open, _text, _work, lab  # noqa: F401
from test_local_agents_runner import disk  # noqa: F401: the disk fixture
from test_vault_routes import _page_of, _put, _sync


def test_reject_puts_the_lines_back_and_reject_all_works_up_the_file(lab, disk):
    w = _work(lab, disk)
    edited = MAIN.replace("part 1.", "part one.").replace("part 2.", "part two.").replace("part 3.", "part three.")
    _agent(lab, w, edited)
    _sync(lab.owner, w.id)
    rows = sorted(_open(lab.owner, w.page), key=lambda r: r["at"], reverse=True)
    assert len(rows) == 3, "a line between each"
    for row in rows:  # newest first, as the page header's Reject all
        assert _decide(lab.editor, row["id"], "undo") == {"page_id": w.page, "noop": False, "state": "undone"}
    assert _text(w) == MAIN
    assert _open(lab.owner, w.page) == []
    kept = vault_store.history(w.id, "main.tex")
    assert [entry["data"].decode() for entry in kept][-1] == edited, "the version before the burst of Rejects"
    assert _decide(lab.owner, rows[0]["id"], "undo")["noop"] is True, "undone already"


def test_editing_keeps_a_turns_hunks_and_undo_and_redo_write_the_file(lab, disk):
    w = _work(lab, disk)
    edited = MAIN.replace("Text of part 4.", "Text of part four.")
    (card,) = _agent(lab, w, edited, reviewing=False)
    assert _open(lab.owner, w.page) == []
    (row_id,) = card["ids"]
    assert agent_changes.states(lab.ws, [row_id]) == {row_id: "kept"}
    undo = _decide(lab.owner, row_id, "undo")
    assert undo["state"] == "undone" and "stamp" not in undo and _text(w) == MAIN
    redo = _decide(lab.owner, row_id, "redo")
    assert redo["state"] == "kept" and "stamp" not in redo and _text(w) == edited


def test_reopening_an_accept_needs_one_place_with_both_sides_of_the_context(lab, disk):
    w = _work(lab, disk)
    edited = MAIN.replace("Text of part 3.", "Three.")
    _agent(lab, w, edited)
    (row,) = _open(lab.owner, w.page)
    stamp = _decide(lab.owner, row["id"], "keep")["stamp"]
    assert _decide(lab.owner, row["id"], "reopen", stamp="another") == {
        "state": "kept", "page_id": w.page, "noop": True}
    for saved in (edited.replace("Three.", "Mine."), edited.replace("Part 3", "Third"), edited * 2):
        _put(w.root / "main.tex", saved)
        refused = _decide(lab.owner, row["id"], "reopen", stamp=stamp, status=409)
        assert refused["conflict"] == "file_changed" and _text(w) == saved
    moved = "Preface.\n" + edited
    _put(w.root / "main.tex", moved)
    assert _decide(lab.owner, row["id"], "reopen", stamp=stamp) == {"state": "open", "page_id": w.page}
    (back,) = _open(lab.owner, w.page)
    assert back["id"] == row["id"] and _text(w) == moved
    assert back["revert"]["hash"] == content_digest(moved.encode())
    assert back["revert"]["line"] == row["revert"]["line"] + 1


def test_reopening_an_accepted_deletion_refuses_lines_put_back_by_hand(lab, disk):
    w = _work(lab, disk, main="A\nX\n")
    _agent(lab, w, "A\n")
    (row,) = _open(lab.owner, w.page)
    stamp = _decide(lab.owner, row["id"], "keep")["stamp"]
    _put(w.root / "main.tex", "A\nX\n")  # the seam after A still matches all the context
    assert _decide(lab.owner, row["id"], "reopen", stamp=stamp, status=409)["conflict"] == "file_changed"
    assert _open(lab.owner, w.page) == []


def test_an_accept_cannot_reopen_after_an_undo_or_redo(lab, disk):
    w = _work(lab, disk)
    edited = MAIN.replace("Text of part 2.", "Two.")
    _agent(lab, w, edited)
    (row,) = _open(lab.owner, w.page)
    stamp = _decide(lab.owner, row["id"], "keep")["stamp"]
    for decision, state, text in (("undo", "undone", MAIN), ("redo", "kept", edited)):
        _decide(lab.editor, row["id"], decision)
        assert _decide(lab.owner, row["id"], "reopen", stamp=stamp) == {
            "page_id": w.page, "state": state, "noop": True}
        assert _text(w) == text


@pytest.mark.parametrize("main, saved, edited", [
    ("A\nX\nB\n", "A\nY\nB\n", "A\nNew.\nB\n"),  # the same lines
    ("A\nX\nB\n", "A\nY\nB\n", "A\nB\n"),       # the same deletion seam
    ("A\nB\n", "A\nX\nY\nB\n", "A\nX\nB\n"),    # removing X would reach the seam where Y went
])
def test_reopening_an_accept_refuses_a_place_another_suggestion_holds(lab, disk, main, saved, edited):
    w = _work(lab, disk, main=main)
    _agent(lab, w, edited)
    (first,) = _open(lab.owner, w.page)
    stamp = _decide(lab.owner, first["id"], "keep")["stamp"]
    _put(w.root / "main.tex", saved)
    _agent(lab, w, edited, turn="t2")
    (second,) = _open(lab.owner, w.page)
    assert _decide(lab.owner, first["id"], "reopen", stamp=stamp, status=409)["conflict"] == "file_changed"
    assert _open(lab.owner, w.page) == [second] and _text(w) == edited


def test_reopening_a_reject_puts_back_the_exact_bytes_and_forgets_the_splice(lab, disk):
    main = "\ufeffTitle\r\nOld.\r\nLast"
    w = _work(lab, disk, main=main)
    edited = "\ufeffTitle\r\nOne.\r\nTwo.\r\nEnd"
    _agent(lab, w, edited)
    (row,) = _open(lab.owner, w.page)
    saved = edited.replace("Two.\r\n", "Two.\n")  # the bytes taken differ from the turn's
    path = _put(w.root / "main.tex", saved)
    rejected = _decide(lab.owner, row["id"], "undo", open_only=True)
    assert rejected["state"] == "undone" and not rejected["noop"] and path.read_bytes() == main.encode()
    assert "rejected" in agent_changes.find(lab.ws, row["id"])["revert"]
    shown = lab.owner.get(f"/api/ai/changes/{row['id']}").json()["change"]
    assert "rejected" not in shown["revert"]
    assert _decide(lab.owner, row["id"], "undo", open_only=True) == {
        "state": "undone", "page_id": w.page, "noop": True}
    assert _decide(lab.owner, row["id"], "reopen", stamp=rejected["stamp"]) == {
        "state": "open", "page_id": w.page}
    assert path.read_bytes() == saved.encode()
    (back,) = _open(lab.owner, w.page)
    assert back["id"] == row["id"] and back["revert"]["hash"] == content_digest(saved.encode())
    assert "rejected" not in agent_changes.find(lab.ws, row["id"])["revert"]


def test_reopening_a_rejected_insertion_with_no_context_uses_its_exact_place(lab, disk):
    long = "x" * (file_hunks.LINE_MAX + 1) + "\n"
    w = _work(lab, disk, main=long)
    edited = long + "An addition.\r\n"
    _agent(lab, w, edited)
    (row,) = _open(lab.owner, w.page)
    rec = row["revert"]
    assert rec["above"] == rec["below"] == rec["before"] == ""
    stamp = _decide(lab.owner, row["id"], "undo", open_only=True)["stamp"]
    assert _text(w) == long
    assert _decide(lab.owner, row["id"], "reopen", stamp=stamp)["state"] == "open"
    assert _text(w) == edited and _open(lab.owner, w.page) == [row]


def test_reopening_a_reject_that_joined_two_line_ends(lab, disk):
    w = _work(lab, disk, main="A\r\n\nB")
    _agent(lab, w, "A\rX\n\nB")
    (row,) = _open(lab.owner, w.page)
    stamp = _decide(lab.owner, row["id"], "undo", open_only=True)["stamp"]
    assert _text(w) == "A\r\nB"
    assert _decide(lab.owner, row["id"], "reopen", stamp=stamp)["state"] == "open"
    assert _text(w) == "A\rX\n\nB" and _open(lab.owner, w.page) == [row]


def test_reopening_a_reject_after_a_save_elsewhere_places_and_measures_the_lines_again(lab, disk):
    w = _work(lab, disk)
    edited = MAIN.replace("Text of part 3.", "Three.")
    _agent(lab, w, edited)
    (row,) = _open(lab.owner, w.page)
    stamp = _decide(lab.owner, row["id"], "undo", open_only=True)["stamp"]
    saved = "Preface.\r\n" + MAIN.replace("\n", "\r\n")
    _put(w.root / "main.tex", saved)
    assert _decide(lab.owner, row["id"], "reopen", stamp=stamp)["state"] == "open"
    written = saved.replace("Text of part 3.", "Three.")
    assert _text(w) == written
    (back,) = _open(lab.owner, w.page)
    rec = back["revert"]
    assert back["id"] == row["id"] and rec["hash"] == content_digest(written.encode())
    assert rec["line"] == row["revert"]["line"] + 1 and rec["after"] == "Three.\r\n"
    assert "rejected" not in agent_changes.find(lab.ws, row["id"])["revert"]


def test_a_decision_is_refused_while_it_cannot_write(lab, disk, monkeypatch):
    w = _work(lab, disk)
    edited = MAIN.replace("Text of part 1.", "Text of part one.").replace("Text of part 6.", "Text of part six.")
    _agent(lab, w, edited)
    _sync(lab.owner, w.id)
    one, six = _open(lab.owner, w.page)

    def refused(change_id, conflict, status=409):
        assert _decide(lab.owner, change_id, "undo", status=status).get("conflict") == conflict
        assert _text(w) == edited

    with monkeypatch.context() as m:
        m.setattr(runner, "at_work", lambda link_ids: {w.id: {}})
        refused(one["id"], "agent_working")
        kept = _decide(lab.owner, six["id"], "keep")
        assert kept["state"] == "kept", "Accept writes no file"
        assert _decide(lab.owner, six["id"], "reopen", stamp=kept["stamp"], status=409)["conflict"] == "agent_working"
    with monkeypatch.context() as m:
        m.setattr(folder_links, "may_edit", lambda ws, user: False)
        refused(one["id"], "vault_refused")
    folder_links.set_paused(w.id, True)
    refused(one["id"], "vault_paused")
    assert _decide(lab.owner, six["id"], "reopen", stamp=kept["stamp"], status=409)["conflict"] == "vault_paused"
    assert _decide(lab.owner, six["id"], "reopen", stamp="old")["noop"] is True
    folder_links.set_paused(w.id, False)
    script = fresh_client()
    script.headers.update({"Authorization": f"Bearer {token_for(lab.owner, 'write', 'Script')}",
                           "X-Gamma-Workspace": lab.ws})
    assert script.post(f"/api/ai/changes/{one['id']}", json={"decision": "undo"}).status_code == 403
    page_reading.set_reading(lab.ws, lab.user, w.page, True, surface="file")
    assert _decide(lab.owner, one["id"], "undo", status=403)
    assert _decide(lab.owner, six["id"], "reopen", stamp=kept["stamp"], status=403)["error"] == "page_reading"
    page_reading.set_reading(lab.ws, lab.user, w.page, False, surface="file")
    # its lines changed on disk since, the round not come yet: refused, and nothing written
    mine = edited.replace("Text of part one.", "Part one, mine.")
    _put(w.root / "main.tex", mine, age=1)
    assert _decide(lab.owner, one["id"], "undo", status=409)["conflict"] == "file_changed"
    assert _text(w) == mine


@pytest.mark.parametrize("surface, locked, free", [("file", "file", "create"), ("notes", "create", "file")])
def test_decisions_follow_each_changes_kind_on_one_page(lab, disk, surface, locked, free):
    w = _work(lab, disk)
    _agent(lab, w, MAIN.replace("part 1.", "part one."))
    _sync(lab.owner, w.id)
    c = lab.owner
    assert c.put("/api/prefs/ai-review", json={"value": True}).is_success
    try:
        assert c.post("/api/blocks", json={"parent_id": w.page, "content": "an annotation", "properties": {}}).is_success
    finally:
        c.put("/api/prefs/ai-review", json={"value": False})
    ids = {r["kind"]: r["id"] for r in _open(c, w.page)}
    page_reading.set_reading(lab.ws, lab.user, w.page, True, surface=surface)
    for decision in ("keep", "undo"):
        r = c.post(f"/api/ai/changes/{ids[locked]}", json={"decision": decision})
        assert r.status_code == 403 and r.headers[page_reading.HEADER] == w.page
        assert r.headers.get("X-Gamma-Reading-Surface") == ("file" if surface == "file" else None)
    kept = c.post("/api/ai/changes/keep", json={"ids": list(ids.values())})
    assert kept.json()["kept"] == [ids[free]]
    assert _decide(c, ids[free], "undo")["state"] == "undone"
    assert _decide(c, ids[free], "redo")["state"] == "kept"
    assert [r["id"] for r in _open(c, w.page)] == [ids[locked]]
    page_reading.set_reading(lab.ws, lab.user, w.page, False, surface=surface)
    assert _decide(c, ids[locked], "undo")["state"] == "undone"
    page_reading.set_reading(lab.ws, lab.user, w.page, True, surface=surface)
    assert _decide(c, ids[locked], "redo", 403)["error"] == "page_reading"


def test_a_save_met_between_the_read_and_the_write_stands(lab, disk, monkeypatch):
    w = _work(lab, disk)
    edited = MAIN.replace("Text of part 2.", "Text of part two.")
    _agent(lab, w, edited)
    _sync(lab.owner, w.id)
    (row,) = _open(lab.owner, w.page)
    saved = edited.replace("Text of part 6.", "A person's save.")
    read = vault_disk.read

    def stale(root, rel):  # the file as it was read, then a person's save lands before the rename
        data = read(root, rel)
        _put(w.root / "main.tex", saved, age=1)
        return data

    with monkeypatch.context() as m:
        m.setattr(vault_disk, "read", stale)
        assert _decide(lab.owner, row["id"], "undo", status=409)["conflict"] == "file_changed"
    assert _text(w) == saved
    assert any(entry["data"].decode() == saved for entry in vault_store.history(w.id, "main.tex"))


def test_a_reject_keeps_the_files_byte_order_mark_and_line_ends(lab, disk):
    windows = "\ufeff" + MAIN.replace("\n", "\r\n")
    w = _work(lab, disk, main=windows)
    _agent(lab, w, windows.replace("Text of part 2.", "Text of part two."))
    _sync(lab.owner, w.id)
    (row,) = _open(lab.owner, w.page)
    _decide(lab.owner, row["id"], "undo")
    assert (w.root / "main.tex").read_bytes() == windows.encode("utf-8"), "every byte as it was"


def test_two_rejects_of_one_suggestion_at_once_write_once(lab, disk):
    w = _work(lab, disk)
    _agent(lab, w, MAIN.replace("Text of part 2.", "Text of part two."))
    _sync(lab.owner, w.id)
    (row,) = _open(lab.owner, w.page)
    change = agent_changes.find(lab.ws, row["id"])
    with ThreadPoolExecutor(2) as pool:
        got = list(pool.map(lambda _: file_decisions.revert(lab.ws, change), range(2)))
    assert sorted(g["noop"] for g in got) == [False, True], "the second finds it undone"
    assert _text(w) == MAIN


@pytest.mark.skipif(sys.platform == "win32", reason="Windows keeps no executable bit")
def test_a_rejected_script_stays_executable(lab, disk):
    w = _work(lab, disk, **{"build.sh": "#!/bin/sh\nlatexmk -pdf main.tex\n"})
    os.chmod(w.root / "build.sh", 0o755)
    _sync(lab.owner, w.id)
    _agent(lab, w, "#!/bin/sh\nlatexmk -pdf -silent main.tex\n", path="build.sh")
    page = _page_of(folder_links.get_link(w.id), "build.sh")
    (row,) = _open(lab.owner, page)
    _decide(lab.owner, row["id"], "undo")
    assert stat.S_IMODE(os.stat(w.root / "build.sh").st_mode) == 0o755


def test_reject_and_redo_write_the_line_ends_an_editor_gave_the_file_since(lab, disk):
    w = _work(lab, disk)
    edited = MAIN.replace("Text of part 2.", "Text of part two.")
    _agent(lab, w, edited)
    _sync(lab.owner, w.id)
    (row,) = _open(lab.owner, w.page)
    _put(w.root / "main.tex", edited.replace("\n", "\r\n"), age=1)   # an editor saved it with Windows line ends
    _sync(lab.owner, w.id)
    assert [r["id"] for r in _open(lab.owner, w.page)] == [row["id"]], "line ends alone: it stands"
    _decide(lab.owner, row["id"], "undo")
    assert (w.root / "main.tex").read_bytes() == MAIN.replace("\n", "\r\n").encode()
    _decide(lab.owner, row["id"], "redo")
    assert (w.root / "main.tex").read_bytes() == edited.replace("\n", "\r\n").encode()


def test_the_round_takes_a_rejects_bytes_at_once(lab, disk, monkeypatch):
    w = _work(lab, disk)
    _agent(lab, w, MAIN.replace("Text of part 2.", "Text of part two."))
    _sync(lab.owner, w.id)
    (row,) = _open(lab.owner, w.page)
    monkeypatch.setattr(gamma_sync, "SETTLE_S", 60)   # a file written since is still being written, as on a desktop
    _decide(lab.owner, row["id"], "undo")
    _sync(lab.owner, w.id)      # written a moment ago, but by Gamma: no wait for its writer
    assert _doc_hash(lab, w.page) == content_digest(MAIN.encode())
    _put(w.root / "main.tex", MAIN.replace("Text of part 3.", "Saved by another program."), age=0)
    _sync(lab.owner, w.id)
    assert _doc_hash(lab, w.page) == content_digest(MAIN.encode()), "another program's save waits"
