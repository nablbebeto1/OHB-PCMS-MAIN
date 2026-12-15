from typing import Optional
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.security import build_woreda_scope_sql, can_access_woreda, get_current_user, require_permission
from app.db.session import get_db

router = APIRouter(prefix="/geography", tags=["Geography"])


@router.get("/regions")
def list_regions(user=Depends(get_current_user), db: Session = Depends(get_db)):
    rows = db.execute(text("SELECT id, code, name FROM regions WHERE is_active = 1 ORDER BY name")).mappings().all()
    return {"regions": [dict(r) for r in rows]}


@router.get("/zones")
def list_zones(user=Depends(get_current_user), db: Session = Depends(get_db)):
    scope_sql, params = build_woreda_scope_sql(user, "w", "z")
    rows = db.execute(
        text(
            f"""
            SELECT DISTINCT z.id, z.region_id, z.code, z.name, z.zone_type
            FROM zones z
            LEFT JOIN woredas w ON w.zone_id = z.id
            WHERE z.is_active = 1 AND ({scope_sql})
            ORDER BY z.name
            """
        ),
        params,
    ).mappings().all()
    return {"zones": [dict(r) for r in rows]}


@router.get("/woredas")
def list_woredas(zone_id: Optional[int] = None, user=Depends(get_current_user), db: Session = Depends(get_db)):
    scope_sql, params = build_woreda_scope_sql(user, "w", "z")
    extra = ""
    if zone_id is not None:
        extra = "AND w.zone_id = :zone_id"
        params["zone_id"] = zone_id
    rows = db.execute(
        text(
            f"""
            SELECT w.id, w.zone_id, z.name AS zone_name, w.code, w.name
            FROM woredas w
            JOIN zones z ON z.id = w.zone_id
            WHERE w.is_active = 1 AND ({scope_sql}) {extra}
            ORDER BY z.name, w.name
            """
        ),
        params,
    ).mappings().all()
    return {"woredas": [dict(r) for r in rows]}


@router.get("/settlements")
def list_settlements(woreda_id: Optional[int] = None, user=Depends(get_current_user), db: Session = Depends(get_db)):
    scope_sql, params = build_woreda_scope_sql(user, "w", "z", "s")
    extra = ""
    if woreda_id is not None:
        extra = "AND s.woreda_id = :woreda_id"
        params["woreda_id"] = woreda_id
    rows = db.execute(
        text(
            f"""
            SELECT s.id, s.woreda_id, w.name AS woreda_name, z.name AS zone_name,
                   s.code, s.name, s.latitude, s.longitude, s.coords_verified, s.is_security_affected
            FROM settlements s
            JOIN woredas w ON w.id = s.woreda_id
            JOIN zones z ON z.id = w.zone_id
            WHERE s.is_active = 1 AND ({scope_sql}) {extra}
            ORDER BY s.name
            """
        ),
        params,
    ).mappings().all()
    return {"settlements": [dict(r) for r in rows]}


@router.patch("/settlements/{settlement_id}/coordinates")
def update_settlement_coordinates(
    settlement_id: int,
    latitude: float,
    longitude: float,
    user=Depends(require_permission("geography:manage")),
    db: Session = Depends(get_db),
):
    row = db.execute(text("SELECT woreda_id FROM settlements WHERE id = :sid"), {"sid": settlement_id}).mappings().first()
    if not row:
        raise HTTPException(status_code=404, detail="Settlement not found.")
    if not can_access_woreda(db, user, int(row["woreda_id"])):
        raise HTTPException(status_code=403, detail="Outside geographical scope.")
    db.execute(
        text("UPDATE settlements SET latitude = :lat, longitude = :lng, coords_verified = 1 WHERE id = :sid"),
        {"lat": latitude, "lng": longitude, "sid": settlement_id},
    )
    db.commit()
    return {"message": "Verified GPS coordinates updated."}
