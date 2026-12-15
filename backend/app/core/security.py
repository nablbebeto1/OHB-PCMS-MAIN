import hashlib
import json
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

import jwt
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from passlib.context import CryptContext
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.db.session import get_db

pwd_context = CryptContext(schemes=["argon2"], deprecated="auto")
bearer_scheme = HTTPBearer(auto_error=False)


def hash_password(password: str) -> str:
    return pwd_context.hash(password)


def verify_password(password: str, stored_hash: str) -> bool:
    return pwd_context.verify(password, stored_hash)


def sha256_hex(value: str | bytes) -> str:
    data = value.encode("utf-8") if isinstance(value, str) else value
    return hashlib.sha256(data).hexdigest()


def generate_token_id() -> str:
    return secrets.token_hex(16)


def create_access_token(payload: Dict[str, Any]) -> str:
    settings = get_settings()
    exp = datetime.now(timezone.utc) + timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES)
    to_encode = {**payload, "exp": exp, "iat": datetime.now(timezone.utc)}
    return jwt.encode(to_encode, settings.effective_secret_key, algorithm=settings.JWT_ALGORITHM)


def create_refresh_token(user_id: int, jti: str) -> str:
    settings = get_settings()
    exp = datetime.now(timezone.utc) + timedelta(days=settings.REFRESH_TOKEN_EXPIRE_DAYS)
    to_encode = {"sub": str(user_id), "jti": jti, "type": "refresh", "exp": exp}
    return jwt.encode(to_encode, settings.effective_secret_key, algorithm=settings.JWT_ALGORITHM)


def decode_token(token: str) -> Dict[str, Any]:
    settings = get_settings()
    return jwt.decode(token, settings.effective_secret_key, algorithms=[settings.JWT_ALGORITHM])


def hydrate_user(db: Session, user_id: int) -> Optional[Dict[str, Any]]:
    row = db.execute(
        text(
            """
            SELECT u.id, u.username, u.email, u.full_name, u.phone_number,
                   u.role_id, u.is_active, u.must_change_password, u.last_login_at,
                   r.code AS role_code, r.name AS role_name, r.is_read_only
            FROM users u
            JOIN roles r ON r.id = u.role_id
            WHERE u.id = :uid
            """
        ),
        {"uid": user_id},
    ).mappings().first()
    if not row or not row["is_active"]:
        return None

    perm_rows = db.execute(
        text(
            """
            SELECT p.code
            FROM role_permissions rp
            JOIN permissions p ON p.id = rp.permission_id
            WHERE rp.role_id = :rid
            ORDER BY p.code
            """
        ),
        {"rid": row["role_id"]},
    ).fetchall()

    geo_rows = db.execute(
        text(
            """
            SELECT uga.id, uga.scope_level, uga.region_id, uga.zone_id, uga.woreda_id,
                   uga.settlement_id, uga.is_primary,
                   reg.name AS region_name, z.name AS zone_name,
                   w.name AS woreda_name, s.name AS settlement_name
            FROM user_geographical_assignments uga
            LEFT JOIN regions reg ON reg.id = uga.region_id
            LEFT JOIN zones z ON z.id = uga.zone_id
            LEFT JOIN woredas w ON w.id = uga.woreda_id
            LEFT JOIN settlements s ON s.id = uga.settlement_id
            WHERE uga.user_id = :uid
            ORDER BY uga.is_primary DESC, uga.id ASC
            """
        ),
        {"uid": user_id},
    ).mappings().all()

    return {
        "id": int(row["id"]),
        "username": row["username"],
        "email": row["email"],
        "full_name": row["full_name"],
        "phone_number": row["phone_number"],
        "role_id": int(row["role_id"]),
        "role_code": row["role_code"],
        "role_name": row["role_name"],
        "is_read_only": bool(row["is_read_only"]),
        "is_active": bool(row["is_active"]),
        "must_change_password": bool(row["must_change_password"]),
        "last_login_at": row["last_login_at"],
        "permissions": [p[0] for p in perm_rows],
        "geographical_assignments": [dict(g) for g in geo_rows],
    }


def get_current_user(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    if not credentials or credentials.scheme.lower() != "bearer":
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Authentication required.")
    try:
        payload = decode_token(credentials.credentials)
    except Exception:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or expired access token.")

    jti = payload.get("jti")
    sub = payload.get("sub")
    if not jti or not sub:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Malformed token payload.")

    sess = db.execute(
        text("SELECT id, revoked_at, expires_at FROM user_sessions WHERE jti = :jti"),
        {"jti": jti},
    ).mappings().first()
    if not sess or sess["revoked_at"]:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Session revoked or expired.")

    user = hydrate_user(db, int(sub))
    if not user:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="User inactive or not found.")
    user["jti"] = jti
    return user


def require_permission(perm: str):
    def dependency(request: Request, user: Dict[str, Any] = Depends(get_current_user)) -> Dict[str, Any]:
        if user["is_read_only"] and request.method in ("POST", "PUT", "PATCH", "DELETE"):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Read-only role cannot perform write operations.")
        if perm not in user["permissions"]:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=f"Missing required permission: {perm}")
        return user

    return dependency


def has_global_geo_scope(user: Dict[str, Any]) -> bool:
    if user["role_code"] in ("SUPER_ADMIN", "REGIONAL_NATIONAL_ADMIN", "COMMAND_ROOM_VIEWER", "AUDITOR"):
        return True
    return any(g["scope_level"] in ("NATIONAL", "REGION") for g in user["geographical_assignments"])


def build_woreda_scope_sql(user: Dict[str, Any], woreda_alias: str = "w", zone_alias: str = "z", settlement_alias: Optional[str] = None) -> tuple[str, Dict[str, Any]]:
    if has_global_geo_scope(user):
        return "1=1", {}

    clauses: List[str] = []
    params: Dict[str, Any] = {}
    for idx, g in enumerate(user["geographical_assignments"]):
        if g["scope_level"] == "ZONE" and g["zone_id"] is not None:
            key = f"scope_zone_{idx}"
            clauses.append(f"{zone_alias}.id = :{key}")
            params[key] = g["zone_id"]
        elif g["scope_level"] == "WOREDA" and g["woreda_id"] is not None:
            key = f"scope_woreda_{idx}"
            clauses.append(f"{woreda_alias}.id = :{key}")
            params[key] = g["woreda_id"]
        elif g["scope_level"] == "SETTLEMENT" and g["settlement_id"] is not None:
            key = f"scope_sett_{idx}"
            if settlement_alias:
                clauses.append(f"{settlement_alias}.id = :{key}")
                params[key] = g["settlement_id"]
            elif g["woreda_id"] is not None:
                clauses.append(f"{woreda_alias}.id = :{key}")
                params[key] = g["woreda_id"]

    if not clauses:
        return "1=0", {}
    return "(" + " OR ".join(clauses) + ")", params


def can_access_woreda(db: Session, user: Dict[str, Any], woreda_id: int) -> bool:
    if has_global_geo_scope(user):
        return True
    row = db.execute(
        text("SELECT w.id, w.zone_id FROM woredas w WHERE w.id = :wid"),
        {"wid": woreda_id},
    ).mappings().first()
    if not row:
        return False
    for g in user["geographical_assignments"]:
        if g["scope_level"] == "ZONE" and g["zone_id"] == row["zone_id"]:
            return True
        if g["scope_level"] in ("WOREDA", "SETTLEMENT") and g["woreda_id"] == row["id"]:
            return True
    return False


def record_audit_log(
    db: Session,
    *,
    actor_user_id: Optional[int],
    actor_username: Optional[str],
    action: str,
    entity_type: str,
    entity_id: Optional[int] = None,
    before_state: Any = None,
    after_state: Any = None,
    request: Optional[Request] = None,
) -> None:
    if not get_settings().ENABLE_AUDIT_LOG:
        return
    ip = request.client.host if request and request.client else None
    ua = request.headers.get("user-agent") if request else None
    db.execute(
        text(
            """
            INSERT INTO audit_logs (
                actor_user_id, actor_username, action, entity_type, entity_id,
                before_state_json, after_state_json, ip_address, user_agent
            ) VALUES (
                :uid, :uname, :action, :etype, :eid, :before_j, :after_j, :ip, :ua
            )
            """
        ),
        {
            "uid": actor_user_id,
            "uname": actor_username,
            "action": action,
            "etype": entity_type,
            "eid": entity_id,
            "before_j": json.dumps(before_state) if before_state is not None else None,
            "after_j": json.dumps(after_state) if after_state is not None else None,
            "ip": ip,
            "ua": ua,
        },
    )
