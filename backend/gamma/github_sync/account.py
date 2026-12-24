"""The GitHub account a Gamma account connected (docs/dev/github_folders.md
"The account's connection"): one grant that lists its repositories and
serves every GitHub folder that account owns.

It is made in one of two ways. **Signing in** goes through Gamma's GitHub
App (``config.github_app``) with a code entered at github.com
(``cloud_oauth.DeviceSignIn``): the app asks for repository contents alone,
the person picks the repositories it may use at GitHub, and its token lasts
eight hours, renewed here with a refresh token GitHub rotates each time. A
**token** the person made at GitHub is kept as pasted, with whatever reach
they gave it.

The connection is the account-wide pref ``github-account``: ``{login, via
("app" | "token"), token, refresh, expires_at, client_id, connected_at}``,
both tokens sealed with the data directory's key. The pref is reserved:
/api/prefs refuses it, the synced profile never carries it, and ``status``
never shows a token. Sign-ins under way are in memory, one per account.
Refusals are ``remote.Problem``.
"""

import threading
import time

from cryptography.fernet import InvalidToken

from .. import cloud_oauth, config
from ..cloud_http import CloudConfigError, CloudError
from ..db import connect_users_db, get_pref, page_now, set_pref, update_pref
from ..logbuf import log
from ..publisher_sessions import seal, unseal
from . import remote
from .remote import Problem

PREF_KEY = "github-account"
WEB = "https://github.com"
AGAIN = "connect GitHub again"
DENIED = "GitHub access was not allowed."
NO_APP = "This server has no GitHub App to sign in with. Use an access token."
NOT_CONNECTED = "Connect your GitHub account first."
UNREADABLE = "Gamma can no longer read your GitHub connection (this server's encryption key changed). Connect again."
# An access token this close to its end is renewed first, so it outlives
# the operation it is asked for.
MARGIN_S = 300
GITHUB = cloud_oauth.Service(
    name="GitHub", device_url=lambda: WEB + "/login/device/code",
    token_url=lambda: WEB + "/login/oauth/access_token", authorize_url=lambda: WEB + "/login/oauth/authorize",
    # A GitHub App's reach is set where it is registered. This asks for a
    # token that expires and one to renew it, however the app is set.
    scopes=("offline_access",), required="", verification_url=WEB + "/login/device",
    client_hint="it must be a GitHub App with Device Flow on", send_secret=False)

_lock = threading.Lock()  # the three below
_waiting: dict[str, cloud_oauth.DeviceSignIn] = {}
_errors: dict[str, str] = {}  # why the last sign-in did not complete, until the next
_renewals: dict[str, threading.Lock] = {}  # one renewal at a time per account


class _Replaced(Exception):
    """The connection was forgotten or made again during a renewal."""


def _stored(user_id: str) -> dict | None:
    value, _ = get_pref(user_id, PREF_KEY)
    return value if isinstance(value, dict) and value.get("token") else None


def connected(user_id: str) -> bool:
    return _stored(user_id) is not None


def status(user_id: str) -> dict:
    """The connection as the app shows it. ``available``: there is a GitHub
    App to sign in with; ``choose_url`` where the person picks the
    repositories it may use; ``pending`` the code to enter while a sign-in
    waits; ``error`` why the last one did not complete."""
    client_id, app = config.github_app()
    stored = _stored(user_id) or {}
    with _lock:
        waiting = _waiting.get(user_id)
        if waiting and waiting.expired:
            del _waiting[user_id]
            _errors[user_id], waiting = cloud_oauth.CODE_EXPIRED, None
        error = _errors.get(user_id, "")
    return {"available": bool(client_id), "connected": bool(stored), "login": stored.get("login", ""),
            "via": stored.get("via", ""), "connected_at": stored.get("connected_at", ""),
            "choose_url": f"{WEB}/apps/{app}/installations/new" if app and stored.get("via") != "token" else "",
            "pending": waiting.view() if waiting else None, "error": error}


def start(user_id: str) -> dict:
    """Ask GitHub for a code. A new one replaces any that waits."""
    client_id, _ = config.github_app()
    if not client_id:
        raise Problem(NO_APP, 409)
    try:
        waiting = cloud_oauth.DeviceSignIn(GITHUB, cloud_oauth.OAuthClient(client_id))
    except (CloudConfigError, CloudError) as e:
        raise Problem(str(e), 502) from None
    with _lock:
        _errors.pop(user_id, None)
        _waiting[user_id] = waiting
    return status(user_id)


def cancel(user_id: str) -> dict:
    with _lock:
        _waiting.pop(user_id, None)
        _errors.pop(user_id, None)
    return status(user_id)


def poll(user_id: str) -> dict:
    """Ask GitHub once whether the code was entered, at most as often as it
    allows, and keep the connection once it was."""
    with _lock:
        waiting = _waiting.get(user_id)
    answer = waiting.ask() if waiting else {"state": "pending"}
    if answer["state"] == "pending":
        return status(user_id)
    value, error = None, answer.get("error") or DENIED
    if answer["state"] == "done":
        try:
            value, error = _connection("app", answer["access_token"]), ""
            value |= {"refresh": seal(answer["refresh_token"]), "expires_at": time.time() + answer["expires_in"],
                      "client_id": waiting.oauth.id}
        except Problem as e:
            error = str(e)
    with _lock:
        if _waiting.get(user_id) is waiting:  # else cancelled, or a new code asked for, meanwhile
            del _waiting[user_id]
            _errors[user_id] = error
            if value:
                _save(user_id, value)
    return status(user_id)


def connect_token(user_id: str, token: str) -> dict:
    """Keep a token the person made at GitHub, once GitHub says whose it is."""
    if not remote.check_token(token):
        raise Problem("Enter a GitHub token.")
    value = _connection("token", token)
    cancel(user_id)
    _save(user_id, value)
    return status(user_id)


def _connection(via: str, token: str) -> dict:
    login = remote.read(remote.API + "/user", token).get("login")
    if not isinstance(login, str) or not login:
        raise Problem(remote.INVALID, 502)
    return {"login": login, "via": via, "token": seal(token), "connected_at": page_now()}


def _save(user_id: str, value: dict) -> None:
    set_pref(user_id, PREF_KEY, value)
    log.info(f"[github] an account connected GitHub ({value['via']})")


def disconnect(user_id: str) -> dict:
    """Forget the connection. GitHub lets no client without a secret end a
    grant, so the person removes Gamma in their GitHub settings."""
    cancel(user_id)
    with connect_users_db() as conn:
        conn.execute("DELETE FROM user_prefs WHERE user_id = ? AND workspace_id = '' AND key = ?", (user_id, PREF_KEY))
        conn.commit()
    return status(user_id)


def _open(stored: dict, name: str) -> str:
    try:
        value = unseal(stored[name])
    except (InvalidToken, ValueError, KeyError):
        value = ""
    if not value:
        raise Problem(UNREADABLE, 403)
    return value


def _current(stored: dict) -> bool:
    return stored["via"] != "app" or stored["expires_at"] > time.time() + MARGIN_S


def token(user_id: str) -> str:
    """The connection's token, "" when there is none."""
    stored = _stored(user_id)
    if stored and not _current(stored):
        with _lock:
            renewal = _renewals.setdefault(user_id, threading.Lock())
        with renewal:
            stored = _stored(user_id)  # another request may have renewed it meanwhile
            if stored and not _current(stored):
                return _renew(user_id, stored)
    return _open(stored, "token") if stored else ""


def _renew(user_id: str, stored: dict) -> str:
    """GitHub ends both old tokens as it answers the new ones, so they are
    saved together, unless the connection is no longer the one renewed. A
    person waits for this, so it is tried once. Out of reach, the old token
    serves for as long as it lasts."""
    try:
        access, lifetime, refresh = cloud_oauth.refresh(
            GITHUB, cloud_oauth.OAuthClient(stored["client_id"]), _open(stored, "refresh"), again=AGAIN, attempts=1)
    except CloudConfigError as e:
        raise Problem(str(e), 403) from None
    except CloudError:
        if stored["expires_at"] > time.time():
            return _open(stored, "token")
        raise Problem("Unable to reach GitHub to renew your sign-in. Try again.", 502) from None

    def change(now):
        if not isinstance(now, dict) or now.get("refresh") != stored["refresh"]:
            raise _Replaced
        return {**now, "token": seal(access), "refresh": seal(refresh), "expires_at": time.time() + lifetime}

    try:
        update_pref(user_id, PREF_KEY, change)
    except _Replaced:
        raise Problem("Your GitHub connection changed. Try again.", 409) from None
    return access


def repositories(user_id: str) -> dict:
    """The repositories to choose from (``remote.repositories``)."""
    stored = _stored(user_id)
    if not stored:
        raise Problem(NOT_CONNECTED, 409)
    rows, more = remote.repositories(token(user_id), app=stored["via"] == "app")
    return {"repositories": rows, "more": more}
