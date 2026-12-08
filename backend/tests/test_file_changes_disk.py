"""An agent's changes to a work folder's text files on a work folder of
this computer (gamma/file_changes.py; docs/dev/ai.md "Reviewing changes"):
a turn's copy and its journal, open rows in Reviewing and kept ones in
Editing, each a hunk measured on the version it left; a page's rows settled
by the vault's round when the file changes, and by a turn's end on the
version it left, before any round; and every decision through the
API, which writes the lines back: Reject and Reject all, Undo and Redo, a
save met in the moment between kept, an executable kept executable, and the
refusals (an agent at work, a paused vault, a maker who cannot write, the
lines changed since, a token, a page set to Reading). Then a real turn of
the stand-in Codex in Reviewing, its card's files, and what its next turn
is told. The pure parts are test_file_changes.py's."""

import json
import os
import stat
import sys
from types import SimpleNamespace

import pytest

from conftest import account_of, fresh_client, login, make_user, token_for
from fake_agents import requests_in, script_agent
from gamma import agent_changes, file_changes, folder_links, page_reading, workspaces
from gamma.db import connect_pages_db
from gamma.local_agents import runner, store
from gamma.storage import content_digest
from gamma.vault import disk as vault_disk, store as vault_store
from test_local_agents_runner import disk  # noqa: F401: the disk fixture
from test_vault_routes import _page_of, _put, _sync, _vault

OWNER, EDITOR, VIEWER = "fcd_owner", "fcd_editor", "fcd_viewer"
TRACK = "*\n!*/\n!*.tex\n!*.sh\n"
MAIN = "".join(f"\\section{{Part {n}}}\nText of part {n}.\n" for n in range(1, 7))
STAMP = {"id": "computer:x:codex", "name": "Codex", "for": OWNER}


@pytest.fixture(scope="module")
def lab(client):
    """A shared workspace of fcd_owner's that fcd_editor edits and
    fcd_viewer reads."""
    for name in (OWNER, EDITOR, VIEWER):
        make_user(name, f"pw-{name}")
    owner, editor, viewer = (login(name, f"pw-{name}") for name in (OWNER, EDITOR, VIEWER))
    ws = workspaces.create("File review", account_of(OWNER), kind="shared")["id"]
    workspaces.set_member(ws, account_of(EDITOR), "editor", by=account_of(OWNER))
    workspaces.set_member(ws, account_of(VIEWER), "viewer", by=account_of(OWNER))
    for c in (owner, editor, viewer):
        c.headers["X-Gamma-Workspace"] = ws
    return SimpleNamespace(ws=ws, owner=owner, editor=editor, viewer=viewer, user=account_of(OWNER))


def _work(lab, disk, **files):
    """A work folder of fcd_owner's tracking its .tex and .sh files, after
    its first round."""
    root = disk.root / "paper"
    link = _vault(lab.owner, root, {".gammaignore": TRACK, "main.tex": MAIN, **files})
    return SimpleNamespace(root=root, id=link["id"], page=_page_of(link, "main.tex"))


def _agent(lab, w, text, *, reviewing=True, turn="t1", path="main.tex"):
    """A turn's copy of the folder, ``path`` written as its agent would, and
    the turn's journal: what its card keeps."""
    copy = file_changes.checkpoint(lab.ws, folder_links.get_link(w.id), w.root, first=w.page)
    _put(w.root / path, text, age=1)
    turn = file_changes.Turn(account=lab.user, agent=STAMP, turn=turn, conversation="c1", reviewing=reviewing)
    return file_changes.journal(lab.ws, copy, turn)


def _open(who, page) -> list[dict]:
    r = who.get("/api/ai/changes", params={"page_id": page})
    assert r.status_code == 200, r.text
    return r.json()["changes"]


def _decide(who, change_id, decision, status=200) -> dict:
    r = who.post(f"/api/ai/changes/{change_id}", json={"decision": decision})
    assert r.status_code == status, r.text
    return r.json()


def _text(w, path="main.tex") -> str:
    return (w.root / path).read_bytes().decode("utf-8")


def _doc_hash(lab, page) -> str:
    with connect_pages_db(lab.ws) as conn:
        props = json.loads(conn.execute("SELECT properties FROM unified_blocks WHERE id = ?", (page,)).fetchone()[0])
    return props["doc"]["hash"]


def test_a_turn_in_reviewing_journals_each_hunk_as_a_suggestion(lab, disk):
    w = _work(lab, disk)
    edited = MAIN.replace("Text of part 2.", "Text of part two.").replace("Text of part 5.", "Part five, said again.")
    (card,) = _agent(lab, w, edited)
    assert (card["path"], card["page_id"], card["added"], card["removed"], card["more"]) == ("main.tex", w.page, 2, 2, 0)
    rows = _open(lab.owner, w.page)
    assert [r["id"] for r in rows] == card["ids"] and len(rows) == 2
    first = rows[0]
    assert (first["kind"], first["source"], first["tool"], first["state"], first["author"]) == (
        "file", "computer", "edit_file", "open", OWNER)
    rec = first["revert"]
    assert (rec["line"], rec["before"], rec["after"]) == (4, "Text of part 2.\n", "Text of part two.\n")
    assert rec["hash"] == content_digest(edited.encode()) and rec["turns"][0]["turn"] == "t1"
    assert [h["id"] for h in card["hunks"]] == card["ids"], "the card keeps each hunk's lines"
    assert _open(lab.editor, w.page) == rows, "every member who edits sees them"
    assert _open(lab.viewer, w.page) == [], "a viewer reads none"
    # the vault's round takes the new version: the rows measured on it already stay as they are
    _sync(lab.owner, w.id)
    assert _doc_hash(lab, w.page) == rec["hash"] and _open(lab.owner, w.page) == rows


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
    assert _decide(lab.owner, row_id, "undo")["state"] == "undone" and _text(w) == MAIN
    assert _decide(lab.owner, row_id, "redo")["state"] == "kept" and _text(w) == edited


def test_a_suggestion_edited_since_closes_kept_and_one_put_back_by_hand_undone(lab, disk):
    w = _work(lab, disk)
    edited = MAIN.replace("Text of part 2.", "Text of part two.").replace("Text of part 5.", "Text of part five.")
    _agent(lab, w, edited)
    _sync(lab.owner, w.id)
    two, five = _open(lab.owner, w.page)
    _put(w.root / "main.tex", edited.replace("Text of part two.", "Part two, as I want it.")
         .replace("Text of part five.", "Text of part 5."), age=1)
    _sync(lab.owner, w.id)
    assert _open(lab.owner, w.page) == []
    assert agent_changes.states(lab.ws, [two["id"], five["id"]]) == {two["id"]: "kept", five["id"]: "undone"}


def test_a_turns_end_settles_the_page_on_the_version_it_left(lab, disk):
    w = _work(lab, disk)
    once = MAIN.replace("Text of part 3.", "Text of part three.")
    _agent(lab, w, once)
    (row,) = _open(lab.owner, w.page)
    # the person edits the suggested line in their editor, and no round takes it before the next turn
    mine = once.replace("Text of part three.", "Part three, mine.")
    _put(w.root / "main.tex", mine)
    (card,) = _agent(lab, w, mine.replace("Text of part 6.", "Text of part six."), turn="t2")
    assert agent_changes.states(lab.ws, [row["id"]]) == {row["id"]: "kept"}, "its lines were edited: kept"
    (left,) = _open(lab.owner, w.page)
    assert left["id"] == card["ids"][0] and left["revert"]["after"] == "Text of part six.\n"


def test_a_second_turn_folds_into_the_suggestion_it_changes_again(lab, disk):
    w = _work(lab, disk)
    once = MAIN.replace("Text of part 3.", "Text of part three.")
    (first,) = _agent(lab, w, once)
    _sync(lab.owner, w.id)
    twice = once.replace("Text of part three.", "Part three, shorter.")
    (second,) = _agent(lab, w, twice, turn="t2")
    assert second["ids"] == first["ids"]
    (row,) = _open(lab.owner, w.page)
    rec = row["revert"]
    assert (rec["before"], rec["after"]) == ("Text of part 3.\n", "Part three, shorter.\n")
    assert [t["turn"] for t in rec["turns"]] == ["t1", "t2"]


def test_a_decision_is_refused_while_it_cannot_write(lab, disk, monkeypatch):
    w = _work(lab, disk)
    edited = MAIN.replace("Text of part 1.", "Text of part one.").replace("Text of part 6.", "Text of part six.")
    _agent(lab, w, edited)
    _sync(lab.owner, w.id)
    one, six = _open(lab.owner, w.page)

    def refused(change_id, conflict, status=409):
        assert _decide(lab.owner, change_id, "undo", status=status).get("conflict") == conflict
        assert _text(w) == edited

    monkeypatch.setattr(runner, "at_work", lambda link_ids: {w.id: {}})
    refused(one["id"], "agent_working")
    assert _decide(lab.owner, six["id"], "keep")["state"] == "kept", "Accept writes no file"
    monkeypatch.undo()
    monkeypatch.setattr(folder_links, "may_edit", lambda ws, user: False)
    refused(one["id"], "vault_refused")
    monkeypatch.undo()
    folder_links.set_paused(w.id, True)
    refused(one["id"], "vault_paused")
    folder_links.set_paused(w.id, False)
    script = fresh_client()
    script.headers.update({"Authorization": f"Bearer {token_for(lab.owner, 'write', 'Script')}",
                           "X-Gamma-Workspace": lab.ws})
    assert script.post(f"/api/ai/changes/{one['id']}", json={"decision": "undo"}).status_code == 403
    page_reading.set_reading(lab.ws, lab.user, w.page, True)
    assert _decide(lab.owner, one["id"], "undo", status=403)
    page_reading.set_reading(lab.ws, lab.user, w.page, False)
    # its lines changed on disk since, the round not come yet: refused, and nothing written
    mine = edited.replace("Text of part one.", "Part one, mine.")
    _put(w.root / "main.tex", mine, age=1)
    assert _decide(lab.owner, one["id"], "undo", status=409)["conflict"] == "file_changed"
    assert _text(w) == mine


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

    monkeypatch.setattr(vault_disk, "read", stale)
    assert _decide(lab.owner, row["id"], "undo", status=409)["conflict"] == "file_changed"
    monkeypatch.undo()
    assert _text(w) == saved
    assert any(entry["data"].decode() == saved for entry in vault_store.history(w.id, "main.tex"))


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


def test_a_restore_leaves_open_the_suggestions_of_the_file_pages_it_holds(lab, disk):
    w = _work(lab, disk)
    _agent(lab, w, MAIN.replace("Text of part 4.", "Text of part four."))
    (row,) = _open(lab.owner, w.page)
    with connect_pages_db(lab.ws) as conn:
        conn.execute("INSERT INTO agent_changes (id, account, source, token_id, agent, at, tool, kind, block_id, "
                     "page_id, summary, revert) VALUES ('noteRow1', ?, 'chat', '', '{}', ?, 'edit_block', 'edit', "
                     "'b1', ?, 'Edited', '{}')", (lab.user, row["at"], w.page))
        conn.execute("UPDATE agent_changes SET page_id = 'goneFile1' WHERE id = ?", (row["id"],))
        agent_changes.keep_open(conn)
        conn.execute("UPDATE agent_changes SET page_id = ?, kept_at = '' WHERE id = ?", (w.page, row["id"]))
        agent_changes.keep_open(conn)
        conn.commit()
    states = agent_changes.states(lab.ws, ["noteRow1", row["id"]])
    assert states == {"noteRow1": "kept", row["id"]: "open"}, "a note's kept, a live file page's open"


def test_a_turn_of_the_agent_journals_its_changes_and_its_next_turn_hears_of_one_undone(lab, disk, monkeypatch):
    w = _work(lab, disk)
    store.set_agent("codex", True, by=lab.user)
    assert lab.owner.put("/api/prefs/ai-review", json={"value": True}).status_code == 200
    try:
        script_agent(monkeypatch, disk.log, edits=[{"path": "main.tex", "old": "Text of part 2.", "new": "Part two."}])
        r = lab.owner.post("/api/local-agents/chat/turns", json={"bucket": w.page, "text": "Tighten part two."})
        assert r.status_code == 202, r.text
        assert runner.wait_idle(60)
        told = [m["params"] for m in requests_in(disk.log) if m.get("method") == "turn/start"][-1]
        assert "reviews your changes to the files in Gamma" in json.dumps(told)
        chat = lab.owner.get("/api/local-agents/chat", params={"bucket": w.page}).json()
        reply = [m for m in chat["conversation"]["messages"] if m["role"] == "agent"][-1]
        (card,) = reply["files"]
        (row,) = _open(lab.owner, w.page)
        assert card["ids"] == [row["id"]] and row["agent"]["name"] == "Codex" and row["state"] == "open"
        _sync(lab.owner, w.id)
        _decide(lab.owner, row["id"], "undo")
        script_agent(monkeypatch, disk.log, chat="Noted.")
        lab.owner.post("/api/local-agents/chat/turns", json={"bucket": w.page, "text": "And part three?"})
        assert runner.wait_idle(60)
        told = [m["params"] for m in requests_in(disk.log) if m.get("method") == "turn/start"][-1]
        assert "put back these of your earlier changes" in json.dumps(told) and "main.tex:4" in json.dumps(told)
    finally:
        lab.owner.put("/api/prefs/ai-review", json={"value": False})
