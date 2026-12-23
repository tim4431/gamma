"""A server operator installs trusted code. An account can only configure
the packages the server has already discovered."""

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, Field

from .. import jobs
from ..auth import require_personal_user_id
from ..db import connect_users_db
from ..extensions import runner, store

router = APIRouter(prefix="/api/extensions", tags=["extensions"])


def _owner(request):
    owner = require_personal_user_id(request, "Extensions require a personal account.")
    if "share" in request.query_params:
        raise HTTPException(403, "Extensions aren't available through shared links.")
    return owner


def _installed(request, key, *, active=True):
    owner = _owner(request)
    extension = request.app.state.extensions.installed.get(key)
    if not extension:
        raise HTTPException(404, "This extension is not installed on this server.")
    account = store.get(owner, key)
    if active and not account.enabled:
        raise HTTPException(403, "Enable this extension in Settings first.")
    return extension, account


def _check(account, revision):
    if account.revision != revision:
        raise HTTPException(409, "Extension settings changed. Reopen the extension and try again.")


@router.get("")
def catalog(request: Request):
    return {"extensions": store.catalog(_owner(request), request.app.state.extensions)}


@router.get("/{key}")
def view(key: str, request: Request):
    extension, account = _installed(request, key)
    return store.view(account, extension)


@router.get("/{key}/assets/{asset}")
def asset(key: str, asset: str, request: Request, build: str):
    extension, _ = _installed(request, key)
    if asset not in extension.assets or build != extension.manifest["build"]:
        raise HTTPException(404, "This extension changed. Reload Gamma.")
    return Response(extension.assets[asset], media_type="text/javascript" if asset == "ui.js" else "text/css",
                    headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"})


class Revision(BaseModel):
    revision: str = Field(max_length=32)


class Configuration(Revision):
    enabled: bool = Field(strict=True)
    settings: dict | None = None
    zone: str | None = Field(default=None, max_length=100)
    schedules: dict[str, str] | None = None


@router.put("/{key}")
def configure(key: str, payload: Configuration, request: Request):
    extension, account = _installed(request, key, active=False)
    _check(account, payload.revision)
    try:
        store.save(extension, account, enabled=payload.enabled, settings=payload.settings,
                   zone=payload.zone, schedules=payload.schedules)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    return {"extensions": store.catalog(account.owner, request.app.state.extensions)}


@router.delete("/{key}")
def forget(key: str, payload: Revision, request: Request):
    account = store.get(_owner(request), key)
    _check(account, payload.revision)
    if account.enabled and key in request.app.state.extensions.installed:
        raise HTTPException(409, "Disable the extension before clearing its data.")
    store.forget(account)
    return {"extensions": store.catalog(account.owner, request.app.state.extensions)}


class Invocation(Revision):
    args: dict = Field(default_factory=dict)


@router.post("/{key}/actions/{name}")
def invoke(key: str, name: str, payload: Invocation, request: Request):
    extension, account = _installed(request, key)
    _check(account, payload.revision)
    action = extension.action(name)
    if not action:
        raise HTTPException(404, "This action is not installed.")
    try:
        store.encoded(payload.args, store.MAX_VALUE)
        if action["background"]:
            job = runner.start(extension, account, action, payload.args)
            return {"job": job["id"]}
        return {"result": runner.invoke(extension, account, name, payload.args)}
    except jobs.Cancelled as exc:
        raise HTTPException(409, "Extension settings changed. Reopen the extension and try again.") from exc
    except store.Conflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.get("/{key}/storage")
def read(key: str, request: Request, name: str | None = None):
    _, account = _installed(request, key)
    if name is None:
        return {"entries": store.entries(account)}
    try:
        return {"value": store.Storage(account)[name]}
    except KeyError:
        return {}
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


class Write(Revision):
    version: int = Field(ge=0)
    set: dict = Field(default_factory=dict)
    delete: list[str] = Field(default_factory=list)


@router.patch("/{key}/storage")
def write(key: str, payload: Write, request: Request):
    _, account = _installed(request, key)
    _check(account, payload.revision)
    if payload.version != account.storage_version:
        raise HTTPException(409, "Extension data changed. Reload the extension and try again.")
    storage = store.Storage(account)
    try:
        for name, value in payload.set.items():
            storage[name] = value
        for name in payload.delete:
            storage.discard(name)
        with connect_users_db() as conn:
            return {"version": storage.commit(conn)}
    except store.Conflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
