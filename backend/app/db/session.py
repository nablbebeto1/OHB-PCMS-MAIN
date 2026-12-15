import os
from typing import Generator
from urllib.parse import urlsplit

from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import get_settings

settings = get_settings()

connect_args = {}
if settings.DATABASE_URL.startswith("sqlite"):
    connect_args = {"check_same_thread": False}


def mask_db_url(url: str) -> str:
    try:
        parts = urlsplit(url)
        if parts.password:
            return url.replace(f":{parts.password}@", ":***@")
    except Exception:
        pass
    return url


def verify_database_connectivity(db_url: str | None = None) -> tuple[bool, str]:
    target = db_url or settings.DATABASE_URL
    if any(tok in target for tok in ("CHANGE_ME", "REPLACE_WITH", "YOUR_PASSWORD")):
        return (
            False,
            f"Database password placeholder detected in {mask_db_url(target)}. "
            "Configure real local PostgreSQL credentials or set DATABASE_URL=sqlite:///./data/ohb_pcms.db.",
        )
    try:
        test_engine = create_engine(
            target,
            pool_pre_ping=True,
            future=True,
            connect_args={"check_same_thread": False} if target.startswith("sqlite") else {"connect_timeout": 3},
        )
        with test_engine.connect() as conn:
            conn.execute(text("SELECT 1"))
        test_engine.dispose()
        return True, f"Connected to {mask_db_url(target)}"
    except Exception as exc:
        return False, f"Connectivity check failed for {mask_db_url(target)}: {exc}"


engine = create_engine(
    settings.DATABASE_URL,
    pool_pre_ping=True,
    future=True,
    connect_args=connect_args,
)

SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine, future=True)


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
