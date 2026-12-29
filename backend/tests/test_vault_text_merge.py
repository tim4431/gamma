"""Stored text files. The two choices mirror frontend/tests/textEdit.test.mjs,
and the line diff under them is the editor's: tests/shared/lineruns.json,
which this module writes (``python -m tests.test_vault_text_merge`` in
backend/) and checks."""

import json
import random
from pathlib import Path

import pytest

from gamma.vault.text_merge import _runs, merge3, plan_merge

LINE_RUNS = Path(__file__).resolve().parents[2] / "tests" / "shared" / "lineruns.json"


@pytest.mark.parametrize("base,disk,server,result", [
    (b"a\nb\nc", b"A\nb\nc", b"a\nb\nC", b"A\nb\nC"),
    (b"a\nb\nc", b"A\nb\nc", b"A\nb\nC", b"A\nb\nC"),
    (b"a\nb\nc", b"x\na\nb\nc", b"x\na\nb\nC", b"x\na\nb\nC"),
    (b"a\nb\nc", b"b\nc", b"a\nb\nc\n", b"b\nc\n"),
    (b"", b"hello", b"hello", b"hello"),
    (b"", b"", b"hello", b"hello"),
    (b"a", b"", b"", b""),
    (b"a\r\nb\r\nc", b"A\r\nb\r\nc", b"a\r\nb\r\nC\r\n", b"A\r\nb\r\nC\r\n"),
    (b"a\rb\rc\r", b"a\nb\nC\n", b"A\rb\rc\r", b"A\nb\nC\n"),
    (b"a\rb\r\nc\n", b"A\rb\r\nc\n", b"a\rb\r\nC\n", b"A\rb\r\nC\n"),
    (b"a\nb", b"A\nb", b"\xef\xbb\xbfa\nb", b"\xef\xbb\xbfA\nb"),
])
def test_clean_merge_and_replaying_it(base, disk, server, result):
    assert merge3(base, disk, server) == merge3(base, server, disk) == (result, result)
    assert merge3(base, disk, result) == (result, result)


@pytest.mark.parametrize("base,disk,server", [
    (None, b"one\nkeep\n2", b"1\nkeep\ntwo"),
    (b"", b"left", b"right"),
    (b"ab", b"aXb", b"aYb"),
    (b"beta", b"", b"betas!"),
    (b"1\ns", b"3\ns", b"1\nsx"),
    (b"A\nB\n", b"X\nY\n", b"A\nB\nZ\n"),
    (b"a\na\na", b"aa\na\na", b"aa\na\nxa"),
    (b"a\n" * 6, b"a\n" * 7, b" " + b"a\n" * 7),
    (b"% title\n\n\n\n\nend", b"% title\n\n\n\n\n\nend", b"% new\n\n\n\n\n\nend"),
    # A deletion could align the first side's insertion differently on
    # retry, adding yet another copy of a,c after a lost answer.
    (b"b\na\nc\na\n", b"a\nc\na\nc\na\n", b"b\na\nc\n"),
])
def test_touching_or_ambiguous_changes_keep_both_choices(base, disk, server):
    assert merge3(base, disk, server) == (server, disk)
    assert merge3(base, server, disk) == (disk, server)


def test_conflict_keeps_independent_work_and_survives_either_lost_answer():
    base = b"1\nkeep\n2\nkeep\n3"
    disk = b"new\n1\nkeep\nmine\nkeep\n3"
    server = b"1\nkeep\ntheirs\nkeep\nlast"
    first = b"new\n1\nkeep\ntheirs\nkeep\nlast"
    final = b"new\n1\nkeep\nmine\nkeep\nlast"
    assert merge3(base, disk, server) == (first, final)
    assert merge3(base, disk, first) == (first, final)
    assert merge3(base, disk, final) == (final, final)


def test_a_replacement_among_repeated_lines_never_merges_half_an_edit():
    # With the last line changed too, Myers inserts Y above the first A
    # and deletes the second A. Taking the insertion alone adds a line.
    base = b"A\nA\nkeep\nlast\n"
    disk = b"A\nX\nkeep\nlast\n"
    server = b"Y\nA\nkeep\nonline\n"
    merged = b"A\nX\nkeep\nonline\n"
    assert merge3(base, disk, server) == (server, merged)
    assert merge3(base, server, disk) == (merged, server)
    assert merge3(base, disk, merged) == (merged, merged)


def test_distant_edits_in_a_long_file_stay_separate():
    base = b"".join(b"line %d\n" % i for i in range(30_000))
    disk = base.replace(b"line 10\n", b"top\n").replace(b"line 29000\n", b"bottom\n")
    server = base.replace(b"line 12000\n", b"middle\n")
    both = disk.replace(b"line 12000\n", b"middle\n")
    assert merge3(base, disk, server) == (both, both)


@pytest.mark.parametrize("disk_end,server_end", [(b"\n", b"\r\n"), (b"\r\n", b"\n")])
def test_first_save_advances_only_the_disk_edits_it_contains(disk_end, server_end):
    base = b"1\nkeep\n2\nkeep\n3\n"
    disk = b"\xef\xbb\xbfA\nkeep\nours\nkeep\n3\n".replace(b"\n", disk_end)
    server = b"1\nkeep\ntheirs\nkeep\nC\n".replace(b"\n", server_end)
    plan = plan_merge(base, disk, server)
    assert plan.conflict
    assert plan.checkpoint == disk.replace(b"ours", b"2")
    assert merge3(plan.checkpoint, disk, plan.first) == (plan.first, plan.final)
    assert merge3(plan.checkpoint, disk, plan.first.replace(b"A", b"1")) == (
        plan.first.replace(b"A", b"1"), plan.final.replace(b"A", b"1"))


def test_a_new_alignment_after_the_first_save_cannot_hide_a_conflict():
    base, disk, server = b"a\nb\nb\na\n", b"b\na\nb\na\nb\n", b"b\nb\na\n"
    plan = plan_merge(base, disk, server)
    assert plan.checkpoint is None
    assert (plan.first, plan.final) == (server, disk)


def test_repeated_lines_keep_both_choices_and_replay_the_same_saves():
    rng = random.Random(17)

    def text():
        return b"".join(rng.choices([b"a\n", b"b\n"], k=rng.randint(1, 10)))

    for _ in range(500):
        base, disk, server = text(), text(), text()
        assert merge3(base, disk, server) == merge3(base, server, disk)[::-1]
        plan = plan_merge(base, disk, server)
        if plan.checkpoint is not None:
            retry = plan_merge(plan.checkpoint, disk, plan.first)
            assert (retry.first, retry.final) == (plan.first, plan.final)
            assert retry.checkpoint is None
        assert merge3(base, disk, plan.final) == (plan.final, plan.final)


def _line_run_cases():
    """Pairs of line lists and text_merge's runs between them: random edits
    of short files whose lines repeat, where two Myers' diffs could place an
    edit differently (a fixed seed), and the steps' limit from both sides."""
    rng = random.Random(11)
    kinds = [[f"l{i}\n" for i in range(12)], ["\n", "\n", "x\n", "}\n"],
             ["\\item a\n", "\\item b\n", "\n", "%\n", "end"]]
    pairs = [(["a", "b", "c", "d"], ["a", "x", "c", "d", "e"]), ([], []), ([], ["a\n"]), (["a\n", "b"], [])]
    for n in range(240):
        kind = kinds[n % 3]
        a = [rng.choice(kind) for _ in range(rng.randint(0, 16))]
        b = list(a)
        for _ in range(rng.randint(1, 4)):
            at = rng.randint(0, len(b))
            b[at:at + rng.randint(0, 3)] = [rng.choice(kind) for _ in range(rng.randint(0, 3))]
        pairs.append((a, b))
    # 2,000 steps find the line both keep; at 2,001 the whole is one run.
    for n in (999, 1000):
        pairs.append((["x"] * 999 + ["k", "x"], ["y"] * n + ["k", "y"]))
    return [{"a": a, "b": b, "runs": [list(r) for r in _runs([x.encode() for x in a], [x.encode() for x in b])]}
            for a, b in pairs]


def test_the_line_diff_is_the_editors():
    """Both choices of a conflict mean the same lines here and in the
    editor only while text_merge._runs and the editor's lineRuns
    (frontend/src/shared/lib/wordDiff.js) answer alike: the runs in the
    shared cases are this side's, and frontend/tests/textEdit.test.mjs
    checks lineRuns against them."""
    assert json.loads(LINE_RUNS.read_text(encoding="utf-8"))["cases"] == _line_run_cases()


if __name__ == "__main__":
    about = ("The line diff a synced folder's merge (gamma/vault/text_merge.py _runs) and the code view's "
             "editing (frontend/src/shared/lib/wordDiff.js lineRuns) share, Myers' over whole lines after "
             "the common head and tail, one run past MAX_STEPS (2000): runs [i, end, j, last] replace "
             "a[i:end] with b[j:last]. Written by backend/tests/test_vault_text_merge.py "
             "(python -m tests.test_vault_text_merge in backend/), which checks _runs against it; "
             "frontend/tests/textEdit.test.mjs checks lineRuns.")
    cases = ",\n".join("    " + json.dumps(c, ensure_ascii=False) for c in _line_run_cases())
    LINE_RUNS.write_text(f'{{\n  "about": {json.dumps(about)},\n  "cases": [\n{cases}\n  ]\n}}\n', encoding="utf-8")
