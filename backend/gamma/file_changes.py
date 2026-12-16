"""The journal of changes to a work folder's text files, and the decisions
on its rows. A change comes from a local agent, an external save
(gamma/external_edits.py), a person typing in Gamma's text editor, or the
keeper's save of a disk edit or a conflict from another computer
(gamma/text_editor.py). See docs/dev/ai.md "Reviewing changes",
docs/dev/work_folders.md "Reviewing external edits" and
docs/dev/synced_folders.md.

A turn of an agent on this computer (gamma/local_agents/runner.py) in a work
folder of this server copies the folder's tracked text files before its
agent starts (``checkpoint``) and compares each with the disk at its end
(``journal``). Each hunk (gamma/file_hunks.py) is one row of the workspace's
``agent_changes`` on the file's page, open if the account was Reviewing
files when the turn started, else kept. ``journal_file`` folds a change
into the author's open rows and measures the page's suggestions on the
version the change left, whether or not the vault's round has taken it
yet. Its plan (``_plan_file``) is made before the write lock and written
under it while the page's open rows still stand (``_JournalPlan``): the
editor plans a save before it writes, and a stored file's new version
commits in one transaction with its rows.

``settle`` measures a page's open rows on every new version of its file
and closes those whose lines no longer stand (``file_hunks.settled``).

Reject (of an open row) and Undo (of a kept one) put a hunk's ``before``
back in the file, Redo its ``after`` (``revert``), at the one place its
lines stand. A file read in place is written by the vault's atomic
replace under this module's lock of the vault (which the copy takes too,
so no decision writes while an agent works), the bytes it replaced kept
in the vault's history. For a file stored on this server, the new
version and the decision commit in one transaction, through the editor's
save (``text_editor._store_text``). A stored file still needs a keeper.
With online editing off, only a disk or conflict change can be redone.
Reopening an Accept checks the hunk against the file and its other open
rows. Reopening a Reject reverses the exact splice it wrote while those
bytes still stand, else goes by Redo. Both leave the suggestion open.

The editor builds on this module: its locks, the bounded reads
(``_bounded``, ``_read_to_write``), ``_vault``, ``Refused`` and the
journal's plan. So this module imports gamma/text_editor.py only at call
time, inside the decisions: ``revert`` for the page's save lock and its
source document, ``_revert_stored`` (which ``revert`` calls) for a stored
file's read and save.
"""
import codecs
import json
import os
import threading
import time
import zlib
from collections.abc import Callable
from contextlib import nullcontext
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import NamedTuple

from . import agent_changes, file_hunks, page_reading
from .agent_changes import KEPT, OPEN, UNDONE
from .ai_revert import RevertError
from .blocks_store import load_json, load_props, write_lock
from .db import connect_pages_db, format_stamp, page_now
from .documents import text as doctext
from .documents.model import file_hash, page_document
from .logbuf import log
from .storage import content_digest

COMPUTER = agent_changes.COMPUTER
KIND = agent_changes.FILE
TOOL = "edit_file"
FILE_MAX = 1 << 20          # the largest file a turn's copy holds
COPY_MAX = 64 << 20         # the most bytes one copy holds
COPY_S = 3.0                # the longest a copy reads
TURN_MAX = agent_changes.KEEP_PER_CONNECTION  # the most rows one turn journals: its prune never takes its own
CARD_CHARS = 64_000         # the most characters of hunks a turn's message keeps for its card
# What a refusal of a decision says (409), each a conflict kind the client words: none can be forced.
FILE_CHANGED, FILE_UNREADABLE = "file_changed", "file_unreadable"
AGENT_WORKING, VAULT_PAUSED, VAULT_OFFLINE, VAULT_REFUSED = ("agent_working", "vault_paused", "vault_offline",
                                                            "vault_refused")


# --- the journal's rows ------------------------------------------------------------------

_OPEN_FILES = ("SELECT id, account, source, at, revert FROM agent_changes WHERE page_id = ? AND kind = ? "
               "AND kept_at = '' AND undone_at = '' ORDER BY at, id")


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
    first, n = rec["line"], len(file_hunks.lines_of(rec["after"]))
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
# row; a record past ``file_hunks.fits``; more rows than were left; the page's rows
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
    holds that changed, is still UTF-8 text and fits (``file_hunks.fits``), while the
    turn has rows left of ``TURN_MAX``. A file the copy left out
    (``Copy.skipped``) that changed is the turn's too where its review
    base is still the version the vault had as the copy left it out
    (``_skipped_change``). Never raises: a file that fails is logged and
    listed by the card as changed, as before."""
    from . import external_edits

    by, out, left, chars = file_hunks.Author.turn(turn), [], TURN_MAX, CARD_CHARS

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
                    "added": sum(len(file_hunks.lines_of(r["after"])) for r in written.records),
                    "removed": sum(len(file_hunks.lines_of(r["before"])) for r in written.records),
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
                written = journal_file(ws, was.page_id, path, file_hunks.Text.of(old[0], was.hash),
                                       file_hunks.Text.of(new[0], content_digest(data)), by, left)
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


def _skipped_change(ws: str, copy: Copy, path: str, was: Skipped, by: file_hunks.Author,
                    left: int) -> Journaled | None:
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
            written = journal_file(ws, was.page_id, path, file_hunks.Text.of(old[0], was.hash),
                                   file_hunks.Text.of(new[0], content_digest(data)), by, left)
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

    def persist(self, conn, page_id: str, by: file_hunks.Author | None) -> Journaled:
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


def _plan_file(ws: str, page_id: str, path: str, old: file_hunks.Text, new: file_hunks.Text,
               by: file_hunks.Author | None, left: int, *, deciding: str = "") -> _JournalPlan:
    """Fold the author's change into the open rows and settle the rest on
    the new version, before the write lock. An inverse makes no suggestion."""
    with connect_pages_db(ws) as conn:
        rows = _open_rows(conn, page_id)
    if deciding:
        measured, closed = file_hunks.settled(new, [r for r in rows if r["id"] != deciding])
        return _JournalPlan(rows, measured=measured, closed=closed)
    fold = file_hunks.folded(old, new.lines, rows, by=by, path=path, hash=new.hash)
    if len(fold.rows) > left:
        return _JournalPlan(rows, why=TOO_MANY)
    if not all(file_hunks.fits(rec) for _, rec in fold.rows):
        return _JournalPlan(rows, why=TOO_LARGE)
    planned = [(row_id or agent_changes.new_id(), not row_id, rec) for row_id, rec in fold.rows]
    ours, gone = {row_id for row_id, _, _ in planned}, {*fold.dropped, *fold.kept, *fold.undone}
    others = [r for r in rows if r["id"] not in ours and r["id"] not in gone]
    measured, closed = file_hunks.settled(new, [*others, *({"id": i, "revert": rec} for i, _, rec in planned)],
                                          at=fold.moved)
    planned = [(row_id, made, measured.get(row_id, rec)) for row_id, made, rec in planned]
    closing = {**{i: s for i, s in closed.items() if i not in ours},
               **{i: KEPT for i in fold.kept}, **{i: UNDONE for i in fold.undone}}
    remeasured = {r["id"]: measured[r["id"]] for r in others if r["id"] in measured}
    if not (planned or fold.dropped or closing or remeasured):
        return _JournalPlan(rows, why=NO_CHANGE)
    return _JournalPlan(rows, planned, fold.dropped, remeasured, closing)


def journal_file(ws: str, page_id: str, path: str, old: file_hunks.Text, new: file_hunks.Text,
                 by: file_hunks.Author, left: int, *, plan: _JournalPlan | None = None) -> Journaled:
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

def _page_text(ws: str, page_id: str) -> tuple[file_hunks.Text | None, str] | None:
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
    return (file_hunks.Text.of(decoded[0], hash) if decoded else None), hash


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
    version it measures on clears the stamp (``file_hunks._measured``). Those stamped
    so already are left out."""
    return {r["id"]: {**r["revert"], "unplaced": hash} for r in rows
            if r["revert"].get("hash") != hash and r["revert"].get("unplaced") != hash}


def settle(ws: str, page_id: str) -> None:
    """The page's open file rows measured on the version of its file the
    page shows (``file_hunks.settled``), and written: a compare-and-update under the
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
                measured, closed = file_hunks.settled(text, rows, closing=not _at_work(ws, page_id))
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


# --- the file, as the editor and the decisions write it -----------------------------------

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


def _bounded(root: Path, rel: str) -> bytes | None:
    """The file's bytes, read once and at most ``FILE_MAX`` + 1
    of them (a longer file answers the first part), None where it is gone."""
    from .vault import disk as vault_disk

    try:
        with vault_disk.path(root, rel).open("rb") as f:
            return f.read(FILE_MAX + 1)
    except FileNotFoundError:
        return None


def _read_to_write(root: Path, rel: str, read: Callable[[Path, str], bytes | None]) -> bytes:
    """The file in place, read by ``read`` (``_bounded`` or the vault's
    whole read) before a decision or a save writes it; Refused
    (``file_unreadable``) where it cannot be read or is not there."""
    from . import folder_links

    try:
        folder_links.not_in_the_cloud(root, rel)
        data = read(root, rel)
    except folder_links.LinkError as e:
        raise Refused(FILE_UNREADABLE, str(e)) from e
    except OSError as e:  # vault_disk.Outside among them
        raise Refused(FILE_UNREADABLE, f"The file cannot be read now: {e}.") from e
    if data is None:
        raise Refused(FILE_UNREADABLE, "The file is not there now.")
    return data


# --- a decision on the file -------------------------------------------------------------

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
            new = file_hunks.Text.of(self.written.decode("utf-8-sig"), content_digest(self.written))
            rec = _among(new, rec, _open_rows(conn, self.page_id), i, i + len(file_hunks.lines_of(put)))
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


def _accepted(text: file_hunks.Text, rec: dict, rows: list[dict]) -> dict:
    """A kept hunk measured on the file as it stands now. Its lines and
    all their context must still stand together, at just one place. Check
    what a Reject there would take, including another deletion's seam."""
    i = file_hunks.place(text, rec, whole_context=True)
    if i is None:
        raise Refused(FILE_CHANGED, "The file changed there since.")
    j = i + len(file_hunks.lines_of(rec["after"]))
    before = file_hunks._keys(rec["before"])
    # A deletion at an edge may still match on the one side it has,
    # with the deleted lines back on the other.
    if before and (text.keys[i:i + len(before)] == before or
                   (i == j and not rec["above"] and i >= len(before) and text.keys[i - len(before):i] == before)):
        raise Refused(FILE_CHANGED, "Those lines were put back since.")
    return _among(text, rec, rows, i, j, reject=file_hunks.Hunk(i, j, i, i + len(before)))


def _among(text: file_hunks.Text, rec: dict, rows: list[dict], i: int, j: int, *,
           reject: file_hunks.Hunk | None = None) -> dict:
    """Measure a reopened hunk with its context cut at the open rows on
    either side, as in ``file_hunks.settled``. For Undo Accept, refuse a place where
    ``reject`` would take or touch another suggestion."""
    lo, hi = 0, len(text.lines)
    for row in rows:
        span = file_hunks._span(text, row["revert"])
        if span is None:
            continue
        x, y = span
        if reject and (file_hunks._takes(reject, x, y) or j == x or y == i):
            raise Refused(FILE_CHANGED, "Another suggestion touches these lines.")
        if y <= i:
            lo = max(lo, y)
        if x >= j:
            hi = min(hi, x)
    return file_hunks._measured(text, rec, i, j, lo, hi)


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
    lines = file_hunks.lines_of(text)
    side, other = ("before", "after") if redo else ("after", "before")
    span = file_hunks._span(file_hunks.Text(lines, digest), rec, side)
    if span is None:
        return None
    i, j = span
    offset = len(mark) + len("".join(lines[:i]).encode("utf-8"))
    return i, offset, "".join(lines[i:j]), file_hunks._restored(lines, i, j, rec[side], rec[other])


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
    from . import folder_links, text_editor  # local: the editor imports this module
    from .local_agents import runner

    page_id = change["page_id"]
    with text_editor._saving_text(ws, page_id) as page_lock, page_lock:
        with connect_pages_db(ws) as conn:
            source = text_editor._source(conn, page_id)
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
            rec = _accepted(file_hunks.Text.of(decoded[0], content_digest(data)), rec,
                            _open_rows(conn, decision.page_id))
        updated = conn.execute("UPDATE agent_changes SET kept_at = '', revert = ? "
                               "WHERE id = ? AND kept_at = ? AND undone_at = ''",
                               (json.dumps(rec), decision.id, decision.reopen))
        if not updated.rowcount:
            raise RevertError(404, agent_changes.GONE)
        conn.commit()


def _revert_stored(ws: str, decision: _Decision, source, reader: str) -> None:
    """The file stored on this server (``source``, the editor's
    ``text_editor._Source``), its new version published by the editor's
    save with the decision in its transaction (``text_editor._store_text``)."""
    from . import text_editor  # local: the editor imports this module

    reason = source.readonly(ws, False, decision=decision)
    if reason:
        raise Refused("", reason, 403)
    try:
        data = text_editor._stored_bytes(ws, source.doc)
    except text_editor.NotEditable as e:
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
        text_editor._store_text(ws, decision.page_id, source, file_hunks.Text.of(decoded[0], content_digest(data)),
                                decision.written, account=reader, decision=decision)
    except text_editor.NotEditable as e:
        raise Refused(FILE_UNREADABLE, e.detail) from e


def _revert_local(ws: str, decision: _Decision, link: dict, rel: str) -> None:
    """The file read in place, written by the vault's atomic replace with
    the bytes it replaced kept in the vault's history."""
    from . import external_edits, folder_links
    from .vault import disk as vault_disk, store as vault_store

    page_id = decision.page_id
    root = folder_links.dest_of(link)
    data = _read_to_write(root, rel, _bounded if decision.unaccept else vault_disk.read)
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
        n = max(1, len(file_hunks.lines_of(rec.get("before") or "")))
        line = int(rec.get("line") or 1)
        out.append(f"{rec.get('path')}:{line}" if n == 1 else f"{rec.get('path')}:{line}-{line + n - 1}")
    return out[:50]
