"""A work folder's text file, read in place or stored on this server.
The hash of the bytes read is the revision a save must name. A keeper
can name the save's log batch to recover a lost answer. See
docs/dev/work_folders.md "Editing a text file"."""

import base64
from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from .. import agent_changes, file_changes, file_hunks, folder_links, page_reading, text_editor
from ..auth import DISK_CLIENT, TOKEN_REFUSAL, is_token, require_ws, writer_client

router = APIRouter(prefix="/api/pages", tags=["pages"])


class FileText(BaseModel):
    hash: str = Field(max_length=64)
    # A separate request cap leaves room for the editor's 400 too_large.
    text: str | None = Field(default=None, max_length=4 << 20)
    data_b64: str | None = Field(default=None, max_length=4 << 20)
    review: Literal["off", "reviewing", "always"] = "off"
    conflict: bool = False
    token: str = Field("", max_length=64)


def _editor(request: Request) -> tuple[str, str, bool]:
    """Workspace, account and whether the request is a vault's. The
    service checks the keeper against the page's folder."""
    if request.query_params.get("share") or request.state.is_guest:
        raise HTTPException(403, "Only workspace editors can edit source files.")
    disk = writer_client(request) == DISK_CLIENT
    if is_token(request) and not disk:
        raise HTTPException(403, TOKEN_REFUSAL)
    return require_ws(request, write=True), request.state.user_id, disk


def _answer(action):
    try:
        result = action()
    except file_changes.Refused as e:
        return JSONResponse(e.body(), status_code=e.status)
    except text_editor.NotEditable as e:
        return JSONResponse({"detail": e.detail, "reason": e.reason}, status_code=400)
    except page_reading.PageReading as e:
        return JSONResponse({"detail": e.detail, "error": "page_reading", "page_id": e.page_id,
                             "conflict": "reading"}, status_code=e.status_code, headers=e.headers)
    except folder_links.LinkError as e:
        raise HTTPException(404, str(e)) from e
    if result is None:
        raise HTTPException(404, "This page has no text file of a work folder here.")
    return result


@router.get("/{page_id}/text")
def page_text(page_id: str, request: Request):
    """The complete text, its hash and whether the folder allows editing."""
    ws, _, disk = _editor(request)
    return _answer(lambda: text_editor.read_text(ws, page_id, disk=disk))


@router.put("/{page_id}/text")
def write_page_text(page_id: str, payload: FileText, request: Request):
    """Replace the version named by hash. Only the vault chooses the review
    policy or supplies exact bytes. A conflict is always a new suggestion."""
    ws, account, disk = _editor(request)
    text = payload.text
    if disk:
        if payload.conflict and payload.review != "always":
            raise HTTPException(400, "A conflict must be sent for review.")
        reviewing = payload.review == "always" or (
            payload.review == "reviewing" and agent_changes.reviewing(account, surface="file"))
        by = file_hunks.Author.external(reviewing, conflict=payload.conflict)
        if payload.data_b64 is not None:
            try:
                text = base64.b64decode(payload.data_b64, validate=True)
            except ValueError as e:
                raise HTTPException(400, "Invalid base64 file data.") from e
    else:
        by = file_hunks.Author.person(account, agent_changes.reviewing(account, surface="file"))
    if text is None:
        raise HTTPException(400, "The file's text is required.")
    return _answer(lambda: text_editor.write_text(ws, page_id, text, payload.hash, account=account, by=by,
                                                 batch_id=payload.token if disk else ""))
