"""An agent's changes to a work folder's text files, reviewed as the
notes' are (gamma/file_hunks.py, docs/dev/ai.md "Reviewing changes"): the
pure parts. The lines and the hunks between two versions; where a hunk
stands in a later version, one place or none; a later turn folded into an
account's suggestion, joining, splitting and putting back, another
author's taken as it stood, one beside it left where it moved, one a hand
write put back closed undone, a person's typing apart from their agent's;
a page's suggestions measured on a new version and closed when their
lines no longer stand, a version nothing measures on stamped; a context
cut before a long line, and line ends kept by a decision and by the
editor. The journal and the settle on disk are test_file_changes_disk.py's,
the decisions on disk test_file_decisions.py's."""

from gamma import file_changes, file_hunks
from gamma.agent_changes import KEPT, UNDONE
from gamma.documents.text import split_lines
from gamma.file_hunks import (Author, Fold, Hunk, Text, fits, folded, hunks, lines_of, place, records, restored,
                              settled, with_ends)


def _text(*lines: str, hash: str = "v") -> Text:
    return Text.of("".join(f"{line}\n" for line in lines), hash)


def _recs(old: str, new: str, hash: str = "v2") -> list[dict]:
    a, b = lines_of(old), lines_of(new)
    return records(a, b, hunks(a, b), path="main.tex", hash=hash)


def _row(row_id: str, rec: dict, account: str = "alice", at: str = "2026-12-06T10:00:00.000000Z",
         source: str = "computer") -> dict:
    return {"id": row_id, "account": account, "source": source, "at": at, "revert": rec}


TEN = "".join(f"line {n}\n" for n in range(1, 11))


# --- lines and hunks ----------------------------------------------------------------------

def test_lines_keep_every_byte_and_count_as_the_viewer_numbers_them():
    for text in ("", "a", "a\n", "a\r\nb\rc\n", "\n\n", "a\r\n\r\nb"):
        assert "".join(lines_of(text)) == text
        assert len(lines_of(text)) == len(split_lines(text) if text else [])
    assert lines_of("a\r\nb\rc") == ["a\r\n", "b\r", "c"]


def test_line_ends_alone_are_no_change_but_a_last_line_gaining_one_is():
    assert hunks(lines_of("a\r\nb\r\n"), lines_of("a\nb\n")) == []
    assert hunks(lines_of("a\nb"), lines_of("a\nb\n")) == [Hunk(1, 2, 1, 2)]


def test_each_changed_run_is_a_hunk_with_its_context_cut_at_its_neighbours():
    new = TEN.replace("line 2\n", "line two\n").replace("line 5\n", "line five\n")
    found = hunks(lines_of(TEN), lines_of(new))
    assert found == [Hunk(1, 2, 1, 2), Hunk(4, 5, 4, 5)]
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
    monkeypatch.setattr(file_hunks, "MAX_HUNKS", 3)
    old = "".join(f"{n}\n" for n in range(20))
    new = "".join(f"{n}{'!' if n % 3 == 0 else ''}\n" for n in range(20))
    assert hunks(lines_of(old), lines_of(new)) == [Hunk(0, 19, 0, 19)]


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


def test_of_two_copies_with_their_context_the_nearer_is_the_place_and_two_as_near_none():
    block = "begin\nx = 1\nend\n"
    (rec,) = _recs(block, "begin\nx = 2\nend\n")
    assert place(Text.of("begin\nx = 2\nend\n" * 2, "v3"), rec) == 1, "the copy at its own line"
    assert place(Text.of("top\nbegin\nx = 2\nend\n" * 2, "v3"), {**rec, "line": 5}) is None, "two as near"


def test_of_places_the_context_allows_the_one_it_matches_most_is_the_place():
    # a deletion after a blank line: its context above was cut to that line by a neighbour
    paras = "First para.\n\nKeep one.\nKeep two.\n\nSecond para.\n\nThird para.\n"
    gone = {"hash": "v1", "line": 3, "before": "Delete me.\n", "after": "", "above": "\n",
            "below": "Keep one.\nKeep two.\n\n"}
    edited = paras.replace("Keep two.", "Keep 2.")      # the person edits a line below the seam
    assert place(Text.of(edited, "v2"), gone) == 2, "the seam whose context matches two lines, not one"
    repeat = "".join(["\\begin{figure}\n", "\\centering\n", "\\end{figure}\n", "Y\n", "W2\n",
                      "\\begin{figure}\n", "\\centering\n", "\\end{figure}\n", "Y\n", "Q\n"])
    x = {"hash": "v1", "line": 4, "before": "X\n", "after": "",
         "above": "\\begin{figure}\n\\centering\n\\end{figure}\n", "below": "Y\nW\n\\begin{figure}\n"}
    assert place(Text.of(repeat, "v2"), x) == 3, "as many lines match at two seams: the one at its line"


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
BY = Author.turn(file_changes.Turn("alice", TURN2["agent"], "t2", "c1", True))


def _first(old: str, new: str) -> dict:
    """The suggestion a first turn left, on version v1 of ``new``, with its turn."""
    (rec,) = _recs(old, new, hash="v1")
    return {**rec, "turns": [{"turn": "t1", "conversation": "c1"}]}


def test_a_later_turn_extends_the_suggestion_it_changes_again():
    v1 = TEN.replace("line 5\n", "line five\n")
    rows = [_row("r1", _first(TEN, v1))]
    v2 = v1.replace("line five\n", "line FIVE\n")
    fold = folded(Text.of(v1, "v1"), lines_of(v2), rows, by=BY, path="main.tex", hash="v2")
    ((row_id, rec),) = fold.rows
    assert row_id == "r1" and (rec["before"], rec["after"]) == ("line 5\n", "line FIVE\n"), "from before the first"
    assert [t["turn"] for t in rec["turns"]] == ["t1", "t2"]
    assert fold.dropped == [] and fold.kept == []


def test_a_suggestion_the_turn_left_alone_is_not_written_and_one_it_put_back_is_dropped():
    v1 = TEN.replace("line 2\n", "line two\n")
    rows = [_row("r1", _first(TEN, v1))]
    elsewhere = v1.replace("line 9\n", "line nine\n")
    fold = folded(Text.of(v1, "v1"), lines_of(elsewhere), rows, by=BY, path="main.tex", hash="v2")
    ((row_id, rec),) = fold.rows
    assert row_id is None and rec["after"] == "line nine\n" and rec["turns"] == [TURN2]
    assert fold.dropped == []
    back = folded(Text.of(v1, "v1"), lines_of(TEN), rows, by=BY, path="main.tex", hash="v2")
    assert back.rows == [] and back.dropped == ["r1"]


def test_a_change_joining_two_suggestions_keeps_the_oldest_and_splitting_one_keeps_its_first_part():
    v1 = TEN.replace("line 4\n", "line four\n").replace("line 6\n", "line six\n")
    a, b = _recs(TEN, v1, hash="v1")
    rows = [_row("r1", a, at="2026-12-06T10:00:00.000001Z"), _row("r0", b, at="2026-12-06T10:00:00.000000Z")]
    joined = v1.replace("line 5\n", "line five\n")
    fold = folded(Text.of(v1, "v1"), lines_of(joined), rows, by=BY, path="main.tex", hash="v2")
    ((row_id, rec),) = fold.rows
    assert row_id == "r0" and rec["before"] == "line 4\nline 5\nline 6\n" and fold.dropped == ["r1"]

    whole = TEN.replace("line 4\nline 5\nline 6\n", "four\nfive\nsix\n")
    (one,) = _recs(TEN, whole, hash="v1")
    split = whole.replace("five\n", "line 5\n")
    fold = folded(Text.of(whole, "v1"), lines_of(split), [_row("r1", one)], by=BY, path="main.tex", hash="v2")
    assert [(row_id, rec["after"]) for row_id, rec in fold.rows] == [("r1", "four\n"), (None, "six\n")]


def test_another_accounts_suggestion_a_turn_changes_is_kept_and_the_change_is_its_own():
    v1 = TEN.replace("line 5\n", "line five\n")
    rows = [_row("theirs", _first(TEN, v1), account="bob")]
    v2 = v1.replace("line five\n", "line FIVE\n")
    fold = folded(Text.of(v1, "v1"), lines_of(v2), rows, by=BY, path="main.tex", hash="v2")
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


def test_a_suggestion_stamped_unplaced_on_a_version_nothing_measures_on_and_cleared_on_one_it_does():
    v1 = TEN.replace("line 2\n", "line two\n")
    row = _row("r1", _first(TEN, v1))
    stamped = file_changes.unplaced([row], "big")
    assert stamped["r1"]["unplaced"] == "big" and stamped["r1"]["hash"] == "v1", "its place kept"
    assert file_changes.unplaced([{**row, "revert": stamped["r1"]}], "big") == {}, "stamped once"
    measured, _ = settled(Text.of("top\n" + v1, "v3"), [{**row, "revert": stamped["r1"]}])
    assert "unplaced" not in measured["r1"] and measured["r1"]["line"] == 3


# --- other authors' rows -------------------------------------------------------------------

EXTERNAL = Author.external()


def _external(old: str, new: str, rows: list[dict], hash: str = "v2") -> Fold:
    return folded(Text.of(old, "v1"), lines_of(new), rows, by=EXTERNAL, path="main.tex", hash=hash)


def test_a_change_beside_another_authors_row_leaves_it_open_where_it_moved():
    v1 = TEN.replace("line 4\n", "line four\n")
    codex = _row("codex", _first(TEN, v1))
    below = _external(v1, v1.replace("line four\n", "line four\nmine\n"), [codex])
    assert below.kept == [] and below.moved == {"codex": (3, 4)}
    assert [rec["before"] for _, rec in below.rows] == [""]
    above = _external(v1, v1.replace("line four\n", "mine\nline four\n"), [codex])
    assert above.kept == [] and above.moved == {"codex": (4, 5)}, "pushed down by the line put above it"
    gone = TEN.replace("line 4\n", "")
    deletion = _row("codex", _first(TEN, gone))
    next_line = _external(gone, gone.replace("line 5\n", "line five\n"), [deletion])
    assert next_line.kept == [] and next_line.moved == {"codex": (3, 3)}, "a seam beside an edit stands"


def test_a_change_over_another_authors_row_takes_it_and_two_deletions_at_one_seam_meet():
    v1 = TEN.replace("line 4\n", "line four\n")
    over = _external(v1, v1.replace("line four\n", "line 4, mine\n"), [_row("codex", _first(TEN, v1))])
    ((row_id, rec),) = over.rows
    assert over.kept == ["codex"] and row_id is None and rec["before"] == "line four\n"
    gone = TEN.replace("line 4\n", "")
    both = _external(gone, gone.replace("line 3\n", ""), [_row("codex", _first(TEN, gone))])
    assert both.kept == ["codex"], "else the two would be seams at one place, put back in either order"


def test_a_hand_write_that_puts_another_authors_row_back_closes_it_undone():
    v1 = TEN.replace("line 5\n", "line five\n")
    codex = _row("codex", _first(TEN, v1))
    back = _external(v1, TEN, [codex])
    assert (back.rows, back.kept, back.undone) == ([], [], ["codex"])
    with_edit = _external(v1, TEN.replace("line 6\n", "line six\n"), [codex])
    assert with_edit.undone == ["codex"] and with_edit.kept == []
    assert [(rec["before"], rec["after"]) for _, rec in with_edit.rows] == [("line 6\n", "line six\n")], \
        "the edit beside the revert alone"
    by_turn = folded(Text.of(v1, "v1"), lines_of(TEN), [_row("ext", _first(TEN, v1), account="", source="external")],
                     by=BY, path="main.tex", hash="v2")
    assert by_turn.kept == ["ext"] and by_turn.undone == [] and len(by_turn.rows) == 1, "a turn's revert is its own"


def test_a_hand_write_that_only_changes_line_ends_keeps_its_rows_id():
    v1 = TEN.replace("line 1\n", "line one\n")
    (rec,) = _recs(TEN, v1, hash="v1")
    ext = _row("ext", {**rec, "turns": []}, account="", source="external")
    crlf = v1.replace("\n", "\r\n")
    fold = _external(v1, crlf, [ext])
    ((row_id, new),) = fold.rows
    assert row_id == "ext" and new["after"] == "line one\r\n" and new["before"] == "line 1\r\n"
    assert fold.dropped == [] and new["turns"] == []


def test_a_persons_typing_never_joins_their_agents_row_and_in_editing_makes_none():
    v1 = TEN.replace("line 5\n", "line five (Codex)\n")
    codex = _row("codex", _first(TEN, v1))
    typed = v1.replace("line five (Codex)\n", "line five, typed\n")
    person = Author.person("alice", True)
    fold = folded(Text.of(v1, "v1"), lines_of(typed), [codex], by=person, path="main.tex", hash="v2")
    ((row_id, rec),) = fold.rows
    assert fold.kept == ["codex"] and row_id is None and rec["before"] == "line five (Codex)\n"
    assert "turns" not in rec, "a person's record names no turn"
    mine = _row("mine", rec, source="person")
    again = folded(Text.of(typed, "v2"), lines_of(typed.replace("typed", "typed again")), [mine], by=person,
                   path="main.tex", hash="v3")
    ((new_id, rec2),) = again.rows
    assert new_id is None and again.dropped == ["mine"] and rec2["before"] == "line five (Codex)\n", \
        "a changed suggestion of a person's gets a new id"
    editing = Author.person("alice", False)
    over = folded(Text.of(v1, "v1"), lines_of(typed), [codex], by=editing, path="main.tex", hash="v2")
    assert (over.rows, over.kept) == ([], ["codex"])
    back = folded(Text.of(v1, "v1"), lines_of(TEN), [codex], by=editing, path="main.tex", hash="v2")
    assert (back.rows, back.undone) == ([], ["codex"])


# --- limits and line ends ------------------------------------------------------------------

def test_a_long_line_beside_a_hunk_cuts_its_context_and_keeps_it_in_the_journal(monkeypatch):
    monkeypatch.setattr(file_hunks, "LINE_MAX", 20)
    long = "x" * 30 + "\n"
    old = f"a\n{long}b\nc\nd\ne\n"
    (rec,) = _recs(old, old.replace("c\n", "C\n"))
    assert (rec["above"], rec["below"]) == ("b\n", "d\ne\n"), "stops before the long line"
    assert fits(rec)
    (wide,) = _recs(old, old.replace("c\n", long))
    assert not fits(wide), "a long line of its own lines does not fit"


def test_a_reject_writes_the_line_ends_the_file_uses_now():
    lines = lines_of("a\r\nB\r\nc\r\n")
    assert restored(lines, 1, 2, "B\n", "b\nb2\n") == "b\r\nb2\r\n"
    assert restored(lines, 1, 1, "", "new\n") == "new\r\n", "an empty span: the line above's end"
    assert restored(lines_of("a\nB"), 1, 2, "B", "b") == "b", "a last line without an end gains none"
    same = lines_of("a\nB\r\nc\n")
    assert restored(same, 1, 2, "B\r\n", "b\n") == "b\n", "lines still as recorded: as recorded"


def test_a_side_recorded_at_a_files_end_without_a_newline_gains_one_where_lines_follow_it_now():
    old, new = lines_of("a\nb"), lines_of("a\nb\nc\n")
    (rec,) = records(old, new, hunks(old, new), path="f", hash="h")
    assert (rec["before"], rec["after"]) == ("b", "b\nc\n")
    now = lines_of("a\nb\nc\nd\n")   # a line added below the hunk since
    put = restored(now, 1, 3, rec["after"], rec["before"])
    assert "".join([*now[:1], put, *now[3:]]) == "a\nb\nd\n", "b is not joined to d"
    crlf = lines_of("a\r\nB\r\nc\r\nd\r\n")
    assert restored(crlf, 1, 3, "b\nc\n", "b") == "b\r\n", "the end the lines there use"


def test_the_text_editor_keeps_the_files_line_ends():
    assert with_ends(lines_of("a\r\nb\r\n"), "a\nB\nnew\n") == "a\r\nB\r\nnew\r\n"
    assert with_ends(lines_of("a\r\nb\r\n"), "a\nb") == "a\r\nb", "no final newline: as the editor has it"
    mixed = lines_of("a\r\nb\nc\r\nd\r\n")
    assert with_ends(mixed, "a\nb\nC\nd\n") == "a\r\nb\nC\r\nd\r\n", "unchanged lines verbatim"
