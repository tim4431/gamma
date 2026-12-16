"""Changes to a work folder's text files, by line. The journal
(gamma/file_changes.py), Gamma's text editor (gamma/text_editor.py) and
the decisions (gamma/file_decisions.py) compare two versions of a file as
runs of changed lines (``hunks``). Each record holds the lines before and
after with up to ``CONTEXT`` unchanged lines on either side (``records``).
A person's save keeps the line ends of the file it replaces
(``with_ends``), and a decision the ends the file has where it writes
(``restored``).

A region of a file has at most one open suggestion of an author
(``Author``, an account and a source). A later change by that author
folds into the same row (``folded``). A conflict, the keeper's merge of
a clash with an online edit (``Author.external(conflict=True)``), folds
into none and needs a decision per hunk: a change too large to split
that way is Inseparable. The server measures a hunk and the client
draws it. ``place`` finds the hunk's lines in a version of the file.
``settled`` measures the open rows on a new version and tells the
journal which to close, undone where the lines they replaced stand
again, kept where someone edited them.

Pure: nothing here reads a file, the database or the editor.
"""

import re
from collections import defaultdict
from collections.abc import Callable
from dataclasses import dataclass, field
from difflib import SequenceMatcher
from typing import NamedTuple

from . import agent_changes
from .agent_changes import KEPT, UNDONE
from .documents import text as doctext

MAX_HUNKS = 200             # past this many hunks a file's change is one
MAX_LINES = 5_000           # past this many lines between the common head and tail, one hunk
CONTEXT = 3                 # unchanged lines a record keeps on either side of its hunk
NEAR = 50                   # how far from its old line a hunk's lines alone are looked for
LINE_MAX = doctext.VIEW_LINE_CHARS  # a hunk with a longer line is not journaled: the code view cuts it here
RECORD_MAX = 1_000_000      # the most characters a record holds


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


def keys(text: str) -> list[str]:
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


def restored(lines: list[str], i: int, j: int, was: str, put: str) -> str:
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


def with_ends(old: list[str], text: str) -> str:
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


class Hunk(NamedTuple):
    """A changed run of lines: old lines ``a``–``b`` became new lines
    ``c``–``d`` (0-based, ends excluded; an empty side is a seam)."""
    a: int
    b: int
    c: int
    d: int


class Inseparable(Exception):
    """A conflict's change too large to split into a decision per hunk
    (``hunks`` with ``separate``). The text editor refuses it as
    ``untrackable``."""


def hunks(old: list[str], new: list[str], *, separate=False) -> list[Hunk]:
    """The hunks from ``old`` to ``new`` (``lines_of``' lines), in order:
    the common head and tail set aside, difflib's matcher (no autojunk) over
    the rest, each run of changed lines one hunk, at least one unchanged
    line between two. Past ``MAX_HUNKS``, or a middle past ``MAX_LINES``,
    the change is one hunk from its first changed line to its last.
    A conflict (``separate``) needs a decision per hunk and refuses that
    shortcut: Inseparable instead."""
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
            raise Inseparable("Too many lines to separate the conflicts.")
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
            raise Inseparable("Too many separate conflicts to suggest.")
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


def long(line: str) -> bool:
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
        if long(above[k]):
            above = above[k + 1:]
            break
    for k, line in enumerate(below):
        if long(line):
            below = below[:k]
            break
    return "".join(above), "".join(below)


def fits(rec: dict) -> bool:
    """Whether a record can be journaled: at most ``RECORD_MAX`` characters
    in all, and no line of its ``before`` or ``after`` longer than the code
    view shows (``LINE_MAX``; its context stops before one, ``_context``)."""
    texts = (rec["before"], rec["after"], rec["above"], rec["below"])
    return sum(map(len, texts)) <= RECORD_MAX and not any(
        long(line) for text in (rec["before"], rec["after"]) for line in lines_of(text))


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
    want, above, below = keys(rec.get(side) or ""), keys(rec.get("above") or ""), keys(rec.get("below") or "")
    n = len(want)
    hint = int(rec.get("line") or 1) - 1

    def lines_at(i: int) -> bool:
        return text.keys[i:i + n] == want

    def above_at(i: int) -> bool:
        return bool(above) and i >= len(above) and text.keys[i - len(above):i] == above

    def below_at(i: int) -> bool:
        return bool(below) and text.keys[i + n:i + n + len(below)] == below

    if not whole_context and side == "after" and rec.get("hash") == text.hash \
            and 0 <= hint <= len(text.keys) - n and lines_at(hint):
        return hint
    if want:
        candidates = [i for i in text.at.get(want[0], ()) if i + n <= len(text.keys) and lines_at(i)]
    elif not (above or below):
        return None if text.keys else 0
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
        while up < len(above) and i - 1 - up >= 0 and text.keys[i - 1 - up] == above[-1 - up]:
            up += 1
        down = 0
        while down < len(below) and i + n + down < len(text.keys) and text.keys[i + n + down] == below[down]:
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


def span(text: Text, rec: dict, side: str = "after") -> tuple[int, int] | None:
    """``place``'s answer as the lines ``[i, j)`` the side holds."""
    i = place(text, rec, side)
    return None if i is None else (i, i + len(lines_of(rec.get(side) or "")))


def measured(text: Text, rec: dict, i: int, j: int, lo: int, hi: int) -> dict:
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
        where = (at or {}).get(row["id"])
        if where is None or text.keys[where[0]:where[1]] != keys(row["revert"]["after"]):
            where = span(text, row["revert"])
        (placed.append((*where, row)) if where else lost.append(row))
    placed.sort(key=lambda p: (p[0], p[1]))
    anew = {}
    for k, (i, j, row) in enumerate(placed):
        lo = placed[k - 1][1] if k else 0
        hi = placed[k + 1][0] if k + 1 < len(placed) else len(text.lines)
        rec = measured(text, row["revert"], i, j, min(lo, i), max(hi, j))
        if rec != row["revert"]:
            anew[row["id"]] = rec
    closed = {}
    if closing:
        for row in lost:
            closed[row["id"]] = UNDONE if place(text, row["revert"], "before") is not None else KEPT
    return anew, closed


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
    def turn(cls, turn) -> "Author":
        """A turn of an agent on this computer (``file_changes.Turn``)."""
        return cls(agent_changes.COMPUTER, turn.account, turn.agent, turn.named(),
                   open=turn.reviewing, keeps=True, stable=True)

    @classmethod
    def external(cls, reviewing: bool = True, *, conflict: bool = False) -> "Author":
        """A conflict always proposes the disk's lines over the current
        version, even when they put back an earlier suggestion."""
        if conflict:
            return cls(agent_changes.CONFLICT, "")
        return cls(agent_changes.EXTERNAL, "", open=reviewing, hand=True)

    @classmethod
    def person(cls, account: str, reviewing: bool) -> "Author":
        """A person typing in Gamma's text editor (``text_editor.write_text``)."""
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


def takes(h: Hunk, x: int, y: int) -> bool:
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
    (``restored``). Each hunk, in the file's order, takes the oldest of ``by``'s
    rows it meets (``_meet``) that no earlier hunk took, else is a new row:
    a turn's row keeps its id (``turns`` gaining the turn), so a suggestion
    split in two keeps it on its first part; a hand write's keeps it only
    where its lines are the row's but for their line ends (the record
    stored anew, with the ends the file has now), and is otherwise a new
    row. A row of ``by``'s no hunk takes was joined into another or put
    back, and is dropped. Another author's row a hunk takes (``takes``)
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
    standing = [(*stands, row) for row in rows if (stands := span(old, row["revert"]))]
    own = _apart([p for p in standing if by.owns(p[2])])
    others = sorted((p for p in standing if not by.owns(p[2])), key=lambda p: (p[0], p[1]))
    back = own
    base, at, where = _put_back(old.lines, back)
    found = hunks(base, new, separate=by.source == agent_changes.CONFLICT)
    undone: set[str] = set()
    if by.hand:
        for i, j, row in others:
            if not any(takes(h, where(i), where(i) + j - i) for h in found):
                continue
            trial = sorted([*back, (i, j, row)], key=lambda p: (p[0], p[1]))
            if any(later[0] < earlier[1] for earlier, later in zip(trial, trial[1:])):
                continue
            t_base, t_at, t_where = _put_back(old.lines, trial)
            t_found = hunks(t_base, new)
            if not any(takes(h, *t_at[row["id"]]) for h in t_found):
                back, base, at, where, found = trial, t_base, t_at, t_where, t_found
                undone.add(row["id"])
    mine = [(*at[r["id"]], r) for _, _, r in own]
    theirs = [(where(i), where(i) + (j - i), r) for i, j, r in others if r["id"] not in undone]
    fold, taken, met = Fold(undone=sorted(undone)), set(), set()
    for h, rec in zip(found, records(base, new, found, path=path, hash=hash)):
        rec["before"] = restored(new, h.c, h.d, "", rec["before"])   # in the line ends the file has now
        met.update(r["id"] for x, y, r in theirs if takes(h, x, y))
        if not by.makes():
            continue
        free = next((r for r in sorted((r for x, y, r in mine if _meet(h.a, h.b, x, y)),
                                       key=lambda r: (r["at"], r["id"])) if r["id"] not in taken), None)
        was = free["revert"] if free else None
        if was and (rec["before"], rec["after"]) == (was["before"], was["after"]):
            taken.add(free["id"])
            fold.moved[free["id"]] = (h.c, h.d)
        elif was and (by.stable or (by.hand and (keys(rec["before"]), keys(rec["after"]))
                                    == (keys(was["before"]), keys(was["after"])))):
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
