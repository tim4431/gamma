"""Gamma's text editor on a work folder's text file (gamma/text_editor.py
``read_text``, ``write_text``; ``GET``/``PUT
/api/pages/{id}/text``; docs/dev/work_folders.md "Editing a
text file"): the snapshot a save names, and saves as the person's own. In
Reviewing each is the person's suggestion, folded into one per region,
a changed one under a new id, typed back gone; in Editing nothing is
journaled, the rows it changed closed. Typing over an agent's suggestion
keeps it and makes the person's own on top; typing its lines back closes
it undone. The refusals: the file changed since, an agent at work, a file
set to Reading, a text a file cannot be, a suggestion too large to keep
(before anything is written); a token's and a viewer's are
test_page_text.py's. The file's byte-order
mark and line ends kept, no echo after the round, and an external save
not synced yet keeping its own credit."""

import os
import threading
from concurrent.futures import ThreadPoolExecutor

import pytest

from conftest import doc_props, make_page
from gamma import agent_changes, file_changes, file_hunks, folder_links
from gamma.local_agents import runner
from gamma.storage import content_digest
from gamma.vault import disk as vault_disk, store as vault_store
from test_external_edits import _folder
from test_file_changes_disk import MAIN, OWNER, _agent, _decide, _doc_hash, _open, _text, lab  # noqa: F401
from test_local_agents_runner import disk  # noqa: F401
from test_page_text import _read, _write, reviewing  # noqa: F401
from test_vault_routes import _page_of, _put, _sync


def test_the_snapshot_names_the_bytes_it_read_and_the_page_says_it_is_editable(lab, disk):
    w = _folder(lab, disk, mode="off")
    found = _read(lab.owner, w.page)
    assert found == {"text": MAIN, "hash": content_digest(MAIN.encode()), "editable": True}


def test_hot_round_after_repeated_saves_reads_only_the_edited_files_rows(lab, disk, monkeypatch):
    w = _folder(lab, disk, mode="off", **{"notes.md": "notes\n", "gone.tex": "old\n"})
    vault_store.bury_in_place(w.id, "gone.tex")
    first = _write(lab.owner, w.page, "one\n")
    last = _write(lab.owner, w.page, "two\n", base=first["hash"])
    seen = set()
    decode = vault_store._row

    def record(values):
        row = decode(values)
        if row["link_id"] == w.id:
            seen.add(row["path"])
        return row

    monkeypatch.setattr(vault_store, "_row", record)
    folder_links.hot_tick()
    assert _doc_hash(lab, w.page) == last["hash"]
    assert seen == {"main.tex"}


def test_in_place_text_is_read_only_while_paused_or_choosing(lab, disk):
    w = _folder(lab, disk, mode="off")
    reason = "The synced folder is paused or choosing its files. Resume it to edit the file here."
    snapshot = {"text": MAIN, "hash": content_digest(MAIN.encode())}

    def read_only():
        assert _read(lab.owner, w.page) == {**snapshot, "editable": False, "reason": reason}
        refused = _write(lab.owner, w.page, "new\n", base=snapshot["hash"], status=409)
        assert refused["conflict"] == "vault_paused"

    folder_links.set_paused(w.id, True)
    read_only()
    link = folder_links.set_paused(w.id, False)
    assert _read(lab.owner, w.page) == {**snapshot, "editable": True}
    # Exercise choosing independently of the pause that usually accompanies it.
    folder_links.keep_state(w.id, {**link["state"], folder_links.CHOOSING: True})
    read_only()


def test_in_reviewing_a_save_is_the_persons_suggestion_folded_per_region(lab, disk, reviewing):
    w = _folder(lab, disk, mode="off")
    once = MAIN.replace("Text of part 2.", "Text of part two.")
    saved = _write(lab.owner, w.page, once)
    assert saved == {"hash": content_digest(once.encode()), "noop": False} and _text(w) == once
    (row,) = _open(lab.owner, w.page)
    assert (row["source"], row["author"], row["agent"], row["state"]) == ("person", OWNER, {}, "open")
    assert (row["revert"]["before"], row["revert"]["after"]) == ("Text of part 2.\n", "Text of part two.\n")
    assert "turns" not in row["revert"]
    twice = once.replace("Text of part two.", "Text of part 2, typed again.")
    _write(lab.owner, w.page, twice)
    (again,) = _open(lab.owner, w.page)
    assert again["id"] != row["id"] and again["revert"]["before"] == "Text of part 2.\n", "one suggestion, a new id"
    _decide(lab.owner, row["id"], "undo", status=404)
    assert _text(w) == twice, "a decision made on the older view takes back nothing it did not see"
    assert _write(lab.owner, w.page, twice)["noop"] is True
    _write(lab.owner, w.page, MAIN)
    assert _open(lab.owner, w.page) == [], "typed back: no suggestion"
    _write(lab.owner, w.page, once)
    (last,) = _open(lab.owner, w.page)
    _decide(lab.owner, last["id"], "undo")
    assert _text(w) == MAIN


def test_typing_over_an_agents_suggestion_keeps_it_and_typing_its_lines_back_undoes_it(lab, disk, reviewing):
    w = _folder(lab, disk, mode="off", **{"other.tex": MAIN})
    edited = MAIN.replace("Text of part 5.", "Text of part five.")
    (card,) = _agent(lab, w, edited)
    (codex,) = card["ids"]
    _sync(lab.owner, w.id)
    _write(lab.owner, w.page, edited.replace("Text of part five.", "Part five, mine."))
    assert agent_changes.states(lab.ws, [codex]) == {codex: "kept"}
    (mine,) = _open(lab.owner, w.page)
    assert (mine["source"], mine["revert"]["before"]) == ("person", "Text of part five.\n")
    _decide(lab.owner, mine["id"], "undo")
    assert _text(w) == edited
    page = _page_of(w.link, "other.tex")
    (card,) = _agent(lab, w, edited, path="other.tex", turn="t2")
    _sync(lab.owner, w.id)
    _write(lab.owner, page, MAIN)
    assert agent_changes.states(lab.ws, card["ids"]) == {card["ids"][0]: "undone"} and _open(lab.owner, page) == []


def test_in_editing_a_save_journals_nothing_and_closes_what_it_changed(lab, disk):
    w = _folder(lab, disk, mode="off")
    edited = MAIN.replace("Text of part 2.", "Text of part two.").replace("Text of part 5.", "Text of part five.")
    _agent(lab, w, edited)
    _sync(lab.owner, w.id)
    two, five = _open(lab.owner, w.page)
    assert agent_changes.reviewing(lab.user, surface="file") is False
    mine = edited.replace("Text of part two.", "Part two, mine.").replace("Text of part five.", "Text of part 5.")
    _write(lab.owner, w.page, mine.replace("\\section{Part 1}", "% a note\n\\section{Part 1}"))
    assert _open(lab.owner, w.page) == []
    assert agent_changes.states(lab.ws, [two["id"], five["id"]]) == {two["id"]: "kept", five["id"]: "undone"}


def test_reading_locks_only_the_file_or_only_the_notes_on_the_same_page(lab, disk):
    w = _folder(lab, disk, mode="off")
    c = lab.owner
    url = f"/api/pages/{w.page}/reading"
    assert c.put(url, json={"on": True, "surface": "file"}).is_success
    base = _read(c, w.page)["hash"]
    r = c.put(f"/api/pages/{w.page}/text", json={"text": "x\n", "hash": base})
    assert r.status_code == 423 and r.json()["error"] == "page_reading" and r.json()["page_id"] == w.page
    assert r.headers["X-Gamma-Page-Reading"] == w.page and r.headers["X-Gamma-Reading-Surface"] == "file"
    assert _text(w) == MAIN
    note = c.post("/api/blocks", json={"parent_id": w.page, "content": "a note", "properties": {}})
    assert note.is_success, note.text
    assert c.put(url, json={"on": False, "surface": "file"}).is_success
    assert c.put(url, json={"on": True}).is_success
    r = c.put(f"/api/blocks/{note.json()['id']}", json={"content": "a revision"})
    assert r.status_code == 423 and r.headers["X-Gamma-Page-Reading"] == w.page
    assert "X-Gamma-Reading-Surface" not in r.headers
    _write(c, w.page, "x\n", base=base)
    assert _text(w) == "x\n"


def test_a_save_is_refused_where_it_cannot_write_and_the_file_keeps_its_bytes(lab, disk, monkeypatch):
    w = _folder(lab, disk, mode="off")
    base = _read(lab.owner, w.page)["hash"]
    _put(w.root / "main.tex", MAIN.replace("Text of part 3.", "Saved elsewhere."), age=1)
    moved = _write(lab.owner, w.page, MAIN.replace("part 1.", "part one."), base=base, status=409)
    assert moved["conflict"] == "file_changed" and moved["hash"] == content_digest(_text(w).encode())
    assert "Saved elsewhere." in _text(w)
    base = moved["hash"]
    with monkeypatch.context() as m:
        m.setattr(runner, "at_work", lambda link_ids: {w.id: {}})
        assert _write(lab.owner, w.page, "x\n", base=base, status=409)["conflict"] == "agent_working"
    for text, reason in (("a\x00b\n", "binary"), ("y" * (file_changes.FILE_MAX + 1) + "\n", "too_large"),
                         ("z" * (file_hunks.LINE_MAX + 1) + "\n", "long_line")):
        assert _write(lab.owner, w.page, text, base=base, status=400)["reason"] == reason
    assert "Saved elsewhere." in _text(w), "nothing written"


def test_a_file_the_editor_does_not_edit_says_why(lab, disk):
    w = _folder(lab, disk, mode="off", **{"latin.tex": b"caf\xe9, " + b"and plain text after it. " * 8,
                                          "wide.tex": "w" * (file_hunks.LINE_MAX + 1),
                                          "notes.md": "A note.\n"})
    link = w.link
    assert _read(lab.owner, _page_of(link, "latin.tex"), status=400)["reason"] == "not_utf8"
    assert _read(lab.owner, _page_of(link, "wide.tex"), status=400)["reason"] == "long_line"
    _read(lab.owner, _page_of(link, "notes.md"), status=404)


@pytest.mark.parametrize("at", ["path", "url"])
def test_an_opened_file_outside_every_vault_is_not_found_to_read_or_save(lab, at):
    """Gamma writes no file outside a synced folder: an Opened file (read
    where it lies) or a document at an address is no text file it edits."""
    data = b"\\section{Opened}\n"
    stem = content_digest(data)
    props = (doc_props(stem, name="opened.tex", format="text", ext=".tex", at="path", size=len(data)) if at == "path"
             else doc_props(url="https://example.org/opened.tex", name="opened.tex", format="text", ext=".tex"))
    page = make_page(lab.owner, "opened.tex", properties=props)["id"]
    assert lab.owner.get(f"/api/blocks/{page}").json()["properties"]["doc"]["at"] == at
    _read(lab.owner, page, status=404)
    _write(lab.owner, page, "x\n", base=stem, status=404)


def test_a_reviewing_save_too_large_to_keep_as_a_suggestion_is_refused_before_it_writes(lab, disk, monkeypatch):
    w = _folder(lab, disk, mode="off")
    big = MAIN.replace("Text of part 3.", "A long paragraph. " * 40)
    monkeypatch.setattr(file_hunks, "RECORD_MAX", 300)
    assert lab.owner.put("/api/prefs/file-review", json={"value": True}).is_success
    try:
        assert _write(lab.owner, w.page, big, status=400)["reason"] == "untrackable"
        assert _text(w) == MAIN
    finally:
        lab.owner.put("/api/prefs/file-review", json={"value": False})
    _write(lab.owner, w.page, big)
    assert _text(w) == big, "in Editing the same save is written"


def test_a_save_keeps_the_files_byte_order_mark_and_line_ends(lab, disk):
    windows = "﻿" + MAIN.replace("\n", "\r\n")
    w = _folder(lab, disk, mode="off", **{"win.tex": windows})
    page = _page_of(w.link, "win.tex")
    found = _read(lab.owner, page)
    assert found["text"] == MAIN.replace("\n", "\r\n"), "the text without its mark"
    _write(lab.owner, page, MAIN.replace("Text of part 2.", "Text of part two."))
    assert (w.root / "win.tex").read_bytes() == ("﻿" + MAIN.replace("Text of part 2.", "Text of part two.")
                                                 .replace("\n", "\r\n")).encode()


def test_no_echo_after_the_round_and_an_unsynced_external_save_keeps_its_credit(lab, disk, reviewing):
    w = _folder(lab, disk)       # external edits tracked always
    outside = MAIN.replace("Text of part 1.", "Saved in another program.")
    _put(w.root / "main.tex", outside, age=1)          # no round yet
    typed = outside.replace("Text of part 6.", "Typed in Gamma.")
    _write(lab.owner, w.page, typed)                   # the editor read the disk: the other program's save too
    assert [(r["source"], r["revert"]["after"]) for r in _open(lab.owner, w.page)] == [
        ("external", "Saved in another program.\n"), ("person", "Typed in Gamma.\n")]
    _sync(lab.owner, w.id)
    assert _doc_hash(lab, w.page) == content_digest(typed.encode())
    assert len(_open(lab.owner, w.page)) == 2, "the round takes the save as Gamma's own: no external edit"


def test_line_limit_counts_unicode_code_points_like_highlights_and_file_hunks(lab, disk):
    w = _folder(lab, disk, mode="off")
    text = "x" * (file_hunks.LINE_MAX - 1) + "𝛼"
    _write(lab.owner, w.page, text)
    saved = _read(lab.owner, w.page)
    assert saved["text"] == text
    assert _write(lab.owner, w.page, text + "y", base=saved["hash"], status=400)["reason"] == "long_line"
    assert _read(lab.owner, w.page) == saved


def test_read_only_file_still_checks_the_revision_and_allows_an_identical_noop(lab, disk):
    w = _folder(lab, disk, mode="off")
    target = w.root / "main.tex"
    snap = _read(lab.owner, w.page)
    mode = target.stat().st_mode
    target.chmod(0o444)
    try:
        assert _write(lab.owner, w.page, MAIN, base=snap["hash"]) == {"hash": snap["hash"], "noop": True}
        stale = _write(lab.owner, w.page, MAIN + "new", base=content_digest(b"old"), status=409)
        assert stale["conflict"] == "file_changed" and stale["hash"] == snap["hash"]
        refused = _write(lab.owner, w.page, MAIN + "new", base=snap["hash"], status=409)
        assert refused["conflict"] == "file_unreadable"
        assert target.read_bytes() == MAIN.encode()
    finally:
        target.chmod(mode)


@pytest.mark.parametrize("change", ["contents", "permission"])
def test_editor_checks_again_after_the_temporary_file_is_flushed(lab, disk, monkeypatch, change):
    if os.name == "nt" and change == "permission":
        pytest.skip("Windows enforces read-only on the rename itself")
    w = _folder(lab, disk, mode="off")
    target = w.root / "main.tex"
    base = _read(lab.owner, w.page)["hash"]
    original = target.read_bytes()
    external = original.replace(b"part 2.", b"part Z.")
    assert original != external and len(original) == len(external)
    temp_beside, rename = vault_disk._temp_beside, os.replace
    renamed = []

    def change_during_write(path, data):
        ready = temp_beside(path, data)
        if path == target:
            if change == "contents":
                target.write_bytes(external)
            else:
                target.chmod(0o444)
        return ready

    def observe(tmp, path):
        if path == target:
            renamed.append(tmp)
        return rename(tmp, path)

    monkeypatch.setattr(vault_disk, "_temp_beside", change_during_write)
    monkeypatch.setattr(os, "replace", observe)
    try:
        answer = _write(lab.owner, w.page, "my new version\n", base=base, status=409)
        if change == "contents":
            assert answer["conflict"] == "file_changed" and answer["hash"] == content_digest(external)
            assert target.read_bytes() == external
        else:
            assert answer["conflict"] == "file_unreadable"
            assert target.read_bytes() == original
        assert renamed == [], "no temporary overwrite of the other writer, even if a rollback could put it back"
        assert not [p for p in target.parent.iterdir() if vault_disk.temporary(p.name)]
    finally:
        if change == "permission":
            target.chmod(0o644)


def test_recovery_cannot_acknowledge_the_old_bytes_while_a_save_is_still_running(lab, disk, monkeypatch):
    w = _folder(lab, disk, mode="off")
    before = _read(lab.owner, w.page)
    writing, resume = threading.Event(), threading.Event()
    replace = vault_disk.replace_note

    def paused(*args, **kwargs):
        writing.set()
        assert resume.wait(10)
        return replace(*args, **kwargs)

    monkeypatch.setattr(vault_disk, "replace_note", paused)
    with ThreadPoolExecutor(max_workers=1) as pool:
        save = pool.submit(_write, lab.owner, w.page, "sent\n", before["hash"])
        try:
            assert writing.wait(10)
            # A client can lose the response and undo to the original
            # while the worker still owns this save. Expire the read's
            # wait immediately instead of sleeping through its deadline.
            with monkeypatch.context() as m:
                m.setattr(folder_links, "ROUND_WAIT_S", 0)
                _read(lab.editor, w.page, status=503)
        finally:
            resume.set()
        sent = save.result()
    recovered = _read(lab.editor, w.page)
    assert recovered["text"] == "sent\n" and recovered["hash"] == sent["hash"]
    _write(lab.owner, w.page, before["text"], base=recovered["hash"])
    assert (w.root / "main.tex").read_bytes() == MAIN.encode()


@pytest.mark.parametrize("another_save", ["none", "after", "during_restore", "every_time"])
def test_final_rename_race_preserves_the_latest_external_save(lab, disk, monkeypatch, another_save):
    w = _folder(lab, disk, mode="off")
    target = w.root / "main.tex"
    original = os.replace
    met = []

    def racing(tmp, path):
        if path != target:
            return original(tmp, path)
        if not met or another_save == "every_time" or (len(met) == 1 and another_save == "during_restore"):
            assert len(met) < 5, "stop trying to restore a file another editor keeps saving"
            met.append(f"external edit {len(met)}\n".encode())
            path.write_bytes(met[-1])
        original(tmp, path)
        if another_save == "after":
            path.write_bytes(b"after rename\n")

    monkeypatch.setattr(os, "replace", racing)
    assert _write(lab.owner, w.page, "my version\n", status=409)["conflict"] == "file_changed"
    history = [entry["data"] for entry in vault_store.history(w.id, "main.tex")]
    assert met and all(data in history for data in met)
    if another_save != "every_time":
        assert target.read_bytes() == (b"after rename\n" if another_save == "after" else met[-1])
    assert not [p for p in target.parent.iterdir() if vault_disk.temporary(p.name)]


@pytest.mark.parametrize("action", ["replace", "delete", "release"])
def test_rename_retry_must_revalidate_after_a_sharing_violation(lab, disk, monkeypatch, action):
    """A backup hard link still points at the old inode when a second
    editor atomically saves its own file during the retry wait."""
    w = _folder(lab, disk, mode="off")
    target = w.root / "main.tex"
    replace = os.replace
    attempts = []
    external = target.read_bytes().replace(b"part 2.", b"part Z.")

    def sharing_violation(src, dst):
        if dst == target:
            attempts.append(src)
            if len(attempts) == 1:
                if action == "replace":
                    other = target.with_suffix(".other")
                    other.write_bytes(external)
                    replace(other, target)
                elif action == "delete":
                    target.unlink()
                raise PermissionError("held by another program")
        return replace(src, dst)

    monkeypatch.setattr(os, "replace", sharing_violation)
    answer = _write(lab.owner, w.page, "my version\n", status=200 if action == "release" else 409)
    if action == "replace":
        assert answer["conflict"] == "file_changed" and answer["hash"] == content_digest(external)
        assert target.read_bytes() == external
    elif action == "delete":
        assert answer["conflict"] == "file_unreadable"
        assert not target.exists()
    else:
        assert target.read_bytes() == b"my version\n" and answer["hash"] == content_digest(target.read_bytes())
    assert len(attempts) == (2 if action == "release" else 1)
    assert not [p for p in target.parent.iterdir() if vault_disk.temporary(p.name)]
