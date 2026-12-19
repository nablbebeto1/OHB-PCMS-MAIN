import type { NextFunction, Request, Response } from 'express';
import type { DbClient } from '../db/client.ts';
import { getVisibleSettingsForRole } from '../services/brandingService.ts';
import { verifyJwtToken, type AccessTokenPayload } from '../utils/security.ts';

export interface GeoAssignment {
  id: number;
  scope_level: 'NATIONAL' | 'REGION' | 'ZONE' | 'ADMINISTRATION' | 'WOREDA' | 'SETTLEMENT';
  region_id: number | null;
  zone_id: number | null;
  woreda_id: number | null;
  settlement_id: number | null;
  zone_town_city?: string | null;
  administration?: string | null;
  administrative_unit_id?: number | null;
  zone_name?: string | null;
  administration_full_name?: string | null;
  woreda_name?: string | null;
  is_primary: number;
}

export interface AuthUser {
  id: number;
  username: string;
  email: string;
  fullName: string;
  roleId: number;
  roleCode: string;
  roleName: string;
  isReadOnly: boolean;
  permissions: string[];
  visibleSettings: string[];
  assignments: GeoAssignment[];
  jti: string;
}

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthUser;
    }
  }
}

export function createAuthMiddleware(db: DbClient) {
  return async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        res.status(401).json({ detail: 'Authentication credentials missing.' });
        return;
      }

      const token = authHeader.slice(7).trim();
      let payload: AccessTokenPayload;
      try {
        payload = verifyJwtToken<AccessTokenPayload>(token);
      } catch {
        res.status(401).json({ detail: 'Invalid or expired access token.' });
        return;
      }

      if (payload.type !== 'access') {
        res.status(401).json({ detail: 'Invalid token type.' });
        return;
      }

      const session = await db.queryOne<{ id: number; revoked_at: string | null; expires_at: string }>(
        `SELECT id, revoked_at, expires_at FROM user_sessions WHERE jti = $1 AND user_id = $2`,
        [payload.jti, Number(payload.sub)]
      );

      if (!session || session.revoked_at || new Date(session.expires_at).getTime() <= Date.now()) {
        res.status(401).json({ detail: 'Session has been revoked or expired.' });
        return;
      }

      const userRow = await db.queryOne<{
        id: number;
        username: string;
        email: string;
        full_name: string;
        role_id: number;
        role_code: string;
        role_name: string;
        is_read_only: number;
        is_active: number;
      }>(
        `SELECT u.id, u.username, u.email, u.full_name, u.role_id,
                r.code AS role_code, r.name AS role_name, r.is_read_only, u.is_active
         FROM users u
         JOIN roles r ON r.id = u.role_id
         WHERE u.id = $1`,
        [Number(payload.sub)]
      );

      if (!userRow || !userRow.is_active) {
        res.status(403).json({ detail: 'User account is inactive or unavailable.' });
        return;
      }

      const permRows = await db.query<{ code: string }>(
        `SELECT p.code
         FROM role_permissions rp
         JOIN permissions p ON p.id = rp.permission_id
         WHERE rp.role_id = $1`,
        [userRow.role_id]
      );

      const assignments = await db.query<GeoAssignment>(
        `SELECT uga.id, uga.scope_level, uga.region_id, uga.zone_id, uga.woreda_id, uga.settlement_id,
                uga.zone_town_city, uga.administration, uga.administrative_unit_id, uga.is_primary,
                COALESCE(uga.zone_town_city, zn.name) AS zone_name,
                asu.administration_full_name,
                COALESCE(asu.woreda_name, wr.name) AS woreda_name
         FROM user_geographical_assignments uga
         LEFT JOIN zones zn ON zn.id = uga.zone_id
         LEFT JOIN woredas wr ON wr.id = uga.woreda_id
         LEFT JOIN administrative_structure_units asu ON asu.id = uga.administrative_unit_id
         WHERE uga.user_id = $1`,
        [userRow.id]
      );

      const visibleSettings = await getVisibleSettingsForRole(db, userRow.role_code);

      req.authUser = {
        id: userRow.id,
        username: userRow.username,
        email: userRow.email,
        fullName: userRow.full_name,
        roleId: userRow.role_id,
        roleCode: userRow.role_code,
        roleName: userRow.role_name,
        isReadOnly: Boolean(userRow.is_read_only),
        permissions: permRows.map((p) => p.code),
        visibleSettings,
        assignments,
        jti: payload.jti,
      };
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requirePermission(permissionCode: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const user = req.authUser;
    if (!user) {
      res.status(401).json({ detail: 'Authentication required.' });
      return;
    }
    if (user.isReadOnly && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      res.status(403).json({ detail: 'Read-only role cannot perform write operations.' });
      return;
    }
    if (!user.permissions.includes(permissionCode)) {
      res.status(403).json({ detail: `Missing required permission: ${permissionCode}` });
      return;
    }
    next();
  };
}

export function requireSuperAdmin(req: Request, res: Response, next: NextFunction): void {
  const user = req.authUser;
  if (!user) {
    res.status(401).json({ detail: 'Authentication required.' });
    return;
  }
  if (user.roleCode !== 'SUPER_ADMIN') {
    res.status(403).json({ detail: 'Super Administrator privileges are required for this action.' });
    return;
  }
  next();
}

export function requireSettingVisible(sectionKey: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const user = req.authUser;
    if (!user) {
      res.status(401).json({ detail: 'Authentication required.' });
      return;
    }
    if (user.roleCode === 'SUPER_ADMIN') {
      next();
      return;
    }
    if (!user.visibleSettings.includes(sectionKey)) {
      res.status(403).json({ detail: `Access to section "${sectionKey}" is restricted for your role.` });
      return;
    }
    next();
  };
}

export function isNationalOrSuper(user: AuthUser): boolean {
  if (user.roleCode === 'SUPER_ADMIN') return true;
  return user.assignments.some((a) => a.scope_level === 'NATIONAL');
}

export async function canAccessWoreda(db: DbClient, user: AuthUser, woredaId: number): Promise<boolean> {
  if (isNationalOrSuper(user)) return true;
  if (user.assignments.length === 0) return false;

  const geo = await db.queryOne<{ woreda_id: number; zone_id: number; region_id: number }>(
    `SELECT w.id AS woreda_id, z.id AS zone_id, z.region_id AS region_id
     FROM woredas w
     JOIN zones z ON z.id = w.zone_id
     WHERE w.id = $1`,
    [woredaId]
  );
  if (!geo) return false;

  for (const a of user.assignments) {
    if (a.scope_level === 'REGION' && a.region_id === geo.region_id) return true;
    if (a.scope_level === 'ZONE' && a.zone_id === geo.zone_id) return true;
    if (a.scope_level === 'WOREDA' && a.woreda_id === geo.woreda_id) return true;
  }
  return false;
}

export async function canAccessAdminUnitById(db: DbClient, user: AuthUser, unitId: number): Promise<boolean> {
  if (isNationalOrSuper(user)) return true;
  if (user.assignments.length === 0) return false;
  const unit = await db.queryOne<{ id: number; zone_town_city: string; administration: string; old_woreda_id: number | null; mapped_old_woreda_id: number | null }>(
    `SELECT u.id, u.zone_town_city, u.administration, u.old_woreda_id, m.old_woreda_id AS mapped_old_woreda_id
     FROM administrative_structure_units u
     LEFT JOIN administrative_unit_mappings m ON m.new_unit_id = u.id
     WHERE u.id = $1`,
    [unitId]
  );
  if (!unit) return false;
  const norm = (s: string | null | undefined) => String(s || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const uZone = norm(unit.zone_town_city);
  const uAdmin = norm(unit.administration);
  for (const a of user.assignments) {
    if (a.scope_level === 'REGION') return true;
    if (a.scope_level === 'ZONE') {
      if (a.zone_town_city && norm(a.zone_town_city) === uZone) return true;
      if (a.zone_name && norm(a.zone_name) === uZone) return true;
    }
    if (a.scope_level === 'ADMINISTRATION') {
      const aZone = norm(a.zone_town_city);
      const aAdmin = norm(a.administration);
      if (aAdmin && aAdmin === uAdmin && (!aZone || aZone === uZone)) return true;
    }
    if (a.scope_level === 'WOREDA' || a.scope_level === 'SETTLEMENT') {
      if (a.administrative_unit_id != null && Number(a.administrative_unit_id) === Number(unit.id)) return true;
      if (
        a.administrative_unit_id == null &&
        a.woreda_id != null &&
        (Number(unit.mapped_old_woreda_id) === Number(a.woreda_id) || Number(unit.old_woreda_id) === Number(a.woreda_id))
      ) {
        return true;
      }
    }
  }
  return false;
}

export async function canAccessSettlement(db: DbClient, user: AuthUser, settlementId: number): Promise<boolean> {
  if (isNationalOrSuper(user)) return true;
  const row = await db.queryOne<{ settlement_id: number; woreda_id: number; zone_id: number; region_id: number }>(
    `SELECT s.id AS settlement_id, w.id AS woreda_id, z.id AS zone_id, z.region_id AS region_id
     FROM settlements s
     JOIN woredas w ON w.id = s.woreda_id
     JOIN zones z ON z.id = w.zone_id
     WHERE s.id = $1`,
    [settlementId]
  );
  if (!row) return false;

  for (const a of user.assignments) {
    if (a.scope_level === 'REGION' && a.region_id === row.region_id) return true;
    if (a.scope_level === 'ZONE' && a.zone_id === row.zone_id) return true;
    if (a.scope_level === 'WOREDA' && a.woreda_id === row.woreda_id) return true;
    if (a.scope_level === 'SETTLEMENT' && a.settlement_id === row.settlement_id) return true;
  }
  return false;
}

export function buildWoredaScopeFilter(
  user: AuthUser,
  startParamIndex: number,
  woredaIdExpr = 'w.id',
  zoneIdExpr = 'z.id',
  regionIdExpr = 'z.region_id'
): { sql: string; params: unknown[]; nextIndex: number } {
  if (isNationalOrSuper(user)) {
    return { sql: '1=1', params: [], nextIndex: startParamIndex };
  }
  if (user.assignments.length === 0) {
    return { sql: '1=0', params: [], nextIndex: startParamIndex };
  }

  const parts: string[] = [];
  const params: unknown[] = [];
  let idx = startParamIndex;

  for (const a of user.assignments) {
    if (a.scope_level === 'REGION' && a.region_id != null) {
      parts.push(`${regionIdExpr} = $${idx++}`);
      params.push(a.region_id);
    } else if (a.scope_level === 'ZONE' && a.zone_id != null) {
      parts.push(`${zoneIdExpr} = $${idx++}`);
      params.push(a.zone_id);
    } else if (a.scope_level === 'WOREDA' && a.woreda_id != null) {
      parts.push(`${woredaIdExpr} = $${idx++}`);
      params.push(a.woreda_id);
    } else if (a.scope_level === 'SETTLEMENT' && a.woreda_id != null) {
      parts.push(`${woredaIdExpr} = $${idx++}`);
      params.push(a.woreda_id);
    }
  }

  if (parts.length === 0) {
    return { sql: '1=0', params: [], nextIndex: startParamIndex };
  }
  return { sql: `(${parts.join(' OR ')})`, params, nextIndex: idx };
}

export async function recordAuditLog(
  db: DbClient,
  entry: {
    actorUserId?: number | null;
    actorUsername?: string | null;
    action: string;
    entityType: string;
    entityId?: number | null;
    beforeState?: unknown;
    afterState?: unknown;
    req?: Request;
  }
): Promise<void> {
  if (process.env.ENABLE_AUDIT_LOG?.toLowerCase() === 'false') return;
  const ip = entry.req?.ip || entry.req?.socket?.remoteAddress || null;
  const ua = entry.req?.headers['user-agent'] || null;
  await db.execute(
    `INSERT INTO audit_logs (
      actor_user_id, actor_username, action, entity_type, entity_id,
      before_state_json, after_state_json, ip_address, user_agent
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      entry.actorUserId ?? null,
      entry.actorUsername ?? null,
      entry.action,
      entry.entityType,
      entry.entityId ?? null,
      entry.beforeState !== undefined ? JSON.stringify(entry.beforeState) : null,
      entry.afterState !== undefined ? JSON.stringify(entry.afterState) : null,
      ip,
      ua,
    ]
  );
}

export async function createNotification(
  db: DbClient,
  payload: {
    recipientUserId: number;
    title: string;
    message: string;
    category: string;
    relatedEntityType?: string;
    relatedEntityId?: number;
  }
): Promise<void> {
  await db.execute(
    `INSERT INTO notifications (
      recipient_user_id, title, message, category, related_entity_type, related_entity_id
    ) VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      payload.recipientUserId,
      payload.title,
      payload.message,
      payload.category,
      payload.relatedEntityType ?? null,
      payload.relatedEntityId ?? null,
    ]
  );
}

export async function notifyScopedReviewers(
  db: DbClient,
  woredaId: number,
  roleCodes: string[],
  title: string,
  message: string,
  category: string,
  relatedEntityType: string,
  relatedEntityId: number,
  excludeUserId?: number
): Promise<void> {
  const geo = await db.queryOne<{ zone_id: number; region_id: number }>(
    `SELECT z.id AS zone_id, z.region_id AS region_id
     FROM woredas w JOIN zones z ON z.id = w.zone_id WHERE w.id = $1`,
    [woredaId]
  );
  if (!geo) return;

  const recipients = await db.query<{ id: number }>(
    `SELECT DISTINCT u.id
     FROM users u
     JOIN roles r ON r.id = u.role_id
     LEFT JOIN user_geographical_assignments uga ON uga.user_id = u.id
     WHERE u.is_active = 1
       AND r.code IN (${roleCodes.map((_, i) => `$${i + 1}`).join(',')})
       AND (
         r.code = 'SUPER_ADMIN'
         OR uga.scope_level = 'NATIONAL'
         OR (uga.scope_level = 'REGION' AND uga.region_id = $${roleCodes.length + 1})
         OR (uga.scope_level = 'ZONE' AND uga.zone_id = $${roleCodes.length + 2})
         OR (uga.scope_level = 'WOREDA' AND uga.woreda_id = $${roleCodes.length + 3})
       )`,
    [...roleCodes, geo.region_id, geo.zone_id, woredaId]
  );

  for (const r of recipients) {
    if (excludeUserId && r.id === excludeUserId) continue;
    await createNotification(db, {
      recipientUserId: r.id,
      title,
      message,
      category,
      relatedEntityType,
      relatedEntityId,
    });
  }
}
