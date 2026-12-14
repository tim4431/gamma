"""External saves through the real work folder, sync and review routes."""
from types import SimpleNamespace

from gamma import agent_changes, file_changes, folder_links, page_reading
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
    assert lab.editor.put("/api/prefs/ai-review", json={"value": True}).is_success
    try:
        assert _save(lab, w, "before\n") == []
        assert lab.owner.put("/api/prefs/ai-review", json={"value": True}).is_success
        (row,) = _save(lab, w, "after\n")
        assert (row["source"], row["agent"], row["author"]) == ("external", {}, "")
        assert row["revert"]["before"] == "before\n" and row["revert"]["turns"] == []
        assert lab.owner.patch(f"/api/folder-links/{w.id}", json={"external_review": "off"}).is_success
        assert _open(lab.owner, w.page) == [row]
        assert _save(lab, w, "off\n") == []
        assert store.review_base(w.id, w.page) is None
    finally:
        for who in (lab.owner, lab.editor):
            who.put("/api/prefs/ai-review", json={"value": False})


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
    page_reading.set_reading(lab.ws, lab.user, w.page, True)
    _decide(lab.owner, row["id"], "undo", 403)
    assert agent_changes.keep(lab.ws, [row["id"]], by=lab.user) == []
    page_reading.set_reading(lab.ws, lab.user, w.page, False)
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
