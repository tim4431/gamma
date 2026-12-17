"""The changes agents and people make to a workspace's notes (docs/dev/ai.md
"Reviewing changes"): Gamma AI's in the chat and an MCP
connection's alike, and in Reviewing a person's own (``PERSON``, written in
the op batch by gamma/change_tracking.py), in the workspace's
``agent_changes`` table (db.PAGES_SCHEMA). SDK-free, like ``mcp_export``.

Every changing tool's action carries a revert record, the note as it was
before the call and as the call left it (docs/dev/ai_tools.md "Reverting
a note change"). ``ai_tools.registry.run_agent_tool`` journals each one
whose kind ``ai_revert`` takes back (``KINDS``) under an id its action
names (``change_id``), with the state it starts in (``change_state``).
That one row is what every surface reads: the reply's rows in the chat,
the page that draws a suggestion, the connection's Changes in Settings and
MCP's own ``list_changes`` and ``undo_change``.

The account's mode of the surface a change is on (``reviewing``) decides
that state: its notes mode, or its file mode for a source file's hunks
(gamma/file_changes.py).
In Editing, the default, a change is made once the
person allowed it as their permissions say (a card, a client's question,
Allow) and is kept as it is written. In Reviewing, a change Gamma draws
where it lands (``ai_tools.registry.TRACKED_TOOLS``) is made without
asking and is a suggestion (``open``) until the person accepts it
(``kept``) or rejects it (``undone``); every other change is kept, as in
Editing. A suggestion stays one after the account goes back to Editing.
A redo of an undone change keeps it. Reopening an Accept or Reject by
its stamp makes it a suggestion again, putting a rejected change back.
Undoing a note change is ``ai_revert``'s revert, a
merge into the notes as they are now, which stops (``filled``,
``changed``, ``moved``; forceable) when someone's work since would be
lost. A page's suggestions are its editors': every member who may edit
the workspace sees them, whoever made them or had them made, and any of
them accepts or rejects them (gamma/routers/agent_changes.py), except on
a surface they set to Reading (gamma/page_reading.py). Each write tells the
tabs that may draw the page and the author's (``nudge``, ``{t:
"ai_changes"}``) so every page that draws a suggestion draws it as it is
now. Of the decided changes, the newest KEEP_PER_CONNECTION per account,
source and connection are kept, none decided longer than KEEP_DAYS ago.
For a day a decision on a suggestion stays even past the count limit.
A suggestion stays until it is decided.
"""

import json
import secrets
import threading
from datetime import datetime, timedelta, timezone

from . import ai_revert, collab, page_reading
from .blocks_store import page_root_id, write_lock
from .db import account_names, connect_pages_db, connect_users_db, format_stamp, get_pref, page_now

KEEP_DAYS = 30
KEEP_PER_CONNECTION = 500
# A hunk of a page's text file changed by an agent, another program or a
# person's save in Reviewing. file_decisions.revert puts it back in the
# file.
FILE = "file"
# The revert kinds a note or page tool's record is taken back by
# (ai_revert._PLANS; frontend chat/aiRevert.js ``revertKind``); ``props`` a
# person's change of a block's properties (a frame, strokes, a colour).
KINDS = ("edit", "create", "move", "delete", "made", "props", FILE)
OPEN, KEPT, UNDONE = "open", "kept", "undone"
# The ``source`` of a person's own change, beside the agents' ``chat`` and
# ``mcp``; ``computer`` an agent on this computer's change of a file.
PERSON = "person"
COMPUTER = "computer"
EXTERNAL = "external"  # observed on disk, no known author or agent
CONFLICT = "conflict"  # the disk side of a clash, decided separately from other external saves
# What the model reads after a change made as a suggestion (Reviewing), in
# the chat and over MCP alike (ai_tools/registry.py run_agent_tool).
SUGGESTED = ("It is made, as a suggestion: the user or a collaborator reviews it in Gamma and accepts or "
             "rejects it there. Do not make it again.")
# What the model reads after such a change the journal could not keep: it
# stands as written, with nothing in Gamma to accept or reject.
UNTRACKED = "It is made, but could not be kept as a suggestion: it stands as written. Tell the user."
# The most ids one read of their states or one Accept all names.
MAX_IDS = 500
# The account's modes (db.USER_PREF_KEYS), one per surface
# (page_reading.Surface): true for Reviewing, false or unset for Editing.
# The web app reads and writes them through /api/prefs.
REVIEW_PREF_KEY = "ai-review"
FILE_REVIEW_PREF_KEY = "file-review"
_PREF_KEYS = {"notes": REVIEW_PREF_KEY, "file": FILE_REVIEW_PREF_KEY}

LIST_SCHEMA = {
    "type": "object", "additionalProperties": False,
    "properties": {"limit": {"type": "integer", "minimum": 1, "maximum": 100,
                             "description": "how many, newest first (default 20)"}},
}
LIST_DESCRIPTION = (
    "List the changes this connection made to the notes where it edits, newest first: each one's change_id, "
    "when, what it did and where, and whether it stands, was undone, or is a suggestion the user has yet to "
    "accept or reject in Gamma. Every change's own answer names its change_id too; use this when you no longer "
    "have it.")
UNDO_SCHEMA = {
    "type": "object", "additionalProperties": False,
    "properties": {
        "change_id": {"type": "string", "minLength": 1, "maxLength": 64,
                      "description": "the change to take back, from its answer or list_changes"},
        "force": {"type": "boolean",
                  "description": "take it back even though someone changed it since, losing that; only when the "
                                 "user says so after you told them (default false)"},
    },
    "required": ["change_id"],
}
UNDO_DESCRIPTION = (
    "Take back one change this connection made: an edit goes back to the text before it (what anyone typed "
    "since stays), a paste, a drawing or a page made goes, a move goes back, a deletion comes back. Only this "
    "connection's own changes, each once. When someone changed it since, it stops and says what undoing it "
    "anyway would lose: tell the user, and call again with force: true only if they agree. Undo the latest "
    "change first when several touch the same note.")


def reviewing(account: str, surface: page_reading.Surface = "notes") -> bool:
    """Whether ``account`` (users.id, as the journal's ``account``) is in
    Reviewing on ``surface``, where its own edits and its agents' become
    suggestions: its pref of that surface (``_PREF_KEYS``) is true. An
    account that never chose is Editing, and so is no account (a share
    link's visitor)."""
    return bool(account) and get_pref(account, _PREF_KEYS[surface])[0] is True


def revert_kind(tool: str, action: dict) -> str:
    """The revert kind a tool's action is taken back by: a page made by
    create_page's ``made``, a highlight by a new block's, a note tool's its
    action's kind."""
    return "made" if tool == "create_page" else "create" if tool == "highlight" else action.get("kind") or ""


def nudge(account: str, ws: str, page_id: str) -> None:
    """Tell the tabs that may draw the page (``collab.publish_page``: its
    room and the members' tabs of the workspace) and the open tabs of
    ``account`` (the author, "" for none) that a change of this page moved
    on: content-free, a tab reads the page's suggestions again over HTTP."""
    collab.publish_page(ws, [page_id], {"t": "ai_changes", "ws": ws, "page_id": page_id}, accounts=(account,))


# A change still waiting for the person: neither kept nor undone.
_UNDECIDED = "kept_at = '' AND undone_at = ''"
# A suggestion may be months old when someone decides it.
DECIDED_AT = "max(at, kept_at, undone_at)"


def new_id() -> str:
    """A fresh change id."""
    return secrets.token_urlsafe(9)


def prune(conn, account: str, source: str, token_id: str, now: datetime, *, keep: int | None = None) -> None:
    """Of the decided changes, those older than ``KEEP_DAYS`` dropped, and of
    ``account``'s from ``source`` through ``token_id`` all but the newest
    ``keep`` (``KEEP_PER_CONNECTION``; a person's file rows
    change_tracking's ``KEEP_PER_PERSON``); inside the caller's
    transaction. Both limits count from the decision. A suggestion stays
    until it is decided, then for at least a day."""
    conn.execute(f"DELETE FROM agent_changes WHERE {DECIDED_AT} < ? AND NOT ({_UNDECIDED})",
                 (format_stamp(now - timedelta(days=KEEP_DAYS)),))
    prune_count(conn, account, source, token_id, now, keep or KEEP_PER_CONNECTION)


def prune_count(conn, account: str, source: str, token_id: str, now: datetime, keep: int) -> None:
    """Undo needs every row of a recent decision, even when one Accept all
    exceeds the cap. A change kept as it was made has no such step."""
    decided = f"account = ? AND source = ? AND token_id = ? AND NOT ({_UNDECIDED})"
    yesterday = format_stamp(now - timedelta(days=1))
    conn.execute(f"DELETE FROM agent_changes WHERE {decided} AND (kept_at = at OR {DECIDED_AT} < ?) "
                 f"AND id NOT IN (SELECT id FROM agent_changes WHERE {decided} ORDER BY {DECIDED_AT} DESC LIMIT ?)",
                 (account, source, token_id, yesterday, account, source, token_id, keep))


def record(ws: str, *, account: str, source: str, token_id: str, agent: dict, tool: str, action: dict,
           kept: bool) -> str:
    """Journal one change ``account``'s agent made (``source`` ``chat`` or
    ``mcp``; ``token_id`` the connection, '' for a person's chat), with the
    stamp it made it under, when its action carries a revert record: its
    change_id, else "" (nothing to take back by). ``kept``: the change is
    kept as it is written; else it is a suggestion that waits for the
    page's editors. A change made for no account (a share link's visitor)
    is not journaled: no one names who it was made for."""
    revert, kind = action.get("revert"), revert_kind(tool, action)
    if not account or not isinstance(revert, dict) or kind not in KINDS or kind == FILE or not action.get("block_id"):
        return ""
    change_id = new_id()
    now = datetime.now(timezone.utc)
    at = format_stamp(now)
    page_id = action.get("page_id") or ""
    with connect_pages_db(ws) as conn:
        conn.execute("INSERT INTO agent_changes (id, account, source, token_id, agent, at, tool, kind, block_id, "
                     "page_id, summary, revert, kept_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                     (change_id, account, source, token_id, json.dumps(agent or {}), at, tool, kind,
                      action["block_id"], page_id, action.get("summary") or tool, json.dumps(revert),
                      at if kept else ""))
        prune(conn, account, source, token_id, now)
        conn.commit()
    nudge(account, ws, page_id)
    return change_id


_COLUMNS = ("c.id, c.token_id, c.at, c.tool, c.kind, c.block_id, c.page_id, c.summary, c.revert, c.undone_at, "
            "p.content, c.account, c.source, c.kept_at, c.agent")


def _state(undone_at: str, kept_at: str) -> str:
    return UNDONE if undone_at else KEPT if kept_at else OPEN


def _change(row) -> dict:
    state = _state(row[9], row[13])
    return {"id": row[0], "token_id": row[1], "at": row[2], "tool": row[3], "kind": row[4], "block_id": row[5],
            "page_id": row[6], "summary": row[7], "revert": json.loads(row[8]), "undone": state == UNDONE,
            "state": state, "kept_at": row[13], "undone_at": row[9],
            "page_title": row[10] or "", "account": row[11], "source": row[12],
            "agent": json.loads(row[14] or "{}")}


# What a change says of itself to the pages that draw it and the rows that
# show it (``wire_rows``), with ``author`` beside them.
WIRE_FIELDS = ("id", "at", "tool", "kind", "block_id", "page_id", "summary", "revert", "agent", "source", "state")


def wire_rows(rows) -> list[dict]:
    """The changes ``rows`` (the journal's, as ``find`` answers them; a row
    the caller just wrote may leave ``state`` out, an open one) as the API
    and the op fan-out carry them: ``WIRE_FIELDS`` and ``author``, the
    username of the account a change was made by or for ("" once that
    account is deleted, or for none). A file Reject's exact splice stays
    in the journal. One users.db read."""
    rows = list(rows)
    if not rows:
        return []
    with connect_users_db() as conn:
        names = account_names(conn, [r["account"] for r in rows])
    out = []
    for r in rows:
        row = {k: r.get(k) or OPEN if k == "state" else r[k] for k in WIRE_FIELDS}
        if row["kind"] == FILE and "rejected" in row["revert"]:
            row["revert"] = {k: v for k, v in row["revert"].items() if k != "rejected"}
        out.append({**row, "author": names.get(r["account"], "")})
    return out


def _select(where: str) -> str:
    return (f"SELECT {_COLUMNS} FROM agent_changes c LEFT JOIN unified_blocks p ON p.id = c.page_id "
            f"WHERE {where}")


def listed(ws: str, token_id: str, limit: int) -> list[dict]:
    """The connection's changes in ``ws``, newest first, with their page's
    title (empty when the page is gone)."""
    with connect_pages_db(ws) as conn:
        rows = conn.execute(_select("c.token_id = ? ORDER BY c.at DESC LIMIT ?"), (token_id, limit)).fetchall()
    return [_change(r) for r in rows]


def suggested_on(ws: str, page_id: str) -> list[dict]:
    """The suggestions on the page (its changes that are neither kept nor
    undone), whoever they were made by or for, oldest first: what the page
    draws for its editors."""
    with connect_pages_db(ws) as conn:
        rows = conn.execute(_select("c.page_id = ? AND c.kept_at = '' AND c.undone_at = '' ORDER BY c.at"),
                            (page_id,)).fetchall()
    return [_change(r) for r in rows]


# The most decided external edits a folder's list names (``external_in``).
DECIDED_MAX = 200


def external_in(ws: str, folder_id: str, *, decided: bool = False) -> list[dict]:
    """Open external edits on live pages of one work folder, oldest first,
    without the contents of the changes. Use today's filing, including any
    renames. With ``decided``, each says its ``state``, and the folder's
    external edits decided in the last ``KEEP_DAYS`` follow, newest
    decision first, at most ``DECIDED_MAX``, each with its state and
    ``decided_at``: what *Review external changes…* offers to Undo (a kept
    one) or Redo (an undone one); each with ``line`` too, where a file's
    hunk starts (its record's, None for a note's), which tells one hunk of
    a file from another."""
    from .work_folders import marks, paths

    live = ("FROM agent_changes c JOIN unified_blocks p ON p.id = c.page_id "
            "WHERE p.work_folder = ? AND p.parent_id = 'root' AND c.source IN (?, ?)")
    columns = ("c.id, c.page_id, c.block_id, c.kind, c.at, p.properties, p.content, c.kept_at, c.undone_at, "
               "json_extract(c.revert, '$.line')")
    with connect_pages_db(ws) as conn:
        tree = marks.Tree.read(conn)
        rows = conn.execute(f"SELECT {columns} {live} AND c.kept_at = '' AND c.undone_at = '' ORDER BY c.at, c.id",
                            (folder_id, EXTERNAL, CONFLICT)).fetchall()
        if decided:
            since = format_stamp(datetime.now(timezone.utc) - timedelta(days=KEEP_DAYS))
            when = "CASE WHEN c.undone_at != '' THEN c.undone_at ELSE c.kept_at END"
            rows += conn.execute(f"SELECT {columns} {live} AND NOT (c.kept_at = '' AND c.undone_at = '') "
                                 f"AND {when} >= ? ORDER BY {when} DESC, c.id LIMIT ?",
                                 (folder_id, EXTERNAL, CONFLICT, since, DECIDED_MAX)).fetchall()
    names, out = {}, []
    for change_id, page, block, kind, at, props, title, kept_at, undone_at, line in rows:
        if page not in names:
            names[page] = paths.page_path(tree, json.loads(props), title=title)
        row = {"id": change_id, "page_id": page, "block_id": block, "kind": kind, "at": at, "path": names[page]}
        if decided:
            row["state"], row["line"] = _state(undone_at, kept_at), line
            if row["state"] != OPEN:
                row["decided_at"] = undone_at or kept_at
        out.append(row)
    return out


def _wanted(ids) -> list[str]:
    """The change ids a call names, once each and at most MAX_IDS."""
    return [i for i in dict.fromkeys(ids) if isinstance(i, str) and i][:MAX_IDS]


def states(ws: str, ids) -> dict:
    """``{change_id: state}`` of the workspace's changes among ``ids`` (at
    most MAX_IDS), whoever decided them; an id that is gone is left out."""
    wanted = _wanted(ids)
    if not wanted:
        return {}
    with connect_pages_db(ws) as conn:
        rows = conn.execute(f"SELECT id, undone_at, kept_at FROM agent_changes WHERE id IN "
                            f"({', '.join('?' * len(wanted))})", wanted).fetchall()
    return {r[0]: _state(r[1], r[2]) for r in rows}


def find(ws: str, change_id: str) -> dict | None:
    with connect_pages_db(ws) as conn:
        row = conn.execute(_select("c.id = ?"), (change_id,)).fetchone()
    return _change(row) if row else None


_decisions: dict[str, threading.Lock] = {}
_decisions_guard = threading.Lock()


def decision_lock(ws: str) -> threading.Lock:
    """Serialize Accept and reopen with the read, disk write and commit
    of a file rejection. A pages.db write lock cannot span a vaults.db
    operation."""
    with _decisions_guard:
        return _decisions.setdefault(ws, threading.Lock())


def _taken(revert: dict) -> list[str]:
    """The block ids a deletion took, the top one first."""
    blocks = revert.get("blocks")
    return [b[0] for b in blocks if isinstance(b, list) and b] if isinstance(blocks, list) else []


def keep(ws: str, ids, *, by: str) -> tuple[list[str], str]:
    """Accept the suggestions among ``ids``, whoever made them, as ``by``
    (users.id), and tell the tabs of each page they are on and their
    authors': the ids kept now and their stamp ("" for none). One undone
    or kept already is not among them, nor one on a surface ``by`` set to
    Reading (gamma/page_reading.py), which stays a suggestion. A deletion
    kept closes the remaining open suggestions on the blocks it took
    (``change_tracking.close_deleted``)."""
    from . import change_tracking  # local: it builds on this module

    wanted = _wanted(ids)
    if not wanted:
        return [], ""
    with decision_lock(ws), connect_pages_db(ws) as conn:
        write_lock(conn)  # a note undo in another tab lands before the read or after the write
        # Redo accepts one row at a time in the order we return. Keep a
        # block's edits before its deletion, which closes any still open.
        rows = conn.execute(f"SELECT id, page_id, account, kind, revert FROM agent_changes WHERE {_UNDECIDED} "
                            f"AND id IN ({', '.join('?' * len(wanted))}) AND CASE WHEN kind = ? "
                            "THEN page_id NOT IN (SELECT page_id FROM file_reading WHERE user_id = ?) "
                            "ELSE page_id NOT IN (SELECT page_id FROM page_reading WHERE user_id = ?) END "
                            "ORDER BY kind = 'delete', at", (*wanted, FILE, by, by)).fetchall()
        stamp = page_now() if rows else ""
        kept = [r[0] for r in rows]
        if kept:
            conn.execute(f"UPDATE agent_changes SET kept_at = ? WHERE id IN ({', '.join('?' * len(kept))})",
                         (stamp, *kept))
        for _, page_id, _, kind, revert in rows:
            if kind == "delete":
                change_tracking.close_deleted(ws, page_id, _taken(json.loads(revert)), now=stamp, conn=conn)
        conn.commit()
    for page_id, account in {(r[1], r[2]) for r in rows}:
        nudge(account, ws, page_id)
    return kept, stamp


def keep_open(conn) -> list[str]:
    """Keep the suggestions of the workspace whose pages.db ``conn`` is,
    inside the caller's transaction, a backup having been restored over its
    notes: a note's no longer reads as it recorded. A file's (``FILE``)
    stays open while its page is one of the restored copy's: its lines are
    the disk's, which a restore leaves alone, and the page's next version
    settles it (gamma/file_changes.py ``settle``). The pages of those kept,
    for the caller to ``nudge`` once it committed."""
    which = (f"{_UNDECIDED} AND NOT (kind = ? AND page_id IN "
             "(SELECT id FROM unified_blocks WHERE parent_id = 'root'))")
    pages = [r[0] for r in conn.execute(f"SELECT DISTINCT page_id FROM agent_changes WHERE {which}", (FILE,))]
    if pages:
        conn.execute(f"UPDATE agent_changes SET kept_at = ? WHERE {which}", (page_now(), FILE))
    return pages


# What a decision on a change gone from the journal meanwhile answers (its
# author typed it back, it was decided and pruned).
GONE = "That change is gone."


def noop(state: str, redo: bool) -> bool:
    """Whether an undo (with ``redo``, a redo) of a change in ``state`` has
    nothing to do: an undo of one undone, a redo of one that is not."""
    return state != UNDONE if redo else state == UNDONE


def decided_by(stamp: str, at: str, kept_at: str, undone_at: str) -> bool:
    """Whether the row still bears this Accept or Reject. A change kept
    as it was made and an Undo of a kept change were never decisions on
    suggestions."""
    if undone_at:
        return not kept_at and undone_at == stamp
    return bool(kept_at) and kept_at != at and kept_at == stamp


def _unkeep(conn, change_id: str, stamp: str, reader: str) -> dict:
    """Undo Accept under the write lock. Only open rows follow a move to
    another page, so check where the note stands before drawing it again."""
    row = conn.execute("SELECT kind, block_id, page_id, revert, at, kept_at, undone_at FROM agent_changes "
                       "WHERE id = ?", (change_id,)).fetchone()
    if not row:
        raise ai_revert.RevertError(404, GONE)
    kind, block_id, page_id, raw, at, kept, undone = row
    if page_reading.reading(conn, reader, page_id):
        raise page_reading.PageReading(page_id, status=403)
    if not kept or not decided_by(stamp, at, kept, undone):
        return {"state": _state(undone, kept), "page_id": page_id, "noop": True}
    if kind == "delete":
        if conn.execute("SELECT 1 FROM unified_blocks WHERE id = ?", (block_id,)).fetchone():
            raise ai_revert.RevertError(409, "The deleted note was put back since.", "moved")
        revert = json.loads(raw)
        blocks = revert.get("blocks")
        if not blocks or len(blocks[0]) < 2:
            raise ai_revert.RevertError(400, ai_revert.MALFORMED)
        block_id = blocks[0][1]
    here = page_root_id(conn, block_id)
    if not here:
        # An open deletion can hold the note. For nested deletions the
        # parent may also have been accepted in the same batch, or already
        # accepted when the child was accepted in a separate step.
        rows = conn.execute("SELECT revert FROM agent_changes WHERE page_id = ? AND kind = 'delete' AND at > ? "
                            "AND undone_at = '' AND (kept_at = '' OR (? AND kept_at != at AND kept_at <= ?))",
                            (page_id, at, kind == "delete", stamp))
        if any(block_id in _taken(json.loads(r[0])) for r in rows):
            here = page_root_id(conn, page_id)
    if not here:
        raise ai_revert.RevertError(409, ai_revert.DELETED, "gone")
    if here != page_id:
        raise ai_revert.RevertError(409, "The note was moved since.", "moved")
    conn.execute("UPDATE agent_changes SET kept_at = '' WHERE id = ?", (change_id,))
    if kind == "delete":
        conn.execute("UPDATE agent_changes SET undone_at = '' WHERE page_id = ? AND undone_at = ? "
                     "AND block_id IN (SELECT value FROM json_each(?))", (page_id, stamp, json.dumps(_taken(revert))))
    return {"state": OPEN, "page_id": page_id}


def reopen(ws: str, change: dict, *, stamp: str, actor: str, reader: str) -> dict:
    """Undo the decision named by ``stamp`` if it still stands. An Accept
    wrote no content. A Reject goes back by Redo, never forced, with the
    suggestion opened in the same transaction."""
    if change["kind"] == FILE:
        from . import file_decisions

        # Reading and a stale decision need no access to the vault, which
        # may be offline. A live decision is checked again under its lock.
        with connect_pages_db(ws) as conn:
            if page_reading.reading(conn, reader, change["page_id"], surface="file"):
                raise page_reading.PageReading(change["page_id"], status=403, surface="file")
        if not decided_by(stamp, change["at"], change["kept_at"], change["undone_at"]):
            return {"state": change["state"], "page_id": change["page_id"], "noop": True}
        return file_decisions.revert(ws, change, reader=reader, reopen=stamp)
    with decision_lock(ws):
        if change["state"] == UNDONE:
            return _revert_note(ws, change, actor=actor, reader=reader, redo=True, reopen=stamp)
        with connect_pages_db(ws) as conn:
            write_lock(conn)
            result = _unkeep(conn, change["id"], stamp, reader)
            conn.commit()
    if not result.get("noop"):
        nudge(change["account"], ws, result["page_id"])
    return result


class _Decided(Exception):
    """A decision with nothing to do, the change read under the write lock
    in ``state``."""

    def __init__(self, state: str):
        super().__init__(state)
        self.state = state


def undo(ws: str, change: dict, *, actor: str, force: bool = False, redo: bool = False, reader: str = "",
         open_only: bool = False) -> dict:
    """Take ``change`` back (one ``find`` answered), or with ``redo`` put an
    undone one back, written as ``actor``: ``ai_revert.revert_change``'s
    answer with the change's ``state`` after it, undone or kept. A Reject
    (``open_only``) also answers the stamp it wrote. The change
    is read again under the revert's write lock, the revert planned from
    that copy and its new state written in the revert's transaction: a
    person's save that folded into their suggestion before is taken back
    with it, one after finds it decided and is a suggestion of its own.
    One that is so already (an undo of one undone, a redo of one that is
    not undone) answers ``noop`` and its state, nothing written. ``reader``:
    the account deciding, refused (``page_reading.PageReading``, 403) when
    the revert would write a page it set to Reading (``record_lock``).
    Raises ``ai_revert.RevertError`` when it cannot (409 with what forcing
    would do, 404 when what it changed, or the change, is gone). A file's
    change (``FILE``) is put back in the file (gamma/file_decisions.py
    ``revert``), never forced."""
    if change["kind"] == FILE:
        from . import file_decisions  # local: it builds on this module

        return file_decisions.revert(ws, change, redo=redo, reader=reader, open_only=open_only)
    return _revert_note(ws, change, actor=actor, reader=reader, force=force, redo=redo, open_only=open_only)


def _revert_note(ws: str, change: dict, *, actor: str, reader: str, redo: bool, force: bool = False,
                 open_only: bool = False, reopen: str | None = None) -> dict:
    """Undo or redo a note change. With ``reopen``, redo only the Reject
    bearing that stamp, leaving the row open."""
    fresh = {}

    def prepare(conn):
        row = conn.execute("SELECT kind, block_id, page_id, revert, kept_at, undone_at FROM agent_changes "
                           "WHERE id = ?", (change["id"],)).fetchone()
        if not row:
            raise ai_revert.RevertError(404, GONE)
        kind, block_id, fresh["page_id"], revert = row[0], row[1], row[2], json.loads(row[3])
        locked = page_reading.record_lock(conn, reader, kind, block_id, revert, page_id=row[2])
        if locked:
            raise page_reading.PageReading(locked, status=403)
        state = _state(row[5], row[4])
        if noop(state, redo) or (open_only and state != OPEN):
            raise _Decided(state)
        if reopen is not None:
            if row[4] or row[5] != reopen:
                raise _Decided(state)
            conn.execute("UPDATE agent_changes SET undone_at = '', kept_at = '' WHERE id = ?", (change["id"],))
        elif redo:
            conn.execute("UPDATE agent_changes SET undone_at = '', kept_at = ? WHERE id = ?",
                         (page_now(), change["id"]))
        else:
            stamp = page_now()
            conn.execute("UPDATE agent_changes SET undone_at = ? WHERE id = ?", (stamp, change["id"]))
            if open_only:
                fresh["stamp"] = stamp
        return kind, block_id, revert

    try:
        result = ai_revert.revert_change(ws, change["kind"], change["block_id"], change["revert"], force=force,
                                         redo=redo, actor=actor, prepare=prepare)
    except _Decided as decided:
        return {"page_id": fresh["page_id"], "noop": True, "state": decided.state}
    nudge(change.get("account") or "", ws, fresh["page_id"])
    if reopen is not None:
        return {"state": OPEN, "page_id": fresh["page_id"]}
    if "stamp" in fresh:
        result["stamp"] = fresh["stamp"]
    return {**result, "state": KEPT if redo else UNDONE}


def mark_history(ws: str, history) -> None:
    """Mark the replayed actions of a conversation's ``history`` that name a
    change of the journal by what was decided since, by anyone who may:
    ``reverted`` while it is undone, wherever it was undone (its row, the
    page, the dialog), so the model never builds on a change that is gone,
    in a chat another member started too. An action without a
    ``change_id``, or whose row is gone, keeps the mark the chat saved with
    it."""
    actions = [a for item in history or () if isinstance(item, dict)
               for a in item.get("actions") or () if isinstance(a, dict) and a.get("change_id")]
    if not actions:
        return
    found = states(ws, [a["change_id"] for a in actions[-MAX_IDS:]])
    for a in actions:
        state = found.get(a["change_id"])
        if state:
            a["reverted"] = state == UNDONE


def when(change: dict) -> str:
    """When a change was made, as its lines say it: ``2026-11-20 10:02 UTC``."""
    return change["at"][:16].replace("T", " ") + " UTC"
