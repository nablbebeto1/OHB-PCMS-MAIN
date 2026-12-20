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

export function createSurveillanceRouter(db: DbClient) {
  const router = express.Router();
  const requireAuth = createAuthMiddleware(db);
  router.use(requireAuth);
  router.use(requireSettingVisible('surveillance'));

  // List AFP & AEFI alerts; strips sensitive individual case metadata unless role holds surveillance:sensitive_read
  router.get('/', requirePermission('surveillance:read'), asyncHandler(async (req: Request, res: Response) => {
    const user = req.authUser!;
    const canReadSensitive = user.permissions.includes('surveillance:sensitive_read');
    const campaignId = await resolveActiveCampaignId(db, req.query.campaignId);
    const alertType = req.query.alertType ? String(req.query.alertType) : null;
    const status = req.query.status ? String(req.query.status) : null;

    const params: unknown[] = [campaignId];
    let idx = 2;
    let where = 'sa.campaign_id = $1';
    if (alertType) {
      where += ` AND sa.alert_type = $${idx++}`;
      params.push(alertType);
    }
    if (status) {
      where += ` AND sa.status = $${idx++}`;
      params.push(status);
    }
    const scope = buildWoredaScopeFilter(user, idx, 'w.id', 'z.id', 'z.region_id');

    const rows = await db.query<Record<string, unknown>>(
      `SELECT sa.*, w.name AS woreda_name, z.name AS zone_name, s.name AS settlement_name,
              cd.day_label
       FROM surveillance_alerts sa
       JOIN woredas w ON w.id = sa.woreda_id
       JOIN zones z ON z.id = w.zone_id
       LEFT JOIN settlements s ON s.id = sa.settlement_id
       LEFT JOIN campaign_days cd ON cd.id = sa.campaign_day_id
       WHERE ${where} AND ${scope.sql}
       ORDER BY sa.reporting_date DESC, sa.id DESC`,
      [...params, ...scope.params]
    );

    const alerts = rows.map((r) => ({
      ...r,
      sensitive_case_details: canReadSensitive ? JSON.parse(String(r.sensitive_case_details_json || '{}')) : null,
      sensitive_case_restricted: !canReadSensitive,
      sensitive_case_details_json: undefined,
    }));

    res.json({ alerts, canReadSensitive });
  }));

  // Log a standalone or follow-up AFP/AEFI alert
  router.post('/', requirePermission('surveillance:manage'), asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const {
      campaignId,
      campaignDayId,
      woredaId,
      settlementId,
      alertType,
      alertCount,
      reportingDate,
      status,
      followUpNotes,
      responsibleOfficerName,
      sensitiveCaseDetails,
      remarks,
    } = req.body ?? {};

    if (!campaignId || !woredaId || !alertType || !reportingDate) {
      res.status(400).json({ detail: 'campaignId, woredaId, alertType, and reportingDate are required.' });
      return;
    }
    if (!(await canAccessWoreda(db, actor, Number(woredaId)))) {
      res.status(403).json({ detail: 'Geographical access denied.' });
      return;
    }

    const id = await db.insertReturningId(
      `INSERT INTO surveillance_alerts (
        campaign_id, campaign_day_id, woreda_id, settlement_id, alert_type, alert_count,
        reporting_date, status, follow_up_notes, responsible_officer_id, responsible_officer_name,
        sensitive_case_details_json, remarks, created_by
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [
        Number(campaignId),
        campaignDayId ? Number(campaignDayId) : null,
        Number(woredaId),
        settlementId ? Number(settlementId) : null,
        String(alertType),
        Math.max(1, Number(alertCount || 1)),
        String(reportingDate),
        status || 'OPEN',
        followUpNotes || null,
        actor.id,
        responsibleOfficerName || actor.fullName,
        JSON.stringify(sensitiveCaseDetails || {}),
        remarks || null,
        actor.id,
      ]
    );

    await notifyScopedReviewers(
      db,
      Number(woredaId),
      ['SURVEILLANCE_OFFICER', 'ZONE_COORDINATOR', 'REGIONAL_COORDINATOR'],
      `New ${alertType} Alert Logged`,
      `${alertCount || 1} ${alertType} alert(s) logged on ${reportingDate}.`,
      'SURVEILLANCE',
      'surveillance_alerts',
      id,
      actor.id
    );

    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'SURVEILLANCE_ALERT_CREATED',
      entityType: 'surveillance_alerts',
      entityId: id,
      afterState: { alertType, alertCount, woredaId, status: status || 'OPEN' },
      req,
    });
    res.status(201).json({ id });
  }));

  // Update investigation status, follow-up, and restricted case notes
  router.put('/:id', requirePermission('surveillance:manage'), asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const alertId = Number(req.params.id);
    const existing = await db.queryOne<{ id: number; woreda_id: number; sensitive_case_details_json: string }>(
      `SELECT id, woreda_id, sensitive_case_details_json FROM surveillance_alerts WHERE id = $1`,
      [alertId]
    );
    if (!existing) {
      res.status(404).json({ detail: 'Surveillance alert not found.' });
      return;
    }
    if (!(await canAccessWoreda(db, actor, existing.woreda_id))) {
      res.status(403).json({ detail: 'Geographical access denied.' });
      return;
    }

    const { status, followUpNotes, responsibleOfficerName, remarks, sensitiveCaseDetails, alertCount } = req.body ?? {};
    const canWriteSensitive = actor.permissions.includes('surveillance:sensitive_read');
    const nextSensitiveJson =
      canWriteSensitive && sensitiveCaseDetails !== undefined
        ? JSON.stringify(sensitiveCaseDetails)
        : existing.sensitive_case_details_json;

    await db.execute(
      `UPDATE surveillance_alerts SET
        alert_count = COALESCE($1, alert_count),
        status = COALESCE($2, status),
        follow_up_notes = COALESCE($3, follow_up_notes),
        responsible_officer_name = COALESCE($4, responsible_officer_name),
        remarks = COALESCE($5, remarks),
        sensitive_case_details_json = $6,
        updated_at = $7
       WHERE id = $8`,
      [
        alertCount != null ? Math.max(0, Number(alertCount)) : null,
        status || null,
        followUpNotes !== undefined ? followUpNotes : null,
        responsibleOfficerName !== undefined ? responsibleOfficerName : null,
        remarks !== undefined ? remarks : null,
        nextSensitiveJson,
        new Date().toISOString(),
        alertId,
      ]
    );

    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'SURVEILLANCE_ALERT_UPDATED',
      entityType: 'surveillance_alerts',
      entityId: alertId,
      afterState: { status, alertCount },
      req,
    });
    res.json({ ok: true });
  }));

  return router;
}
