import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

os.environ.setdefault("DATABASE_URL", "sqlite:///./test_ohb_pcms.db")
os.environ.setdefault("ENVIRONMENT", "development")

from fastapi.testclient import TestClient
from app.main import app


def test_health_and_bootstrap_flow():
    with TestClient(app) as client:
        r = client.get("/api/v1/health")
        assert r.status_code == 200
        assert r.json()["status"] == "ok"

        b = client.get("/api/v1/auth/bootstrap-status")
        assert b.status_code == 200
        if b.json()["requiresBootstrap"]:
            res = client.post(
                "/api/v1/auth/bootstrap-admin",
                json={
                    "username": "test_superadmin",
                    "email": "super@ohb.gov.et",
                    "full_name": "OHB Test Super Admin",
                    "password": "StrongOHB#Password2026!",
                },
            )
            assert res.status_code == 201
            # Second bootstrap must be blocked
            res2 = client.post(
                "/api/v1/auth/bootstrap-admin",
                json={
                    "username": "attacker",
                    "email": "attacker@example.com",
                    "full_name": "Attacker",
                    "password": "StrongOHB#Password2026!",
                },
            )
            assert res2.status_code == 403
