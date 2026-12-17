"""Whether a workspace is kept in step by something else that writes it too
(docs/dev/work_folders.md "A work folder of another server"): a clone, which
copies another workspace, and a Zotero link, which keeps one in step with a
library. No vault pushes everything into such a workspace: the computer asks
before it makes one of its own (gamma/folder_links.py ``check_vault``), and
every server asks before a vault's mark lands on one of its folders, a
computer's of another server among them (gamma/ops.py ``tree_rule``). A
share host's workspace a publication writes into is a copy too, whose
stored text documents the text editor keeps read-only (gamma/text_editor.py
``Source.readonly``)."""

from ..db import connect_users_db


def cloned(ws: str) -> bool:
    """Whether ``ws`` is a clone of another workspace (a mirror of all its
    pages), which takes every version of a page from there."""
    from ..sync_engine import get_mirror  # local: it imports the routers

    mirror = get_mirror(ws)
    return mirror is not None and mirror["page_filter"] is None


def published_into(ws: str) -> bool:
    """Whether a publishing server's mirror writes into ``ws``: it holds a
    token of the share host's exchange (gamma/publish.py), so its pages
    are copies of pages that server keeps. Nothing tells those pages from
    ones made in the workspace, so the answer is the whole workspace's."""
    from ..publish import TOKEN_PREFIX  # local: it imports the sync engine

    with connect_users_db() as conn:
        row = conn.execute("SELECT 1 FROM integration_tokens WHERE workspace_id = ? AND scope = 'write' "
                           "AND substr(name, 1, ?) = ?", (ws, len(TOKEN_PREFIX), TOKEN_PREFIX)).fetchone()
    return row is not None


def kept_elsewhere(ws: str) -> str:
    """Why nothing may push everything into ``ws`` ("" when it may): a clone
    copies another workspace and a Zotero link keeps one in step with a
    library, and each writes it too."""
    if cloned(ws):
        return "This workspace is a clone of another: a vault in it pulls, or pushes PDFs, but cannot push everything."
    with connect_users_db() as conn:
        if conn.execute("SELECT 1 FROM zotero_links WHERE workspace_id = ?", (ws,)).fetchone():
            return ("This workspace is kept in step with a Zotero library: a vault in it pulls, or pushes PDFs, "
                    "but cannot push everything.")
    return ""
