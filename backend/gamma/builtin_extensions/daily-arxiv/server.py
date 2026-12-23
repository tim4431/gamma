"""Daily arXiv for Gamma. Only the selected categories leave the server."""

import re
import unicodedata
from xml.etree import ElementTree as ET

ATOM = "{http://www.w3.org/2005/Atom}"
ARXIV = "{http://arxiv.org/schemas/atom}"
DC = "{http://purl.org/dc/elements/1.1/}"
DEFAULT_CATEGORIES = ["quant-ph", "physics.atom-ph", "cond-mat.quant-gas", "physics.optics"]
CATEGORY = re.compile(r"[a-z][a-z-]{0,24}(?:\.[a-zA-Z][\w-]{0,23})?", re.ASCII)
PAPER_ID = re.compile(r"oai:arXiv\.org:(\d{4}\.\d{4,5}|[a-z.-]+/\d{7})(?:v\d+)?", re.I)
LIMIT = 25
HISTORY = 30


def _terms(value, field, limit=50):
    if not isinstance(value, list) or any(not isinstance(term, str) or len(term) > 100 for term in value):
        raise ValueError(f"Use a list of short names or phrases for {field}.")
    clean = list(dict.fromkeys(" ".join(term.split()) for term in value if term.strip()))
    if len(clean) > limit:
        raise ValueError(f"Choose up to {limit} {field}.")
    return clean


def validate(settings):
    categories = _terms(settings.get("categories", DEFAULT_CATEGORIES), "categories", 10)
    if not categories or not all(CATEGORY.fullmatch(cat) for cat in categories):
        raise ValueError("Enter arXiv categories such as quant-ph or cs.LG, separated by commas.")
    return {
        "categories": categories,
        "authors": _terms(settings.get("authors", []), "authors"),
        "topics": _terms(settings.get("topics", []), "keywords"),
        "exclude": _terms(settings.get("exclude", []), "muted phrases"),
    }


def _fold(value):
    return "".join(c for c in unicodedata.normalize("NFKD", value.casefold())
                   if not unicodedata.combining(c))


def _name(value):
    # arXiv sometimes supplies TeX accents, e.g. Tom\'as or M{\"u}ller.
    value = re.sub(r"""\\(?:['"^`~=.]|[vHcu]\s)\s*""", "", value)
    return tuple(re.findall(r"[^\W_]+", _fold(value.replace("{", "").replace("}", ""))))


def _matches(wanted, person):
    if not wanted or not person or wanted[-1] != person[-1] or len(wanted) > len(person):
        return False
    return all(a == b or (min(len(a), len(b)) == 1 and a[0] == b[0])
               for a, b in zip(wanted[:-1], person[:-1]))


def _phrases(terms):
    # A short term such as "AI" shouldn't match "pair".
    return [(word, re.compile(r"(?<!\w)" + re.escape(_fold(word)) + r"(?!\w)")) for word in terms]


def parse_feed(raw):
    try:
        root = ET.fromstring(raw)
    except ET.ParseError as exc:
        raise ValueError("arXiv returned an unreadable feed. Try again later.") from exc
    if root.tag != ATOM + "feed" or not root.findtext(ATOM + "updated"):
        raise ValueError("The response wasn't an arXiv feed.")
    papers = {}
    entries = root.findall(ATOM + "entry")
    for entry in entries:
        kind = entry.findtext(ARXIV + "announce_type", "")
        if kind in ("replace", "replace-cross"):
            continue
        match = PAPER_ID.fullmatch(entry.findtext(ATOM + "id", "").strip())
        title = " ".join(entry.findtext(ATOM + "title", "").split())
        if not match or not title or kind not in ("new", "cross"):
            raise ValueError("Unexpected arXiv entry. Check the categories or try again later.")
        key = match[1]
        summary = entry.findtext(ATOM + "summary", "")
        summary = re.sub(r"^arXiv:\S+\s+Announce Type:.*?\s+Abstract:\s*", "", summary, count=1, flags=re.S)
        authors = [name.strip() for name in entry.findtext(DC + "creator", "").split(",") if name.strip()]
        categories = [cat.get("term") for cat in entry.findall(ATOM + "category") if cat.get("term")]
        if key in papers:
            previous = papers[key]["categories"]
            previous.extend(cat for cat in categories if cat not in previous)
        else:
            papers[key] = {"id": key, "title": title, "abstract": " ".join(summary.split()),
                           "authors": authors, "categories": categories}
    return list(papers.values()), len(entries) >= 2000


def shortlist(papers, settings, seen):
    authors = [(author, _name(author)) for author in settings["authors"]]
    topics, exclude = _phrases(settings["topics"]), _phrases(settings["exclude"])
    ranked = []
    for paper in papers:
        if paper["id"] in seen:
            continue
        title = _fold(paper["title"])
        text = title + "\n" + _fold(paper["abstract"])
        if any(pattern.search(text) for _, pattern in exclude):
            continue
        names = [_name(a) for a in paper["authors"]] if authors else []
        followed = [a for a, want in authors if any(_matches(want, other) for other in names)]
        matches = [word for word, pattern in topics if pattern.search(text)]
        if (authors or topics) and not (followed or matches):
            continue
        in_title = sum(bool(pattern.search(title)) for _, pattern in topics)
        score = (bool(followed), len(followed), in_title, len(matches), paper["id"])
        # Keep the result reasonably sized even for huge collaborations.
        result = {**paper, "authors": paper["authors"][:20], "authorCount": len(paper["authors"]),
                  "followed": followed, "matches": matches, "abstract": paper["abstract"][:5000]}
        ranked.append((score, result))
    ranked.sort(key=lambda pair: pair[0], reverse=True)
    return [paper for _, paper in ranked[:LIMIT]], len(ranked)


def refresh(ctx, args):
    settings = validate(ctx.settings)
    url = "https://rss.arxiv.org/atom/" + "+".join(sorted(settings["categories"]))
    raw = ctx.fetch_metadata(url, cache_seconds=900, min_interval=3, rate_group="arxiv.org")
    papers, capped = parse_feed(raw)

    # A manual refresh replaces today's picks. Only older editions count
    # towards deduplication, including editions from the first API.
    day = ctx.now.date().isoformat()
    dates = {key for key in ctx.storage if re.fullmatch(r"\d{4}-\d{2}-\d{2}", key)}
    seen = {paper["id"] for date in dates if date < day for paper in ctx.storage[date]["papers"]}
    picked, matched = shortlist(papers, settings, seen)
    ctx.storage[day] = {"papers": picked, "scanned": len(papers), "matched": matched,
                        "capped": capped, "categories": settings["categories"]}
    for expired in sorted(dates | {day}, reverse=True)[HISTORY:]:
        del ctx.storage[expired]
        ctx.dismiss(expired)
    if ctx.scheduled and picked:
        count = len(picked)
        ctx.notify(f"{count} new paper{'s' if count != 1 else ''}", target=day)


actions = {"refresh": refresh}
