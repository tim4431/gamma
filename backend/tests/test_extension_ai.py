"""What an extension may do for a person beyond its own storage: ask their
AI with their permission, change its settings, and answer the chat."""

import asyncio
import base64
import io
import json
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone

import pytest
from PIL import Image

from ai_fixtures import FakeResp
from gamma import ai_catalog, ai_client, ai_decisions, ai_settings, ai_usage, extensions, hosted, jobs, migrations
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
    # The fake model reports 5 in and 2 out, at no price.
    assert listing(user)["aiToday"] == {"used": 1, "input": 5, "output": 2, "cost": None, "unpriced": 1}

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
    with pytest.raises(jobs.Cancelled) as asked:
        asking.text("Hi")
    with pytest.raises(jobs.Cancelled) as counted:
        ai._count(before, package)
    # The row says why it stopped, as the runner's own refusals do.
    assert asked.value.cause == counted.value.cause == "settings"
    assert str(asked.value) == store.ENDED["settings"]
    assert not model.calls and not asking.available


def test_requests_are_counted_by_day_with_no_cap(package, model):
    user, owner = account("ext_ai_count")
    connect(user)
    configure(user, grants={"ai": True})

    def spent(day, calls):
        with connect_users_db() as conn:
            conn.execute("UPDATE extension_accounts SET ai_day = ?, ai_calls = ? WHERE user_id = ?", (day, calls, owner))
    # Far past the 200 a day of the servers before API 2.5.0, nothing is refused.
    spent(ai._day(), 100_000)
    assert run(user, "ask", prompt="Hi", quiet=True).json()["result"] == "An answer"
    assert run(user, "ask", prompt="Hi").json()["result"] == "An answer"
    ai._count(store.get(owner, KEY), package)
    assert listing(user)["aiToday"]["used"] == 100_003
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
    # Gamma sets no length of its own: the provider says when it is too long.
    model.stop = "end_turn"
    assert run(user, "ask", prompt="x" * 300_000).json()["result"] == "Half an ans"
    assert len(model.calls[-1]["prompt"]) == 300_000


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
    for prompt, invalid in (([], questions), ("Title", []), ("Title", [{"type": "other"}]), ({}, questions)):
        assert run(user, "ask", prompt=prompt, questions=invalid).status_code == 400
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
    # Another call waits its turn in the package's line, even the same
    # request: each is its own. Stopping one that waits leaves the running one.
    with pytest.raises(ValueError, match="stopped"):
        call(build, {}, stopped=lambda: True)
    assert not jobs.get(late["job"])["stopping"]
    waiting = call(build, {"n": 1}, timeout=0.2)
    assert waiting["running"] and jobs.get(waiting["job"])["state"] == "queued"
    go.set()
    assert jobs.wait(late["job"])["state"] == "done"
    assert jobs.wait(waiting["job"])["state"] == "done"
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


# --- AI details (API 2.6.0): limits, status, usage, pictures -------------------

def asking(package, owner, background=False):
    return ai.AI(package, store.get(owner, KEY), progress=jobs.no_progress, background=background, reads=False)


def listed(monkeypatch, owner, pick, **facts):
    """The connection's model listing as the catalog would have cached it:
    ``facts`` by listing field (windows, images, prices) for the model of
    ``pick``. Nothing is fetched while it is fresh."""
    provider, name = pick.split(":", 1)
    conf = ai_settings.ai_runtime(owner)["providers"][provider]
    entry = {**{field: {} for field in ai_catalog._LISTED}, "until": time.time() + 3600}
    entry.update({field: {name: value} for field, value in facts.items()})
    monkeypatch.setitem(ai_catalog._listings, f"{provider}|{conf['base_url']}", entry)


def picture(width, height, kind="PNG"):
    out = io.BytesIO()
    Image.new("RGB", (width, height), (200, 30, 30)).save(out, kind)
    return out.getvalue()


def data_url(data, media="image/png"):
    return f"data:{media};base64," + base64.b64encode(data).decode()


def side(url):
    with Image.open(io.BytesIO(base64.b64decode(url.split(",", 1)[1]))) as opened:
        return max(opened.size)


PREDICATE = [{"type": "predicate", "name": "figure", "instructions": "Is this a figure?"}]


def test_decision_input_is_checked_with_a_sentence_that_names_the_place(package, monkeypatch):
    user, owner = account("ext_ai_invalid")
    connect(user)
    configure(user, grants={"ai": True})
    sent = []
    monkeypatch.setattr(ai, "decide", lambda request, entry, runtime, **options: sent.append(request) or [])
    fit = {"type": "choice", "name": "fit", "instructions": "Fit?", "choices": [{"value": str(i)} for i in range(256)]}
    for given, questions, sentence in (
            ("Title", PREDICATE * 401, "Decision request: at most 400 questions."),
            ("Title", PREDICATE[:1] + [{**PREDICATE[0], "name": "b"}, fit], "Decision question 3 ('fit'): at most 255 choices."),
            ("Title", [{"type": "predicate", "name": "x"}], "Decision question 1 ('x'): 'instructions' is missing."),
            ("Title", [{"type": "guess", "instructions": "?"}], "its type must be 'predicate', 'choice' or 'score'"),
            ("  ", PREDICATE, "Decision input: needs some text."),
            ([{"role": "assistant", "content": [{"type": "input_text", "text": "Hi"}]}], PREDICATE,
             "Only user messages take a list of input parts."),
            ([{"role": "user", "content": [{"type": "input_text", "text": "Hi"}, {"type": "input_json", "data": 5}]}],
             PREDICATE, "Decision input message 1, part 2, data:"),
    ):
        with pytest.raises(ai.Error) as caught:
            asking(package, owner).decide(given, questions)
        assert caught.value.kind == "invalid" and sentence in str(caught.value), str(caught.value)
    assert not sent and listing(user)["aiToday"]["used"] == 0
    # Labels and text have the protocol's own room, far past the 1,024 and
    # 200,000 characters of API 2.5.0.
    long = [{"type": "choice", "name": "n" * 5000, "instructions": "i" * 300_000,
             "choices": [{"value": "v" * 5000}, {"value": "w", "description": "d" * 300_000}]}]
    asking(package, owner).decide("x" * 300_000, long)
    assert sent[-1].questions[0].name == "n" * 5000 and listing(user)["aiToday"]["used"] == 1


def test_pictures_reach_the_chat_model_scaled_unless_original(package, monkeypatch):
    user, owner = account("ext_ai_pictures")
    first, _ = connect(user)
    configure(user, grants={"ai": True})
    listed(monkeypatch, owner, first, images=True)
    calls = []

    def call(messages, system, entry, runtime, images=(), **options):
        calls.append([url for url in images])
        return json.dumps({"answers": [{"type": "predicate", "name": "figure", "probability": 0.5}]})
    monkeypatch.setattr(ai_client, "call_ai", call)
    wide, small = picture(3000, 200), picture(40, 30)
    given = [{"role": "user", "content": [
        {"type": "input_text", "text": "Figure 1"}, {"type": "input_json", "data": {"caption": "A laser"}},
        {"type": "input_image", "image_url": data_url(wide)},
        {"type": "input_image", "image_url": data_url(wide), "detail": "original"},
        {"type": "input_image", "image_url": data_url(small, "image/png")}]}]
    assert asking(package, owner).decide(given, PREDICATE)[0]["probability"] == 0.5
    (scaled, original, kept), = calls
    assert scaled[0] in ("image/jpeg", "image/png") and side(f"data:{scaled[0]};base64,{scaled[1]}") == 1568
    assert original == ("image/png", data_url(wide).split(",", 1)[1])
    assert side(f"data:{kept[0]};base64,{kept[1]}") == 40
    assert given[0]["content"][2]["image_url"] == data_url(wide)     # the package's own list is left as it was


def test_pictures_reach_a_native_decision_model_scaled(package, monkeypatch):
    user, owner = account("ext_ai_native_pictures")
    saved = user.post("/api/ai/providers", json={"protocol": "openai", "api_key": "sk-native-1234",
                                                "models": "gpt-6-luna"})
    pick = f"{saved.json()['providers'][0]['id']}:gpt-6-luna"
    configure(user, grants={"ai": True})
    listed(monkeypatch, owner, pick, images=True)
    bodies = []

    def send(request, timeout=None):
        bodies.append(json.loads(request.data))
        return io.BytesIO(json.dumps({"answers": [{"type": "predicate", "name": "figure", "probability": 1}],
                                      "usage": {"input_tokens": 1000, "output_tokens": 0}}).encode())
    monkeypatch.setattr(urllib.request, "urlopen", send)
    wide = data_url(picture(2400, 600))
    parts = [{"type": "input_image", "image_url": wide, "detail": "high"},
             {"type": "input_image", "image_url": wide, "detail": "original"}]
    run_ai = asking(package, owner)
    assert run_ai.decide([{"role": "user", "content": parts}], PREDICATE)[0]["probability"] == 1
    (body,) = bodies
    scaled, original = body["input"][0]["content"]
    assert side(scaled["image_url"]) == 1568 and scaled["detail"] == "high"
    assert original == parts[1]
    # A native decision is priced at the decision tariff: $0.10 per 1M input tokens.
    assert run_ai.usage == {"requests": 1, "input": 1000, "output": 0, "cost": pytest.approx(0.0001), "unpriced": 0}


def test_a_pictures_size_is_checked_as_it_is_sent(package, monkeypatch):
    user, owner = account("ext_ai_large_pictures")
    first, _ = connect(user)
    configure(user, grants={"ai": True})
    listed(monkeypatch, owner, first, images=True)
    sent = []
    monkeypatch.setattr(ai, "decide", lambda request, entry, runtime, **options: sent.append(request) or [])
    out = io.BytesIO()
    Image.new("RGB", (1800, 1500), (200, 30, 30)).save(out, "PNG", compress_level=0)
    photo = data_url(out.getvalue())
    assert len(photo) > ai_decisions.IMAGE_CHARS and 2 * len(photo) > ai_decisions.REQUEST_CHARS
    # Past both of /api/ai/decisions' bounds as given, two photos go: scaled, they are small.
    asking(package, owner).decide([{"role": "user", "content": [{"type": "input_image", "image_url": photo}] * 2}],
                                  PREDICATE)
    assert [side(part.image_url) for part in sent[-1].input[0].content] == [1568, 1568]
    # Sent as it is, one is too large, and nothing is counted.
    with pytest.raises(ai.Error) as caught:
        asking(package, owner).decide([{"role": "user", "content": [
            {"type": "input_text", "text": "Figure 1"},
            {"type": "input_image", "image_url": photo, "detail": "original"}]}], PREDICATE)
    assert caught.value.kind == "invalid", caught.value
    assert str(caught.value).startswith("Decision input message 1, part 2") and "10,000,000 characters" in str(caught.value)
    assert len(sent) == 1 and listing(user)["aiToday"]["used"] == 1


def test_pictures_that_cannot_be_sent_are_refused_before_anything_counts(package, model, monkeypatch):
    user, owner = account("ext_ai_bad_pictures")
    first, _ = connect(user)
    configure(user, grants={"ai": True})
    listed(monkeypatch, owner, first, images=True)
    jpeg = picture(20, 20, "JPEG")
    for url in (data_url(jpeg, "image/png"),                          # a JPEG that says it is a PNG
                data_url(b"\x89PNG\r\n\x1a\n" + b"not a picture" * 10)):    # a PNG's signature and nothing after
        with pytest.raises(ai.Error) as caught:
            asking(package, owner).decide([{"role": "user", "content": [{"type": "input_image", "image_url": url}]}],
                                          PREDICATE)
        assert caught.value.kind == "invalid" and "Decision input message 1, part 1" in str(caught.value)
    # A model that reads no pictures is told apart from one nobody knows about.
    listed(monkeypatch, owner, first, images=False)
    assert asking(package, owner).status("decision")["model"]["images"] is False
    with pytest.raises(ai.Error) as caught:
        asking(package, owner).decide([{"role": "user", "content": [{"type": "input_image",
                                                                    "image_url": data_url(jpeg, "image/jpeg")}]}],
                                      PREDICATE)
    assert caught.value.kind == "images" and "doesn't read pictures" in str(caught.value)
    assert listing(user)["aiToday"]["used"] == 0 and not model.calls


def test_usage_sums_a_runs_concurrent_requests(package, monkeypatch):
    user, owner = account("ext_ai_usage")
    first, _ = connect(user)
    configure(user, grants={"ai": True})
    listed(monkeypatch, owner, first, prices={"input": 1.0, "output": 2.0})
    both = threading.Barrier(2, timeout=5)

    def call(messages, system, entry, runtime, **options):
        both.wait()     # the two requests are open at once
        options["on_usage"]({"input": 5, "output": 2})
        return "An answer"
    monkeypatch.setattr(ai, "call_ai", call)
    run_ai = asking(package, owner)
    assert run_ai.usage == {"requests": 0, "input": 0, "output": 0, "cost": None, "unpriced": 0}
    threads = [threading.Thread(target=run_ai.text, args=("Hi",)) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(10)
    assert run_ai.usage == {"requests": 2, "input": 10, "output": 4, "cost": pytest.approx(1.8e-05), "unpriced": 0}
    assert run_ai.today == {"requests": 2, "input": 10, "output": 4, "cost": pytest.approx(1.8e-05), "unpriced": 0}
    run_ai.usage["requests"] = 99     # a copy
    assert run_ai.usage["requests"] == 2
    # Another run starts from nothing; a run's usage needs the permission as it is now.
    assert asking(package, owner).usage["requests"] == 0
    configure(user, grants={"ai": False})
    for name in ("usage", "today"):
        with pytest.raises(ai.Error) as caught:
            getattr(run_ai, name)
        assert caught.value.kind == "permission"


def test_a_subscription_has_tokens_and_no_cost(package, monkeypatch):
    user, owner = account("ext_ai_subscription")
    ai_settings.save_provider_entries(owner, [{"protocol": "chatgpt", "id": "mine", "models": "gpt-sub",
                                               "oauth": {"access_token": "fake", "expires_at": time.time() + 86400}}])
    configure(user, grants={"ai": True})

    def call(messages, system, entry, runtime, **options):
        options["on_usage"]({"input": 7, "output": 3})
        return "An answer"
    monkeypatch.setattr(ai, "call_ai", call)
    run_ai = asking(package, owner)
    run_ai.text("Hi")
    # Nothing is spent per token, so nothing is unpriced (ai_usage.unpriced).
    assert run_ai.usage == {"requests": 1, "input": 7, "output": 3, "cost": None, "unpriced": 0}
    # The ChatGPT backend takes no reply cap, so Gamma names none.
    assert run_ai.status("chat")["model"]["reply"] is None


def test_today_counts_this_package_only_and_needs_the_permission(package, model):
    user, owner = account("ext_ai_today")
    connect(user)
    configure(user, grants={"ai": True})
    run(user, "ask", prompt="Hi")
    for kind, cost in ((ai_usage.EXTENSION + KEY, 0.5), ("chat", 1.0), (ai_usage.EXTENSION + "other.pkg", 2.0)):
        ai_usage.record(owner, kind, "p", "P", "m", {"input": 100, "output": 10}, "api", cost)
    yesterday = (datetime.now(timezone.utc) - timedelta(days=1)).strftime("%Y-%m-%dT23:59:59.000000Z")
    with connect_users_db() as conn:
        conn.execute("INSERT INTO ai_usage (user_id, at, kind, provider_id, provider_name, model, input, output, "
                     "cache_read, cache_write, billing, cost) VALUES (?, ?, ?, 'p', 'P', 'm', 1000, 0, 0, 0, 'api', 9)",
                     (owner, yesterday, ai_usage.EXTENSION + KEY))
    # The fake model's own report (5 in, 2 out) has no price: one request unpriced.
    expected = {"requests": 1, "input": 105, "output": 12, "cost": 0.5, "unpriced": 1}
    assert asking(package, owner).today == expected
    # What Options → Permissions and the page read.
    assert listing(user)["aiToday"] == {"used": 1, "input": 105, "output": 12, "cost": 0.5, "unpriced": 1}
    assert user.get(URL).json()["ai"]["today"] == expected
    configure(user, grants={"ai": False})
    state = ai.page_state(store.get(owner, KEY), package)
    assert state["today"] is None and user.get(URL).json()["ai"] == state
    assert all(state[task] == {"ready": False, "why": "permission", "message": ai._SENTENCES["permission"],
                               "model": None} for task in ("chat", "decision"))


def test_today_counts_unpriced_calls_as_the_usage_pane_does(package):
    user, owner = account("ext_ai_unpriced")
    configure(user, grants={"ai": True})
    # Only a call paid per token without a price is unpriced: a subscription,
    # shared or local call spends nothing per token.
    for billing, cost in (("api", 0.25), ("api", None), ("subscription", None), ("shared", None), ("local", None)):
        ai_usage.record(owner, ai_usage.EXTENSION + KEY, "p", "P", "m", {"input": 1, "output": 1}, billing, cost)
    pane = ai_usage.summary(owner)["kinds"][ai_usage.EXTENSION + KEY]
    day = asking(package, owner).today
    assert (day["cost"], day["unpriced"]) == (pane["cost"], pane["unpriced_calls"]) == (0.25, 1)


def test_status_says_why_a_task_cannot_run(package, monkeypatch):
    user, owner = account("ext_ai_status")
    configure(user, grants={"ai": True})
    state = ai.page_state(store.get(owner, KEY), package)
    assert state["chat"]["why"] == state["decision"]["why"] == "not_configured"
    assert state["chat"]["message"] == "Set up an AI model in Settings → AI first." and state["chat"]["model"] is None

    first, second = connect(user)
    listed(monkeypatch, owner, first, windows=200_000, images=True)
    ready = asking(package, owner).status("chat")
    assert ready == {"ready": True, "why": "", "message": "", "model": {
        "label": "claude-one", "provider": "Anthropic Messages API", "mode": "chat", "images": True, "context": 200_000,
        "reply": 8192}}
    assert asking(package, owner).available and asking(package, owner).decisions_available
    with pytest.raises(ValueError):
        asking(package, owner).status("translate")
    reads = ai.AI(package, store.get(owner, KEY), progress=jobs.no_progress, background=False, reads=True)
    assert reads.status("chat")["why"] == "changes_nothing" and not reads.available

    # A decision pick no longer offered is never replaced by another model.
    assert user.put("/api/ai/models/roles", json={"decision": second}).status_code == 200
    with connect_users_db() as conn:
        conn.execute("UPDATE extension_accounts SET ai_model = '' WHERE user_id = ?", (owner,))
    def unpick(entries):
        for entry in entries:
            entry["models"] = "claude-one"
    ai_settings.update_provider_entries(owner, unpick)
    assert asking(package, owner).status("decision")["why"] == "model_unavailable"
    assert asking(package, owner).status("chat")["ready"]

    monkeypatch.setattr(hosted, "read_only", lambda: "This server is read-only.")
    assert asking(package, owner).status("chat") == {"ready": False, "why": "read_only",
                                                     "message": "This server is read-only.", "model": None}


def test_a_used_up_shared_allowance_leaves_an_own_key_ready(package, monkeypatch):
    user, owner = account("ext_ai_shared")
    first, _ = connect(user)
    shared = {"id": "server:lab", "protocol": "openai", "api_key": "shared-secret-key",
              "base_url": "https://lab.test/v1", "models": "lab-model"}
    monkeypatch.setattr(ai_settings, "shared_access", lambda user_id: ([shared], 1000))
    monkeypatch.setattr(ai_usage, "shared_used", lambda user_id: 1000)
    assert user.put("/api/ai/models/roles", json={"chat": "server:lab:lab-model"}).status_code == 200
    configure(user, grants={"ai": True})
    state = ai.page_state(store.get(owner, KEY), package)
    assert state["chat"]["why"] == "allowance" and state["chat"]["model"]["label"] == "lab-model"
    view = json.dumps(state)
    for secret in ("shared-secret-key", "sk-ant-key-5678", "lab.test", "api.anthropic.com", "1000", "server:lab"):
        assert secret not in view, secret
    with pytest.raises(ai.Error) as caught:
        asking(package, owner).text("Hi")
    assert str(caught.value) == ai._SENTENCES["allowance"] and listing(user)["aiToday"]["used"] == 0
    # The extension's own model is on the person's own key.
    configure(user, aiModel=first)
    assert ai.page_state(store.get(owner, KEY), package)["chat"]["ready"]


def test_a_native_decision_model_names_no_reply_cap(package):
    user, owner = account("ext_ai_native")
    saved = user.post("/api/ai/providers", json={"protocol": "openai", "api_key": "sk-native-5678",
                                                "models": "writer, gpt-6-luna"})
    provider = saved.json()["providers"][0]["id"]
    assert user.put("/api/ai/models/roles", json={"decision": f"{provider}:gpt-6-luna"}).status_code == 200
    configure(user, grants={"ai": True})
    state = ai.page_state(store.get(owner, KEY), package)
    assert state["decision"]["model"]["mode"] == "native" and state["decision"]["model"]["reply"] is None
    assert state["chat"]["model"]["label"] == "writer" and state["chat"]["model"]["reply"] == 8192


def test_a_view_with_a_cold_catalog_waits_for_nothing(package, monkeypatch):
    user, owner = account("ext_ai_cold")
    saved = user.post("/api/ai/providers", json={"protocol": "openai", "api_key": "sk-deep-1234",
                                                "base_url": "https://api.deepseek.com", "models": "deepseek-chat"})
    assert saved.status_code == 200, saved.text
    configure(user, grants={"ai": True})
    started = []
    monkeypatch.setattr(ai_catalog, "_listings", {})
    monkeypatch.setattr(ai_catalog, "_models_dev", {"index": None, "prices": None, "until": 0.0})
    monkeypatch.setattr(ai_catalog, "_background", lambda key, run: started.append(key) or threading.Event())
    options = ai_catalog.server_options.get
    monkeypatch.setattr(ai_catalog.server_options, "get", lambda name: True if name == "model_catalog" else options(name))
    model = ai.page_state(store.get(owner, KEY), package)["chat"]["model"]
    # Unknown, not "no": the service's cap depends on models.dev, which the
    # view starts fetching for the next one (as Settings does) and doesn't wait for.
    assert (model["images"], model["context"], model["reply"]) == (None, None, None)
    assert user.get(URL).json()["ai"]["chat"]["model"] == model
    assert "models.dev" in started


@pytest.mark.parametrize("streamed", [False, True])
@pytest.mark.parametrize("text", ["", "Half an ans"])
def test_an_answer_cut_off_at_the_reply_cap_says_so(package, monkeypatch, streamed, text):
    user, owner = account(f"ext_ai_cut_{int(streamed)}_{len(text)}")
    if streamed:     # the ChatGPT sign-in's Responses stream
        ai_settings.save_provider_entries(owner, [{"protocol": "chatgpt", "id": "mine", "models": "gpt-sub",
                                                   "oauth": {"access_token": "fake", "expires_at": time.time() + 86400}}])
    else:
        connect(user)
    configure(user, grants={"ai": True})

    def send(request, timeout=None):
        if streamed:
            return FakeResp([{"type": "response.output_text.delta", "delta": text}] * bool(text) + [
                {"type": "response.incomplete", "response": {"status": "incomplete", "usage": {"input_tokens": 3}}}])
        return io.BytesIO(json.dumps({"content": [{"type": "text", "text": text}] if text else [],
                                      "stop_reason": "max_tokens", "usage": {"input_tokens": 3}}).encode())
    monkeypatch.setattr(urllib.request, "urlopen", send)
    for ask in (lambda: asking(package, owner).text("Hi"), lambda: asking(package, owner).decide("Title", PREDICATE)):
        with pytest.raises(ai.Error) as caught:
            ask()
        assert caught.value.kind == "cut_off", caught.value


def test_a_background_request_is_repeated_only_when_it_was_not_sent(package, model):
    user, owner = account("ext_ai_repeat")
    connect(user)
    configure(user, grants={"ai": True})
    model.answers = [TimeoutError("timed out waiting for the answer"), "Later"]
    job = jobs.wait(run(user, "build", prompt="Hi").json()["job"])
    assert job["state"] == "failed" and len(model.calls) == 1
    model.answers = [urllib.error.URLError(ConnectionRefusedError("refused")), "Later"]
    job = jobs.wait(run(user, "build", prompt="Hi").json()["job"])
    assert job["state"] == "done" and len(model.calls) == 3
