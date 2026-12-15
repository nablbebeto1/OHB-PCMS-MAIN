from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Cookie, Depends, HTTPException, Request, Response, status
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.security import (
    create_access_token,
    create_refresh_token,
    decode_token,
    generate_token_id,
    get_current_user,
    hash_password,
    hydrate_user,
    record_audit_log,
    sha256_hex,
    verify_password,
)
from app.db.session import get_db
from app.schemas.schemas import (
    BootstrapAdminRequest,
    ChangePasswordRequest,
    LoginRequest,
    ResetPasswordTokenRequest,
)

router = APIRouter(prefix="/auth", tags=["Authentication"])


@router.get("/bootstrap-status")
def bootstrap_status(db: Session = Depends(get_db)):
    count = db.execute(text("SELECT COUNT(*) FROM users")).scalar() or 0
    return {"requiresBootstrap": count == 0}


@router.post("/bootstrap-admin", status_code=status.HTTP_201_CREATED)
def bootstrap_admin(payload: BootstrapAdminRequest, request: Request, db: Session = Depends(get_db)):
    count = db.execute(text("SELECT COUNT(*) FROM users")).scalar() or 0
    if count > 0:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Initial administrator has already been configured.")
    super_role_id = db.execute(text("SELECT id FROM roles WHERE code = 'SUPER_ADMIN'")).scalar()
    if not super_role_id:
        raise HTTPException(status_code=500, detail="SUPER_ADMIN role not initialized.")

    uid = db.execute(
        text(
            """
            INSERT INTO users (username, email, full_name, phone_number, password_hash, role_id, is_active, must_change_password)
            VALUES (:uname, :email, :fname, :phone, :phash, :rid, 1, 0)
            RETURNING id
            """
        ),
        {
            "uname": payload.username.strip(),
            "email": payload.email.lower(),
            "fname": payload.full_name.strip(),
            "phone": payload.phone_number,
            "phash": hash_password(payload.password),
            "rid": super_role_id,
        },
    ).scalar()

    db.execute(
        text("INSERT INTO user_geographical_assignments (user_id, scope_level, is_primary, assigned_by) VALUES (:uid, 'NATIONAL', 1, :uid)"),
        {"uid": uid},
    )
    record_audit_log(
        db,
        actor_user_id=uid,
        actor_username=payload.username.strip(),
        action="BOOTSTRAP_SUPER_ADMIN",
        entity_type="users",
        entity_id=uid,
        request=request,
    )
    db.commit()
    return {"message": "Initial Super Administrator created successfully.", "userId": uid}


@router.post("/login")
def login(payload: LoginRequest, request: Request, response: Response, db: Session = Depends(get_db)):
    user_row = db.execute(
        text("SELECT id, username, password_hash, is_active FROM users WHERE LOWER(username) = LOWER(:u) OR LOWER(email) = LOWER(:u)"),
        {"u": payload.username.strip()},
    ).mappings().first()

    if not user_row or not verify_password(payload.password, user_row["password_hash"]):
        record_audit_log(
            db,
            actor_user_id=None,
            actor_username=payload.username.strip(),
            action="LOGIN_FAILED",
            entity_type="auth",
            request=request,
        )
        db.commit()
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid credentials.")

    if not user_row["is_active"]:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Account deactivated.")

    uid = int(user_row["id"])
    user = hydrate_user(db, uid)
    jti = generate_token_id()
    refresh_token = create_refresh_token(uid, jti)
    expires_at = (datetime.now(timezone.utc) + timedelta(days=get_settings().REFRESH_TOKEN_EXPIRE_DAYS)).isoformat()

    db.execute(
        text(
            """
            INSERT INTO user_sessions (user_id, jti, refresh_token_hash, ip_address, user_agent, expires_at)
            VALUES (:uid, :jti, :rhash, :ip, :ua, :exp)
            """
        ),
        {
            "uid": uid,
            "jti": jti,
            "rhash": sha256_hex(refresh_token),
            "ip": request.client.host if request.client else None,
            "ua": request.headers.get("user-agent"),
            "exp": expires_at,
        },
    )
    db.execute(text("UPDATE users SET last_login_at = :now WHERE id = :uid"), {"now": datetime.now(timezone.utc).isoformat(), "uid": uid})
    record_audit_log(db, actor_user_id=uid, actor_username=user["username"], action="LOGIN_SUCCESS", entity_type="users", entity_id=uid, request=request)
    db.commit()

    access_token = create_access_token({"sub": str(uid), "jti": jti, "role": user["role_code"]})
    response.set_cookie(
        key="ohb_refresh_token",
        value=refresh_token,
        httponly=True,
        samesite="lax",
        secure=get_settings().is_production,
        max_age=get_settings().REFRESH_TOKEN_EXPIRE_DAYS * 86400,
    )
    return {"accessToken": access_token, "user": user}


@router.post("/refresh")
def refresh_session(request: Request, ohb_refresh_token: Optional[str] = Cookie(default=None), db: Session = Depends(get_db)):
    if not ohb_refresh_token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Refresh cookie missing.")
    try:
        payload = decode_token(ohb_refresh_token)
    except Exception:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid refresh token.")

    jti = payload.get("jti")
    sub = payload.get("sub")
    sess = db.execute(
        text("SELECT id, refresh_token_hash, revoked_at FROM user_sessions WHERE jti = :jti AND user_id = :uid"),
        {"jti": jti, "uid": int(sub)},
    ).mappings().first()
    if not sess or sess["revoked_at"] or sess["refresh_token_hash"] != sha256_hex(ohb_refresh_token):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Session expired or revoked.")

    user = hydrate_user(db, int(sub))
    if not user:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="User inactive.")
    access_token = create_access_token({"sub": str(user["id"]), "jti": jti, "role": user["role_code"]})
    return {"accessToken": access_token, "user": user}


@router.post("/logout")
def logout(response: Response, user=Depends(get_current_user), db: Session = Depends(get_db)):
    db.execute(
        text("UPDATE user_sessions SET revoked_at = :now WHERE jti = :jti"),
        {"now": datetime.now(timezone.utc).isoformat(), "jti": user["jti"]},
    )
    record_audit_log(db, actor_user_id=user["id"], actor_username=user["username"], action="LOGOUT", entity_type="user_sessions")
    db.commit()
    response.delete_cookie("ohb_refresh_token")
    return {"message": "Logged out."}


@router.get("/me")
def me(user=Depends(get_current_user)):
    return {"user": user}


@router.post("/change-password")
def change_password(payload: ChangePasswordRequest, user=Depends(get_current_user), db: Session = Depends(get_db)):
    row = db.execute(text("SELECT password_hash FROM users WHERE id = :uid"), {"uid": user["id"]}).mappings().first()
    if not row or not verify_password(payload.current_password, row["password_hash"]):
        raise HTTPException(status_code=400, detail="Current password incorrect.")
    db.execute(
        text("UPDATE users SET password_hash = :ph, must_change_password = 0 WHERE id = :uid"),
        {"ph": hash_password(payload.new_password), "uid": user["id"]},
    )
    record_audit_log(db, actor_user_id=user["id"], actor_username=user["username"], action="CHANGE_PASSWORD", entity_type="users", entity_id=user["id"])
    db.commit()
    return {"message": "Password updated."}


@router.post("/reset-password-with-token")
def reset_password_with_token(payload: ResetPasswordTokenRequest, db: Session = Depends(get_db)):
    thash = sha256_hex(payload.token)
    tok = db.execute(
        text("SELECT id, user_id, expires_at, used_at FROM password_reset_tokens WHERE token_hash = :th"),
        {"th": thash},
    ).mappings().first()
    if not tok or tok["used_at"] or tok["expires_at"] < datetime.now(timezone.utc).isoformat():
        raise HTTPException(status_code=400, detail="Invalid or expired password reset token.")
    now_iso = datetime.now(timezone.utc).isoformat()
    db.execute(text("UPDATE users SET password_hash = :ph, must_change_password = 0 WHERE id = :uid"), {"ph": hash_password(payload.new_password), "uid": tok["user_id"]})
    db.execute(text("UPDATE password_reset_tokens SET used_at = :now WHERE id = :tid"), {"now": now_iso, "tid": tok["id"]})
    db.execute(text("UPDATE user_sessions SET revoked_at = :now WHERE user_id = :uid AND revoked_at IS NULL"), {"now": now_iso, "uid": tok["user_id"]})
    db.commit()
    return {"message": "Password reset complete. All active sessions revoked."}


@router.get("/sessions")
def list_sessions(user=Depends(get_current_user), db: Session = Depends(get_db)):
    rows = db.execute(
        text("SELECT id, jti, ip_address, user_agent, created_at, expires_at, revoked_at FROM user_sessions WHERE user_id = :uid ORDER BY created_at DESC LIMIT 30"),
        {"uid": user["id"]},
    ).mappings().all()
    return {"sessions": [dict(r) for r in rows]}


@router.post("/sessions/{session_id}/revoke")
def revoke_session(session_id: int, user=Depends(get_current_user), db: Session = Depends(get_db)):
    db.execute(
        text("UPDATE user_sessions SET revoked_at = :now WHERE id = :sid AND user_id = :uid"),
        {"now": datetime.now(timezone.utc).isoformat(), "sid": session_id, "uid": user["id"]},
    )
    db.commit()
    return {"message": "Session revoked."}
