"""An agent's changes to a work folder's text files on a work folder of
this computer (gamma/file_changes.py; docs/dev/ai.md "Reviewing changes"):
a turn's copy and its journal, open rows in Reviewing and kept ones in
Editing, each a hunk measured on the version it left, and what it leaves
out; a page's rows settled by the vault's round when the file changes, not
before it takes the version, and by a turn's end on the version it left;
a hunk beside a long line, a deletion a later turn passes by, a version
nothing measures on, a file the copy left out. Then real turns of the
stand-in Codex: one in Reviewing, its card's files and what its next turn
is told; one Gamma's closing stops, whose change is journaled. Last, a
backup restored over the workspace. The decisions on these rows are
test_file_decisions.py's, the pure parts test_file_hunks.py's."""

import json
from types import SimpleNamespace

import pytest

from conftest import account_of, login, make_user
from fake_agents import requests_in, script_agent
from gamma import agent_changes, file_changes, file_hunks, folder_links, workspaces
from gamma.db import connect_pages_db
from gamma.local_agents import runner, store
from gamma.storage import content_digest
from gamma.vault import store as vault_store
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


def _copy(lab, w) -> file_changes.Copy:
    return file_changes.checkpoint(lab.ws, folder_links.get_link(w.id), w.root, first=w.page)


def _turn(lab, w, writes, *, reviewing=True, turn="t1", copy=None):
    """A turn's copy of the folder (``copy``, else taken now), ``writes``
    ({path: text or bytes}) written as its agent would, and the turn's
    journal: what its card keeps."""
    copy = copy or _copy(lab, w)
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


def _decide(who, change_id, decision, status=200, **options) -> dict:
    r = who.post(f"/api/ai/changes/{change_id}", json={"decision": decision, **options})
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


def test_what_a_turn_changed_that_is_not_journaled(lab, disk, monkeypatch):
    w = _work(lab, disk, **{"notes.txt": "untracked\n", "big.tex": "x" * (file_changes.FILE_MAX + 1) + "\n",
                            "wide.tex": "short\n", "latin.tex": b"caf\xe9\n"})
    monkeypatch.setattr(file_hunks, "LINE_MAX", 40)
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
    kept = _decide(lab.owner, row["id"], "keep")
    assert kept["state"] == "kept", "Accept reads no file"
    assert _decide(lab.owner, row["id"], "reopen", stamp=kept["stamp"])["state"] == "open"
    assert _open(lab.owner, w.page) == [again] and _text(w) == big


def test_a_file_left_out_of_the_copy_that_the_agent_changed_is_the_turns(lab, disk, monkeypatch):
    w = _work(lab, disk)
    lab.owner.patch(f"/api/folder-links/{w.id}", json={"external_review": "always"})
    monkeypatch.setattr(file_changes, "COPY_MAX", 0)
    copy = _copy(lab, w)
    assert (list(copy.skipped), copy.files) == (["main.tex"], {}), "left out: past the copy's bytes"
    edited = MAIN.replace("Text of part 4.", "Text of part four.")
    (card,) = _turn(lab, w, {"main.tex": edited}, reviewing=False, copy=copy)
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
