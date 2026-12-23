"""Release metadata for the explorer. No network during startup or browsing."""

import json
import tempfile
from pathlib import Path
from http.client import HTTPException

from .. import config, net_guard
from ..logbuf import log
from ..github_sync import remote
from .manifest import (API_VERSION, BUILTIN, Incompatible, NoCompatibleRelease, manifest_info,
                       package_id, resolve)

URL = "https://gammapdf.com/extensions/official.json"
LIMIT = 2 << 20
INVALID = (OSError, HTTPException, ValueError, KeyError, TypeError, RecursionError, remote.Problem)


def _entries(raw, *, bundled=False):
    index = json.loads(raw)
    if not isinstance(index, dict) or not index:
        raise ValueError("Expected an extension index.")
    entries = {}
    for key, entry in index.items():
        package_id(key)
        try:
            release = resolve(index, key)
        except NoCompatibleRelease:
            release = None
        repo = remote.repository(entry["repository"])
        manifest = entry.get("manifest")
        if not manifest and bundled:
            manifest = json.loads((BUILTIN / key / "gamma.json").read_bytes())
        try:
            info = manifest_info(manifest)
        except Incompatible as exc:
            # A new major may add fields this server cannot read. Keep the
            # title and link to the last compatible pin, if one exists.
            info = exc.info
        releases = [{k: row[k] for k in ("version", "apiVersion", "commit")} for row in entry["releases"]]
        if (info["id"] != key or info["name"] != entry["name"]
                or not any(all(row[k] == info[k] for k in ("apiVersion", "version")) for row in releases)):
            raise ValueError("Release and manifest disagree.")
        if not release:
            release = {"incompatible": True, "hostApiVersion": API_VERSION}
        elif release["version"] != info["version"]:
            info = {"id": key, "name": info["name"]}
        entries[key] = {**info, **release, "repository": repo, "releases": releases}
    return entries


def shipped():
    return _entries((BUILTIN / "official.json").read_bytes(), bundled=True)


def _merge(data, previous):
    listings = shipped()
    for key, candidate in _entries(data).items():
        prior = previous.get(key) or listings.get(key)
        if prior and (prior["repository"].lower() != candidate["repository"].lower()
                      or any(pin not in candidate["releases"] for pin in prior["releases"])):
            raise ValueError("The previous release pins changed.")
        listings[key] = candidate
    return listings


def restore(registry):
    path = config.EXTENSION_PACKAGES / "catalog.json"
    if path.is_file():
        try:
            registry.listings = _merge(path.read_bytes(), {})
        except INVALID:
            log.warning("[extensions] ignoring an outdated or unreadable catalog")


def download():
    with net_guard.guarded_urlopen(URL, timeout=12) as response:
        data = response.read(LIMIT + 1)
        if len(data) > LIMIT or response.geturl() != URL:
            raise ValueError("Unexpected catalog response.")
        return data


def refresh(registry):
    """Admin action. Keep the current catalog on failure. Never let the
    network redefine a reviewed version, or send a list of installed ids."""
    try:
        data = download()
        with registry.lock:
            listings = _merge(data, registry.listings)
            root = config.EXTENSION_PACKAGES
            root.mkdir(parents=True, exist_ok=True, mode=0o700)
            with tempfile.TemporaryDirectory(dir=root) as tmp:
                path = Path(tmp) / "catalog.json"
                path.write_bytes(data)
                path.replace(root / path.name)
            registry.listings = listings
    except INVALID as exc:
        raise ValueError("Could not refresh the catalog from gammapdf.com. The current catalog is still available.") from exc
