import json
from datetime import datetime, timezone
from typing import Any, Dict, Optional

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.security import build_woreda_scope_sql, can_access_woreda, record_audit_log, require_permission
from app.db.session import get_db
from app.schemas.schemas import CorrectionRequestInput, CorrectionResolveInput, DailyReportInput, RejectionInput

router = APIRouter(prefix="/reports", tags=["Daily Reporting & Approvals"])


def compute_wastage(vials_used: int, vials_part: int, doses_per_vial: int, doses_admin: int, vials_broken: int, vials_bad_vvm: int, vials_lost: int, include_lost: bool) -> tuple[float, int, Optional[str]]:
    opened_doses = (vials_used + vials_part) * doses_per_vial
    wasted_vial_doses = (vials_broken + vials_bad_vvm + (vials_lost if include_lost else 0)) * doses_per_vial
    total_doses_consumed = opened_doses + wasted_vial_doses
    if total_doses_consumed <= 0:
        return 0.0, 0, None
    wasted_doses = max(total_doses_consumed - doses_admin, 0)
    rate = round((wasted_doses / total_doses_consumed) * 100.0, 2)
    flag = 1 if rate > 15.0 else 0
    note = f"Wastage {rate}% exceeds threshold (15%)." if flag else None
    return rate, flag, note


@router.get("")
def list_reports(
    campaign_id: int = 1,
    campaign_day_id: Optional[int] = None,
    status_filter: Optional[str] = None,
    user=Depends(require_permission("reports:read")),
    db: Session = Depends(get_db),
):
    scope_sql, params = build_woreda_scope_sql(user, "w", "z", "s")
    params["cid"] = campaign_id
    extra = ""
    if campaign_day_id is not None:
        extra += " AND dr.campaign_day_id = :cdid"
        params["cdid"] = campaign_day_id
    if status_filter:
        extra += " AND dr.status = :st"
        params["st"] = status_filter

    rows = db.execute(
        text(
            f"""
            SELECT dr.*, cd.day_number, cd.day_label, cd.campaign_date,
                   w.name AS woreda_name, z.name AS zone_name, s.name AS settlement_name,
                   vr.age_0_11m_vaccinated_before, vr.age_0_11m_not_vaccinated_before,
                   vr.age_12_59m_vaccinated_before, vr.age_12_59m_not_vaccinated_before,
                   vr.age_60_120m_vaccinated_before, vr.age_60_120m_not_vaccinated_before,
                   COALESCE(ct.total_planned_target, 0) AS total_planned_target,
                   c.target_divisor_days, c.include_60_120m_in_total
            FROM daily_reports dr
            JOIN campaign_days cd ON cd.id = dr.campaign_day_id
            JOIN campaigns c ON c.id = dr.campaign_id
            JOIN woredas w ON w.id = dr.woreda_id
            JOIN zones z ON z.id = w.zone_id
            LEFT JOIN settlements s ON s.id = dr.settlement_id
            LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
            LEFT JOIN campaign_targets ct ON ct.campaign_id = dr.campaign_id AND ct.woreda_id = dr.woreda_id AND ct.settlement_id IS NULL
            WHERE dr.campaign_id = :cid AND ({scope_sql}) {extra}
            ORDER BY cd.day_number ASC, z.name ASC, w.name ASC
            """
        ),
        params,
    ).mappings().all()

    results = []
    for r in rows:
        item = dict(r)
        under_5 = (r["age_0_11m_vaccinated_before"] or 0) + (r["age_0_11m_not_vaccinated_before"] or 0) + (r["age_12_59m_vaccinated_before"] or 0) + (r["age_12_59m_not_vaccinated_before"] or 0)
        over_5 = (r["age_60_120m_vaccinated_before"] or 0) + (r["age_60_120m_not_vaccinated_before"] or 0)
        item["total_vaccinated_under_5"] = under_5
        item["total_vaccinated_all"] = under_5 + over_5 if r["include_60_120m_in_total"] else under_5
        item["daily_target"] = round((r["total_planned_target"] or 0) / max(r["target_divisor_days"] or 4, 1), 1)
        results.append(item)
    return {"reports": results}


@router.get("/summary")
def cumulative_summary(campaign_id: int = 1, user=Depends(require_permission("reports:read")), db: Session = Depends(get_db)):
    scope_sql, params = build_woreda_scope_sql(user, "w", "z")
    params["cid"] = campaign_id
    rows = db.execute(
        text(
            f"""
            SELECT w.id AS woreda_id, w.name AS woreda_name, z.name AS zone_name,
                   COALESCE(ct.total_planned_target, 0) AS total_planned_target,
                   COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before), 0) AS total_0_11m,
                   COALESCE(SUM(vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS total_12_59m,
                   COALESCE(SUM(vr.age_60_120m_vaccinated_before + vr.age_60_120m_not_vaccinated_before), 0) AS total_60_120m,
                   COUNT(DISTINCT dr.id) AS reports_count
            FROM woredas w
            JOIN zones z ON z.id = w.zone_id
            LEFT JOIN campaign_targets ct ON ct.woreda_id = w.id AND ct.campaign_id = :cid AND ct.settlement_id IS NULL
            LEFT JOIN daily_reports dr ON dr.woreda_id = w.id AND dr.campaign_id = :cid
            LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
            WHERE ({scope_sql})
            GROUP BY w.id, w.name, z.name, ct.total_planned_target
            ORDER BY z.name, w.name
            """
        ),
        params,
    ).mappings().all()
    summary = []
    for r in rows:
        item = dict(r)
        under_5 = int(r["total_0_11m"] or 0) + int(r["total_12_59m"] or 0)
        planned = int(r["total_planned_target"] or 0)
        item["cumulative_under_5"] = under_5
        item["coverage_pct"] = round((under_5 / planned) * 100.0, 2) if planned > 0 else None
        summary.append(item)
    return {"summary": summary}


@router.post("", status_code=status.HTTP_201_CREATED)
def upsert_draft(payload: DailyReportInput, request: Request, user=Depends(require_permission("reports:create")), db: Session = Depends(get_db)):
    if not can_access_woreda(db, user, payload.woreda_id):
        raise HTTPException(status_code=403, detail="Woreda outside geographical scope.")

    camp = db.execute(text("SELECT * FROM campaigns WHERE id = :cid"), {"cid": payload.campaign_id}).mappings().first()
    if not camp:
        raise HTTPException(status_code=404, detail="Campaign not found.")

    existing = db.execute(
        text(
            """
            SELECT id, status, is_locked FROM daily_reports
            WHERE campaign_id = :cid AND campaign_day_id = :cdid AND woreda_id = :wid
              AND ((:sid IS NULL AND settlement_id IS NULL) OR settlement_id = :sid)
            """
        ),
        {"cid": payload.campaign_id, "cdid": payload.campaign_day_id, "wid": payload.woreda_id, "sid": payload.settlement_id},
    ).mappings().first()

    if existing:
        if existing["is_locked"] or existing["status"] == "APPROVED":
            raise HTTPException(status_code=409, detail="Approved report is locked. Submit a formal Correction Request.")
        report_id = int(existing["id"])
        db.execute(text("UPDATE daily_reports SET remarks = :rem WHERE id = :id"), {"rem": payload.remarks, "id": report_id})
    else:
        report_id = db.execute(
            text(
                """
                INSERT INTO daily_reports (
                    campaign_id, campaign_day_id, woreda_id, settlement_id, report_scope, status, remarks, created_by
                ) VALUES (:cid, :cdid, :wid, :sid, :rscope, 'DRAFT', :rem, :uid)
                RETURNING id
                """
            ),
            {
                "cid": payload.campaign_id,
                "cdid": payload.campaign_day_id,
                "wid": payload.woreda_id,
                "sid": payload.settlement_id,
                "rscope": payload.report_scope,
                "rem": payload.remarks,
                "uid": user["id"],
            },
        ).scalar()

    v = payload.vaccination
    a0v = int(v.get("age_0_11m_vaccinated_before", 0))
    a0n = int(v.get("age_0_11m_not_vaccinated_before", 0))
    a1v = int(v.get("age_12_59m_vaccinated_before", 0))
    a1n = int(v.get("age_12_59m_not_vaccinated_before", 0))
    a6v = int(v.get("age_60_120m_vaccinated_before", 0))
    a6n = int(v.get("age_60_120m_not_vaccinated_before", 0))
    doses_admin = a0v + a0n + a1v + a1n + a6v + a6n

    db.execute(
        text(
            """
            INSERT INTO vaccination_records (
                daily_report_id, age_0_11m_vaccinated_before, age_0_11m_not_vaccinated_before,
                age_12_59m_vaccinated_before, age_12_59m_not_vaccinated_before,
                age_60_120m_vaccinated_before, age_60_120m_not_vaccinated_before
            ) VALUES (:rid, :a0v, :a0n, :a1v, :a1n, :a6v, :a6n)
            ON CONFLICT (daily_report_id) DO UPDATE SET
                age_0_11m_vaccinated_before = EXCLUDED.age_0_11m_vaccinated_before,
                age_0_11m_not_vaccinated_before = EXCLUDED.age_0_11m_not_vaccinated_before,
                age_12_59m_vaccinated_before = EXCLUDED.age_12_59m_vaccinated_before,
                age_12_59m_not_vaccinated_before = EXCLUDED.age_12_59m_not_vaccinated_before,
                age_60_120m_vaccinated_before = EXCLUDED.age_60_120m_vaccinated_before,
                age_60_120m_not_vaccinated_before = EXCLUDED.age_60_120m_not_vaccinated_before
            """
        ),
        {"rid": report_id, "a0v": a0v, "a0n": a0n, "a1v": a1v, "a1n": a1n, "a6v": a6v, "a6n": a6n},
    )

    for vac in payload.vaccines:
        vtype = vac.get("vaccine_type", "nOPV2")
        dpv = int(vac.get("doses_per_vial") or (camp["nopv2_doses_per_vial"] if vtype == "nOPV2" else camp["bopv_doses_per_vial"]))
        opening = int(vac.get("vials_opening", 0))
        received = int(vac.get("vials_received", 0))
        distributed = int(vac.get("vials_distributed", 0))
        used = int(vac.get("vials_used", 0))
        part = int(vac.get("vials_partially_used", 0))
        ret_good = int(vac.get("vials_returned_unused_good", 0))
        broken = int(vac.get("vials_broken", 0))
        bad_vvm = int(vac.get("vials_returned_bad_vvm", 0))
        lost = int(vac.get("vials_lost", 0))
        closing = opening + received - distributed - used - part - broken - bad_vvm - lost
        rate, flag, note = compute_wastage(used, part, dpv, doses_admin, broken, bad_vvm, lost, bool(camp["include_lost_in_wastage"]))
        if closing < 0:
            flag = 1
            note = f"Negative closing stock ({closing} vials)."
        db.execute(
            text(
                """
                INSERT INTO vaccine_inventory (
                    daily_report_id, vaccine_type, doses_per_vial, vials_opening, vials_received,
                    vials_distributed, vials_used, vials_partially_used, vials_returned_unused_good,
                    vials_broken, vials_returned_bad_vvm, vials_lost, vials_closing,
                    computed_wastage_rate_pct, discrepancy_flag, discrepancy_note
                ) VALUES (
                    :rid, :vt, :dpv, :op, :rec, :dist, :used, :part, :rg, :brk, :bvvm, :lost, :cls, :rate, :flg, :note
                )
                ON CONFLICT (daily_report_id, vaccine_type) DO UPDATE SET
                    doses_per_vial = EXCLUDED.doses_per_vial,
                    vials_opening = EXCLUDED.vials_opening,
                    vials_received = EXCLUDED.vials_received,
                    vials_distributed = EXCLUDED.vials_distributed,
                    vials_used = EXCLUDED.vials_used,
                    vials_partially_used = EXCLUDED.vials_partially_used,
                    vials_returned_unused_good = EXCLUDED.vials_returned_unused_good,
                    vials_broken = EXCLUDED.vials_broken,
                    vials_returned_bad_vvm = EXCLUDED.vials_returned_bad_vvm,
                    vials_lost = EXCLUDED.vials_lost,
                    vials_closing = EXCLUDED.vials_closing,
                    computed_wastage_rate_pct = EXCLUDED.computed_wastage_rate_pct,
                    discrepancy_flag = EXCLUDED.discrepancy_flag,
                    discrepancy_note = EXCLUDED.discrepancy_note
                """
            ),
            {
                "rid": report_id, "vt": vtype, "dpv": dpv, "op": opening, "rec": received, "dist": distributed,
                "used": used, "part": part, "rg": ret_good, "brk": broken, "bvvm": bad_vvm, "lost": lost,
                "cls": closing, "rate": rate, "flg": flag, "note": note,
            },
        )

    db.execute(
        text(
            """
            INSERT INTO vaccination_teams (
                daily_report_id, campaign_id, campaign_day_id, woreda_id,
                teams_deployed, teams_expected_to_report, teams_reported
            ) VALUES (:rid, :cid, :cdid, :wid, :td, :te, :tr)
            ON CONFLICT (campaign_id, campaign_day_id, woreda_id) DO UPDATE SET
                daily_report_id = EXCLUDED.daily_report_id,
                teams_deployed = EXCLUDED.teams_deployed,
                teams_expected_to_report = EXCLUDED.teams_expected_to_report,
                teams_reported = EXCLUDED.teams_reported
            """
        ),
        {
            "rid": report_id, "cid": payload.campaign_id, "cdid": payload.campaign_day_id,
            "wid": payload.woreda_id, "td": payload.teams_deployed,
            "te": payload.teams_expected_to_report, "tr": payload.teams_reported,
        },
    )

    db.execute(
        text(
            """
            INSERT INTO social_mobilization_records (
                daily_report_id, campaign_id, campaign_day_id, woreda_id,
                households_visited, caregivers_group_discussions, caregivers_home_ipc
            ) VALUES (:rid, :cid, :cdid, :wid, :hh, :gd, :ipc)
            ON CONFLICT (campaign_id, campaign_day_id, woreda_id) DO UPDATE SET
                daily_report_id = EXCLUDED.daily_report_id,
                households_visited = EXCLUDED.households_visited,
                caregivers_group_discussions = EXCLUDED.caregivers_group_discussions,
                caregivers_home_ipc = EXCLUDED.caregivers_home_ipc
            """
        ),
        {
            "rid": report_id, "cid": payload.campaign_id, "cdid": payload.campaign_day_id,
            "wid": payload.woreda_id, "hh": payload.households_visited,
            "gd": payload.caregivers_group_discussions, "ipc": payload.caregivers_home_ipc,
        },
    )

    record_audit_log(db, actor_user_id=user["id"], actor_username=user["username"], action="SAVE_DAILY_REPORT", entity_type="daily_reports", entity_id=report_id, request=request)
    db.commit()
    return {"id": report_id, "status": "DRAFT"}


@router.post("/{report_id}/submit")
def submit_report(report_id: int, request: Request, user=Depends(require_permission("reports:submit")), db: Session = Depends(get_db)):
    rep = db.execute(text("SELECT * FROM daily_reports WHERE id = :id"), {"id": report_id}).mappings().first()
    if not rep:
        raise HTTPException(status_code=404, detail="Report not found.")
    if not can_access_woreda(db, user, int(rep["woreda_id"])):
        raise HTTPException(status_code=403, detail="Outside geographical scope.")
    if rep["is_locked"] or rep["status"] == "APPROVED":
        raise HTTPException(status_code=409, detail="Report already approved and locked.")

    sub_num = (db.execute(text("SELECT COALESCE(MAX(submission_number), 0) FROM report_submissions WHERE daily_report_id = :id"), {"id": report_id}).scalar() or 0) + 1
    sub_id = db.execute(
        text(
            """
            INSERT INTO report_submissions (daily_report_id, submission_number, submitted_by, snapshot_payload_json)
            VALUES (:rid, :snum, :uid, :snap)
            RETURNING id
            """
        ),
        {"rid": report_id, "snum": sub_num, "uid": user["id"], "snap": json.dumps(dict(rep), default=str)},
    ).scalar()

    now_iso = datetime.now(timezone.utc).isoformat()
    db.execute(
        text("UPDATE daily_reports SET status = 'SUBMITTED', submitted_by = :uid, submitted_at = :now WHERE id = :id"),
        {"uid": user["id"], "now": now_iso, "id": report_id},
    )
    db.execute(
        text("INSERT INTO report_approvals (daily_report_id, submission_id, action, actor_id, actor_role_code) VALUES (:rid, :sid, 'SUBMITTED', :uid, :rc)"),
        {"rid": report_id, "sid": sub_id, "uid": user["id"], "rc": user["role_code"]},
    )
    record_audit_log(db, actor_user_id=user["id"], actor_username=user["username"], action="SUBMIT_REPORT", entity_type="daily_reports", entity_id=report_id, request=request)
    db.commit()
    return {"message": "Report submitted for coordinator review.", "status": "SUBMITTED"}


@router.post("/{report_id}/approve")
def approve_report(report_id: int, request: Request, user=Depends(require_permission("reports:approve")), db: Session = Depends(get_db)):
    rep = db.execute(text("SELECT * FROM daily_reports WHERE id = :id"), {"id": report_id}).mappings().first()
    if not rep:
        raise HTTPException(status_code=404, detail="Report not found.")
    if not can_access_woreda(db, user, int(rep["woreda_id"])):
        raise HTTPException(status_code=403, detail="Outside geographical scope.")
    if rep["submitted_by"] == user["id"]:
        raise HTTPException(status_code=403, detail="Segregation of duties violation: submitter cannot approve their own report.")
    if rep["status"] not in ("SUBMITTED", "UNDER_REVIEW"):
        raise HTTPException(status_code=409, detail="Report must be SUBMITTED or UNDER_REVIEW before approval.")

    sub_id = db.execute(text("SELECT id FROM report_submissions WHERE daily_report_id = :id ORDER BY submission_number DESC LIMIT 1"), {"id": report_id}).scalar()
    now_iso = datetime.now(timezone.utc).isoformat()
    db.execute(
        text("UPDATE daily_reports SET status = 'APPROVED', is_locked = 1, approved_by = :uid, approved_at = :now WHERE id = :id"),
        {"uid": user["id"], "now": now_iso, "id": report_id},
    )
    if sub_id:
        db.execute(
            text("INSERT INTO report_approvals (daily_report_id, submission_id, action, actor_id, actor_role_code) VALUES (:rid, :sid, 'APPROVED', :uid, :rc)"),
            {"rid": report_id, "sid": sub_id, "uid": user["id"], "rc": user["role_code"]},
        )
    record_audit_log(db, actor_user_id=user["id"], actor_username=user["username"], action="APPROVE_REPORT", entity_type="daily_reports", entity_id=report_id, request=request)
    db.commit()
    return {"message": "Report approved and locked.", "status": "APPROVED"}


@router.post("/{report_id}/reject")
def reject_report(report_id: int, payload: RejectionInput, request: Request, user=Depends(require_permission("reports:review")), db: Session = Depends(get_db)):
    rep = db.execute(text("SELECT * FROM daily_reports WHERE id = :id"), {"id": report_id}).mappings().first()
    if not rep:
        raise HTTPException(status_code=404, detail="Report not found.")
    if not can_access_woreda(db, user, int(rep["woreda_id"])):
        raise HTTPException(status_code=403, detail="Outside geographical scope.")
    sub_id = db.execute(text("SELECT id FROM report_submissions WHERE daily_report_id = :id ORDER BY submission_number DESC LIMIT 1"), {"id": report_id}).scalar()
    db.execute(
        text("UPDATE daily_reports SET status = 'RETURNED', is_locked = 0, rejection_reason = :r, reviewed_by = :uid, reviewed_at = :now WHERE id = :id"),
        {"r": payload.reason, "uid": user["id"], "now": datetime.now(timezone.utc).isoformat(), "id": report_id},
    )
    if sub_id:
        db.execute(
            text("INSERT INTO report_approvals (daily_report_id, submission_id, action, actor_id, actor_role_code, comments) VALUES (:rid, :sid, 'RETURNED', :uid, :rc, :c)"),
            {"rid": report_id, "sid": sub_id, "uid": user["id"], "rc": user["role_code"], "c": payload.reason},
        )
    record_audit_log(db, actor_user_id=user["id"], actor_username=user["username"], action="RETURN_REPORT", entity_type="daily_reports", entity_id=report_id, request=request)
    db.commit()
    return {"message": "Report returned for revision.", "status": "RETURNED"}


@router.post("/{report_id}/correction-requests", status_code=status.HTTP_201_CREATED)
def request_correction(report_id: int, payload: CorrectionRequestInput, user=Depends(require_permission("reports:submit")), db: Session = Depends(get_db)):
    rep = db.execute(text("SELECT * FROM daily_reports WHERE id = :id"), {"id": report_id}).mappings().first()
    if not rep or rep["status"] != "APPROVED":
        raise HTTPException(status_code=400, detail="Correction requests apply only to APPROVED locked reports.")
    cid = db.execute(
        text("INSERT INTO report_correction_requests (daily_report_id, requested_by, reason, proposed_changes_json) VALUES (:rid, :uid, :r, :p) RETURNING id"),
        {"rid": report_id, "uid": user["id"], "r": payload.reason, "p": json.dumps(payload.proposed_changes)},
    ).scalar()
    db.commit()
    return {"id": cid, "status": "PENDING"}


@router.post("/correction-requests/{req_id}/resolve")
def resolve_correction(req_id: int, payload: CorrectionResolveInput, user=Depends(require_permission("reports:correct_approve")), db: Session = Depends(get_db)):
    req_row = db.execute(text("SELECT * FROM report_correction_requests WHERE id = :id"), {"id": req_id}).mappings().first()
    if not req_row or req_row["status"] != "PENDING":
        raise HTTPException(status_code=404, detail="Pending correction request not found.")
    if payload.decision == "APPROVED":
        db.execute(
            text("UPDATE daily_reports SET status = 'RETURNED', is_locked = 0, version_number = version_number + 1 WHERE id = :rid"),
            {"rid": req_row["daily_report_id"]},
        )
    db.execute(
        text("UPDATE report_correction_requests SET status = :st, reviewed_by = :uid, reviewed_at = :now, review_comment = :c WHERE id = :id"),
        {"st": payload.decision, "uid": user["id"], "now": datetime.now(timezone.utc).isoformat(), "c": payload.comment, "id": req_id},
    )
    db.commit()
    return {"status": payload.decision}
