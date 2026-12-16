"""Review saves observed by a local work folder.

Markdown already has a merge base. Its changes are journaled with the note
ops. Other text files are read in place, so by the time a scan detects a
save the previous version is gone. Keep one compressed copy per page in
vaults.db, never in a workspace export. A sync, an agent and a decision
advance the same copy under the file lock. The journal's open suggestions
supply the difference from that copy back to the last accepted version.

Two small sets in memory go with them. A round that installs a version
while an agent works in the folder defers its comparison and leaves the
page to compare again (``compare_again``), which the next turn's copy or
the next round does. And Gamma's own writes (a decision's, the text
editor's) leave the digest they wrote for the path (``wrote``), so the
round takes those bytes at once, without waiting for a file still being
written (``written_by_gamma``). A restart loses both: a page is then
compared at its next round as always, and a write waits as any other.
"""

import stat
import threading
from pathlib import Path

from . import agent_changes, file_changes, file_hunks, folder_links
from .documents import text
from .logbuf import log
from .page_reading import Surface
from .storage import content_digest
from .vault import disk, store
from .work_folders import ignore_rules


def reviewing(link: dict, *, surface: Surface) -> bool:
    """While Reviewing follows the maker's mode for the content being changed."""
    mode = folder_links.external_review(link)
    if mode != "reviewing":
        return mode == "always"
    maker = link["created_by"]
    return agent_changes.file_reviewing(maker) if surface == "file" else agent_changes.reviewing(maker)


def eligible(path: str) -> bool:
    return not (file_changes.is_build(path) or text.is_secret(path))


def _read(root: Path, path: str) -> bytes | None:
    """Read only a local, bounded file, including if it grew after the scan."""
    st = disk.lstat(root, path)
    if st is None or not stat.S_ISREG(st.st_mode) or disk._placeholder(st) or st.st_size > file_changes.FILE_MAX:
        return None
    with disk.path(root, path).open("rb") as f:
        data = f.read(file_changes.FILE_MAX + 1)
    return data if len(data) <= file_changes.FILE_MAX else None


def seed(link: dict) -> None:
    """Off → enabled. Start at the files as they are now, including saves
    not synced yet. An unavailable file starts at its next sync instead."""
    ws, root = link["workspace_id"], folder_links.dest_of(link)
    try:
        if not folder_links.may_edit(ws, link["created_by"]):
            return
        folder_links.check_vault(link, earlier=True)
        disk.check_marker(root, link["state"]["vault"])
        rules = ignore_rules.read(root)
        rows = {path: row["page_id"] for path, row in store.files(link["id"]).items()
                if row["kind"] == "file" and eligible(path) and ignore_rules.tracks(rules, path)}
        pages = file_changes.text_pages(ws, set(rows.values()))

        def files():
            for path, page in rows.items():
                if page not in pages:
                    continue
                try:
                    data = _read(root, path)
                except OSError:
                    continue
                if data is not None and file_changes.strict(data) is not None:
                    yield page, data

        with file_changes.lock(link["id"]):
            store.set_review_bases(link["id"], files())
    except Exception:
        log.exception(f"[external-edits] could not seed folder {link['id']}")


def remember(link_id: str, page: str, path: str, data: bytes) -> None:
    """Bytes written by an agent or a review decision are already accounted for."""
    link = folder_links.get_link(link_id)
    if link and folder_links.external_review(link) != "off" and eligible(path):
        store.set_review_base(link["id"], page, data if len(data) <= file_changes.FILE_MAX else None)


_again: set[tuple[str, str]] = set()   # (link, page) a round deferred while an agent worked
_written: dict[tuple[str, str], str] = {}   # (link, path) → the digest Gamma itself last wrote there
_written_guard = threading.Lock()


def compare_again(link_id: str, page: str) -> bool:
    """Whether a round left ``page`` to compare again (``synced``), the mark
    taken: under file_changes.lock, as the round set it."""
    if (link_id, page) in _again:
        _again.discard((link_id, page))
        return True
    return False


def wrote(link_id: str, path: str, data: bytes) -> None:
    """Gamma itself wrote ``data`` at ``path`` of the vault (a decision's
    revert, the text editor's save): the round may take those bytes at
    once (``written_by_gamma``)."""
    with _written_guard:
        _written[(link_id, path)] = content_digest(data)


def last_written(link_id: str, path: str) -> str:
    """The digest Gamma itself last wrote at ``path`` of the vault ("" for
    none since the server started)."""
    with _written_guard:
        return _written.get((link_id, path), "")


def written_by_gamma(link_id: str, path: str, target: Path) -> bool:
    """Whether the file at ``target`` (``path`` of the vault) holds the bytes
    Gamma itself last wrote there (``wrote``): whole, since Gamma writes by
    an atomic replace, so the round need not wait for its writer."""
    digest = last_written(link_id, path)
    if not digest:
        return False
    try:
        with target.open("rb") as f:
            data = f.read(file_changes.FILE_MAX + 1)
    except OSError:
        return False
    return len(data) <= file_changes.FILE_MAX and content_digest(data) == digest


def pending(link: dict, page: str, data: bytes) -> bool:
    """A decision must not advance over an external save still to be reviewed."""
    if not reviewing(link, surface="file"):
        return False
    base = store.review_base(link["id"], page)
    return base is not None and base != data


def observe(link: dict, page: str, path: str, data: bytes, *, track: bool) -> None:
    """A verified version under file_changes.lock. A missing base starts
    tracking without a suggestion. Even in Editing the baseline advances.
    A tracked save that changed the text but could not be journaled (a
    line or a suggestion past the limits, the page's rows moving) is
    logged with its file: it stands, with nothing to decide."""
    base = store.review_base(link["id"], page)
    if base == data:
        return
    new = file_changes.strict(data)
    if new is None:
        store.set_review_base(link["id"], page, None)
        return
    if track and base is not None:
        old = file_changes.strict(base)
        if old is not None:
            written = file_changes.journal_file(link["workspace_id"], page, path,
                                                file_hunks.Text.of(old[0], content_digest(base)),
                                                file_hunks.Text.of(new[0], content_digest(data)),
                                                file_hunks.Author.external(), file_changes.TURN_MAX)
            if written.why and written.why != file_changes.NO_CHANGE:
                log.warning(f"[external-edits] {path}: a save in folder {link['id']} could not be kept as a "
                            f"suggestion ({written.why}); it stands as saved")
    store.set_review_base(link["id"], page, data)


def synced(link: dict, path: str, row: dict, *, is_text: bool, track: bool) -> bool:
    """The vault has installed this version. Verify it is still on disk
    under the same lock as a turn and Reject, whatever the review mode,
    before the page's file rows are measured on it (a round that read an
    older version settles nothing). Never compare a turn's intermediate
    writes: while an agent works, the page is left to compare again
    (``compare_again``). Fold before settling the existing suggestions.
    False requests another look even if the stat stays the same."""
    from .local_agents import runner

    ws, page = link["workspace_id"], row["page_id"]
    try:
        with file_changes.lock(link["id"]):
            review = folder_links.external_review(link) != "off"
            measurable = is_text and bool(row["hash"]) and row["size"] <= file_changes.FILE_MAX
            observe_path = measurable and eligible(path)
            if review and not observe_path:
                store.set_review_base(link["id"], page, None)
            if review and observe_path and runner.at_work([link["id"]]):
                _again.add((link["id"], page))
                return False
            if measurable:
                data = _read(folder_links.dest_of(link), path)
                if data is None or content_digest(data) != row["hash"]:
                    return False
                if review and observe_path:
                    _again.discard((link["id"], page))
                    observe(link, page, path, data, track=track)
            if is_text:
                file_changes.settle(ws, page)
        return True
    except Exception:
        log.exception(f"[external-edits] could not review {page} in {link['id']}")
        return False
