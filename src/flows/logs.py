"""Make the app's INFO logs visible.

Prefect configures the root logger at WARNING as soon as it is imported, so
logging.basicConfig does nothing. The "src" logger gets its own handler instead.
"""
import logging
import sys


class _StdoutHandler(logging.StreamHandler):
    """Writes to whatever sys.stdout is now (GitHub Actions captures it)."""

    def emit(self, record: logging.LogRecord) -> None:
        self.stream = sys.stdout
        super().emit(record)


def configure_logging() -> None:
    app = logging.getLogger("src")
    app.setLevel(logging.INFO)
    app.propagate = False
    if not any(isinstance(h, _StdoutHandler) for h in app.handlers):
        handler = _StdoutHandler()
        handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
        app.addHandler(handler)
