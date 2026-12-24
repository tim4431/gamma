"""Newer versions of the packages an admin installed from GitHub.

A package of the directory gets its listed releases only, read from the copy
on this server. Every other one follows the branch or version tag it was
installed from, and GitHub is asked only when an admin checks for updates."""

import json
import re
import time
from dataclasses import dataclass

from ..github_sync import remote
from ..logbuf import log
from . import directory
from .archive import MAX_MANIFEST
from .manifest import Incompatible, manifest_info, version
from .policy import online

BUDGET_S = 45    # for one check of every package
TIMEOUT_S = 10   # for one request of it
TAGS = 3         # how many newer tags to read for a compatible one


class _Stopped(Exception):
    """An admin turned the directory off during the check."""


@dataclass(frozen=True)
class Found:
    source: dict   # the installation this answer is about
    at: float
    update: dict | None


def _managed(registry):
    """``(id, source, installed version, listing)`` of each GitHub install.
    The listing is None outside the directory, the version "" where the files
    are gone. Leaves withdrawn packages out: they get no update."""
    state = directory.current(registry)
    with registry.lock:
        packages = [(key, source, registry.installed[key].manifest if key in registry.installed
                     else registry.incompatible.get(key, {}))
                    for key, source in registry.sources.items() if source["kind"] == "github"]
    for key, source, manifest in packages:
        if state.withdrawn(key, source["repository"]):
            continue
        entry = state.get(key)
        listed = entry and entry.repository == source["repository"].lower()
        yield key, source, manifest.get("version", ""), entry.listing if listed else None


def _update(key, source, ref, commit, info, compatible, *, listed=False):
    return {"id": key, "repository": source["repository"], "ref": ref, "commit": commit,
            "version": info["version"], "apiVersion": info["apiVersion"], "compatible": compatible, "listed": listed}


def _listed(key, source, installed, listing):
    newer = sorted((row for row in listing["releases"] if version(row["version"]) > version(installed)),
                   key=lambda row: version(row["version"]), reverse=True)
    if not newer:
        return None
    row = next((row for row in newer if row["compatible"]), newer[0])
    return _update(key, source, row["commit"], row["commit"], row, row["compatible"], listed=True)


def available(registry):
    """What is known now. No network."""
    updates = []
    for key, source, installed, listing in _managed(registry):
        if listing:
            update = _listed(key, source, installed, listing) if installed else None
        else:
            found = registry.found.get(key)
            update = found.update if found and found.source == source else None
        if update:
            updates.append(update)
    return updates


def _number(tag):
    try:
        return version(tag.removeprefix("v"))
    except ValueError:
        return None


def _manifest(ask, git, key, commit):
    """``(info, compatible)``, None where this commit has no such package.
    A hint only: the review before an install reads the real archive."""
    try:
        info, compatible = manifest_info(json.loads(ask(git.raw, "gamma.json", commit, MAX_MANIFEST))), True
    except Incompatible as exc:
        info, compatible = exc.info, False
    except (ValueError, RecursionError):
        return None
    except remote.Problem as exc:
        if exc.status != 403:   # not simply a missing file
            raise
        return None
    return (info, compatible) if info["id"] == key else None


def _newest_tag(ask, git, key, source, installed, tags):
    newer = sorted(((number, name, commit) for name, commit in tags.items()
                    if (number := _number(name)) and number > version(installed)), reverse=True)
    incompatible = None
    for _, name, commit in newer[:TAGS]:
        manifest = _manifest(ask, git, key, commit)
        # A tag can name a commit whose manifest still has an older version.
        if not manifest or version(manifest[0]["version"]) <= version(installed):
            continue
        update = _update(key, source, name, commit, *manifest)
        if update["compatible"]:
            return update
        incompatible = incompatible or update
    return incompatible


def _followed(ask, key, source, installed):
    ref = source["ref"]
    if re.fullmatch("[0-9a-fA-F]{40}", ref):
        return None
    git = remote.GitHub(source["repository"], "", timeout=TIMEOUT_S, follow=False)
    if _number(ref):
        tags = dict(ask(git.tags))
        if ref in tags:   # else a branch named like a version
            return _newest_tag(ask, git, key, source, installed, tags) if installed else None
    head = ask(git.commit, ref)
    manifest = _manifest(ask, git, key, head) if head != source["commit"] else None
    return manifest and _update(key, source, ref, head, *manifest)


def check(registry):
    """Ask GitHub about each package outside the directory. Returns a problem
    code. One broken repository does not hide the others."""
    last = time.monotonic() + BUDGET_S - TIMEOUT_S

    def ask(call, *args):
        if not online():
            raise _Stopped
        if time.monotonic() > last:
            raise remote.Unreachable("GitHub took too long.")
        return call(*args)

    for key, source, installed, listing in _managed(registry):
        known = registry.found.get(key)
        recent = known and known.source == source and time.monotonic() - known.at < directory.REPEAT_S
        if listing or recent:
            continue
        try:
            update = _followed(ask, key, source, installed)
        except _Stopped:
            return ""
        except remote.Problem as exc:
            log.warning("[extensions] cannot check %s for updates: %s", key, exc)
            if isinstance(exc, remote.Unreachable):
                return "github"
            if exc.status == 429:
                return "limited"
            continue
        registry.found[key] = Found(source, time.monotonic(), update)
    return ""
