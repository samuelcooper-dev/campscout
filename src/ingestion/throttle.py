"""
A rate limiter shared by every worker thread, and a GET that goes through it.

A 429 pauses all workers (for Retry-After when the server sends it) and widens
the gap between requests; successful responses narrow it again.
"""
import logging
import threading
import time
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime

import httpx

log = logging.getLogger(__name__)

MAX_PAUSE_SECONDS = 120.0
MAX_INTERVAL_SECONDS = 5.0


class RateLimiter:
    def __init__(self, min_interval: float, clock=time.monotonic, sleep=None):
        self.min_interval = min_interval
        self.interval = min_interval
        self._clock = clock
        self._sleep = sleep or (lambda seconds: threading.Event().wait(seconds))
        self._lock = threading.Lock()
        self._next_slot = 0.0
        self._blocked_until = 0.0

    def acquire(self) -> None:
        """Block until this caller may send one request."""
        while True:
            with self._lock:
                now = self._clock()
                wait = max(self._next_slot, self._blocked_until) - now
                if wait <= 0:
                    self._next_slot = now + self.interval
                    return
            # Sleep outside the lock, then check again: a 429 may have arrived meanwhile.
            self._sleep(wait)

    def penalize(self, delay: float) -> None:
        """A request was rate limited: pause everyone and slow down."""
        with self._lock:
            now = self._clock()
            # Requests already in flight can all 429 together; slow down once per pause.
            if now >= self._blocked_until:
                self.interval = min(max(self.interval * 2, 0.1 if self.min_interval else 0.0),
                                    MAX_INTERVAL_SECONDS)
            self._blocked_until = max(self._blocked_until, now + delay)

    def succeeded(self) -> None:
        with self._lock:
            self.interval = max(self.min_interval, self.interval * 0.95)


def retry_after_seconds(response: httpx.Response) -> float | None:
    """The Retry-After header as seconds (it may be a number or an HTTP date)."""
    value = response.headers.get("Retry-After")
    if not value:
        return None
    try:
        return max(float(value), 0.0)
    except ValueError:
        pass
    try:
        return max((parsedate_to_datetime(value) - datetime.now(timezone.utc)).total_seconds(), 0.0)
    except (TypeError, ValueError):
        return None


def get_json(client: httpx.Client, url: str, limiter: RateLimiter, attempts: int = 5, **kwargs) -> dict:
    backoff = 2.0
    for attempt in range(1, attempts + 1):
        limiter.acquire()
        response = client.get(url, **kwargs)
        if response.status_code == 429:
            asked = retry_after_seconds(response)
            delay = min(backoff if asked is None else asked, MAX_PAUSE_SECONDS)
            log.warning("Rate limited (attempt %d), pausing all requests %.0fs", attempt, delay)
            limiter.penalize(delay)
            backoff *= 2
            continue
        response.raise_for_status()
        limiter.succeeded()
        return response.json()
    raise RuntimeError(f"Still rate-limited after {attempts} attempts: {url}")
