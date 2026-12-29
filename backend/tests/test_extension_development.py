"""The author CLI checks a package as data and runs it only in an explicit preview."""

import json
import shutil
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from conftest import make_user
from gamma.extensions import Registry, checks
from gamma.extensions.__main__ import main
from gamma.extensions.development import Preview, _preview_app, _stamp

PARSER = Path(__file__).resolve().parents[2] / "frontend/node_modules/@babel/parser"


def package(folder, **entries):
    manifest = {"id": "local.dev", "version": "1.0.0", "apiVersion": 2, "name": "Local", **entries}
    (folder / "gamma.json").write_text(json.dumps(manifest))


def test_static_python_check(tmp_path, capsys):
    package(tmp_path, actions=[{"id": "add"}])
    entry = tmp_path / "server.py"
    entry.write_text("raise RuntimeError('never evaluated')")
    main(["check", str(tmp_path)])
    assert "actions dictionary" in capsys.readouterr().err
    entry.write_text("actions = {}")
    main(["check", str(tmp_path)])
    assert "missing: add" in capsys.readouterr().err
    entry.write_text("actions = {}\nactions['add'] = lambda *args: 0")
    main(["check", str(tmp_path)])
    assert not capsys.readouterr().err
    entry.write_text("def add(:\n")
    with pytest.raises(SystemExit):
        main(["check", str(tmp_path)])
    assert "server.py:1:" in capsys.readouterr().err


def test_no_node_keeps_the_basic_check(tmp_path, capsys, monkeypatch):
    package(tmp_path, views=[{"id": "main"}])
    (tmp_path / "ui.js").write_text("no JS here")
    monkeypatch.setattr(shutil, "which", lambda _: None)
    main(["check", str(tmp_path)])
    result = capsys.readouterr()
    assert "skipped ui.js" in result.err and "local.dev 1.0.0" in result.out


@pytest.mark.skipif(not shutil.which("node"), reason="JavaScript checks use Node")
def test_static_browser_check(tmp_path, capsys):
    package(tmp_path, views=[{"id": "main"}], commands=[{"id": "run"}], activate=True)
    entry = tmp_path / "ui.js"
    entry.write_text("throw Error('never evaluated'); const f = () => {}; export { f as default, f as activate, f as commands }")
    main(["check", str(tmp_path)])
    warnings = capsys.readouterr().err
    assert not warnings if PARSER.exists() else "install Gamma's frontend dependencies" in warnings
    entry.write_text("export const commands = {}")
    with pytest.raises(SystemExit):
        main(["check", str(tmp_path)])
    assert "default, activate" in capsys.readouterr().err
    entry.write_text("export default function (")
    with pytest.raises(SystemExit):
        main(["check", str(tmp_path)])
    assert "ui.js:1" in capsys.readouterr().err


@pytest.mark.skipif(not shutil.which("node"), reason="JavaScript checks use Node")
def test_backend_only_install_checks_syntax_and_export_names(tmp_path, capsys, monkeypatch):
    package(tmp_path, views=[{"id": "main"}])
    # Put the checker in a backend tree without the frontend's node_modules.
    helper = tmp_path / "backend/gamma/extensions/check_ui.cjs"
    helper.parent.mkdir(parents=True)
    shutil.copy(checks._CHECK_UI, helper)
    monkeypatch.setattr(checks, "_CHECK_UI", helper)
    entry = tmp_path / "ui.js"
    entry.write_text("export default () => null")
    main(["check", str(tmp_path)])
    assert "frontend dependencies" in capsys.readouterr().err
    entry.write_text("export const other = 42")
    with pytest.raises(SystemExit):
        main(["check", str(tmp_path)])
    assert "missing export" in capsys.readouterr().err
    # Even an unavailable VM inspector must not prevent the syntax check.
    helper.unlink()
    entry.write_text("export default () => null")
    main(["check", str(tmp_path)])
    assert "syntax passed" in capsys.readouterr().err
    entry.write_text("\nexport default = {};")
    with pytest.raises(SystemExit):
        main(["check", str(tmp_path)])
    assert "ui.js:2" in capsys.readouterr().err


@pytest.mark.skipif(not shutil.which("node") or not PARSER.exists(), reason="needs Node and frontend dependencies")
def test_ui_reports_literal_mistakes_but_allows_dynamic_commands(tmp_path, capsys):
    package(tmp_path, views=[{"id": "main"}], commands=[{"id": "run"}], activate=True)
    entry = tmp_path / "ui.js"
    entry.write_text("export default 12\nconst start = null\nexport { start as activate }\n"
                     "export const commands = { rum() {} }")
    with pytest.raises(SystemExit):
        main(["check", str(tmp_path)])
    errors = capsys.readouterr().err
    assert "ui.js:1:" in errors and "default export must be a function" in errors
    assert "ui.js:2:" in errors and "activate must be a function" in errors
    assert "ui.js:4:" in errors and "missing run" in errors and "Found rum" in errors
    package(tmp_path, commands=[{"id": "run"}])
    for source in ["const m = {}; export { m as commands }; m.run = () => {}",
                   "export const commands = { ...makeCommands() }",
                   "export const commands = { [id]: run }",
                   "export const commands = { run: buildCommand() }"]:
        entry.write_text(source)
        main(["check", str(tmp_path)])
        assert not capsys.readouterr().err


@pytest.fixture
def preview_registry(client):
    # Starlette keeps extensions outside State.__dict__, so pytest 9.2's
    # monkeypatch.setattr would delete the shared registry on teardown.
    state = client.app.state
    original, state.extensions = state.extensions, Registry()
    try:
        yield state.extensions
    finally:
        state.extensions = original


def test_preview_updates_one_package_and_keeps_the_same_session(tmp_path, client, preview_registry):
    package(tmp_path, views=[{"id": "main"}])
    (tmp_path / "ui.js").write_text("export default () => null")
    preview = Preview(preview_registry, tmp_path)
    first = preview.build
    make_user("dev-author", "test-pw", is_admin=1)
    page = TestClient(_preview_app(client.app, preview, "<head></head>", 9421))
    page.portal = client.portal
    page.cookies.set("session", "another-Gamma")
    assert "window.__GAMMA_EXTENSION_DEV__ = true" in page.get("/").text
    assert first in page.get("/?extension=local.dev").text
    assert page.post("/api/login", json={"username": "dev-author", "password": "test-pw"}).status_code == 200
    assert page.cookies["session"] == "another-Gamma"
    url = "/api/extensions/local.dev"
    assert page.put(url, json={"enabled": True, "revision": "", "settings": {"count": 4}}).status_code == 200
    old = preview_registry.installed["local.dev"]
    (tmp_path / "gamma.json").write_text("{")
    with pytest.raises(ValueError):
        preview.refresh()
    assert preview.build == first and not old.retired.is_set()
    updates = "/__gamma_extension_updates"
    assert "gamma.json" in page.get(updates).json()["error"]
    assert "error" not in TestClient(page.app).get(updates).json()
    package(tmp_path, views=[{"id": "main"}])
    (tmp_path / "ui.css").write_text(".local { padding: 1px }")
    assert preview.stamp != _stamp(tmp_path)
    preview.refresh()
    assert first != preview.build == page.get("/__gamma_extension_build").text
    assert old.retired.is_set()
    assert "error" not in page.get(updates).json()
    original = page.get(url).json()["revision"]
    (tmp_path / "ui.js").write_text("export default () => 'changed'")
    preview.refresh()
    js = page.get(updates).json()
    assert js["changes"]["js"] > js["changes"]["package"]
    (tmp_path / "ui.css").unlink()
    preview.refresh()
    style = page.get(updates).json()
    assert style["previous"] == js["build"] and not style["css"]
    assert style["changes"]["css"] > style["changes"]["js"] == js["changes"]["js"]
    assert page.get(url).json()["revision"] == original
    assert page.get(url).json()["settings"] == {"count": 4}
    assert page.post("/api/logout").status_code == 200
    assert page.cookies["session"] == "another-Gamma"
    assert page.get(url).status_code != 200


def test_helper_edit_restarts_python_and_an_import_failure_keeps_the_old_package(tmp_path, client, monkeypatch):
    monkeypatch.setattr(sys, "dont_write_bytecode", True)
    package(tmp_path, commands=[{"id": "one"}], actions=[{"id": "read"}])
    (tmp_path / "ui.js").write_text("export const commands = { one() {} }")
    (tmp_path / "server.py").write_text("from .tools.util import n\nactions = {'read': lambda ctx, args: n}")
    helper = tmp_path / "tools/util.py"
    helper.parent.mkdir()
    helper.write_text("n = 1")
    registry = Registry()
    preview = Preview(registry, tmp_path)
    old = registry.installed["local.dev"]
    try:
        (tmp_path / "ui.js").write_text("export const commands = { one() {return 1} }")
        preview.refresh()
        assert old.server is registry.installed["local.dev"].server
        assert not old.retired.is_set()
        before = preview.build
        helper.write_text("\nraise ValueError('token=hidden')")
        with pytest.raises(ValueError):
            preview.refresh()
        assert preview.build == before and not old.retired.is_set()
        assert "util.py:2:" in preview.updates["error"] and "hidden" not in preview.updates["error"]
        helper.write_text("n = 25")
        preview.refresh()
        assert preview.build != before and old.retired.is_set()
        assert "error" not in preview.updates
        assert registry.installed["local.dev"].run("read", None, {}) == 25
        assert preview.updates["changes"]["package"] > preview.updates["changes"]["js"]
    finally:
        registry.retire("local.dev")
