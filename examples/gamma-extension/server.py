"""The actions that gamma.json declares. Each call sees only the storage of
the account it runs for."""


def total(ctx):
    # Counts from the first version are in the settings.
    return ctx.storage.get("count", ctx.settings.get("count", 0))


def count(ctx, args):
    """Changes something, so the assistant asks before it uses this."""
    title = args.get("title", "").strip()
    if not title:
        raise ValueError("Give the title of the page.")
    pages = ctx.storage.get("pages", [])
    # Gamma stores both together when the action ends without an error.
    ctx.storage["pages"] = [{"title": title, "day": ctx.now.date().isoformat()}, *pages][:200]
    ctx.storage["count"] = total(ctx) + 1
    return {"count": ctx.storage["count"]}


def list_pages(ctx, args):
    """Has "changes": false in gamma.json, so Gamma refuses a write here."""
    limit = max(1, args.get("limit", 20))
    return {"count": total(ctx), "pages": ctx.storage.get("pages", [])[:limit]}


def digest(ctx, args):
    """Works without AI too: then the digest is the list of titles."""
    pages = ctx.storage.get("pages", [])[:50]
    if not pages:
        raise ValueError("No page with a title yet. Ask the assistant to count one.")
    text = "\n".join("- " + page["title"] for page in pages)
    note = ""
    if ctx.ai.available:
        try:
            text = ctx.ai.text("What do these pages have in common? Answer in two plain sentences.\n\n" + text)
        except ctx.ai.Error as exc:
            note = str(exc)
    # Stored at once, whatever else was stored during the request. A write to
    # ctx.storage would be refused if a page was counted meanwhile.
    ctx.save("digest", lambda old: {"day": ctx.now.date().isoformat(), "text": text, "note": note})


actions = {"count": count, "list": list_pages, "digest": digest}
