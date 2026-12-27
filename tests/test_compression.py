"""Large responses are compressed, so hosts without a compressing proxy match Render."""
from fastapi.testclient import TestClient

from src.api.main import app


def test_large_responses_are_gzipped():
    response = TestClient(app).get("/openapi.json", headers={"Accept-Encoding": "gzip"})

    assert response.status_code == 200
    assert response.headers["content-encoding"] == "gzip"


def test_small_responses_are_not():
    response = TestClient(app).get("/health", headers={"Accept-Encoding": "gzip"})

    assert "content-encoding" not in response.headers
