"""Named actions share a commit path across requests, jobs and optional schedules.

A background action is a call in the account's line for its package
(``jobs.start(serial=True)``): one runs at a time, the others wait in the
order they were admitted, and a run may line up one follow-up
(``ctx.queue``) once its results are stored (docs/dev/extensions.md
"Jobs and recovery"). A call belongs to the account's revision it was
admitted under; the lock order that keeps it so is store.py's.
"""

import json
import math
import threading
import time
from concurrent.futures import Future, wait
from dataclasses import dataclass, field, replace
from datetime import datetime, timezone

from fastapi import HTTPException

from .. import collab, hosted, inbox, jobs, registry_http
from ..db import connect_users_db
from ..logbuf import log
from . import schedules, store
from .ai import AI
from .manifest import API_VERSION

POLL_S = 0.5
STOP_GRACE_S = 5   # for a stopped action to end by itself
PROGRESS = "ctx.progress takes numbers for done and total and one line of text for message."


def _check_target(target):
    if not isinstance(target, str) or len(target) > 256 or "\x00" in target:
        raise ValueError("Expected an Inbox target up to 256 characters.")


def _number(value):
    return value is None or (isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value))


def _progress(report):
    """``ctx.progress``: the three keywords a package may give, checked,
    over the job's own report (or an interactive call's, which only stops)."""
    def progress(done=None, total=None, message=None):
        if not (_number(done) and _number(total) and (message is None or isinstance(message, str))):
            raise ValueError(PROGRESS)
        if message is not None:
            try:
                store.encoded(message)
            except ValueError as exc:
                raise ValueError(PROGRESS) from exc
            message = " ".join(message.splitlines())
        report(done=done, total=total, item=message)
    return progress


@dataclass(frozen=True)
class Context:
    api_version = API_VERSION       # which Gamma runs it, for what getattr can't tell
    FetchError = registry_http.FetchError   # what fetch_metadata raises, to test exc.kind

    now: datetime
    settings: dict
    storage: store.Storage
    scheduled: bool
    progress: object
    ai: AI
    _validate: object
    action: str = ""                # this run's action id
    queued_by: str = ""             # the action that lined this run up, "" for a page, chat or schedule
    _extension: object = None
    _background: bool = False
    _notices: list = field(default_factory=list)
    _dismissed: set = field(default_factory=set)
    _settings: list = field(default_factory=list)     # the new settings as text, at most one
    _followup: list = field(default_factory=list)     # (action, args copied, after), at most one

    def _may_change(self):
        if self.storage.reads:
            raise ValueError("This action says that it changes nothing.")

    def save(self, key, change):
        """Store one value now instead of at the end (``Storage.save``),
        unless the action was stopped, before or while ``change`` ran."""
        def changed(old):
            value = change(old)
            self.progress()
            return value
        self.progress()
        self.storage.save(key, changed)

    def configure(self, settings):
        """Replace this account's settings when the action ends."""
        self._may_change()
        raw = store.encoded(self._validate(settings))
        self._settings[:] = [raw]
        self.settings.clear()
        self.settings.update(json.loads(raw))

    def notify(self, message, target=""):
        self._may_change()
        _check_target(target)
        if not isinstance(message, str) or not message.strip():
            raise ValueError("Expected a nonempty Inbox message.")
        self._notices.append((target, message))

    def dismiss(self, target=""):
        self._may_change()
        _check_target(target)
        self._notices[:] = [item for item in self._notices if item[0] != target]
        self._dismissed.add(target)

    def fetch_metadata(self, url, **options):
        self.progress()
        raw = registry_http.fetch_metadata(url, **options)
        self.progress()
        return raw

    def queue(self, action, args=None, *, after=0):
        """Line up ``action`` with ``args`` to run after this one, ``after``
        seconds from when this run's results are stored (only then does it
        enter the line). One per run: a second call replaces the first,
        ``None`` withdraws it. ``args`` are copied now."""
        if not self._background:
            raise ValueError("ctx.queue works in background actions; call the action from the page instead.")
        self._may_change()
        if action is None:
            self._followup.clear()
            return
        found = self._extension.action(action) if isinstance(action, str) else None
        if not found or not found["background"]:
            raise ValueError("ctx.queue takes the id of one of this extension's background actions.")
        if args is None:
            args = {}
        if not isinstance(args, dict):
            raise ValueError("ctx.queue takes its arguments as a dict.")
        if not _number(after) or after is None or after < 0:
            raise ValueError("ctx.queue takes after as a number of seconds, 0 or more.")
        self._followup[:] = [(action, json.loads(store.encoded(args)), float(after))]


def _publish(extension, account, ctx, trigger):
    """Store what the run staged. Returns the revision the account has
    after it: a new one when the run called ``ctx.configure``."""
    revision = account.revision
    with connect_users_db() as conn:
        # Recheck under the write lock. Disabling, reconfiguring, clearing
        # data or removing the account wins over a late completion.
        conn.execute("BEGIN IMMEDIATE")
        current = conn.execute("SELECT storage_version, enabled, revision FROM extension_accounts "
                               "WHERE user_id = ? AND extension_id = ?", account.identity).fetchone()
        now = store.Account(*account.identity, revision=current[2], enabled=current[1]) if current else \
            store.Account(*account.identity)
        if refusal := store.ending(extension, account, now):
            raise refusal
        if trigger and not schedules.finish(conn, account, *trigger):
            raise jobs.Cancelled()    # this occurrence was finished meanwhile
        # A notification or timer completion can depend on a read even
        # when this action stages no changes to storage. What ctx.save
        # stored was compared then, and moved the version itself.
        if not ctx.storage.saved and current[0] != account.storage_version:
            raise store.Conflict()
        ctx.storage.commit(conn)
        conn.executemany("DELETE FROM inbox_items WHERE user_id = ? AND kind = 'extension' AND block_id = ? "
                         "AND thread_id = ?", [(*account.identity, target) for target in ctx._dismissed])
        for target, message in ctx._notices:
            inbox.extension_item(conn, *account.identity, target, f"{extension.manifest['name']} · {message}")
        for raw in ctx._settings:
            revision = store.reconfigure(conn, account, raw)
    if ctx._settings:
        store.stopped(account)
    if ctx._notices or ctx._dismissed:
        collab.publish_account(account.owner, inbox.NUDGE)
    return revision


def _follow(extension, account, revision, ctx):
    """Admit the follow-up the run staged (``ctx.queue``), now that its
    results are stored, under the revision they left. Whatever becomes of
    it, the run that staged it ended as it did. Returns "" once it is in
    the line, else the sentence that says why it isn't, which the run's
    row keeps (``state.last.followUp``)."""
    name, args, after = ctx._followup[0]
    try:
        admit(extension, replace(account, revision=revision), extension.action(name), args,
              after=after, queued_by=ctx.action)
        return ""
    except HTTPException as exc:
        # a new revision since the results were stored says what changed (store.ENDED)
        why = exc.__cause__.sentence if isinstance(exc.__cause__, jobs.Cancelled) else str(exc.detail)
        log.info("[extensions] %s: the follow-up %s was dropped: %s", account.key, name, why)
    except Exception:  # noqa: BLE001 — the run is done; its follow-up's failure is the row's and the log's
        log.exception("[extensions] %s: the follow-up %s failed to line up", account.key, name)
        why = "Gamma could not line it up; the server log says why."
    return f"The follow-up {name} was not lined up. {why}"


def _watch(stopped):
    """The progress report of an interactive action somebody may stop."""
    def progress(*_, **__):
        if stopped():
            raise jobs.Cancelled()
    return progress


def invoke(extension, account, name, args, *, trigger=None, at=None, job=None, stopped=None, queued_by="",
           outcome=None):
    """No job is needed for an interactive request. Arguments and return
    values are private to this call, never copied into the jobs listing.
    ``outcome``: a background run's result for its row, which gains
    ``followUp`` when the follow-up it staged could not be lined up."""
    current = store.get(*account.identity)
    if refusal := store.ending(extension, account, current):
        raise refusal
    chat = extension.action(name)["chat"]
    reads = bool(chat) and not chat["changes"]
    report = job.progress if job else _watch(stopped) if stopped else jobs.no_progress
    ctx = Context(current.local(at or datetime.now(timezone.utc)), json.loads(current.settings),
                  store.Storage(current, reads=reads), bool(trigger), _progress(report),
                  AI(extension, current, progress=report, background=bool(job), reads=reads), extension.validate,
                  action=name, queued_by=queued_by, _extension=extension, _background=bool(job))
    result = extension.run(name, ctx, args)
    if job:
        job.progress(stoppable=False)
    else:
        store.encoded(result)
        report()
    revision = _publish(extension, current, ctx, trigger)
    if ctx._followup and (dropped := _follow(extension, current, revision, ctx)) and outcome is not None:
        outcome["followUp"] = dropped
    return result


def _until_stopped(job, action):
    """Run ``action`` in a thread of its own, so that Stop ends the job even
    when the package never reports. What is left behind can publish nothing:
    each report of a stopped job raises, the one before publishing too."""
    outcome = Future()

    def work():
        try:
            outcome.set_result(action())
        except BaseException as exc:  # noqa: BLE001, jobs.Cancelled is one
            outcome.set_exception(exc)

    threading.Thread(target=work, daemon=True, name=f"extension-{job.id[:6]}").start()
    while not wait([outcome], POLL_S).done:
        if job.stopping and not wait([outcome], STOP_GRACE_S).done:
            log.warning("[extensions] job %s was stopped, but its action still runs", job.id)
            break
    job.progress()   # raises for a stopped job, also when the action ended with an error of its own
    return outcome.result()


def admit(extension, account, action, args, *, trigger=None, at=None, answer=None, after=0, queued_by=""):
    """Line up a call of the background ``action`` with ``args`` (a dict)
    and return its job, running or waiting its turn. ``extension`` and
    ``account`` were read together under the registry's lock, and
    ``account.revision`` is the one the caller checked: a call is never
    admitted for another (409 "settings"), nor on a read-only server (423).
    A scheduled one (``trigger``: action and slot; ``at``, the tick's time,
    is its ``ctx.now``) adds nothing, and returns None, while a scheduled
    call of the same action runs or waits. ``answer``: a dict for a caller
    in this process, which gets the run's ``result``. A follow-up comes
    ``after`` seconds from now, ``queued_by`` the action that staged it."""
    name = action["id"]
    skip = []   # set by a run that never began: its occurrence isn't done

    def run(job):
        job.progress()
        if hosted.read_only():
            skip.append(True)
            raise store.ended("read_only")
        if trigger:
            # The retry clock starts with the run, which may have waited its
            # turn (and never starts before its tick).
            began = datetime.now(timezone.utc)
            schedules.claim(account, *trigger, max(at or began, began))
        outcome = {"action": name}
        result = _until_stopped(job, lambda: invoke(
            extension, account, name, args, trigger=trigger, at=at, job=job, queued_by=queued_by, outcome=outcome))
        if answer is not None:
            answer["result"] = result
        return outcome

    def ended(state):
        # A deliberate Stop must not turn into another automatic job a
        # minute later. A new revision matches no row here (schedules.finish).
        if trigger and state == "cancelled" and not skip:
            with connect_users_db() as conn:
                schedules.finish(conn, account, *trigger)

    params = {"extension": account.key, "revision": account.revision, "scheduled": bool(trigger),
              "action": name, "hasArgs": bool(args), "queuedBy": queued_by}
    with store.dispatch:
        current = store.get(*account.identity)
        if refusal := store.ending(extension, account, current):
            raise store.Changed("settings", store.STALE) from refusal
        if refused := hosted.read_only():
            raise HTTPException(423, refused)
        if trigger and any(job["params"].get("scheduled") and job["params"].get("action") == name
                           for job in jobs.line(account.owner, store.KIND, account.key)["active"]):
            return None     # a later tick picks up the newest occurrence
        started = jobs.start(
            store.KIND, owner=account.owner, key=account.key, run=run, ended=ended,
            title=f"{extension.manifest['name']} · {action['title']}", params=params,
            serial=True, after=after, capped=not (trigger or queued_by))
    if started["state"] == "queued":
        log.info("[extensions] %s: %s lined up (%s)", account.key, name,
                 f"after {started['params']['after'][11:16]} UTC" if after > 0 else "queued")
    return started


def call(extension, account, action, args, *, stopped, timeout=90, started=lambda job: None):
    """Run an action for somebody who waits for its answer: the chat. A
    background action still is a call in the package's line, which may
    wait its turn, and goes on past ``timeout``. Returns ``{"result"}``, or
    ``{"job", "running": True}`` for one that isn't done. Raises ValueError
    with a sentence for everything that can go wrong."""
    ended = "The action was stopped, or the extension changed while it ran."
    if not action["background"]:
        try:
            return {"result": invoke(extension, account, action["id"], args, stopped=stopped)}
        except jobs.Cancelled as exc:
            raise ValueError(ended) from exc
    answer = {}
    try:
        job = admit(extension, account, action, args, answer=answer)
    except HTTPException as exc:
        raise ValueError(exc.detail) from exc
    started(job)
    deadline = time.monotonic() + timeout
    while job and job["state"] in jobs.ACTIVE:
        if stopped():
            store.cancel(job["id"])
            raise ValueError(ended)
        if time.monotonic() > deadline:
            return {"job": job["id"], "running": True}
        time.sleep(0.1)
        job = jobs.get(job["id"])
    if not job or job["state"] == "cancelled":
        raise ValueError(ended)
    if job["state"] == "failed":
        raise ValueError(job["error"] or ended)
    return {"job": job["id"], "result": answer.get("result")}


def tick(registry, at=None):
    """Only packages that opted into a trigger participate. The oldest
    last run has priority when several actions of one package are due.
    Each due occurrence is admitted like any call, the package and the
    account read together under the registry's lock."""
    at = at or datetime.now(timezone.utc)
    columns = store.FIELDS.split(", ")
    account_fields = ", ".join("a." + column for column in columns)
    with connect_users_db() as conn:
        rows = conn.execute(f"SELECT {account_fields}, {schedules.FIELDS} FROM extension_schedules "
                            "JOIN extension_accounts a USING(user_id, extension_id) "
                            "WHERE enabled AND user_id IN (SELECT id FROM users WHERE is_guest = 0) "
                            "ORDER BY last, action").fetchall()
    for row in rows:
        account = store.Account(*row[:len(columns)])
        timer = schedules.Trigger(*row[len(columns):])
        with registry.lock:
            extension = registry.installed.get(account.key)
            current = store.get(*account.identity)
        if not extension or store.ending(extension, account, current):
            continue
        action = extension.action(extension.schedule_action(timer.action))
        if not action:
            continue
        try:
            slot = timer.due(account.local(at))
            if slot:
                admit(extension, current, action, {}, trigger=(timer.action, slot), at=at)
        except HTTPException as exc:
            # changed since it was read, a read-only server, or a full account: another tick comes
            if exc.status_code not in (409, 423, 429):
                log.exception("[extensions] failed to schedule %s", account.key)
        except Exception:
            log.exception("[extensions] failed to schedule %s", account.key)
