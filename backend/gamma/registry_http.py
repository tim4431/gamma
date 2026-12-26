"""Cached public metadata and shared limits for providers with several hosts."""

import math
import threading
import time
from collections import OrderedDict
from contextlib import contextmanager
from urllib.parse import urlsplit
from urllib.request import Request
from weakref import WeakValueDictionary

from . import net_guard, server_options

# Some providers refuse Python's own name with a 403, Wikidata among them.
USER_AGENT = "gamma-pdf-annotator/1.0 (metadata lookup)"
_MAX_BODY = 12 * 1024 * 1024
_CACHE_BYTES = 32 * 1024 * 1024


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


def fetch_metadata(url: str, *, cache_seconds=0, min_interval=0, rate_group=None) -> bytes:
    """For public URLs only, never credentials. Serialize by provider
    across different queries and after failures. Cache hits use no slot."""
    if not server_options.get("metadata_lookup"):
        raise ValueError("Paper lookups are off in Settings → Server → Online services.")
    origin = urlsplit(url).hostname
    with _provider_lock(rate_group or origin):
        raw = _cache.get(url, cache_seconds)
        if raw is not None:
            return raw
        try:
            request = Request(url, headers={"User-Agent": USER_AGENT})
            with request_slot(url, min_interval, rate_group), net_guard.guarded_urlopen(request, timeout=20) as response:
                raw = response.read(_MAX_BODY + 1)
        except OSError as exc:
            raise ValueError(f"Could not read {origin}. Check your connection and try again.") from exc
        if len(raw) > _MAX_BODY:
            raise ValueError("The metadata response is too large.")
        if cache_seconds:
            _cache.put(url, raw)
        return raw
