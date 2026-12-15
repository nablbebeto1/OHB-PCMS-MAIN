import json
import logging
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.core.config import get_settings
from app.db.session import SessionLocal, engine, verify_database_connectivity
from app.models.models import Base
from app.routers import auth, campaigns, geography, imports, modules, reports, security_areas, surveillance, users, vaccines
from app.services.csv_seed import seed_baseline_data

settings = get_settings()

logging.basicConfig(
    level=logging.DEBUG if settings.DEBUG else logging.INFO,
    format="%(message)s",
)
logger = logging.getLogger("ohb_pcms")


@asynccontextmanager
async def lifespan(app: FastAPI):
    ok, msg = verify_database_connectivity()
    if ok:
        Base.metadata.create_all(bind=engine)
        db = SessionLocal()
        try:
            seed_baseline_data(db)
        finally:
            db.close()
    else:
        logger.warning(json.dumps({"event": "db_startup_warning", "detail": msg}))
    yield


app = FastAPI(
    title=settings.APP_NAME,
    version="1.0.0",
    debug=settings.DEBUG,
    docs_url="/api/v1/docs",
    openapi_url="/api/v1/openapi.json",
    lifespan=lifespan,
)


@app.exception_handler(Exception)
async def global_exception_handler(request: Request, exc: Exception):
    logger.error(json.dumps({
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "level": "ERROR",
        "path": request.url.path,
        "method": request.method,
        "error": type(exc).__name__,
    }))
    return JSONResponse(status_code=500, content={"detail": "Internal server error."})


app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/v1/health")
@app.get("/api/health")
def health():
    return {
        "status": "ok",
        "app": settings.APP_NAME,
        "env": settings.APP_ENV,
        "timezone": settings.TIMEZONE,
        "service": "ohb-pcms-fastapi",
    }


for prefix in (settings.API_V1_PREFIX, settings.API_ALIAS_PREFIX):
    app.include_router(auth.router, prefix=prefix)
    app.include_router(users.router, prefix=prefix)
    app.include_router(geography.router, prefix=prefix)
    app.include_router(campaigns.router, prefix=prefix)
    app.include_router(reports.router, prefix=prefix)
    app.include_router(vaccines.router, prefix=prefix)
    app.include_router(security_areas.router, prefix=prefix)
    app.include_router(surveillance.router, prefix=prefix)
    app.include_router(modules.router, prefix=prefix)
    app.include_router(imports.router, prefix=prefix)
