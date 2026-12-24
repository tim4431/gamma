"""The extension directory: what gammapdf.com lists and this server accepted.

The published index has an official and a community section. It only ever
grows: an entry keeps its repository, its releases and its withdrawal. So an
answer that lacks one is an older or damaged copy, never news. No network
during startup or browsing."""

import json
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from http.client import HTTPException

from .. import config, net_guard, storage
from ..db import page_now, parse_stamp
from ..github_sync import remote
from ..logbuf import log
from .manifest import (API_VERSION, BUILTIN, Incompatible, NoCompatibleRelease, manifest_info,
                       package_id, resolve, supports)
from .policy import online

URL = "https://gammapdf.com/extensions/index.json"
LIMIT = 8 << 20
FRESH_S = 6 * 3600
RETRY_S = 600   # how long automatic refreshes wait after a failure
REPEAT_S = 60   # how soon a requested refresh asks again
SECTIONS = ("official", "community")
LIVE = ("stars", "updated", "withdrawn")   # what an entry says beside its releases
INVALID = (OSError, HTTPException, ValueError, KeyError, TypeError, RecursionError, remote.Problem)


@dataclass(frozen=True)
class Entry:
    raw: dict       # as published
    listing: dict   # as the marketplace shows it

    @property
    def repository(self):
        return self.listing["repository"].lower()

    def follows(self, prior):
        """Whether this can replace an entry accepted earlier."""
        return (self.repository == prior.repository and _pins(prior, self)
                and ("withdrawn" in self.raw or "withdrawn" not in prior.raw))


def _pins(entry, other):
    """Whether ``other`` has every release of ``entry``, unchanged."""
    return all(pin in other.listing["releases"] for pin in entry.listing["releases"])


@dataclass(frozen=True)
class Directory:
    """One accepted state. Replaced as a whole, so readers take no lock."""
    official: dict = field(default_factory=dict)
    community: dict = field(default_factory=dict)
    checked: str = ""

    def get(self, key):
        return self.official.get(key) or self.community.get(key)

    def withdrawn(self, key, repository):
        """Why the package of this id or repository was withdrawn, or ""."""
        return next((entry.listing["withdrawn"] for name, entry in {**self.community, **self.official}.items()
                     if "withdrawn" in entry.listing and (name == key or entry.repository == repository.lower())), "")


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


def _live(entry):
    live = {name: entry[name] for name in LIVE if name in entry}
    if (type(live.get("stars", 0)) is not int
            or any(not isinstance(live.get(name, ""), str) for name in ("updated", "withdrawn"))):
        raise ValueError("Unexpected stars, date or withdrawal.")
    return {name: value for name, value in live.items() if value}


def _entry(key, raw, channel, *, bundled=False):
    package_id(key)
    try:
        release = resolve({key: raw}, key)
    except NoCompatibleRelease:
        release = None
    releases = [{**{k: row[k] for k in ("version", "apiVersion", "commit")}, "compatible": supports(row["apiVersion"])}
                for row in raw["releases"]]
    info = _details(key, raw, bundled, release, releases)
    if not release:
        release = {"incompatible": True, "hostApiVersion": API_VERSION}
    return Entry(raw, {**info, **release, "repository": remote.repository(raw["repository"]), "releases": releases,
                       "channel": channel, **_live(raw)})


def shipped():
    path = BUILTIN / "official.json"
    if not path.is_file():
        return Directory()
    return Directory({key: _entry(key, raw, "official", bundled=True)
                      for key, raw in json.loads(path.read_bytes()).items()})


def current(registry):
    return registry.directory or shipped()


def _official(published, prior, restoring):
    """Reject a truncated index as a whole. Otherwise a second refresh could
    redefine a previously accepted release after we forgot its pin."""
    entries = {**shipped().official, **{key: _entry(key, raw, "official") for key, raw in published.items()}}
    if prior.official.keys() - entries.keys():
        raise ValueError("The directory lacks an official package.")
    for key, entry in entries.items():
        known = prior.get(key)   # a community package can become official
        if not known or entry.follows(known):
            continue
        if not restoring or entry.repository != known.repository or not _pins(entry, known):
            raise ValueError(f"The directory changed the earlier releases of {key}.")
        # An app upgrade can ship a newer set of pins than the offline copy.
        # Keep that release, and what only the published entry said.
        live = {name: entry.raw[name] for name in LIVE if name in entry.raw}
        entries[key] = _entry(key, {**live, **known.raw}, "official", bundled=True)
    return entries


def _community(published, prior, official):
    """Check each entry alone, so one bad package cannot stop the others."""
    entries, taken = {}, {entry.repository for entry in official.values()}
    for key in dict.fromkeys([*prior.community, *published]):
        if key in official and key not in published:
            continue   # it became official
        entry = known = None if key in official else prior.community.get(key)
        try:
            candidate = _entry(key, published.get(key), "community")
            if key in official or candidate.repository in taken:
                raise ValueError("another entry has this id or repository")
            if known and not candidate.follows(known):
                raise ValueError("it changed what was published earlier")
            entry = candidate
        except INVALID as exc:
            log.warning("[extensions] %s the community entry %r: %s", "keeping" if known else "skipping", key, exc)
        if entry and entry.repository not in taken:
            taken.add(entry.repository)
            entries[key] = entry
    return entries


def _merge(index, prior, checked, *, restoring=False):
    if (not isinstance(index, dict) or index.get("schema") != 1
            or any(not isinstance(index.get(section), dict) for section in SECTIONS)):
        raise ValueError("Expected an extension index.")
    official = _official(index["official"], prior, restoring)
    return Directory(official, _community(index["community"], prior, official), checked)


def restore(registry):
    path = config.EXTENSION_PACKAGES / "catalog.json"
    if not path.is_file():
        return
    try:
        index = json.loads(path.read_bytes())
        if "schema" not in index:
            # The first marketplace kept a bare map of official packages.
            index = {"schema": 1, "official": index, "community": {}}
        registry.directory = _merge(index, shipped(), index.get("checkedAt", ""), restoring=True)
    except INVALID:
        log.warning("[extensions] ignoring an outdated or unreadable catalog")


def _save(state):
    """Keep what was accepted, not what was downloaded: a rejected entry
    must not come back at the next start."""
    # What ships with this server has no manifest in its entry, and no need of a copy.
    index = {"schema": 1, "checkedAt": state.checked, "official": {
        key: entry.raw for key, entry in state.official.items() if "manifest" in entry.raw},
        "community": {key: entry.raw for key, entry in state.community.items()}}
    config.EXTENSION_PACKAGES.mkdir(parents=True, exist_ok=True, mode=0o700)
    storage.write_atomic(config.EXTENSION_PACKAGES / "catalog.json", json.dumps(index).encode())


def download():
    with net_guard.guarded_urlopen(URL, timeout=12) as response:
        data = response.read(LIMIT + 1)
        if len(data) > LIMIT or response.geturl() != URL:
            raise ValueError("Unexpected catalog response.")
        return data


def fresh(registry, seconds):
    checked = parse_stamp(current(registry).checked)
    # A clock set back leaves a time in the future. Ask again then.
    return bool(checked) and 0 <= (datetime.now(timezone.utc) - checked).total_seconds() < seconds


def stale(registry):
    """Whether opening the marketplace is worth a refresh now."""
    return online() and time.monotonic() >= registry.retry_at and not fresh(registry, FRESH_S)


def refresh(registry):
    """Read the published index once. Returns a problem code. The caller
    holds ``registry.refreshing``. Never sends a list of installed ids."""
    try:
        state = _merge(json.loads(download()), current(registry), page_now())
        _save(state)
    except INVALID as exc:
        log.warning("[extensions] cannot refresh the directory: %s", exc)
        registry.retry_at = time.monotonic() + RETRY_S
        return "offline"
    registry.directory = state
    registry.retry_at = 0
    return ""
