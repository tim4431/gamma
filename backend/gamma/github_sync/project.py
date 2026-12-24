"""The local side. A manifest entry names a Git blob and its equivalent
Gamma hash, plus the page holding the working copy. An empty id is an
explicit local deletion. Missing pages are never inferred to be deletions.
"""

import hashlib
import json
import sqlite3
import threading
from contextlib import contextmanager
from dataclasses import dataclass, field

from cryptography.fernet import InvalidToken

from .. import blocks_store as blocks, file_changes, ops, server_settings, storage, upload_gc, workspaces
from ..auth import DISK_CLIENT
from ..db import connect_pages_db, connect_users_db
from ..documents import formats, text_anchors
from ..documents.model import document, page_document, stored_name
from ..publisher_sessions import seal, unseal
from ..routers import pages
from ..search import index as text_index
from ..work_folders import elsewhere, marks, paths
from ..work_folders.library import STAMPS
from . import account
from .remote import MAX_FILE, MAX_FILES, MAX_PROJECT, GitHub, Problem, allowed, check_paths, reject_lfs

STALE = "The saved files changed. Check the changes again."
CONNECTED = "This branch and directory are already connected in this workspace."
# Serialize network operations per folder, never a database transaction
# across a request. Ordinary saves stay live, including during push.
_guard = threading.Lock()
_active: set[tuple[str, str]] = set()


@contextmanager
def syncing(ws: str, folder: str):
    key = (ws, folder)
    with _guard:
        if key in _active:
            raise Problem("A sync is already running. Try again in a moment.", 409)
        _active.add(key)
    try:
        yield
    finally:
        with _guard:
            _active.remove(key)


def require_owner(ws: str, actor: str):
    if workspaces.role_of(ws, actor) != "owner":
        raise Problem("Only the workspace owner can sync a GitHub folder.", 403)
    workspaces.refuse_writes(ws)
    if elsewhere.kept_elsewhere(ws):
        raise Problem("Connect GitHub in the original workspace without a Zotero link.", 409)


@dataclass
class Link:
    folder: str
    repo: str
    repo_id: int
    branch: str
    directory: str
    head: str
    manifest: dict = field(default_factory=dict)
    skipped: list = field(default_factory=list)

    def scope(self):
        return json.dumps([self.repo, self.repo_id, self.branch, self.directory])

    def version(self):
        """Which branch, commit and baseline a review was made against."""
        data = (self.folder, self.scope(), self.head, self.manifest)
        return hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()

    def credential(self, ws, owner) -> str:
        """The token this owner keeps for the folder alone, sealed. It is
        for one repository, whatever its name or the branch followed."""
        with connect_users_db() as conn:
            row = conn.execute("SELECT token FROM github_tokens WHERE workspace_id=? AND folder_id=? AND owner=? "
                               "AND json_extract(scope, '$[1]')=?",
                               (ws, self.folder, owner, self.repo_id)).fetchone()
        return row[0] if row else ""

    def remote(self, ws, owner) -> GitHub:
        """Ask GitHub as this owner: with the folder's own token, else the
        account they connected, else as anyone. By the repository's ID, so
        another one under its old name is never touched."""
        try:
            token = unseal(self.credential(ws, owner))
        except (InvalidToken, ValueError):
            raise Problem("Reconnect your GitHub token on this server.", 403) from None
        return self.client(token or account.token(owner))

    def client(self, token) -> GitHub:
        return GitHub(self.repo, token, self.directory, self.repo_id)

    def authorize(self, ws, owner, token):
        with connect_users_db() as conn:
            if token:
                # The network check may have outlived an ownership change.
                conn.execute("BEGIN IMMEDIATE")
                if not conn.execute("SELECT 1 FROM workspace_members WHERE workspace_id=? AND user_id=? "
                                    "AND role='owner'", (ws, owner)).fetchone():
                    raise Problem("Only workspace owners can connect a GitHub token.", 403)
                conn.execute("INSERT OR REPLACE INTO github_tokens VALUES (?,?,?,?,?)",
                             (ws, self.folder, owner, self.scope(), seal(token)))
            else:
                conn.execute("DELETE FROM github_tokens WHERE workspace_id=? AND folder_id=? AND owner=?",
                             (ws, self.folder, owner))

    def save(self, conn):
        try:
            conn.execute("INSERT INTO github_repos VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(folder_id) "
                         "DO UPDATE SET repo=excluded.repo, branch=excluded.branch, head=excluded.head, "
                         "manifest=excluded.manifest, skipped=excluded.skipped",
                         (self.folder, self.repo, self.repo_id, self.branch, self.directory, self.head,
                          json.dumps(self.manifest), json.dumps(self.skipped)))
        except sqlite3.IntegrityError:
            raise Problem(CONNECTED, 409) from None


@dataclass
class File:
    id: str
    title: str
    props: dict
    doc: dict
    review: bool

    def read(self, ws) -> bytes:
        try:
            return text_anchors.version_bytes(ws, self.doc, self.doc["hash"], MAX_FILE)
        except (OSError, ValueError):
            raise Problem("A saved file is unavailable. Try again when it is stored on this server.", 409) from None


@dataclass
class Working:
    link: Link
    files: dict[str, File]
    trashed: list[str] = field(default_factory=list)

    def revision(self):
        """All of it, for a reader asking whether anything changed."""
        files = sorted((path, f.doc["hash"], f.review) for path, f in self.files.items())
        return hashlib.sha256(json.dumps([self.link.version(), files]).encode()).hexdigest()

    def hash(self, path):
        return self.files[path].doc["hash"] if path in self.files else ""

    def changed(self):
        return {p for p, base in self.link.manifest.items() if self.hash(p) != base["hash"]}

    def check(self, base, hashes, paths):
        """The link and the files an action touches are the ones reviewed.
        A save to any other file, by someone still writing, is no reason to
        refuse it."""
        if self.link.version() != base or any(self.hash(p) != hashes.get(p, "") for p in paths):
            raise Problem(STALE, 409)


def _read(conn, folder: str) -> Working:
    row = conn.execute("SELECT repo, repo_id, branch, directory, head, manifest, skipped FROM github_repos "
                       "WHERE folder_id=?", (folder,)).fetchone()
    tree = marks.Tree.read(conn)
    if not row or (tree.mark(folder) or {}).get("keeper") != marks.GITHUB:
        raise Problem("This GitHub folder is no longer connected on this server.", 404)
    link = Link(folder, *row[:5], json.loads(row[5]), json.loads(row[6]))
    files = {}
    for page, title, raw, review in conn.execute(
            "SELECT b.id, b.content, b.properties, EXISTS(SELECT 1 FROM agent_changes a WHERE a.page_id=b.id "
            "AND a.kind=? AND a.kept_at='' AND a.undone_at='') FROM unified_blocks b "
            "WHERE b.work_folder=? AND b.parent_id='root'", (file_changes.KIND, folder)):
        props = blocks.load_props(raw)
        path = paths.page_path(tree, props)
        doc = page_document(props)
        if (link.manifest.get(path, {}).get("id") != page or not doc or doc["at"] != "store"):
            raise Problem("The folder no longer matches its GitHub project. Sync stopped.", 409)
        files[path] = File(page, title, props, doc, bool(review))
    if set(files) != {p for p, item in link.manifest.items() if item["id"]}:
        raise Problem("A tracked page is missing. Sync stopped without deleting files.", 409)
    check_paths(files)
    return Working(link, files)


def read(ws, folder) -> Working:
    with connect_pages_db(ws) as conn:
        conn.execute("BEGIN")
        return _read(conn, folder)


def refuse_second(ws, link: Link):
    """Before a download: a retry of an import that did finish, its answer
    lost to a proxy's time limit, reads nothing again."""
    with connect_pages_db(ws) as conn:
        if conn.execute("SELECT 1 FROM github_repos WHERE repo_id=? AND branch=? AND directory=?",
                        (link.repo_id, link.branch, link.directory)).fetchone():
            raise Problem(CONNECTED, 409)


def _document(path: str, data: bytes) -> dict:
    name = path.split("/")[-1]
    if len(data) > MAX_FILE:
        raise Problem(f"File exceeds 16 MiB at {path}.", 413)
    ext = formats.stored_extension(name)
    if reason := storage.content_refusal(ext, data[:16]):
        raise Problem(f"{path} is not supported ({reason}).")
    reject_lfs(path, data)
    fmt, _ = formats.stored_format(name, ext, data[:formats.SNIFF_BYTES])
    if fmt == "markdown":
        fmt = "text"  # byte-for-byte source edits, no note import/export
    if fmt == "pdf" and ext != ".pdf":
        fmt = "binary"
    return document(storage.content_digest(data), name=name, format=fmt, ext=ext, size=len(data))


def _directories(conn, folder, paths, actor):
    parents = {tuple(p.split("/")[:-1]) for p in paths}
    inserts, ids = blocks.folder_inserts(conn, sorted(parents), under=folder, into_work=True, exact_names=True)
    ids[()] = folder
    results = []
    for i in range(0, len(inserts), ops.MAX_OPS):
        results.extend(ops.apply_batches(conn, [(blocks.FOLDERS, inserts[i:i + ops.MAX_OPS])],
                                         actor=actor, client=DISK_CLIENT))
    return {p: ids[tuple(p.split("/")[:-1])] for p in paths}, results


def _prune(conn, folder, actor):
    """Keep live filings and the root of any connected repository."""
    tree = marks.Tree.read(conn)
    empty = tree.subtree(folder)
    if tree.mark(folder):
        empty.discard(folder)
    for child, in conn.execute("SELECT DISTINCT f.value FROM unified_blocks b, json_each(b.properties, '$.folders') f "
                               "WHERE b.parent_id='root'"):
        while child in empty:
            empty.remove(child)
            child = tree.parent[child]
    deletes = [{"op": "delete", "id": f} for f in sorted(empty) if tree.parent[f] not in empty]
    results = []
    for i in range(0, len(deletes), ops.MAX_OPS):
        results += ops.apply_batches(conn, [(blocks.FOLDERS, deletes[i:i + ops.MAX_OPS])],
                                     actor=actor, client=DISK_CLIENT)
    return results


def _set(conn, page, patch, actor, title=None):
    op = {"op": "set", "id": page, "props": patch}
    if title is not None:
        op["content"] = title
    return ops.apply_batches(conn, [(page, [op])], actor=actor, client=DISK_CLIENT, conditional=True)


def _documents(old, link, updates):
    """Validate the whole working tree before staging any uploads."""
    live = (old.keys() - updates.keys()) | {p for p, data in updates.items() if data is not None}
    check_paths(live, excluded=link.skipped)
    prefix = link.directory + "/" if link.directory else ""
    if any(not allowed(path, prefix) for path in live):
        raise Problem("This file path is reserved or was excluded from sync.", 409)
    total = sum(len(updates[p]) if p in updates else old[p].doc["size"] for p in live)
    # Ordinary text saves can grow a project over the limit. Still let
    # the owner reduce it by removing files one at a time.
    if len(live) > MAX_FILES or (total > MAX_PROJECT and total >= sum(f.doc["size"] for f in old.values())):
        raise Problem("The working folder exceeds 1,000 files or 64 MiB.", 413)
    for path in updates:
        if path in old and old[path].review:
            raise Problem(f"Decide the open suggestions in {path} before changing this file.", 409)
    return {p: _document(p, data) for p, data in updates.items() if data is not None}


def _version(file: File | None):
    return file and (file.id, file.doc["hash"], file.review)


def install(ws, actor, before: Working | None, link: Link, updates: dict[str, bytes | None], *,
            moves: dict[str, str] | None = None) -> Working:
    """Publish the entire plan or none of it. Staged files are ordinary
    content-addressed uploads. Unclaimed ones age out under upload_gc."""
    old = before.files if before else {}
    destinations = {dest: src for src, dest in (moves or {}).items()}
    docs = _documents(old, link, updates)
    # All of it before any: a file stored before the quota refuses a later
    # one would stay and count until upload_gc.
    names = {stored_name(doc["hash"], doc["ext"]): doc["size"] for doc in docs.values()}
    if new := [size for name, size in names.items() if not storage.exists(ws, name)]:
        server_settings.check_upload_allowed(ws, sum(new))
    for path, doc in docs.items():
        storage.store_file(ws, updates[path], doc["ext"])
    require_owner(ws, actor)
    created, gone, replacements, results = [], [], [], []
    with connect_pages_db(ws) as conn:
        blocks.write_lock(conn)
        if before:
            current = _read(conn, link.folder)
            old = current.files  # preserve refiling, library membership and renamed titles
            if current.link != before.link or any(
                    _version(old.get(p)) != _version(before.files.get(p)) for p in updates):
                raise Problem(STALE, 409)
        else:
            root = {"op": "insert", "id": link.folder, "parent": blocks.FOLDERS,
                    "content": link.directory.split("/")[-1] or link.repo.split("/")[-1],
                    "props": {"vault": {"pull": False, "library": False, "edit": True}}}
            keeper = marks.request_token.set(marks.GITHUB)
            try:
                results = ops.apply_batches(conn, [(blocks.FOLDERS, [root])], actor=actor, client=DISK_CLIENT)
            finally:
                marks.request_token.reset(keeper)
        parents, added = _directories(conn, link.folder, docs, actor)
        results.extend(added)
        for path in sorted(updates):
            item = old.get(path)
            if moves and path in moves:
                continue
            if path not in docs:
                if item:
                    if item.props.get("library"):
                        # Only the first filing belongs to this repository.
                        patch = dict.fromkeys(STAMPS)
                        patch["folders"] = item.props["folders"][1:]
                        results += _set(conn, item.id, patch, actor)
                    else:
                        _, inside = ops.trash_in_transaction(conn, item.id, actor, DISK_CLIENT)
                        gone.extend([item.id, *inside])
                continue
            doc = docs[path]
            props = {"work_folder": link.folder, "file_name": doc["name"], "folders": [parents[path]], "doc": doc}
            if path in destinations:
                item = old[destinations[path]]
                props["folders"] += item.props["folders"][1:]
                title = None if item.props.get("library") else doc["name"]
                results += _set(conn, item.id, props, actor, title)
                page = item.id
            elif item:
                page = item.id
                op = {"op": "set", "id": page, "props": {"doc": doc, "meta_error": None}}
                batches, placed, ranges, _, _ = pages.attachment_batches(
                    conn, page, op, item.doc, True, doc["hash"], item.doc["hash"], doc["format"])
                results += ops.apply_batches(conn, batches, actor=actor, client=DISK_CLIENT, conditional=True)
                replacements.append((page, item.title, props, doc["hash"], item.doc["hash"], placed, ranges))
            else:
                page = blocks.new_block_id()
                blocks.insert_page_tree(conn, page, doc["name"], props, [], actor, client=DISK_CLIENT)
                upload_gc.claim(conn, storage.upload_refs("", props))
                created.append(page)
            link.manifest[path]["id"] = page
        if any(data is None for data in updates.values()):
            results.extend(_prune(conn, link.folder, actor))
        link.save(conn)
        working = _read(conn, link.folder)
        working.trashed = gone
        conn.commit()
        ops.after_commits(ws, conn, results)
        ops.after_trash(ws, DISK_CLIENT, gone)
        for page in created:
            ops.notify_commit(ws, DISK_CLIENT, page)
        for replacement in replacements:
            text_index.purge_doc(ws, None, conn, replacement[4])
    for replacement in replacements:
        pages.relocate_attachment(actor, ws, *replacement)
    return working


def record(ws, before: Working, link: Link) -> Working:
    """Save the link alone: the base a push moved, or another branch.
    Concurrent editor saves remain local changes."""
    with connect_pages_db(ws) as conn:
        blocks.write_lock(conn)
        if _read(conn, link.folder).link != before.link:
            raise Problem("The folder changed meanwhile. Check for changes and pull.", 409)
        link.save(conn)
        return _read(conn, link.folder)


def detach(ws, actor, folder, *, trash_files):
    """Release the mark, files and baseline in one pages.db transaction.
    Unlike a computer-backed folder, all file changes share this database.
    Allow recovery even if a missing page prevented an ordinary sync."""
    with syncing(ws, folder), connect_pages_db(ws) as conn:
        require_owner(ws, actor)
        blocks.write_lock(conn)
        if (marks.Tree.read(conn).mark(folder) or {}).get("keeper") != marks.GITHUB:
            raise Problem("This GitHub folder is no longer connected on this server.", 404)
        files = conn.execute("SELECT id, properties FROM unified_blocks WHERE work_folder=? AND +parent_id='root'",
                             (folder,)).fetchall()
        batches, gone, memo = [], [], {}
        for page, raw in files:
            if trash_files and not blocks.load_props(raw).get("library"):
                _, inside = ops.trash_in_transaction(conn, page, actor, DISK_CLIENT, memo)
                gone.extend([page, *inside])
            else:
                batches.append((page, [{"op": "set", "id": page, "props": dict.fromkeys(STAMPS), "quiet": True}]))
        kept = len(batches)
        batches.append((blocks.FOLDERS, [{"op": "set", "id": folder, "props": {"vault": None}}]))
        results = ops.apply_batches(conn, batches, actor=actor, client=DISK_CLIENT)
        results.extend(_prune(conn, folder, actor))
        conn.execute("DELETE FROM github_repos WHERE folder_id=?", (folder,))
        # Fail closed across databases. A crash here can require reauthorization,
        # but can never leave a detached folder with a usable credential.
        with connect_users_db() as users:
            users.execute("DELETE FROM github_tokens WHERE workspace_id=? AND folder_id=?", (ws, folder))
        conn.commit()
        ops.after_commits(ws, conn, results)
        ops.after_trash(ws, DISK_CLIENT, gone)
    return {"ok": True, "kept": kept, "trashed": len(files) - kept}
