import type { DbClient } from '../db/client.ts';
import type { AuthUser } from '../middleware/auth.ts';

export const NEW_OROMIA_CODE = 'NEW_OROMIA';

export interface NewOromiaUnit {
  id: number;
  structure_id: number;
  zone_town_city: string;
  administration: string;
  administration_full_name: string;
  woreda_name: string;
  old_zone_id: number | null;
  old_woreda_id: number | null;
  display_order: number | null;
  is_active: number;
  mapped_old_woreda_id: number | null;
  mapping_status: string | null;
}

export function normalizeLookupToken(input: string | null | undefined): string {
  return String(input || '')
    .trim()
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function resolveActiveCampaignId(db: DbClient, requested?: unknown): Promise<number> {
  const num = Number(requested);
  if (Number.isFinite(num) && num > 0) {
    const exists = await db.queryOne<{ id: number }>(`SELECT id FROM campaigns WHERE id = $1`, [Math.trunc(num)]);
    if (exists) return Number(exists.id);
  }
  const active = await db.queryOne<{ id: number }>(
    `SELECT id FROM campaigns
     WHERE status = 'ACTIVE'
     ORDER BY campaign_year DESC, round_number ASC, id DESC LIMIT 1`
  );
  if (active) return Number(active.id);
  const latest = await db.queryOne<{ id: number }>(
    `SELECT id FROM campaigns ORDER BY campaign_year DESC, round_number ASC, id DESC LIMIT 1`
  );
  if (latest) return Number(latest.id);
  throw new Error('No campaign rounds are currently configured.');
}

export async function getNewOromiaStructureId(db: DbClient): Promise<number | null> {
  const row = await db.queryOne<{ id: number }>(
    `SELECT id FROM administrative_structures WHERE code = 'NEW_OROMIA' LIMIT 1`
  );
  return row ? Number(row.id) : null;
}

export async function loadNewOromiaUnits(db: DbClient): Promise<NewOromiaUnit[]> {
  return db.query<NewOromiaUnit>(
    `SELECT u.id, u.structure_id, u.zone_town_city, u.administration, u.administration_full_name,
            u.woreda_name, u.old_zone_id, u.old_woreda_id, u.display_order, u.is_active,
            m.old_woreda_id AS mapped_old_woreda_id,
            m.mapping_status
     FROM administrative_structure_units u
     JOIN administrative_structures s ON s.id = u.structure_id
     LEFT JOIN administrative_unit_mappings m ON m.new_unit_id = u.id
     WHERE s.code = 'NEW_OROMIA' AND u.is_active = 1
     ORDER BY u.zone_town_city, u.administration_full_name, COALESCE(u.display_order, 99999), u.woreda_name`
  );
}

export function userHasNationalAccess(user: AuthUser): boolean {
  if (user.roleCode === 'SUPER_ADMIN') return true;
  return user.assignments.some((a) => a.scope_level === 'NATIONAL');
}

/**
 * Backend RBAC enforcement against NEW_OROMIA parent-child hierarchy:
 *   Region -> Zone / Town / City -> Administration -> Woreda (administrative_unit_id)
 */
export function canUserAccessNewUnit(user: AuthUser, unit: Pick<NewOromiaUnit, 'id' | 'zone_town_city' | 'administration' | 'old_woreda_id' | 'mapped_old_woreda_id'>): boolean {
  if (userHasNationalAccess(user)) return true;
  if (!user.assignments || user.assignments.length === 0) return false;

  const uZone = normalizeLookupToken(unit.zone_town_city);
  const uAdmin = normalizeLookupToken(unit.administration);

  for (const a of user.assignments) {
    if (a.scope_level === 'NATIONAL') return true;
    if (a.scope_level === 'REGION') return true; // All active units in this system belong to Oromia Region

    if (a.scope_level === 'ZONE') {
      if (a.zone_town_city && normalizeLookupToken(a.zone_town_city) === uZone) return true;
      if (a.zone_name && normalizeLookupToken(a.zone_name) === uZone) return true;
    }

    if (a.scope_level === 'ADMINISTRATION') {
      const aZone = normalizeLookupToken(a.zone_town_city);
      const aAdmin = normalizeLookupToken(a.administration);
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

export function filterUnitsByUserAndSelection(
  units: NewOromiaUnit[],
  user: AuthUser,
  opts: {
    zoneTownCity?: string | null;
    administration?: string | null;
    unitId?: number | null;
    search?: string | null;
  } = {}
): NewOromiaUnit[] {
  const zFilter = normalizeLookupToken(opts.zoneTownCity);
  const aFilter = normalizeLookupToken(opts.administration);
  const qFilter = normalizeLookupToken(opts.search);

  return units.filter((u) => {
    if (!canUserAccessNewUnit(user, u)) return false;
    if (opts.unitId != null && Number(u.id) !== Number(opts.unitId)) return false;
    if (zFilter && normalizeLookupToken(u.zone_town_city) !== zFilter) return false;
    if (aFilter) {
      const uAdm = normalizeLookupToken(u.administration);
      const uAdmFull = normalizeLookupToken(u.administration_full_name);
      if (uAdm !== aFilter && uAdmFull !== aFilter) return false;
    }
    if (qFilter) {
      const haystack = normalizeLookupToken(
        `${u.zone_town_city} ${u.administration} ${u.administration_full_name} ${u.woreda_name}`
      );
      if (!haystack.includes(qFilter)) return false;
    }
    return true;
  });
}

export function buildNewUnitScopeSql(
  user: AuthUser,
  startParamIndex: number,
  alias = 'u'
): { sql: string; params: unknown[]; nextIndex: number } {
  if (userHasNationalAccess(user)) {
    return { sql: '1=1', params: [], nextIndex: startParamIndex };
  }
  if (!user.assignments || user.assignments.length === 0) {
    return { sql: '1=0', params: [], nextIndex: startParamIndex };
  }

  const parts: string[] = [];
  const params: unknown[] = [];
  let idx = startParamIndex;

  for (const a of user.assignments) {
    if (a.scope_level === 'REGION') {
      return { sql: '1=1', params: [], nextIndex: startParamIndex };
    }
    if (a.scope_level === 'ZONE') {
      const zName = a.zone_town_city || a.zone_name;
      if (zName) {
        parts.push(`LOWER(${alias}.zone_town_city) = LOWER($${idx++})`);
        params.push(zName.trim());
      }
    } else if (a.scope_level === 'ADMINISTRATION' && a.administration) {
      if (a.zone_town_city) {
        parts.push(`(LOWER(${alias}.zone_town_city) = LOWER($${idx++}) AND LOWER(${alias}.administration) = LOWER($${idx++}))`);
        params.push(a.zone_town_city.trim(), a.administration.trim());
      } else {
        parts.push(`LOWER(${alias}.administration) = LOWER($${idx++})`);
        params.push(a.administration.trim());
      }
    } else if (a.scope_level === 'WOREDA' || a.scope_level === 'SETTLEMENT') {
      if (a.administrative_unit_id != null) {
        parts.push(`${alias}.id = $${idx++}`);
        params.push(Number(a.administrative_unit_id));
      } else if (a.woreda_id != null) {
        parts.push(`EXISTS (SELECT 1 FROM administrative_unit_mappings aum WHERE aum.new_unit_id = ${alias}.id AND aum.old_woreda_id = $${idx++} AND aum.mapping_status = 'CONFIRMED')`);
        params.push(Number(a.woreda_id));
      }
    }
  }

  if (parts.length === 0) {
    return { sql: '1=0', params: [], nextIndex: startParamIndex };
  }
  return { sql: `(${parts.join(' OR ')})`, params, nextIndex: idx };
}
