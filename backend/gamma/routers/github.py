"""Session-only GitHub work folders. Only owners use a repository token.
Editors use the ordinary page text API and can download the saved project.
"""

import base64
import zipfile
from contextlib import contextmanager
from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute
from pydantic import BaseModel, Field, SecretStr

from .. import ops, storage
from ..auth import require_personal_user_id, require_ws, ws_role
from ..downloads import TempFileResponse, temp_file
from ..github_sync import project, references, sync
from ..github_sync.remote import MAX_FILE, MAX_PROJECT, GitHub, Problem


class _GitHubRoute(APIRoute):
    """Validation failures can include raw request fields, even secrets."""

    def get_route_handler(self):
        handle = super().get_route_handler()

        async def checked(request):
            try:
                return await handle(request)
            except RequestValidationError:
                raise HTTPException(422, "Check the GitHub request fields and file sizes.") from None

        return checked


router = APIRouter(prefix="/api/github", tags=["GitHub"], route_class=_GitHubRoute)


@contextmanager
def _project(request, folder="", *, manage=True, lock=True):
    if request.query_params.get("share"):
        raise HTTPException(403, "GitHub is unavailable through share links.")
    actor = require_personal_user_id(request, "Sign in to connect a GitHub repository.")
    ws = require_ws(request, write=True)
    try:
        if manage:
            project.require_owner(ws, actor)
        if folder and lock:
            with project.syncing(ws, folder):
                yield ws, actor, project.read(ws, folder)
        else:
            yield ws, actor, project.read(ws, folder) if folder else None
    except Problem as e:
        raise HTTPException(e.status, str(e)) from None
    except ops.OpError as e:
        raise HTTPException(e.status, e.detail) from None


def _status(request, ws, actor, work):
    owner = ws_role(request) == "owner"
    return {**sync.status(work), "owner": owner, "connected": owner and bool(work.link.credential(ws, actor))}


class Token(BaseModel):
    token: SecretStr = SecretStr("")

    def value(self):
        return self.token.get_secret_value().strip()


class Source(Token):
    repo: str = Field(max_length=256)
    branch: str = Field("", max_length=255)
    directory: str = Field("", max_length=512)


class Connect(Source):
    head: str
    repo_id: int


@router.post("/preview")
def preview(payload: Source, request: Request):
    with _project(request):
        client, identity, branch, snap = sync.inspect(payload.repo, payload.branch, payload.directory, payload.value())
        return {"repo": client.repo, "repo_id": identity, "branch": branch, "head": snap.head, "size": snap.size,
                "files": sorted(snap.files), "skipped": snap.skipped}


@router.post("/folders")
def connect(payload: Connect, request: Request):
    with _project(request) as (ws, actor, _):
        work = sync.connect(ws, actor, token=payload.value(), **payload.model_dump(exclude={"token"}))
        return _status(request, ws, actor, work)


@router.get("/folders/{folder}")
def status(folder: str, request: Request, since: str = ""):
    with _project(request, folder, manage=False, lock=False) as (ws, actor, work):
        if since and work.revision() == since:
            return {"unchanged": True}
        return _status(request, ws, actor, work)


@router.get("/folders/{folder}/references")
def references_for(folder: str, request: Request):
    with _project(request, folder, manage=False, lock=False) as (ws, _, work):
        return references.references(ws, work)


@router.put("/folders/{folder}/token")
def authorize(folder: str, payload: Token, request: Request):
    with _project(request, folder) as (ws, actor, work):
        link, token = work.link, payload.value()
        if token:
            client = GitHub(link.repo, token, link.directory)
            if client.info()[0] != link.repo_id:
                raise Problem("This repository has changed identity.", 409)
            client.head(link.branch)
        link.authorize(ws, actor, token)
        return _status(request, ws, actor, work)


@router.post("/folders/{folder}/head")
def head(folder: str, request: Request):
    """A visible editor can signal incoming work without fetching any content."""
    with _project(request, folder, lock=False) as (ws, actor, work):
        client = work.link.remote(ws, actor)
        return {"head": client.head(work.link.branch)}


@router.post("/folders/{folder}/check")
def check(folder: str, request: Request):
    with _project(request, folder, lock=False) as (ws, actor, work):
        plan = sync.plan(ws, work, work.link.remote(ws, actor))
        return {**_status(request, ws, actor, work), **plan.preview()}


class Version(BaseModel):
    revision: str


class Diff(Version):
    path: str
    remote: str = ""


Side = Literal["local", "remote"]


class Pull(Version):
    remote: str = Field(min_length=40, max_length=40)
    choices: dict[str, Side | list[Side]] = Field(default_factory=dict)


class Push(Version):
    message: str = Field(min_length=1, max_length=4096)
    paths: list[str] = Field(min_length=1, max_length=1000)


@router.post("/folders/{folder}/diff")
def diff(folder: str, payload: Diff, request: Request):
    with _project(request, folder, lock=False) as (ws, actor, work):
        work.check(payload.revision)
        return sync.diff(ws, work, work.link.remote(ws, actor), payload.path, payload.remote)


@router.post("/folders/{folder}/pull")
def pull(folder: str, payload: Pull, request: Request):
    with _project(request, folder) as (ws, actor, work):
        work.check(payload.revision)
        link, updates, moves = sync.prepare_pull(ws, work, work.link.remote(ws, actor), payload.remote, payload.choices)
        if link.head != work.link.head:
            work = project.install(ws, actor, work, link, updates, moves=moves)
        return _status(request, ws, actor, work)


@router.post("/folders/{folder}/push")
def push(folder: str, payload: Push, request: Request):
    with _project(request, folder) as (ws, actor, work):
        work.check(payload.revision)
        updated = sync.push(ws, actor, work, work.link.remote(ws, actor), payload.message, payload.paths)
        return _status(request, ws, actor, updated)


class Edit(Version):
    action: Literal["add", "rename", "delete"]
    path: str = Field(min_length=1, max_length=512)
    target: str = Field("", max_length=512)
    data: str = Field("", max_length=4 * ((MAX_FILE + 2) // 3))


@router.post("/folders/{folder}/files")
def edit(folder: str, payload: Edit, request: Request):
    with _project(request, folder) as (ws, actor, work):
        work.check(payload.revision)
        data, rename = None, ""
        if payload.action == "add":
            try:
                data = base64.b64decode(payload.data, validate=True)
            except ValueError:
                raise Problem("Invalid file data.") from None
        if payload.action == "rename":
            rename = payload.target
            if not rename:
                raise Problem("Enter a new path.")
        updated = sync.edit(ws, actor, work, payload.path, data=data, rename=rename)
        return _status(request, ws, actor, updated)


@router.post("/folders/{folder}/archive")
def archive(folder: str, request: Request):
    """Portable source backup. Only the working files at their saved
    hashes, without sync metadata or GitHub access."""
    with _project(request, folder, manage=False, lock=False) as (ws, _, work):
        name = work.link.repo.split("/")[-1] + ".zip"
        with temp_file(".zip") as tmp:
            with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED, compresslevel=3) as out:
                size = 0
                for path, file in sorted(work.files.items()):
                    data = file.read(ws)
                    size += len(data)
                    if size > MAX_PROJECT:
                        raise Problem("The project is too large to download.", 413)
                    out.writestr(path, data)
            return TempFileResponse(tmp, media_type="application/zip",
                                    headers={"Content-Disposition": storage.attachment_disposition(name),
                                             "Cache-Control": "private, no-store"})
