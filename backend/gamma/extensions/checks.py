"""Offline entry checks. Neither compiler evaluates the package or imports its dependencies."""

import ast
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

from .manifest import inspect_package

_CHECK_UI = Path(__file__).with_name("check_ui.cjs")


def _browser(source, manifest):
    node = shutil.which("node")
    if not node:
        print("warning: no Node.js on PATH, skipped ui.js syntax and export checks", file=sys.stderr)
        return
    # Read from stdin as ESM even in a CommonJS checkout. No package scripts.
    options = dict(capture_output=True, env={k: v for k, v in os.environ.items() if k != "NODE_OPTIONS"})
    result = subprocess.run([node, "--input-type=module", "--check"], input=source, **options)
    if result.returncode:
        # A parser error may quote a whole minified bundle. Keep the location
        # and reason, without echoing source text into the diagnostics pane.
        lines = result.stderr.decode(errors="replace").splitlines()
        message = next((line for line in lines if line.startswith("SyntaxError:")), "JavaScript syntax error")
        if lines and "bad option:" in lines[0]:
            print("warning: this Node.js version cannot check ES modules. Try Node 22 or 24.", file=sys.stderr)
            return
        where = re.search(r"\[stdin\]:(\d+)", result.stderr.decode(errors="replace"))
        raise ValueError(f"ui.js:{where[1] if where else '?'}: {message}")
    required = {"default": manifest["views"], "commands": manifest["commands"], "activate": manifest["activate"]}
    request = {"source": source.decode("utf-8"), "required": [k for k, v in required.items() if v],
               "commands": [entry["id"] for entry in manifest["commands"]]}
    exports = subprocess.run([node, "--experimental-vm-modules", "--no-warnings", str(_CHECK_UI)],
                             input=json.dumps(request).encode(), **options)
    if exports.returncode or not exports.stdout:
        print("warning: ui.js syntax passed but exports could not be checked. "
              "Try Node 22 or 24 and install Gamma's frontend dependencies.", file=sys.stderr)
        return
    info = json.loads(exports.stdout)
    if info.get("warning"):
        print("warning: " + info["warning"], file=sys.stderr)
    if info.get("issues"):
        raise ValueError("\n".join(info["issues"]))


def _server(source, actions):
    try:
        tree = ast.parse(source, "server.py")
        code = compile(tree, "server.py", "exec")
    except SyntaxError as exc:
        raise ValueError(f"server.py:{exc.lineno}:{exc.offset}: {exc.msg}") from exc
    # A module may construct its exports dynamically. Only flag definite
    # omissions from a final literal mapping. The loader checks callability.
    if "actions" not in code.co_names:
        print("warning: server.py should export an actions dictionary", file=sys.stderr)
    elif (isinstance(last := tree.body[-1], ast.Assign)
          and any(isinstance(t, ast.Name) and t.id == "actions" for t in last.targets)
          and isinstance(last.value, ast.Dict) and all(isinstance(k, ast.Constant) for k in last.value.keys)):
        keys = {k.value for k in last.value.keys}
        missing = [a["id"] for a in actions if a["id"] not in keys]
        if missing:
            print(f"warning: server.py:{last.lineno}: actions is missing: " + ", ".join(missing), file=sys.stderr)


def check_package(folder):
    package = inspect_package(folder)
    if package.server:
        _server(package.server.read_bytes(), package.manifest["actions"])
    if "ui.js" in package.assets:
        _browser(package.assets["ui.js"], package.manifest)
    return package
