"""An author can validate a package and pick a release offline."""

import json
import shutil
from pathlib import Path

import pytest
from jsonschema import Draft7Validator

from gamma import extensions, jobs
from gamma.ai_client import UpstreamError
from gamma.extensions import ai
from gamma.extensions.__main__ import main, resolve
from gamma.extensions.manifest import CHAT_LIMIT, inspect_package, manifest_info, supports
from test_extension_ai import connect
from test_extensions import account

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
    validator.validate(json.loads((starter / "gamma.json").read_bytes()))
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


def editor(manifest):
    """Whether the editor accepts it."""
    return Draft7Validator(json.loads((ROOT / "docs/extensions/gamma.schema.json").read_bytes())).is_valid(manifest)


def test_css_scoping_is_opt_in_and_versioned(tmp_path):
    manifest = {"id": "tools.sample", "name": "Tools", "version": "1.0.0", "apiVersion": "^2.7.0",
                "views": [{"id": "main"}]}
    source = b'@media (min-width: 30em) { button { color: yellow } }'
    (tmp_path / "ui.css").write_bytes(source)
    (tmp_path / "ui.js").write_text("export default function Main() {}")
    (tmp_path / "gamma.json").write_text(json.dumps(manifest))
    assert inspect_package(tmp_path).assets["ui.css"] == source
    manifest["cssScope"] = "view"
    assert editor(manifest)
    (tmp_path / "gamma.json").write_text(json.dumps(manifest))
    assert inspect_package(tmp_path).assets["ui.css"] == b'@scope ([data-extension="tools.sample"]) {\n' + source + b"\n}\n"
    for invalid in ({**manifest, "apiVersion": 2}, {**manifest, "cssScope": "other"}):
        assert not editor(invalid)
        with pytest.raises(ValueError):
            manifest_info(invalid)


def test_manual_fields_are_independent_of_chat_and_sizes_only_apply_to_dialogs():
    title = {"type": "string", "description": "Title", "required": True}
    form = {"id": "save", "inputs": {"title": title}}
    dialog = {"id": "edit", "location": "dialog", "size": "compact"}
    package = {"id": "tools", "name": "Tools", "version": "1.0.0", "apiVersion": "^2.7.0"}
    for key, item in [("actions", form), ("views", dialog)]:
        sample = {**package, key: [item]}
        assert editor(sample)
        result = manifest_info(sample)[key][0]
        if key == "actions":
            assert result["inputs"] == form["inputs"] and result["chat"] is None
        else:
            assert result["size"] == "compact"
        for api in (2, "^2.6.9"):
            old = {**sample, "apiVersion": api}
            assert not editor(old)
            with pytest.raises(ValueError, match="2.7.0"):
                manifest_info(old)
    for changes in [{"views": [{**dialog, "location": "dock"}]}, {"views": [{**dialog, "size": "40em"}]},
                    {"actions": [{**form, "inputs": {}}]}, {"actions": [{**form, "inputs": {"x": {}}}]},
                    {"actions": [{**form, "inputs": {"x": {**title, "choices": ["a", "a"]}}}]}]:
        invalid = {**package, **changes}
        assert not editor(invalid)
        with pytest.raises(ValueError):
            manifest_info(invalid)


def asking(**changes):
    """A package that uses both fields of API 2.1."""
    return {"id": "tools", "name": "Tools", "version": "1.0.0", "apiVersion": "^2.1.0",
            "permissions": {"ai": "Writes a digest."},
            "actions": [{"id": "run", "chat": {"description": "Runs it"}}], **changes}


def chat(**fields):
    return {"actions": [{"id": "run", "chat": {"description": "Runs it", **fields}}]}


def argument(**fields):
    return chat(arguments={"day": {"type": "string", "description": "Which day", **fields}})


def many(count):
    return {f"a{n}": {"type": "number", "description": "A number"} for n in range(count)}


@pytest.mark.parametrize("changes", [
    # An older Gamma refuses the whole directory over a field it does not
    # know, unless the package asks for a newer API.
    {"apiVersion": 2, "actions": [{"id": "run"}]}, {"apiVersion": 2, "actions": [{"id": "run"}], "permissions": {}},
    {"apiVersion": "^2.0.0", "actions": [{"id": "run"}]}, {"apiVersion": "^2.0.9", "actions": [{"id": "run"}]},
    *({"apiVersion": api, "permissions": None} for api in (2, "^2.0.0", "^2.0.9")),
    {"permissions": {"files": "Reads your files."}}, {"permissions": ["ai"]}, {"permissions": {"ai": True}},
    {"permissions": {"ai": " "}}, {"permissions": {"ai": "x" * 201}},
    {"actions": [{"id": "run", "chat": True}]}, {"actions": [{"id": "run", "chat": {}}]},
    chat(description=" "), chat(description="x" * 501), chat(change=False), chat(changes="no"),
    {"actions": [{"id": "run", "background": True, "chat": {"description": "Runs it", "changes": False}}]},
    chat(arguments=["day"]), chat(arguments=many(13)), chat(arguments={"day": "string"}),
    *(chat(arguments={name: {"type": "string", "description": "Which"}}) for name in ("2nd", "a-b", "", "a" * 41)),
    chat(arguments={"day": {"type": "string"}}), chat(arguments={"day": {"description": "Which day"}}),
    argument(type="object"), argument(type=["string"]), argument(description=""), argument(description="x" * 301),
    argument(required="yes"), argument(default="today"),
    *(argument(type=kind, choices=["a"]) for kind in ("integer", "number", "boolean")),
    argument(choices=[]), argument(choices=["a"] * 31), argument(choices=[""]), argument(choices=[1]), argument(choices="a"),
], ids=lambda changes: json.dumps(changes)[:90])
def test_editor_and_loader_refuse_the_same_permissions_and_chat_fields(changes):
    # None stands for a manifest without that field.
    manifest = {name: value for name, value in asking(**changes).items() if value is not None}
    assert not editor(manifest)
    with pytest.raises(ValueError):
        manifest_info(manifest)


@pytest.mark.parametrize("changes", [
    {}, {"permissions": {}}, {"permissions": {"ai": "x" * 200}}, chat(description="x" * 500), chat(changes=False),
    {"actions": [{"id": "run", "background": True, "chat": {"description": "Runs it"}}]},
    {"actions": [{"id": "run", "background": True, "chat": {"description": "Runs it", "changes": True}}]},
    {"actions": [{"id": "run", "background": False, "chat": {"description": "Runs it", "changes": False}}]},
    chat(arguments=many(12)), chat(arguments={"a" * 40: {"type": "boolean", "description": "x" * 300, "required": True}}),
    argument(choices=["a"] * 30), argument(type="strings", choices=["a"]), argument(type="integer"),
], ids=lambda changes: json.dumps(changes)[:90])
def test_editor_and_loader_accept_the_same_permissions_and_chat_fields(changes):
    assert editor(asking(**changes))
    manifest_info(asking(**changes))


def test_what_a_manifest_leaves_out():
    info = manifest_info(asking(**argument()))
    # Saying nothing about changes must not skip the question.
    assert info["actions"][0]["chat"] == {"description": "Runs it", "changes": True, "arguments": {
        "day": {"type": "string", "description": "Which day", "required": False}}}
    plain = {"id": "tools", "name": "Tools", "version": "1.0.0", "apiVersion": 2, "actions": [{"id": "run"}]}
    assert editor(plain)
    assert (manifest_info(plain)["permissions"], manifest_info(plain)["actions"][0]["chat"]) == ({}, None)


def test_chat_fields_have_a_limit_together():
    """JSON Schema has no words for this one. The assistant reads all of them
    with every message."""
    def package(size):
        def ending(last):
            return asking(actions=[{"id": f"a{n}", "chat": {"description": text}}
                                   for n, text in enumerate([*["x" * 500] * 14, last])])
        shortest = json.dumps([action["chat"] for action in manifest_info(ending("x"))["actions"]])
        return ending("x" * (1 + size - len(shortest)))

    manifest_info(package(CHAT_LIMIT))
    over = package(CHAT_LIMIT + 1)
    assert editor(over)
    with pytest.raises(ValueError, match=f"exceed {CHAT_LIMIT} characters"):
        manifest_info(over)


def test_the_starter_counts_pages_and_writes_a_digest_with_or_without_ai(client, tmp_path, monkeypatch):
    shutil.copytree(ROOT / "examples/gamma-extension", tmp_path / "starter")
    monkeypatch.setenv("GAMMA_EXTENSIONS_DIR", str(tmp_path))
    state = client.app.state
    original, state.extensions = state.extensions, extensions.discover()
    try:
        user, _ = account("ext_starter")
        url = "/api/extensions/example.reading-count"

        def turn_on(revision="", **answers):
            assert user.put(url, json={"revision": revision, "enabled": True, **answers}).is_success

        def run(action, **args):
            answer = user.post(f"{url}/actions/{action}", json={"revision": user.get(url).json()["revision"], "args": args})
            return answer.json().get("result", answer.json())

        def digest():
            job = jobs.wait(run("digest")["job"])
            return user.get(url + "/storage?name=digest").json().get("value"), job["error"]

        turn_on(settings={"count": 3})   # as its first version left them
        assert digest()[0] is None and "No page with a title" in digest()[1]
        assert run("count", title="Bell inequalities") == {"count": 4}
        assert run("count", title=" Spin echoes ") == {"count": 5}
        assert "title" in run("count", title=" ")["detail"]
        assert [page["title"] for page in run("list")["pages"]] == ["Spin echoes", "Bell inequalities"]
        assert run("list", limit=1)["count"] == 5 and len(run("list", limit=1)["pages"]) == 1
        written, _ = digest()
        assert (written["text"], written["note"]) == ("- Spin echoes\n- Bell inequalities", "")

        connect(user)
        turn_on(user.get(url).json()["revision"], grants={"ai": True})
        monkeypatch.setattr(ai, "RETRY_AFTER", 0)
        monkeypatch.setattr(ai, "call_ai", lambda messages, *_, **__: "Both are about spins.")
        assert digest()[0]["text"] == "Both are about spins."

        def broken(*_, **__):
            raise UpstreamError(529, "busy")
        monkeypatch.setattr(ai, "call_ai", broken)
        written, _ = digest()
        assert written["text"].startswith("- Spin echoes") and "Try again later" in written["note"]
    finally:
        state.extensions = original
