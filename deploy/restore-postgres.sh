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

echo "[INFO] Restoring ${DUMP_FILE} into target PostgreSQL database..."
pg_restore --clean --if-exists --no-owner --no-privileges --dbname="$PG_URI" "$DUMP_FILE"
echo "[OK] Database restore completed successfully."
