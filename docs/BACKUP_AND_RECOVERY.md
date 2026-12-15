# OHB-PCMS Backup and Disaster Recovery Guide

## 1. Automated Physical PostgreSQL Backups
- **Script**: `/deploy/backup-postgres.sh`
- **Schedule**: `/deploy/ohb-pcms-backup.timer` runs daily at `02:00:00` (`Africa/Addis_Ababa`).
- **Format**: Compressed custom-format dump (`pg_dump --format=custom --compress=9`) saved to `/var/backups/ohb-pcms/ohb_pcms_<UTC>.dump` alongside `.sha256` integrity checksums.
- **Retention**: Automatically prunes backups older than `BACKUP_RETENTION_DAYS` (default 30 days). Copy `/var/backups/ohb-pcms` off-server nightly via encrypted `rsync`/`rclone` to OHB archival storage.

## 2. Logical Application Snapshots (UI / API)
- Authorized `SUPER_ADMIN` and `REGIONAL_ADMIN` users can trigger on-demand logical JSON snapshots via **Reports, Import & Export -> Create Backup Snapshot** (`POST /api/v1/admin/backups/snapshot`).
- Logical snapshots verify SHA-256 integrity, log `DATABASE_BACKUP_CREATED` to `audit_logs`, and **deliberately exclude password hashes and active session tokens**.

## 3. Verified Restoration Procedure
1. Stop the API service to prevent concurrent writes:
   ```bash
   sudo systemctl stop ohb-pcms
   ```
2. Verify checksum and restore using `/deploy/restore-postgres.sh`:
   ```bash
   sudo /opt/ohb-pcms/deploy/restore-postgres.sh /var/backups/ohb-pcms/ohb_pcms_YYYYMMDDTHHMMSSZ.dump
   ```
3. Run schema verification & restart:
   ```bash
   cd /opt/ohb-pcms/backend && /opt/ohb-pcms/venv/bin/alembic upgrade head
   sudo systemctl start ohb-pcms
   curl -sS https://polio.ohb.gov.et/api/v1/health
   ```
