"""Filename rules shared by synced folders and portable packages."""

import re

_RESERVED_RE = re.compile(r"(?i)(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(\..*)?")
_BAD_CHARS_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f]')


def refusal(name: str) -> str:
    """Why Windows refuses ``name`` as a file or directory name ("" when it
    takes it): a device name with any extension, a character it reserves, or a
    dot or space at the end."""
    if _RESERVED_RE.fullmatch(name.rstrip(" .")):
        return "is a name Windows keeps for a device"
    if _BAD_CHARS_RE.search(name):
        return "holds a character Windows refuses in a name"
    if name.endswith((" ", ".")):
        return "ends in a dot or a space, which Windows drops"
    return ""
