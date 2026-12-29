"""Reject, Undo and Redo of a row of a page's text file (``revert``):
the decisions on the journal of gamma/file_changes.py, which
gamma/agent_changes.py ``undo`` and ``reopen`` hand a file's row. See
docs/dev/ai.md "Reviewing changes" and docs/dev/synced_folders.md.

Reject (of an open row) and Undo (of a kept one) put a hunk's ``before``
back in the file, Redo its ``after``, at the one place its lines stand
(``_splice``). A file read in place is written by the vault's atomic
replace under the journal's lock of the vault (which a turn's copy takes
too, so no decision writes while an agent works), the bytes it replaced
kept in the vault's history (``_revert_local``). For a file stored on
this server, the new version and the decision commit in one transaction,
through the editor's save (``text_editor.store_text``). A work folder's
stored file still needs a keeper, and with online editing off only a
disk or conflict change can be redone; a stored document outside every
work folder has no keeper, and a clone keeps it read-only. Reopening an
Accept checks the hunk against the file and its other open rows
(``_accepted``). Reopening a Reject reverses the exact splice it wrote
while those bytes still stand, else goes by Redo. Both leave the
suggestion open.

A decision's record and its journal entry (``file_changes.Decision``) are
the journal's, since the editor's stored save writes them in its
transaction.
"""
import json
from contextlib import nullcontext

from . import agent_changes, external_edits, file_changes, file_hunks, folder_links, page_reading, text_editor
from .agent_changes import KEPT, OPEN, UNDONE
from .ai_revert import RevertError
from .blocks_store import write_lock
from .db import connect_pages_db, page_now
from .file_changes import AGENT_WORKING, FILE_CHANGED, FILE_MAX, FILE_UNREADABLE, VAULT_REFUSED, Decision, Refused
from .local_agents import runner
from .storage import content_digest
from .vault import disk as vault_disk, store as vault_store


def _check_insertion(text: file_hunks.Text, rec: dict, i: int, put: list[str]) -> None:
    """An empty side can still match one neighbour after someone restored
    the missing lines. Don't insert them twice. A repeated line that was
    already part of the recorded context is still a valid neighbour."""
    def present(at: int) -> bool:
        # Restoring the last line before more text adds a newline.
        found = text.keys[at:at + len(put)]
        return (len(found) == len(put) and found[:-1] == put[:-1]
                and found[-1].removesuffix("\n") == put[-1].removesuffix("\n"))

    above, below = file_hunks.keys(rec["above"]), file_hunks.keys(rec["below"])
    left = above and i >= len(above) and text.keys[i - len(above):i] == above
    right = below and text.keys[i:i + len(below)] == below
    if put and ((not left and i >= len(put) and present(i - len(put))) or (not right and present(i))):
        raise Refused(FILE_CHANGED, "Those lines were put back since.")


def _accepted(text: file_hunks.Text, rec: dict, rows: list[dict]) -> dict:
    """A kept hunk measured on the file as it stands now. Its lines and
    all their context must still stand together, at just one place. Check
    what a Reject there would take, including another deletion's seam."""
    i = file_hunks.place(text, rec, whole_context=True)
    if i is None:
        raise Refused(FILE_CHANGED, "The file changed there since.")
    j = i + len(file_hunks.lines_of(rec["after"]))
    before = file_hunks.keys(rec["before"])
    if i == j:
        _check_insertion(text, rec, i, before)
    elif before and text.keys[i:i + len(before)] == before:
        raise Refused(FILE_CHANGED, "Those lines were put back since.")
    return file_changes.among(text, rec, rows, i, j, reject=file_hunks.Hunk(i, j, i, i + len(before)))


def _splice(data: bytes, rec: dict, *, redo: bool, reopen: bool, rows: list[dict]) -> tuple[int, int, str, str] | None:
    """The line index, byte offset, text to take and text to put there.
    Keep the offset too: removing lines can bring a CR and LF together
    into one line end, so the seam no longer falls between lines."""
    decoded = file_changes.strict(data)
    if decoded is None:
        raise Refused(FILE_UNREADABLE, "The file is no UTF-8 text now.")
    value, mark = decoded
    text = file_hunks.Text.of(value, content_digest(data))
    rejected = rec.get("rejected") if reopen else None
    if rejected and rejected["hash"] == text.hash:
        i, offset, taken, put = rejected["index"], rejected["offset"], rejected["written"], rejected["taken"]
        if not 0 <= offset <= len(data) or not data.startswith(taken.encode("utf-8"), offset):
            return None
    else:
        side, other = ("before", "after") if redo else ("after", "before")
        span = file_hunks.span(text, rec, side)
        if span is None:
            return None
        i, j = span
        offset = len(mark) + len("".join(text.lines[:i]).encode("utf-8"))
        taken = "".join(text.lines[i:j])
        put = file_hunks.restored(text.lines, i, j, rec[side], rec[other])
        if i == j and (redo or text.hash != rec.get("hash")):
            _check_insertion(text, rec, i, file_hunks.keys(put))
    # The bytes can match an old decision exactly while a newer suggestion
    # owns these lines. Undoing the former must never decide the latter.
    if rows:
        edit = file_hunks.Hunk(i, i + len(file_hunks.lines_of(taken)), i, i + len(file_hunks.lines_of(put)))
        for row in rows:
            where = file_hunks.span(text, row["revert"])
            if where and file_hunks.takes(edit, *where):
                raise Refused(FILE_CHANGED, "Another suggestion touches these lines.")
    return i, offset, taken, put


def _over(ws: str, decision: Decision, data: bytes) -> Decision:
    """``decision`` written over ``data``, the file as read: its ``splice``
    and the bytes it leaves (``written``). Refused where its lines no
    longer stand, the page's rows settled first."""
    rows = []
    if decision.row[1] or decision.row[2]:  # Undo, Redo or reopen a Reject
        with connect_pages_db(ws) as conn:
            rows = file_changes.open_rows(conn, decision.page_id)
    splice = _splice(data, json.loads(decision.row[0]), redo=decision.redo,
                     reopen=decision.reopen is not None, rows=rows)
    if splice is None:
        file_changes.settle(ws, decision.page_id)
        raise Refused(FILE_CHANGED, "The file changed there since; nothing was put back.")
    _, offset, taken, put = splice
    written = data[:offset] + put.encode("utf-8") + data[offset + len(taken.encode("utf-8")):]
    return decision._replace(splice=splice, written=written)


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
    page_id = change["page_id"]
    with text_editor.saving_text(ws, page_id) as page_lock, page_lock:
        with connect_pages_db(ws) as conn:
            source = text_editor.Source.read(conn, page_id)
        if source is None:
            raise Refused(VAULT_REFUSED, "This page no longer holds a text file Gamma edits.")
        local = file_changes.vault(ws, page_id) if source.doc["at"] == "path" else None
        with (file_changes.lock(local[0]["id"]) if local else nullcontext()), agent_changes.decision_lock(ws):
            with connect_pages_db(ws) as conn:
                row = file_changes.decision_row(conn, change["id"])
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
            decision = Decision(change["id"], page_id, row, redo or reopen is not None, change["source"],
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


def _unaccept(ws: str, decision: Decision, data: bytes | None) -> None:
    """Reopen an Accept, writing no bytes, once the hunk still stands
    where a Reject would take it. A file too large to read is not checked."""
    rec = json.loads(decision.row[0])
    decoded = file_changes.strict(data) if data is not None and len(data) <= FILE_MAX else None
    with connect_pages_db(ws) as conn:
        write_lock(conn)
        if decoded is not None:
            rec = _accepted(file_hunks.Text.of(decoded[0], content_digest(data)), rec,
                            file_changes.open_rows(conn, decision.page_id))
        updated = conn.execute("UPDATE agent_changes SET kept_at = '', revert = ? "
                               "WHERE id = ? AND kept_at = ? AND undone_at = ''",
                               (json.dumps(rec), decision.id, decision.reopen))
        if not updated.rowcount:
            raise RevertError(404, agent_changes.GONE)
        conn.commit()


def _revert_stored(ws: str, decision: Decision, source: text_editor.Source, reader: str) -> None:
    """The file stored on this server (``source``), its new version
    published by the editor's save with the decision in its transaction
    (``text_editor.store_text``)."""
    reason = source.readonly(ws, False, decision=decision)
    if reason:
        raise Refused("", reason, 403)
    try:
        data = text_editor.stored_bytes(ws, source.doc)
    except text_editor.NotEditable as e:
        if not decision.unaccept:
            raise Refused(FILE_UNREADABLE, e.detail) from e
        data = None
    if decision.unaccept:
        return _unaccept(ws, decision, data)
    decoded = file_changes.strict(data)
    if decoded is None:
        raise Refused(FILE_UNREADABLE, "The file is no UTF-8 text now.")
    decision = _over(ws, decision, data)
    try:
        text_editor.store_text(ws, decision.page_id, source, file_hunks.Text.of(decoded[0], content_digest(data)),
                               decision.written, account=reader, decision=decision)
    except text_editor.NotEditable as e:
        raise Refused(FILE_UNREADABLE, e.detail) from e


def _revert_local(ws: str, decision: Decision, link: dict, rel: str) -> None:
    """The file read in place, written by the vault's atomic replace with
    the bytes it replaced kept in the vault's history."""
    page_id = decision.page_id
    root = folder_links.dest_of(link)
    data = file_changes.read_to_write(root, rel, file_changes.bounded if decision.unaccept else vault_disk.read)
    if decision.unaccept:
        return _unaccept(ws, decision, data)
    if external_edits.pending(link, page_id, data):
        folder_links.mark(ws, page_id, at_once=True)
        raise Refused(FILE_CHANGED, "The file has new changes. Review them after sync.")
    decision = _over(ws, decision, data)
    # Each external save can be a new version even within the vault's
    # normal history window. Preserve it before a destructive write.
    external = decision.source == agent_changes.EXTERNAL
    if external:
        vault_store.keep(link["id"], rel, data, always=True)
    try:
        file_changes.replace_checked(ws, page_id, link, rel, data, decision.written)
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
