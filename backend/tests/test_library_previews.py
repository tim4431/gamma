"""The library listing's card previews (GET /api/blocks/root/children): one
index seek per listed page instead of a window query over every child of
every page — and the same text the window query gave, for every page shape:
more than five children, leading highlights, empty and whitespace-only
blocks, nested blocks (not counted), long text cut at PREVIEW_CHARS, no
children at all, a folder share's listing, and the summaries of pages the
listing leaves out (POST /api/pages/summaries)."""

import inspect
from contextlib import closing

import pytest

from conftest import login, make_folder, make_page, make_user, workspace_of
from gamma.db import connect_pages_db
from gamma.routers import blocks as blocks_router

USER, PASSWORD = "lpv_owner", "pw-lpv-1"


def _window_previews(conn) -> dict:
    """The old query, kept here as the reference."""
    rows = conn.execute(
        f"""
        SELECT parent_id, content FROM (
            SELECT c.parent_id, c.content,
                   ROW_NUMBER() OVER (PARTITION BY c.parent_id ORDER BY c.position) AS rn
            FROM unified_blocks c
            JOIN unified_blocks p ON p.id = c.parent_id AND p.parent_id = 'root'
            WHERE c.content != ''
              AND json_type(c.properties, '$.pdf_position') IS NOT 'object'
        ) WHERE rn <= {blocks_router._PREVIEW_BLOCKS}
        ORDER BY parent_id, rn
        """).fetchall()
    previews: dict = {}
    for page_id, content in rows:
        current = previews.get(page_id, "")
        if len(current) >= blocks_router.PREVIEW_CHARS:
            continue
        piece = " ".join((content or "").split())
        previews[page_id] = (current + " · " + piece) if current else piece
    return {k: v[:blocks_router.PREVIEW_CHARS] for k, v in previews.items()}


@pytest.fixture(scope="module")
def owner():
    make_user(USER, PASSWORD)
    c = login(USER, PASSWORD)

    def fill(title, blocks, folder=""):
        page = make_page(c, title, properties={"folders": [make_folder(c, folder)]} if folder else None)
        r = c.put(f"/api/blocks/{page['id']}/children", json={"blocks": blocks})
        assert r.status_code == 200, r.text
        return page["id"]

    hl = {"pdf_position": {"pageNumber": 1}}
    fill("Many children", [{"content": f"note number {i}"} for i in range(9)], folder="shared/deep")
    fill("Leading highlights", [{"content": f"quoted {i}", "properties": hl} for i in range(8)]
         + [{"content": "first real note"}, {"content": "second real note"}], folder="shared")
    fill("Blank blocks", [{"content": ""}, {"content": "  spaced\n\tout   text  "}, {"content": ""},
                          {"content": "after the blanks"}])
    fill("Nested", [{"content": "parent", "children": [{"content": "child is not a preview"}]},
                    {"content": "sibling"}])
    fill("Long text", [{"content": "word " * 80}, {"content": "never reached"}])
    fill("Highlights only", [{"content": "only a quote", "properties": hl}])
    make_page(c, "Empty page")
    return c


def test_previews_equal_the_window_query(owner):
    r = owner.get("/api/blocks/root/children")
    assert r.status_code == 200, r.text
    listed = {p["id"]: p["preview"] for p in r.json()["children"]}
    with closing(connect_pages_db(workspace_of(USER))) as conn:
        expected = _window_previews(conn)
    assert listed == {page_id: expected.get(page_id, "") for page_id in listed}
    by_title = {p["content"]: p["preview"] for p in r.json()["children"]}
    assert by_title["Leading highlights"] == "first real note · second real note"
    assert by_title["Nested"] == "parent · sibling"
    assert by_title["Blank blocks"] == "spaced out text · after the blanks"
    assert len(by_title["Long text"]) == blocks_router.PREVIEW_CHARS
    assert by_title["Highlights only"] == "" and by_title["Empty page"] == ""


def test_a_folder_share_lists_its_pages_with_the_same_previews(owner, anon):
    r = owner.post(f"/api/share/folder/{make_folder(owner, 'shared')}", json={"audience": "anyone", "role": "view"})
    assert r.status_code == 200, r.text
    url = "/api/blocks/root/children"
    member_tag = owner.get(url).headers["etag"]
    listing = anon.get(url, params={"share": r.json()["token"]}, headers={"If-None-Match": member_tag})
    assert listing.status_code == 200, listing.text
    assert "etag" not in listing.headers
    titles = {p["content"]: p["preview"] for p in listing.json()["children"]}
    assert set(titles) == {"Many children", "Leading highlights"}
    assert titles["Leading highlights"] == "first real note · second real note"
    assert titles["Many children"] == " · ".join(f"note number {i}" for i in range(5))


def test_returning_home_revalidates_the_whole_listing_after_authorization(owner, anon):
    page = make_page(owner, "Revalidation")
    url = "/api/blocks/root/children"
    first = owner.get(url, headers={"Accept-Encoding": "gzip"})
    assert first.headers["content-encoding"] == "gzip"
    assert first.headers["cache-control"] == "private, no-cache"
    assert first.headers["etag"].startswith('W/"')
    check = {"If-None-Match": first.headers["etag"], "Accept-Encoding": "identity"}
    same = owner.get(url, headers=check)
    assert same.status_code == 304 and not same.content
    for name in ("etag", "cache-control", "vary"):
        assert same.headers[name] == first.headers[name]
    assert anon.get(url, headers=check).status_code == 401
    assert "etag" not in owner.get(url, params={"vault": 1}, headers=check).headers

    r = owner.put(f"/api/blocks/{page['id']}/children", json={"blocks": [{"content": "New preview"}]})
    assert r.status_code == 200, r.text
    fresh = owner.get(url, headers=check)
    assert fresh.status_code == 200 and fresh.headers["etag"] != first.headers["etag"]
    assert next(p["preview"] for p in fresh.json()["children"] if p["id"] == page["id"]) == "New preview"


def test_summaries_carry_the_listings_previews(owner):
    """POST /api/pages/summaries answers a page as the listing has it, its
    preview the same text, with its notes and its open threads counted."""
    listed = owner.get("/api/blocks/root/children").json()["children"]
    r = owner.post("/api/pages/summaries", json={"ids": [p["id"] for p in reversed(listed)]})
    assert r.status_code == 200, r.text
    pages = r.json()["pages"]
    assert [{k: v for k, v in p.items() if k not in ("notes", "open_comments")} for p in pages] == list(reversed(listed))
    assert all(isinstance(p["notes"], int) and p["open_comments"] == 0 for p in pages)


def test_previews_seek_the_preview_index(owner):
    with closing(connect_pages_db(workspace_of(USER))) as conn:
        plan = conn.execute("EXPLAIN QUERY PLAN " + blocks_router._PREVIEW_SQL, ("x",)).fetchall()
    assert any("SEARCH" in row[-1] and "idx_ub_preview" in row[-1] for row in plan)
    assert not any("TEMP B-TREE" in row[-1] for row in plan)


def test_a_preview_follows_edits_and_reparenting(owner):
    """Only nonempty direct children other than highlights belong to the index."""
    with closing(connect_pages_db(workspace_of(USER))) as conn:
        page = conn.execute("SELECT id FROM unified_blocks WHERE content = 'Nested'").fetchone()[0]
        parent = conn.execute("SELECT id FROM unified_blocks WHERE parent_id = ? AND content = 'parent'",
                              (page,)).fetchone()[0]
        assert blocks_router.page_preview(conn, page) == "parent · sibling"
        # Closing without a commit leaves the shared fixture alone.
        conn.execute("UPDATE unified_blocks SET content = '' WHERE id = ?", (parent,))
        assert blocks_router.page_preview(conn, page) == "sibling"
        conn.execute("UPDATE unified_blocks SET parent_id = ?, position = 'a9' WHERE parent_id = ?", (page, parent))
        assert blocks_router.page_preview(conn, page) == "sibling · child is not a preview"
        conn.execute("""UPDATE unified_blocks SET properties = '{"text_position":{}}'
                        WHERE parent_id = ? AND position = 'a9'""", (page,))
        assert blocks_router.page_preview(conn, page) == "sibling"


def test_the_listing_runs_in_the_threadpool():
    assert not inspect.iscoroutinefunction(blocks_router.ub_get_children)
