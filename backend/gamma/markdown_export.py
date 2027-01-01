"""Render a page's block subtree to a Markdown document: its notes as they
are (``document``), highlights as blockquotes with a page marker, a text box on a PDF page as a
note with one, a picture as its image line with one when it is on a PDF
page, a recording as its length with a link per audio file, page
title as an H1, scalar metadata as YAML front matter and
the cached BibTeX as a fenced block. Lossy but portable. (Logseq-app export
lives in ``logseq_graph_export``.)

Upload references (``/api/uploads/<sha>.<ext>``) are collected and rewritten to
relative ``assets/<sha>.<ext>`` paths as a post-processing pass over the rendered
text, so the renderers themselves stay ignorant of bundling.
"""

import re
# aliased: _block_markdown has a local ``quote`` (the highlight text)
from urllib.parse import quote as urlquote

from . import bibtex as bibtex_mod, md_lens
from .blocks_store import TRASH, block_to_dict
from .documents.model import page_document
from .highlights import is_highlight, is_ink, is_link, page_of
from .markdown_import import (EMPTY_ITEM_RE, FOOTNOTE_RE, LIST_BLOCK_RE, RULE_LINE_RE, block_class, breaks_paragraph,
                              code_closer, content_column, file_blocks, file_front, file_stem, fm_list, fm_text, item_rest, text_column,
                              wraps_block)
from .markdown_zip_dialects import lone_note, lone_title
from .markdown_zip_links import _notion_id
from .note_markup import BLOCK_REF_RE, obsidian_image_sizes, ref_alias
from .notebook import is_sheet
from .picture import is_picture, markdown_of, picture_page
from .recording import heading as recording_heading, is_recording, segments_of
from .text_box import box_page

# /api/uploads/<hexsha>.<ext> — content-addressed, so the filename is a stable key.
# Narrower than storage.UPLOAD_REF_RE on purpose: only hex stems (what the
# server writes) are rewritten into an export or opened as an ink/image file,
# and its extension is unbounded; the two match different strings, so neither
# can stand in for the other.
UPLOAD_RE = re.compile(r"/api/uploads/([0-9a-fA-F]+\.[A-Za-z0-9]+)")

_BLOCK_MARK_RE = re.compile(r"^(?:(?:#{1,6}|[-*+](?:[ \t]+\[[ xX]\])?|\d{1,4}[.)])[ \t]+|>[ \t]*)+")
_CLOSER_RE = re.compile(r"[ \t]*(?:```|~~~|\$\$)")
MAX_NESTED = 100    # the levels of blocks a document is written to; each indents what is below it
_UNSAFE_NAME = re.compile(r"[\\/\x00-\x1f\x7f]")
_INVALID_FILENAME = re.compile(r'[<>:"/\\|?*\x00-\x1f]')


# --- tree assembly -----------------------------------------------------------

def build_tree(rows, root_id):
    """Assemble ``fetch_subtree`` rows into a nested node (children sorted by
    position). Returns the root node, or ``None`` if root_id isn't present."""
    by_id = {}
    for r in rows:
        node = block_to_dict(r)
        node["children"] = []
        by_id[node["id"]] = node
    for node in by_id.values():
        parent = by_id.get(node["parent_id"])
        if parent is not None:
            parent["children"].append(node)
    for node in by_id.values():
        node["children"].sort(key=lambda n: n["position"])
    return by_id.get(root_id)


def block_ref_resolver(conn):
    """id → {content, page_title, page_id} for [[refs]], ``![[embeds]]`` and
    internal document links — walks the parent chain for the root page, with a
    per-render cache (the same ref often appears many times). A block in
    Recently deleted resolves to nothing, like a deleted one."""
    cache = {}

    def resolve(block_id):
        if block_id in cache:
            return cache[block_id]
        row = conn.execute(
            "SELECT content, parent_id FROM unified_blocks WHERE id = ?",
            (block_id,)).fetchone()
        result = None
        if row is not None:
            content, parent = row
            page_id, title = block_id, ""
            for _ in range(64):                  # parent chain → the page block
                if not parent or parent in ("root", TRASH):
                    break
                up = conn.execute(
                    "SELECT content, parent_id FROM unified_blocks WHERE id = ?",
                    (parent,)).fetchone()
                if up is None:
                    break
                page_id, title, parent = parent, (up[0] or ""), up[1]
            if page_id == block_id:              # the ref IS a page block
                title = content or ""
            if parent != TRASH:
                result = {"content": content or "", "page_title": title.strip(),
                          "page_id": page_id}
        cache[block_id] = result
        return result

    return resolve


# --- readable rendering ------------------------------------------------------

def front_matter_folder(names) -> str:
    """A folder path (names from the top) as the front matter's ``folder:``
    value: the names joined with "/", a "/" inside a name written as "-" so
    the path reads back (markdown_zip_import) as one folder per name."""
    return "/".join(name.replace("/", "-") for name in names)


def own_name(page) -> str:
    """The name of the Markdown file a page was made from, "" for any other
    page. Exported alone, the page is that file again. A Notion file's name
    holds the id its import finds the page by, and says how to read it."""
    props = page.get("properties") or {}
    name = props.get("original_filename")
    if not props.get("markdown_import") or not isinstance(name, str) or not name.lower().endswith((".md", ".markdown")):
        return ""
    return "" if props.get("notion_id") or _notion_id(file_stem(name)) else _UNSAFE_NAME.sub("-", name)


def render_readable(page, highlights=True, notes=True, resolve_ref=None, page_file=None,
                    folder=(), parent="", own=False):
    """The page as a Markdown document: its title as the H1, its notes as the
    paragraphs, headings and lists they are, metadata as YAML front matter and
    BibTeX as a fence. Only what Markdown has no other way to say is made a list
    item: a note with others nested under it, those notes, and a block that is
    more than its text (``_block_markdown``).

    ``highlights``/``notes`` are the export dialog's two switches: dropping
    highlights leaves your own writing, dropping notes leaves a bare quote
    extract. The front matter and BibTeX describe the page itself and always
    stay. ``resolve_ref`` (block id → {content, page_title, page_id} | None)
    and ``page_file`` (page id → exported filename | None) resolve [[refs]],
    ![[embeds]] and internal document links — see ``resolve_block_links``.
    ``folder`` is the page's folder path (names) below the folder a folder
    export was opened on — from the top for one page — written as
    ``folder:`` (``front_matter_folder``), so importing the zip into a
    folder rebuilds the same tree there. ``parent`` is a sub-page's link to
    its parent's file, written as ``parent:`` the way its links are
    written (relative, percent-encoded), which the import reads back.
    ``own``: the page goes out as the file it was made from (``own_name``),
    under the front matter that file had (``markdown_head``).
    """
    props = page.get("properties") or {}
    title = (page.get("content") or "").strip() or "Untitled"
    kept = str(props.get("markdown_head") or "") if own else ""
    fields, h1 = file_front(kept)
    kept, h1 = kept[:len(kept) - len(h1)], h1.strip()

    front = {}
    if folder and not own or "folder" in fields:    # (its own file's says where it is filed now)
        front["folder"] = front_matter_folder(folder)
    if parent:
        front["parent"] = urlquote(parent)
    if view := page_document(props):
        front["source"] = view["url"]
    if isinstance(meta := props.get("meta"), dict):
        # authors a list: a "Last, First" name holds the comma a string's items are split at
        front |= {key: meta[key] for key in ("doi", "authors", "year") if meta.get(key)}
    front = {key: list(map(str, value)) if isinstance(value, list) else str(value) for key, value in front.items()}

    entry = bibtex_mod.page_entry(props)
    blocks = [{"content": f"```bibtex\n{entry}\n```", "children": []}] if entry else []
    blocks += _document_blocks(page["children"], highlights, notes, resolve_ref, page_file, page["id"])
    body = document(blocks).rstrip("\n")

    named = file_stem(props["original_filename"]) if own else None

    def written(h1, titled):
        """The file with ``h1`` and, ``titled``, a ``title:``, and whether it reads back as this page."""
        said = {**front, "title": title} if titled else front
        said = {key: value or None for key, value in said.items()
                if value != (fm_list if isinstance(value, list) else fm_text)(fields, key)}
        above = (md_lens.patch_front(md_lens.parse(kept, lone=True), said) if said else kept).rstrip("\n")
        below = body if above or h1 or file_front(body)[1] == body else f"***{body[3:]}"  # (a rule would open front matter)
        text = "\n\n".join(part for part in (above, h1, below) if part) + "\n"
        _, read, rest, outline, _ = lone_note(text, "")
        return text, not outline and (read or named) == title and rest.strip("\n") == below.strip("\n")

    # The title is said once: by the H1, or as the page's own file said it, in its
    # front matter or by its name. Where that would not read back, more plainly.
    titled = bool(fm_text(fields, "title"))
    ways = [(f"# {title}", titled), ("", True), (f"# {title}", True)]
    if h1 and lone_title(h1, None) == (title, ""):
        ways.insert(0, (h1, titled))
    elif not h1 and (titled or named == title):
        ways.insert(0, ("", titled))
    files = [written(*way) for way in ways]
    return next((text for text, whole in files if whole), files[0][0])


def _link_label(text, fallback):
    """First line of a target's content as a markdown-safe link label."""
    first = (text or "").strip().split("\n")[0].strip()
    first = re.sub(r"[\[\]]", "", first).strip()
    return first[:80] or fallback


def resolve_block_links(md, resolve_ref, page_file=None, page_id=None, nested=False):
    """Rewrite ``[[id]]`` mentions and ``![[id]]`` embeds for the readable
    export. A mention becomes ``[first line](<target file>)`` when its page is
    part of the export (``page_file``: page id → zip filename) and just the
    text when it isn't, a ``[[id|words]]`` its words in place of the line;
    an embed materializes the synced block's content, with a ``from``
    attribution when the source lives on another page. ``page_id``
    is the page being rendered (same-page targets don't link to their own
    file); ``nested`` marks content already inside an embed, where further
    embeds degrade to mentions so transclusion can't recurse. An id the
    resolver doesn't know stays as typed."""
    if not resolve_ref:
        return md

    def target_href(target_page):
        if not page_file or not target_page or target_page == page_id:
            return None
        filename = page_file(target_page)
        return urlquote(filename) if filename else None

    def repl(m):
        is_embed, block_id = m.group(1), m.group(2)
        ref = resolve_ref(block_id)
        if not ref:
            return m.group(0)
        href = target_href(ref.get("page_id"))
        content = obsidian_image_sizes((ref.get("content") or "").strip())
        if is_embed and not nested and content:
            content = resolve_block_links(content, resolve_ref, page_file,
                                          page_id=ref.get("page_id"), nested=True)
            title = _link_label(ref.get("page_title"), "source")
            gap = "\n" if _CLOSER_RE.match(content.split("\n")[-1]) else " "    # (code is closed by its marks alone)
            if href:
                return f"{content}{gap}*(from [{title}]({href}))*"
            if ref.get("page_id") != page_id and (ref.get("page_title") or "").strip():
                return f"{content}{gap}*(from {title})*"
            return content
        # A mention — or an embed degrading to one (nested, or empty target).
        # A block's words are without its mark (a heading's, a list item's); a page's title has none.
        words = content if ref.get("page_id") == block_id else _BLOCK_MARK_RE.sub("", content)
        label = ref_alias(m) or _link_label(words, block_id)
        return f"[{label}]({href})" if href else label

    return BLOCK_REF_RE.sub(repl, md)


def block_text(node) -> str:
    """A block's text for an export: stripped, but an empty list block keeps
    the space that makes it one, or it comes back a dash."""
    content = (node.get("content") or "").lstrip()
    return content if EMPTY_ITEM_RE.fullmatch(content) else content.rstrip()


def document(blocks) -> str:
    """``blocks`` (``{content, children}``) as a Markdown document, which reads
    back as them (``markdown_import.file_blocks``): a blank line between two,
    but for two items of a list."""
    lines, listed = [], False
    for item, joins, text in _laid_out(blocks):
        lines += text if not lines or joins and listed else ["", *text]
        listed = item
    return "\n".join(lines) + "\n"


def _bare(content, pad="") -> str | None:
    """How ``content`` stands in the document with no bullet, None if it takes
    one: the reader is asked. It has to give the block back and leave nothing
    open; one it takes apart (two paragraphs, a list under a line) stands so
    too, unless an item would keep it whole and give it back as it was."""
    if "\n" not in content and block_class(content) not in ("fence", "math"):
        return content

    def read(text):
        *got, end = file_blocks(f"{text}\n\nend", flat_headings=True)
        return got if end["content"] == "end" else None

    def lines(blocks):
        return [line for block in blocks for line in [*filter(None, map(str.strip, block["content"].split("\n"))),
                                                      *lines(block["children"])]]
    whole = [{"content": content, "children": []}]
    if not pad and FOOTNOTE_RE.match(content):      # what goes on after a blank line stands indented
        first, gap, rest = content.partition("\n\n")
        noted = first + gap + "\n".join(line and f"    {line}" for line in rest.split("\n"))
        if read(noted) == whole:
            return noted
    apart = read(content)
    if apart == whole:
        return content
    return content if apart and read(_item([content])) != whole and lines(apart) == lines(whole) else None


def _laid_out(blocks, pad="", wrapped=False, empty=False):
    """``(a list item?, one that goes on the list above it?, its lines)`` of
    each block, in the file's order. In the document only a heading holds
    blocks, so any other block with some is a list item: its own marker's, or a
    bullet's. What such an item holds stands indented under it (``pad``), with
    no bullet of its own; first of all two columns further, or it would be the
    item's own text, but for code and math, unless the bullet only wraps a block
    (``wrapped``). An ``empty`` item ends at a blank line, so what it holds
    starts with an item. A rule holds nothing, and no bullet can stand before
    one."""
    marker = None
    for n, block in enumerate(blocks):
        content, children = block["content"], block["children"]
        own, kind = LIST_BLOCK_RE.match(content), block_class(content)
        starts = empty and not n
        if RULE_LINE_RE.fullmatch(content) and not starts:
            bare = content
        else:
            bare = None if own or starts or children and (pad or kind != "heading") else _bare(content, pad)
        if bare is None:
            first, *rest = (content if own else f"- {content}").split("\n")
            under = " " * content_column(first)
            was, marker = marker, first.split(" ")[0][-1]     # another marker is another list
            joins = starts or (was == marker if was else breaks_paragraph(first))
            yield True, joins, [pad + first, *item_rest(rest, own, pad, under)]
            yield from _laid_out(children, pad + under, first[0] in "-*+" and wraps_block(first[2:]),
                                 bool(LIST_BLOCK_RE.fullmatch(content)))
        else:
            further = "  " if pad and not n and (wrapped or kind not in ("fence", "math")) else ""
            yield False, False, [pad + further + line if line else "" for line in bare.split("\n")]
            yield from _laid_out(children, pad)


def _document_blocks(nodes, highlights=True, notes=True, resolve_ref=None, page_file=None, page_id=None,
                     on_sheet=False, depth=0) -> list:
    """``nodes`` as ``document`` takes them, each with its Markdown. One with
    nothing to show takes no level: its children stand in its place, as do
    those below ``MAX_NESTED`` levels."""
    out = []
    for node in nodes:
        content = _block_markdown(node, highlights, notes, resolve_ref, page_file, page_id, on_sheet)
        deeper = bool(content) and depth < MAX_NESTED
        children = _document_blocks(node["children"], highlights, notes, resolve_ref, page_file, page_id,
                                    on_sheet or is_sheet(node.get("properties") or {}), depth + deeper)
        if content:
            out.append({"content": content, "children": children if deeper else []})
        if not deeper:
            out += children
    return out


def _closed(text) -> str:
    """``text`` with the code or math it leaves open closed, or it would take
    in the notes below it. A ``$$`` that goes with one inside a line
    (``is $$``, ``x``, ``$$``) opens nothing."""
    closer = None
    for line in text.split("\n"):
        closer = code_closer(line, closer)
    return f"{text}\n{closer}" if closer and (closer != "$$" or text.count("$$") % 2) else text


def _item(lines) -> str:
    """``lines`` as one list item."""
    return "- " + "\n  ".join("\n".join(lines).split("\n"))


def _block_markdown(node, highlights=True, notes=True, resolve_ref=None, page_file=None, page_id=None,
                    on_sheet=False) -> str:
    """One block's Markdown, "" for one with nothing to show. A note is its
    text. A highlight with its page and comment, handwriting, a recording, a
    picture or a link region is a list item, which holds its lines together.
    ``on_sheet``: a sheet of paper is among the block's ancestors, so a text box
    or a picture under it is on that sheet."""
    props = node.get("properties") or {}
    # A picture is placed on the page as a text box is, so the notes switch
    # takes it out with the other notes and the highlights switch leaves it.
    picture_line = markdown_of(node.get("content"), props["picture"]) if notes and is_picture(props) else ""
    content = block_text(node)
    lead = (node.get("content") or "").lstrip("\n").split("\n")[0]
    if text_column(lead) >= 4:      # code by its indent
        content = lead[:len(lead) - len(lead.lstrip())] + content
    content = _closed(resolve_block_links(obsidian_image_sizes(content), resolve_ref, page_file, page_id))
    # The two export switches. A highlight block carries both a PDF region and
    # (often) writing of your own, so dropping highlights keeps its text as a
    # plain note rather than losing the note with the quote.
    if not highlights and (is_highlight(props) or is_link(props) or is_ink(props)
                           or is_recording(props)):
        props = {}
    if not notes:
        content = ""
    under = [content] if content else []

    # A link region: an internal document link whose paper is in the export
    # links to its .md by relative filename; otherwise the stored URL.
    link_href = None
    if is_link(props):
        filename = page_file(props["link_page_id"]) \
            if page_file and props.get("link_page_id") else None
        link_href = urlquote(filename) if filename else (props.get("link_url") or None)

    if link_href:
        label = content or (props.get("quote") or "").strip()
        if not label and resolve_ref and props.get("link_page_id"):
            ref = resolve_ref(props["link_page_id"])
            label = _link_label((ref or {}).get("content"), "")
        return _item([f"[{label or link_href}]({link_href})"])
    if is_highlight(props):
        quote = (props.get("quote") or "").strip()
        if not quote:
            return content
        page_no = page_of(props)
        return _item([*(f"> {line}" for line in quote.split("\n")),
                      *([f"`p.{page_no}`"] if page_no is not None else []), *under])
    if is_ink(props):
        # A handwriting group: its picture (the builder renders the .ink file
        # to an SVG of the same stem — ink_svg_name) and the caption under it;
        # a group whose file is not stored yet has no picture, its caption
        # alone.
        if not props.get("ink_url"):
            return content
        page_no = page_of(props)
        label = f"Handwriting (p.{page_no})" if page_no else "Handwriting"
        return _item([f"![{label}]({ink_svg_name(props['ink_url'])})", *under])
    if is_recording(props):
        # A recording: its length and a link per audio file (bundled like
        # any upload), its title under it; the transcript is its children.
        urls = [s["url"] for s in segments_of(props)]
        links = [f"[audio]({urls[0]})"] if len(urls) == 1 else \
            [f"[part {i}]({url})" for i, url in enumerate(urls, 1)]
        return _item([" ".join([f"**{recording_heading(props)}**", *links]), *under])
    if picture_line:
        # A picture placed on a page: its image, the caption as its alt
        # text (bundled like any upload), then the page line a text box
        # carries.
        page_no = picture_page(props, on_sheet)
        return _item([picture_line, *([f"`p.{page_no}`"] if page_no else [])])
    # A text box on a PDF page is your writing placed there: the note, then the
    # page line a highlight carries.
    page_no = box_page(props, on_sheet)
    return _item([content, f"`p.{page_no}`"]) if content and page_no else content


# --- asset handling ----------------------------------------------------------

def ink_svg_name(ink_url: str) -> str:
    """The upload URL a handwriting group's rendered picture is written
    under: the ``.ink`` file's stem with ``.svg``. No such upload exists —
    the export builders generate the SVG (``gamma.ink.to_svg``) as a blob at
    the rewritten asset path, so the link resolves inside the zip."""
    return re.sub(r"\.ink$", ".svg", ink_url or "")


def collect_and_rewrite(md, include_pdf=True, prefix="assets/"):
    """Rewrite ``/api/uploads/<sha>.<ext>`` refs to ``<prefix><sha>.<ext>`` and
    return ``(new_md, {filenames})``. PDFs are left as absolute links (and not
    collected) when ``include_pdf`` is False."""
    assets = set()

    def repl(m):
        filename = m.group(1)
        if filename.lower().endswith(".pdf") and not include_pdf:
            return m.group(0)
        assets.add(filename)
        return f"{prefix}{filename}"

    return UPLOAD_RE.sub(repl, md), assets


def slugify(title, block_id):
    """Notion-style filename stem: sanitized title plus a short id suffix so
    same-titled pages never collide."""
    t = _INVALID_FILENAME.sub("", (title or "").strip())
    # Finder and Files hide names beginning with a dot.
    t = re.sub(r"\s+", " ", t).lstrip(". ")[:80].rstrip() or "Untitled"
    safe_id = re.sub(r"[^A-Za-z0-9_-]", "", block_id or "")[:12]
    return f"{t}-{safe_id}" if safe_id else t
