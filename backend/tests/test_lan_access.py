"""A desktop library opened to the local network (gamma/lan_access.py):
this computer and its network are answered, an address on the internet is
refused before anything reads the request, and no guest signs in."""

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

import gamma.app as app_mod
from conftest import login, make_page, make_user
from gamma import standby
from gamma.lan_access import REFUSED

FAR = "203.0.113.9"
NEAR = ("127.0.0.1", "192.168.1.20", "10.0.0.7", "100.101.102.103")


@pytest.fixture
def opened(monkeypatch):
    monkeypatch.setenv("GAMMA_DESKTOP_SERVER", "1")
    monkeypatch.setenv("GAMMA_LAN_ACCESS", "1")


def _from(app, ip):
    return TestClient(app, client=(ip, 40000))


def test_the_local_network_is_answered_and_the_internet_is_not(opened):
    app = app_mod.create_app()
    for ip in NEAR:
        assert _from(app, ip).get("/api/session").status_code == 200, ip
    far = _from(app, FAR)
    for path in ("/api/session", "/", "/api/no-such-route"):
        r = far.get(path)
        assert (r.status_code, r.json()) == (403, {"detail": REFUSED}), path
    assert _from(app, "a-name").get("/api/session").status_code == 403, "no address at all"


def test_a_page_socket_opens_from_the_network_only(opened):
    make_user("lan_owner", "lanownerpw1")
    owner = login("lan_owner", "lanownerpw1")
    page = make_page(owner, "Read on the phone")
    app = app_mod.create_app()

    def joined(ip):
        device = TestClient(app, client=(ip, 40000), cookies=owner.cookies)
        with device.websocket_connect(f"/api/ws/page/{page['id']}") as ws:
            return ws.receive_json()

    assert joined(NEAR[1])
    with pytest.raises(WebSocketDisconnect) as closed:
        joined(FAR)
    assert (closed.value.code, closed.value.reason) == (1008, REFUSED)


def test_a_desktop_library_that_was_not_opened_has_no_gate(monkeypatch):
    monkeypatch.setenv("GAMMA_DESKTOP_SERVER", "1")
    assert _from(app_mod.create_app(), FAR).get("/api/session").status_code == 200


def test_the_standby_of_an_opened_library_has_the_gate_too(opened, monkeypatch):
    monkeypatch.setattr(app_mod, "_upgrade_data_directory", lambda: {"title": "Update Gamma"})
    monkeypatch.setattr(standby, "standby_app", lambda guide: app_mod.FastAPI())
    app = app_mod.create_app()
    assert _from(app, FAR).get("/").status_code == 403
    assert _from(app, NEAR[1]).get("/").status_code == 404  # the bare app's own answer


def test_no_guest_signs_in_on_an_opened_library(opened):
    app = app_mod.create_app()
    assert _from(app, "127.0.0.1").post("/api/login-guest").status_code == 403
