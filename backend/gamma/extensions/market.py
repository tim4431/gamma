"""Admin-managed packages. Directory packages always belong to the operator.

A review holds bounded bytes in memory, scoped to the reviewing account.
One server setting per package activates an immutable, fully inspected tree.
"""

import json
import secrets
import shutil
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path

from fastapi import HTTPException

from .. import config
from ..github_sync import remote
from ..logbuf import log
from . import Registry, archive, directory, load, store, updates
from .manifest import API_VERSION, Incompatible, inspect_package, package_id
from .policy import access, install_switch, online


def catalog(registry, admin):
    # Before the list: a refresh that ends in between must not make the
    # list from before it look current.
    stale = directory.stale(registry)
    state = directory.current(registry)
    policy = access()
    manages = admin and policy == "manage"
    # Only who can update an extension hears that GitHub did not answer.
    problem = registry.problem if online() and (manages or registry.problem == "offline") else ""
    return {"access": policy if admin else "member", "installs": policy == "manage", "apiVersion": API_VERSION,
            "installSwitch": install_switch() if admin else "",
            "online": online(), "checkedAt": state.checked, "stale": stale,
            "problem": problem,
            # Released clients call everything in "listings" official.
            "listings": [entry.listing for entry in state.official.values()],
            "community": [entry.listing for entry in state.community.values()],
            "updates": updates.available(registry) if manages else []}


def refresh(registry, *, force):
    """Update the directory, and for an admin who asked, look for updates of
    the packages outside it. Opening the marketplace never tells GitHub what
    is installed. It waits for a refresh that is already running only while
    this server has no list at all."""
    if not registry.refreshing.acquire(blocking=force or registry.directory is None):
        return
    try:
        if not online() or not (force or directory.stale(registry)):
            return
        recent = force and directory.fresh(registry, directory.REPEAT_S)
        problem = "" if recent else directory.refresh(registry)
        if force and access() == "manage":
            unchecked = updates.check(registry)
            problem = problem or unchecked
        registry.problem = problem
    finally:
        registry.refreshing.release()


def code_folder(key, commit):
    return config.EXTENSION_PACKAGES / "code" / f"pkg-{package_id(key)}-{remote.oid(commit)}"


def restore(registry: Registry):
    """Load the packages this server's admins installed, at startup and when
    they allow installs again. A module is imported without the registry
    lock, since every request takes that one."""
    # Left by a crash during an install. A pkg-* tree without a record can
    # belong to a database that is restored later, so those stay.
    for folder in (config.EXTENSION_PACKAGES / "code").glob(".install-*"):
        shutil.rmtree(folder, ignore_errors=True)
    saved = store.package_sources()
    with registry.lock:
        if access() != "manage":  # turned off while this waited its turn
            return
        registry.managed = True
    for key, raw in saved:
        if key in registry.installed or key in registry.incompatible:
            continue
        info = {}
        try:
            record = json.loads(raw)
            folder = code_folder(key, record["commit"])
            # Keep the source visible for removal even after a database-only
            # restore, which doesn't bring along any of the executable files.
            source = {"kind": "github", "repository": remote.repository(record["repository"]),
                      "commit": record["commit"], "ref": record["ref"]}
            with registry.lock:
                registry.sources[key] = source
            package = inspect_package(folder)
            if package.manifest["id"] != key:
                raise ValueError("Package id changed on disk.")
            info = {name: package.manifest[name] for name in ("name", "version", "apiVersion")}
            extension = load(folder, package, commit=source["commit"])
            with registry.lock:
                if access() != "manage":  # or during the import
                    extension.retire()
                    registry.retire(key)
                    return
                registry.sources[key] = source
                registry.installed[key] = extension
        except Incompatible as exc:
            with registry.lock:
                if key in registry.sources:
                    registry.incompatible[key] = {**exc.info, "id": key}
        except (Exception, SystemExit):
            with registry.lock:
                if key in registry.sources:
                    registry.incompatible[key] = {"name": key, **info, "id": key, "loadFailed": True}
            log.exception("[extensions] cannot restore %s", key)


def _managed(registry):
    return {key for key, source in registry.sources.items() if source["kind"] == "github"}


def follow_switch(registry):
    """Load or stop the managed packages, as ``access`` now says. Stopped,
    their files, settings and data stay. An operator's folders are never
    touched. A thread that a package started by itself lives on until
    Gamma restarts."""
    if access() == "manage":
        with registry.installing:
            with registry.lock:
                before = _managed(registry)
            restore(registry)
            with registry.lock:
                back = _managed(registry) - before
                store.packages_switched(back, publish=lambda: None)
        log.info("[extensions] installs are on, %d loaded", len(back))
        return
    # Not behind ``installing``: a package that hangs in its import must not
    # keep the others running.
    with registry.lock:
        stopping = _managed(registry)

        def stop():
            registry.previews.clear()
            for key in stopping:
                registry.retire(key)
            registry.managed = False

        store.packages_switched(stopping, publish=stop)
    log.info("[extensions] installs are off, %d stopped", len(stopping))


def follow_saved_switch(registry):
    """The app's round: a change that did not come through Settings
    (manage.py ``set-option``, demo mode), or one that failed halfway."""
    if registry.managed != (access() == "manage"):
        follow_switch(registry)


@dataclass
class Review:
    owner: str
    expires: float
    key: str
    source: dict
    previous: dict | None
    raw: bytes


def preview(registry, owner, repository, ref, expected_id="", commit=""):
    source, raw = archive.download(repository, ref.strip(), commit)
    with tempfile.TemporaryDirectory() as folder:
        try:
            info = archive.inspect_archive(raw, Path(folder)).manifest
        except Incompatible as exc:
            return {"item": exc.info, "source": source, "state": "incompatible", "hostApiVersion": API_VERSION}
    key = info["id"]
    if expected_id and key != expected_id:
        raise ValueError("The repository now declares a different extension id.")
    reason = directory.current(registry).withdrawn(key, source["repository"])
    with registry.lock:
        previous = registry.sources.get(key)
        answer = {"item": info, "source": source, "previous": previous}
        if reason:
            return {**answer, "state": "withdrawn", "reason": reason}
        state = "update" if previous else "install"
        if key in registry.installed or key in registry.incompatible:
            if (not previous or previous["kind"] != "github"
                    or previous["repository"].lower() != source["repository"].lower()):
                return {**answer, "state": "taken"}
            if previous["commit"] == source["commit"]:
                if key in registry.installed:
                    return {**answer, "state": "installed"}
                state = "repair"
        token = _keep(registry.previews, Review(owner, time.monotonic() + 600, key, source, previous, raw))
        return {**answer, "state": state, "token": token}


def _keep(reviews, review):
    for token in [t for t, kept in reviews.items() if kept.expires <= time.monotonic()]:
        del reviews[token]
    while len(reviews) >= 4:
        # One admin's checks do not push out the review another is reading.
        own = (token for token, kept in reviews.items() if kept.owner == review.owner)
        del reviews[next(own, None) or next(iter(reviews))]
    token = secrets.token_urlsafe(24)
    reviews[token] = review
    return token


def _unavailable():
    return HTTPException(403, "Installing extensions is unavailable on this server.")


def _stale():
    return HTTPException(409, "This review expired or the installation changed. Check the extension again.")


def _take(registry, owner, token):
    with registry.lock:
        review = registry.previews.get(token)
        if not review or review.owner != owner or review.expires <= time.monotonic():
            raise _stale()
        del registry.previews[token]
        key, previous = review.key, review.previous
        repaired = previous and previous["commit"] == review.source["commit"] and key in registry.installed
        if registry.sources.get(key) != previous or repaired:
            raise _stale()
    reason = directory.current(registry).withdrawn(key, review.source["repository"])
    if reason:
        raise HTTPException(409, f"This extension was withdrawn from the directory: {reason}")
    return review


def install(registry, owner, token):
    # The registry lock is free while the package is unpacked and imported,
    # so a slow module does not hold up everybody's requests.
    with registry.installing:
        # Another admin may have turned installs off while this one waited.
        if access() != "manage":
            raise _unavailable()
        review = _take(registry, owner, token)
        key, source, previous = review.key, review.source, review.previous
        folder = code_folder(key, source["commit"])
        folder.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=folder.parent, prefix=".install-") as temp:
            tree, aside = Path(temp) / "files", Path(temp) / "aside"
            tree.mkdir()
            if archive.inspect_archive(review.raw, tree).manifest["id"] != key:
                raise _stale()
            # The tree a repair replaces, or one an interrupted install left.
            if folder.exists():
                folder.replace(aside)
            candidate, published = None, False

            def publish():
                nonlocal published
                registry.retire(key)
                registry.sources[key] = source
                registry.installed[key] = candidate
                published = True

            try:
                tree.replace(folder)
                try:
                    candidate = load(folder, inspect_package(folder), commit=source["commit"])
                except (Exception, SystemExit) as exc:
                    log.exception("[extensions] failed to load %s", key)
                    raise ValueError("The server module failed to load. Check the server log.") from exc
                with registry.lock:
                    if access() != "manage":  # or during the import
                        raise _unavailable()
                    store.package_changed(key, source=source, updating=bool(previous), publish=publish)
            finally:
                if not published:
                    if candidate:
                        candidate.retire()
                    shutil.rmtree(folder, ignore_errors=True)
                    if aside.exists():
                        aside.replace(folder)
        if previous and previous["commit"] != source["commit"]:
            shutil.rmtree(code_folder(key, previous["commit"]), ignore_errors=True)


def remove(registry, key, commit):
    with registry.installing:
        with registry.lock:
            existing = registry.sources.get(key)
            if not existing or existing["kind"] != "github" or existing["commit"] != commit:
                raise _stale()
            store.package_changed(key, source=None, updating=False, publish=lambda: registry.retire(key))
        shutil.rmtree(code_folder(key, commit), ignore_errors=True)
