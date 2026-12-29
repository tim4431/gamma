"""Offline checks and an opt-in local server for extension authors."""

import argparse
import json
from pathlib import Path

from .checks import check_package
from .manifest import API_VERSION, resolve


def main(argv=None):
    parser = argparse.ArgumentParser(description=f"Gamma extension API {API_VERSION}.")
    commands = parser.add_subparsers(dest="command", required=True)
    check = commands.add_parser("check", help="check the manifest and entry points offline without running the package",
                                description="Check the manifest and Python syntax. Node adds JavaScript syntax "
                                            "and export checks. Install Gamma's frontend dependencies for "
                                            "function and command checks. This does not run package code.")
    check.add_argument("folder", type=Path, help="directory containing gamma.json")
    dev = commands.add_parser("dev", help="run a trusted package on a temporary loopback server",
                              description="Run a trusted package with a disposable Gamma account. "
                                          "Its Python code runs on this machine. Save ui.js, ui.css, gamma.json "
                                          "or a Python file to update the extension. Ctrl+C to stop.")
    dev.add_argument("folder", type=Path, help="directory containing gamma.json")
    dev.add_argument("--static-dir", type=Path, help="built Gamma web app (default: frontend/dist)")
    select = commands.add_parser("resolve", help="find the newest compatible release in a local index")
    select.add_argument("index", type=Path)
    select.add_argument("id")
    select.add_argument("--api", default=API_VERSION, help="target extension API x.y.z")
    args = parser.parse_args(argv)
    try:
        if args.command == "check":
            manifest = check_package(args.folder).manifest
            print(f"{manifest['id']} {manifest['version']} is compatible with extension API {API_VERSION}")
        elif args.command == "dev":
            from .development import serve
            serve(args.folder, args.static_dir)
        else:
            entry = resolve(json.loads(args.index.read_bytes()), args.id, args.api)
            print(json.dumps(entry, indent=2))
    except (ValueError, OSError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
