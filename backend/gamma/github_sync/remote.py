"""GitHub.com only. Resolve a branch once, read immutable objects, commit
against that exact head. No checkout, shell, git configuration or hooks.
A linked repository is addressed by its ID, which a rename or a transfer
keeps.
"""

import base64
import hashlib
import io
import json
import math
import re
import time
import unicodedata
import urllib.error
import urllib.request
import zipfile
import zlib
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from http.client import HTTPException
from urllib.parse import quote, urlsplit

from .. import net_proxy
from ..documents import formats
from ..documents.text import is_secret

API = "https://api.github.com"
RAW = "https://raw.githubusercontent.com"
MAX_FILES = 1000
MAX_FILE = 16 << 20
MAX_PROJECT = 64 << 20
MAX_PUSH = MAX_FILE
PAGE = 100          # GitHub's largest page of a listing
MAX_LISTED = 1000   # repositories to choose from
MAX_BRANCHES = 500
BLOB_THREADS = 4    # GitHub allows 900 reads a minute
RETRY_S = 1
INVALID = "GitHub returned an incomplete response. Try again."
RENAMED = re.compile(re.escape(API) + r"/repositories/\d+(?:[/?].*)?")
MOVED = "The branch changed on GitHub. Check for changes and pull before pushing."
make_opener = net_proxy.build_opener  # tools/extension_directory.py, which is no server, takes urllib's


class Problem(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


class Unreachable(Problem):
    """No answer from GitHub at all, so another repository fares no better."""


def repository(value: str) -> str:
    match = re.fullmatch(r"(?:https://github\.com/|git@github\.com:)?"
                         r"([a-z0-9][a-z0-9_-]{0,38})/([a-z0-9._-]{1,104})/?", value.strip(), re.I | re.ASCII)
    if match and match[2].removesuffix(".git") not in ("", ".", ".."):
        return f"{match[1]}/{match[2].removesuffix('.git')}"
    raise Problem("Enter owner/repository or a GitHub.com repository URL.")


def branch_name(value: str) -> str:
    if (not value or len(value) > 255 or value.startswith("-") or value.endswith(".")
            or re.search(r"[\x00-\x20\x7f~^:?*\[\\]|\.\.|@\{", value)
            or any(not part or part.startswith(".") or part.endswith(".lock") for part in value.split("/"))):
        raise Problem("Enter a valid branch name.")
    return value


def valid_path(path: str) -> bool:
    parts = path.split("/")
    return (len(path) <= 512 and len(parts) <= 40 and not re.match(r"[a-zA-Z]:", path)
            and not re.search(r"[\x00-\x1f\x7f\\\u202a-\u202e\u2066-\u2069]", path)
            and all(part and part == part.strip() and part.casefold() not in (".", "..", ".git")
                    and len(part.encode()) <= 255 for part in parts))


def allowed(path: str, prefix: str = "") -> bool:
    """Both the workspace path and the repository path must be safe."""
    full = prefix + path
    return (valid_path(path) and (not prefix or valid_path(full))
            and not any(p.casefold().startswith(".github/workflows/") for p in (path, full))
            and not is_secret(path) and formats.extension_of(path) not in formats.BLOCKED_EXTENSIONS)


def check_paths(paths, *, excluded=()) -> None:
    """Git is case sensitive. Folder lookup also matches normalized names."""
    seen = {}
    for path in paths:
        if not valid_path(path):
            raise Problem("Unsupported file path in this folder.")
        parts = path.split("/")
        for n in range(1, len(parts) + 1):
            part = "/".join(parts[:n])
            key = unicodedata.normalize("NFC", part).casefold()
            entry = part, n == len(parts)
            if seen.setdefault(key, entry) != entry:
                raise Problem(f"Conflicting file or folder names at {part}.")
    # Publishing a new Git blob where a directory stands must never
    # replace that directory's excluded contents. The reverse (adding a
    # child below an excluded blob, symlink or submodule) is unsafe too.
    for path in excluded:
        parts = path.split("/", 40)
        for n in range(1, len(parts) + 1):
            key = unicodedata.normalize("NFC", "/".join(parts[:n])).casefold()
            match = seen.get(key)
            if not match:
                break
            if match[1] or n == len(parts):
                raise Problem(f"{match[0]} overlaps an excluded GitHub path.", 409)


def oid(value) -> str:
    if not isinstance(value, str) or not re.fullmatch("[0-9a-f]{40}", value):
        raise Problem(INVALID, 502)
    return value


def blob_id(data: bytes) -> str:
    return hashlib.sha1(f"blob {len(data)}\0".encode() + data, usedforsecurity=False).hexdigest()


def reject_lfs(path: str, data: bytes):
    if data.startswith(b"version https://git-lfs.github.com/spec/v1"):
        raise Problem(f"{path} uses Git LFS. Choose a directory without LFS pointers.")


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def _redirect(url: str, error, token: str) -> tuple[str, str] | None:
    """Where GitHub may send a read, and the token to send along: a renamed
    or transferred repository's address by ID, or an archive's signed
    download address, which gets none."""
    location = error.headers.get("Location", "")
    if error.code in (301, 302, 307, 308) and url.startswith(API + "/repos/") and RENAMED.fullmatch(location):
        return location, token
    if error.code == 302 and url.startswith((API + "/repos/", API + "/repositories/")) and "/zipball/" in url:
        parsed = urlsplit(location)
        if parsed.scheme == "https" and parsed.netloc == "codeload.github.com":
            return location, ""
    return None


def _limited(error) -> int:
    """The minutes to wait when GitHub is limiting requests, else 0. A
    secondary limit is a 403 that only its body or Retry-After tells apart
    from a missing permission."""
    if error.code not in (403, 429):
        return 0
    wait, spent = error.headers.get("Retry-After", ""), error.headers.get("X-RateLimit-Remaining") == "0"
    if error.code == 403 and not wait and not spent:
        try:
            if b"rate limit" not in error.read(64 << 10).lower():
                return 0
        except (OSError, HTTPException):
            return 0
    reset = error.headers.get("X-RateLimit-Reset", "")
    seconds = int(wait) if wait.isdigit() else int(reset) - time.time() if spent and reset.isdigit() else 60
    return max(1, math.ceil(seconds / 60))


def _refusal(error, token: str) -> Problem:
    """What a refusal means, in Gamma's words: never the answer's own, which
    can hold a signed address. A refused credential is a 403 here, since a
    401 tells the app that Gamma itself signed the person out."""
    if minutes := _limited(error):
        more = "" if token else " Connect GitHub for a higher limit."
        return Problem(f"GitHub is limiting requests. Try again in about {minutes} min.{more}", 429)
    if error.code == 401:
        return Problem("GitHub no longer accepts this sign-in or token. It expired or was revoked. Connect again.", 403)
    if error.code == 403:
        if error.headers.get("X-GitHub-SSO", "").startswith("required"):
            return Problem("This organization uses single sign-on. Authorize your GitHub connection for it on GitHub.", 403)
        return Problem("GitHub refused access. Check what your GitHub connection may do in this repository.", 403)
    if error.code == 404:
        return Problem("GitHub has no such repository or branch, or your GitHub connection cannot see it." if token else
                       "GitHub has no public repository or branch by this name. Connect GitHub for a private one.", 403)
    if error.code in (409, 422):
        return Problem("GitHub refused this operation. Check for an empty or protected branch.", 409)
    return Problem("GitHub could not complete the request. Try again.", 502)


def _request(url: str, token: str, *, body=None, accept="application/vnd.github+json", limit=10 << 20, again=True,
             timeout=35, follow=True):
    """One call. A read is tried once more after a server error or a broken
    connection. A commit never is: it may have landed. Without ``follow`` a
    renamed repository is refused, for a caller that knows it by its name:
    somebody else can take the old one."""
    headers = {"Accept": accept, "User-Agent": "Gamma-GitHub-Sync"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if body is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, headers=headers, data=json.dumps(body).encode() if body else None)
    again = again and body is None
    try:
        with make_opener(_NoRedirect()).open(req, timeout=timeout) as response:
            data = response.read(limit + 1)
            if len(data) > limit:
                raise Problem("The GitHub response exceeds the download limit.", 413)
            return data
    except urllib.error.HTTPError as error:
        with error:
            if not follow and (error.code in (301, 307, 308) or RENAMED.fullmatch(error.headers.get("Location", ""))):
                raise Problem("This repository was renamed or moved on GitHub. Enter its new address.") from None
            if body is None and (target := _redirect(url, error, token)):
                return _request(target[0], target[1], accept=accept, limit=limit, again=again,
                                timeout=timeout, follow=follow)
            if error.code < 500 or not again:
                raise _refusal(error, token) from None
    except (OSError, HTTPException) as error:
        # Never include exception bodies, signed archive URLs or request headers.
        if not again or isinstance(getattr(error, "reason", error), TimeoutError):
            raise Unreachable("Unable to reach GitHub. Check for changes before retrying.", 502) from None
    time.sleep(RETRY_S)
    return _request(url, token, accept=accept, limit=limit, again=False, timeout=timeout, follow=follow)


def _answer(raw: bytes, kind: type = dict):
    try:
        result = json.loads(raw)
    except ValueError:
        result = None
    if not isinstance(result, kind):
        raise Problem(INVALID, 502)
    return result


def read(url: str, token: str, kind: type = dict, **options):
    """A read's answer: an object, or the list ``kind`` asks for."""
    return _answer(_request(url, token, **options), kind)


def _pages(url: str, token: str, limit: int, key: str = "") -> tuple[list[dict], bool]:
    """A listing's items (under ``key`` where the answer wraps them), at
    most ``limit``, and whether there may be more."""
    items = []
    for page in range(1, limit // PAGE + 1):
        answer = read(f"{url}{'&' if '?' in url else '?'}per_page={PAGE}&page={page}", token, dict if key else list)
        found = answer.get(key) if key else answer
        if not isinstance(found, list) or not all(isinstance(item, dict) for item in found):
            raise Problem(INVALID, 502)
        items += found
        if len(found) < PAGE:
            return items, False
    return items, True


def check_token(token: str) -> str:
    if token and not re.fullmatch(r"[a-zA-Z0-9_.-]{1,512}", token):
        raise Problem("Enter a valid GitHub token.")
    return token


def _listed(item: dict, write: bool) -> dict:
    allowed_to = item.get("permissions")
    archived = item.get("archived") is True
    return {"repo": repository(str(item.get("full_name"))), "private": item.get("private") is True,
            "archived": archived, "branch": str(item.get("default_branch") or ""),
            "pushed_at": str(item.get("pushed_at") or ""),
            "push": write and not archived and isinstance(allowed_to, dict) and allowed_to.get("push") is True}


def repositories(token: str, *, app: bool) -> tuple[list[dict], bool]:
    """The repositories a connection reaches, newest push first, and whether
    there are more than ``MAX_LISTED``. ``app``: those the person let
    Gamma's GitHub App use, in each account it is installed on. A token
    says nothing about its own limits, so ``push`` is then what the person
    may do."""
    if not app:
        found, more = _pages(API + "/user/repos?sort=pushed", token, MAX_LISTED)
        rows = [_listed(item, True) for item in found]
    else:
        installed, more = _pages(API + "/user/installations", token, PAGE, "installations")
        rows = []
        for install in installed:
            if install.get("suspended_at") or not isinstance(install.get("id"), int):
                continue
            if len(rows) >= MAX_LISTED:
                more = True
                break
            granted = install.get("permissions")
            write = isinstance(granted, dict) and granted.get("contents") == "write"
            found, rest = _pages(f"{API}/user/installations/{install['id']}/repositories", token,
                                 MAX_LISTED, "repositories")
            rows += [_listed(item, write) for item in found]
            more = more or rest
    rows.sort(key=lambda row: row["pushed_at"], reverse=True)
    return rows[:MAX_LISTED], more or len(rows) > MAX_LISTED


@dataclass(frozen=True)
class Snapshot:
    head: str
    files: dict[str, str]  # relative path → Git blob SHA
    skipped: list[str]
    size: int


def _check_archive(raw: bytes, blobs: dict[str, str]):
    """GitHub applies .gitattributes to an archive: ``export-subst`` puts text
    of the commit message into a file. Whoever read the commit has not seen
    that. Other line endings are the same text, and files the archive leaves
    out are not installed."""
    try:
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            files = [entry for entry in archive.infolist() if not entry.is_dir()]
            if sum(entry.file_size for entry in files) > MAX_PROJECT:
                raise Problem("The GitHub archive exceeds 64 MiB unpacked.")
            for entry in files:
                path, data = entry.filename.partition("/")[2], archive.read(entry)
                if blobs.get(path) not in (blob_id(data), blob_id(data.replace(b"\r\n", b"\n"))):
                    raise Problem(f"GitHub's archive has another {path} than the commit. "
                                  "Remove the rule for it from .gitattributes, such as export-subst.")
    except (zipfile.BadZipFile, zlib.error, RuntimeError, EOFError):
        raise Problem(INVALID, 502) from None


class GitHub:
    def __init__(self, repo: str, token: str, directory: str = "", repo_id: int = 0, *,
                 timeout=35, follow=True):
        self.repo = repository(repo)
        self._options = {"timeout": timeout, "follow": follow}  # of the small reads
        self._token = check_token(token)
        self.base = f"{API}/repositories/{repo_id}" if repo_id else f"{API}/repos/{self.repo}"
        if directory and not valid_path(directory):
            raise Problem("Enter a directory relative to the repository root.")
        self.prefix = directory + "/" if directory else ""

    def _json(self, path=""):
        return read(self.base + path, self._token, **self._options)

    def info(self) -> tuple[int, str]:
        """The repository's ID and default branch. Takes the name it has now
        and addresses it by ID from here on."""
        data = self._json()
        if not isinstance(data.get("id"), int) or not isinstance(data.get("default_branch"), str):
            raise Problem(INVALID, 502)
        self.repo = repository(str(data.get("full_name")))
        self.base = f"{API}/repositories/{data['id']}"
        return data["id"], data["default_branch"]

    def branches(self) -> tuple[list[str], bool]:
        rows, more = _pages(self.base + "/branches", self._token, MAX_BRANCHES)
        return [row["name"] for row in rows if isinstance(row.get("name"), str)], more

    def commit(self, ref: str) -> str:
        """The commit a branch, a tag or, for "", the default branch names now."""
        name = branch_name(ref or "HEAD")
        sha = oid(self._json("/commits/" + quote(name, safe="")).get("sha"))
        if re.fullmatch("[0-9a-fA-F]{40}", ref) and sha != ref.lower():
            raise Problem(INVALID, 502)
        return sha

    def tags(self) -> list[tuple[str, str]]:
        """A hundred tags at most, each with its commit."""
        rows = read(self.base + "/tags?per_page=100", self._token, list, **self._options)
        try:
            return [(str(row["name"]), oid(row["commit"]["sha"])) for row in rows]
        except (KeyError, TypeError):
            raise Problem(INVALID, 502) from None

    def archive(self, ref: str, *, limit: int) -> tuple[str, bytes]:
        """Resolve a branch or tag once. Download only that commit, and
        refuse an archive with another content than the commit has."""
        sha = self.commit(ref)
        raw = _request(f"{self.base}/zipball/{sha}", self._token, limit=limit, follow=self._options["follow"])
        _check_archive(raw, {entry["path"]: entry.get("sha") for entry in self._tree(sha, recursive=True)})
        return sha, raw

    def raw(self, path: str, commit: str, limit: int) -> bytes:
        """One file of a public repository. This host takes no token and
        does not count against the API's hourly limit."""
        return _request(f"{RAW}/{self.repo}/{oid(commit)}/{quote(path)}", "", accept="*/*", limit=limit, **self._options)

    def head(self, branch: str) -> str:
        ref = self._json("/git/ref/heads/" + quote(branch_name(branch)))
        if ref.get("ref") != "refs/heads/" + branch or not isinstance(ref.get("object"), dict):
            raise Problem(INVALID, 502)
        return oid(ref["object"].get("sha"))

    def _tree(self, sha: str, *, recursive=False) -> list[dict]:
        tree = self._json("/git/trees/" + oid(sha) + ("?recursive=1" if recursive else ""))
        if tree.get("truncated"):
            raise Problem("GitHub returned a partial file tree. Sync requires the complete tree. "
                          "Choose a smaller directory.", 413)
        entries = tree.get("tree")
        if (tree.get("truncated") is not False or not isinstance(entries, list)
                or not all(isinstance(entry, dict) and isinstance(entry.get("path"), str) for entry in entries)):
            raise Problem(INVALID, 502)
        return entries

    def snapshot(self, head: str) -> Snapshot:
        """The linked directory at one commit, which names its root tree.
        Walk to it one level at a time, so the size of the rest of the
        repository does not matter."""
        sha = head
        for name in self.prefix.split("/")[:-1]:
            entry = next((entry for entry in self._tree(sha) if entry["path"] == name), None)
            if entry is None:
                return Snapshot(head, {}, [], 0)
            # A file, symlink or submodule in place of the linked directory
            # or an ancestor is not a deletion of all the selected files.
            if entry.get("type") != "tree":
                raise Problem("A file now occupies the linked directory or a parent. Resolve it on GitHub.", 409)
            sha = entry.get("sha")
        files, skipped, size = {}, [], 0
        for entry in self._tree(sha, recursive=True):
            path = entry["path"]
            if entry.get("type") == "tree":
                continue
            if entry.get("mode") != "100644" or entry.get("type") != "blob" or not allowed(path, self.prefix):
                skipped.append(path)
                continue
            length = entry.get("size")
            if not isinstance(length, int) or length < 0 or path in files:
                raise Problem(INVALID, 502)
            files[path] = oid(entry.get("sha"))
            size += length
            if length > MAX_FILE or size > MAX_PROJECT or len(files) > MAX_FILES:
                raise Problem("Choose a smaller directory (1,000 files, 16 MiB per file, 64 MiB total).", 413)
        check_paths(files, excluded=skipped)
        return Snapshot(head, files, skipped, size)

    def blob(self, sha: str) -> bytes:
        data = _request(self.base + "/git/blobs/" + oid(sha), self._token,
                        accept="application/vnd.github.raw+json", limit=MAX_FILE)
        if blob_id(data) != sha:
            raise Problem(INVALID, 502)
        return data

    def download(self, snapshot: Snapshot, paths: set[str]) -> dict[str, bytes]:
        """Never extract an archive. Read only validated entries matching
        the tree, falling back to blobs for export-ignore or substitution."""
        found = {}
        if len(paths) > 6:
            try:
                raw = _request(self.base + "/zipball/" + oid(snapshot.head), self._token, limit=MAX_PROJECT + (4 << 20))
                with zipfile.ZipFile(io.BytesIO(raw)) as archive:
                    total = 0
                    for entry in archive.infolist():
                        full = entry.filename.partition("/")[2]
                        if not full.startswith(self.prefix):
                            continue
                        path = full[len(self.prefix):]
                        if path not in paths or path in found or entry.file_size > MAX_FILE:
                            continue
                        total += entry.file_size
                        if total > MAX_PROJECT:
                            raise Problem("GitHub archive exceeds the project limit.", 413)
                        data = archive.read(entry)
                        if blob_id(data) == snapshot.files[path]:
                            found[path] = data
            except Problem as error:
                # The archive includes unselected directories and LFS objects.
                # Even a tiny project can live in a huge repository.
                if error.status != 413:
                    raise
            except (zipfile.BadZipFile, RuntimeError, OSError):
                raise Problem(INVALID, 502) from None
        by_sha = {snapshot.files[p]: data for p, data in found.items()}
        missing = sorted({snapshot.files[p] for p in paths} - by_sha.keys())
        if missing:
            pool = ThreadPoolExecutor(BLOB_THREADS)
            try:
                by_sha.update(zip(missing, pool.map(self.blob, missing)))
            finally:
                pool.shutdown(cancel_futures=True)  # the first failure ends the download
        for path in paths - found.keys():
            found[path] = by_sha[snapshot.files[path]]
        for path, data in found.items():
            reject_lfs(path, data)
        return found

    def push(self, branch: str, head: str, message: str, changes: dict[str, bytes | None]) -> str:
        if not self._token:
            raise Problem("Connect GitHub with write access to this repository to push.", 403)
        if not changes or not message.strip():
            raise Problem("Select changes and enter a commit message.")
        if sum(len(data or b"") for data in changes.values()) > MAX_PUSH:
            raise Problem("Push at most 16 MiB of changes in one commit.", 413)
        additions, deletions = [], []
        for path, data in changes.items():
            full = self.prefix + path
            if not allowed(path, self.prefix):
                raise Problem("This path cannot be published.")
            if data is None:
                deletions.append({"path": full})
            else:
                reject_lfs(path, data)
                additions.append({"path": full, "contents": base64.b64encode(data).decode("ascii")})
        title, _, body = message.strip().partition("\n")
        result = _answer(_request(API + "/graphql", self._token, body={
            "query": "mutation Push($input:CreateCommitOnBranchInput!){createCommitOnBranch(input:$input)"
                     "{commit{oid}}}",
            "variables": {"input": {
                "branch": {"repositoryNameWithOwner": self.repo, "branchName": branch_name(branch)},
                "expectedHeadOid": oid(head), "message": {"headline": title, "body": body.strip()},
                "fileChanges": {"additions": additions, "deletions": deletions},
            }},
        }))
        if result.get("errors"):
            kinds = {error.get("type") for error in result["errors"] if isinstance(error, dict)}
            if "STALE_DATA" in kinds:
                raise Problem(MOVED, 409)
            if "RATE_LIMITED" in kinds:
                raise Problem("GitHub is limiting requests. Try again later.", 429)
            raise Problem("GitHub refused the commit. Check for new commits, branch rules and whether your GitHub "
                          "connection may write to this repository.", 409)
        try:
            return oid(result["data"]["createCommitOnBranch"]["commit"]["oid"])
        except (KeyError, TypeError):
            raise Problem(INVALID, 502) from None
