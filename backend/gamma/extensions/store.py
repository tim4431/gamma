"""Private preferences, optional schedules and versioned key/value storage.

A package's calls belong to the account's revision they were admitted
under (runner.py). Lock order: the registry's ``lock``, then ``dispatch``,
then the jobs' own lock, none of them taken inside a users.db write.
``dispatch`` makes an admission's revision check and its ``jobs.start`` one
step (``runner.admit``) against the stop that ends a revision's calls
(``_stop``), which runs under it after the write that ended the revision:
by then a call of the old revision is either refused or in the line, where
the stop finds it. A job's ``ended`` hook never takes ``dispatch``: a stop
tells the hooks of the calls it ends while it holds it.
"""

import json
import secrets
import threading
from collections.abc import MutableMapping
from contextlib import nullcontext
from dataclasses import dataclass
from datetime import datetime, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import HTTPException

from .. import ai_usage, collab, inbox, jobs
from ..db import connect_users_db, page_now
from . import Extension, schedules as timers
from .manifest import API_VERSION

FIELDS = "user_id, extension_id, revision, enabled, settings, zone, storage_version, grants, ai_model, ai_day, ai_calls"
ATTEMPTS = 20         # of one ctx.save against other writes
KIND = "extension"
NUDGE = {"t": "extensions"}
INSTALL = "extension.install:"
STALE = "Extension settings changed. Reopen the extension and try again."
# Why Gamma ended a package's call: the word its row keeps (``jobs.Cancelled``,
# ``state.last.reason``) and the sentence that is its ``error``. The task tray
# shows that sentence translated (``t(task.error)``), so
# frontend/src/tasks/taskKinds.js names these four with ``T()`` for the catalog:
# a change here changes them there.
ENDED = {"settings": "Stopped because the extension's settings changed.",
         "disabled": "The extension was disabled.",
         "updated": "The extension was updated or removed.",
         "read_only": "Stopped because this server is read-only."}
dispatch = threading.Lock()   # the module's lock order


def ended(cause):
    """The ``jobs.Cancelled`` that ends a call for ``cause`` (``ENDED``)."""
    return jobs.Cancelled(cause, ENDED[cause])


def ending(extension, account, current):
    """Why a call of ``account``'s revision may not run or store any more,
    as the ``jobs.Cancelled`` to raise, from ``current``, the account read
    now; None while it may. The runner and ``ctx.ai`` share it, so a row
    never reads a bare "Stopped" for a change Gamma made."""
    if extension.retired.is_set():
        return ended("updated")
    if not current.enabled:
        return ended("disabled")
    if current.revision != account.revision:
        return ended("settings")
    return None


class Changed(HTTPException):
    """A 409 of an extension route that names what changed since the page
    read it, in a word a program can test beside the sentence: "settings"
    (the account's revision), "build" (the package), "storage" (its data).
    The app answers it as ``{"detail", "kind"}`` (app.py)."""

    def __init__(self, kind, sentence):
        super().__init__(409, sentence)
        self.kind = kind


@dataclass(frozen=True)
class Account:
    owner: str
    key: str
    revision: str = ""
    enabled: int = 0
    settings: str = "{}"
    zone: str = "UTC"
    storage_version: int = 0
    grants: str = "{}"
    ai_model: str = ""
    ai_day: str = ""
    ai_calls: int = 0

    @property
    def identity(self):
        return self.owner, self.key

    def local(self, at):
        return at.astimezone(zone_for(self.zone))


def zone_for(zone):
    try:
        return timezone.utc if zone == "UTC" else ZoneInfo(zone)
    except (ZoneInfoNotFoundError, ValueError) as exc:
        raise ValueError("Enter a time zone such as America/Los_Angeles or UTC.") from exc


def encoded(value):
    try:
        raw = json.dumps(value, ensure_ascii=False, allow_nan=False)
        raw.encode()     # half a surrogate pair fits neither the database nor a response
    except (TypeError, ValueError) as exc:
        raise ValueError("Extension data must be JSON.") from exc
    return raw


def get(owner, key):
    with connect_users_db() as conn:
        row = conn.execute(f"SELECT {FIELDS} FROM extension_accounts WHERE user_id = ? AND extension_id = ?",
                           (owner, key)).fetchone()
    return Account(*row) if row else Account(owner, key)


def allowed(account, extension, name):
    """Whether this account lets the package do ``name``: its loaded version
    asks for it and the person said yes."""
    return name in extension.manifest["permissions"] and json.loads(account.grants).get(name) is True


def catalog(owner, registry):
    with registry.lock:
        return [{**item, "source": registry.sources[item["id"]]} if item["id"] in registry.sources else item
                for item in _items(owner, registry)]


def _items(owner, registry):
    with connect_users_db() as conn:
        rows = [Account(*row) for row in conn.execute(
            f"SELECT {FIELDS} FROM extension_accounts WHERE user_id = ?", (owner,))]
    saved = {account.key: account for account in rows}
    from . import ai     # it imports this module
    usage = ai_usage.today(owner)   # one query for every package
    items = []
    for key, extension in registry.installed.items():
        account = saved.pop(key, None) or Account(owner, key)
        item = {**extension.manifest, "revision": account.revision, "enabled": bool(account.enabled)}
        if item["permissions"]:
            day = ai.today(account, usage)
            item.update(grants=json.loads(account.grants), aiModel=account.ai_model,
                        aiToday={"used": day.pop("requests"), **day})
        items.append(item)
    for key, info in registry.incompatible.items():
        account = saved.pop(key, None) or Account(owner, key)
        items.append({**info, "revision": account.revision, "enabled": False, "incompatible": True,
                      "hostApiVersion": API_VERSION})
    for key, account in saved.items():
        items.append({"id": key, "name": key, "revision": account.revision, "enabled": False, "missing": True})
    return items


def package_sources():
    """The server's pointers to managed code. Only an admin installation
    can write one, never an account preference or an extension's storage."""
    with connect_users_db() as conn:
        rows = conn.execute("SELECT key, value FROM settings WHERE key GLOB ? ORDER BY key",
                            (INSTALL + "*",)).fetchall()
    return [(name.removeprefix(INSTALL), value) for name, value in rows]


def _renew(conn, key, keep):
    """Give every account of a package a new revision, so nothing that runs
    now can store a result later. Returns the accounts as they were. A
    removed package loses its permissions too: another one may come under
    the same id."""
    previous = [Account(*row) for row in conn.execute(
        f"SELECT {FIELDS} FROM extension_accounts WHERE extension_id = ?", (key,))]
    conn.execute("UPDATE extension_accounts SET enabled = enabled AND ?, revision = lower(hex(randomblob(12))), "
                 "grants = CASE WHEN ? THEN grants ELSE '{}' END, ai_model = CASE WHEN ? THEN ai_model ELSE '' END "
                 "WHERE extension_id = ?", (keep, keep, keep, key))
    return previous


def packages_switched(keys, publish):
    """Managed code stops for everybody, or comes back. Each account keeps
    its activation, settings and schedules. The caller holds the registry
    lock, as for ``package_changed``."""
    with connect_users_db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        previous = [account for key in keys for account in _renew(conn, key, True)]
    publish()
    for account in previous:
        _stop(account, "updated")
    for owner in {account.owner for account in previous}:
        collab.publish_account(owner, NUDGE)


def package_changed(key, *, source, updating, publish):
    """Commit the server's pointer and account revisions together. A crash
    before commit leaves an unreferenced code tree. A crash after it loads
    the new code at startup. Only an in-place update keeps activations."""
    with connect_users_db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        if source is None:
            conn.execute("DELETE FROM settings WHERE key = ?", (INSTALL + key,))
        else:
            conn.execute("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)",
                         (INSTALL + key, json.dumps(source), page_now()))
        previous = _renew(conn, key, updating)
        if not updating:
            conn.execute("UPDATE inbox_items SET archived_at = ? WHERE kind = 'extension' AND block_id = ? "
                         "AND archived_at IS NULL", (page_now(), key))
    # The caller holds the registry lock until the in-memory switch is complete.
    publish()
    for account in previous:
        _stop(account, "updated")
        collab.publish_account(account.owner, NUDGE)
        if not updating:
            collab.publish_account(account.owner, inbox.NUDGE)


def granted(extension, old, answers):
    """The account's answers with these over them, as stored."""
    unknown = set(answers) - set(extension.manifest["permissions"])
    if unknown:
        raise ValueError("This extension does not ask for: " + ", ".join(sorted(unknown)))
    return json.dumps({**json.loads(old.grants), **answers})


def save(extension: Extension, old: Account, *, enabled, settings=None, zone=None, schedules=None,
         grants=None, ai_model=None, at=None, held=nullcontext()):
    """Change preferences and invalidate workers using the old revision.
    ``held`` is entered for the write alone, after the package's own code
    ran: that code must not run under the registry lock."""
    # Permissions change without the package's code, so that a broken
    # package can still be denied one.
    own = not (enabled and old.enabled and settings is None and zone is None and schedules is None
               and (grants is not None or ai_model is not None))
    zone = old.zone if zone is None or not enabled else zone
    local = (at or datetime.now(timezone.utc)).astimezone(zone_for(zone))
    raw = old.settings
    if enabled and own:
        schedules = timers.validate(extension, schedules, local)
        values = json.loads(raw) if settings is None else settings
        raw = encoded(extension.validate(values))
    grants = old.grants if grants is None else granted(extension, old, grants)
    ai_model = old.ai_model if ai_model is None else ai_model
    revision = secrets.token_hex(12)
    with held, connect_users_db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        if not conn.execute("SELECT 1 FROM users WHERE id = ? AND is_guest = 0", (old.owner,)).fetchone():
            raise HTTPException(403, "This account is unavailable.")
        if old.revision:
            changes = conn.execute(
                "UPDATE extension_accounts SET revision = ?, enabled = ?, settings = ?, zone = ?, grants = ?, "
                "ai_model = ? WHERE user_id = ? AND extension_id = ? AND revision = ?",
                (revision, enabled, raw, zone, grants, ai_model, *old.identity, old.revision))
        else:
            changes = conn.execute(
                "INSERT OR IGNORE INTO extension_accounts (user_id, extension_id, revision, enabled, settings, zone, "
                "grants, ai_model) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (*old.identity, revision, enabled, raw, zone, grants, ai_model))
        if not changes.rowcount:
            raise Changed("settings", STALE)
        if enabled:
            timers.save(conn, old, schedules, local, reset=not old.enabled or zone != old.zone)
        else:
            conn.execute("UPDATE inbox_items SET archived_at = ? WHERE user_id = ? AND kind = 'extension' "
                         "AND block_id = ? AND archived_at IS NULL", (page_now(), *old.identity))
    _stop(old, "settings" if enabled else "disabled")
    collab.publish_account(old.owner, NUDGE)
    if not enabled:
        collab.publish_account(old.owner, inbox.NUDGE)


def reconfigure(conn, account, raw):
    """An action's own change of the settings (``ctx.configure``), in the
    transaction that publishes it and after everything else in there, since
    the account has a new revision from here on. Returns that revision."""
    revision = secrets.token_hex(12)
    conn.execute("UPDATE extension_accounts SET settings = ?, revision = ? "
                 "WHERE user_id = ? AND extension_id = ? AND revision = ?",
                 (raw, revision, *account.identity, account.revision))
    return revision


def stopped(account):
    """Tell everybody that the revision ``account`` has is over."""
    _stop(account, "settings")
    collab.publish_account(account.owner, NUDGE)


def _stop(account, cause):
    """End the calls of the revision ``account`` has, running and waiting,
    for ``cause`` (``ENDED``), after the write that ended it, under
    ``dispatch`` (the module's lock order)."""
    with dispatch:
        jobs.cancel_all(KIND, account.key, account.owner, account.revision, cause=cause, sentence=ENDED[cause])


def cancel(job_id):
    """Stop a job, unless it is storing its result already, and return it as
    it reads then: still running, no longer stoppable, for one past its last
    stop."""
    try:
        return jobs.cancel(job_id)
    except HTTPException as exc:
        if exc.status_code != 409:
            raise
    return jobs.get(job_id)


def forget(account):
    with connect_users_db() as conn:
        removed = conn.execute("DELETE FROM extension_accounts WHERE user_id = ? AND extension_id = ? "
                               "AND revision = ?", (*account.identity, account.revision))
        if not removed.rowcount:
            raise Changed("settings", "Extension settings changed. Reload and try again.")
        conn.execute("DELETE FROM extension_storage WHERE user_id = ? AND extension_id = ?", account.identity)
        conn.execute("DELETE FROM extension_schedules WHERE user_id = ? AND extension_id = ?", account.identity)
        conn.execute("DELETE FROM inbox_items WHERE user_id = ? AND kind = 'extension' AND block_id = ?",
                     account.identity)
    _stop(account, "disabled")
    # Allowed only while disabled, so nothing of it is running: its ended
    # calls go too, so no earlier install's reads as the page's last.
    jobs.drop_finished(account.owner, KIND, account.key)
    collab.publish_account(account.owner, NUDGE)
    collab.publish_account(account.owner, inbox.NUDGE)


def _reason(job):
    """How a call ended, in a word (``state.last.reason``)."""
    if job["state"] == "done":
        return ""
    if job["state"] == "failed":
        return "interrupted" if job["error"] == jobs.INTERRUPTED else "error"
    result = job.get("result")
    return (result.get("cause") if isinstance(result, dict) else "") or "stopped"


def _follow_up(job):
    """Why the follow-up a call lined up didn't enter the line
    (``state.last.followUp``), "" when it did or there was none."""
    result = job.get("result")
    return (result.get("followUp") if isinstance(result, dict) else "") or ""


def view(account, extension):
    """The page's state. ``job``, ``waiting`` and ``last`` are the package's
    line, whatever revision a call has: a call of an older one still shows
    while it stops. ``running`` and ``error`` keep their first meaning for
    released apps: the newest call of this revision runs, or waits and is
    due (not only for its time), or it failed."""
    from . import ai     # it imports this module
    line = jobs.line(account.owner, KIND, account.key)
    active, last = line["active"], line["last"]
    current = [job for job in active if job["params"].get("revision") == account.revision]
    if last and last["state"] == "done":
        # The job may have committed just after the route read the account.
        # Returning an idle state must include the published storage version.
        latest = get(*account.identity)
        if latest.revision == account.revision:
            account = latest
    running = next((job for job in active if job["state"] == "running"), None)
    failed = (last and not current and last["state"] == "failed"
              and last["params"].get("revision") == account.revision)
    return {"revision": account.revision, "settings": json.loads(account.settings),
            "permissions": {name: allowed(account, extension, name) for name in extension.manifest["permissions"]},
            "zone": account.zone, "schedules": timers.configured(account, extension),
            "storageVersion": account.storage_version,
            "running": any(job["waitsFor"] != "time" for job in current),
            "error": last["error"] if failed else "",
            "job": running and {
                "id": running["id"], "action": running["params"].get("action", ""),
                "state": "stopping" if running["stopping"] else "running", "started": running["started_at"],
                "scheduled": bool(running["params"].get("scheduled")),
                "queuedBy": running["params"].get("queuedBy", ""),
                "progress": {"done": running["progress"].get("done"), "total": running["progress"].get("total"),
                             "message": running["progress"].get("item")}},
            "waiting": [{"id": job["id"], "action": job["params"].get("action", ""),
                         "scheduled": bool(job["params"].get("scheduled")),
                         "queuedBy": job["params"].get("queuedBy", ""), "after": job["params"].get("after") or None,
                         "waitsFor": job["waitsFor"]} for job in active if job["state"] == "queued"],
            "last": last and {"id": last["id"], "action": last["params"].get("action", ""), "state": last["state"],
                              "reason": _reason(last), "error": last["error"], "finished": last["finished_at"],
                              "followUp": _follow_up(last)},
            "host": {"apiVersion": API_VERSION},
            **({"ai": ai.page_state(account, extension)} if "ai" in extension.manifest["permissions"] else {})}


def check_key(key):
    if not isinstance(key, str) or not key or len(key) > 256 or "\x00" in key:
        raise ValueError("Use a storage key of 1 to 256 characters.")


def entries(account):
    with connect_users_db() as conn:
        rows = conn.execute("SELECT key, updated FROM extension_storage WHERE user_id = ? AND extension_id = ? "
                            "ORDER BY key", account.identity)
        return [{"key": key, "updated": updated} for key, updated in rows]


class Conflict(ValueError):
    """Another invocation changed the data before this write committed."""

    def __init__(self):
        super().__init__("Extension data changed. Reload the extension and try again.")


class Storage(MutableMapping):
    """Stage only the writes, without a DB lock across extension code or
    network I/O. The activation and data versions are compared on commit."""

    def __init__(self, account, *, reads=False):
        self.account = account
        self.reads = reads      # an action that says it changes nothing
        self.saved = False      # ``save`` stored something already
        self.pending = {}
        self.removed = set()

    def __getitem__(self, key):
        check_key(key)
        if key in self.pending:
            return json.loads(self.pending[key])
        if key not in self.removed:
            with connect_users_db() as conn:
                row = conn.execute("SELECT data FROM extension_storage WHERE user_id = ? AND extension_id = ? "
                                   "AND key = ?", (*self.account.identity, key)).fetchone()
                if row:
                    return json.loads(row[0])
        raise KeyError(key)

    def __iter__(self):
        keys = {entry["key"] for entry in entries(self.account)}
        return iter(sorted((keys | self.pending.keys()) - self.removed))

    def __len__(self):
        return sum(1 for _ in self)

    def _stage(self):
        if self.reads:
            raise ValueError("This action says that it changes nothing.")
        if self.saved:
            raise ValueError("An action that uses ctx.save cannot write to ctx.storage as well.")

    def __setitem__(self, key, value):
        self._stage()
        check_key(key)
        self.pending[key] = encoded(value)
        self.removed.discard(key)

    def __delitem__(self, key):
        if key not in self:
            raise KeyError(key)
        self.discard(key)

    def discard(self, key):
        self._stage()
        check_key(key)
        self.pending.pop(key, None)
        self.removed.add(key)

    def save(self, key, change):
        """Store one value now. ``change`` gets the current one, or None, and
        returns the new one, or None to remove it. It runs again when
        something else was stored in between, so neither write is lost."""
        if self.reads or self.pending or self.removed:
            self._stage()
            raise ValueError("An action that writes to ctx.storage cannot use ctx.save as well.")
        for _ in range(ATTEMPTS):
            now = get(*self.account.identity)
            if not now.enabled or now.revision != self.account.revision:
                raise ended("settings" if now.enabled else "disabled")
            one = Storage(now)
            value = change(one.get(key))
            if value is None:
                one.discard(key)
            else:
                one[key] = value
            try:
                with connect_users_db() as conn:
                    one.commit(conn)
            except Conflict:
                continue
            self.saved = True
            return
        raise Conflict()

    def commit(self, conn):
        """Caller holds the write lock. A competing write invalidates the
        whole change including any Inbox or schedule writes."""
        old = self.account
        if not self.pending and not self.removed:
            return old.storage_version
        changed = conn.execute(
            "UPDATE extension_accounts SET storage_version = storage_version + 1 "
            "WHERE user_id = ? AND extension_id = ? AND enabled AND revision = ? AND storage_version = ?",
            (*old.identity, old.revision, old.storage_version))
        if not changed.rowcount:
            raise Conflict()
        conn.executemany("DELETE FROM extension_storage WHERE user_id = ? AND extension_id = ? AND key = ?",
                         [(*old.identity, key) for key in self.removed])
        updated = page_now()
        conn.executemany("INSERT OR REPLACE INTO extension_storage (user_id, extension_id, key, updated, data) "
                         "VALUES (?, ?, ?, ?, ?)",
                         [(*old.identity, key, updated, raw) for key, raw in self.pending.items()])
        return old.storage_version + 1
