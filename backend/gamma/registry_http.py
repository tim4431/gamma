"""Cached public metadata and shared limits for providers with several hosts."""

import threading
import time
from collections import OrderedDict
from contextlib import contextmanager
from urllib.parse import urlsplit
from weakref import WeakValueDictionary

from . import net_guard, server_options

_MAX_BODY = 12 * 1024 * 1024
_CACHE_BYTES = 32 * 1024 * 1024
_cache_lock = threading.Lock()
_cache = OrderedDict()
_locks = WeakValueDictionary()
_last = {}


def _provider_lock(origin):
    # Serialize requests and cache misses for one provider. A slow request
    # must not hold the cache lock or block an unrelated provider.
    with _cache_lock:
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
        with _cache_lock:
            if url in _cache:
                stored, raw = _cache[url]
                if time.monotonic() - stored < cache_seconds:
                    _cache.move_to_end(url)
                    return raw
        try:
            with request_slot(url, min_interval, rate_group), net_guard.guarded_urlopen(url, timeout=20) as response:
                raw = response.read(_MAX_BODY + 1)
        except OSError as exc:
            raise ValueError(f"Could not read {origin}. Check your connection and try again.") from exc
        if len(raw) > _MAX_BODY:
            raise ValueError("The metadata response is too large.")
        if cache_seconds:
            with _cache_lock:
                _cache[url] = (time.monotonic(), raw)
                _cache.move_to_end(url)
                while len(_cache) > 64 or sum(len(data) for _, data in _cache.values()) > _CACHE_BYTES:
                    _cache.popitem(last=False)
        return raw
