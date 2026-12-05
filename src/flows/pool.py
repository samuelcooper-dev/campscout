"""Bounded worker pool with an optional time budget, shared by the ingest flows."""
import logging
import time
from collections import deque
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from dataclasses import dataclass, field
from typing import Callable, Iterable, TypeVar

log = logging.getLogger(__name__)

T = TypeVar("T")


@dataclass
class PoolResult:
    succeeded: list = field(default_factory=list)
    failed: list = field(default_factory=list)   # (item, exception)
    not_started: list = field(default_factory=list)  # items skipped because the budget ran out

    @property
    def budget_exhausted(self) -> bool:
        return bool(self.not_started)


def run_bounded(
    items: Iterable[T],
    fn: Callable[[T], object],
    workers: int,
    budget_seconds: float | None = None,
    clock: Callable[[], float] = time.monotonic,
) -> PoolResult:
    """
    Run `fn(item)` for each item with at most `workers` in flight.

    Items are handed out in order. Once `budget_seconds` has elapsed no new item
    is started; items already running are allowed to finish, and the remaining
    items are returned in `not_started`. One item failing never stops the rest.
    """
    pending = deque(items)
    result = PoolResult()
    deadline = None if budget_seconds is None else clock() + budget_seconds
    in_flight: dict = {}

    with ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
        while pending or in_flight:
            while pending and len(in_flight) < workers:
                if deadline is not None and clock() >= deadline:
                    result.not_started.extend(pending)
                    pending.clear()
                    break
                item = pending.popleft()
                in_flight[pool.submit(fn, item)] = item
            if not in_flight:
                break
            done, _ = wait(in_flight, return_when=FIRST_COMPLETED)
            for fut in done:
                item = in_flight.pop(fut)
                exc = fut.exception()
                if exc is None:
                    result.succeeded.append(item)
                else:
                    log.warning("Worker failed for %r: %s", item, exc)
                    result.failed.append((item, exc))
    return result
