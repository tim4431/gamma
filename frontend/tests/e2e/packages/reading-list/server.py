"""A sample for the browser suite. A job keeps one list of papers per day,
and a scheduled one leaves a link to it in the Inbox. The suite answers the
request (backend/tests/extensions_e2e.py). A countdown lines up its next
step an hour later, a run of its own."""

import json


def validate(settings):
    topic = settings.get("topic", "")
    if not isinstance(topic, str):
        raise ValueError("Expected a topic.")
    return {"topic": topic.strip()}


def find(ctx, args):
    titles = json.loads(ctx.fetch_metadata("https://papers.example/" + ctx.settings["topic"]))
    day = ctx.now.date().isoformat()
    ctx.storage[day] = [{"id": f"{ctx.now:%y%m.%d}{number:03}", "title": title} for number, title in enumerate(titles, 1)]
    if ctx.scheduled:
        ctx.notify(f"{len(titles)} new papers", target=day)


def again(ctx, args):
    left = args.get("left", 0)
    if left > 0:
        ctx.queue("again", {"left": left - 1}, after=3600)


actions = {"find": find, "again": again}
