"""Zotero's coloured tags ↔ the workspace's flags (gamma/zotero_sync_flags.py,
docs/dev/zotero_sync.md#coloured-tags-and-flags) against the fake Zotero
(zotero_fake.py): coloured tags arrive as flags in their order, a label of
that name already carried by a page becoming the flag, and a round after a
round writes nothing; a flag made, recoloured, moved or taken off here goes
to Zotero, the glyph staying Gamma's own; a custom Zotero colour survives,
and a Zotero recolour keeps the glyph; both sides changing one coloured tag
keep Gamma's, different ones merge; receive only pulls and pushes once
two-way; a write Zotero refuses as stale is decided again; force pull and
push. Rounds run through ``POST …/sync?wait=1``. Accounts are ``zf_…``."""

import json

from fractional_indexing import generate_key_between
from zotero_engine import (LIB, _edit, _force, _link, _sync, _writes, background, fake, held, idle, made,  # noqa: F401
                           me, owner_id)

from pathlib import Path

from gamma import flags, ws_backup
from gamma.blocks_store import LABELS
from gamma.db import connect_pages_db
from gamma import zotero_remote as zr

USER, PASSWORD = "zf_owner", "pw-zf_owner-123"
SETTING = "settings/tagColors"


def _labels(ws) -> list[tuple]:
    """``(id, name, flag)`` of the label tree, in order."""
    with connect_pages_db(ws) as conn:
        return [(lid, name, json.loads(props or "{}").get("flag")) for lid, name, props in conn.execute(
            "SELECT id, content, properties FROM unified_blocks WHERE page_id = ? AND parent_id = ? "
            "ORDER BY position, id", (LABELS, LABELS))]


def _flags(ws) -> list[tuple]:
    """``(name, colour)`` of the workspace's flags, in order."""
    return [(name, flag["color"]) for _, name, flag in _labels(ws) if flag]


def _label(ws, name) -> tuple:
    return next((lid, flag) for lid, n, flag in _labels(ws) if n == name)


def _colours(fake) -> list[tuple]:
    return [(e["name"], e["color"]) for e in fake.setting(LIB, "tagColors") or []]


def _flag_ops(ws, owner, batch):
    return _edit(ws, owner, LABELS, batch)


def _before_every_label(ws) -> str:
    with connect_pages_db(ws) as conn:
        first = conn.execute("SELECT MIN(position) FROM unified_blocks WHERE page_id = ? AND parent_id = ?",
                             (LABELS, LABELS)).fetchone()[0]
    return generate_key_between(None, first)


def test_a_stored_flag_reads_as_the_app_reads_it():
    """tests/shared/flags.json: the server reads a label's ``flag`` as
    library/flags.js ``readFlag`` does, with its nine colours and each
    glyph's own."""
    shared = json.loads((Path(__file__).resolve().parents[2] / "tests" / "shared" / "flags.json").read_text(encoding="utf-8"))
    assert list(flags.COLORS) == shared["colors"] and flags.ICON_COLORS == shared["icons"]
    for stored, read in shared["read"]:
        assert flags.read_flag(stored) == read, stored
    assert set(flags.ZOTERO_COLORS) == set(flags.COLORS)
    assert all(flags.gamma_color(hexa) == name for name, hexa in flags.ZOTERO_COLORS.items())


def test_coloured_tags_arrive_as_flags_in_their_order_and_a_round_after_a_round_writes_nothing(me, made, fake):
    fake.set_setting(LIB, "tagColors", [{"name": "transformers", "color": "#FF6666"},
                                         {"name": "Later", "color": "#576DD9"}])
    ws = _link(me)
    _sync(me, ws)
    # "transformers" is the tag of an item: its label, the one its page carries, is the flag; "Later", a coloured
    # tag no item carries, a label of its own; Zotero's indigo is the nearest of the nine, purple
    assert _flags(ws) == [("transformers", "red"), ("Later", "purple")]
    tid, flag = _label(ws, "transformers")
    assert flag == {"icon": "flag", "color": "red"}
    with connect_pages_db(ws) as conn:
        carriers = [r[0] for r in conn.execute("SELECT id FROM unified_blocks WHERE parent_id = 'root' AND EXISTS "
                                               "(SELECT 1 FROM json_each(properties, '$.labels') l WHERE l.value = ?)",
                                               (tid,))]
    assert carriers, "the item's page carries the flag"
    assert not [w for w in _writes(fake) if SETTING in w[1]], "nothing to send: Zotero's are the flags"
    for _ in range(2):
        calls, labels = len(fake.calls), _labels(ws)
        _sync(me, ws)
        assert _writes(fake, calls) == [] and _labels(ws) == labels


def test_a_flag_made_recoloured_moved_and_taken_off_here_goes_to_zotero(me, made, fake, owner_id):
    ws = _link(me)
    _sync(me, ws)
    assert fake.setting(LIB, "tagColors") is None
    _flag_ops(ws, owner_id, [{"op": "insert", "id": "zfStar", "parent": LABELS, "content": "Starred",
                              "props": {"flag": {"icon": "star", "color": "yellow"}}},
                             {"op": "insert", "id": "zfTodo", "parent": LABELS, "content": "To read",
                              "props": {"flag": {"icon": "todo", "color": "blue"}}}])
    _sync(me, ws)
    assert _colours(fake) == [("Starred", "#FFD400"), ("To read", "#2EA8E5")]
    first = _labels(ws)[0][0]
    _flag_ops(ws, owner_id, [{"op": "set", "id": "zfStar", "props": {"flag": {"icon": "star", "color": "green"}}},
                             {"op": "move", "id": "zfTodo", "parent": LABELS, "position": _before_every_label(ws)}])
    _sync(me, ws)
    assert _colours(fake) == [("To read", "#2EA8E5"), ("Starred", "#5FB236")]
    assert _label(ws, "Starred")[1] == {"icon": "star", "color": "green"}, "the glyph is Gamma's own"
    _flag_ops(ws, owner_id, [{"op": "set", "id": "zfTodo", "props": {"flag": None}}])
    _sync(me, ws)
    assert _colours(fake) == [("Starred", "#5FB236")]
    _flag_ops(ws, owner_id, [{"op": "set", "id": "zfStar", "props": {"flag": None}}])
    _sync(me, ws)
    assert fake.setting(LIB, "tagColors") is None, "the last flag taken off removes Zotero's coloured tags"
    assert ("DELETE", f"/{LIB}/settings?settingKey=tagColors") in _writes(fake)
    assert first in [lid for lid, *_ in _labels(ws)], "an unflagged label stays"
    # a setting Zotero no longer holds is version 0 again: made anew, it is no stale write
    _flag_ops(ws, owner_id, [{"op": "set", "id": "zfStar", "props": {"flag": {"icon": "star", "color": "yellow"}}}])
    _sync(me, ws)
    assert _colours(fake) == [("Starred", "#FFD400")]


def test_a_custom_zotero_colour_survives_and_a_zotero_recolour_keeps_the_glyph(me, made, fake, owner_id):
    fake.set_setting(LIB, "tagColors", [{"name": "Starred", "color": "#E01111"}])
    ws = _link(me)
    _sync(me, ws)
    sid, flag = _label(ws, "Starred")
    assert flag == {"icon": "flag", "color": "red"}
    # the glyph changed here, the colour not: nothing goes; a flag made here goes beside Zotero's own red
    _flag_ops(ws, owner_id, [{"op": "set", "id": sid, "props": {"flag": {"icon": "star", "color": "red"}}}])
    calls = len(fake.calls)
    _sync(me, ws)
    assert not [w for w in _writes(fake, calls) if SETTING in w[1]]
    _flag_ops(ws, owner_id, [{"op": "insert", "id": "zfTodo2", "parent": LABELS, "content": "To read",
                              "props": {"flag": {"icon": "todo", "color": "blue"}}}])
    _sync(me, ws)
    assert _colours(fake) == [("Starred", "#E01111"), ("To read", "#2EA8E5")]
    # Zotero recolours its custom red: a Zotero change, never read as Gamma's
    fake.set_setting(LIB, "tagColors", [{"name": "Starred", "color": "#5FB236"}, {"name": "To read", "color": "#2EA8E5"}])
    _sync(me, ws)
    assert _label(ws, "Starred")[1] == {"icon": "star", "color": "green"}
    assert _colours(fake) == [("Starred", "#5FB236"), ("To read", "#2EA8E5")]


def test_both_sides_changing_one_coloured_tag_keep_gammas_and_different_ones_merge(me, made, fake, owner_id):
    fake.set_setting(LIB, "tagColors", [{"name": "A", "color": "#FF6666"}, {"name": "B", "color": "#2EA8E5"},
                                         {"name": "C", "color": "#999999"}])
    ws = _link(me)
    _sync(me, ws)
    fake.set_setting(LIB, "tagColors", [{"name": "A", "color": "#5FB236"}, {"name": "B", "color": "#2EA8E5"},
                                         {"name": "C", "color": "#FF8C19"}])
    a, b = _label(ws, "A")[0], _label(ws, "B")[0]
    _flag_ops(ws, owner_id, [{"op": "set", "id": a, "props": {"flag": {"icon": "flag", "color": "pink"}}},
                             {"op": "set", "id": b, "props": {"flag": {"icon": "flag", "color": "purple"}}}])
    _sync(me, ws)
    assert _flags(ws) == [("A", "pink"), ("B", "purple"), ("C", "orange")]
    assert _colours(fake) == [("A", "#A6507B"), ("B", "#A28AE5"), ("C", "#FF8C19")]


def test_receive_only_pulls_and_sends_its_own_once_two_way(me, made, fake, owner_id):
    fake.set_setting(LIB, "tagColors", [{"name": "A", "color": "#FF6666"}])
    ws = _link(me)
    _sync(me, ws)
    me.patch(f"/api/zotero/links/{ws}", json={"mode": "pull"})
    _flag_ops(ws, owner_id, [{"op": "insert", "id": "zfMine", "parent": LABELS, "content": "Mine",
                              "props": {"flag": {"icon": "heart", "color": "pink"}}}])
    fake.set_setting(LIB, "tagColors", [{"name": "A", "color": "#5FB236"}])
    calls = len(fake.calls)
    _sync(me, ws)
    assert _flags(ws) == [("A", "green"), ("Mine", "pink")] and _writes(fake, calls) == []
    me.patch(f"/api/zotero/links/{ws}", json={"mode": "two-way"})
    _sync(me, ws)
    assert _colours(fake) == [("A", "#5FB236"), ("Mine", "#A6507B")]


def test_a_write_zotero_refuses_as_stale_is_decided_again(me, made, fake, owner_id):
    ws = _link(me)
    _sync(me, ws)
    _flag_ops(ws, owner_id, [{"op": "insert", "id": "zfMade", "parent": LABELS, "content": "Made here",
                              "props": {"flag": {"icon": "idea", "color": "yellow"}}}])
    # another Zotero client colours a tag just before the write lands: it is refused, read again, and both kept
    fake.on_request(SETTING, lambda: fake.set_setting(LIB, "tagColors", [{"name": "Theirs", "color": "#FF6666"}]),
                    method="PUT")
    _sync(me, ws)
    with connect_pages_db(ws) as conn:
        assert json.loads(conn.execute("SELECT detail FROM zotero_objects WHERE key = ?",
                                       (zr.TAG_COLORS_ID,)).fetchone()[0]) == {"reread": True}
    _sync(me, ws)
    # both new, each first on its side: the one added with none before it goes first, Gamma's ahead of Zotero's
    assert _colours(fake) == [("Made here", "#FFD400"), ("Theirs", "#FF6666")]
    assert _flags(ws) == [("Made here", "yellow"), ("Theirs", "red")]


def test_a_restored_backup_wins_over_what_zotero_did_since(me, made, fake, owner_id):
    fake.set_setting(LIB, "tagColors", [{"name": "A", "color": "#FF6666"}, {"name": "B", "color": "#2EA8E5"}])
    ws = _link(me)
    _sync(me, ws)
    snapshot = ws_backup.create(ws, label="before", by=owner_id)
    # since the backup Zotero recoloured A, took B off and coloured C; nothing changed here
    fake.set_setting(LIB, "tagColors", [{"name": "A", "color": "#5FB236"}, {"name": "C", "color": "#999999"}])
    _sync(me, ws)
    assert _flags(ws) == [("A", "green"), ("C", "grey")]
    ws_backup.restore_zip(ws, ws_backup.backup_path(ws, snapshot["name"]), "replace", by=owner_id)
    _sync(me, ws)
    assert _flags(ws) == [("A", "red"), ("B", "blue"), ("C", "grey")], "the restore stands; C, Zotero's since, too"
    assert _colours(fake) == [("A", "#FF6666"), ("B", "#2EA8E5"), ("C", "#999999")]
    calls = len(fake.calls)
    _sync(me, ws)
    assert _writes(fake, calls) == []


def test_a_flag_zotero_cannot_hold_stays_here_and_holds_back_no_other(me, made, fake, owner_id):
    ws = _link(me)
    _sync(me, ws)
    long = "x" * 300
    _flag_ops(ws, owner_id, [{"op": "insert", "id": "zfLong", "parent": LABELS, "content": long,
                              "props": {"flag": {"icon": "star", "color": "yellow"}}},
                             {"op": "insert", "id": "zfFine", "parent": LABELS, "content": "Fine",
                              "props": {"flag": {"icon": "todo", "color": "blue"}}}])
    _sync(me, ws)
    assert _colours(fake) == [("Fine", "#2EA8E5")]
    fake.set_setting(LIB, "tagColors", [{"name": "Fine", "color": "#FF6666"}])
    _sync(me, ws)
    assert _flags(ws) == [(long, "yellow"), ("Fine", "red")], "never read as taken off in Zotero"


def test_force_pull_takes_zoteros_and_force_push_gammas(me, made, fake, owner_id):
    fake.set_setting(LIB, "tagColors", [{"name": "A", "color": "#FF6666"}])
    ws = _link(me)
    _sync(me, ws)
    _flag_ops(ws, owner_id, [{"op": "insert", "id": "zfOnly", "parent": LABELS, "content": "Only here",
                              "props": {"flag": {"icon": "star", "color": "yellow"}}}])
    me.patch(f"/api/zotero/links/{ws}", json={"mode": "pull"})
    _force(me, ws, "pull")
    assert _flags(ws) == [("A", "red")], "Zotero's whole: the flag only here is a plain label again"
    assert _label(ws, "Only here")[1] is None
    me.patch(f"/api/zotero/links/{ws}", json={"mode": "two-way"})
    _flag_ops(ws, owner_id, [{"op": "set", "id": "zfOnly", "props": {"flag": {"icon": "star", "color": "yellow"}}}])
    fake.set_setting(LIB, "tagColors", [{"name": "A", "color": "#FF6666"}, {"name": "Z", "color": "#999999"}])
    _force(me, ws, "push")
    assert _colours(fake) == [("A", "#FF6666"), ("Only here", "#FFD400")], "Gamma's whole"
