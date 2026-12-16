"""Gamma's text editor reads a work folder's text file (``read_text``) and
writes it whole (``write_text``) for gamma/routers/folder_links.py. A save
keeps the file's byte-order mark and line ends. In Reviewing the editor
checks that its hunks fit (gamma/file_hunks.py) before writing.

The editor writes under the same locks as a decision on the file.
The journal (gamma/file_changes.py) records the save as the person's
own suggestions in Reviewing and makes no rows in Editing. Either way
it closes the rows the save changed.
"""

from difflib import SequenceMatcher

from . import agent_changes, file_changes, file_hunks
from .db import connect_pages_db
from .documents import text as doctext
from .file_changes import Refused
from .file_hunks import Author, Text, _bare, _common_end, _end, _long, fits, folded, key, lines_of
from .logbuf import log
from .storage import content_digest

# Why a work folder's text file is not edited in Gamma (400 ``reason``),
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


def _editable(data: bytes) -> tuple[str, bytes]:
    """``(text, mark)`` of bytes the editor edits (``file_changes.strict``),
    at most ``file_changes.FILE_MAX``, no NUL, no line past
    ``file_hunks.LINE_MAX`` code points. Raise NotEditable otherwise."""
    if len(data) > file_changes.FILE_MAX:
        raise NotEditable(file_changes.TOO_LARGE, "The file is larger than Gamma edits (1 MiB).")
    if doctext.decode(data).binary:
        raise NotEditable(BINARY, "The file holds bytes that are not text.")
    found = file_changes.strict(data)
    if found is None:
        raise NotEditable(NOT_UTF8, "The file is not UTF-8 text, so it is not edited here.")
    if any(_long(line) for line in lines_of(found[0])):
        raise NotEditable(LONG_LINE,
                          f"A line of the file is longer than Gamma edits ({file_hunks.LINE_MAX:,} characters).")
    return found


def _text_file(ws: str, page_id: str) -> tuple[dict, str] | None:
    """The local work folder and path of the page's text file
    (``folder_links.page_file``), None for a page with none here: no text
    page, not a work folder's file, another computer's. LinkError where the
    vault's directory cannot be used now."""
    from . import folder_links

    if page_id not in file_changes.text_pages(ws, [page_id]):
        return None
    found = folder_links.page_file(ws, page_id, "file")
    return found if found is not None and folder_links.work_folder_link(found[0]) else None


def read_text(ws: str, page_id: str) -> dict | None:
    """The page's text file as it is on disk, for Gamma's text editor: ``{text,
    hash, path}``, ``hash`` the digest of the bytes of one bounded read
    (``content_digest``), the base a save names (``write_text``), ``text``
    without the byte-order mark. None for a page with no text file of a
    local work folder; NotEditable for one the editor does not edit (a
    cloud placeholder, ``_editable``); LinkError where the vault's
    directory cannot be used now."""
    from . import folder_links
    from .vault import disk as vault_disk

    found = _text_file(ws, page_id)
    if found is None:
        return None
    link, rel = found
    root = folder_links.dest_of(link)
    try:
        st = vault_disk.lstat(root, rel)
        if st is not None and vault_disk._placeholder(st):
            raise NotEditable(PLACEHOLDER, "The file is in the cloud, not on this computer: keep it on this "
                                           "device first.")
        data = None if st is None else file_changes._bounded(root, rel)
    except OSError as e:  # vault_disk.Outside among them
        raise folder_links.LinkError(f"The file cannot be read now: {e}.") from e
    if data is None:
        return None
    text, _ = _editable(data)
    return {"text": text, "hash": content_digest(data), "path": str(root / rel)}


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


def _trackable(ws: str, page_id: str, path: str, old: Text, new: Text, by: Author) -> bool:
    """Whether ``by``'s change from ``old`` to ``new`` can be journaled as it
    stands (``file_changes.journal_file``'s checks, nothing written). A
    Reviewing save checks this before writing, so a save whose suggestion
    would not fit is refused and the disk keeps its bytes."""
    with connect_pages_db(ws) as conn:
        rows = file_changes._open_rows(conn, page_id)
    fold = folded(old, new.lines, rows, by=by, path=path, hash=new.hash)
    return len(fold.rows) <= file_changes.TURN_MAX and all(fits(rec) for _, rec in fold.rows)


def write_text(ws: str, page_id: str, text: str, base: str, *, account: str, reviewing: bool) -> dict | None:
    """The page's text file written whole with ``text`` from Gamma's text
    editor, a save of ``account``'s (a person's, ``Author.person``), the
    file still the bytes ``base`` names: → ``{hash, noop}``, the digest of
    what the file holds now, ``noop`` where those were its bytes already.
    None for a page with no text file of a local work folder.

    Under the vault's round lock (as ``folder_links.write_note``, waited
    for ``ROUND_WAIT_S``), then its review lock (``file_changes.lock``), then
    the decision lock, the vault checked again inside (``file_changes._vault``).
    Refused (409) while an agent works there, where Gamma writes none now, for a
    file that cannot be read, and where the disk holds other bytes than
    ``base`` (``file_changed`` with their digest; the page's round marked);
    PageReading (423) on a page ``account`` set to Reading. The new bytes
    keep the file's byte-order mark and line ends (``_with_ends``), and
    must be text the editor edits (``_editable``: NotEditable otherwise),
    as must, in Reviewing, the suggestion they make (``_trackable``:
    ``untrackable``), both checked before anything is written. An external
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
    from . import external_edits, folder_links, page_reading
    from .local_agents import runner
    from .vault import disk as vault_disk, store as vault_store

    try:
        if _text_file(ws, page_id) is None:   # as read_text: no text file of a local work folder
            return None
    except folder_links.LinkError as e:
        raise Refused(file_changes.VAULT_OFFLINE, str(e)) from e
    link_id = file_changes._vault(ws, page_id)[0]["id"]
    round_lock = folder_links._lock(link_id)
    if not round_lock.acquire(timeout=folder_links.ROUND_WAIT_S):
        raise Refused(file_changes.VAULT_OFFLINE, "The synced folder is syncing: try again in a moment.")
    try:
        with file_changes.lock(link_id), agent_changes.decision_lock(ws):
            link, rel = file_changes._vault(ws, page_id)
            if link["id"] != link_id:
                raise Refused(file_changes.VAULT_REFUSED, "The file is kept by another synced folder now.")
            if runner.at_work([link_id]):
                raise Refused(file_changes.AGENT_WORKING, "An agent is working in this synced folder now.")
            with connect_pages_db(ws) as conn:
                if page_reading.reading(conn, account, page_id):
                    raise page_reading.PageReading(page_id)
            root = folder_links.dest_of(link)
            try:
                folder_links.not_in_the_cloud(root, rel)
                data = file_changes._bounded(root, rel)
            except folder_links.LinkError as e:
                raise Refused(file_changes.FILE_UNREADABLE, str(e)) from e
            except OSError as e:  # vault_disk.Outside among them
                raise Refused(file_changes.FILE_UNREADABLE, f"The file cannot be read now: {e}.") from e
            if data is None:
                raise Refused(file_changes.FILE_UNREADABLE, "The file is not there now.")
            if len(data) > file_changes.FILE_MAX:
                raise Refused(file_changes.FILE_CHANGED, "The file changed since: it is larger than Gamma edits now.")
            digest = content_digest(data)
            if digest != base:
                folder_links.mark(ws, page_id, at_once=True)
                raise Refused(file_changes.FILE_CHANGED, "The file changed since it was read.", hash=digest)
            old_text, mark = _editable(data)
            new_text = _with_ends(lines_of(old_text), text)
            try:
                written = mark + new_text.encode("utf-8")
            except UnicodeEncodeError as e:
                raise NotEditable(BINARY, "The text holds characters a file cannot keep.") from e
            if written == data:
                return {"hash": digest, "noop": True}
            try:
                file_changes._check_writable(vault_disk.path(root, rel))
            except OSError as e:
                raise Refused(file_changes.FILE_UNREADABLE, f"The file cannot be written now: {e}.") from e
            _editable(written)
            if external_edits.pending(link, page_id, data):
                external_edits.observe(link, page_id, rel, data, track=True)
            by = Author.person(account, reviewing)
            old, new = Text.of(old_text, digest), Text.of(new_text, content_digest(written))
            if reviewing and not _trackable(ws, page_id, rel, old, new, by):
                raise NotEditable(UNTRACKABLE, "This change is too large to track as a suggestion; switch to "
                                               "Editing to save it.")
            vault_store.keep(link_id, rel, data, always=external_edits.last_written(link_id, rel) != digest)
            try:
                file_changes._replace_checked(ws, page_id, link, rel, data, written)
            except FileNotFoundError as e:
                raise Refused(file_changes.FILE_UNREADABLE, "The file is not there now.") from e
            except PermissionError as e:
                raise Refused(file_changes.FILE_UNREADABLE,
                              "Another program holds the file: try again in a moment.") from e
            except OSError as e:
                raise Refused(file_changes.FILE_UNREADABLE, f"The file cannot be written now: {e}.") from e
            journaled = file_changes.journal_file(ws, page_id, rel, old, new, by, file_changes.TURN_MAX)
            if journaled.why and journaled.why != file_changes.NO_CHANGE:
                log.warning(f"[file-changes] {rel}: a save from the text editor is not journaled ({journaled.why})")
            external_edits.remember(link_id, page_id, rel, written)
            external_edits.wrote(link_id, rel, written)
    finally:
        folder_links._let_go(link_id, round_lock)
    folder_links.mark(ws, page_id, at_once=True)
    return {"hash": content_digest(written), "noop": False}
