"""API v2. Operator folders take precedence over managed GitHub installs.
Never load code from account storage, workspace content or a supplied path.
"""

import asyncio
import importlib.util
import os
import sys
import threading
from dataclasses import dataclass, field
from pathlib import Path
from types import ModuleType

from ..logbuf import log
from .manifest import Incompatible, inspect_package


@dataclass(frozen=True)
class Extension:
    id: str
    manifest: dict
    assets: dict[str, bytes]
    server: ModuleType | None
    retired: threading.Event = field(default_factory=threading.Event, compare=False)

    def action(self, name):
        return next((action for action in self.manifest["actions"] if action["id"] == name), None)

    def retire(self):
        self.retired.set()
        if self.server:
            _unload(self.server.__name__)

    def schedule_action(self, requested):
        choices = [a["id"] for a in self.manifest["actions"] if a["schedule"]]
        # An existing schedule from the single-action API has no action id.
        if not requested and len(choices) == 1:
            return choices[0]
        return requested if requested in choices else ""

    def _call(self, function, *args):
        """Every call into the package. A library's command line may exit,
        which would end this server, and asyncio.run may raise its own
        cancellation. Neither is an Exception, so no caller expects one."""
        try:
            return function(*args)
        except (SystemExit, asyncio.CancelledError) as exc:
            raise RuntimeError("The extension stopped unexpectedly.") from exc

    def run(self, name, ctx, args):
        return self._call(self.server.actions[name], ctx, args)

    def validate(self, settings):
        validate = getattr(self.server, "validate", None)
        result = self._call(validate, settings) if validate else settings
        if not isinstance(result, dict):
            raise ValueError("The extension must return a settings object.")
        return result


def load(folder: Path, package, *, commit="") -> Extension:
    manifest = package.manifest
    if commit:
        # Changes in relative imports count even when the entry files match.
        manifest = {**manifest, "build": commit}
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
            _unload(name)
            raise
    return Extension(manifest["id"], manifest, package.assets, server)


def _unload(name):
    for key in tuple(sys.modules):
        if key == name or key.startswith(name + "."):
            sys.modules.pop(key, None)


@dataclass
class Registry:
    installed: dict[str, Extension] = field(default_factory=dict)
    incompatible: dict[str, dict] = field(default_factory=dict)
    sources: dict[str, dict] = field(default_factory=dict)
    managed: bool = False      # whether the packages admins installed are loaded (market.follow_switch)
    # Every request takes this one, so never hold it for a download or while a
    # package's code runs.
    lock: threading.RLock = field(default_factory=threading.RLock, compare=False)
    installing: threading.Lock = field(default_factory=threading.Lock, compare=False)   # one install or removal at a time
    previews: dict = field(default_factory=dict, repr=False)
    directory: object = None   # the accepted directory.Directory, None until the first refresh
    refreshing: threading.Lock = field(default_factory=threading.Lock, compare=False)
    retry_at: float = 0        # when an automatic refresh may try again after a failure
    problem: str = ""          # why the last refresh was incomplete: "", "offline" or "limited"
    found: dict = field(default_factory=dict)   # updates.Found by id, of packages outside the directory

    def retire(self, key):
        old = self.installed.pop(key, None)
        if old:
            old.retire()
        self.incompatible.pop(key, None)
        self.sources.pop(key, None)


def discover() -> Registry:
    root = os.environ.get("GAMMA_EXTENSIONS_DIR")
    found = Registry()
    if root == "":
        return found
    try:
        folders = sorted(Path(root).expanduser().iterdir()) if root else []
    except OSError as exc:
        log.warning("[extensions] cannot list the extensions folder: %s", exc)
        folders = []
    for folder in folders:
        if folder.name.startswith(".") or not (folder / "gamma.json").is_file():
            continue
        try:
            package = inspect_package(folder)
            key = package.manifest["id"]
            if key in found.installed:
                raise ValueError(f"duplicate extension id {key}")
            found.installed[key] = load(folder, package)
            found.sources[key] = {"kind": "folder"}
            found.incompatible.pop(key, None)
        except Incompatible as exc:
            if exc.info["id"] not in found.installed:
                found.incompatible.setdefault(exc.info["id"], exc.info)
            log.warning("[extensions] %s", exc)
        except (Exception, SystemExit):
            log.exception("[extensions] failed to load %s", folder.name)
    from .. import config
    from . import directory, market
    if config.USERS_DB.is_file() and market.access() != "restricted":
        directory.restore(found)
        # GAMMA_EXTENSION_INSTALL=0 recovers from a package that breaks the
        # server, whatever the admins' switch says.
        if market.access() == "manage":
            market.restore(found)
    return found
