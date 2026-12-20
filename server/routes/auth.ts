import crypto from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import type { DbClient } from '../db/client.ts';
import { createAuthMiddleware, recordAuditLog } from '../middleware/auth.ts';
import {
  hashPassword,
  sha256Hex,
  signAccessToken,
  signRefreshToken,
  verifyJwtToken,
  verifyPassword,
  type RefreshTokenPayload,
} from '../utils/security.ts';
import { sendEmailNotification } from '../services/emailService.ts';
import { getVisibleSettingsForRole } from '../services/brandingService.ts';

function parseCookies(cookieHeader?: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      result[k] = decodeURIComponent(v);
    }
  }
  return result;
}

function isHttpsRequest(req: Request): boolean {
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  const origin = String(req.headers.origin || '').toLowerCase();
  return Boolean(
    req.secure ||
      forwardedProto.split(',')[0].trim() === 'https' ||
      origin.startsWith('https://')
  );
}

function setRefreshCookie(req: Request, res: Response, token: string): void {
  const maxAge = 7 * 24 * 60 * 60;
  const attrs = isHttpsRequest(req)
    ? 'HttpOnly; Secure; SameSite=None; Partitioned'
    : 'HttpOnly; SameSite=Lax';
  res.setHeader(
    'Set-Cookie',
    `ohb_refresh=${encodeURIComponent(token)}; Path=/api; Max-Age=${maxAge}; ${attrs}`
  );
}

function clearRefreshCookie(req: Request, res: Response): void {
  const attrs = isHttpsRequest(req)
    ? 'HttpOnly; Secure; SameSite=None; Partitioned'
    : 'HttpOnly; SameSite=Lax';
  res.setHeader(
    'Set-Cookie',
    `ohb_refresh=; Path=/api; Max-Age=0; ${attrs}`
  );
}

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>
): express.RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

function verifyTrustedOrigin(req: Request): boolean {
  const customHeader = String(req.headers['x-requested-with'] || '').trim();
  if (customHeader.toUpperCase() === 'OHB-PCMS') return true;
  const origin = req.headers.origin;
  const host = (req.headers['x-forwarded-host'] || req.headers.host || '').toString().split(',')[0].trim();
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function createAuthRouter(db: DbClient) {
  const router = express.Router();
  const requireAuth = createAuthMiddleware(db);

  async function buildSessionResponse(userId: number, req: Request, res: Response) {
    const user = await db.queryOne<{
      id: number;
      username: string;
      email: string;
      full_name: string;
      phone_number: string | null;
      role_id: number;
      role_code: string;
      role_name: string;
      is_read_only: number;
      must_change_password: number;
    }>(
      `SELECT u.id, u.username, u.email, u.full_name, u.phone_number, u.role_id,
              u.must_change_password, r.code AS role_code, r.name AS role_name, r.is_read_only
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.id = $1`,
      [userId]
    );

    if (!user) {
      throw new Error('User not found during session creation');
    }

    const perms = await db.query<{ code: string }>(
      `SELECT p.code FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = $1`,
      [user.role_id]
    );
    const assignments = await db.query<{
      id: number;
      scope_level: string;
      region_id: number | null;
      zone_id: number | null;
      woreda_id: number | null;
      settlement_id: number | null;
      zone_town_city: string | null;
      administration: string | null;
      administrative_unit_id: number | null;
      administration_full_name: string | null;
      region_name: string | null;
      zone_name: string | null;
      woreda_name: string | null;
      settlement_name: string | null;
    }>(
      `SELECT uga.id, uga.scope_level, uga.region_id, uga.zone_id, uga.woreda_id, uga.settlement_id,
              COALESCE(uga.zone_town_city, asu.zone_town_city, zn.name) AS zone_town_city,
              COALESCE(uga.administration, asu.administration) AS administration,
              uga.administrative_unit_id,
              asu.administration_full_name,
              COALESCE(rg.name, 'Oromia') AS region_name,
              COALESCE(uga.zone_town_city, asu.zone_town_city, zn.name) AS zone_name,
              COALESCE(asu.woreda_name, wr.name) AS woreda_name,
              st.name AS settlement_name
       FROM user_geographical_assignments uga
       LEFT JOIN regions rg ON rg.id = uga.region_id
       LEFT JOIN zones zn ON zn.id = uga.zone_id
       LEFT JOIN woredas wr ON wr.id = uga.woreda_id
       LEFT JOIN settlements st ON st.id = uga.settlement_id
       LEFT JOIN administrative_structure_units asu ON asu.id = uga.administrative_unit_id
       WHERE uga.user_id = $1`,
      [user.id]
    );

    const jti = crypto.randomUUID();
    const accessToken = signAccessToken(user.id, user.username, user.role_code, jti);
    const refreshToken = signRefreshToken(user.id, jti);
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

    await db.execute(
      `INSERT INTO user_sessions (user_id, jti, refresh_token_hash, ip_address, user_agent, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        user.id,
        jti,
        sha256Hex(refreshToken),
        req.ip || req.socket?.remoteAddress || null,
        req.headers['user-agent'] || null,
        expiresAt,
      ]
    );

    await db.execute(`UPDATE users SET last_login_at = $1 WHERE id = $2`, [new Date().toISOString(), user.id]);
    setRefreshCookie(req, res, refreshToken);

    const visibleSettings = await getVisibleSettingsForRole(db, user.role_code);

    return {
      accessToken,
      tokenType: 'Bearer',
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        fullName: user.full_name,
        phoneNumber: user.phone_number,
        roleCode: user.role_code,
        roleName: user.role_name,
        isReadOnly: Boolean(user.is_read_only),
        mustChangePassword: Boolean(user.must_change_password),
        permissions: perms.map((p) => p.code),
        visibleSettings,
        assignments,
      },
    };
  }

  // Check whether initial Super Administrator setup is required
  router.get('/bootstrap-status', asyncHandler(async (_req: Request, res: Response) => {
    const existingAdmin = await db.queryOne<{ id: number }>(
      `SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id WHERE r.code = 'SUPER_ADMIN'`
    );
    res.json({ needsInitialAdminSetup: !existingAdmin });
  }));

  // One-time Initial Super Administrator claim (locks immediately once claimed)
  router.post('/bootstrap-admin', asyncHandler(async (req: Request, res: Response) => {
    const existingAdmin = await db.queryOne<{ id: number }>(
      `SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id WHERE r.code = 'SUPER_ADMIN'`
    );
    if (existingAdmin) {
      res.status(403).json({ detail: 'Initial Super Administrator has already been configured.' });
      return;
    }

    const { username, email, fullName, password } = req.body ?? {};
    if (!username || !email || !fullName || !password || String(password).length < 10) {
      res.status(400).json({ detail: 'Username, email, full name, and a password of at least 10 characters are required.' });
      return;
    }

    const superRole = await db.queryOne<{ id: number }>(`SELECT id FROM roles WHERE code = 'SUPER_ADMIN'`);
    if (!superRole) {
      res.status(500).json({ detail: 'SUPER_ADMIN role not initialized.' });
      return;
    }

    const userId = await db.transaction(async (tx) => {
      const id = await tx.insertReturningId(
        `INSERT INTO users (username, email, full_name, password_hash, role_id, is_active)
         VALUES ($1, $2, $3, $4, $5, 1)`,
        [String(username).trim(), String(email).trim().toLowerCase(), String(fullName).trim(), hashPassword(String(password)), superRole.id]
      );
      await tx.execute(
        `INSERT INTO user_geographical_assignments (user_id, scope_level, is_primary) VALUES ($1, 'NATIONAL', 1)`,
        [id]
      );
      return id;
    });

    const sessionPayload = await buildSessionResponse(userId, req, res);
    await recordAuditLog(db, {
      actorUserId: userId,
      actorUsername: String(username).trim(),
      action: 'BOOTSTRAP_SUPER_ADMIN',
      entityType: 'users',
      entityId: userId,
      afterState: { username: String(username).trim(), role: 'SUPER_ADMIN' },
      req,
    });

    res.status(201).json(sessionPayload);
  }));

  // Login
  router.post('/login', asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const rawIdentifier = body.identifier ?? body.username ?? body.email;
    const rawPassword = body.password;
    const cleanId = String(rawIdentifier ?? '').trim();
    const password = String(rawPassword ?? '');
    if (!cleanId || !password) {
      res.status(400).json({ detail: 'Username/email and password are required.' });
      return;
    }
    const user = await db.queryOne<{
      id: number;
      username: string;
      password_hash: string;
      is_active: number;
    }>(
      `SELECT id, username, password_hash, is_active FROM users WHERE LOWER(username) = LOWER($1) OR LOWER(email) = LOWER($1)`,
      [cleanId]
    );

    if (!user || !verifyPassword(String(password), user.password_hash)) {
      await recordAuditLog(db, {
        actorUsername: cleanId,
        action: 'LOGIN_FAILED',
        entityType: 'auth',
        afterState: { reason: 'invalid_credentials' },
        req,
      });
      res.status(401).json({ detail: 'Invalid username/email or password.' });
      return;
    }

    if (!user.is_active) {
      res.status(403).json({ detail: 'Your account has been deactivated. Contact an administrator.' });
      return;
    }

    const sessionPayload = await buildSessionResponse(user.id, req, res);
    await recordAuditLog(db, {
      actorUserId: user.id,
      actorUsername: user.username,
      action: 'LOGIN_SUCCESS',
      entityType: 'user_sessions',
      entityId: user.id,
      req,
    });

    res.json(sessionPayload);
  }));

  // Refresh access token using HttpOnly refresh cookie
  router.post('/refresh', asyncHandler(async (req: Request, res: Response) => {
    if (!verifyTrustedOrigin(req)) {
      res.status(403).json({ detail: 'Untrusted request origin.' });
      return;
    }

    const cookies = parseCookies(req.headers.cookie);
    const refreshToken = cookies.ohb_refresh;
    if (!refreshToken) {
      res.status(401).json({ detail: 'No active session cookie.' });
      return;
    }

    let payload: RefreshTokenPayload;
    try {
      payload = verifyJwtToken<RefreshTokenPayload>(refreshToken);
    } catch {
      clearRefreshCookie(req, res);
      res.status(401).json({ detail: 'Expired or invalid refresh token.' });
      return;
    }

    if (payload.type !== 'refresh') {
      res.status(401).json({ detail: 'Invalid refresh token type.' });
      return;
    }

    const session = await db.queryOne<{
      id: number;
      user_id: number;
      refresh_token_hash: string;
      revoked_at: string | null;
      expires_at: string;
    }>(
      `SELECT id, user_id, refresh_token_hash, revoked_at, expires_at
       FROM user_sessions WHERE jti = $1 AND user_id = $2`,
      [payload.jti, Number(payload.sub)]
    );

    if (
      !session ||
      session.revoked_at ||
      session.refresh_token_hash !== sha256Hex(refreshToken) ||
      new Date(session.expires_at).getTime() <= Date.now()
    ) {
      clearRefreshCookie(req, res);
      res.status(401).json({ detail: 'Session is no longer valid.' });
      return;
    }

    const user = await db.queryOne<{
      id: number;
      username: string;
      email: string;
      full_name: string;
      phone_number: string | null;
      role_id: number;
      role_code: string;
      role_name: string;
      is_read_only: number;
      must_change_password: number;
      is_active: number;
    }>(
      `SELECT u.id, u.username, u.email, u.full_name, u.phone_number, u.role_id, u.is_active,
              u.must_change_password, r.code AS role_code, r.name AS role_name, r.is_read_only
       FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = $1`,
      [session.user_id]
    );

    if (!user || !user.is_active) {
      clearRefreshCookie(req, res);
      res.status(403).json({ detail: 'User account is inactive.' });
      return;
    }

    const perms = await db.query<{ code: string }>(
      `SELECT p.code FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = $1`,
      [user.role_id]
    );
    const assignments = await db.query(
      `SELECT uga.id, uga.scope_level, uga.region_id, uga.zone_id, uga.woreda_id, uga.settlement_id,
              COALESCE(uga.zone_town_city, asu.zone_town_city, zn.name) AS zone_town_city,
              COALESCE(uga.administration, asu.administration) AS administration,
              uga.administrative_unit_id,
              asu.administration_full_name,
              COALESCE(rg.name, 'Oromia') AS region_name,
              COALESCE(uga.zone_town_city, asu.zone_town_city, zn.name) AS zone_name,
              COALESCE(asu.woreda_name, wr.name) AS woreda_name,
              st.name AS settlement_name
       FROM user_geographical_assignments uga
       LEFT JOIN regions rg ON rg.id = uga.region_id
       LEFT JOIN zones zn ON zn.id = uga.zone_id
       LEFT JOIN woredas wr ON wr.id = uga.woreda_id
       LEFT JOIN settlements st ON st.id = uga.settlement_id
       LEFT JOIN administrative_structure_units asu ON asu.id = uga.administrative_unit_id
       WHERE uga.user_id = $1`,
      [user.id]
    );

    const visibleSettings = await getVisibleSettingsForRole(db, user.role_code);
    const newAccessToken = signAccessToken(user.id, user.username, user.role_code, payload.jti);
    res.json({
      accessToken: newAccessToken,
      tokenType: 'Bearer',
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        fullName: user.full_name,
        phoneNumber: user.phone_number,
        roleCode: user.role_code,
        roleName: user.role_name,
        isReadOnly: Boolean(user.is_read_only),
        mustChangePassword: Boolean(user.must_change_password),
        permissions: perms.map((p) => p.code),
        visibleSettings,
        assignments,
      },
    });
  }));

  // Logout (revokes current session)
  router.post('/logout', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const user = req.authUser!;
    await db.execute(`UPDATE user_sessions SET revoked_at = $1 WHERE jti = $2`, [new Date().toISOString(), user.jti]);
    clearRefreshCookie(req, res);
    await recordAuditLog(db, {
      actorUserId: user.id,
      actorUsername: user.username,
      action: 'LOGOUT',
      entityType: 'user_sessions',
      entityId: user.id,
      req,
    });
    res.json({ ok: true });
  }));

  // Current user profile
  router.get('/me', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    res.json({ user: req.authUser });
  }));

  // Change own password
  router.post('/change-password', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const { currentPassword, newPassword } = req.body ?? {};
    if (!currentPassword || !newPassword || String(newPassword).length < 10) {
      res.status(400).json({ detail: 'Current password and a new password (min 10 chars) are required.' });
      return;
    }

    const user = req.authUser!;
    const row = await db.queryOne<{ password_hash: string }>(`SELECT password_hash FROM users WHERE id = $1`, [user.id]);
    if (!row || !verifyPassword(String(currentPassword), row.password_hash)) {
      res.status(400).json({ detail: 'Current password is incorrect.' });
      return;
    }

    await db.execute(
      `UPDATE users SET password_hash = $1, must_change_password = 0, updated_at = $2 WHERE id = $3`,
      [hashPassword(String(newPassword)), new Date().toISOString(), user.id]
    );
    await recordAuditLog(db, {
      actorUserId: user.id,
      actorUsername: user.username,
      action: 'PASSWORD_CHANGED',
      entityType: 'users',
      entityId: user.id,
      req,
    });
    res.json({ ok: true });
  }));

  // Complete password reset using admin-issued reset token
  router.post('/reset-password-with-token', asyncHandler(async (req: Request, res: Response) => {
    const { resetToken, newPassword } = req.body ?? {};
    if (!resetToken || !newPassword || String(newPassword).length < 10) {
      res.status(400).json({ detail: 'Valid reset token and new password (min 10 chars) are required.' });
      return;
    }

    const tokenHash = sha256Hex(String(resetToken).trim());
    const tokenRow = await db.queryOne<{ id: number; user_id: number; expires_at: string; used_at: string | null }>(
      `SELECT id, user_id, expires_at, used_at FROM password_reset_tokens WHERE token_hash = $1`,
      [tokenHash]
    );

    if (!tokenRow || tokenRow.used_at || new Date(tokenRow.expires_at).getTime() <= Date.now()) {
      res.status(400).json({ detail: 'Password reset token is invalid or expired.' });
      return;
    }

    const now = new Date().toISOString();
    await db.transaction(async (tx) => {
      await tx.execute(
        `UPDATE users SET password_hash = $1, must_change_password = 0, updated_at = $2 WHERE id = $3`,
        [hashPassword(String(newPassword)), now, tokenRow.user_id]
      );
      await tx.execute(`UPDATE password_reset_tokens SET used_at = $1 WHERE id = $2`, [now, tokenRow.id]);
      await tx.execute(`UPDATE user_sessions SET revoked_at = $1 WHERE user_id = $2 AND revoked_at IS NULL`, [now, tokenRow.user_id]);
    });

    await recordAuditLog(db, {
      actorUserId: tokenRow.user_id,
      action: 'PASSWORD_RESET_COMPLETED',
      entityType: 'users',
      entityId: tokenRow.user_id,
      req,
    });
    res.json({ ok: true });
  }));

  // Request password reset link via email (always returns generic confirmation to prevent enumeration)
  router.post('/request-password-reset', asyncHandler(async (req: Request, res: Response) => {
    const { identifier } = req.body ?? {};
    const cleanId = String(identifier || '').trim();
    if (!cleanId) {
      res.status(400).json({ detail: 'Username or official email address is required.' });
      return;
    }

    const user = await db.queryOne<{ id: number; username: string; email: string; full_name: string; is_active: number }>(
      `SELECT id, username, email, full_name, is_active
       FROM users
       WHERE LOWER(username) = LOWER($1) OR LOWER(email) = LOWER($1)`,
      [cleanId]
    );

    if (user && user.is_active) {
      const rawToken = crypto.randomBytes(24).toString('base64url');
      const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      await db.execute(
        `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
         VALUES ($1, $2, $3)`,
        [user.id, sha256Hex(rawToken), expiresAt]
      );

      await recordAuditLog(db, {
        actorUserId: user.id,
        actorUsername: user.username,
        action: 'PASSWORD_RESET_EMAIL_REQUESTED',
        entityType: 'users',
        entityId: user.id,
        req,
      });

      const baseAppUrl = (process.env.APP_URL || `${req.protocol}://${req.get('host') || 'localhost:3000'}`).replace(/\/$/, '');
      void sendEmailNotification(db, {
        eventKey: 'PASSWORD_RESET_REQUEST',
        recipients: [{ email: user.email, name: user.full_name }],
        variables: {
          user_name: user.full_name,
          username: user.username,
          reset_link: `${baseAppUrl}/?resetToken=${encodeURIComponent(rawToken)}`,
        },
        secretsToRedact: [rawToken],
        triggeredByUserId: user.id,
      }).catch(() => undefined);
    }

    res.json({
      ok: true,
      message: 'If an active account matches that username or email, password reset instructions have been sent.',
    });
  }));

  // Session management: list own active sessions
  router.get('/sessions', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const user = req.authUser!;
    const sessions = await db.query(
      `SELECT id, jti, ip_address, user_agent, created_at, expires_at, revoked_at
       FROM user_sessions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 30`,
      [user.id]
    );
    res.json({ sessions, currentJti: user.jti });
  }));

  router.post('/sessions/:sessionId/revoke', requireAuth, asyncHandler(async (req: Request, res: Response) => {
    const user = req.authUser!;
    const sessionId = Number(req.params.sessionId);
    await db.execute(
      `UPDATE user_sessions SET revoked_at = $1 WHERE id = $2 AND user_id = $3 AND revoked_at IS NULL`,
      [new Date().toISOString(), sessionId, user.id]
    );
    await recordAuditLog(db, {
      actorUserId: user.id,
      actorUsername: user.username,
      action: 'SESSION_REVOKED',
      entityType: 'user_sessions',
      entityId: sessionId,
      req,
    });
    res.json({ ok: true });
  }));

  // Preview invitation & account details safely before activation (unauthenticated, token-bound)
  router.get('/activate-account/preview', asyncHandler(async (req: Request, res: Response) => {
    const rawToken = String(req.query.token || '').trim();
    if (!rawToken || rawToken.length < 16) {
      res.status(400).json({ valid: false, status: 'INVALID', detail: 'Activation token is missing or invalid.' });
      return;
    }

    const tokenHash = sha256Hex(rawToken);
    const inv = await db.queryOne<{
      id: number;
      user_id: number;
      email: string;
      invite_username: string;
      role_code: string;
      status: string;
      expires_at: string;
      activated_at: string | null;
      revoked_at: string | null;
      full_name: string;
      current_username: string;
      is_active: number;
      invitation_status: string | null;
      role_name: string;
    }>(
      `SELECT ui.id, ui.user_id, ui.email, ui.username AS invite_username, ui.role_code,
              ui.status, ui.expires_at, ui.activated_at, ui.revoked_at,
              u.full_name, u.username AS current_username, u.is_active, u.invitation_status,
              r.name AS role_name
       FROM user_invitations ui
       JOIN users u ON u.id = ui.user_id
       JOIN roles r ON r.id = u.role_id
       WHERE ui.token_hash = $1`,
      [tokenHash]
    );

    if (!inv) {
      res.status(404).json({ valid: false, status: 'INVALID', detail: 'Activation link is invalid or unrecognized.' });
      return;
    }

    if (inv.status === 'ACTIVATED' || inv.activated_at || (inv.is_active && inv.invitation_status === 'ACTIVATED')) {
      res.status(400).json({
        valid: false,
        status: 'ACTIVATED',
        detail: 'This account has already been activated. Please proceed to Sign In.',
      });
      return;
    }

    if (inv.status === 'REVOKED' || inv.revoked_at) {
      res.status(400).json({
        valid: false,
        status: 'REVOKED',
        detail: 'This invitation link has been revoked by an administrator. Request a new invitation if you still need access.',
      });
      return;
    }

    if (inv.status === 'EXPIRED' || new Date(inv.expires_at).getTime() <= Date.now()) {
      const now = new Date().toISOString();
      await db.transaction(async (tx) => {
        await tx.execute(`UPDATE user_invitations SET status = 'EXPIRED', updated_at = $1 WHERE id = $2`, [now, inv.id]);
        await tx.execute(
          `UPDATE users SET invitation_status = 'EXPIRED', updated_at = $1 WHERE id = $2 AND invitation_status <> 'ACTIVATED'`,
          [now, inv.user_id]
        );
      });
      res.status(400).json({
        valid: false,
        status: 'EXPIRED',
        detail: 'This invitation link has expired. Please ask an administrator to resend a new invitation.',
      });
      return;
    }

    const assignments = await db.query<{
      scope_level: string;
      region_name: string | null;
      zone_name: string | null;
      administration: string | null;
      administration_full_name: string | null;
      woreda_name: string | null;
      settlement_name: string | null;
    }>(
      `SELECT uga.scope_level,
              COALESCE(rg.name, 'Oromia') AS region_name,
              COALESCE(uga.zone_town_city, asu.zone_town_city, zn.name) AS zone_name,
              COALESCE(uga.administration, asu.administration) AS administration,
              asu.administration_full_name,
              COALESCE(asu.woreda_name, wr.name) AS woreda_name,
              st.name AS settlement_name
       FROM user_geographical_assignments uga
       LEFT JOIN regions rg ON rg.id = uga.region_id
       LEFT JOIN zones zn ON zn.id = uga.zone_id
       LEFT JOIN woredas wr ON wr.id = uga.woreda_id
       LEFT JOIN settlements st ON st.id = uga.settlement_id
       LEFT JOIN administrative_structure_units asu ON asu.id = uga.administrative_unit_id
       WHERE uga.user_id = $1`,
      [inv.user_id]
    );

    res.json({
      valid: true,
      account: {
        fullName: inv.full_name,
        email: inv.email,
        username: inv.current_username,
        roleCode: inv.role_code,
        roleName: inv.role_name,
        expiresAt: inv.expires_at,
        assignments,
      },
    });
  }));

  // Complete account activation (user sets own password, token invalidated atomically)
  router.post('/activate-account', asyncHandler(async (req: Request, res: Response) => {
    const { token, username, password, confirmPassword } = req.body ?? {};
    const rawToken = String(token || '').trim();
    const cleanPassword = String(password || '');
    const cleanConfirm = String(confirmPassword || '');

    if (!rawToken || rawToken.length < 16) {
      res.status(400).json({ detail: 'Activation token is missing or invalid.' });
      return;
    }
    if (cleanPassword !== cleanConfirm) {
      res.status(400).json({ detail: 'Password and confirm password do not match.' });
      return;
    }

    const pwErrors: string[] = [];
    if (cleanPassword.length < 10) pwErrors.push('at least 10 characters');
    if (!/[A-Z]/.test(cleanPassword)) pwErrors.push('an uppercase letter');
    if (!/[a-z]/.test(cleanPassword)) pwErrors.push('a lowercase letter');
    if (!/[0-9]/.test(cleanPassword)) pwErrors.push('a number');
    if (!/[^A-Za-z0-9]/.test(cleanPassword)) pwErrors.push('a special character');
    if (pwErrors.length > 0) {
      res.status(400).json({
        detail: `Password does not meet security policy. Required: ${pwErrors.join(', ')}.`,
      });
      return;
    }

    const tokenHash = sha256Hex(rawToken);
    const inv = await db.queryOne<{
      id: number;
      user_id: number;
      email: string;
      username: string;
      role_code: string;
      status: string;
      expires_at: string;
      activated_at: string | null;
      revoked_at: string | null;
      current_username: string;
      is_active: number;
      invitation_status: string | null;
    }>(
      `SELECT ui.id, ui.user_id, ui.email, ui.username, ui.role_code, ui.status, ui.expires_at,
              ui.activated_at, ui.revoked_at, u.username AS current_username, u.is_active, u.invitation_status
       FROM user_invitations ui
       JOIN users u ON u.id = ui.user_id
       WHERE ui.token_hash = $1`,
      [tokenHash]
    );

    if (!inv) {
      res.status(404).json({ detail: 'Invalid activation token.' });
      return;
    }
    if (inv.status === 'ACTIVATED' || inv.activated_at || (inv.is_active && inv.invitation_status === 'ACTIVATED')) {
      res.status(400).json({ detail: 'This account has already been activated. Each activation link can only be used once.' });
      return;
    }
    if (inv.status === 'REVOKED' || inv.revoked_at) {
      res.status(400).json({ detail: 'This invitation link has been revoked by an administrator.' });
      return;
    }
    if (inv.status === 'EXPIRED' || new Date(inv.expires_at).getTime() <= Date.now()) {
      const nowExp = new Date().toISOString();
      await db.transaction(async (tx) => {
        await tx.execute(`UPDATE user_invitations SET status = 'EXPIRED', updated_at = $1 WHERE id = $2`, [nowExp, inv.id]);
        await tx.execute(
          `UPDATE users SET invitation_status = 'EXPIRED', updated_at = $1 WHERE id = $2 AND invitation_status <> 'ACTIVATED'`,
          [nowExp, inv.user_id]
        );
      });
      res.status(400).json({ detail: 'This invitation link has expired. Ask an administrator to resend your invitation.' });
      return;
    }

    const desiredUsername = String(username || inv.current_username || '').trim();
    if (!/^[a-zA-Z0-9_.-]{3,40}$/.test(desiredUsername)) {
      res.status(400).json({ detail: 'Username must be 3-40 characters using letters, numbers, dots, underscores, or hyphens.' });
      return;
    }

    const conflictingUser = await db.queryOne<{ id: number }>(
      `SELECT id FROM users WHERE LOWER(username) = LOWER($1) AND id <> $2`,
      [desiredUsername, inv.user_id]
    );
    if (conflictingUser) {
      res.status(409).json({ detail: `Username "${desiredUsername}" is already in use. Choose another username.` });
      return;
    }

    const now = new Date().toISOString();
    const passwordHash = hashPassword(cleanPassword);

    const activated = await db.transaction(async (tx) => {
      const invUpdate = await tx.execute(
        `UPDATE user_invitations
         SET status = 'ACTIVATED', username = $1, activated_at = $2, updated_at = $2
         WHERE id = $3 AND status IN ('PENDING','SENT','FAILED') AND activated_at IS NULL AND revoked_at IS NULL`,
        [desiredUsername, now, inv.id]
      );
      if (invUpdate.rowCount === 0) {
        return false;
      }
      await tx.execute(
        `UPDATE users
         SET username = $1, password_hash = $2, is_active = 1, must_change_password = 0,
             invitation_status = 'ACTIVATED', activated_at = $3, updated_at = $3
         WHERE id = $4`,
        [desiredUsername, passwordHash, now, inv.user_id]
      );
      await tx.execute(
        `UPDATE user_invitations
         SET status = 'REVOKED', revoked_at = $1, updated_at = $1
         WHERE user_id = $2 AND id <> $3 AND status IN ('PENDING','SENT','FAILED')`,
        [now, inv.user_id, inv.id]
      );
      return true;
    });

    if (!activated) {
      res.status(409).json({ detail: 'This invitation link has already been used or revoked.' });
      return;
    }

    await recordAuditLog(db, {
      actorUserId: inv.user_id,
      actorUsername: desiredUsername,
      action: 'USER_ACCOUNT_ACTIVATED',
      entityType: 'users',
      entityId: inv.user_id,
      afterState: {
        invitationId: inv.id,
        username: desiredUsername,
        email: inv.email,
        roleCode: inv.role_code,
        activatedAt: now,
      },
      req,
    });

    res.json({
      ok: true,
      username: desiredUsername,
      email: inv.email,
      message: 'Your OHB-PCMS account has been activated. You can now sign in with your password.',
    });
  }));

  return router;
}
