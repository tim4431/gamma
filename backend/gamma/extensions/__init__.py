"""API v2. Discover trusted folders once at server startup.

Installation is a filesystem operation by the operator. Never load executable
files from account storage, workspace content or an API-supplied path.
"""

import hashlib
import importlib.util
import json
import os
import re
import sys
from dataclasses import dataclass
from pathlib import Path
from types import ModuleType

from ..logbuf import log

BUILTIN = Path(__file__).resolve().parent.parent / "builtin_extensions"


@dataclass(frozen=True)
class Extension:
    id: str
    manifest: dict
    assets: dict[str, bytes]
    server: ModuleType | None

    def action(self, name):
        return next((action for action in self.manifest["actions"] if action["id"] == name), None)

    def schedule_action(self, requested):
        choices = [a["id"] for a in self.manifest["actions"] if a["schedule"]]
        # An existing schedule from the single-action API has no action id.
        if not requested and len(choices) == 1:
            return choices[0]
        return requested if requested in choices else ""

    def validate(self, settings):
        validate = getattr(self.server, "validate", None)
        result = validate(settings) if validate else settings
        if not isinstance(result, dict):
            raise ValueError("The extension must return a settings object.")
        return result


def _contributions(meta, kind):
    entries = meta.get(kind, [])
    if not isinstance(entries, list):
        raise ValueError(f"expected a list of {kind}")
    ids = set()
    for entry in entries:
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


def _read(folder: Path) -> Extension:
    raw = (folder / "gamma.json").read_bytes()
    meta = json.loads(raw)
    key = meta["id"]
    if not re.fullmatch(r"[a-z][a-z0-9.-]{0,62}[a-z0-9]", key) or ".." in key:
        raise ValueError("invalid extension id")
    if type(meta["apiVersion"]) is not int or meta["apiVersion"] != 2:
        raise ValueError("expected extension API 2")
    contributions = {kind: list(_contributions(meta, kind))
                     for kind in ("views", "actions", "commands", "layouts")}
    activate = meta.get("activate", False)
    if type(activate) is not bool or not (any(contributions.values()) or activate):
        raise ValueError("expected a view, action, command, layout or activation hook")
    if not re.fullmatch(r"\d+\.\d+\.\d+", meta["version"]):
        raise ValueError("expected version x.y.z")
    if not isinstance(meta["name"], str) or not meta["name"].strip():
        raise ValueError("expected a name")
    digest = hashlib.sha256(raw)
    assets = {}
    if contributions["views"] or contributions["commands"] or activate:
        assets["ui.js"] = (folder / "ui.js").read_bytes()
        if (folder / "ui.css").is_file():
            assets["ui.css"] = (folder / "ui.css").read_bytes()
        for content in assets.values():
            digest.update(content)
    server = None
    if contributions["actions"]:
        path = folder / "server.py"
        # An embedded Python distribution can ship only compiled modules.
        if not path.is_file() and folder.parent == BUILTIN:
            path = folder / "server.pyc"
        digest.update(path.read_bytes())
        name = "_gamma_extension_" + digest.hexdigest()[:16]
        spec = importlib.util.spec_from_file_location(name, path, submodule_search_locations=[str(folder)])
        server = importlib.util.module_from_spec(spec)
        sys.modules[name] = server  # relative imports stay within this package
        try:
            spec.loader.exec_module(server)
            actions = getattr(server, "actions", {})
            if not isinstance(actions, dict) or any(not callable(actions.get(a["id"])) for a in contributions["actions"]):
                raise ValueError("server.py must export an actions dictionary with every declared action")
        except BaseException:
            sys.modules.pop(name, None)
            raise
    manifest = {"id": key, "name": meta["name"], "version": meta["version"],
                "description": str(meta.get("description", "")), "icon": str(meta.get("icon", "")),
                "css": "ui.css" in assets, "activate": activate, "apiVersion": 2,
                "build": digest.hexdigest()[:16], **contributions}
    return Extension(key, manifest, assets, server)


def discover() -> dict[str, Extension]:
    root = os.environ.get("GAMMA_EXTENSIONS_DIR", str(BUILTIN))
    found = {}
    if not root:
        return found
    try:
        folders = sorted(Path(root).expanduser().iterdir())
    except OSError as exc:
        if "GAMMA_EXTENSIONS_DIR" in os.environ:
            log.warning("[extensions] cannot list the extensions folder: %s", exc)
        return found
    for folder in folders:
        if folder.name.startswith(".") or not (folder / "gamma.json").is_file():
            continue
        try:
            extension = _read(folder)
            if extension.id in found:
                raise ValueError(f"duplicate extension id {extension.id}")
            found[extension.id] = extension
        except (Exception, SystemExit):
            log.exception("[extensions] failed to load %s", folder.name)
    return found
