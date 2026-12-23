"""Public GitHub snapshots. Previewing a package never imports it."""

import io
import re
import stat
import zipfile
import zlib
from pathlib import Path

from ..github_sync import remote
from .manifest import inspect_package

MAX_ARCHIVE = 8 << 20
MAX_FILES = 512
MAX_CONTENT = 32 << 20
_DEVICE = re.compile(r"(?:con|aux|prn|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\..*)?$", re.I)


def download(repository, ref):
    try:
        git = remote.GitHub(repository, "")
        sha, raw = git.archive(ref, limit=MAX_ARCHIVE)
        return {"kind": "github", "repository": git.repo, "ref": ref, "commit": sha}, raw
    except remote.Problem as exc:
        if exc.status == 403:
            raise ValueError("Check the public GitHub repository and branch, tag or commit.") from exc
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
                or any(p.endswith(".") or ":" in p or _DEVICE.fullmatch(p) for p in name.split("/"))):
            raise ValueError("The package contains an unsafe path, link or unsupported file.")
        if member.is_dir():
            continue
        if not path or path in paths or path.lower().endswith((".pyc", ".pyo")):
            raise ValueError("Expected unique source files in a single GitHub directory.")
        paths[path] = member
    try:
        remote.check_paths(paths)
    except remote.Problem as exc:
        raise ValueError(str(exc)) from exc
    if "gamma.json" not in paths:
        raise ValueError("This repository has no gamma.json at its top level.")
    if paths["gamma.json"].file_size > 128 << 10:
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
    except FileNotFoundError as exc:
        raise ValueError(f"The manifest requires {Path(exc.filename).name}.") from exc
    except RecursionError as exc:
        raise ValueError("The extension manifest is too deeply nested.") from exc
