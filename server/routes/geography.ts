import express, { type Request, type Response } from 'express';
import type { DbClient } from '../db/client.ts';
import {
  buildWoredaScopeFilter,
  canAccessWoreda,
  createAuthMiddleware,
  recordAuditLog,
  requirePermission,
} from '../middleware/auth.ts';
import { asyncHandler } from '../utils/asyncHandler.ts';
import {
  filterUnitsByUserAndSelection,
  loadNewOromiaUnits,
  normalizeLookupToken,
} from '../utils/newOromiaScope.ts';

export function createGeographyRouter(db: DbClient) {
  const router = express.Router();
  const requireAuth = createAuthMiddleware(db);
  router.use(requireAuth);

  // Full NEW_OROMIA hierarchy (Zone / Town / City -> Administration -> Woreda)
  router.get('/hierarchy', asyncHandler(async (req: Request, res: Response) => {
    const user = req.authUser!;
    const zoneTownCity = req.query.zoneTownCity ? String(req.query.zoneTownCity).trim() : null;
    const administration = req.query.administration ? String(req.query.administration).trim() : null;
    const search = req.query.search ? String(req.query.search).trim() : null;

    const allUnits = await loadNewOromiaUnits(db);
    const scopedAll = filterUnitsByUserAndSelection(allUnits, user);
    const filtered = filterUnitsByUserAndSelection(allUnits, user, {
      zoneTownCity,
      administration,
      search,
    });

    const zones = Array.from(new Set(scopedAll.map((u) => u.zone_town_city))).sort((a, b) => a.localeCompare(b));
    const filteredZones = Array.from(new Set(filtered.map((u) => u.zone_town_city))).sort((a, b) => a.localeCompare(b));

    const adminSource = zoneTownCity
      ? scopedAll.filter((u) => normalizeLookupToken(u.zone_town_city) === normalizeLookupToken(zoneTownCity))
      : scopedAll;
    const administrations = Array.from(
      new Map(
        adminSource.map((u) => [
          `${u.zone_town_city}|||${u.administration}`,
          {
            zoneTownCity: u.zone_town_city,
            administration: u.administration,
            administrationFullName: u.administration_full_name,
          },
        ])
      ).values()
    ).sort((a, b) => a.administrationFullName.localeCompare(b.administrationFullName));

    res.json({
      structureCode: 'NEW_OROMIA',
      region: 'Oromia',
      zones,
      filteredZones,
      administrations,
      units: filtered.map((u) => ({
        id: Number(u.id),
        zoneTownCity: u.zone_town_city,
        zone_town_city: u.zone_town_city,
        administration: u.administration,
        administrationFullName: u.administration_full_name,
        administration_full_name: u.administration_full_name,
        woredaName: u.woreda_name,
        woreda_name: u.woreda_name,
        oldWoredaId: u.mapped_old_woreda_id ?? u.old_woreda_id ?? null,
        old_woreda_id: u.mapped_old_woreda_id ?? u.old_woreda_id ?? null,
      })),
    });
  }));

  router.get('/regions', asyncHandler(async (_req: Request, res: Response) => {
    const regions = await db.query(`SELECT id, code, name, is_active FROM regions WHERE is_active = 1 ORDER BY name`);
    res.json({ regions });
  }));

  // Zones / Town / City exclusively from NEW_OROMIA structure
  router.get('/zones', asyncHandler(async (req: Request, res: Response) => {
    const user = req.authUser!;
    const search = req.query.search ? String(req.query.search).trim() : null;
    const allUnits = await loadNewOromiaUnits(db);
    const scoped = filterUnitsByUserAndSelection(allUnits, user, { search });

    const seen = new Map<string, { id: number; zone_town_city: string; name: string; region_id: number; region_name: string; zone_type: string; units_count: number; administrations_count: number }>();
    const adminSets = new Map<string, Set<string>>();
    let idx = 1;
    for (const u of scoped) {
      const k = u.zone_town_city;
      if (!seen.has(k)) {
        seen.set(k, {
          id: idx++,
          zone_town_city: k,
          name: k,
          region_id: 1,
          region_name: 'Oromia',
          zone_type: 'ZONE_TOWN_CITY',
          units_count: 0,
          administrations_count: 0,
        });
        adminSets.set(k, new Set());
      }
      const entry = seen.get(k)!;
      entry.units_count += 1;
      adminSets.get(k)!.add(u.administration);
    }
    const zones = Array.from(seen.values())
      .map((z) => ({ ...z, administrations_count: adminSets.get(z.zone_town_city)?.size || 0 }))
      .sort((a, b) => a.name.localeCompare(b.name));

    res.json({ zones, structureCode: 'NEW_OROMIA' });
  }));

  // Administrations exclusively from NEW_OROMIA structure (filtered by optional zoneTownCity & search)
  router.get('/administrations', asyncHandler(async (req: Request, res: Response) => {
    const user = req.authUser!;
    const zoneTownCity = req.query.zoneTownCity ? String(req.query.zoneTownCity).trim() : null;
    const search = req.query.search ? String(req.query.search).trim() : null;
    const allUnits = await loadNewOromiaUnits(db);
    const scoped = filterUnitsByUserAndSelection(allUnits, user, { zoneTownCity, search });

    const map = new Map<string, { zone_town_city: string; administration: string; administration_full_name: string; woredas_count: number }>();
    for (const u of scoped) {
      const k = `${u.zone_town_city}|||${u.administration}`;
      if (!map.has(k)) {
        map.set(k, {
          zone_town_city: u.zone_town_city,
          administration: u.administration,
          administration_full_name: u.administration_full_name,
          woredas_count: 0,
        });
      }
      map.get(k)!.woredas_count += 1;
    }

    const administrations = Array.from(map.values()).sort((a, b) =>
      a.administration_full_name.localeCompare(b.administration_full_name)
    );
    res.json({ administrations, structureCode: 'NEW_OROMIA' });
  }));

  // Woredas exclusively from NEW_OROMIA structure (id = administrative_structure_units.id)
  router.get('/woredas', asyncHandler(async (req: Request, res: Response) => {
    const user = req.authUser!;
    const zoneTownCity = req.query.zoneTownCity ? String(req.query.zoneTownCity).trim() : req.query.zone ? String(req.query.zone).trim() : null;
    const administration = req.query.administration ? String(req.query.administration).trim() : null;
    const search = req.query.search ? String(req.query.search).trim() : null;

    const allUnits = await loadNewOromiaUnits(db);
    const scoped = filterUnitsByUserAndSelection(allUnits, user, {
      zoneTownCity,
      administration,
      search,
    });

    const woredas = scoped.map((u) => ({
      id: Number(u.id),
      administrative_unit_id: Number(u.id),
      name: u.woreda_name,
      woreda_name: u.woreda_name,
      zone_town_city: u.zone_town_city,
      zone_name: u.zone_town_city,
      administration: u.administration,
      administration_full_name: u.administration_full_name,
      region_id: 1,
      region_name: 'Oromia',
      display_order: u.display_order,
      old_woreda_id: u.mapped_old_woreda_id ?? u.old_woreda_id ?? null,
    }));

    res.json({ woredas, structureCode: 'NEW_OROMIA' });
  }));

  router.get('/settlements', asyncHandler(async (req: Request, res: Response) => {
    const user = req.authUser!;
    const woredaId = req.query.woredaId ? Number(req.query.woredaId) : null;
    const unitId = req.query.administrativeUnitId ? Number(req.query.administrativeUnitId) : null;
    const securityOnly = req.query.securityOnly === 'true';
    const params: unknown[] = [];
    let idx = 1;
    let where = 's.is_active = 1';
    if (woredaId) {
      where += ` AND s.woreda_id = $${idx++}`;
      params.push(woredaId);
    }
    if (unitId) {
      where += ` AND EXISTS (SELECT 1 FROM administrative_unit_mappings aum WHERE aum.new_unit_id = $${idx++} AND aum.old_woreda_id = s.woreda_id)`;
      params.push(unitId);
    }
    if (securityOnly) {
      where += ' AND s.is_security_affected = 1';
    }
    const scope = buildWoredaScopeFilter(user, idx, 'w.id', 'z.id', 'z.region_id');

    const settlements = await db.query(
      `SELECT s.id, s.woreda_id, s.code, s.name, s.kebele_name, s.latitude, s.longitude,
              s.coords_verified, s.is_security_affected,
              w.name AS woreda_name, z.id AS zone_id, z.name AS zone_name, r.name AS region_name
       FROM settlements s
       JOIN woredas w ON w.id = s.woreda_id
       JOIN zones z ON z.id = w.zone_id
       JOIN regions r ON r.id = z.region_id
       WHERE ${where} AND ${scope.sql}
       ORDER BY z.name, w.name, s.name`,
      [...params, ...scope.params]
    );
    res.json({ settlements });
  }));

  // Update verified settlement coordinates (requires security_area:manage)
  router.patch('/settlements/:id/coordinates', requirePermission('security_area:manage'), asyncHandler(async (req: Request, res: Response) => {
    const user = req.authUser!;
    const settlementId = Number(req.params.id);
    if (!Number.isInteger(settlementId) || settlementId <= 0) {
      res.status(400).json({ detail: 'Invalid settlement ID.' });
      return;
    }
    const { latitude, longitude, coordsVerified, kebeleName } = req.body ?? {};

    const sRow = await db.queryOne<{ id: number; woreda_id: number }>(
      `SELECT id, woreda_id FROM settlements WHERE id = $1`,
      [settlementId]
    );
    if (!sRow) {
      res.status(404).json({ detail: 'Settlement not found.' });
      return;
    }
    if (!(await canAccessWoreda(db, user, sRow.woreda_id))) {
      res.status(403).json({ detail: 'Access denied outside your assigned geographical area.' });
      return;
    }

    const lat = latitude != null && latitude !== '' ? Number(latitude) : null;
    const lng = longitude != null && longitude !== '' ? Number(longitude) : null;
    if (lat != null && (lat < 3 || lat > 15)) {
      res.status(400).json({ detail: 'Latitude must be valid for Ethiopia/Oromia (3° to 15° N).' });
      return;
    }
    if (lng != null && (lng < 33 || lng > 48)) {
      res.status(400).json({ detail: 'Longitude must be valid for Ethiopia/Oromia (33° to 48° E).' });
      return;
    }

    await db.execute(
      `UPDATE settlements SET latitude = $1, longitude = $2, coords_verified = $3, kebele_name = COALESCE($4, kebele_name), updated_at = $5 WHERE id = $6`,
      [lat, lng, coordsVerified && lat != null && lng != null ? 1 : 0, kebeleName || null, new Date().toISOString(), settlementId]
    );
    await recordAuditLog(db, {
      actorUserId: user.id,
      actorUsername: user.username,
      action: 'SETTLEMENT_COORDS_UPDATED',
      entityType: 'settlements',
      entityId: settlementId,
      afterState: { latitude: lat, longitude: lng, coordsVerified },
      req,
    });
    res.json({ ok: true });
  }));

  return router;
}
