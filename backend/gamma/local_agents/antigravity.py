"""Run the official Antigravity agent over stdio ACP. See
docs/dev/local_agents.md#antigravity for session, tool and permission details.

The process starts in a clean directory with Gamma's profile so a synced
folder cannot supply startup hooks or MCP servers. Its custom agent receives
the actual work directory in the prompt. Each native file or command
request goes through the permission handler. A scoped Gamma MCP token
travels only in the session's HTTP header.

The response to session/prompt ends a turn unless the user steered it or
a tool denial needs explaining. agy ends a prompt on denial, so send the
reason at most once. Never replay a failed prompt or an expired login.
"""

import base64
import hashlib
import json
import os
import re
import shutil
import threading
import time
import urllib.error
import urllib.request
from collections import deque
from pathlib import Path

from .. import config, net_proxy, version
from ..logbuf import log
from . import antigravity_acp as acp, events, procs, prompt as prompts, rpc
from .antigravity_acp import profile_dir

INITIALIZE_S = 30
START_S = 60           # a session opened, a setting changed
GAMMA_S = 10           # /mcp's answer to the driver itself
MODELS_S = 20
MAX_IMAGES = 6
MAX_IMAGE_BYTES = 20 * 1024 * 1024
MAX_MEDIA_BYTES = 30 * 1024 * 1024
MAX_FILES = 400        # the work folder's files the prompt names
MAX_DECLINES = 1       # explain a decline once, never loop on a denied command

AGENT = "gamma"        # the custom agent every turn runs as
COMMAND, PLAN = "run_command", "update_steps"
EDITS = ("write_file", "edit_file")
TOOLS = ("read_file", *EDITS, PLAN, COMMAND)
GAMMA_PREFIX = f"mcp_{events.MCP_NAME}_"   # a call of Gamma's own tools: mcp_gamma_turn_<tool>
INSTRUCTIONS = ("You work for the owner of a folder on this computer from Gamma, their notes app. The message names "
                "the folder: give every tool the absolute path of a file in it, and start a command with `cd` to it. "
                "You read and change files in that folder alone.")
STATUSES = {"done": "completed", "skipped": "completed"}   # update_steps' words for a status Gamma keeps another way

CHECK_QUOTA = "Check `agy usage` in a terminal signed in to the same Google account."
QUOTA = f"Antigravity's quota is used up for now. {CHECK_QUOTA}"
SILENT = f"Antigravity ended its turn without an answer. Its quota may be used up. {CHECK_QUOTA}"
OUTSIDE = "it is outside the folder you work in"
RELATIVE = "a tool needs a file's absolute path"
UNOFFERED = "Gamma does not offer that here"
NO_COMMANDS = "you cannot run commands here"
# As agy reaches Gamma: through the network proxy, and trusting no certificate pinned in the desktop app.
_GAMMA = net_proxy.build_opener(cert_pins=False)
_EXITED = re.compile(r"^Command exited with code -?\d+\.\n\nCommand output:\n")


def start_dir(cwd: str) -> Path:
    """The directory a turn on the folder ``cwd`` starts in: the same one
    each time, as a session goes on where it began, and its own, since a
    folder has one turn at a time."""
    return config.ANTIGRAVITY_DIR / "start" / hashlib.sha256(cwd.encode("utf-8", "replace")).hexdigest()[:16]


def _write(path: Path, text: str) -> None:
    """``text`` in ``path``, whole or not at all, only when it is another
    (two turns may start at once)."""
    try:
        if path.read_text(encoding="utf-8") == text:
            return
    except (OSError, ValueError):
        pass
    path.parent.mkdir(parents=True, exist_ok=True)
    part = path.with_name(f"{path.name}.{os.getpid()}-{threading.get_ident()}.part")
    part.write_text(text, encoding="utf-8")
    os.replace(part, path)


def prepare(cwd: str) -> Path:
    """Gamma's settings and its agent as this Gamma writes them, and
    ``start_dir`` with nothing in it (what a command of an earlier turn left
    there would be this one's settings) → that directory."""
    settings = {"permissions": {"ask": ["read_file(*)", "write_file(*)", "command(*)"],
                                "allow": [f"mcp({events.MCP_NAME}/*)"]}}
    _write(profile_dir() / "antigravity-cli" / "settings.json", json.dumps(settings, indent=1) + "\n")
    _write(profile_dir() / "config" / "agents" / AGENT / "agent.md",
           f"---\nname: {AGENT}\ndescription: Works on one folder's files for Gamma.\ntools: [{', '.join(TOOLS)}]\n"
           f"subagent: false\n---\n{INSTRUCTIONS}\n")
    start = start_dir(cwd)
    if start.exists():
        try:
            _clear(start)
        except PermissionError as e:
            # Windows can still hold the previous CLI's working directory
            # when a missing session starts afresh. Only the empty root
            # may survive, never a file or directory from the last turn.
            if getattr(e, "winerror", None) != 32 or e.filename != str(start) or any(start.iterdir()):
                raise
    for part in ("objects", "refs"):   # what makes a directory a repository, where the search for .agents ends
        (start / ".git" / part).mkdir(parents=True)
    (start / ".git" / "HEAD").write_text("ref: refs/heads/main\n", encoding="utf-8")
    return start


def _clear(folder: Path) -> None:
    """``folder`` deleted with all in it, the read-only too (what git writes
    is, and Windows deletes no such file)."""
    try:
        shutil.rmtree(folder)
    except PermissionError:
        os.chmod(folder, 0o700)
        for top, dirs, files in os.walk(folder):
            for path in (os.path.join(top, name) for name in (*dirs, *files)):
                if not os.path.islink(path):
                    os.chmod(path, 0o700)
        shutil.rmtree(folder)


def _conversations() -> list[tuple[str, Path]]:
    """What the profile holds of each conversation: its session's id and a
    file or a directory of it."""
    root = profile_dir() / "antigravity-cli"
    return [(path.name.split(".", 1)[0], path)
            for path in (*(root / "conversations").glob("*.db*"), *(root / "brain").glob("*"))]


def _remove(paths) -> None:
    for path in paths:
        try:
            _clear(path) if path.is_dir() else path.unlink(missing_ok=True)
        except OSError as e:
            log.info(f"[agents] a conversation of Antigravity's could not be deleted: {e}")


def forget(session: str) -> None:
    """The conversation ``session`` deleted from the profile, with the
    conversation of Gamma's it was of."""
    _remove(path for name, path in _conversations() if name == session)


def sweep(kept: set[str]) -> None:
    """The profile's conversations that are not among the sessions ``kept``
    deleted, at start, before a turn runs: those of a removed vault, or of a
    conversation that went on in another session. So are the directories
    turns started in."""
    _remove(path for name, path in _conversations() if name not in kept)
    _remove([config.ANTIGRAVITY_DIR / "start"])


# --- the models ------------------------------------------------------------------------------------

_MODEL = re.compile(r"^(?P<slug>[A-Za-z0-9][\w.:-]*)\t(?P<label>.+)$")
_EFFORT = re.compile(r"^(?P<label>.+?) \((?P<effort>[A-Za-z]+)\)$")


def _models(text: str) -> list[dict]:
    """``agy models``' lines, ``slug<TAB>Label (Effort)``, as Gamma keeps
    models (``events.model``): the slugs that differ in their effort alone
    (``gemini-helium-high``, ``gemini-helium-low``) are one model, its own
    effort the one listed first; the first line's is the one Antigravity
    uses when none is chosen."""
    found: dict[str, dict] = {}
    for line in text.splitlines():
        listed = _MODEL.match(line.strip())
        if not listed:
            continue
        slug, label = listed["slug"], listed["label"].strip()
        said = _EFFORT.match(label)
        effort = said["effort"].lower() if said else ""
        if effort and slug.endswith(f"-{effort}"):
            slug, label = slug[:-len(effort) - 1], said["label"]
        else:
            effort = ""
        model = found.setdefault(slug, {"label": label, "efforts": []})
        if effort and effort not in model["efforts"]:
            model["efforts"].append(effort)
    out = [events.model(slug, m["label"], _by_strength(m["efforts"]), next(iter(m["efforts"]), None), n == 0)
           for n, (slug, m) in enumerate(found.items())]
    return out[:events.MAX_MODELS]


def _by_strength(efforts: list[str]) -> list[str]:
    order = ("none", "minimal", "low", "medium", "high", "xhigh", "extra", "max")
    return sorted(efforts, key=lambda e: order.index(e) if e in order else len(order))


def models(argv: list[str]) -> list[dict]:
    """The models Antigravity offers (``agy models``, which starts no
    conversation); [] when it does not say."""
    # The models subcommand has no --gemini-dir. Only this short-lived
    # listing needs a different home. A chat keeps the user's actual HOME.
    home = str(profile_dir().parent)
    env = {**procs.child_env(drop=acp.DROP_ENV), "HOME": home, "USERPROFILE": home}
    code, output = procs.run_quick(argv + ["models"], timeout=MODELS_S, env=env)
    return _models(output) if code == 0 else []


# --- what the prompt carries -----------------------------------------------------------------------

def files_in(root: str) -> tuple[list[str], bool]:
    """The files of ``root``, the ones nearest its top first, relative with
    ``/``, at most ``MAX_FILES``, and whether there are more: no hidden one,
    none in a hidden directory or an ``events.SKIPPED_DIRS`` one, no link
    to a directory followed, none that cannot be reached. What a turn with
    no command has in place of a listing."""
    out, left = [], deque([("", root)])
    deadline = time.monotonic() + 2
    while left:
        if time.monotonic() > deadline:
            return out, True
        prefix, folder = left.popleft()
        try:
            entries = sorted(os.scandir(folder), key=lambda e: e.name)
        except OSError:
            continue
        for entry in entries:
            if entry.name.startswith("."):
                continue
            try:
                folder_too, file_too = entry.is_dir(follow_symlinks=False), entry.is_file(follow_symlinks=False)
            except OSError:   # a link that loops, or into what this user may not read
                continue
            if folder_too:
                if entry.name not in events.SKIPPED_DIRS:
                    left.append((f"{prefix}{entry.name}/", entry.path))
            elif file_too:
                if len(out) == MAX_FILES:
                    return out, True
                out.append(prefix + entry.name)
    return out, False


_IMAGES = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
           ".gif": "image/gif"}


def _pictures(paths: list[str]) -> list[dict]:
    """The turn's pictures as prompt blocks; one that cannot be read, or is
    larger than ``MAX_IMAGE_BYTES``, is left to the path the prompt names."""
    out = []
    remaining = MAX_MEDIA_BYTES
    for path in paths[:MAX_IMAGES]:
        media = _IMAGES.get(Path(path).suffix.lower())
        try:
            limit = min(remaining, MAX_IMAGE_BYTES)
            if not media or not Path(path).is_file() or os.path.getsize(path) > limit:
                continue
            with open(path, "rb") as image:
                raw = image.read(limit + 1)
            if len(raw) > limit:
                continue
            remaining -= len(raw)
            data = base64.b64encode(raw).decode()
        except OSError:
            continue
        out.append({"type": "image", "mimeType": media, "data": data})
    return out


# --- the turn --------------------------------------------------------------------------------------

class AntigravityTurn(acp.Client):
    retry_resume = False  # only a missing session can safely be replaced
    mcp_approval_s = 170   # agy stops waiting at 180 s. Leave time to return the tool result.

    def __init__(self, argv: list[str], *, cwd: str, prompt: str, session: str, images: list[str], ask: bool = False,
                 stream: bool = False, model: str = "", effort: str = "", gamma: events.Gamma | None = None):
        self._start = str(prepare(cwd))
        super().__init__(argv, agent=AGENT, cwd=self._start, ask=ask, gamma=gamma)
        self.cwd = cwd             # the folder it works in, which its paths are read against; never the process's
        self.stream = stream
        self._text, self._images = prompt, list(images or ())
        self._resume, self._model, self._effort = session, model, effort
        self._token = gamma.token if gamma else ""
        self._acp = ""             # the session once it is open
        self._prompts: dict[int, str] = {}   # the prompts not answered yet, in order: their id -> the steer's ("" none)
        self._over = False         # the last prompt was answered
        self._declined: list[str] = []       # what was declined since the last prompt, in words for the agent
        self._declines = 0
        self._result: dict = {}    # the last prompt's answer
        self._usage: dict = {}
        self._message_id, self._writing = "", ""   # the message being written
        self._last_text = ""
        self._did = False          # a step began
        self._tools: dict[str, dict] = {}    # a call under way: its id -> its started event
        self._refused_calls: set[str] = set()   # those Gamma declined: their steps are over, whatever agy says next
        self._began: dict[str, float] = {}   # a command's id -> when it could run, for its ``ms``
        self._plans: dict[str, object] = {}  # an update_steps under way: its id -> its steps

    # --- the protocol -----------------------------------------------------------------

    def _run(self):
        if self.gamma_url:
            self._reach_gamma()
        self.initialize(INITIALIZE_S)
        self._acp = self._open()
        yield {"type": "session", "id": self._acp}
        for setting, value in (("model", self._model), ("thought_level", self._effort)):
            if value:
                self._request("session/set_config_option",
                              {"sessionId": self._acp, "configId": setting, "value": value}, START_S)
        files, more = files_in(self.cwd)
        if self._stop.is_set():
            return
        self._ask_agent([{"type": "text", "text": prompts.build_place(self.cwd, files, more)},
                         *_pictures(self._images), {"type": "text", "text": self._text}])
        while True:
            yield from self._flush()
            if self._over:
                yield self._done()
                return
            message = rpc.parse(self._read())
            if message is not None:
                self._dispatch(message)

    def _reach_gamma(self) -> None:
        """Gamma's ``/mcp`` takes the turn's token (``initialize``), or
        events.GammaDown with why: agy would go on without the tools and say
        nothing."""
        body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
            "protocolVersion": "2025-11-25", "capabilities": {},
            "clientInfo": {"name": "gamma", "version": version.VERSION or "dev"}}}).encode()
        request = urllib.request.Request(self.gamma_url, data=body, method="POST", headers={
            "Content-Type": "application/json", "Accept": "application/json, text/event-stream",
            "Authorization": f"Bearer {self._token}", "User-Agent": f"Gamma/{version.VERSION or 'dev'}"})
        try:
            with _GAMMA.open(request, timeout=GAMMA_S) as answer:
                answer.read(1)
        except urllib.error.HTTPError as e:
            raise events.GammaDown(f"Gamma's tools did not start for Antigravity: Gamma answered {e.code}.") from None
        except OSError as e:
            reason = events.one_line(str(getattr(e, "reason", e)), 200)
            raise events.GammaDown(f"Gamma's tools did not start for Antigravity: {reason}") from None

    def _open(self) -> str:
        """The session the turn runs in: the one it had, or a new one. A
        missing session lets the runner start afresh with the earlier
        messages (``_ChatTurn._resume_refused``). Other failures end the turn."""
        servers = [{"type": "http", "name": events.MCP_NAME, "url": self.gamma_url,
                    "headers": [{"name": "Authorization", "value": f"Bearer {self._token}"}]}] if self.gamma_url else []
        params = {"cwd": self._start, "mcpServers": servers,
                  "_meta": {"antigravity": {"eagerMcpServers": [s["name"] for s in servers]}}}
        try:
            if self._resume:
                if not events.SESSION.fullmatch(self._resume):
                    raise events.TurnFailed("Invalid Antigravity session.")
                self._request("session/resume", {"sessionId": self._resume, **params}, START_S)
                return self._resume
            session = str(self._request("session/new", params, START_S).get("sessionId") or "")
        except rpc.RequestError as e:
            if e.code == acp.SIGN_IN:
                raise events.TurnFailed(acp.NOT_SIGNED_IN) from None
            self.retry_resume = bool(self._resume and e.code == acp.SESSION_MISSING)
            raise
        if not events.SESSION.fullmatch(session):
            raise events.TurnFailed("Antigravity started no session.")
        return session

    def _ask_agent(self, blocks: list[dict], steer_id: str = "") -> bool:
        """One ``session/prompt``, its answer not waited for → whether it
        went: a steer needs a prompt under way."""
        message = self._message("session/prompt", {"sessionId": self._acp, "prompt": blocks})
        with self._ids:
            if self._stop.is_set() or (steer_id and not self._prompts):
                return False
            self._prompts[message["id"]] = steer_id
        self._send(message)
        return True

    def _dispatch(self, message: dict) -> None:
        method, params = message.get("method"), message.get("params") or {}
        if not method:
            if message.get("id") in self._prompts:
                self._answered(message)
        elif "id" not in message:
            if method == "session/update" and params.get("sessionId") == self._acp:
                self._update(params.get("update") or {})
        elif method == "session/request_permission":
            self._permission(message["id"], params)
        else:
            super()._dispatch(message)

    def _answered(self, message: dict) -> None:
        """A prompt was answered: with another waiting, agy took that one
        into the turn; else the turn goes on with what was declined, or is
        over."""
        result = message.get("result") or {}
        for key, value in (result.get("usage") or {}).items():
            if isinstance(value, int) and not isinstance(value, bool):
                self._usage[key] = self._usage.get(key, 0) + value
        with self._ids:
            self._prompts.pop(message["id"])
            following = next(iter(self._prompts.values()), None)
            going = (following is None and bool(self._declined) and result.get("stopReason") == "end_turn"
                     and "error" not in message and not self._stop.is_set())
            self._over = following is None and not going
        self._whole()
        if following is not None:
            if following:
                self._pending.append(events.steered(following))
            return
        for ask_id in list(self._asks):   # a call its prompt's end took back
            if self._unasked(ask_id) is not None:
                self._pending.append({"type": "ask_gone", "id": ask_id})
        if not going:
            self._result = message
            return
        self._declines += 1
        if self._declines > MAX_DECLINES:
            raise events.TurnFailed("Antigravity kept asking for what was declined: " + " ".join(self._declined))
        said, self._declined = " ".join(self._declined), []
        self._ask_agent([{"type": "text", "text": f"{said} Do not try it again: go on without it, and say what you "
                                                  "could not do."}])

    def _done(self) -> dict:
        """The turn's end, from the last prompt's answer."""
        text, usage = self._last_text, self._usage
        if "error" in self._result:
            error = str((self._result.get("error") or {}).get("message") or "")
            return events.done(ok=False, text=text, usage=usage, error=error or "Antigravity's turn failed.")
        last = self._result.get("result") or {}
        reason = str(last.get("stopReason") or "")
        if reason == "end_turn":
            if (text or self._did) and (last.get("usage") or not text.startswith("⚠")):
                return events.done(ok=True, text=text, usage=usage)
            return events.done(ok=False, usage=usage, error=text or SILENT)   # its own error, written as its answer
        if reason == "cancelled" and self._stop.is_set():
            return events.done(ok=False, stopped=True, text=text, usage=usage)
        error = {"refusal": QUOTA, "cancelled": "Antigravity stopped its turn."}.get(
            reason, f"Antigravity ended its turn early ({events.one_line(reason, 40) or 'no reason given'}).")
        return events.done(ok=False, text=text, usage=usage, error=error)

    # --- what it does -----------------------------------------------------------------

    def _whole(self) -> None:
        """The message being written is whole."""
        text, self._writing = self._writing, ""
        if text.strip():
            self._last_text = text.strip()
        if text.strip() or (text and self.stream):
            self._pending.append({"type": "text", "text": text})

    def _update(self, update: dict) -> None:
        kind = update.get("sessionUpdate")
        if kind == "agent_message_chunk":
            content = update.get("content") or {}
            text = content.get("text") if content.get("type") == "text" else None
            if not isinstance(text, str) or not text:
                return
            message_id = str(update.get("messageId") or "")
            if message_id != self._message_id:
                self._whole()
                self._message_id = message_id
            self._writing += text
            if self.stream:
                self._pending.append({"type": "delta", "text": text})
        elif kind in ("tool_call", "tool_call_update"):
            self._call(update)

    def _call(self, call: dict) -> None:
        """A tool call's news: its step once when it starts and once when it
        ends, a plan's once it took it."""
        call_id, name = str(call.get("toolCallId") or ""), str(call.get("name") or "")
        args = call.get("rawInput") if isinstance(call.get("rawInput"), dict) else {}
        status = call.get("status")
        ended = status in ("completed", "failed")
        if name == PLAN:
            self._plans[call_id] = args.get("steps", self._plans.get(call_id))
            if ended:
                steps = self._plans.pop(call_id)
                if status == "completed" and isinstance(steps, list):
                    self._pending.append(events.plan(
                        [{**s, "status": STATUSES.get(s.get("status"), s.get("status"))} for s in steps
                         if isinstance(s, dict)], key="title"))
            return
        if call_id not in self._tools:
            if ended or not name or call_id in self._refused_calls:
                return
            self._whole()
            self._did = True
            self._tools[call_id] = self._started(call_id, name, args)
            self._began[call_id] = time.monotonic()
            self._pending.append(self._tools[call_id])
        if ended:
            self._pending.append(self._ended_call(self._tools.pop(call_id), call, self._began.pop(call_id), status))

    def _started(self, call_id: str, name: str, args: dict) -> dict:
        path = events.rel_path(str(args.get("Path") or ""), self.cwd)
        if name == "read_file":
            return events.tool(call_id, "read", f"Read {path}", "started", path=path)
        if name in EDITS:
            whole = name == "write_file"
            diff = events.region_diff("" if whole else str(args.get("Target") or ""),
                                      str(args.get("Content" if whole else "Replacement") or ""))
            return events.tool(call_id, "edit", f"Edit {path}", "started", path=path, diff=diff, whole=whole)
        if name == COMMAND:
            line = str(args.get("CommandLine") or "")
            return events.tool(call_id, "run", f"Run {line}", "started", command=line)
        if name.startswith(GAMMA_PREFIX):
            return events.gamma_step(call_id, name[len(GAMMA_PREFIX):], "started")
        return events.tool(call_id, "other", f"Use {name}", "started")

    def _ended_call(self, begun: dict, call: dict, since: float, status: str) -> dict:
        """The step ``begun`` once its call ended: a command with its output
        and exit code (failed for one that is not 0), an edit with the lines
        it changed where agy says what stood there before."""
        extra = {}
        if begun["kind"] == "run":
            said = call.get("rawOutput")
            out = said if isinstance(said, dict) else {"output": said}
            code = out.get("exit_code")
            if status == "completed" and code not in (0, None):
                status = "failed"
            extra = {"command": begun["command"], "exit": code,
                     "output": _EXITED.sub("", str(out.get("output") or "").replace("\r\n", "\n")),
                     "ms": round((time.monotonic() - since) * 1000)}
        ended = events.tool(begun["id"], begun["kind"], begun["title"], status, path=begun.get("path", ""),
                            name=begun.get("tool", ""), **extra)
        if begun["kind"] == "edit":
            change = next((c for c in call.get("content") or [] if isinstance(c, dict) and c.get("type") == "diff"), {})
            old, new = change.get("oldText"), change.get("newText")
            if isinstance(old, str) and isinstance(new, str):
                diff = events.tool(begun["id"], "edit", "", status, diff=events.region_diff(old, new))
                ended.update({k: diff[k] for k in ("diff", "added", "removed") if k in diff})
            else:
                ended.update({k: begun[k] for k in ("diff", "whole", "added", "removed") if k in begun})
        return ended

    # --- what it may do ---------------------------------------------------------------

    def _own(self, path: str) -> bool:
        """A file of this session's own beside its conversation (what it
        writes down for itself), which is no file of the owner's."""
        own = profile_dir() / "antigravity-cli" / "brain" / self._acp
        return not Path(events.rel_path(path, str(own))).is_absolute()

    def _refused(self, name: str, args: dict) -> str:
        """Why Gamma declines a call itself, "" when it does not."""
        if name.startswith(GAMMA_PREFIX):
            return "" if self.gamma_url else UNOFFERED
        if name == COMMAND:
            return "" if self.ask else NO_COMMANDS
        if name != "read_file" and name not in EDITS:
            return UNOFFERED
        path = str(args.get("Path") or "")
        if not Path(path).is_absolute():   # agy would read it from its own directory, not from the folder
            return RELATIVE
        if self._own(path):
            return ""
        if Path(events.rel_path(path, self.cwd)).is_absolute():
            return OUTSIDE
        return "Gamma lets no agent change that file" if name in EDITS and events.protected(path, self.cwd) else ""

    def _permission(self, request_id, params: dict) -> None:
        call, options = params.get("toolCall") or {}, params.get("options") or []
        call_id, name = str(call.get("toolCallId") or ""), str(call.get("name") or "")
        args = call.get("rawInput") if isinstance(call.get("rawInput"), dict) else {}
        held = (request_id, options, call_id, name, args)
        if not self._acp or params.get("sessionId") != self._acp or self._stop.is_set():
            self._rule(held, "reject_once")
            return
        self._call({**call, "status": "pending"})   # its step, should the request come first
        refused = self._refused(name, args)
        if refused:
            log.info(f"[agents] Antigravity asked for {name}: declined ({refused})")
            self._decline(held, f"Gamma declined {_named(name, args)}: {refused}.")
            self._refused_calls.add(call_id)
            begun = self._tools.pop(call_id, None)
            if begun is not None:
                self._pending.append({**begun, "status": "failed", **({"output": refused} if begun["kind"] == "run"
                                                                       else {})})
        elif name == COMMAND:
            ask_id = str(request_id)
            self._asked(ask_id, held)
            self._pending.append(events.ask(ask_id, "command", step=call_id, command=str(args.get("CommandLine") or ""),
                                            cwd=self._start, reason=str(args.get("toolSummary") or "").strip()))
        else:
            self._rule(held, "allow_once")

    def _rule(self, held, kind: str) -> None:
        """The answer to a request: its option of ``kind``, for this once."""
        option = next((o.get("optionId") for o in held[1] if isinstance(o, dict) and o.get("kind") == kind), None)
        outcome = {"outcome": "selected", "optionId": option} if option else {"outcome": "cancelled"}
        self._send({**self.envelope, "id": held[0], "result": {"outcome": outcome}})

    def _decline(self, held, said: str) -> None:
        self._declined.append(said)   # before the answer: its prompt ends on hearing it
        self._rule(held, "reject_once")

    def _reply(self, held, decision: str, note: str, by: str) -> None:
        if decision == "deny":
            who = "Gamma" if by == "gamma" else "The owner"
            self._decline(held, f"{who} declined {_named(held[3], held[4])}" + (f": {note}" if note else "."))
            return
        if held[2] in self._began:
            self._began[held[2]] = time.monotonic()   # it runs from now: the wait for the answer is not its time
        self._rule(held, "allow_once")

    def _steer(self, text: str, steer_id: str) -> bool:
        return self._ask_agent([{"type": "text", "text": text}], steer_id)

    def _on_stop(self) -> float:
        """What waits is taken back and the prompt cancelled; with none under
        way it is killed, or it would be sent one yet."""
        if not self._prompts:
            return 0.0
        try:
            for held in self._all_asks():
                self._rule(held, "")
            self._send({**self.envelope, "method": "session/cancel", "params": {"sessionId": self._acp}})
        except EOFError:
            return 0.0
        return events.STOP_GRACE_S


def _named(name: str, args: dict) -> str:
    """A declined call as the agent is told of it."""
    what = args.get("CommandLine") if name == COMMAND else args.get("Path")
    return f"`{name}`" + (f" of {json.dumps(events.one_line(str(what), 300), ensure_ascii=False)}" if what else "")


def start(*, argv: list[str], cwd: str, prompt: str, session: str = "", images: list[str] = (), ask: bool = False,
          stream: bool = False, model: str = "", effort: str = "", speed: str = "",
          gamma: events.Gamma | None = None) -> AntigravityTurn:
    """Start ``agy acp`` for one turn of ``prompt`` on the folder ``cwd``
    (``session`` one to resume; ``ask``, it may ask to run commands;
    ``stream``, its text as it is written; ``model`` and ``effort``;
    ``gamma``, Gamma's tools). It has no choice of ``speed``."""
    return AntigravityTurn(list(argv), cwd=cwd, prompt=prompt, session=session, images=list(images), ask=ask,
                           stream=stream, model=model, effort=effort, gamma=gamma)
