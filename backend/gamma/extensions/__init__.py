"""API v2. Discover trusted folders once at server startup.

Installation is a filesystem operation by the operator. Never load executable
files from account storage, workspace content or an API-supplied path.
"""

import importlib.util
import os
import sys
from dataclasses import dataclass, field
from pathlib import Path
from types import ModuleType

from ..logbuf import log
from .manifest import BUILTIN, Incompatible, inspect_package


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


def _read(folder: Path) -> Extension:
    package = inspect_package(folder)
    manifest = package.manifest
    server = None
    if package.server:
        name = "_gamma_extension_" + manifest["build"]
        spec = importlib.util.spec_from_file_location(name, package.server, submodule_search_locations=[str(folder)])
        server = importlib.util.module_from_spec(spec)
        sys.modules[name] = server  # relative imports stay within this package
        try:
            spec.loader.exec_module(server)
            actions = getattr(server, "actions", {})
            if not isinstance(actions, dict) or any(not callable(actions.get(a["id"])) for a in manifest["actions"]):
                raise ValueError("server.py must export an actions dictionary with every declared action")
        except BaseException:
            sys.modules.pop(name, None)
            raise
    return Extension(manifest["id"], manifest, package.assets, server)


@dataclass
class Registry:
    installed: dict[str, Extension] = field(default_factory=dict)
    incompatible: dict[str, dict] = field(default_factory=dict)


def discover() -> Registry:
    root = os.environ.get("GAMMA_EXTENSIONS_DIR", str(BUILTIN))
    found = Registry()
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
            if extension.id in found.installed:
                raise ValueError(f"duplicate extension id {extension.id}")
            found.installed[extension.id] = extension
            found.incompatible.pop(extension.id, None)
        except Incompatible as exc:
            if exc.info["id"] not in found.installed:
                found.incompatible.setdefault(exc.info["id"], exc.info)
            log.warning("[extensions] %s", exc)
        except (Exception, SystemExit):
            log.exception("[extensions] failed to load %s", folder.name)
    return found
