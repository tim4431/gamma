"""Private preferences, optional schedules and versioned key/value storage."""

import json
import secrets
from collections.abc import MutableMapping
from contextlib import nullcontext
from dataclasses import dataclass
from datetime import datetime, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import HTTPException

from .. import collab, inbox, jobs
from ..db import connect_users_db, page_now
from . import Extension, schedules as timers
from .manifest import API_VERSION

FIELDS = "user_id, extension_id, revision, enabled, settings, zone, storage_version, grants, ai_model, ai_day, ai_calls"
MAX_VALUE = 1024 * 1024
MAX_TOTAL = 32 * MAX_VALUE
MAX_KEYS = 512
MAX_SETTINGS = 32 * 1024
ATTEMPTS = 20         # of one ctx.save against other writes
KIND = "extension"
NUDGE = {"t": "extensions"}
INSTALL = "extension.install:"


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


def encoded(value, limit):
    try:
        raw = json.dumps(value, ensure_ascii=False, allow_nan=False)
    except TypeError as exc:
        raise ValueError("Extension data must be JSON.") from exc
    if len(raw.encode()) > limit:
        raise ValueError("Extension data exceeds the size limit.")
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
    items = []
    for key, extension in registry.installed.items():
        account = saved.pop(key, None) or Account(owner, key)
        item = {**extension.manifest, "revision": account.revision, "enabled": bool(account.enabled)}
        if item["permissions"]:
            item.update(grants=json.loads(account.grants), aiModel=account.ai_model,
                        aiToday={"used": ai.used(account), "limit": ai.DAILY_LIMIT})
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
        _stop(account)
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
        _stop(account)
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
        raw = encoded(extension.validate(values), MAX_SETTINGS)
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
            raise HTTPException(409, "Extension settings changed. Reopen the extension and try again.")
        if enabled:
            timers.save(conn, old, schedules, local, reset=not old.enabled or zone != old.zone)
        else:
            conn.execute("UPDATE inbox_items SET archived_at = ? WHERE user_id = ? AND kind = 'extension' "
                         "AND block_id = ? AND archived_at IS NULL", (page_now(), *old.identity))
    _stop(old)
    collab.publish_account(old.owner, NUDGE)
    if not enabled:
        collab.publish_account(old.owner, inbox.NUDGE)


def reconfigure(conn, account, raw):
    """An action's own change of the settings (``ctx.configure``), in the
    transaction that publishes it and after everything else in there, since
    the account has a new revision from here on."""
    conn.execute("UPDATE extension_accounts SET settings = ?, revision = ? "
                 "WHERE user_id = ? AND extension_id = ? AND revision = ?",
                 (raw, secrets.token_hex(12), *account.identity, account.revision))


def stopped(account):
    """Tell everybody that the revision ``account`` has is over."""
    _stop(account)
    collab.publish_account(account.owner, NUDGE)


def _stop(account):
    # Never acquire the job lock inside a users.db write transaction.
    job = jobs.latest(account.owner, KIND, account.key)
    if job and job["state"] in jobs.ACTIVE and job["params"].get("revision") == account.revision:
        cancel(job["id"])


def cancel(job_id):
    """Stop a job, unless it is storing its result already."""
    try:
        jobs.cancel(job_id)
    except HTTPException as exc:
        if exc.status_code != 409:
            raise


def forget(account):
    with connect_users_db() as conn:
        removed = conn.execute("DELETE FROM extension_accounts WHERE user_id = ? AND extension_id = ? "
                               "AND revision = ?", (*account.identity, account.revision))
        if not removed.rowcount:
            raise HTTPException(409, "Extension settings changed. Reload and try again.")
        conn.execute("DELETE FROM extension_storage WHERE user_id = ? AND extension_id = ?", account.identity)
        conn.execute("DELETE FROM extension_schedules WHERE user_id = ? AND extension_id = ?", account.identity)
        conn.execute("DELETE FROM inbox_items WHERE user_id = ? AND kind = 'extension' AND block_id = ?",
                     account.identity)
    _stop(account)
    collab.publish_account(account.owner, NUDGE)
    collab.publish_account(account.owner, inbox.NUDGE)


def view(account, extension):
    job = jobs.latest(account.owner, KIND, account.key)
    if job and job["params"].get("revision") != account.revision:
        job = None
    if job and job["state"] == "done":
        # The job may have committed just after the route read the account.
        # Returning an idle state must include the published storage version.
        latest = get(*account.identity)
        if latest.revision == account.revision:
            account = latest
    return {"revision": account.revision, "settings": json.loads(account.settings),
            "permissions": {name: allowed(account, extension, name) for name in extension.manifest["permissions"]},
            "zone": account.zone, "schedules": timers.configured(account, extension),
            "storageVersion": account.storage_version, "running": bool(job and job["state"] in jobs.ACTIVE),
            "error": job["error"] if job and job["state"] == "failed" else ""}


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
        self.pending[key] = encoded(value, MAX_VALUE)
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
                raise jobs.Cancelled()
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
        count, total = conn.execute("SELECT COUNT(*), SUM(length(CAST(data AS BLOB))) FROM extension_storage "
                                    "WHERE user_id = ? AND extension_id = ?", old.identity).fetchone()
        if count > MAX_KEYS or (total or 0) > MAX_TOTAL:
            raise ValueError("Extension storage is full.")
        return old.storage_version + 1
