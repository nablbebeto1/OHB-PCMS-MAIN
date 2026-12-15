#!/usr/bin/env bash
set -euo pipefail

# OHB-PCMS Automated PostgreSQL Physical Backup Script
# Usage: sudo /opt/ohb-pcms/deploy/backup-postgres.sh

ENV_FILE="/etc/ohb-pcms/ohb-pcms.env"
BACKUP_DIR="/var/backups/ohb-pcms"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-30}"

if [[ -f "$ENV_FILE" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

if [[ -z "${DATABASE_URL:-}" ]]; then
  echo "[ERROR] DATABASE_URL is not configured." >&2
  exit 1
fi

# Convert SQLAlchemy driver URL (postgresql+psycopg://) to standard libpq URI
PG_URI="${DATABASE_URL/postgresql+psycopg:\/\//postgresql://}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_FILE="${BACKUP_DIR}/ohb_pcms_${STAMP}.dump"

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

pg_dump "$PG_URI" --format=custom --compress=9 --no-owner --no-privileges --file="$OUT_FILE"
sha256sum "$OUT_FILE" > "${OUT_FILE}.sha256"
chmod 600 "$OUT_FILE" "${OUT_FILE}.sha256"

# Prune backups older than retention policy
find "$BACKUP_DIR" -type f \( -name "ohb_pcms_*.dump" -o -name "ohb_pcms_*.dump.sha256" \) -mtime "+${RETENTION_DAYS}" -delete

echo "{\"event\":\"pg_backup_completed\",\"file\":\"${OUT_FILE}\",\"timestamp\":\"${STAMP}\"}"
