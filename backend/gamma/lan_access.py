"""A desktop library opened to the local network (docs/dev/desktop.md "Open
to the local network"): the desktop app starts such a server on every
interface with ``GAMMA_LAN_ACCESS`` (``config.lan_access``), and this gate,
outermost, refuses an address that is not this computer's or a local
network's before anything else reads the request. So neither a public
address of the computer's own nor a router that forwards the port makes the
library a site on the internet (but for a router that puts its own address
in place of the visitor's)."""

from fastapi.responses import JSONResponse

from . import config, host_scope

REFUSED = "This Gamma answers only its own local network."


class LocalNetworkOnly:
    """ASGI middleware: an http or websocket connection is refused (403; a
    websocket closed before it opens) unless ``host_scope.local_peer``. The
    address is the socket's peer, or what a proxy on this computer says of
    it (``FORWARDED_ALLOW_IPS``, which the shell pins to 127.0.0.1)."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] in ("http", "websocket"):
            client = scope.get("client")
            if not client or not host_scope.local_peer(client[0]):
                if scope["type"] == "websocket":
                    await send({"type": "websocket.close", "code": 1008, "reason": REFUSED})
                else:
                    await JSONResponse({"detail": REFUSED}, status_code=403)(scope, receive, send)
                return
        await self.app(scope, receive, send)


def guarded(app):
    """``app`` behind the gate where the desktop app opened it to the
    local network, else as it is. Added last, so it runs first."""
    if config.lan_access():
        app.add_middleware(LocalNetworkOnly)
    return app
