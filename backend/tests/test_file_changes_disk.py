"""An agent's changes to a work folder's text files on a work folder of
this computer (gamma/file_changes.py; docs/dev/ai.md "Reviewing changes"):
a turn's copy and its journal, open rows in Reviewing and kept ones in
Editing, each a hunk measured on the version it left, and what it leaves
out; a page's rows settled by the vault's round when the file changes, not
before it takes the version, and by a turn's end on the version it left;
and every decision through the API, which writes the lines back: Reject
and Reject all, Undo and Redo, a byte-order mark and CRLF kept, two Rejects
at once one write, a save met in the moment between kept, an executable
kept executable, and the refusals (an agent at work, a paused vault, a
maker who cannot write, the lines changed since, a token, a page set to
Reading); a hunk beside a long line, a deletion a later turn passes by,
line ends an editor rewrote, a version nothing measures on, the round
taking a Reject's bytes at once, a file the copy left out. Then real turns of the stand-in Codex: one in Reviewing, its
card's files and what its next turn is told; one Gamma's closing stops,
whose change is journaled. Last, a backup restored over the workspace. The
pure parts are test_file_changes.py's."""

import json
import os
import stat
import sys
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace

import pytest

from conftest import account_of, fresh_client, login, make_user, token_for
from fake_agents import requests_in, script_agent
from gamma import agent_changes, file_changes, folder_links, gamma_sync, page_reading, workspaces
from gamma.db import connect_pages_db
from gamma.local_agents import runner, store
from gamma.storage import content_digest
from gamma.vault import disk as vault_disk, store as vault_store
from test_local_agents_runner import _until, disk  # noqa: F401: the disk fixture
from test_vault_routes import _page_of, _put, _sync, _vault

OWNER, EDITOR, VIEWER = "fcd_owner", "fcd_editor", "fcd_viewer"
TRACK = "*\n!*/\n!*.tex\n!*.sh\n!*.md\n"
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


def _work(lab, disk, main=MAIN, **files):
    """A work folder of fcd_owner's tracking its .tex, .sh and .md files, after
    its first round."""
    root = disk.root / "paper"
    link = _vault(lab.owner, root, {".gammaignore": TRACK, "main.tex": main, **files})
    return SimpleNamespace(root=root, id=link["id"], page=_page_of(link, "main.tex"))


def _turn(lab, w, writes, *, reviewing=True, turn="t1"):
    """A turn's copy of the folder, ``writes`` ({path: text or bytes})
    written as its agent would, and the turn's journal: what its card keeps."""
    copy = file_changes.checkpoint(lab.ws, folder_links.get_link(w.id), w.root, first=w.page)
    for path, text in writes.items():
        _put(w.root / path, text, age=1)
    named = file_changes.Turn(account=lab.user, agent=STAMP, turn=turn, conversation="c1", reviewing=reviewing)
    return file_changes.journal(lab.ws, copy, named)


def _agent(lab, w, text, *, path="main.tex", **kw):
    return _turn(lab, w, {path: text}, **kw)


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

    with monkeypatch.context() as m:
        m.setattr(runner, "at_work", lambda link_ids: {w.id: {}})
        refused(one["id"], "agent_working")
        assert _decide(lab.owner, six["id"], "keep")["state"] == "kept", "Accept writes no file"
    with monkeypatch.context() as m:
        m.setattr(folder_links, "may_edit", lambda ws, user: False)
        refused(one["id"], "vault_refused")
    folder_links.set_paused(w.id, True)
    refused(one["id"], "vault_paused")
    folder_links.set_paused(w.id, False)
    script = fresh_client()
    script.headers.update({"Authorization": f"Bearer {token_for(lab.owner, 'write', 'Script')}",
                           "X-Gamma-Workspace": lab.ws})
    assert script.post(f"/api/ai/changes/{one['id']}", json={"decision": "undo"}).status_code == 403
    page_reading.set_reading(lab.ws, lab.user, w.page, True, surface="file")
    assert _decide(lab.owner, one["id"], "undo", status=403)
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
    assert kept.json() == {"kept": [ids[free]]}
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
        got = list(pool.map(lambda _: file_changes.revert(lab.ws, change), range(2)))
    assert sorted(g["noop"] for g in got) == [False, True], "the second finds it undone"
    assert _text(w) == MAIN


def test_what_a_turn_changed_that_is_not_journaled(lab, disk, monkeypatch):
    w = _work(lab, disk, **{"notes.txt": "untracked\n", "big.tex": "x" * (file_changes.FILE_MAX + 1) + "\n",
                            "wide.tex": "short\n", "latin.tex": b"caf\xe9\n"})
    monkeypatch.setattr(file_changes, "LINE_MAX", 40)
    pages = {path: _page_of(folder_links.get_link(w.id), path) for path in ("big.tex", "wide.tex", "latin.tex")}
    card = _turn(lab, w, {"notes.txt": "changed\n", "big.tex": "y" * (file_changes.FILE_MAX + 1) + "\n",
                          "wide.tex": "a line longer than the code view shows, cut: " * 2 + "\n",
                          "latin.tex": b"cafe\xe9\n"})
    assert card == [], "untracked, over 1 MiB, a line too long, not UTF-8: none journaled"
    assert all(_open(lab.owner, page) == [] for page in pages.values())


def test_a_settle_waits_while_the_disk_is_ahead_of_the_page(lab, disk):
    w = _work(lab, disk)
    _agent(lab, w, MAIN.replace("Text of part 2.", "Text of part two."))
    _sync(lab.owner, w.id)
    (row,) = _open(lab.owner, w.page)
    _put(w.root / "main.tex", MAIN, age=1)   # the person puts it back; no round has taken the version yet
    file_changes.settle(lab.ws, w.page)
    assert _open(lab.owner, w.page) == [row], "nothing measured on a version the page does not show"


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


def test_a_hunk_beside_a_long_unchanged_line_is_still_a_suggestion(lab, disk):
    long = "A soft-wrapped paragraph " * 420 + "\n"     # past LINE_MAX, unchanged by the turn
    main = MAIN.replace("Text of part 2.\n", "Text of part 2.\n" + long)
    w = _work(lab, disk, main=main)
    edited = main.replace(long + "\\section{Part 3}", long + "\\section{Part three}").replace("part 6.", "part six.")
    (card,) = _agent(lab, w, edited)
    rows = _open(lab.owner, w.page)
    assert len(card["ids"]) == 2 and len(rows) == 2, "the far hunk too"
    assert rows[0]["revert"]["above"] == "", "the context stops before the long line"


def test_a_later_turn_two_lines_below_a_deletion_leaves_it_where_it_moved(lab, disk):
    # a deletion is placed by its context alone, and the block above it stands twice in the file
    repeat = "\\begin{figure}\n\\centering\n\\end{figure}\nX\nY\nW\n\\begin{figure}\n\\centering\n\\end{figure}\nY\nQ\n"
    w = _work(lab, disk, **{"fig.tex": repeat})
    page = _page_of(folder_links.get_link(w.id), "fig.tex")
    once = repeat.replace("X\n", "", 1)
    _agent(lab, w, once, path="fig.tex")
    _sync(lab.owner, w.id)
    (first,) = _open(lab.owner, page)
    _agent(lab, w, once.replace("W\n", "W2\n"), path="fig.tex", turn="t2")
    assert agent_changes.states(lab.ws, [first["id"]]) == {first["id"]: "open"}
    _sync(lab.owner, w.id)
    for row in sorted(_open(lab.owner, page), key=lambda r: r["at"], reverse=True):
        _decide(lab.owner, row["id"], "undo")
    assert _text(w, "fig.tex") == repeat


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


def test_a_suggestion_on_a_version_nothing_measures_says_so_and_is_still_decided(lab, disk):
    w = _work(lab, disk)
    edited = MAIN.replace("Text of part 2.", "Text of part two.")
    _agent(lab, w, edited)
    _sync(lab.owner, w.id)
    (row,) = _open(lab.owner, w.page)
    latin = edited.encode() + b"caf\xe9\n"       # a Latin-1 save
    _put(w.root / "main.tex", latin, age=1)
    _sync(lab.owner, w.id)
    (stale,) = _open(lab.owner, w.page)
    assert stale["revert"]["unplaced"] == _doc_hash(lab, w.page) == content_digest(latin)
    assert stale["revert"]["hash"] == row["revert"]["hash"], "its place on the last version it stood on, kept"
    assert _decide(lab.owner, row["id"], "undo", status=409)["conflict"] == "file_unreadable"
    _put(w.root / "main.tex", edited.replace("Text of part 6.", "Text of part six."), age=1)
    _sync(lab.owner, w.id)
    (back,) = _open(lab.owner, w.page)
    assert "unplaced" not in back["revert"] and back["revert"]["hash"] == _doc_hash(lab, w.page)
    big = edited + "%" * (file_changes.FILE_MAX + 16) + "\n"
    _put(w.root / "main.tex", big, age=1)
    _sync(lab.owner, w.id)
    (again,) = _open(lab.owner, w.page)
    assert again["revert"]["unplaced"] == _doc_hash(lab, w.page)
    assert _decide(lab.owner, row["id"], "keep")["state"] == "kept", "Accept reads no file"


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


def test_a_file_left_out_of_the_copy_that_the_agent_changed_is_the_turns(lab, disk, monkeypatch):
    w = _work(lab, disk)
    lab.owner.patch(f"/api/folder-links/{w.id}", json={"external_review": "always"})
    monkeypatch.setattr(file_changes, "COPY_MAX", 0)
    edited = MAIN.replace("Text of part 4.", "Text of part four.")
    (card,) = _agent(lab, w, edited, reviewing=False)
    (row_id,) = card["ids"]
    assert agent_changes.states(lab.ws, [row_id]) == {row_id: "kept"}, "the turn's, kept in Editing"
    _sync(lab.owner, w.id)
    assert _open(lab.owner, w.page) == [], "no external edit"
    assert _decide(lab.owner, row_id, "undo")["state"] == "undone" and _text(w) == MAIN


def _told(disk) -> str:
    """What the stand-in Codex was told at its last turn/start."""
    return json.dumps([m["params"] for m in requests_in(disk.log) if m.get("method") == "turn/start"][-1])


def test_a_turn_of_the_agent_journals_its_changes_and_its_next_turn_hears_of_one_undone(lab, disk, monkeypatch):
    w = _work(lab, disk)
    store.set_agent("codex", True, by=lab.user)
    assert lab.owner.put("/api/prefs/file-review", json={"value": True}).status_code == 200
    try:
        script_agent(monkeypatch, disk.log, edits=[{"path": "main.tex", "old": "Text of part 2.", "new": "Part two."}])
        r = lab.owner.post("/api/local-agents/chat/turns", json={"bucket": w.page, "text": "Tighten part two."})
        assert r.status_code == 202, r.text
        assert runner.wait_idle(60)
        assert "main.tex:4" not in _told(disk), "nothing put back yet"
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
        assert "main.tex:4" in _told(disk), "the next turn hears where its change was put back"
    finally:
        lab.owner.put("/api/prefs/file-review", json={"value": False})


def test_gamma_closing_journals_a_stopped_turn_in_both_modes_it_started_in(lab, disk, monkeypatch):
    w = _work(lab, disk, **{"notes.md": "Draft.\n"})
    store.set_agent("codex", True, by=lab.user)
    assert lab.owner.put("/api/prefs/file-review", json={"value": True}).status_code == 200
    try:
        script_agent(monkeypatch, disk.log, delay=30, edits=[
            {"path": "notes.md", "old": "Draft.", "new": "New draft."},
            {"path": "main.tex", "old": "Text of part 5.", "new": "Part five."}])
        r = lab.owner.post("/api/local-agents/chat/turns", json={"bucket": w.page, "text": "Tighten part five."})
        assert r.status_code == 202, r.text
        _until(lambda: "Part five." in _text(w))
        assert "Editing for Markdown notes and Reviewing for source files" in _told(disk)
        assert lab.owner.put("/api/prefs/file-review", json={"value": False}).is_success
        assert lab.owner.put("/api/prefs/ai-review", json={"value": True}).is_success
        runner.shutdown(timeout=5)   # its ends waited for: the turn is stopped, then journaled, then ended
        assert vault_store.get(w.id, "notes.md")["writer"]["tracked"] is False
        (row,) = _open(lab.owner, w.page)
        assert (row["revert"]["after"], row["state"]) == ("Part five.\n", "open")
        chat = lab.owner.get("/api/local-agents/chat", params={"bucket": w.page}).json()
        reply = [m for m in chat["conversation"]["messages"] if m["role"] == "agent"][-1]
        assert reply["state"] == "failed" and reply["files"][0]["ids"] == [row["id"]]
    finally:
        lab.owner.put("/api/prefs/file-review", json={"value": False})
        lab.owner.put("/api/prefs/ai-review", json={"value": False})


def test_a_restore_keeps_a_notes_suggestion_and_leaves_open_a_files_on_a_page_it_holds(lab, disk):
    """Last of the module: it restores the module's workspace over itself."""
    w = _work(lab, disk)
    snap = lab.owner.post(f"/api/workspaces/{lab.ws}/backups", json={"label": "file-review"})
    assert snap.status_code == 200, snap.text
    _put(w.root / "extra.tex", "An extra file.\n")
    _sync(lab.owner, w.id)
    extra = _page_of(folder_links.get_link(w.id), "extra.tex")   # made after the backup
    _agent(lab, w, MAIN.replace("Text of part 4.", "Text of part four."))
    _agent(lab, w, "An extra file, changed.\n", path="extra.tex", turn="t2")
    (held,), (gone,) = _open(lab.owner, w.page), _open(lab.owner, extra)
    note = agent_changes.record(lab.ws, account=lab.user, source="chat", token_id="", agent={}, tool="edit_block",
                                action={"kind": "edit", "block_id": "aNote12345", "page_id": w.page,
                                        "revert": {"before": "a", "after": "b"}}, kept=False)
    r = lab.owner.post(f"/api/workspaces/{lab.ws}/backups/{snap.json()['name']}/restore")
    assert r.status_code == 200, r.text
    assert agent_changes.states(lab.ws, [note, held["id"], gone["id"]]) == {
        note: "kept", held["id"]: "open", gone["id"]: "kept"}, "the note's and the gone page's kept, the file's open"
