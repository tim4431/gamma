"""A disposable, single-package Gamma. Imported only by 'gamma.extensions dev'."""

import os
import secrets
import socket
import sys
import tempfile
import threading
from contextlib import ExitStack
from dataclasses import replace
from pathlib import Path

from ..logbuf import log, scrub
from . import load
from .checks import check_package

_FRONTEND = Path(__file__).resolve().parents[3] / "frontend" / "dist"
_ASSETS = {"ui.js", "ui.css"}
_SCRIPT = """<script data-extension-build="BUILD">
window.__GAMMA_EXTENSION_DEV__ = true;
(() => {
  let seen = REVISION, reported = "";
  const notify = detail => window.dispatchEvent(new CustomEvent("gamma:extension-dev", {detail, cancelable: true}));
  async function poll() {
    try {
      const response = await fetch("/__gamma_extension_updates", { cache: "no-store" });
      if (response.ok) {
        const {changes, error, ...detail} = await response.json();
        const kind = ["package", "js", "css"].find(key => changes[key] > seen);
        if (kind) {
          seen = Math.max(...Object.values(changes));
          if (notify({...detail, kind})) return location.reload();
          reported = "";
        }
        if (error && error !== reported) {
          notify({id: detail.id, build: detail.build, kind: "error", error});
          reported = error;
        }
      }
    } catch { /* Try again on the next tick. */ }
    setTimeout(poll, 500);
  }
  window.addEventListener("load", () => setTimeout(poll, 500), {once: true});
})();
</script>"""


def _stamp(folder):
    files = set(_ASSETS) | {"gamma.json"}
    for root, dirs, names in os.walk(folder):
        dirs[:] = [d for d in dirs if not d.startswith(".") and d not in {"node_modules", "venv", "__pycache__"}]
        files.update((Path(root) / name).relative_to(folder).as_posix() for name in names if name.endswith(".py"))
    stamps = {}
    for name in files:
        try:
            value = (folder / name).stat()
            stamps[name] = value.st_mtime_ns, value.st_size
        except OSError:
            pass
    return stamps


def _diagnosis(error, folder):
    """Keep a local file and line in the browser. Full traces stay in the terminal."""
    if isinstance(error, SyntaxError):
        reason = f"{Path(error.filename or 'server.py').name}:{error.lineno}: {error.msg}"
    elif isinstance(error, OSError) and error.filename:
        reason = f"{Path(error.filename).name}: {error.strerror}"
    else:
        reason = str(error) or type(error).__name__
        frame = error.__traceback__
        location = ""
        while frame:
            path = Path(frame.tb_frame.f_code.co_filename)
            if path.is_relative_to(folder):
                location = f"{path.relative_to(folder)}:{frame.tb_lineno}: "
            frame = frame.tb_next
        reason = location + reason.replace(str(folder), ".")
    return scrub(reason)[:600]


class Preview:
    def __init__(self, registry, folder):
        self.registry = registry
        self.folder = folder
        self.stamp = self.applied = {}
        self.updates = {"build": "", "changes": {"package": 0}}
        self.refresh()

    @property
    def build(self):
        return self.updates["build"]

    def refresh(self, stopped=None, stamp=None):
        self.stamp = stamp if stamp is not None else _stamp(self.folder)
        try:
            self._apply(stopped)
        except (Exception, SystemExit) as error:
            self.updates = {**self.updates, "error": _diagnosis(error, self.folder)}
            raise

    def _apply(self, stopped):
        from . import store

        changed = {name for name in self.applied.keys() | self.stamp.keys()
                   if self.applied.get(name) != self.stamp.get(name)}
        if not changed and self.build and "error" not in self.updates:
            return
        package = check_package(self.folder)
        # Unique even for an edit to a helper imported by server.py, which
        # the normal four-file build hash doesn't cover.
        build = secrets.token_hex(8)
        registry = self.registry
        key = package.manifest["id"]
        if changed <= _ASSETS and self.updates.get("id") == key:
            # A browser edit must not restart Python, stop a running job,
            # or race a workspace catalog notification with the dev event.
            old = registry.installed[key]
            kind = "js" if "ui.js" in changed or old.assets.get("ui.js") != package.assets.get("ui.js") else "css"
            candidate = replace(old, assets=package.assets, manifest={**package.manifest, "build": build})
        else:
            kind = "package"
            candidate = load(self.folder, package, commit=build)
        if stopped is not None and stopped.is_set():
            if kind == "package":
                candidate.retire()
            return

        def publish():
            if kind == "package":
                for previous in list(registry.installed):
                    registry.retire(previous)
            registry.installed[key] = candidate
            registry.sources[key] = {"kind": "folder"}
            # Coalesce fast saves without letting a CSS edit hide a JS change.
            changes = self.updates["changes"]
            self.updates = {"id": key, "build": build, "previous": self.build, "css": candidate.manifest["css"],
                            "changes": {**changes, kind: max(changes.values()) + 1}}
            self.applied = self.stamp

        with registry.lock:
            if kind == "package":
                store.packages_switched(list(registry.installed), publish)
            else:
                publish()
        log.info("[extensions] loaded %s (%s)", candidate.id, build)

    def watch(self, stopped):
        while not stopped.wait(0.5):
            stamp = _stamp(self.folder)
            if stamp != self.stamp:
                try:
                    self.refresh(stopped, stamp)
                except (Exception, SystemExit):
                    log.exception("[extensions] reload failed. Keeping %s. Save again to retry.", self.build)


def _preview_app(app, preview, html, port):
    from starlette.concurrency import run_in_threadpool
    from starlette.datastructures import MutableHeaders
    from starlette.requests import HTTPConnection
    from starlette.responses import HTMLResponse, JSONResponse, PlainTextResponse

    from ..auth import session_lookup

    # Cookies ignore ports. Don't log out another Gamma on 127.0.0.1.
    prefix = f"gamma_dev_{port}_"
    headers = {"Cache-Control": "no-store"}

    async def serve(scope, receive, send):
        if scope["type"] not in ("http", "websocket"):
            return await app(scope, receive, send)
        if scope.get("method") == "GET":
            if scope["path"] == "/__gamma_extension_build":
                return await PlainTextResponse(preview.build, headers=headers)(scope, receive, send)
            if scope["path"] == "/__gamma_extension_updates":
                update = preview.updates
                if "error" in update:
                    token = HTTPConnection(scope).cookies.get(prefix + "session")
                    account = await run_in_threadpool(session_lookup, token)
                    if not account or not account[3]:
                        update = {k: v for k, v in update.items() if k != "error"}
                return await JSONResponse(update, headers=headers)(scope, receive, send)
            if scope["path"] in ("/", "/index.html"):
                update = preview.updates
                script = _SCRIPT.replace("BUILD", update["build"]).replace("REVISION", str(max(update["changes"].values())))
                page = html.replace("<head>", "<head>" + script, 1)
                return await HTMLResponse(page, headers=headers)(scope, receive, send)
        request = MutableHeaders(scope=scope)
        cookies = (part.strip() for part in request.get("cookie", "").split(";"))
        request["cookie"] = "; ".join(c.removeprefix(prefix) for c in cookies if c.startswith(prefix))

        async def reply(message):
            if message["type"] == "http.response.start":
                response = MutableHeaders(scope=message)
                values = response.getlist("set-cookie")
                if values:
                    del response["set-cookie"]
                    for value in values:
                        response.append("set-cookie", prefix + value)
            await send(message)

        await app(scope, receive, reply)

    return serve


def serve(folder, static_dir=None):
    """Run once, in a fresh interpreter. Gamma binds its data paths at import."""
    static_dir = (static_dir or _FRONTEND).resolve()
    if not (static_dir / "index.html").is_file():
        raise ValueError(f"no index.html in {static_dir}. Run npm run build in frontend or use --static-dir.")
    html = (static_dir / "index.html").read_text(encoding="utf-8")
    if "gamma.config" in sys.modules:
        raise ValueError("Start dev in a fresh process with python -m gamma.extensions dev FOLDER.")
    with tempfile.TemporaryDirectory(prefix="gamma-extension-") as root, socket.socket() as sock, ExitStack() as cleanup:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
        for name in list(os.environ):
            if name.startswith(("GAMMA_", "OPENAI_", "ANTHROPIC_")):
                del os.environ[name]
        os.environ.update(GAMMA_DATA_DIR=root, GAMMA_STATIC_DIR=str(static_dir), GAMMA_EXTENSIONS_DIR="",
                          GAMMA_ADMIN_USER="reader", GAMMA_LOCAL_AGENTS="0", GAMMA_SYNC_INTERVAL="0",
                          GAMMA_UPDATE_CHECK="off", GAMMA_OCR="off")
        import uvicorn

        from .. import db, server_options
        cleanup.callback(db.close_connections)  # Windows needs the SQLite cache closed before deleting the files.
        # Match the offline browser harness, including during the first seed.
        for name in ("metadata_lookup", "model_catalog", "citation_styles", "extension_directory", "ocr_auto"):
            server_options.OPTIONS[name] = replace(server_options.OPTIONS[name], default=False)
        from ..app import app

        # Even a same-size edit in one second must bypass stale Python bytecode.
        sys.pycache_prefix = str(Path(root) / "cache")
        sys.dont_write_bytecode = True
        preview = Preview(app.state.extensions, folder.resolve())
        web = _preview_app(app, preview, html, port)
        server = uvicorn.Server(uvicorn.Config(web, access_log=False, proxy_headers=False))
        stopped = threading.Event()
        thread = threading.Thread(target=preview.watch, args=(stopped,), daemon=True)
        thread.start()
        try:
            key = next(iter(app.state.extensions.installed))
            print(f"Watching {preview.folder} ({preview.build})", flush=True)
            print(f"Open http://127.0.0.1:{port}/?extension={key} as reader. Save to reload. Ctrl+C to stop.", flush=True)
            server.run(sockets=[sock])
        except KeyboardInterrupt:
            pass
        finally:
            stopped.set()
            # A blocking import in the package's own code must not trap Ctrl+C.
            thread.join(timeout=3)
