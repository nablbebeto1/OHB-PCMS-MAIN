# OHB-PCMS Administrator Manual

## 1. Initial Setup & Security Governance
- On first startup, open the application and complete **Initial Super Administrator Setup** (`/auth/bootstrap-admin`).
- **No default production passwords** exist in code. Once one Super Administrator exists, bootstrap locks permanently.
- Use **Users & Geo Access** to provision accounts across the 12 official roles and assign scopes (`NATIONAL`, `REGION`, `ZONE`, `WOREDA`, `SETTLEMENT`).
- Deactivating a user revokes active sessions immediately. Password resets issue single-use time-limited reset tokens (`POST /users/:id/reset-token`).

## 2. Campaign & Assumption Configuration
- In **Campaigns & Targets**, configure reporting days (`REGULAR` or `MOP_UP`), lock completed campaign days (`is_locked`), adjust **doses-per-vial** (`nOPV2` default 50, `bOPV` default 20), target divisor days (default 4), `60–120m` inclusion, lost-vial wastage inclusion, and wastage alert threshold (default 15%).
- Manage Woreda and Settlement planned targets directly in the Targets panel.

## 3. Data Imports, Rollbacks & Backups
- In **Reports, Import & Export**, use the 10-step wizard to preview, map columns, inspect validation errors & duplicates, and confirm imports.
- Unapproved imported batches can be rolled back cleanly (`Rollback`); approved/locked reports are protected from rollback.
- Trigger SHA-256 verified logical JSON snapshots anytime from the **Database Backup Snapshots** panel (`backup:manage`), alongside nightly `pg_dump` backups.

## 4. Operational Early-Warning Governance
- Review automated alerts in **Early Warning Alerts** (missing/late reports, low coverage, >110% over-target anomalies, vaccine losses/wastage/discrepancies, inaccessible security settlements, missing team counts, open AFP/AEFI).
- Acknowledge active warnings with coordinator notes and require corrective resolution notes before marking alerts `RESOLVED`.
