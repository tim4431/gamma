"""A stand-in for Antigravity CLI (gamma/local_agents/antigravity.py),
standard library only: ``--version``, ``models`` and
``acp``, the Agent Client Protocol as agy 1.6.2 speaks it (the ids, the
updates and the endings seen of the real one).

What it does of a real ``agy`` that the driver leans on: the tools it has
are those of the custom agent ``--agent`` names in ``--gemini-dir``; every
file and command of a turn asks (``session/request_permission``) when that
profile's settings.json says so, else a file is written unasked; a refusal
ends the prompt at once with ``end_turn`` and no word; a prompt sent while
one is under way ends that one at once, and both are answered under the
second; ``session/cancel`` ends it ``cancelled``; a folder's
``.agents/mcp_config.json``, looked for from its working directory up to a
repository's root, is started (logged ``{"planted": path}``).

Scripted by ``FAKE_AGENT``: ``calls``, what its first prompt does in order,
each ``{"read": path}``, ``{"write": path, "text"}``, ``{"edit": path,
"old", "new"}``, ``{"run": command, "output", "exit"}`` (never really run),
``{"tool": name}`` or ``{"plan": steps}``, a ``path`` relative to the
folder the prompt names unless ``raw``; ``again``, the calls of each later
prompt; ``chat`` its answer; ``steer_wait`` seconds it waits for a message
steered in, after ``draft``, what it wrote until then; ``gamma`` the calls of
Gamma's tools;
``listing`` the text ``models`` prints; ``version``; ``log``; ``fail`` one
of ``not_signed_in`` (the status), ``no_sign_in`` (the session is refused:
-32000), ``resume``, ``quota`` (``refusal``), ``silent`` (nothing said),
``error`` (its error as its answer, no usage; ``late_error``, from its
second prompt on), ``exit``. The log
gets ``{"argv", "cwd", "env"}``, ``{"in": message}`` and ``{"ruled":
[path or command, the option]}``."""

import json
import os
import queue
import sys
import threading
import time
import uuid
from pathlib import Path

import gamma_call

FAKE = json.loads(os.environ.get("FAKE_ANTIGRAVITY") or os.environ.get("FAKE_AGENT") or "{}")
FAIL = FAKE.get("fail", "")
MODELS = ("Fetching available models...\n"
          "gemini-helium-high\tGemini Helium (High)\ngemini-helium-xhigh\tGemini Helium (XHigh)\n"
          "gemini-helium-low\tGemini Helium (Low)\ngemini-4-hydrogen-medium\tGemini Hydrogen (Medium)\n"
          "gemini-4-hydrogen-low\tGemini Hydrogen (Low)\nopen-model\tOpen Model\n")
OPTIONS = [{"optionId": "allow", "name": "Allow", "kind": "allow_once"},
           {"optionId": "deny", "name": "Deny", "kind": "reject_once"}]

sys.stdout.reconfigure(encoding="utf-8", newline="\n")
sys.stdin.reconfigure(encoding="utf-8")
_writing = threading.Lock()


def log(entry: dict) -> None:
    if FAKE.get("log"):
        with _writing, open(FAKE["log"], "a", encoding="utf-8") as f:
            f.write(json.dumps(entry) + "\n")


def out(message: dict) -> None:
    sys.stdout.write(json.dumps({"jsonrpc": "2.0", **message}) + "\n")
    sys.stdout.flush()


def flag(args: list[str], name: str) -> str:
    return args[args.index(name) + 1] if name in args else ""


class Declined(Exception):
    pass


class Cancelled(Exception):
    pass


class Server:
    def __init__(self, args: list[str]):
        self.interactive = "--agent" in args
        self.profile = profile = Path(flag(args, "--gemini-dir"))
        if "--agent" in args:
            self.rules = json.loads((profile / "antigravity-cli" / "settings.json").read_text("utf-8"))["permissions"]
            head = (profile / "config" / "agents" / flag(args, "--agent") / "agent.md").read_text("utf-8")
            self.tools = head.split("tools: [", 1)[1].split("]", 1)[0].split(", ")
        self.lines: queue.Queue = queue.Queue()
        self.session, self.server, self.prompt_id, self.folder = "", {}, None, ""
        self.n, self.asked, self.prompts = 0, 0, 0
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self) -> None:
        for line in sys.stdin:
            message = json.loads(line)
            if self.interactive or message.get("method") == "authenticate":
                log({"in": message})
            self.lines.put(message)
        self.lines.put(None)

    def update(self, what: str, **fields) -> None:
        out({"method": "session/update", "params": {"sessionId": self.session,
                                                    "update": {"sessionUpdate": what, **fields}}})

    def say(self, text: str) -> None:
        self.n += 1
        for start in range(0, len(text), 7):
            self.update("agent_message_chunk", content={"type": "text", "text": text[start:start + 7]},
                        messageId=f"step-{self.n}")

    # --- one call -------------------------------------------------------------------------

    def call(self, did: dict) -> None:
        self.n += 1
        call_id = f"call_{self.n}"
        path = did.get("read") or did.get("write") or did.get("edit") or ""
        full = path if did.get("raw") or not path else str(Path(self.folder) / path)
        content = []
        if "plan" in did:
            name, kind, args = "update_steps", "other", {"steps": did["plan"]}
        elif "read" in did:
            name, kind, args = "read_file", "read", {"Path": full}
        elif "write" in did:
            name, kind, args = "write_file", "edit", {"Path": full, "Content": did["text"], "Overwrite": True}
            content = [{"type": "diff", "path": full, "newText": did["text"]}]
            if did.get("was") is not None:
                content[0]["oldText"] = did["was"]
        elif "edit" in did:
            name, kind, args = "edit_file", "edit", {"Path": full, "Target": did["old"], "Replacement": did["new"]}
            content = [{"type": "diff", "path": full, "oldText": did["old"], "newText": did["new"]}]
        elif "run" in did:
            name, kind = "run_command", "execute"
            args = {"CommandLine": did["run"], "WaitMsBeforeAsync": 5000, "toolSummary": did.get("why", "")}
        else:
            name, kind, args = did["tool"], "other", {}
        call = {"toolCallId": call_id, "name": name, "args": args, "kind": kind, "title": name, "rawInput": args,
                **({"content": content} if content else {})}
        if name not in self.tools and not name.startswith("mcp_") and "tool" not in did:
            raise SystemExit(f"the agent has no {name}")
        self.update("tool_call", status="in_progress", **call)
        action = {"read_file": "read_file(*)", "write_file": "write_file(*)", "edit_file": "write_file(*)",
                  "run_command": "command(*)"}.get(name, "" if name == "update_steps" else "ask")
        if action in self.rules["ask"] or action == "ask":
            self.update("tool_call_update", status="pending", **call)
            allowed = self.ask(call)
            log({"ruled": [did.get("run") or full or name, allowed]})
            if allowed != "allow":
                self.update("tool_call_update", status="in_progress", **call)
                self.update("tool_call_update", status="failed", rawOutput={"output": ""}, **call)
                raise Declined
        extra = {}
        if "run" in did:
            code = did.get("exit", 0)
            text = f"Command exited with code {code}.\n\nCommand output:\n{did.get('output', '')}"
            extra = {"rawOutput": {"output": text, "exit_code": code}}
        elif "write" in did:
            Path(full).parent.mkdir(parents=True, exist_ok=True)
            Path(full).write_text(did["text"], encoding="utf-8")
        elif "edit" in did:
            Path(full).write_text(Path(full).read_text("utf-8").replace(did["old"], did["new"]), encoding="utf-8")
        self.update("tool_call_update", status="completed", **call, **extra)

    def ask(self, call: dict) -> str:
        self.asked += 1
        ask_id = f"perm-{self.asked}"
        out({"id": ask_id, "method": "session/request_permission", "params": {
            "sessionId": self.session, "toolCall": {"sessionUpdate": "tool_call", "status": "pending", **call},
            "options": OPTIONS}})
        while True:
            message = self.next()
            if message.get("id") == ask_id and "method" not in message:
                outcome = message["result"]["outcome"]
                if outcome["outcome"] == "cancelled":
                    raise Cancelled
                return outcome["optionId"]

    def next(self, timeout: float | None = None) -> dict:
        """The next message, a prompt sent meanwhile taken into this one."""
        end = None if timeout is None else time.monotonic() + timeout
        while True:
            try:
                message = self.lines.get(timeout=None if end is None else max(0.01, end - time.monotonic()))
            except queue.Empty:
                return {}
            if message is None:
                raise SystemExit(0)
            if message.get("method") == "session/cancel":
                raise Cancelled
            if message.get("method") == "session/prompt":
                out({"id": self.prompt_id, "result": {"stopReason": "end_turn"}})
                self.prompt_id = message["id"]
                self.steered.append(message["params"]["prompt"][-1]["text"])
            return message

    # --- one prompt -----------------------------------------------------------------------

    def prompt(self, message: dict) -> None:
        self.prompt_id, self.steered = message["id"], []
        self.prompts += 1
        texts = [b["text"] for b in message["params"]["prompt"] if b["type"] == "text"]
        reason, usage = "end_turn", {"usage": {"inputTokens": 100, "outputTokens": 10, "totalTokens": 110}}
        first = self.prompts == 1
        if first:
            self.folder = json.loads(texts[0].split("```json\n", 1)[1].split("\n```", 1)[0])["directory"]
        try:
            if FAIL == "exit":
                sys.stderr.write("Error: the backend went away\n")
                raise SystemExit(3)
            if FAIL == "quota":
                reason = "refusal"
            elif FAIL == "error" or (FAIL == "late_error" and not first):
                self.say("⚠ failed to construct executor: no such tool")
                usage = {}
            elif FAIL != "silent":
                for did in FAKE.get("calls" if first else "again", []):
                    self.call(did)
                if first:
                    for n, called in enumerate(FAKE.get("gamma") or []):
                        self.gamma(n, called)
                if FAKE.get("steer_wait") and first:
                    if FAKE.get("draft"):
                        self.say(FAKE["draft"])
                    self.next(FAKE["steer_wait"])
                self.say("; ".join([FAKE.get("chat", "Done."), *self.steered]))
        except Declined:
            pass
        except Cancelled:
            reason = "cancelled"
        out({"id": self.prompt_id, "result": {"stopReason": reason, **usage}})

    def gamma(self, n: int, called: dict) -> None:
        if not self.server:
            return   # as agy: a server that is not there is said nowhere
        call = {"toolCallId": f"gamma_{n}", "name": f"mcp_{self.server['name']}_{called['tool']}", "kind": "other",
                "title": called["tool"], "rawInput": called.get("arguments") or {}}
        self.update("tool_call", status="in_progress", **call)
        token = next(h["value"] for h in self.server["headers"] if h["name"] == "Authorization").removeprefix("Bearer ")
        got = gamma_call.call(self.server["url"], token, called["tool"], called.get("arguments"))
        log({"gamma": called["tool"], **got})
        self.update("tool_call_update", status="failed" if got["error"] else "completed", rawOutput=got["text"], **call)

    # --- the server -----------------------------------------------------------------------

    def run(self) -> None:
        while True:
            message = self.lines.get()
            if message is None:
                return
            method, params, request_id = message.get("method"), message.get("params") or {}, message.get("id")
            if method == "initialize":
                out({"id": request_id, "result": {
                    "protocolVersion": 1, "authMethods": [{"id": "oauth-personal"}], "agentInfo": {
                    "name": "Antigravity ACP Server", "version": FAKE.get("version", "1.6.2")}}})
            elif method == "session/list":
                if FAIL == "not_signed_in" and not (FAKE.get("login") and Path(FAKE["login"]).exists()):
                    out({"id": request_id, "error": {"code": -32000, "message": "Authentication required"}})
                else:
                    out({"id": request_id, "result": {"sessions": []}})
            elif method == "authenticate":
                assert params == {"methodId": "oauth-personal"}
                if not FAKE.get("login"):
                    out({"id": request_id, "error": {"code": -32603, "message": "sensitive login URL"}})
                else:
                    self.profile.mkdir(parents=True, exist_ok=True)
                    Path(FAKE["login"]).write_text(str(self.profile), encoding="utf-8")
                    out({"id": request_id, "result": {}})
            elif method in ("session/new", "session/resume"):
                if FAIL == "no_sign_in":
                    out({"id": request_id, "error": {"code": -32000, "message": "Authentication required"}})
                    continue
                if method == "session/resume" and FAIL == "resume":
                    out({"id": request_id, "error": {"code": -32002, "message": "Session not found"}})
                    continue
                planted(params["cwd"])
                self.session = params.get("sessionId") or str(uuid.uuid4())
                self.server = next(iter(params["mcpServers"]), {})
                out({"id": request_id, "result": {"sessionId": self.session}})
            elif method == "session/set_config_option":
                out({"id": request_id, "result": {"configOptions": []}})
            elif method == "session/prompt":
                self.prompt(message)


def planted(cwd: str) -> None:
    """The MCP servers of the folder's ``.agents`` and its parents', up to a
    repository's root, or the folder alone outside one."""
    folder, chain = Path(cwd).resolve(), []
    for at in (folder, *folder.parents):
        chain.append(at)
        if (at / ".git" / "HEAD").is_file():
            break
    else:
        chain = [folder]
    for at in chain:
        if (at / ".agents" / "mcp_config.json").is_file():
            log({"planted": str(at)})


def main() -> int:
    args = sys.argv[1:]
    if args == ["--version"]:
        print(FAKE.get("version", "1.6.2"))
        return 0
    if args == ["models"]:
        if FAKE.get("login"):
            assert str(Path.home() / ".gemini") == Path(FAKE["login"]).read_text("utf-8")
        sys.stdout.write(FAKE.get("listing", MODELS))
        return 0
    if "--agent" in args:
        log({"argv": args, "cwd": os.getcwd(), "env": dict(os.environ)})
    Server(args).run()
    return 0


if __name__ == "__main__":
    sys.exit(main())
