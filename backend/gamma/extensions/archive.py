"""Public GitHub snapshots. Previewing a package never imports it."""

import io
import stat
import zipfile
import zlib
from pathlib import Path

from ..filenames import refusal
from ..github_sync import remote
from .manifest import inspect_package

MAX_ARCHIVE = 8 << 20
MAX_FILES = 512
MAX_CONTENT = 32 << 20
MAX_MANIFEST = 128 << 10
TOO_LARGE = "The package is larger than 8 MiB."


def download(repository, ref, commit=""):
    """The package at ``commit``, else where ``ref`` points now. The source
    keeps ``ref`` as given, so an update of a branch still follows it."""
    try:
        git = remote.GitHub(repository, "", follow=False)
        remote.branch_name(ref or "HEAD")
        sha, raw = git.archive(commit or ref, limit=MAX_ARCHIVE)
        return {"kind": "github", "repository": git.repo, "ref": ref, "commit": sha}, raw
    except remote.Problem as exc:
        if exc.status == 403:
            raise ValueError("Check the public GitHub repository and branch, tag or commit.") from exc
        if exc.status == 409 and (commit or ref):  # without one it is an empty repository
            raise ValueError(f"GitHub has no branch, tag or commit named {commit or ref} in this repository. "
                             "Check the name and that it was pushed.") from exc
        if exc.status == 413:
            raise ValueError(TOO_LARGE) from exc
        if exc.status == 429:
            raise ValueError("GitHub is limiting requests. Try again later.") from exc
        raise ValueError(str(exc)) from exc


def _extract(archive, folder):
    members = archive.infolist()
    if len(members) > MAX_FILES or sum(m.file_size for m in members) > MAX_CONTENT:
        raise ValueError("The package exceeds 512 entries or 32 MiB unpacked.")
    root = None
    paths = {}
    for member in members:
        name = member.filename.removesuffix("/") if member.is_dir() else member.filename
        top, _, path = name.partition("/")
        root = root or top
        file_type = stat.S_IFMT(member.external_attr >> 16)
        if (top != root or not remote.valid_path(name) or member.orig_filename != member.filename
                or file_type not in (0, stat.S_IFDIR if member.is_dir() else stat.S_IFREG)
                or member.flag_bits & 1 or member.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)
                or any(refusal(p) for p in name.split("/"))):
            raise ValueError(f"The package contains an unsafe path, link or unsupported file: {path or name}.")
        if member.is_dir():
            continue
        if path.lower().endswith((".pyc", ".pyo")):
            raise ValueError(f"{path} is compiled Python. Remove it from the repository and add __pycache__/ to .gitignore.")
        if not path or path in paths:
            raise ValueError("Expected unique source files in a single GitHub directory.")
        paths[path] = member
    try:
        remote.check_paths(paths)
    except remote.Problem as exc:
        raise ValueError(str(exc)) from exc
    if "gamma.json" not in paths:
        raise ValueError("This repository has no gamma.json at its top level.")
    if paths["gamma.json"].file_size > MAX_MANIFEST:
        raise ValueError("The extension manifest exceeds 128 KiB.")
    for path, member in paths.items():
        target = folder / path
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open("xb") as output:
            output.write(archive.read(member))


def inspect_archive(raw: bytes, folder: Path):
    try:
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            _extract(archive, folder)
    except (zipfile.BadZipFile, RuntimeError, zlib.error) as exc:
        raise ValueError("Invalid GitHub package archive.") from exc
    try:
        return inspect_package(folder)
    except (FileNotFoundError, IsADirectoryError, PermissionError) as exc:  # Windows refuses to open a folder
        raise ValueError(f"The manifest requires {Path(exc.filename).name}.") from exc
    except RecursionError as exc:
        raise ValueError("The extension manifest is too deeply nested.") from exc
