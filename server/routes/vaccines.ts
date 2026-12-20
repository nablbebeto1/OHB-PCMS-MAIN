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

export function createVaccinesRouter(db: DbClient) {
  const router = express.Router();
  const requireAuth = createAuthMiddleware(db);
  router.use(requireAuth);
  router.use(requireSettingVisible('vaccines'));

  // Daily vaccine inventory accountability across nOPV2 and bOPV
  router.get('/inventory', requirePermission('vaccine:read'), asyncHandler(async (req: Request, res: Response) => {
    const user = req.authUser!;
    const campaignId = await resolveActiveCampaignId(db, req.query.campaignId);
    const vaccineType = req.query.vaccineType ? String(req.query.vaccineType) : null;
    const flaggedOnly = req.query.flaggedOnly === 'true';

    const params: unknown[] = [campaignId];
    let idx = 2;
    let where = 'dr.campaign_id = $1';
    if (vaccineType) {
      where += ` AND vi.vaccine_type = $${idx++}`;
      params.push(vaccineType);
    }
    if (flaggedOnly) {
      where += ' AND vi.discrepancy_flag = 1';
    }
    const scope = buildWoredaScopeFilter(user, idx, 'w.id', 'z.id', 'z.region_id');

    const rows = await db.query(
      `SELECT vi.*, dr.woreda_id, dr.campaign_day_id, dr.status AS report_status,
              cd.day_number, cd.day_label, w.name AS woreda_name, z.name AS zone_name
       FROM vaccine_inventory vi
       JOIN daily_reports dr ON dr.id = vi.daily_report_id
       JOIN campaign_days cd ON cd.id = dr.campaign_day_id
       JOIN woredas w ON w.id = dr.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE ${where} AND ${scope.sql}
       ORDER BY cd.day_number DESC, vi.discrepancy_flag DESC, z.name, w.name`,
      [...params, ...scope.params]
    );

    const summary = await db.query(
      `SELECT vi.vaccine_type, vi.doses_per_vial,
              COALESCE(SUM(vi.vials_opening), 0) AS total_opening,
              COALESCE(SUM(vi.vials_received), 0) AS total_received,
              COALESCE(SUM(vi.vials_distributed), 0) AS total_distributed,
              COALESCE(SUM(vi.vials_used), 0) AS total_used,
              COALESCE(SUM(vi.vials_partially_used), 0) AS total_partially_used,
              COALESCE(SUM(vi.vials_returned_unused_good), 0) AS total_returned_good,
              COALESCE(SUM(vi.vials_broken), 0) AS total_broken,
              COALESCE(SUM(vi.vials_returned_bad_vvm), 0) AS total_bad_vvm,
              COALESCE(SUM(vi.vials_lost), 0) AS total_lost,
              COALESCE(SUM(vi.vials_closing), 0) AS total_closing,
              SUM(vi.discrepancy_flag) AS discrepancy_count
       FROM vaccine_inventory vi
       JOIN daily_reports dr ON dr.id = vi.daily_report_id
       JOIN woredas w ON w.id = dr.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE dr.campaign_id = $1 AND ${buildWoredaScopeFilter(user, 2, 'w.id', 'z.id', 'z.region_id').sql}
       GROUP BY vi.vaccine_type, vi.doses_per_vial`,
      [campaignId, ...buildWoredaScopeFilter(user, 2, 'w.id', 'z.id', 'z.region_id').params]
    );

    res.json({ inventory: rows, summary });
  }));

  // Ledger transactions (opening, received, distributed, adjustment, etc.)
  router.get('/transactions', requirePermission('vaccine:read'), asyncHandler(async (req: Request, res: Response) => {
    const user = req.authUser!;
    const campaignId = await resolveActiveCampaignId(db, req.query.campaignId);
    const woredaId = req.query.woredaId ? Number(req.query.woredaId) : null;

    const params: unknown[] = [campaignId];
    let idx = 2;
    let where = 'vt.campaign_id = $1';
    if (woredaId) {
      where += ` AND vt.woreda_id = $${idx++}`;
      params.push(woredaId);
    }
    const scope = buildWoredaScopeFilter(user, idx, 'w.id', 'z.id', 'z.region_id');

    const transactions = await db.query(
      `SELECT vt.*, w.name AS woreda_name, z.name AS zone_name, cd.day_label, u.full_name AS recorded_by_name
       FROM vaccine_transactions vt
       JOIN woredas w ON w.id = vt.woreda_id
       JOIN zones z ON z.id = w.zone_id
       LEFT JOIN campaign_days cd ON cd.id = vt.campaign_day_id
       LEFT JOIN users u ON u.id = vt.recorded_by
       WHERE ${where} AND ${scope.sql}
       ORDER BY vt.created_at DESC, vt.id DESC
       LIMIT 500`,
      [...params, ...scope.params]
    );
    res.json({ transactions });
  }));

  router.post('/transactions', requirePermission('vaccine:manage'), asyncHandler(async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const {
      campaignId,
      campaignDayId,
      woredaId,
      vaccineType,
      txnType,
      vialsCount,
      batchNumber,
      expiryDate,
      vvmStage,
      referenceNote,
    } = req.body ?? {};

    if (!campaignId || !woredaId || !vaccineType || !txnType || vialsCount == null) {
      res.status(400).json({ detail: 'campaignId, woredaId, vaccineType, txnType, and vialsCount are required.' });
      return;
    }
    if (!(await canAccessWoreda(db, actor, Number(woredaId)))) {
      res.status(403).json({ detail: 'Geographical access denied for this Woreda.' });
      return;
    }

    const inboundTypes = new Set(['OPENING_BALANCE', 'RECEIVED']);
    const rawCount = Number(vialsCount);
    const delta =
      txnType === 'ADJUSTMENT'
        ? rawCount
        : inboundTypes.has(String(txnType))
          ? Math.abs(rawCount)
          : -Math.abs(rawCount);

    const id = await db.insertReturningId(
      `INSERT INTO vaccine_transactions (
        campaign_id, campaign_day_id, woreda_id, vaccine_type, txn_type, vials_delta,
        batch_number, expiry_date, vvm_stage, reference_note, recorded_by
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        Number(campaignId),
        campaignDayId ? Number(campaignDayId) : null,
        Number(woredaId),
        String(vaccineType),
        String(txnType),
        delta,
        batchNumber ? String(batchNumber).trim() : null,
        expiryDate ? String(expiryDate) : null,
        vvmStage != null && vvmStage !== '' ? Number(vvmStage) : null,
        referenceNote ? String(referenceNote).trim() : null,
        actor.id,
      ]
    );

    if (['BROKEN', 'DAMAGED_VVM', 'LOST'].includes(String(txnType)) && Math.abs(rawCount) > 0) {
      await notifyScopedReviewers(
        db,
        Number(woredaId),
        ['VACCINE_LOGISTICS_OFFICER', 'ZONE_COORDINATOR', 'REGIONAL_COORDINATOR'],
        'Vaccine Loss / Damage Logged',
        `${Math.abs(rawCount)} ${vaccineType} vials recorded as ${txnType}.`,
        'STOCKOUT',
        'vaccine_transactions',
        id,
        actor.id
      );
    }

    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'VACCINE_TXN_CREATED',
      entityType: 'vaccine_transactions',
      entityId: id,
      afterState: { woredaId, vaccineType, txnType, vialsDelta: delta },
      req,
    });
    res.status(201).json({ id });
  }));

  return router;
}
