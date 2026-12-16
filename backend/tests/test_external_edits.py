"""External saves through the real work folder, sync and review routes:
the folder's mode, repeated saves, decisions and the folder's list, a
turn and a save interleaved (a change beside another author's suggestion
leaves it, one over it takes it, a hand write that puts it back closes it
undone, a save a round took while an agent worked), line ends rewritten,
a save that cannot be a suggestion, a round on a stale version, and the
folder's recently decided edits."""
import logging
from types import SimpleNamespace

import pytest

from gamma import agent_changes, external_edits, file_changes, file_hunks, folder_links, page_reading
from gamma.db import page_now
from gamma.local_agents import runner
from gamma.vault import store
from test_file_changes_disk import MAIN, STAMP, _agent, _decide, _open, _text, lab  # noqa: F401
from test_local_agents_runner import disk  # noqa: F401
from test_vault_routes import _page_of, _put, _sync, _vault


def _folder(lab, disk, mode="always", **files):
    root = disk.root / "project"
    options = {"external_review": mode} if mode else {}
    link = _vault(lab.owner, root, {".gammaignore": "!*\n", "main.tex": MAIN, **files}, **options)
    return SimpleNamespace(root=root, id=link["id"], link=link, page=_page_of(link, "main.tex"))


def _save(lab, w, text, path="main.tex"):
    _put(w.root / path, text, age=1)
    status = _sync(lab.owner, w.id)
    assert not status["last_error"] and not status["kept"], status
    return _open(lab.owner, _page_of(w.link, path))


def _folder_rows(who, w):
    r = who.get("/api/ai/changes", params={"folder_id": w.link["folder_id"]})
    assert r.status_code == 200, r.text
    return r.json()["changes"]


def test_default_follows_the_maker_and_baselines_advance_in_editing(lab, disk):
    w = _folder(lab, disk, mode=None)
    assert w.link["external_review"] == "reviewing"
    assert _open(lab.owner, w.page) == []
    assert lab.editor.put("/api/prefs/file-review", json={"value": True}).is_success
    try:
        assert _save(lab, w, "before\n") == []
        assert lab.owner.put("/api/prefs/file-review", json={"value": True}).is_success
        (row,) = _save(lab, w, "after\n")
        assert (row["source"], row["agent"], row["author"]) == ("external", {}, "")
        assert row["revert"]["before"] == "before\n" and row["revert"]["turns"] == []
        assert lab.owner.patch(f"/api/folder-links/{w.id}", json={"external_review": "off"}).is_success
        assert _open(lab.owner, w.page) == [row]
        assert _save(lab, w, "off\n") == []
        assert store.review_base(w.id, w.page) is None
    finally:
        for who in (lab.owner, lab.editor):
            who.put("/api/prefs/file-review", json={"value": False})


@pytest.mark.parametrize("key, path", [("ai-review", "notes.md"), ("file-review", "main.tex")])
def test_while_reviewing_follows_the_makers_mode_for_each_edit_in_one_round(lab, disk, key, path):
    w = _folder(lab, disk, mode="reviewing", **{"notes.md": "The first draft.\n"})
    assert lab.owner.put(f"/api/prefs/{key}", json={"value": True}).is_success
    try:
        _put(w.root / "notes.md", "The second draft.\n")
        _put(w.root / "main.tex", MAIN.replace("part 1.", "part one."))
        status = _sync(lab.owner, w.id)
        assert not status["last_error"] and not status["kept"], status
        assert [r["path"] for r in _folder_rows(lab.owner, w)] == [path]
    finally:
        lab.owner.put(f"/api/prefs/{key}", json={"value": False})


def test_repeat_saves_revert_and_old_decisions_cannot_touch_new_content(lab, disk):
    w = _folder(lab, disk)
    first = MAIN.replace("part 1.", "part I.")
    second = MAIN.replace("part 1.", "part one.")
    (old,) = _save(lab, w, first)
    (current,) = _save(lab, w, second)
    assert current["id"] != old["id"]
    assert current["revert"]["before"] == "Text of part 1.\n"
    _decide(lab.owner, old["id"], "undo", 404)
    assert _text(w) == second
    assert _save(lab, w, MAIN) == []
    (row,) = _save(lab, w, first)
    _decide(lab.editor, row["id"], "keep")
    result = lab.owner.post(f"/api/ai/changes/{row['id']}", json={"decision": "undo", "open_only": True})
    assert result.json()["noop"] and _text(w) == first
    (row,) = _save(lab, w, second)
    assert row["revert"]["before"] == "Text of part I.\n"
    _decide(lab.editor, row["id"], "undo")
    assert _text(w) == first and store.history(w.id, "main.tex")[0]["data"].decode() == second
    _sync(lab.owner, w.id)
    assert _open(lab.owner, w.page) == []
    _decide(lab.editor, row["id"], "redo")
    _sync(lab.owner, w.id)
    assert _text(w) == second and _open(lab.owner, w.page) == []


def test_folder_shows_only_external_rows_and_decisions_respect_reading_and_unsynced_saves(lab, disk):
    w = _folder(lab, disk, **{"sub/test.tex": "test\n"})
    _agent(lab, w, MAIN.replace("part 1.", "part one."))
    _sync(lab.owner, w.id)
    original = _text(w)
    both = original.replace("part 5.", "part five.")
    rows = _save(lab, w, both)
    assert sorted(r["source"] for r in rows) == ["computer", "external"]
    row = next(r for r in rows if r["source"] == "external")
    (sub,) = _save(lab, w, "test revised\n", "sub/test.tex")
    assert [(r["path"], r["id"]) for r in _folder_rows(lab.editor, w)] == [
        ("main.tex", row["id"]), ("sub/test.tex", sub["id"])]
    assert _folder_rows(lab.viewer, w) == []
    page_reading.set_reading(lab.ws, lab.user, w.page, True, surface="file")
    _decide(lab.owner, row["id"], "undo", 403)
    assert agent_changes.keep(lab.ws, [row["id"]], by=lab.user) == ([], "")
    page_reading.set_reading(lab.ws, lab.user, w.page, False, surface="file")
    later = both.replace("part 3.", "part three.")
    _put(w.root / "main.tex", later, age=1)
    assert _decide(lab.owner, row["id"], "undo", 409)["conflict"] == "file_changed"
    assert _text(w) == later
    _sync(lab.owner, w.id)
    _decide(lab.owner, row["id"], "undo")
    assert _text(w) == original.replace("part 3.", "part three.")


def test_no_intermediate_agent_diff_or_echo_after_sync(lab, disk, monkeypatch):
    w = _folder(lab, disk)
    copy = file_changes.checkpoint(lab.ws, folder_links.get_link(w.id), w.root)
    with monkeypatch.context() as m:
        m.setattr(runner, "at_work", lambda ids: {w.id: {}})
        assert not _save(lab, w, "agent working\n")
        _put(w.root / "main.tex", "agent done\n")
        file_changes.journal(lab.ws, copy, file_changes.Turn(lab.user, STAMP, "t", "c", True))
    _sync(lab.owner, w.id)
    (row,) = _open(lab.owner, w.page)
    assert row["source"] == "computer"
    (save,) = _save(lab, w, "external\n")
    assert save["source"] == "external" and save["revert"]["before"] == "agent done\n"


def test_skips_import_build_and_oversize_then_starts_from_first_eligible_version(lab, disk):
    w = _folder(lab, disk, **{"build.log": "text\n", "bad.tex": b"\xff\xfe", ".env": "hi\n"})
    for path in ("build.log", "bad.tex", ".env"):
        assert store.review_base(w.id, _page_of(w.link, path)) is None
    assert not _save(lab, w, "changed\n", "build.log")
    assert not _save(lab, w, "new file\n", "new.tex")
    assert not _save(lab, w, b"1" * (file_changes.FILE_MAX + 1))
    assert not _save(lab, w, "small again\n")
    (row,) = _save(lab, w, "now eligible\n")
    assert row["revert"]["before"] == "small again\n"


def test_markdown_uses_note_suggestions_and_the_normal_pull(lab, disk):
    w = _folder(lab, disk, **{"notes.md": "The first draft.\n"})
    (row,) = _save(lab, w, "The second draft.\n", "notes.md")
    assert row["kind"] == "edit" and row["source"] == "external" and not row["author"]
    (new,) = _save(lab, w, "The final draft.\n", "notes.md")
    assert new["id"] != row["id"] and new["revert"]["before"] == "The first draft."
    assert _folder_rows(lab.owner, w)[0]["path"] == "notes.md"
    _decide(lab.owner, new["id"], "undo")
    _sync(lab.owner, w.id)
    assert _text(w, "notes.md").strip() == "The first draft."
    assert not _open(lab.owner, new["page_id"])


def test_external_save_before_agent_start_takes_its_own_credit(lab, disk):
    w = _folder(lab, disk)
    before = MAIN.replace("part 1.", "the opening.")
    _put(w.root / "main.tex", before)
    _agent(lab, w, before.replace("part 5.", "the conclusion."))
    _sync(lab.owner, w.id)
    outside, agent = _open(lab.owner, w.page)
    assert (outside["source"], agent["source"]) == ("external", "computer")
    assert [r["id"] for r in _folder_rows(lab.owner, w)] == [outside["id"]]
    _decide(lab.editor, outside["id"], "undo")
    assert _text(w) == MAIN.replace("part 5.", "the conclusion.")


def test_untracking_clears_snapshot_and_reselecting_starts_a_fresh_one(lab, disk):
    w = _folder(lab, disk, **{"other.tex": "other\n"})
    _put(w.root / ".gammaignore", "!*\nmain.tex\n")
    _sync(lab.owner, w.id, confirm=1)
    assert store.review_base(w.id, w.page) is None
    _put(w.root / ".gammaignore", "!*\n")
    _sync(lab.owner, w.id)
    assert store.review_base(w.id, w.page) == MAIN.encode()
    assert not _folder_rows(lab.owner, w)
    assert _save(lab, w, "tracked again\n")


def test_reject_all_multiple_hunks_preserves_independent_save_and_later_accepted_version(lab, disk):
    w = _folder(lab, disk)
    edited = MAIN.replace("part 1.", "the opening.").replace("part 5.", "the conclusion.")
    first, second = _save(lab, w, edited)
    _decide(lab.editor, first["id"], "keep")
    next_save = edited.replace("part 2.", "my second part.")
    (a, b) = _save(lab, w, next_save)
    assert a["id"] == second["id"] and b["revert"]["before"] == "Text of part 2.\n"
    for row in (b, a):
        _decide(lab.owner, row["id"], "undo")
    _sync(lab.owner, w.id)
    assert _text(w) == MAIN.replace("part 1.", "the opening.")
    assert not _open(lab.owner, w.page)
    history = store.history(w.id, "main.tex")
    assert [entry["data"].decode() for entry in history] == [edited, next_save]


def test_sync_revisits_a_save_outside_the_active_agents_copy(lab, disk, monkeypatch):
    w = _folder(lab, disk)
    with monkeypatch.context() as m:
        m.setattr(runner, "at_work", lambda ids: {w.id: {}})
        _put(w.root / "main.tex", "not in the turn's copy\n", age=60)
        _sync(lab.owner, w.id)
        assert not _open(lab.owner, w.page)
    _sync(lab.owner, w.id)
    (row,) = _open(lab.owner, w.page)
    assert row["source"] == "external"
    _decide(lab.owner, row["id"], "undo")
    assert _text(w) == MAIN


def _state(lab, change_id):
    return agent_changes.states(lab.ws, [change_id]).get(change_id)


def test_a_save_beside_another_authors_suggestion_leaves_it_open(lab, disk):
    w = _folder(lab, disk)
    edited = MAIN.replace("Text of part 2.", "Text of part two.")
    (card,) = _agent(lab, w, edited)
    (codex,) = card["ids"]
    _sync(lab.owner, w.id)
    rows = _save(lab, w, edited.replace("Text of part two.\n", "Text of part two.\n% a note of mine\n"))
    assert _state(lab, codex) == "open" and [r["source"] for r in rows] == ["computer", "external"]
    _save(lab, w, edited.replace("Text of part two.\n", "% above\nText of part two.\n% a note of mine\n"))
    assert _state(lab, codex) == "open", "a line put right above it"
    for row in sorted(_open(lab.owner, w.page), key=lambda r: r["at"], reverse=True):
        _decide(lab.owner, row["id"], "undo")
    assert _text(w) == MAIN


def test_a_turn_beside_an_external_suggestion_or_its_deletion_leaves_it_open(lab, disk):
    w = _folder(lab, disk, **{"other.tex": MAIN})
    saved = MAIN.replace("Text of part 2.", "Text of part two.")
    (ext,) = _save(lab, w, saved)
    _agent(lab, w, saved.replace("Text of part two.\n", "Text of part two.\n% added by codex\n"))
    assert _state(lab, ext["id"]) == "open"
    assert [r["id"] for r in _folder_rows(lab.owner, w)] == [ext["id"]], "still to review"
    page = _page_of(w.link, "other.tex")
    gone = MAIN.replace("\\section{Part 2}\n", "")
    (deletion,) = _save(lab, w, gone, "other.tex")
    _agent(lab, w, gone.replace("Text of part 2.", "Text of part two."), path="other.tex", turn="t2")
    assert _state(lab, deletion["id"]) == "open" and len(_open(lab.owner, page)) == 2


def test_two_deletions_at_one_seam_are_one_decision(lab, disk):
    w = _folder(lab, disk)
    once = MAIN.replace("Text of part 2.\n", "")
    (card,) = _agent(lab, w, once)
    _sync(lab.owner, w.id)
    (ext,) = _save(lab, w, once.replace("\\section{Part 2}\n", ""))
    assert _state(lab, card["ids"][0]) == "kept", "the save reached the agent's seam and took it"
    assert ext["revert"]["before"] == "\\section{Part 2}\n"
    _decide(lab.owner, ext["id"], "undo")
    assert _text(w) == once


@pytest.mark.parametrize("mode", ["off", "always"])
def test_putting_an_agents_line_back_by_hand_closes_it_undone_and_its_next_turn_hears(lab, disk, mode):
    w = _folder(lab, disk, mode=mode)
    _agent(lab, w, MAIN.replace("Text of part 5.", "Text of part five."))
    _sync(lab.owner, w.id)
    (codex,) = _open(lab.owner, w.page)
    since = page_now()
    assert _save(lab, w, MAIN) == [], "no suggestion to put the agent's line back"
    assert _state(lab, codex["id"]) == "undone"
    assert file_changes.undone_since(lab.ws, lab.user, "c1", since) == ["main.tex:10"]


def test_a_revert_by_hand_saved_with_an_edit_beside_it_journals_the_edit_alone(lab, disk):
    w = _folder(lab, disk)
    _agent(lab, w, MAIN.replace("Text of part 5.", "Text of part five."))
    _sync(lab.owner, w.id)
    (codex,) = _open(lab.owner, w.page)
    (row,) = _save(lab, w, MAIN.replace("\\section{Part 6}", "\\section{Part six}"))
    assert _state(lab, codex["id"]) == "undone"
    assert (row["source"], row["revert"]["before"]) == ("external", "\\section{Part 6}\n")


def test_reject_after_an_editor_rewrote_the_line_ends_writes_them_and_keeps_the_id(lab, disk):
    w = _folder(lab, disk)
    (row,) = _save(lab, w, MAIN.replace("part 1.", "part one."))
    (again,) = _save(lab, w, MAIN.replace("part 1.", "part one.").replace("\n", "\r\n"))
    assert again["id"] == row["id"], "line ends alone: a decision made in another tab still applies"
    _decide(lab.owner, row["id"], "undo")
    assert (w.root / "main.tex").read_bytes() == MAIN.replace("\n", "\r\n").encode()


def test_a_save_a_round_took_while_an_agent_worked_is_compared_at_the_next_turn(lab, disk, monkeypatch):
    w = _folder(lab, disk)
    saved = MAIN.replace("Text of part 1.", "Text of part one.")
    with monkeypatch.context() as m:
        m.setattr(runner, "at_work", lambda ids: {w.id: {}})     # an earlier turn at work
        _put(w.root / "main.tex", saved, age=60)
        _sync(lab.owner, w.id)
    _agent(lab, w, saved.replace("Text of part 5.", "Text of part five."))   # the next turn, before any round
    _sync(lab.owner, w.id)
    rows = _open(lab.owner, w.page)
    assert [(r["source"], r["revert"]["after"]) for r in rows] == [
        ("external", "Text of part one.\n"), ("computer", "Text of part five.\n")]


@pytest.mark.parametrize("touched", [True, False])
def test_a_save_before_a_turn_in_editing_is_taken_whether_or_not_the_agent_edits_the_file(lab, disk, touched):
    w = _folder(lab, disk, mode="reviewing")
    saved = MAIN.replace("Text of part 1.", "Text of part one.")
    _put(w.root / "main.tex", saved)      # no round yet; the maker is Editing
    copy = file_changes.checkpoint(lab.ws, folder_links.get_link(w.id), w.root, first=w.page)
    assert lab.owner.put("/api/prefs/file-review", json={"value": True}).is_success
    try:
        if touched:
            _put(w.root / "main.tex", saved.replace("Text of part 6.", "Text of part six."), age=1)
        file_changes.journal(lab.ws, copy, file_changes.Turn(lab.user, STAMP, "t", "c", True))
        _sync(lab.owner, w.id)
        befores = [r["revert"]["before"] for r in _open(lab.owner, w.page)]
        assert befores == (["Text of part 6.\n"] if touched else []), "the save, made in Editing, is taken"
    finally:
        lab.owner.put("/api/prefs/file-review", json={"value": False})


def test_a_deletion_survives_a_change_two_lines_below_from_another_author(lab, disk):
    repeat = "\\begin{figure}\n\\centering\n\\end{figure}\nX\nY\nW\n\\begin{figure}\n\\centering\n\\end{figure}\nY\nQ\n"
    w = _folder(lab, disk, **{"fig.tex": repeat, "fig2.tex": repeat})
    page, page2 = _page_of(w.link, "fig.tex"), _page_of(w.link, "fig2.tex")
    gone = repeat.replace("X\n", "", 1)
    (ext,) = _save(lab, w, gone, "fig.tex")
    _agent(lab, w, gone.replace("W\n", "W2\n"), path="fig.tex")
    assert _state(lab, ext["id"]) == "open" and len(_open(lab.owner, page)) == 2
    _agent(lab, w, gone, path="fig2.tex", turn="t2")
    _sync(lab.owner, w.id)
    (codex,) = _open(lab.owner, page2)
    _save(lab, w, gone.replace("W\n", "W2\n"), "fig2.tex")
    assert _state(lab, codex["id"]) == "open"


def test_a_save_that_cannot_be_a_suggestion_is_logged_with_its_file(lab, disk, caplog):
    w = _folder(lab, disk)
    wide = "% " + "x" * (file_hunks.LINE_MAX + 10) + "\n"
    with caplog.at_level(logging.WARNING, logger="gamma"):
        assert _save(lab, w, MAIN.replace("Text of part 3.\n", wide)) == []
    assert any("main.tex" in r.getMessage() and file_changes.TOO_LARGE in r.getMessage() for r in caplog.records)


@pytest.mark.parametrize("mode", ["off", "always"])
def test_a_round_neither_observes_nor_settles_a_version_the_disk_no_longer_holds(lab, disk, mode):
    w = _folder(lab, disk, mode=mode)
    _agent(lab, w, MAIN.replace("Text of part 2.", "Text of part two."))
    _sync(lab.owner, w.id)
    (agents,) = _open(lab.owner, w.page)
    row = store.files(w.id)["main.tex"]
    _put(w.root / "main.tex", MAIN, age=1)   # the agent's line put back since the round read the file
    assert external_edits.synced(folder_links.get_link(w.id), "main.tex", row, is_text=True, track=True) is False
    assert _open(lab.owner, w.page) == [agents], "the save waits for a round that reads it"


def test_the_folder_lists_its_recently_decided_external_edits_to_undo_or_redo(lab, disk):
    w = _folder(lab, disk)
    first, second = _save(lab, w, MAIN.replace("part 1.", "part one.").replace("part 5.", "part five."))
    assert "state" not in _folder_rows(lab.owner, w)[0], "without decided=1, as before"
    _decide(lab.editor, first["id"], "keep")
    _decide(lab.editor, second["id"], "undo")

    def listed():
        r = lab.owner.get("/api/ai/changes", params={"folder_id": w.link["folder_id"], "decided": 1})
        assert r.status_code == 200, r.text
        return [(c["id"], c["state"]) for c in r.json()["changes"]]

    assert listed() == [(second["id"], "undone"), (first["id"], "kept")], "newest decision first"
    r = lab.owner.get("/api/ai/changes", params={"folder_id": w.link["folder_id"], "decided": 1})
    lines = {c["id"]: c["line"] for c in r.json()["changes"]}
    assert lines == {first["id"]: first["revert"]["line"], second["id"]: second["revert"]["line"]}
    assert lines[first["id"]] != lines[second["id"]], "each says which hunk it is"
    _decide(lab.owner, first["id"], "undo")
    assert listed()[0] == (first["id"], "undone") and _text(w) == MAIN
    assert lab.viewer.get("/api/ai/changes", params={"folder_id": w.link["folder_id"], "decided": 1}
                          ).json()["changes"] == []
