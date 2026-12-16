"""Write a work folder's text file, whose changes gamma/file_changes.py
journals: a decision on one of its rows, and Gamma's text editor. See
docs/dev/ai.md "Reviewing changes" and docs/dev/work_folders.md "Editing a
text file".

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

Its limits are the journal's (``file_changes.FILE_MAX``,
``file_changes.LINE_MAX``). The vault and the runner are imported inside
the functions.
"""

import json
import os
import threading
from collections.abc import Callable
from contextlib import contextmanager, nullcontext
from difflib import SequenceMatcher
from pathlib import Path
from typing import NamedTuple

from . import agent_changes, config, file_changes, page_reading, storage
from .agent_changes import KEPT, OPEN, UNDONE
from .ai_revert import RevertError
from .blocks_store import load_props, write_lock
from .db import connect_pages_db, page_now
from .documents import text as doctext
from .documents.model import page_document
from .logbuf import log
from .storage import content_digest
from .work_folders import elsewhere, marks, paths
from .work_folders.library import work_folder_of

# What a refusal of a decision says (409), each a conflict kind the client words: none can be forced.
FILE_CHANGED, FILE_UNREADABLE = "file_changed", "file_unreadable"
AGENT_WORKING, VAULT_PAUSED, VAULT_OFFLINE, VAULT_REFUSED = ("agent_working", "vault_paused", "vault_offline",
                                                            "vault_refused")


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


def check_writable(target: Path, *, new: bool = False) -> None:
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
        limit = max(file_changes.FILE_MAX, len(before))
        with target.open("rb") as f:
            current = f.read(limit + 1)
        if current != before:
            if len(current) <= limit:
                vault_store.keep(link["id"], rel, current, always=True)
            folder_links.mark(ws, page_id, at_once=True)
            raise Refused(FILE_CHANGED, "The file changed since it was read.",
                          hash=content_digest(current) if len(current) <= limit else None)
        check_writable(target)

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
            file_changes.settle(ws, self.page_id)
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
            new = file_changes.Text.of(self.written.decode("utf-8-sig"), content_digest(self.written))
            rec = _among(new, rec, file_changes._open_rows(conn, self.page_id), i, i + len(file_changes.lines_of(put)))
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


def _accepted(text: file_changes.Text, rec: dict, rows: list[dict]) -> dict:
    """A kept hunk measured on the file as it stands now. Its lines and
    all their context must still stand together, at just one place. Check
    what a Reject there would take, including another deletion's seam."""
    i = file_changes.place(text, rec, whole_context=True)
    if i is None:
        raise Refused(FILE_CHANGED, "The file changed there since.")
    j = i + len(file_changes.lines_of(rec["after"]))
    before = file_changes._keys(rec["before"])
    # A deletion at an edge may still match on the one side it has,
    # with the deleted lines back on the other.
    if before and (text.keys[i:i + len(before)] == before or
                   (i == j and not rec["above"] and i >= len(before) and text.keys[i - len(before):i] == before)):
        raise Refused(FILE_CHANGED, "Those lines were put back since.")
    return _among(text, rec, rows, i, j, reject=file_changes.Hunk(i, j, i, i + len(before)))


def _among(text: file_changes.Text, rec: dict, rows: list[dict], i: int, j: int, *,
           reject: file_changes.Hunk | None = None) -> dict:
    """Measure a reopened hunk with its context cut at the open rows on
    either side, as in ``settled``. For Undo Accept, refuse a place where
    ``reject`` would take or touch another suggestion."""
    lo, hi = 0, len(text.lines)
    for row in rows:
        span = file_changes._span(text, row["revert"])
        if span is None:
            continue
        x, y = span
        if reject and (file_changes._takes(reject, x, y) or j == x or y == i):
            raise Refused(FILE_CHANGED, "Another suggestion touches these lines.")
        if y <= i:
            lo = max(lo, y)
        if x >= j:
            hi = min(hi, x)
    return file_changes._measured(text, rec, i, j, lo, hi)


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
    decoded = file_changes.strict(data)
    if decoded is None:
        raise Refused(FILE_UNREADABLE, "The file is no UTF-8 text now.")
    text, mark = decoded
    lines = file_changes.lines_of(text)
    side, other = ("before", "after") if redo else ("after", "before")
    span = file_changes._span(file_changes.Text(lines, digest), rec, side)
    if span is None:
        return None
    i, j = span
    offset = len(mark) + len("".join(lines[:i]).encode("utf-8"))
    return i, offset, "".join(lines[i:j]), file_changes._restored(lines, i, j, rec[side], rec[other])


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
        with (file_changes.lock(local[0]["id"]) if local else nullcontext()), agent_changes.decision_lock(ws):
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
    decoded = file_changes.strict(data) if data is not None and len(data) <= file_changes.FILE_MAX else None
    with connect_pages_db(ws) as conn:
        write_lock(conn)
        if decoded is not None:
            rec = _accepted(file_changes.Text.of(decoded[0], content_digest(data)), rec,
                            file_changes._open_rows(conn, decision.page_id))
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
    except file_changes.NotEditable as e:
        if not decision.unaccept:
            raise Refused(FILE_UNREADABLE, e.detail) from e
        data = None
    if decision.unaccept:
        return _unaccept(ws, decision, data)
    decoded = file_changes.strict(data)
    if decoded is None:
        raise Refused(FILE_UNREADABLE, "The file is no UTF-8 text now.")
    decision = decision.over(ws, data)
    try:
        _store_text(ws, decision.page_id, source, file_changes.Text.of(decoded[0], content_digest(data)),
                    decision.written, account=reader, decision=decision)
    except file_changes.NotEditable as e:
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


# --- the text editor ----------------------------------------------------------------------

# Why a work folder's text file is not edited in Gamma (NotEditable's 400
# ``reason``), beside file_changes' ``TOO_LARGE`` (past FILE_MAX) and
# ``UNTRACKABLE`` (a Reviewing save whose suggestion could not be journaled,
# refused before it writes): not UTF-8 text, a line past LINE_MAX Unicode code
# points (the code view's cut), a cloud placeholder, a NUL in it.
NOT_UTF8, LONG_LINE, PLACEHOLDER, BINARY = "not_utf8", "long_line", "placeholder", "binary"


def editable(data: bytes) -> tuple[str, bytes]:
    """``(text, mark)`` of bytes the editor edits (``file_changes.strict``),
    at most ``FILE_MAX``, no NUL, no line past ``LINE_MAX`` code points;
    else NotEditable."""
    if len(data) > file_changes.FILE_MAX:
        raise file_changes.NotEditable(file_changes.TOO_LARGE, "The file is larger than Gamma edits (1 MiB).")
    if doctext.decode(data).binary:
        raise file_changes.NotEditable(BINARY, "The file holds bytes that are not text.")
    found = file_changes.strict(data)
    if found is None:
        raise file_changes.NotEditable(NOT_UTF8, "The file is not UTF-8 text, so it is not edited here.")
    if any(file_changes._long(line) for line in file_changes.lines_of(found[0])):
        raise file_changes.NotEditable(LONG_LINE, "A line of the file is longer than Gamma edits "
                                                  f"({file_changes.LINE_MAX:,} characters).")
    return found


def _bounded(root: Path, rel: str) -> bytes | None:
    """The file's bytes, read once and at most ``FILE_MAX`` + 1 of them (a
    longer file answers the first part), None where it is gone."""
    from .vault import disk as vault_disk

    try:
        with vault_disk.path(root, rel).open("rb") as f:
            return f.read(file_changes.FILE_MAX + 1)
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

    if doc["at"] == "listed" or (doc["size"] or 0) > file_changes.FILE_MAX:
        raise file_changes.NotEditable(file_changes.TOO_LARGE, "The file is larger than Gamma edits (1 MiB).")
    try:
        return version_bytes(ws, doc, doc["hash"], file_changes.FILE_MAX)
    except (ValueError, OSError) as e:
        if (storage.size(ws, doc["file"]) or 0) > file_changes.FILE_MAX:
            raise file_changes.NotEditable(file_changes.TOO_LARGE,
                                           "The file is larger than Gamma edits (1 MiB).") from e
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
    text, _ = editable(data)
    return {"text": text, "hash": content_digest(data), "editable": not reason, **({"reason": reason} if reason else {})}


def _read_local(root: Path, rel: str) -> bytes | None:
    from . import folder_links
    from .vault import disk as vault_disk

    try:
        st = vault_disk.lstat(root, rel)
        if st is not None and vault_disk._placeholder(st):
            raise file_changes.NotEditable(PLACEHOLDER, "The file is in the cloud, not on this computer: keep it "
                                                        "on this device first.")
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
    new = file_changes.lines_of(text)
    common = file_changes._common_end(old) or "\n"
    out = [file_changes._bare(line) + common if file_changes._end(line) else line for line in new]
    if len({file_changes._end(line) for line in old} - {""}) <= 1:
        return "".join(out)
    ko, kn = [file_changes.key(x) for x in old], [file_changes.key(x) for x in new]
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
        return text.encode() if exact else mark + _with_ends(file_changes.lines_of(old), text).encode()
    except UnicodeEncodeError as e:
        raise file_changes.NotEditable(BINARY, "The text holds characters a file cannot keep.") from e


def _save_plan(ws: str, page_id: str, path: str, old: file_changes.Text, new: file_changes.Text,
               by: file_changes.Author | None, deciding: str = "") -> file_changes._JournalPlan:
    plan = file_changes._plan_file(ws, page_id, path, old, new, by, file_changes.TURN_MAX, deciding=deciding)
    if plan.why in (file_changes.TOO_MANY, file_changes.TOO_LARGE):
        raise file_changes.NotEditable(file_changes.UNTRACKABLE, "This change is too large to track as a "
                                                                 "suggestion; switch to Editing to save it.")
    return plan


def can_suggest(before: bytes, after: bytes) -> bool:
    """Preflight the second PUT before publishing the first one. A conflict
    never folds, so earlier open rows cannot change what has to fit."""
    old = file_changes.Text.of(editable(before)[0], content_digest(before))
    new = file_changes.lines_of(editable(after)[0])
    changes = file_changes.folded(old, new, [], by=file_changes.Author.external(conflict=True), path="",
                                  hash=content_digest(after))
    return 0 < len(changes.rows) <= file_changes.TURN_MAX and all(file_changes.fits(rec) for _, rec in changes.rows)


def write_text(ws: str, page_id: str, text: str | bytes, base: str, *, account: str, by: file_changes.Author,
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
        old, mark = editable(_stored_bytes(ws, source.doc))
        written = _candidate(old, mark, text, exact=disk)
        with page_lock:
            return _store_text(ws, page_id, source, file_changes.Text.of(old, base), written,
                               account=account, by=by, batch_id=batch_id)


def _store_text(ws: str, page_id: str, source: _Source, old: file_changes.Text, written: bytes, *, account: str,
                by: file_changes.Author | None = None, decision: _Decision | None = None, batch_id: str = "") -> dict:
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
    new = file_changes.Text.of(editable(written)[0], digest) if not noop else None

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
            except file_changes._Replan:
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


def _write_local(ws: str, page_id: str, text: str, base: str, account: str, by: file_changes.Author) -> dict | None:
    """Write the file in place.

    Under the vault's round lock (as ``folder_links.write_note``, waited
    for ``ROUND_WAIT_S``), then its review lock (``file_changes.lock``),
    then the decision lock, the vault checked again inside (``_vault``).
    Refused (409) while an agent works there, where Gamma writes none now
    (``_vault``), for a file that cannot be read, and where the disk holds
    other bytes than ``base`` (``file_changed`` with their digest; the
    page's round marked); PageReading (423) on a file ``account`` set to
    Reading. The new bytes keep the file's byte-order mark and line ends
    (``_with_ends``), and must be text the editor edits (``editable``:
    NotEditable otherwise), as must, in Reviewing, the suggestion they make
    (``_save_plan``: ``untrackable``), both checked before anything is
    written. An external save still to be reviewed is observed first
    (``external_edits``), so it keeps its own credit. The vault's history
    keeps the bytes replaced (always, unless they are what Gamma itself
    last wrote there: a burst of the editor's saves keeps its first); the
    write is the vault's atomic replace, a save met between the read and
    the rename written back and refused (``file_changed``), as a
    decision's. Then the change is journaled
    (``file_changes.journal_file``: in Reviewing the person's own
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
        with file_changes.lock(link_id), agent_changes.decision_lock(ws):
            link, rel = _vault(ws, page_id)
            if link["id"] != link_id:
                raise Refused(VAULT_REFUSED, "The file is kept by another synced folder now.")
            if runner.at_work([link_id]):
                raise Refused(AGENT_WORKING, "An agent is working in this synced folder now.")
            with connect_pages_db(ws) as conn:
                if page_reading.reading(conn, account, page_id, surface="file"):
                    raise page_reading.PageReading(page_id, surface="file")
            root = folder_links.dest_of(link)
            data = _read_to_write(root, rel, _bounded)
            if len(data) > file_changes.FILE_MAX:
                raise Refused(FILE_CHANGED, "The file changed since: it is larger than Gamma edits now.")
            digest = content_digest(data)
            if digest != base:
                folder_links.mark(ws, page_id, at_once=True)
                raise changed(digest)
            old_text, mark = editable(data)
            written = _candidate(old_text, mark, text, exact=False)
            if written == data:
                return {"hash": digest, "noop": True}
            try:
                check_writable(vault_disk.path(root, rel))
            except OSError as e:
                raise Refused(FILE_UNREADABLE, f"The file cannot be written now: {e}.") from e
            new_text, _ = editable(written)
            if external_edits.pending(link, page_id, data):
                external_edits.observe(link, page_id, rel, data, track=True)
            old, new = file_changes.Text.of(old_text, digest), file_changes.Text.of(new_text, content_digest(written))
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
            journaled = file_changes.journal_file(ws, page_id, rel, old, new, by, file_changes.TURN_MAX, plan=plan)
            if journaled.why and journaled.why != file_changes.NO_CHANGE:
                log.warning(f"[file-changes] {rel}: a save from the text editor is not journaled ({journaled.why})")
            external_edits.remember(link_id, page_id, rel, written)
            external_edits.wrote(link_id, rel, written)
    finally:
        folder_links._let_go(link_id, round_lock)
    folder_links.mark(ws, page_id, at_once=True)
    return {"hash": content_digest(written), "noop": False}
