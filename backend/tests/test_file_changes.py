"""An agent's changes to a work folder's text files, reviewed as the
notes' are (gamma/file_changes.py; docs/dev/ai.md "Reviewing changes"): the
pure parts. The lines and the hunks between two versions; where a hunk
stands in a later version, one place or none; a later turn folded into an
account's suggestion, joining, splitting and putting back, another
account's taken as it stood; a page's suggestions measured on a new
version and closed when their lines no longer stand. The journal, the
settle and the decisions on a work folder on disk are
test_file_changes_disk.py's."""

from gamma import file_changes as fc
from gamma.documents.text import split_lines
from gamma.file_changes import KEPT, UNDONE, Text, folded, hunks, lines_of, place, records, settled


def _text(*lines: str, hash: str = "v") -> Text:
    return Text.of("".join(f"{line}\n" for line in lines), hash)


def _recs(old: str, new: str, hash: str = "v2") -> list[dict]:
    a, b = lines_of(old), lines_of(new)
    return records(a, b, hunks(a, b), path="main.tex", hash=hash)


def _row(row_id: str, rec: dict, account: str = "alice", at: str = "2026-12-06T10:00:00.000000Z") -> dict:
    return {"id": row_id, "account": account, "at": at, "revert": rec}


TEN = "".join(f"line {n}\n" for n in range(1, 11))


# --- lines and hunks ----------------------------------------------------------------------

def test_lines_keep_every_byte_and_count_as_the_viewer_numbers_them():
    for text in ("", "a", "a\n", "a\r\nb\rc\n", "\n\n", "a\r\n\r\nb"):
        assert "".join(lines_of(text)) == text
        assert len(lines_of(text)) == len(split_lines(text) if text else [])
    assert lines_of("a\r\nb\rc") == ["a\r\n", "b\r", "c"]


def test_line_ends_alone_are_no_change_but_a_last_line_gaining_one_is():
    assert hunks(lines_of("a\r\nb\r\n"), lines_of("a\nb\n")) == []
    assert hunks(lines_of("a\nb"), lines_of("a\nb\n")) == [fc.Hunk(1, 2, 1, 2)]


def test_each_changed_run_is_a_hunk_with_its_context_cut_at_its_neighbours():
    new = TEN.replace("line 2\n", "line two\n").replace("line 5\n", "line five\n")
    found = hunks(lines_of(TEN), lines_of(new))
    assert found == [fc.Hunk(1, 2, 1, 2), fc.Hunk(4, 5, 4, 5)]
    first, second = _recs(TEN, new)
    assert (first["line"], first["before"], first["after"]) == (2, "line 2\n", "line two\n")
    assert first["above"] == "line 1\n", "the file's start: one line above"
    assert first["below"] == "line 3\nline 4\n", "cut where the next hunk begins"
    assert second["above"] == "line 3\nline 4\n" and second["below"] == "line 6\nline 7\nline 8\n"


def test_an_insertion_at_the_end_and_a_deletion_at_the_start():
    (added,) = _recs("a\nb\n", "a\nb\nc\n")
    assert (added["line"], added["before"], added["after"], added["below"]) == (3, "", "c\n", "")
    (gone,) = _recs("a\nb\nc\n", "b\nc\n")
    assert (gone["line"], gone["before"], gone["after"], gone["above"]) == (1, "a\n", "", "")


def test_past_the_hunk_cap_a_file_is_one_hunk(monkeypatch):
    monkeypatch.setattr(fc, "MAX_HUNKS", 3)
    old = "".join(f"{n}\n" for n in range(20))
    new = "".join(f"{n}{'!' if n % 3 == 0 else ''}\n" for n in range(20))
    assert hunks(lines_of(old), lines_of(new)) == [fc.Hunk(0, 19, 0, 19)]


# --- where a hunk stands -------------------------------------------------------------------

def test_a_hunk_on_its_own_version_is_at_its_line_and_found_again_when_lines_move():
    new = TEN.replace("line 5\n", "line five\n")
    (rec,) = _recs(TEN, new)
    assert place(Text.of(new, "v2"), rec) == 4
    moved = "new top\nnew top 2\n" + new
    assert place(Text.of(moved, "v3"), rec) == 6, "both sides of its context stand two lines down"


def test_one_side_of_the_context_is_enough_and_the_lines_alone_must_stand_once_near():
    (rec,) = _recs(TEN, TEN.replace("line 5\n", "line five\n"))
    above_changed = TEN.replace("line 4\n", "LINE 4\n").replace("line 5\n", "line five\n")
    assert place(Text.of(above_changed, "v3"), rec) == 4
    both_changed = above_changed.replace("line 6\n", "LINE 6\n")
    assert place(Text.of(both_changed, "v3"), rec) == 4, "its lines alone, once near its old line"
    assert place(Text.of(both_changed + "line five\n", "v3"), rec) is None, "twice near: no place"
    assert place(Text.of(TEN, "v3"), rec) is None, "its lines are gone"


def test_two_copies_with_their_context_are_no_place():
    block = "begin\nx = 1\nend\n"
    (rec,) = _recs(block, "begin\nx = 2\nend\n")
    assert place(Text.of("begin\nx = 2\nend\n" * 2, "v3"), rec) is None


def test_an_empty_side_stands_at_the_seam_its_context_holds():
    (gone,) = _recs(TEN, TEN.replace("line 5\n", ""))
    after = TEN.replace("line 5\n", "")
    assert place(Text.of(after, "v2"), gone) == 4
    assert place(Text.of("top\n" + after, "v3"), gone) == 5
    assert place(Text.of(TEN, "v3"), gone, "before") == 4, "the deleted line back where it was"
    (added,) = _recs(TEN, TEN.replace("line 5\n", "line 5\nnew\n"))
    assert place(Text.of(TEN, "v3"), added, "before") == 5, "an insertion's before is the seam it filled"


def test_an_empty_side_of_the_context_is_no_constraint():
    # a deletion right below another suggestion, its context above cut at the neighbour's lines: no file edge
    gone = {"hash": "v1", "line": 6, "before": "line 6\n", "after": "", "above": "", "below": "line 7\nline 8\nline 9\n"}
    assert place(Text.of(TEN.replace("line 6\n", ""), "v2"), gone) == 5
    assert place(Text.of(TEN, "v3"), gone, "before") == 5
    # a whole file emptied: its one seam is an empty file's
    whole = {"hash": "v1", "line": 1, "before": TEN, "after": "", "above": "", "below": ""}
    assert place(Text.of("", "v2"), whole) == 0
    assert place(Text.of("x\n", "v2"), whole) is None


# --- a turn folded in ----------------------------------------------------------------------

TURN2 = {"turn": "t2", "conversation": "c1", "agent": {"id": "computer:x:codex", "name": "Codex"}}


def _first(old: str, new: str) -> dict:
    """The suggestion a first turn left, on version v1 of ``new``, with its turn."""
    (rec,) = _recs(old, new, hash="v1")
    return {**rec, "turns": [{"turn": "t1", "conversation": "c1"}]}


def test_a_later_turn_extends_the_suggestion_it_changes_again():
    v1 = TEN.replace("line 5\n", "line five\n")
    rows = [_row("r1", _first(TEN, v1))]
    v2 = v1.replace("line five\n", "line FIVE\n")
    fold = folded(Text.of(v1, "v1"), lines_of(v2), rows, account="alice", path="main.tex", hash="v2", turn=TURN2)
    ((row_id, rec),) = fold.rows
    assert row_id == "r1" and (rec["before"], rec["after"]) == ("line 5\n", "line FIVE\n"), "from before the first"
    assert [t["turn"] for t in rec["turns"]] == ["t1", "t2"]
    assert fold.dropped == [] and fold.kept == []


def test_a_suggestion_the_turn_left_alone_is_not_written_and_one_it_put_back_is_dropped():
    v1 = TEN.replace("line 2\n", "line two\n")
    rows = [_row("r1", _first(TEN, v1))]
    elsewhere = v1.replace("line 9\n", "line nine\n")
    fold = folded(Text.of(v1, "v1"), lines_of(elsewhere), rows, account="alice", path="main.tex", hash="v2",
                  turn=TURN2)
    ((row_id, rec),) = fold.rows
    assert row_id is None and rec["after"] == "line nine\n" and rec["turns"] == [TURN2]
    assert fold.dropped == []
    back = folded(Text.of(v1, "v1"), lines_of(TEN), rows, account="alice", path="main.tex", hash="v2", turn=TURN2)
    assert back.rows == [] and back.dropped == ["r1"]


def test_a_change_joining_two_suggestions_keeps_the_oldest_and_splitting_one_keeps_its_first_part():
    v1 = TEN.replace("line 4\n", "line four\n").replace("line 6\n", "line six\n")
    a, b = _recs(TEN, v1, hash="v1")
    rows = [_row("r1", a, at="2026-12-06T10:00:00.000001Z"), _row("r0", b, at="2026-12-06T10:00:00.000000Z")]
    joined = v1.replace("line 5\n", "line five\n")
    fold = folded(Text.of(v1, "v1"), lines_of(joined), rows, account="alice", path="main.tex", hash="v2", turn=TURN2)
    ((row_id, rec),) = fold.rows
    assert row_id == "r0" and rec["before"] == "line 4\nline 5\nline 6\n" and fold.dropped == ["r1"]

    whole = TEN.replace("line 4\nline 5\nline 6\n", "four\nfive\nsix\n")
    (one,) = _recs(TEN, whole, hash="v1")
    split = whole.replace("five\n", "line 5\n")
    fold = folded(Text.of(whole, "v1"), lines_of(split), [_row("r1", one)], account="alice", path="main.tex",
                  hash="v2", turn=TURN2)
    assert [(row_id, rec["after"]) for row_id, rec in fold.rows] == [("r1", "four\n"), (None, "six\n")]


def test_another_accounts_suggestion_a_turn_changes_is_kept_and_the_change_is_its_own():
    v1 = TEN.replace("line 5\n", "line five\n")
    rows = [_row("theirs", _first(TEN, v1), account="bob")]
    v2 = v1.replace("line five\n", "line FIVE\n")
    fold = folded(Text.of(v1, "v1"), lines_of(v2), rows, account="alice", path="main.tex", hash="v2", turn=TURN2)
    ((row_id, rec),) = fold.rows
    assert row_id is None and (rec["before"], rec["after"]) == ("line five\n", "line FIVE\n")
    assert fold.kept == ["theirs"] and fold.dropped == []


# --- a page's suggestions on a new version -------------------------------------------------

def test_every_new_version_measures_a_suggestion_even_where_its_line_did_not_move():
    v1 = TEN.replace("line 2\n", "line two\n")
    row = _row("r1", _first(TEN, v1))
    measured, closed = settled(Text.of(v1.replace("line 9\n", "line nine\n"), "v2"), [row])
    assert closed == {} and measured["r1"]["hash"] == "v2" and measured["r1"]["line"] == 2
    measured, _ = settled(Text.of("top\n" + v1, "v2"), [row])
    assert measured["r1"]["line"] == 3
    assert settled(Text.of(v1, "v1"), [row]) == ({}, {}), "on its own version: nothing to write"


def test_a_suggestion_whose_lines_were_edited_closes_kept_and_one_put_back_undone():
    v1 = TEN.replace("line 2\n", "line two\n")
    row = _row("r1", _first(TEN, v1))
    assert settled(Text.of(v1.replace("line two\n", "line 2, mine\n"), "v2"), [row]) == ({}, {"r1": KEPT})
    assert settled(Text.of(TEN, "v2"), [row]) == ({}, {"r1": UNDONE})
    assert settled(Text.of(TEN, "v2"), [row], closing=False) == ({}, {}), "an agent works there: none closes"
