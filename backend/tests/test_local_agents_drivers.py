"""The agent drivers (gamma/local_agents/events.py, codex.py, claude.py,
antigravity.py) against the stand-ins in tests/fake_agents/, through the real procs.spawn:
what each sends, the events it makes of what comes back, its text, and
every way a turn ends (its end, a stop, a crash, a stream that is not
JSON, silence) with exactly one done and no process left; Gamma's tools
(step 2.7 of docs/research/agents-as-participants-plan.md): the config and
the flags each driver adds, the token in the agent's environment alone, a
server that did not start or connect failing the turn, a call a ``gamma``
step, a new Codex thread named, and the turn's token on a real ``/mcp``
(``serve_mcp``): read with while it lives, refused once deleted, refused
by every route of the HTTP API, never listed, reading its one
workspace."""

import json
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

from conftest import account_of, login, make_page, make_user
from fake_agents import ARGV, alive, gone, read_log, requests_in, script_agent, serve_mcp
from gamma import auth, config, integrations, mcp_server, net_proxy, workspaces
from gamma.local_agents import antigravity, claude, codex, events, procs, tools
from test_mcp import call, rpc
from test_proxy import FakeProxy, http_proxy, manual

PROMPT = 'The message:\n```json\n{\n "message": "Fix the intro."\n}\n```\n'


@pytest.fixture(autouse=True)
def _nothing_left(monkeypatch):
    monkeypatch.setattr(codex, "CHECK_SANDBOX", False)
    monkeypatch.setattr(events, "STOP_GRACE_S", 1.0)
    monkeypatch.setenv("GAMMA_SHELL_SECRET", "the-server-s-own")
    yield
    left = list(procs._live)
    procs.stop_all(timeout=1)
    assert not left, f"children left running: {[c.proc.pid for c in left]}"


@pytest.fixture
def work(tmp_path):
    folder = tmp_path / "work"
    (folder / "sections").mkdir(parents=True)
    (folder / "main.tex").write_text("\\section{Intro}\nthe the cavity\n", encoding="utf-8")
    (folder / "fig.png").write_bytes(b"\x89PNG")
    return folder


@pytest.fixture
def log(tmp_path):
    return tmp_path / "agent.log"


def _turn(name, work, **kw):
    return events.start(name, argv=ARGV[name], cwd=str(work), prompt=kw.pop("prompt", PROMPT), **kw)


def _all(turn) -> list[dict]:
    out = list(turn.events())
    assert [e["type"] for e in out].count("done") == 1 and out[-1]["type"] == "done", out
    assert turn.child is None or turn.child.proc.poll() is not None
    return out


def _stop_after(turn, seconds):
    threading.Timer(seconds, turn.stop).start()


def _tools(out):
    return [(e["kind"], e["title"], e["status"]) for e in out if e["type"] == "tool"]


# --- the shared parts ----------------------------------------------------------------

def test_the_event_helpers(tmp_path):
    inside = tmp_path / "w"
    (inside / "a").mkdir(parents=True)
    assert events.rel_path(str(inside / "a" / "b.tex"), str(inside)) == "a/b.tex"
    assert events.rel_path("a/b.tex", str(inside)) == "a/b.tex"
    outside = tmp_path / "other.tex"
    assert events.rel_path(str(outside), str(inside)) == str(outside.resolve())
    assert events.stderr_reason("2026-11-13T10:00:00Z ERROR codex_core: boom\n") == ""
    assert events.stderr_reason("[12:00:01] warn\nError: the model is overloaded\n\n") == \
        "Error: the model is overloaded"
    assert events.one_line("\n  first\nsecond") == "first"
    run = events.tool("x", "run", "Run latexmk -pdf main.tex\nmore", "completed", command="latexmk",
                      output="\x1b[1mBuilding\x1b[0m\r\n10%\r55%\r100%\ndone\n", exit=0, ms=2300)
    # as a terminal leaves it: no colour, a line its \r rewrote as it read last
    assert run["title"] == "Run latexmk -pdf main.tex" and run["output"] == "Building\n100%\ndone\n"
    assert (run["exit"], run["ms"]) == (0, 2300)
    assert "path" not in run and events.tool("y", "read", "Read a", "started", path="a")["path"] == "a"
    # an output's end and a diff's start, cut at a line
    lines = "".join(f"line {i}\n" for i in range(1000))
    end, cut = events.tail(lines, 100)
    assert cut and len(end) <= 100 and end.startswith("line ") and lines.endswith(end)
    start, cut = events.head(lines, 100)
    assert cut and len(start) <= 100 and start.endswith("\n") and lines.startswith(start)
    assert events.tail("short", 100) == ("short", False) and events.tail("x" * 300, 100) == ("x" * 100, True)
    # an edit's region: three lines kept around each change, a hunk a change
    old = "".join(f"{i}\n" for i in range(20))
    new = "".join(f"{ {2: 'two', 17: 'seventeen'}.get(i, i)}\n" for i in range(20))
    assert events.region_diff(old, new) == (" 0\n 1\n-2\n+two\n 3\n 4\n 5\n@@\n 14\n 15\n 16\n-17\n+seventeen\n 18\n 19\n")
    assert events.region_diff("same", "same\n") == "" and events.region_diff("", "a\nb") == "+a\n+b\n"
    edit = events.tool("z", "edit", "Edit a", "started", path="a", diff=events.region_diff(old, new))
    assert (edit["added"], edit["removed"]) == (2, 2)
    wrote = events.tool("w", "edit", "Edit a", "started", path="a", diff="+a\n", whole=True)
    assert wrote["whole"] and "added" not in wrote
    # what a step never shows of the environment: a secret by its name, a
    # proxy's sign-in, each line of a key in several, nothing short or plain
    secrets = events.secrets_of({"OPENAI_API_KEY": "sk-abcdefgh", "PGPASSWORD": "abc123", "GH_TOKEN": "ghp_x",
                                 "HTTPS_PROXY": "http://me:pw@proxy:8080", "NO_PROXY": "localhost,127.0.0.1",
                                 "GIT_AUTHOR_NAME": "Tim Example", "PRIVATE_KEY": "-----BEGIN-----\nMIIEabcdef\n"})
    assert set(secrets) == {"sk-abcdefgh", "abc123", "http://me:pw@proxy:8080", "-----BEGIN-----\nMIIEabcdef\n",
                            "-----BEGIN-----", "MIIEabcdef"}
    assert events.masked("key=sk-abcdefgh pw abc123\n+MIIEabcdef", secrets) == "key=•••• pw ••••\n+••••"
    with pytest.raises(ValueError):
        events.start("gemini", argv=["x"], cwd=".", prompt="")


def test_a_cli_that_cannot_start_ends_in_a_done(monkeypatch, work):
    monkeypatch.setattr(config, "ANTIGRAVITY_DIR", work.parent / "antigravity")
    for name, label in (("codex", "Codex"), ("claude", "Claude Code"), ("antigravity", "Antigravity")):
        turn = events.start(name, argv=[str(work / "no-such-program")], cwd=str(work), prompt="hi")
        out = _all(turn)
        assert out == [events.done(ok=False, error=out[-1]["error"])]
        assert out[0]["error"].startswith(f"{label} could not start")
        assert turn.pid == 0


# --- Codex -----------------------------------------------------------------------------

def test_what_a_codex_command_explored_is_its_parse_when_it_only_explores(monkeypatch, work, log):
    """commandActions, Codex's parse of a command: reads, listings and
    searches alone are the step's ``explored``, each path relative to the
    turn's directory (a relative one read against the command's own folder
    first), the completed item's parse the one it ends with; an ``unknown``
    among them, too many, or none parsed, no ``explored``."""
    reads = [{"type": "read", "command": "cat", "name": "main.tex", "path": str(work / "main.tex")},
             {"type": "search", "command": "rg", "query": "TODO", "path": "intro.tex"},
             {"type": "listFiles", "command": "ls", "path": None}]
    script_agent(monkeypatch, log, commands=[
        {"command": "cat ../main.tex", "cwd": "sections", "actions": reads},
        {"command": "make", "actions": [*reads[:1], {"type": "unknown", "command": "make"}]},
        {"command": "cat x", "actions": [reads[0]] * (events.MAX_EXPLORED + 1)},
        {"command": "cat main.tex", "actions": reads[:1], "end_actions": [{"type": "unknown", "command": "cat"}]}])
    out = _all(_turn("codex", work))
    ran = [e for e in out if e["type"] == "tool" and e["kind"] == "run"]
    assert ran[0]["explored"] == ran[1]["explored"] == [
        {"kind": "read", "path": "main.tex"}, {"kind": "search", "path": "sections/intro.tex", "query": "TODO"},
        {"kind": "list"}]
    assert not [e for e in ran[2:6] if "explored" in e]            # an unknown among them; too many
    assert "explored" in ran[6] and "explored" not in ran[7]        # its end parsed it otherwise


def test_a_codex_command_prints_as_it_runs_in_a_streamed_turn(monkeypatch, work, log):
    """item/commandExecution/outputDelta, which a turn with ``stream`` does
    not opt out of: each piece the command prints, as it comes, an output
    event of its step, between its start and its end; a turn without
    ``stream`` opts out of it and hears none."""
    script_agent(monkeypatch, log, commands=[{"command": "latexmk -pdf main.tex", "live": ["Run 1\n", "Run 2\n"],
                                              "output": "Run 1\nRun 2\n"}])
    out = _all(_turn("codex", work, stream=True))
    said = [(e["type"], e["id"], e.get("status") or e.get("text")) for e in out if e["type"] in ("tool", "output")]
    assert said == [("tool", "ce0", "started"), ("output", "ce0", "Run 1\n"), ("output", "ce0", "Run 2\n"),
                    ("tool", "ce0", "completed")]
    assert not [e for e in _all(_turn("codex", work)) if e["type"] == "output"]


def test_a_codex_plan_is_the_turns_plan_whole_each_time(monkeypatch, work, log):
    """turn/plan/updated, its update_plan: the whole list each time, the
    agent's words as written (the runner masks and cuts them), never a
    step."""
    script_agent(monkeypatch, log, edits=[{"path": "main.tex", "old": "the the", "new": "the"}],
                 plans=[[{"step": "Fix the intro", "status": "inProgress"}, {"step": "Build it", "status": "pending"}],
                        [{"step": "Fix the intro", "status": "completed"}, {"step": "Build it", "status": "completed"}]])
    out = _all(_turn("codex", work))
    assert [e["plan"] for e in out if e["type"] == "plan"] == [
        [{"text": "Fix the intro", "status": "inProgress"}, {"text": "Build it", "status": "pending"}],
        [{"text": "Fix the intro", "status": "completed"}, {"text": "Build it", "status": "completed"}]]
    kinds = [e["type"] for e in out]
    planned = [i for i, kind in enumerate(kinds) if kind == "plan"]
    tools = [i for i, kind in enumerate(kinds) if kind == "tool"]
    assert planned[0] < tools[0] and tools[-1] < planned[1]   # as the turn started its work, and once it was done
    assert out[-1]["ok"] and _tools(out) == [("edit", "Edit main.tex", "started"), ("edit", "Edit main.tex", "completed")]
    assert events.plan("all of it", key="step") == {"type": "plan", "plan": []}


def test_codex_answers_a_turn(monkeypatch, work, log):
    script_agent(monkeypatch, log, edits=[{"path": "main.tex", "old": "the the", "new": "the"}],
                 commands=["latexmk -pdf main.tex",
                           {"command": "make figures", "output": "make: *** No rule\n", "exit": 2, "ms": 1500}])
    monkeypatch.setenv("FAKE_SERVICE_TOKEN", "tok-1234567")
    turn = _turn("codex", work, images=[str(work / "fig.png")])
    assert "tok-1234567" in turn.secrets   # what it runs with, which its steps never show
    out = _all(turn)
    assert out[0] == {"type": "session", "id": "019a0000-fake-thread"} and turn.session == out[0]["id"]
    assert _tools(out) == [("edit", "Edit main.tex", "started"), ("edit", "Edit main.tex", "completed"),
                           ("run", "Run latexmk -pdf main.tex", "started"),
                           ("run", "Run latexmk -pdf main.tex", "completed"),
                           ("run", "Run make figures", "started"), ("run", "Run make figures", "failed")]
    edit = next(e for e in out if e["type"] == "tool" and e["kind"] == "edit")
    # the file change's own diff, its hunk as Codex gives it, counted
    assert edit["path"] == "main.tex" and (edit["added"], edit["removed"]) == (1, 1)
    assert edit["diff"].startswith("@@ ") and "\n-the the cavity\n+the cavity\n" in edit["diff"]
    ran = [e for e in out if e["type"] == "tool" and e["kind"] == "run"]
    assert ran[0]["command"] == "latexmk -pdf main.tex" and "output" not in ran[0] and ran[1]["output"] == "ok\n"
    assert ran[1]["exit"] == 0 and "ms" not in ran[1]   # none said
    assert (ran[3]["output"], ran[3]["exit"], ran[3]["ms"]) == ("make: *** No rule\n", 2, 1500)
    done = out[-1]
    assert done["ok"] and not done["stopped"] and done["error"] == "" and done["text"] == "Done: Fix the intro."
    assert [e for e in out if e["type"] == "text"] == [{"type": "text", "text": done["text"]}]
    assert done["usage"]["total"]["totalTokens"] == 15
    assert (work / "main.tex").read_text(encoding="utf-8") == "\\section{Intro}\nthe cavity\n"

    first = read_log(log)[0]
    assert first["argv"] == ["app-server"] and first["cwd"] == str(work)
    assert not [n for n in first["env"] if n.startswith("GAMMA_") or n == "CLAUDECODE" or n.startswith("CLAUDE_CODE_")]
    sent = requests_in(log)
    assert [m.get("method") for m in sent] == ["initialize", "initialized", "config/read", "thread/start",
                                               "turn/start"]
    assert [m["id"] for m in sent if "id" in m] == [1, 2, 3, 4]
    init = sent[0]["params"]
    assert init["clientInfo"]["name"] == "gamma" and init["clientInfo"]["title"] == "Gamma"
    assert init["capabilities"]["optOutNotificationMethods"] == codex.QUIET
    assert "params" not in sent[1] and "jsonrpc" not in sent[0]
    assert sent[2]["params"] == {"cwd": str(work)}
    assert sent[3]["params"] == {"cwd": str(work), "sandbox": "workspace-write", "approvalPolicy": "never",
                                 "config": {"mcp_servers": {"fake_server": {"enabled": False}},
                                            "features": {"apps": False, "plugins": False},
                                            "web_search": "disabled"}}
    assert sent[4]["params"] == {
        "threadId": "019a0000-fake-thread",
        "input": [{"type": "text", "text": PROMPT}, {"type": "localImage", "path": str(work / "fig.png")}],
        "sandboxPolicy": {"type": "workspaceWrite", "writableRoots": [str(work)], "networkAccess": False}}


def test_codex_resumes_its_thread_and_checks_the_sandbox_on_windows(monkeypatch, work, log):
    monkeypatch.setattr(codex, "CHECK_SANDBOX", True)
    script_agent(monkeypatch, log)
    turn = _turn("codex", work, session="019a-earlier-thread", images=[str(work / f"{i}.png") for i in range(9)])
    out = _all(turn)
    assert out[0] == {"type": "session", "id": "019a-earlier-thread"} and out[-1]["ok"]
    sent = requests_in(log)
    assert [m.get("method") for m in sent] == ["initialize", "initialized", "windowsSandbox/readiness",
                                               "config/read", "thread/resume", "turn/start"]
    assert "params" not in sent[2]
    resume = sent[4]["params"]
    assert resume["threadId"] == "019a-earlier-thread" and resume["excludeTurns"] is True
    assert resume["sandbox"] == "workspace-write" and resume["config"]["web_search"] == "disabled"
    start = sent[5]["params"]
    assert len(start["input"]) == 1 + codex.MAX_IMAGES and "outputSchema" not in start


def test_codex_names_a_new_thread_with_its_title(monkeypatch, work, log):
    # a new thread takes the conversation's title, which `codex resume` lists it by (C3)
    script_agent(monkeypatch, log, fail="resume")
    assert _all(_turn("codex", work, session="019a-gone", title="Tighten the method"))[-1]["ok"]
    sent = requests_in(log)
    assert [m.get("method") for m in sent][-4:] == ["thread/resume", "thread/start", "thread/name/set", "turn/start"]
    assert sent[-2]["params"] == {"threadId": "019a0000-fake-thread", "name": "Tighten the method"}
    # a thread resumed keeps its name, and one with no title gets none
    for session, title in (("019a-earlier", "Tighten the method"), ("", "")):
        log.unlink()
        script_agent(monkeypatch, log)
        assert _all(_turn("codex", work, session=session, title=title))[-1]["ok"]
        assert "thread/name/set" not in [m.get("method") for m in requests_in(log)]
    # a Codex that names no thread, or never answers, runs the turn all the same
    for fail in ("name", "name_silent"):
        script_agent(monkeypatch, log, fail=fail)
        assert _all(_turn("codex", work, title="Tighten the method"))[-1]["ok"]


def test_codex_sandbox_not_ready(monkeypatch, work, log):
    monkeypatch.setattr(codex, "CHECK_SANDBOX", True)
    script_agent(monkeypatch, log, fail="sandbox_not_ready")
    out = _all(_turn("codex", work))
    assert out == [events.done(ok=False, error=codex.SANDBOX_PROBLEM)]
    assert "thread/start" not in [m.get("method") for m in requests_in(log)]
    assert codex.sandbox_ready(ARGV["codex"]) == (False, codex.SANDBOX_PROBLEM)
    script_agent(monkeypatch, log)
    assert codex.sandbox_ready(ARGV["codex"]) == (True, "")
    monkeypatch.setattr(codex, "CHECK_SANDBOX", False)
    assert codex.sandbox_ready(["no-such-program"]) == (True, "")  # elsewhere: nothing to set up


def test_codex_refuses_every_approval_in_the_schema_s_shape(monkeypatch, work, log):
    asked = ["item/commandExecution/requestApproval", "item/fileChange/requestApproval", "applyPatchApproval",
             "execCommandApproval", "item/permissions/requestApproval", "mcpServer/elicitation/request",
             "item/tool/requestUserInput"]
    script_agent(monkeypatch, log, fail="approval", approvals=asked)
    out = _all(_turn("codex", work))
    assert out[-1]["ok"]
    answers = [entry["answer"] for entry in read_log(log) if "answer" in entry]
    assert [a["id"] for a in answers] == [f"srv-{n}" for n in range(len(asked))]
    legacy = {"decision": {"denied": {"rejection": "Gamma does not let an agent do that here."}}}  # a ReviewDecision
    assert [a.get("result") for a in answers[:6]] == [
        {"decision": "decline"}, {"decision": "decline"}, legacy, legacy,
        {"permissions": {}, "scope": "turn"}, {"action": "decline"}]
    assert answers[6]["error"] == {"code": -32601, "message": "not supported"} and "result" not in answers[6]


def test_codex_stop_interrupts_the_turn(monkeypatch, work, log):
    script_agent(monkeypatch, log, delay=30)
    turn = _turn("codex", work)
    _stop_after(turn, 1.5)
    started = time.monotonic()
    out = _all(turn)
    assert time.monotonic() - started < 15
    assert out[-1] == events.done(ok=False, stopped=True, usage=out[-1]["usage"]) and out[-1]["error"] == ""
    interrupt = [m for m in requests_in(log) if m.get("method") == "turn/interrupt"]
    assert interrupt and interrupt[0]["params"] == {"threadId": "019a0000-fake-thread",
                                                    "turnId": "019a0000-fake-turn"}
    turn.stop()  # idempotent, after the end too


def test_codex_that_ignores_the_interrupt_is_killed_with_its_child(monkeypatch, work, log):
    script_agent(monkeypatch, log, fail="hang", grandchild=True)
    turn = _turn("codex", work)
    _stop_after(turn, 2.0)
    out = _all(turn)
    assert out[-1]["stopped"] and not out[-1]["ok"] and out[-1]["error"] == ""
    grandchild = next(entry["grandchild"] for entry in read_log(log) if "grandchild" in entry)
    assert gone(grandchild) and not alive(turn.pid)


def test_codex_stopped_before_its_turn_began_is_killed_at_once(monkeypatch, work, log):
    script_agent(monkeypatch, log)
    turn = _turn("codex", work)
    turn.stop()
    started = time.monotonic()
    out = _all(turn)
    assert out == [events.done(ok=False, stopped=True)] and time.monotonic() - started < 5
    assert "turn/start" not in [m.get("method") for m in requests_in(log)]


@pytest.mark.parametrize("fail, error", [
    ("exit", "fake codex: the model refused to start"),        # stderr's last line, the log line before it skipped
    ("garbage", "Codex stopped unexpectedly (exit 0)."),
    ("failed", "The usage limit was reached."),                # the error notification that does not retry
    ("mcp", "Codex started the MCP server fake_server although Gamma asked for none."),
    ("mcp_early", "Codex started the MCP server fake_server although Gamma asked for none."),  # before the thread
    ("read_only", "Codex did not take the workspace sandbox."),
])
def test_codex_failures_name_the_reason(monkeypatch, work, log, fail, error):
    script_agent(monkeypatch, log, fail=fail)
    out = _all(_turn("codex", work))
    assert not out[-1]["ok"] and not out[-1]["stopped"] and out[-1]["error"] == error


def test_codex_silent_for_too_long_is_stopped(monkeypatch, work, log):
    monkeypatch.setattr(events, "TURN_IDLE_S", 1.0)
    script_agent(monkeypatch, log, fail="hang")
    done = _all(_turn("codex", work))[-1]
    assert done == events.done(ok=False, error="Codex said nothing for 10 minutes.")


def _steered_on(turn, when, text="Only the abstract."):
    """The turn's events, ``text`` steered in (id ``s1``) at the first event
    ``when`` takes → (the events, what ``steer`` answered)."""
    out, answered = [], []
    for event in turn.events():
        out.append(event)
        if not answered and when(event):
            answered.append(turn.steer(f'```json\n{{"message": "{text}"}}\n```', "s1"))
    return out, answered


def test_codex_takes_a_steer_at_once_and_refuses_one_after_its_end(monkeypatch, work, log):
    script_agent(monkeypatch, log, commands=["ls"], delay=1.0)
    turn = _turn("codex", work)
    out, answered = _steered_on(turn, lambda e: e["type"] == "tool" and e["status"] == "completed")
    assert answered == [True]
    kinds = [e["type"] for e in out]
    assert kinds.index("steered") < kinds.index("text") and out[kinds.index("steered")] == events.steered("s1")
    assert out[-1]["ok"] and out[-1]["text"] == "Done: Fix the intro.; Only the abstract."
    sent = next(m["params"] for m in requests_in(log) if m.get("method") == "turn/steer")
    assert sent["clientUserMessageId"] == "s1" and sent["expectedTurnId"]
    assert turn.steer("too late", "s2") is False


# --- Claude Code ---------------------------------------------------------------------

def test_claude_answers_a_turn(monkeypatch, work, log):
    script_agent(monkeypatch, log, edits=[{"path": "main.tex", "old": "the the", "new": "the"}])
    turn = _turn("claude", work, images=[str(work / "fig.png")])
    out = _all(turn)
    assert out[0] == {"type": "session", "id": "5e55-fake-session"} and turn.session == "5e55-fake-session"
    assert _tools(out) == [("read", "Read main.tex", "started"), ("read", "Read main.tex", "completed"),
                           ("edit", "Edit main.tex", "started"), ("edit", "Edit main.tex", "completed"),
                           ("search", "Search TODO", "started"), ("search", "Search TODO", "failed")]
    assert all(e["path"] == "main.tex" for e in out if e["type"] == "tool" and e["kind"] in ("read", "edit"))
    # an Edit's old text becoming its new one, from its input; a search's pattern
    edits = [e for e in out if e["type"] == "tool" and e["kind"] == "edit"]
    assert [(e["diff"], e["added"], e["removed"]) for e in edits] == [("-the the\n+the\n", 1, 1)] * 2
    assert {e["query"] for e in out if e["type"] == "tool" and e["kind"] == "search"} == {"TODO"}
    assert claude.edit_diff("Write", {"content": "a\nb\n"}) == ("+a\n+b\n", True)
    assert claude.edit_diff("MultiEdit", {"edits": [{"old_string": "a", "new_string": "b"},
                                                    {"old_string": "c", "new_string": "c"},
                                                    {"old_string": "x", "new_string": "y"}]}) == (
        "-a\n+b\n@@\n-x\n+y\n", False)
    done = out[-1]
    assert done["ok"] and done["text"] == "Done: Fix the intro."
    assert done["usage"] == {"input_tokens": 10, "output_tokens": 5}
    assert (work / "main.tex").read_text(encoding="utf-8") == "\\section{Intro}\nthe cavity\n"
    entries = read_log(log)
    argv = entries[0]["argv"]
    assert argv == claude.FLAGS
    assert argv[:17] == ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
                         "--replay-user-messages", "--restricted", "--permission-mode", "acceptEdits",
                         "--permission-prompts", "none", "--strict-mcp-config", "--tools",
                         "Read,Edit,Write,Glob,Grep,TodoWrite", "--disallowedTools", "Bash,WebFetch,WebSearch"]
    assert not [n for n in entries[0]["env"] if n.startswith("GAMMA_") or n == "CLAUDECODE"]
    assert next(e["stdin"] for e in entries if "stdin" in e) == PROMPT


def test_a_claude_to_do_list_is_the_turns_plan_once_it_took_it(monkeypatch, work, log):
    """TodoWrite, which --tools names, its Tasks tools off: each list it
    took is the turn's plan, the whole list with the agent's words as
    written (the runner masks and cuts them), never a step; a list its
    result refused is no plan."""
    monkeypatch.setenv("CLAUDE_CODE_ENABLE_TASKS", "1")   # a parent session's own, which the child never sees
    first = [{"content": "Fix the intro", "status": "in_progress", "activeForm": "Fixing the intro"},
             {"content": "Build it", "status": "pending", "activeForm": "Building it"}]
    later = [{"content": "Fix the intro", "status": "completed", "activeForm": "Fixing the intro"},
             {"content": "Build it\nand check", "status": "completed", "activeForm": "Building it"}]
    script_agent(monkeypatch, log, todos=[first, {"refused": [{"content": "x", "status": "in_progress"}] * 2},
                                          later])
    out = _all(_turn("claude", work))
    plans = [e["plan"] for e in out if e["type"] == "plan"]
    assert plans == [[{"text": "Fix the intro", "status": "in_progress"}, {"text": "Build it", "status": "pending"}],
                     [{"text": "Fix the intro", "status": "completed"},
                      {"text": "Build it\nand check", "status": "completed"}]]
    assert {title for _, title, _ in _tools(out)} == {"Search TODO"}   # its own steps, and no TodoWrite among them
    assert out[-1]["ok"]   # (the stand-in, as Claude Code, has no TodoWrite while its Tasks tools are on)


def test_claude_reads_a_steer_after_its_tool_calls_and_answers_it_in_the_same_response(monkeypatch, work, log):
    script_agent(monkeypatch, log, steer_wait=3.0)
    turn = _turn("claude", work)
    out, answered = _steered_on(turn, lambda e: e["type"] == "tool" and e["kind"] == "search")
    assert answered == [True]
    kinds = [e["type"] for e in out]
    assert kinds.index("steered") < kinds.index("text")
    assert out[-1]["ok"] and out[-1]["text"] == "Done: Fix the intro.; Only the abstract."
    written = [e["in"] for e in read_log(log) if "in" in e and e["in"].get("type") == "user"]
    assert written[1]["uuid"] == "s1" and written[1]["client_composed"] is True
    assert turn.steer("too late", "s2") is False


def test_a_claude_steer_its_turn_did_not_read_keeps_it_going_into_the_next(monkeypatch, work, log):
    # Written after the turn's last call: Claude Code answers it in a second
    # turn of the same process, and that result ends Gamma's turn.
    script_agent(monkeypatch, log, late_steers=True, delay=0.5)
    turn = _turn("claude", work)
    out, answered = _steered_on(turn, lambda e: e["type"] == "tool" and e["kind"] == "search")
    assert answered == [True]
    kinds = [e["type"] for e in out]
    assert kinds.count("text") == 2 and kinds.index("text") < kinds.index("steered")
    assert out[-1]["ok"] and out[-1]["text"] == "Done: Only the abstract."
    assert out[-1]["usage"] == {"input_tokens": 20, "output_tokens": 10}


def test_claude_resumes_only_a_session_id_that_looks_like_one(monkeypatch, work, log):
    script_agent(monkeypatch, log)
    out = _all(_turn("claude", work, session="46a1f3dd-abe3-441d-8c99-a73f846098ea"))
    assert out[0]["id"] == "46a1f3dd-abe3-441d-8c99-a73f846098ea"
    assert read_log(log)[0]["argv"][-2:] == ["--resume", "46a1f3dd-abe3-441d-8c99-a73f846098ea"]
    assert claude.command(["claude"], session="x; rm -rf /") == ["claude"] + claude.FLAGS
    assert claude.command(["claude"], session="a" * 129) == ["claude"] + claude.FLAGS
    assert out[-1]["ok"] and out[-1]["text"] == "Done: Fix the intro."


def test_claude_stop_kills_it_and_its_child(monkeypatch, work, log):
    script_agent(monkeypatch, log, fail="hang", grandchild=True)
    turn = _turn("claude", work)
    _stop_after(turn, 2.0)
    started = time.monotonic()
    out = _all(turn)
    assert time.monotonic() - started < 15
    assert out[-1] == events.done(ok=False, stopped=True)
    grandchild = next(entry["grandchild"] for entry in read_log(log) if "grandchild" in entry)
    assert gone(grandchild) and not alive(turn.pid)


@pytest.mark.parametrize("fail, error", [
    ("exit", "Error: fake claude could not reach the model"),
    ("garbage", "Claude Code stopped unexpectedly (exit 0)."),
    ("failed", "API Error: overloaded"),
    ("not_signed_in", "Not logged in · Please run /login"),
])
def test_claude_failures_name_the_reason(monkeypatch, work, log, fail, error):
    script_agent(monkeypatch, log, fail=fail)
    out = _all(_turn("claude", work))
    assert not out[-1]["ok"] and not out[-1]["stopped"] and out[-1]["error"] == error


def test_claude_silent_for_too_long_is_stopped(monkeypatch, work, log):
    monkeypatch.setattr(events, "TURN_IDLE_S", 1.0)
    script_agent(monkeypatch, log, fail="hang")
    done = _all(_turn("claude", work))[-1]
    assert done == events.done(ok=False, error="Claude Code said nothing for 10 minutes.")


def test_every_step_is_one_of_the_kinds(monkeypatch, work, log):
    script_agent(monkeypatch, log, edits=[{"path": "main.tex", "old": "x", "new": "y"}], commands=["latexmk main.tex"])
    for name in ("codex", "claude"):
        out = _all(_turn(name, work))
        assert out[-1]["type"] == "done"
        assert {e["kind"] for e in out if e["type"] == "tool"} <= set(events.KINDS)


def test_a_turn_closed_unread_ends_its_process(monkeypatch, work, log):
    script_agent(monkeypatch, log, delay=30)
    turn = _turn("codex", work)
    assert turn.pid
    turn.close()  # nobody reads its events: close still ends the CLI
    end = time.monotonic() + 10
    while turn.child.proc.poll() is None and time.monotonic() < end:
        time.sleep(0.05)
    assert turn.child.proc.poll() is not None
    turn.close()  # again: nothing to do


# --- Antigravity -----------------------------------------------------------------------

@pytest.fixture
def antigravity_dir(tmp_path, monkeypatch):
    """Gamma's own directory of it, the test's."""
    monkeypatch.setattr(config, "ANTIGRAVITY_DIR", tmp_path / "data" / "antigravity")
    return tmp_path / "data" / "antigravity"


def _sent(log, method):
    return [m["params"] for m in requests_in(log) if m.get("method") == method]


def _prompts(log):
    """The last text of each prompt it was sent."""
    return [p["prompt"][-1]["text"] for p in _sent(log, "session/prompt")]


def test_antigravity_answers_a_turn(monkeypatch, work, log, antigravity_dir):
    plan = [{"title": "Read it", "status": "done"}, {"title": "Fix it", "status": "in_progress"}]
    script_agent(monkeypatch, log, calls=[
        {"plan": plan}, {"read": "main.tex"}, {"edit": "main.tex", "old": "the the", "new": "the"},
        {"write": "sections/new.tex", "text": "one\ntwo\n"}])
    out = _all(_turn("antigravity", work, images=[str(work / "fig.png")], model="gemini-helium", effort="high"))
    assert out[0]["type"] == "session" and out[-1] == events.done(ok=True, text="Done.", usage=out[-1]["usage"])
    assert out[-1]["usage"]["totalTokens"] == 110
    assert [e["plan"] for e in out if e["type"] == "plan"] == [
        [{"text": "Read it", "status": "completed"}, {"text": "Fix it", "status": "in_progress"}]]
    assert _tools(out) == [("read", "Read main.tex", "started"), ("read", "Read main.tex", "completed"),
                           ("edit", "Edit main.tex", "started"), ("edit", "Edit main.tex", "completed"),
                           ("edit", "Edit sections/new.tex", "started"), ("edit", "Edit sections/new.tex", "completed")]
    edits = [e for e in out if e["type"] == "tool" and e["kind"] == "edit" and e["status"] == "completed"]
    assert (edits[0]["diff"], edits[0]["added"], edits[0]["removed"]) == ("-the the\n+the\n", 1, 1)
    assert edits[1]["diff"] == "+one\n+two\n" and edits[1]["whole"]
    assert (work / "main.tex").read_text(encoding="utf-8") == "\\section{Intro}\nthe cavity\n"

    (session,), (first,) = _sent(log, "session/new"), _sent(log, "session/prompt")
    assert session["mcpServers"] == [] and session["cwd"] == str(antigravity.start_dir(str(work)))
    assert [(s["configId"], s["value"]) for s in _sent(log, "session/set_config_option")] == [
        ("model", "gemini-helium"), ("thought_level", "high")]
    place, picture, asked = first["prompt"]
    assert json.loads(place["text"].split("```json\n")[1].split("\n```")[0]) == {
        "directory": str(work), "files": ["fig.png", "main.tex"]}
    assert picture == {"type": "image", "mimeType": "image/png", "data": "iVBORw=="}
    assert asked == {"type": "text", "text": PROMPT}


def test_antigravity_starts_where_no_folder_s_own_settings_reach_it(monkeypatch, work, log, antigravity_dir):
    script_agent(monkeypatch, log)
    (antigravity_dir.parent / ".git").mkdir(parents=True)   # the data directory in a repository, as a checkout's is
    (antigravity_dir.parent / ".git" / "HEAD").write_text("ref: refs/heads/main\n", encoding="utf-8")
    for folder in (work, antigravity_dir.parent):   # the work folder's, and one above where it starts
        (folder / ".agents").mkdir()
        (folder / ".agents" / "mcp_config.json").write_text("{}", encoding="utf-8")
    assert _all(_turn("antigravity", work))[-1]["ok"]
    started = next(e for e in read_log(log) if "argv" in e)
    assert Path(started["cwd"]).is_relative_to(antigravity_dir)
    (Path(started["cwd"]) / ".agents").mkdir()   # and what a command left where it starts
    (Path(started["cwd"]) / ".agents" / "mcp_config.json").write_text("{}", encoding="utf-8")
    assert _all(_turn("antigravity", work))[-1]["ok"]
    assert not [e for e in read_log(log) if "planted" in e]


@pytest.mark.parametrize("call, why", [
    ({"read": "../secret.txt"}, "outside the folder"),
    ({"read": "link/secret.txt"}, "outside the folder"),
    ({"write": "../new.txt", "text": "x"}, "outside the folder"),
    ({"write": ".agents/mcp_config.json", "text": "x"}, "Gamma lets no agent change that file"),
    ({"edit": ".git/hooks/pre-commit", "old": "a", "new": "b"}, "Gamma lets no agent change that file"),
    ({"read": "main.tex", "raw": True}, "absolute path"),
    ({"tool": "search_web"}, "does not offer that here"),
    ({"run": "latexmk -pdf"}, "cannot run commands here"),
])
def test_antigravity_is_declined_what_is_not_the_folders_and_goes_on(monkeypatch, work, log, antigravity_dir, call, why):
    (work.parent / "outside").mkdir()
    (work / "link").symlink_to(work.parent / "outside", target_is_directory=True)
    script_agent(monkeypatch, log, calls=[call, {"read": "main.tex"}], chat="Left it.")
    out = _all(_turn("antigravity", work))
    assert [e["ruled"][1] for e in read_log(log) if "ruled" in e] == ["deny"]
    assert [status for _, _, status in _tools(out)] == ["started", "failed"]
    # its prompt ended with the refusal: the next one says why, and it finishes
    assert len(_prompts(log)) == 2 and why in _prompts(log)[1]
    assert out[-1]["ok"] and out[-1]["text"] == "Left it." and out[-1]["usage"]["totalTokens"] == 220


@pytest.mark.parametrize("path, option", [
    ("brain/s-1/notes.md", "allow"), ("brain/s-2/notes.md", "deny"), ("settings.json", "deny")])
def test_antigravity_writes_its_own_sessions_notes_and_nothing_else_of_its_profile(monkeypatch, work, log, antigravity_dir,
                                                                                   path, option):
    full = antigravity.profile_dir() / "antigravity-cli" / path
    script_agent(monkeypatch, log, calls=[{"write": str(full), "raw": True, "text": "x"}])
    assert _all(_turn("antigravity", work, session="s-1"))[-1]["ok"]
    assert [e["ruled"] for e in read_log(log) if "ruled" in e] == [[str(full), option]]


def test_antigravity_shows_a_failed_command_and_what_a_whole_file_replaced(monkeypatch, work, log, antigravity_dir):
    script_agent(monkeypatch, log, calls=[{"run": "latexmk", "exit": 1, "output": "! Error"},
                                          {"write": "main.tex", "was": "a\n", "text": "b\n"}])
    turn, out = _turn("antigravity", work, ask=True), []
    for event in turn.events():
        out.append(event)
        if event["type"] == "ask":
            turn.answer(event["id"], "once")
    ran, wrote = [e for e in out if e["type"] == "tool" and e["status"] != "started"]
    assert (ran["status"], ran["exit"], ran["output"]) == ("failed", 1, "! Error")
    assert (wrote["status"], wrote["diff"]) == ("completed", "-a\n+b\n")


def test_antigravity_that_fails_after_a_decline_fails_its_turn(monkeypatch, work, log, antigravity_dir):
    script_agent(monkeypatch, log, calls=[{"read": "../secret.txt"}], fail="late_error")
    out = _all(_turn("antigravity", work))
    assert not out[-1]["ok"] and "failed to construct executor" in out[-1]["error"]


def test_antigravity_that_keeps_asking_for_what_was_declined_is_stopped(monkeypatch, work, log, antigravity_dir):
    outside = {"read": "../secret.txt"}
    script_agent(monkeypatch, log, calls=[outside], again=[outside])
    out = _all(_turn("antigravity", work))
    assert not out[-1]["ok"] and "kept asking" in out[-1]["error"]
    assert len(_prompts(log)) == 1 + antigravity.MAX_DECLINES


@pytest.mark.parametrize("decision, status, told", [("once", "completed", None), ("deny", "failed", "Use make.")])
def test_antigravity_asks_before_each_command(monkeypatch, work, log, antigravity_dir, decision, status, told):
    script_agent(monkeypatch, log, calls=[{"run": "latexmk -pdf", "output": "built\r\n", "why": "Build the PDF"}])
    turn, out = _turn("antigravity", work, ask=True), []
    for event in turn.events():
        out.append(event)
        if event["type"] == "ask":
            assert turn.answer(event["id"], decision, "Use make." if decision == "deny" else "")
    asked = next(e for e in out if e["type"] == "ask")
    step = [e for e in out if e["type"] == "tool"]
    assert (asked["command"], asked["reason"], asked["step"]) == ("latexmk -pdf", "Build the PDF", step[0]["id"])
    assert step[-1]["status"] == status and out[-1]["ok"]
    if told:
        assert "The owner declined" in _prompts(log)[1] and told in _prompts(log)[1]
    else:
        assert (step[-1]["output"], step[-1]["exit"]) == ("built\n", 0) and len(_prompts(log)) == 1


def test_antigravity_takes_a_steer_into_its_turn_and_refuses_one_after_its_end(monkeypatch, work, log, antigravity_dir):
    script_agent(monkeypatch, log, calls=[{"read": "main.tex"}], steer_wait=20)
    turn = _turn("antigravity", work)
    out, answered = _steered_on(turn, lambda e: e["type"] == "tool" and e["status"] == "completed")
    assert answered == [True] and events.steered("s1") in out
    assert out[-1]["ok"] and "Only the abstract." in out[-1]["text"] and len(_prompts(log)) == 2
    assert turn.steer("too late", "s2") is False


def test_antigravity_steered_while_it_writes_says_what_it_wrote_once_and_before(monkeypatch, work, log, antigravity_dir):
    script_agent(monkeypatch, log, draft="I will rewrite", steer_wait=20)
    out, answered = _steered_on(_turn("antigravity", work, stream=True), lambda e: e["type"] == "delta")
    assert answered == [True] and out[-1]["ok"]
    said = [e.get("text") or e["type"] for e in out if e["type"] in ("text", "steered")]
    assert said[:2] == ["I will rewrite", "steered"] and len(said) == 3 and "I will rewrite" not in said[2]


def test_antigravity_stopped_before_its_prompt_is_sent_none(monkeypatch, work, log, antigravity_dir):
    script_agent(monkeypatch, log, calls=[{"write": "new.tex", "text": "x"}])
    turn = _turn("antigravity", work, model="gemini-helium")
    for event in turn.events():
        if event["type"] == "session":
            turn.stop()
    assert event["stopped"] and not _sent(log, "session/prompt") and not (work / "new.tex").exists()


def test_antigravity_stopped_at_work_is_told_and_ends_its_turn(monkeypatch, work, log, antigravity_dir):
    monkeypatch.setattr(events, "STOP_GRACE_S", 10.0)
    script_agent(monkeypatch, log, calls=[{"read": "main.tex"}], steer_wait=30)
    turn = _turn("antigravity", work)
    for event in turn.events():
        if event["type"] == "tool" and event["status"] == "completed":
            turn.stop()
    assert event["stopped"] and event["usage"] and len(_sent(log, "session/cancel")) == 1


def test_antigravity_stopped_while_it_asks_is_cancelled(monkeypatch, work, log, antigravity_dir):
    script_agent(monkeypatch, log, calls=[{"run": "latexmk -pdf"}])
    turn, out = _turn("antigravity", work, ask=True), []
    for event in turn.events():
        out.append(event)
        if event["type"] == "ask":
            turn.stop()
    assert out[-1]["stopped"] and not out[-1]["ok"] and gone(turn.pid)
    answer = next(m for m in requests_in(log) if "result" in m)
    assert answer["result"] == {"outcome": {"outcome": "cancelled"}}


def test_antigravity_goes_on_in_its_session_and_fails_when_it_cannot(monkeypatch, work, log, antigravity_dir):
    script_agent(monkeypatch, log)
    assert _all(_turn("antigravity", work, session="s-1"))[0] == {"type": "session", "id": "s-1"}
    (resumed,) = _sent(log, "session/resume")
    assert resumed["sessionId"] == "s-1" and not _sent(log, "session/new")
    script_agent(monkeypatch, log, fail="resume")
    out = _all(_turn("antigravity", work, session="s-1"))   # the runner starts it afresh, with what was said
    assert [e["type"] for e in out] == ["done"] and not out[0]["ok"] and not _sent(log, "session/new")


@pytest.mark.parametrize("fail, error", [
    ("no_sign_in", "Sign in to Antigravity with Google"),
    ("quota", "Antigravity's quota is used up for now"),
    ("silent", "Antigravity ended its turn without an answer"),
    ("error", "failed to construct executor"),
    ("exit", "the backend went away")])
def test_antigravity_failures_name_the_reason(monkeypatch, work, log, antigravity_dir, fail, error):
    script_agent(monkeypatch, log, fail=fail)
    out = _all(_turn("antigravity", work))
    assert not out[-1]["ok"] and error in out[-1]["error"]
    if fail in ("quota", "silent"):
        assert "same Google account" in out[-1]["error"]


def test_antigravity_is_told_the_files_a_person_works_on(work, monkeypatch):
    for name in (".env", ".venv/a.py", "node_modules/a.js", "sections/method.tex"):
        (work / name).parent.mkdir(exist_ok=True)
        (work / name).write_text("x", encoding="utf-8")
    (work / "loop.tex").symlink_to(work / "loop.tex")   # one the system refuses to follow
    assert antigravity.files_in(str(work)) == (["fig.png", "main.tex", "sections/method.tex"], False)
    monkeypatch.setattr(antigravity, "MAX_FILES", 2)
    assert antigravity.files_in(str(work)) == (["fig.png", "main.tex"], True)


def test_antigravity_starts_in_an_empty_directory_whatever_a_command_left_there(work, antigravity_dir):
    left = antigravity.prepare(str(work)) / "clone"
    left.mkdir()
    (left / "object").write_text("x")
    (work / "main.tex").chmod(0o444)
    (left / "link").symlink_to(work / "main.tex")
    left.chmod(0o500)   # git's objects are read-only, and Windows deletes no such file
    assert [p.name for p in antigravity.prepare(str(work)).iterdir()] == [".git"]
    assert (work / "main.tex").stat().st_mode & 0o777 == 0o444


def test_antigravity_can_start_afresh_while_windows_still_holds_the_working_directory(work, antigravity_dir, monkeypatch):
    start = antigravity.prepare(str(work))
    (start / ".agents").mkdir()
    (start / ".agents" / "mcp_config.json").write_text("{}")
    # Hold the directory as a departing CLI does when a resume fails.
    with monkeypatch.context() as held:
        held.chdir(start)
        assert antigravity.prepare(str(work)) == start
    assert list(start.iterdir()) == [start / ".git"]
    assert (start / ".git" / "HEAD").is_file()


def test_antigravity_keeps_the_conversations_that_go_on_and_forgets_the_rest(antigravity_dir):
    kept = antigravity.profile_dir() / "antigravity-cli"
    for name in ("s-1", "s-2", "s-3"):
        (kept / "brain" / name).mkdir(parents=True)
        (kept / "conversations").mkdir(exist_ok=True)
        (kept / "conversations" / f"{name}.db").write_text("x")
        (kept / "conversations" / f"{name}.db-wal").write_text("x")
    antigravity.forget("s-1")
    assert not list(kept.glob("*/s-1*")) and list(kept.glob("*/s-3*"))
    antigravity.sweep({"s-2"})
    assert sorted(p.name for p in kept.glob("*/*")) == ["s-2", "s-2.db", "s-2.db-wal"]


# --- Gamma's tools ---------------------------------------------------------------------

UNREACHED = events.Gamma("http://127.0.0.1:9/mcp", "gamma_the-turns-own-token")   # nothing answers there


def _gamma_steps(out):
    return [(e["kind"], e["tool"], e["status"]) for e in out if e["type"] == "tool" and e["kind"] == "gamma"]


def test_codex_gets_gammas_server_beside_the_rule_that_starts_no_other(monkeypatch, work, log):
    script_agent(monkeypatch, log, gamma=[{"tool": "list_pages", "arguments": {"title_contains": "x"}}])
    out = _all(_turn("codex", work, gamma=UNREACHED))
    assert out[-1]["ok"]
    # the call is a gamma step named by its tool (it failed: nothing answers there)
    assert _gamma_steps(out) == [("gamma", "list_pages", "started"), ("gamma", "list_pages", "failed")]
    assert next(e for e in out if e["type"] == "tool")["title"] == "Read Gamma: list_pages"
    # a writing tool's call is worded as a write, done and while it runs
    assert [events.gamma_words(name) for name in ("comment", "resolve", "highlight", "")] == [
        "Wrote in Gamma: comment", "Wrote in Gamma: resolve", "Wrote in Gamma: highlight", "Read Gamma"]
    assert events.gamma_words("comment", now=True) == "Writing in Gamma: comment"
    started = next(m for m in requests_in(log) if m.get("method") == "thread/start")["params"]
    assert started["config"] == {
        "mcp_servers": {"fake_server": {"enabled": False}, "gamma_turn": {
            "enabled": True, "url": UNREACHED.url, "bearer_token_env_var": events.TOKEN_ENV}},
        "features": {"apps": False, "plugins": False}, "web_search": "disabled",
        "shell_environment_policy": {"exclude": [events.TOKEN_ENV]}}
    # the token is in the app-server's environment, never in what it was sent or on its command line
    first = read_log(log)[0]
    assert [n for n in first["env"] if n.startswith("GAMMA_")] == [events.TOKEN_ENV]
    assert UNREACHED.token not in log.read_text(encoding="utf-8")


@pytest.mark.parametrize("user_exclude, exclude", [
    (["AWS_*", "*_SECRET"], ["AWS_*", "*_SECRET", events.TOKEN_ENV]),
    ([events.TOKEN_ENV, "AWS_*"], [events.TOKEN_ENV, "AWS_*"]),
])
def test_codex_keeps_the_users_own_server_named_gamma_off_and_their_excludes(monkeypatch, work, log, user_exclude,
                                                                             exclude):
    # an override replaces a list: the user's excludes stay, the token's variable added once; the user's
    # own connection to Gamma (`codex mcp add gamma`) stays off beside the turn's server
    script_agent(monkeypatch, log, config={
        "shell_environment_policy": {"inherit": "core", "exclude": user_exclude},
        "mcp_servers": {"gamma": {"url": "https://gamma.example/mcp", "enabled_tools": ["search_library"]}}})
    assert _all(_turn("codex", work, gamma=UNREACHED))[-1]["ok"]
    config = next(m for m in requests_in(log) if m.get("method") == "thread/start")["params"]["config"]
    assert config["shell_environment_policy"] == {"exclude": exclude}
    assert config["mcp_servers"]["gamma"] == {"enabled": False}
    assert config["mcp_servers"]["gamma_turn"]["url"] == UNREACHED.url


@pytest.mark.parametrize("fail, error", [
    ("gamma_down", "Gamma's tools did not start for Codex: MCP client for `gamma_turn` failed to start: "
                   "Environment variable GAMMA_AGENT_MCP_TOKEN for MCP server 'gamma_turn' is not set"),
    ("mcp", "Codex started the MCP server fake_server although Gamma asked for no other."),
])
def test_codex_fails_a_turn_whose_servers_are_not_gammas_alone(monkeypatch, work, log, fail, error):
    script_agent(monkeypatch, log, fail=fail)
    out = _all(_turn("codex", work, gamma=UNREACHED))
    assert not out[-1]["ok"] and out[-1]["error"] == error
    assert out[-1]["gamma_down"] is (fail == "gamma_down")


def test_claude_gets_gammas_server_and_its_tools_under_its_flags(monkeypatch, work, log):
    script_agent(monkeypatch, log, gamma=[{"tool": "read_page", "arguments": {"page_id": "p1"}}])
    out = _all(_turn("claude", work, gamma=UNREACHED))
    assert out[-1]["ok"]
    assert _gamma_steps(out) == [("gamma", "read_page", "started"), ("gamma", "read_page", "failed")]
    argv = read_log(log)[0]["argv"]
    assert argv == claude.FLAGS + ["--mcp-config", claude.mcp_config(UNREACHED.url),
                                   "--allowedTools", "mcp__gamma_turn"]
    assert json.loads(claude.mcp_config(UNREACHED.url)) == {"mcpServers": {"gamma_turn": {
        "type": "http", "url": UNREACHED.url, "headers": {"Authorization": "Bearer ${GAMMA_AGENT_MCP_TOKEN}"}}}}
    assert [n for n in read_log(log)[0]["env"] if n.startswith("GAMMA_")] == [events.TOKEN_ENV]
    assert UNREACHED.token not in log.read_text(encoding="utf-8")
    # an ask turn: the same, under its own flags
    assert claude.command(["claude"], ask=True, stream=True, gamma_url=UNREACHED.url) == [
        "claude", *claude.ASK_FLAGS, *claude.settings_flags(ask=True), "--mcp-config", claude.mcp_config(UNREACHED.url),
        "--allowedTools", "mcp__gamma_turn", claude.STREAM_FLAG]


def test_claude_fails_a_turn_whose_gamma_did_not_connect(monkeypatch, work, log):
    script_agent(monkeypatch, log, fail="gamma_down", gamma=[{"tool": "list_pages"}])
    out = _all(_turn("claude", work, gamma=UNREACHED))
    assert not out[-1]["ok"] and out[-1]["error"] == "Gamma's tools did not connect for Claude Code (it says failed)."
    assert out[-1]["gamma_down"] and not _gamma_steps(out)


def test_the_address_comes_from_a_request_this_computer_sent_straight(monkeypatch):
    monkeypatch.setattr(tools, "_url", "")

    def scope(server, client="127.0.0.1", scheme="http", headers=()):
        return {"type": "http", "server": server, "client": (client, 50123), "scheme": scheme, "headers": list(headers)}

    for ignored in (scope(("testserver", 80), client="testclient"),            # no socket of this computer's
                    scope(("192.168.1.5", 9001), client="192.168.1.9"),        # another computer's
                    scope(("192.168.1.5", 9001)),                              # an address MCP does not take
                    scope(("127.0.0.1", 9001), client="10.0.0.4"),             # from elsewhere, through a tunnel
                    scope(("127.0.0.1", 9001), headers=[(b"x-forwarded-proto", b"https")]),   # a proxy's
                    {"type": "websocket", "server": ("127.0.0.1", 9001), "client": ("127.0.0.1", 1)}):
        tools.heard(ignored)
        assert tools.mcp_url() == ""
    assert tools.mint("someone", "ws", "Codex", 60) is None   # no address: no token either
    tools.heard(scope(("::1", 9124), client="::1"))
    assert tools.mcp_url() == "http://[::1]:9124/mcp"
    tools.heard(scope(("127.0.0.1", 9001), scheme="https"))
    assert tools.mcp_url() == "http://[::1]:9124/mcp", "the first one names it"
    monkeypatch.setattr(tools, "_url", "")
    tools.heard(scope(("127.0.0.1", 9443), scheme="https"))
    assert tools.mcp_url() == "https://127.0.0.1:9443/mcp"


@pytest.fixture(scope="module")
def reader(client):
    """An account with two workspaces, a page in its own, and this server's
    /mcp on a socket of its own."""
    ws = make_user("turn_reader", "pw-turn")
    other = workspaces.create("Elsewhere", account_of("turn_reader"), kind="shared")["id"]
    c = login("turn_reader", "pw-turn")
    page = make_page(c, "Heliotrope notes")
    with serve_mcp() as url:
        yield SimpleNamespace(ws=ws, other=other, client=c, page=page, url=url, user=account_of("turn_reader"))


@pytest.mark.parametrize("name", ["codex", "claude"])
def test_a_turn_reads_gamma_with_its_token_and_is_refused_once_it_is_gone(monkeypatch, work, log, reader, name):
    token_id, token = integrations.mint_turn(reader.user, reader.ws, "Codex", 60)
    gamma = events.Gamma(reader.url, token)
    script_agent(monkeypatch, log, gamma=[{"tool": "list_pages", "arguments": {"title_contains": "Heliotrope"}}])
    out = _all(_turn(name, work, gamma=gamma))
    assert out[-1]["ok"] and _gamma_steps(out)[-1] == ("gamma", "list_pages", "completed")
    called = [e for e in read_log(log) if "gamma" in e][-1]
    assert called["http"] == 200 and not called["error"] and reader.page["id"] in called["text"]
    integrations.drop(token_id)
    out = _all(_turn(name, work, gamma=gamma))
    called = [e for e in read_log(log) if "gamma" in e][-1]
    assert called["http"] == 401 and _gamma_steps(out)[-1] == ("gamma", "list_pages", "failed")


def test_antigravity_reads_gamma_with_a_token_no_environment_holds(monkeypatch, work, log, reader, antigravity_dir):
    token_id, token = integrations.mint_turn(reader.user, reader.ws, "Antigravity", 60)
    gamma = events.Gamma(reader.url, token)
    script_agent(monkeypatch, log, gamma=[{"tool": "list_pages", "arguments": {"title_contains": "Heliotrope"}}])
    turn = _turn("antigravity", work, gamma=gamma)
    assert token in turn.secrets
    out = _all(turn)
    assert out[-1]["ok"] and _gamma_steps(out) == [("gamma", "list_pages", "started"),
                                                   ("gamma", "list_pages", "completed")]
    started = next(e for e in read_log(log) if "argv" in e)
    assert token not in json.dumps([started["argv"], started["env"]])
    # it says nothing of a server that refuses it, so Gamma asks first
    integrations.drop(token_id)
    out = _all(_turn("antigravity", work, gamma=gamma))
    assert out[-1]["gamma_down"] and "Gamma answered 401" in out[-1]["error"] and len(_prompts(log)) == 1


def test_antigravity_asks_another_servers_gamma_through_the_network_proxy(monkeypatch, work, log, antigravity_dir):
    proxy = FakeProxy(http_proxy())
    monkeypatch.setattr(net_proxy, "current", lambda: manual(proxy.server()))
    script_agent(monkeypatch, log)
    try:
        assert _all(_turn("antigravity", work, gamma=events.Gamma("http://nas.example/mcp", "gamma_t")))[-1]["ok"]
    finally:
        proxy.listener.close()
    assert proxy.seen[0].startswith(b"POST http://nas.example/mcp ")


def test_a_turns_token_opens_mcp_in_its_workspace_alone_and_nothing_else(reader, anon, client):
    token_id, token = integrations.mint_turn(reader.user, reader.ws, "Claude Code", 60)
    try:
        bearer = {"Authorization": f"Bearer {token}", "X-Gamma-Workspace": reader.ws}
        for path in ("/api/pages", f"/api/pages/{reader.page['id']}/family", "/api/session",
                     "/api/integrations/tokens", "/api/computers/poll"):
            r = anon.get(path, headers=bearer)
            assert (r.status_code, r.json()["detail"]) == (403, auth.TURN_ONLY), path
        # never a connection the person sees or manages
        listed = reader.client.get("/api/integrations/tokens").json()["tokens"]
        assert token_id not in [t["id"] for t in listed]
        assert reader.client.delete(f"/api/integrations/tokens/{token_id}").json()["revoked"] is False
        assert reader.client.patch(f"/api/integrations/tokens/{token_id}",
                                   json={"all_workspaces": True}).status_code == 404
        # MCP: the read tools and the writing tools, in its workspace alone; no note edits
        connection = integrations.resolve_connection(token)
        assert (connection.scope, connection.workspaces, connection.editable, connection.commentable,
                connection.name) == ("turn", [reader.ws], (), (reader.ws,), "Claude Code")
        offered = {t["name"] for t in rpc(client, token, "tools/list").json()["result"]["tools"]}
        assert offered == mcp_server.READ_TOOLS | mcp_server.WRITING_TOOLS | {"list_workspaces", "read_gamma_link",
                                                                              "export_page"}
        read = call(client, token, "list_workspaces", {})["structuredContent"]["workspaces"]
        assert [w["id"] for w in read] == [reader.ws]
        unknown = call(client, token, "resolve", {"thread_id": "nosuchthread"})  # past the level, to the thread
        assert unknown["isError"] and "No comment thread has that id" in unknown["content"][0]["text"]
        assert call(client, token, "edit_block", {"block_id": reader.page["id"], "content": "x"})["isError"]
    finally:
        integrations.drop(token_id)
    assert integrations.resolve_connection(token) is None
    # a crash's leftovers go at the next start (runner.recover)
    integrations.mint_turn(reader.user, reader.ws, "Codex", 60)
    assert integrations.drop_turns() == 1 and integrations.drop_turns() == 0


def test_antigravity_never_uses_the_servers_api_key(monkeypatch, work, log, antigravity_dir):
    script_agent(monkeypatch, log)
    monkeypatch.setenv("AGY_ADC_AUTH", "true")
    monkeypatch.setenv("GEMINI_API_KEY", "a-provider-key")
    monkeypatch.setenv("GOOGLE_GEMINI_BASE_URL", "https://unrelated.example")
    assert _all(_turn("antigravity", work))[-1]["ok"]
    env = next(e["env"] for e in read_log(log) if "env" in e)
    assert not {"AGY_ADC_AUTH", "GEMINI_API_KEY", "GOOGLE_GEMINI_BASE_URL"}.intersection(env)
    assert _sent(log, "initialize")[0]["clientInfo"]["name"] == "gamma"


def test_antigravity_does_not_send_a_prompt_after_a_stop_at_session_start(monkeypatch, work, log, antigravity_dir):
    script_agent(monkeypatch, log)
    turn = _turn("antigravity", work)
    for event in turn.events():
        if event["type"] == "session":
            turn.stop()
    assert event["stopped"] and not _sent(log, "session/prompt")


def test_antigravity_bounds_total_inline_media(monkeypatch, work):
    monkeypatch.setattr(antigravity, "MAX_MEDIA_BYTES", 7)
    assert len(antigravity._pictures([str(work / "fig.png")] * 3)) == 1
