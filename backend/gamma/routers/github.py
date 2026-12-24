"""Session-only GitHub routes. A person connects their GitHub account
once (``/account``) and picks repositories from it. Only a workspace's
owners sync its folders, each through their own connection or a token they
keep for one folder. Editors use the ordinary page text API and can
download the saved project.
"""

import base64
import zipfile
from contextlib import contextmanager
from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute
from pydantic import BaseModel, Field, SecretStr

from .. import ops, ratelimit, storage
from ..auth import require_personal_user_id, require_ws, ws_role
from ..downloads import TempFileResponse, temp_file
from ..github_sync import account, project, references, sync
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
def _person(request):
    """The signed-in account, for what is theirs in every workspace."""
    if request.query_params.get("share"):
        raise HTTPException(403, "GitHub is unavailable through share links.")
    actor = require_personal_user_id(request, "Sign in to connect a GitHub repository.")
    try:
        yield actor
    except Problem as e:
        raise HTTPException(e.status, str(e)) from None
    except ops.OpError as e:
        raise HTTPException(e.status, e.detail) from None


@contextmanager
def _project(request, folder="", *, manage=True, lock=True):
    with _person(request) as actor:
        ws = require_ws(request, write=True)
        if manage:
            project.require_owner(ws, actor)
        if folder and lock:
            with project.syncing(ws, folder):
                yield ws, actor, project.read(ws, folder)
        else:
            yield ws, actor, project.read(ws, folder) if folder else None


def _status(request, ws, actor, work):
    """``access``: what this owner's requests to GitHub go through, their
    token for this ``folder`` or their connected ``account``."""
    owner, access = ws_role(request) == "owner", ""
    if owner:
        access = "folder" if work.link.credential(ws, actor) else "account" if account.connected(actor) else ""
    return {**sync.status(work), "owner": owner, "access": access}


def _limit_sign_in(actor):
    ratelimit.check("github-connect:" + actor, 20, 600)


class Token(BaseModel):
    token: SecretStr = SecretStr("")

    def value(self):
        return self.token.get_secret_value().strip()


class Repository(Token):
    """``token``: for this repository alone, instead of the account's
    connection."""
    repo: str = Field(max_length=256)

    def access(self, actor):
        return self.value() or account.token(actor)


class Source(Repository):
    branch: str = Field("", max_length=255)
    directory: str = Field("", max_length=512)


class Connect(Source):
    head: str
    repo_id: int


@router.get("/account")
def connection(request: Request):
    with _person(request) as actor:
        return account.status(actor)


@router.put("/account")
def connect_token(payload: Token, request: Request):
    with _person(request) as actor:
        _limit_sign_in(actor)
        return account.connect_token(actor, payload.value())


@router.delete("/account")
def disconnect(request: Request):
    with _person(request) as actor:
        return account.disconnect(actor)


@router.post("/account/connect")
def start_sign_in(request: Request):
    with _person(request) as actor:
        _limit_sign_in(actor)
        return account.start(actor)


@router.delete("/account/connect")
def cancel_sign_in(request: Request):
    with _person(request) as actor:
        return account.cancel(actor)


@router.post("/account/poll")
def poll_sign_in(request: Request):
    with _person(request) as actor:
        return account.poll(actor)


@router.get("/repositories")
def repositories(request: Request):
    with _person(request) as actor:
        return account.repositories(actor)


def _branches(client):
    names, more = client.branches()
    return {"branches": names, "more": more}


@router.post("/branches")
def branches(payload: Repository, request: Request):
    with _person(request) as actor:
        return _branches(GitHub(payload.repo, payload.access(actor)))


@router.post("/preview")
def preview(payload: Source, request: Request):
    with _project(request) as (_, actor, _work):
        client, identity, branch, snap = sync.inspect(payload.repo, payload.branch, payload.directory,
                                                      payload.access(actor))
        return {"repo": client.repo, "repo_id": identity, "branch": branch, "head": snap.head, "size": snap.size,
                "files": sorted(snap.files), "skipped": snap.skipped}


@router.post("/folders")
def connect(payload: Connect, request: Request):
    with _project(request) as (ws, actor, _):
        work = sync.connect(ws, actor, token=payload.access(actor), keep=bool(payload.value()),
                            **payload.model_dump(exclude={"token"}))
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
        token = payload.value()
        if token:
            work.link.client(token).info()
        work.link.authorize(ws, actor, token)
        return _status(request, ws, actor, work)


@router.get("/folders/{folder}/branches")
def folder_branches(folder: str, request: Request):
    with _project(request, folder, lock=False) as (ws, actor, work):
        return _branches(work.link.remote(ws, actor))


class Reviewed(BaseModel):
    """What the person was shown: the link as ``status`` gave it (``base``)
    and the hashes of the files the action touches."""
    base: str
    hashes: dict[str, str] = Field(default_factory=dict, max_length=2000)


class Branch(Reviewed):
    branch: str = Field(max_length=255)


@router.put("/folders/{folder}/branch")
def switch_branch(folder: str, payload: Branch, request: Request):
    with _project(request, folder) as (ws, actor, work):
        work.check(payload.base, {}, ())
        work = sync.switch_branch(ws, work, work.link.remote(ws, actor), payload.branch)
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
        work, plan = sync.check(ws, work, work.link.remote(ws, actor))
        return {**_status(request, ws, actor, work), **plan.preview()}


class Diff(Reviewed):
    path: str
    remote: str = ""


Side = Literal["local", "remote"]


class Pull(Reviewed):
    remote: str = Field(min_length=40, max_length=40)
    choices: dict[str, Side | list[Side]] = Field(default_factory=dict)


class Push(Reviewed):
    message: str = Field(min_length=1, max_length=4096)
    paths: list[str] = Field(min_length=1, max_length=1000)


@router.post("/folders/{folder}/diff")
def diff(folder: str, payload: Diff, request: Request):
    with _project(request, folder, lock=False) as (ws, actor, work):
        work.check(payload.base, payload.hashes, [payload.path])
        return sync.diff(ws, work, work.link.remote(ws, actor), payload.path, payload.remote)


@router.post("/folders/{folder}/pull")
def pull(folder: str, payload: Pull, request: Request):
    with _project(request, folder) as (ws, actor, work):
        work.check(payload.base, {}, ())  # its files once the plan names them
        link, updates, moves = sync.prepare_pull(ws, work, work.link.remote(ws, actor), payload.remote,
                                                 payload.choices, payload.hashes)
        if link.head != work.link.head:
            work = project.install(ws, actor, work, link, updates, moves=moves)
        return _status(request, ws, actor, work)


@router.post("/folders/{folder}/push")
def push(folder: str, payload: Push, request: Request):
    with _project(request, folder) as (ws, actor, work):
        work.check(payload.base, payload.hashes, payload.paths)
        updated = sync.push(ws, actor, work, work.link.remote(ws, actor), payload.message, payload.paths)
        return _status(request, ws, actor, updated)


class Edit(Reviewed):
    action: Literal["add", "rename", "delete"]
    path: str = Field(min_length=1, max_length=512)
    target: str = Field("", max_length=512)
    data: str = Field("", max_length=4 * ((MAX_FILE + 2) // 3))


@router.post("/folders/{folder}/files")
def edit(folder: str, payload: Edit, request: Request):
    with _project(request, folder) as (ws, actor, work):
        work.check(payload.base, payload.hashes, () if payload.action == "add" else [payload.path])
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
