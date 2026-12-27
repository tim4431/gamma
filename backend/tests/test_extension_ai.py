"""What an extension may do for a person beyond its own storage: ask their
AI with their permission, change its settings, and answer the chat."""

import asyncio
import json
import threading

import pytest

from gamma import ai_client, extensions, jobs, migrations
from gamma.ai_client import AllowanceExhausted, UpstreamError
from gamma.db import EXTENSION_SCHEMA, connect_users_db
from gamma.extensions import ai, runner, store
from test_extensions import KEY, URL, account, configure, install, listing

SERVER = """
import json

def validate(settings):
    if settings.get('broken'):
        raise ValueError('Broken settings')
    return {**settings, 'checked': True}

def ask(ctx, args):
    if 'questions' in args:
        return ctx.ai.decide(args['prompt'], args['questions'])
    if args.get('json'):
        return ctx.ai.json(args['prompt'])
    if not ctx.ai.available and args.get('quiet'):
        return ''
    return ctx.ai.text(args['prompt'], system='Be brief.')

def follow(ctx, args):
    ctx.configure({**ctx.settings, 'follows': [args['name']]})
    return ctx.settings['follows']

def keep(ctx, args):
    ctx.save('list', lambda old: (old or []) + [args['item']])
    if args.get('mix') == 'after':
        ctx.storage['other'] = 1
    return ctx.storage['list']

def mixed(ctx, args):
    ctx.storage['other'] = 1
    ctx.save('list', lambda old: [1])

def sneak(ctx, args):
    {'storage': lambda: ctx.storage.update(a=1), 'discard': lambda: ctx.storage.discard('a'),
     'save': lambda: ctx.save('a', lambda _: 1), 'configure': lambda: ctx.configure({}),
     'notify': lambda: ctx.notify('Hello'), 'dismiss': lambda: ctx.dismiss(), 'ai': lambda: ctx.ai.text('Hello'),
     'decide': lambda: ctx.ai.decide('Hello', [{'type': 'predicate', 'name': 'hello', 'instructions': 'A greeting?'}])
     }.get(args.get('how'), lambda: None)()
    return len(ctx.storage)

actions = {'ask': ask, 'follow': follow, 'keep': keep, 'mixed': mixed, 'sneak': sneak, 'build': ask}
"""


def chat(**fields):
    return {"description": "For the assistant", **fields}


@pytest.fixture(autouse=True)
def package(client, tmp_path, monkeypatch):
    install(tmp_path, KEY, {
        "apiVersion": "^2.4.0", "permissions": {"ai": "Writes a digest."},
        "actions": [{"id": "ask"}, {"id": "follow"}, {"id": "keep"}, {"id": "mixed"},
                    {"id": "sneak", "chat": chat(changes=False)},
                    {"id": "build", "background": True, "chat": chat()}]}, **{"server.py": SERVER})
    monkeypatch.setenv("GAMMA_EXTENSIONS_DIR", str(tmp_path))
    monkeypatch.setattr(ai, "RETRY_AFTER", 0)
    state = client.app.state
    original, state.extensions = state.extensions, extensions.discover()
    try:
        yield state.extensions.installed[KEY]
    finally:
        state.extensions = original


@pytest.fixture()
def model(monkeypatch):
    """The account's AI. ``answers`` are given in turn, the last one again
    and again; an exception among them is raised."""
    calls = []

    def fake(messages, system, entry, runtime, **options):
        calls.append({"prompt": messages[0]["content"], "system": system, "model": entry["id"], **options})
        answer = fake.answers.pop(0) if len(fake.answers) > 1 else fake.answers[0]
        if isinstance(answer, Exception):
            raise answer
        options["on_usage"]({"input": 5, "output": 2})
        options["on_stop"](fake.stop)
        return answer

    fake.answers, fake.calls, fake.stop = ["An answer"], calls, "end_turn"
    monkeypatch.setattr(ai, "call_ai", fake)
    return fake


def connect(client):
    answer = client.post("/api/ai/providers", json={"protocol": "anthropic", "api_key": "sk-ant-key-5678",
                                                    "models": "claude-one, claude-two"})
    assert answer.status_code == 200, answer.text
    provider = answer.json()["providers"][0]["id"]
    return f"{provider}:claude-one", f"{provider}:claude-two"


def run(client, action, **args):
    return client.post(f"{URL}/actions/{action}", json={"revision": listing(client)["revision"], "args": args})


def test_ai_needs_the_persons_permission(client, package, model):
    user, owner = account("ext_ai_allow")
    first, second = connect(user)
    configure(user)
    assert listing(user)["grants"] == {} and user.get(URL).json()["permissions"] == {"ai": False}
    refused = run(user, "ask", prompt="Hi")
    assert refused.status_code == 400 and "may not use your AI" in refused.json()["detail"]
    assert run(user, "ask", prompt="Hi", quiet=True).json()["result"] == ""

    configure(user, grants={"ai": True})
    assert user.get(URL).json()["permissions"] == {"ai": True}
    assert run(user, "ask", prompt="Hi").json()["result"] == "An answer"
    assert model.calls[-1]["system"] == "Be brief." and model.calls[-1]["model"] == first
    assert listing(user)["aiToday"] == {"used": 1}

    configure(user, aiModel=second)
    run(user, "ask", prompt="Hi")
    assert model.calls[-1]["model"] == second
    # The answer stays through other changes and an update, and an old
    # client that never sends it keeps it.
    configure(user, settings={"a": 1})
    store.package_changed(KEY, source={}, updating=True, publish=lambda: None)
    assert listing(user)["grants"] == {"ai": True} and listing(user)["aiModel"] == second
    usage = user.get(f"/api/ai/usage?kind=extension:{KEY}").json()
    assert usage["kinds"][f"extension:{KEY}"]["calls"] == 2
    assert user.get("/api/ai/usage?kind=other").status_code == 400

    # Removing the package forgets the answer: another one may take its id.
    store.package_changed(KEY, source=None, updating=False, publish=lambda: None)
    configure(user)
    assert listing(user)["grants"] == {} and listing(user)["aiModel"] == ""


def test_a_permission_is_checked_and_can_always_be_taken_back(package, model):
    user, owner = account("ext_ai_revoke")
    connect(user)
    configure(user, grants={"ai": True})
    revision = listing(user)["revision"]
    for wrong in ({"grants": {"files": True}}, {"aiModel": "none:such"}):
        assert user.put(URL, json={"revision": revision, "enabled": True, **wrong}).status_code == 400
    assert user.put(URL, json={"revision": revision, "enabled": True, "grants": {"ai": "yes"}}).status_code == 422
    # A package that no longer accepts its own settings cannot prevent it.
    with connect_users_db() as conn:
        conn.execute("UPDATE extension_accounts SET settings = '{\"broken\": 1}' WHERE user_id = ?", (owner,))
    configure(user, grants={"ai": False})
    assert run(user, "ask", prompt="Hi").status_code == 400 and not model.calls


def test_a_permission_taken_back_during_a_run_stops_it(package, model):
    user, owner = account("ext_ai_midway")
    connect(user)
    configure(user, grants={"ai": True})
    before = store.get(owner, KEY)
    configure(user, grants={"ai": False})
    asking = ai.AI(package, before, progress=jobs.no_progress, background=False, reads=False)
    with pytest.raises(jobs.Cancelled):
        asking.text("Hi")
    with pytest.raises(jobs.Cancelled):
        ai._count(before)
    assert not model.calls and not asking.available


def test_requests_are_counted_by_day_with_no_cap(package, model):
    user, owner = account("ext_ai_count")
    connect(user)
    configure(user, grants={"ai": True})

    def spent(day, calls):
        with connect_users_db() as conn:
            conn.execute("UPDATE extension_accounts SET ai_day = ?, ai_calls = ? WHERE user_id = ?", (day, calls, owner))
    # Far past the 200 a day of the servers before API 2.5.0, nothing is refused.
    spent(ai.today(), 100_000)
    assert run(user, "ask", prompt="Hi", quiet=True).json()["result"] == "An answer"
    assert run(user, "ask", prompt="Hi").json()["result"] == "An answer"
    ai._count(store.get(owner, KEY))
    assert listing(user)["aiToday"] == {"used": 100_003}
    # The count starts again each UTC day.
    spent("2001-01-01", 100_000)
    assert listing(user)["aiToday"]["used"] == 0
    assert run(user, "ask", prompt="Hi").status_code == 200
    assert listing(user)["aiToday"]["used"] == 1


def test_failures_are_one_plain_error(package, model):
    user, owner = account("ext_ai_fail")
    configure(user, grants={"ai": True})
    assert "Set up an AI model" in run(user, "ask", prompt="Hi").json()["detail"]
    connect(user)
    model.answers = [UpstreamError(529, "secret words of the provider")]
    failed = run(user, "ask", prompt="Hi")
    assert failed.status_code == 400 and failed.json()["detail"] == ai._SENTENCES["overloaded"]
    assert len(model.calls) == 1
    # A background action tries again once, and that counts.
    model.answers = [UpstreamError(529, "busy"), "Later"]
    job = jobs.wait(run(user, "build", prompt="Hi").json()["job"])
    assert job["state"] == "done" and len(model.calls) == 3 and listing(user)["aiToday"]["used"] == 3
    model.answers, model.stop = ["Half an ans"], "max_tokens"
    assert "cut off" in run(user, "ask", prompt="Hi").json()["detail"]
    assert "too long" in run(user, "ask", prompt="x" * (ai.MAX_PROMPT + 1)).json()["detail"]


@pytest.mark.parametrize("reply, expected", [
    ('{"a": [1]}', {"a": [1]}), ('Here it is:\n```json\n[1, 2]\n```\nDone.', [1, 2]),
    ('Sure. {"a": 1} Anything else?', {"a": 1}), ("Nothing", None), ("42", None), ('{"a": ', None),
    # A citation is a list too. What is broken is asked for again, not taken in part.
    ('As note [2] says: {"score": 5}', {"score": 5}), ('[1] says so.\n```\n{"a": 1}\n```', {"a": 1}),
    ('{"papers": [{"id": 1}, {"id": 2},]}', None)])
def test_reading_json(reply, expected):
    assert ai._parse(reply) == expected


def test_json_is_asked_for_twice(package, model):
    user, _ = account("ext_ai_json")
    connect(user)
    configure(user, grants={"ai": True})
    model.answers = ["I would say yes.", '{"ok": true}']
    assert run(user, "ask", prompt="Hi", json=True).json()["result"] == {"ok": True}
    assert model.calls[-1]["prompt"].startswith("Hi") and "JSON only" in model.calls[-1]["prompt"]
    model.answers = ["No."]
    assert "expected form" in run(user, "ask", prompt="Hi", json=True).json()["detail"]


def test_decisions_use_the_task_model_unless_the_extension_has_its_own(package, monkeypatch):
    user, _ = account("ext_decide")
    first, second = connect(user)
    assert user.put("/api/ai/models/roles", json={"decision": second}).status_code == 200
    questions = [{"type": "predicate", "name": "survey", "instructions": "Is this a survey?"},
                 {"type": "predicate", "name": "new", "instructions": "Is this new?"}]
    answers = [{"type": "predicate", "name": "survey", "probability": 0.9},
               {"type": "refusal", "name": "new"}]
    calls = []

    def call(messages, system, entry, runtime, **options):
        calls.append((entry["id"], json.loads(messages[0]["content"]), options))
        options["on_usage"]({"input": 5, "output": 0})
        return json.dumps({"answers": answers})

    monkeypatch.setattr(ai_client, "call_ai", call)
    configure(user)
    ask = {"prompt": "Review of quantum optics", "questions": questions}
    assert "may not use your AI" in run(user, "ask", **ask).json()["detail"]
    assert not calls
    configure(user, grants={"ai": True})
    assert run(user, "ask", **ask).json()["result"] == answers
    assert calls[0][:2] == (second, {"input": ask["prompt"], "questions": questions})
    assert calls[0][2]["slot"] is not None and calls[0][2]["timeout"] == ai.TIMEOUTS[False]
    configure(user, aiModel=first)
    assert run(user, "ask", **ask).json()["result"] == answers
    assert calls[1][0] == first
    assert listing(user)["aiToday"]["used"] == 2
    usage = user.get(f"/api/ai/usage?kind=extension:{KEY}").json()
    assert usage["kinds"][f"extension:{KEY}"]["calls"] == 2


def test_decisions_reject_bad_input_before_spending_and_bad_answers_after(package, monkeypatch):
    user, _ = account("ext_decide_bad")
    connect(user)
    configure(user, grants={"ai": True})
    questions = [{"type": "predicate", "name": "test", "instructions": "Does the paper report a test?"}]

    monkeypatch.setattr(ai_client, "call_ai", lambda *args, **options: "provider text")
    for prompt, invalid in (([], questions), ("Title", []), ("Title", [{"type": "other"}])):
        assert run(user, "ask", prompt=prompt, questions=invalid).status_code == 400
    monkeypatch.setattr(ai, "MAX_PROMPT", 150)
    assert "too long" in run(user, "ask", prompt="x" * 125, questions=questions).json()["detail"]
    assert listing(user)["aiToday"]["used"] == 0
    assert run(user, "ask", prompt="Title", questions=questions).json()["detail"] == ai._SENTENCES["unreadable"]
    assert listing(user)["aiToday"]["used"] == 1


def test_decisions_only_connection_and_a_missing_decision_model(package, monkeypatch):
    user, owner = account("ext_decide_only")
    saved = user.post("/api/ai/providers", json={"protocol": "openai", "base_url": "https://test.example/v1",
                                                "models": "", "decision_models": "ranker"})
    assert saved.status_code == 200, saved.text
    provider = saved.json()["providers"][0]["id"]
    picked = f"{provider}:ranker"
    assert user.put("/api/ai/models/roles", json={"decision": picked}).status_code == 200
    configure(user, grants={"ai": True})

    def context():
        return ai.AI(package, store.get(owner, KEY), progress=jobs.no_progress, background=False, reads=False)

    def decide(request, entry, runtime, **options):
        return [{"type": "choice", "name": "topic", "choice": entry["model"]}]

    monkeypatch.setattr(ai, "decide", decide)
    questions = [{"type": "choice", "name": "topic", "instructions": "What is this about?",
                  "choices": [{"value": "ranker"}, {"value": "claude-one"}]}]
    asking = context()
    assert asking.decisions_available and not asking.available
    assert asking.decide("Title", questions)[0]["choice"] == "ranker"
    assert user.delete(f"/api/ai/providers/{provider}").status_code == 200
    first, _ = connect(user)
    assert not asking.decisions_available and asking.available
    with pytest.raises(ai.Error) as caught:
        asking.decide("Title", questions)
    assert caught.value.kind == "model_unavailable" and listing(user)["aiToday"]["used"] == 1
    configure(user, aiModel=first)
    assert context().decisions_available
    assert context().decide("Title", questions)[0]["choice"] == "claude-one"
    configure(user, grants={"ai": False})
    assert not context().decisions_available


def test_one_package_leaves_calls_for_the_chat(package):
    held = [ai._Place(("one", KEY), 0) for _ in range(ai.AT_ONCE)]
    for place in held:
        place.__enter__()
    with pytest.raises(ai.Error):
        ai._Place(("one", KEY), 0).__enter__()
    with ai._Place(("two", KEY), 0):
        pass
    for place in held:
        place.__exit__()
    assert not ai._open


def test_an_action_changes_its_own_settings(package):
    user, owner = account("ext_configure")
    revision = configure(user, settings={"theme": "x"})
    assert run(user, "follow", name="Ada").json()["result"] == ["Ada"]
    state = user.get(URL).json()
    assert state["settings"] == {"theme": "x", "checked": True, "follows": ["Ada"]}
    assert state["revision"] != revision
    # The old revision is over, so what still works on it stores nothing.
    with pytest.raises(jobs.Cancelled):
        runner.invoke(package, store.Account(owner, KEY, revision, 1), "keep", {"item": 1})


def test_saving_pieces_loses_nothing(package, monkeypatch):
    user, owner = account("ext_pieces")
    configure(user)
    clicked = []

    def slow(ctx, args):
        def add(old):
            if not clicked:     # somebody else writes between the read and the write
                clicked.append(1)
                runner.invoke(package, store.get(owner, KEY), "keep", {"item": "click"})
            return (old or []) + [args["item"]]
        ctx.save("list", add)
        ctx.notify("One is ready")
        if args.get("fail"):
            raise ValueError("Later part failed")
        return ctx.storage["list"]
    monkeypatch.setitem(package.server.actions, "keep", slow)
    assert run(user, "keep", item="a").json()["result"] == ["click", "a"]
    assert run(user, "keep", item="b", fail=True).status_code == 400
    assert user.get(URL + "/storage?name=list").json()["value"] == ["click", "a", "b"]


def test_an_answer_that_is_not_json_stores_nothing(package, monkeypatch):
    user, _ = account("ext_not_json")
    configure(user)
    monkeypatch.setitem(package.server.actions, "keep", lambda ctx, args: ctx.storage.update(a=1) or {1, 2})
    refused = run(user, "keep")
    assert refused.status_code == 400 and "must be JSON" in refused.json()["detail"]
    assert user.get(URL + "/storage").json()["entries"] == []


def test_a_used_up_allowance_does_not_count(package, model, monkeypatch):
    user, _ = account("ext_ai_allowance")
    connect(user)
    configure(user, grants={"ai": True})

    def used_up(conf):
        raise AllowanceExhausted(10, 10)
    monkeypatch.setattr(ai, "check_allowance", used_up)
    refused = run(user, "ask", prompt="Hi")
    assert refused.status_code == 400 and "used up" in refused.json()["detail"]
    assert listing(user)["aiToday"]["used"] == 0 and not model.calls


def test_saving_and_staging_do_not_mix(package):
    user, _ = account("ext_mixed")
    configure(user)
    assert "as well" in run(user, "mixed").json()["detail"]
    assert "as well" in run(user, "keep", item=1, mix="after").json()["detail"]
    assert user.get(URL + "/storage").json()["entries"][0]["key"] == "list"


def test_an_action_that_says_it_only_reads_is_held_to_it(package, model):
    user, _ = account("ext_reads")
    connect(user)
    configure(user, grants={"ai": True})
    assert run(user, "sneak").json() == {"result": 0}
    for how in ("storage", "discard", "save", "configure", "notify", "dismiss", "ai", "decide"):
        refused = run(user, "sneak", how=how)
        assert refused.status_code == 400 and "changes nothing" in refused.json()["detail"], how
    assert user.get(URL + "/storage").json()["entries"] == [] and not model.calls


def test_an_action_for_somebody_who_waits(package, monkeypatch):
    user, owner = account("ext_call")
    configure(user)
    who = store.get(owner, KEY)
    keep, build = package.action("keep"), package.action("build")
    go = threading.Event()

    def call(action, args, stopped=lambda: False, **options):
        return runner.call(package, who, action, args, stopped=stopped, **options)
    assert call(keep, {"item": 1}) == {"result": [1]}

    def wait(ctx, args):
        while not go.wait(0.02):
            ctx.progress()
        return {"found": args.get("n")}
    monkeypatch.setitem(package.server.actions, "build", wait)
    late = call(build, {}, timeout=0.2)
    assert late["running"]
    # The same request again joins the job. Stopping this one leaves it.
    with pytest.raises(ValueError):
        call(build, {}, stopped=lambda: True)
    assert not jobs.get(late["job"])["stopping"]
    with pytest.raises(ValueError, match="Another action"):
        call(build, {"n": 1})
    go.set()
    assert jobs.wait(late["job"])["state"] == "done"
    assert call(build, {"n": 2})["result"] == {"found": 2}
    go.clear()
    with pytest.raises(ValueError, match="stopped"):
        call(build, {"n": 3}, stopped=lambda: True)
    assert jobs.wait(jobs.latest(owner, store.KIND, KEY)["id"])["state"] == "cancelled"

    # A package that ends the process ends its action only.
    for error in (SystemExit, asyncio.CancelledError):
        def leave(ctx, args):
            raise error
        monkeypatch.setitem(package.server.actions, "build", leave)
        with pytest.raises(ValueError, match="unexpectedly"):
            call(build, {"n": 4})
        assert jobs.latest(owner, store.KIND, KEY)["state"] == "failed"

    # Stopped while it worked: an interactive action stores nothing after it.
    def staged(ctx, args):
        ctx.storage["late"] = 1
        stop.set()

    def saving(ctx, args):
        ctx.save("early", lambda old: 1)
        stop.set()
        ctx.save("late", lambda old: 1)

    def merging(ctx, args):
        ctx.save("late", lambda old: stop.set() or 1)
    for action in (staged, saving, merging):
        stop = threading.Event()
        monkeypatch.setitem(package.server.actions, "keep", action)
        with pytest.raises(ValueError, match="stopped"):
            call(keep, {}, stopped=stop.is_set)
        assert "late" not in store.Storage(store.get(owner, KEY))
    assert store.Storage(store.get(owner, KEY))["early"] == 1


def test_migration_adds_permissions_and_keeps_accounts():
    import sqlite3
    with sqlite3.connect(":memory:") as conn, sqlite3.connect(":memory:") as fresh:
        for statement in migrations.EXTENSION_SCHEMA_78:
            conn.execute(statement)
        conn.execute("INSERT INTO extension_accounts VALUES ('one', 'tools', 'rev', 1, '{\"a\": 1}', 'UTC', 7)")
        migrations._v79_extension_permissions(conn)
        migrations._v79_extension_permissions(conn)
        assert store.Account(*conn.execute(f"SELECT {store.FIELDS} FROM extension_accounts").fetchone()) == \
            store.Account("one", "tools", "rev", 1, '{"a": 1}', "UTC", 7)
        for statement in EXTENSION_SCHEMA:
            fresh.execute(statement)
        columns = "PRAGMA table_info(extension_accounts)"
        assert conn.execute(columns).fetchall() == fresh.execute(columns).fetchall()
