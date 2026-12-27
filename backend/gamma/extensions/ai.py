"""``ctx.ai``: an extension's requests to the person's own AI model.

Two things stand between a package and a request, checked again before
each one: the person allowed it (``store.allowed``), and a place among the
account's open calls is free. Gamma counts the requests of each day and
sets no cap on them (docs/dev/README.md, "No hard limits"): the provider's
own rate limits and the server's AI allowance still apply.

What a package may learn besides answers (``status``, ``usage``,
``today``) needs the same permission: the model and the spending describe
the person's account. Never a key, a base URL, an account id or a price."""

import base64
import functools
import json
import re
import threading
import time
import urllib.error
from datetime import datetime, timezone

from fastapi import HTTPException
from pydantic import ValidationError

from .. import ai_catalog, ai_decisions, ai_protocols, ai_settings, ai_usage, hosted
from ..ai_client import AllowanceExhausted, call_ai, call_slot, check_allowance, failure_kind
from ..ai_decisions import UNSCALED, CutOff, DecisionRequest, InputImage, InvalidAnswers, decide
from ..ai_pictures import inline_picture, normalize
from ..ai_protocols.base import EmptyReply, truncated_stop
from ..ai_roles import ModelUnavailable, pick_label, resolve_model
from ..db import connect_users_db
from ..logbuf import log
from . import store

AT_ONCE = 3                  # half of what an account may have open (ai_client.MAX_OPEN_CALLS)
PATIENCE = 60                # seconds a background action waits for a free place
TIMEOUTS = {True: 120, False: 60}   # by whether the action runs in the background
RETRY_AFTER = 5
_PASSING = ("rate", "overloaded")   # and "unreachable" when nothing was sent (_passing)
_BRACKET = re.compile(r"[\[{]")
TASKS = ("chat", "decision")

_SENTENCES = {
    "permission": "This extension may not use your AI. You can allow it in Settings → Extensions.",
    "not_configured": "Set up an AI model in Settings → AI first.",
    "model_unavailable": "Your decision model is no longer offered. Choose another in Settings → AI.",
    "auth": "The AI provider refused the key or sign-in. Check it in Settings → AI.",
    "blocked": "The AI provider refuses connections from this server's network.",
    "rate": "The AI is busy. Try again in a minute.",
    "overloaded": "The AI service has a problem. Try again later.",
    "unreachable": "The AI service did not answer. Try again later.",
    "bad_endpoint": "The AI connection did not give a usable answer. Check it in Settings → AI.",
    "too_long": "This text is too long for the AI model.",
    "cut_off": "The AI's answer was cut off at its length limit.",
    "unreadable": "The AI's answer was not in the expected form.",
    # No figures: how much the account used of the server's AI is not the package's to know.
    "allowance": "This server's shared AI allowance for your account is used up. "
                 "Add your own key in Settings → AI → Models, or try again later.",
    "images": "Your AI model doesn't read pictures. Choose one that does in Settings → AI, or ask without them.",
    "invalid": "The decision questions or their input are not in the expected form.",
    "changes_nothing": "An action that changes nothing cannot use AI.",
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


def _day():
    """Today's date in UTC, the day requests are counted by."""
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


def used(account):
    """How many requests the package made for this account today."""
    return account.ai_calls if account.ai_day == _day() else 0


def _count(account, extension):
    """Count one of today's requests. One statement checks and counts, so an
    answer changed a moment ago can't slip past it: a change of the
    permission gives the account a new revision. Refused, the call ends
    saying what changed."""
    day = _day()
    with connect_users_db() as conn:
        counted = conn.execute(
            "UPDATE extension_accounts SET ai_calls = CASE WHEN ai_day = ? THEN ai_calls + 1 ELSE 1 END, ai_day = ? "
            "WHERE user_id = ? AND extension_id = ? AND revision = ? AND enabled AND json_extract(grants, '$.ai')",
            (day, day, *account.identity, account.revision))
    if not counted.rowcount:
        raise store.ending(extension, account, store.get(*account.identity)) or store.ended("settings")


def _entry(runtime, picked, role):
    """The extension's model while available, else the account's for this task."""
    return next((m for m in runtime["models"] if m["id"] == picked), None) or resolve_model(runtime, "", role)


def _refusal(account, extension):
    if not store.allowed(account, extension, "ai"):
        return Error("permission")
    if hosted.read_only():
        return Error("read_only", hosted.read_only())
    return None


def _not_ready(why, text="", model=None):
    return {"ready": False, "why": why, "message": text or _SENTENCES.get(why, _OTHER), "model": model}


def status(account, extension, task, reads=False, runtime=None):
    """Whether a request of ``task`` ("chat": text and JSON, "decision")
    has a chance now, and on which model: ``{ready, why, message, model}``,
    ``why`` an Error kind ("" when ready). ``model`` is ``{label, provider,
    mode, images, context, reply}`` once the person allowed the package;
    ``images``, ``context`` and ``reply`` come from what the catalog has
    cached (None = unknown, never "no"), as /api/ai/models reads them: the
    view never waits on the network, and a lookup not made yet is started
    for the next one. ``reply`` is the cap Gamma sends, None where it
    sends none. The account's picks are read now: a change of them makes
    no new revision, so each request reads them again. ``runtime``: an
    ``ai_runtime(refresh=False)`` of the account already built."""
    refusal = _refusal(account, extension)
    if refusal:
        return _not_ready(refusal.kind, str(refusal))
    if reads:
        return _not_ready("changes_nothing")
    runtime = runtime or ai_settings.ai_runtime(account.owner, refresh=False)
    try:
        entry = _entry(runtime, account.ai_model, task)
    except ModelUnavailable:
        return _not_ready("model_unavailable")
    if not entry:
        return _not_ready("not_configured")
    conf = runtime["providers"][entry["provider"]]
    native = task == "decision" and entry["decisions"] == "native"
    facts = ai_catalog.facts(entry["provider"], conf, entry["model"], "")
    sends_cap = not native and ai_protocols.of(conf).sends_reply_cap
    model = {"label": pick_label(entry["id"]), "provider": entry.get("provider_name") or "",
             "mode": "native" if native else "chat", "images": facts["images"], "context": facts["context"],
             "reply": ai_catalog.reply_cap(conf, entry["model"], wait=0) if sends_cap else None}
    try:
        check_allowance(conf)
    except AllowanceExhausted:
        return _not_ready("allowance", model=model)
    return {"ready": True, "why": "", "message": "", "model": model}


def today(account, usage=None):
    """A package's day since 00:00 UTC, for one account: ``{requests,
    input, output, cost, unpriced}``, the requests it counted (``used``)
    and the tokens and cost of its usage rows (``ai_usage.today``; ``cost``
    None when no call had one, ``unpriced`` the calls ``ai_usage.unpriced``
    names). ``usage``: ``ai_usage.today(account.owner)`` when the caller
    read it already, as the catalog does once for every package. What
    ctx.ai.today and the page's ``state.ai.today`` give, and the catalog's
    ``aiToday`` (Options → Permissions) with ``used`` for ``requests``."""
    if usage is None:
        usage = ai_usage.today(account.owner)
    found = usage.get(ai_usage.EXTENSION + account.key) or {}
    return {"requests": used(account), "input": found.get("input", 0), "output": found.get("output", 0),
            "cost": found.get("cost"), "unpriced": found.get("unpriced", 0)}


def page_state(account, extension):
    """The page's ``state.ai``: ``{chat, decision}`` as ``status`` and
    ``today`` as ``ctx.ai.today``. Without the permission each status says
    "permission" and ``today`` is None: the package learns neither the
    model nor the spending."""
    allowed = store.allowed(account, extension, "ai")
    runtime = ai_settings.ai_runtime(account.owner, refresh=False) if allowed and not hosted.read_only() else None
    return {**{task: status(account, extension, task, runtime=runtime) for task in TASKS},
            "today": today(account) if allowed else None}


def _pictures(request):
    """``(message, part, InputImage)`` of each picture in a request, numbered from 1."""
    if isinstance(request.input, str):
        return []
    return [(m, p, part) for m, message in enumerate(request.input, 1) if not isinstance(message.content, str)
            for p, part in enumerate(message.content, 1) if isinstance(part, InputImage)]


def _scaled(request, questions):
    """The request that is sent: a copy of ``request`` (checked UNSCALED)
    with each picture scaled as the chat's are (ai_pictures.normalize: the
    long side at most RENDER_MAX_SIDE, every provider scales down past it),
    unless it says ``detail: "original"``, then checked as any request is,
    a picture's size included. Error("invalid") for one that is no picture
    Gamma can read, or one too large to send."""
    copy = request.model_copy(deep=True)
    for m, p, part in _pictures(copy):
        data, media = inline_picture(part.image_url)
        scaled = normalize(data, media)
        if scaled is None:
            raise Error("invalid", f"Decision input message {m}, part {p}: not a picture Gamma can read.")
        if part.detail != "original":
            part.image_url = f"data:{scaled[1]};base64," + base64.b64encode(scaled[0]).decode()
    try:
        return DecisionRequest.model_validate(copy.model_dump())
    except ValidationError as exc:
        raise Error("invalid", ai_decisions.invalid_sentence(exc, questions)) from exc


def _passing(exc):
    """Whether a background request is tried once more: a busy or failing
    service, or a connection that failed before the request was sent (a
    URLError, as ai_client retries), never one that may have been answered
    and billed."""
    return exc.kind in _PASSING or (exc.kind == "unreachable" and isinstance(exc.__cause__, urllib.error.URLError))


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
        # One action may have AT_ONCE requests open, from threads of its own.
        self._lock = threading.Lock()
        self._spent = {"requests": 0, "input": 0, "output": 0, "cost": None, "unpriced": 0}

    def _granted(self):
        """The account as it is now, once it still allows the package."""
        account = store.get(*self._account.identity)
        if not store.allowed(account, self._extension, "ai"):
            raise Error("permission")
        return account

    @property
    def limits(self):
        """What one decision request may hold (ai_decisions.limits)."""
        return ai_decisions.limits()

    def status(self, task):
        """``status`` of this account and package now."""
        if task not in TASKS:
            raise ValueError("ctx.ai.status takes 'chat' or 'decision'.")
        return status(store.get(*self._account.identity), self._extension, task, self._reads)

    @property
    def available(self):
        """Whether a text or JSON request has a chance now."""
        return self.status("chat")["ready"]

    @property
    def decisions_available(self):
        """Whether the account can ask decision questions now."""
        return self.status("decision")["ready"]

    @property
    def usage(self):
        """This run's requests, tokens and cost so far."""
        self._granted()
        with self._lock:
            return dict(self._spent)

    @property
    def today(self):
        """This package's requests, tokens and cost since 00:00 UTC."""
        return today(self._granted())

    def _heard(self, report):
        """Add one provider report (with the cost its recorder put on it) to the run's totals."""
        with self._lock:
            spent = self._spent
            spent["input"] += max(0, int(report.get("input") or 0))
            spent["output"] += max(0, int(report.get("output") or 0))
            if ai_usage.unpriced(report.get("billing") or "", report.get("cost")):
                spent["unpriced"] += 1
            elif report.get("cost") is not None:
                spent["cost"] = round((spent["cost"] or 0) + report["cost"], 8)

    def text(self, prompt, system=""):
        """The model's answer to one prompt."""
        if not isinstance(prompt, str) or not isinstance(system, str) or not prompt.strip():
            raise ValueError("Expected a prompt as text.")

        def send(entry, runtime, **options):
            stops = []
            cap = ai_catalog.reply_cap(runtime["providers"][entry["provider"]], entry["model"])
            try:
                reply = call_ai([{"role": "user", "content": prompt}], system, entry, runtime,
                                max_tokens=cap, on_stop=stops.append, **options)
            except EmptyReply as exc:
                if truncated_stop(exc.stop):
                    raise Error("cut_off") from exc
                raise
            if any(truncated_stop(reason) for reason in stops):
                raise Error("cut_off")
            return reply

        return self._request("chat", send)

    def json(self, prompt, system=""):
        """The object or array the model answers with. One more try when
        there is none in the answer."""
        for asked in (prompt, prompt + _CORRECTION):
            value = _parse(self.text(asked, system))
            if value is not None:
                return value
        raise Error("unreadable")

    def decide(self, input, questions):
        """Typed answers to questions about one text or a list of messages
        (text, JSON and picture parts), including any refusals."""
        if not isinstance(input, (str, list)) or not isinstance(questions, list):
            raise ValueError("Expected text or a list of messages, and a list of decision questions.")
        try:
            request = DecisionRequest.model_validate({"input": input, "questions": questions}, context=UNSCALED)
        except ValidationError as exc:
            raise Error("invalid", ai_decisions.invalid_sentence(exc, questions)) from exc
        if not _pictures(request):
            return self._request("decision", lambda entry, runtime, **options:
                                 decide(request, entry, runtime, **options))
        sent = functools.cache(lambda: _scaled(request, questions))    # once, also when the request is tried again

        def before(entry, connection):
            # Refused before anything is counted, and before a picture is scaled.
            if ai_catalog.image_input(entry["provider"], connection, entry["model"])[0] is False:
                raise Error("images")
            sent()

        return self._request("decision", lambda entry, runtime, **options: decide(sent(), entry, runtime, **options),
                             before)

    def _request(self, role, send, before=None):
        """``send(entry, runtime, **options)`` once the request may go, after
        ``before(entry, connection)``, which may refuse it before anything is
        counted."""
        if self._reads:
            raise ValueError(_SENTENCES["changes_nothing"])
        try:
            return self._ask(role, send, before)
        except Error as exc:
            if not self._background or not _passing(exc):
                raise
        for _ in range(RETRY_AFTER):
            self._progress()
            time.sleep(1)
        return self._ask(role, send, before)

    def _ask(self, role, send, before):
        self._progress()
        account = store.get(*self._account.identity)
        if ending := store.ending(self._extension, self._account, account):
            raise ending
        refusal = _refusal(account, self._extension)
        if refusal:
            raise refusal
        wait = PATIENCE if self._background else 0
        try:
            runtime = ai_settings.require_ai_runtime(account.owner, role=role)
            entry = _entry(runtime, account.ai_model, role)
            connection = runtime["providers"][entry["provider"]]
            if before:
                before(entry, connection)
            check_allowance(connection)     # a request it refuses is not counted
            with _Place(account.identity, wait), call_slot(account.owner, wait) as slot:
                self._progress()
                _count(account, self._extension)
                with self._lock:
                    self._spent["requests"] += 1
                record = ai_usage.recorder(ai_usage.EXTENSION + account.key, entry, runtime, decision=role == "decision")

                def heard(report):
                    record(report)      # puts the call's billing and cost on the report
                    self._heard(report)
                reply = send(entry, runtime, timeout=TIMEOUTS[self._background], slot=slot, on_usage=heard)
        except Error:
            raise
        except CutOff as exc:
            raise Error("cut_off") from exc
        except InvalidAnswers as exc:
            raise Error("unreadable") from exc
        except Exception as exc:
            kind = failure_kind(exc)
            log.warning("[extensions] %s: an AI request failed: %s", account.key, exc)
            # Gamma's own refusals already are sentences for the person; the
            # allowance's names figures the package has no need of.
            own = isinstance(exc, HTTPException) and kind == "rate"
            raise Error(kind, exc.detail if own else "") from exc
        self._progress()
        return reply
