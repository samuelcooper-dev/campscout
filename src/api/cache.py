"""
In-process TTL cache that is safe to use from several threads.

Sync routes run in a thread pool and cachetools.TTLCache is not thread safe:
every read can also expire entries, so reads need the lock as much as writes.
"""
import threading

from cachetools import TTLCache


class SafeTTLCache:
    def __init__(self, maxsize: int, ttl: float) -> None:
        self._cache: TTLCache = TTLCache(maxsize=maxsize, ttl=ttl)
        self._lock = threading.Lock()

    def get(self, key, default=None):
        with self._lock:
            try:
                return self._cache[key]
            except KeyError:
                return default

    def __setitem__(self, key, value) -> None:
        with self._lock:
            self._cache[key] = value

    def clear(self) -> None:
        with self._lock:
            self._cache.clear()
