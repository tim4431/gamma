"""The official Antigravity runtime owns the Google login. Both the readiness
check and the desktop's explicit login use the exact profile a chat uses.
A keyring may be shared with a terminal, a file-backed login may not be.
Neither operation opens a conversation or sends a prompt.
"""

import tempfile
from pathlib import Path

from .. import config, version
from . import events, rpc

LABEL = "Antigravity"
SIGN_IN = -32000
SESSION_MISSING = -32002
NOT_SIGNED_IN = "Sign in to Antigravity with Google in Settings → AI → Local agents on this computer."
UNAVAILABLE = "Could not check Antigravity. Update it with `agy update` and try again."
LOGIN_FAILED = "Antigravity could not complete Google sign-in. Choose Sign in with Google again in Local agents."
LOGIN_S = 180
CHECK_S = 15
# This connection uses the CLI's account. Never silently pick a billable
# API key or send a request to a Gemini API endpoint from the parent's env.
DROP_ENV = ("AGY_ADC_AUTH", "GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GEMINI_BASE_URL", "GOOGLE_GENAI_USE_VERTEXAI",
            "GOOGLE_GENAI_USE_ENTERPRISE", "GOOGLE_APPLICATION_CREDENTIALS")


def profile_dir() -> Path:
    # `agy models` uses ~/.gemini. Give that subprocess its own home so
    # even file-backed credentials and model preferences are the same.
    return config.ANTIGRAVITY_DIR / ".gemini"


class Client(rpc.RpcTurn):
    label = LABEL
    envelope = {"jsonrpc": "2.0"}
    token_in_env = False
    drop_env = DROP_ENV

    def __init__(self, argv: list[str], *, agent: str = "", **kwargs):
        args = [*argv, "acp", "--gemini-dir", str(profile_dir())]
        if agent:
            args += ["--agent", agent]
        super().__init__(args, **kwargs)

    def initialize(self, timeout: float) -> dict:
        result = self._request("initialize", {
            "protocolVersion": 1,
            "clientCapabilities": {"fs": {"readTextFile": False, "writeTextFile": False}, "terminal": False},
            "clientInfo": {"name": "gamma", "title": "Gamma", "version": version.VERSION or "dev"}}, timeout)
        if result.get("protocolVersion") != 1:
            raise events.TurnFailed(UNAVAILABLE)
        return result

    def _dispatch(self, message: dict) -> None:
        if "id" in message and "method" in message:
            self._send({**self.envelope, "id": message["id"],
                        "error": {"code": -32601, "message": "not supported"}})


def account_problem(argv: list[str], *, login: bool = False) -> str:
    """An empty string on success. Don't forward any login output or errors
    from the CLI, which may include personal details or sign-in URLs."""
    failure = LOGIN_FAILED if login else UNAVAILABLE
    try:
        with tempfile.TemporaryDirectory(prefix="gamma-acp-") as cwd:
            client = Client(argv, cwd=cwd)
            if client.child is None:
                return failure
            try:
                hello = client.initialize(CHECK_S)
                if login:
                    if not any(a.get("id") == "oauth-personal" for a in hello.get("authMethods", [])):
                        return UNAVAILABLE
                    client._request("authenticate", {"methodId": "oauth-personal"}, LOGIN_S)
                else:
                    # The CLI returns -32000 before listing without credentials.
                    # Restrict the lookup to an empty directory and ignore the list.
                    client._request("session/list", {"cwd": cwd}, CHECK_S)
                return ""
            finally:
                client._finish(True)
    except rpc.RequestError as exc:
        return NOT_SIGNED_IN if not login and exc.code == SIGN_IN else failure
    except (events.TurnFailed, EOFError, OSError):
        return failure
