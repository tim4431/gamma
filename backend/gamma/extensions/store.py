"""Private preferences, optional schedules and versioned key/value storage."""

import json
import secrets
from collections.abc import MutableMapping
from dataclasses import dataclass
from datetime import datetime, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import HTTPException

from .. import collab, inbox, jobs
from ..db import connect_users_db, page_now
from . import Extension, schedules as timers
from .manifest import API_VERSION

FIELDS = "user_id, extension_id, revision, enabled, settings, zone, storage_version"
MAX_VALUE = 1024 * 1024
MAX_TOTAL = 32 * MAX_VALUE
MAX_KEYS = 512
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
    raw = json.dumps(value, ensure_ascii=False, allow_nan=False)
    if len(raw.encode()) > limit:
        raise ValueError("Extension data exceeds the size limit.")
    return raw


def get(owner, key):
    with connect_users_db() as conn:
        row = conn.execute(f"SELECT {FIELDS} FROM extension_accounts WHERE user_id = ? AND extension_id = ?",
                           (owner, key)).fetchone()
    return Account(*row) if row else Account(owner, key)


def catalog(owner, registry):
    with registry.lock:
        return [{**item, "source": registry.sources[item["id"]]} if item["id"] in registry.sources else item
                for item in _items(owner, registry)]


def _items(owner, registry):
    with connect_users_db() as conn:
        rows = conn.execute("SELECT extension_id, revision, enabled FROM extension_accounts WHERE user_id = ?",
                            (owner,)).fetchall()
    saved = {key: (revision, bool(enabled)) for key, revision, enabled in rows}
    items = []
    for key, extension in registry.installed.items():
        revision, enabled = saved.pop(key, ("", False))
        items.append({**extension.manifest, "revision": revision, "enabled": enabled})
    for key, info in registry.incompatible.items():
        revision, _ = saved.pop(key, ("", False))
        items.append({**info, "revision": revision, "enabled": False, "incompatible": True,
                      "hostApiVersion": API_VERSION})
    for key, (revision, _) in saved.items():
        items.append({"id": key, "name": key, "revision": revision, "enabled": False, "missing": True})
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
    now can store a result later. Returns the accounts as they were."""
    previous = [Account(*row) for row in conn.execute(
        f"SELECT {FIELDS} FROM extension_accounts WHERE extension_id = ?", (key,))]
    conn.execute("UPDATE extension_accounts SET enabled = enabled AND ?, revision = lower(hex(randomblob(12))) "
                 "WHERE extension_id = ?", (keep, key))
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


def save(extension: Extension, old: Account, *, enabled, settings=None, zone=None, schedules=None, at=None):
    """Change preferences and invalidate workers using the old revision."""
    zone = old.zone if zone is None or not enabled else zone
    local = (at or datetime.now(timezone.utc)).astimezone(zone_for(zone))
    raw = old.settings
    if enabled:
        schedules = timers.validate(extension, schedules, local)
        values = json.loads(raw) if settings is None else settings
        raw = encoded(extension.validate(values), 32 * 1024)
    revision = secrets.token_hex(12)
    with connect_users_db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        if not conn.execute("SELECT 1 FROM users WHERE id = ? AND is_guest = 0", (old.owner,)).fetchone():
            raise HTTPException(403, "This account is unavailable.")
        if old.revision:
            changes = conn.execute(
                "UPDATE extension_accounts SET revision = ?, enabled = ?, settings = ?, zone = ? "
                "WHERE user_id = ? AND extension_id = ? AND revision = ?",
                (revision, enabled, raw, zone, *old.identity, old.revision))
        else:
            changes = conn.execute(
                "INSERT OR IGNORE INTO extension_accounts (user_id, extension_id, revision, enabled, settings, zone) "
                "VALUES (?, ?, ?, ?, ?, ?)", (*old.identity, revision, enabled, raw, zone))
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


def _stop(account):
    # Never acquire the job lock inside a users.db write transaction.
    job = jobs.latest(account.owner, KIND, account.key)
    if job and job["state"] in jobs.ACTIVE and job["params"].get("revision") == account.revision:
        try:
            jobs.cancel(job["id"])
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

    def __init__(self, account):
        self.account = account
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

    def __setitem__(self, key, value):
        check_key(key)
        self.pending[key] = encoded(value, MAX_VALUE)
        self.removed.discard(key)

    def __delitem__(self, key):
        if key not in self:
            raise KeyError(key)
        self.discard(key)

    def discard(self, key):
        check_key(key)
        self.pending.pop(key, None)
        self.removed.add(key)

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
