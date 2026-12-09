"""Zotero's coloured tags ↔ the workspace's flags in a Zotero link's round
(docs/dev/zotero_sync.md#coloured-tags-and-flags). Zotero keeps a library's
coloured tags in one setting, ``tagColors`` (``[{name, color}]``, the list's
order their positions); the workspace's flags are labels with an icon
(gamma/flags.py), in the label tree's order. One pass after the
collections pass (``tag_colors_pass``) merges the two three ways against
the row ``setting:tagColors`` keeps (``zotero_merge.tag_colors_merge``):
Gamma's side first, in one transaction under a check that the label tree
is as read, with what Zotero holds as the row's ``zbase`` and Gamma's
pending change kept in its ``gbase``; then Zotero's write, and only once
Zotero has it, both bases as the result and the queue entry done. A flag's
glyph is Gamma's alone: one made from a coloured tag takes the plain flag,
one recoloured keeps its own. Of the engine's parts it imports only
gamma/zotero_sync_rows.py.
"""

import json

from fractional_indexing import generate_key_between

from . import sync_engine, zotero_local
from . import zotero_remote as zr
from .blocks_store import LABELS, new_block_id, write_lock
from .db import connect_pages_db, page_now
from .flags import PLAIN, read_flag
from .zotero_merge import color_entries, fold_label, sendable, tag_colors_merge
from .zotero_sync_rows import KEPT_HERE, Round, new_row, read_rows, write_rows
from .zotero_web import ZoteroConflict

KEY = zr.TAG_COLORS_ID
MARKS = ("first", "restore", "reread")  # a row to read Zotero's side for afresh: a force, a restore, a refused write


def tag_colors_due(r: Round) -> bool:
    """Whether the round looks at the coloured tags: their entry, while one
    is queued (Zotero listed a change of them, the label tree changed here,
    a pass failed), once it is due; without one, no row yet (a link older
    than the pass, a first round: Zotero may hold coloured tags no listing
    would show again) or a row a force, a restore or a refused write
    marked."""
    if KEY in r.excluded:
        return False
    with connect_pages_db(r.ws) as conn:
        if conn.execute("SELECT 1 FROM zotero_queue WHERE id = ?", (KEY,)).fetchone():
            return bool(zr.due(conn, [KEY], now=page_now()))
        row = read_rows(conn, "key = ?", (KEY,)).get(KEY)
    return row is None or any(row["detail"].get(mark) for mark in MARKS)


def _labels(conn) -> list[tuple]:
    """The label tree as the pass reads it, in order: ``(id, name,
    position, the stored flag)``; what the check compares."""
    return [(lid, name or "", position or "", json.loads(props or "{}").get("flag"))
            for lid, name, position, props in conn.execute(
                "SELECT id, content, position, properties FROM unified_blocks WHERE page_id = ? AND parent_id = ? "
                "ORDER BY position, id", (LABELS, LABELS))]


def _flags(labels) -> list[dict]:
    """The workspace's flags as the merge reads them, ``[{name, color}]`` in
    the label tree's order, a name (folded) once: the first."""
    out, seen = [], set()
    for _lid, name, _position, stored in labels:
        flag = read_flag(stored)
        if flag and name.strip() and fold_label(name) not in seen:
            seen.add(fold_label(name))
            out.append({"name": name, "color": flag["color"]})
    return out


def _label_ops(labels, result) -> list[dict]:
    """The ops on the label tree that make the flags ``result`` in its
    order: an entry's label (the first in the tree whose name it is,
    ``fold_label``, as the item sync files a tag) made a flag of the plain
    glyph or recoloured with its own glyph kept, a missing one made (a
    coloured tag no item carries yet), a flag the result does not name made
    plain again (the label and its pages stay), and each flag out of order
    moved after the one before it, plain labels keeping their places."""
    by_fold, stored, positions = {}, {}, {}
    for lid, name, position, flag in labels:
        by_fold.setdefault(fold_label(name), lid)
        stored[lid], positions[lid] = flag, position
    ops, made, order = [], {}, []
    for entry in result:
        lid = by_fold.get(fold_label(entry["name"]))
        look = {"icon": PLAIN, "color": entry["native"]}
        if lid is None:
            lid = new_block_id()
            made[lid] = {"op": "insert", "id": lid, "parent": LABELS, "content": entry["name"].strip(),
                         "props": {"flag": look}}
            by_fold[fold_label(entry["name"])] = lid
        else:
            flag = read_flag(stored[lid])
            if flag is None:
                ops.append({"op": "set", "id": lid, "props": {"flag": look}})
            elif flag["color"] != entry["native"]:
                ops.append({"op": "set", "id": lid, "props": {"flag": {**stored[lid], "color": entry["native"]}}})
        order.append(lid)
    kept = set(order)
    ops += [{"op": "set", "id": lid, "props": {"flag": None}}
            for lid, *_ in labels if read_flag(stored[lid]) and lid not in kept]
    before = None
    for lid in order:
        at = positions.get(lid) or None
        if at is not None and (before is None or at > before):
            before = at
            continue
        after = min((p for other, p in positions.items() if other != lid and p and (before is None or p > before)),
                    default=None)
        key = generate_key_between(before, after)
        if lid in made:
            made[lid]["position"] = key
        else:
            ops.append({"op": "move", "id": lid, "parent": LABELS, "position": key})
        positions[lid], before = key, key
    return list(made.values()) + ops


def _pairs(entries) -> list[tuple]:
    return [(entry["name"], entry["color"]) for entry in entries]


def _delete(r: Round, read: list[dict]) -> int:
    """Zotero's coloured tags removed while they are still ``read``: Zotero's
    one-setting DELETE checks no version, so the multi-setting one, against
    the library version a read of every setting answers (ZoteroConflict
    when the library moved since, or the coloured tags are no longer as
    read). 0, the version a setting Zotero no longer holds has."""
    found, at = r.client.settings(r.library, 0)
    if zr.TAG_COLORS not in found:
        return 0
    if color_entries(found[zr.TAG_COLORS]["value"]) != read:
        raise ZoteroConflict("the coloured tags changed in Zotero meanwhile", 412)
    r.client.delete_settings(r.library, [zr.TAG_COLORS], at)
    return 0


def tag_colors_pass(r: Round) -> None:
    """One pass over the coloured tags (see the module doc). Zotero's side is
    read when something says it moved (the listing named a change or a
    removal, a force, a restore, a refused write) or there is no row yet;
    else it is the row's ``zbase``."""
    now = page_now()
    with connect_pages_db(r.ws) as conn:
        entries = zr.take(conn, now=now, kinds="setting")
        row = read_rows(conn, "key = ?", (KEY,)).get(KEY)
        labels = _labels(conn)
    listed = {entry.id: entry.version for entry in entries}
    detail = row["detail"] if row else {}
    if row is None or any(detail.get(mark) for mark in MARKS) or max(listed.values(), default=0) > row["version"]:
        value, version = r.client.setting(r.library, zr.TAG_COLORS)
        z = color_entries(value)
    else:
        z, version = color_entries(row["zbase"]), row["version"]
    first = row is None or bool(detail.get("first"))
    forced = r.link["status"].get("forced") if row is not None and detail.get("first") else ""
    # a backup restored: Gamma's base blanked, as a restored item's, so every restored flag reads as changed
    # here and wins over what Zotero did since (a coloured tag Zotero added since stays, one it kept is Gamma's)
    restored = bool(detail.get("restore"))
    adopt = "mine" if restored else r.adopt or ("theirs" if first else "")
    merged = tag_colors_merge(z, None if first else color_entries(row["zbase"]), _flags(labels),
                              None if first or restored else color_entries(row["gbase"]), adopt=adopt,
                              force=forced if forced in ("pull", "push") else "")
    result = [{"name": e["name"], "color": e["color"]} for e in merged.result]
    sent = sendable(result, held=[e["name"] for e in z])
    in_step = _pairs(sent) == _pairs(z)
    # Gamma's side and what Zotero holds; a change of Gamma's not in Zotero yet stays one (``synced``)
    held = new_row(KEY, "setting", version=version, zbase={"entries": z},
                   gbase={"entries": result if in_step else merged.synced}, synced_at=page_now())
    ops = _label_ops(labels, merged.result)
    pushes = r.pushes and not in_step

    def rows(conn):
        write_rows(conn, [held])
        if not pushes:
            zr.done(conn, listed)

    try:
        zotero_local.apply(r.ws, LABELS, ops, check=lambda conn: _labels(conn) == labels, rows=rows)
    except zotero_local.Changed:
        r.decide_again(KEY)  # a label changed while the pass decided: nothing written; decided again soon
        return
    _note(r, merged, pulled=len(ops))
    if not pushes:
        return
    try:
        version = r.client.put_setting(r.library, zr.TAG_COLORS, sent, version) if sent else _delete(r, z)
    except ZoteroConflict:
        # Zotero's coloured tags moved on since they were read: read again, at once
        with connect_pages_db(r.ws) as conn:
            write_lock(conn)
            write_rows(conn, [{**held, "detail": {"reread": True}}])
            conn.commit()
        r.decide_again(KEY)
        return
    with connect_pages_db(r.ws) as conn:
        write_lock(conn)
        write_rows(conn, [{**held, "version": version, "zbase": {"entries": sent}, "gbase": {"entries": result},
                           "synced_at": page_now()}])
        zr.done(conn, listed)
        conn.commit()
    sync_engine._note(r.ws, LABELS, "pushed", f"coloured tags: {len(sent)} flags", report=r.report)


def _note(r: Round, merged, pulled: int) -> None:
    """The pass's log lines: the flags Zotero's coloured tags changed here,
    and each coloured tag both sides changed differently, with the side
    kept."""
    if pulled:
        sync_engine._note(r.ws, LABELS, "pulled", f"coloured tags: {pulled} flag changes", report=r.report)
    for name, side in merged.conflicts:
        kept = "Zotero's colour is taken" if side == "zotero" else (
            "Gamma's is kept" if r.pushes else KEPT_HERE)
        sync_engine._note(r.ws, LABELS, "kept here" if side == "gamma" else "pulled",
                          f"the coloured tag “{name}” changed on both sides: {kept}", report=r.report)
