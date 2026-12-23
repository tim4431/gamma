"""Named actions share a commit path across requests, jobs and optional schedules."""

import json
from dataclasses import dataclass, field
from datetime import datetime, timezone

from fastapi import HTTPException

from .. import collab, inbox, jobs, registry_http
from ..db import connect_users_db
from ..logbuf import log
from . import schedules, store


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
    _notices: list = field(default_factory=list)
    _dismissed: set = field(default_factory=set)

    def notify(self, message, target=""):
        _check_target(target)
        if not isinstance(message, str) or not message.strip():
            raise ValueError("Expected a nonempty Inbox message.")
        self._notices.append((target, message))

    def dismiss(self, target=""):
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
        current = conn.execute("SELECT 1 FROM extension_accounts WHERE user_id = ? AND extension_id = ? "
                               "AND revision = ? AND enabled", (*account.identity, account.revision)).fetchone()
        if not current or (trigger and not schedules.finish(conn, account, *trigger)):
            raise jobs.Cancelled()
        ctx.storage.commit(conn)
        conn.executemany("DELETE FROM inbox_items WHERE user_id = ? AND kind = 'extension' AND block_id = ? "
                         "AND thread_id = ?", [(*account.identity, target) for target in ctx._dismissed])
        for target, message in ctx._notices:
            inbox.extension_item(conn, *account.identity, target, f"{extension.manifest['name']} · {message}")
    if ctx._notices or ctx._dismissed:
        collab.publish_account(account.owner, inbox.NUDGE)


def invoke(extension, account, name, args, *, trigger=None, at=None, job=None):
    """No job is needed for an interactive request. Arguments and return
    values are private to this call, never copied into the jobs listing."""
    current = store.get(*account.identity)
    if not current.enabled or current.revision != account.revision:
        raise jobs.Cancelled()
    ctx = Context(current.local(at or datetime.now(timezone.utc)), json.loads(current.settings),
                  store.Storage(current), bool(trigger), job.progress if job else lambda **kwargs: None)
    result = extension.server.actions[name](ctx, args)
    if job:
        job.progress(stoppable=False)
    else:
        store.encoded(result, store.MAX_VALUE)
    _publish(extension, current, ctx, trigger)
    return result


def start(extension, account, action, args, *, trigger=None, at=None):
    at = at or datetime.now(timezone.utc)
    name = action["id"]

    def run(job):
        job.progress()
        if trigger:
            schedules.claim(account, *trigger, at)
        invoke(extension, account, name, args, trigger=trigger, at=at, job=job)
        return {"action": name}

    def ended(state):
        # A deliberate Stop must not turn into another automatic job a
        # minute later. Changes of revision already have their own schedule.
        if trigger and state == "cancelled":
            with connect_users_db() as conn:
                schedules.finish(conn, account, *trigger)

    try:
        return jobs.start(store.KIND, owner=account.owner, key=account.key,
                          title=f"{extension.manifest['name']} · {action['title']}",
                          params={"extension": account.key, "revision": account.revision, "scheduled": bool(trigger),
                                  "action": name, "hasArgs": bool(args)}, run=run, ended=ended)
    except jobs.Busy as exc:
        # Two button presses for the same empty invocation can share a job.
        # Never silently substitute one call's arguments for another's.
        previous = exc.job["params"]
        if not trigger and (args or previous.get("hasArgs") or previous.get("action") != name
                            or previous.get("revision") != account.revision):
            raise HTTPException(409, "Another action is running. Try again shortly.") from exc
        return exc.job


def tick(extensions, at=None):
    """Only packages that opted into a trigger participate. The oldest
    last run has priority when several actions of one package are due."""
    if not extensions:
        return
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
        extension = extensions.get(account.key)
        if not extension:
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
