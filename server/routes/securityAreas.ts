import express, { type Request, type Response } from 'express';
import type { DbClient } from '../db/client.ts';
import {
  buildWoredaScopeFilter,
  canAccessWoreda,
  createAuthMiddleware,
  notifyScopedReviewers,
  recordAuditLog,
  requirePermission,
  requireSettingVisible,
} from '../middleware/auth.ts';
import { resolveActiveCampaignId } from '../utils/newOromiaScope.ts';
import { asyncHandler } from '../utils/asyncHandler.ts';

export function createSecurityAreasRouter(db: DbClient) {
  const router = express.Router();
  const requireAuth = createAuthMiddleware(db);
  router.use(requireAuth);
  router.use(requireSettingVisible('securityAreas'));

  // List all security-affected settlements with daily/cumulative vaccination progress
  router.get('/', requirePermission('security_area:read'), asyncHandler(async (req: Request, res: Response) => {
    const user = req.authUser!;
    const campaignId = await resolveActiveCampaignId(db, req.query.campaignId);
    const zoneId = req.query.zoneId ? Number(req.query.zoneId) : null;
    const woredaId = req.query.woredaId ? Number(req.query.woredaId) : null;
    const status = req.query.status ? String(req.query.status) : null;
    const search = req.query.search ? String(req.query.search).trim().toLowerCase() : null;

    const params: unknown[] = [campaignId];
    let idx = 2;
    let where = 'saa.campaign_id = $1';
    if (zoneId) {
      where += ` AND z.id = $${idx++}`;
      params.push(zoneId);
    }
    if (woredaId) {
      where += ` AND saa.woreda_id = $${idx++}`;
      params.push(woredaId);
    }
    if (status) {
      where += ` AND saa.accessibility_status = $${idx++}`;
      params.push(status);
    }
    if (search) {
      where += ` AND (LOWER(s.name) LIKE $${idx} OR LOWER(w.name) LIKE $${idx} OR LOWER(z.name) LIKE $${idx})`;
      params.push(`%${search}%`);
      idx++;
    }

    const scope = buildWoredaScopeFilter(user, idx, 'w.id', 'z.id', 'z.region_id');

    const areas = await db.query<Record<string, unknown>>(
      `SELECT saa.*, s.name AS settlement_name, s.code AS settlement_code,
              s.kebele_name, s.latitude, s.longitude, s.coords_verified,
              w.name AS woreda_name, z.id AS zone_id, z.name AS zone_name, r.name AS region_name,
              COALESCE(ct.total_planned_target, 0) AS total_planned_target,
              COALESCE(SUM(
                COALESCE(vr.age_0_11m_vaccinated_before, 0) + COALESCE(vr.age_0_11m_not_vaccinated_before, 0) +
                COALESCE(vr.age_12_59m_vaccinated_before, 0) + COALESCE(vr.age_12_59m_not_vaccinated_before, 0)
              ), 0) AS total_vaccinated_0_59m,
              COALESCE(SUM(
                COALESCE(vr.age_60_120m_vaccinated_before, 0) + COALESCE(vr.age_60_120m_not_vaccinated_before, 0)
              ), 0) AS total_vaccinated_60_120m
       FROM security_affected_areas saa
       JOIN settlements s ON s.id = saa.settlement_id
       JOIN woredas w ON w.id = saa.woreda_id
       JOIN zones z ON z.id = w.zone_id
       JOIN regions r ON r.id = z.region_id
       LEFT JOIN campaign_targets ct ON ct.campaign_id = saa.campaign_id AND ct.settlement_id = saa.settlement_id
       LEFT JOIN daily_reports dr ON dr.campaign_id = saa.campaign_id AND dr.settlement_id = saa.settlement_id
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE ${where} AND ${scope.sql}
       GROUP BY saa.id, s.id, w.id, z.id, r.id, ct.total_planned_target
       ORDER BY COALESCE(saa.source_sn, 99999), z.name, w.name, s.name`,
      [...params, ...scope.params]
    );

    const statusCounts: Record<string, number> = {
      ACCESSIBLE: 0,
      PARTIALLY_ACCESSIBLE: 0,
      INACCESSIBLE: 0,
      ACCESS_RESTORED: 0,
      UNDER_ASSESSMENT: 0,
    };
    let totalUnreached = 0;
    let verifiedCoordCount = 0;

    for (const a of areas) {
      const st = String(a.accessibility_status);
      statusCounts[st] = (statusCounts[st] || 0) + 1;
      totalUnreached += Number(a.unreached_population || 0);
      if (a.coords_verified) verifiedCoordCount++;
    }

    res.json({
      areas: areas.map((a) => ({
        ...a,
        coords_verified: Boolean(a.coords_verified),
      })),
      summary: {
        totalSettlements: areas.length,
        statusCounts,
        totalUnreachedPopulation: totalUnreached,
        verifiedCoordinatesCount: verifiedCoordCount,
      },
    });
  }));

  // Update security status, unreached population, officer, and operational remarks
  router.put('/:id', requirePermission('security_area:manage'), asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const areaId = Number(req.params.id);
    const existing = await db.queryOne<{ id: number; woreda_id: number }>(
      `SELECT id, woreda_id FROM security_affected_areas WHERE id = $1`,
      [areaId]
    );
    if (!existing) {
      res.status(404).json({ detail: 'Security-affected area record not found.' });
      return;
    }
    if (!(await canAccessWoreda(db, actor, existing.woreda_id))) {
      res.status(403).json({ detail: 'Geographical access denied.' });
      return;
    }

    const {
      securityClassification,
      accessibilityStatus,
      unreachedPopulation,
      operationalRemarks,
      responsibleOfficerName,
      subZoneNote,
    } = req.body ?? {};

    const allowedStatuses = new Set([
      'ACCESSIBLE',
      'PARTIALLY_ACCESSIBLE',
      'INACCESSIBLE',
      'ACCESS_RESTORED',
      'UNDER_ASSESSMENT',
    ]);
    if (accessibilityStatus && !allowedStatuses.has(String(accessibilityStatus))) {
      res.status(400).json({ detail: 'Invalid accessibilityStatus value.' });
      return;
    }

    const now = new Date().toISOString();
    await db.execute(
      `UPDATE security_affected_areas SET
        security_classification = COALESCE($1, security_classification),
        accessibility_status = COALESCE($2, accessibility_status),
        unreached_population = COALESCE($3, unreached_population),
        operational_remarks = COALESCE($4, operational_remarks),
        responsible_officer_id = $5,
        responsible_officer_name = COALESCE($6, responsible_officer_name),
        sub_zone_note = COALESCE($7, sub_zone_note),
        last_status_update = $8,
        updated_at = $9
       WHERE id = $10`,
      [
        securityClassification || null,
        accessibilityStatus || null,
        unreachedPopulation != null ? Math.max(0, Number(unreachedPopulation)) : null,
        operationalRemarks !== undefined ? operationalRemarks : null,
        actor.id,
        responsibleOfficerName || actor.fullName,
        subZoneNote !== undefined ? subZoneNote : null,
        now,
        now,
        areaId,
      ]
    );

    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'SECURITY_AREA_UPDATED',
      entityType: 'security_affected_areas',
      entityId: areaId,
      afterState: req.body,
      req,
    });
    res.json({ ok: true });
  }));

  // Register a new security-affected settlement
  router.post('/', requirePermission('security_area:manage'), asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const {
      campaignId,
      woredaId,
      settlementName,
      kebeleName,
      securityClassification,
      accessibilityStatus,
      unreachedPopulation,
      operationalRemarks,
      responsibleOfficerName,
      latitude,
      longitude,
    } = req.body ?? {};

    if (!campaignId || !woredaId || !settlementName) {
      res.status(400).json({ detail: 'campaignId, woredaId, and settlementName are required.' });
      return;
    }
    if (!(await canAccessWoreda(db, actor, Number(woredaId)))) {
      res.status(403).json({ detail: 'Geographical access denied.' });
      return;
    }

    const now = new Date().toISOString();
    const id = await db.transaction(async (tx) => {
      let settlement = await tx.queryOne<{ id: number }>(
        `SELECT id FROM settlements WHERE woreda_id = $1 AND LOWER(name) = LOWER($2)`,
        [Number(woredaId), String(settlementName).trim()]
      );
      let settlementId = settlement?.id;
      if (!settlementId) {
        const lat = latitude != null && latitude !== '' ? Number(latitude) : null;
        const lng = longitude != null && longitude !== '' ? Number(longitude) : null;
        settlementId = await tx.insertReturningId(
          `INSERT INTO settlements (woreda_id, code, name, kebele_name, latitude, longitude, coords_verified, is_security_affected)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 1)`,
          [
            Number(woredaId),
            `ST_CUSTOM_${Date.now()}`,
            String(settlementName).trim(),
            kebeleName ? String(kebeleName).trim() : null,
            lat,
            lng,
            lat != null && lng != null ? 1 : 0,
          ]
        );
      } else {
        await tx.execute(`UPDATE settlements SET is_security_affected = 1 WHERE id = $1`, [settlementId]);
      }

      return await tx.insertReturningId(
        `INSERT INTO security_affected_areas (
          campaign_id, woreda_id, settlement_id, security_classification,
          accessibility_status, unreached_population, operational_remarks,
          responsible_officer_id, responsible_officer_name, last_status_update
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          Number(campaignId),
          Number(woredaId),
          settlementId,
          securityClassification || 'CONFLICT_AFFECTED',
          accessibilityStatus || 'UNDER_ASSESSMENT',
          Math.max(0, Number(unreachedPopulation || 0)),
          operationalRemarks || null,
          actor.id,
          responsibleOfficerName || actor.fullName,
          now,
        ]
      );
    });

    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'SECURITY_AREA_CREATED',
      entityType: 'security_affected_areas',
      entityId: id,
      afterState: req.body,
      req,
    });
    res.status(201).json({ id });
  }));

  return router;
}
