"""What this server may do with packages: install them, read the directory."""

import os

from .. import config, server_options, server_settings, version
from .manifest import BUILTIN


def access():
    """Whether admins install from GitHub ("manage"), only the operator's
    folders and the bundled packages run ("operator"), or this is a hosted,
    demo or store build, which contacts neither site ("restricted")."""
    if (not os.environ.get("GAMMA_EXTENSIONS_DIR", str(BUILTIN)) or config.hosted()
            or version.UPDATES in ("app", "mas", "store") or server_settings.demo_mode()):
        return "restricted"
    return "manage" if config.extension_install_enabled() else "operator"


def online():
    """Whether the directory, its documentation and update checks may use
    the network. Asked again before each request, so the switch acts at once."""
    return access() != "restricted" and server_options.get("extension_directory")
