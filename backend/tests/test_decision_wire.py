"""Decision endpoints, model listing, and usage with no provider calls."""

import json

from gamma.ai_protocols import WIRES
from gamma.ai_usage import cost_of

OPENAI = WIRES["openai"]
PLATFORM = {"base_url": "https://api.openai.com", "api_key": "key"}
GATEWAY = {"base_url": "https://gateway.test/v1/", "api_key": "", "decision_models": ["typesafe-ai/jev"]}
LUNA = "gpt-6-luna"


def test_native_decisions_follow_the_endpoint_and_model_together():
    assert OPENAI.decision_mode(PLATFORM, LUNA) == "native"
    assert OPENAI.decision_mode({**PLATFORM, "base_url": "https://api.openai.com/v1/"}, LUNA) == "native"
    assert OPENAI.decision_mode(PLATFORM, LUNA + "-preview") == "chat"
    assert OPENAI.decision_mode({"base_url": "https://api.openai.com.example.test"}, LUNA) == "chat"
    assert OPENAI.decision_mode(GATEWAY, LUNA) == "chat"
    assert OPENAI.decision_mode(GATEWAY, "typesafe-ai/jev") == "native"
    assert OPENAI.decision_mode(GATEWAY, "typesafe-ai/jev-2") == "chat"
    for protocol in ("chatgpt", "anthropic"):
        assert WIRES[protocol].decision_mode({"decision_models": [LUNA]}, LUNA) == "chat"


def test_decisions_use_the_resolved_model_and_never_send_chat_fields():
    payload = {"input": "Results of the trial", "questions": [
        {"type": "predicate", "name": "original", "instructions": "Are there findings?"}]}
    req = OPENAI.decision_request(PLATFORM, LUNA, {**payload, "model": "other", "stream": True})
    assert req.full_url == "https://api.openai.com/v1/decisions"
    assert req.get_method() == "POST" and req.headers["Content-type"] == "application/json"
    assert req.headers["Authorization"] == "Bearer key"
    assert json.loads(req.data) == {"model": LUNA, **payload}
    req = OPENAI.decision_request(GATEWAY, "typesafe-ai/jev", payload)
    assert req.full_url == "https://gateway.test/v1/decisions"
    assert "Authorization" not in req.headers
    assert json.loads(req.data) == {"model": "typesafe-ai/jev", **payload}


def test_decision_only_listings_survive_chat_family_and_name_filters():
    data = {"data": [{"id": LUNA, "type": "language"}, {"id": "image-check", "type": "decision"},
                     {"id": "typesafe-ai/jev", "type": "evaluation"}, {"id": "image-gen"}, None]}
    for conf in (PLATFORM, GATEWAY):
        listed = {row["id"]: row.get("decision_only") for row in OPENAI.models(data, conf)}
        assert listed == {LUNA: None, "image-check": True, "typesafe-ai/jev": True}


def test_decision_usage_includes_the_cache_once_and_uses_the_decision_tariff():
    assert OPENAI.decision_usage(None) is None
    assert OPENAI.decision_usage({}) is None
    usage = OPENAI.decision_usage({"input_tokens": 10000, "output_tokens": 0,
                                   "input_tokens_details": {"cached_tokens": 5000, "cache_write_tokens": 2000}})
    assert usage == {"input": 10000, "output": 0, "cache_read": 5000, "cache_write": 2000}
    price = OPENAI.decision_price(PLATFORM, LUNA)
    assert cost_of(usage, price) == 0.0006
    assert cost_of({"input": 272000, "output": 1000}, price) == 0.0272
    assert cost_of({"input": 272001}, price) == 0.0544002
    assert OPENAI.decision_price(PLATFORM, "other") is None
    assert OPENAI.decision_price(GATEWAY, LUNA) is None
