"""Show and resolve precisely the same line ranges. The client submits
only decisions. The server always reconstructs the bytes from both versions.
"""

from .. import file_hunks, text_editor
from ..vault.text_merge import compare_lines
from .remote import Problem

# A one-MiB file could consist of a million blank lines. Keep the response
# and the browser's line model bounded even in this case.
MAX_LINES = 50_000


def _compare(left, right):
    for data in (left, right):
        if (data.count(b"\n") + data.count(b"\r") - data.count(b"\r\n")) > MAX_LINES:
            return None
        try:
            text_editor.editable(data)
        except text_editor.NotEditable:
            return None
    return compare_lines(left, right)


def resolve(alternatives, choice):
    left, right = alternatives
    if choice == "local":
        return left
    if choice == "remote":
        return right
    if isinstance(choice, list) and left is not None and right is not None:
        compared = _compare(left, right)
        if compared:
            a, b, runs = compared
            if 1 < len(runs) == len(choice) <= file_hunks.MAX_HUNKS:
                parts, at = [], 0
                for side, (i, end, j, last) in zip(choice, runs):
                    parts.extend(a[at:i])
                    parts.extend(b[j:last] if side == "remote" else a[i:end])
                    at = end
                parts.extend(a[at:])
                result = b"".join(parts)
                try:
                    text_editor.editable(result)
                except text_editor.NotEditable:
                    raise Problem("The combined result is too large to edit. Choose one version of this file.") from None
                return result
    raise Problem("Choose a version for each conflict before pulling.", 409)


def _line(sign, raw):
    value = raw.decode("utf-8").replace("\r", "␍").replace("\ufeff", "⟨BOM⟩")
    if raw.endswith(b"\r"):
        return sign + value + "\n"
    return sign + value + ("" if raw.endswith(b"\n") else "\n\\ No newline at end of file\n")


def render(path, left, right):
    before, after = left or b"", right or b""
    sizes = {"before": len(before), "after": len(after)}
    compared = _compare(before, after)
    if not compared:
        return {**sizes, "binary": True}
    a, b, runs = compared
    # One header per decision. Split short spans of context between the
    # adjacent hunks so the same line never appears twice.
    parts = [f"--- {path}\n+++ {path}\n"] if runs else []
    for k, (i, end, j, last) in enumerate(runs):
        above = i if not k else (i - runs[k - 1][1]) // 2
        below = len(a) - end if k + 1 == len(runs) else (runs[k + 1][0] - end + 1) // 2
        above, below = min(above, file_hunks.CONTEXT), min(below, file_hunks.CONTEXT)
        old, new = end - i + above + below, last - j + above + below
        parts.append(f"@@ -{i - above + bool(old)},{old} +{j - above + bool(new)},{new} @@\n")
        parts.extend(_line(" ", line) for line in a[i - above:i])
        parts.extend(_line("-", line) for line in a[i:end])
        parts.extend(_line("+", line) for line in b[j:last])
        parts.extend(_line(" ", line) for line in a[end:end + below])
    separate = 1 < len(runs) <= file_hunks.MAX_HUNKS and left is not None and right is not None
    return {**sizes, "diff": "".join(parts), "separate": separate}
