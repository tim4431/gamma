"""A turn over JSON-RPC on the CLI's stdin and stdout, one object per line:
what the drivers of Codex's app-server (codex.py) and of an agent that
speaks the Agent Client Protocol (antigravity.py) share. One loop reads
every message in every phase, since notifications and the agent's own
requests can come before the response a request waits for: ``_request``
gives each to the driver's ``_dispatch``, which adds the events it makes of
it to ``_pending`` for ``_run`` to give (``_flush``)."""

import json
import threading
import time

from . import events


class RequestError(events.TurnFailed):
    """The agent answered a request with a JSON-RPC error (``code`` its
    code)."""

    def __init__(self, message: str, code=None):
        super().__init__(message)
        self.code = code


def parse(line: str) -> dict | None:
    """A line of the agent's as its message, None for anything else."""
    try:
        message = json.loads(line)
    except ValueError:
        return None
    return message if isinstance(message, dict) else None


class RpcTurn(events.Turn):
    envelope: dict = {}   # what every message carries beside its own: ACP's {"jsonrpc": "2.0"}, Codex's nothing

    def __init__(self, argv: list[str], **kw):
        super().__init__(argv, **kw)
        self._next_id = 0
        self._ids = threading.Lock()     # a steer is sent from the thread that answers
        self._pending: list[dict] = []   # events met while a request waited for its response

    def _message(self, method: str, params) -> dict:
        """A request of the next id, not sent."""
        with self._ids:
            self._next_id += 1
            message = {**self.envelope, "id": self._next_id, "method": method}
        if params is not None:
            message["params"] = params
        return message

    def _request(self, method: str, params, timeout: float, *, wait: bool = True) -> dict:
        """Send a request; with ``wait``, its result, every other message
        dispatched meanwhile. RequestError for a JSON-RPC error, TurnFailed
        for no answer within ``timeout`` seconds."""
        message = self._message(method, params)
        request_id = message["id"]
        self._send(message)
        if not wait:
            return {}
        deadline = time.monotonic() + timeout
        while True:
            line = self._read(deadline)
            if line is None:
                raise events.TurnFailed(f"{self.label} did not answer {method} within {int(timeout)} seconds.")
            message = parse(line)
            if message is None:
                continue
            if message.get("id") == request_id and "method" not in message:
                if "error" in message:
                    error = message.get("error") or {}
                    raise RequestError(str(error.get("message") or f"{self.label} refused {method}."),
                                       error.get("code"))
                return message.get("result") or {}
            self._dispatch(message)

    def _dispatch(self, message: dict) -> None:
        """A notification, a request of the agent's, or the response to a
        request nobody waits for."""
        raise NotImplementedError

    def _flush(self) -> list[dict]:
        pending, self._pending = self._pending, []
        return pending
