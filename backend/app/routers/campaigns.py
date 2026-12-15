import json
from typing import Any, Dict, Optional
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.security import build_woreda_scope_sql, can_access_woreda, get_current_user, require_permission
from app.db.session import get_db

router = APIRouter(prefix="/campaigns", tags=["Campaigns & Targets"])


@router.get("")
def list_campaigns(user=Depends(get_current_user), db: Session = Depends(get_db)):
    camps = db.execute(
        text(
            """
            SELECT c.*,
                   COALESCE(cr.round_label, c.round_label, 'Round ' || CAST(c.round_number AS TEXT)) AS effective_round_label,
                   COALESCE(cr.is_active, CASE WHEN c.status = 'ARCHIVED' THEN 0 ELSE 1 END) AS round_is_active,
                   COALESCE(cr.status, c.status) AS round_status,
                   cy.is_default AS year_is_default,
                   cy.is_active AS year_is_active
            FROM campaigns c
            LEFT JOIN campaign_years cy ON cy.id = c.campaign_year_id OR cy.year = c.campaign_year
            LEFT JOIN campaign_rounds cr ON cr.campaign_id = c.id
            ORDER BY c.campaign_year DESC, c.round_number ASC, c.id ASC
            """
        )
    ).mappings().all()
    years_rows = db.execute(text("SELECT * FROM campaign_years ORDER BY year DESC, id DESC")).mappings().all()
    days = db.execute(text("SELECT * FROM campaign_days ORDER BY campaign_id, day_number")).mappings().all()
    day_map: Dict[int, list] = {}
    for d in days:
        day_map.setdefault(int(d["campaign_id"]), []).append(dict(d))
    result = []
    for c in camps:
        item = dict(c)
        item["round_label"] = item.pop("effective_round_label", f"Round {item['round_number']}")
        item["round_is_active"] = bool(item.get("round_is_active", 1))
        item["year_is_default"] = bool(item.get("year_is_default", 0))
        item["year_is_active"] = bool(item.get("year_is_active", 1))
        item["days"] = day_map.get(int(c["id"]), [])
        result.append(item)

    years = []
    for y in years_rows:
        y_dict = dict(y)
        y_dict["is_active"] = bool(y_dict.get("is_active", 1))
        y_dict["is_default"] = bool(y_dict.get("is_default", 0))
        y_dict["rounds"] = [c for c in result if int(c["campaign_year"]) == int(y_dict["year"])]
        years.append(y_dict)

    return {"campaigns": result, "years": years}


@router.get("/years")
def list_campaign_years(user=Depends(get_current_user), db: Session = Depends(get_db)):
    years_rows = db.execute(text("SELECT * FROM campaign_years ORDER BY year DESC")).mappings().all()
    rounds_rows = db.execute(
        text(
            """
            SELECT cr.*, c.code, c.name, c.start_date, c.end_date, c.total_days, c.campaign_year
            FROM campaign_rounds cr
            JOIN campaigns c ON c.id = cr.campaign_id
            ORDER BY cr.round_number ASC
            """
        )
    ).mappings().all()
    out = []
    for y in years_rows:
        item = dict(y)
        item["is_active"] = bool(item.get("is_active", 1))
        item["is_default"] = bool(item.get("is_default", 0))
        item["rounds"] = [dict(r) for r in rounds_rows if int(r["campaign_year_id"]) == int(item["id"])]
        out.append(item)
    return {"years": out}


@router.patch("/{campaign_id}/round-status")
def update_round_status(
    campaign_id: int,
    payload: Dict[str, Any],
    user=Depends(require_permission("campaign:manage")),
    db: Session = Depends(get_db),
):
    is_active = bool(payload.get("isActive", True))
    next_status = str(payload.get("status") or ("ACTIVE" if is_active else "ARCHIVED"))
    db.execute(
        text("UPDATE campaigns SET status = :st WHERE id = :cid"),
        {"st": next_status, "cid": campaign_id},
    )
    db.execute(
        text("UPDATE campaign_rounds SET is_active = :act, status = :st WHERE campaign_id = :cid"),
        {"act": 1 if is_active else 0, "st": next_status, "cid": campaign_id},
    )
    db.commit()
    return {"ok": True, "status": next_status, "isActive": is_active}


@router.post("/{campaign_id}/days", status_code=status.HTTP_201_CREATED)
def add_campaign_day(
    campaign_id: int,
    payload: Dict[str, Any],
    user=Depends(require_permission("campaigns:manage")),
    db: Session = Depends(get_db),
):
    did = db.execute(
        text(
            """
            INSERT INTO campaign_days (campaign_id, day_number, day_label, campaign_date, day_type)
            VALUES (:cid, :dnum, :dlabel, :ddate, :dtype)
            RETURNING id
            """
        ),
        {
            "cid": campaign_id,
            "dnum": int(payload["day_number"]),
            "dlabel": str(payload["day_label"]),
            "ddate": str(payload["campaign_date"]),
            "dtype": str(payload.get("day_type", "MOP_UP")),
        },
    ).scalar()
    db.commit()
    return {"id": did}


@router.get("/{campaign_id}/targets")
def list_targets(campaign_id: int, user=Depends(get_current_user), db: Session = Depends(get_db)):
    scope_sql, params = build_woreda_scope_sql(user, "w", "z")
    params["cid"] = campaign_id
    rows = db.execute(
        text(
            f"""
            SELECT ct.*, w.name AS woreda_name, z.name AS zone_name, c.target_divisor_days
            FROM campaign_targets ct
            JOIN campaigns c ON c.id = ct.campaign_id
            JOIN woredas w ON w.id = ct.woreda_id
            JOIN zones z ON z.id = w.zone_id
            WHERE ct.campaign_id = :cid AND ({scope_sql})
            ORDER BY z.name, w.name
            """
        ),
        params,
    ).mappings().all()
    return {"targets": [dict(r) for r in rows]}


@router.put("/{campaign_id}/targets")
def upsert_target(
    campaign_id: int,
    payload: Dict[str, Any],
    user=Depends(require_permission("targets:manage")),
    db: Session = Depends(get_db),
):
    woreda_id = int(payload["woreda_id"])
    if not can_access_woreda(db, user, woreda_id):
        raise HTTPException(status_code=403, detail="Woreda outside user geographical scope.")
    total_planned = int(payload["total_planned_target"])
    existing = db.execute(
        text("SELECT id FROM campaign_targets WHERE campaign_id = :cid AND woreda_id = :wid AND settlement_id IS NULL"),
        {"cid": campaign_id, "wid": woreda_id},
    ).scalar()
    if existing:
        db.execute(
            text("UPDATE campaign_targets SET total_planned_target = :t, created_by = :u WHERE id = :id"),
            {"t": total_planned, "u": user["id"], "id": existing},
        )
    else:
        db.execute(
            text("INSERT INTO campaign_targets (campaign_id, woreda_id, total_planned_target, created_by) VALUES (:cid, :wid, :t, :u)"),
            {"cid": campaign_id, "wid": woreda_id, "t": total_planned, "u": user["id"]},
        )
    db.commit()
    return {"message": "Campaign target saved."}
