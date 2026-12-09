"""Flags on the server (docs/dev/home_library.md "Flags"): a label of the
label tree whose ``properties.flag`` is ``{icon, color}``. The server
stores and syncs the property as it does any; the Zotero link is the one
reader (gamma/zotero_sync_flags.py, Zotero's coloured tags), and reads it
as frontend/src/library/flags.js ``readFlag`` does: tests/shared/flags.json
holds the two to one rule."""

from .colors import nearest

# The nine colours (the strip groups', frontend/src/workspace/stripGroups.js)
# and each glyph's own colour, what a flag of it takes when its stored one is
# none of the nine; a glyph this release lacks reads as the plain flag.
COLORS = ("blue", "red", "yellow", "green", "pink", "purple", "cyan", "orange", "grey")
ICON_COLORS = {"star": "yellow", "flag": "red", "todo": "blue", "done": "green", "important": "orange",
               "question": "purple", "heart": "pink", "bookmark": "cyan", "idea": "yellow", "clock": "grey"}
PLAIN = "flag"

# Each colour as a Zotero coloured tag's ``#RRGGBB``: Zotero's own palette (its
# tag colour picker, chrome/content/zotero/tagColorChooser), and for yellow,
# which that palette lacks, Zotero's highlight yellow.
ZOTERO_COLORS = {"red": "#FF6666", "orange": "#FF8C19", "grey": "#999999", "green": "#5FB236", "cyan": "#009980",
                 "blue": "#2EA8E5", "purple": "#A28AE5", "pink": "#A6507B", "yellow": "#FFD400"}
_BY_HEX = {hexa: name for name, hexa in ZOTERO_COLORS.items()}


def read_flag(value) -> dict | None:
    """A label's ``flag`` property as the flag it makes, ``{icon, color}``,
    or None for a plain label (anything but an object)."""
    if not isinstance(value, dict):
        return None
    icon = value.get("icon") if value.get("icon") in ICON_COLORS else PLAIN
    color = value.get("color") if value.get("color") in COLORS else ICON_COLORS[icon]
    return {"icon": icon, "color": color}


def gamma_color(hexa) -> str | None:
    """The colour of the nine nearest to a Zotero colour (``#RRGGBB``), by
    gamma/colors.py ``nearest``; None for what is no colour."""
    found = nearest(hexa, list(ZOTERO_COLORS.values())) if isinstance(hexa, str) else None
    return _BY_HEX.get(found.upper()) if isinstance(found, str) else None
