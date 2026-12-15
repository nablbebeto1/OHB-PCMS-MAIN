# OHB-PCMS Testing & Quality Assurance Report

## 1. Test Scope & Environment
- **Application**: Oromia Health Bureau Polio Campaign Management System (`OHB-PCMS`)
- **Runtime Tested**: Node.js + Express + TypeScript (`server.ts`) backed by persistent local SQLite (`/tmp/ohb_qa_test.db` isolated test run + port `3000` preview verification) and Vite/React production build (`npm run build` / `tsc --noEmit`).
- **Secondary Backend / Migration Parity Verified**: Python FastAPI (`/backend/app/**/*.py`) and Alembic migration `0002_operational_alerts.py` verified via `python3 -m py_compile`. Live PostgreSQL 16 execution is pending target Ubuntu 24.04 server provisioning (no local PostgreSQL server daemon running in the sandbox container).

## 2. Automated Build, Type Check & Dependency Audit
| Check | Command / Tool | Outcome | Notes |
| --- | --- | --- | --- |
| Production Frontend Bundle | `npm run build` / `compile_applet` | **PASS** | Vite production bundle built cleanly with Leaflet GIS & zero errors. |
| TypeScript Strict Check | `tsc --noEmit` / `lint_applet` | **PASS** | 0 type or syntax errors across frontend and Express backend. |
| FastAPI / Alembic Syntax | `python3 -m py_compile` | **PASS** | `main.py`, `models.py`, `modules.py`, `imports.py`, `0002_operational_alerts.py` compiled cleanly. |
| Dependency Security Audit | `bun audit --production` | **INFO (3 transitive in `exceljs`)** | `leaflet` reported 0 vulnerabilities. 3 transitive advisories inside `exceljs` (`glob`, `unzipper`, `uuid`) were reviewed; OHB-PCMS only streams in-memory workbook buffers and never extracts zip archives to disk. |

## 3. End-to-End Automated Functional, Security & Persistence Test Suite (14 / 14 Passed)
| # | Test Suite | Verified Result |
| --- | --- | --- |
| 1 | Live Preview Server Health (`:3000`) | **PASS** — HTTP 200 `{ status: "ok", dialect: "sqlite", timezone: "Africa/Addis_Ababa" }` |
| 2 | Isolated QA Server Startup (`:4997`) | **PASS** — Clean startup, schema migration & idempotent seed |
| 3 | One-Time Super Admin Bootstrap & Lock | **PASS** — First claim created `SUPER_ADMIN` (`201`); second attempt rejected (`403`) |
| 4 | Seeded Geography & 621 Security Settlements | **PASS** — Verified `1` Region, `28` Zones, `258` Woredas, `621` Security-Affected Settlements |
| 5 | RBAC, Read-Only Guards & Geo Scoping | **PASS** — `COMMAND_ROOM_VIEWER` & `AUDITOR` allowed read (`200`), blocked on writes (`403`); `ZONE_COORDINATOR` blocked cross-zone (`403`) |
| 6 | Daily Report Lifecycle & Segregation of Duties | **PASS** — Draft → Submit → Return (`RETURNED`) → Resubmit → Self-approval blocked (`403`) → Approved & locked (`APPROVED`); post-lock edits rejected (`409`) |
| 7 | Executive Dashboard & Geo Filters | **PASS** — Filtered by `regionId/zoneId/woredaId/campaignDayId`: Target `10,000`, `0–59m = 1,250`, `60–120m = 70`, Coverage `12.5%`, `AFP = 1`, `AEFI = 1`, Zero-Dose `10`, Under-Vacc `15`, Teams `10`, Households `350` |
| 8 | Regional Analytics & Incomplete Warnings | **PASS** — Confirmed `dataQualityWarning.hasUnapprovedOrIncompleteData = true` across `257` incomplete woredas before ranking |
| 9 | 5-Screen Command Room Payload | **PASS** — All 5 leadership screens populated with active reporting date, campaign day, and warning flags |
| 10 | 11-Rule Early-Warning Scan, Ack, Resolve & Audit | **PASS** — `89` alerts detected & deduplicated; Acknowledge (`200`), Resolve validation rejecting short notes (`400`), Resolve with note (`200`), and `EARLY_WARNING_RESOLVED` recorded in audit logs |
| 11 | Security Status & Verified GIS Mapping | **PASS** — `0` synthetic GPS markers plotted initially; `621` pending registry rows; verified GPS update (`8.5412, 39.2689`) mapped cleanly (`1` mapped / `620` pending) |
| 12 | 10-Report Structured Export Studio | **PASS** — All `10` report types exported in `XLSX`, `CSV`, and `PDF` (`30 / 30` HTTP `200` valid signatures: `PK`, CSV metadata header, `%PDF-`) |
| 13 | Logical Database Backup & Secret Redaction | **PASS** — Snapshot generated with 64-char SHA-256 checksum; downloaded JSON confirmed zero `password_hash` or `refresh_token_hash` fields |
| 14 | Server Kill & Restart Persistence | **PASS** — Server process terminated (`SIGKILL`) and restarted on same database; approved reports, verified GPS coordinates, operational alerts, and backup records persisted intact |

## 4. Defects Discovered & Fixed During QA
1. **Dashboard Daily Query SQL Parameter Collision (`/server/routes/commandCenter.ts`)**: Removed an unused intermediate query that reused `$2` alongside geographical filter parameters when `regionId`/`zoneId`/`woredaId` filters were applied.
2. **TypeScript Index Signature Narrowing (`/server/routes/commandCenter.ts`)**: Explicitly mapped `zone_id` and `zone_name` in `rankedZones` to resolve `tsc --noEmit` property errors.
3. **ExcelJS Worksheet Tab Sanitization (`/server/routes/exportReports.ts` & `/server/routes/imports.ts`)**: `Surveillance Report (AFP / AEFI)` contained `/` which ExcelJS rejects in worksheet tab names; added character sanitization (`[*?:\\/[\]]`) and async `try/catch` forwarding to Express error middleware so all 30 exports succeed safely.
