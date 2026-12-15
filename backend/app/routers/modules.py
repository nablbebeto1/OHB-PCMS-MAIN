from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.security import build_woreda_scope_sql, can_access_woreda, get_current_user, record_audit_log, require_permission
from app.db.session import get_db
from app.schemas.schemas import ZeroDoseCreateInput

router = APIRouter(tags=["Zero-Dose, Teams, Social Mobilization & Dashboard"])


@router.get("/zero-dose")
def list_zero_dose(campaign_id: int = 1, user=Depends(require_permission("zero_dose:read")), db: Session = Depends(get_db)):
    scope_sql, params = build_woreda_scope_sql(user, "w", "z")
    params["cid"] = campaign_id
    zd = db.execute(
        text(
            f"""
            SELECT zd.*, w.name AS woreda_name, z.name AS zone_name, 'ZERO_DOSE' AS record_kind
            FROM zero_dose_records zd
            JOIN woredas w ON w.id = zd.woreda_id
            JOIN zones z ON z.id = w.zone_id
            WHERE zd.campaign_id = :cid AND ({scope_sql})
            ORDER BY zd.created_at DESC
            """
        ),
        params,
    ).mappings().all()
    uv = db.execute(
        text(
            f"""
            SELECT uv.*, w.name AS woreda_name, z.name AS zone_name, 'UNDER_VACCINATED' AS record_kind
            FROM under_vaccinated_records uv
            JOIN woredas w ON w.id = uv.woreda_id
            JOIN zones z ON z.id = w.zone_id
            WHERE uv.campaign_id = :cid AND ({scope_sql})
            ORDER BY uv.created_at DESC
            """
        ),
        params,
    ).mappings().all()
    return {"records": [dict(r) for r in zd] + [dict(r) for r in uv]}


@router.post("/zero-dose", status_code=status.HTTP_201_CREATED)
def create_zero_dose(payload: ZeroDoseCreateInput, user=Depends(require_permission("zero_dose:manage")), db: Session = Depends(get_db)):
    if not can_access_woreda(db, user, payload.woreda_id):
        raise HTTPException(status_code=403, detail="Woreda outside geographical scope.")
    table = "under_vaccinated_records" if payload.record_kind == "UNDER_VACCINATED" else "zero_dose_records"

    if payload.unique_child_code:
        dup = db.execute(
            text(f"SELECT id FROM {table} WHERE campaign_id = :cid AND unique_child_code = :code"),
            {"cid": payload.campaign_id, "code": payload.unique_child_code.strip()},
        ).scalar()
        if dup:
            raise HTTPException(status_code=409, detail="Duplicate unique_child_code detected across campaign days; double-counting blocked.")

    rid = db.execute(
        text(
            f"""
            INSERT INTO {table} (
                campaign_id, campaign_day_id, woreda_id, settlement_id,
                identified_count, linked_count, vaccinated_count, unique_child_code,
                dedup_verified, follow_up_notes, recorded_by
            ) VALUES (:cid, :cdid, :wid, :sid, :ic, :lc, :vc, :ucc, 1, :fn, :uid)
            RETURNING id
            """
        ),
        {
            "cid": payload.campaign_id, "cdid": payload.campaign_day_id, "wid": payload.woreda_id,
            "sid": payload.settlement_id, "ic": payload.identified_count, "lc": payload.linked_count,
            "vc": payload.vaccinated_count, "ucc": payload.unique_child_code.strip() if payload.unique_child_code else None,
            "fn": payload.follow_up_notes, "uid": user["id"],
        },
    ).scalar()
    record_audit_log(db, actor_user_id=user["id"], actor_username=user["username"], action="CREATE_ZERO_DOSE_RECORD", entity_type=table, entity_id=rid)
    db.commit()
    return {"id": rid}


@router.get("/teams-socmob")
def get_teams_and_socmob(campaign_id: int = 1, user=Depends(require_permission("teams:read")), db: Session = Depends(get_db)):
    scope_sql, params = build_woreda_scope_sql(user, "w", "z")
    params["cid"] = campaign_id
    teams = db.execute(
        text(
            f"""
            SELECT vt.*, CASE WHEN vt.teams_expected_to_report - vt.teams_reported > 0 THEN vt.teams_expected_to_report - vt.teams_reported ELSE 0 END AS missing_reports,
                   w.name AS woreda_name, z.name AS zone_name, cd.day_label
            FROM vaccination_teams vt
            JOIN woredas w ON w.id = vt.woreda_id
            JOIN zones z ON z.id = w.zone_id
            JOIN campaign_days cd ON cd.id = vt.campaign_day_id
            WHERE vt.campaign_id = :cid AND ({scope_sql})
            ORDER BY cd.day_number, z.name, w.name
            """
        ),
        params,
    ).mappings().all()
    socmob = db.execute(
        text(
            f"""
            SELECT sm.*, w.name AS woreda_name, z.name AS zone_name, cd.day_label
            FROM social_mobilization_records sm
            JOIN woredas w ON w.id = sm.woreda_id
            JOIN zones z ON z.id = w.zone_id
            JOIN campaign_days cd ON cd.id = sm.campaign_day_id
            WHERE sm.campaign_id = :cid AND ({scope_sql})
            ORDER BY cd.day_number, z.name, w.name
            """
        ),
        params,
    ).mappings().all()
    return {"teams": [dict(t) for t in teams], "socialMobilization": [dict(s) for s in socmob]}


@router.get("/dashboard")
def command_room_dashboard(
    campaign_id: int = 1,
    region_id: int | None = None,
    zone_id: int | None = None,
    woreda_id: int | None = None,
    user=Depends(get_current_user),
    db: Session = Depends(get_db),
):
    scope_sql, params = build_woreda_scope_sql(user, "w", "z")
    params["cid"] = campaign_id
    extra = []
    if region_id is not None:
        extra.append("z.region_id = :rid")
        params["rid"] = region_id
    if zone_id is not None:
        extra.append("z.id = :zid")
        params["zid"] = zone_id
    if woreda_id is not None:
        extra.append("w.id = :wid")
        params["wid"] = woreda_id
    geo_where = f"({scope_sql})" + (f" AND {' AND '.join(extra)}" if extra else "")

    totals = db.execute(
        text(
            f"""
            SELECT
                COUNT(DISTINCT w.id) AS total_woredas,
                COALESCE(SUM(ct.total_planned_target), 0) AS total_planned_target,
                COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before), 0) AS total_0_11m,
                COALESCE(SUM(vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS total_12_59m,
                COALESCE(SUM(vr.age_60_120m_vaccinated_before + vr.age_60_120m_not_vaccinated_before), 0) AS total_60_120m,
                COUNT(DISTINCT CASE WHEN dr.status = 'APPROVED' THEN dr.id END) AS approved_reports,
                COUNT(DISTINCT CASE WHEN dr.status IN ('SUBMITTED', 'UNDER_REVIEW') THEN dr.id END) AS pending_reports
            FROM woredas w
            JOIN zones z ON z.id = w.zone_id
            LEFT JOIN campaign_targets ct ON ct.campaign_id = :cid AND ct.woreda_id = w.id AND ct.settlement_id IS NULL
            LEFT JOIN daily_reports dr ON dr.woreda_id = w.id AND dr.campaign_id = :cid AND dr.settlement_id IS NULL
            LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
            WHERE w.is_active = 1 AND {geo_where}
            """
        ),
        params,
    ).mappings().first()

    sec_counts = db.execute(
        text(
            f"""
            SELECT sa.accessibility_status, COUNT(*) AS count, COALESCE(SUM(sa.unreached_population), 0) AS unreached_pop
            FROM security_affected_areas sa
            JOIN woredas w ON w.id = sa.woreda_id
            JOIN zones z ON z.id = w.zone_id
            WHERE sa.campaign_id = :cid AND {geo_where}
            GROUP BY sa.accessibility_status
            """
        ),
        params,
    ).mappings().all()

    return {"kpis": dict(totals) if totals else {}, "securitySummary": [dict(s) for s in sec_counts]}


@router.get("/analytics")
def regional_performance_analytics(
    campaign_id: int = 1,
    zone_id: int | None = None,
    user=Depends(get_current_user),
    db: Session = Depends(get_db),
):
    scope_sql, params = build_woreda_scope_sql(user, "w", "z")
    params["cid"] = campaign_id
    extra = ""
    if zone_id is not None:
        extra = " AND z.id = :zid"
        params["zid"] = zone_id

    zones = db.execute(
        text(
            f"""
            SELECT z.id AS zone_id, z.name AS zone_name, COUNT(DISTINCT w.id) AS woredas_count,
                   COALESCE(SUM(ct.total_planned_target), 0) AS planned_target,
                   COUNT(DISTINCT dr.id) AS reports_submitted,
                   COUNT(DISTINCT CASE WHEN dr.status = 'APPROVED' THEN dr.id END) AS approved_reports,
                   COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS vaccinated_0_59m
            FROM zones z
            JOIN woredas w ON w.zone_id = z.id
            LEFT JOIN campaign_targets ct ON ct.campaign_id = :cid AND ct.woreda_id = w.id AND ct.settlement_id IS NULL
            LEFT JOIN daily_reports dr ON dr.campaign_id = :cid AND dr.woreda_id = w.id AND dr.settlement_id IS NULL
            LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
            WHERE w.is_active = 1 AND ({scope_sql}){extra}
            GROUP BY z.id, z.name
            ORDER BY z.name
            """
        ),
        params,
    ).mappings().all()

    zone_list = []
    for z in zones:
        target = int(z["planned_target"] or 0)
        vacc = int(z["vaccinated_0_59m"] or 0)
        unapproved = int(z["reports_submitted"] or 0) - int(z["approved_reports"] or 0)
        zone_list.append({
            **dict(z),
            "coverage_pct": round((vacc / target) * 100, 1) if target > 0 else 0.0,
            "ranking_reliable": target > 0 and unapproved == 0,
        })
    zone_list.sort(key=lambda item: item["coverage_pct"], reverse=True)
    return {"zoneRankings": zone_list}


@router.get("/command-room")
def command_room_payload(campaign_id: int = 1, user=Depends(get_current_user), db: Session = Depends(get_db)):
    dash = command_room_dashboard(campaign_id=campaign_id, user=user, db=db)
    analytics = regional_performance_analytics(campaign_id=campaign_id, user=user, db=db)
    return {
        "screen1RegionalOverview": analytics["zoneRankings"],
        "kpis": dash["kpis"],
        "securitySummary": dash["securitySummary"],
    }


@router.get("/early-warnings")
def list_early_warnings(campaign_id: int = 1, status_filter: str | None = None, user=Depends(get_current_user), db: Session = Depends(get_db)):
    scope_sql, params = build_woreda_scope_sql(user, "w", "z")
    params["cid"] = campaign_id
    extra = ""
    if status_filter:
        extra = " AND oa.status = :st"
        params["st"] = status_filter
    rows = db.execute(
        text(
            f"""
            SELECT oa.*, w.name AS woreda_name, z.name AS zone_name
            FROM operational_alerts oa
            LEFT JOIN woredas w ON w.id = oa.woreda_id
            LEFT JOIN zones z ON z.id = w.zone_id
            WHERE oa.campaign_id = :cid AND (oa.woreda_id IS NULL OR ({scope_sql})){extra}
            ORDER BY oa.last_detected_at DESC
            LIMIT 300
            """
        ),
        params,
    ).mappings().all()
    return {"alerts": [dict(r) for r in rows]}


@router.get("/gis-monitoring")
def gis_monitoring(campaign_id: int = 1, user=Depends(get_current_user), db: Session = Depends(get_db)):
    scope_sql, params = build_woreda_scope_sql(user, "w", "z")
    params["cid"] = campaign_id
    pts = db.execute(
        text(
            f"""
            SELECT s.id AS settlement_id, s.name AS settlement_name, s.latitude, s.longitude, s.coords_verified,
                   w.name AS woreda_name, z.name AS zone_name, saa.accessibility_status, saa.unreached_population
            FROM settlements s
            JOIN woredas w ON w.id = s.woreda_id
            JOIN zones z ON z.id = w.zone_id
            LEFT JOIN security_affected_areas saa ON saa.settlement_id = s.id AND saa.campaign_id = :cid
            WHERE s.is_active = 1 AND s.coords_verified = 1 AND s.latitude IS NOT NULL AND s.longitude IS NOT NULL AND ({scope_sql})
            """
        ),
        params,
    ).mappings().all()
    return {"mappedPoints": [dict(p) for p in pts]}


@router.get("/audit-logs")
def list_audit_logs(user=Depends(require_permission("audit:read")), db: Session = Depends(get_db)):
    rows = db.execute(text("SELECT * FROM audit_logs ORDER BY id DESC LIMIT 200")).mappings().all()
    return {"logs": [dict(r) for r in rows]}

