#!/usr/bin/env bash
set -euo pipefail

# OHB-PCMS Verified PostgreSQL Restoration Script
# Usage: sudo /opt/ohb-pcms/deploy/restore-postgres.sh /var/backups/ohb-pcms/ohb_pcms_20260415T020000Z.dump

if [[ $# -lt 1 ]]; then
  echo "Usage: $0 <backup_dump_file>" >&2
  exit 1
fi

DUMP_FILE="$1"
ENV_FILE="/etc/ohb-pcms/ohb-pcms.env"

if [[ ! -f "$DUMP_FILE" ]]; then
  echo "[ERROR] Backup file not found: $DUMP_FILE" >&2
  exit 1
fi

if [[ -f "${DUMP_FILE}.sha256" ]]; then
  sha256sum --check "${DUMP_FILE}.sha256"
else
  echo "[WARN] No .sha256 file found beside ${DUMP_FILE}; proceeding without checksum check."
fi

if [[ -f "$ENV_FILE" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

PG_URI="${DATABASE_URL/postgresql+psycopg:\/\//postgresql://}"
BACKUP_DIR="$(dirname "$DUMP_FILE")"
SAFETY_STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
SAFETY_FILE="${BACKUP_DIR}/ohb_pcms_pre_restore_safety_${SAFETY_STAMP}.dump"

echo "[INFO] Creating pre-restore safety snapshot at ${SAFETY_FILE}..."
pg_dump "$PG_URI" --format=custom --compress=9 --no-owner --no-privileges --file="$SAFETY_FILE"
sha256sum "$SAFETY_FILE" > "${SAFETY_FILE}.sha256"

echo "[INFO] Validating archive contents of ${DUMP_FILE}..."
pg_restore --list "$DUMP_FILE" >/dev/null

echo "[INFO] Restoring ${DUMP_FILE} transactionally into target PostgreSQL database..."
if ! pg_restore --clean --if-exists --single-transaction --exit-on-error --no-owner --no-privileges --dbname="$PG_URI" "$DUMP_FILE"; then
  echo "[ERROR] pg_restore failed; rolling back to pre-restore safety snapshot ${SAFETY_FILE}..." >&2
  pg_restore --clean --if-exists --single-transaction --no-owner --no-privileges --dbname="$PG_URI" "$SAFETY_FILE"
  exit 1
fi

echo "[INFO] Verifying essential tables post-restore..."
psql "$PG_URI" -v ON_ERROR_STOP=1 -c "SELECT COUNT(*) AS regions_count FROM regions; SELECT COUNT(*) AS roles_count FROM roles;" >/dev/null

echo "[OK] Database restore and integrity verification completed successfully. Safety snapshot kept at ${SAFETY_FILE}."

