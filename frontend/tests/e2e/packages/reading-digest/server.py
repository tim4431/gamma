"""A sample for the browser suite: chat actions, and actions that ask the
person's AI for a text and for a decision. The suite answers for the AI
(backend/tests/extensions_e2e.py)."""


def listed(ctx, args):
    return ctx.storage.get("pages", [])[: args.get("limit", 20)]


def count(ctx, args):
    ctx.save("pages", lambda pages: [args["title"], *(pages or [])])


def write(ctx, args):
    # Saved before the AI is asked, so a refused request keeps it.
    ctx.save("tries", lambda tries: (tries or 0) + 1)
    text = ctx.ai.text("Sum up: " + "; ".join(ctx.storage.get("pages", [])))
    ctx.save("digest", lambda _: text)


def pick(ctx, args):
    answers = ctx.ai.decide("A paper on optical tweezers.", [{"type": "choice", "name": "topic",
        "instructions": "Which topic is it?", "choices": [{"value": "optics"}, {"value": "biology"}]}])
    return answers[0]["choice"]


actions = {"list": listed, "count": count, "write": write, "pick": pick}
