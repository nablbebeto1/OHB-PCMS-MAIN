"""Pre-flight database connectivity check before running Alembic migrations."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.db.session import verify_database_connectivity


def main() -> int:
    ok, message = verify_database_connectivity()
    print(message)
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
