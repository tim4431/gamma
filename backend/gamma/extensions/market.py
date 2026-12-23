"""Admin-managed packages. Directory packages always belong to the operator.

A review holds bounded bytes in memory, scoped to the reviewing account.
One atomic pointer per package activates an immutable, fully inspected tree.
"""

import json
import os
import secrets
import shutil
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path

from fastapi import HTTPException

from .. import config, server_settings, version
from ..github_sync import remote
from ..logbuf import log
from . import Registry, archive, directory, load, store
from .manifest import API_VERSION, BUILTIN, Incompatible, inspect_package, package_id


def access():
    if (not os.environ.get("GAMMA_EXTENSIONS_DIR", str(BUILTIN)) or config.hosted()
            or version.UPDATES in ("app", "mas", "store") or server_settings.demo_mode()):
        return "restricted"
    return "manage" if config.extension_install_enabled() else "operator"


def catalog(registry, admin):
    entries = registry.listings or directory.shipped()
    return {"access": access() if admin else "member", "apiVersion": API_VERSION,
            "listings": list(entries.values())}


def _record(key):
    return config.EXTENSION_PACKAGES / f"installed-{package_id(key)}.json"


def _folder(key, commit):
    return config.EXTENSION_PACKAGES / "code" / f"pkg-{package_id(key)}-{remote.oid(commit)}"


def restore(registry: Registry):
    directory.restore(registry)
    for path in sorted(config.EXTENSION_PACKAGES.glob("installed-*.json")):
        key = path.stem.removeprefix("installed-")
        if key in registry.installed or key in registry.incompatible:
            continue
        try:
            record = json.loads(path.read_bytes())
            folder = _folder(key, record["commit"])
            source = {"kind": "github", "repository": remote.repository(record["repository"]),
                      "commit": record["commit"], "ref": record["ref"]}
            registry.sources[key] = source
            package = inspect_package(folder)
            if package.manifest["id"] != key:
                raise ValueError("Package id changed on disk.")
            registry.installed[key] = load(folder, package, commit=source["commit"])
        except Incompatible as exc:
            registry.incompatible[key] = {**exc.info, "id": key}
        except (Exception, SystemExit):
            if key in registry.sources:
                registry.incompatible[key] = {"id": key, "name": key, "loadFailed": True}
            log.exception("[extensions] cannot restore %s", path.name)


@dataclass
class Review:
    owner: str
    expires: float
    key: str
    source: dict
    previous: dict | None
    raw: bytes


def preview(registry, owner, repository, ref, expected_id=""):
    source, raw = archive.download(repository, ref.strip())
    with tempfile.TemporaryDirectory() as folder:
        try:
            info = archive.inspect_archive(raw, Path(folder)).manifest
        except Incompatible as exc:
            return {"item": exc.info, "source": source, "state": "incompatible", "hostApiVersion": API_VERSION}
    key = info["id"]
    if expected_id and key != expected_id:
        raise ValueError("The repository now declares a different extension id.")
    with registry.lock:
        previous = registry.sources.get(key)
        answer = {"item": info, "source": source, "previous": previous}
        if key in registry.installed or key in registry.incompatible:
            if (not previous or previous["kind"] != "github"
                    or previous["repository"].lower() != source["repository"].lower()):
                return {**answer, "state": "taken"}
            if previous["commit"] == source["commit"]:
                return {**answer, "state": "installed"}
        now = time.monotonic()
        reviews = registry.previews
        for token in [t for t, review in reviews.items() if review.expires <= now]:
            del reviews[token]
        while len(reviews) >= 4:
            del reviews[next(iter(reviews))]
        token = secrets.token_urlsafe(24)
        reviews[token] = Review(owner, now + 600, key, source, previous, raw)
        return {**answer, "state": "update" if previous else "install", "token": token}


def _stale():
    return HTTPException(409, "This review expired or the installation changed. Check the extension again.")


def install(registry, owner, token):
    with registry.lock:
        review = registry.previews.get(token)
        if not review or review.owner != owner or review.expires <= time.monotonic():
            raise _stale()
        del registry.previews[token]
        key, source, previous = review.key, review.source, review.previous
        if registry.sources.get(key) != previous:
            raise _stale()
        folder = _folder(key, source["commit"])
        folder.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        pointer = _record(key)
        with tempfile.TemporaryDirectory(dir=pointer.parent, prefix=".install-") as temp:
            pending = Path(temp) / "record.json"
            pending.write_text(json.dumps(source), encoding="utf-8")
            tree = Path(temp) / "files"
            tree.mkdir()
            package = archive.inspect_archive(review.raw, tree)
            if package.manifest["id"] != key:
                raise _stale()
            # An interrupted install can leave an unreferenced tree.
            if folder.exists():
                shutil.rmtree(folder)
            tree.replace(folder)
            try:
                try:
                    candidate = load(folder, inspect_package(folder), commit=source["commit"])
                except (Exception, SystemExit) as exc:
                    log.exception("[extensions] failed to load %s", key)
                    raise ValueError("The server module failed to load. Check the server log.") from exc

                def publish():
                    pending.replace(pointer)
                    registry.retire(key)
                    registry.sources[key] = source
                    registry.installed[key] = candidate

                store.package_changed(key, updating=bool(previous), publish=publish)
            finally:
                if registry.sources.get(key) != source:
                    shutil.rmtree(folder, ignore_errors=True)
        if previous:
            shutil.rmtree(_folder(key, previous["commit"]), ignore_errors=True)


def remove(registry, key, commit):
    with registry.lock:
        existing = registry.sources.get(key)
        if not existing or existing["kind"] != "github" or existing["commit"] != commit:
            raise _stale()

        def publish():
            _record(key).unlink()
            registry.retire(key)

        store.package_changed(key, updating=False, publish=publish)
        shutil.rmtree(_folder(key, commit), ignore_errors=True)
