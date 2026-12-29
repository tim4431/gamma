"""A keeper's stored documents. Push reconciles the scan with the listing.
Pull also looks at unchanged rows, checking the actual file before writing.

Journal each text PUT with the disk edits it delivers. After the first
save of a conflict, only the independent edits are in the base. After
the final save, the disk bytes are the base even if installation fails.
The next round can then pull a later edit or Reject.
"""

from contextlib import contextmanager

from .. import external_edits, file_changes, folder_links, server_options, text_editor
from ..documents import formats
from ..documents.model import stored_name
from ..ops import OpError
from ..storage import content_digest, display_filename
from . import disk, kinds, store
from .remote import Info, Waiting, temporary
from .round import Read, _token
from .text_merge import MergePlan, plan_merge

# The link state's page → the hash a source file last had in common with its
# page, for a row ``unbury`` brought back without a base, while that row or its
# tombstone has none (``_promote``, ``prune``). Off the row, so nothing reads
# it as a base for an install.
RESELECTED = "reselected"


class AgentWorking(Waiting):
    """A turn holds this remote work folder until its final snapshot."""


class Unavailable(Waiting):
    """A cloud placeholder or a refused name needs a person's attention."""


def _editable(data: bytes) -> bool:
    try:
        text_editor.editable(data)
        return True
    except text_editor.NotEditable:
        return False


def _eligible(path: str, data: bytes) -> bool:
    return (external_edits.eligible(path)
            and kinds.file_format(path.rsplit("/", 1)[-1], data[:formats.SNIFF_BYTES]) == "text"
            and _editable(data))


def base_bytes(rnd, read: Read) -> bytes | None:
    """Read only the bounded text that can become a base. A second save
    after the scan belongs to the next observation."""
    if (read.format != "text" or read.size > file_changes.FILE_MAX or read.listed
            or not external_edits.eligible(read.path)):
        return None
    data = external_edits._read(rnd.root, read.path)
    if data is None or content_digest(data) != read.hash:
        raise Waiting("the file changed after the scan")
    return data if _editable(data) else None


def seed(rnd) -> None:
    """Upgraded projects may go many rounds without a changed stat or seq."""
    if rnd.state.get(folder_links.SOURCE_BASES):
        return

    def files():
        for path, row in rnd.rows.items():
            if row["kind"] != kinds.FILE.name or not row["hash"] or row["size"] > file_changes.FILE_MAX:
                continue
            found = rnd.scan.files.get(path)
            if (not found or found.placeholder or not external_edits.eligible(path)
                    or formats.format_of(path)[0] not in ("text", "binary")):
                continue
            try:
                data = external_edits._read(rnd.root, path)
            except OSError:
                continue
            if data is not None and content_digest(data) == row["hash"] and _eligible(path, data):
                yield path, row["hash"], data

    store.seed_sources(rnd.id, files())
    rnd.state[folder_links.SOURCE_BASES] = True


def _fetch(rnd, info: Info, *, history=False) -> bytes:
    """An install is bounded by the editor. A losing attachment can be
    larger, but still has to fit the vault and match the stored name."""
    limit = file_changes.FILE_MAX
    if history and (info.size is None or info.size > limit):
        limit = max(limit, server_options.vault_keep_bytes())
    if info.at != "store" or not info.doc_id or (info.size or 0) > limit:
        raise ValueError("the server version cannot be safely copied to this computer")
    name = stored_name(info.doc_id, info.ext)
    data = rnd.remote.read_upload(name, limit=limit if info.size is None else info.size)
    if data is not None and len(data) > limit:
        raise ValueError("the server version is too large to copy to this computer")
    if (data is None or info.size is not None and len(data) != info.size
            or content_digest(data) != info.doc_id):
        raise Waiting(f"{name}: the download did not match the stored file")
    return data


def _install(rnd, path: str, info: Info, data: bytes, expected: str | None, seq: int, *, leaving=False) -> None:
    from . import pages, pull

    if not rnd.pulling or not (leaving or rnd._tracked(path)):
        raise Waiting("the online edit is waiting for a pull")

    def verify():
        current = external_edits._read(rnd.root, path)
        if current is None or content_digest(current) != expected:
            raise Waiting("the file changed before the online edit could be installed")
        file_changes.check_writable(disk.path(rnd.root, path))

    if rnd.remote.doc_of(info.id) != content_digest(data):
        raise Waiting("the server version changed during the download")
    if pages._agent_at_work(rnd):
        raise AgentWorking
    if expected is not None:
        verify()
    else:
        file_changes.check_writable(disk.path(rnd.root, path), new=True)
    pull._write(rnd, path, data, None, None, info.id, new=expected is None, ours=0, expected=expected,
                kind=kinds.FILE.name, verify=verify, seq=seq, problem="", missing_since=0,
                source=data if _eligible(path, data) else None)
    external_edits.wrote(rnd.id, path, data)


def _promote(rnd, read: Read, page: str, data: bytes | None, seq: int, *,
             sent: bytes | None = None, at: int | None = None, base: str = "", conflict: bool = False,
             partial: bool = False) -> str:
    """Record the disk edits delivered by this save and return the server
    hash. The bytes sent can also include independent online edits."""
    token = _token()
    fields = {**read.stat(), "missing_since": 0, "problem": "", "ours": 0, "seq": seq}
    digest = read.hash
    if partial:
        # The disk still holds the unsent overlap. Force a hash check
        # even if recovery sees exactly the same stat (disk.racy).
        digest = content_digest(data)
        fields.update(size=len(data), read_at=read.mtime_ns / 1e9)
    pending = {"op": "push", "token": token, "page_id": page, "hash": digest, "fields": fields,
               "text": kinds.by_kind(read.kind).pending_text(read), **store.source_pending(data)}
    if sent is not None:
        pending["sent"] = content_digest(sent)
        pending["at"] = at
    store.put_pending(rnd.id, read.path, read.kind, pending)
    if sent is not None:
        try:
            rnd.remote.put_text(page, base, sent, conflict=conflict, token=token)
        except (OpError, text_editor.NotEditable) as e:
            if isinstance(e, text_editor.NotEditable) or not temporary(e.status):
                store.drop(rnd.id, read.path, token)
            raise
    store.promote(rnd.id, read.path, token, **fields)
    rnd._promoted(read.path, read)
    _reselect(rnd, page, "")
    return pending.get("sent", digest)


def _attachment(rnd, read: Read, base: str, page: str, *, clash=False) -> None:
    rnd.remote.replace_doc(page, str(disk.path(rnd.root, read.path)), read.seen, read.path.rsplit("/", 1)[-1],
                           format=read.format, ext=read.ext, base=base, listed=read.size if read.listed else None,
                           clash=clash)


def _text(rnd, read: Read, row: dict, info: Info, data: bytes, server: bytes | None) -> bytes:
    """Publish the clean part first. The second save's before image is
    exactly what Reject should put back, including independent disk edits."""
    plan = MergePlan(data, data)
    if server is not None:
        base = store.source_base(row)
        if base is not None:
            text_editor.editable(base)
        text_editor.editable(server)
        plan = plan_merge(base, data, server)
        if not plan.conflict:
            text_editor.editable(plan.final)
        elif not text_editor.can_suggest(plan.first, plan.final):
            raise text_editor.NotEditable(text_editor.UNTRACKABLE, "the conflict does not fit the journal")
        if plan.final != data and not rnd.pulling:
            raise Waiting("the merge needs a pull to install it")
    digest = info.doc_id
    if plan.checkpoint is not None:
        text_editor.editable(plan.checkpoint)
        digest = _promote(rnd, read, info.id, plan.checkpoint, -1, sent=plan.first,
                          at=info.seq, base=digest, partial=True)
    _promote(rnd, read, info.id, data, -1, sent=plan.final if plan.conflict or plan.final != server else None,
             at=info.seq, base=digest, conflict=plan.conflict)
    if plan.conflict:
        rnd.counts["conflicts"] += 1
    return plan.final


def named(info: Info, leaf: str) -> bool:
    """The filing keeps the exact leaf. The document has a display name."""
    return info.doc_name == display_filename(leaf)


def _reconcile(rnd, read: Read, row: dict, info: Info) -> None:
    path, page, base = read.path, info.id, row["hash"]
    if info.work_folder != rnd.link["folder_id"]:
        raise Waiting("the document left this work folder")
    if info.at not in ("store", "listed"):
        raise ValueError("the page has no stored or listed document")
    data = base_bytes(rnd, read)
    same = read.hash == info.doc_id and (not read.listed or read.size == info.size)
    clean = not read.listed and read.hash == base
    shape = (read.kind == kinds.FILE.name and (
        (read.ext, read.format) != (info.ext, info.format) or not named(info, path.rsplit("/", 1)[-1])))
    seq = -1
    install = None
    # A reselected file's row may have no base (unbury). Only a server that
    # moved from what both last had in common clashes. A disk that differs
    # from it too meets that version as conflict suggestions; returned to
    # it, the disk wins, so a version from before the claim never lands.
    mark = "" if base else (rnd.state.get(RESELECTED) or {}).get(page, "")
    clash = bool(info.doc_id and info.doc_id != (base or mark))
    reselected = bool(mark) and not read.listed and read.hash != mark
    if not same and clean and clash and not rnd.disk_wins:
        if read.kind != kinds.FILE.name:
            raise ValueError("its page's PDF was replaced in Gamma")
        install, seq = _fetch(rnd, info), info.seq
    elif not same:
        server = _fetch(rnd, info, history=True) if clash else None
        # Even a clean merge could copy lines written before the keeper's claim.
        text = (data is not None and info.format == "text" and info.at == "store" and (base or reselected)
                and row["size"] <= file_changes.FILE_MAX and not (clash and rnd.disk_wins))
        if text:
            try:
                merged = _text(rnd, read, row, info, data, server)
                if merged != data:
                    install = merged
            except text_editor.NotEditable:
                text = False
        if not text:
            if clash:
                store.keep(rnd.id, path, server, conflict=info.doc_id)
                rnd.counts["conflicts"] += 1
                rnd._keep(path, "the disk version won a clash. The server version is in vault history")
            _attachment(rnd, read, info.doc_id, page, clash=clash)
            _promote(rnd, read, page, data, -1)
            shape = False
        rnd.counts["sent"] += 1
    if install is not None:
        _install(rnd, path, info, install, read.hash, seq)
        if shape:
            read = rnd._read(path, rnd._stat(path))
            if read.hash != content_digest(install):
                raise Waiting("the file changed during its rename")
    if shape:
        # Only the agreed bytes may be stored under the new extension.
        _attachment(rnd, read, read.hash, page)
    if same:
        _promote(rnd, read, page, data, info.seq)


@contextmanager
def _attempt(rnd, path: str, info: Info | None = None, read: Read | None = None, *, removed=False):
    """Retry across the feed cursor only while the outcome can change.
    On refusal remember both observations, leaving the merge base alone.
    The round records the problem on the same row. A confirmed removal
    has no disk stat, so clear its mtime until the file reappears.
    A deselection has no tracked observations to record (no info)."""
    page = rnd.rows[path]["page_id"]
    rnd.retry.add(page)
    if info is not None and read is None and not removed:
        try:
            read = _read_now(rnd, path)
        except Unavailable:
            rnd.retry.discard(page)  # Leave the seq behind for the next whole round.
            raise
    try:
        yield read
    except (OpError, file_changes.Refused, ValueError) as e:
        if not isinstance(e, ValueError) and (temporary(e.status) or e.conflict == file_changes.FILE_CHANGED):
            raise
        # A merge can write the page before a refused install or second PUT.
        # Its own write must not trigger another attempt next round.
        if info is not None:
            seq = rnd.remote.refresh(page).seq if page in rnd.remote.touched else info.seq
            rnd._put(path, rnd.rows[path], seq=seq, **(read.stat() if read else {"mtime_ns": 0}))
        rnd.retry.discard(page)
        raise
    else:
        rnd.retry.discard(page)


def push(rnd, path: str, read: Read | None, row: dict) -> None:
    """Use the scan's observation and the feed. A failed comparison gets
    one fresh look at both sides, even in a push-only round."""
    from . import pages

    page = row["page_id"]
    rnd.attempted.add(page)
    info = rnd.layout.pages.get(page) if rnd.layout else None
    if info is None:
        info = rnd.remote.refresh(page)
    for attempt in range(2):
        try:
            with _attempt(rnd, path, info, read) as current:
                if pages._agent_at_work(rnd):
                    raise Waiting("an agent is working in this folder")
                _reconcile(rnd, current, row, info)
            return
        except OpError as e:
            if attempt or e.conflict != file_changes.FILE_CHANGED:
                raise
            info = rnd.remote.refresh(page)
            row = rnd.rows[path]
            read = None


def _read_now(rnd, path: str) -> Read:
    scanned = rnd.scan.files.get(path) if rnd.scan is not None else None
    if rnd.scan is not None and not scanned:
        if any(path == p or path.startswith(p + "/") for p, _ in rnd.scan.refused):
            raise Unavailable("the scan refuses this file's name")
        raise Waiting("the scan did not find a usable file")
    found = rnd._stat(path)
    if (scanned and scanned.placeholder) or (found and found.placeholder):
        raise Unavailable("its bytes are in the cloud")
    if not found or not rnd._tracked(path):
        raise Waiting("the file is not available on this computer")
    return rnd._read(path, found)


def refused_removal(rnd, row: dict) -> bool:
    """A confirmed deletion waiting for its page to change or the file to return."""
    return (rnd.source_files and row["kind"] == kinds.FILE.name and bool(row["problem"])
            and not row["mtime_ns"] and row["page_id"] not in rnd.retry)


def pull(rnd, path: str, row: dict, info: Info) -> bool:
    """May the row take this seq? Never infer a clean disk from the fact
    that push ran. A pull-only round, a settling file and a failed push
    can all leave a local edit here."""
    if info.id in rnd.attempted and (info.id in rnd.retry or row["problem"]):
        return False
    if info.work_folder != rnd.link["folder_id"]:
        rnd.retry.discard(info.id)
        return False
    if not rnd._tracked(path):
        return False  # A pull alone cannot finish a pending deselection.
    if row["problem"] and info.id not in rnd.retry:
        found = rnd._stat(path)
        if not found and refused_removal(rnd, row) and row["seq"] != info.seq:
            rnd.retry.add(info.id)   # try the conditional removal on the next push
        if not found or row["seq"] == info.seq and not disk.moved(row, found):
            return False
        # Either side changed since a refusal. Even a return to the
        # original server hash can now allow a refused disk edit through.
        if rnd.pushing:
            push(rnd, path, None, row)
            return False
    if not named(info, info.file_name) and info.file_name == path.rsplit("/", 1)[-1]:
        # The host may have died after filing a rename but before the
        # conditional attachment write that changes the document's shape.
        rnd.retry.add(info.id)
        return False
    if info.doc_id == row["hash"] and not row["problem"]:
        return True
    if rnd.disk_wins and info.doc_id != row["hash"]:
        if not rnd.pushing:
            rnd.retry.add(info.id)
            raise Waiting("the disk version is waiting for a push")
        push(rnd, path, None, row)
        return False
    with _attempt(rnd, path, info) as read:
        if read.hash == info.doc_id:
            _promote(rnd, read, info.id, base_bytes(rnd, read), info.seq)
        elif read.hash == row["hash"] and not read.listed:
            _install(rnd, path, info, _fetch(rnd, info), read.hash, info.seq)
        else:
            raise Waiting("the disk edit is waiting for a merge")
    return True


def restored_doc(rnd, page: str) -> str:
    """A page restored after the listing may be missing from it."""
    info = rnd.layout.pages.get(page) if rnd.layout else None
    return info.doc_id if info else rnd.remote.doc_of(page)


def unbury(rnd, tomb: dict, path: str, *, defer_edits=False) -> None:
    """An unchanged file must never install a differing document that
    could predate the claim: a source file's row comes back without a base
    when its restored document differs from the tombstone's hash, and keeps
    the hash both last had in common as its ``RESELECTED`` mark instead."""
    page, doc = tomb["page_id"], None
    # A row buried again before it settled has no hash of its own.
    common = tomb["hash"] or (rnd.state.get(RESELECTED) or {}).get(page, "")
    if rnd.source_files and tomb["kind"] == kinds.FILE.name:
        if defer_edits:  # Even a whole round can reach pull with a file still settling.
            read = rnd.reads.get(path)
            if read is None:  # Pull can restore a page without a scan.
                try:
                    data = external_edits._read(rnd.root, path)
                except OSError:
                    data = None  # Without evidence of a local edit, drop a mismatched base.
                edited = data is not None and content_digest(data) != common
            else:
                edited = read.hash != common
            if edited:
                rnd.buried.add(page)
                raise Waiting("a restored file with a local edit waits for the next push")
        doc = restored_doc(rnd, page)
        rnd.retry.add(page)
    # store.unbury drops a hash the restored document differs from
    mark = common if doc is not None and doc != tomb["hash"] else ""
    _reselect(rnd, page, mark)
    if mark:  # stored before the row loses its hash, so a quit cannot part the two
        folder_links.keep_state_key(rnd.id, RESELECTED, rnd.state[RESELECTED])
    store.unbury(rnd.id, tomb["path"], path, doc_id=doc)


def prune(rnd) -> None:
    """A mark lasts while its page has a file row or tombstone without a
    hash: one settled some other way (journal recovery after a quit) or
    gone (the page purged, the file forgotten) needs it no more."""
    marks = rnd.state.get(RESELECTED)
    if marks:
        held = {r["page_id"] for r in (*store.files(rnd.id).values(), *store.tombstones(rnd.id))
                if r["kind"] == kinds.FILE.name and not r["hash"]}
        for page in [p for p in marks if p not in held]:
            _reselect(rnd, page, "")


def _reselect(rnd, page: str, base: str) -> None:
    """Saved with the round's state, even one an outage stops."""
    marks = rnd.state.get(RESELECTED) or {}
    if base:
        marks[page] = base
    else:
        marks.pop(page, None)
    if marks:
        rnd.state[RESELECTED] = marks
    else:
        rnd.state.pop(RESELECTED, None)


def _trash(rnd, path: str, row: dict) -> Info | None:
    """Return an unseen edit to save first. A version the keeper never
    agreed on goes straight to history, even for a deleted file: one from
    before its claim, or one a reselected file's row came back without
    (``unbury``)."""
    page = row["page_id"]
    try:
        rnd.remote.trash(page, base=row["hash"])
        return None
    except OpError as e:
        if e.conflict != file_changes.FILE_CHANGED:
            raise
    if not rnd.pulling:
        raise Waiting("the online edit is waiting for a pull")
    info = rnd.remote.refresh(page)
    if not info.doc_id or info.work_folder != rnd.link["folder_id"]:
        raise Waiting("the document changed while removing the file")
    if rnd.disk_wins or not row["hash"] and page in (rnd.state.get(RESELECTED) or {}):
        store.keep(rnd.id, path, _fetch(rnd, info, history=True), conflict=info.doc_id)
        rnd.remote.trash(page, base=info.doc_id)
        rnd._keep(path, "kept the server version in vault history before the file left Gamma")
        return None
    return info


def leave(rnd, path: str, row: dict) -> None:
    """Preserve an unseen edit before a deselected file's page leaves Gamma."""
    if (row["problem"] and row["page_id"] in rnd.counted_before
            and row["page_id"] not in rnd.retry and not rnd.pulling):
        raise Waiting("a refused deselection waits for a whole round")
    rnd.attempted.add(row["page_id"])
    with _attempt(rnd, path):
        info = _trash(rnd, path, row)
        if info is None:
            return
        data = _fetch(rnd, info, history=True)
        current = external_edits._read(rnd.root, path)
        if current is not None and content_digest(current) == row["hash"] and len(data) <= file_changes.FILE_MAX:
            _install(rnd, path, info, data, row["hash"], info.seq, leaving=True)
            why = "wrote its online edit to the file before it left Gamma"
        else:
            store.keep(rnd.id, path, data, conflict=info.doc_id)
            why = "kept its online edit in vault history before it left Gamma"
        rnd.remote.trash(info.id, base=info.doc_id)
        rnd._keep(path, why)


def remove(rnd, path: str, row: dict) -> bool:
    """A confirmed deletion is conditional too. An unseen online edit
    instead recreates the file, without replacing a name taken meanwhile."""
    page = row["page_id"]
    info = rnd.layout.pages.get(page)
    if info is None:
        return True   # the page already left
    with _attempt(rnd, path, info, removed=True):
        info = _trash(rnd, path, row)
        if info is None:
            return True
        _install(rnd, path, info, _fetch(rnd, info), None, info.seq)
        rnd._keep(path, "restored a file deleted on this computer because it was edited online")
        return False
