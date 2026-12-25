"""``ctx.ai``: an extension's requests to the person's own AI model.

Three things stand between a package and a request, checked again before
each one: the person allowed it (``store.allowed``), it has requests left
today, and a place among the account's open calls is free."""

import json
import re
import threading
import time
from datetime import datetime, timezone

from fastapi import HTTPException

from .. import ai_catalog, ai_settings, ai_usage, hosted, jobs
from ..ai_client import call_ai, call_slot, check_allowance, failure_kind
from ..ai_protocols.base import truncated_stop
from ..ai_roles import resolve_model
from ..db import connect_users_db
from ..logbuf import log
from . import store

DAILY_LIMIT = 200            # requests of one package for one account in a UTC day
AT_ONCE = 3                  # half of what an account may have open (ai_client.MAX_OPEN_CALLS)
MAX_PROMPT = 200_000         # characters, the system text included
PATIENCE = 60                # seconds a background action waits for a free place
TIMEOUTS = {True: 120, False: 60}   # by whether the action runs in the background
RETRY_AFTER = 5
_PASSING = ("rate", "overloaded", "unreachable")
_BRACKET = re.compile(r"[\[{]")

_SENTENCES = {
    "permission": "This extension may not use your AI. You can allow it in Settings → Extensions.",
    "limit": f"This extension has used its {DAILY_LIMIT} AI requests for today.",
    "not_configured": "Set up an AI model in Settings → AI first.",
    "auth": "The AI provider refused the key or sign-in. Check it in Settings → AI.",
    "blocked": "The AI provider refuses connections from this server's network.",
    "rate": "The AI is busy. Try again in a minute.",
    "overloaded": "The AI service has a problem. Try again later.",
    "unreachable": "The AI service did not answer. Try again later.",
    "bad_endpoint": "The AI connection did not give a usable answer. Check it in Settings → AI.",
    "too_long": "This text is too long for the AI model.",
    "cut_off": "The AI's answer was cut off at its length limit.",
    "unreadable": "The AI's answer was not in the expected form.",
}
_OTHER = "The AI request failed."
_CORRECTION = "\n\nAnswer with JSON only: no other text before or after it, and no code fence."


class Error(ValueError):
    """What an action may catch. ``kind`` is one word (a key of
    ``_SENTENCES``, else one of ``ai_client.failure_kind``), the text a
    sentence for the person. A provider's own text stays in the log."""

    def __init__(self, kind, text=""):
        super().__init__(text or _SENTENCES.get(kind, _OTHER))
        self.kind = kind


_open: dict[tuple, int] = {}
_freed = threading.Condition()


class _Place:
    """One of a package's AT_ONCE places. One package can't keep the chat
    of the same account from getting a call through."""

    def __init__(self, identity, wait):
        self.identity, self.wait = identity, wait

    def __enter__(self):
        with _freed:
            if not _freed.wait_for(lambda: _open.get(self.identity, 0) < AT_ONCE, self.wait):
                raise Error("rate")
            _open[self.identity] = _open.get(self.identity, 0) + 1

    def __exit__(self, *_):
        with _freed:
            _open[self.identity] -= 1
            if not _open[self.identity]:
                del _open[self.identity]
            _freed.notify_all()


def today():
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


def used(account):
    """How many requests the package made for this account today."""
    return account.ai_calls if account.ai_day == today() else 0


def _count(account):
    """Take one of today's requests. One statement decides, so neither two
    calls at once nor an answer changed a moment ago can slip past it."""
    day = today()
    with connect_users_db() as conn:
        taken = conn.execute(
            "UPDATE extension_accounts SET ai_calls = CASE WHEN ai_day = ? THEN ai_calls + 1 ELSE 1 END, ai_day = ? "
            "WHERE user_id = ? AND extension_id = ? AND revision = ? AND enabled AND json_extract(grants, '$.ai') "
            "AND (ai_day != ? OR ai_calls < ?)",
            (day, day, *account.identity, account.revision, day, DAILY_LIMIT))
    if taken.rowcount:
        return
    current = store.get(*account.identity)
    if not current.enabled or current.revision != account.revision:
        raise jobs.Cancelled()
    raise Error("limit")


def _entry(runtime, picked):
    """The model picked for this extension, or the chat's while none is or
    the picked one is gone."""
    return next((m for m in runtime["models"] if m["id"] == picked), None) or resolve_model(runtime, "")


def _parse(reply):
    """The object or array of a reply, from a code fence if it has one. A
    citation such as [2] is JSON too, so the longest value counts. Nothing
    is taken from inside a value that is broken."""
    text = reply.strip()
    fence = re.search(r"```[a-zA-Z]*\s*\n(.*?)```", text, re.DOTALL)
    for part in filter(None, (fence and fence[1], text)):
        found, at = [], 0
        while start := _BRACKET.search(part, at):
            try:
                value, at = json.JSONDecoder().raw_decode(part, start.start())
            except (ValueError, RecursionError):
                break
            found.append((at - start.start(), value))
        if found:
            return max(found, key=lambda one: one[0])[1]
    return None


class AI:
    Error = Error

    def __init__(self, extension, account, *, progress, background, reads):
        self._extension, self._account = extension, account
        self._progress, self._background, self._reads = progress, background, reads

    def _refusal(self, account):
        if not store.allowed(account, self._extension, "ai"):
            return Error("permission")
        if hosted.read_only():
            return Error("read_only", hosted.read_only())
        return Error("limit") if used(account) >= DAILY_LIMIT else None

    @property
    def available(self):
        """Whether a request has a chance now, for an action that also works
        without AI."""
        account = store.get(*self._account.identity)
        return not self._reads and not self._refusal(account) and bool(
            ai_settings.offered_models(account.owner))

    def text(self, prompt, system=""):
        """The model's answer to one prompt."""
        if self._reads:
            raise ValueError("An action that changes nothing cannot use AI.")
        if not isinstance(prompt, str) or not isinstance(system, str) or not prompt.strip():
            raise ValueError("Expected a prompt as text.")
        if len(prompt) + len(system) > MAX_PROMPT:
            raise Error("too_long")
        try:
            return self._ask(prompt, system)
        except Error as exc:
            if not self._background or exc.kind not in _PASSING:
                raise
        for _ in range(RETRY_AFTER):
            self._progress()
            time.sleep(1)
        return self._ask(prompt, system)

    def json(self, prompt, system=""):
        """The object or array the model answers with. One more try when
        there is none in the answer."""
        for asked in (prompt, prompt + _CORRECTION):
            value = _parse(self.text(asked, system))
            if value is not None:
                return value
        raise Error("unreadable")

    def _ask(self, prompt, system):
        self._progress()
        account = store.get(*self._account.identity)
        if self._extension.retired.is_set() or not account.enabled or account.revision != self._account.revision:
            raise jobs.Cancelled()
        refusal = self._refusal(account)
        if refusal:
            raise refusal
        wait = PATIENCE if self._background else 0
        stops = []
        try:
            runtime = ai_settings.require_ai_runtime(account.owner)
            entry = _entry(runtime, account.ai_model)
            connection = runtime["providers"][entry["provider"]]
            check_allowance(connection)     # a request it refuses is not counted
            cap = ai_catalog.reply_cap(connection, entry["model"])
            with _Place(account.identity, wait), call_slot(account.owner, wait) as slot:
                self._progress()
                _count(account)
                reply = call_ai([{"role": "user", "content": prompt}], system, entry, runtime, max_tokens=cap,
                                timeout=TIMEOUTS[self._background], slot=slot, on_stop=stops.append,
                                on_usage=ai_usage.recorder(ai_usage.EXTENSION + account.key, entry, runtime))
        except Error:
            raise
        except Exception as exc:
            kind = failure_kind(exc)
            log.warning("[extensions] %s: an AI request failed: %s", account.key, exc)
            # Gamma's own refusals already are sentences for the person.
            own = isinstance(exc, HTTPException) and kind in ("allowance", "rate")
            raise Error(kind, exc.detail if own else "") from exc
        self._progress()
        if any(truncated_stop(reason) for reason in stops):
            raise Error("cut_off")
        return reply
