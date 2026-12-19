# OHB-PCMS REST API v1 Documentation

Base Prefix: `/api/v1`

## 1. Authentication & Sessions
- `GET /auth/bootstrap-status` — Check whether the initial Super Administrator account needs to be claimed (`needsInitialAdminSetup: true|false`).
- `POST /auth/bootstrap-admin` — One-time creation of the initial Super Administrator (locked permanently once a `SUPER_ADMIN` exists).
- `POST /auth/login` — Authenticates username/email (`identifier`, or `username`/`email` aliases) + password; returns short-lived JWT `accessToken` in JSON body and sets `HttpOnly` refresh cookie (`ohb_refresh`).
- `POST /auth/refresh` — Issues a new JWT `accessToken` using the `HttpOnly` refresh cookie (with origin / `X-Requested-With: OHB-PCMS` verification).
- `POST /auth/logout` — Revokes the active session JTI and clears the refresh cookie.
- `GET /auth/me` — Returns authenticated user profile, 12-role metadata, permission codes, and geographical assignments.
- `POST /auth/change-password` — Updates password for the signed-in user.
- `POST /auth/reset-password-with-token` — Consumes an administrator-issued single-use reset token and revokes all active sessions.
- `GET /auth/sessions` & `POST /auth/sessions/:id/revoke` — Lists and revokes user sessions.

## 2. Users, Roles & Geographical Scope (`Zone / Town / City -> Administration -> Woreda`)
- `GET /users/roles` — Lists all 12 system roles (`SUPER_ADMIN`, `REGIONAL_ADMIN`, `REGIONAL_COORDINATOR`, `ZONE_COORDINATOR`, `WOREDA_ADMIN`, `DATA_ENTRY_OFFICER`, `VACCINE_LOGISTICS_OFFICER`, `SURVEILLANCE_OFFICER`, `SECURITY_MONITORING_OFFICER`, `SOCIAL_MOBILIZATION_OFFICER`, `COMMAND_ROOM_VIEWER`, `AUDITOR`).
- `GET /users`, `POST /users`, `PUT /users/:id`, `DELETE /users/:id` — Manages users and multi-level geographical assignments.
- `PATCH /users/:id/status` — Activates or deactivates accounts (deactivation revokes all active sessions immediately).
- `POST /users/:id/password-reset-token` — Issues a time-limited, single-use password reset token.

## 3. Geography & Campaigns
- `GET /geography/regions`, `/zones`, `/woredas`, `/settlements` — Strictly filtered to the signed-in user's geographical assignments.
- `PATCH /geography/settlements/:id/coordinates` — Stores field-verified GPS latitude/longitude (`coords_verified = true`).
- `GET /campaigns`, `POST /campaigns`, `POST /campaigns/:id/days`, `PATCH /campaigns/:id` — Multi-campaign management, configurable reporting days, doses-per-vial assumptions (`nOPV2` / `bOPV`), and formula toggles.
- `GET /campaigns/:id/targets`, `PUT /campaigns/:id/targets` — Scoped Woreda & Settlement campaign targets.

## 4. Daily Administrative Reporting & Workflow
- `GET /reports` — Scoped daily administrative reports with computed age-cohort totals, daily target (`total_planned_target / target_divisor_days`), and wastage metrics.
- `GET /reports/summary` — Cumulative Woreda summary across all campaign days.
- `POST /reports` — Creates or updates a `DRAFT` / `RETURNED` daily report across all 44 original CSV indicators.
- `POST /reports/:id/submit` — Freezes an immutable submission snapshot (`report_submissions`) and transitions report to `SUBMITTED`.
- `POST /reports/:id/approve` — Approves & locks report (`is_locked = true`). **Enforces segregation of duties (`approved_by <> submitted_by`)**.
- `POST /reports/:id/reject` — Returns report to submitter with mandatory rejection reason.
- `POST /reports/:id/correction-requests` & `POST /reports/correction-requests/:reqId/resolve` — Formal post-approval correction workflow incrementing `version_number`.

## 5. Vaccines, Security Areas, Surveillance, Zero-Dose, Teams & Social Mobilization
- `GET /vaccines/summary`, `POST /vaccines/transactions` — nOPV2/bOPV inventory summary, discrepancy flags, and immutable vial transaction ledger.
- `GET /security-areas`, `PATCH /security-areas/:id`, `POST /security-areas` — All 621 settlements from the `Security Affected Areas` worksheet (auto-repairing Arsi S.N 526–621 shift), 5 accessibility statuses, unreached population, and remarks.
- `GET /surveillance`, `POST /surveillance`, `PATCH /surveillance/:id` — AFP & AEFI alert monitoring; individual `sensitive_case_details` masked unless user holds `surveillance:sensitive_read`.
- `GET /zero-dose`, `POST /zero-dose` — Zero-dose & under-vaccinated tracking with `unique_child_code` deduplication (`409 Conflict` on duplicate across campaign days).
- `GET /teams-socmob` — Vaccination teams deployed/expected/reported/missing + daily/cumulative household IPC metrics.

## 6. 10-Step Import Wizard & 10 Structured Reports
- `POST /imports/upload`, `POST /imports/:batchId/validate`, `POST /imports/:batchId/confirm`, `GET /imports/history`, `POST /imports/:batchId/rollback`
- `GET /imports/export-catalog` — Lists all 10 official report templates.
- `GET /imports/export?reportType=...&format=xlsx|csv|pdf&campaignId=1&zoneId=&woredaId=&campaignDayId=` — Generates scoped structured exports across all 10 report types: `daily_admin`, `campaign_cumulative`, `regional_performance`, `zone_performance`, `woreda_performance`, `vaccine_accountability`, `security_affected_areas`, `surveillance`, `social_mobilization`, and `reporting_compliance`.

## 7. Command Center, Regional Analytics, Early Warnings, GIS & Backups
- `GET /admin/dashboard?campaignId=1&regionId=&zoneId=&woredaId=&campaignDayId=` — Real-time executive KPIs across targets, 0–59m & 60–120m vaccination, daily vs cumulative, age-group & prior-dose splits, nOPV2 & bOPV stock/wastage, AFP/AEFI alerts, zero-dose/under-vaccinated, teams, social mobilization, security settlements, and reporting compliance.
- `GET /admin/analytics?campaignId=1&regionId=&zoneId=` — Regional comparison, Zone rankings, Woreda rankings, underperforming areas, age distribution, daily trends, and mandatory incomplete/unapproved data warnings.
- `GET /admin/command-room?campaignId=1` — Unified payload powering the 5 auto-rotating full-screen Command Room displays.
- `GET /admin/early-warnings?campaignId=1&scan=true|false&status=&severity=&category=` — Runs/reads automated operational alert detection across 11 campaign health rules.
- `POST /admin/early-warnings/scan` — Triggers manual live alert evaluation (`alert:manage`).
- `POST /admin/early-warnings/:id/acknowledge` & `POST /admin/early-warnings/:id/resolve` — Scoped alert acknowledgement & resolution with mandatory resolution notes and audit logging.
- `GET /admin/gis-monitoring?campaignId=1&zoneId=` — Returns Leaflet map points strictly for settlements with `coords_verified = true`, plus unmapped settlements awaiting verified field GPS coordinates.
- `GET /admin/backups`, `POST /admin/backups/snapshot`, `GET /admin/backups/:id/download` — Authorized (`backup:manage`) SHA-256 verified logical snapshots excluding credential hashes.

