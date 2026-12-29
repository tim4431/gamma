"""Who wrote a work folder's note (gamma/vault/store.py's writer mark;
docs/dev/synced_vaults.md "Gamma's file editor", docs/dev/work_folders.md
"Reviewing external edits"): a save from Gamma's own file editor is the
person's change, their suggestion in Reviewing and untracked in Editing,
never an external edit; a save on disk after it, or one under it no round
merged yet, is the folder's rule's; a page set to Reading, and an agent at
work in the folder, refuse the save. An agent's turn on this computer
holds the folder's note merges while it works and credits the notes it
changed to itself, a Codex suggestion in Reviewing, untracked in Editing,
leaving an outside save it never touched to the folder's rule; its marks
wait for a round in flight, and a round that read the note before the
turn's last write leaves the newer mark for the next. And a clash the
file wins that the merge also makes a new suggestion of is decided once,
in the suggestion."""

import sqlite3
import threading

import pytest

from fake_agents import script_agent
from gamma import db, folder_links
from gamma.local_agents import runner, store
from gamma.vault import pages, store as vault_store
from test_external_edits import _folder
from test_file_changes_disk import _decide, _open, _text, lab  # noqa: F401: the lab fixture
from test_local_agents_runner import disk  # noqa: F401: the disk fixture
from test_vault_routes import _blocks, _put, _sync

FIRST = "The first draft.\n"


def _review(c, on: bool) -> None:
    assert c.put("/api/prefs/ai-review", json={"value": on}).is_success


@pytest.fixture
def reviewing(lab):
    """Turn Reviewing on for the given clients; every one back to Editing after."""
    turned = []

    def on(*clients):
        for c in clients:
            _review(c, True)
            turned.append(c)
    yield on
    for c in turned:
        _review(c, False)


def _note(w, path="notes.md") -> str:
    return vault_store.files(w.id)[path]["page_id"]


def _texts(w, page) -> list:
    return sorted(b["content"] for i, b in _blocks(w.link, page).items() if i != page)


def _edit_file(who, page, text, status=200):
    """Gamma's file editor (vault/FileSourceDialog.jsx): GET, then PUT the text."""
    found = who.get(f"/api/folder-links/page/{page}/file")
    assert found.status_code == 200, found.text
    r = who.put(f"/api/folder-links/page/{page}/file", json={"text": text, "hash": found.json()["hash"]})
    assert r.status_code == status, r.text
    return r


# --- Gamma's file editor ------------------------------------------------------------------------

def test_a_file_editor_save_in_editing_goes_in_untracked_even_where_the_folder_tracks_edits(lab, disk):
    w = _folder(lab, disk, mode="always", **{"notes.md": FIRST})
    page = _note(w)
    _edit_file(lab.owner, page, "Typed in Gamma's file editor.\n")
    mark = vault_store.get(w.id, "notes.md")["writer"]     # kept in vaults.db: a restart keeps it
    assert mark["author"] == {"source": "person", "account": lab.user, "agent": None} and mark["tracked"] is False
    _sync(lab.owner, w.id)
    assert _open(lab.owner, page) == [], "the person's own save: no external edit"
    assert _texts(w, page) == ["Typed in Gamma's file editor."]
    assert vault_store.get(w.id, "notes.md")["writer"] is None, "taken by the round's merge"


def test_a_reviewing_members_file_editor_save_is_their_suggestion_whatever_the_maker_does(lab, disk, reviewing):
    w = _folder(lab, disk, mode="reviewing", **{"notes.md": FIRST})
    reviewing(lab.editor)                 # the maker stays Editing, so the folder tracks no external edit
    page = _note(w)
    _edit_file(lab.editor, page, "The editor's draft, saved in Gamma.\n")
    _sync(lab.owner, w.id)
    (row,) = _open(lab.owner, page)
    assert (row["source"], row["author"], row["kind"]) == ("person", "fcd_editor", "edit")
    assert row["revert"] == {"before": "The first draft.", "after": "The editor's draft, saved in Gamma."}
    _decide(lab.owner, row["id"], "undo")
    _sync(lab.owner, w.id)
    assert _text(w, "notes.md") == FIRST and _open(lab.owner, page) == []


def test_a_save_on_disk_after_gammas_is_the_folders_external_edit(lab, disk, reviewing):
    w = _folder(lab, disk, mode="always", **{"notes.md": FIRST})
    reviewing(lab.editor)
    page = _note(w)
    _edit_file(lab.editor, page, "Saved in Gamma.\n")
    _put(w.root / "notes.md", "Saved in another editor after Gamma.\n", age=1)   # before any round read Gamma's
    _sync(lab.owner, w.id)
    (row,) = _open(lab.owner, page)
    assert (row["source"], row["author"]) == ("external", "")
    assert vault_store.get(w.id, "notes.md")["writer"] is None, "a mark of bytes no longer there goes too"


def test_a_page_set_to_reading_refuses_the_file_editors_save(lab, disk):
    w = _folder(lab, disk, mode="off", **{"notes.md": FIRST})
    page = _note(w)
    assert lab.owner.put(f"/api/pages/{page}/reading", json={"on": True}).status_code == 200
    try:
        r = _edit_file(lab.owner, page, "Through the file editor.\n", status=423)
        assert r.json()["error"] == "page_reading"
        assert _text(w, "notes.md") == FIRST
    finally:
        lab.owner.put(f"/api/pages/{page}/reading", json={"on": False})


def test_a_file_editor_save_over_an_unmerged_outside_save_leaves_both_to_the_folders_rule(lab, disk):
    w = _folder(lab, disk, mode="always", **{"notes.md": "Para one.\n\nPara two.\n", "other.md": FIRST})
    page = _note(w)
    _put(w.root / "notes.md", "Para one, changed by another app.\n\nPara two.\n", age=1)   # no round yet
    _edit_file(lab.owner, page, "Para one, changed by another app.\n\nPara two, mine.\n")
    assert vault_store.get(w.id, "notes.md")["writer"] is None, "marked for no one"
    other = _note(w, "other.md")
    _edit_file(lab.owner, other, "Saved once in Gamma.\n")
    _edit_file(lab.owner, other, "Saved twice in Gamma.\n")      # on top of their own save: still theirs
    assert vault_store.get(w.id, "other.md")["writer"]["author"]["source"] == "person"
    _sync(lab.owner, w.id)
    rows = _open(lab.owner, page)
    assert {r["source"] for r in rows} == {"external"}, "the other app's change is reviewed"
    assert "Para one, changed by another app." in {r["revert"]["after"] for r in rows}
    assert _open(lab.owner, other) == [] and _texts(w, other) == ["Saved twice in Gamma."]


def test_the_file_editor_refuses_to_save_while_an_agent_works_in_the_folder(lab, disk, monkeypatch):
    w = _folder(lab, disk, mode="off", **{"notes.md": FIRST})
    page = _note(w)
    monkeypatch.setattr(runner, "at_work", lambda ids: {w.id: {"ws": lab.ws, "id": "t", "agent": "codex",
                                                               "detail": ""}})
    r = _edit_file(lab.owner, page, "Typed during the turn.\n", status=409)
    assert r.json()["conflict"] == "agent_working" and r.json()["detail"]
    assert _text(w, "notes.md") == FIRST and vault_store.get(w.id, "notes.md")["writer"] is None


# --- an agent's turn ----------------------------------------------------------------------------

def test_note_merges_wait_while_an_agent_works_in_the_folder(lab, disk, monkeypatch):
    w = _folder(lab, disk, mode="off", **{"notes.md": FIRST})
    page = _note(w)
    working = {w.id: {"ws": lab.ws, "id": "t", "agent": "codex", "detail": ""}}
    monkeypatch.setattr(runner, "at_work", lambda ids: working)
    _put(w.root / "notes.md", "Half written by the agent.\n", age=1)
    _sync(lab.owner, w.id)
    assert _texts(w, page) == ["The first draft."]
    assert _text(w, "notes.md") == "Half written by the agent.\n", "pull never writes over it meanwhile"
    monkeypatch.setattr(runner, "at_work", lambda ids: {})
    _sync(lab.owner, w.id)
    assert _texts(w, page) == ["Half written by the agent."]


def test_an_agents_note_edit_in_reviewing_is_its_suggestion_and_an_outside_save_stays_external(
        lab, disk, monkeypatch, reviewing):
    """The folder tracks external edits: the turn's note is Codex's, a note
    saved outside before the turn and never touched by it the folder's."""
    w = _folder(lab, disk, mode="always", **{"notes.md": FIRST, "other.md": "Another note.\n"})
    store.set_agent("codex", True, by=lab.user)
    reviewing(lab.owner)
    _put(w.root / "other.md", "Another note, saved outside.\n", age=1)    # no round between it and the turn
    script_agent(monkeypatch, disk.log, edits=[{"path": "notes.md", "old": "The first draft.",
                                                "new": "The second draft, by Codex."}])
    r = lab.owner.post("/api/local-agents/chat/turns", json={"bucket": w.page, "text": "Redraft the notes."})
    assert r.status_code == 202, r.text
    assert runner.wait_idle(60)
    assert vault_store.get(w.id, "other.md")["writer"] is None
    _sync(lab.owner, w.id)
    (row,) = _open(lab.owner, _note(w))
    assert (row["source"], row["author"], row["agent"]["name"]) == ("computer", "fcd_owner", "Codex")
    assert row["revert"] == {"before": "The first draft.", "after": "The second draft, by Codex."}
    (outside,) = _open(lab.owner, _note(w, "other.md"))
    assert outside["source"] == "external"
    _decide(lab.owner, row["id"], "undo")
    _sync(lab.owner, w.id)
    assert _text(w, "notes.md") == FIRST


def test_an_agents_note_edit_in_editing_goes_in_untracked_where_the_folder_tracks_edits(lab, disk):
    w = _folder(lab, disk, mode="always", **{"notes.md": FIRST})
    before = folder_links.note_hashes(folder_links.get_link(w.id), w.root)
    _put(w.root / "notes.md", "Edited by the agent.\n", age=1)
    stamp = {"id": "computer:x:codex", "name": "Codex", "for": "fcd_owner"}
    marked = folder_links.credit_notes(folder_links.get_link(w.id), w.root, before,
                                       {"source": "computer", "account": lab.user, "agent": stamp}, False)
    assert marked == ["notes.md"]
    _sync(lab.owner, w.id)
    assert _open(lab.owner, _note(w)) == [] and _texts(w, _note(w)) == ["Edited by the agent."]


def test_a_note_the_agent_put_back_as_it_was_is_marked_for_no_one(lab, disk):
    w = _folder(lab, disk, mode="always", **{"notes.md": FIRST})
    link = folder_links.get_link(w.id)
    before = folder_links.note_hashes(link, w.root)
    _put(w.root / "notes.md", FIRST, age=0)          # written again, the same bytes: a new stat
    assert folder_links.credit_notes(link, w.root, before, {"source": "computer", "account": lab.user,
                                                            "agent": {"name": "Codex"}}, True) == []


CODEX = {"source": "computer", "account": "", "agent": {"name": "Codex"}}


def test_a_turns_marks_wait_for_a_round_in_flight_and_past_the_wait_mark_nothing(lab, disk, monkeypatch):
    w = _folder(lab, disk, mode="always", **{"notes.md": FIRST})
    link = folder_links.get_link(w.id)
    before = folder_links.note_hashes(link, w.root)
    _put(w.root / "notes.md", "Edited by the agent.\n", age=1)
    author = {**CODEX, "account": lab.user}
    lock, out = folder_links._lock(w.id), []
    assert lock.acquire()                            # a round holds the vault
    ending = threading.Thread(target=lambda: out.append(folder_links.credit_notes(link, w.root, before,
                                                                                    author, True)))
    try:
        ending.start()
        ending.join(0.3)
        assert ending.is_alive() and vault_store.get(w.id, "notes.md")["writer"] is None, "waits for the round"
    finally:
        folder_links._let_go(w.id, lock)
    ending.join(10)
    assert out == [["notes.md"]]
    vault_store.clear_writer(w.id, "notes.md", vault_store.get(w.id, "notes.md")["writer"])
    monkeypatch.setattr(folder_links, "ROUND_WAIT_S", 0.05)
    assert lock.acquire()
    try:
        assert folder_links.credit_notes(link, w.root, before, author, True) == []
    finally:
        folder_links._let_go(w.id, lock)
    assert vault_store.get(w.id, "notes.md")["writer"] is None, "the folder's rule, then"


def test_a_round_that_read_the_note_before_the_turns_last_write_leaves_its_mark(lab, disk, monkeypatch, reviewing):
    w = _folder(lab, disk, mode="always", **{"notes.md": FIRST})
    reviewing(lab.owner)
    link, page = folder_links.get_link(w.id), _note(w)
    _put(w.root / "notes.md", "Half by the agent.\n", age=1)
    final = "Finished by the agent.\n"
    ended = []

    def turn_ends(rnd):      # after the round read the half-written bytes, before it merges them
        if not ended:
            ended.append(True)
            _put(w.root / "notes.md", final, age=1)
            folder_links._credit_write(link, "notes.md", final.encode(), {**CODEX, "account": lab.user}, True)
        return False
    monkeypatch.setattr(pages, "_agent_at_work", turn_ends)
    _sync(lab.owner, w.id)
    assert ended and vault_store.get(w.id, "notes.md")["writer"] is not None, "the newer mark stays"
    _sync(lab.owner, w.id)
    codex = [r for r in _open(lab.owner, page) if r["source"] == "computer"]
    assert [r["revert"]["after"] for r in codex] == ["Finished by the agent."]


# --- one decision per clash ---------------------------------------------------------------------

def _clash(lab, w):
    """Gamma's text typed on the note's block, then the file saved over the
    same paragraph before a round pulled Gamma's: the file wins."""
    page = _note(w)
    block = next(i for i, b in _blocks(w.link, page).items() if b["content"] == "The first draft.")
    r = lab.owner.post(f"/api/pages/{page}/ops", json={"client": "tab", "ops": [
        {"op": "set", "id": block, "content": "Gamma's draft."}]})
    assert r.status_code == 200, r.text
    _put(w.root / "notes.md", "The file's draft.\n", age=1)
    _sync(lab.owner, w.id)
    conflicts = lab.owner.get(f"/api/folder-links/{w.id}/conflicts").json()["conflicts"]
    return page, block, conflicts


@pytest.mark.parametrize("decision, left", [("undo", "Gamma's draft."), ("keep", "The file's draft.")])
def test_a_clash_the_file_won_as_a_suggestion_is_decided_in_the_suggestion_alone(lab, disk, decision, left):
    w = _folder(lab, disk, mode="always", **{"notes.md": FIRST})
    page, block, conflicts = _clash(lab, w)
    assert [c for c in conflicts if c["block_id"] == block and not c["resolved"]] == []
    (row,) = _open(lab.owner, page)
    assert row["revert"] == {"before": "Gamma's draft.", "after": "The file's draft."}
    _decide(lab.owner, row["id"], decision)      # Reject: Gamma's text; Accept: the file's
    _sync(lab.owner, w.id)
    assert _text(w, "notes.md").strip() == left and _open(lab.owner, page) == []


def test_a_clash_folded_into_the_persons_own_earlier_suggestion_stays_a_conflict(lab, disk, reviewing):
    w = _folder(lab, disk, mode="always", **{"notes.md": FIRST})
    reviewing(lab.owner)
    page = _note(w)
    block = next(i for i, b in _blocks(w.link, page).items() if b["content"] == "The first draft.")
    r = lab.owner.post(f"/api/pages/{page}/ops", json={"client": "tab", "ops": [
        {"op": "set", "id": block, "content": "Typed in the page."}]})
    assert r.status_code == 200, r.text
    _edit_file(lab.owner, page, "Saved in the file editor.\n")      # the disk still the first draft
    _sync(lab.owner, w.id)
    (row,) = _open(lab.owner, page)
    assert row["source"] == "person" and row["revert"]["after"] == "Saved in the file editor."
    conflicts = lab.owner.get(f"/api/folder-links/{w.id}/conflicts").json()["conflicts"]
    (conflict,) = [c for c in conflicts if c["block_id"] == block and not c["resolved"]]
    assert conflict["mine"] == "Typed in the page.", "the page's text kept to choose"


def test_a_clash_the_file_won_with_no_suggestion_is_still_a_conflict(lab, disk):
    w = _folder(lab, disk, mode="off", **{"notes.md": FIRST})
    page, block, conflicts = _clash(lab, w)
    (conflict,) = [c for c in conflicts if c["block_id"] == block and not c["resolved"]]
    assert (conflict["mine"], conflict["theirs"]) == ("Gamma's draft.", "The file's draft.")
    assert _open(lab.owner, page) == []


def test_a_vaults_db_made_before_the_writer_mark_gains_its_column():
    conn = sqlite3.connect(":memory:")
    conn.execute("CREATE TABLE vault_files (link_id TEXT NOT NULL, path TEXT NOT NULL, pending TEXT, "
                 "PRIMARY KEY (link_id, path))")
    conn.execute("INSERT INTO vault_files (link_id, path) VALUES ('v', 'notes.md')")
    conn.execute("CREATE TABLE vault_history (id INTEGER PRIMARY KEY, data BLOB)")
    conn.execute("INSERT INTO vault_history (data) VALUES (X'00')")
    db._added_vault_columns(conn)
    db._added_vault_columns(conn)            # each connection that opens runs it: once added, left alone
    assert conn.execute("SELECT path, writer FROM vault_files").fetchall() == [("notes.md", None)]
    assert conn.execute("SELECT data, conflict FROM vault_history").fetchall() == [(b"\0", None)]
