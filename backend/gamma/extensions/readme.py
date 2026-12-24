"""A package's README and its pictures.

They come from the files on this server for a GitHub install or a bundled
package, else from the public repository at the listed commit. An operator's
own folder is private: nothing in it is ever served."""

from dataclasses import dataclass
from pathlib import Path

from fastapi import HTTPException

from ..github_sync import remote
from ..registry_http import BodyCache
from ..vault import disk
from . import directory
from .manifest import BUILTIN
from .market import code_folder
from .policy import online

MAX_README = 256 << 10
MAX_PICTURE = 4 << 20
TIMEOUT_S = 10
_cache = BodyCache(32 << 20, 512)


@dataclass(frozen=True)
class Place:
    """Where a package's files are. ``build`` names one state of them, so a
    page never mixes the text and the pictures of two releases."""
    repository: str = ""
    commit: str = ""
    build: str = ""
    folder: Path | None = None


def _place(registry, key):
    with registry.lock:
        source, extension = registry.sources.get(key), registry.installed.get(key)
    entry = directory.current(registry).get(key)
    listing = entry.listing if entry else {}

    def pinned(version):
        return next((row["commit"] for row in listing.get("releases", ()) if row["version"] == version), "")

    if source and source["kind"] == "github" and code_folder(key, source["commit"]).is_dir():
        return Place(source["repository"], source["commit"], source["commit"], code_folder(key, source["commit"]))
    if source and source["kind"] == "bundled" and extension:
        manifest = extension.manifest
        return Place(listing.get("repository", ""), pinned(manifest["version"]), manifest["build"], BUILTIN / key)
    if listing:
        # An entry with no compatible release still describes its newest one.
        commit = listing.get("commit") or pinned(listing.get("version"))
        return Place(listing["repository"], commit, commit)
    if source:
        return Place()
    raise HTTPException(404, "This extension is not in the directory.")


def _too_large():
    return HTTPException(413, "This file of the package is too large to show.")


def _local(place, path, limit):
    try:
        with disk.path(place.folder, path).open("rb") as file:
            data = file.read(limit + 1)
    except OSError:   # missing, a folder, or below a link
        return None
    if len(data) > limit:
        raise _too_large()
    return data


def _published(place, path, limit):
    if not online():
        raise HTTPException(403, "The extension directory is off on this server.")
    key = place.repository.lower(), place.commit, path
    data = _cache.get(key)
    if data is None:
        try:
            data = remote.GitHub(place.repository, "", timeout=TIMEOUT_S, follow=False).raw(path, place.commit, limit)
        except remote.Problem as exc:
            if exc.status == 403:   # no such file
                return None
            if exc.status == 413:
                raise _too_large() from None
            raise HTTPException(exc.status, "GitHub did not answer. Try again later.") from None
        _cache.put(key, data)
    return data


def _read(place, path, limit):
    return (_local if place.folder else _published)(place, path, limit)


def _names(place):
    if not place.folder:
        return ("README.md", "readme.md")
    return sorted(path.name for path in place.folder.iterdir() if path.name.lower() == "readme.md")


def document(registry, key):
    place = _place(registry, key)
    found = (_read(place, name, MAX_README) for name in _names(place)) if place.build else ()
    raw = next((data for data in found if data is not None), b"")
    return {"markdown": raw.decode("utf-8-sig", "replace"), "repository": place.repository,
            "commit": place.commit, "build": place.build}


def picture(registry, key, path, build):
    """``(bytes, media type)`` of a picture the README shows."""
    from ..ai_pictures import sniff  # local: it brings Pillow and the PDF renderer

    place = _place(registry, key)
    data = _read(place, path, MAX_PICTURE) if place.build and build == place.build and remote.valid_path(path) else None
    kind = sniff(data) if data else ""
    if not kind:
        raise HTTPException(404, "This picture is unavailable.")
    return data, kind
