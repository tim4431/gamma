"""The changes agents and people made, as a page's editors decide on them
and take them back (docs/dev/ai.md "Reviewing changes"): the
journal's (gamma/agent_changes.py) suggestions on a page, the states of a
reply's rows and one change read (``GET /ai/changes*``), a suggestion
accepted, rejected or reopened, a change undone or redone
(``POST /ai/changes*``), and a reply's
change taken back by the revert record its action keeps (``/ai/revert``,
gamma/ai_revert.py). A page's suggestions are its editors', whoever made
them: a member who may edit the workspace (``EDITING_ROLES``) reads and
decides every one from a signed-in session, but none whose decision would
write notes or a file they set to Reading (gamma/page_reading.py). A viewer and a
share link's view read none. Reading one change, accepting and reopening are a
session's; an integration token undoes and redoes only the changes made
for its own account, as its undo_change does."""

from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, ValidationInfo, field_validator

from .. import agent_changes, ai_revert, page_reading
from ..auth import TOKEN_REFUSAL, actor_of, is_token, require_ws
from ..db import connect_pages_db
from ..integrations import EDITING_ROLES
from .integrations import token_workspaces

router = APIRouter(prefix="/api", tags=["ai"])


class AIRevert(BaseModel):
    kind: Literal["edit", "create", "move", "delete", "props", "pages", "trash", "made"]
    block_id: str = Field(default="", max_length=64)  # "" for "pages": a page tool's record names its pages
    revert: dict   # the action's `revert`, as the tool recorded it
    force: bool = False
    redo: bool = False  # put a reverted change back


@router.post("/ai/revert")
def ai_revert_change(payload: AIRevert, request: Request):
    """Take back one change the agent made to the notes, the pages it
    renamed, moved or labelled (``kind: "pages"``), or a folder or label it
    deleted, or with ``redo`` put a reverted one back, from its row under
    the reply (gamma/ai_revert.py): ``{page_id, noop, kept?}``. 409
    ``{detail, conflict, preview?}`` when the note changed since —
    ``preview`` is what ``force`` would do — or can't go there, and 409
    ``conflict: "kept"`` (``preview.kept``) when every page of a page
    tool's change changed since; 404 when it is gone. A workspace
    editor's, like the chat's writes; the change is theirs to make by hand
    anyway, but not on a page they set to Reading: 403 ``page_reading``
    when the revert would write one (``page_reading.record_lock``, read
    under the write lock). Sync: it waits on the write lock."""
    ws = require_ws(request, write=True)
    user_id = request.state.user_id

    def prepare(conn):
        locked = page_reading.record_lock(conn, user_id, payload.kind, payload.block_id, payload.revert)
        if locked:
            raise page_reading.PageReading(locked, status=403)
        return payload.kind, payload.block_id, payload.revert

    try:
        return ai_revert.revert_change(ws, payload.kind, payload.block_id, payload.revert, force=payload.force,
                                       redo=payload.redo, actor=actor_of(request), prepare=prepare, sent=True)
    except ai_revert.RevertError as e:
        return JSONResponse(status_code=e.status, content=e.body())


def _edits(request: Request) -> bool:
    """Whether the member behind the request (``require_ws`` read its role)
    edits the workspace: who sees and decides its pages' suggestions."""
    return request.state.ws_role in EDITING_ROLES


@router.get("/ai/changes")
def ai_changes(request: Request, page_id: str = "", ids: str = "", folder_id: str = "", decided: int = 0):
    """The workspace's changes (gamma/agent_changes.py): with ``page_id``,
    the suggestions on that page, oldest first, whoever made them
    (``{changes, reopen: true}``, each ``open`` and naming its ``author``: what the page
    draws until someone accepts or rejects it), for a member who edits; []
    for a viewer and through a share link, whose view draws none.
    With ``folder_id``, a summary of open external edits in that work
    folder for its editors, oldest first; with ``decided=1`` too, each
    with its ``state`` and ``line`` (where a file's hunk starts, null for
    a note's), and after them the folder's external edits decided in the
    last ``KEEP_DAYS``, newest first, at most 200, each with its state and
    ``decided_at``, for *Review external changes…* to Undo or
    Redo (``agent_changes.external_in``). With
    ``ids`` (comma-separated), the states of those changes, for any member
    (``{states: {id: open|kept|undone}}``: a reply's rows, a shared chat's
    included)."""
    if request.query_params.get("share"):  # a share link's view draws no suggestion
        if page_id:
            return {"changes": [], "reopen": True}
        return {"changes": []} if folder_id else {"states": {}}
    ws = require_ws(request)
    if page_id:
        rows = agent_changes.suggested_on(ws, page_id) if _edits(request) else []
        return {"changes": agent_changes.wire_rows(rows), "reopen": True}
    if folder_id:
        _person_reviews(request)
        return {"changes": agent_changes.external_in(ws, folder_id, decided=bool(decided)) if _edits(request)
                else []}
    return {"states": agent_changes.states(ws, ids.split(","))}


def _person_reviews(request: Request) -> None:
    """Reading one change, accepting and reopening are the person's, from
    a signed-in session. An integration token gets 403."""
    if is_token(request):
        raise HTTPException(403, TOKEN_REFUSAL)
    if request.query_params.get("share"):
        raise HTTPException(403, "Only workspace members can review changes.")


def _readable(change: dict, user_id: str, ws: str) -> bool:
    """Whether ``user_id`` reads ``change`` in ``ws``: one made for the
    account, or one an MCP connection journaled before migration step 73
    named the account (``account`` ''), made by a connection of the
    account's that reads ``ws``, as its Changes in Settings list it."""
    if change["account"]:
        return change["account"] == user_id
    if not change["token_id"]:
        return False
    try:
        return ws in token_workspaces(user_id, change["token_id"])
    except HTTPException:  # a connection gone, or another account's
        return False


@router.get("/ai/changes/{change_id}")
def ai_change(change_id: str, request: Request):
    """One change in the request's workspace, for the page it landed on to
    show its diff (a reply's row, a connection's row in Settings):
    ``{change}``, with its state and author. Any change for a member who
    edits; the account's own for the others, one its connections made
    before the journal named accounts included (``_readable``). 404 for a
    change that is gone or not readable; 403 to an integration token."""
    ws = require_ws(request)
    _person_reviews(request)
    change = agent_changes.find(ws, change_id)
    if not change or not (_edits(request) or _readable(change, request.state.user_id, ws)):
        raise HTTPException(404, "No such change")
    return {"change": agent_changes.wire_rows([change])[0]}


class AIChangesMany(BaseModel):
    ids: list[str] = Field(min_length=1, max_length=agent_changes.MAX_IDS)


@router.post("/ai/changes/keep")
def ai_changes_keep(payload: AIChangesMany, request: Request):
    """Accept the suggestions among ``ids``, whoever made them (a page's or
    a reply's Accept all), as a member who edits: ``{kept, stamp?}``, the ids
    kept now and their stamp if any. One undone or kept already is not
    among them, nor one on a surface
    the caller set to Reading, which stays a suggestion."""
    ws = require_ws(request, write=True)
    _person_reviews(request)
    kept, stamp = agent_changes.keep(ws, payload.ids, by=request.state.user_id)
    return {"kept": kept, "stamp": stamp} if kept else {"kept": []}


class AIChangeDecision(BaseModel):
    decision: Literal["keep", "undo", "redo", "reopen"]
    open_only: bool = False  # Reject a suggestion only if it is still open.
    force: bool = False
    stamp: str | None = Field(default=None, validate_default=True)

    @field_validator("stamp", mode="before")
    @classmethod
    def _decision_stamp(cls, stamp, info: ValidationInfo):
        if info.data.get("decision") != "reopen":
            return None
        if not isinstance(stamp, str):
            raise ValueError("Reopening a suggestion needs its decision stamp.")
        return stamp


# After keep, whose path this one's matches too.
@router.post("/ai/changes/{change_id}")
def ai_change_decide(change_id: str, payload: AIChangeDecision, request: Request):
    """Accept (``keep``), reject or undo (``undo``), redo or reopen one change,
    whoever made it, from where it landed, its row in the chat or the
    dialog, as a member who edits: ``{state, page_id, noop?, stamp?}``. An
    Accept or Reject that decided a suggestion answers its stamp, even
    when the revert wrote nothing (``noop``). Reopen takes back only the
    decision bearing that stamp, never forced. A decision with nothing to
    do answers the current state with ``noop`` alone. Undo and redo are
    ``/ai/revert``'s, with its 409s (what ``force`` would do) and 404; 404
    too for a change that is gone. 403 ``page_reading``
    (page_reading.PageReading) on a surface the caller set to Reading, and for
    an undo or a redo that would write one (a move's other page). Accept
    and reopen are the person's: 403 to an integration token, which undoes and
    redoes only the changes made for its account (404 for another's), and
    none of a file's (``agent_changes.FILE``), whose undo and redo write the
    file (gamma/file_changes.py ``revert``: its 409s carry a
    conflict that cannot be forced)."""
    ws = require_ws(request, write=True)
    if payload.decision in ("keep", "reopen"):
        _person_reviews(request)
    user_id = request.state.user_id
    change = agent_changes.find(ws, change_id)
    if not change or (is_token(request) and change["account"] != user_id):
        raise HTTPException(404, "No such change")
    if change["kind"] == agent_changes.FILE:
        _person_reviews(request)
    if payload.decision != "keep":
        try:
            if payload.decision == "reopen":
                return agent_changes.reopen(ws, change, stamp=payload.stamp, actor=actor_of(request), reader=user_id)
            return agent_changes.undo(ws, change, actor=actor_of(request), force=payload.force,
                                      redo=payload.decision == "redo", reader=user_id, open_only=payload.open_only)
        except ai_revert.RevertError as e:
            return JSONResponse(status_code=e.status, content=e.body())
    surface = page_reading.surface_of(change["kind"])
    with connect_pages_db(ws) as conn:
        if page_reading.reading(conn, user_id, change["page_id"], surface=surface):
            raise page_reading.PageReading(change["page_id"], status=403, surface=surface)
    kept, stamp = agent_changes.keep(ws, [change_id], by=user_id)
    if kept:
        return {"state": agent_changes.KEPT, "page_id": change["page_id"], "stamp": stamp}
    # undone or kept already, perhaps in another tab a moment ago: the journal's state as it is now
    state = agent_changes.states(ws, [change_id]).get(change_id, change["state"])
    return {"state": state, "page_id": change["page_id"], "noop": True}
