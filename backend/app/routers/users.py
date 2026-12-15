import secrets
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.security import (
    hash_password,
    hydrate_user,
    record_audit_log,
    require_permission,
    sha256_hex,
)
from app.db.session import get_db
from app.schemas.schemas import UserCreateRequest, UserUpdateRequest

router = APIRouter(prefix="/users", tags=["Users & RBAC"])


@router.get("/roles")
def list_roles(user=Depends(require_permission("users:read")), db: Session = Depends(get_db)):
    roles = db.execute(text("SELECT id, code, name, description, is_read_only FROM roles ORDER BY id")).mappings().all()
    return {"roles": [dict(r) for r in roles]}


@router.get("")
def list_users(user=Depends(require_permission("users:read")), db: Session = Depends(get_db)):
    rows = db.execute(
        text(
            """
            SELECT u.id, u.username, u.email, u.full_name, u.phone_number,
                   u.is_active, u.must_change_password, u.last_login_at,
                   r.code AS role_code, r.name AS role_name
            FROM users u
            JOIN roles r ON r.id = u.role_id
            ORDER BY u.id DESC
            """
        )
    ).mappings().all()
    return {"users": [dict(r) for r in rows]}


@router.post("", status_code=status.HTTP_201_CREATED)
def create_user(payload: UserCreateRequest, request: Request, actor=Depends(require_permission("users:manage")), db: Session = Depends(get_db)):
    role_id = db.execute(text("SELECT id FROM roles WHERE code = :c"), {"c": payload.role_code}).scalar()
    if not role_id:
        raise HTTPException(status_code=400, detail="Unknown role_code.")
    uid = db.execute(
        text(
            """
            INSERT INTO users (username, email, full_name, phone_number, password_hash, role_id, is_active, must_change_password)
            VALUES (:u, :e, :f, :p, :ph, :rid, 1, :mcp)
            RETURNING id
            """
        ),
        {
            "u": payload.username.strip(),
            "e": payload.email.lower(),
            "f": payload.full_name.strip(),
            "p": payload.phone_number,
            "ph": hash_password(payload.password),
            "rid": role_id,
            "mcp": 1 if payload.must_change_password else 0,
        },
    ).scalar()
    for g in payload.geographical_assignments:
        db.execute(
            text(
                """
                INSERT INTO user_geographical_assignments (
                    user_id, scope_level, region_id, zone_id, woreda_id, settlement_id, is_primary, assigned_by
                ) VALUES (:uid, :sl, :rid, :zid, :wid, :sid, :ip, :ab)
                """
            ),
            {
                "uid": uid,
                "sl": g.scope_level,
                "rid": g.region_id,
                "zid": g.zone_id,
                "wid": g.woreda_id,
                "sid": g.settlement_id,
                "ip": 1 if g.is_primary else 0,
                "ab": actor["id"],
            },
        )
    record_audit_log(db, actor_user_id=actor["id"], actor_username=actor["username"], action="CREATE_USER", entity_type="users", entity_id=uid, request=request)
    db.commit()
    return {"user": hydrate_user(db, uid)}


@router.patch("/{user_id}")
def update_user(user_id: int, payload: UserUpdateRequest, request: Request, actor=Depends(require_permission("users:manage")), db: Session = Depends(get_db)):
    if payload.role_code:
        rid = db.execute(text("SELECT id FROM roles WHERE code = :c"), {"c": payload.role_code}).scalar()
        if not rid:
            raise HTTPException(status_code=400, detail="Unknown role_code.")
        db.execute(text("UPDATE users SET role_id = :rid WHERE id = :uid"), {"rid": rid, "uid": user_id})
    if payload.full_name is not None:
        db.execute(text("UPDATE users SET full_name = :fn WHERE id = :uid"), {"fn": payload.full_name, "uid": user_id})
    if payload.email is not None:
        db.execute(text("UPDATE users SET email = :em WHERE id = :uid"), {"em": payload.email.lower(), "uid": user_id})
    if payload.phone_number is not None:
        db.execute(text("UPDATE users SET phone_number = :ph WHERE id = :uid"), {"ph": payload.phone_number, "uid": user_id})

    if payload.geographical_assignments is not None:
        db.execute(text("DELETE FROM user_geographical_assignments WHERE user_id = :uid"), {"uid": user_id})
        for g in payload.geographical_assignments:
            db.execute(
                text(
                    """
                    INSERT INTO user_geographical_assignments (
                        user_id, scope_level, region_id, zone_id, woreda_id, settlement_id, is_primary, assigned_by
                    ) VALUES (:uid, :sl, :rid, :zid, :wid, :sid, :ip, :ab)
                    """
                ),
                {
                    "uid": user_id,
                    "sl": g.scope_level,
                    "rid": g.region_id,
                    "zid": g.zone_id,
                    "wid": g.woreda_id,
                    "sid": g.settlement_id,
                    "ip": 1 if g.is_primary else 0,
                    "ab": actor["id"],
                },
            )
    record_audit_log(db, actor_user_id=actor["id"], actor_username=actor["username"], action="UPDATE_USER", entity_type="users", entity_id=user_id, request=request)
    db.commit()
    return {"user": hydrate_user(db, user_id)}


@router.post("/{user_id}/activate")
def activate_user(user_id: int, actor=Depends(require_permission("users:manage")), db: Session = Depends(get_db)):
    db.execute(text("UPDATE users SET is_active = 1 WHERE id = :uid"), {"uid": user_id})
    record_audit_log(db, actor_user_id=actor["id"], actor_username=actor["username"], action="ACTIVATE_USER", entity_type="users", entity_id=user_id)
    db.commit()
    return {"message": "User activated."}


@router.post("/{user_id}/deactivate")
def deactivate_user(user_id: int, actor=Depends(require_permission("users:manage")), db: Session = Depends(get_db)):
    if user_id == actor["id"]:
        raise HTTPException(status_code=400, detail="Administrators cannot deactivate themselves.")
    now_iso = datetime.now(timezone.utc).isoformat()
    db.execute(text("UPDATE users SET is_active = 0 WHERE id = :uid"), {"uid": user_id})
    db.execute(text("UPDATE user_sessions SET revoked_at = :now WHERE user_id = :uid AND revoked_at IS NULL"), {"now": now_iso, "uid": user_id})
    record_audit_log(db, actor_user_id=actor["id"], actor_username=actor["username"], action="DEACTIVATE_USER", entity_type="users", entity_id=user_id)
    db.commit()
    return {"message": "User deactivated and active sessions revoked."}


@router.post("/{user_id}/reset-token")
def generate_reset_token(user_id: int, actor=Depends(require_permission("users:manage")), db: Session = Depends(get_db)):
    raw_token = secrets.token_urlsafe(24)
    expires_at = (datetime.now(timezone.utc) + timedelta(hours=4)).isoformat()
    db.execute(
        text("INSERT INTO password_reset_tokens (user_id, token_hash, expires_at, created_by) VALUES (:uid, :th, :exp, :cb)"),
        {"uid": user_id, "th": sha256_hex(raw_token), "exp": expires_at, "cb": actor["id"]},
    )
    record_audit_log(db, actor_user_id=actor["id"], actor_username=actor["username"], action="CREATE_PASSWORD_RESET_TOKEN", entity_type="users", entity_id=user_id)
    db.commit()
    return {"resetToken": raw_token, "expiresAt": expires_at}
