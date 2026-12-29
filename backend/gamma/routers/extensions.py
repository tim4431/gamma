"""Server-wide package management and per-account activation."""

from contextlib import contextmanager

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, Field, StrictBool

from .. import jobs
from ..ai_settings import offered_models
from ..auth import require_admin, require_personal_user_id
from ..db import connect_users_db
from ..extensions import market, readme, runner, store
from ..logbuf import log

router = APIRouter(prefix="/api/extensions", tags=["extensions"])


def _owner(request):
    owner = require_personal_user_id(request, "Extensions require a personal account.")
    if "share" in request.query_params:
        raise HTTPException(403, "Extensions aren't available through shared links.")
    return owner


def _installed(request, key, *, active=True):
    owner = _owner(request)
    registry = request.app.state.extensions
    with registry.lock:
        extension = registry.installed.get(key)
        if not extension:
            raise HTTPException(404, "This extension is not installed on this server.")
        account = store.get(owner, key)
    if active and not account.enabled:
        raise HTTPException(403, "Enable this extension in Settings first.")
    return extension, account


def _check(account, revision):
    """A 409 ``store.Changed``, which says what changed in a word beside the
    sentence (``{"detail", "kind"}``, app.py), for a package's page to test."""
    if account.revision != revision:
        raise store.Changed("settings", store.STALE)


@router.get("")
def catalog(request: Request):
    return {"extensions": store.catalog(_owner(request), request.app.state.extensions)}


@router.get("/market/catalog")
def listings(request: Request):
    _owner(request)
    return market.catalog(request.app.state.extensions, request.state.is_admin)


def _acting(request, *, admin):
    """The account behind a change, on a request that names it: another site
    cannot send that header."""
    owner = _owner(request)
    user = require_admin(request) if admin else request.state.user
    if request.headers.get("x-gamma-user") != user:
        raise HTTPException(403, "Reload Gamma and try again.")
    return owner


def _manage(request, action):
    owner = _acting(request, admin=True)
    if market.access() != "manage":
        raise HTTPException(403, "Installing extensions is unavailable on this server.")
    registry = request.app.state.extensions
    try:
        return action(registry, owner) or {"extensions": store.catalog(owner, registry)}
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except OSError as exc:
        log.exception("[extensions] cannot read or write a package")
        raise HTTPException(500, "Cannot read or write the extension folder. Check the server log.") from exc


class Refresh(BaseModel):
    ifStale: bool = Field(default=False, strict=True)


@router.post("/market/refresh")
def refresh(request: Request, payload: Refresh | None = None):
    """Opening the marketplace brings an old directory up to date for
    everybody. Asking for it, and for updates on GitHub, is an admin's."""
    asked = not (payload and payload.ifStale)
    _acting(request, admin=asked)
    if asked and market.access() == "restricted":
        raise HTTPException(403, "The extension directory is unavailable on this server.")
    registry = request.app.state.extensions
    market.refresh(registry, force=asked)
    return market.catalog(registry, request.state.is_admin)


@router.get("/market/readme")
def document(id: str, request: Request):
    _owner(request)
    return readme.document(request.app.state.extensions, id)


@router.get("/market/media")
def picture(id: str, path: str, build: str, request: Request):
    _owner(request)
    data, kind = readme.picture(request.app.state.extensions, id, path, build)
    # A build never changes. The file is a stranger's, so nothing in it runs
    # even when a browser opens the address itself.
    return Response(data, media_type=kind, headers={
        "Cache-Control": "private, max-age=86400", "Content-Disposition": "inline",
        "Content-Security-Policy": "default-src 'none'; sandbox", "X-Content-Type-Options": "nosniff"})


class Check(BaseModel):
    repository: str = Field(max_length=200)
    ref: str = Field(default="", max_length=255)
    expectedId: str = Field(default="", max_length=64)
    commit: str = Field(default="", pattern=r"^([0-9a-f]{40})?$")


@router.post("/market/preview")
def preview(payload: Check, request: Request):
    return _manage(request, lambda registry, owner: market.preview(
        registry, owner, payload.repository, payload.ref, payload.expectedId, payload.commit))


class Confirmation(BaseModel):
    token: str = Field(max_length=64)


@router.post("/market/install")
def install(payload: Confirmation, request: Request):
    return _manage(request, lambda registry, owner: market.install(registry, owner, payload.token))


class Removal(BaseModel):
    id: str = Field(max_length=64)
    commit: str = Field(max_length=40)


@router.post("/market/remove")
def remove(payload: Removal, request: Request):
    return _manage(request, lambda registry, _: market.remove(registry, payload.id, payload.commit))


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
    build: str | None = Field(default=None, max_length=64)
    enabled: bool = Field(strict=True)
    settings: dict | None = None
    zone: str | None = Field(default=None, max_length=100)
    schedules: dict[str, str] | None = None
    grants: dict[str, StrictBool] | None = None
    aiModel: str | None = Field(default=None, max_length=300)


def _changed():
    return store.Changed("build", "This extension changed. Review the new version and try again.")


@contextmanager
def _unchanged(registry, extension):
    """The registry lock, with ``extension`` still the installed one. A first
    activation has no account revision that an update could invalidate."""
    with registry.lock:
        if registry.installed.get(extension.id) is not extension:
            raise _changed()
        yield


@router.put("/{key}")
def configure(key: str, payload: Configuration, request: Request):
    if payload.aiModel and not any(model["id"] == payload.aiModel for model in offered_models(_owner(request))):
        raise HTTPException(400, "This AI model is not offered any more. Pick another one.")
    registry = request.app.state.extensions
    extension, account = _installed(request, key, active=False)
    _check(account, payload.revision)
    if payload.build is not None and payload.build != extension.manifest["build"]:
        raise _changed()
    try:
        store.save(extension, account, enabled=payload.enabled, settings=payload.settings,
                   zone=payload.zone, schedules=payload.schedules, grants=payload.grants,
                   ai_model=payload.aiModel, held=_unchanged(registry, extension))
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    return {"extensions": store.catalog(account.owner, registry)}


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
    """A background action answers its job at once: ``queued`` when it
    waits its turn in the package's line."""
    extension, account = _installed(request, key)
    _check(account, payload.revision)
    action = extension.action(name)
    if not action:
        raise HTTPException(404, "This action is not installed.")
    try:
        if action["background"]:
            job = runner.admit(extension, account, action, payload.args)
            return {"job": job["id"], "task": job, "queued": job["state"] == "queued"}
        return {"result": runner.invoke(extension, account, name, payload.args)}
    except jobs.Cancelled as exc:
        raise store.Changed("settings", store.STALE) from exc
    except store.Conflict as exc:
        raise store.Changed("storage", str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.post("/{key}/jobs/{job_id}/stop")
def stop(key: str, job_id: str, request: Request):
    """Stop one of the account's calls of this package: at once while it
    waits, at its next report while it runs. Answers the call as it reads
    then: one storing its results already goes on, no longer stoppable.
    It reaches no further than /api/jobs/{id}/cancel."""
    _, account = _installed(request, key, active=False)
    job = jobs.get(job_id)
    if (not job or job["kind"] != store.KIND or job["owner"] != account.owner
            or job["params"].get("extension") != key):
        raise HTTPException(404, "This extension has no such task.")
    return {"task": store.cancel(job_id)}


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
    storage = store.Storage(account)
    try:
        if payload.version != account.storage_version:
            raise store.Conflict()
        for name, value in payload.set.items():
            storage[name] = value
        for name in payload.delete:
            storage.discard(name)
        with connect_users_db() as conn:
            return {"version": storage.commit(conn)}
    except store.Conflict as exc:
        raise store.Changed("storage", str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
