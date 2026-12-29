"""A work folder on another server keeps both versions when it cannot
suggest the disk's changes, even across the limit for storing a file."""

import json

import pytest

from gamma import gamma_sync, server_options
from gamma.db import connect_pages_db
from gamma.documents.model import stored_name, upload_url
from gamma.storage import content_digest
from gamma.vault import store
from test_file_changes_disk import _open
from test_page_text import _write
from test_remote_work_folders import (_props, _put, _save, _sync, _work,
                                      disk, far, over_http, owner, settled)  # noqa: F401


def _lines(letter, count):
    return (letter * 8191 + b"\n") * count


BASE = b"first\nanchor\nlast\n"


@pytest.mark.parametrize("name, local, online", [
    pytest.param("bad.tex", b"\xff\n", b"online bad\n", id="non-utf8"),
    pytest.param("large.tex", _lines(b"x", 129), b"online large\n", id="over-editor-limit"),
    pytest.param(".env", b"local secret\n", b"online secret\n", id="secret"),
    pytest.param("build.log", b"local build\n", b"online build\n", id="build"),
    # Each side fits the editor. A single suggestion needs both halves and
    # would exceed the journal's million characters.
    pytest.param("record.tex", _lines(b"d", 64), _lines(b"s", 64), id="untrackable"),
    # Independent edits with an unchanged line between them. Only the
    # merged file would exceed one MiB.
    pytest.param("merge.tex", _lines(b"a", 65) + b"anchor\nlast\n",
                 b"first\nanchor\n" + _lines(b"z", 65), id="oversized-merge"),
    pytest.param("listed.tex", b"l" * 65, b"online listed\n", id="listed-clash"),
])
def test_disk_wins_after_the_server_version_is_safe(owner, disk, over_http, far, monkeypatch, name, local, online):
    listed = name == "listed.tex"
    if listed:
        monkeypatch.setattr(server_options, "vault_keep_bytes", lambda: 64)
    link = _work(owner, over_http, "", disk, {name: BASE}, online_edit=True, external_review="always")
    _save(owner, link, changes=[{"path": name, "on": True}])
    key = link["id"]
    assert not _sync(owner, key)["last_error"]
    page = store.get(key, name)["page_id"]
    digest = content_digest(online)
    assert _write(owner, page, online.decode(), base=content_digest(BASE))["hash"] == digest
    upload = stored_name(digest, _props(far, page)["doc"]["ext"])
    _put(disk / name, local)

    send = gamma_sync.default_open
    saved = []

    def before_replace(method, path, headers, body=None):
        if method == "PUT" and path.endswith("/attachment") and json.loads(body)["base"] == digest:
            saved.extend(h["data"] for h in store.history(key, name))
        return send(method, path, headers, body)

    monkeypatch.setattr(gamma_sync, "default_open", before_replace)

    def check(data, at):
        assert not _sync(owner, key)["last_error"]
        row, doc = store.get(key, name), _props(far, page)["doc"]
        assert row["page_id"] == page and doc["at"] == at and row["size"] == len(data)
        assert (disk / name).read_bytes() == data
        assert row["hash"] == doc["hash"] == (content_digest(data) if at == "store" else "")
        if at == "store":
            assert owner.get(upload_url(stored_name(doc["hash"], doc["ext"]))).content == data
        else:
            assert doc["size"] == len(data)
        assert not _open(owner, page)

    check(local, "listed" if listed else "store")
    assert saved == [online]
    with connect_pages_db(far) as conn:
        assert not conn.execute("SELECT 1 FROM upload_retention WHERE name = ?", (upload,)).fetchone()
    assert owner.get(upload_url(upload)).content == online
    check(local, "listed" if listed else "store")
    if listed:
        # Even when both versions lack a hash, the listed size must advance.
        for data, at in [(b"l" * 90, "listed"), (b"small again\n", "store"), (b"l" * 80, "listed")]:
            _put(disk / name, data)
            check(data, at)
    assert [h["data"] for h in store.history(key, name)] == [online]
