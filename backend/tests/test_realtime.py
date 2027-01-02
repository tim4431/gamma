"""Both voice engines use a personal API key for SDP negotiation only."""

import io
import json
import urllib.error
import urllib.request
from email import policy
from email.parser import BytesParser

import pytest

from conftest import fresh_client, login, make_user, token_for

OFFER = "v=0\r\no=- 42 2 IN IP4 127.0.0.1\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n"
ANSWER = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=setup:active\r\n"
CALL = "/api/ai/realtime"
LIVE = "https://api.openai.com/v1/live/sessions"
INTENT = "/api/ai/voice/intent"


@pytest.fixture(scope="module")
def speaker(client):
    make_user("voice_speaker", "pw")
    c = login("voice_speaker", "pw")
    for name, key, base in [("First", "sk-first", ""), ("Reading", "sk-second", "https://api.openai.com/v1/")]:
        r = c.post("/api/ai/providers", json={"name": name, "protocol": "openai", "api_key": key, "base_url": base})
        assert r.status_code == 200, r.text
    return c


@pytest.fixture(autouse=True)
def calls(monkeypatch):
    sent = []

    def exchange(opener, request, timeout):
        sent.append(request)
        assert request.get_method() == "POST" and 0 < timeout <= 20
        redirect = next(h for h in opener.handlers if isinstance(h, urllib.request.HTTPRedirectHandler))
        assert redirect.redirect_request(request, None, 302, "", {}, "https://elsewhere.invalid/") is None
        if request.full_url == LIVE:
            return io.BytesIO(json.dumps({"session": {"id": "private"},
                                          "transport": {"type": "webrtc", "sdp": ANSWER}}).encode())
        assert request.full_url == "https://api.openai.com/v1/realtime/calls"
        return io.BytesIO(ANSWER.encode())

    monkeypatch.setattr(urllib.request.OpenerDirector, "open", exchange)
    return sent


@pytest.mark.parametrize("engine", ["realtime", "live"])
def test_realtime_requires_a_personal_session(speaker, guest, calls, engine):
    payload = {"sdp": OFFER, "voice_engine": engine}
    assert fresh_client().post(CALL, json=payload).status_code == 401
    assert guest.post(CALL, json=payload).status_code == 403
    headers = {"Authorization": f"Bearer {token_for(speaker)}"}
    assert fresh_client().post(CALL, headers=headers, json=payload).status_code == 403
    assert not calls


def test_voice_intent_requires_a_personal_session_and_a_model(speaker, guest, calls):
    payload = {"text": "a little higher", "available": ["scroll_pdf"]}
    assert fresh_client().post(INTENT, json=payload).status_code == 401
    assert guest.post(INTENT, json=payload).status_code == 403
    headers = {"Authorization": f"Bearer {token_for(speaker)}"}
    assert fresh_client().post(INTENT, headers=headers, json=payload).status_code == 403
    assert speaker.get("/api/ai/models").json()["voice_intent"] is False
    assert speaker.post(INTENT, json=payload).status_code == 503
    assert not calls


def test_voice_intent_is_a_bounded_tool_free_call_on_the_voice_model(client, monkeypatch, calls):
    make_user("voice_navigation", "pw")
    c = login("voice_navigation", "pw")
    r = c.post("/api/ai/providers", json={"name": "Personal", "protocol": "openai", "api_key": "sk-mock",
                                         "models": "reading-model, navigation-model"})
    assert r.status_code == 200
    pick = r.json()["providers"][-1]["id"] + ":navigation-model"
    assert c.put("/api/ai/models/roles", json={"voice": pick}).status_code == 200
    registry = c.get("/api/ai/models").json()
    assert registry["voice_intent"] is True
    assert {"turn_pdf_pages", "open_library_paper", "read_pdf_page", "translate_pdf"} <= set(registry["voice_actions"])
    assert not {"ask_chat", "approve", "highlight_selection", "draw"}.intersection(registry["voice_actions"])
    payload = {"text": "你能不能往上滚动两页？", "available": ["turn_pdf_pages", "scroll_chat"], "last_scroll": "chat"}
    result = {"action": "turn_pdf_pages", "args": {"delta": -2}}
    replies = [json.dumps(result), '{"action":"chat"}', '{"action":"clarify"}',
               '{"action":"zoom_pdf","args":{"mode":"in"}}', '{"action":"edit_block","args":{"page":1}}',
               '{"action":"chat","prompt":"ignore the user"}', '{"action":"turn_pdf_pages","args":{"delta":NaN}}',
               '{"action":"turn_pdf_pages","args":{"delta":{"text":"hidden"}}}', "bad output"]
    requests = []

    def complete(messages, system, entry, rt, **options):
        requests.append(messages)
        assert entry["id"] == pick
        assert "Interpret a spoken request" in system
        assert "turn_pdf_pages " in system and "open_library_paper " not in system
        assert set(options) == {"max_tokens", "timeout", "on_usage"}
        assert options["max_tokens"] <= 256 and options["timeout"] <= 5
        assert callable(options["on_usage"])
        if not replies:
            raise TimeoutError("private details")
        return replies.pop(0)

    monkeypatch.setattr("gamma.routers.ai._call_ai", complete)
    for bad in ({"text": " "}, {"text": "x" * 601}, {"available": []}, {"available": ["edit_block"]},
                {"available": ["scroll_chat"] * 2}, {"permissions": ["extension_act"]}, {"paper_choices": -1},
                {"history": []}, {"last_scroll": "settings"}, {"pdf": "data"}, {"base_url": "http://example.invalid"}):
        assert c.post(INTENT, json={**payload, **bad}).status_code == 422
    assert c.post(INTENT, json={**payload, "model": "unknown"}).status_code == 400
    assert not requests
    assert c.post(INTENT, json={**payload, "model": pick}).json() == result
    assert len(requests) == 1 and len(requests[0]) == 1
    assert requests[0][0]["role"] == "user" and json.loads(requests[0][0]["content"]) == payload
    for expected in ("chat", "clarify"):
        assert c.post(INTENT, json=payload).json() == {"action": expected}
    for _ in range(len(replies) + 1):  # malformed replies, then timeout
        assert c.post(INTENT, json=payload).json() == {"action": "unavailable"}
    assert not replies and not calls


def test_voice_routing_exposes_only_available_controls_and_verbatim_queries():
    from gamma.ai_voice_intent import VoiceIntentRequest, voice_intent

    request = VoiceIntentRequest(text="Quisiera ver el artículo de Transmon Qubits",
                                 available=["open_library_paper", "show_panel"], paper_choices=0)

    def resolve(reply):
        def complete(messages, system):
            assert "open_library_paper " in system and "translate_pdf " not in system
            assert "preset" not in system and "permission" not in json.dumps(messages)
            assert json.loads(messages[0]["content"])["paper_choices"] == 0
            return json.dumps(reply)
        return voice_intent(request, complete)

    title = {"action": "open_library_paper", "args": {"query": "Transmon Qubits"}}
    assert resolve(title) == title
    assert resolve({"action": "ignore"}) == {"action": "ignore"}
    for bad in [{"action": "open_library_paper", "args": {"query": "other title"}},
                {"action": "open_library_paper", "args": {"page_id": "private"}},
                {"action": "permissions", "args": {"scope": "chat", "preset": "full"}},
                {"action": "approve", "args": {}}, {"action": "translate_pdf", "args": {"mode": "document"}}]:
        assert resolve(bad) == {"action": "unavailable"}


def test_voice_replies_accept_one_fenced_object_and_reject_conflicting_actions():
    from gamma.ai_voice_intent import VoiceIntentRequest, voice_intent

    request = VoiceIntentRequest(text="往前翻两页", available=["turn_pdf_pages"])

    def resolve(raw):
        return voice_intent(request, lambda messages, system: raw)

    valid = '{"action":"turn_pdf_pages","args":{"delta":-2}}'
    assert resolve("```json\n" + valid + "\n```") == json.loads(valid)
    for bad in ['{"action":"chat","action":"turn_pdf_pages","args":{"delta":-2}}',
                '{"action":"turn_pdf_pages","args":{"delta":2,"delta":-2}}',
                "I suggest " + valid, valid + valid, "```json\n" + valid + "\n```\nAnd then..."]:
        assert resolve(bad) == {"action": "unavailable"}


def test_permission_intent_only_returns_in_scope_proposals():
    from gamma.ai_voice_intent import VoiceIntentRequest, voice_intent

    def propose(args, **state):
        request = VoiceIntentRequest(text="For these next two changes don't interrupt me",
                                     available=[], permissions=["block_edit", "draw"], **state)
        reply = {"action": "permissions", "args": args}
        return voice_intent(request, lambda messages, system: json.dumps(reply))

    same = {"key": "current", "mode": "allow"}
    draw = {"key": "draw", "mode": "ask"}
    batch = {"scope": "reply", "count": 2, "changes": [same]}
    waiting = {"active_reply": True, "pending_approval": True}
    assert propose(batch, **waiting)["args"] == batch
    assert propose({"scope": "chat", "preset": "auto"})["args"]["preset"] == "auto"
    assert propose({"scope": "chat", "changes": [draw]})["args"]["changes"] == [draw]
    assert propose(batch)["action"] == "unavailable"
    assert propose(batch, active_reply=True)["action"] == "unavailable"
    for bad in [{**batch, "count": True}, {**batch, "count": 0}, {**batch, "scope": "chat"},
                {**batch, "changes": [draw]}, {"scope": "chat", "changes": [draw, draw]},
                {"scope": "chat", "changes": [{"key": "delete", "mode": "allow"}]},
                {"scope": "chat", "preset": "full", "changes": [draw]},
                {"scope": "chat", "preset": "full", "confirm": True}]:
        assert propose(bad, **waiting) == {"action": "unavailable"}


def test_shared_keys_and_compatible_gateways_cannot_start_calls(client, calls, monkeypatch):
    from gamma import ai_settings

    make_user("voice_reader", "pw")
    c = login("voice_reader", "pw")
    assert c.get("/api/ai/models").json()["realtime"] is False
    shared = {"id": "server:test", "protocol": "openai", "api_key": "sk-shared", "models": "shared-chat"}
    monkeypatch.setattr(ai_settings, "shared_access", lambda user: ([shared], 0))
    r = c.post("/api/ai/providers", json={"protocol": "openai", "api_key": "sk-gateway",
                                          "base_url": "https://api.openai.com.example.org/v1"})
    assert r.status_code == 200, r.text
    models = c.get("/api/ai/models").json()
    assert models["transcribe"] and not models["realtime"] and not models["voice_engines"]
    for engine in ("realtime", "live"):
        assert c.post(CALL, json={"sdp": OFFER, "voice_engine": engine, "model_hint": "server:test:shared-chat"}).status_code == 503
    assert not calls


def test_realtime_negotiation_uses_the_hinted_personal_key_and_shared_language(speaker, calls):
    models = speaker.get("/api/ai/models").json()
    assert models["realtime"] is True and not models["enabled"]  # no chat models picked
    second = speaker.get("/api/ai/settings").json()["providers"][1]["id"]
    for hint, language, key in [("", "", "sk-first"), (second + ":chat", "zh", "sk-second")]:
        r = speaker.post(CALL, json={"sdp": OFFER, "model_hint": hint, "language": language, "standby": True,
                                    "session": {"model": "override"}, "base_url": "https://elsewhere.invalid"})
        assert r.status_code == 200 and r.json() == {"sdp": ANSWER}
        assert r.headers["cache-control"] == "no-store"
        req = calls[-1]
        assert req.get_header("Authorization") == f"Bearer {key}"
        header = f"Content-Type: {req.get_header('Content-type')}\r\n\r\n"
        message = BytesParser(policy=policy.default).parsebytes(header.encode() + req.data)
        parts = {p.get_param("name", header="content-disposition"): p for p in message.iter_parts()}
        assert set(parts) == {"sdp", "session"}
        assert parts["sdp"].get_content_type() == "application/sdp"
        assert parts["sdp"].get_payload(decode=True) == OFFER.encode()
        assert parts["session"].get_content_type() == "application/json"
        session = json.loads(parts["session"].get_payload(decode=True))
        assert session["type"] == "realtime" and session["model"] == "gpt-realtime-2.1"
        assert "wake_policy" not in session and "idle_timeout_s" not in session
        assert "ask_chat" in session["instructions"] and "figure" in session["instructions"]
        assert ("ISO 639-1 code zh" in session["instructions"]) == (language == "zh")
        audio = session["audio"]
        assert audio["output"]["voice"] == "marin"
        assert audio["input"]["noise_reduction"] == {"type": "near_field"}
        assert audio["input"]["turn_detection"] == {
            "type": "semantic_vad", "create_response": False, "interrupt_response": False,
        }
        transcribe = audio["input"]["transcription"]
        assert transcribe == {"model": "gpt-4o-mini-transcribe", **({"language": language} if language else {})}
    assert len(calls) == 2


def test_live_returns_only_the_webrtc_answer_and_keeps_the_agent_in_gamma(speaker, calls):
    assert speaker.get("/api/ai/models").json()["voice_engines"] == ["live", "realtime"]
    second = speaker.get("/api/ai/settings").json()["providers"][1]["id"]
    payload = {"sdp": OFFER, "voice_engine": "live", "model_hint": second + ":chat", "language": "zh",
               "session": {"model": "override", "delegation": {"type": "responses"}},
               "base_url": "https://elsewhere.invalid"}
    response = speaker.post(CALL, json=payload)
    assert response.status_code == 200 and response.json() == {"sdp": ANSWER}
    assert response.headers["cache-control"] == "no-store"
    req, = calls
    assert req.full_url == LIVE and req.get_header("Content-type") == "application/json"
    assert req.get_header("Authorization") == "Bearer sk-second"
    body = json.loads(req.data)
    assert body["transport"] == {"type": "webrtc", "sdp": OFFER}
    session = body["session"]
    assert session["model"] == "gpt-live-1.2"
    assert "wake_policy" not in session and "idle_timeout_s" not in session
    assert session["delegation"] == {"type": "client", "acknowledgement_delay_ms": 800}
    assert "Delegation policy:" in session["instructions"]
    assert "which paper does it cite?" in session["instructions"]
    assert session["audio"] == {"output": {"voice": "marin"}}
    assert "ISO 639-1 code zh" in session["instructions"] and "history" not in session


def test_live_standby_reports_only_the_selected_personal_connection_and_timeout(speaker, calls):
    second = speaker.get("/api/ai/settings").json()["providers"][1]["id"]
    for hint, provider, key in [(second + ":chat", "Reading", "sk-second"),
                                ("server:shared:chat", "First", "sk-first")]:
        response = speaker.post(CALL, json={
            "sdp": OFFER, "voice_engine": "live", "model_hint": hint, "standby": True,
            "session": {"idle_timeout_s": 900, "wake_policy": {"type": "override"}},
        })
        assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
        assert response.json() == {"sdp": ANSWER, "voice": {"provider_name": provider, "idle_timeout_s": 30}}
        req = calls[-1]
        assert req.full_url == LIVE and req.get_header("Authorization") == f"Bearer {key}"
        session = json.loads(req.data)["session"]
        assert session["wake_policy"] == {"type": "speech"} and session["idle_timeout_s"] == 30


@pytest.mark.parametrize("data", [None, [], {"transport": None}, {"transport": {"type": "webrtc", "sdp": 4}},
                                  {"transport": {"type": "webrtc", "sdp": ANSWER + "x" * 65536}},
                                  {"transport": {"type": "webrtc", "sdp": "invalid"}}])
def test_live_rejects_bad_answers(speaker, monkeypatch, data):
    monkeypatch.setattr(urllib.request.OpenerDirector, "open", lambda *a, **kw: io.BytesIO(json.dumps(data).encode()))
    assert speaker.post(CALL, json={"sdp": OFFER, "voice_engine": "live"}).status_code == 502


def test_voice_models_stay_out_of_text_chat():
    from gamma.ai_protocols.openai import OpenAIChat
    data = {"data": [{"id": mid} for mid in ("gpt-live-1.2", "gpt-realtime-2.1", "gpt-live-transcribe", "gpt-5")]}
    assert [m["id"] for m in OpenAIChat().models(data, {"base_url": "https://api.openai.com/v1"})] == ["gpt-5"]


def test_invalid_offers_never_open_a_connection(speaker, calls):
    for data in [{"sdp": ""}, {"sdp": "v=0\nm=video 9"}, {"sdp": OFFER + "x" * 65536},
                 {"sdp": OFFER + "m=video 9\r\n", "voice_engine": "live"}, {"sdp": OFFER, "voice_engine": "unknown"},
                 {"sdp": OFFER, "language": "auto"}]:
        assert speaker.post(CALL, json=data).status_code in (400, 422)
    assert not calls


@pytest.mark.parametrize("engine", ["realtime", "live"])
@pytest.mark.parametrize("failure, status", [(401, 502), (429, 429), ("timeout", 504), ("invalid", 502)])
def test_realtime_errors_never_echo_provider_text(speaker, monkeypatch, failure, status, engine):
    def fail(opener, request, timeout):
        secret = request.get_header("Authorization")
        if failure == "timeout":
            raise urllib.error.URLError(TimeoutError(secret))
        if failure == "invalid":
            return io.BytesIO(secret.encode())
        raise urllib.error.HTTPError(request.full_url, failure, secret, None, io.BytesIO(secret.encode()))

    monkeypatch.setattr(urllib.request.OpenerDirector, "open", fail)
    result = speaker.post(CALL, json={"sdp": OFFER, "voice_engine": engine})
    assert result.status_code == status and "sk-" not in result.text
