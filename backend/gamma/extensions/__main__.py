"""Offline checks for package authors. No server, database or extension code."""

import argparse
import json
import re
from pathlib import Path

from .manifest import API_VERSION, inspect_package, package_id, supports, version


def resolve(index, key, api=API_VERSION):
    """Select one immutable revision from a local release index."""
    package_id(key)
    if not isinstance(index, dict) or not isinstance(index.get(key), dict):
        raise ValueError(f"no package {key!r} in this index")
    entry = index[key]
    repo = entry.get("repository")
    if not isinstance(repo, str) or not repo.startswith("https://"):
        raise ValueError(f"expected an HTTPS repository for {key}")
    if not isinstance(entry.get("releases"), list):
        raise ValueError(f"expected releases for {key}")
    seen = set()
    compatible = {}
    for release in entry["releases"]:
        if not isinstance(release, dict):
            raise ValueError(f"expected a release object for {key}")
        number = version(release.get("version"))
        if number in seen:
            raise ValueError(f"duplicate release {key} {release['version']}")
        seen.add(number)
        commit = release.get("commit")
        if not isinstance(commit, str) or not re.fullmatch(r"[a-f0-9]{40}", commit):
            raise ValueError(f"expected a full commit id for {key} {release['version']}")
        if supports(release.get("apiVersion"), api):
            compatible[number] = release
    if not compatible:
        raise ValueError(f"no release of {key} supports extension API {api}")
    release = compatible[max(compatible)]
    return {"id": key, "repository": repo, "version": release["version"],
            "apiVersion": release["apiVersion"], "commit": release["commit"]}


def main(argv=None):
    parser = argparse.ArgumentParser(description=f"Gamma extension API {API_VERSION}. Reads local files only.")
    commands = parser.add_subparsers(dest="command", required=True)
    check = commands.add_parser("check", help="validate a package manifest and required entry files")
    check.add_argument("folder", type=Path)
    select = commands.add_parser("resolve", help="find the newest compatible release in a local index")
    select.add_argument("index", type=Path)
    select.add_argument("id")
    select.add_argument("--api", default=API_VERSION, help="target extension API x.y.z")
    args = parser.parse_args(argv)
    try:
        if args.command == "check":
            manifest = inspect_package(args.folder).manifest
            print(f"{manifest['id']} {manifest['version']} is compatible with extension API {API_VERSION}")
        else:
            entry = resolve(json.loads(args.index.read_bytes()), args.id, args.api)
            print(json.dumps(entry, indent=2))
    except (ValueError, OSError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
