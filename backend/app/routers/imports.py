import csv
import io
import json
from datetime import datetime, timezone
from typing import Any, Dict, List

import openpyxl
from fastapi import APIRouter, Depends, File, HTTPException, Response, UploadFile
from reportlab.lib.pagesizes import landscape, letter
from reportlab.pdfgen import canvas
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.security import build_woreda_scope_sql, record_audit_log, require_permission, sha256_hex
from app.db.session import get_db

router = APIRouter(tags=["Imports & Exports"])


@router.post("/imports/upload")
async def upload_workbook(
    campaign_id: int = 1,
    file: UploadFile = File(...),
    user=Depends(require_permission("imports:execute")),
    db: Session = Depends(get_db),
):
    content = await file.read()
    filename = file.filename or "upload.csv"
    ext = filename.lower().split(".")[-1]
    sheets: Dict[str, List[Dict[str, str]]] = {}

    if ext == "csv":
        reader = csv.DictReader(io.StringIO(content.decode("utf-8", errors="replace")))
        for idx, row in enumerate(reader, start=2):
            sheet = (row.get("worksheet_name") or "CSV_Default").strip()
            row["source_row_number"] = row.get("source_row_number") or str(idx)
            sheets.setdefault(sheet, []).append(row)
    elif ext == "xlsx":
        wb = openpyxl.load_workbook(io.BytesIO(content), data_only=True)
        for name in wb.sheetnames:
            ws = wb[name]
            rows_list = []
            for r_idx, row in enumerate(ws.iter_rows(values_only=True), start=1):
                if not any(cell is not None for cell in row):
                    continue
                rec = {"worksheet_name": name, "source_row_number": str(r_idx)}
                for c_idx, val in enumerate(row, start=1):
                    rec[f"col_{c_idx}"] = "" if val is None else str(val)
                rows_list.append(rec)
            sheets[name] = rows_list
    else:
        raise HTTPException(status_code=400, detail="Only .csv and .xlsx files are supported.")

    total_rows = sum(len(v) for v in sheets.values())
    bid = db.execute(
        text(
            """
            INSERT INTO import_batches (
                campaign_id, uploaded_by, file_name, file_checksum_sha256, import_type, status, total_rows
            ) VALUES (:cid, :uid, :fn, :sha, 'WORKBOOK_UPLOAD', 'PENDING', :tr)
            RETURNING id
            """
        ),
        {"cid": campaign_id, "uid": user["id"], "fn": filename, "sha": sha256_hex(content), "tr": total_rows},
    ).scalar()
    db.commit()
    return {
        "batchId": bid,
        "fileName": filename,
        "totalRows": total_rows,
        "sheets": list(sheets.keys()),
        "preview": {k: v[:10] for k, v in sheets.items()},
    }


@router.post("/imports/{batch_id}/rollback")
def rollback_batch(batch_id: int, user=Depends(require_permission("imports:rollback")), db: Session = Depends(get_db)):
    batch = db.execute(text("SELECT * FROM import_batches WHERE id = :id"), {"id": batch_id}).mappings().first()
    if not batch:
        raise HTTPException(status_code=404, detail="Import batch not found.")
    if batch["import_type"] == "BASELINE_CSV_SEED":
        raise HTTPException(status_code=400, detail="Baseline geography seed cannot be rolled back.")
    db.execute(text("DELETE FROM daily_reports WHERE import_batch_id = :id"), {"id": batch_id})
    db.execute(text("DELETE FROM security_affected_areas WHERE import_batch_id = :id"), {"id": batch_id})
    db.execute(text("DELETE FROM surveillance_alerts WHERE import_batch_id = :id"), {"id": batch_id})
    db.execute(
        text("UPDATE import_batches SET status = 'ROLLED_BACK', rolled_back_at = :now, rolled_back_by = :uid WHERE id = :id"),
        {"now": datetime.now(timezone.utc).isoformat(), "uid": user["id"], "id": batch_id},
    )
    record_audit_log(db, actor_user_id=user["id"], actor_username=user["username"], action="ROLLBACK_IMPORT", entity_type="import_batches", entity_id=batch_id)
    db.commit()
    return {"message": "Import batch rolled back."}


@router.get("/exports/reports")
def export_reports(
    format: str = "csv",
    report_type: str = "daily_admin",
    campaign_id: int = 1,
    user=Depends(require_permission("exports:generate")),
    db: Session = Depends(get_db),
):
    scope_sql, params = build_woreda_scope_sql(user, "w", "z")
    params["cid"] = campaign_id
    headers: List[str] = []
    table_rows: List[List[Any]] = []

    if report_type == "vaccine_accountability":
        rows = db.execute(
            text(
                f"""
                SELECT z.name AS zone_name, w.name AS woreda_name, cd.day_label, vi.vaccine_type,
                       vi.vials_opening, vi.vials_received, vi.vials_used, vi.vials_lost, vi.vials_closing, vi.computed_wastage_rate_pct
                FROM vaccine_inventory vi
                JOIN daily_reports dr ON dr.id = vi.daily_report_id
                JOIN campaign_days cd ON cd.id = dr.campaign_day_id
                JOIN woredas w ON w.id = dr.woreda_id
                JOIN zones z ON z.id = w.zone_id
                WHERE dr.campaign_id = :cid AND ({scope_sql})
                ORDER BY cd.day_number, z.name, w.name
                """
            ),
            params,
        ).mappings().all()
        headers = ["Zone", "Woreda", "Day", "Vaccine", "Opening", "Received", "Used", "Lost", "Closing", "Wastage %"]
        table_rows = [[r["zone_name"], r["woreda_name"], r["day_label"], r["vaccine_type"], r["vials_opening"], r["vials_received"], r["vials_used"], r["vials_lost"], r["vials_closing"], r["computed_wastage_rate_pct"] or 0] for r in rows]
    elif report_type == "security_affected_areas":
        rows = db.execute(
            text(
                f"""
                SELECT saa.source_sn, z.name AS zone_name, w.name AS woreda_name, s.name AS settlement_name,
                       saa.accessibility_status, saa.unreached_population
                FROM security_affected_areas saa
                JOIN settlements s ON s.id = saa.settlement_id
                JOIN woredas w ON w.id = saa.woreda_id
                JOIN zones z ON z.id = w.zone_id
                WHERE saa.campaign_id = :cid AND ({scope_sql})
                ORDER BY COALESCE(saa.source_sn, 99999), z.name, w.name
                """
            ),
            params,
        ).mappings().all()
        headers = ["S.N", "Zone", "Woreda", "Settlement", "Status", "Unreached Pop"]
        table_rows = [[r["source_sn"], r["zone_name"], r["woreda_name"], r["settlement_name"], r["accessibility_status"], r["unreached_population"]] for r in rows]
    elif report_type == "surveillance":
        rows = db.execute(
            text(
                f"""
                SELECT sa.reporting_date, z.name AS zone_name, w.name AS woreda_name, sa.alert_type, sa.alert_count, sa.status
                FROM surveillance_alerts sa
                JOIN woredas w ON w.id = sa.woreda_id
                JOIN zones z ON z.id = w.zone_id
                WHERE sa.campaign_id = :cid AND ({scope_sql})
                ORDER BY sa.reporting_date DESC
                """
            ),
            params,
        ).mappings().all()
        headers = ["Date", "Zone", "Woreda", "Type", "Count", "Status"]
        table_rows = [[r["reporting_date"], r["zone_name"], r["woreda_name"], r["alert_type"], r["alert_count"], r["status"]] for r in rows]
    else:
        rows = db.execute(
            text(
                f"""
                SELECT cd.day_label, z.name AS zone_name, w.name AS woreda_name, dr.status,
                       COALESCE(vr.age_0_11m_vaccinated_before,0) AS a0v,
                       COALESCE(vr.age_0_11m_not_vaccinated_before,0) AS a0n,
                       COALESCE(vr.age_12_59m_vaccinated_before,0) AS a1v,
                       COALESCE(vr.age_12_59m_not_vaccinated_before,0) AS a1n
                FROM daily_reports dr
                JOIN campaign_days cd ON cd.id = dr.campaign_day_id
                JOIN woredas w ON w.id = dr.woreda_id
                JOIN zones z ON z.id = w.zone_id
                LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
                WHERE dr.campaign_id = :cid AND ({scope_sql})
                ORDER BY cd.day_number, z.name, w.name
                """
            ),
            params,
        ).mappings().all()
        headers = ["Day", "Zone", "Woreda", "Status", "0-11m Vacc Before", "0-11m Not Vacc Before", "12-59m Vacc Before", "12-59m Not Vacc Before"]
        table_rows = [[r["day_label"], r["zone_name"], r["woreda_name"], r["status"], r["a0v"], r["a0n"], r["a1v"], r["a1n"]] for r in rows]

    if format == "csv":
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow(headers)
        for row in table_rows:
            writer.writerow(row)
        return Response(content=buf.getvalue(), media_type="text/csv", headers={"Content-Disposition": f"attachment; filename=ohb_pcms_{report_type}.csv"})

    if format == "xlsx":
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = report_type[:31]
        ws.append(headers)
        for row in table_rows:
            ws.append(row)
        out = io.BytesIO()
        wb.save(out)
        return Response(
            content=out.getvalue(),
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": f"attachment; filename=ohb_pcms_{report_type}.xlsx"},
        )

    if format == "pdf":
        out = io.BytesIO()
        c = canvas.Canvas(out, pagesize=landscape(letter))
        c.setFont("Helvetica-Bold", 12)
        c.drawString(40, 570, f"Oromia Health Bureau (OHB) — {report_type.replace('_', ' ').title()}")
        c.setFont("Helvetica", 9)
        y = 545
        for row in table_rows[:35]:
            c.drawString(40, y, " | ".join(str(x) for x in row)[:130])
            y -= 14
        c.save()
        return Response(content=out.getvalue(), media_type="application/pdf", headers={"Content-Disposition": f"attachment; filename=ohb_pcms_{report_type}.pdf"})

    raise HTTPException(status_code=400, detail="Unsupported format. Choose csv, xlsx, or pdf.")
