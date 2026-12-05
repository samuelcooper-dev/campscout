"""
CampScout FastAPI application.

Run locally:
    uvicorn src.api.main:app --reload

Endpoints are documented at /docs (Swagger) and /redoc.
"""
import logging

from dotenv import load_dotenv
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .routes import alerts, availability, campgrounds, campsites, regions, search, weather

load_dotenv()

log = logging.getLogger(__name__)

app = FastAPI(
    title="CampScout API",
    version="0.1.0",
    description="Federal campsite availability, weather, and alerts for SE US.",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)


@app.get("/health", tags=["meta"])
def health():
    return {"status": "ok"}


app.include_router(regions.router, prefix="/api", tags=["regions"])

# All campground-scoped routes share the /api/campgrounds prefix.
app.include_router(campgrounds.router, prefix="/api/campgrounds", tags=["campgrounds"])
app.include_router(availability.router, prefix="/api/campgrounds", tags=["availability"])
app.include_router(campsites.router, prefix="/api/campgrounds", tags=["campsites"])
app.include_router(weather.router, prefix="/api/campgrounds", tags=["weather"])
app.include_router(alerts.router, prefix="/api/campgrounds", tags=["alerts"])
app.include_router(search.router, prefix="/api/search", tags=["search"])
