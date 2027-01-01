"""An AI chat conversation as a file to keep (docs/dev/chat_history.md
"Exporting a conversation"): the transcript in Markdown — who said what, the
pictures each message carried, the steps a reply took with the pictures its
tools looked at, and the reply itself — with every picture written beside it
under ``assets/``. The pictures are read or drawn here as the chat shows
them (``ai_pictures.picture_at``), so the file holds what the chat showed and
opens without a server. A conversation without pictures is the bare .md.

What the chat shows is what goes: no reasoning, no tool output, no prompt
(the context export, ``ai_context.context_markdown``, is that view). A
conversation with an agent on a computer (``computer_chats``, its owner's:
docs/dev/local_agents.md "The chat's computer side") goes the same way: the
person's messages with the passages they carried, and the agent's with its
steps in words, its reply, the files it changed and how its turn ended."""

import hashlib
import io
import re
import zipfile

from . import ai_pictures, ai_plan, skills
from .blocks_store import PATH_SEP, folder_path
from .db import page_now
from .documents.formats import IMAGE_EXTENSIONS
from .logbuf import log
from .text_box import escape_markdown

ASSETS = "assets/"
# A Markdown image of the reply whose target is one of the chat's own
# pictures: ``![alt](/api/…)``, optionally ``<…>`` and a title.
_IMAGE_RE = re.compile(r'(!\[([^\]\n]*)\]\(\s*<?)(/api/(?:uploads|ai/page-image|ai/ink-image|ai/selection-crop)/[^)\s>]+)'
                       r'(>?(?:\s+"[^"\n]*")?\s*\))')
_FENCE_RE = re.compile(r"^\s{0,3}(`{3,}|~{3,})")
_UNSAFE_NAME = re.compile(r'[\\/:*?"<>|\s]+')


def download_base(title: str) -> str:
    """The download's file name without its extension (as the chat names the
    context export)."""
    return _UNSAFE_NAME.sub(" ", title).strip()[:80].strip() or "AI chat"


def _plural(n: int, word: str) -> str:
    return f"{n} {word}{'' if n == 1 else 's'}"


def _alt(text) -> str:
    return " ".join(str(text or "").replace("[", "(").replace("]", ")").split())[:200] or "picture"


class _Assets:
    """The pictures one export writes, each once: by the URL the chat shows
    it from, then by its bytes (``<content hash>.<ext>``)."""

    def __init__(self, ws: str, conn):
        self.ws, self.conn = ws, conn
        self.by_url: dict[str, str | None] = {}
        self.files: dict[str, bytes] = {}

    def place(self, url: str) -> str | None:
        """The relative path the picture ``url`` is written at, None when it
        can no longer be read or drawn."""
        if url in self.by_url:
            return self.by_url[url]
        try:
            shown = ai_pictures.picture_at(self.ws, self.conn, url)
        except Exception as error:  # one picture that fails never fails the export
            log.warning(f"[chat_export] picture skipped: {error}")
            shown = None
        arcname = None
        if shown:
            data, media = shown
            arcname = f"{ASSETS}{hashlib.sha256(data).hexdigest()[:20]}{IMAGE_EXTENSIONS.get(media, '.img')}"
            self.files.setdefault(arcname, data)
        self.by_url[url] = arcname
        return arcname

    def image(self, url: str, alt: str) -> str:
        """The Markdown that shows ``url``, or says it is gone."""
        arcname = self.place(url) if url else None
        return f"![{_alt(alt)}]({arcname})" if arcname else f"*(picture no longer available: {_alt(alt)})*"


# --- what a message carries, as the chat reads it (chat/chatPictures.js) ----------------

def _int(value, default: int = 0) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def picture_url(picture) -> str:
    """The URL a message's picture shows from (``pictureUrl``)."""
    if isinstance(picture, str):
        return picture
    if not isinstance(picture, dict):
        return ""
    if picture.get("kind") in ai_pictures.REGION_KINDS:
        box = ai_pictures.parse_box(picture.get("box")) if picture.get("box") is not None else None
        return ai_pictures.picture_url_of_page(str(picture.get("page_id") or ""), _int(picture.get("page"), 1),
                                               box, bool(picture.get("ink")))
    return str(picture.get("url") or "")


def picture_alt(picture) -> str:
    """What a message's picture reads as (``pictureAlt``)."""
    if not isinstance(picture, dict):
        return "Pasted image"
    kind, page = picture.get("kind"), picture.get("page")
    if kind == "file":
        return f"Image file {picture['name']}" if picture.get("name") else "Image file"
    if kind == "area":
        return f"Region of PDF page {page}"
    if kind == "view":
        return f"PDF page {page} as you see it" + (", with your handwriting" if picture.get("ink") else "")
    return "Pasted image"


def chip_picture(action) -> str:
    """The picture a reply's tool chip expands to (``chipPicture``)."""
    if not isinstance(action, dict) or action.get("error"):
        return ""
    if isinstance(action.get("picture"), str) and action["picture"]:
        return action["picture"]
    if action.get("kind") == "view" and action.get("page_id") and action.get("pdf_page"):
        return ai_pictures.picture_url_of_page(str(action["page_id"]), _int(action["pdf_page"], 1))
    if action.get("kind") == "ink" and action.get("block_id"):
        return ai_pictures.ink_picture_url(str(action["block_id"]))
    return ""


def selection_crops(message: dict) -> list[str]:
    """The URLs of the selection pictures a reply sent the model (the
    coverage pill "Picture of the selection sent")."""
    urls = []
    for entry in message.get("context") or []:
        if not isinstance(entry, dict) or not entry.get("doc_id"):
            continue
        for passage in (entry.get("selection") or {}).get("passages") or []:
            box = passage.get("box") if isinstance(passage, dict) and passage.get("crop") else None
            if isinstance(box, list) and len(box) == 4:
                urls.append(f"/api/ai/selection-crop/{entry['doc_id']}?page={_int(passage.get('page'), 1)}"
                            f"&box={','.join(str(v) for v in box)}")
    return urls


# --- the transcript ---------------------------------------------------------------------

def _reply_text(text: str, assets: _Assets) -> str:
    """The reply's Markdown with its pictures pointing at ``assets/``;
    fenced code stays as written."""
    def swap(match):
        arcname = assets.place(match.group(3))
        if not arcname:
            return f"*(picture no longer available: {_alt(match.group(2))})*"
        return f"{match.group(1)}{arcname}{match.group(4)}"

    out, fence = [], ""
    for line in text.split("\n"):
        opened = _FENCE_RE.match(line)
        if fence:
            if opened and opened.group(1)[0] == fence[0] and len(opened.group(1)) >= len(fence) \
                    and not line.strip()[len(opened.group(1)):].strip():
                fence = ""
            out.append(line)
        elif opened:
            fence = opened.group(1)
            out.append(line)
        else:
            out.append(_IMAGE_RE.sub(swap, line))
    return "\n".join(out)


def _asked_text(message: dict) -> str:
    """A person's message as the export writes it: its text, the skills'
    mentions in it (skills.display)."""
    return skills.display(message).strip()


def _message(message: dict, assets: _Assets) -> list[str]:
    user = message.get("role") == "user"
    text = _asked_text(message) if user else str(message.get("text") or "").strip()
    if user:
        head = "## You"
    else:
        head = "## AI" + "".join(f" · {bit}" for bit in (message.get("model"), message.get("effort")) if bit)
    out = [head, ""]
    for picture in message.get("images") or []:
        out += [assets.image(picture_url(picture), picture_alt(picture)), ""]
    pdfs = [str(name) for name in message.get("pdfs") or [] if name]
    if pdfs:
        out += [f"*Attached: {', '.join(pdfs)}*", ""]
    pages = [f"“{p['title']}”" for p in message.get("contextPages") or [] if isinstance(p, dict) and p.get("title")]
    if user and pages:
        out += [f"*Pages in context: {', '.join(pages)}*", ""]
    extensions = [f"“{e['title']}”" for e in message.get("contextExtensions") or []
                  if isinstance(e, dict) and e.get("title")]
    if user and extensions:
        out += [f"*Extensions attached: {', '.join(extensions)}*", ""]
    if user:
        task = message.get("voiceTask")
        if (isinstance(task, str) and not message.get("steered")
                and 0 < len(task.strip()) <= 600 and task.strip() != text):
            out += ["**GPT-Live task**", "", _code(task.strip()), "", "**Original words**", ""]
        return out + ([text, ""] if text else [])
    crops = selection_crops(message)
    if crops:
        out += ["*Picture of the selection sent:*", ""]
        for url in crops:
            out += [assets.image(url, "Picture of the selection sent"), ""]
    steps = [a for a in message.get("actions") or [] if isinstance(a, dict) and a.get("summary")]
    if steps:
        out += ["**Steps**", ""]
        for action in steps:
            out.append(f"- {' '.join(str(action['summary']).split())}" + (" *(failed)*" if action.get("error") else ""))
            url = chip_picture(action)
            if url:
                out += ["", f"  {assets.image(url, action['summary'])}", ""]
        out.append("")
    out += plan_lines(message.get("plan"))
    if message.get("error"):
        detail = " ".join(text.split())[:300]
        return out + [f"*This reply failed{': ' + detail if detail else '.'}*", ""]
    if text:
        out += [_reply_text(text, assets), ""]
    if message.get("errorKind"):
        out += ["*The reply broke off here.*", ""]
    return out


# --- a computer agent's conversation (local_agents/chats.py's messages) -----------------

def _place(step: dict) -> str:
    """A step's path as the export names it, as plain text (nothing in a
    file's name read as Markdown)."""
    return "a file outside the folder" if step.get("path") == "outside" else escape_markdown(str(step.get("path") or ""))


def _explored_groups(explored: list[dict]) -> list[dict]:
    """What a command explored (its step's ``explored``) in the groups the
    chat words it by (chat/computer/computerChat.js ``exploredGroups``): its
    actions in order, consecutive reads (or listings) of paths one group
    ``{kind, paths, query}``, a place outside the folder named once in it,
    each search its own."""
    groups: list[dict] = []
    for action in explored:
        kind, path = action.get("kind"), str(action.get("path") or "")
        last = groups[-1] if groups else None
        if kind != "search" and path and last and last["kind"] == kind and last["paths"]:
            if path != "outside" or "outside" not in last["paths"]:
                last["paths"].append(path)
        else:
            groups.append({"kind": kind, "paths": [path] if path else [], "query": str(action.get("query") or "")})
    return groups


def _read(place: str) -> str:
    return f"Read {place}" if place else "Read a file"


def _searched(query) -> str:
    """A search in words, its pattern in code: nothing of it is Markdown."""
    query = " ".join(str(query or "").split())
    return f"Searched for {_code(query)}" if query else "Searched the sources"


def explored_text(explored: list[dict]) -> str:
    """What a command that only explored did, in words, as the chat words
    it (``_explored_groups``, tests/shared/explored.json): "Read main.tex,
    refs.bib · Searched for `TODO`", a read and a search as a step of
    theirs reads, a listing's place outside the folder the files there, its
    paths and queries plain text."""
    words = []
    for group in _explored_groups(explored):
        if group["kind"] == "read":
            words.append(_read(", ".join(_place({"path": path}) for path in group["paths"])))
        elif group["kind"] == "list":
            places = ", ".join("files outside the folder" if path == "outside" else escape_markdown(path)
                               for path in group["paths"])
            words.append(f"Listed {places}" if places else "Listed the files")
        else:
            words.append(_searched(group["query"]))
    return " · ".join(words)


def step_text(step: dict) -> str:
    """A step in words, as the chat words it (chat/computer/computerChat.js
    ``stepText``): "Read sections/intro.tex", "Ran latexmk", "Read Gamma:
    read_page", a search's pattern in code; one asked about "Asked to run
    latexmk", then "Allowed …" or "Not allowed …"."""
    kind, path, program = step.get("kind"), _place(step), str(step.get("program") or "")
    status = step.get("status")
    if status in ("asked", "allowed", "declined"):
        lead = {"asked": "Asked to", "allowed": "Allowed to", "declined": "Not allowed to"}[status]
        if kind == "run":
            return f"{lead} run {program}" if program else f"{lead} run a command"
        if kind == "edit":
            return f"{lead} edit {path}" if path else f"{lead} edit a file"
        return {"asked": "Asked to go further", "allowed": "Allowed", "declined": "Not allowed"}[status]
    if kind == "read":
        return _read(path)
    if kind == "edit":
        return f"Edited {path}" if path else "Edited a file"
    if kind == "run" and step.get("explored"):
        return explored_text(step["explored"])
    if kind == "run":
        return f"Ran {program}" if program else "Ran a command"
    if kind == "gamma":
        from .local_agents.events import gamma_words  # local: the agents' package loads where its steps are read

        return gamma_words(str(step.get("tool") or ""))
    if kind == "search":
        return _searched(step.get("query"))
    return "Worked"


def plan_lines(plan) -> list[str]:
    """A reply's plan as the export writes it (docs/dev/ai.md "The plan"),
    read as the chat reads one (``ai_plan.plan_of``, whatever was saved): a
    task list under **Plan**, the steps done ticked, each step's words as
    plain text (``text_box.escape_markdown``: nothing in them is read as
    Markdown); none for no plan."""
    steps = ai_plan.plan_of(plan)
    if not steps:
        return []
    return ["**Plan**", "", *(f"- [{'x' if s['status'] == 'completed' else ' '}] {escape_markdown(s['text'])}"
                              for s in steps), ""]


def _code(text: str) -> str:
    """``text`` as inline code no backtick of its own can close, so nothing
    in it (a picture, a tag) is read as Markdown."""
    fence = "`" * (max((len(run) for run in re.findall(r"`+", text)), default=0) + 1)
    pad = " " if text.startswith("`") or text.endswith("`") else ""
    return f"{fence}{pad}{text}{pad}{fence}"


def step_line(step: dict) -> str:
    """A step's line of the export: its words, a command's first line after
    them in code, and how it went when it failed (with the exit code the
    agent said)."""
    line = f"- {step_text(step)}"
    command = next((part.strip() for part in str(step.get("command") or "").splitlines() if part.strip()), "")
    if command and step.get("status") not in ("asked", "allowed", "declined"):
        line += f": {_code(command[:300])}"
    if step.get("status") == "failed":
        code = step.get("exit")
        line += f" *(failed, exit {code})*" if isinstance(code, int) and not isinstance(code, bool) else " *(failed)*"
    return line


def _turn(message: dict, agent: str) -> list[str]:
    """The agent's message: its steps, its reply, what it changed, and how
    its turn ended when it did not answer; a message the person steered in
    where the agent took it, the turn going on under its heading again."""
    label = str(message.get("label") or agent)
    head = ["## " + " · ".join(str(bit) for bit in (label, message.get("model"), message.get("effort")) if bit), ""]
    out = list(head)
    if message.get("fresh"):
        out += [f"*{label} started a new session: it did not remember the earlier turns.*", ""]
    for steps, text, steer in _parts(message):
        if steps:
            out += ["**Steps**", ""]
            out += [step_line(s) for s in steps]
            out.append("")
        if steer is None:   # the plan goes with the turn's newest part, as the chat draws it
            out += plan_lines(message.get("plan"))
        if text:
            out += [text, ""]
        if steer is not None:
            out += _asked(steer) + head
    named = [str(path) for path in message.get("changes") or [] if path]
    changed = max(_int(message.get("changed")), len(named))
    if changed or message.get("built"):
        out += [f"**Changed · {changed}**" if changed else "**Changed**", ""]
        out += [f"- {path}" for path in named]
        if changed > len(named):
            out.append(f"- and {changed - len(named)} more")
        if message.get("built"):
            out.append("- The PDF was rebuilt")
        out.append("")
    state = message.get("state")
    if state == "failed":
        error = " ".join(str(message.get("error") or "").split())[:300]
        out += [f"*This turn failed{': ' + error if error else '.'}*", ""]
    elif state == "stopped":
        out += ["*Stopped.*", ""]
    elif state in ("queued", "running"):
        out += [f"*{label} was still working when this was exported.*", ""]
    return out


def _parts(message: dict) -> list[tuple[list, str, dict | None]]:
    """The agent's message cut where messages were steered into its turn
    (``steers``, each at its ``place``: the length of the text then and how
    many steps had come), as the chat draws it (computerChat.js
    ``steerParts``): ``[(steps, text, steer)]``, the last part's steer
    None."""
    text = str(message.get("text") or "")
    steps = [s for s in message.get("steps") or [] if isinstance(s, dict)]
    parts, at, step = [], 0, 0
    for steer in message.get("steers") or []:
        place = steer.get("place") if isinstance(steer, dict) and isinstance(steer.get("place"), dict) else {}
        end = min(max(_int(place.get("text")), at), len(text))
        upto = min(max(_int(place.get("steps")), step), len(steps))
        parts.append((steps[step:upto], text[at:end].strip(), steer))
        at, step = end, upto
    return parts + [(steps[step:], text[at:].strip(), None)]


def _asked(message: dict) -> list[str]:
    """The person's message to an agent: the passages it carried, each
    quoted with its page, then its text."""
    out = ["## You", ""]
    for passage in message.get("selections") or []:
        if isinstance(passage, dict) and passage.get("text"):
            page = f" *(p. {passage['page']})*" if passage.get("page") else ""
            out += [f"> {' '.join(str(passage['text']).split())[:600]}{page}", ""]
    text = _asked_text(message)
    return out + ([text, ""] if text else [])


def _scope(conn, bucket: str) -> str:
    """What the conversation is the chat of, in words."""
    if not bucket or bucket == "home":
        return "the library"
    path = folder_path(conn, bucket)
    if path:
        return f"the folder “{PATH_SEP.join(path)}”"
    row = conn.execute("SELECT content FROM unified_blocks WHERE id = ? AND parent_id = 'root'",
                       (bucket,)).fetchone()
    return f"“{(row[0] or '').strip() or 'Untitled'}”" if row else ""


def transcript(ws: str, conn, messages: list, title: str, bucket: str = "",
               agent: str = "") -> tuple[str, dict[str, bytes]]:
    """``(markdown, {arcname: bytes})``: the conversation and the pictures it
    names, read or drawn now in the workspace ``ws``; with ``agent`` (its
    label) a conversation with that agent on a computer."""
    assets = _Assets(ws, conn)
    messages = [m for m in messages or [] if isinstance(m, dict)]
    scope = _scope(conn, bucket)
    out = [f"# {title}", "",
           f"{f'Chat with {agent}' if agent else 'AI chat'}{' of ' + scope if scope else ''} · "
           f"{_plural(len(messages), 'message')} · exported {page_now()[:16].replace('T', ' ')} UTC", ""]
    for message in messages:
        if not agent:
            out += _message(message, assets)
        else:
            out += _asked(message) if message.get("role") == "user" else _turn(message, agent)
    return "\n".join(out).rstrip() + "\n", assets.files


def export_file(ws: str, conn, messages: list, title: str, bucket: str = "",
                agent: str = "") -> tuple[bytes, str, str]:
    """``(data, download name, media type)``: the transcript as a bare .md,
    or a zip of it with its ``assets/`` when it names any picture."""
    base = download_base(title)
    text, files = transcript(ws, conn, messages, title, bucket, agent)
    if not files:
        return text.encode("utf-8"), f"{base}.md", "text/markdown; charset=utf-8"
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr(f"{base}.md", text)
        for arcname, data in sorted(files.items()):
            z.writestr(arcname, data, compress_type=zipfile.ZIP_STORED)  # already compressed
    return out.getvalue(), f"{base}.zip", "application/zip"
