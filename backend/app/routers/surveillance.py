import json
from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.security import build_woreda_scope_sql, can_access_woreda, record_audit_log, require_permission
from app.db.session import get_db
from app.schemas.schemas import SurveillanceCreateInput

router = APIRouter(prefix="/surveillance", tags=["Surveillance (AFP & AEFI)"])


@router.get("")
def list_alerts(
    campaign_id: int = 1,
    alert_type: Optional[str] = None,
    user=Depends(require_permission("surveillance:read")),
    db: Session = Depends(get_db),
):
    scope_sql, params = build_woreda_scope_sql(user, "w", "z", "s")
    params["cid"] = campaign_id
    extra = ""
    if alert_type:
        extra += " AND sa.alert_type = :at"
        params["at"] = alert_type

    can_view_sensitive = "surveillance:sensitive_read" in user["permissions"]
    rows = db.execute(
        text(
            f"""
            SELECT sa.*, w.name AS woreda_name, z.name AS zone_name, s.name AS settlement_name
            FROM surveillance_alerts sa
            JOIN woredas w ON w.id = sa.woreda_id
            JOIN zones z ON z.id = w.zone_id
            LEFT JOIN settlements s ON s.id = sa.settlement_id
            WHERE sa.campaign_id = :cid AND ({scope_sql}) {extra}
            ORDER BY sa.reporting_date DESC, sa.id DESC
            """
        ),
        params,
    ).mappings().all()

    alerts = []
    for r in rows:
        item = dict(r)
        if not can_view_sensitive:
            item["sensitive_case_details_json"] = "{}"
            item["sensitive_restricted"] = True
        else:
            item["sensitive_restricted"] = False
        alerts.append(item)
    return {"alerts": alerts}


@router.post("", status_code=status.HTTP_201_CREATED)
def create_alert(payload: SurveillanceCreateInput, user=Depends(require_permission("surveillance:manage")), db: Session = Depends(get_db)):
    if not can_access_woreda(db, user, payload.woreda_id):
        raise HTTPException(status_code=403, detail="Woreda outside geographical scope.")
    aid = db.execute(
        text(
            """
            INSERT INTO surveillance_alerts (
                campaign_id, campaign_day_id, woreda_id, settlement_id, alert_type,
                alert_count, reporting_date, status, follow_up_notes,
                responsible_officer_id, responsible_officer_name, sensitive_case_details_json,
                remarks, created_by
            ) VALUES (
                :cid, :cdid, :wid, :sid, :at, :cnt, :rdate, :st, :fn, :uid, :ron, :sens, :rem, :uid
            ) RETURNING id
            """
        ),
        {
            "cid": payload.campaign_id, "cdid": payload.campaign_day_id, "wid": payload.woreda_id,
            "sid": payload.settlement_id, "at": payload.alert_type, "cnt": payload.alert_count,
            "rdate": payload.reporting_date, "st": payload.status, "fn": payload.follow_up_notes,
            "uid": user["id"], "ron": payload.responsible_officer_name or user["full_name"],
            "sens": json.dumps(payload.sensitive_case_details), "rem": payload.remarks,
        },
    ).scalar()
    record_audit_log(db, actor_user_id=user["id"], actor_username=user["username"], action="CREATE_SURVEILLANCE_ALERT", entity_type="surveillance_alerts", entity_id=aid)
    db.commit()
    return {"id": aid}
