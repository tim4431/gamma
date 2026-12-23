"""An author can validate a package and pick a release offline."""

import json
import subprocess
import sys
from pathlib import Path

import pytest
from jsonschema import Draft7Validator

from gamma.extensions.__main__ import main, resolve
from gamma.extensions.manifest import API_VERSION, BUILTIN, inspect_package, supports

ROOT = Path(__file__).resolve().parents[2]


def test_check_reads_entry_files_without_importing_the_package(tmp_path, capsys):
    manifest = {"id": "tools", "name": "Tools", "version": "1.0.0", "apiVersion": "^2.0.0",
                "views": [{"id": "one"}], "actions": [{"id": "run"}]}
    (tmp_path / "gamma.json").write_text(json.dumps(manifest))
    (tmp_path / "server.py").write_text("raise AssertionError('checker ran extension code')")
    with pytest.raises(SystemExit) as error:
        main(["check", str(tmp_path)])
    assert error.value.code != 0
    assert "ui.js" in capsys.readouterr().err
    (tmp_path / "ui.js").write_text("export default () => null")
    main(["check", str(tmp_path)])
    assert "tools 1.0.0" in capsys.readouterr().out


def test_author_requirement_has_a_lower_bound_and_one_major():
    assert supports(2, "2.0.0") and supports(2, "2.22.1")
    assert not supports(2, "3.0.0")
    assert not supports("^2.10.1", "2.9.9")
    assert not supports("^2.10.1", "2.10.0")
    assert supports("^2.10.1", "2.10.1")
    assert supports("^2.10.1", "2.11.0")
    assert not supports("^2.10.1", "3.0.0")
    for invalid in [True, 2.0, "2", "2.1.0", "^2.1", "^2.01.0", "*", None]:
        with pytest.raises(ValueError):
            supports(invalid)


def test_release_order_is_numeric_and_never_crosses_an_api_boundary():
    def release(v, api):
        return {"version": v, "apiVersion": api, "commit": "a" * 40}

    rows = [release("0.10.0", 2), release("0.9.0", 2), release("1.0.1", 3), release("0.11.0", "^2.5.0")]
    index = {"tools": {"repository": "https://example.org/tools", "releases": rows}}
    assert resolve(index, "tools", "2.2.0")["version"] == "0.10.0"
    assert resolve(index, "tools", "2.5.0")["version"] == "0.11.0"
    assert resolve(index, "tools", "3.0.1")["version"] == "1.0.1"
    with pytest.raises(ValueError, match="no release"):
        resolve(index, "tools", "1.9.0")
    rows.append(release("0.10.0", 2))
    with pytest.raises(ValueError, match="duplicate"):
        resolve(index, "tools")
    rows.pop()
    rows[0]["commit"] = "main"
    with pytest.raises(ValueError, match="commit"):
        resolve(index, "tools")


def test_editor_schema_accepts_packages_and_rejects_a_schedule_without_a_job():
    schema = json.loads((ROOT / "docs/extensions/gamma.schema.json").read_bytes())
    Draft7Validator.check_schema(schema)
    validator = Draft7Validator(schema)
    starter = ROOT / "examples/gamma-extension"
    inspect_package(starter)
    for path in [starter / "gamma.json", *BUILTIN.glob("*/gamma.json")]:
        validator.validate(json.loads(path.read_bytes()))
    sample = {"id": "tools", "name": "Tools", "version": "1.0.0", "apiVersion": "^2.0.0",
              "actions": [{"id": "run", "schedule": True}]}
    assert not validator.is_valid(sample)
    sample["actions"][0]["background"] = True
    validator.validate(sample)


@pytest.mark.parametrize("override", [
    {"description": ["text"]}, {"icon": "unknown"}, {"activte": True},
    {"views": [{"id": "tools", "locaton": "tab"}]},
])
def test_editor_and_loader_both_flag_manifest_typos(tmp_path, override):
    manifest = {"id": "tools", "name": "Tools", "version": "1.0.0", "apiVersion": 2,
                "views": [{"id": "tools"}], **override}
    schema = json.loads((ROOT / "docs/extensions/gamma.schema.json").read_bytes())
    assert not Draft7Validator(schema).is_valid(manifest)
    (tmp_path / "gamma.json").write_text(json.dumps(manifest))
    (tmp_path / "ui.js").write_text("export default () => null")
    with pytest.raises(ValueError):
        inspect_package(tmp_path)


def test_official_index_selects_the_bundled_releases():
    index = json.loads((ROOT / "docs/extensions/official.json").read_bytes())
    bundled = {p.parent.name for p in BUILTIN.glob("*/gamma.json")}
    assert bundled <= index.keys()
    for key, entry in index.items():
        selected = resolve(index, key, API_VERSION)
        if key not in bundled:
            continue
        manifest = inspect_package(BUILTIN / key).manifest
        assert entry["name"] == manifest["name"]
        for field in ("id", "version", "apiVersion"):
            assert selected[field] == manifest[field]


@pytest.mark.parametrize("folder", sorted({p.parent for p in BUILTIN.glob("*/test_*.py")}), ids=lambda p: p.name)
def test_bundled_package_offline_suite(folder):
    # Each standalone repository can import its own server module by name.
    subprocess.run([sys.executable, "-m", "unittest", "discover"], cwd=folder, check=True)
