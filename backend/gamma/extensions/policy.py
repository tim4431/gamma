"""What this server may do with packages: install them, read the directory."""

import os

from .. import config, server_options, server_settings, version


def access():
    """Whether admins install from GitHub ("manage"), only the operator's
    folders run ("operator"), or extensions are off or this is a hosted, demo
    or store build, which contacts neither site ("restricted")."""
    if (os.environ.get("GAMMA_EXTENSIONS_DIR") == "" or config.hosted()
            or version.UPDATES in ("app", "mas", "store") or server_settings.demo_mode()):
        return "restricted"
    return "manage" if server_options.extension_install_enabled() else "operator"


def install_switch():
    """Who decides whether admins install: the admins themselves ("admin"),
    GAMMA_EXTENSION_INSTALL ("environment"), or nobody (""), where this is
    never allowed or, on the desktop, always."""
    if access() == "restricted":
        return ""
    if config.extension_install_override() is not None:
        return "environment"
    return "" if config.desktop_server() else "admin"


def online():
    """Whether the directory, its documentation and update checks may use
    the network. Asked again before each request, so the switch acts at once."""
    return access() != "restricted" and server_options.get("extension_directory")
