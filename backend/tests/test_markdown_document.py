"""The Markdown export writes a page as the document its blocks are
(gamma/markdown_export.py ``document``): no bullet but where Markdown has no
other way, a file that comes in going out the same, and nothing growing on the
way round."""

import io
import zipfile
from urllib.parse import unquote

import pytest

from conftest import login, make_folder, make_user
from gamma.markdown_export import document
from gamma.markdown_import import file_blocks

DROP, DIALOG = "/api/import/markdown", "/api/import/markdown-file"

FILE = """---
author: Someone
tags: [draft]
---

# Cuts: round 2

<p>One <del style="color:#b42318">old</del> <ins style="color:#067647">new</ins> $\\nu$</p>

Two lines
of one paragraph

## Part *a*

- one
- two
  - deep

1. first
2. second

```py
x = 1


y = 2
```

| a | b |
|---|:-:|
| 1 | 2 |

> quoted

---

The last words
"""


@pytest.fixture(scope="module")
def writer():
    make_user("md-document", "pw-md-document")
    return login("md-document", "pw-md-document")


@pytest.fixture(scope="module", params=[DROP, DIALOG], ids=["dropped", "through the dialog"])
def way(request):
    """A way in and someone who uses it alone: the dialog skips a file the
    workspace has."""
    name = f"md-way-{request.param.rsplit('/', 1)[1]}"
    make_user(name, f"pw-{name}")
    return login(name, f"pw-{name}"), request.param


def _import(c, text, name="cuts.md", route=DROP, folder="") -> str:
    raw = text if isinstance(text, bytes) else text.encode()
    r = c.post(route, files={"file": (name, raw, "text/markdown")}, data={"folder": folder})
    assert r.status_code == 200, r.text
    return r.json()["block_id"] if route == DROP else r.json()["pages"][0]["id"]


def _export(c, page_id):
    """An export's (download name, text)."""
    r = c.get(f"/api/pages/{page_id}/export", params={"mode": "readable"})
    assert r.status_code == 200, r.text
    return unquote(r.headers["content-disposition"].split("filename*=UTF-8''")[1]), r.content.decode()


def _tree(node):
    return [(child["content"], _tree(child)) for child in node["children"]]


def _page(c, page_id):
    page = c.get(f"/api/blocks/{page_id}/subtree").json()["block"]
    return page["content"], _tree(page)


def test_a_file_goes_out_as_it_came_in(way):
    client, route = way
    page = _import(client, FILE, "cuts.md", route)
    assert _page(client, page)[0] == "Cuts: round 2"
    assert _export(client, page) == ("cuts.md", FILE)


def test_a_windows_file_with_wide_gaps_goes_out_tidied(way):
    client, route = way
    messy = FILE.replace("\n\nTwo", "\n\n\n\nTwo").replace("- one\n- two\n  -", "* one\n* two\n    *").replace("\n", "\r\n")
    page = _import(client, b"\xef\xbb\xbf" + messy.encode(), "messy.md", route)
    assert _export(client, page)[1] == FILE


@pytest.mark.parametrize("text", [
    "Only text.\n",                                            # titled by its name: no H1 comes
    "# lone\n\nThe H1 is the file's name.\n",
    "---\ntitle: Its own\n---\n\n## Part\n\ntext\n",           # titled above
    "---\ntitle: Its own\n---\n\n# Its own\n\ntext\n",
    "---\ntitle: Its own\n---\n\n# Another heading\n\ntext\n",
    "---\nlist: [\n  a,\n]\n# why\nurl: http://x.dev/?a=b: c\n---\n\ntext\n",
    "---\ntitle: Its own\ntags: [x]\n---\n\n# Its own\n\n- a\n- b\n",
    "***\n\nA divider first\n\n---\n\nend\n",
])
def test_a_file_s_head_goes_out_as_it_came_in(way, text):
    client, route = way
    assert _export(client, _import(client, text, "lone.md", route))[1] == text


def test_a_changed_page_changes_its_file_there_alone(writer):
    page = _import(writer, FILE.replace("---\nauthor", "---\ntitle: 'Cuts: round 2'  \nauthor"), "renamed.md")
    block = next(b for b in writer.get(f"/api/blocks/{page}/subtree").json()["block"]["children"] if "Two" in b["content"])
    for block_id, content in ((page, "Cuts: round 3"), (block["id"], "Three lines")):
        assert writer.put(f"/api/blocks/{block_id}", json={"content": content}).status_code == 200
    assert _export(writer, page)[1] == FILE.replace("---\nauthor", '---\ntitle: "Cuts: round 3"\nauthor').replace(
        "# Cuts: round 2", "# Cuts: round 3").replace("Two lines\nof one paragraph", "Three lines")
    page = _import(writer, "Only text.\n", "named.md")
    assert writer.put(f"/api/blocks/{page}", json={"content": "Named anew"}).status_code == 200
    assert _export(writer, page) == ("named.md", "# Named anew\n\nOnly text.\n")


@pytest.mark.parametrize("blocks, text, back", [
    ([("a", []), ("b", [])], "a\n\nb\n", None),
    ([("# h", [("a", []), ("## i", [("- b", [])])])], "# h\n\na\n\n## i\n\n- b\n", None),
    ([("- a", [("b", []), ("c", []), ("- d", [("1. e", [])])]), ("- f", [])],
     "- a\n\n    b\n\n  c\n\n  - d\n    1. e\n- f\n", None),
    ([("- [ ] a", [("```\nx\n\ny\n```", []), ("b\nc", [])])], "- [ ] a\n\n  ```\n  x\n\n  y\n  ```\n\n  b\n  c\n", None),
    ([("- ", []), ("1. ", [])], "- \n\n1. \n", None),
    ([("a", [("b", [("c", [])]), ("d", [])])], "- a\n  - b\n\n      c\n\n  d\n",
     [("- a", [("- b", [("c", [])]), ("d", [])])]),
    ([("a\nb", [("# h", [])])], "- a\n  b\n\n    # h\n", [("- a\n  b", [("# h", [])])]),
    ([("---", [("a", [])])], "---\n\na\n", [("---", []), ("a", [])]),
], ids=["paragraphs", "headings", "a list", "code in an item", "empty items", "notes under notes", "lines", "a divider"])
def test_a_document_has_a_bullet_only_where_it_needs_one(blocks, text, back):
    def nodes(items):
        return [{"content": content, "children": nodes(children)} for content, children in items]
    assert document(nodes(blocks)) == text
    again = file_blocks(text)
    assert _tree({"children": again}) == (blocks if back is None else back)
    assert document(again) == text


MATH = "$$\nE = mc^2\n$$"


@pytest.mark.parametrize("blocks, back", [
    ([("The energy is " + MATH, []), ("## Next", [("- item", []), ("$$x$$ is set", [])])],
     [("- The energy is $$\n  E = mc^2\n  $$", []), ("## Next", [("- item", []), ("$$x$$ is set", [])])]),
    ([("- ", [("kid", []), ("## h", []), ("- sub", [])]), ("after", [])],
     [("- ", [("- kid", []), ("## h", []), ("- sub", [])]), ("after", [])]),
    ([("- Continue:", [("3. third", []), ("4. fourth", [])])], None),
    ([("- > q", [("```\nx\n```", []), (MATH, []), ("b", [])]), ("after", [])],
     [("> q", [("```\nx\n```", []), (MATH, []), ("b", [])]), ("after", [])]),
    ([("# Results\n`p.2`", []), ("a", [])], None),
    ([("> quoted\n`p.3`\nFirst\n\nSecond", []), ("> quoted\nsee\n```\ncode\n```", []), ("a", [])], None),
    ([("Text[^1]", []), ("[^1]: First.\n\nSecond.\n\n- x", []), ("a", [])], None),
    ([("Intro:\n- a\n- b", []), ("c", [])], [("Intro:", []), ("- a", []), ("- b", []), ("c", [])]),
    ([("First\n\nSecond", []), ("c", [])], [("First", []), ("Second", []), ("c", [])]),
], ids=["math inside a line", "under an empty item", "a list from 3", "code under a quote", "a heading with a line",
        "a quote with more", "a footnote", "a list in a note", "paragraphs in a note"])
def test_what_comes_back_stays_with_nothing_lost_or_nested(blocks, back):
    """A block that would not read back alone is a list item, once."""
    def nodes(items):
        return [{"content": content, "children": nodes(children)} for content, children in items]
    tree = nodes(blocks)
    for _ in range(3):
        tree = file_blocks(document(tree))
        assert _tree({"children": tree}) == (blocks if back is None else back)


def test_code_a_note_leaves_open_does_not_take_in_the_next(writer):
    page = _import(writer, "one\n\ntwo\n\nthree\n\nfour\n", "open.md")
    first, second, third, _ = writer.get(f"/api/blocks/{page}/subtree").json()["block"]["children"]
    for block, content in ((first, "```py"), (second, "$$\nx"), (third, "is $$\nx\n$$")):
        assert writer.put(f"/api/blocks/{block['id']}", json={"content": content}).status_code == 200
    assert _export(writer, page)[1] == "```py\n```\n\n$$\nx\n$$\n\n- is $$\n  x\n  $$\n\nfour\n"


@pytest.mark.parametrize("head", ["", "---\ntags: [x]\n---\n\n"])
def test_a_first_heading_is_not_taken_for_the_title(writer, head):
    """The page's name is its file's, and the file opens with a heading of its
    own: the title is said, or that heading would be it."""
    page = _import(writer, head + "Only text.\n", "daily.md")
    block = writer.get(f"/api/blocks/{page}/subtree").json()["block"]["children"][0]
    assert writer.put(f"/api/blocks/{block['id']}", json={"content": "# Morning"}).status_code == 200
    name, text = _export(writer, page)
    assert (name, text) == ("daily.md", head + "# daily\n\n# Morning\n")
    assert _page(writer, _import(writer, text, name)) == ("daily", [("# Morning", [])])


def test_a_notion_file_reads_as_one_and_a_page_from_it_goes_out_as_gamma_s(way):
    """Its indented lines are notes, not code, and its name, which says it is
    Notion's, is not the export's: ``<span>`` would come back as text."""
    client, route = way
    name = "My Page 0123456789abcdef0123456789abcdef.md"
    page = _import(client, "# My Page\n\n### Toggle\n    \n    inside\n    \n    <span>b</span>\n", name, route)
    assert _page(client, page)[0] == "My Page" and "    inside" not in str(_page(client, page))
    out, text = _export(client, page)
    assert out.startswith("My Page-") and text.startswith("# My Page\n\n### Toggle\n\ninside\n\n")


@pytest.mark.parametrize("line", ["tags:x", "date:2024-01-01", "{{date}}", "\u6807\u7b7e\uff1ax"])
def test_one_odd_line_does_not_make_front_matter_text(writer, line):
    text = f"---\ntitle: My note\n{line}\n---\n\nText\n"
    page = _import(writer, text, "odd.md")
    assert _page(writer, page) == ("My note", [("Text", [])])
    assert _export(writer, page)[1] == text


def test_a_share_s_visitor_gets_no_front_matter(writer):
    """The page does not show it, so a link must not."""
    from fastapi.testclient import TestClient

    from gamma.app import app
    text = "---\ntitle: Review\nreviewer: someone-private\n---\n\n# Review\n\nText\n"
    page = _import(writer, text, "review.md")
    token = writer.post(f"/api/share/{page}").json()["token"]
    assert writer.put(f"/api/share-settings/{page}", json={"audience": "anyone", "role": "view"}).status_code == 200
    visitor, query = TestClient(app), {"share": token}
    for path in (f"/api/blocks/{page}", f"/api/blocks/{page}/subtree", f"/api/blocks/{page}/children"):
        r = visitor.get(path, params=query)
        assert r.status_code == 200 and "someone-private" not in r.text, path
    r = visitor.get(f"/api/pages/{page}/export", params={**query, "mode": "readable"})
    assert r.status_code == 200 and r.text == "# Review\n\nText\n"
    r = visitor.get(f"/api/pages/{page}/export", params={**query, "mode": "gamma"})
    assert r.status_code == 200, r.text
    assert b"someone-private" not in zipfile.ZipFile(io.BytesIO(r.content)).read("pages.db")
    assert _export(writer, page)[1] == text


def test_an_older_outline_goes_out_as_a_document_and_stays_one(writer):
    old = "---\ntitle: Old one\n---\n\n# Old one\n\n- a note\n  - under it\n- - an item\n- ## Part\n  - text\n"
    page = _import(writer, old, "old.md")
    tree = [("a note", [("under it", [])]), ("- an item", []), ("## Part", [("text", [])])]
    assert _page(writer, page) == ("Old one", tree)
    name, text = _export(writer, page)
    assert text == "# Old one\n\n- a note\n\n    under it\n\n- an item\n\n## Part\n\ntext\n"
    for _ in range(3):
        page = _import(writer, text, name)
        assert _page(writer, page)[1] == [("- a note", tree[0][1]), *tree[1:]]
        text, was = _export(writer, page)[1] + "\n", text
        assert text.rstrip("\n") == was.rstrip("\n")


def test_a_page_of_bullets_is_not_taken_for_an_older_outline(writer):
    """A title above, the same H1 and only bullets is that outline's shape: the
    file's title is said once instead."""
    page = _import(writer, "---\ntitle: Items\ntags: [x]\n---\n\n# Items\n\n- a\n  - b\n", "items.md")
    for _ in range(2):
        assert _page(writer, page) == ("Items", [("- a", [("- b", [])])])
        page = _import(writer, _export(writer, page)[1] + "\n", "items again.md")
    # the same page with its tags gone from the file's head
    assert writer.put(f"/api/blocks/{page}", json={"properties": {"markdown_head": "---\ntitle: Items\n---\n\n# Items"}}
                      ).status_code == 200
    text = _export(writer, page)[1]
    assert text == "---\ntitle: Items\n---\n\n- a\n  - b\n"
    assert _page(writer, _import(writer, text, "items last.md")) == ("Items", [("- a", [("- b", [])])])


def test_in_a_folder_a_page_is_named_and_headed_like_every_other(writer):
    folder = make_folder(writer, "Documents")
    _import(writer, "Only text.\n", "in folder.md", folder=folder)
    r = writer.get(f"/api/folders/{folder}/export", params={"mode": "readable"})
    zipped = zipfile.ZipFile(io.BytesIO(r.content))
    (name,) = zipped.namelist()
    assert name.startswith("in folder-") and zipped.read(name).decode() == "# in folder\n\nOnly text.\n"
