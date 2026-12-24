"""Five-field numeric cron shared by scheduled tasks. The caller decides
what to do with missed runs and how often a particular task may run."""

import re
from datetime import timedelta, timezone


class TaskError(ValueError):
    pass


def cron_fields(expression):
    """Numeric cron: wildcard, list, inclusive range and positive step.

    Sunday is 0 or 7. Restricted day fields use standard cron OR semantics.
    """
    fields = expression.split()
    if len(fields) != 5 or len(expression) > 200:
        raise TaskError("Use five cron fields: minute hour day-of-month month weekday.")
    parsed = []
    for field, (low, high) in zip(fields, [(0, 59), (0, 23), (1, 31), (1, 12), (0, 7)]):
        values = set()
        for item in field.split(','):
            match = re.fullmatch(r'(\*|\d+(?:-\d+)?)(?:/(\d+))?', item)
            if not match:
                raise TaskError(f"Invalid cron field: {field}")
            base, step = match.groups()
            step = int(step or 1)
            if step < 1 or step > high - low + 1:
                raise TaskError(f"Invalid step in cron field: {field}")
            if base == '*':
                start, end = low, high
            elif '-' in base:
                start, end = map(int, base.split('-'))
            else:
                start = int(base)
                end = high if match.group(2) else start
            if not low <= start <= end <= high:
                raise TaskError(f"Cron field {field} must be between {low} and {high}.")
            values.update(range(start, end + 1, step))
        parsed.append(values)
    if 7 in parsed[4]:
        parsed[4].remove(7)
        parsed[4].add(0)
    return fields, parsed


def _matches(day, fields, days, months, weekdays):
    dom, dow = day.day in days, (day.weekday() + 1) % 7 in weekdays
    restricted = not fields[2].startswith('*') and not fields[4].startswith('*')
    return day.month in months and ((dom or dow) if restricted else (dom and dow))


def latest_today(expression, local):
    """Most recent matching wall minute today. Compare wall times so a
    skipped minute can catch up, and a repeated one has the same key."""
    fields, (minutes, hours, days, months, weekdays) = cron_fields(expression)
    if not _matches(local, fields, days, months, weekdays):
        return None
    for hour in sorted(hours, reverse=True):
        if hour > local.hour:
            continue
        minute = max((m for m in minutes if hour < local.hour or m <= local.minute), default=None)
        if minute is not None:
            return local.replace(hour=hour, minute=minute).strftime("%Y-%m-%dT%H:%M")
    return None


def next_run(expression, after):
    fields, (minutes, hours, days, months, weekdays) = cron_fields(expression)
    after = after.astimezone(timezone.utc)
    date = after.replace(hour=0, minute=0, second=0, microsecond=0)
    for offset in range(366 * 5):
        day = date + timedelta(days=offset)
        if not _matches(day, fields, days, months, weekdays):
            continue
        for hour in sorted(hours):
            for minute in sorted(minutes):
                candidate = day.replace(hour=hour, minute=minute)
                if candidate > after:
                    return candidate.isoformat()
    raise TaskError("This schedule has no run in the next five years. Check the date fields.")
