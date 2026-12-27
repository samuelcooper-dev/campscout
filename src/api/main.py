"""
CampScout FastAPI application.

Run locally:
    uvicorn src.api.main:app --reload

Endpoints are documented at /docs (Swagger) and /redoc.
"""
import logging
import os

from dotenv import load_dotenv
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse

from .routes import alerts, availability, campgrounds, campsites, regions, search, status, weather

load_dotenv()

log = logging.getLogger(__name__)

# Origins allowed to call the API from a browser. Override on Render with
# CORS_ALLOW_ORIGINS (comma separated) to add a custom domain or preview URL.
DEFAULT_CORS_ORIGINS = (
    "https://campscout-delta.vercel.app,"
    "http://localhost:5173,"
    "http://127.0.0.1:5173"
)
MAX_BODY_BYTES = 8 * 1024  # the only POST body is a 300 character search query


def cors_origins() -> list[str]:
    raw = os.environ.get("CORS_ALLOW_ORIGINS", DEFAULT_CORS_ORIGINS)
    return [o.strip().rstrip("/") for o in raw.split(",") if o.strip() and o.strip() != "*"]


app = FastAPI(
    title="CampScout API",
    version="0.1.0",
    description="Federal campsite availability, weather, and alerts for SE US.",
)


# Render's proxy already compresses; this covers running the API anywhere else.
# Added first, so it is innermost and still sees each response's full size.
app.add_middleware(GZipMiddleware, minimum_size=1024)


@app.middleware("http")
async def security_headers_and_body_limit(request: Request, call_next):
    length = request.headers.get("content-length")
    if length and length.isdigit() and int(length) > MAX_BODY_BYTES:
        response = JSONResponse(status_code=413, content={"detail": "Request body too large"})
    else:
        response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["X-Frame-Options"] = "DENY"
    return response


# Added after the function above so CORS is the outermost layer and its headers
# also appear on 413 and error responses.
app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins(),
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type"],
)


@app.get("/health", tags=["meta"])
def health():
    return {"status": "ok"}


app.include_router(regions.router, prefix="/api", tags=["regions"])
app.include_router(status.router, prefix="/api", tags=["status"])

# All campground-scoped routes share the /api/campgrounds prefix.
app.include_router(campgrounds.router, prefix="/api/campgrounds", tags=["campgrounds"])
app.include_router(availability.router, prefix="/api/campgrounds", tags=["availability"])
app.include_router(campsites.router, prefix="/api/campgrounds", tags=["campsites"])
app.include_router(weather.router, prefix="/api/campgrounds", tags=["weather"])
app.include_router(alerts.router, prefix="/api/campgrounds", tags=["alerts"])
app.include_router(search.router, prefix="/api/search", tags=["search"])
