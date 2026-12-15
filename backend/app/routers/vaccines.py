from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.security import build_woreda_scope_sql, can_access_woreda, record_audit_log, require_permission
from app.db.session import get_db
from app.schemas.schemas import VaccineTransactionInput

router = APIRouter(prefix="/vaccines", tags=["Vaccine Management"])


@router.get("/summary")
def vaccine_summary(campaign_id: int = 1, user=Depends(require_permission("vaccines:read")), db: Session = Depends(get_db)):
    scope_sql, params = build_woreda_scope_sql(user, "w", "z")
    params["cid"] = campaign_id
    rows = db.execute(
        text(
            f"""
            SELECT vi.*, dr.campaign_day_id, cd.day_label, w.name AS woreda_name, z.name AS zone_name
            FROM vaccine_inventory vi
            JOIN daily_reports dr ON dr.id = vi.daily_report_id
            JOIN campaign_days cd ON cd.id = dr.campaign_day_id
            JOIN woredas w ON w.id = dr.woreda_id
            JOIN zones z ON z.id = w.zone_id
            WHERE dr.campaign_id = :cid AND ({scope_sql})
            ORDER BY cd.day_number DESC, z.name, w.name
            """
        ),
        params,
    ).mappings().all()

    txns = db.execute(
        text(
            f"""
            SELECT vt.*, w.name AS woreda_name, z.name AS zone_name
            FROM vaccine_transactions vt
            JOIN woredas w ON w.id = vt.woreda_id
            JOIN zones z ON z.id = w.zone_id
            WHERE vt.campaign_id = :cid AND ({scope_sql})
            ORDER BY vt.created_at DESC LIMIT 200
            """
        ),
        params,
    ).mappings().all()
    return {"inventory": [dict(r) for r in rows], "transactions": [dict(t) for t in txns]}


@router.post("/transactions", status_code=status.HTTP_201_CREATED)
def record_transaction(payload: VaccineTransactionInput, user=Depends(require_permission("vaccines:manage")), db: Session = Depends(get_db)):
    if not can_access_woreda(db, user, payload.woreda_id):
        raise HTTPException(status_code=403, detail="Woreda outside geographical scope.")
    tid = db.execute(
        text(
            """
            INSERT INTO vaccine_transactions (
                campaign_id, campaign_day_id, woreda_id, vaccine_type, txn_type,
                vials_delta, batch_number, expiry_date, vvm_stage, reference_note, recorded_by
            ) VALUES (:cid, :cdid, :wid, :vt, :tt, :vd, :bn, :exp, :vvm, :note, :uid)
            RETURNING id
            """
        ),
        {
            "cid": payload.campaign_id, "cdid": payload.campaign_day_id, "wid": payload.woreda_id,
            "vt": payload.vaccine_type, "tt": payload.txn_type, "vd": payload.vials_delta,
            "bn": payload.batch_number, "exp": payload.expiry_date, "vvm": payload.vvm_stage,
            "note": payload.reference_note, "uid": user["id"],
        },
    ).scalar()
    record_audit_log(db, actor_user_id=user["id"], actor_username=user["username"], action="RECORD_VACCINE_TXN", entity_type="vaccine_transactions", entity_id=tid)
    db.commit()
    return {"id": tid}
