"""Review saves observed by a local work folder.

Markdown already has a merge base. Its changes are journaled with the note
ops. Other text files are read in place, so by the time a scan detects a
save the previous version is gone. Keep one compressed copy per page in
vaults.db, never in a workspace export. A sync, an agent and a decision
advance the same copy under the file lock. The journal's open suggestions
supply the difference from that copy back to the last accepted version.
"""

from pathlib import Path

from . import agent_changes, file_changes, folder_links
from .documents import text
from .logbuf import log
from .storage import content_digest
from .vault import disk, store
from .work_folders import ignore_rules


def reviewing(link: dict) -> bool:
    """While Reviewing follows the folder maker at the time of observation."""
    mode = folder_links.external_review(link)
    return mode == "always" or (mode == "reviewing" and agent_changes.reviewing(link["created_by"]))


def _eligible(path: str) -> bool:
    return not (file_changes.is_build(path) or text.is_secret(path))


def _read(root: Path, path: str) -> bytes | None:
    """Read only a local, bounded file, including if it grew after the scan."""
    st = disk.lstat(root, path)
    if st is None or disk._placeholder(st) or st.st_size > file_changes.FILE_MAX:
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
                if row["kind"] == "file" and _eligible(path) and ignore_rules.tracks(rules, path)}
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
    if link and folder_links.external_review(link) != "off" and _eligible(path):
        store.set_review_base(link["id"], page, data if len(data) <= file_changes.FILE_MAX else None)


def pending(link: dict, page: str, data: bytes) -> bool:
    """A decision must not advance over an external save still to be reviewed."""
    if not reviewing(link):
        return False
    base = store.review_base(link["id"], page)
    return base is not None and base != data


def observe(link: dict, page: str, path: str, data: bytes, *, track: bool) -> None:
    """A verified version under file_changes.lock. A missing base starts
    tracking without a suggestion. Even in Editing the baseline advances."""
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
            file_changes.journal_file(link["workspace_id"], page, path,
                                      file_changes.Text.of(old[0], content_digest(base)),
                                      file_changes.Text.of(new[0], content_digest(data)),
                                      turn=None, left=file_changes.TURN_MAX)
    store.set_review_base(link["id"], page, data)


def synced(link: dict, path: str, row: dict, *, is_text: bool, track: bool) -> bool:
    """The vault has installed this version. Verify it is still on disk
    under the same lock as a turn and Reject. Never compare a turn's
    intermediate writes. Fold before settling the existing suggestions.
    False requests another look even if the stat stays the same."""
    from .local_agents import runner

    ws, page = link["workspace_id"], row["page_id"]
    try:
        with file_changes.lock(link["id"]):
            if folder_links.external_review(link) != "off":
                if not is_text or not _eligible(path) or not row["hash"] or row["size"] > file_changes.FILE_MAX:
                    store.set_review_base(link["id"], page, None)
                elif runner.at_work([link["id"]]):
                    return False
                else:
                    data = _read(folder_links.dest_of(link), path)
                    if data is None or content_digest(data) != row["hash"]:
                        return False
                    observe(link, page, path, data, track=track)
            if is_text:
                file_changes.settle(ws, page)
        return True
    except Exception:
        log.exception(f"[external-edits] could not review {page} in {link['id']}")
        return False
