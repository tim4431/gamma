"""Explicit sync in two phases: preview immutable versions, then apply.
No file writes in preview, no remote writes on pull, no local document
writes on push. Recompute the plan rather than trusting a returned diff.
"""

from collections import defaultdict
from dataclasses import dataclass, field, replace

from .. import blocks_store, storage, text_editor
from ..vault.text_merge import merge3
from . import comparison, project
from .project import Link, Working
from .remote import (MAX_FILES, MAX_PROJECT, MAX_PUSH, MOVED, GitHub, Problem, Snapshot, allowed, blob_id, branch_name,
                     check_paths)

NO_FILES = "No supported files were found in this branch and directory."


def inspect(repo: str, branch: str, directory: str, token: str):
    client = GitHub(repo, token, directory)
    identity, default = client.info()  # an old name leads to the repository's new one
    branch = branch_name(branch or default)
    snap = client.snapshot(client.head(branch))
    if not snap.files:
        raise Problem(NO_FILES)
    return client, identity, branch, snap


def connect(ws, actor, *, repo, branch, directory, token, repo_id, head, keep=False):
    """Add a synced folder. ``keep``: the token is for this folder alone and
    is stored with it, else it is the account's connection."""
    client, identity, branch, snap = inspect(repo, branch, directory, token)
    if identity != repo_id or snap.head != head:
        raise Problem("The repository changed. Preview it again before connecting.", 409)
    link = Link(blocks_store.new_block_id(), client.repo, identity, branch, directory, head, skipped=snap.skipped)
    # A long import can outlast a proxy. Its retry must not run beside it,
    # nor download again what it finished.
    with project.syncing(ws, link.scope()):
        project.refuse_second(ws, link)
        data = client.download(snap, set(snap.files))
        link.manifest = {p: _base(sha, data[p]) for p, sha in snap.files.items()}
        work = project.install(ws, actor, None, link, data)
    # Keep credentials separate from imported content, including in backups.
    if keep:
        link.authorize(ws, actor, token)
    return work


def _base(sha: str, data: bytes | None, page=""):
    return {"sha": sha, "hash": storage.content_digest(data) if data is not None else "",
            "size": len(data) if data is not None else 0, "id": page}


def _kind(added, removed):
    return "added" if added else "deleted" if removed else "modified"


def status(work: Working):
    link = work.link
    return {"folder": link.folder, "repo": link.repo, "branch": link.branch, "directory": link.directory,
            "head": link.head, "base": link.version(), "revision": work.revision(),
            "skipped": link.skipped, "trashed": work.trashed,
            "files": [{"path": p, "page": item.id, "hash": item.doc["hash"], "size": item.doc["size"],
                       "review": item.review}
                      for p, item in sorted(work.files.items())],
            "local": [{"path": p, "kind": _kind(not link.manifest[p]["sha"], p not in work.files)}
                      for p in sorted(work.changed())]}


def edit(ws, actor, work: Working, path: str, *, data=None, rename=""):
    """Add, remove, or move a file. A move preserves its page and notes.
    Content edits go through the regular page text route with its hash."""
    link = work.link
    target = rename or path
    if not allowed(target) or target in link.skipped:
        raise Problem("Choose a supported relative file path.")
    if data is not None or rename:
        if target in work.files:
            raise Problem("A file already exists at this path.", 409)
    manifest = {p: dict(m) for p, m in link.manifest.items()}
    updates = {path: data}
    if data is None:
        if path not in work.files:
            raise Problem("This file no longer exists.", 409)
        if manifest[path]["sha"]:
            manifest[path]["id"] = ""
        else:
            del manifest[path]
    if rename:
        updates[rename] = work.files[path].read(ws)
    if data is not None or rename:
        manifest.setdefault(target, _base("", None))
    return project.install(ws, actor, work, replace(link, manifest=manifest), updates,
                           moves={path: rename} if rename else None)


def _merge(original, remote, local):
    if local == remote:
        return local, local
    if original is None or remote is None or local is None:
        return local, remote
    try:
        for data in (original, remote, local):
            text_editor.editable(data)
        mine, theirs = merge3(original, remote, local)
        text_editor.editable(mine)
        text_editor.editable(theirs)
        return mine, theirs
    except text_editor.NotEditable:
        return local, remote


@dataclass
class Plan:
    snapshot: Snapshot
    incoming: dict[str, str]
    alternatives: dict[str, tuple[bytes | None, bytes | None]]
    downloaded: dict[str, bytes] = field(default_factory=dict)

    def preview(self):
        rows = []
        for path, kind in self.incoming.items():
            row = {"path": path, "kind": kind, "conflict": kind == "conflict"}
            if kind == "conflict":
                mine, theirs = self.alternatives[path]
                if mine is None or theirs is None:
                    row["deleted"] = "local" if mine is None else "remote"
            rows.append(row)
        return {"remote": self.snapshot.head, "incoming": rows}

    def moves(self, link):
        """Preserve the annotated page across an unambiguous pure rename.
        Edits on either side stay in the normal three-way comparison."""
        removed, added = defaultdict(list), defaultdict(list)
        for path, kind in self.incoming.items():
            if kind == "deleted":
                removed[link.manifest[path]["sha"]].append(path)
            if kind == "added":
                added[self.snapshot.files[path]].append(path)
        return {removed[sha][0]: added[sha][0] for sha in removed.keys() & added.keys()
                if len(removed[sha]) == len(added[sha]) == 1}


def plan(ws, work: Working, client: GitHub, expected="", *, only=None) -> Plan:
    link = work.link
    # One file is compared at the commit under review. A pull reads the tip.
    head = expected if only is not None and expected else client.head(link.branch)
    if expected and head != expected:
        raise Problem(MOVED, 409)
    if head == link.head:
        return Plan(Snapshot(head, {}, link.skipped, 0), {}, {})
    snapshot = client.snapshot(head)
    incoming = {}
    paths = {only} if only is not None else link.manifest.keys() | snapshot.files.keys()
    for p in sorted(paths):
        original = link.manifest.get(p, {}).get("sha", "")
        remote = snapshot.files.get(p, "")
        if original == remote:
            continue
        if p in snapshot.skipped:
            raise Problem(f"{p} changed to an unsupported file type. Resolve it on GitHub first.", 409)
        incoming[p] = _kind(not original, not remote)

    # A preview needs contents only for files changed on both sides. Batch
    # those reads by commit and keep the verified incoming bytes for pull.
    both = incoming.keys() & work.changed()
    if not both:
        return Plan(snapshot, incoming, {})
    present = both & work.files.keys()
    if sum(work.files[p].doc["size"] for p in present) > MAX_PROJECT:
        raise Problem("The files to compare exceed 64 MiB. Reduce the working folder first.", 413)
    local = {p: work.files[p].read(ws) for p in present}
    other = client.download(snapshot, both & snapshot.files.keys())
    bases = {p: link.manifest[p]["sha"] for p in local.keys() & other.keys()
             if link.manifest[p]["sha"] and local[p] != other[p]}
    original = client.download(Snapshot(link.head, bases, [], 0), set(bases)) if bases else {}
    alternatives = {}
    for p in both:
        alternatives[p] = _merge(original.get(p), other.get(p), local.get(p))
        incoming[p] = "merged" if alternatives[p][0] == alternatives[p][1] else "conflict"
    return Plan(snapshot, incoming, alternatives, other)


def check(ws, work: Working, client: GitHub) -> tuple[Working, Plan]:
    """What a pull would bring, and the name the repository has now."""
    client.info()
    if client.repo != work.link.repo:
        work = project.record(ws, work, replace(work.link, repo=client.repo))
    return work, plan(ws, work, client)


def prepare_pull(ws, work: Working, client: GitHub, remote: str, choices: dict, hashes: dict):
    """Resolve every conflict against the reviewed head, and the reviewed
    ``hashes`` of the files it changes, before writing any files."""
    changes = plan(ws, work, client, remote)
    link, snap = work.link, changes.snapshot
    work.check(link.version(), hashes, changes.incoming)
    if snap.head == link.head:
        return link, {}, {}
    manifest = {p: dict(m) for p, m in link.manifest.items()}
    resolved = {p: comparison.resolve(pair, choices.get(p)) if changes.incoming[p] == "conflict" else pair[0]
                for p, pair in changes.alternatives.items()}
    moves = changes.moves(link)
    downloaded = changes.downloaded
    downloaded.update({dest: work.files[src].read(ws) for src, dest in moves.items()})
    remaining = (changes.incoming.keys() & snap.files.keys()) - downloaded.keys()
    if remaining:
        downloaded.update(client.download(snap, remaining))
    updates = {}
    for p in changes.incoming:
        item = work.files.get(p)
        incoming = downloaded.get(p)
        result = resolved.get(p, incoming)
        if incoming is None and result is None:
            manifest.pop(p, None)
        else:
            manifest[p] = _base(snap.files.get(p, ""), incoming, item.id if item else "")
        if (storage.content_digest(result) if result is not None else "") != (item.doc["hash"] if item else ""):
            updates[p] = result
    updated = replace(link, head=snap.head, skipped=snap.skipped, manifest=manifest)
    return updated, updates, moves


def push(ws, actor, work: Working, client: GitHub, message: str, paths: list[str]):
    link = work.link
    if not paths or len(paths) != len(set(paths)) or not set(paths) <= work.changed():
        raise Problem("Select saved changes to push.", 409)
    if client.head(link.branch) != link.head:
        raise Problem(MOVED, 409)
    # Check the actual selected commit, including unchanged remote paths,
    # before loading any bytes. Normal text saves can grow a working copy.
    selected = set(paths)
    additions = {p: work.files[p] for p in selected & work.files.keys()}
    for path, item in additions.items():
        if item.review:
            raise Problem(f"Decide the open suggestions in {path} before pushing.", 409)
    size = sum(item.doc["size"] for item in additions.values())
    if size > MAX_PUSH:
        raise Problem("Push at most 16 MiB of changes in one commit.", 413)
    retained = {p for p, base in link.manifest.items() if base["sha"] and p not in selected}
    published = retained | additions.keys()
    if len(published) > MAX_FILES or size + sum(link.manifest[p]["size"] for p in retained) > MAX_PROJECT:
        raise Problem("This selection would exceed the project limits. Include the matching deletions.", 409)
    try:
        check_paths(published, excluded=link.skipped)
    except Problem:
        raise Problem("Selected files conflict with other paths. Include the matching deletions.", 409) from None

    manifest = dict(link.manifest)
    data = {}
    for path in paths:
        if path in additions:
            item = additions[path]
            contents = item.read(ws)
            data[path] = contents
            manifest[path] = _base(blob_id(contents), contents, item.id)
        else:
            data[path] = None
            del manifest[path]
    project.require_owner(ws, actor)
    client.info()  # a commit names the repository, and who can read it goes with its owner
    if client.repo != link.repo:
        raise Problem(f"This repository is now {client.repo} on GitHub. Check for changes before pushing.", 409)
    try:
        head = client.push(link.branch, link.head, message, data)
    except Problem as error:
        head = _landed(client, link, manifest) if error.status == 502 else ""
        if not head:
            raise
    return project.record(ws, work, replace(link, head=head, manifest=manifest))


def _landed(client: GitHub, link: Link, manifest: dict) -> str:
    """The commit of a push whose answer was lost: the branch's new tip, if
    it holds exactly what was pushed and nothing new among the excluded
    files, which nobody has seen yet."""
    try:
        head = client.head(link.branch)
        snap = client.snapshot(head) if head != link.head else None
    except Problem:
        return ""
    pushed = {p: base["sha"] for p, base in manifest.items() if base["sha"]}
    return head if snap and snap.files == pushed and snap.skipped == link.skipped else ""


def switch_branch(ws, work: Working, client: GitHub, branch: str):
    """Follow another branch, for one that was renamed or merged and
    deleted. Nothing is pulled: the saved baseline stays, and the next check
    compares the new branch with it. One without the linked directory would
    only offer to delete every file."""
    if not client.snapshot(client.head(branch)).files:
        raise Problem(NO_FILES)
    return project.record(ws, work, replace(work.link, branch=branch))


def diff(ws, work, client, path, remote=""):
    """On demand. Outgoing compares base → saved, incoming compares
    saved → pull result (both resolution choices for an overlap)."""
    item = work.files.get(path)
    saved = item.read(ws) if item else None
    if remote:
        changes = plan(ws, work, client, remote, only=path)
        if path not in changes.incoming:
            raise Problem(project.STALE, 409)
        if path in changes.alternatives:
            left, right = changes.alternatives[path]
            if left == right:
                left = saved
        else:
            sha = changes.snapshot.files.get(path)
            left, right = saved, client.blob(sha) if sha else None
    else:
        if path not in work.changed():
            raise Problem(project.STALE, 409)
        sha = work.link.manifest[path]["sha"]
        left, right = client.blob(sha) if sha else None, saved
    return comparison.render(path, left, right)
