"""Review changes to a work folder's text files, from a local agent or
an external save (gamma/external_edits.py). See docs/dev/ai.md "Reviewing
changes" and docs/dev/work_folders.md "Reviewing external edits".

A turn of an agent on this computer (gamma/local_agents/runner.py) in a work
folder of this server copies the folder's tracked text files before its
agent starts (``checkpoint``) and compares each with the disk at its end
(``journal``). Each changed run of lines is a **hunk**, journaled as one row
of the workspace's ``agent_changes`` on the file's page: source
``COMPUTER``, kind ``KIND``, tool ``TOOL``, its record the lines before and
after with up to ``CONTEXT`` unchanged lines on either side (``record``).
The account the turn is for decides the row's state as the turn starts:
open while it is Reviewing (a suggestion), else kept. A region of a file
has at most one open suggestion of an account: a later turn's change of
it folds into that row (``folded``).

The server measures a hunk, the client draws it: ``place`` finds a hunk's
lines in a version of the file, and ``settle`` measures a page's open
rows on every new version of its file (``routers.pages.replace_attachment``)
and closes those whose lines no longer stand: undone where the lines they
replaced stand again, kept where someone edited them (``settled``). A
turn's journal does the same for its page on the version the turn left,
in its own transaction, whether or not the vault's round has taken that
version yet.

Reject (of an open row) and Undo (of a kept one) put a hunk's ``before``
back in the file on disk, Redo its ``after`` (``revert``): at the one
place its lines stand, under this module's lock of the vault (which the
copy takes too, so no decision writes while an agent works), by the
vault's atomic replace, the bytes it replaced kept in the vault's history.

Pure parts first (``lines_of``, ``hunks``, ``records``, ``Text``,
``place``, ``folded``, ``settled``: tests/test_file_changes.py), then the
copy, the journal, settle and the revert, which import the vault and the
runner inside their functions.
"""

import codecs
import json
import re
import threading
import time
import zlib
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from difflib import SequenceMatcher
from pathlib import Path
from typing import NamedTuple

from . import agent_changes
from .agent_changes import KEPT, OPEN, UNDONE
from .ai_revert import RevertError
from .blocks_store import load_json, write_lock
from .db import connect_pages_db, format_stamp, page_now
from .documents import text as doctext
from .logbuf import log
from .storage import content_digest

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


class Hunk(NamedTuple):
    """A changed run of lines: old lines ``a``–``b`` became new lines
    ``c``–``d`` (0-based, ends excluded; an empty side is a seam)."""
    a: int
    b: int
    c: int
    d: int


def hunks(old: list[str], new: list[str]) -> list[Hunk]:
    """The hunks from ``old`` to ``new`` (``lines_of``' lines), in order:
    the common head and tail set aside, difflib's matcher (no autojunk) over
    the rest, each run of changed lines one hunk, at least one unchanged
    line between two. Past ``MAX_HUNKS``, or a middle past ``MAX_LINES``,
    the change is one hunk from its first changed line to its last."""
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


def _context(lines: list[str], i: int, j: int, lo: int, hi: int) -> tuple[str, str]:
    """``(above, below)``: the unchanged lines a record keeps beside its
    lines ``[i, j)`` of ``lines``, up to ``CONTEXT`` on either side, never
    past ``lo`` above nor ``hi`` below (where its neighbours end and begin)."""
    return "".join(lines[max(lo, i - CONTEXT):i]), "".join(lines[j:min(hi, j + CONTEXT)])


def fits(rec: dict) -> bool:
    """Whether a record can be journaled: at most ``RECORD_MAX`` characters,
    and no line of it longer than the code view shows (``LINE_MAX``)."""
    texts = (rec["before"], rec["after"], rec["above"], rec["below"])
    return sum(map(len, texts)) <= RECORD_MAX and all(
        len(_bare(line)) <= LINE_MAX for text in texts for line in lines_of(text))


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


def place(text: Text, rec: dict, side: str = "after") -> int | None:
    """Where ``rec``'s ``side`` stands in ``text`` (its ``after``; with
    ``before``, the lines it replaced): the index of its first line (of the
    line after the seam, for an empty side), or None. Each rule takes one
    place or none, and two places a rule allows are no place:

    1. on the version it was measured on (``hash``), at ``line``, its lines
       checked (``after`` only);
    2. its lines (an empty side: a seam) with ``above`` and ``below`` both
       standing whole beside them, once in the file;
    3. else with one of them standing, once;
    4. else its lines alone (not an empty side), once within ``NEAR`` lines
       of ``line``.

    An empty side of the context stands nowhere: it is no constraint. An
    empty side with no context at all is a whole file's, which stands in an
    empty file alone.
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

    if side == "after" and rec.get("hash") == text.hash and 0 <= hint <= len(keys) - n and lines_at(hint):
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
    both = [i for i in candidates if above_at(i) and below_at(i)]
    if both:
        return both[0] if len(both) == 1 else None
    one = [i for i in candidates if above_at(i) or below_at(i)]
    if one or not want:
        return one[0] if len(one) == 1 else None
    near = [i for i in candidates if abs(i - hint) <= NEAR]
    return near[0] if len(near) == 1 else None


def _span(text: Text, rec: dict, side: str = "after") -> tuple[int, int] | None:
    """``place``'s answer as the lines ``[i, j)`` the side holds."""
    i = place(text, rec, side)
    return None if i is None else (i, i + len(lines_of(rec.get(side) or "")))


def _measured(text: Text, rec: dict, i: int, j: int, lo: int, hi: int) -> dict:
    """``rec`` measured anew on ``text``: its lines at ``[i, j)``, its
    context cut at ``lo`` and ``hi`` (``_context``)."""
    above, below = _context(text.lines, i, j, lo, hi)
    return {**rec, "hash": text.hash, "line": i + 1, "above": above, "below": below}


def settled(text: Text, rows: list[dict], *, closing: bool = True) -> tuple[dict, dict]:
    """What a page's open file rows (``rows``: ``{id, revert}``) are on the
    version ``text``: ``(measured, closed)``. ``measured`` is ``{id:
    record}`` of each row whose ``after`` stands there, measured anew, only
    where that changes its record (its version, its line, its context);
    ``closed`` is ``{id: state}`` of the others: ``undone`` where its
    ``before`` stands where its ``after`` was (put back by hand, or by a
    Reject that wrote and was not recorded), else ``kept`` (its lines were
    edited since). ``closing`` False (an agent works there now): nothing
    closes."""
    placed, lost = [], []
    for row in rows:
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


# --- a turn folded in ------------------------------------------------------------------

@dataclass
class Fold:
    """What a turn's change of one file writes in the journal: ``rows``,
    ``(id or None, record)`` per hunk in the file's order (an id: the open
    row that hunk becomes; None: a new row), ``dropped`` the open rows it
    joined into another or that the agent put back itself, ``kept`` another
    account's open rows the turn took as they stood."""
    rows: list[tuple[str | None, dict]] = field(default_factory=list)
    dropped: list[str] = field(default_factory=list)
    kept: list[str] = field(default_factory=list)


def _meet(a: int, b: int, x: int, y: int) -> bool:
    """Whether the lines ``[a, b)`` and ``[x, y)`` meet: they overlap, or one
    is a seam inside or at the end of the other."""
    if a < b and x < y:
        return a < y and x < b
    if a == b and x == y:
        return a == x
    return x <= a <= y if a == b else a <= x <= b


def folded(old: Text, new: list[str], rows: list[dict], *, account: str, path: str, hash: str,
           turn: dict | None) -> Fold:
    """A turn's change of a file, from ``old`` (its copy as the turn found
    it) to ``new`` (``lines_of`` the file as it left it, the version
    ``hash``), folded into the page's open file rows (``rows``: ``{id,
    account, at, revert}``) of ``account``, the account the turn is for;
    ``turn`` is the turn as a record's ``turns`` names it.

    External edits have no turn and use the empty account. Replace a
    changed external suggestion's id so an old Reject cannot take back
    a newer save unseen. Agent turns keep stable ids for their chat cards.

    The review base is ``old`` with each of the account's rows that stands
    there put back to its ``before``, and the hunks are the base's against
    ``new``. Each hunk, in the file's order, takes the oldest of the
    account's rows it meets that no earlier hunk took (its record replaced,
    ``turn`` added to its ``turns``), else is a new row: a suggestion split
    in two keeps its id on its first part. A row of the account no hunk
    takes was joined into another or put back by the agent, and is dropped.
    Another account's row a hunk meets is kept: the turn took it as it
    stood, and the hunk, whose ``before`` holds its lines, is a suggestion
    of its own, so a Reject never takes another account's work. A row the
    turn left as it was (its hunk's lines are its own) is not written, and
    a row that does not stand in ``old`` is left alone: ``settle`` measures
    the one and closes the other."""
    own, others = [], []
    for row in rows:
        span = _span(old, row["revert"])
        if span:
            (own if row["account"] == account else others).append((*span, row))
    own.sort(key=lambda p: (p[0], p[1]))
    base: list[str] = []
    mine, shifts, at, shift = [], [], 0, 0   # shifts: (where a row put back ends in ``old``, the shift past it)
    for i, j, row in own:
        if i < at:      # two suggestions of one account over one line cannot be: the later is left alone
            continue
        before = lines_of(row["revert"]["before"])
        base += old.lines[at:i]
        mine.append((len(base), len(base) + len(before), row))
        base += before
        shift += len(before) - (j - i)
        shifts.append((j, shift))
        at = j
    base += old.lines[at:]

    def in_base(i: int) -> int:
        """Where the line ``i`` of ``old``, outside the rows put back, is in the base."""
        moved = 0
        for end, total in shifts:
            if end > i:
                break
            moved = total
        return i + moved

    theirs = [(in_base(i), in_base(i) + (j - i), row) for i, j, row in others]
    found = hunks(base, new)
    recs = records(base, new, found, path=path, hash=hash)
    fold, taken, met_others = Fold(), set(), set()
    for h, rec in zip(found, recs):
        met = sorted((r for x, y, r in mine if _meet(h.a, h.b, x, y)), key=lambda r: (r["at"], r["id"]))
        free = next((r for r in met if r["id"] not in taken), None)
        if free and (rec["before"], rec["after"]) == (free["revert"]["before"], free["revert"]["after"]):
            taken.add(free["id"])
        elif free and turn:
            taken.add(free["id"])
            fold.rows.append((free["id"], {**rec, "turns": [*free["revert"].get("turns", []), turn]}))
        else:
            fold.rows.append((None, {**rec, "turns": [turn] if turn else []}))
        met_others.update(r["id"] for x, y, r in theirs if _meet(h.a, h.b, x, y))
    fold.dropped = [r["id"] for _, _, r in mine if r["id"] not in taken]
    fold.kept = sorted(met_others)
    return fold


# --- the journal's rows ------------------------------------------------------------------

_OPEN_FILES = ("SELECT id, account, at, revert FROM agent_changes WHERE page_id = ? AND kind = ? "
               "AND kept_at = '' AND undone_at = '' ORDER BY at, id")


def _open_rows(conn, page_id: str) -> list[dict]:
    """The page's open file rows, oldest first, each with ``raw``, its
    record as stored (what a compare-and-update compares)."""
    out = []
    for row_id, account, at, raw in conn.execute(_OPEN_FILES, (page_id, KIND)).fetchall():
        try:
            rec = json.loads(raw)
        except ValueError:
            continue
        if isinstance(rec, dict) and isinstance(rec.get("before"), str) and isinstance(rec.get("after"), str):
            out.append({"id": row_id, "account": account, "at": at, "revert": rec, "raw": raw})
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
class Copy:
    """A turn's copy of a work folder's tracked text files (``checkpoint``),
    by their path in the vault."""
    link_id: str
    root: Path
    files: dict[str, Copied] = field(default_factory=dict)


def text_pages(ws: str, page_ids) -> set[str]:
    """The pages among ``page_ids`` whose document is a text file with its
    bytes (format ``text``, not listed): its stored format, not its name's."""
    from .documents.model import page_document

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
    then the most recently changed first, until ``COPY_MAX`` or ``COPY_S``.
    A cloud placeholder is never read (its bytes are not brought down).
    Held in memory for the turn, never stored."""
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
        track = current is not None and external_edits.reviewing(current)
        for path in order:
            if time.monotonic() > end:
                break
            try:
                st = vault_disk.lstat(root, path)
                if st is None or vault_disk._placeholder(st) or st.st_size > FILE_MAX or total + st.st_size > COPY_MAX:
                    continue
                read_at = time.time()
                data = vault_disk.read(root, path)
            except OSError:  # vault_disk.Outside among them
                continue
            if len(data) > FILE_MAX:
                continue
            page, digest = rows[path]["page_id"], content_digest(data)
            if digest != rows[path]["hash"] and track and not doctext.is_secret(path):
                # A save between sync and this turn belongs to the external
                # editor. Account for it before the agent starts writing.
                external_edits.observe(current, page, path, data, track=True)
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


def journal(ws: str, copy: Copy, turn: Turn) -> list[dict]:
    """The rows of a turn's changes to the files of its copy written, each
    page's other open rows measured on the version the turn left
    (``journal_file``): → what the turn's message keeps for its card,
    ``[{path, page_id, ids, added, removed, hunks, more}]`` (``hunks`` the
    rows' records as the turn left them, ``{id, line, before, after,
    above, below}``, at most ``CARD_CHARS`` of them in all; ``more``, how
    many it left out). A file journals all its hunks or none: one the copy
    holds that changed, is still UTF-8 text and fits (``fits``), while the
    turn has rows left of ``TURN_MAX``. Never raises: a file that fails is
    logged and listed by the card as changed, as before."""
    from . import external_edits

    out, left, chars = [], TURN_MAX, CARD_CHARS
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
                                       Text.of(new[0], content_digest(data)), turn, left)
                external_edits.remember(copy.link_id, was.page_id, path, data)
        except Exception:  # noqa: BLE001 — the turn's end goes on; the file is listed as changed
            log.exception(f"[file-changes] journaling {path} of turn {turn.turn}")
            continue
        if not written:
            continue
        ids, recs = written
        left -= len(ids)
        shown = []
        for row_id, rec in zip(ids, recs):
            size = sum(len(rec[k]) for k in ("before", "after", "above", "below"))
            if size <= chars:
                chars -= size
                shown.append({"id": row_id, **{k: rec[k] for k in ("line", "before", "after", "above", "below")}})
        out.append({"path": path, "page_id": was.page_id, "ids": ids,
                    "added": sum(len(lines_of(r["after"])) for r in recs),
                    "removed": sum(len(lines_of(r["before"])) for r in recs),
                    "hunks": shown, "more": len(recs) - len(shown)})
    return out


def journal_file(ws: str, page_id: str, path: str, old: Text, new: Text, turn: Turn | None,
                 left: int) -> tuple[list[str], list[dict]] | None:
    """One file's change from ``old`` to ``new`` (a turn, or an external
    save with turn=None) written in one transaction: its fold (``folded``) into
    the page's open rows, the rows its hunks are in the file's order, the
    dropped ones deleted, another account's met ones kept; and the page's
    other open rows measured on ``new``, those whose lines no longer stand
    there closed (``settled``): the turn's end, after which nothing of the
    turn writes the file, settles the page whether or not its round has
    taken the version yet. Planned on the page's open rows, written under
    the write lock once they are read again unchanged (else planned
    again), the account's decided ``computer`` rows pruned. → ``(ids,
    records)`` of the hunks it wrote, in the file's order (none where the
    turn only put suggestions back); None when it writes nothing: no
    change, a record that does not fit, or more rows than ``left``."""
    account = turn.account if turn else ""
    source = COMPUTER if turn else agent_changes.EXTERNAL
    agent = json.dumps(turn.agent if turn else {})
    for _attempt in range(3):
        with connect_pages_db(ws) as conn:
            rows = _open_rows(conn, page_id)
        fold = folded(old, new.lines, rows, account=account, path=path, hash=new.hash,
                      turn=turn.named() if turn else None)
        if not (fold.rows or fold.dropped or fold.kept) or len(fold.rows) > left or not all(
                fits(rec) for _, rec in fold.rows):
            return None
        planned = [(row_id or agent_changes.new_id(), not row_id, rec) for row_id, rec in fold.rows]
        ours, gone = {row_id for row_id, _, _ in planned}, set(fold.dropped) | set(fold.kept)
        others = [r for r in rows if r["id"] not in ours and r["id"] not in gone]
        measured, closed = settled(new, [*others, *({"id": i, "revert": rec} for i, _, rec in planned)])
        planned = [(row_id, made, measured.get(row_id, rec)) for row_id, made, rec in planned]
        now = datetime.now(timezone.utc)
        at = iter(_stamps(now, len(planned)))
        with connect_pages_db(ws) as conn:
            write_lock(conn)
            if [(r["id"], r["raw"]) for r in _open_rows(conn, page_id)] != [(r["id"], r["raw"]) for r in rows]:
                conn.rollback()
                continue
            for row_id, made, rec in planned:
                stamp = next(at)
                if not made:
                    conn.execute("UPDATE agent_changes SET revert = ?, summary = ? WHERE id = ?",
                                 (json.dumps(rec), _summary(rec), row_id))
                    continue
                conn.execute("INSERT INTO agent_changes (id, account, source, token_id, agent, at, tool, kind, "
                             "block_id, page_id, summary, revert, kept_at) VALUES (?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, "
                             "?, ?)", (row_id, account, source, agent, stamp, TOOL, KIND,
                                       page_id, page_id, _summary(rec), json.dumps(rec),
                                       stamp if turn and not turn.reviewing else ""))
            if fold.dropped:
                conn.execute(f"DELETE FROM agent_changes WHERE id IN ({', '.join('?' * len(fold.dropped))})",
                             fold.dropped)
            _write_rows(conn, {r["id"]: measured[r["id"]] for r in others if r["id"] in measured},
                        {**{i: s for i, s in closed.items() if i not in ours}, **{i: KEPT for i in fold.kept}},
                        page_now())
            agent_changes.prune(conn, account, source, "", now)
            conn.commit()
        agent_changes.nudge(account, ws, page_id)
        return [row_id for row_id, _, _ in planned], [rec for _, _, rec in planned]
    log.warning(f"[file-changes] {path}: the page's suggestions kept moving; the turn's change is not journaled")
    return None


# --- settling a page on a new version ----------------------------------------------------

def _page_text(ws: str, page_id: str) -> tuple[Text, str] | None:
    """``(the page's file as text, its stem)``: the bytes the page's document
    names (stored, or read where it is: ``find_upload_file``), when they
    hash to it and are UTF-8 text of at most ``FILE_MAX``; None otherwise
    (no text file, a round on its way, bytes that are not text)."""
    from .documents.model import file_hash, page_document
    from .documents.text_anchors import version_bytes  # local: it imports the PDF run, which imports much

    with connect_pages_db(ws) as conn:
        row = conn.execute("SELECT parent_id, properties FROM unified_blocks WHERE id = ?", (page_id,)).fetchone()
    view = page_document(load_json(row[1] or "{}") or {}) if row and row[0] == "root" else None
    hash = file_hash(view) if view is not None and view["format"] == "text" else ""
    if not hash:
        return None
    try:
        decoded = strict(version_bytes(ws, view, hash, FILE_MAX))
    except (ValueError, OSError):
        return None
    return (Text.of(decoded[0], hash), hash) if decoded else None


def _at_work(ws: str, page_id: str) -> bool:
    """Whether an agent works now in the vault that keeps the page."""
    from . import folder_links
    from .local_agents import runner

    link = folder_links.vault_of_page(ws, page_id)
    return link is not None and bool(runner.at_work([link["id"]]))


def settle(ws: str, page_id: str) -> None:
    """The page's open file rows measured on the version of its file the
    page shows (``settled``), and written: a compare-and-update under the
    write lock, as the text ranges' run writes (the page still showing that
    version, each row's record as it was read; else measured once more).
    Nothing while the file's bytes are not that version (a round is on its
    way, and settles then); none closed while an agent works in its vault,
    whose turn's end settles the page itself (``journal_file``). Never
    raises."""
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
    from .documents.model import file_hash, page_document

    with connect_pages_db(ws) as conn:
        write_lock(conn)
        row = conn.execute("SELECT properties FROM unified_blocks WHERE id = ?", (page_id,)).fetchone()
        now = {r["id"]: r["raw"] for r in _open_rows(conn, page_id)}
        if not row or file_hash(page_document(load_json(row[0] or "{}") or {})) != hash or any(
                now.get(r["id"]) != r["raw"] for r in rows):
            conn.rollback()
            return False
        _write_rows(conn, measured, closed, page_now())
        conn.commit()
    return True


# --- a decision that writes the file -----------------------------------------------------

class Refused(RevertError):
    """A decision on a file row that did not happen: the ``conflict`` kind
    its answer carries, which the client words and none of which can be
    forced, ``detail`` in English, a revert's answer as every route that
    decides a change gives it (``ai_revert.RevertError``)."""

    def __init__(self, conflict: str, detail: str, status: int = 409):
        super().__init__(status, detail, conflict)


def _vault(ws: str, page_id: str) -> tuple[dict, str]:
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
        raise Refused(VAULT_REFUSED, "This file is not kept by a synced folder on this computer.")
    link, rel = found
    if link["status"].get(folder_links.PAUSED) or folder_links.choosing(link):
        raise Refused(VAULT_PAUSED, "The synced folder is paused or choosing its files.")
    if not folder_links.may_edit(ws, link["created_by"]):
        raise Refused(VAULT_REFUSED, "The synced folder's maker can no longer edit this workspace.")
    try:
        folder_links.check_vault(link, earlier=True)
    except folder_links.LinkError as e:
        raise Refused(VAULT_REFUSED, str(e)) from e
    return link, rel


def revert(ws: str, change: dict, *, redo: bool = False, reader: str = "", open_only: bool = False) -> dict:
    """Reject (an open row) or Undo (a kept one) of a file row, or with
    ``redo`` Redo of an undone one: the hunk's ``before`` (``after`` for a
    redo) written back in the file, at the one place the other side stands
    now (``place``), every other byte as it was, by the vault's atomic
    replace with the file's mode; the vault's history keeps the bytes the
    first of a burst of writes replaced (``vault_store.keep``). Under the
    vault's ``lock``, refused while an agent works there. A save met between
    the read and the rename is written back and kept, and refused. Then
    the row's state is written while concurrent accepts wait. An open_only
    rejection skips an already accepted change. Mark the page for sync: its
    new version settles the page's other rows. ``reader``: the account
    deciding, refused (403) on a page it set to Reading. → ``{page_id,
    noop, state}``; Refused otherwise."""
    from . import external_edits, folder_links, page_reading
    from .local_agents import runner
    from .vault import disk as vault_disk, store as vault_store

    page_id = change["page_id"]
    link, rel = _vault(ws, page_id)
    root = folder_links.dest_of(link)
    side, other = ("before", "after") if redo else ("after", "before")
    with lock(link["id"]), agent_changes.decision_lock(ws):
        if runner.at_work([link["id"]]):
            raise Refused(AGENT_WORKING, "An agent is working in this synced folder now.")
        with connect_pages_db(ws) as conn:
            row = conn.execute("SELECT revert, kept_at, undone_at FROM agent_changes WHERE id = ?",
                               (change["id"],)).fetchone()
            if reader and page_reading.reading(conn, reader, page_id):
                raise page_reading.PageReading(page_id, status=403)
        if row is None:  # joined into another, or dropped, by a turn meanwhile
            raise Refused(FILE_CHANGED, agent_changes.GONE)
        state = UNDONE if row[2] else KEPT if row[1] else OPEN
        if agent_changes.noop(state, redo) or (open_only and state != OPEN):
            return {"page_id": page_id, "noop": True, "state": state}
        rec = json.loads(row[0])
        try:
            folder_links.not_in_the_cloud(root, rel)
            data = vault_disk.read(root, rel)
        except folder_links.LinkError as e:
            raise Refused(FILE_UNREADABLE, str(e)) from e
        except OSError as e:  # vault_disk.Outside among them
            raise Refused(FILE_UNREADABLE, f"The file cannot be read now: {e}.") from e
        if external_edits.pending(link, page_id, data):
            folder_links.mark(ws, page_id, at_once=True)
            raise Refused(FILE_CHANGED, "The file has new changes. Review them after sync.")
        decoded = strict(data)
        if decoded is None:
            raise Refused(FILE_UNREADABLE, "The file is no UTF-8 text now.")
        text, mark = decoded
        lines = lines_of(text)
        span = _span(Text(lines, content_digest(data)), rec, side)
        if span is None:
            settle(ws, page_id)
            raise Refused(FILE_CHANGED, "The file changed there since; nothing was put back.")
        i, j = span
        written = mark + "".join([*lines[:i], rec[other], *lines[j:]]).encode("utf-8")
        # Each external save can be a new version even within the vault's
        # normal history window. Preserve it before a destructive write.
        external = change.get("source") == agent_changes.EXTERNAL
        if external:
            vault_store.keep(link["id"], rel, data, always=True)
        try:
            replaced = vault_disk.replace_note(root, rel, written).replaced
        except PermissionError as e:
            raise Refused(FILE_UNREADABLE, "Another program holds the file: try again in a moment.") from e
        except OSError as e:
            raise Refused(FILE_UNREADABLE, f"The file cannot be written now: {e}.") from e
        if replaced is not None and replaced != data:   # a save between the read and the rename: it stands
            vault_store.keep(link["id"], rel, replaced, always=True)   # first: kept whatever comes next
            try:
                vault_disk.replace_note(root, rel, replaced)
            except OSError as e:
                log.warning(f"[file-changes] {rel}: a save met by a Reject is in the vault's history, not "
                            f"written back: {e}")
            raise Refused(FILE_CHANGED, "The file changed as it was written; nothing was put back.")
        if not external:
            vault_store.keep(link["id"], rel, data)
        external_edits.remember(link["id"], page_id, rel, written)
        stamp = page_now()
        with connect_pages_db(ws) as conn:
            if redo:
                conn.execute("UPDATE agent_changes SET undone_at = '', kept_at = ? WHERE id = ?", (stamp, change["id"]))
            else:
                conn.execute("UPDATE agent_changes SET undone_at = ? WHERE id = ?", (stamp, change["id"]))
            conn.commit()
    agent_changes.nudge(change.get("account") or "", ws, page_id)
    folder_links.mark(ws, page_id, at_once=True)
    return {"page_id": page_id, "noop": False, "state": KEPT if redo else UNDONE}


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
