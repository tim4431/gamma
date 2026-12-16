"""Review changes to a work folder's text files, from a local agent, an
external save (gamma/external_edits.py) or a person typing in Gamma's text
editor (``write_text``). See docs/dev/ai.md "Reviewing changes" and
docs/dev/work_folders.md "Reviewing external edits".

A turn of an agent on this computer (gamma/local_agents/runner.py) in a work
folder of this server copies the folder's tracked text files before its
agent starts (``checkpoint``) and compares each with the disk at its end
(``journal``). Each changed run of lines is a **hunk**, journaled as one row
of the workspace's ``agent_changes`` on the file's page: source
``COMPUTER``, kind ``KIND``, tool ``TOOL``, its record the lines before and
after with up to ``CONTEXT`` unchanged lines on either side (``record``).
The account the turn is for decides the row's state as the turn starts:
open while it is Reviewing files (a suggestion), else kept. A region of a file
has at most one open suggestion of an author (``Author``: an account and
a source, so a person's typing never joins their agent's row): a later
change of it by that author folds into that row (``folded``).

The server measures a hunk, the client draws it: ``place`` finds a hunk's
lines in a version of the file, and ``settle`` measures a page's open
rows on every new version of its file (``routers.pages.replace_attachment``)
and closes those whose lines no longer stand: undone where the lines they
replaced stand again, kept where someone edited them (``settled``). A
turn's journal does the same for its page on the version the turn left,
in its own transaction, whether or not the vault's round has taken that
version yet.

Reject (of an open row) and Undo (of a kept one) put a hunk's ``before``
back in the file, Redo its ``after`` (``revert``), at the one place its
lines stand. In place, the vault's atomic replace keeps the bytes it
replaced in history. For a stored file, the document and the decision
change in one transaction (``_store_text``). A stored file still needs a
keeper. With online editing off, only a disk or conflict change can be redone.
Reopening an Accept checks the hunk against the file and its other open
rows. Reopening a Reject reverses the exact splice it wrote while those
bytes still stand, else goes by Redo. Both leave the suggestion open.

Gamma's text editor reads a work folder's text file (``read_text``) and
writes it whole (``write_text``) under the same locks, a save journaled as
the person's own suggestions in Reviewing (``source`` ``person``) and as
nothing in Editing, the rows it changed closed either way.

Pure parts first (``lines_of``, ``hunks``, ``records``, ``Text``,
``place``, ``folded``, ``settled``: tests/test_file_changes.py), then the
copy, the journal, settle, the revert and the text editor, which import
the vault and the runner inside their functions.
"""

import codecs
import json
import os
import re
import threading
import time
import zlib
from collections import defaultdict
from collections.abc import Callable
from contextlib import contextmanager, nullcontext
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from difflib import SequenceMatcher
from pathlib import Path
from typing import NamedTuple

from . import agent_changes, config, page_reading, storage
from .agent_changes import KEPT, OPEN, UNDONE
from .ai_revert import RevertError
from .blocks_store import load_json, load_props, write_lock
from .db import connect_pages_db, format_stamp, page_now
from .documents import text as doctext
from .documents.model import file_hash, page_document
from .logbuf import log
from .storage import content_digest
from .work_folders import elsewhere, marks, paths
from .work_folders.library import work_folder_of

COMPUTER = agent_changes.COMPUTER
KIND = agent_changes.FILE
TOOL = "edit_file"
FILE_MAX = 1 << 20          # the largest file a turn's copy holds
COPY_MAX = 64 << 20         # the most bytes one copy holds
COPY_S = 3.0                # the longest a copy reads
MAX_HUNKS = 200             # past this many hunks a file's change is one
MAX_LINES = 5_000           # past this many lines between the common head and tail, one hunk
CONTEXT = 3                 # unchanged lines a record keeps on either side of its hunk
NEAR = 50                   # how far from its old line a hunk's lines alone are looked for
LINE_MAX = doctext.VIEW_LINE_CHARS  # a hunk with a longer line is not journaled: the code view cuts it here
RECORD_MAX = 1_000_000      # the most characters a record holds
TURN_MAX = agent_changes.KEEP_PER_CONNECTION  # the most rows one turn journals: its prune never takes its own
CARD_CHARS = 64_000         # the most characters of hunks a turn's message keeps for its card
# What a refusal of a decision says (409), each a conflict kind the client words: none can be forced.
FILE_CHANGED, FILE_UNREADABLE = "file_changed", "file_unreadable"
AGENT_WORKING, VAULT_PAUSED, VAULT_OFFLINE, VAULT_REFUSED = ("agent_working", "vault_paused", "vault_offline",
                                                            "vault_refused")


# --- lines --------------------------------------------------------------------------------

_END = re.compile(r"\r\n|\r|\n")


def lines_of(text: str) -> list[str]:
    """``text``'s lines, each with its own end (``\\r\\n``, ``\\r`` or
    ``\\n``; none for a last line without one): joined, they are ``text``,
    and there are as many as ``documents/text.split_lines`` numbers."""
    out, at = [], 0
    for m in _END.finditer(text):
        out.append(text[at:m.end()])
        at = m.end()
    if at < len(text):
        out.append(text[at:])
    return out


def key(line: str) -> str:
    """A line as hunks and places compare it: its text, with any end read
    as ``\\n``. A last line without an end differs from one with
    (git's "No newline at end of file"); ``\\r\\n`` and ``\\n`` do not."""
    if line.endswith("\r\n"):
        return line[:-2] + "\n"
    if line.endswith("\r"):
        return line[:-1] + "\n"
    return line


def _keys(text: str) -> list[str]:
    return [key(x) for x in lines_of(text)]


def _bare(line: str) -> str:
    return line.rstrip("\r\n")


def _end(line: str) -> str:
    """A line's end as written: ``\\r\\n``, ``\\r``, ``\\n``, or "" for none."""
    return line[len(_bare(line)):]


def _common_end(lines) -> str:
    """The end most of ``lines`` that have one use ("" for none of them):
    a tie goes to the first."""
    count: dict[str, int] = {}
    for line in lines:
        end = _end(line)
        if end:
            count[end] = count.get(end, 0) + 1
    return max(count, key=count.get) if count else ""


def _ended(text: str, end: str) -> str:
    """``text`` with each line that has an end given ``end`` instead: a last
    line without one stays without, none gains or loses one."""
    if not end:
        return text
    return "".join(_bare(line) + end if _end(line) else line for line in lines_of(text))


class Hunk(NamedTuple):
    """A changed run of lines: old lines ``a``–``b`` became new lines
    ``c``–``d`` (0-based, ends excluded; an empty side is a seam)."""
    a: int
    b: int
    c: int
    d: int


def hunks(old: list[str], new: list[str], *, separate=False) -> list[Hunk]:
    """The hunks from ``old`` to ``new`` (``lines_of``' lines), in order:
    the common head and tail set aside, difflib's matcher (no autojunk) over
    the rest, each run of changed lines one hunk, at least one unchanged
    line between two. Past ``MAX_HUNKS``, or a middle past ``MAX_LINES``,
    the change is one hunk from its first changed line to its last.
    A conflict needs a decision per hunk and refuses that shortcut."""
    ko, kn = [key(x) for x in old], [key(x) for x in new]
    head = 0
    while head < len(ko) and head < len(kn) and ko[head] == kn[head]:
        head += 1
    tail = 0
    while tail < len(ko) - head and tail < len(kn) - head and ko[-1 - tail] == kn[-1 - tail]:
        tail += 1
    a, b, c, d = head, len(ko) - tail, head, len(kn) - tail
    if a == b and c == d:
        return []
    if b - a > MAX_LINES or d - c > MAX_LINES:
        if separate:
            raise NotEditable(UNTRACKABLE, "Too many lines to separate the conflicts.")
        return [Hunk(a, b, c, d)]
    out: list[Hunk] = []
    for tag, i1, i2, j1, j2 in SequenceMatcher(None, ko[a:b], kn[c:d], autojunk=False).get_opcodes():
        if tag == "equal":
            continue
        h = Hunk(a + i1, a + i2, c + j1, c + j2)
        if out and out[-1].b == h.a and out[-1].d == h.c:
            out[-1] = Hunk(out[-1].a, h.b, out[-1].c, h.d)
        else:
            out.append(h)
    if len(out) > MAX_HUNKS:
        if separate:
            raise NotEditable(UNTRACKABLE, "Too many separate conflicts to suggest.")
        return [Hunk(out[0].a, out[-1].b, out[0].c, out[-1].d)]
    return out


def records(old: list[str], new: list[str], found: list[Hunk], *, path: str, hash: str) -> list[dict]:
    """The record of each hunk of ``found`` (``hunks(old, new)``), measured
    on ``new``, the version ``hash``: ``{path, hash, line, before, after,
    above, below}``, ``line`` where ``after`` starts (1-based; for an empty
    ``after``, the line after the seam), ``before`` and ``after`` its lines
    exactly, ``above`` and ``below`` up to ``CONTEXT`` unchanged lines on
    either side, never into a neighbouring hunk, so putting a neighbour
    back never moves a hunk's context. An empty side says nothing of where
    the hunk stands (``place``): the file's edge, or, once measured anew,
    a neighbouring suggestion's lines."""
    out = []
    for k, h in enumerate(found):
        lo = found[k - 1].d if k else 0
        hi = found[k + 1].c if k + 1 < len(found) else len(new)
        above, below = _context(new, h.c, h.d, lo, hi)
        out.append({"path": path, "hash": hash, "line": h.c + 1, "before": "".join(old[h.a:h.b]),
                    "after": "".join(new[h.c:h.d]), "above": above, "below": below})
    return out


def _long(line: str) -> bool:
    return len(_bare(line)) > LINE_MAX


def _context(lines: list[str], i: int, j: int, lo: int, hi: int) -> tuple[str, str]:
    """``(above, below)``: the unchanged lines a record keeps beside its
    lines ``[i, j)`` of ``lines``, up to ``CONTEXT`` on either side, never
    past ``lo`` above nor ``hi`` below (where its neighbours end and begin),
    and never past a line longer than ``LINE_MAX``: the context stops before
    it, so a long line beside a hunk never keeps the hunk out of the journal
    (an empty side is no constraint for ``place``)."""
    above, below = lines[max(lo, i - CONTEXT):i], lines[j:min(hi, j + CONTEXT)]
    for k in range(len(above) - 1, -1, -1):
        if _long(above[k]):
            above = above[k + 1:]
            break
    for k, line in enumerate(below):
        if _long(line):
            below = below[:k]
            break
    return "".join(above), "".join(below)


def fits(rec: dict) -> bool:
    """Whether a record can be journaled: at most ``RECORD_MAX`` characters
    in all, and no line of its ``before`` or ``after`` longer than the code
    view shows (``LINE_MAX``; its context stops before one, ``_context``)."""
    texts = (rec["before"], rec["after"], rec["above"], rec["below"])
    return sum(map(len, texts)) <= RECORD_MAX and not any(
        _long(line) for text in (rec["before"], rec["after"]) for line in lines_of(text))


# --- where a hunk stands ----------------------------------------------------------------

class Text:
    """A version of a file as ``place`` reads it: its lines (``lines_of``),
    their keys, where each key stands, and its stem (``hash``)."""

    def __init__(self, lines: list[str], hash: str):
        self.lines, self.hash = lines, hash
        self.keys = [key(x) for x in lines]
        self.at: dict[str, list[int]] = defaultdict(list)
        for i, k in enumerate(self.keys):
            self.at[k].append(i)

    @classmethod
    def of(cls, text: str, hash: str) -> "Text":
        return cls(lines_of(text), hash)


def place(text: Text, rec: dict, side: str = "after", *, whole_context: bool = False) -> int | None:
    """Where ``rec``'s ``side`` stands in ``text`` (its ``after``; with
    ``before``, the lines it replaced): the index of its first line (of the
    line after the seam, for an empty side), or None. Each rule takes one
    place or none, and two places a rule allows are no place:

    1. on the version it was measured on (``hash``), at ``line``, its lines
       checked (``after`` only);
    2. its lines (an empty side: a seam) with ``above`` and ``below`` both
       standing whole beside them;
    3. else with one of them standing;
    4. else its lines alone (not an empty side), once within ``NEAR`` lines
       of ``line``.

    Where rule 2 or 3 allows several places, the one whose context matches
    the most lines (``above`` read up from the place, ``below`` down from
    its end) is the place, and of those that match as many the one
    strictly nearest ``line``; two as near are no place.

    An empty side of the context stands nowhere: it is no constraint. An
    empty side with no context at all is a whole file's, which stands in an
    empty file alone. With ``whole_context`` (Undo Accept), all recorded
    context must stand at exactly one place, with no tie broken by line.
    """
    want, above, below = _keys(rec.get(side) or ""), _keys(rec.get("above") or ""), _keys(rec.get("below") or "")
    keys, n = text.keys, len(want)
    hint = int(rec.get("line") or 1) - 1

    def lines_at(i: int) -> bool:
        return keys[i:i + n] == want

    def above_at(i: int) -> bool:
        return bool(above) and i >= len(above) and keys[i - len(above):i] == above

    def below_at(i: int) -> bool:
        return bool(below) and keys[i + n:i + n + len(below)] == below

    if not whole_context and side == "after" and rec.get("hash") == text.hash \
            and 0 <= hint <= len(keys) - n and lines_at(hint):
        return hint
    if want:
        candidates = [i for i in text.at.get(want[0], ()) if i + n <= len(keys) and lines_at(i)]
    elif not (above or below):
        return None if keys else 0
    else:
        seams = set()
        if above:
            seams.update(i + 1 for i in text.at.get(above[-1], ()))
        if below:
            seams.update(text.at.get(below[0], ()))
        candidates = sorted(seams)
    if whole_context:
        places = [i for i in candidates if (not above or above_at(i)) and (not below or below_at(i))]
        return places[0] if len(places) == 1 else None

    def matched(i: int) -> int:
        """How many lines of the context stand beside the place ``i``."""
        up = 0
        while up < len(above) and i - 1 - up >= 0 and keys[i - 1 - up] == above[-1 - up]:
            up += 1
        down = 0
        while down < len(below) and i + n + down < len(keys) and keys[i + n + down] == below[down]:
            down += 1
        return up + down

    def best(places: list[int]) -> int | None:
        if len(places) == 1:
            return places[0]
        score = {i: matched(i) for i in places}
        top = max(score.values())
        near = sorted((abs(i - hint), i) for i in places if score[i] == top)
        return near[0][1] if len(near) == 1 or near[0][0] < near[1][0] else None

    both = [i for i in candidates if above_at(i) and below_at(i)]
    if both:
        return best(both)
    one = [i for i in candidates if above_at(i) or below_at(i)]
    if one:
        return best(one)
    if not want:
        return None
    near = [i for i in candidates if abs(i - hint) <= NEAR]
    return near[0] if len(near) == 1 else None


def _span(text: Text, rec: dict, side: str = "after") -> tuple[int, int] | None:
    """``place``'s answer as the lines ``[i, j)`` the side holds."""
    i = place(text, rec, side)
    return None if i is None else (i, i + len(lines_of(rec.get(side) or "")))


def _measured(text: Text, rec: dict, i: int, j: int, lo: int, hi: int) -> dict:
    """``rec`` measured anew on ``text``: its lines at ``[i, j)``, its
    context cut at ``lo`` and ``hi`` (``_context``), no longer ``unplaced``."""
    above, below = _context(text.lines, i, j, lo, hi)
    out = {**rec, "hash": text.hash, "line": i + 1, "above": above, "below": below}
    out.pop("unplaced", None)
    return out


def settled(text: Text, rows: list[dict], *, closing: bool = True,
            at: dict[str, tuple[int, int]] | None = None) -> tuple[dict, dict]:
    """What a page's open file rows (``rows``: ``{id, revert}``) are on the
    version ``text``: ``(measured, closed)``. ``measured`` is ``{id:
    record}`` of each row whose ``after`` stands there, measured anew, only
    where that changes its record (its version, its line, its context);
    ``closed`` is ``{id: state}`` of the others: ``undone`` where its
    ``before`` stands where its ``after`` was (put back by hand, or by a
    Reject that wrote and was not recorded), else ``kept`` (its lines were
    edited since). ``closing`` False (an agent works there now): nothing
    closes. ``at``: where some rows stand, known exactly (``Fold.moved``),
    each taken where its lines are there, the others placed (``place``)."""
    placed, lost = [], []
    for row in rows:
        span = (at or {}).get(row["id"])
        if span is None or text.keys[span[0]:span[1]] != _keys(row["revert"]["after"]):
            span = _span(text, row["revert"])
        (placed.append((*span, row)) if span else lost.append(row))
    placed.sort(key=lambda p: (p[0], p[1]))
    measured = {}
    for k, (i, j, row) in enumerate(placed):
        lo = placed[k - 1][1] if k else 0
        hi = placed[k + 1][0] if k + 1 < len(placed) else len(text.lines)
        rec = _measured(text, row["revert"], i, j, min(lo, i), max(hi, j))
        if rec != row["revert"]:
            measured[row["id"]] = rec
    closed = {}
    if closing:
        for row in lost:
            closed[row["id"]] = UNDONE if place(text, row["revert"], "before") is not None else KEPT
    return measured, closed


# --- a change folded in ------------------------------------------------------------------

@dataclass
class Author:
    """Who changed a file, as its rows name them: ``(account, source)``
    (``owns``), ``agent`` the stamp its rows carry, ``named`` what a
    record's ``turns`` gains from it (a turn's; None for none). ``open``:
    the rows it makes are suggestions; ``keeps``: it makes rows when they
    are not, kept (a turn in Editing, whose card can Undo them; a person
    in Editing makes none). ``stable``: a row it changes keeps its id (a
    turn's, which its chat card names); any other author's changed row
    gets a new one, so a decision made on a stale view never takes back a
    change it did not see. ``hand``: a hand write (an external save, a
    person's save), whose putting back of another author's row closes
    that row undone (``folded``)."""
    source: str
    account: str
    agent: dict = field(default_factory=dict)
    named: dict | None = None
    open: bool = True
    keeps: bool = False
    stable: bool = False
    hand: bool = False

    @classmethod
    def turn(cls, turn: "Turn") -> "Author":
        """A turn of an agent on this computer."""
        return cls(COMPUTER, turn.account, turn.agent, turn.named(), open=turn.reviewing, keeps=True, stable=True)

    @classmethod
    def external(cls, reviewing: bool = True, *, conflict: bool = False) -> "Author":
        """A conflict always proposes the disk's lines over the current
        version, even when they put back an earlier suggestion."""
        if conflict:
            return cls(agent_changes.CONFLICT, "")
        return cls(agent_changes.EXTERNAL, "", open=reviewing, hand=True)

    @classmethod
    def person(cls, account: str, reviewing: bool) -> "Author":
        """A person typing in Gamma's text editor (``write_text``)."""
        return cls(agent_changes.PERSON, account, open=reviewing, hand=True)

    def makes(self) -> bool:
        """Whether its change is journaled as rows of its own."""
        return self.open or self.keeps

    def owns(self, row: dict) -> bool:
        """Whether ``row`` is one of its own, which its change folds into."""
        return (self.makes() and self.source != agent_changes.CONFLICT
                and (row["account"], row["source"]) == (self.account, self.source))

    def record(self, rec: dict, was: dict | None = None) -> dict:
        """``rec`` as its row keeps it: a turn's ``turns`` those of ``was``
        (the row it folds into) and its own; an external save's none; a
        person's record has no ``turns``."""
        if self.named is not None:
            return {**rec, "turns": [*(was or {}).get("turns", []), self.named]}
        return {**rec, "turns": []} if self.source == agent_changes.EXTERNAL else rec


@dataclass
class Fold:
    """What a change of one file writes in the journal: ``rows``, ``(id or
    None, record)`` per hunk in the file's order (an id: the open row that
    hunk becomes; None: a new row), ``dropped`` the author's open rows it
    joined into another or put back, ``kept`` other authors' open rows it
    took as they stood, ``undone`` other authors' rows a hand write put
    back, and ``moved`` ``{id: (i, j)}``, where each row it did not take
    stands in the new version, exactly (``settled``' ``at``)."""
    rows: list[tuple[str | None, dict]] = field(default_factory=list)
    dropped: list[str] = field(default_factory=list)
    kept: list[str] = field(default_factory=list)
    undone: list[str] = field(default_factory=list)
    moved: dict[str, tuple[int, int]] = field(default_factory=dict)


def _meet(a: int, b: int, x: int, y: int) -> bool:
    """Whether the lines ``[a, b)`` and ``[x, y)`` meet: they overlap, or one
    is a seam inside or at the end of the other. How a change finds its
    author's own rows, so adjacent edits of one author join."""
    if a < b and x < y:
        return a < y and x < b
    if a == b and x == y:
        return a == x
    return x <= a <= y if a == b else a <= x <= b


def _takes(h: Hunk, x: int, y: int) -> bool:
    """Whether the hunk ``h`` takes another author's row standing at ``[x,
    y)`` of its base: two runs of lines that overlap; an insertion strictly
    inside the row; a row that is a seam strictly inside the hunk, or where
    the two would be seams at one place (both insertions there, or a
    deletion that reaches it), which would put their lines back in either
    order. A hunk beside a row leaves it as it stood."""
    if h.a < h.b and x < y:
        return h.a < y and x < h.b
    if x < y:
        return x < h.a < y
    return h.a < x < h.b or h.a == h.b == x or (h.c == h.d and h.a <= x <= h.b)


def _apart(spans: list) -> list:
    """``spans`` (``(i, j, row)``) in the file's order, a span over lines an
    earlier one holds left out: two suggestions of one author over one
    line cannot be."""
    out, end = [], 0
    for span in sorted(spans, key=lambda p: (p[0], p[1])):
        if span[0] >= end:
            out.append(span)
            end = span[1]
    return out


def _put_back(lines: list[str], back: list) -> tuple[list[str], dict, Callable[[int], int]]:
    """``lines`` with each row of ``back`` (``(i, j, row)``, in order and
    apart) put back to its ``before``: ``(base, at, where)``, ``at`` where
    each row's ``before`` stands in the base (``{id: (x, y)}``), ``where``
    where a line of ``lines`` outside them is in it."""
    base, at, shifts, shift, end = [], {}, [], 0, 0
    for i, j, row in back:
        before = lines_of(row["revert"]["before"])
        base += lines[end:i]
        at[row["id"]] = (len(base), len(base) + len(before))
        base += before
        shift += len(before) - (j - i)
        shifts.append((j, shift))
        end = j
    base += lines[end:]

    def where(i: int) -> int:
        moved = 0
        for stop, total in shifts:
            if stop > i:
                break
            moved = total
        return i + moved

    return base, at, where


def folded(old: Text, new: list[str], rows: list[dict], *, by: Author, path: str, hash: str) -> Fold:
    """``by``'s change of a file, from ``old`` (the version it changed) to
    ``new`` (``lines_of`` the file it left, the version ``hash``), folded
    into the page's open file rows (``rows``: ``{id, account, source, at,
    revert}``).

    The review base is ``old`` with each of ``by``'s rows that stands there
    put back to its ``before``, and the hunks are the base's against
    ``new``, each one's ``before`` in the line ends ``new`` has there
    (``_restored``). Each hunk, in the file's order, takes the oldest of ``by``'s
    rows it meets (``_meet``) that no earlier hunk took, else is a new row:
    a turn's row keeps its id (``turns`` gaining the turn), so a suggestion
    split in two keeps it on its first part; a hand write's keeps it only
    where its lines are the row's but for their line ends (the record
    stored anew, with the ends the file has now), and is otherwise a new
    row. A row of ``by``'s no hunk takes was joined into another or put
    back, and is dropped. Another author's row a hunk takes (``_takes``)
    is kept: the change took it as it stood, and the hunk, whose
    ``before`` holds its lines, is a suggestion of its own, so a Reject
    never takes another author's work. But a hand write that put such a
    row back (the hunks of a base with that row put back too leave its
    lines alone) closes it undone, its lines no hunk's: a revert saved
    with an edit on the next line journals the edit alone. A turn putting
    back another author's row keeps the rule above (its revert is the
    turn's suggestion).

    An author who makes no rows (a person in Editing) has none of its own:
    every row is another's. A row the change left as it was is not
    written, its new place in ``moved``; a row that does not stand in
    ``old`` is left alone: ``settled`` measures the one and closes the
    other."""
    standing = [(*span, row) for row in rows if (span := _span(old, row["revert"]))]
    own = _apart([p for p in standing if by.owns(p[2])])
    others = sorted((p for p in standing if not by.owns(p[2])), key=lambda p: (p[0], p[1]))
    back = own
    base, at, where = _put_back(old.lines, back)
    found = hunks(base, new, separate=by.source == agent_changes.CONFLICT)
    undone: set[str] = set()
    if by.hand:
        for i, j, row in others:
            if not any(_takes(h, where(i), where(i) + j - i) for h in found):
                continue
            trial = sorted([*back, (i, j, row)], key=lambda p: (p[0], p[1]))
            if any(later[0] < earlier[1] for earlier, later in zip(trial, trial[1:])):
                continue
            t_base, t_at, t_where = _put_back(old.lines, trial)
            t_found = hunks(t_base, new)
            if not any(_takes(h, *t_at[row["id"]]) for h in t_found):
                back, base, at, where, found = trial, t_base, t_at, t_where, t_found
                undone.add(row["id"])
    mine = [(*at[r["id"]], r) for _, _, r in own]
    theirs = [(where(i), where(i) + (j - i), r) for i, j, r in others if r["id"] not in undone]
    fold, taken, met = Fold(undone=sorted(undone)), set(), set()
    for h, rec in zip(found, records(base, new, found, path=path, hash=hash)):
        rec["before"] = _restored(new, h.c, h.d, "", rec["before"])   # in the line ends the file has now
        met.update(r["id"] for x, y, r in theirs if _takes(h, x, y))
        if not by.makes():
            continue
        free = next((r for r in sorted((r for x, y, r in mine if _meet(h.a, h.b, x, y)),
                                       key=lambda r: (r["at"], r["id"])) if r["id"] not in taken), None)
        was = free["revert"] if free else None
        if was and (rec["before"], rec["after"]) == (was["before"], was["after"]):
            taken.add(free["id"])
            fold.moved[free["id"]] = (h.c, h.d)
        elif was and (by.stable or (by.hand and (_keys(rec["before"]), _keys(rec["after"]))
                                    == (_keys(was["before"]), _keys(was["after"])))):
            taken.add(free["id"])
            fold.rows.append((free["id"], by.record(rec, was)))
        else:
            fold.rows.append((None, by.record(rec)))
    fold.dropped = [r["id"] for _, _, r in mine if r["id"] not in taken]
    fold.kept = sorted(met)
    for x, y, r in theirs:
        if r["id"] not in met:
            shift = sum((h.d - h.c) - (h.b - h.a) for h in found if h.b <= x)
            fold.moved[r["id"]] = (x + shift, y + shift)
    return fold


# --- the journal's rows ------------------------------------------------------------------

_OPEN_FILES = ("SELECT id, account, source, at, revert FROM agent_changes WHERE page_id = ? AND kind = ? "
               "AND kept_at = '' AND undone_at = '' ORDER BY at, id")


def can_suggest(before: bytes, after: bytes) -> bool:
    """Preflight the second PUT before publishing the first one. A conflict
    never folds, so earlier open rows cannot change what has to fit."""
    old = Text.of(_editable(before)[0], content_digest(before))
    new = lines_of(_editable(after)[0])
    changes = folded(old, new, [], by=Author.external(conflict=True), path="", hash=content_digest(after))
    return 0 < len(changes.rows) <= TURN_MAX and all(fits(rec) for _, rec in changes.rows)


def _open_rows(conn, page_id: str) -> list[dict]:
    """The page's open file rows, oldest first, each with ``raw``, its
    record as stored (what a compare-and-update compares)."""
    out = []
    for row_id, account, source, at, raw in conn.execute(_OPEN_FILES, (page_id, KIND)).fetchall():
        try:
            rec = json.loads(raw)
        except ValueError:
            continue
        if isinstance(rec, dict) and isinstance(rec.get("before"), str) and isinstance(rec.get("after"), str):
            out.append({"id": row_id, "account": account, "source": source, "at": at, "revert": rec, "raw": raw})
    return out


def _write_rows(conn, measured: dict, closed: dict, stamp: str) -> None:
    """Inside the caller's transaction: each row of ``measured`` given its
    record measured anew, each of ``closed`` closed kept or undone at
    ``stamp``."""
    for row_id, rec in measured.items():
        conn.execute("UPDATE agent_changes SET revert = ? WHERE id = ?", (json.dumps(rec), row_id))
    for row_id, state in closed.items():
        column = "undone_at" if state == UNDONE else "kept_at"
        conn.execute(f"UPDATE agent_changes SET {column} = ? WHERE id = ?", (stamp, row_id))


def _summary(rec: dict) -> str:
    """A row's English line (logs, Settings' lists): its lines and file."""
    leaf = rec["path"].rsplit("/", 1)[-1]
    first, n = rec["line"], len(lines_of(rec["after"]))
    if n > 1:
        return f"Edited lines {first}–{first + n - 1} of {leaf}"
    return f"Edited line {first} of {leaf}" if n else f"Removed lines before line {first} of {leaf}"


def _stamps(start: datetime, n: int) -> list[str]:
    """``n`` journal times from ``start``, a microsecond apart: a turn's rows
    in the file's order, so Reject all, newest first, works up the file."""
    return [format_stamp(start + timedelta(microseconds=k)) for k in range(n)]


# --- the copy before a turn ----------------------------------------------------------------

_locks: dict[str, threading.Lock] = {}
_locks_guard = threading.Lock()


def lock(link_id: str) -> threading.Lock:
    """Serialize a turn's checkpoint and journal, external comparisons,
    decisions and mode changes. The vault round lock, when needed, always
    comes first. A Reject checks runner.at_work under this lock."""
    with _locks_guard:
        return _locks.setdefault(link_id, threading.Lock())


@dataclass
class Copied:
    """A file of a turn's copy: its page, its bytes (compressed), their
    stem, and its stat as it was read."""
    page_id: str
    data: bytes
    hash: str
    size: int
    mtime_ns: int
    read_at: float


@dataclass
class Skipped:
    """A file a turn's copy left out (past ``COPY_S`` or ``COPY_MAX``, a cloud
    placeholder, past ``FILE_MAX``): its page, its stat as the copy found
    it, and the vault row's hash when it stood as the vault last read it
    ("" when it did not: a save no round took yet)."""
    page_id: str
    size: int
    mtime_ns: int
    hash: str


@dataclass
class Copy:
    """A turn's copy of a work folder's tracked text files (``checkpoint``),
    by their path in the vault, and the files it left out."""
    link_id: str
    root: Path
    files: dict[str, Copied] = field(default_factory=dict)
    skipped: dict[str, Skipped] = field(default_factory=dict)


def text_pages(ws: str, page_ids) -> set[str]:
    """The pages among ``page_ids`` whose document is a text file with its
    bytes (format ``text``, not listed): its stored format, not its name's."""
    ids, out = list(page_ids), set()
    with connect_pages_db(ws) as conn:
        for k in range(0, len(ids), 500):
            chunk = ids[k:k + 500]
            for page_id, raw in conn.execute(f"SELECT id, properties FROM unified_blocks WHERE id IN "
                                             f"({', '.join('?' * len(chunk))})", chunk).fetchall():
                view = page_document(load_json(raw or "{}") or {})
                if view is not None and view["format"] == "text" and view["at"] != "listed":
                    out.add(page_id)
    return out


def is_build(path: str) -> bool:
    from .local_agents.runner import BUILD_OUTPUTS

    return path.lower().endswith(BUILD_OUTPUTS)


def checkpoint(ws: str, link: dict, root, first: str = "") -> Copy:
    """The copy of the work folder's tracked text files a turn takes before
    its agent starts, under the vault's ``lock``: each file of class
    ``file`` whose page's document is text, not a build output, at most
    ``FILE_MAX``, the page ``first`` (what the conversation is about) first,
    then the most recently changed first, until ``COPY_MAX`` or ``COPY_S``;
    the rest are ``skipped``, their stat kept. A cloud placeholder is never
    read (its bytes are not brought down). Held in memory for the turn,
    never stored.

    While the folder's external review is not off, a file whose bytes are
    not the vault row's (a save no round took yet), or whose page a round
    left to compare again while an agent worked (``external_edits.synced``),
    is observed first (``external_edits.observe``): a suggestion of the
    external editor where the folder tracks it now, else its review base
    advanced, as a round in Editing does, so the turn's journal never
    jumps over a version nobody observed."""
    from . import external_edits, folder_links
    from .vault import disk as vault_disk, store as vault_store
    from .work_folders import ignore_rules

    rules = ignore_rules.read(root)
    rows = {path: row for path, row in vault_store.files(link["id"]).items()
            if row["kind"] == "file" and row["page_id"] and not is_build(path) and rules.tracks(path)}
    texts = text_pages(ws, {row["page_id"] for row in rows.values()})
    order = sorted((p for p, r in rows.items() if r["page_id"] in texts),
                   key=lambda p: (rows[p]["page_id"] != first, -(rows[p]["mtime_ns"] or 0), p))
    copy, total, end = Copy(link["id"], root), 0, time.monotonic() + COPY_S
    with lock(link["id"]):
        current = folder_links.get_link(link["id"])
        review = current is not None and folder_links.external_review(current) != "off"
        track = review and external_edits.reviewing(current, surface="file")
        for path in order:
            row = rows[path]
            try:
                st = vault_disk.lstat(root, path)
                if st is None:
                    continue
                stood = (st.st_size, st.st_mtime_ns) == (row["size"], row["mtime_ns"])
                skip = Skipped(row["page_id"], st.st_size, st.st_mtime_ns, row["hash"] if stood else "")
                if (time.monotonic() > end or vault_disk._placeholder(st) or st.st_size > FILE_MAX
                        or total + st.st_size > COPY_MAX):
                    copy.skipped[path] = skip
                    continue
                read_at = time.time()
                data = vault_disk.read(root, path)
            except OSError:  # vault_disk.Outside among them
                continue
            if len(data) > FILE_MAX:
                copy.skipped[path] = Skipped(row["page_id"], len(data), st.st_mtime_ns, "")
                continue
            page, digest = row["page_id"], content_digest(data)
            again = external_edits.compare_again(link["id"], page)
            if review and not doctext.is_secret(path) and (digest != row["hash"] or again):
                external_edits.observe(current, page, path, data, track=track)
            copy.files[path] = Copied(page, zlib.compress(data, 1), digest, st.st_size, st.st_mtime_ns, read_at)
            total += len(data)
    return copy


def strict(data: bytes) -> tuple[str, bytes] | None:
    """``(text, mark)`` of bytes that are UTF-8 text by
    ``documents/text.decode``'s rule, none of them bad, ``mark`` the
    byte-order mark they start with (b"" for none); None for any other
    bytes, UTF-16 among them."""
    decoded = doctext.decode(data)
    if decoded.binary or decoded.bad or decoded.encoding not in ("utf-8", "utf-8-sig"):
        return None
    return decoded.text, codecs.BOM_UTF8 if decoded.encoding == "utf-8-sig" else b""


def _after(root, path: str, was: Copied) -> bytes | None:
    """The file's bytes at the turn's end where they may differ from the
    copy's (another stat, or a racy one: ``vault_disk.moved``'s rule), None
    where it is as it was, gone, a placeholder or too large."""
    from .vault import disk as vault_disk

    try:
        st = vault_disk.lstat(root, path)
        if st is None or vault_disk._placeholder(st) or st.st_size > FILE_MAX:
            return None
        if (st.st_size, st.st_mtime_ns) == (was.size, was.mtime_ns) and not vault_disk.racy(was.mtime_ns, was.read_at):
            return None
        data = vault_disk.read(root, path)
    except OSError:  # vault_disk.Outside among them
        return None
    return None if len(data) > FILE_MAX or content_digest(data) == was.hash else data


# --- the journal at a turn's end ---------------------------------------------------------

@dataclass
class Turn:
    """The turn a journal is for: the account it is for, the agent's stamp
    (``agents.stamp``), its ids, and whether the account was Reviewing as
    it started."""
    account: str
    agent: dict
    turn: str
    conversation: str
    reviewing: bool

    def named(self) -> dict:
        return {"turn": self.turn, "conversation": self.conversation, "agent": self.agent}


# Why ``journal_file`` wrote nothing: the change made no hunk and moved no
# row; a record past ``fits``; more rows than were left; the page's rows
# changed under it at each try.
NO_CHANGE, TOO_LARGE, TOO_MANY, MOVING = "no_change", "too_large", "too_many", "moving"


@dataclass
class Journaled:
    """What ``journal_file`` did: the ``ids`` and ``records`` of the hunks it
    wrote, in the file's order (none where the change only put suggestions
    back or moved them), or ``why`` it wrote nothing."""
    ids: list[str] = field(default_factory=list)
    records: list[dict] = field(default_factory=list)
    why: str = ""


def journal(ws: str, copy: Copy, turn: Turn) -> list[dict]:
    """The rows of a turn's changes to the files of its copy written, each
    page's other open rows measured on the version the turn left
    (``journal_file``): → what the turn's message keeps for its card,
    ``[{path, page_id, ids, added, removed, hunks, more}]`` (``hunks`` the
    rows' records as the turn left them, ``{id, line, before, after,
    above, below}``, at most ``CARD_CHARS`` of them in all; ``more``, how
    many it left out). A file journals all its hunks or none: one the copy
    holds that changed, is still UTF-8 text and fits (``fits``), while the
    turn has rows left of ``TURN_MAX``. A file the copy left out
    (``Copy.skipped``) that changed is the turn's too where its review
    base is still the version the vault had as the copy left it out
    (``_skipped_change``). Never raises: a file that fails is logged and
    listed by the card as changed, as before."""
    from . import external_edits

    by, out, left, chars = Author.turn(turn), [], TURN_MAX, CARD_CHARS

    def card(path: str, page_id: str, written: Journaled) -> None:
        nonlocal left, chars
        left -= len(written.ids)
        shown = []
        for row_id, rec in zip(written.ids, written.records):
            size = sum(len(rec[k]) for k in ("before", "after", "above", "below"))
            if size <= chars:
                chars -= size
                shown.append({"id": row_id, **{k: rec[k] for k in ("line", "before", "after", "above", "below")}})
        out.append({"path": path, "page_id": page_id, "ids": written.ids,
                    "added": sum(len(lines_of(r["after"])) for r in written.records),
                    "removed": sum(len(lines_of(r["before"])) for r in written.records),
                    "hunks": shown, "more": len(written.records) - len(shown)})

    for path, was in copy.files.items():
        try:
            data = _after(copy.root, path, was)
            if data is None:
                continue
            old, new = strict(zlib.decompress(was.data)), strict(data)
            if old is None or new is None:
                continue
            with lock(copy.link_id):
                written = journal_file(ws, was.page_id, path, Text.of(old[0], was.hash),
                                       Text.of(new[0], content_digest(data)), by, left)
                external_edits.remember(copy.link_id, was.page_id, path, data)
        except Exception:  # noqa: BLE001 — the turn's end goes on; the file is listed as changed
            log.exception(f"[file-changes] journaling {path} of turn {turn.turn}")
            continue
        if not written.why:
            card(path, was.page_id, written)
    for path, skipped in copy.skipped.items():
        try:
            with lock(copy.link_id):
                written = _skipped_change(ws, copy, path, skipped, by, left)
        except Exception:  # noqa: BLE001 — as above
            log.exception(f"[file-changes] journaling {path}, left out of the copy of turn {turn.turn}")
            continue
        if written is not None and not written.why:
            card(path, skipped.page_id, written)
    return out


def _skipped_change(ws: str, copy: Copy, path: str, was: Skipped, by: Author, left: int) -> Journaled | None:
    """A file the turn's copy left out, at the turn's end, under the vault's
    ``lock``: where its stat moved since the copy and it is a local UTF-8
    file of at most ``FILE_MAX``, journaled from its review base to now as
    the turn's when that base is the version the vault had as the copy
    left it out (``Skipped.hash``: what the agent found); either way its
    bytes are accounted for (``external_edits.remember``), so the round
    never takes the agent's change for an external edit. None where it
    did not change or cannot be read."""
    from . import external_edits
    from .vault import disk as vault_disk, store as vault_store

    st = vault_disk.lstat(copy.root, path)
    if st is None or vault_disk._placeholder(st) or (st.st_size, st.st_mtime_ns) == (was.size, was.mtime_ns):
        return None
    data = external_edits._read(copy.root, path)
    if data is None:
        return None
    written = None
    base = vault_store.review_base(copy.link_id, was.page_id)
    if was.hash and base is not None and content_digest(base) == was.hash:
        old, new = strict(base), strict(data)
        if old is not None and new is not None:
            written = journal_file(ws, was.page_id, path, Text.of(old[0], was.hash),
                                   Text.of(new[0], content_digest(data)), by, left)
    external_edits.remember(copy.link_id, was.page_id, path, data)
    return written


class _Replan(Exception):
    """An open suggestion changed while we measured this version."""


@dataclass
class _JournalPlan:
    """A file's hunks and the other rows they move or close. The open
    rows are the base of this plan, as the file hash is of the save."""
    rows: list[dict]
    planned: list[tuple[str, bool, dict]] = field(default_factory=list)
    dropped: list[str] = field(default_factory=list)
    measured: dict = field(default_factory=dict)
    closed: dict = field(default_factory=dict)
    why: str = ""

    def persist(self, conn, page_id: str, by: Author | None) -> Journaled:
        """Under the caller's write lock, in the same transaction as a
        stored file's new version. A decision only settles other rows."""
        from .change_tracking import KEEP_PER_PERSON

        if _open_rows(conn, page_id) != self.rows:
            raise _Replan()
        if self.why:
            return Journaled(why=self.why)
        now = datetime.now(timezone.utc)
        for (row_id, made, rec), stamp in zip(self.planned, _stamps(now, len(self.planned))):
            if not made:
                conn.execute("UPDATE agent_changes SET revert = ?, summary = ? WHERE id = ?",
                             (json.dumps(rec), _summary(rec), row_id))
                continue
            conn.execute("INSERT INTO agent_changes (id, account, source, token_id, agent, at, tool, kind, "
                         "block_id, page_id, summary, revert, kept_at) VALUES (?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, "
                         "?, ?)", (row_id, by.account, by.source, json.dumps(by.agent), stamp, TOOL, KIND,
                                   page_id, page_id, _summary(rec), json.dumps(rec), "" if by.open else stamp))
        if self.dropped:
            conn.execute(f"DELETE FROM agent_changes WHERE id IN ({', '.join('?' * len(self.dropped))})",
                         self.dropped)
        _write_rows(conn, self.measured, self.closed, page_now())
        if by is not None:
            agent_changes.prune(conn, by.account, by.source, "", now,
                                keep=KEEP_PER_PERSON if by.source == agent_changes.PERSON else None)
        return Journaled([i for i, _, _ in self.planned], [rec for _, _, rec in self.planned])


def _plan_file(ws: str, page_id: str, path: str, old: Text, new: Text, by: Author | None,
               left: int, *, deciding: str = "") -> _JournalPlan:
    """Fold the author's change into the open rows and settle the rest on
    the new version, before the write lock. An inverse makes no suggestion."""
    with connect_pages_db(ws) as conn:
        rows = _open_rows(conn, page_id)
    if deciding:
        measured, closed = settled(new, [r for r in rows if r["id"] != deciding])
        return _JournalPlan(rows, measured=measured, closed=closed)
    fold = folded(old, new.lines, rows, by=by, path=path, hash=new.hash)
    if len(fold.rows) > left:
        return _JournalPlan(rows, why=TOO_MANY)
    if not all(fits(rec) for _, rec in fold.rows):
        return _JournalPlan(rows, why=TOO_LARGE)
    planned = [(row_id or agent_changes.new_id(), not row_id, rec) for row_id, rec in fold.rows]
    ours, gone = {row_id for row_id, _, _ in planned}, {*fold.dropped, *fold.kept, *fold.undone}
    others = [r for r in rows if r["id"] not in ours and r["id"] not in gone]
    measured, closed = settled(new, [*others, *({"id": i, "revert": rec} for i, _, rec in planned)],
                               at=fold.moved)
    planned = [(row_id, made, measured.get(row_id, rec)) for row_id, made, rec in planned]
    closing = {**{i: s for i, s in closed.items() if i not in ours},
               **{i: KEPT for i in fold.kept}, **{i: UNDONE for i in fold.undone}}
    remeasured = {r["id"]: measured[r["id"]] for r in others if r["id"] in measured}
    if not (planned or fold.dropped or closing or remeasured):
        return _JournalPlan(rows, why=NO_CHANGE)
    return _JournalPlan(rows, planned, fold.dropped, remeasured, closing)


def journal_file(ws: str, page_id: str, path: str, old: Text, new: Text, by: Author, left: int,
                 *, plan: _JournalPlan | None = None) -> Journaled:
    """Journal a write already made on disk. Reuse the editor's preflight
    plan while its rows still stand, else plan again."""
    for _attempt in range(3):
        plan = plan or _plan_file(ws, page_id, path, old, new, by, left)
        if plan.why:
            return Journaled(why=plan.why)
        try:
            with connect_pages_db(ws) as conn:
                write_lock(conn)
                result = plan.persist(conn, page_id, by)
                conn.commit()
        except _Replan:
            plan = None
            continue
        agent_changes.nudge(by.account, ws, page_id)
        return result
    log.warning(f"[file-changes] {path}: the page's suggestions kept moving; the change is not journaled")
    return Journaled(why=MOVING)


# --- settling a page on a new version ----------------------------------------------------

def _page_text(ws: str, page_id: str) -> tuple[Text | None, str] | None:
    """``(the page's file as text, its stem)``: the bytes the page's document
    names (stored, or read where it is: ``find_upload_file``), when they
    hash to it and are UTF-8 text of at most ``FILE_MAX``; ``(None, stem)``
    for a version that is there but no such text (past ``FILE_MAX``, not
    strict UTF-8: nothing measures on it); None otherwise (no text file, a
    round on its way)."""
    from .documents.text_anchors import version_bytes  # local: it imports the PDF run, which imports much

    with connect_pages_db(ws) as conn:
        row = conn.execute("SELECT parent_id, properties FROM unified_blocks WHERE id = ?", (page_id,)).fetchone()
    view = page_document(load_json(row[1] or "{}") or {}) if row and row[0] == "root" else None
    hash = file_hash(view) if view is not None and view["format"] == "text" else ""
    if not hash:
        return None
    if (view.get("size") or 0) > FILE_MAX:
        return None, hash
    try:
        decoded = strict(version_bytes(ws, view, hash, FILE_MAX))
    except (ValueError, OSError):
        return None
    return (Text.of(decoded[0], hash) if decoded else None), hash


def _at_work(ws: str, page_id: str) -> bool:
    """Whether an agent works now in the vault that keeps the page."""
    from . import folder_links
    from .local_agents import runner

    link = folder_links.vault_of_page(ws, page_id)
    return link is not None and bool(runner.at_work([link["id"]]))


def unplaced(rows: list[dict], hash: str) -> dict:
    """``{id: record}`` of the open rows ``rows`` stamped ``unplaced: hash``,
    the version ``hash`` of their file being one nothing measures on (past
    ``FILE_MAX``, not strict UTF-8): each keeps its line, version and
    context, and the client lists it apart, drawn on no version, until a
    version it measures on clears the stamp (``_measured``). Those stamped
    so already are left out."""
    return {r["id"]: {**r["revert"], "unplaced": hash} for r in rows
            if r["revert"].get("hash") != hash and r["revert"].get("unplaced") != hash}


def settle(ws: str, page_id: str) -> None:
    """The page's open file rows measured on the version of its file the
    page shows (``settled``), and written: a compare-and-update under the
    write lock, as the text ranges' run writes (the page still showing that
    version, each row's record as it was read; else measured once more).
    On a version nothing measures on, each is stamped ``unplaced``
    instead. Nothing while the file's bytes are not that version (a round
    is on its way, and settles then); none closed while an agent works in
    its vault, whose turn's end settles the page itself
    (``journal_file``). Never raises."""
    try:
        for _attempt in range(2):
            with connect_pages_db(ws) as conn:
                rows = _open_rows(conn, page_id)
            if not rows:
                return
            found = _page_text(ws, page_id)
            if found is None:
                return
            text, hash = found
            if text is None:
                measured, closed = unplaced(rows, hash), {}
            else:
                measured, closed = settled(text, rows, closing=not _at_work(ws, page_id))
            if not measured and not closed:
                return
            if _write_settled(ws, page_id, hash, rows, measured, closed):
                agent_changes.nudge(rows[0]["account"], ws, page_id)
                return
    except Exception:  # noqa: BLE001 — a replacement or a turn's end never fails for it
        log.exception(f"[file-changes] settling the suggestions of {page_id}")


def _write_settled(ws: str, page_id: str, hash: str, rows: list[dict], measured: dict, closed: dict) -> bool:
    """``settle``'s write; False when the page's document or a row moved
    since they were read (nothing written)."""

    with connect_pages_db(ws) as conn:
        write_lock(conn)
        row = conn.execute("SELECT properties FROM unified_blocks WHERE id = ?", (page_id,)).fetchone()
        if (not row or file_hash(page_document(load_props(row[0]))) != hash
                or _open_rows(conn, page_id) != rows):
            conn.rollback()
            return False
        _write_rows(conn, measured, closed, page_now())
        conn.commit()
    return True


# --- a decision on the file -------------------------------------------------------------

class Refused(RevertError):
    """A decision on a file row that did not happen: the ``conflict`` kind
    its answer carries, which the client words and none of which can be
    forced, ``detail`` in English, a revert's answer as every route that
    decides a change gives it (``ai_revert.RevertError``)."""

    def __init__(self, conflict: str, detail: str, status: int = 409, *, hash: str | None = None):
        super().__init__(status, detail, conflict)
        self.hash = hash

    def body(self) -> dict:
        """``RevertError``'s answer, with ``hash``, the digest of what the file
        holds now, where it is known (the text editor's ``file_changed``)."""
        return {**super().body(), **({"hash": self.hash} if self.hash is not None else {})}


def changed(hash: str) -> Refused:
    """The current revision for a stale text save or attachment replacement."""
    return Refused(FILE_CHANGED, "The file changed since it was read.", hash=hash)


_PAUSED = "The synced folder is paused or choosing its files."


def _paused(link: dict) -> bool:
    from . import folder_links

    return bool(link["status"].get(folder_links.PAUSED)) or folder_links.choosing(link)


def _vault(ws: str, page_id: str, *, missing_ok: bool = False) -> tuple[dict, str] | None:
    """The work folder of this server that keeps the page, and the page's
    file's path in it (``folder_links.page_file``, its directory checked to
    be the vault's own); Refused where Gamma writes none now: its directory
    not its own, not a work folder's file here, the vault paused or choosing
    its files, its maker no longer an editor of the workspace (``may_edit``,
    which its rounds ask too), refused as things stand (``check_vault``)."""
    from . import folder_links

    try:
        found = folder_links.page_file(ws, page_id, "file")
    except folder_links.LinkError as e:
        raise Refused(VAULT_OFFLINE, str(e)) from e
    if found is None or not folder_links.work_folder_link(found[0]):
        if missing_ok:
            return None
        raise Refused(VAULT_REFUSED, "This file is not kept by a synced folder on this computer.")
    link, rel = found
    if _paused(link):
        raise Refused(VAULT_PAUSED, _PAUSED)
    if not folder_links.may_edit(ws, link["created_by"]):
        raise Refused(VAULT_REFUSED, "The synced folder's maker can no longer edit this workspace.")
    try:
        folder_links.check_vault(link, earlier=True)
    except folder_links.LinkError as e:
        raise Refused(VAULT_REFUSED, str(e)) from e
    return link, rel


def _restored(lines: list[str], i: int, j: int, was: str, put: str) -> str:
    """The lines ``put`` as they go in place of ``lines[i:j]`` (which hold
    ``was``, a record's side, by ``key``): as recorded where those lines
    are still its bytes, else each line end ``put`` has given the end those
    lines use now (for none, the line's above or below, else the file's
    most common): a file whose line ends an editor rewrote since gets no
    line of the old kind back. A line with an end keeps one; a last line
    without one gains none where it goes at the file's end, and gains that
    end (else ``\\n``) where lines follow it now, so it is never joined to
    the next."""
    end = (_common_end(lines[i:j]) or (_end(lines[i - 1]) if i else "")
           or (_end(lines[j]) if j < len(lines) else "") or _common_end(lines))
    out = put if i < j and "".join(lines[i:j]) == was else _ended(put, end)
    if out and j < len(lines) and not _end(out):
        out += end or "\n"
    return out


def _check_writable(target: Path, *, new: bool = False) -> None:
    """Atomic replacement needs write access to the directory. A restore
    creates any missing directories below the nearest existing one."""
    if not new and (not (target.stat().st_mode & 0o222) or not os.access(target, os.W_OK)):
        raise Refused(FILE_UNREADABLE, "The file is read-only on disk. Check its write permissions.")
    if os.name == "posix":
        parent = next(p for p in target.parents if p.exists()) if new else target.parent
        if not (parent.stat().st_mode & 0o222) or not os.access(parent, os.W_OK):
            raise Refused(FILE_UNREADABLE, "The folder is read-only on disk. Check its write permissions.")


def _replace_checked(ws: str, page_id: str, link: dict, rel: str, before: bytes, after: bytes) -> None:
    """Check the bytes and write access after the temporary file is flushed.

    A directory may allow replacing a read-only file. Respect the file's
    own permissions as well. A rename is not a compare-and-swap. Preserve
    any unexpected bytes it displaced, including during restoration.
    """
    from . import folder_links
    from .vault import disk as vault_disk, store as vault_store

    root = folder_links.dest_of(link)

    def check():
        target = vault_disk.path(root, rel)
        limit = max(FILE_MAX, len(before))
        with target.open("rb") as f:
            current = f.read(limit + 1)
        if current != before:
            if len(current) <= limit:
                vault_store.keep(link["id"], rel, current, always=True)
            folder_links.mark(ws, page_id, at_once=True)
            raise Refused(FILE_CHANGED, "The file changed since it was read.",
                          hash=content_digest(current) if len(current) <= limit else None)
        _check_writable(target)

    # The first attempt publishes the edit. Only restore over bytes we
    # wrote ourselves. If another save races that restoration, give the
    # newer bytes one chance too, then leave them safely in history.
    for attempt in range(3):
        try:
            replaced = vault_disk.replace_note(root, rel, after, verify=check).replaced
        except (OSError, Refused) as e:
            if not attempt or (isinstance(e, Refused) and e.conflict == FILE_CHANGED):
                raise
            log.warning(f"[file-changes] {rel}: the concurrent save is in the vault's history: {e}")
            break
        if replaced is None or replaced == before:
            if not attempt:
                return
            raise Refused(FILE_CHANGED, "The file changed as it was written.", hash=content_digest(after))
        vault_store.keep(link["id"], rel, replaced, always=True)
        if not attempt:
            folder_links.mark(ws, page_id, at_once=True)
        before, after = after, replaced
    raise Refused(FILE_CHANGED, "The file kept changing as it was written. Check the vault's history.")


def _decision_row(conn, change_id: str):
    return conn.execute("SELECT revert, kept_at, undone_at, at FROM agent_changes WHERE id = ?",
                        (change_id,)).fetchone()


class _Decision(NamedTuple):
    """Reject, Undo or Redo of a row, or reopening the decision ``reopen``
    names (its stamp). ``row`` is the journal row as read. A write fills
    ``splice`` (``_splice``) and ``written`` (``over``)."""
    id: str
    page_id: str
    row: tuple
    redo: bool
    source: str
    stamp: str
    open_only: bool = False
    reopen: str | None = None
    splice: tuple[int, int, str, str] | None = None
    written: bytes = b""

    @property
    def unaccept(self) -> bool:
        """Reopening an Accept, which writes no bytes."""
        return self.reopen is not None and not self.row[2] and bool(self.row[1])

    def over(self, ws: str, data: bytes) -> "_Decision":
        splice = _splice(data, json.loads(self.row[0]), redo=self.redo, reopen=self.reopen is not None)
        if splice is None:
            settle(ws, self.page_id)
            raise Refused(FILE_CHANGED, "The file changed there since; nothing was put back.")
        _, offset, taken, put = splice
        written = data[:offset] + put.encode("utf-8") + data[offset + len(taken.encode("utf-8")):]
        return self._replace(splice=splice, written=written)

    def persist(self, conn) -> None:
        """The journal entry of a write, in its transaction. A Reject keeps
        its exact splice, for reopening it while those bytes stand."""
        rec = json.loads(self.row[0])
        i, offset, taken, put = self.splice
        if self.reopen is not None:
            rec.pop("rejected", None)
            rec.update(before=taken, after=put)
            new = Text.of(self.written.decode("utf-8-sig"), content_digest(self.written))
            rec = _among(new, rec, _open_rows(conn, self.page_id), i, i + len(lines_of(put)))
            updated = conn.execute("UPDATE agent_changes SET undone_at = '', revert = ? "
                                   "WHERE id = ? AND undone_at = ? AND kept_at = ''",
                                   (json.dumps(rec), self.id, self.reopen))
            if not updated.rowcount:
                raise RevertError(404, agent_changes.GONE)
        elif self.redo:
            rec.pop("rejected", None)
            conn.execute("UPDATE agent_changes SET undone_at = '', kept_at = ?, revert = ? WHERE id = ?",
                         (self.stamp, json.dumps(rec), self.id))
        else:
            if self.open_only:
                rec["rejected"] = {"hash": content_digest(self.written), "index": i, "offset": offset,
                                   "written": put, "taken": taken}
            conn.execute("UPDATE agent_changes SET undone_at = ?, revert = ? WHERE id = ?",
                         (self.stamp, json.dumps(rec), self.id))


def _accepted(text: Text, rec: dict, rows: list[dict]) -> dict:
    """A kept hunk measured on the file as it stands now. Its lines and
    all their context must still stand together, at just one place. Check
    what a Reject there would take, including another deletion's seam."""
    i = place(text, rec, whole_context=True)
    if i is None:
        raise Refused(FILE_CHANGED, "The file changed there since.")
    j = i + len(lines_of(rec["after"]))
    before = _keys(rec["before"])
    # A deletion at an edge may still match on the one side it has,
    # with the deleted lines back on the other.
    if before and (text.keys[i:i + len(before)] == before or
                   (i == j and not rec["above"] and i >= len(before) and text.keys[i - len(before):i] == before)):
        raise Refused(FILE_CHANGED, "Those lines were put back since.")
    return _among(text, rec, rows, i, j, reject=Hunk(i, j, i, i + len(before)))


def _among(text: Text, rec: dict, rows: list[dict], i: int, j: int, *, reject: Hunk | None = None) -> dict:
    """Measure a reopened hunk with its context cut at the open rows on
    either side, as in ``settled``. For Undo Accept, refuse a place where
    ``reject`` would take or touch another suggestion."""
    lo, hi = 0, len(text.lines)
    for row in rows:
        span = _span(text, row["revert"])
        if span is None:
            continue
        x, y = span
        if reject and (_takes(reject, x, y) or j == x or y == i):
            raise Refused(FILE_CHANGED, "Another suggestion touches these lines.")
        if y <= i:
            lo = max(lo, y)
        if x >= j:
            hi = min(hi, x)
    return _measured(text, rec, i, j, lo, hi)


def _splice(data: bytes, rec: dict, *, redo: bool, reopen: bool) -> tuple[int, int, str, str] | None:
    """The line index, byte offset, text to take and text to put there.
    Keep the offset too: removing lines can bring a CR and LF together
    into one line end, so the seam no longer falls between lines."""
    digest = content_digest(data)
    rejected = rec.get("rejected") if reopen else None
    if rejected and rejected["hash"] == digest:
        offset, written = rejected["offset"], rejected["written"]
        if not 0 <= offset <= len(data) or not data.startswith(written.encode("utf-8"), offset):
            return None
        return rejected["index"], offset, written, rejected["taken"]
    decoded = strict(data)
    if decoded is None:
        raise Refused(FILE_UNREADABLE, "The file is no UTF-8 text now.")
    text, mark = decoded
    lines = lines_of(text)
    side, other = ("before", "after") if redo else ("after", "before")
    span = _span(Text(lines, digest), rec, side)
    if span is None:
        return None
    i, j = span
    offset = len(mark) + len("".join(lines[:i]).encode("utf-8"))
    return i, offset, "".join(lines[i:j]), _restored(lines, i, j, rec[side], rec[other])


def revert(ws: str, change: dict, *, redo: bool = False, reader: str = "", open_only: bool = False,
           reopen: str | None = None) -> dict:
    """Reject (an open row) or Undo (a kept one) puts the hunk's ``before``
    back, Redo its ``after``, at the one place the other side stands now.
    An open_only rejection skips an already accepted change and records
    its exact splice. With ``reopen``, undo only the decision bearing that
    stamp: an Accept after checking the file (``_accepted``), a Reject by
    putting back the lines it took. Serialize the read and write with
    saves and Accept; the local vault also excludes an agent's turn. A
    stored version and the decision commit together, with no new
    suggestion for the inverse. ``reader``: the account deciding, refused
    (403) on a file it set to Reading. → ``{page_id, state, noop?,
    stamp?}``; Refused otherwise."""
    from . import folder_links
    from .local_agents import runner

    page_id = change["page_id"]
    with _saving_text(ws, page_id) as page_lock, page_lock:
        with connect_pages_db(ws) as conn:
            source = _source(conn, page_id)
        if source is None:
            raise Refused(VAULT_REFUSED, "This page no longer holds a synced text file.")
        local = _vault(ws, page_id) if source.doc["at"] == "path" else None
        with (lock(local[0]["id"]) if local else nullcontext()), agent_changes.decision_lock(ws):
            with connect_pages_db(ws) as conn:
                row = _decision_row(conn, change["id"])
                if page_reading.reading(conn, reader, page_id, surface="file"):
                    raise page_reading.PageReading(page_id, status=403, surface="file")
            if row is None:  # joined into another, or dropped, by a turn meanwhile
                if reopen is not None:
                    raise RevertError(404, agent_changes.GONE)
                raise Refused(FILE_CHANGED, agent_changes.GONE)
            state = UNDONE if row[2] else KEPT if row[1] else OPEN
            if reopen is not None:
                if not agent_changes.decided_by(reopen, row[3], row[1], row[2]):
                    return {"page_id": page_id, "noop": True, "state": state}
            elif agent_changes.noop(state, redo) or (open_only and state != OPEN):
                return {"page_id": page_id, "noop": True, "state": state}
            if local and runner.at_work([local[0]["id"]]):
                raise Refused(AGENT_WORKING, "An agent is working in this synced folder now.")
            decision = _Decision(change["id"], page_id, row, redo or reopen is not None, change["source"],
                                 page_now(), open_only=open_only, reopen=reopen)
            if local:
                _revert_local(ws, decision, *local)
            else:
                _revert_stored(ws, decision, source, reader)
    agent_changes.nudge(change.get("account") or "", ws, page_id)
    if local and not decision.unaccept:
        folder_links.mark(ws, page_id, at_once=True)
    if reopen is not None:
        return {"page_id": page_id, "state": OPEN}
    return {"page_id": page_id, "noop": False, "state": KEPT if redo else UNDONE,
            **({"stamp": decision.stamp} if open_only and not redo else {})}


def _unaccept(ws: str, decision: _Decision, data: bytes | None) -> None:
    """Reopen an Accept, writing no bytes, once the hunk still stands
    where a Reject would take it. A file too large to read is not checked."""
    rec = json.loads(decision.row[0])
    decoded = strict(data) if data is not None and len(data) <= FILE_MAX else None
    with connect_pages_db(ws) as conn:
        write_lock(conn)
        if decoded is not None:
            rec = _accepted(Text.of(decoded[0], content_digest(data)), rec, _open_rows(conn, decision.page_id))
        updated = conn.execute("UPDATE agent_changes SET kept_at = '', revert = ? "
                               "WHERE id = ? AND kept_at = ? AND undone_at = ''",
                               (json.dumps(rec), decision.id, decision.reopen))
        if not updated.rowcount:
            raise RevertError(404, agent_changes.GONE)
        conn.commit()


def _revert_stored(ws: str, decision: _Decision, source: "_Source", reader: str) -> None:
    reason = source.readonly(ws, False, decision=decision)
    if reason:
        raise Refused("", reason, 403)
    try:
        data = _stored_bytes(ws, source.doc)
    except NotEditable as e:
        if not decision.unaccept:
            raise Refused(FILE_UNREADABLE, e.detail) from e
        data = None
    if decision.unaccept:
        return _unaccept(ws, decision, data)
    decoded = strict(data)
    if decoded is None:
        raise Refused(FILE_UNREADABLE, "The file is no UTF-8 text now.")
    decision = decision.over(ws, data)
    try:
        _store_text(ws, decision.page_id, source, Text.of(decoded[0], content_digest(data)), decision.written,
                    account=reader, decision=decision)
    except NotEditable as e:
        raise Refused(FILE_UNREADABLE, e.detail) from e



def _revert_local(ws: str, decision: _Decision, link: dict, rel: str) -> None:
    """The file read in place, written by the vault's atomic replace with
    the bytes it replaced kept in the vault's history."""
    from . import external_edits, folder_links
    from .vault import disk as vault_disk, store as vault_store

    page_id = decision.page_id
    root = folder_links.dest_of(link)
    try:
        folder_links.not_in_the_cloud(root, rel)
        data = _bounded(root, rel) if decision.unaccept else vault_disk.read(root, rel)
    except folder_links.LinkError as e:
        raise Refused(FILE_UNREADABLE, str(e)) from e
    except OSError as e:  # vault_disk.Outside among them
        raise Refused(FILE_UNREADABLE, f"The file cannot be read now: {e}.") from e
    if data is None:
        raise Refused(FILE_UNREADABLE, "The file is not there now.")
    if decision.unaccept:
        return _unaccept(ws, decision, data)
    if external_edits.pending(link, page_id, data):
        folder_links.mark(ws, page_id, at_once=True)
        raise Refused(FILE_CHANGED, "The file has new changes. Review them after sync.")
    decision = decision.over(ws, data)
    # Each external save can be a new version even within the vault's
    # normal history window. Preserve it before a destructive write.
    external = decision.source == agent_changes.EXTERNAL
    if external:
        vault_store.keep(link["id"], rel, data, always=True)
    try:
        _replace_checked(ws, page_id, link, rel, data, decision.written)
    except PermissionError as e:
        raise Refused(FILE_UNREADABLE, "Another program holds the file: try again in a moment.") from e
    except OSError as e:
        raise Refused(FILE_UNREADABLE, f"The file cannot be written now: {e}.") from e
    if not external:
        vault_store.keep(link["id"], rel, data)
    external_edits.remember(link["id"], page_id, rel, decision.written)
    external_edits.wrote(link["id"], rel, decision.written)
    with connect_pages_db(ws) as conn:
        decision.persist(conn)
        conn.commit()

# --- the text editor ----------------------------------------------------------------------

# Why a work folder's text file is not edited in Gamma (400 ``reason``), beside
# ``TOO_LARGE`` (past FILE_MAX): not UTF-8 text, a line past LINE_MAX Unicode
# code points (the code view's cut), a cloud placeholder, a NUL in it, and a
# Reviewing save whose suggestion could not be journaled (refused before it
# writes).
NOT_UTF8, LONG_LINE, PLACEHOLDER, BINARY, UNTRACKABLE = ("not_utf8", "long_line", "placeholder", "binary",
                                                         "untrackable")


class NotEditable(Exception):
    """A text file, or a text, Gamma's editor does not read or write: the
    ``reason`` its 400 answer carries, ``detail`` in English."""

    def __init__(self, reason: str, detail: str):
        super().__init__(detail)
        self.reason, self.detail = reason, detail


def _editable(data: bytes) -> tuple[str, bytes]:
    """``(text, mark)`` of bytes the editor edits (``strict``), at most
    ``FILE_MAX``, no NUL, no line past ``LINE_MAX`` code points; else
    NotEditable."""
    if len(data) > FILE_MAX:
        raise NotEditable(TOO_LARGE, "The file is larger than Gamma edits (1 MiB).")
    if doctext.decode(data).binary:
        raise NotEditable(BINARY, "The file holds bytes that are not text.")
    found = strict(data)
    if found is None:
        raise NotEditable(NOT_UTF8, "The file is not UTF-8 text, so it is not edited here.")
    if any(_long(line) for line in lines_of(found[0])):
        raise NotEditable(LONG_LINE, f"A line of the file is longer than Gamma edits ({LINE_MAX:,} characters).")
    return found


def _bounded(root: Path, rel: str) -> bytes | None:
    """The file's bytes, read once and at most ``FILE_MAX`` + 1 of them (a
    longer file answers the first part), None where it is gone."""
    from .vault import disk as vault_disk

    try:
        with vault_disk.path(root, rel).open("rb") as f:
            return f.read(FILE_MAX + 1)
    except FileNotFoundError:
        return None


# A disconnected PUT keeps running in its worker. Recovery must see the
# result of every outstanding save, including one still preparing its bytes.
_text_idle = threading.Condition()
_text_writers: dict[tuple[str, str], tuple[int, threading.Lock]] = {}


@contextmanager
def _saving_text(ws: str, page_id: str):
    key = ws, page_id
    with _text_idle:
        n, page_lock = _text_writers.get(key, (0, threading.Lock()))
        _text_writers[key] = n + 1, page_lock
    try:
        yield page_lock
    finally:
        with _text_idle:
            n, _ = _text_writers[key]
            if n == 1:
                del _text_writers[key]
                _text_idle.notify_all()
            else:
                _text_writers[key] = n - 1, page_lock


ONLINE_OFF = ("Update Gamma on the computer that keeps this folder, or turn on editing there, "
              "to edit its files here.")


class _Source(NamedTuple):
    folder: str
    doc: dict
    mark: dict | None
    path: str

    def readonly(self, ws: str, disk: bool, *, decision: _Decision | None = None) -> str:
        if disk:
            marks.check_keeper(self.mark)
            if self.doc["at"] != "store" or not (self.mark and self.mark["keeper"]):
                raise Refused("", "Only the folder's keeper may send files.", 403)
        reason = elsewhere.kept_elsewhere(ws)
        restore = decision and (decision.unaccept or not decision.redo
                                or decision.source in (agent_changes.EXTERNAL, agent_changes.CONFLICT))
        if not disk and not reason and self.doc["at"] == "store" and not (
                self.mark and self.mark["keeper"] and (self.mark["edit"] or restore)):
            return ONLINE_OFF
        return reason


def _source(conn, page_id: str) -> _Source | None:
    """Only a live work-folder page whose document is text. Use the
    document's recorded format even for a name with no extension."""
    row = conn.execute("SELECT properties FROM unified_blocks WHERE id = ? AND parent_id = 'root' "
                       "AND work_folder IS NOT NULL", (page_id,)).fetchone()
    props = load_props(row[0]) if row else {}
    folder, doc = work_folder_of(props), page_document(props)
    if not folder or not doc or doc["format"] != "text":
        return None
    if doc["at"] == "path" and config.folder_links_enabled():
        return _Source(folder, doc, None, "")
    if doc["at"] not in ("store", "listed"):
        return None
    tree = marks.Tree.read(conn)
    return _Source(folder, doc, tree.mark(folder), paths.page_path(tree, props) or doc["name"])


def _stored_bytes(ws: str, doc: dict) -> bytes:
    from .documents.text_anchors import version_bytes

    if doc["at"] == "listed" or (doc["size"] or 0) > FILE_MAX:
        raise NotEditable(TOO_LARGE, "The file is larger than Gamma edits (1 MiB).")
    try:
        return version_bytes(ws, doc, doc["hash"], FILE_MAX)
    except (ValueError, OSError) as e:
        if (storage.size(ws, doc["file"]) or 0) > FILE_MAX:
            raise NotEditable(TOO_LARGE, "The file is larger than Gamma edits (1 MiB).") from e
        raise Refused(FILE_UNREADABLE, "The stored file cannot be read now.") from e


def read_text(ws: str, page_id: str, *, disk: bool = False) -> dict | None:
    """One complete, bounded read after pending saves. The hash includes
    the byte-order mark and exact line ends, the text omits the mark.
    A paused or choosing vault still serves its files read-only."""
    from . import folder_links

    with _text_idle:
        if not _text_idle.wait_for(lambda: (ws, page_id) not in _text_writers, timeout=folder_links.ROUND_WAIT_S):
            raise Refused("", "A save is still in progress. Try again in a moment.", 503)
    with connect_pages_db(ws) as conn:
        source = _source(conn, page_id)
    if source is None:
        return None
    reason = source.readonly(ws, disk)
    if source.doc["at"] == "path":
        found = folder_links.page_file(ws, page_id, "file")
        if found is None or not folder_links.work_folder_link(found[0]):
            return None
        link, rel = found
        if _paused(link):
            reason = _PAUSED + " Resume it to edit the file here."
        data = _read_local(folder_links.dest_of(link), rel)
        if data is None:
            return None
    else:
        data = _stored_bytes(ws, source.doc)
    text, _ = _editable(data)
    return {"text": text, "hash": content_digest(data), "editable": not reason, **({"reason": reason} if reason else {})}


def _read_local(root: Path, rel: str) -> bytes | None:
    from . import folder_links
    from .vault import disk as vault_disk

    try:
        st = vault_disk.lstat(root, rel)
        if st is not None and vault_disk._placeholder(st):
            raise NotEditable(PLACEHOLDER, "The file is in the cloud, not on this computer: keep it on this "
                                           "device first.")
        data = None if st is None else _bounded(root, rel)
    except OSError as e:  # vault_disk.Outside among them
        raise folder_links.LinkError(f"The file cannot be read now: {e}.") from e
    return data


def _with_ends(old: list[str], text: str) -> str:
    """``text`` (the editor's, its lines ended as it likes) with the line ends
    of the file it replaces (``old``, ``lines_of``): of a file whose lines
    end one way, every line ended so; of a mixed one, each line that
    stands unchanged (an exact line correspondence: the common head and
    tail, then difflib's matcher, no cap) as it was, any other line ended
    the most common way. A last line keeps the editor's choice of an end
    or none."""
    new = lines_of(text)
    common = _common_end(old) or "\n"
    out = [_bare(line) + common if _end(line) else line for line in new]
    if len({_end(line) for line in old} - {""}) <= 1:
        return "".join(out)
    ko, kn = [key(x) for x in old], [key(x) for x in new]
    head = 0
    while head < len(ko) and head < len(kn) and ko[head] == kn[head]:
        out[head] = old[head]
        head += 1
    tail = 0
    while tail < len(ko) - head and tail < len(kn) - head and ko[-1 - tail] == kn[-1 - tail]:
        out[len(kn) - 1 - tail] = old[len(ko) - 1 - tail]
        tail += 1
    for tag, i1, i2, j1, _j2 in SequenceMatcher(None, ko[head:len(ko) - tail], kn[head:len(kn) - tail],
                                                autojunk=False).get_opcodes():
        if tag == "equal":
            for k in range(i2 - i1):
                out[head + j1 + k] = old[head + i1 + k]
    return "".join(out)


def _candidate(old: str, mark: bytes, text: str | bytes, *, exact: bool) -> bytes:
    """The keeper sends the bytes it will compare next round. A person's
    text carries neither a reliable line ending nor a byte-order mark."""
    if isinstance(text, bytes):
        return text
    try:
        return text.encode() if exact else mark + _with_ends(lines_of(old), text).encode()
    except UnicodeEncodeError as e:
        raise NotEditable(BINARY, "The text holds characters a file cannot keep.") from e


def _save_plan(ws: str, page_id: str, path: str, old: Text, new: Text, by: Author | None,
               deciding: str = "") -> _JournalPlan:
    plan = _plan_file(ws, page_id, path, old, new, by, TURN_MAX, deciding=deciding)
    if plan.why in (TOO_MANY, TOO_LARGE):
        raise NotEditable(UNTRACKABLE, "This change is too large to track as a suggestion; switch to "
                                       "Editing to save it.")
    return plan


def write_text(ws: str, page_id: str, text: str | bytes, base: str, *, account: str, by: Author,
               batch_id: str = "") -> dict | None:
    """Save a work folder's text against one exact version. Prepare the
    stored bytes before taking either the page or the decision lock."""
    disk = by.source != agent_changes.PERSON
    with _saving_text(ws, page_id) as page_lock:
        with connect_pages_db(ws) as conn:
            source = _source(conn, page_id)
            if source is None:
                return None
            reason = source.readonly(ws, disk)
            if reason:
                raise Refused("", reason, 403)
            if not disk and source.doc["at"] == "store" and page_reading.reading(conn, account, page_id, surface="file"):
                raise page_reading.PageReading(page_id, surface="file")
        if source.doc["at"] == "path":
            return _write_local(ws, page_id, text, base, account, by)
        if source.doc["at"] != "listed" and base != source.doc["hash"]:
            raise changed(source.doc["hash"])
        old, mark = _editable(_stored_bytes(ws, source.doc))
        written = _candidate(old, mark, text, exact=disk)
        with page_lock:
            return _store_text(ws, page_id, source, Text.of(old, base), written,
                               account=account, by=by, batch_id=batch_id)


def _store_text(ws: str, page_id: str, source: _Source, old: Text, written: bytes, *, account: str,
                by: Author | None = None, decision: _Decision | None = None, batch_id: str = "") -> dict:
    """Publish a new stored version and its journal together. The caller
    holds the page lock. A decision holds the decision lock already."""
    from . import folder_links, upload_gc
    from .auth import DISK_CLIENT
    from .computers import registry
    from .ops import OpError
    from .routers import pages

    disk = by is not None and by.source != agent_changes.PERSON
    digest = content_digest(written)
    noop = digest == old.hash and not decision
    new = Text.of(_editable(written)[0], digest) if not noop else None

    def check(conn):
        live = _source(conn, page_id)
        if not live or live.folder != source.folder:
            raise Refused(VAULT_REFUSED, "This file is no longer in the synced folder.")
        reason = live.readonly(ws, disk, decision=decision)
        if reason or not folder_links.may_edit(ws, account):
            raise Refused("", reason or "You can no longer edit this workspace.", 403)
        if live.doc != source.doc:
            raise changed(live.doc["hash"])
        if not disk and page_reading.reading(conn, account, page_id, surface="file"):
            raise page_reading.PageReading(page_id, status=403 if decision else 423, surface="file")
        if decision and _decision_row(conn, decision.id) != decision.row:
            raise Refused(FILE_CHANGED, "The suggestion changed since it was read.")
        return not noop

    def rows(conn):
        plan.persist(conn, page_id, by)
        if decision:
            decision.persist(conn)

    staged = ""
    try:
        for attempt in range(3):
            if not noop:
                plan = _save_plan(ws, page_id, source.path, old, new, by, decision.id if decision else "")
                if not attempt:
                    try:
                        name, existed = storage.store_file(ws, written, source.doc["ext"])
                    except OSError as e:
                        raise Refused(FILE_UNREADABLE, "The file cannot be stored now.") from e
                    if not existed:
                        staged = name
            try:
                with nullcontext() if decision else agent_changes.decision_lock(ws):
                    pages.replace_attachment(ws, page_id, digest, actor=account, owner=account,
                                             client=DISK_CLIENT if disk else "text", format="text",
                                             ext=source.doc["ext"], size=len(written), keep_format=True,
                                             check_held=False, check=check, rows=rows,
                                             text_save=True, settle_files=False, batch_id=batch_id)
                staged = ""
                break
            except _Replan:
                continue
        else:
            raise Refused(FILE_CHANGED, "The file's suggestions kept changing. Try again.", hash=old.hash)
    except OpError as e:
        raise Refused(e.conflict, e.detail, e.status) from e
    finally:
        if staged:  # a lost comparison must not leave a month's worth of failed autosaves
            try:
                upload_gc.retain(ws, staged, keep_s=3600)
            except Exception as e:
                log.warning(f"[uploads] {page_id}: could not shorten the life of {staged}: {e}")
    if not noop and by is not None:
        agent_changes.nudge(by.account, ws, page_id)
    if not disk and digest != old.hash:
        registry.files_changed(ws, source.folder)
    return {"hash": digest, "noop": noop}


def _write_local(ws: str, page_id: str, text: str, base: str, account: str, by: Author) -> dict | None:
    """Write the file in place.

    Under the vault's round lock (as ``folder_links.write_note``, waited
    for ``ROUND_WAIT_S``), then its review ``lock``, then the decision
    lock, the vault checked again inside (``_vault``). Refused (409) while
    an agent works there, where Gamma writes none now (``_vault``), for a
    file that cannot be read, and where the disk holds other bytes than
    ``base`` (``file_changed`` with their digest; the page's round marked);
    PageReading (423) on a file ``account`` set to Reading. The new bytes
    keep the file's byte-order mark and line ends (``_with_ends``), and
    must be text the editor edits (``_editable``: NotEditable otherwise),
    as must, in Reviewing, the suggestion they make (``_save_plan``:
    ``untrackable``), both checked before anything is written. An external
    save still to be reviewed is observed first (``external_edits``), so it
    keeps its own credit. The vault's history keeps the bytes replaced
    (always, unless they are what Gamma itself last wrote there: a burst
    of the editor's saves keeps its first); the write is the vault's
    atomic replace, a save met between the read and the rename written
    back and refused (``file_changed``), as a decision's. Then the change
    is journaled (``journal_file``: in Reviewing the person's own
    suggestions, in Editing none, the rows it changed closed either way),
    the bytes accounted for (``external_edits.remember``), the round's
    shortcut set (``external_edits.wrote``) and the page's round marked at
    once."""
    from . import external_edits, folder_links
    from .local_agents import runner
    from .vault import disk as vault_disk, store as vault_store

    found = _vault(ws, page_id, missing_ok=True)
    if found is None:
        return None
    link_id = found[0]["id"]
    round_lock = folder_links._lock(link_id)
    if not round_lock.acquire(timeout=folder_links.ROUND_WAIT_S):
        raise Refused(VAULT_OFFLINE, "The synced folder is syncing: try again in a moment.")
    try:
        with lock(link_id), agent_changes.decision_lock(ws):
            link, rel = _vault(ws, page_id)
            if link["id"] != link_id:
                raise Refused(VAULT_REFUSED, "The file is kept by another synced folder now.")
            if runner.at_work([link_id]):
                raise Refused(AGENT_WORKING, "An agent is working in this synced folder now.")
            with connect_pages_db(ws) as conn:
                if page_reading.reading(conn, account, page_id, surface="file"):
                    raise page_reading.PageReading(page_id, surface="file")
            root = folder_links.dest_of(link)
            try:
                folder_links.not_in_the_cloud(root, rel)
                data = _bounded(root, rel)
            except folder_links.LinkError as e:
                raise Refused(FILE_UNREADABLE, str(e)) from e
            except OSError as e:  # vault_disk.Outside among them
                raise Refused(FILE_UNREADABLE, f"The file cannot be read now: {e}.") from e
            if data is None:
                raise Refused(FILE_UNREADABLE, "The file is not there now.")
            if len(data) > FILE_MAX:
                raise Refused(FILE_CHANGED, "The file changed since: it is larger than Gamma edits now.")
            digest = content_digest(data)
            if digest != base:
                folder_links.mark(ws, page_id, at_once=True)
                raise changed(digest)
            old_text, mark = _editable(data)
            written = _candidate(old_text, mark, text, exact=False)
            if written == data:
                return {"hash": digest, "noop": True}
            try:
                _check_writable(vault_disk.path(root, rel))
            except OSError as e:
                raise Refused(FILE_UNREADABLE, f"The file cannot be written now: {e}.") from e
            new_text, _ = _editable(written)
            if external_edits.pending(link, page_id, data):
                external_edits.observe(link, page_id, rel, data, track=True)
            old, new = Text.of(old_text, digest), Text.of(new_text, content_digest(written))
            plan = _save_plan(ws, page_id, rel, old, new, by)
            vault_store.keep(link_id, rel, data, always=external_edits.last_written(link_id, rel) != digest)
            try:
                _replace_checked(ws, page_id, link, rel, data, written)
            except FileNotFoundError as e:
                raise Refused(FILE_UNREADABLE, "The file is not there now.") from e
            except PermissionError as e:
                raise Refused(FILE_UNREADABLE, "Another program holds the file: try again in a moment.") from e
            except OSError as e:
                raise Refused(FILE_UNREADABLE, f"The file cannot be written now: {e}.") from e
            journaled = journal_file(ws, page_id, rel, old, new, by, TURN_MAX, plan=plan)
            if journaled.why and journaled.why != NO_CHANGE:
                log.warning(f"[file-changes] {rel}: a save from the text editor is not journaled ({journaled.why})")
            external_edits.remember(link_id, page_id, rel, written)
            external_edits.wrote(link_id, rel, written)
    finally:
        folder_links._let_go(link_id, round_lock)
    folder_links.mark(ws, page_id, at_once=True)
    return {"hash": content_digest(written), "noop": False}


# --- what a turn is told ----------------------------------------------------------------

def undone_since(ws: str, account: str, conversation: str, since: str) -> list[str]:
    """The places (``path:line`` or ``path:first-last``) of the file changes
    of ``conversation``'s turns that were undone after ``since`` (the
    conversation's last turn's end), for the next turn's prompt: places
    alone, never a line of a file (gamma/documents/text.py ``is_secret``'s
    files included), at most 50."""
    if not (account and conversation and since):
        return []
    with connect_pages_db(ws) as conn:
        rows = conn.execute("SELECT revert FROM agent_changes WHERE account = ? AND source = ? AND kind = ? "
                            "AND undone_at > ? ORDER BY at", (account, COMPUTER, KIND, since)).fetchall()
    out = []
    for (raw,) in rows:
        try:
            rec = json.loads(raw)
        except ValueError:
            continue
        if not any(t.get("conversation") == conversation for t in rec.get("turns") or () if isinstance(t, dict)):
            continue
        n = max(1, len(lines_of(rec.get("before") or "")))
        line = int(rec.get("line") or 1)
        out.append(f"{rec.get('path')}:{line}" if n == 1 else f"{rec.get('path')}:{line}-{line + n - 1}")
    return out[:50]
