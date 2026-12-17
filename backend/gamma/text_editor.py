"""Gamma's text editor: a page's text file read (``read_text``) and
saved whole against the version it read (``write_text``), for
gamma/routers/page_text.py (``GET``/``PUT /api/pages/{id}/text``). The
file is one of three kinds (``Source.read``), behind one API: a work
folder's file read in place in a work folder of this server, a work
folder's file stored on this server for a folder another computer keeps,
or a text document stored in the workspace's uploads outside every work
folder (an upload, a detached folder's file, a duplicated page's). The
server decides whether a file is editable and says why not: for a work
folder's file the keeper, online editing or a workspace a clone or a
Zotero link keeps in step, for a stored document a clone or a share
host's workspace a publication writes into (``Source.readonly``); the
account's Reading of the file (gamma/page_reading.py, surface ``file``);
a file or a text the editor does not edit (NotEditable).

A person's save keeps the file's byte-order mark and line ends
(``file_hunks.with_ends``). The keeper's save sends exact bytes, a disk
edit or a conflict (``file_hunks.Author.external``); ``can_suggest``
checks a conflict's suggestions fit before the keeper sends the first of
its two saves. In Reviewing files the editor plans a save's suggestions
(``_save_plan``, the journal's plan) and refuses one that does not fit
before anything is written.

A save in place is the vault's atomic replace, under the same locks as a
decision on the file (``_write_local``). A stored save publishes the new
version and its journal rows in one transaction (``store_text``), which
a decision on a stored file uses too. The journal records a person's
save as their own suggestions in Reviewing and makes no rows in Editing;
either way it closes the rows the save changed. Saves and decisions on
one page wait for each other (``saving_text``), and a read waits for
the saves still running.

The editor builds on gamma/file_changes.py (its locks, bounded reads,
``Refused``, ``vault``, the journal's plan, a decision's record) and
gamma/file_hunks.py. The decisions on a row (gamma/file_decisions.py)
build on the editor: a decision on a stored file is published by
``store_text``, under the page's ``saving_text``.
"""

import threading
from contextlib import contextmanager, nullcontext
from pathlib import Path
from typing import NamedTuple

from . import agent_changes, config, file_changes, file_hunks, page_reading, storage
from .blocks_store import load_props
from .db import connect_pages_db
from .documents import text as doctext
from .documents.model import page_document
from .file_changes import Refused
from .file_hunks import Author, Text, fits, folded, lines_of, long, with_ends
from .logbuf import log
from .storage import content_digest
from .work_folders import elsewhere, marks, paths
from .work_folders.library import work_folder_of

# Why a text file is not edited in Gamma (400 ``reason``),
# beside ``file_changes.TOO_LARGE`` (past ``file_changes.FILE_MAX``). The file
# is not UTF-8 text, has a line past ``file_hunks.LINE_MAX`` code points or
# a NUL, is a cloud placeholder, or the suggestion a Reviewing save would
# make cannot be journaled.
NOT_UTF8, LONG_LINE, PLACEHOLDER, BINARY, UNTRACKABLE = ("not_utf8", "long_line", "placeholder", "binary",
                                                         "untrackable")


class NotEditable(Exception):
    """A text file, or a text, Gamma's editor does not read or write: the
    ``reason`` its 400 answer carries, ``detail`` in English."""

    def __init__(self, reason: str, detail: str):
        super().__init__(detail)
        self.reason, self.detail = reason, detail


def _too_large() -> NotEditable:
    return NotEditable(file_changes.TOO_LARGE, "The file is larger than Gamma edits (1 MiB).")


def editable(data: bytes) -> tuple[str, bytes]:
    """``(text, mark)`` of bytes the editor edits (``file_changes.strict``),
    at most ``file_changes.FILE_MAX``, no NUL, no line past
    ``file_hunks.LINE_MAX`` code points. Raise NotEditable otherwise."""
    if len(data) > file_changes.FILE_MAX:
        raise _too_large()
    if doctext.decode(data).binary:
        raise NotEditable(BINARY, "The file holds bytes that are not text.")
    found = file_changes.strict(data)
    if found is None:
        raise NotEditable(NOT_UTF8, "The file is not UTF-8 text, so it is not edited here.")
    if any(long(line) for line in lines_of(found[0])):
        raise NotEditable(LONG_LINE,
                          f"A line of the file is longer than Gamma edits ({file_hunks.LINE_MAX:,} characters).")
    return found


def can_suggest(before: bytes, after: bytes) -> bool:
    """Preflight the second PUT before publishing the first one. A conflict
    never folds, so earlier open rows cannot change what has to fit. False
    for one with too many hunks to keep apart (``file_hunks.Inseparable``)."""
    old = Text.of(editable(before)[0], content_digest(before))
    new = lines_of(editable(after)[0])
    try:
        changes = folded(old, new, [], by=Author.external(conflict=True), path="", hash=content_digest(after))
    except file_hunks.Inseparable:
        return False
    return 0 < len(changes.rows) <= file_changes.TURN_MAX and all(fits(rec) for _, rec in changes.rows)


# A disconnected PUT keeps running in its worker. Recovery must see the
# result of every outstanding save, including one still preparing its bytes.
_text_idle = threading.Condition()
_text_writers: dict[tuple[str, str], tuple[int, threading.Lock]] = {}


@contextmanager
def saving_text(ws: str, page_id: str):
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
# Why a stored text document outside every work folder is read-only here:
# a clone takes every version from the workspace it copies, and a share
# host's workspace a publication writes into holds copies of the publishing
# server's pages. A mirror carries ``doc`` as one value, so an edit on each
# side would meet as last writer wins.
CLONED = "This workspace is a copy of another server's: edit this file there."
PUBLISHED = "This workspace holds pages published from another server: edit their text files there."


class Source(NamedTuple):
    folder: str
    doc: dict
    mark: dict | None
    path: str

    def readonly(self, ws: str, disk: bool, *, decision: file_changes.Decision | None = None) -> str:
        if not self.folder:  # a stored document: no computer keeps it, so no mark rule applies
            return CLONED if elsewhere.cloned(ws) else PUBLISHED if elsewhere.published_into(ws) else ""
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

    @classmethod
    def read(cls, conn, page_id: str) -> "Source | None":
        """A live page whose document is text: a work folder's file, or a
        document stored in the workspace's uploads outside every work
        folder (``folder`` "", ``path`` the document's name, which only the
        journal's rows show). None for any other page, an Opened file and
        a document at an address among them. Use the document's recorded
        format even for a name with no extension."""
        row = conn.execute("SELECT properties FROM unified_blocks WHERE id = ? AND parent_id = 'root'",
                           (page_id,)).fetchone()
        props = load_props(row[0]) if row else {}
        folder, doc = work_folder_of(props), page_document(props)
        if not doc or doc["format"] != "text":
            return None
        if not folder:
            return cls("", doc, None, doc["name"] or f"file{doc['ext']}") if doc["at"] == "store" else None
        if doc["at"] == "path" and config.folder_links_enabled():
            return cls(folder, doc, None, "")
        if doc["at"] not in ("store", "listed"):
            return None
        tree = marks.Tree.read(conn)
        return cls(folder, doc, tree.mark(folder), paths.page_path(tree, props) or doc["name"])


def stored_bytes(ws: str, doc: dict) -> bytes:
    from .documents.text_anchors import version_bytes

    if doc["at"] == "listed" or (doc["size"] or 0) > file_changes.FILE_MAX:
        raise _too_large()
    try:
        return version_bytes(ws, doc, doc["hash"], file_changes.FILE_MAX)
    except (ValueError, OSError) as e:
        if (storage.size(ws, doc["file"]) or 0) > file_changes.FILE_MAX:
            raise _too_large() from e
        raise Refused(file_changes.FILE_UNREADABLE, "The stored file cannot be read now.") from e


def read_text(ws: str, page_id: str, *, disk: bool = False) -> dict | None:
    """One complete, bounded read after pending saves. The hash includes
    the byte-order mark and exact line ends, the text omits the mark.
    A paused or choosing vault still serves its files read-only."""
    from . import folder_links

    with _text_idle:
        if not _text_idle.wait_for(lambda: (ws, page_id) not in _text_writers, timeout=folder_links.ROUND_WAIT_S):
            raise Refused("", "A save is still in progress. Try again in a moment.", 503)
    with connect_pages_db(ws) as conn:
        source = Source.read(conn, page_id)
    if source is None or (disk and not source.folder):  # a vault's 404 on a stored document, as write_text's
        return None
    reason = source.readonly(ws, disk)
    if source.doc["at"] == "path":
        found = folder_links.page_file(ws, page_id, "file")
        if found is None or not folder_links.work_folder_link(found[0]):
            return None
        link, rel = found
        if file_changes.paused(link):
            reason = file_changes.PAUSED + " Resume it to edit the file here."
        data = _read_local(folder_links.dest_of(link), rel)
        if data is None:
            return None
    else:
        data = stored_bytes(ws, source.doc)
    text, _ = editable(data)
    return {"text": text, "hash": content_digest(data), "editable": not reason,
            **({"reason": reason} if reason else {})}


def _read_local(root: Path, rel: str) -> bytes | None:
    from . import folder_links
    from .vault import disk as vault_disk

    try:
        st = vault_disk.lstat(root, rel)
        if st is not None and vault_disk._placeholder(st):
            raise NotEditable(PLACEHOLDER, "The file is in the cloud, not on this computer: keep it on this "
                                           "device first.")
        data = None if st is None else file_changes.bounded(root, rel)
    except OSError as e:  # vault_disk.Outside among them
        raise folder_links.LinkError(f"The file cannot be read now: {e}.") from e
    return data


def _candidate(old: str, mark: bytes, text: str | bytes, *, exact: bool) -> bytes:
    """The keeper sends the bytes it will compare next round. A person's
    text carries neither a reliable line ending nor a byte-order mark."""
    if isinstance(text, bytes):
        return text
    try:
        return text.encode() if exact else mark + with_ends(lines_of(old), text).encode()
    except UnicodeEncodeError as e:
        raise NotEditable(BINARY, "The text holds characters a file cannot keep.") from e


def _save_plan(ws: str, page_id: str, path: str, old: Text, new: Text, by: Author | None,
               deciding: str = "") -> file_changes.JournalPlan:
    """The journal's plan of a save (``file_changes.plan_file``), made
    before anything is written. NotEditable (``untrackable``) for a save
    whose suggestions would not fit, or a conflict too large to keep
    apart (``file_hunks.Inseparable``)."""
    try:
        plan = file_changes.plan_file(ws, page_id, path, old, new, by, file_changes.TURN_MAX, deciding=deciding)
    except file_hunks.Inseparable as e:
        raise NotEditable(UNTRACKABLE, str(e)) from e
    if plan.why in (file_changes.TOO_MANY, file_changes.TOO_LARGE):
        raise NotEditable(UNTRACKABLE, "This change is too large to track as a suggestion; switch to "
                                       "Editing to save it.")
    return plan


def write_text(ws: str, page_id: str, text: str | bytes, base: str, *, account: str, by: Author,
               batch_id: str = "") -> dict | None:
    """Save a page's text file against one exact version. Prepare the
    stored bytes before taking either the page or the decision lock. A
    vault's save of a stored document is None, as for a page with no text
    file: a released vault reads that answer as one file's problem."""
    disk = by.source != agent_changes.PERSON
    with saving_text(ws, page_id) as page_lock:
        with connect_pages_db(ws) as conn:
            source = Source.read(conn, page_id)
            if source is None or (disk and not source.folder):
                return None
            reason = source.readonly(ws, disk)
            if reason:
                raise Refused("", reason, 403)
            if (not disk and source.doc["at"] == "store"
                    and page_reading.reading(conn, account, page_id, surface="file")):
                raise page_reading.PageReading(page_id, surface="file")
        if source.doc["at"] == "path":
            return _write_local(ws, page_id, text, base, account, by)
        if source.doc["at"] != "listed" and base != source.doc["hash"]:
            raise file_changes.changed(source.doc["hash"])
        old, mark = editable(stored_bytes(ws, source.doc))
        written = _candidate(old, mark, text, exact=disk)
        with page_lock:
            return store_text(ws, page_id, source, Text.of(old, base), written,
                              account=account, by=by, batch_id=batch_id)


def store_text(ws: str, page_id: str, source: Source, old: Text, written: bytes, *, account: str,
               by: Author | None = None, decision: file_changes.Decision | None = None, batch_id: str = "") -> dict:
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
    new = Text.of(editable(written)[0], digest) if not noop else None

    def check(conn):
        live = Source.read(conn, page_id)
        if not live or live.folder != source.folder:
            raise Refused(file_changes.VAULT_REFUSED, "This file is no longer in the synced folder." if source.folder
                          else "This file is in a synced folder now." if live
                          else "This page no longer holds a text file Gamma edits.")
        reason = live.readonly(ws, disk, decision=decision)
        if reason or not folder_links.may_edit(ws, account):
            raise Refused("", reason or "You can no longer edit this workspace.", 403)
        if live.doc != source.doc:
            raise file_changes.changed(live.doc["hash"])
        if not disk and page_reading.reading(conn, account, page_id, surface="file"):
            raise page_reading.PageReading(page_id, status=403 if decision else 423, surface="file")
        if decision and file_changes.decision_row(conn, decision.id) != decision.row:
            raise Refused(file_changes.FILE_CHANGED, "The suggestion changed since it was read.")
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
                        raise Refused(file_changes.FILE_UNREADABLE, "The file cannot be stored now.") from e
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
            except file_changes.Replan:
                continue
        else:
            raise Refused(file_changes.FILE_CHANGED, "The file's suggestions kept changing. Try again.", hash=old.hash)
    except OpError as e:
        raise Refused(e.conflict, e.detail, e.status) from e
    finally:
        if staged:  # a lost comparison must not leave a month's worth of failed autosaves
            try:
                upload_gc.retain(ws, staged, keep_s=upload_gc.SHORT_S)
            except Exception as e:
                log.warning(f"[uploads] {page_id}: could not shorten the life of {staged}: {e}")
    if not noop and by is not None:
        agent_changes.nudge(by.account, ws, page_id)
    if not disk and digest != old.hash and source.folder:
        registry.files_changed(ws, source.folder)
    return {"hash": digest, "noop": noop}


def _write_local(ws: str, page_id: str, text: str, base: str, account: str, by: Author) -> dict | None:
    """Write the file in place.

    Under the vault's round lock (as ``folder_links.write_note``, waited
    for ``ROUND_WAIT_S``), then its review lock (``file_changes.lock``), then
    the decision lock, the vault checked again inside (``file_changes.vault``).
    Refused (409) while an agent works there, where Gamma writes none now, for a
    file that cannot be read, and where the disk holds other bytes than
    ``base`` (``file_changed`` with their digest; the page's round marked);
    PageReading (423) on a file ``account`` set to Reading. The new bytes
    keep the file's byte-order mark and line ends
    (``file_hunks.with_ends``), and must be text the editor edits
    (``editable``: NotEditable otherwise), as must, in Reviewing, the
    suggestion they make (``_save_plan``: ``untrackable``), both checked
    before anything is written. An external
    save still to be reviewed is observed first (``external_edits``), so it
    keeps its own credit. The vault's history keeps the bytes replaced
    (always, unless they are what Gamma itself last wrote there: a burst
    of the editor's saves keeps its first); the write is the vault's
    atomic replace, a save met between the read and the rename written
    back and refused (``file_changed``), as a decision's. Then the change
    is journaled (``file_changes.journal_file``: in Reviewing the person's own
    suggestions, in Editing none, the rows it changed closed either way),
    the bytes accounted for (``external_edits.remember``), the round's
    shortcut set (``external_edits.wrote``) and the page's round marked at
    once."""
    from . import external_edits, folder_links
    from .local_agents import runner
    from .vault import disk as vault_disk, store as vault_store

    found = file_changes.vault(ws, page_id, missing_ok=True)
    if found is None:
        return None
    link_id = found[0]["id"]
    round_lock = folder_links._lock(link_id)
    if not round_lock.acquire(timeout=folder_links.ROUND_WAIT_S):
        raise Refused(file_changes.VAULT_OFFLINE, "The synced folder is syncing: try again in a moment.")
    try:
        with file_changes.lock(link_id), agent_changes.decision_lock(ws):
            link, rel = file_changes.vault(ws, page_id)
            if link["id"] != link_id:
                raise Refused(file_changes.VAULT_REFUSED, "The file is kept by another synced folder now.")
            if runner.at_work([link_id]):
                raise Refused(file_changes.AGENT_WORKING, "An agent is working in this synced folder now.")
            with connect_pages_db(ws) as conn:
                if page_reading.reading(conn, account, page_id, surface="file"):
                    raise page_reading.PageReading(page_id, surface="file")
            root = folder_links.dest_of(link)
            data = file_changes.read_to_write(root, rel, file_changes.bounded)
            if len(data) > file_changes.FILE_MAX:
                raise Refused(file_changes.FILE_CHANGED, "The file changed since: it is larger than Gamma edits now.")
            digest = content_digest(data)
            if digest != base:
                folder_links.mark(ws, page_id, at_once=True)
                raise file_changes.changed(digest)
            old_text, mark = editable(data)
            written = _candidate(old_text, mark, text, exact=False)
            if written == data:
                return {"hash": digest, "noop": True}
            try:
                file_changes.check_writable(vault_disk.path(root, rel))
            except OSError as e:
                raise Refused(file_changes.FILE_UNREADABLE, f"The file cannot be written now: {e}.") from e
            new_text, _ = editable(written)
            if external_edits.pending(link, page_id, data):
                external_edits.observe(link, page_id, rel, data, track=True)
            old, new = Text.of(old_text, digest), Text.of(new_text, content_digest(written))
            plan = _save_plan(ws, page_id, rel, old, new, by)
            vault_store.keep(link_id, rel, data, always=external_edits.last_written(link_id, rel) != digest)
            try:
                file_changes.replace_checked(ws, page_id, link, rel, data, written)
            except FileNotFoundError as e:
                raise Refused(file_changes.FILE_UNREADABLE, "The file is not there now.") from e
            except PermissionError as e:
                raise Refused(file_changes.FILE_UNREADABLE,
                              "Another program holds the file: try again in a moment.") from e
            except OSError as e:
                raise Refused(file_changes.FILE_UNREADABLE, f"The file cannot be written now: {e}.") from e
            journaled = file_changes.journal_file(ws, page_id, rel, old, new, by, file_changes.TURN_MAX,
                                                  plan=plan)
            if journaled.why and journaled.why != file_changes.NO_CHANGE:
                log.warning(f"[file-changes] {rel}: a save from the text editor is not journaled ({journaled.why})")
            external_edits.remember(link_id, page_id, rel, written)
            external_edits.wrote(link_id, rel, written)
    finally:
        folder_links._let_go(link_id, round_lock)
    folder_links.mark(ws, page_id, at_once=True)
    return {"hash": content_digest(written), "noop": False}
