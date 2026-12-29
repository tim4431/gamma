"""LaTeX completions read only the workspace's saved source snapshot.
No TeX expansion, project scripts, GitHub requests or external lookups.
"""

import re

from ..documents import text

MAX_KEYS = 4_000
_KEY = re.compile(r"[\w:./+@-]{1,180}")
# Consume a pair of backslashes or an escaped percent before looking for a
# comment. Recognize plain labels and manually written bibliography items.
_TEX = re.compile(r"\\\\|\\%|%[^\n\r]*|\\(label|bibitem)(?:\[[^]\n]*\])?\{([^{}\n]*)\}")


def _entries(data: bytes, bib: bool):
    decoded = text.decode(data)
    if decoded.binary or decoded.bad:
        return
    if bib:
        if decoded.text.count("\n") + decoded.text.count("\r") > 200_000:
            return
        for _, _, key, title in text.bib_entries(text.split_lines(decoded.text)):
            yield "cite", key, title
    else:
        for match in _TEX.finditer(decoded.text):
            if match[1]:
                yield "ref" if match[1] == "label" else "cite", match[2], ""


def references(ws, work):
    found = {"cite": {}, "ref": {}}
    for path, file in sorted(work.files.items()):
        name = path.lower()
        if not name.endswith((".bib", ".tex", ".ltx")) or file.doc["size"] > 4 << 20:
            continue
        for kind, key, title in _entries(file.read(ws), name.endswith(".bib")):
            if len(found[kind]) < MAX_KEYS and _KEY.fullmatch(key):
                found[kind].setdefault(key, {"key": key, "path": path, "title": title})
    return {kind: list(entries.values()) for kind, entries in found.items()}
