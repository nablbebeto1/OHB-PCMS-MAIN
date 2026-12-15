import express, { type Request, type Response } from 'express';
import type { DbClient } from '../db/client.ts';
import {
  buildWoredaScopeFilter,
  canAccessWoreda,
  createAuthMiddleware,
  recordAuditLog,
  requirePermission,
} from '../middleware/auth.ts';

export function createGeographyRouter(db: DbClient) {
  const router = express.Router();
  const requireAuth = createAuthMiddleware(db);
  router.use(requireAuth);

  router.get('/regions', async (_req: Request, res: Response) => {
    const regions = await db.query(`SELECT id, code, name, is_active FROM regions WHERE is_active = 1 ORDER BY name`);
    res.json({ regions });
  });

  router.get('/zones', async (req: Request, res: Response) => {
    const user = req.authUser!;
    const regionId = req.query.regionId ? Number(req.query.regionId) : null;
    const scope = buildWoredaScopeFilter(user, regionId ? 2 : 1, 'w.id', 'z.id', 'z.region_id');

    const params: unknown[] = [];
    let where = 'z.is_active = 1';
    if (regionId) {
      where += ' AND z.region_id = $1';
      params.push(regionId);
    }

    const zones = await db.query(
      `SELECT DISTINCT z.id, z.region_id, z.code, z.name, z.zone_type, r.name AS region_name
       FROM zones z
       JOIN regions r ON r.id = z.region_id
       LEFT JOIN woredas w ON w.zone_id = z.id
       WHERE ${where} AND ${scope.sql}
       ORDER BY z.name`,
      [...params, ...scope.params]
    );
    res.json({ zones });
  });

  router.get('/woredas', async (req: Request, res: Response) => {
    const user = req.authUser!;
    const zoneId = req.query.zoneId ? Number(req.query.zoneId) : null;
    const params: unknown[] = [];
    let idx = 1;
    let where = 'w.is_active = 1';
    if (zoneId) {
      where += ` AND w.zone_id = $${idx++}`;
      params.push(zoneId);
    }
    const scope = buildWoredaScopeFilter(user, idx, 'w.id', 'z.id', 'z.region_id');

    const woredas = await db.query(
      `SELECT w.id, w.zone_id, w.code, w.name, w.aliases_json, w.display_order,
              z.name AS zone_name, z.region_id, r.name AS region_name
       FROM woredas w
       JOIN zones z ON z.id = w.zone_id
       JOIN regions r ON r.id = z.region_id
       WHERE ${where} AND ${scope.sql}
       ORDER BY COALESCE(w.display_order, 9999), w.name`,
      [...params, ...scope.params]
    );
    res.json({ woredas });
  });

  router.get('/settlements', async (req: Request, res: Response) => {
    const user = req.authUser!;
    const woredaId = req.query.woredaId ? Number(req.query.woredaId) : null;
    const securityOnly = req.query.securityOnly === 'true';
    const params: unknown[] = [];
    let idx = 1;
    let where = 's.is_active = 1';
    if (woredaId) {
      where += ` AND s.woreda_id = $${idx++}`;
      params.push(woredaId);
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
  });

  // Update verified settlement coordinates (requires security_area:manage or campaign:manage)
  router.patch('/settlements/:id/coordinates', requirePermission('security_area:manage'), async (req: Request, res: Response) => {
    const user = req.authUser!;
    const settlementId = Number(req.params.id);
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
  });

  return router;
}
