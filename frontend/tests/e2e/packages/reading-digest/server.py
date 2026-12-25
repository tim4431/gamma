"""A sample for the browser suite: chat actions, and an action that asks the
person's AI. The suite answers for the AI (backend/tests/extensions_e2e.py)."""


def listed(ctx, args):
    return ctx.storage.get("pages", [])[: args.get("limit", 20)]


def count(ctx, args):
    ctx.save("pages", lambda pages: [args["title"], *(pages or [])])


def write(ctx, args):
    # Saved before the AI is asked, so a refused request keeps it.
    ctx.save("tries", lambda tries: (tries or 0) + 1)
    text = ctx.ai.text("Sum up: " + "; ".join(ctx.storage.get("pages", [])))
    ctx.save("digest", lambda _: text)


actions = {"list": listed, "count": count, "write": write}
