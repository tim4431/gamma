"""Realtime voice uses a personal API key for SDP negotiation only."""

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


@pytest.fixture(scope="module")
def speaker(client):
    make_user("voice_speaker", "pw")
    c = login("voice_speaker", "pw")
    for key, base in [("sk-first", ""), ("sk-second", "https://api.openai.com/v1/")]:
        r = c.post("/api/ai/providers", json={"protocol": "openai", "api_key": key, "base_url": base})
        assert r.status_code == 200, r.text
    return c


@pytest.fixture(autouse=True)
def calls(monkeypatch):
    sent = []

    def exchange(opener, request, timeout):
        sent.append(request)
        assert request.full_url == "https://api.openai.com/v1/realtime/calls"
        assert request.get_method() == "POST" and 0 < timeout <= 20
        redirect = next(h for h in opener.handlers if isinstance(h, urllib.request.HTTPRedirectHandler))
        assert redirect.redirect_request(request, None, 302, "", {}, "https://elsewhere.invalid/") is None
        return io.BytesIO(ANSWER.encode())

    monkeypatch.setattr(urllib.request.OpenerDirector, "open", exchange)
    return sent


def test_realtime_requires_a_personal_session(speaker, guest, calls):
    assert fresh_client().post(CALL, json={"sdp": OFFER}).status_code == 401
    assert guest.post(CALL, json={"sdp": OFFER}).status_code == 403
    headers = {"Authorization": f"Bearer {token_for(speaker)}"}
    assert fresh_client().post(CALL, headers=headers, json={"sdp": OFFER}).status_code == 403
    assert not calls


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
    assert models["transcribe"] and not models["realtime"]
    assert c.post(CALL, json={"sdp": OFFER, "model_hint": "server:test:shared-chat"}).status_code == 503
    assert not calls


def test_realtime_negotiation_uses_the_hinted_personal_key_and_shared_language(speaker, calls):
    models = speaker.get("/api/ai/models").json()
    assert models["realtime"] is True and not models["enabled"]  # no chat models picked
    second = speaker.get("/api/ai/settings").json()["providers"][1]["id"]
    for hint, language, key in [("", "", "sk-first"), (second + ":chat", "zh", "sk-second")]:
        r = speaker.post(CALL, json={"sdp": OFFER, "model_hint": hint, "language": language,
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


def test_invalid_offers_never_open_a_connection(speaker, calls):
    for data in [{"sdp": ""}, {"sdp": "v=0\nm=video 9"}, {"sdp": OFFER + "x" * 65536},
                 {"sdp": OFFER, "language": "auto"}]:
        assert speaker.post(CALL, json=data).status_code in (400, 422)
    assert not calls


@pytest.mark.parametrize("failure, status", [(401, 502), (429, 429), ("timeout", 504), ("invalid", 502)])
def test_realtime_errors_never_echo_provider_text(speaker, monkeypatch, failure, status):
    def fail(opener, request, timeout):
        secret = request.get_header("Authorization")
        if failure == "timeout":
            raise urllib.error.URLError(TimeoutError(secret))
        if failure == "invalid":
            return io.BytesIO(secret.encode())
        raise urllib.error.HTTPError(request.full_url, failure, secret, None, io.BytesIO(secret.encode()))

    monkeypatch.setattr(urllib.request.OpenerDirector, "open", fail)
    result = speaker.post(CALL, json={"sdp": OFFER})
    assert result.status_code == status and "sk-" not in result.text
