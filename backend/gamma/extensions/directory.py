"""Release metadata for the explorer. No network during startup or browsing."""

import json
import tempfile
from http.client import HTTPException
from pathlib import Path

from .. import config, net_guard
from ..github_sync import remote
from ..logbuf import log
from .manifest import (API_VERSION, BUILTIN, Incompatible, NoCompatibleRelease, manifest_info,
                       package_id, resolve)

URL = "https://gammapdf.com/extensions/official.json"
LIMIT = 2 << 20
INVALID = (OSError, HTTPException, ValueError, KeyError, TypeError, RecursionError, remote.Problem)


def _details(key, entry, bundled, release, releases):
    manifest = entry.get("manifest")
    if not manifest and bundled:
        # A distribution can omit a package but keep its release pins.
        path = BUILTIN / key / "gamma.json"
        if not path.is_file():
            return {"id": key, "name": entry["name"]}
        manifest = json.loads(path.read_bytes())
    try:
        info = manifest_info(manifest)
    except Incompatible as exc:
        # A new major may add fields this server cannot read.
        info = exc.info
    if (info["id"] != key or info["name"] != entry["name"]
            or not any(all(row[k] == info[k] for k in ("apiVersion", "version")) for row in releases)):
        raise ValueError("Release and manifest disagree.")
    if release and release["version"] != info["version"]:
        # Do not advertise contributions from a different version.
        return {"id": key, "name": info["name"]}
    return info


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
        releases = [{k: row[k] for k in ("version", "apiVersion", "commit")} for row in entry["releases"]]
        info = _details(key, entry, bundled, release, releases)
        if not release:
            release = {"incompatible": True, "hostApiVersion": API_VERSION}
        entries[key] = {**info, **release, "repository": repo, "releases": releases}
    return entries


def shipped():
    path = BUILTIN / "official.json"
    if not path.is_file():
        return {}
    return _entries(path.read_bytes(), bundled=True)


def _merge(data, previous=None):
    bundled = shipped()
    listings = {**bundled, **_entries(data)}
    # Reject a truncated catalog too. Otherwise a second refresh could
    # redefine a previously accepted release after we forgot its pin.
    for key, prior in (previous or bundled).items():
        candidate = listings.get(key)
        if not candidate or prior["repository"].lower() != candidate["repository"].lower():
            raise ValueError("The previous release pins changed.")
        if any(pin not in candidate["releases"] for pin in prior["releases"]):
            # An app upgrade can ship a newer set of pins than the offline
            # cache. Keep that release and any unrelated cached packages.
            if previous is None and all(pin in prior["releases"] for pin in candidate["releases"]):
                listings[key] = prior
            else:
                raise ValueError("The previous release pins changed.")
    return listings


def restore(registry):
    path = config.EXTENSION_PACKAGES / "catalog.json"
    if path.is_file():
        try:
            registry.listings = _merge(path.read_bytes())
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
