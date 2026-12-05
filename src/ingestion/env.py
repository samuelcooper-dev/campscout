"""Environment helpers for the ingestion modules."""
import os


def get_env(name: str, default: str | None = None) -> str:
    """
    Read an environment variable with surrounding whitespace removed.

    GitHub secrets pasted with a trailing newline or space produce an
    "Illegal header value" error in httpx on every request, so values that go
    into HTTP headers must be stripped.
    """
    value = os.environ.get(name)
    if value is None:
        if default is None:
            raise KeyError(name)
        return default
    value = value.strip()
    return value or (default if default is not None else value)


def get_int_env(name: str, default: int) -> int:
    """Read a positive integer environment variable, falling back to `default`."""
    try:
        value = int(os.environ.get(name, "").strip())
    except ValueError:
        return default
    return value if value > 0 else default
