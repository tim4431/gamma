"""Who made a block and who drew a stroke (gamma/authorship.py,
docs/dev/block_centric.md "Who made a block", docs/dev/handwriting.md
"Who drew a stroke"): the server writes a block's ``made`` once and no
client can, and checks what each ink write claims about who drew its
strokes."""

import json

import pytest
from conftest import fresh_client, login, make_page, make_user

from gamma import ink as inkmod

ALICE, BOB = "au_alice", "au_bob"


@pytest.fixture(scope="module")
def alice():
    make_user(ALICE, "alicepw12345")
    return login(ALICE, "alicepw12345")


@pytest.fixture(scope="module")
def bob():
    make_user(BOB, "bobpw1234567")
    return login(BOB, "bobpw1234567")


def _share(owner, page_id, **settings):
    """``page_id`` shared, and its token: bob edits it through it."""
    owner.post(f"/api/share/{page_id}")
    r = owner.put(f"/api/share-settings/{page_id}", json=settings)
    assert r.status_code == 200, r.text
    return r.json()["token"]


def _shared(alice, title):
    """A page of alice's that bob edits: (page id, bob's query)."""
    page = make_page(alice, title)
    token = _share(alice, page["id"], audience="list", users=[{"name": BOB, "role": "edit"}])
    return page["id"], {"share": token}


def _ops(client, page_id, ops, params=None):
    r = client.post(f"/api/pages/{page_id}/ops", json={"client": "t", "ops": ops}, params=params or {})
    assert r.status_code == 200, r.text
    return r.json()


def _made(client, block_id, params=None):
    return client.get(f"/api/blocks/{block_id}", params=params or {}).json()["properties"].get("made")


# --- blocks ------------------------------------------------------------------

def test_a_block_is_made_by_its_writer_and_no_client_says_otherwise(alice):
    page = make_page(alice, "Made here")
    assert _made(alice, page["id"])["by"] == ALICE   # the page's root too
    forged = {"by": "mallory", "at": "2020-01-01T00:00:00Z"}
    _ops(alice, page["id"], [{"op": "insert", "id": "mdA", "parent": page["id"], "content": "a", "props": {"made": forged}}])
    r = alice.post("/api/blocks", json={"parent_id": page["id"], "content": "b", "properties": {"made": forged}})
    made = _made(alice, "mdA")
    assert made["by"] == ALICE and made["at"] != forged["at"]
    assert _made(alice, r.json()["id"])["by"] == ALICE
    # written once: no set changes it or takes it away, by any route
    _ops(alice, page["id"], [{"op": "set", "id": "mdA", "props": {"made": forged}}])
    alice.put("/api/blocks/mdA", json={"properties": {"made": None}})
    alice.post("/api/blocks/bulk", json={"patches": [{"id": "mdA", "properties": {"made": forged}}]})
    assert _made(alice, "mdA") == made


def test_an_undo_of_a_deletion_brings_back_who_made_the_block(alice, bob):
    page_id, q = _shared(alice, "Undo keeps the maker")
    _ops(alice, page_id, [{"op": "insert", "id": "mdU", "parent": page_id, "content": "alice's"}])
    made = _made(alice, "mdU")
    _ops(bob, page_id, [{"op": "delete", "id": "mdU"}], q)
    _ops(bob, page_id, [{"op": "insert", "id": "mdU", "parent": page_id, "content": "alice's"}], q)  # bob's undo
    assert _made(alice, "mdU") == made
    # a block bob makes is his, and a share link's visitor is named by the link
    _ops(bob, page_id, [{"op": "insert", "id": "mdB", "parent": page_id, "content": "bob's"}], q)
    assert _made(alice, "mdB")["by"] == BOB
    token = _share(alice, page_id, audience="anyone", role="edit", users=[])
    visitor = fresh_client()
    r = visitor.post(f"/api/pages/{page_id}/ops", json={"client": "v", "ops": [
        {"op": "insert", "id": "mdV", "parent": page_id, "content": "hello"}]},
        params={"share": token}, headers={"X-Gamma-Name": "Sam"})
    assert r.status_code == 200, r.text
    assert _made(alice, "mdV")["by"] == "link:Sam"


def test_a_page_written_whole_is_made_by_whoever_writes_it(alice):
    """PUT /children, a page's Duplicate: every row is its writer's."""
    page = make_page(alice, "Duplicated")
    r = alice.put(f"/api/blocks/{page['id']}/children", json={"blocks": [
        {"id": "mdD1", "content": "copied", "properties": {"made": {"by": "mallory", "at": "2020-01-01T00:00:00Z"}},
         "children": [{"id": "mdD2", "content": "under it"}]}]})
    assert r.status_code == 200, r.text
    assert _made(alice, "mdD1")["by"] == ALICE and _made(alice, "mdD2")["by"] == ALICE


def test_the_mirror_brings_who_made_a_block_as_it_is_and_a_clone_writes_as_the_origin_knows_its_owner(alice):
    from gamma import authorship, workspaces
    from gamma.db import connect_users_db, page_now
    from gamma.ops import commit_ops
    from conftest import account_of, workspace_of

    ws, me = workspace_of(ALICE), account_of(ALICE)
    page = make_page(alice, "Mirrored")
    origin = {"by": "someone_there", "at": "2026-01-02T03:04:05.000Z"}
    commit_ops(ws, page["id"], [{"op": "insert", "id": "mdM", "parent": page["id"], "content": "",
                                 "props": {"made": origin}}], actor="mirror", client="sync")
    assert _made(alice, "mdM") == origin
    assert authorship.writer_name(ws, me) == ALICE
    with connect_users_db() as conn:
        conn.execute("INSERT INTO mirrors (workspace_id, remote_url, remote_ws, token, owner, mode, status, created_at) "
                     "VALUES (?, 'https://origin.example', 'w1', 'x', ?, 'two-way', ?, ?)",
                     (ws, me, json.dumps({"remote_user": "alice_there"}), page_now()))
        conn.commit()
    try:
        assert authorship.writer_name(ws, me) == "alice_there"
        assert next(w for w in workspaces.list_for_user(me) if w["id"] == ws)["author"] == "alice_there"
        # detached, it is still the origin's copy: what is made there goes back with Link again
        with connect_users_db() as conn:
            conn.execute("UPDATE mirrors SET mode = 'off' WHERE workspace_id = ?", (ws,))
            conn.commit()
        assert authorship.writer_name(ws, me) == "alice_there"
        assert next(w for w in workspaces.list_for_user(me) if w["id"] == ws)["author"] == "alice_there"
    finally:
        with connect_users_db() as conn:
            conn.execute("DELETE FROM mirrors WHERE workspace_id = ?", (ws,))
            conn.commit()


# --- strokes -----------------------------------------------------------------

def _stroke(sid, x=100.0, **more):
    return {"id": sid, "tool": "pen", "color": "#1f1f1f", "size": 2, "opacity": 1, "pen": True, "ch": "xy",
            "pts": inkmod.encode_points([{"x": x, "y": 200.0}, {"x": x + 20, "y": 210.0}], "xy"), **more}


def _upload(client, strokes, params=None):
    body = inkmod.dumps({"format": "gamma-ink", "version": 2,
                         "space": {"kind": "pdf-page", "page": 1, "width": 612, "height": 792}, "strokes": strokes})
    r = client.post("/api/upload-ink", content=body, headers={"Content-Type": "application/json"}, params=params or {})
    assert r.status_code == 200, r.text
    return r.json()["url"]


def _save(client, bid, strokes, base, params=None):
    """The client's ink save: the upload, then the block PUT. → (status,
    the url the block names now)."""
    url = _upload(client, strokes, params)
    r = client.put(f"/api/blocks/{bid}", params=params or {},
                   json={"properties": {"ink_url": url, "ink_strokes": len(strokes)}, "base_properties": {"ink_url": base}})
    assert r.status_code == 200, r.text
    return url, r.json()["properties"]["ink_url"]


def _authors(client, bid, params=None):
    url = client.get(f"/api/blocks/{bid}", params=params or {}).json()["properties"]["ink_url"]
    ink = json.loads(client.get(url, params=params or {}).content)
    return {s["id"]: s.get("by") for s in ink["strokes"]}


def _group(alice, page_id, bid, strokes):
    url = _upload(alice, strokes)
    _ops(alice, page_id, [{"op": "insert", "id": bid, "parent": page_id, "content": "",
                           "props": {"ink_url": url, "ink_strokes": len(strokes)}}])
    return url


def test_a_stroke_keeps_who_drew_it_and_no_write_names_someone_else(alice, bob):
    page_id, q = _shared(alice, "Drawn together")
    u0 = _group(alice, page_id, "inkA", [_stroke("a", by=ALICE), _stroke("old")])   # "old": from before authors
    # bob moves alice's stroke and draws his own: the file goes as sent
    sent, stored = _save(bob, "inkA", [_stroke("a", 150, by=ALICE), _stroke("old"), _stroke("b", 300, by=BOB)], u0, q)
    assert stored == sent and _authors(alice, "inkA") == {"a": ALICE, "old": None, "b": BOB}
    # he cannot take hers, claim the old one, nor say alice drew what he did
    forged = [_stroke("a", 150, by=BOB), _stroke("old", by=BOB), _stroke("b", 300, by=BOB), _stroke("c", 400, by=ALICE)]
    sent, stored = _save(bob, "inkA", forged, stored, q)
    assert stored != sent
    assert _authors(alice, "inkA") == {"a": ALICE, "old": None, "b": BOB, "c": None}
    # a piece of an erased stroke is its root's
    pieces = [_stroke("a1", 150, by=BOB, **{"from": "a"}), _stroke("a2", 170, **{"from": "a"}), _stroke("b", 300, by=BOB)]
    _save(bob, "inkA", pieces, stored, q)
    assert _authors(alice, "inkA") == {"a1": ALICE, "a2": ALICE, "b": BOB}


def test_a_stroke_moved_to_another_group_or_put_back_by_an_undo_keeps_who_drew_it(alice, bob):
    page_id, q = _shared(alice, "Moved strokes")
    u0 = _group(alice, page_id, "inkM", [_stroke("m", by=ALICE), _stroke("n", 300, by=ALICE)])
    # bob's New note: m leaves for a group of its own, its id and author kept
    left = _upload(bob, [_stroke("n", 300, by=ALICE)], q)
    moved = _upload(bob, [_stroke("m", by=ALICE)], q)
    _ops(bob, page_id, [{"op": "set", "id": "inkM", "props": {"ink_url": left, "ink_strokes": 1},
                         "base_props": {"ink_url": u0}},
                        {"op": "insert", "id": "inkN", "parent": page_id, "content": "",
                         "props": {"ink_url": moved, "ink_strokes": 1}}], q)
    assert _authors(alice, "inkN") == {"m": ALICE}
    # bob deletes alice's group and an undo puts it back: her strokes, her block
    made = _made(alice, "inkM")
    url = alice.get("/api/blocks/inkM").json()["properties"]["ink_url"]
    _ops(bob, page_id, [{"op": "delete", "id": "inkM"}], q)
    _ops(bob, page_id, [{"op": "insert", "id": "inkM", "parent": page_id, "content": "",
                         "props": {"ink_url": url, "ink_strokes": 1}}], q)
    assert _authors(alice, "inkM") == {"n": ALICE} and _made(alice, "inkM") == made


def test_a_save_that_names_a_drawing_not_stored_here_is_refused_and_changes_nothing(alice, monkeypatch):
    from gamma.routers import blocks

    monkeypatch.setattr(blocks, "INK_WAIT_S", 0.1)
    page = make_page(alice, "Not here")
    u0 = _group(alice, page["id"], "inkX", [_stroke("x", by=ALICE)])
    r = alice.put("/api/blocks/inkX", json={"properties": {"ink_url": "/api/uploads/" + "0" * 24 + ".ink"},
                                            "base_properties": {"ink_url": u0}})
    assert r.status_code == 503
    assert alice.get("/api/blocks/inkX").json()["properties"]["ink_url"] == u0


def test_a_copy_of_a_drawing_whose_file_is_lost_keeps_no_drawing_and_goes_through(alice):
    """An insert (a paste, an undo, a move) and a tree written whole (a
    page's Duplicate) never store a reference no check read, and never
    fail over it: a new group is inserted empty, so a file not stored here
    is one that is lost. A file stored here that is no drawing reads as
    none."""
    from conftest import workspace_of
    from gamma import storage

    page = make_page(alice, "Lost files")
    lost = "/api/uploads/" + "0" * 24 + ".ink"
    _ops(alice, page["id"], [{"op": "insert", "id": "inkL", "parent": page["id"], "content": "caption",
                              "props": {"ink_url": lost, "ink_strokes": 1}}])
    assert alice.get("/api/blocks/inkL").json()["properties"]["ink_url"] == ""
    other = make_page(alice, "Lost files (copy)")
    name, _ = storage.store_file(workspace_of(ALICE), b"no drawing", ".ink")
    r = alice.put(f"/api/blocks/{other['id']}/children", json={"blocks": [
        {"id": "inkL2", "content": "caption", "properties": {"ink_url": lost}},
        {"id": "inkL3", "content": "", "properties": {"ink_url": f"/api/uploads/{name}"}}]})
    assert r.status_code == 200, r.text
    assert alice.get("/api/blocks/inkL2").json()["properties"]["ink_url"] == ""
    assert alice.get("/api/blocks/inkL3").json()["properties"]["ink_url"] == f"/api/uploads/{name}"


# --- what no write can do ------------------------------------------------------

CAROL = "carol_elsewhere"


def _imported(page_id, bid, strokes):
    """A group an import wrote (a backup's merge, insert_page_tree): its
    file's authors as they came, none of them recorded here."""
    from conftest import workspace_of
    from gamma import storage
    from gamma.blocks_store import BLOCK_COLUMNS
    from gamma.db import connect_pages_db, page_now

    ws = workspace_of(ALICE)
    name, _ = storage.store_file(ws, inkmod.dumps({
        "format": "gamma-ink", "version": 2, "space": {"kind": "pdf-page", "page": 1, "width": 612, "height": 792},
        "strokes": strokes}), ".ink")
    with connect_pages_db(ws) as conn:
        now = page_now()
        conn.execute(f"INSERT INTO unified_blocks ({BLOCK_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                     (bid, page_id, "a1", "", json.dumps({"ink_url": f"/api/uploads/{name}", "ink_strokes": len(strokes)}),
                      now, now, page_id))
        conn.commit()
    return f"/api/uploads/{name}"


def test_strokes_an_import_brought_keep_who_drew_them_through_an_erase_undone_a_copy_and_an_undo(alice, bob):
    page_id, q = _shared(alice, "Imported strokes")
    u0 = _imported(page_id, "inkI", [_stroke("i1", by=CAROL), _stroke("i2", 300, by=CAROL)])
    # bob erases i1 and undoes it: it left the group, so the workspace knows who drew it
    _sent, erased = _save(bob, "inkI", [_stroke("i2", 300, by=CAROL)], u0, q)
    _save(bob, "inkI", [_stroke("i1", by=CAROL), _stroke("i2", 300, by=CAROL)], erased, q)
    assert _authors(alice, "inkI") == {"i1": CAROL, "i2": CAROL}
    # a copy of the group, a page's Duplicate: the file a group here holds, as it holds it
    url = alice.get("/api/blocks/inkI").json()["properties"]["ink_url"]
    _ops(bob, page_id, [{"op": "insert", "id": "inkI2", "parent": page_id, "content": "",
                         "props": {"ink_url": url, "ink_strokes": 2}}], q)
    other = make_page(alice, "Imported strokes (copy)")
    r = alice.put(f"/api/blocks/{other['id']}/children", json={"blocks": [
        {"id": "inkI3", "content": "", "properties": {"ink_url": url, "ink_strokes": 2}}]})
    assert r.status_code == 200, r.text
    assert _authors(alice, "inkI2") == _authors(alice, "inkI3") == {"i1": CAROL, "i2": CAROL}
    # bob deletes the group and an undo puts it back: the file it held, as it held it
    _ops(bob, page_id, [{"op": "delete", "id": "inkI"}], q)
    _ops(bob, page_id, [{"op": "insert", "id": "inkI", "parent": page_id, "content": "",
                         "props": {"ink_url": url, "ink_strokes": 2}}], q)
    assert alice.get("/api/blocks/inkI").json()["properties"]["ink_url"] == url


def test_a_whole_group_deleted_and_brought_back_by_the_client_keeps_who_drew_it(alice, bob):
    """The ink undo, a cut's first paste and Merge into note bring a group's
    strokes back in a group inserted empty and saved after (inkEdits.js
    withGroupBlocks), not under the url it held: they left with the group,
    and are known by who drew them."""
    page_id, q = _shared(alice, "Erased whole")
    _imported(page_id, "inkWD", [_stroke("wd1", by=CAROL), _stroke("wd2", 300, by=CAROL)])
    # erased empty (the saver's DELETE), and the undo
    assert bob.delete("/api/blocks/inkWD", params=q).status_code == 200
    _ops(bob, page_id, [{"op": "insert", "id": "inkWD", "parent": page_id, "content": "",
                         "props": {"ink_url": "", "ink_strokes": 0}}], q)
    _save(bob, "inkWD", [_stroke("wd1", by=CAROL), _stroke("wd2", 300, by=CAROL)], "", q)
    assert _authors(alice, "inkWD") == {"wd1": CAROL, "wd2": CAROL}
    # a whole group merged into another note: its strokes go into a group of bob's
    _imported(page_id, "inkWE", [_stroke("we1", by=CAROL)])
    _ops(bob, page_id, [{"op": "insert", "id": "inkWF", "parent": page_id, "content": "",
                         "props": {"ink_url": "", "ink_strokes": 0}}], q)
    assert bob.delete("/api/blocks/inkWE", params=q).status_code == 200
    _save(bob, "inkWF", [_stroke("wf1", by=BOB), _stroke("we1", by=CAROL)], "", q)
    assert _authors(alice, "inkWF") == {"wf1": BOB, "we1": CAROL}


def test_a_group_whose_file_holds_no_stroke_list_is_deleted_as_any(alice):
    """A restore stores its archive's files as they are: one whose strokes
    are no list holds none, and its group goes like any other."""
    from conftest import workspace_of
    from gamma import storage

    page = make_page(alice, "An odd file")
    body = json.dumps({"format": "gamma-ink", "version": 2, "strokes": 5}).encode()
    name = storage.stored_name(storage.content_digest(body), ".ink")
    storage.put_upload(workspace_of(ALICE), name, body)
    _ops(alice, page["id"], [{"op": "insert", "id": "inkWO", "parent": page["id"], "content": "",
                              "props": {"ink_url": f"/api/uploads/{name}", "ink_strokes": 0}}])
    _ops(alice, page["id"], [{"op": "delete", "id": "inkWO"}])
    assert alice.get("/api/blocks/inkWO").status_code == 404


def test_an_undo_puts_back_the_drawing_the_group_held_though_the_file_is_not_here(alice, bob):
    """The insert of a deleted group's id with the url it held takes it as
    it was (``made_stamps.ink_url``), checked or not: a clone that has not
    fetched the file yet keeps the drawing, where a url no check can read
    is otherwise stored empty."""
    from conftest import workspace_of
    from gamma import storage

    page_id, q = _shared(alice, "Not fetched yet")
    url = _imported(page_id, "inkWK", [_stroke("wk1", by=CAROL)])
    _ops(bob, page_id, [{"op": "delete", "id": "inkWK"}], q)
    storage.files(workspace_of(ALICE))(inkmod.upload_name(url)).unlink()
    _ops(bob, page_id, [{"op": "insert", "id": "inkWK", "parent": page_id, "content": "",
                         "props": {"ink_url": url, "ink_strokes": 1}}], q)
    assert alice.get("/api/blocks/inkWK").json()["properties"]["ink_url"] == url


def test_the_mirrors_groups_come_as_they_are_and_their_strokes_are_known(alice, bob):
    """A clone's push is not checked (the origin checked it) but fills the
    ledger, so a stroke of it moved to another group keeps who drew it."""
    from conftest import account_of, workspace_of
    from gamma import storage
    from gamma.ops import commit_ops

    page_id, q = _shared(alice, "From a clone")
    name, _ = storage.store_file(workspace_of(ALICE), inkmod.dumps({
        "format": "gamma-ink", "version": 2, "space": {"kind": "pdf-page", "page": 1, "width": 612, "height": 792},
        "strokes": [_stroke("wm1", by=CAROL)]}), ".ink")
    commit_ops(workspace_of(ALICE), page_id, [{"op": "insert", "id": "inkWM", "parent": page_id, "content": "",
                                               "props": {"ink_url": f"/api/uploads/{name}", "ink_strokes": 1}}],
               actor=account_of(ALICE), client="sync")
    assert _authors(alice, "inkWM") == {"wm1": CAROL}
    # bob cuts it into a group of his (its first paste: the stroke's own id)
    _ops(bob, page_id, [{"op": "insert", "id": "inkWN", "parent": page_id, "content": "",
                         "props": {"ink_url": "", "ink_strokes": 0}}], q)
    _save(bob, "inkWN", [_stroke("wm1", by=CAROL)], "", q)
    assert _authors(alice, "inkWN") == {"wm1": CAROL}


def test_what_a_deleted_block_kept_goes_after_a_week(alice):
    """``made_stamps`` keeps a deleted block's record for an undo
    STAMP_KEEP_DAYS; the next delete sweeps older ones, and an insert of
    that id then is a new block, its writer's."""
    from conftest import workspace_of
    from gamma.db import connect_pages_db

    page = make_page(alice, "A week on")
    _ops(alice, page["id"], [{"op": "insert", "id": "mdWk", "parent": page["id"], "content": "old"},
                             {"op": "insert", "id": "mdWk2", "parent": page["id"], "content": "other"}])
    _ops(alice, page["id"], [{"op": "delete", "id": "mdWk"}])
    with connect_pages_db(workspace_of(ALICE)) as conn:
        conn.execute("UPDATE made_stamps SET made = ?, deleted_at = '2020-01-01T00:00:00Z' WHERE block_id = 'mdWk'",
                     (json.dumps({"by": "someone_else", "at": "2020-01-01T00:00:00Z"}),))
        conn.commit()
    _ops(alice, page["id"], [{"op": "delete", "id": "mdWk2"}])
    with connect_pages_db(workspace_of(ALICE)) as conn:
        assert not conn.execute("SELECT 1 FROM made_stamps WHERE block_id = 'mdWk'").fetchone()
    _ops(alice, page["id"], [{"op": "insert", "id": "mdWk", "parent": page["id"], "content": "old"}])
    assert _made(alice, "mdWk")["by"] == ALICE


def test_one_workspaces_file_never_answers_for_anothers(alice, bob):
    """The check's cache is keyed by the file, not its name: a name is its
    content's hash only where the server wrote it (an import keeps its
    archive's), so bytes another workspace holds under it never stand for
    the file here."""
    from conftest import workspace_of
    from gamma import authorship, storage

    page_id, q = _shared(alice, "Two workspaces")
    u0 = _group(alice, page_id, "inkWX", [_stroke("wx1", by=ALICE)])
    space = {"kind": "pdf-page", "page": 1, "width": 612, "height": 792}
    forged = inkmod.dumps({"format": "gamma-ink", "version": 2, "space": space,
                           "strokes": [_stroke("wx1", by=ALICE), _stroke("wx2", 300, by=ALICE)]})
    name = storage.stored_name(storage.content_digest(forged), ".ink")
    # bob's own workspace holds other bytes under that name (an import's), read there first
    storage.put_upload(workspace_of(BOB), name, inkmod.dumps({"format": "gamma-ink", "version": 2, "space": space,
                                                              "strokes": [_stroke("wx2", 300)]}))
    assert authorship.stroke_index(workspace_of(BOB), f"/api/uploads/{name}") == {"wx2": (None, "wx2")}
    storage.store_file(workspace_of(ALICE), forged, ".ink")
    r = bob.put("/api/blocks/inkWX", params=q, json={"properties": {"ink_url": f"/api/uploads/{name}", "ink_strokes": 2},
                                                     "base_properties": {"ink_url": u0}})
    assert r.status_code == 200, r.text
    assert _authors(alice, "inkWX") == {"wx1": ALICE, "wx2": None}


def test_a_put_that_comes_before_its_upload_waits_for_it(alice, monkeypatch):
    """On pagehide the PUT goes beside the upload and can come first: it
    waits for the file (``_await_ink``) and lands once it is stored."""
    import anyio

    from conftest import workspace_of
    from gamma import storage
    from gamma.routers import blocks

    page_id = make_page(alice, "Late upload")["id"]
    u0 = _group(alice, page_id, "inkWL", [_stroke("wl1", by=ALICE)])
    body = inkmod.dumps({"format": "gamma-ink", "version": 2,
                         "space": {"kind": "pdf-page", "page": 1, "width": 612, "height": 792},
                         "strokes": [_stroke("wl1", by=ALICE), _stroke("wl2", 300, by=ALICE)]})
    url = f"/api/uploads/{storage.stored_name(storage.content_digest(body), '.ink')}"
    waits = []

    class Late:  # the upload lands while the PUT waits
        move_on_after = staticmethod(anyio.move_on_after)

        @staticmethod
        async def sleep(s):
            if not waits:
                storage.store_file(workspace_of(ALICE), body, ".ink")
            waits.append(s)
            await anyio.sleep(s)

    monkeypatch.setattr(blocks, "anyio", Late)
    r = alice.put("/api/blocks/inkWL", json={"properties": {"ink_url": url, "ink_strokes": 2},
                                            "base_properties": {"ink_url": u0}})
    assert r.status_code == 200, r.text
    assert waits and r.json()["properties"]["ink_url"] == url
    assert _authors(alice, "inkWL") == {"wl1": ALICE, "wl2": ALICE}


def test_a_write_lends_no_name_through_its_base_an_unclaimed_stroke_or_a_url_that_names_two_files(alice, bob):
    page_id, q = _shared(alice, "No lent names")
    u0 = _group(alice, page_id, "inkF", [_stroke("f1", by=ALICE)])
    # a base file of bob's own is no file the group held: what is only there is checked as new
    # (t, moved since that base, an edit the merge keeps)
    base = _upload(bob, [_stroke("f1", by=ALICE), _stroke("t", 300, by=ALICE)], q)
    url = _upload(bob, [_stroke("f1", by=ALICE), _stroke("t", 320, by=ALICE), _stroke("u", 400)], q)
    r = bob.put("/api/blocks/inkF", params=q, json={"properties": {"ink_url": url, "ink_strokes": 3},
                                                    "base_properties": {"ink_url": base}})
    assert r.status_code == 200, r.text
    assert _authors(alice, "inkF") == {"f1": ALICE, "t": None, "u": None}
    # a stroke that claims no one stays no one's, whatever the workspace saw its id with
    _ops(bob, page_id, [{"op": "insert", "id": "inkG", "parent": page_id, "content": "",
                         "props": {"ink_url": _upload(bob, [_stroke("f1", 500)], q), "ink_strokes": 1}}], q)
    assert _authors(alice, "inkG") == {"f1": None}
    # an ink_url is the whole /api/uploads/<name>: one that names a second file names none
    two = f"{u0}?x={url}"
    r = bob.put("/api/blocks/inkF", params=q, json={"properties": {"ink_url": two}})
    assert r.status_code == 503
    _ops(bob, page_id, [{"op": "insert", "id": "inkH", "parent": page_id, "content": "",
                         "props": {"ink_url": two, "ink_strokes": 1}}], q)
    assert alice.get("/api/blocks/inkH").json()["properties"]["ink_url"] == ""


def test_a_block_made_before_records_were_gets_none_back_and_the_mirror_makes_none_up(alice):
    from conftest import account_of, workspace_of
    from gamma.ops import commit_ops

    page = make_page(alice, "Older blocks")
    _imported(page["id"], "mdOld", [])   # a block with no `made`
    _ops(alice, page["id"], [{"op": "delete", "id": "mdOld"}])
    _ops(alice, page["id"], [{"op": "insert", "id": "mdOld", "parent": page["id"], "content": ""}])
    assert _made(alice, "mdOld") is None
    # a clone's push, with its owner's token: what it holds with no record is no one's new block here
    commit_ops(workspace_of(ALICE), page["id"], [{"op": "insert", "id": "mdMir", "parent": page["id"], "content": ""}],
               actor=account_of(ALICE), client="sync")
    assert _made(alice, "mdMir") is None


def test_no_route_takes_who_made_a_block_or_an_agent_stamp_from_a_request(alice):
    page = make_page(alice, "Every route")
    forged = {"by": "mallory", "at": "2020-01-01T00:00:00Z"}
    seq = alice.get(f"/api/pages/{page['id']}/ops", params={"since": 0}).json()["seq"]
    r = alice.post(f"/api/pages/{page['id']}/plan", json={"client": "t", "batch": "p1", "seq": seq, "ops": [
        {"op": "insert", "id": "mdP", "parent": page["id"], "content": "", "props": {"made": forged}}]})
    assert r.status_code == 200, r.text
    assert _made(alice, "mdP")["by"] == ALICE
    # an AI change's revert as its request states it: an insert, and a set of a block someone has
    stamp = {"name": "mallory", "at": "2020-01-01T00:00:00Z"}
    r = alice.post("/api/ai/revert", json={"kind": "delete", "block_id": "mdR", "revert": {"blocks": [
        ["mdR", page["id"], "a5", "put back", json.dumps({"made": forged, "agent": stamp})]]}})
    assert r.status_code == 200, r.text
    props = alice.get("/api/blocks/mdR").json()["properties"]
    assert props["made"]["by"] == ALICE and "agent" not in props
    # (her own agent's block put back keeps its stamp, past the week the server keeps one)
    mine = {"id": "gamma", "name": "Gamma AI", "for": ALICE}
    r = alice.post("/api/ai/revert", json={"kind": "delete", "block_id": "mdRa", "revert": {"blocks": [
        ["mdRa", page["id"], "a6", "her agent's", json.dumps({"agent": mine})]]}})
    assert r.status_code == 200, r.text
    assert alice.get("/api/blocks/mdRa").json()["properties"]["agent"] == mine
    _ops(alice, page["id"], [{"op": "insert", "id": "mdS", "parent": page["id"], "content": "someone's"}])
    made = _made(alice, "mdS")
    r = alice.post("/api/ai/revert", json={"kind": "props", "block_id": "mdS", "revert": {
        "before": {"made": forged, "agent": mine}, "after": {"made": made, "agent": None}}})
    assert r.status_code == 200, r.text
    props = alice.get("/api/blocks/mdS").json()["properties"]
    assert props["made"] == made and "agent" not in props
    # a page made by either route carries no agent stamp a request names
    a = alice.post("/api/blocks", json={"parent_id": "root", "content": "p", "properties": {"agent": stamp}}).json()
    b = alice.post("/api/pages", json={"title": "q", "properties": {"agent": stamp}}).json()
    for made in (a, b):
        props = alice.get(f"/api/blocks/{made['id']}").json()["properties"]
        assert "agent" not in props and props["made"]["by"] == ALICE
    # a tree written whole over blocks it held keeps who made them
    _ops(alice, page["id"], [{"op": "insert", "id": "mdK", "parent": page["id"], "content": "kept"}])
    made = _made(alice, "mdK")
    r = alice.put(f"/api/blocks/{page['id']}/children", json={"blocks": [
        {"id": "mdK", "content": "kept", "properties": {"made": forged, "agent": stamp}}]})
    assert r.status_code == 200, r.text
    props = alice.get("/api/blocks/mdK").json()["properties"]
    assert props["made"] == made and "agent" not in props


def test_the_ack_carries_an_insert_as_sent_and_what_the_server_wrote_apart(alice):
    page = make_page(alice, "The ack")
    out = _ops(alice, page["id"], [{"op": "insert", "id": "mdAck", "parent": page["id"], "content": "x"}])
    assert "made" not in out["ops"][0]["props"]
    assert out["stamps"]["mdAck"]["made"]["by"] == ALICE == _made(alice, "mdAck")["by"]


def test_a_claim_put_right_is_stored_past_the_quota(alice, bob, monkeypatch):
    from fastapi import HTTPException
    from gamma import storage

    page_id, q = _shared(alice, "Past the quota")
    u0 = _group(alice, page_id, "inkQ", [_stroke("q1", by=ALICE)])
    url = _upload(bob, [_stroke("q1", by=ALICE), _stroke("q2", 300, by=ALICE)], q)

    def full(*_args, **_kw):
        raise HTTPException(status_code=507, detail="full")
    monkeypatch.setattr(storage, "check_upload_allowed", full)
    r = bob.put("/api/blocks/inkQ", params=q, json={"properties": {"ink_url": url, "ink_strokes": 2},
                                                    "base_properties": {"ink_url": u0}})
    assert r.status_code == 200, r.text
    assert _authors(alice, "inkQ") == {"q1": ALICE, "q2": None}


def test_a_put_outside_a_share_is_refused_before_it_waits_for_a_file(alice, bob, monkeypatch):
    import time

    from gamma.routers import blocks

    monkeypatch.setattr(blocks, "INK_WAIT_S", 30)
    _page_id, q = _shared(alice, "Shared one")
    other = make_page(alice, "Not shared")
    _ops(alice, other["id"], [{"op": "insert", "id": "inkO", "parent": other["id"], "content": ""}])
    began = time.monotonic()
    r = bob.put("/api/blocks/inkO", params=q, json={"properties": {"ink_url": "/api/uploads/" + "1" * 24 + ".ink"}})
    assert r.status_code == 403 and time.monotonic() - began < 10
