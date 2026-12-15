import csv
import json
import os
import re
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.security import hash_password, sha256_hex

ZONE_CANONICAL_MAP: Dict[str, str] = {
    "east bale": "East Bale",
    "bale": "Bale",
    "arsi": "Arsi",
    "arsi zone": "Arsi",
    "west arsi": "West Arsi",
    "guji": "Guji",
    "west guji": "West Guji",
    "borena": "Borena",
    "east borena": "East Borena",
    "west hararge": "West Hararge",
    "east hararge": "East Hararge",
    "east shoa": "East Shoa",
    "west shoa": "West Shoa",
    "north shoa": "North Shoa",
    "south west shoa": "South West Shoa",
    "h/g/wollega": "Horo Guduru Wollega",
    "horo guduru wollega": "Horo Guduru Wollega",
    "kellem wollega": "Kellem Wollega",
    "west wollega": "West Wollega",
    "east wollega": "East Wollega",
    "east wolega": "East Wollega",
    "ilubabor": "Ilubabor",
    "buno bedele": "Buno Bedele",
    "jimma": "Jimma",
    "jimma town": "Jimma Town",
    "adama town": "Adama Town",
    "bishoftu town": "Bishoftu Town",
    "shashemane town": "Shashemane Town",
    "shashemene town": "Shashemane Town",
    "roba town": "Roba Town",
    "mojo town": "Modjo Town",
    "modjo town": "Modjo Town",
    "bale robe": "Robe Town",
}

ROLE_DEFINITIONS: List[Tuple[str, str, str, int, List[str]]] = [
    (
        "SUPER_ADMIN",
        "Super Administrator",
        "Full system configuration, user & role administration, campaigns, and audit oversight.",
        0,
        [
            "reports:read", "reports:create", "reports:update", "reports:submit", "reports:review",
            "reports:approve", "reports:correct_approve", "vaccines:read", "vaccines:manage",
            "security_areas:read", "security_areas:manage", "surveillance:read", "surveillance:manage",
            "surveillance:sensitive_read", "zero_dose:read", "zero_dose:manage", "teams:read",
            "teams:manage", "socmob:read", "socmob:manage", "imports:read", "imports:execute",
            "imports:rollback", "exports:generate", "targets:manage", "campaigns:manage",
            "users:read", "users:manage", "audit:read", "settings:manage", "geography:manage",
        ],
    ),
    (
        "REGIONAL_NATIONAL_ADMIN",
        "Regional/National Administrator",
        "Regional campaign governance, approvals, targets, and imports.",
        0,
        [
            "reports:read", "reports:create", "reports:update", "reports:submit", "reports:review",
            "reports:approve", "reports:correct_approve", "vaccines:read", "vaccines:manage",
            "security_areas:read", "security_areas:manage", "surveillance:read", "surveillance:manage",
            "surveillance:sensitive_read", "zero_dose:read", "zero_dose:manage", "teams:read",
            "teams:manage", "socmob:read", "socmob:manage", "imports:read", "imports:execute",
            "imports:rollback", "exports:generate", "targets:manage", "campaigns:manage",
            "users:read", "users:manage", "audit:read", "geography:manage",
        ],
    ),
    (
        "REGIONAL_COORDINATOR",
        "Regional Coordinator",
        "Reviews and approves campaign reports across Oromia region.",
        0,
        [
            "reports:read", "reports:review", "reports:approve", "reports:correct_approve",
            "vaccines:read", "security_areas:read", "surveillance:read", "surveillance:sensitive_read",
            "zero_dose:read", "teams:read", "socmob:read", "imports:read", "exports:generate",
            "targets:manage", "users:read",
        ],
    ),
    (
        "ZONE_COORDINATOR",
        "Zone Coordinator",
        "Reviews and approves reports within assigned Zones.",
        0,
        [
            "reports:read", "reports:review", "reports:approve", "reports:correct_approve",
            "vaccines:read", "security_areas:read", "security_areas:manage",
            "surveillance:read", "zero_dose:read", "teams:read", "socmob:read",
            "imports:read", "exports:generate", "targets:manage",
        ],
    ),
    (
        "WOREDA_ADMIN",
        "Woreda Administrator",
        "Manages woreda campaign reporting, teams, and reviews.",
        0,
        [
            "reports:read", "reports:create", "reports:update", "reports:submit", "reports:review",
            "reports:approve", "vaccines:read", "vaccines:manage", "security_areas:read",
            "security_areas:manage", "surveillance:read", "surveillance:manage",
            "zero_dose:read", "zero_dose:manage", "teams:read", "teams:manage",
            "socmob:read", "socmob:manage", "imports:read", "exports:generate",
        ],
    ),
    (
        "DATA_ENTRY_OFFICER",
        "Data Entry Officer",
        "Enters and submits daily campaign reports for assigned Woreda/Settlement (cannot self-approve).",
        0,
        [
            "reports:read", "reports:create", "reports:update", "reports:submit",
            "vaccines:read", "security_areas:read", "surveillance:read",
            "zero_dose:read", "zero_dose:manage", "teams:read", "teams:manage",
            "socmob:read", "socmob:manage", "exports:generate",
        ],
    ),
    (
        "VACCINE_LOGISTICS_OFFICER",
        "Vaccine and Logistics Officer",
        "Manages nOPV2 and bOPV inventory ledger, batch receipts, and wastage flags.",
        0,
        ["reports:read", "vaccines:read", "vaccines:manage", "exports:generate"],
    ),
    (
        "SURVEILLANCE_OFFICER",
        "Surveillance Officer",
        "Monitors AFP and AEFI alerts with access to sensitive case details.",
        0,
        ["reports:read", "surveillance:read", "surveillance:manage", "surveillance:sensitive_read", "exports:generate"],
    ),
    (
        "SECURITY_MONITORING_OFFICER",
        "Security Monitoring Officer",
        "Updates settlement accessibility status and unreached population in security-affected areas.",
        0,
        ["reports:read", "security_areas:read", "security_areas:manage", "exports:generate"],
    ),
    (
        "SOCIAL_MOBILIZATION_OFFICER",
        "Social Mobilization Officer",
        "Tracks household visits, group discussions, and home-to-home caregiver IPC.",
        0,
        ["reports:read", "socmob:read", "socmob:manage", "exports:generate"],
    ),
    (
        "COMMAND_ROOM_VIEWER",
        "Command Room Viewer",
        "Strictly read-only executive situational awareness across campaign operations.",
        1,
        [
            "reports:read", "vaccines:read", "security_areas:read", "surveillance:read",
            "zero_dose:read", "teams:read", "socmob:read", "exports:generate",
        ],
    ),
    (
        "AUDITOR",
        "Auditor",
        "Read-only compliance audit logs, approval trail, and import lineage inspection.",
        1,
        [
            "reports:read", "vaccines:read", "security_areas:read", "surveillance:read",
            "zero_dose:read", "teams:read", "socmob:read", "imports:read",
            "exports:generate", "audit:read",
        ],
    ),
]


def _slug(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", value.strip().lower()).strip("_")


def canonical_zone(raw: str) -> str:
    cleaned = re.sub(r"\s+", " ", (raw or "").strip())
    if not cleaned:
        return "Unspecified Zone"
    return ZONE_CANONICAL_MAP.get(cleaned.lower(), cleaned)


def canonical_woreda(raw: str) -> str:
    cleaned = re.sub(r"\s+", " ", (raw or "").strip())
    return cleaned or "Unspecified Woreda"


def seed_baseline_data(db: Session) -> None:
    # 1. Permissions & Roles
    all_perms = sorted({perm for _, _, _, _, perms in ROLE_DEFINITIONS for perm in perms})
    for pcode in all_perms:
        res, act = (pcode.split(":", 1) + ["access"])[:2]
        db.execute(
            text(
                """
                INSERT INTO permissions (code, resource, action, description)
                VALUES (:code, :res, :act, :desc)
                ON CONFLICT (code) DO NOTHING
                """
            ),
            {"code": pcode, "res": res, "act": act, "desc": f"{res} {act}"},
        )

    for code, name, desc, ro, perms in ROLE_DEFINITIONS:
        db.execute(
            text(
                """
                INSERT INTO roles (code, name, description, is_read_only, is_system_role)
                VALUES (:code, :name, :desc, :ro, 1)
                ON CONFLICT (code) DO NOTHING
                """
            ),
            {"code": code, "name": name, "desc": desc, "ro": ro},
        )
        role_id = db.execute(text("SELECT id FROM roles WHERE code = :c"), {"c": code}).scalar()
        for pcode in perms:
            perm_id = db.execute(text("SELECT id FROM permissions WHERE code = :c"), {"c": pcode}).scalar()
            if role_id and perm_id:
                db.execute(
                    text(
                        """
                        INSERT INTO role_permissions (role_id, permission_id)
                        VALUES (:rid, :pid)
                        ON CONFLICT (role_id, permission_id) DO NOTHING
                        """
                    ),
                    {"rid": role_id, "pid": perm_id},
                )

    # 2. Optional env-based initial Super Admin (no default password ever generated or exposed)
    settings = get_settings()
    user_count = db.execute(text("SELECT COUNT(*) FROM users")).scalar() or 0
    if user_count == 0 and settings.OHB_BOOTSTRAP_ADMIN_PASSWORD:
        super_role_id = db.execute(text("SELECT id FROM roles WHERE code = 'SUPER_ADMIN'")).scalar()
        if super_role_id:
            uid = db.execute(
                text(
                    """
                    INSERT INTO users (username, email, full_name, password_hash, role_id, is_active, must_change_password)
                    VALUES ('ohb_superadmin', :email, 'OHB System Super Administrator', :phash, :rid, 1, 0)
                    RETURNING id
                    """
                ),
                {
                    "email": settings.OHB_BOOTSTRAP_ADMIN_EMAIL,
                    "phash": hash_password(settings.OHB_BOOTSTRAP_ADMIN_PASSWORD),
                    "rid": super_role_id,
                },
            ).scalar()
            db.execute(
                text("INSERT INTO user_geographical_assignments (user_id, scope_level, is_primary) VALUES (:uid, 'NATIONAL', 1)"),
                {"uid": uid},
            )

    # 3. Default Campaign & 6 Campaign Days
    existing_camp = db.execute(text("SELECT id FROM campaigns WHERE code = '2026-R1-NOPV2-BOPV'")).scalar()
    if not existing_camp:
        camp_id = db.execute(
            text(
                """
                INSERT INTO campaigns (
                    code, name, campaign_year, round_number, vaccines_used_json,
                    nopv2_doses_per_vial, bopv_doses_per_vial, total_days,
                    target_divisor_days, include_60_120m_in_total, include_lost_in_wastage,
                    wastage_alert_threshold_pct, start_date, end_date, status
                ) VALUES (
                    '2026-R1-NOPV2-BOPV',
                    'Oromia 2026 Round 1 Polio SIA (nOPV2 & bOPV)',
                    2026, 1, '["nOPV2","bOPV"]', 50, 20, 6, 4, 0, 0, 15.0,
                    '2026-04-01', '2026-04-06', 'ACTIVE'
                ) RETURNING id
                """
            )
        ).scalar()
        days = [
            (1, "Day 1", "2026-04-01", "REGULAR"),
            (2, "Day 2", "2026-04-02", "REGULAR"),
            (3, "Day 3", "2026-04-03", "REGULAR"),
            (4, "Day 4", "2026-04-04", "REGULAR"),
            (5, "Day 5 (Mop-Up)", "2026-04-05", "MOP_UP"),
            (6, "Day 6 (Mop-Up)", "2026-04-06", "MOP_UP"),
        ]
        for dnum, dlabel, ddate, dtype in days:
            db.execute(
                text(
                    """
                    INSERT INTO campaign_days (campaign_id, day_number, day_label, campaign_date, day_type)
                    VALUES (:cid, :dnum, :dlabel, :ddate, :dtype)
                    ON CONFLICT (campaign_id, day_number) DO NOTHING
                    """
                ),
                {"cid": camp_id, "dnum": dnum, "dlabel": dlabel, "ddate": ddate, "dtype": dtype},
            )
    else:
        camp_id = existing_camp

    # 4. Baseline Geography & 621 Security-Affected Settlements from uploaded CSV
    sec_count = db.execute(text("SELECT COUNT(*) FROM security_affected_areas")).scalar() or 0
    if sec_count == 0:
        csv_path = Path(__file__).resolve().parents[2] / settings.OHB_BASELINE_CSV_PATH
        if not csv_path.exists():
            alt_path = Path(__file__).resolve().parents[3] / "public/assets/aistudio/Oromia_Polio_Campaign_All_Sheets_Combined_c6b1b254.csv"
            if alt_path.exists():
                csv_path = alt_path

        if csv_path.exists():
            reg_id = db.execute(
                text("INSERT INTO regions (code, name) VALUES ('OROMIA', 'Oromia') ON CONFLICT (code) DO UPDATE SET name='Oromia' RETURNING id")
            ).scalar()
            raw_bytes = csv_path.read_bytes()
            batch_id = db.execute(
                text(
                    """
                    INSERT INTO import_batches (
                        campaign_id, file_name, file_checksum_sha256, import_type, status, total_rows, valid_rows
                    ) VALUES (:cid, :fname, :sha, 'BASELINE_CSV_SEED', 'IMPORTED', 0, 0)
                    RETURNING id
                    """
                ),
                {"cid": camp_id, "fname": csv_path.name, "sha": sha256_hex(raw_bytes)},
            ).scalar()

            zone_cache: Dict[str, int] = {}
            woreda_cache: Dict[str, int] = {}

            def get_or_create_zone(zname: str) -> int:
                cz = canonical_zone(zname)
                if cz in zone_cache:
                    return zone_cache[cz]
                ztype = "TOWN" if "town" in cz.lower() else "ZONE"
                zid = db.execute(
                    text(
                        """
                        INSERT INTO zones (region_id, code, name, zone_type)
                        VALUES (:rid, :code, :name, :ztype)
                        ON CONFLICT (region_id, name) DO UPDATE SET name = EXCLUDED.name
                        RETURNING id
                        """
                    ),
                    {"rid": reg_id, "code": f"Z_{_slug(cz).upper()[:40]}", "name": cz, "ztype": ztype},
                ).scalar()
                zone_cache[cz] = int(zid)
                return int(zid)

            def get_or_create_woreda(zname: str, wname: str) -> int:
                zid = get_or_create_zone(zname)
                cw = canonical_woreda(wname)
                key = f"{zid}::{cw.lower()}"
                if key in woreda_cache:
                    return woreda_cache[key]
                wid = db.execute(
                    text(
                        """
                        INSERT INTO woredas (zone_id, code, name)
                        VALUES (:zid, :code, :name)
                        ON CONFLICT (zone_id, name) DO UPDATE SET name = EXCLUDED.name
                        RETURNING id
                        """
                    ),
                    {"zid": zid, "code": f"W_{zid}_{_slug(cw).upper()[:40]}", "name": cw},
                ).scalar()
                woreda_cache[key] = int(wid)
                return int(wid)

            with csv_path.open("r", encoding="utf-8", errors="replace") as fh:
                reader = csv.DictReader(fh)
                sec_imported = 0
                for row in reader:
                    sheet = (row.get("worksheet_name") or "").strip()
                    if sheet in ("Day1", "Day2", "Day3", "Day4", "Day5", "Day6"):
                        c_b = (row.get("column_B") or "").strip()
                        c_c = (row.get("column_C") or "").strip()
                        c_d = (row.get("column_D") or "").strip()
                        if c_b.lower() == "oromia" and c_c and c_d and c_d.lower() != "woreda":
                            get_or_create_woreda(c_c, c_d)
                    elif sheet == "Security Affected Areas":
                        c_a = (row.get("column_A") or "").strip()
                        c_b = (row.get("column_B") or "").strip()
                        c_c = (row.get("column_C") or "").strip()
                        c_d = (row.get("column_D") or "").strip()
                        c_e = (row.get("column_E") or "").strip()
                        if not c_a.isdigit():
                            continue
                        sn = int(c_a)
                        # Auto-repair 96 left-shifted Arsi rows (S.N 526..621 where column_B holds Zone='Arsi Zone')
                        if c_b.lower() != "oromia" and c_b:
                            zone_raw = c_b
                            woreda_raw = c_c
                            settlement_raw = c_d or f"Settlement_{sn}"
                            sub_zone_note = c_e or None
                        else:
                            zone_raw = c_c
                            woreda_raw = c_d
                            settlement_raw = c_e or f"Settlement_{sn}"
                            sub_zone_note = None

                        wid = get_or_create_woreda(zone_raw, woreda_raw)
                        sid = db.execute(
                            text(
                                """
                                INSERT INTO settlements (woreda_id, code, name, is_security_affected, coords_verified)
                                VALUES (:wid, :code, :name, 1, 0)
                                ON CONFLICT (woreda_id, name) DO UPDATE SET is_security_affected = 1
                                RETURNING id
                                """
                            ),
                            {"wid": wid, "code": f"SEC_{sn}_{wid}", "name": settlement_raw},
                        ).scalar()
                        db.execute(
                            text(
                                """
                                INSERT INTO security_affected_areas (
                                    campaign_id, woreda_id, settlement_id, source_sn,
                                    security_classification, accessibility_status,
                                    unreached_population, sub_zone_note, import_batch_id
                                ) VALUES (
                                    :cid, :wid, :sid, :sn, 'CONFLICT_AFFECTED', 'UNDER_ASSESSMENT', 0, :szn, :bid
                                ) ON CONFLICT (campaign_id, settlement_id) DO NOTHING
                                """
                            ),
                            {"cid": camp_id, "wid": wid, "sid": sid, "sn": sn, "szn": sub_zone_note, "bid": batch_id},
                        )
                        sec_imported += 1

            db.execute(
                text("UPDATE import_batches SET total_rows = :n, valid_rows = :n WHERE id = :bid"),
                {"n": sec_imported, "bid": batch_id},
            )
    db.commit()
