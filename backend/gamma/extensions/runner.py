"""Named actions share a commit path across requests, jobs and optional schedules."""

import json
import threading
import time
from concurrent.futures import Future, wait
from dataclasses import dataclass, field
from datetime import datetime, timezone

from fastapi import HTTPException

from .. import collab, inbox, jobs, registry_http
from ..db import connect_users_db
from ..logbuf import log
from . import schedules, store
from .ai import AI

# Only the time of a blocked tick is kept. Its owner and actions are
# checked against the database again as soon as the busy job finishes.
_dispatch = threading.Lock()
_deferred = {}
POLL_S = 0.5
STOP_GRACE_S = 5   # for a stopped action to end by itself


def _check_target(target):
    if not isinstance(target, str) or len(target) > 256 or "\x00" in target:
        raise ValueError("Expected an Inbox target up to 256 characters.")


@dataclass(frozen=True)
class Context:
    now: datetime
    settings: dict
    storage: store.Storage
    scheduled: bool
    progress: object
    ai: AI
    _validate: object
    _notices: list = field(default_factory=list)
    _dismissed: set = field(default_factory=set)
    _settings: list = field(default_factory=list)     # the new settings as text, at most one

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
        raw = store.encoded(self._validate(settings), store.MAX_SETTINGS)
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


def _publish(extension, account, ctx, trigger):
    with connect_users_db() as conn:
        # Recheck under the write lock. Disabling, reconfiguring, clearing
        # data or removing the account wins over a late completion.
        conn.execute("BEGIN IMMEDIATE")
        current = conn.execute("SELECT storage_version FROM extension_accounts WHERE user_id = ? "
                               "AND extension_id = ? AND revision = ? AND enabled",
                               (*account.identity, account.revision)).fetchone()
        if not current or (trigger and not schedules.finish(conn, account, *trigger)):
            raise jobs.Cancelled()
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
            store.reconfigure(conn, account, raw)
    if ctx._settings:
        store.stopped(account)
    if ctx._notices or ctx._dismissed:
        collab.publish_account(account.owner, inbox.NUDGE)


def _watch(stopped):
    """The progress report of an interactive action somebody may stop."""
    def progress(*_, **__):
        if stopped():
            raise jobs.Cancelled()
    return progress


def invoke(extension, account, name, args, *, trigger=None, at=None, job=None, stopped=None):
    """No job is needed for an interactive request. Arguments and return
    values are private to this call, never copied into the jobs listing."""
    current = store.get(*account.identity)
    if extension.retired.is_set() or not current.enabled or current.revision != account.revision:
        raise jobs.Cancelled()
    chat = extension.action(name)["chat"]
    reads = bool(chat) and not chat["changes"]
    progress = job.progress if job else _watch(stopped) if stopped else jobs.no_progress
    ctx = Context(current.local(at or datetime.now(timezone.utc)), json.loads(current.settings),
                  store.Storage(current, reads=reads), bool(trigger), progress,
                  AI(extension, current, progress=progress, background=bool(job), reads=reads), extension.validate)
    result = extension.run(name, ctx, args)
    if job:
        job.progress(stoppable=False)
    else:
        store.encoded(result, store.MAX_VALUE)
        progress()
    _publish(extension, current, ctx, trigger)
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


def start(extension, account, action, args, *, trigger=None, at=None, answer=None):
    """The job of a background action, or the same one that already runs.
    ``answer``: a dict for a caller in this process, which gets the ``job``
    this call started, if it did, and that job's ``result``."""
    at = at or datetime.now(timezone.utc)
    name = action["id"]

    def run(job):
        job.progress()
        if trigger:
            schedules.claim(account, *trigger, at)
        result = _until_stopped(
            job, lambda: invoke(extension, account, name, args, trigger=trigger, at=at, job=job))
        if answer is not None:
            answer["result"] = result
        return {"action": name}

    def ended(state):
        # A deliberate Stop must not turn into another automatic job a
        # minute later. Changes of revision already have their own schedule.
        if trigger and state == "cancelled":
            with connect_users_db() as conn:
                schedules.finish(conn, account, *trigger)

        with _dispatch:
            missed = _deferred.pop(started["id"], None)
        if missed:
            tick({account.key: extension}, missed, only=account.identity)

    # Register a blocked tick before the other worker can finish its
    # end hook. The hook runs outside the job lock and may queue new work.
    with _dispatch:
        try:
            started = jobs.start(
                store.KIND, owner=account.owner, key=account.key, run=run, ended=ended,
                title=f"{extension.manifest['name']} · {action['title']}",
                params={"extension": account.key, "revision": account.revision, "scheduled": bool(trigger),
                        "action": name, "hasArgs": bool(args)})
            if answer is not None:
                answer["job"] = started["id"]
            return started
        except jobs.Busy as exc:
            previous = exc.job["params"]
            if trigger:
                # Preserve a blocked minute even if the next tick is
                # already in a new local day.
                _deferred.setdefault(exc.job["id"], at)
            elif (args or previous.get("hasArgs") or previous.get("scheduled")
                  or previous.get("action") != name or previous.get("revision") != account.revision):
                raise HTTPException(409, "Another action is running. Try again shortly.") from exc
            return exc.job


def call(extension, account, action, args, *, stopped, timeout=90, started=lambda job: None):
    """Run an action for somebody who waits for its answer: the chat. A
    background action still is a job, and goes on past ``timeout``. Returns
    ``{"result"}``, or ``{"job", "running": True}`` for one that isn't done.
    Raises ValueError with a sentence for everything that can go wrong."""
    ended = "The action was stopped, or the extension changed while it ran."
    if not action["background"]:
        try:
            return {"result": invoke(extension, account, action["id"], args, stopped=stopped)}
        except jobs.Cancelled as exc:
            raise ValueError(ended) from exc
    answer = {}
    try:
        job = start(extension, account, action, args, answer=answer)
    except HTTPException as exc:
        raise ValueError(exc.detail) from exc
    started(job)
    deadline = time.monotonic() + timeout
    while job and job["state"] in jobs.ACTIVE:
        if stopped():
            if "job" in answer:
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


def tick(extensions, at=None, *, only=None):
    """Only packages that opted into a trigger participate. The oldest
    last run has priority when several actions of one package are due."""
    if not extensions:
        return
    at = at or datetime.now(timezone.utc)
    columns = store.FIELDS.split(", ")
    account_fields = ", ".join("a." + column for column in columns)
    match = "AND a.user_id = ? AND a.extension_id = ? " if only else ""
    with connect_users_db() as conn:
        rows = conn.execute(f"SELECT {account_fields}, {schedules.FIELDS} FROM extension_schedules "
                            "JOIN extension_accounts a USING(user_id, extension_id) "
                            "WHERE enabled AND user_id IN (SELECT id FROM users WHERE is_guest = 0) "
                            f"{match}ORDER BY last, action", only or ()).fetchall()
    for row in rows:
        account = store.Account(*row[:len(columns)])
        timer = schedules.Trigger(*row[len(columns):])
        extension = extensions.get(account.key)
        if not extension or extension.retired.is_set():
            continue
        action = extension.action(extension.schedule_action(timer.action))
        if not action:
            continue
        try:
            slot = timer.due(account.local(at))
            if slot:
                start(extension, account, action, {}, trigger=(timer.action, slot), at=at)
        except HTTPException as exc:
            if exc.status_code != 429:  # a full account queue will get another turn
                log.exception("[extensions] failed to schedule %s", account.key)
        except Exception:
            log.exception("[extensions] failed to schedule %s", account.key)
