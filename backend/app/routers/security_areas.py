from datetime import datetime, timezone
from typing import Optional
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.security import build_woreda_scope_sql, can_access_woreda, record_audit_log, require_permission
from app.db.session import get_db
from app.schemas.schemas import SecurityAreaUpdateInput

router = APIRouter(prefix="/security-areas", tags=["Security Affected Areas"])


@router.get("")
def list_security_areas(
    campaign_id: int = 1,
    accessibility_status: Optional[str] = None,
    zone_id: Optional[int] = None,
    user=Depends(require_permission("security_areas:read")),
    db: Session = Depends(get_db),
):
    scope_sql, params = build_woreda_scope_sql(user, "w", "z", "s")
    params["cid"] = campaign_id
    extra = ""
    if accessibility_status:
        extra += " AND sa.accessibility_status = :ast"
        params["ast"] = accessibility_status
    if zone_id is not None:
        extra += " AND z.id = :zid"
        params["zid"] = zone_id

    rows = db.execute(
        text(
            f"""
            SELECT sa.*, s.name AS settlement_name, s.latitude, s.longitude, s.coords_verified,
                   w.name AS woreda_name, z.id AS zone_id, z.name AS zone_name
            FROM security_affected_areas sa
            JOIN settlements s ON s.id = sa.settlement_id
            JOIN woredas w ON w.id = sa.woreda_id
            JOIN zones z ON z.id = w.zone_id
            WHERE sa.campaign_id = :cid AND ({scope_sql}) {extra}
            ORDER BY sa.source_sn ASC NULLS LAST, z.name, w.name, s.name
            """
        ),
        params,
    ).mappings().all()
    return {"settlements": [dict(r) for r in rows]}


@router.patch("/{area_id}")
def update_security_area(
    area_id: int,
    payload: SecurityAreaUpdateInput,
    user=Depends(require_permission("security_areas:manage")),
    db: Session = Depends(get_db),
):
    row = db.execute(text("SELECT woreda_id FROM security_affected_areas WHERE id = :id"), {"id": area_id}).mappings().first()
    if not row:
        raise HTTPException(status_code=404, detail="Security-affected settlement record not found.")
    if not can_access_woreda(db, user, int(row["woreda_id"])):
        raise HTTPException(status_code=403, detail="Outside geographical scope.")

    db.execute(
        text(
            """
            UPDATE security_affected_areas
            SET accessibility_status = :ast,
                unreached_population = :upop,
                security_classification = COALESCE(:sc, security_classification),
                operational_remarks = :rem,
                responsible_officer_name = :ron,
                responsible_officer_id = :uid,
                last_status_update = :now
            WHERE id = :id
            """
        ),
        {
            "ast": payload.accessibility_status,
            "upop": payload.unreached_population,
            "sc": payload.security_classification,
            "rem": payload.operational_remarks,
            "ron": payload.responsible_officer_name or user["full_name"],
            "uid": user["id"],
            "now": datetime.now(timezone.utc).isoformat(),
            "id": area_id,
        },
    )
    record_audit_log(db, actor_user_id=user["id"], actor_username=user["username"], action="UPDATE_SECURITY_AREA", entity_type="security_affected_areas", entity_id=area_id)
    db.commit()
    return {"message": "Security-affected area updated."}
