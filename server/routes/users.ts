import crypto from 'node:crypto';
import express, { type Request, type Response } from 'express';
import type { DbClient } from '../db/client.ts';
import {
  type AuthUser,
  canAccessSettlement,
  canAccessWoreda,
  createAuthMiddleware,
  isNationalOrSuper,
  recordAuditLog,
  requirePermission,
  requireSettingVisible,
} from '../middleware/auth.ts';
import { isValidPasswordHash, sha256Hex } from '../utils/security.ts';
import { isValidEmail, sendEmailNotification, sendUserInvitationEmail } from '../services/emailService.ts';

import { asyncHandler } from '../utils/asyncHandler.ts';
import { canUserAccessNewUnit, loadNewOromiaUnits, normalizeLookupToken } from '../utils/newOromiaScope.ts';

interface NormalizedGeoAssignment {
  scopeLevel: 'NATIONAL' | 'REGION' | 'ZONE' | 'ADMINISTRATION' | 'WOREDA' | 'SETTLEMENT';
  structureCode: 'ALL' | 'NEW_OROMIA' | 'OLD_OROMIA';
  regionId: number | null;
  zoneId: number | null;
  woredaId: number | null;
  settlementId: number | null;
  zoneTownCity: string | null;
  administration: string | null;
  administrativeUnitId: number | null;
}

const ROLE_RANK: Record<string, number> = {
  SUPER_ADMIN: 100,
  REGIONAL_ADMIN: 90,
  REGIONAL_COORDINATOR: 80,
  ZONE_COORDINATOR: 70,
  WOREDA_ADMIN: 60,
  VACCINE_LOGISTICS_OFFICER: 40,
  SURVEILLANCE_OFFICER: 40,
  SECURITY_MONITORING_OFFICER: 40,
  SOCIAL_MOBILIZATION_OFFICER: 40,
  DATA_ENTRY_OFFICER: 30,
  AUDITOR: 20,
  COMMAND_ROOM_VIEWER: 10,
};

function parsePositiveIntId(raw: unknown): number | null {
  const num = Number(raw);
  return Number.isInteger(num) && num > 0 ? num : null;
}

const VALID_SCOPES = new Set(['NATIONAL', 'REGION', 'ZONE', 'ADMINISTRATION', 'WOREDA', 'SETTLEMENT']);

async function normalizeAndValidateAssignments(
  db: DbClient,
  actor: AuthUser,
  roleCode: string,
  rawAssignments: unknown
): Promise<{ ok: true; assignments: NormalizedGeoAssignment[] } | { ok: false; status: number; detail: string }> {
  const list = Array.isArray(rawAssignments) ? rawAssignments : [];
  if (roleCode !== 'SUPER_ADMIN' && list.length === 0) {
    return { ok: false, status: 400, detail: 'At least one geographical assignment is required for this role.' };
  }

  const normalized: NormalizedGeoAssignment[] = [];
  const actorIsNationalOrSuper = isNationalOrSuper(actor);
  const newUnits = await loadNewOromiaUnits(db);
  const unitById = new Map(newUnits.map((u) => [Number(u.id), u]));

  for (const raw of list) {
    const item = (raw || {}) as {
      scopeLevel?: string;
      regionId?: number;
      zoneId?: number;
      woredaId?: number;
      settlementId?: number;
      zoneTownCity?: string;
      administration?: string;
      administrativeUnitId?: number;
    };
    const scope = String(item.scopeLevel || '').toUpperCase();
    if (!VALID_SCOPES.has(scope)) {
      return { ok: false, status: 400, detail: `Invalid geographical scope_level: ${scope}` };
    }
    const scopeLevel = scope as NormalizedGeoAssignment['scopeLevel'];

    if (scopeLevel === 'NATIONAL') {
      if (!actorIsNationalOrSuper) {
        return { ok: false, status: 403, detail: 'You cannot assign NATIONAL scope outside your regional/zone jurisdiction.' };
      }
      normalized.push({
        scopeLevel: 'NATIONAL',
        structureCode: 'ALL',
        regionId: null,
        zoneId: null,
        woredaId: null,
        settlementId: null,
        zoneTownCity: null,
        administration: null,
        administrativeUnitId: null,
      });
      continue;
    }

    if (scopeLevel === 'REGION') {
      const regionId = Number(item.regionId || 1);
      const reg = await db.queryOne<{ id: number }>(`SELECT id FROM regions WHERE id = $1`, [regionId]);
      if (!reg) return { ok: false, status: 400, detail: `Region id=${regionId} not found.` };
      if (!actorIsNationalOrSuper && !actor.assignments.some((a) => a.scope_level === 'REGION')) {
        return { ok: false, status: 403, detail: 'Access denied: cannot assign a Region outside your assigned scope.' };
      }
      normalized.push({
        scopeLevel: 'REGION',
        structureCode: 'ALL',
        regionId: reg.id,
        zoneId: null,
        woredaId: null,
        settlementId: null,
        zoneTownCity: null,
        administration: null,
        administrativeUnitId: null,
      });
      continue;
    }

    if (scopeLevel === 'ZONE') {
      if (item.zoneTownCity && String(item.zoneTownCity).trim()) {
        const zTarget = String(item.zoneTownCity).trim();
        const matchUnit = newUnits.find((u) => normalizeLookupToken(u.zone_town_city) === normalizeLookupToken(zTarget));
        if (!matchUnit) {
          return { ok: false, status: 400, detail: `Zone / Town / City "${zTarget}" not found in the active Oromia administrative structure.` };
        }
        if (!actorIsNationalOrSuper) {
          const allowed = actor.assignments.some(
            (a) =>
              a.scope_level === 'REGION' ||
              (a.scope_level === 'ZONE' &&
                normalizeLookupToken(a.zone_town_city || a.zone_name) === normalizeLookupToken(matchUnit.zone_town_city))
          );
          if (!allowed) {
            return { ok: false, status: 403, detail: `Access denied: cannot assign "${matchUnit.zone_town_city}" outside your jurisdiction.` };
          }
        }
        normalized.push({
          scopeLevel: 'ZONE',
          structureCode: 'NEW_OROMIA',
          regionId: 1,
          zoneId: null,
          woredaId: null,
          settlementId: null,
          zoneTownCity: matchUnit.zone_town_city,
          administration: null,
          administrativeUnitId: null,
        });
        continue;
      }

      const zoneId = Number(item.zoneId);
      if (!zoneId) return { ok: false, status: 400, detail: 'Zone / Town / City selection is required for ZONE scope.' };
      const zRow = await db.queryOne<{ id: number; region_id: number; name: string }>(`SELECT id, region_id, name FROM zones WHERE id = $1`, [zoneId]);
      if (!zRow) return { ok: false, status: 400, detail: `Zone id=${zoneId} not found.` };
      if (!actorIsNationalOrSuper) {
        const hasZoneAccess = actor.assignments.some(
          (a) =>
            (a.scope_level === 'REGION' && a.region_id === zRow.region_id) ||
            (a.scope_level === 'ZONE' && a.zone_id === zRow.id)
        );
        if (!hasZoneAccess) {
          return { ok: false, status: 403, detail: 'Access denied: cannot assign a Zone outside your jurisdiction.' };
        }
      }
      normalized.push({
        scopeLevel: 'ZONE',
        structureCode: 'OLD_OROMIA',
        regionId: zRow.region_id,
        zoneId: zRow.id,
        woredaId: null,
        settlementId: null,
        zoneTownCity: zRow.name,
        administration: null,
        administrativeUnitId: null,
      });
      continue;
    }

    if (scopeLevel === 'ADMINISTRATION') {
      const zName = String(item.zoneTownCity || '').trim();
      const aName = String(item.administration || '').trim();
      if (!aName) return { ok: false, status: 400, detail: 'Administration selection is required for ADMINISTRATION scope.' };
      const matchUnit = newUnits.find(
        (u) =>
          (normalizeLookupToken(u.administration) === normalizeLookupToken(aName) ||
            normalizeLookupToken(u.administration_full_name) === normalizeLookupToken(aName)) &&
          (!zName || normalizeLookupToken(u.zone_town_city) === normalizeLookupToken(zName))
      );
      if (!matchUnit) {
        return { ok: false, status: 400, detail: `Administration "${aName}" not found under "${zName || 'any Zone / Town / City'}".` };
      }
      if (!actorIsNationalOrSuper) {
        const allowed = actor.assignments.some(
          (a) =>
            a.scope_level === 'REGION' ||
            (a.scope_level === 'ZONE' &&
              normalizeLookupToken(a.zone_town_city || a.zone_name) === normalizeLookupToken(matchUnit.zone_town_city)) ||
            (a.scope_level === 'ADMINISTRATION' &&
              normalizeLookupToken(a.administration) === normalizeLookupToken(matchUnit.administration) &&
              (!a.zone_town_city || normalizeLookupToken(a.zone_town_city) === normalizeLookupToken(matchUnit.zone_town_city)))
        );
        if (!allowed) {
          return { ok: false, status: 403, detail: `Access denied: cannot assign administration "${matchUnit.administration_full_name}" outside your jurisdiction.` };
        }
      }
      normalized.push({
        scopeLevel: 'ADMINISTRATION',
        structureCode: 'NEW_OROMIA',
        regionId: 1,
        zoneId: null,
        woredaId: null,
        settlementId: null,
        zoneTownCity: matchUnit.zone_town_city,
        administration: matchUnit.administration,
        administrativeUnitId: null,
      });
      continue;
    }

    if (scopeLevel === 'WOREDA') {
      if (item.administrativeUnitId) {
        const unit = unitById.get(Number(item.administrativeUnitId));
        if (!unit) {
          return { ok: false, status: 400, detail: `Woreda unit id=${item.administrativeUnitId} not found in active Oromia administrative structure.` };
        }
        // Validate parent-child consistency if parent names were supplied
        if (item.zoneTownCity && normalizeLookupToken(item.zoneTownCity) !== normalizeLookupToken(unit.zone_town_city)) {
          return { ok: false, status: 400, detail: `Selected Woreda "${unit.woreda_name}" does not belong to Zone "${item.zoneTownCity}".` };
        }
        if (
          item.administration &&
          normalizeLookupToken(item.administration) !== normalizeLookupToken(unit.administration) &&
          normalizeLookupToken(item.administration) !== normalizeLookupToken(unit.administration_full_name)
        ) {
          return { ok: false, status: 400, detail: `Selected Woreda "${unit.woreda_name}" does not belong to Administration "${item.administration}".` };
        }
        if (!canUserAccessNewUnit(actor, unit)) {
          return { ok: false, status: 403, detail: `Access denied: cannot assign Woreda "${unit.woreda_name}" outside your jurisdiction.` };
        }
        normalized.push({
          scopeLevel: 'WOREDA',
          structureCode: 'NEW_OROMIA',
          regionId: 1,
          zoneId: null,
          woredaId: unit.mapped_old_woreda_id ?? unit.old_woreda_id ?? null,
          settlementId: null,
          zoneTownCity: unit.zone_town_city,
          administration: unit.administration,
          administrativeUnitId: Number(unit.id),
        });
        continue;
      }

      const woredaId = Number(item.woredaId);
      if (!woredaId) return { ok: false, status: 400, detail: 'Woreda selection is required for WOREDA scope.' };
      // Check if ID matches a NEW_OROMIA unit first
      const directNewUnit = unitById.get(woredaId);
      if (directNewUnit) {
        if (!canUserAccessNewUnit(actor, directNewUnit)) {
          return { ok: false, status: 403, detail: 'Access denied: cannot assign a Woreda outside your jurisdiction.' };
        }
        normalized.push({
          scopeLevel: 'WOREDA',
          structureCode: 'NEW_OROMIA',
          regionId: 1,
          zoneId: null,
          woredaId: directNewUnit.mapped_old_woreda_id ?? directNewUnit.old_woreda_id ?? null,
          settlementId: null,
          zoneTownCity: directNewUnit.zone_town_city,
          administration: directNewUnit.administration,
          administrativeUnitId: Number(directNewUnit.id),
        });
        continue;
      }

      const wRow = await db.queryOne<{ id: number; zone_id: number; region_id: number }>(
        `SELECT w.id, w.zone_id, z.region_id FROM woredas w JOIN zones z ON z.id = w.zone_id WHERE w.id = $1`,
        [woredaId]
      );
      if (!wRow) return { ok: false, status: 400, detail: `Woreda id=${woredaId} not found.` };
      if (!(await canAccessWoreda(db, actor, wRow.id))) {
        return { ok: false, status: 403, detail: 'Access denied: cannot assign a Woreda outside your jurisdiction.' };
      }
      normalized.push({
        scopeLevel: 'WOREDA',
        structureCode: 'OLD_OROMIA',
        regionId: wRow.region_id,
        zoneId: wRow.zone_id,
        woredaId: wRow.id,
        settlementId: null,
        zoneTownCity: null,
        administration: null,
        administrativeUnitId: null,
      });
      continue;
    }

    // SETTLEMENT (Kebele / Settlement)
    const settlementId = Number(item.settlementId);
    if (!settlementId) return { ok: false, status: 400, detail: 'settlementId is required for SETTLEMENT scope.' };
    const sRow = await db.queryOne<{ id: number; woreda_id: number; zone_id: number; region_id: number }>(
      `SELECT s.id, s.woreda_id, w.zone_id, z.region_id
       FROM settlements s
       JOIN woredas w ON w.id = s.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE s.id = $1`,
      [settlementId]
    );
    if (!sRow) return { ok: false, status: 400, detail: `Settlement id=${settlementId} not found.` };
    if (!(await canAccessSettlement(db, actor, sRow.id))) {
      return { ok: false, status: 403, detail: 'Access denied: cannot assign a Settlement outside your jurisdiction.' };
    }
    normalized.push({
      scopeLevel: 'SETTLEMENT',
      structureCode: 'OLD_OROMIA',
      regionId: sRow.region_id,
      zoneId: sRow.zone_id,
      woredaId: sRow.woreda_id,
      settlementId: sRow.id,
      zoneTownCity: null,
      administration: null,
      administrativeUnitId: null,
    });
  }

  // Deduplicate identical geographical assignments
  const seen = new Set<string>();
  const deduped: NormalizedGeoAssignment[] = [];
  for (const a of normalized) {
    const key = [
      a.scopeLevel,
      a.structureCode,
      a.regionId ?? '',
      a.zoneId ?? '',
      a.woredaId ?? '',
      a.settlementId ?? '',
      normalizeLookupToken(a.zoneTownCity),
      normalizeLookupToken(a.administration),
      a.administrativeUnitId ?? '',
    ].join('|');
    if (!seen.has(key)) {
      seen.add(key);
      deduped.push(a);
    }
  }

  return { ok: true, assignments: deduped };
}

function validateActorRoleGovernance(actor: AuthUser, requestedRoleCode: string): string | null {
  if (actor.roleCode === 'SUPER_ADMIN') return null;
  if (requestedRoleCode === 'SUPER_ADMIN') {
    return 'Only a Super Administrator can create or assign the SUPER_ADMIN role.';
  }
  const actorRank = ROLE_RANK[actor.roleCode] ?? 0;
  const targetRank = ROLE_RANK[requestedRoleCode] ?? 999;
  if (targetRank >= actorRank) {
    return `Your role (${actor.roleName}) cannot assign an equal or higher-privileged role (${requestedRoleCode}).`;
  }
  return null;
}

async function getTargetUserSnapshot(db: DbClient, targetId: number) {
  const user = await db.queryOne<{
    id: number;
    username: string;
    email: string;
    full_name: string;
    phone_number: string | null;
    password_hash: string;
    role_id: number;
    role_code: string;
    role_name: string;
    is_active: number;
    invitation_status: string | null;
    activated_at: string | null;
  }>(
    `SELECT u.id, u.username, u.email, u.full_name, u.phone_number, u.password_hash, u.role_id,
            r.code AS role_code, r.name AS role_name, u.is_active, u.invitation_status, u.activated_at
     FROM users u
     JOIN roles r ON r.id = u.role_id
     WHERE u.id = $1`,
    [targetId]
  );
  if (!user) return null;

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
    [targetId]
  );

  return { ...user, assignments };
}

function resolveBaseAppUrl(req: Request): string {
  const configured = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (configured && /^https?:\/\//i.test(configured) && !/your-domain\.example/i.test(configured)) {
    return configured;
  }
  const fwdProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const proto = fwdProto === 'https' || fwdProto === 'http' ? fwdProto : req.protocol || 'http';
  const fwdHost = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim();
  const host = (fwdHost || req.get('host') || 'localhost:3000').replace(/[^\w.:-]/g, '');
  return `${proto}://${host}`.replace(/\/+$/, '');
}

function formatAssignmentsSummary(
  assignments: Array<{
    scope_level?: string;
    scopeLevel?: string;
    region_name?: string | null;
    zone_name?: string | null;
    zone_town_city?: string | null;
    administration?: string | null;
    administration_full_name?: string | null;
    woreda_name?: string | null;
    settlement_name?: string | null;
  }>
): string {
  if (!assignments || assignments.length === 0) return 'Oromia Regional Scope';
  return assignments
    .map((a) => {
      const level = a.scope_level || a.scopeLevel || 'WOREDA';
      const zName = a.zone_town_city || a.zone_name || '';
      const admName = a.administration_full_name || a.administration || '';
      if (level === 'NATIONAL') return 'National / Regional (All Oromia)';
      if (level === 'SETTLEMENT') return `Settlement: ${a.settlement_name || ''} (${a.woreda_name || ''}, ${zName})`;
      if (level === 'WOREDA') return `Woreda: ${a.woreda_name || ''} (${admName || zName})`;
      if (level === 'ADMINISTRATION') return `Administration: ${admName} (${zName})`;
      if (level === 'ZONE') return `Zone / Town / City: ${zName}`;
      return `Region: ${a.region_name || 'Oromia'}`;
    })
    .join('; ');
}

function computeEffectiveInvitationStatus(
  userRow: { is_active: number | boolean; invitation_status?: string | null },
  latestInv?: { status: string; expires_at: string } | null
): string {
  if (Boolean(userRow.is_active) && (!userRow.invitation_status || userRow.invitation_status === 'ACTIVATED')) {
    return 'ACTIVATED';
  }
  const rawStatus = latestInv?.status || userRow.invitation_status || 'PENDING';
  if ((rawStatus === 'PENDING' || rawStatus === 'SENT') && latestInv?.expires_at) {
    if (new Date(latestInv.expires_at).getTime() <= Date.now()) {
      return 'EXPIRED';
    }
  }
  return rawStatus;
}

async function actorCanManageTargetUser(
  db: DbClient,
  actor: AuthUser,
  target: NonNullable<Awaited<ReturnType<typeof getTargetUserSnapshot>>>
): Promise<{ ok: true } | { ok: false; status: number; detail: string }> {
  if (actor.roleCode === 'SUPER_ADMIN') return { ok: true };

  // Strictly block any non-SUPER_ADMIN from deleting, deactivating, resetting, or modifying SUPER_ADMIN accounts
  if (target.role_code === 'SUPER_ADMIN') {
    return {
      ok: false,
      status: 403,
      detail: 'Protected account: Regional Administrators and Coordinators cannot modify, deactivate, or reset Super Administrator accounts.',
    };
  }

  const actorRank = ROLE_RANK[actor.roleCode] ?? 0;
  const targetRank = ROLE_RANK[target.role_code] ?? 999;
  if (targetRank >= actorRank) {
    return {
      ok: false,
      status: 403,
      detail: `Your role (${actor.roleName}) cannot modify, deactivate, or reset an account with an equal or higher role (${target.role_name}).`,
    };
  }

  if (isNationalOrSuper(actor)) return { ok: true };

  // Scoped actor must overlap target's geography and target cannot have NATIONAL scope
  if (target.assignments.some((a) => a.scope_level === 'NATIONAL')) {
    return { ok: false, status: 403, detail: 'Cannot manage a user with National/Global assignment.' };
  }

  for (const ta of target.assignments) {
    if (ta.scope_level === 'REGION' && ta.region_id) {
      if (actor.assignments.some((aa) => aa.scope_level === 'REGION' && aa.region_id === ta.region_id)) {
        return { ok: true };
      }
    } else if (ta.scope_level === 'ZONE' && (ta.zone_town_city || ta.zone_id)) {
      if (
        actor.assignments.some(
          (aa) =>
            aa.scope_level === 'REGION' ||
            (aa.scope_level === 'ZONE' &&
              ((ta.zone_town_city && normalizeLookupToken(aa.zone_town_city || aa.zone_name) === normalizeLookupToken(ta.zone_town_city)) ||
                (ta.zone_id != null && aa.zone_id === ta.zone_id)))
        )
      ) {
        return { ok: true };
      }
    } else if (ta.scope_level === 'ADMINISTRATION' && ta.administration) {
      if (
        actor.assignments.some(
          (aa) =>
            aa.scope_level === 'REGION' ||
            (aa.scope_level === 'ZONE' &&
              normalizeLookupToken(aa.zone_town_city || aa.zone_name) === normalizeLookupToken(ta.zone_town_city)) ||
            (aa.scope_level === 'ADMINISTRATION' &&
              normalizeLookupToken(aa.administration) === normalizeLookupToken(ta.administration) &&
              (!aa.zone_town_city ||
                !ta.zone_town_city ||
                normalizeLookupToken(aa.zone_town_city) === normalizeLookupToken(ta.zone_town_city)))
        )
      ) {
        return { ok: true };
      }
    } else if (ta.scope_level === 'WOREDA' && ta.administrative_unit_id) {
      if (
        actor.assignments.some(
          (aa) =>
            aa.scope_level === 'REGION' ||
            (aa.scope_level === 'ZONE' &&
              normalizeLookupToken(aa.zone_town_city || aa.zone_name) === normalizeLookupToken(ta.zone_town_city)) ||
            (aa.scope_level === 'ADMINISTRATION' &&
              normalizeLookupToken(aa.administration) === normalizeLookupToken(ta.administration)) ||
            (aa.scope_level === 'WOREDA' && Number(aa.administrative_unit_id) === Number(ta.administrative_unit_id))
        )
      ) {
        return { ok: true };
      }
    } else if (ta.scope_level === 'WOREDA' && ta.woreda_id) {
      if (await canAccessWoreda(db, actor, ta.woreda_id)) return { ok: true };
    } else if (ta.scope_level === 'SETTLEMENT' && ta.settlement_id) {
      if (await canAccessSettlement(db, actor, ta.settlement_id)) return { ok: true };
    }
  }

  return { ok: false, status: 403, detail: 'Access denied: target user is outside your assigned geographical jurisdiction.' };
}

export function createUsersRouter(db: DbClient) {
  const router = express.Router();
  const requireAuth = createAuthMiddleware(db);
  router.use(requireAuth);
  router.use(requireSettingVisible('users'));

  // List roles with permission summaries & permission codes
  router.get('/roles', requirePermission('user:read'), asyncHandler(async (_req: Request, res: Response) => {
    const roles = await db.query<{
      id: number;
      code: string;
      name: string;
      description: string;
      is_read_only: number;
      permission_count: number;
    }>(
      `SELECT r.id, r.code, r.name, r.description, r.is_read_only,
              COUNT(rp.permission_id) AS permission_count
       FROM roles r
       LEFT JOIN role_permissions rp ON rp.role_id = r.id
       GROUP BY r.id, r.code, r.name, r.description, r.is_read_only
       ORDER BY r.id`
    );
    const rpRows = await db.query<{ role_id: number; code: string }>(
      `SELECT rp.role_id, p.code
       FROM role_permissions rp
       JOIN permissions p ON p.id = rp.permission_id
       ORDER BY p.code`
    );
    const permsByRole = new Map<number, string[]>();
    for (const row of rpRows) {
      const list = permsByRole.get(Number(row.role_id)) ?? [];
      list.push(row.code);
      permsByRole.set(Number(row.role_id), list);
    }
    res.json({
      roles: roles.map((r) => ({
        ...r,
        permission_count: Number(r.permission_count || 0),
        permissions: permsByRole.get(Number(r.id)) ?? [],
      })),
    });
  }));

  // List system permissions catalog
  router.get('/permissions', requirePermission('user:read'), asyncHandler(async (_req: Request, res: Response) => {
    const permissions = await db.query(
      `SELECT p.id, p.code, p.resource, p.action, p.description, COUNT(rp.role_id) AS role_count
       FROM permissions p
       LEFT JOIN role_permissions rp ON rp.permission_id = p.id
       GROUP BY p.id, p.code, p.resource, p.action, p.description
       ORDER BY p.resource, p.code`
    );
    res.json({ permissions });
  }));

  // List users (filtered by geographical scope if not Super Admin / National)
  router.get('/', requirePermission('user:read'), asyncHandler(async (req: Request, res: Response) => {
    const user = req.authUser!;
    const users = await db.query<{
      id: number;
      username: string;
      email: string;
      full_name: string;
      phone_number: string | null;
      role_id: number;
      role_code: string;
      role_name: string;
      is_active: number;
      invitation_status: string | null;
      activated_at: string | null;
      last_login_at: string | null;
      created_at: string;
    }>(
      `SELECT u.id, u.username, u.email, u.full_name, u.phone_number, u.role_id,
              r.code AS role_code, r.name AS role_name, u.is_active,
              u.invitation_status, u.activated_at, u.last_login_at, u.created_at
       FROM users u
       JOIN roles r ON r.id = u.role_id
       ORDER BY u.id DESC`
    );

    const assignments = await db.query<{
      id: number;
      user_id: number;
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
      `SELECT uga.id, uga.user_id, uga.scope_level, uga.region_id, uga.zone_id, uga.woreda_id, uga.settlement_id,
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
       LEFT JOIN administrative_structure_units asu ON asu.id = uga.administrative_unit_id`
    );

    const latestInvitations = await db.query<{
      id: number;
      user_id: number;
      status: string;
      expires_at: string;
      sent_at: string | null;
      activated_at: string | null;
      revoked_at: string | null;
      attempt_count: number;
      last_error: string | null;
      created_at: string;
    }>(
      `SELECT id, user_id, status, expires_at, sent_at, activated_at, revoked_at, attempt_count, last_error, created_at
       FROM user_invitations
       ORDER BY id DESC`
    );

    const assignMap = new Map<number, typeof assignments>();
    for (const a of assignments) {
      const list = assignMap.get(a.user_id) ?? [];
      list.push(a);
      assignMap.set(a.user_id, list);
    }

    const latestInvMap = new Map<number, typeof latestInvitations[number]>();
    for (const inv of latestInvitations) {
      if (!latestInvMap.has(inv.user_id)) {
        latestInvMap.set(inv.user_id, inv);
      }
    }

    let enriched = users.map((u) => {
      const inv = latestInvMap.get(u.id) || null;
      const effectiveInvitationStatus = computeEffectiveInvitationStatus(u, inv);
      return {
        ...u,
        is_active: Boolean(u.is_active),
        invitation_status: effectiveInvitationStatus,
        invitation: inv
          ? {
              id: inv.id,
              status: effectiveInvitationStatus,
              expires_at: inv.expires_at,
              sent_at: inv.sent_at,
              activated_at: inv.activated_at,
              revoked_at: inv.revoked_at,
              attempt_count: inv.attempt_count,
              last_error: inv.last_error,
              created_at: inv.created_at,
            }
          : null,
        assignments: assignMap.get(u.id) ?? [],
      };
    });

    if (!isNationalOrSuper(user)) {
      const myZones = new Set(user.assignments.map((a) => normalizeLookupToken(a.zone_town_city || a.zone_name)).filter(Boolean));
      const myAdmins = new Set(user.assignments.filter((a) => a.scope_level === 'ADMINISTRATION').map((a) => normalizeLookupToken(a.administration)).filter(Boolean));
      const myUnits = new Set(user.assignments.map((a) => a.administrative_unit_id).filter(Boolean));
      const myWoredas = new Set(user.assignments.map((a) => a.woreda_id).filter(Boolean));
      const myRegions = user.assignments.some((a) => a.scope_level === 'REGION');
      enriched = enriched.filter((u) => {
        if (u.role_code === 'SUPER_ADMIN') return false;
        if (myRegions) return true;
        return u.assignments.some(
          (a) =>
            (a.zone_town_city && myZones.has(normalizeLookupToken(a.zone_town_city))) ||
            (a.administration && myAdmins.has(normalizeLookupToken(a.administration))) ||
            (a.administrative_unit_id && myUnits.has(a.administrative_unit_id)) ||
            (a.woreda_id && myWoredas.has(a.woreda_id))
        );
      });
    }

    const searchParam = String(req.query.search || '').trim();
    if (searchParam) {
      const q = normalizeLookupToken(searchParam);
      enriched = enriched.filter((u) => {
        const assignText = u.assignments
          .map((a) => `${a.scope_level} ${a.zone_town_city || ''} ${a.administration || ''} ${a.administration_full_name || ''} ${a.woreda_name || ''} ${a.zone_name || ''}`)
          .join(' ');
        const haystack = normalizeLookupToken(
          `${u.full_name} ${u.username} ${u.email} ${u.phone_number || ''} ${u.role_name} ${u.role_code} ${assignText}`
        );
        return haystack.includes(q);
      });
    }

    const roleCodeFilter = String(req.query.roleCode || '').trim().toUpperCase();
    if (roleCodeFilter) {
      enriched = enriched.filter((u) => u.role_code.toUpperCase() === roleCodeFilter);
    }

    const statusFilter = String(req.query.status || '').trim().toUpperCase();
    if (statusFilter === 'ACTIVE') {
      enriched = enriched.filter((u) => u.is_active);
    } else if (statusFilter === 'INACTIVE') {
      enriched = enriched.filter((u) => !u.is_active);
    }

    const invStatusFilter = String(req.query.invitationStatus || '').trim().toUpperCase();
    if (invStatusFilter) {
      enriched = enriched.filter((u) => String(u.invitation_status || '').toUpperCase() === invStatusFilter);
    }

    const total = enriched.length;
    const rawPage = req.query.page;
    const rawLimit = req.query.limit;
    if (rawPage !== undefined || rawLimit !== undefined) {
      const page = rawPage !== undefined ? parsePositiveIntId(rawPage) : 1;
      const limit = rawLimit !== undefined ? parsePositiveIntId(rawLimit) : 25;
      if (!page || !limit || limit > 200) {
        res.status(400).json({ detail: 'Invalid pagination parameters. page must be >= 1 and limit must be between 1 and 200.' });
        return;
      }
      const totalPages = Math.max(1, Math.ceil(total / limit));
      const start = (page - 1) * limit;
      const paged = enriched.slice(start, start + limit);
      res.json({
        users: paged,
        pagination: { page, limit, total, totalPages },
      });
      return;
    }

    res.json({ users: enriched });
  }));

  // Create user via Automated Invitation & Account Activation (no manual password creation)
  router.post('/', requirePermission('user:manage'), asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const { username, email, fullName, phoneNumber, roleCode, assignments, expirationHours } = req.body ?? {};
    const cleanUsername = String(username || '').trim();
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanFullName = String(fullName || '').trim();
    const cleanRoleCode = String(roleCode || '').trim();

    if (!cleanUsername || !cleanEmail || !cleanFullName || !cleanRoleCode) {
      res.status(400).json({ detail: 'Full name, username, official email address, and role are required.' });
      return;
    }
    if (!/^[a-zA-Z0-9_.-]{3,40}$/.test(cleanUsername)) {
      res.status(400).json({ detail: 'Username must be 3-40 characters using letters, numbers, dots, underscores, or hyphens.' });
      return;
    }
    if (!isValidEmail(cleanEmail)) {
      res.status(400).json({ detail: 'Enter a valid official email address.' });
      return;
    }

    const govError = validateActorRoleGovernance(actor, cleanRoleCode);
    if (govError) {
      res.status(403).json({ detail: govError });
      return;
    }

    const role = await db.queryOne<{ id: number; name: string }>(`SELECT id, name FROM roles WHERE code = $1`, [cleanRoleCode]);
    if (!role) {
      res.status(400).json({ detail: `Unknown role code: ${cleanRoleCode}` });
      return;
    }

    const existing = await db.queryOne<{ id: number; username: string; email: string; invitation_status: string | null }>(
      `SELECT id, username, email, invitation_status FROM users WHERE LOWER(username) = LOWER($1) OR LOWER(email) = LOWER($2)`,
      [cleanUsername, cleanEmail]
    );
    if (existing) {
      const sameEmail = existing.email.toLowerCase() === cleanEmail;
      res.status(409).json({
        detail: sameEmail
          ? `An account or pending invitation already exists for email "${cleanEmail}". Use Resend Invitation if the user has not activated yet.`
          : `Username "${cleanUsername}" is already taken.`,
      });
      return;
    }

    const geoCheck = await normalizeAndValidateAssignments(db, actor, cleanRoleCode, assignments);
    if (!geoCheck.ok) {
      res.status(geoCheck.status).json({ detail: geoCheck.detail });
      return;
    }

    const expHours = Math.max(1, Math.min(720, Number(expirationHours || process.env.INVITATION_EXPIRY_HOURS || 72)));
    const expiresAt = new Date(Date.now() + expHours * 3600 * 1000).toISOString();
    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = sha256Hex(rawToken);
    const now = new Date().toISOString();
    // Unusable placeholder until the invited user completes account activation and creates their own password
    const pendingPlaceholderHash = `INVITE_PENDING:${crypto.randomBytes(32).toString('hex')}`;

    let created: { uid: number; invId: number };
    try {
      created = await db.transaction(async (tx) => {
        const uid = await tx.insertReturningId(
          `INSERT INTO users (username, email, full_name, phone_number, password_hash, role_id, is_active, must_change_password, invitation_status)
           VALUES ($1, $2, $3, $4, $5, $6, 0, 0, 'PENDING')`,
          [
            cleanUsername,
            cleanEmail,
            cleanFullName,
            phoneNumber ? String(phoneNumber).trim() : null,
            pendingPlaceholderHash,
            role.id,
          ]
        );

        for (let i = 0; i < geoCheck.assignments.length; i++) {
          const a = geoCheck.assignments[i];
          await tx.execute(
            `INSERT INTO user_geographical_assignments (
              user_id, scope_level, structure_code, region_id, zone_id, woreda_id, settlement_id,
              zone_town_city, administration, administrative_unit_id, is_primary, assigned_by
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
            [
              uid,
              a.scopeLevel,
              a.structureCode,
              a.regionId,
              a.zoneId,
              a.woredaId,
              a.settlementId,
              a.zoneTownCity,
              a.administration,
              a.administrativeUnitId,
              i === 0 ? 1 : 0,
              actor.id,
            ]
          );
        }

        const invId = await tx.insertReturningId(
          `INSERT INTO user_invitations (
            user_id, email, username, role_code, token_hash, status, expires_at, attempt_count, invited_by, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, 'PENDING', $6, 1, $7, $8, $8)`,
          [uid, cleanEmail, cleanUsername, cleanRoleCode, tokenHash, expiresAt, actor.id, now]
        );
        return { uid, invId };
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      const code = typeof err === 'object' && err && 'code' in err ? String((err as { code?: unknown }).code) : '';
      if (/UNIQUE constraint|duplicate key/i.test(msg) || code === '23505') {
        res.status(409).json({
          detail: 'An account with this username or email address already exists.',
        });
        return;
      }
      throw err;
    }

    const snapshot = await getTargetUserSnapshot(db, created.uid);
    const geoSummary = formatAssignmentsSummary(snapshot?.assignments || []);
    const baseAppUrl = resolveBaseAppUrl(req);
    const activationLink = `${baseAppUrl}/activate-account?token=${encodeURIComponent(rawToken)}`;

    const emailRes = await sendUserInvitationEmail(db, {
      recipientEmail: cleanEmail,
      recipientName: cleanFullName,
      username: cleanUsername,
      roleName: role.name,
      geoScope: geoSummary,
      activationLink,
      expiresAt,
      expirationHours: expHours,
      baseAppUrl,
      triggeredByUserId: actor.id,
      secretsToRedact: [rawToken],
    });

    const doneAt = new Date().toISOString();
    const finalStatus = emailRes.ok ? 'SENT' : 'FAILED';
    await db.transaction(async (tx) => {
      await tx.execute(
        `UPDATE user_invitations
         SET status = $1, sent_at = $2, last_error = $3, updated_at = $4
         WHERE id = $5`,
        [finalStatus, emailRes.ok ? doneAt : null, emailRes.errorMessage || null, doneAt, created.invId]
      );
      await tx.execute(
        `UPDATE users SET invitation_status = $1, updated_at = $2 WHERE id = $3`,
        [finalStatus, doneAt, created.uid]
      );
    });

    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: emailRes.ok ? 'USER_INVITATION_CREATED_AND_SENT' : 'USER_INVITATION_CREATED_EMAIL_FAILED',
      entityType: 'user_invitations',
      entityId: created.invId,
      afterState: {
        userId: created.uid,
        username: cleanUsername,
        email: cleanEmail,
        roleCode: cleanRoleCode,
        expiresAt,
        invitationStatus: finalStatus,
        emailError: emailRes.errorMessage || null,
        assignments: geoCheck.assignments,
      },
      req,
    });

    res.status(201).json({
      id: created.uid,
      invitationId: created.invId,
      invitationStatus: finalStatus,
      emailSent: emailRes.ok,
      emailError: emailRes.errorMessage,
      expiresAt,
    });
  }));

  // Get single user details, assigned geography, role permissions, and latest invitation summary
  router.get('/:id', requirePermission('user:read'), asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const targetId = parsePositiveIntId(req.params.id);
    if (!targetId) {
      res.status(400).json({ detail: 'Invalid user ID.' });
      return;
    }

    const target = await getTargetUserSnapshot(db, targetId);
    if (!target) {
      res.status(404).json({ detail: 'User not found.' });
      return;
    }

    // Allow self-read; otherwise enforce RBAC/geo visibility (same scope rules as user list)
    if (target.id !== actor.id && !isNationalOrSuper(actor)) {
      if (target.role_code === 'SUPER_ADMIN') {
        res.status(403).json({ detail: 'Access denied.' });
        return;
      }
      const myRegions = actor.assignments.some((a) => a.scope_level === 'REGION');
      if (!myRegions) {
        const myZones = new Set(actor.assignments.map((a) => normalizeLookupToken(a.zone_town_city || a.zone_name)).filter(Boolean));
        const myAdmins = new Set(
          actor.assignments.filter((a) => a.scope_level === 'ADMINISTRATION').map((a) => normalizeLookupToken(a.administration)).filter(Boolean)
        );
        const myUnits = new Set(actor.assignments.map((a) => a.administrative_unit_id).filter(Boolean));
        const myWoredas = new Set(actor.assignments.map((a) => a.woreda_id).filter(Boolean));
        const overlaps = target.assignments.some(
          (a) =>
            (a.zone_town_city && myZones.has(normalizeLookupToken(a.zone_town_city))) ||
            (a.administration && myAdmins.has(normalizeLookupToken(a.administration))) ||
            (a.administrative_unit_id && myUnits.has(a.administrative_unit_id)) ||
            (a.woreda_id && myWoredas.has(a.woreda_id))
        );
        if (!overlaps) {
          res.status(403).json({ detail: 'Access denied: target user is outside your assigned geographical jurisdiction.' });
          return;
        }
      }
    }

    const permRows = await db.query<{ code: string; resource: string; action: string; description: string }>(
      `SELECT p.code, p.resource, p.action, p.description
       FROM role_permissions rp
       JOIN permissions p ON p.id = rp.permission_id
       WHERE rp.role_id = $1
       ORDER BY p.resource, p.code`,
      [target.role_id]
    );

    const latestInv = await db.queryOne<{
      id: number;
      status: string;
      expires_at: string;
      sent_at: string | null;
      activated_at: string | null;
      revoked_at: string | null;
      attempt_count: number;
      last_error: string | null;
      created_at: string;
    }>(
      `SELECT id, status, expires_at, sent_at, activated_at, revoked_at, attempt_count, last_error, created_at
       FROM user_invitations
       WHERE user_id = $1
       ORDER BY id DESC
       LIMIT 1`,
      [targetId]
    );

    const meta = await db.queryOne<{ last_login_at: string | null; created_at: string; updated_at: string | null }>(
      `SELECT last_login_at, created_at, updated_at FROM users WHERE id = $1`,
      [targetId]
    );

    const effectiveInvitationStatus = computeEffectiveInvitationStatus(target, latestInv);
    res.json({
      user: {
        id: target.id,
        username: target.username,
        email: target.email,
        full_name: target.full_name,
        phone_number: target.phone_number,
        role_id: target.role_id,
        role_code: target.role_code,
        role_name: target.role_name,
        is_active: Boolean(target.is_active),
        invitation_status: effectiveInvitationStatus,
        activated_at: target.activated_at,
        last_login_at: meta?.last_login_at ?? null,
        created_at: meta?.created_at ?? null,
        updated_at: meta?.updated_at ?? null,
        assignments: target.assignments,
        permissions: permRows.map((p) => p.code),
        permissionDetails: permRows,
        invitation: latestInv
          ? {
              ...latestInv,
              status: effectiveInvitationStatus,
            }
          : null,
      },
    });
  }));

  // View latest & historical invitations for a user
  router.get('/:id/invitation', requirePermission('user:read'), asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const targetId = parsePositiveIntId(req.params.id);
    if (!targetId) {
      res.status(400).json({ detail: 'Invalid user ID.' });
      return;
    }
    const target = await getTargetUserSnapshot(db, targetId);
    if (!target) {
      res.status(404).json({ detail: 'User not found.' });
      return;
    }
    const manageCheck = await actorCanManageTargetUser(db, actor, target);
    if (!manageCheck.ok && target.id !== actor.id) {
      res.status(manageCheck.status).json({ detail: manageCheck.detail });
      return;
    }
    const invitations = await db.query<{
      id: number;
      email: string;
      username: string;
      role_code: string;
      status: string;
      expires_at: string;
      sent_at: string | null;
      activated_at: string | null;
      revoked_at: string | null;
      attempt_count: number;
      last_error: string | null;
      created_at: string;
    }>(
      `SELECT id, email, username, role_code, status, expires_at, sent_at, activated_at, revoked_at, attempt_count, last_error, created_at
       FROM user_invitations
       WHERE user_id = $1
       ORDER BY id DESC LIMIT 10`,
      [targetId]
    );
    const effective = invitations.map((inv) => ({
      ...inv,
      status: computeEffectiveInvitationStatus(target, inv),
    }));
    res.json({
      user: {
        id: target.id,
        username: target.username,
        email: target.email,
        fullName: target.full_name,
        roleCode: target.role_code,
        roleName: target.role_name,
        isActive: Boolean(target.is_active),
        invitationStatus: computeEffectiveInvitationStatus(target, invitations[0] || null),
        activatedAt: target.activated_at,
      },
      invitations: effective,
    });
  }));

  // Resend / Retry User Invitation (invalidates prior unused tokens, issues new CSPRNG token)
  router.post('/:id/resend-invitation', requirePermission('user:manage'), asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const targetId = parsePositiveIntId(req.params.id);
    if (!targetId) {
      res.status(400).json({ detail: 'Invalid user ID.' });
      return;
    }
    const target = await getTargetUserSnapshot(db, targetId);
    if (!target) {
      res.status(404).json({ detail: 'User not found.' });
      return;
    }
    const manageCheck = await actorCanManageTargetUser(db, actor, target);
    if (!manageCheck.ok) {
      res.status(manageCheck.status).json({ detail: manageCheck.detail });
      return;
    }
    if (Boolean(target.is_active) && target.invitation_status === 'ACTIVATED') {
      res.status(400).json({ detail: 'This user account is already activated. Use Password Reset if the user needs to change credentials.' });
      return;
    }

    const expHours = Math.max(1, Math.min(720, Number(req.body?.expirationHours || process.env.INVITATION_EXPIRY_HOURS || 72)));
    const expiresAt = new Date(Date.now() + expHours * 3600 * 1000).toISOString();
    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = sha256Hex(rawToken);
    const now = new Date().toISOString();

    const prevCountRow = await db.queryOne<{ max_att: number }>(
      `SELECT COALESCE(MAX(attempt_count), 0) AS max_att FROM user_invitations WHERE user_id = $1`,
      [targetId]
    );
    const nextAttempt = Number(prevCountRow?.max_att || 0) + 1;

    const invId = await db.transaction(async (tx) => {
      await tx.execute(
        `UPDATE user_invitations
         SET status = 'REVOKED', revoked_at = $1, updated_at = $1
         WHERE user_id = $2 AND status IN ('PENDING','SENT','FAILED')`,
        [now, targetId]
      );
      await tx.execute(
        `UPDATE users SET is_active = 0, invitation_status = 'PENDING', updated_at = $1 WHERE id = $2`,
        [now, targetId]
      );
      return tx.insertReturningId(
        `INSERT INTO user_invitations (
          user_id, email, username, role_code, token_hash, status, expires_at, attempt_count, invited_by, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, 'PENDING', $6, $7, $8, $9, $9)`,
        [targetId, target.email, target.username, target.role_code, tokenHash, expiresAt, nextAttempt, actor.id, now]
      );
    });

    const baseAppUrl = resolveBaseAppUrl(req);
    const activationLink = `${baseAppUrl}/activate-account?token=${encodeURIComponent(rawToken)}`;
    const geoSummary = formatAssignmentsSummary(target.assignments);

    const emailRes = await sendUserInvitationEmail(db, {
      recipientEmail: target.email,
      recipientName: target.full_name,
      username: target.username,
      roleName: target.role_name,
      geoScope: geoSummary,
      activationLink,
      expiresAt,
      expirationHours: expHours,
      baseAppUrl,
      triggeredByUserId: actor.id,
      secretsToRedact: [rawToken],
    });

    const doneAt = new Date().toISOString();
    const finalStatus = emailRes.ok ? 'SENT' : 'FAILED';
    await db.transaction(async (tx) => {
      await tx.execute(
        `UPDATE user_invitations SET status = $1, sent_at = $2, last_error = $3, updated_at = $4 WHERE id = $5`,
        [finalStatus, emailRes.ok ? doneAt : null, emailRes.errorMessage || null, doneAt, invId]
      );
      await tx.execute(`UPDATE users SET invitation_status = $1, updated_at = $2 WHERE id = $3`, [finalStatus, doneAt, targetId]);
    });

    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: emailRes.ok ? 'USER_INVITATION_RESENT' : 'USER_INVITATION_RESEND_FAILED',
      entityType: 'user_invitations',
      entityId: invId,
      afterState: { userId: targetId, email: target.email, invitationStatus: finalStatus, emailError: emailRes.errorMessage || null },
      req,
    });

    res.json({
      ok: emailRes.ok,
      invitationId: invId,
      invitationStatus: finalStatus,
      emailSent: emailRes.ok,
      emailError: emailRes.errorMessage,
      expiresAt,
    });
  }));

  // Revoke Pending User Invitation
  router.post('/:id/revoke-invitation', requirePermission('user:manage'), asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const targetId = parsePositiveIntId(req.params.id);
    if (!targetId) {
      res.status(400).json({ detail: 'Invalid user ID.' });
      return;
    }
    const target = await getTargetUserSnapshot(db, targetId);
    if (!target) {
      res.status(404).json({ detail: 'User not found.' });
      return;
    }
    const manageCheck = await actorCanManageTargetUser(db, actor, target);
    if (!manageCheck.ok) {
      res.status(manageCheck.status).json({ detail: manageCheck.detail });
      return;
    }
    if (Boolean(target.is_active) && target.invitation_status === 'ACTIVATED') {
      res.status(400).json({ detail: 'Cannot revoke invitation for an already activated user. Use Deactivate instead.' });
      return;
    }

    const now = new Date().toISOString();
    await db.transaction(async (tx) => {
      await tx.execute(
        `UPDATE user_invitations
         SET status = 'REVOKED', revoked_at = $1, updated_at = $1
         WHERE user_id = $2 AND status IN ('PENDING','SENT','FAILED')`,
        [now, targetId]
      );
      await tx.execute(`UPDATE users SET is_active = 0, invitation_status = 'REVOKED', updated_at = $1 WHERE id = $2`, [now, targetId]);
    });

    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'USER_INVITATION_REVOKED',
      entityType: 'users',
      entityId: targetId,
      afterState: { username: target.username, email: target.email },
      req,
    });

    res.json({ ok: true, invitationStatus: 'REVOKED' });
  }));

  // Update user role, profile, or geographical assignments (Change Role & Geographical Assignment)
  router.put('/:id', requirePermission('user:manage'), asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const targetId = parsePositiveIntId(req.params.id);
    if (!targetId) {
      res.status(400).json({ detail: 'Invalid user ID.' });
      return;
    }
    const target = await getTargetUserSnapshot(db, targetId);
    if (!target) {
      res.status(404).json({ detail: 'User not found.' });
      return;
    }

    const manageCheck = await actorCanManageTargetUser(db, actor, target);
    if (!manageCheck.ok) {
      res.status(manageCheck.status).json({ detail: manageCheck.detail });
      return;
    }

    const { fullName, phoneNumber, roleCode, assignments } = req.body ?? {};
    let nextRoleId = target.role_id;
    const nextRoleCode = roleCode ? String(roleCode) : target.role_code;

    if (roleCode) {
      const govError = validateActorRoleGovernance(actor, nextRoleCode);
      if (govError) {
        res.status(403).json({ detail: govError });
        return;
      }
      const role = await db.queryOne<{ id: number }>(`SELECT id FROM roles WHERE code = $1`, [nextRoleCode]);
      if (!role) {
        res.status(400).json({ detail: 'Invalid role code.' });
        return;
      }
      nextRoleId = role.id;
    }

    let normalizedAssignments: NormalizedGeoAssignment[] | null = null;
    if (Array.isArray(assignments)) {
      const geoCheck = await normalizeAndValidateAssignments(db, actor, nextRoleCode, assignments);
      if (!geoCheck.ok) {
        res.status(geoCheck.status).json({ detail: geoCheck.detail });
        return;
      }
      normalizedAssignments = geoCheck.assignments;
    }

    await db.transaction(async (tx) => {
      const nextPhone =
        phoneNumber !== undefined ? (phoneNumber ? String(phoneNumber).trim() : null) : target.phone_number;
      await tx.execute(
        `UPDATE users SET full_name = COALESCE($1, full_name), phone_number = $2, role_id = $3, updated_at = $4 WHERE id = $5`,
        [fullName ? String(fullName).trim() : null, nextPhone, nextRoleId, new Date().toISOString(), targetId]
      );

      if (normalizedAssignments !== null) {
        await tx.execute(`DELETE FROM user_geographical_assignments WHERE user_id = $1`, [targetId]);
        for (let i = 0; i < normalizedAssignments.length; i++) {
          const a = normalizedAssignments[i];
          await tx.execute(
            `INSERT INTO user_geographical_assignments (
              user_id, scope_level, structure_code, region_id, zone_id, woreda_id, settlement_id,
              zone_town_city, administration, administrative_unit_id, is_primary, assigned_by
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
            [
              targetId,
              a.scopeLevel,
              a.structureCode,
              a.regionId,
              a.zoneId,
              a.woredaId,
              a.settlementId,
              a.zoneTownCity,
              a.administration,
              a.administrativeUnitId,
              i === 0 ? 1 : 0,
              actor.id,
            ]
          );
        }
      }
    });

    const updatedTarget = await getTargetUserSnapshot(db, targetId);
    const roleOrGeoChanged = Boolean(roleCode && roleCode !== target.role_code) || normalizedAssignments !== null;

    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: roleOrGeoChanged ? 'USER_ROLE_GEO_UPDATED' : 'USER_UPDATED',
      entityType: 'users',
      entityId: targetId,
      beforeState: {
        username: target.username,
        previousRole: target.role_code,
        previousAssignments: target.assignments,
      },
      afterState: {
        username: target.username,
        newRole: updatedTarget?.role_code ?? nextRoleCode,
        newAssignments: updatedTarget?.assignments ?? target.assignments,
        fullName: updatedTarget?.full_name,
      },
      req,
    });
    res.json({ ok: true, user: updatedTarget });
  }));

  // Activate / deactivate user
  router.patch('/:id/status', requirePermission('user:manage'), asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const targetId = parsePositiveIntId(req.params.id);
    if (!targetId) {
      res.status(400).json({ detail: 'Invalid user ID.' });
      return;
    }
    if (targetId === actor.id) {
      res.status(400).json({ detail: 'You cannot deactivate your own account.' });
      return;
    }

    const target = await getTargetUserSnapshot(db, targetId);
    if (!target) {
      res.status(404).json({ detail: 'User not found.' });
      return;
    }
    const manageCheck = await actorCanManageTargetUser(db, actor, target);
    if (!manageCheck.ok) {
      res.status(manageCheck.status).json({ detail: manageCheck.detail });
      return;
    }

    const { isActive } = req.body ?? {};
    const activeInt = isActive ? 1 : 0;
    if (activeInt === 1 && !isValidPasswordHash(target.password_hash)) {
      res.status(400).json({
        detail: 'This invited user has not completed account activation and password setup yet. Use Resend Invitation instead.',
      });
      return;
    }
    const now = new Date().toISOString();

    await db.transaction(async (tx) => {
      await tx.execute(`UPDATE users SET is_active = $1, updated_at = $2 WHERE id = $3`, [activeInt, now, targetId]);
      if (!activeInt) {
        await tx.execute(`UPDATE user_sessions SET revoked_at = $1 WHERE user_id = $2 AND revoked_at IS NULL`, [now, targetId]);
      }
    });

    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: activeInt ? 'USER_ACTIVATED' : 'USER_DEACTIVATED',
      entityType: 'users',
      entityId: targetId,
      beforeState: { username: target.username, roleCode: target.role_code, isActive: Boolean(target.is_active) },
      afterState: { username: target.username, roleCode: target.role_code, isActive: Boolean(activeInt) },
      req,
    });
    res.json({ ok: true });
  }));

  // Admin-initiated password reset token generation
  router.post('/:id/password-reset-token', requirePermission('user:manage'), asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const targetId = parsePositiveIntId(req.params.id);
    if (!targetId) {
      res.status(400).json({ detail: 'Invalid user ID.' });
      return;
    }
    const target = await getTargetUserSnapshot(db, targetId);
    if (!target) {
      res.status(404).json({ detail: 'User not found.' });
      return;
    }

    const manageCheck = await actorCanManageTargetUser(db, actor, target);
    if (!manageCheck.ok) {
      res.status(manageCheck.status).json({ detail: manageCheck.detail });
      return;
    }

    const rawToken = crypto.randomBytes(24).toString('base64url');
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    await db.execute(
      `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at, created_by)
       VALUES ($1, $2, $3, $4)`,
      [targetId, sha256Hex(rawToken), expiresAt, actor.id]
    );

    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'PASSWORD_RESET_TOKEN_ISSUED',
      entityType: 'users',
      entityId: targetId,
      afterState: { targetUsername: target.username, targetRole: target.role_code },
      req,
    });

    const baseAppUrl = resolveBaseAppUrl(req);
    void sendEmailNotification(db, {
      eventKey: 'ADMIN_PASSWORD_RESET',
      recipients: [{ email: target.email, name: target.full_name }],
      variables: {
        user_name: target.full_name,
        username: target.username,
        reset_link: `${baseAppUrl}/?resetToken=${encodeURIComponent(rawToken)}`,
      },
      secretsToRedact: [rawToken],
      triggeredByUserId: actor.id,
    }).catch(() => undefined);

    res.json({ resetToken: rawToken, expiresAt, username: target.username });
  }));

  // View & revoke user sessions (Admin)
  router.get('/:id/sessions', requirePermission('user:read'), asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const targetId = parsePositiveIntId(req.params.id);
    if (!targetId) {
      res.status(400).json({ detail: 'Invalid user ID.' });
      return;
    }
    const target = await getTargetUserSnapshot(db, targetId);
    if (!target) {
      res.status(404).json({ detail: 'User not found.' });
      return;
    }
    const manageCheck = await actorCanManageTargetUser(db, actor, target);
    if (!manageCheck.ok) {
      res.status(manageCheck.status).json({ detail: manageCheck.detail });
      return;
    }
    const sessions = await db.query(
      `SELECT id, ip_address, user_agent, created_at, expires_at, revoked_at
       FROM user_sessions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20`,
      [targetId]
    );
    res.json({ sessions });
  }));

  router.post('/:id/sessions/revoke-all', requirePermission('user:manage'), asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const targetId = parsePositiveIntId(req.params.id);
    if (!targetId) {
      res.status(400).json({ detail: 'Invalid user ID.' });
      return;
    }
    const target = await getTargetUserSnapshot(db, targetId);
    if (!target) {
      res.status(404).json({ detail: 'User not found.' });
      return;
    }
    const manageCheck = await actorCanManageTargetUser(db, actor, target);
    if (!manageCheck.ok) {
      res.status(manageCheck.status).json({ detail: manageCheck.detail });
      return;
    }

    await db.execute(`UPDATE user_sessions SET revoked_at = $1 WHERE user_id = $2 AND revoked_at IS NULL`, [
      new Date().toISOString(),
      targetId,
    ]);
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'USER_SESSIONS_REVOKED_ALL',
      entityType: 'users',
      entityId: targetId,
      afterState: { targetUsername: target.username },
      req,
    });
    res.json({ ok: true });
  }));

  // Permanently Delete User (distinct from Deactivate; preserves campaign history & audit logs via attribution snapshots)
  router.delete('/:id', requirePermission('user:manage'), asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const targetId = parsePositiveIntId(req.params.id);
    if (!targetId) {
      res.status(400).json({ detail: 'Invalid user ID.' });
      return;
    }

    if (targetId === actor.id) {
      res.status(400).json({ detail: 'You cannot permanently delete your own active account.' });
      return;
    }

    const target = await getTargetUserSnapshot(db, targetId);
    if (!target) {
      res.status(404).json({ detail: 'User not found.' });
      return;
    }

    const manageCheck = await actorCanManageTargetUser(db, actor, target);
    if (!manageCheck.ok) {
      res.status(manageCheck.status).json({ detail: manageCheck.detail });
      return;
    }

    // Never allow deleting the last active SUPER_ADMIN
    if (target.role_code === 'SUPER_ADMIN') {
      const remainingSupers = await db.queryOne<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt
         FROM users u
         JOIN roles r ON r.id = u.role_id
         WHERE r.code = 'SUPER_ADMIN' AND u.is_active = 1 AND u.id <> $1`,
        [targetId]
      );
      if (Number(remainingSupers?.cnt || 0) === 0) {
        res.status(409).json({
          detail: 'Cannot delete the last active Super Administrator account. Assign another active Super Administrator first.',
        });
        return;
      }
    }

    const reason = String(req.body?.reason || req.query.reason || '').trim() || 'Administrative permanent deletion';
    const deletedAt = new Date().toISOString();
    const preservedLabel = `${target.full_name} (Deleted User)`;

    await db.transaction(async (tx) => {
      // 1. Preserve historical attribution snapshots on report audit/submission tables before clearing FK
      await tx.execute(
        `UPDATE report_submissions
         SET submitted_by_username = COALESCE(submitted_by_username, $1),
             submitted_by_name = COALESCE(submitted_by_name, $2),
             submitted_by = NULL
         WHERE submitted_by = $3`,
        [target.username, preservedLabel, targetId]
      );
      await tx.execute(
        `UPDATE report_approvals
         SET actor_username = COALESCE(actor_username, $1),
             actor_name = COALESCE(actor_name, $2),
             actor_id = NULL
         WHERE actor_id = $3`,
        [target.username, preservedLabel, targetId]
      );
      await tx.execute(
        `UPDATE report_correction_requests
         SET requested_by_username = COALESCE(requested_by_username, $1),
             requested_by_name = COALESCE(requested_by_name, $2),
             requested_by = NULL
         WHERE requested_by = $3`,
        [target.username, preservedLabel, targetId]
      );

      // 2. Null out nullable user references across all historical operational & config tables (preserves records intact)
      const nullifyRefs: Array<[string, string]> = [
        ['daily_reports', 'created_by'],
        ['daily_reports', 'submitted_by'],
        ['daily_reports', 'reviewed_by'],
        ['daily_reports', 'approved_by'],
        ['campaign_years', 'created_by'],
        ['campaigns', 'created_by'],
        ['campaign_targets', 'created_by'],
        ['vaccine_transactions', 'recorded_by'],
        ['security_affected_areas', 'responsible_officer_id'],
        ['surveillance_alerts', 'created_by'],
        ['zero_dose_records', 'recorded_by'],
        ['under_vaccinated_records', 'recorded_by'],
        ['operational_alerts', 'acknowledged_by'],
        ['operational_alerts', 'resolved_by'],
        ['import_batches', 'uploaded_by'],
        ['import_batches', 'rolled_back_by'],
        ['excel_sync_jobs', 'uploaded_by'],
        ['excel_sync_jobs', 'confirmed_by'],
        ['excel_sync_jobs', 'rolled_back_by'],
        ['backup_records', 'triggered_by'],
        ['system_settings', 'updated_by'],
        ['role_settings_visibility', 'updated_by'],
        ['branding_settings', 'updated_by'],
        ['email_templates', 'updated_by'],
        ['email_notification_settings', 'updated_by'],
        ['email_logs', 'triggered_by_user_id'],
        ['administrative_unit_mappings', 'mapped_by'],
        ['administrative_import_history', 'imported_by'],
        ['user_geographical_assignments', 'assigned_by'],
        ['user_invitations', 'invited_by'],
        ['password_reset_tokens', 'created_by'],
      ];
      for (const [tbl, col] of nullifyRefs) {
        await tx.execute(`UPDATE ${tbl} SET ${col} = NULL WHERE ${col} = $1`, [targetId]).catch(() => undefined);
      }

      // Preserve audit logs permanently with readable username snapshot
      await tx.execute(
        `UPDATE audit_logs SET actor_username = COALESCE(actor_username, $1), actor_user_id = NULL WHERE actor_user_id = $2`,
        [target.username, targetId]
      );

      // 3. Remove active auth tokens, sessions, assignments, invitations, notifications
      await tx.execute(`DELETE FROM user_sessions WHERE user_id = $1`, [targetId]);
      await tx.execute(`DELETE FROM password_reset_tokens WHERE user_id = $1`, [targetId]);
      await tx.execute(`DELETE FROM user_invitations WHERE user_id = $1`, [targetId]);
      await tx.execute(`DELETE FROM user_geographical_assignments WHERE user_id = $1`, [targetId]);
      await tx.execute(`DELETE FROM notifications WHERE recipient_user_id = $1`, [targetId]);

      // 4. Permanently delete the user account record
      await tx.execute(`DELETE FROM users WHERE id = $1`, [targetId]);
    });

    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'USER_PERMANENTLY_DELETED',
      entityType: 'users',
      entityId: targetId,
      beforeState: {
        id: target.id,
        username: target.username,
        email: target.email,
        fullName: target.full_name,
        roleCode: target.role_code,
        isActive: Boolean(target.is_active),
        assignments: target.assignments,
      },
      afterState: {
        deletedBy: actor.username,
        deletedAt,
        reason,
        historyPreservedAs: preservedLabel,
      },
      req,
    });

    res.json({
      ok: true,
      deletedUserId: targetId,
      username: target.username,
      reason,
      deletedAt,
    });
  }));

  return router;
}
