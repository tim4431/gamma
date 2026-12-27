"""The actions of the extensions a person attached to their chat
(docs/dev/extensions.md): who gets the two tools, what the model reads of
them, how a call is checked, asked about and run, and what the chat keeps."""

import json
import sys
import threading
from dataclasses import replace

import pytest

from ai_fixtures import FakeResp
from conftest import account_of, fresh_client, login, make_user, token_for, workspace_of
from gamma import ai_permissions, extensions, jobs, workspaces
from gamma.ai_context import _REPLAYED_NOTE
from gamma.ai_tools import extensions as tools
from gamma.ai_tools.prompt import agent_system
from gamma.ai_tools.registry import agent_tools, approval_preview, mcp_tools, run_agent_tool
from gamma.db import connect_users_db
from gamma.extensions import runner, store
from test_extensions import install

KEY = "example.digest"
URL = f"/api/extensions/{KEY}"
READ, ACT = tools.READ, tools.ACT
LABEL = {"id": KEY, "name": "Reading digest", "icon": "book"}
SECRET = "PRIVATE-ANSWER"

SERVER = f"""
def pages(ctx, args):
    return {{"note": "{SECRET}", "pages": ctx.storage.get("pages", [])[:args.get("limit", 20)]}}

def count(ctx, args):
    ctx.storage["pages"] = [args["title"], *ctx.storage.get("pages", [])]
    if args["title"] == "bad":
        raise ValueError("{SECRET} is bad")
    return "{SECRET} counted " + args["title"]

actions = {{"list": pages, "count": count, "write": lambda ctx, args: {{"digest": "{SECRET}"}},
           "hidden": lambda ctx, args: None}}
"""

MANIFEST = {
    "name": "Reading digest", "apiVersion": "^2.1.0", "icon": "book",
    "actions": [
        {"id": "list", "title": "List what you read", "chat": {
            "description": "The pages counted as read,\nnewest first.", "changes": False,
            "arguments": {"limit": {"type": "integer", "description": "How many, 20 by default"}}}},
        {"id": "count", "title": "Count a page", "chat": {
            "description": "Add a page to the {read_cap} count.",
            "arguments": {"title": {"type": "string", "description": "Its title", "required": True},
                          "tags": {"type": "strings", "description": "Its kinds", "choices": ["paper", "book"]}}}},
        {"id": "write", "title": "Write the digest", "background": True, "chat": {"description": "Write a new one."}},
        {"id": "hidden"}]}


@pytest.fixture(autouse=True)
def package(client, tmp_path, monkeypatch):
    install(tmp_path, KEY, MANIFEST, **{"server.py": SERVER})
    install(tmp_path, "example.reader", {**MANIFEST, "name": "Reader", "actions": MANIFEST["actions"][:1]},
            **{"server.py": SERVER})
    install(tmp_path, "example.quiet", {"actions": [{"id": "hidden"}]}, **{"server.py": SERVER})
    monkeypatch.setenv("GAMMA_EXTENSIONS_DIR", str(tmp_path))
    state = client.app.state
    original, state.extensions = state.extensions, extensions.discover()
    try:
        yield state.extensions.installed[KEY]
    finally:
        state.extensions = original


def account(name, *enabled):
    """A signed-in account with an AI connection and these extensions on."""
    make_user(name, "pw")
    c = login(name, "pw")
    c.post("/api/ai/providers", json={"protocol": "anthropic", "api_key": "sk-test-key-123",
                                      "models": "claude-solo"}).raise_for_status()
    for key in enabled or (KEY,):
        c.put(f"/api/extensions/{key}", json={"revision": "", "enabled": True}).raise_for_status()
    return c


@pytest.fixture
def provider(monkeypatch):
    """The provider: each round makes the next ``rounds`` item's calls, and
    answers "done" when none is left."""
    from gamma.routers import ai

    def fake_open(messages, system, entry, rt, pdf_b64s=None, **kw):
        fake_open.turns.append({"messages": [dict(m) for m in messages], "system": system,
                                "tools": {t["name"]: t for t in kw.get("tools") or []}})
        calls = fake_open.rounds.pop(0) if fake_open.rounds else ()
        events = []
        for i, (name, args) in enumerate(calls):
            events += [{"type": "content_block_start", "content_block": {"type": "tool_use", "id": f"t{i}", "name": name}},
                       {"type": "content_block_delta", "delta": {"type": "input_json_delta", "partial_json": json.dumps(args)}},
                       {"type": "content_block_stop"}]
        return FakeResp(events or [{"type": "content_block_delta", "delta": {"type": "text_delta", "text": "done"}}])

    fake_open.turns, fake_open.rounds = [], []
    monkeypatch.setattr(ai, "_open_ai", fake_open)
    return fake_open


def call(action, tool=ACT, key=KEY, **arguments):
    return tool, {"extension": key, "action": action, "arguments": arguments}


def chat(c, **body):
    answer = c.post("/api/ai/chat", json={"prompt": "Go on", "agent_scope": "folder", "folder": "", "stream": True,
                                          "extensions": [KEY], **body})
    assert answer.status_code == 200, answer.text
    return [json.loads(line) for line in answer.text.splitlines()]


def of(lines, kind):
    return [line[kind] for line in lines if kind in line]


def results(turn):
    """What the model read of the calls of the round before ``turn``."""
    return [m["content"] for m in turn["messages"] if m["role"] == "tool"]


def decide(monkeypatch, name, *decisions, first=lambda: None):
    """Answer the account's cards in turn, ``first`` run before each answer."""
    real, left = ai_permissions.wait_for, list(decisions)

    def wait_for(approval_id, stopped=None, timeout=None):
        first()
        assert ai_permissions.answer(approval_id, account_of(name), left.pop(0))
        return real(approval_id, stopped, timeout)
    monkeypatch.setattr(ai_permissions, "wait_for", wait_for)


def scope_of(client, name, **more):
    registry = client.app.state.extensions
    return {"type": "folder", "folder": "", "actor": account_of(name), "registry": registry,
            "extensions": tools.attached(registry, account_of(name), [KEY]), **more}


def run(scope, name, tool, args):
    return run_agent_tool(workspace_of(name), scope, tool, args)


# --- who has the tools, and what they say --------------------------------------------

def test_the_attached_extensions_fill_the_two_tools(provider):
    c = account("xc_specs", KEY, "example.reader", "example.quiet")
    chat(c, extensions=[])
    assert not {READ, ACT} & set(provider.turns[-1]["tools"])
    chat(c, extensions=["example.reader", "example.quiet", "example.gone"])
    armed = provider.turns[-1]["tools"]
    # No action of the attached ones changes anything.
    assert READ in armed and ACT not in armed
    assert armed[READ]["parameters"]["properties"]["extension"]["enum"] == ["example.reader"]

    chat(c, extensions=[KEY, "example.reader", KEY])
    armed = provider.turns[-1]["tools"]
    assert list(armed)[-2:] == [READ, ACT]
    read, act = armed[READ], armed[ACT]
    assert read["parameters"]["properties"]["extension"]["enum"] == [KEY, "example.reader"]
    assert read["parameters"]["properties"]["action"]["enum"] == ["list"]
    assert act["parameters"]["properties"]["action"]["enum"] == ["count", "write"]
    assert act["parameters"]["properties"]["arguments"]["properties"] == {
        "title": {"type": "string"}, "tags": {"type": "array", "items": {"type": "string"}}}
    assert 'Extension "example.digest" (Reading digest):' in read["description"]
    assert '- "list" (List what you read): The pages counted as read, newest first.' in read["description"]
    assert "  - limit (integer): How many, 20 by default" in read["description"]
    # A package's own braces are its text, not a place Gamma fills.
    assert '- "count" (Count a page): Add a page to the {read_cap} count.' in act["description"]
    assert "  - title (string, required): Its title" in act["description"]
    assert '  - tags (list of strings, one of ["paper", "book"]): Its kinds' in act["description"]
    assert "hidden" not in act["description"] + read["description"]
    # The system prompt names the tools and nothing of the extensions.
    assert READ in provider.turns[-1]["system"] and "Reading digest" not in provider.turns[-1]["system"]

    chat(c, permissions={READ: "off", ACT: "off"})
    assert not {READ, ACT} & set(provider.turns[-1]["tools"])
    # A reply that cannot show a card has no asking tool.
    c.post("/api/ai/chat", json={"prompt": "Go on", "agent_scope": "folder", "extensions": [KEY]}).raise_for_status()
    assert READ in provider.turns[-1]["tools"] and ACT not in provider.turns[-1]["tools"]
    refused = c.post("/api/ai/chat", json={"prompt": "Go on", "extensions": ["a", "b", "c", "d"]})
    assert refused.status_code == 422


def test_only_the_person_in_the_app_has_them(client, package):
    c = account("xc_who")
    body = {"prompt": "Go on", "agent_scope": "folder", "folder": "", "extensions": [KEY]}

    def armed(who, **options):
        exported = who.post("/api/ai/chat/context", json=body, **options)
        assert exported.status_code == 200, exported.text
        return READ in exported.text or ACT in exported.text
    assert armed(c)
    guest = fresh_client()
    guest.post("/api/login-guest").raise_for_status()
    with connect_users_db() as conn:    # a guest cannot turn one on, and could not use it either
        conn.execute("INSERT INTO extension_accounts (user_id, extension_id, revision, enabled, settings, zone) "
                     "SELECT id, ?, 'r', 1, '{}', 'UTC' FROM users WHERE username = ?",
                     (KEY, guest.get("/api/session").json()["user"]))
    assert not armed(guest)
    page = c.post("/api/pages", json={"title": "Shared"}).json()["id"]
    link = c.post(f"/api/share/{page}").json()["token"]
    assert not armed(c, params={"share": link})
    for scope in ("read", "write"):
        bearer = fresh_client()
        bearer.headers["Authorization"] = f"Bearer {token_for(c, scope)}"
        assert not armed(bearer)
    revision = store.get(account_of("xc_who"), KEY).revision
    c.put(URL, json={"revision": revision, "enabled": False}).raise_for_status()
    assert not armed(c)
    # Over MCP and to a computer's agent neither exists.
    assert not {READ, ACT} & mcp_tools()
    assert not {READ, ACT} & {t["name"] for t in agent_tools("folder")}


def test_a_viewer_uses_their_own_extensions(client, provider):
    c = account("xc_viewer")
    make_user("xc_owner", "pw")
    lab = workspaces.create("Extension lab", account_of("xc_owner"), kind="shared")["id"]
    workspaces.set_member(lab, account_of("xc_viewer"), "viewer", by=account_of("xc_owner"))
    c.headers["X-Gamma-Workspace"] = lab
    provider.rounds = [[call("count", title="Notes")]]
    actions = of(chat(c, permissions={ACT: "allow", "comment": "off"}), "action")
    assert {READ, ACT} <= set(provider.turns[0]["tools"]) and "edit_block" not in provider.turns[0]["tools"]
    # They are no change of the library, which the prompt still rules out.
    assert "Making changes to the library is not available here" in provider.turns[0]["system"]
    assert not actions[0].get("error") and "change_id" not in actions[0]
    assert store.Storage(store.get(account_of("xc_viewer"), KEY))["pages"] == ["Notes"]
    alone = {"type": "folder", "folder": "", "can_write": False, "can_comment": False}
    assert "Making changes is not available here" in agent_system(alone)


# --- a call --------------------------------------------------------------------------

def test_reading_runs_at_once_and_the_answer_is_not_kept(provider):
    c = account("xc_read")
    provider.rounds = [[call("list", READ), call("list", READ, limit=1)]]
    lines = chat(c)
    # One after the other, never side by side.
    assert [next(iter(line)) for line in lines if {"step", "approval", "action"} & set(line)] == ["step", "action"] * 2
    step, action = of(lines, "step")[0], of(lines, "action")[0]
    assert step["tool"] == READ and step["extension"] == {**LABEL, "title": "List what you read"}
    assert {key: action[key] for key in ("kind", "summary", "tool", "extension", "result")} == {
        "kind": "extension", "summary": "Reading digest: List what you read", "tool": READ, "extension": LABEL,
        "result": "Not kept with the chat. Call the action again if needed."}
    assert not {"error", "job", "revert"} & set(action)
    assert json.loads(results(provider.turns[1])[0]) == {"note": SECRET, "pages": []}
    assert SECRET not in json.dumps(lines)
    # The next message replays the call without its answer, arguments as text.
    provider.rounds = [[(READ, {**action["args"]})]]
    lines = chat(c, history=[{"role": "user", "text": "List them"}, {"role": "ai", "text": "Here.", "actions": [action]}])
    assert results(provider.turns[2]) == [_REPLAYED_NOTE + action["result"]]
    assert isinstance(action["args"]["arguments"], str) and not of(lines, "action")[0].get("error")


def test_changing_something_asks_first(provider, monkeypatch):
    c = account("xc_ask")
    owner = account_of("xc_ask")
    decide(monkeypatch, "xc_ask", "once", "deny", "chat")
    provider.rounds = [[call("count", title="A", tags=["paper", "book"])], [call("count", title="B")],
                       [call("count", title="C")], [call("count", title="D")]]
    lines = chat(c)
    cards, actions = of(lines, "approval"), of(lines, "action")
    preview = {**cards[0]["preview"]}
    assert len(preview.pop("digest")) == 64
    assert (cards[0]["tool"], cards[0]["perm"], cards[0]["args"]) == (ACT, ACT, {})
    assert preview == {"extension": LABEL, "title": "Count a page", "changes": True, "rows": [
        {"name": "title", "text": "Its title", "value": "A"},
        {"name": "tags", "text": "Its kinds", "value": '["paper", "book"]'}]}
    # "Allow in this chat" covers the next call.
    assert len(cards) == 3 and [a.get("approval") for a in actions] == ["once", "deny", "chat", None]
    assert store.Storage(store.get(owner, KEY))["pages"] == ["D", "C", "A"]
    assert actions[0]["result"] == "Done. The answer is not kept with the chat."
    assert (actions[1]["declined"], actions[1]["title"], actions[1]["extension"]) == (True, "Count a page", LABEL)
    assert f"{SECRET} counted A" in results(provider.turns[1])[0] and SECRET not in json.dumps(lines)


def test_reading_set_to_ask_shows_the_same_card(provider, monkeypatch):
    c = account("xc_ask_read")
    decide(monkeypatch, "xc_ask_read", "once")
    provider.rounds = [[call("list", READ, limit=3)]]
    lines = chat(c, permissions={READ: "ask"})
    card = of(lines, "approval")[0]["preview"]
    assert card["changes"] is False and card["rows"] == [
        {"name": "limit", "text": "How many, 20 by default", "value": "3"}]
    assert of(lines, "action")[0]["approval"] == "once" and not of(lines, "action")[0].get("error")


def updated(package):
    """The package as an update installs it: another build."""
    return replace(package, manifest={**package.manifest, "build": "another"}, retired=threading.Event())


def test_an_update_while_the_card_waits_refuses_the_call(client, package, provider, monkeypatch):
    c = account("xc_update")
    registry = client.app.state.extensions

    def update():
        registry.retire(KEY)
        registry.installed[KEY] = updated(package)
    decide(monkeypatch, "xc_update", "once", first=update)
    provider.rounds = [[call("count", title="A")]]
    lines = chat(c)
    assert "was updated while the approval card waited" in results(provider.turns[1])[0]
    assert of(lines, "action")[0]["error"] and of(lines, "delta") == ["done"]
    assert "pages" not in store.Storage(store.get(account_of("xc_update"), KEY))


def test_a_call_names_its_tool_extension_and_action_exactly(client):
    account("xc_exact", KEY, "example.reader")
    scope, name = scope_of(client, "xc_exact"), "xc_exact"
    for tool, args, said in [
        (READ, {"extension": KEY, "action": "count", "arguments": {"title": "A"}}, f'"count" is an action of {ACT}, not of {READ}'),
        (ACT, {"extension": KEY, "action": "list"}, f'"list" is an action of {READ}, not of {ACT}'),
        (ACT, {"extension": KEY, "action": "hidden"}, '"count" takes title (string, required); tags (list of strings, one of '
                                                      '["paper", "book"]). "write" takes no arguments.'),
        (READ, {"extension": KEY, "action": ["list"]}, '"list" takes limit (integer).'),
        (READ, {"extension": "example.reader", "action": "list"}, f"attached: {KEY}"),
        (READ, {}, f"attached: {KEY}"),
        (READ, {"extension": [KEY], "action": {}}, f"attached: {KEY}"),
    ]:
        text, action = run(scope, name, tool, args)
        assert text.startswith("error: ") and said in text, text
        assert action["error"] and action["kind"] == "error"
        # No card for a call that cannot run.
        assert approval_preview(workspace_of(name), scope, tool, args) == (None, text)
    # An extension turned off since the message was sent.
    revision = store.get(account_of(name), KEY).revision
    login(name, "pw").put(URL, json={"revision": revision, "enabled": False}).raise_for_status()
    assert "turned off or removed" in run(scope, name, *call("list", READ))[0]


DECLARED = {"title": {"type": "string", "description": "-", "required": True},
            "n": {"type": "integer", "description": "-", "required": False},
            "share": {"type": "number", "description": "-", "required": False},
            "new": {"type": "boolean", "description": "-", "required": False},
            "kind": {"type": "string", "description": "-", "required": False, "choices": ["a", "b"]},
            "kinds": {"type": "strings", "description": "-", "required": False, "choices": ["a", "b"]}}


@pytest.mark.parametrize("raw, given", [
    ({"title": "x", "n": 3, "share": 2, "new": False, "kind": "a", "kinds": ["b", "a"]}, None),
    ('{"title": "x", "share": 0.5}', {"title": "x", "share": 0.5}),
    ({"title": "", "n": None, "other": None}, {"title": ""}),
])
def test_good_arguments(raw, given):
    assert tools._arguments(raw, DECLARED) == (raw if given is None else given)
    assert tools._arguments(None, {}) == tools._arguments(" ", {}) == {}


@pytest.mark.parametrize("raw, said", [
    ({"title": "x", "n": True}, "n must be: integer"), ({"title": "x", "n": 1.0}, "n must be: integer"),
    ({"title": "x", "n": "3"}, "n must be: integer"), ({"title": "x", "share": True}, "share must be: number"),
    ({"title": "x", "share": float("nan")}, "share must be: number"),
    ({"title": "x", "share": float("inf")}, "share must be: number"), ({"title": "x", "new": 1}, "new must be: boolean"),
    ({"title": 3}, "title must be: string"), ({"title": None}, "missing argument title"), (None, "missing argument title"),
    ({"title": "x", "kind": "c"}, 'kind must be: string, one of ["a", "b"]'),
    ({"title": "x", "kinds": "a"}, "kinds must be: list of strings"), ({"title": "x", "kinds": ["a", 1]}, "kinds must be"),
    ({"title": "x", "kinds": ["c"]}, "kinds must be"), ({"title": "x", "size": 1, "way": 2}, "unknown argument size, way"),
    (["title"], "must be an object"), ("[1]", "must be an object"), (7, "must be an object"),
    ('{"title": "x…', "not valid JSON"), ('{"title": "x", "share": NaN}', "not valid JSON"),
    ({"title": "x" * tools.MAX_ARGUMENTS}, "are over 20,000 characters"), ({"title": "x", "n": 10 ** 5000}, "are over"),
])
def test_wrong_arguments(raw, said):
    with pytest.raises(ValueError) as caught:
        tools._arguments(raw, DECLARED)
    assert said in str(caught.value)


def test_wrong_arguments_name_what_the_action_takes(client):
    account("xc_args")
    text, _ = run(scope_of(client, "xc_args"), "xc_args", *call("count", name="A"))
    assert text == ('error: unknown argument name. "count" takes title (string, required); '
                    'tags (list of strings, one of ["paper", "book"]).')


# --- failures, Stop and background actions ---------------------------------------------

def test_a_failed_action_is_a_chip_and_the_reply_goes_on(client, package, provider, monkeypatch):
    c = account("xc_fail")
    owner = account_of("xc_fail")

    def settings_change(ctx, args):
        store.save(package, store.get(owner, KEY), enabled=True, settings={"a": 1})
    # A bug, an exit, settings changed meanwhile (jobs.Cancelled), an answer that isn't JSON.
    failures = [lambda ctx, args: {}[SECRET], lambda ctx, args: sys.exit(3), settings_change, lambda ctx, args: {1, 2}]
    allow = {ACT: "allow"}
    provider.rounds = [[call("count", title="bad")]]
    lines = chat(c, permissions=allow)
    chip = of(lines, "action")[0]
    assert (chip["kind"], chip["error"], chip["extension"], chip["summary"]) == (
        "extension", True, LABEL, "Reading digest: Count a page")
    assert results(provider.turns[1]) == [f"error: {SECRET} is bad"]
    assert SECRET not in json.dumps(lines) and of(lines, "delta") == ["done"]
    for broken in failures:
        monkeypatch.setitem(package.server.actions, "count", broken)
        provider.turns.clear()
        provider.rounds = [[call("count", title="A")]]
        lines = chat(c, permissions=allow)
        assert of(lines, "action")[0]["error"] and of(lines, "delta") == ["done"] and not of(lines, "error")
        said = results(provider.turns[1])[0]
        assert said.startswith("error: ") and SECRET not in said
    assert "pages" not in store.Storage(store.get(owner, KEY))


def test_a_background_action_answers_the_chat(client, package, monkeypatch):
    name = "xc_job"
    account(name)
    scope, owner = scope_of(client, name), account_of(name)
    text, chip = run(scope, name, *call("write"))
    assert json.loads(text) == {"digest": SECRET}
    assert jobs.get(chip["job"])["state"] == "done" and SECRET not in json.dumps(chip)
    # Its answer is dropped when it isn't JSON: what it did stands.
    monkeypatch.setitem(package.server.actions, "write", lambda ctx, args: {1, 2})
    text, chip = run(scope, name, *call("write"))
    assert text.startswith("Done.") and not chip.get("error")

    go, real = threading.Event(), runner.call

    def slow(ctx, args):
        while not go.wait(0.02):
            ctx.progress()
    monkeypatch.setitem(package.server.actions, "write", slow)
    monkeypatch.setattr(runner, "call", lambda *args, **options: real(*args, **options, timeout=0.2))
    text, chip = run(scope, name, *call("write"))
    assert "still runs in the background" in text and "Still running" in chip["result"] and not chip.get("error")
    first = chip["job"]
    # The next call waits its turn in the package's line, past the chat's patience too.
    text, chip = run(scope, name, *call("write"))
    second = chip["job"]
    assert "still runs in the background" in text and second != first and jobs.get(second)["state"] == "queued"
    # A stop ends the call it made, waiting, and leaves the others alone.
    stopped = threading.Event()
    stopped.set()
    text, chip = run({**scope, "stopped": stopped}, name, *call("write"))
    assert text.startswith("error: ") and chip["job"] not in (first, second)
    assert jobs.get(chip["job"])["state"] == "cancelled" and not jobs.get(first)["stopping"]
    go.set()
    assert jobs.wait(first)["state"] == "done" and jobs.wait(second)["state"] == "done"
    go.clear()
    _, chip = run({**scope, "stopped": stopped}, name, *call("write"))
    assert chip["job"] != first and jobs.wait(chip["job"])["state"] == "cancelled"
    assert jobs.latest(owner, store.KIND, KEY)["id"] == chip["job"]


def test_a_stopped_action_stores_nothing(client, package, monkeypatch):
    name, stopped = "xc_stop", threading.Event()
    account(name)

    def staged(ctx, args):
        ctx.storage["late"] = 1
        stopped.set()
    monkeypatch.setitem(package.server.actions, "count", staged)
    text, chip = run(scope_of(client, name, stopped=stopped), name, *call("count", title="A"))
    assert text.startswith("error: The action was stopped") and chip["error"]
    assert "late" not in store.Storage(store.get(account_of(name), KEY))


def test_answers(client, package, monkeypatch):
    name = "xc_answers"
    account(name)
    scope = scope_of(client, name)

    def answers(value):
        monkeypatch.setitem(package.server.actions, "list", lambda ctx, args: value)
        return run(scope, name, *call("list", READ))[0]
    assert answers(None) == "Done." and answers("Plain é") == "Plain é" and answers(["é", 1]) == '["é", 1]'
    long = answers("x" * (tools.MAX_RESULT + 5))
    assert long.startswith("x" * tools.MAX_RESULT + "\n…") and "20,005 characters" in long
    # An action that says it only reads cannot store anything.
    monkeypatch.setitem(package.server.actions, "list", lambda ctx, args: ctx.storage.update(a=1))
    assert "changes nothing" in run(scope, name, *call("list", READ))[0]


# --- what stays with the conversation ----------------------------------------------------

def test_an_export_names_the_attached_extensions():
    c = account("xc_export")
    messages = [{"role": "user", "text": "What did I read?", "contextPages": [{"id": "p", "title": "Notes"}],
                 "contextExtensions": [{"id": KEY, "title": "Reading digest", "icon": "book"}, "odd", {"id": "x"}]},
                {"role": "ai", "text": "Two pages.", "actions": [
                    {"kind": "extension", "summary": "Reading digest: List what you read", "extension": LABEL,
                     "result": "Not kept with the chat."}]}]
    text = c.post("/api/chats/export", json={"bucket": "", "title": "", "messages": messages}).text
    assert "*Pages in context: “Notes”*\n\n*Extensions attached: “Reading digest”*\n\nWhat did I read?" in text
    assert "- Reading digest: List what you read\n" in text
