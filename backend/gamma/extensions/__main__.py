"""Offline checks for package authors. No server, database or extension code."""

import argparse
import json
from pathlib import Path

from .manifest import API_VERSION, inspect_package, resolve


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
