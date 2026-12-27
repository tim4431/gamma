"""Cached public metadata and shared limits for providers with several hosts."""

import http.client
import math
import threading
import time
from collections import OrderedDict
from contextlib import contextmanager
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request
from weakref import WeakValueDictionary

from . import net_guard, server_options

# Some providers refuse Python's own name with a 403, Wikidata among them.
USER_AGENT = "gamma-pdf-annotator/1.0 (metadata lookup)"
# The body is held whole in server memory and may be cached there, so one
# answer can't take more than this.
_MAX_MB = 12
_MAX_BODY = _MAX_MB * 1024 * 1024
_CACHE_BYTES = 32 * 1024 * 1024
# A silent socket holds the provider's lock, and so every other caller of
# that provider, until it gives up.
_TIMEOUT = 20


class FetchError(ValueError):
    """A fetch that failed, saying what happened. ``kind`` is one of off,
    status, timeout, unreachable, broken, too_large, invalid; ``status`` the
    HTTP status, ``retry_after`` the seconds of a numeric Retry-After,
    ``host`` the requested host (what Gamma paces by, not a redirect's).
    The cause stays in ``__cause__``. A ValueError, so ``except ValueError``
    and the routes' 400 keep working."""

    def __init__(self, message, kind, host=None, status=None, retry_after=None):
        super().__init__(message)
        self.kind, self.host, self.status, self.retry_after = kind, host, status, retry_after


class BodyCache:
    """Response bodies in memory. Past the limits the least recently used
    ones go. Reading or storing one never waits for a request."""

    def __init__(self, size, count):
        self._size, self._count = size, count
        self._lock = threading.Lock()
        self._bodies = OrderedDict()

    def get(self, key, seconds=math.inf):
        with self._lock:
            stored, raw = self._bodies.get(key, (0, None))
            if raw is None or time.monotonic() - stored >= seconds:
                return None
            self._bodies.move_to_end(key)
            return raw

    def put(self, key, raw):
        with self._lock:
            self._bodies[key] = (time.monotonic(), raw)
            self._bodies.move_to_end(key)
            while (len(self._bodies) > self._count
                   or sum(len(data) for _, data in self._bodies.values()) > self._size):
                self._bodies.popitem(last=False)


_cache = BodyCache(_CACHE_BYTES, 64)
_locks_lock = threading.Lock()
_locks = WeakValueDictionary()
_last = {}


def _provider_lock(origin):
    # Serialize requests and cache misses for one provider. A slow request
    # must not block an unrelated provider.
    with _locks_lock:
        return _locks.setdefault(origin, threading.RLock())


@contextmanager
def request_slot(url, min_interval=0, rate_group=None):
    origin = rate_group or urlsplit(url).hostname
    with _provider_lock(origin):
        if not min_interval:
            yield
            return
        if origin in _last:
            delay = _last[origin] + min_interval - time.monotonic()
            if delay > 0:
                time.sleep(delay)
        try:
            yield
        finally:
            _last[origin] = time.monotonic()


def _retry_after(headers):
    value = (headers.get("Retry-After") or "").strip() if headers is not None else ""
    return int(value) if value.isdigit() else None


def _invalid(host, reason=""):
    if reason.startswith("blocked URL scheme"):
        return FetchError("Gamma fetches only http and https addresses.", "invalid", host)
    if reason.startswith("blocked internal"):
        return FetchError(f"{host} is not a public address, so Gamma doesn't fetch it.", "invalid", host)
    if host:
        return FetchError(f"Gamma can't fetch this address of {host}.", "invalid", host)
    return FetchError("This isn't a web address Gamma can fetch.", "invalid", host)


def _failure(exc, host):
    """Map a failure to a FetchError. The order matters: HTTPError and
    BlockedUrlError are URLErrors, and every URLError is an OSError."""
    if isinstance(exc, URLError) and isinstance(exc.reason, net_guard.BlockedUrlError):
        exc = exc.reason
    if isinstance(exc, HTTPError):
        return FetchError(f"{host} answered {exc.code}.", "status", host, exc.code, _retry_after(exc.headers))
    if isinstance(exc, TimeoutError) or (isinstance(exc, URLError) and isinstance(exc.reason, TimeoutError)):
        return FetchError(f"{host} didn't answer within {_TIMEOUT} seconds.", "timeout", host)
    if isinstance(exc, net_guard.BlockedUrlError):
        reason = str(exc.reason)
        if reason.startswith("cannot resolve"):
            return FetchError(f"Could not reach {host}. Check the server's connection.", "unreachable", host)
        return _invalid(host, reason)
    if isinstance(exc, OSError):
        return FetchError(f"Could not reach {host}. Check the server's connection.", "unreachable", host)
    if isinstance(exc, http.client.HTTPException):
        return FetchError(f"{host} broke off its answer.", "broken", host)
    if isinstance(exc, ValueError):  # UnicodeError too: a path that isn't ASCII
        return _invalid(host)
    return None


def fetch_metadata(url: str, *, cache_seconds=0, min_interval=0, rate_group=None) -> bytes:
    """For public URLs only, never credentials. Serialize by provider
    across different queries and after failures. Cache hits use no slot.
    Every failure is a FetchError."""
    try:
        host, malformed = urlsplit(url).hostname, None
    except ValueError as exc:  # a malformed bracketed host
        host, malformed = None, exc
    if not server_options.get("metadata_lookup"):
        raise FetchError("Paper lookups are off in Settings → Server → Online services.", "off", host)
    if malformed:
        raise _invalid(None) from malformed
    with _provider_lock(rate_group or host):
        raw = _cache.get(url, cache_seconds)
        if raw is not None:
            return raw
        try:
            request = Request(url, headers={"User-Agent": USER_AGENT})
            with request_slot(url, min_interval, rate_group), net_guard.guarded_urlopen(request, timeout=_TIMEOUT) as response:
                raw = response.read(_MAX_BODY + 1)
                # A bounded read returns what arrived when the connection
                # ends early, without raising, and leaves ``length`` at the
                # bytes still owed (http.client.HTTPResponse.read).
                owed = getattr(response, "length", None)
        except Exception as exc:
            error = _failure(exc, host)
            if error is None:
                raise
            raise error from exc
        if len(raw) > _MAX_BODY:
            raise FetchError(f"The answer of {host} is larger than {_MAX_MB} MB.", "too_large", host)
        if owed:
            raise FetchError(f"{host} broke off its answer.", "broken", host)
        if cache_seconds:
            _cache.put(url, raw)
        return raw
