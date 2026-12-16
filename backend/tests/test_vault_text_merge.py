"""Stored text files. The two choices mirror frontend/tests/textEdit.test.mjs."""

import pytest

from gamma.vault.text_merge import merge3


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


def test_distant_edits_in_a_long_file_stay_separate():
    base = b"".join(b"line %d\n" % i for i in range(30_000))
    disk = base.replace(b"line 10\n", b"top\n").replace(b"line 29000\n", b"bottom\n")
    server = base.replace(b"line 12000\n", b"middle\n")
    both = disk.replace(b"line 12000\n", b"middle\n")
    assert merge3(base, disk, server) == (both, both)
