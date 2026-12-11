"""Who made a block and who drew a stroke (docs/dev/block_centric.md "Who
made a block", docs/dev/handwriting.md "Who drew a stroke").

A block's ``properties.made`` is ``{by, at}``: whoever wrote the block
first and when, which the op path writes (gamma/ops.py ``_Batch.insert``)
and no client can (``ops.client_ops``). A stroke's ``by``, in its group's
ink file, is whoever drew it: the client writes it on the strokes it
makes, every edit of a stroke carries it, and the op path checks what each
write claims (``checked_ink``) against the file the group held and the
strokes this workspace has seen go in or out of a group with an author
(pages.db ``stroke_authors``). A name is a username, or ``link:<name>``
for a share link's visitor, as it was when the record was made: never an
account id, which a clone and its origin do not share."""

import json
import threading
from collections import OrderedDict

from . import ink as inkmod
from . import storage
from .auth import LINK_ACTOR_PREFIX
from .db import connect_users_db


def writer_name(ws: str, actor: str) -> str | None:
    """The name a write by ``actor`` (``auth.actor_of``) is credited to: an
    account's username, the name the origin knows it by in a clone it owns
    (the mirror's ``remote_user``, detached or not: what it makes there is
    the origin's too once it is sent), a link visitor's ``link:<name>`` as
    it is; None for the writers that are no one (the mirror, Zotero, the
    server's own)."""
    if not isinstance(actor, str) or not actor:
        return None
    if actor.startswith(LINK_ACTOR_PREFIX):
        return actor
    with connect_users_db() as conn:
        if ws:
            row = conn.execute(
                "SELECT json_extract(status, '$.remote_user') FROM mirrors WHERE workspace_id = ? AND owner = ? "
                "AND page_filter IS NULL", (ws, actor)).fetchone()
            if row and isinstance(row[0], str) and row[0]:
                return row[0]
        row = conn.execute("SELECT username FROM users WHERE id = ?", (actor,)).fetchone()
    return row[0] if row and row[0] else None


def made(author: str | None, now: str) -> dict | None:
    """A new block's ``made`` for its writer's name, None for no one."""
    return {"by": author, "at": now} if author else None


# --- strokes ---------------------------------------------------------------

class InkMissing(Exception):
    """A write names an ink file this workspace does not hold (yet)."""


# (path, mtime, size) of a workspace's file → {stroke id: (by, root)},
# root the stroke's ``from`` or its own id; keyed as ``ink.read_upload``'s
# cache, by the file itself and not its name: a name is its content's hash
# only where the server wrote it (an import's or a backup's are its
# archive's), and one workspace's file never answers for another's.
# Shared by every workspace's writes and the upload route: under its lock.
_index: OrderedDict = OrderedDict()
_INDEX_MAX = 64
_index_lock = threading.Lock()


def _file(ws: str, url: str):
    """The path and cache key of the file ``url`` names in ``ws``, or
    (None, None) when the workspace does not hold it."""
    name = inkmod.upload_name(url)
    path = storage.files(ws)(name) if name else None
    try:
        st = path.stat() if path else None
    except OSError:
        st = None
    return (path, (str(path), st.st_mtime_ns, st.st_size)) if st else (None, None)


def _keep(key: tuple, index: dict) -> dict:
    with _index_lock:
        _index.pop(key, None)
        _index[key] = index
        while len(_index) > _INDEX_MAX:
            _index.popitem(last=False)
    return index


def remember(ws: str, url: str, strokes) -> None:
    """An upload's strokes (``ink.Stroke``s, just parsed and stored as
    they came: not for a name the workspace held already, whose file may
    hold other bytes), kept for the check of the write that names it next
    (routers/ink.py)."""
    _path, key = _file(ws, url)
    if key:
        _keep(key, {s.id: (s.by, s.from_ or s.id) for s in strokes})


def stroke_index(ws: str, url: str) -> dict | None:
    """``{id: (by, root)}`` of the strokes in the file ``url`` names, or None
    when the workspace does not hold it; none for a file that is no JSON
    object (no reader draws a stroke from it). Read without the schema's
    parse (an upload was parsed on its way in; a merge's or a check's file
    is written by the server)."""
    path, key = _file(ws, url)
    if not path:
        return None
    with _index_lock:
        hit = _index.pop(key, None)
        if hit is not None:
            _index[key] = hit
            return hit
    try:
        data = inkmod.load_json(path.read_bytes())
    except OSError:
        return None
    except inkmod.InkError:
        return {}
    out = {}
    for s in _strokes(data):
        if isinstance(s, dict) and isinstance(s.get("id"), str):
            by, root = s.get("by"), s.get("from")
            out[s["id"]] = (by if isinstance(by, str) and by else None, root if isinstance(root, str) and root else s["id"])
    return _keep(key, out)


def _strokes(data: dict) -> list:
    """A file's strokes as read without the schema's parse: none where
    they are no list (a restore stores its archive's files as they are)."""
    strokes = data.get("strokes")
    return strokes if isinstance(strokes, list) else []


def held(conn, urls) -> set:
    """The files of ``urls`` a group here holds now. Each was checked when
    it became a group's (``checked_ink``), or came with an import or the
    mirror, so a block that names one again (a copy of the group, a page's
    Duplicate) takes it as that group has it."""
    urls = sorted({u for u in urls if isinstance(u, str) and u})
    if not urls:
        return set()
    rows = conn.execute("SELECT DISTINCT json_extract(properties, '$.ink_url') FROM unified_blocks WHERE kind = 'ink' "
                        "AND json_extract(properties, '$.ink_url') IN (SELECT value FROM json_each(?))",
                        (json.dumps(urls),)).fetchall()
    return {r[0] for r in rows}


def _seen(conn, ids) -> dict[str, set]:
    """The names ``stroke_authors`` holds for each of ``ids``."""
    out: dict[str, set] = {}
    ids = sorted(ids)
    for i in range(0, len(ids), 500):
        part = ids[i:i + 500]
        rows = conn.execute(f"SELECT stroke_id, by FROM stroke_authors WHERE stroke_id IN ({','.join('?' * len(part))})",
                            part).fetchall()
        for sid, by in rows:
            out.setdefault(sid, set()).add(by)
    return out


def checked_ink(ws: str, conn, url: str, stored: str | None, author: str | None) -> str:
    """The file a write of ``url`` stores, by who drew its strokes: ``url``
    when every stroke's ``by`` holds, else a copy with each put right,
    stored as a merge's is. A stroke the group held (in ``stored``, the
    file it holds now) keeps the author it had there, a piece of one
    erased (``from``) its root's; any other the author this workspace has
    seen it with (``stroke_authors``: a stroke moved from another group, or
    put back by an undo), the one it claims where that is its writer's name
    (``author``), else none. Then the strokes that went into the group or
    out of it are recorded with their authors (``_record``). Raises
    InkMissing for a file the workspace does not hold."""
    index = stroke_index(ws, url)
    if index is None:
        raise InkMissing(url)
    known = _known(ws, url, stored)
    roots = {root: by for by, root in known.values()}
    roots.update((sid, by) for sid, (by, _root) in known.items())
    fixes, new = {}, {}
    for sid, (by, root) in index.items():
        if sid in known or root in roots:
            want = known[sid][0] if sid in known else roots[root]
            if by != want:
                fixes[sid] = want
        else:
            new[sid] = (by, root)
    if new:
        seen = _seen(conn, {sid for sid in new} | {root for _by, root in new.values()})
        for sid, (by, root) in new.items():
            want = _claimed(by, seen.get(sid, set()) | seen.get(root, set()), author)
            if by != want:
                fixes[sid] = want
    if fixes:
        url = _rewritten(ws, url, fixes)
        index = stroke_index(ws, url)
    _record(conn, index or {}, known)
    return url


def _claimed(by, names: set, author):
    """The author of a stroke new to its group that claims ``by`` (None:
    none, which stays none), where the workspace has seen it (or the stroke
    it is a piece of) with ``names``: the claim when it is one of them, else
    the one name, else none (an id more than one stroke had); for a stroke
    never seen, the claim when it is the writer's own, else none."""
    if by is None:
        return None
    if names:
        return by if by in names else next(iter(names)) if len(names) == 1 else None
    return by if by == author else None


def record(ws: str, conn, url: str, stored: str | None) -> None:
    """``checked_ink``'s record alone, for the writer whose files are taken
    as they come (the mirror's): the strokes that went into the group (in
    ``url``, not in ``stored``) or out of it, with their authors, into
    ``stroke_authors``, so a move or an undo of one later finds who drew
    it. A file the workspace does not hold records nothing of its own."""
    _record(conn, stroke_index(ws, url) or {}, _known(ws, url, stored))


def _known(ws: str, url: str, stored: str | None) -> dict:
    return (stroke_index(ws, stored) or {}) if stored and stored != url else {}


def _record(conn, index: dict, known: dict) -> None:
    """The strokes with an author that went into a group (in ``index``, not
    held so in ``known``) or out of it (in ``known``, not in ``index``):
    each stroke a check let in, and each one an import brought in the
    first time it leaves (an erase, a cut), which an undo or a paste then
    finds."""
    rows = [(sid, by) for sid, (by, _root) in index.items() if by and known.get(sid, (None,))[0] != by]
    rows += [(sid, by) for sid, (by, _root) in known.items() if by and sid not in index]
    if rows:
        conn.executemany("INSERT OR IGNORE INTO stroke_authors (stroke_id, by) VALUES (?, ?)", rows)


def _rewritten(ws: str, url: str, fixes: dict) -> str:
    """The file ``url`` names with each stroke of ``fixes`` given its author
    there (None: none), stored under its own hash as the server's own file
    (``storage.put_upload``, no quota: it stands for one the workspace
    holds already). A store that fails fails the write: the claims never
    go as sent."""
    path = storage.files(ws)(inkmod.upload_name(url))
    data = inkmod.load_json(path.read_bytes())
    for s in _strokes(data):
        if isinstance(s, dict) and s.get("id") in fixes:
            if fixes[s["id"]]:
                s["by"] = fixes[s["id"]]
            else:
                s.pop("by", None)
    body = inkmod.dumps(data)
    name = storage.stored_name(storage.content_digest(body), ".ink")
    if not storage.files(ws)(name):
        storage.put_upload(ws, name, body)
    return f"/api/uploads/{name}"
