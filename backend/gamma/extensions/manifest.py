"""The shared package contract. Inspection never imports a package's code."""

import hashlib
import json
import re
from dataclasses import dataclass
from pathlib import Path

BUILTIN = Path(__file__).resolve().parent.parent / "builtin_extensions"
API_VERSION = "2.0.0"


def version(value):
    """Stable numeric releases only. Compare components numerically."""
    if not isinstance(value, str) or not re.fullmatch(r"(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}", value):
        raise ValueError(f"expected a stable version x.y.z, got {value!r}")
    return tuple(map(int, value.split(".")))


def supports(requirement, available=API_VERSION):
    """An integer selects a major. A caret also sets a minimum within it."""
    if type(requirement) is int and requirement > 0:
        minimum = (requirement, 0, 0)
    elif isinstance(requirement, str) and requirement.startswith("^"):
        minimum = version(requirement[1:])
        if minimum[0] == 0:
            raise ValueError("extension API majors start at 1")
    else:
        raise ValueError("expected apiVersion to be a positive integer or ^major.minor.patch")
    host = version(available)
    return minimum[0] == host[0] and minimum <= host


class Incompatible(ValueError):
    def __init__(self, info):
        self.info = info
        super().__init__(f"{info['id']} requires extension API {info['apiVersion']}, host provides {API_VERSION}")


def package_id(value):
    if not isinstance(value, str) or not re.fullmatch(r"[a-z][a-z0-9.-]{0,62}[a-z0-9]", value) or ".." in value:
        raise ValueError("invalid extension id: use 2 to 64 lower-case letters, digits, hyphens and single dots, "
                         "with a letter first and a letter or digit last")
    return value


_FIELDS = {
    "views": {"location"},
    "commands": set(),
    "actions": {"background", "schedule"},
    "layouts": {"left", "right", "bottom"},
}


def _known_fields(value, names):
    unknown = value.keys() - names
    if unknown:
        raise ValueError("unknown field(s): " + ", ".join(sorted(unknown)))


def _contributions(meta, kind):
    entries = meta.get(kind, [])
    if not isinstance(entries, list):
        raise ValueError(f"expected a list of {kind}")
    ids = set()
    for entry in entries:
        if not isinstance(entry, dict) or not isinstance(entry.get("id"), str):
            raise ValueError(f"expected a {kind} entry with a string id")
        _known_fields(entry, {"id", "title"} | _FIELDS[kind])
        name = entry["id"]
        if not re.fullmatch(r"[a-zA-Z][a-zA-Z0-9._-]{0,63}", name) or name in ids:
            raise ValueError(f"invalid or duplicate {kind} id")
        ids.add(name)
        title = entry.get("title", meta["name"] if kind == "views" else name)
        if not isinstance(title, str) or not title.strip():
            raise ValueError(f"expected a title for {name}")
        item = {"id": name, "title": title}
        if kind == "views":
            location = entry.get("location", "tab")
            if location not in ("tab", "dialog", "dock"):
                raise ValueError(f"invalid view location for {name}")
            item["location"] = location
        elif kind == "actions":
            background = entry.get("background", False)
            schedule = entry.get("schedule", False)
            if type(background) is not bool or type(schedule) is not bool or (schedule and not background):
                raise ValueError("only background actions can be scheduled")
            item.update(background=background, schedule=schedule)
        elif kind == "layouts":
            slots = {side: entry.get(side, []) for side in ("left", "right", "bottom")}
            if any(not isinstance(ids, list) for ids in slots.values()):
                raise ValueError("layout slots must be lists")
            windows = [window for slot in slots.values() for window in slot]
            if not windows or any(not isinstance(w, str) or not w for w in windows) or len(set(windows)) != len(windows):
                raise ValueError("a layout places each window at most once")
            item["slots"] = slots
        yield item


@dataclass(frozen=True)
class Package:
    manifest: dict
    assets: dict[str, bytes]
    server: Path | None


def manifest_info(meta):
    """Normalize the same contribution metadata for a listing and a package."""
    if not isinstance(meta, dict):
        raise ValueError("expected a manifest object")
    try:
        json.dumps(meta, ensure_ascii=False, allow_nan=False).encode("utf-8")
    except (ValueError, UnicodeError) as exc:
        raise ValueError("expected a UTF-8 JSON manifest") from exc
    key = package_id(meta.get("id"))
    if not isinstance(meta.get("name"), str) or not meta["name"].strip():
        raise ValueError("expected a name")
    version(meta.get("version"))
    info = {"id": key, "name": meta["name"], "version": meta["version"], "apiVersion": meta.get("apiVersion")}
    if not supports(info["apiVersion"]):
        raise Incompatible(info)
    _known_fields(meta, {"$schema", "id", "name", "version", "apiVersion", "activate", "icon", "description", *_FIELDS})
    for field in ("$schema", "description"):
        if not isinstance(meta.get(field, ""), str):
            raise ValueError(f"expected a string for {field}")
    if meta.get("icon", "grid") not in ("grid", "book"):
        raise ValueError("expected a grid or book icon")
    contributions = {kind: list(_contributions(meta, kind)) for kind in _FIELDS}
    activate = meta.get("activate", False)
    if type(activate) is not bool or not (any(contributions.values()) or activate):
        raise ValueError("expected a view, action, command, layout or activation hook")
    return {**info, "description": meta.get("description", ""), "icon": meta.get("icon", "grid"),
            "activate": activate, **contributions}


def inspect_package(folder: Path) -> Package:
    raw = (folder / "gamma.json").read_bytes()
    try:
        meta = json.loads(raw)
    except ValueError as exc:
        raise ValueError(f"gamma.json is not valid JSON: {exc}") from exc
    info = manifest_info(meta)
    digest = hashlib.sha256(raw)
    assets = {}
    if info["views"] or info["commands"] or info["activate"]:
        assets["ui.js"] = (folder / "ui.js").read_bytes()
        if (folder / "ui.css").is_file():
            assets["ui.css"] = (folder / "ui.css").read_bytes()
        for content in assets.values():
            digest.update(content)
    server = None
    if info["actions"]:
        server = folder / "server.py"
        # An embedded Python distribution can ship only compiled modules.
        if not server.is_file() and folder.parent == BUILTIN:
            server = folder / "server.pyc"
        digest.update(server.read_bytes())
    manifest = {**info, "css": "ui.css" in assets, "build": digest.hexdigest()[:16]}
    return Package(manifest, assets, server)


class NoCompatibleRelease(ValueError):
    pass


def resolve(index, key, api=API_VERSION):
    """Select one immutable revision from a local release index."""
    package_id(key)
    if not isinstance(index, dict) or not isinstance(index.get(key), dict):
        raise ValueError(f"no package {key!r} in this index")
    entry = index[key]
    repo = entry.get("repository")
    if not isinstance(repo, str) or not repo.startswith("https://"):
        raise ValueError(f"expected an HTTPS repository for {key}")
    if not isinstance(entry.get("releases"), list):
        raise ValueError(f"expected releases for {key}")
    seen = set()
    compatible = {}
    for release in entry["releases"]:
        if not isinstance(release, dict):
            raise ValueError(f"expected a release object for {key}")
        number = version(release.get("version"))
        if number in seen:
            raise ValueError(f"duplicate release {key} {release['version']}")
        seen.add(number)
        commit = release.get("commit")
        if not isinstance(commit, str) or not re.fullmatch(r"[a-f0-9]{40}", commit):
            raise ValueError(f"expected a full commit id for {key} {release['version']}")
        if supports(release.get("apiVersion"), api):
            compatible[number] = release
    if not compatible:
        raise NoCompatibleRelease(f"no release of {key} supports extension API {api}")
    release = compatible[max(compatible)]
    return {"id": key, "repository": repo, "version": release["version"],
            "apiVersion": release["apiVersion"], "commit": release["commit"]}
