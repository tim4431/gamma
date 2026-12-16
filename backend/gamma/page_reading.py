"""Reading for one account on one page (docs/dev/ai.md "Reading a page").
The notes and annotations (``page_reading``) and the source file's bytes
(``file_reading``) are locked independently. A decision follows the kind
of change. Agent tools write notes only and check on each call so a
switch mid-reply stops the next write. Commenting, filing, collaborators'
edits and the machines' writes (vault, mirror, background jobs) go on.
"""

from typing import Literal

from fastapi import HTTPException

from . import collab
from .blocks_store import page_descendants, page_root_id
from .db import connect_pages_db, page_now

Surface = Literal["notes", "file"]
_TABLES = {"notes": "page_reading", "file": "file_reading"}

# What an agent's refused call reads, starting ``error:`` so its chip is an
# error and MCP answers isError (ai_tools.registry ``settled_action`` marks
# the chip ``reading`` by the prefix).
READING_PREFIX = "error: the user set this page to Reading"
_REFUSAL = (READING_PREFIX + " (“{title}”) in Gamma, so nothing on it can be changed: not its notes, its PDF, its "
            "drawings, text boxes, pictures, pages of paper or its title. Do not change it another way. Commenting on "
            "the page or on a note still works. Say what you would have changed, and that they can switch the page "
            "back to Editing or Reviewing in its header.")
# The web app learns which surface is locked from a refusal's headers
# (frontend shared/lib/utils.js). The page id alone means notes.
HEADER = "X-Gamma-Page-Reading"
SURFACE_HEADER = "X-Gamma-Reading-Surface"
DETAIL = {"notes": "You set this page to Reading.", "file": "You set this file to Reading."}


class PageReading(HTTPException):
    """A person's write to a page they set to Reading: 423 by default (an op
    batch, the Connector's append, an import), 403 for a decision on a
    suggestion, an undo or a redo.
    The app's handler answers ``{detail, error: "page_reading", page_id}``
    with the page id header and, for file writes, the surface header."""

    def __init__(self, page_id: str, status: int = 423, *, surface: Surface = "notes"):
        headers = {HEADER: page_id}
        if surface == "file":
            headers[SURFACE_HEADER] = surface
        super().__init__(status_code=status, detail=DETAIL[surface], headers=headers)
        self.page_id = page_id


def reading(conn, account: str, page_id: str, surface: Surface = "notes") -> bool:
    """Whether ``account`` (users.id) set this surface to Reading, on the
    workspace's pages.db ``conn``."""
    return bool(account and page_id) and conn.execute(
        f"SELECT 1 FROM {_TABLES[surface]} WHERE user_id = ? AND page_id = ?",
        (account, page_id)).fetchone() is not None


def refusal(conn, account: str, page_id: str, title: str = "") -> str:
    """What an agent of ``account`` reads for a call that would change a
    page the account set to Reading, "" when it may: the page named by
    ``title``, else by its stored title."""
    if not reading(conn, account, page_id):
        return ""
    if not title:
        row = conn.execute("SELECT content FROM unified_blocks WHERE id = ?", (page_id,)).fetchone()
        title = (row[0] if row else "") or "Untitled"
    return _REFUSAL.format(title=title)


def _page_of(conn, block_id) -> str | None:
    return page_root_id(conn, block_id) if isinstance(block_id, str) and block_id else None


def _written(conn, kind: str, block_id: str, revert: dict) -> list:
    """The pages taking back or putting back a recorded change of ``kind``
    (gamma/ai_revert.py) writes: the page its block is on now, else the
    one its record puts it back on (a new block's parent, a deletion's
    first block's), and for a move both the page it left and the one it
    went to, a revert putting it back on the one and a redo on the other;
    for a page tool's record the pages it made, deleted or restored, with
    the pages inside them, and the ones it renamed (its filing aside,
    which Reading leaves free)."""
    pages = [_page_of(conn, block_id)]
    if kind == "move":
        pages += [_page_of(conn, revert.get("parent")), _page_of(conn, revert.get("to_parent"))]
    elif kind in ("create", "delete"):
        rows = revert.get("blocks")
        first = rows[0] if isinstance(rows, list) and rows and isinstance(rows[0], list) else []
        pages += [_page_of(conn, revert.get("parent")), _page_of(conn, first[1] if len(first) > 1 else None)]
    elif kind in ("made", "trash"):
        named = [revert.get("made")] + [page for key in ("trash", "restore") if isinstance(revert.get(key), list)
                                        for page in revert[key]]
        for page in named:
            if isinstance(page, str):
                pages += [page, *page_descendants(conn, page)]
    elif kind == "pages" and isinstance(revert.get("pages"), list):
        pages += [item[0] for item in revert["pages"] if isinstance(item, list) and len(item) > 1
                  and item[1] == "title"]
    return pages


def surface_of(kind: str) -> Surface:
    """Only a file hunk changes the source file. Annotations on it are notes."""
    return "file" if kind == "file" else "notes"


def record_lock(conn, account: str, kind: str, block_id: str, revert: dict, *, page_id: str = "") -> str:
    """The first page ``account`` set to Reading among those a revert or a
    redo of a recorded change writes (``_written``), ``page_id`` first (the
    page a journaled change is drawn on, which decides none there); ""
    when there is none: what refuses an undo, a redo or a reply's revert
    (``PageReading``, 403) and an agent's ``undo_change`` (``refusal``)."""
    if not account:
        return ""
    written = _written(conn, kind, block_id, revert if isinstance(revert, dict) else {})
    for page in dict.fromkeys(p for p in [page_id, *written] if isinstance(p, str) and p):
        if reading(conn, account, page, surface=surface_of(kind)):
            return page
    return ""


def pages(ws: str, account: str, surface: Surface = "notes") -> list[str]:
    """The pages of ``ws`` with this surface set to Reading, oldest first."""
    if not account:
        return []
    with connect_pages_db(ws) as conn:
        return [r[0] for r in conn.execute(f"SELECT page_id FROM {_TABLES[surface]} WHERE user_id = ? ORDER BY at",
                                           (account,))]


def set_reading(ws: str, account: str, page_id: str, on: bool, surface: Surface = "notes") -> None:
    """Set this surface to Reading for the account, or lift it (``on`` false),
    and tell the account's open tabs."""
    table = _TABLES[surface]
    with connect_pages_db(ws) as conn:
        if on:
            conn.execute(f"INSERT OR IGNORE INTO {table} (user_id, page_id, at) VALUES (?, ?, ?)",
                         (account, page_id, page_now()))
        else:
            conn.execute(f"DELETE FROM {table} WHERE user_id = ? AND page_id = ?", (account, page_id))
        conn.commit()
    collab.publish_account(account, {"t": "reading", "ws": ws, "page_id": page_id, "on": on, "surface": surface})
