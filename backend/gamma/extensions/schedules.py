"""Optional triggers for named background actions. Scheduling has no say
in what an action returns, stores, presents or sends to the Inbox."""

from dataclasses import dataclass

from .. import cron, jobs
from ..db import connect_users_db

ATTEMPTS = 3
RETRY_SECONDS = 15 * 60
FIELDS = "action, cron, last, attempted, attempts, retry_after"


@dataclass(frozen=True)
class Trigger:
    action: str
    expression: str
    last: str
    attempted: str
    attempts: int
    retry_after: float

    def due(self, local):
        # Only catch up the newest missed minute today. The local wall
        # minute doubles as an idempotency key across daylight saving folds.
        slot = cron.latest_today(self.expression, local)
        if not slot or slot <= self.last:
            return None
        if slot == self.attempted and (self.attempts >= ATTEMPTS or local.timestamp() < self.retry_after):
            return None
        return slot


def configured(account, extension):
    with connect_users_db() as conn:
        rows = conn.execute("SELECT action, cron FROM extension_schedules WHERE user_id = ? AND extension_id = ?",
                            account.identity)
        return {extension.schedule_action(name) or name: expr for name, expr in rows}


def validate(extension, values, at):
    if values is None:
        return None
    result = {}
    for name, expr in values.items():
        if not name or not extension.schedule_action(name):
            raise ValueError("Choose a schedulable background action.")
        # This also catches impossible combinations like 31 February.
        cron.next_run(expr, at)
        result[name] = " ".join(expr.split())
    return result


def save(conn, account, schedules, local, reset):
    """An unchanged trigger keeps its place during an unrelated edit.
    A change of zone or reactivation starts from the current wall minute."""
    if schedules is None and not reset:
        return
    now = local.strftime("%Y-%m-%dT%H:%M")
    if reset:
        conn.execute("UPDATE extension_schedules SET last = ?, attempted = '', attempts = 0, retry_after = 0 "
                     "WHERE user_id = ? AND extension_id = ?", (now, *account.identity))
    if schedules is None:
        return
    previous = dict(conn.execute("SELECT action, cron FROM extension_schedules WHERE user_id = ? AND extension_id = ?",
                                 account.identity))
    conn.executemany("DELETE FROM extension_schedules WHERE user_id = ? AND extension_id = ? AND action = ?",
                     [(*account.identity, action) for action in previous.keys() - schedules.keys()])
    conn.executemany("INSERT OR REPLACE INTO extension_schedules (user_id, extension_id, action, cron, last) "
                     "VALUES (?, ?, ?, ?, ?)", [(*account.identity, name, expr, now)
                                                 for name, expr in schedules.items() if previous.get(name) != expr])


def claim(account, name, slot, at):
    """Reserve a retry before network I/O. A restart can retry a missed
    run, with a limit even when the previous worker never came back."""
    with connect_users_db() as conn:
        change = conn.execute(
            "UPDATE extension_schedules SET attempted = ?, attempts = CASE WHEN attempted = ? "
            "THEN attempts + 1 ELSE 1 END, retry_after = ? "
            "WHERE user_id = ? AND extension_id = ? AND action = ? AND last < ? "
            "AND (attempted != ? OR (attempts < ? AND retry_after <= ?)) "
            "AND EXISTS (SELECT 1 FROM extension_accounts WHERE user_id = ? AND extension_id = ? "
            "AND revision = ? AND enabled)",
            (slot, slot, at.timestamp() + RETRY_SECONDS, *account.identity, name,
             slot, slot, ATTEMPTS, at.timestamp(), *account.identity, account.revision))
        if not change.rowcount:
            raise jobs.Cancelled()


def finish(conn, account, name, slot):
    changed = conn.execute(
        "UPDATE extension_schedules SET last = ?, attempts = 0, retry_after = 0 "
        "WHERE user_id = ? AND extension_id = ? AND action = ? AND last < ? "
        "AND EXISTS (SELECT 1 FROM extension_accounts WHERE user_id = ? AND extension_id = ? AND revision = ?)",
        (slot, *account.identity, name, slot, *account.identity, account.revision))
    return bool(changed.rowcount)
