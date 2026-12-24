"""GitHub.com only. Resolve a branch once, read immutable objects, commit
against that exact head. No checkout, shell, git configuration or hooks.
"""

import base64
import hashlib
import io
import json
import re
import unicodedata
import urllib.error
import urllib.request
import zipfile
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
INVALID = "GitHub returned an incomplete response. Try again."
MOVED = "The branch changed on GitHub. Check for changes and pull before pushing."


class Problem(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


class Unreachable(Problem):
    """No answer from GitHub at all, so another repository fares no better."""


def repository(value: str) -> str:
    match = re.fullmatch(r"(?:https://github\.com/|git@github\.com:)?"
                         r"([a-z0-9][a-z0-9-]{0,38})/([a-z0-9._-]{1,104})/?", value.strip(), re.I | re.ASCII)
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


def _request(url: str, token: str, *, body=None, accept="application/vnd.github+json", limit=10 << 20, timeout=35):
    headers = {"Accept": accept, "User-Agent": "Gamma-GitHub-Sync"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if body is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, headers=headers, data=json.dumps(body).encode() if body else None)
    try:
        with net_proxy.build_opener(_NoRedirect()).open(req, timeout=timeout) as response:
            data = response.read(limit + 1)
            if len(data) > limit:
                raise Problem("The GitHub response exceeds the download limit.", 413)
            return data
    except urllib.error.HTTPError as error:
        with error:
            if error.code == 302 and url.startswith(API + "/repos/") and "/zipball/" in url:
                location = error.headers.get("Location", "")
                parsed = urlsplit(location)
                if parsed.scheme == "https" and parsed.netloc == "codeload.github.com":
                    return _request(location, "", accept="application/zip", limit=limit, timeout=timeout)
            if error.code in (301, 307, 308):
                # The new name can belong to somebody else. A person decides.
                raise Problem("This repository was renamed or moved on GitHub. Enter its new address.") from None
            if error.code == 429 or error.headers.get("X-RateLimit-Remaining") == "0":
                raise Problem("GitHub rate limit reached. Try later or connect a token.", 429) from None
            if error.code in (401, 403, 404):
                raise Problem("Check the repository, branch and GitHub token permissions.", 403) from None
            if error.code in (409, 422):
                raise Problem("GitHub refused this operation. Check for an empty or protected branch.", 409) from None
            raise Problem("GitHub could not complete the request. Try again.", 502) from None
    except (OSError, HTTPException):
        # Never include exception bodies, signed archive URLs or request headers.
        raise Unreachable("Unable to reach GitHub. Check for changes before retrying.", 502) from None


@dataclass(frozen=True)
class Snapshot:
    head: str
    files: dict[str, str]  # relative path → Git blob SHA
    skipped: list[str]
    size: int


class GitHub:
    def __init__(self, repo: str, token: str, directory: str = "", *, timeout=35):
        self.repo = repository(repo)
        self._timeout = timeout
        if token and not re.fullmatch(r"[a-zA-Z0-9_.-]{1,512}", token):
            raise Problem("Enter a valid GitHub token.")
        self._token = token
        self.base = f"{API}/repos/{self.repo}"
        if directory and not valid_path(directory):
            raise Problem("Enter a directory relative to the repository root.")
        self.prefix = directory + "/" if directory else ""

    def _json(self, path="", *, body=None):
        try:
            result = json.loads(_request(self.base + path if body is None else API + "/graphql",
                                         self._token, body=body, timeout=self._timeout))
            if isinstance(result, dict):
                return result
        except ValueError:
            pass
        raise Problem(INVALID, 502)

    def info(self) -> tuple[int, str]:
        data = self._json()
        if not isinstance(data.get("id"), int) or not isinstance(data.get("default_branch"), str):
            raise Problem(INVALID, 502)
        return data["id"], data["default_branch"]

    def commit(self, ref: str) -> str:
        """The commit a branch, a tag or, for "", the default branch names now."""
        name = branch_name(ref or "HEAD")
        sha = oid(self._json("/commits/" + quote(name, safe="")).get("sha"))
        if re.fullmatch("[0-9a-fA-F]{40}", ref) and sha != ref.lower():
            raise Problem(INVALID, 502)
        return sha

    def tags(self) -> list[tuple[str, str]]:
        """A hundred tags at most, each with its commit."""
        try:
            rows = json.loads(_request(self.base + "/tags?per_page=100", self._token, timeout=self._timeout))
            return [(str(row["name"]), oid(row["commit"]["sha"])) for row in rows]
        except (ValueError, KeyError, TypeError):
            raise Problem(INVALID, 502) from None

    def archive(self, ref: str, *, limit: int) -> tuple[str, bytes]:
        """Resolve a branch or tag once. Download only that commit."""
        sha = self.commit(ref)
        return sha, _request(f"{self.base}/zipball/{sha}", self._token, limit=limit)

    def raw(self, path: str, commit: str, limit: int) -> bytes:
        """One file of a public repository. This host takes no token and
        does not count against the API's hourly limit."""
        return _request(f"{RAW}/{self.repo}/{oid(commit)}/{quote(path)}", "", accept="*/*", limit=limit,
                        timeout=self._timeout)

    def head(self, branch: str) -> str:
        ref = self._json("/git/ref/heads/" + quote(branch_name(branch)))
        if ref.get("ref") != "refs/heads/" + branch or not isinstance(ref.get("object"), dict):
            raise Problem(INVALID, 502)
        return oid(ref["object"].get("sha"))

    def snapshot(self, head: str) -> Snapshot:
        commit = self._json("/git/commits/" + oid(head))
        if commit.get("sha") != head or not isinstance(commit.get("tree"), dict):
            raise Problem(INVALID, 502)
        tree = self._json("/git/trees/" + oid(commit["tree"].get("sha")) + "?recursive=1")
        if tree.get("truncated"):
            raise Problem("GitHub returned a partial file tree. Sync requires the complete tree.", 413)
        if tree.get("truncated") is not False or not isinstance(tree.get("tree"), list):
            raise Problem(INVALID, 502)
        files, skipped, size = {}, [], 0
        for entry in tree["tree"]:
            if not isinstance(entry, dict) or not isinstance(entry.get("path"), str):
                raise Problem(INVALID, 502)
            full = entry["path"]
            if entry.get("type") == "tree":
                continue
            # A file, symlink or submodule in place of the linked directory
            # or an ancestor is not a deletion of all the selected files.
            if self.prefix.startswith(full + "/"):
                raise Problem("A file now occupies the linked directory or a parent. Resolve it on GitHub.", 409)
            if not full.startswith(self.prefix):
                continue
            path = full[len(self.prefix):]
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
        for path in sorted(paths - found.keys()):
            sha = snapshot.files[path]
            if sha not in by_sha:
                by_sha[sha] = self.blob(sha)
            found[path] = by_sha[sha]
        for path, data in found.items():
            reject_lfs(path, data)
        return found

    def push(self, branch: str, head: str, message: str, changes: dict[str, bytes | None]) -> str:
        if not self._token:
            raise Problem("Connect a GitHub token with Contents write access to push.", 403)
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
        result = self._json(body={
            "query": "mutation Push($input:CreateCommitOnBranchInput!){createCommitOnBranch(input:$input)"
                     "{commit{oid}}}",
            "variables": {"input": {
                "branch": {"repositoryNameWithOwner": self.repo, "branchName": branch_name(branch)},
                "expectedHeadOid": oid(head), "message": {"headline": title, "body": body.strip()},
                "fileChanges": {"additions": additions, "deletions": deletions},
            }},
        })
        if result.get("errors"):
            if any(error.get("type") == "STALE_DATA" for error in result["errors"] if isinstance(error, dict)):
                raise Problem(MOVED, 409)
            raise Problem("GitHub refused the commit. Check for new commits, branch rules and Contents write access.", 409)
        try:
            return oid(result["data"]["createCommitOnBranch"]["commit"]["oid"])
        except (KeyError, TypeError):
            raise Problem(INVALID, 502) from None
