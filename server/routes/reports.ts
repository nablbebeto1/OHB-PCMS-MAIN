import express, { type Request, type Response } from 'express';
import type { DbClient } from '../db/client.ts';
import {
  buildWoredaScopeFilter,
  canAccessWoreda,
  createAuthMiddleware,
  createNotification,
  notifyScopedReviewers,
  recordAuditLog,
  requirePermission,
  requireSettingVisible,
} from '../middleware/auth.ts';
import { sendEmailNotification } from '../services/emailService.ts';
import { asyncHandler } from '../utils/asyncHandler.ts';
import { resolveActiveCampaignId } from '../utils/newOromiaScope.ts';

function parsePositiveInt(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const str = String(raw).trim();
  if (!/^\d+$/.test(str)) return null;
  const num = Number(str);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

function hasParamValue(raw: unknown): boolean {
  return raw !== undefined && raw !== null && String(raw).trim() !== '';
}

export interface ReportMutationInput {
  campaignId: number;
  campaignDayId: number;
  woredaId: number;
  settlementId?: number | null;
  remarks?: string | null;
  vaccination: {
    age_0_11m_vaccinated_before: number;
    age_0_11m_not_vaccinated_before: number;
    age_12_59m_vaccinated_before: number;
    age_12_59m_not_vaccinated_before: number;
    age_60_120m_vaccinated_before: number;
    age_60_120m_not_vaccinated_before: number;
  };
  nopv2: {
    vials_opening?: number;
    vials_received: number;
    vials_distributed?: number;
    vials_used: number;
    vials_partially_used: number;
    vials_returned_unused_good: number;
    vials_broken: number;
    vials_returned_bad_vvm: number;
    vials_lost: number;
  };
  bopv: {
    vials_opening?: number;
    vials_received: number;
    vials_distributed?: number;
    vials_used: number;
    vials_partially_used: number;
    vials_returned_unused_good: number;
    vials_broken: number;
    vials_returned_bad_vvm: number;
    vials_lost: number;
  };
  afpAlertsCount: number;
  aefiAlertsCount: number;
  zeroDose: {
    identified_count: number;
    linked_count: number;
    vaccinated_count: number;
  };
  underVaccinated: {
    identified_count: number;
    linked_count: number;
    vaccinated_count: number;
  };
  teams: {
    teams_deployed: number;
    teams_expected_to_report: number;
    teams_reported: number;
  };
  socialMobilization: {
    households_visited: number;
    caregivers_group_discussions: number;
    caregivers_home_ipc: number;
  };
}

export function computeWastageRatePct(
  vials: {
    vials_used: number;
    vials_partially_used: number;
    vials_broken: number;
    vials_returned_bad_vvm: number;
    vials_lost: number;
  },
  dosesPerVial: number,
  dosesAdministered: number,
  includeLost: boolean
): number {
  const wastedVialCount =
    vials.vials_used +
    vials.vials_partially_used +
    vials.vials_broken +
    vials.vials_returned_bad_vvm +
    (includeLost ? vials.vials_lost : 0);
  const totalDosesIssued = wastedVialCount * dosesPerVial;
  if (totalDosesIssued <= 0) return 0;
  return Number((((totalDosesIssued - dosesAdministered) / totalDosesIssued) * 100).toFixed(2));
}

export function createReportsRouter(db: DbClient) {
  const router = express.Router();
  const requireAuth = createAuthMiddleware(db);
  router.use(requireAuth);
  router.use(requireSettingVisible('dailyReports'));

  async function hydrateFullReport(reportId: number) {
    const header = await db.queryOne<Record<string, unknown>>(
      `SELECT dr.*, c.name AS campaign_name, c.nopv2_doses_per_vial, c.bopv_doses_per_vial,
              c.target_divisor_days, c.include_60_120m_in_total, c.include_lost_in_wastage,
              c.wastage_alert_threshold_pct,
              cd.day_number, cd.day_label, cd.campaign_date, cd.day_type,
              COALESCE(w.name, asu.woreda_name) AS woreda_name,
              z.id AS zone_id,
              COALESCE(z.name, asu.zone_town_city) AS zone_name,
              COALESCE(r.name, 'Oromia') AS region_name,
              s.name AS settlement_name,
              cu.full_name AS created_by_name, su.full_name AS submitted_by_name,
              au.full_name AS approved_by_name,
              COALESCE(ct.total_planned_target, 0) AS total_planned_target,
              ct.daily_target_override
       FROM daily_reports dr
       JOIN campaigns c ON c.id = dr.campaign_id
       JOIN campaign_days cd ON cd.id = dr.campaign_day_id
       LEFT JOIN woredas w ON w.id = dr.woreda_id
       LEFT JOIN zones z ON z.id = w.zone_id
       LEFT JOIN regions r ON r.id = z.region_id
       LEFT JOIN administrative_structure_units asu ON asu.id = dr.administrative_unit_id
       LEFT JOIN settlements s ON s.id = dr.settlement_id
       LEFT JOIN users cu ON cu.id = dr.created_by
       LEFT JOIN users su ON su.id = dr.submitted_by
       LEFT JOIN users au ON au.id = dr.approved_by
       LEFT JOIN campaign_targets ct ON ct.campaign_id = dr.campaign_id
         AND ct.woreda_id = dr.woreda_id
         AND COALESCE(ct.structure_code, 'OLD_OROMIA') = COALESCE(dr.structure_code, 'OLD_OROMIA')
         AND ((dr.settlement_id IS NULL AND ct.settlement_id IS NULL) OR ct.settlement_id = dr.settlement_id)
       WHERE dr.id = $1`,
      [reportId]
    );
    if (!header) return null;

    const vacc = await db.queryOne<Record<string, number>>(`SELECT * FROM vaccination_records WHERE daily_report_id = $1`, [reportId]);
    const invRows = await db.query<Record<string, unknown>>(`SELECT * FROM vaccine_inventory WHERE daily_report_id = $1`, [reportId]);
    const survRows = await db.query<Record<string, unknown>>(`SELECT id, alert_type, alert_count, status, reporting_date FROM surveillance_alerts WHERE daily_report_id = $1`, [reportId]);
    const zeroDose = await db.queryOne<Record<string, unknown>>(`SELECT * FROM zero_dose_records WHERE daily_report_id = $1`, [reportId]);
    const underVacc = await db.queryOne<Record<string, unknown>>(`SELECT * FROM under_vaccinated_records WHERE daily_report_id = $1`, [reportId]);
    const teams = await db.queryOne<Record<string, unknown>>(`SELECT * FROM vaccination_teams WHERE daily_report_id = $1`, [reportId]);
    const socMob = await db.queryOne<Record<string, unknown>>(`SELECT * FROM social_mobilization_records WHERE daily_report_id = $1`, [reportId]);
    const approvals = await db.query<Record<string, unknown>>(
      `SELECT ra.*,
              COALESCE(u.full_name, CASE WHEN ra.actor_name IS NOT NULL AND ra.actor_name != '' THEN ra.actor_name || ' (Deleted User)' ELSE 'Deleted User' END) AS actor_name
       FROM report_approvals ra
       LEFT JOIN users u ON u.id = ra.actor_id
       WHERE ra.daily_report_id = $1
       ORDER BY ra.created_at DESC`,
      [reportId]
    );
    const corrections = await db.query<Record<string, unknown>>(
      `SELECT rcr.*,
              COALESCE(req.full_name, CASE WHEN rcr.requested_by_name IS NOT NULL AND rcr.requested_by_name != '' THEN rcr.requested_by_name || ' (Deleted User)' ELSE 'Deleted User' END) AS requested_by_name,
              rev.full_name AS reviewed_by_name
       FROM report_correction_requests rcr
       LEFT JOIN users req ON req.id = rcr.requested_by
       LEFT JOIN users rev ON rev.id = rcr.reviewed_by
       WHERE rcr.daily_report_id = $1
       ORDER BY rcr.created_at DESC`,
      [reportId]
    );

    const v0_59 =
      Number(vacc?.age_0_11m_vaccinated_before || 0) +
      Number(vacc?.age_0_11m_not_vaccinated_before || 0) +
      Number(vacc?.age_12_59m_vaccinated_before || 0) +
      Number(vacc?.age_12_59m_not_vaccinated_before || 0);
    const v60_120 =
      Number(vacc?.age_60_120m_vaccinated_before || 0) +
      Number(vacc?.age_60_120m_not_vaccinated_before || 0);
    const total0_120 = v0_59 + v60_120;
    const include60 = Boolean(header.include_60_120m_in_total);
    const numerator = include60 ? total0_120 : v0_59;
    const plannedTarget = Number(header.total_planned_target || 0);
    const dailyTarget =
      header.daily_target_override != null
        ? Number(header.daily_target_override)
        : Number((plannedTarget / Math.max(1, Number(header.target_divisor_days || 4))).toFixed(2));

    const dailyCoveragePct = dailyTarget > 0 ? Number(((numerator / dailyTarget) * 100).toFixed(2)) : 0;
    const totalCoveragePct = plannedTarget > 0 ? Number(((numerator / plannedTarget) * 100).toFixed(2)) : 0;

    return {
      ...header,
      is_locked: Boolean(header.is_locked),
      daily_target: dailyTarget,
      total_vaccinated_0_59m: v0_59,
      total_vaccinated_60_120m: v60_120,
      total_vaccinated_0_120m: total0_120,
      daily_coverage_pct: dailyCoveragePct,
      total_coverage_pct: totalCoveragePct,
      vaccination: vacc,
      vaccine_inventory: invRows,
      surveillance: survRows,
      zero_dose: zeroDose,
      under_vaccinated: underVacc,
      teams,
      social_mobilization: socMob,
      approvals,
      correction_requests: corrections,
    };
  }

  // List daily reports (filtered by campaign, day, zone, woreda, status, scope)
  router.get('/', requirePermission('daily_report:read'), asyncHandler(async (req: Request, res: Response) => {
    const user = req.authUser!;
    const campaignId = parsePositiveInt(req.query.campaignId);
    const campaignDayId = parsePositiveInt(req.query.campaignDayId);
    const zoneId = parsePositiveInt(req.query.zoneId);
    const woredaId = parsePositiveInt(req.query.woredaId);
    if (hasParamValue(req.query.campaignId) && campaignId === null) {
      res.status(400).json({ detail: 'Invalid campaignId parameter. Must be a positive integer.' });
      return;
    }
    if (hasParamValue(req.query.campaignDayId) && campaignDayId === null) {
      res.status(400).json({ detail: 'Invalid campaignDayId parameter. Must be a positive integer.' });
      return;
    }
    if (hasParamValue(req.query.zoneId) && zoneId === null) {
      res.status(400).json({ detail: 'Invalid zoneId parameter. Must be a positive integer.' });
      return;
    }
    if (hasParamValue(req.query.woredaId) && woredaId === null) {
      res.status(400).json({ detail: 'Invalid woredaId parameter. Must be a positive integer.' });
      return;
    }
    const status = req.query.status ? String(req.query.status) : null;
    const reportScope = req.query.reportScope ? String(req.query.reportScope) : null;

    const params: unknown[] = [];
    let idx = 1;
    let where = '1=1';
    if (campaignId) {
      where += ` AND dr.campaign_id = $${idx++}`;
      params.push(campaignId);
    }
    if (campaignDayId) {
      where += ` AND dr.campaign_day_id = $${idx++}`;
      params.push(campaignDayId);
    }
    if (zoneId) {
      where += ` AND z.id = $${idx++}`;
      params.push(zoneId);
    }
    if (woredaId) {
      where += ` AND dr.woreda_id = $${idx++}`;
      params.push(woredaId);
    }
    if (status) {
      where += ` AND dr.status = $${idx++}`;
      params.push(status);
    }
    if (reportScope) {
      where += ` AND dr.report_scope = $${idx++}`;
      params.push(reportScope);
    }

    const scope = buildWoredaScopeFilter(user, idx, 'w.id', 'z.id', 'z.region_id');

    const rows = await db.query<Record<string, unknown>>(
      `SELECT dr.id, dr.campaign_id, dr.campaign_day_id, dr.woreda_id, dr.settlement_id,
              dr.report_scope, dr.status, dr.version_number, dr.is_locked, dr.rejection_reason,
              dr.remarks, dr.submitted_by, dr.submitted_at, dr.approved_by, dr.approved_at, dr.updated_at,
              cd.day_number, cd.day_label, cd.campaign_date,
              COALESCE(w.name, asu.woreda_name) AS woreda_name,
              COALESCE(z.name, asu.zone_town_city) AS zone_name,
              z.id AS zone_id, s.name AS settlement_name,
              c.target_divisor_days, c.include_60_120m_in_total,
              COALESCE(ct.total_planned_target, 0) AS total_planned_target,
              COALESCE(vr.age_0_11m_vaccinated_before, 0) + COALESCE(vr.age_0_11m_not_vaccinated_before, 0) +
              COALESCE(vr.age_12_59m_vaccinated_before, 0) + COALESCE(vr.age_12_59m_not_vaccinated_before, 0) AS total_0_59m,
              COALESCE(vr.age_60_120m_vaccinated_before, 0) + COALESCE(vr.age_60_120m_not_vaccinated_before, 0) AS total_60_120m,
              COALESCE(vt.teams_expected_to_report, 0) AS teams_expected,
              COALESCE(vt.teams_reported, 0) AS teams_reported,
              COALESCE(zd.vaccinated_count, 0) AS zero_dose_vaccinated,
              COALESCE(sm.households_visited, 0) AS households_visited,
              su.full_name AS submitted_by_name, au.full_name AS approved_by_name
       FROM daily_reports dr
       JOIN campaigns c ON c.id = dr.campaign_id
       JOIN campaign_days cd ON cd.id = dr.campaign_day_id
       LEFT JOIN woredas w ON w.id = dr.woreda_id
       LEFT JOIN zones z ON z.id = w.zone_id
       LEFT JOIN administrative_structure_units asu ON asu.id = dr.administrative_unit_id
       LEFT JOIN settlements s ON s.id = dr.settlement_id
       LEFT JOIN campaign_targets ct ON ct.campaign_id = dr.campaign_id
         AND ct.woreda_id = dr.woreda_id
         AND COALESCE(ct.structure_code, 'OLD_OROMIA') = COALESCE(dr.structure_code, 'OLD_OROMIA')
         AND ((dr.settlement_id IS NULL AND ct.settlement_id IS NULL) OR ct.settlement_id = dr.settlement_id)
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       LEFT JOIN vaccination_teams vt ON vt.daily_report_id = dr.id
       LEFT JOIN zero_dose_records zd ON zd.daily_report_id = dr.id
       LEFT JOIN social_mobilization_records sm ON sm.daily_report_id = dr.id
       LEFT JOIN users su ON su.id = dr.submitted_by
       LEFT JOIN users au ON au.id = dr.approved_by
       WHERE ${where} AND ${scope.sql}
       ORDER BY cd.day_number DESC, COALESCE(z.name, asu.zone_town_city), COALESCE(w.name, asu.woreda_name), dr.id DESC`,
      [...params, ...scope.params]
    );

    const enriched = rows.map((r) => {
      const divisor = Math.max(1, Number(r.target_divisor_days || 4));
      const planned = Number(r.total_planned_target || 0);
      const dailyTarget = Number((planned / divisor).toFixed(2));
      const num = r.include_60_120m_in_total ? Number(r.total_0_59m) + Number(r.total_60_120m) : Number(r.total_0_59m);
      return {
        ...r,
        is_locked: Boolean(r.is_locked),
        daily_target: dailyTarget,
        daily_coverage_pct: dailyTarget > 0 ? Number(((num / dailyTarget) * 100).toFixed(2)) : 0,
      };
    });

    res.json({ reports: enriched });
  }));

  // Aggregated Summary View (fixes broken Excel Summary sheet across all Days 1..N)
  router.get('/summary', requirePermission('daily_report:read'), asyncHandler(async (req: Request, res: Response) => {
    const user = req.authUser!;
    if (hasParamValue(req.query.campaignId) && parsePositiveInt(req.query.campaignId) === null) {
      res.status(400).json({ detail: 'Invalid campaignId parameter. Must be a positive integer.' });
      return;
    }
    if (hasParamValue(req.query.zoneId) && parsePositiveInt(req.query.zoneId) === null) {
      res.status(400).json({ detail: 'Invalid zoneId parameter. Must be a positive integer.' });
      return;
    }
    const campaignId = await resolveActiveCampaignId(db, req.query.campaignId);
    const zoneId = parsePositiveInt(req.query.zoneId);
    const campaign = await db.queryOne<{
      id: number;
      target_divisor_days: number;
      include_60_120m_in_total: number;
      include_lost_in_wastage: number;
      nopv2_doses_per_vial: number;
      bopv_doses_per_vial: number;
    }>(`SELECT * FROM campaigns WHERE id = $1`, [campaignId]);

    if (!campaign) {
      res.status(404).json({ detail: 'Campaign not found.' });
      return;
    }

    let idx = 2;
    const params: unknown[] = [campaignId];
    let extraWhere = '';
    if (zoneId) {
      extraWhere = ` AND z.id = $${idx++}`;
      params.push(zoneId);
    }
    const scope = buildWoredaScopeFilter(user, idx, 'w.id', 'z.id', 'z.region_id');

    const rows = await db.query<Record<string, unknown>>(
      `SELECT w.id AS woreda_id, w.name AS woreda_name, z.id AS zone_id, z.name AS zone_name,
              COALESCE(ct.total_planned_target, 0) AS total_planned_target,
              COUNT(DISTINCT dr.id) AS reports_count,
              SUM(CASE WHEN dr.status = 'APPROVED' THEN 1 ELSE 0 END) AS approved_reports_count,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before), 0) AS age_0_11m_vacc,
              COALESCE(SUM(vr.age_0_11m_not_vaccinated_before), 0) AS age_0_11m_unvacc,
              COALESCE(SUM(vr.age_12_59m_vaccinated_before), 0) AS age_12_59m_vacc,
              COALESCE(SUM(vr.age_12_59m_not_vaccinated_before), 0) AS age_12_59m_unvacc,
              COALESCE(SUM(vr.age_60_120m_vaccinated_before), 0) AS age_60_120m_vacc,
              COALESCE(SUM(vr.age_60_120m_not_vaccinated_before), 0) AS age_60_120m_unvacc,
              COALESCE(SUM(CASE WHEN vi.vaccine_type = 'nOPV2' THEN vi.vials_used ELSE 0 END), 0) AS nopv2_used,
              COALESCE(SUM(CASE WHEN vi.vaccine_type = 'nOPV2' THEN vi.vials_broken + vi.vials_lost ELSE 0 END), 0) AS nopv2_loss_broken,
              COALESCE(SUM(CASE WHEN vi.vaccine_type = 'bOPV' THEN vi.vials_used ELSE 0 END), 0) AS bopv_used,
              COALESCE(SUM(CASE WHEN vi.vaccine_type = 'bOPV' THEN vi.vials_broken + vi.vials_lost ELSE 0 END), 0) AS bopv_loss_broken,
              COALESCE(SUM(zd.vaccinated_count), 0) AS zero_dose_vaccinated,
              COALESCE(SUM(uv.vaccinated_count), 0) AS under_vacc_vaccinated,
              COALESCE(SUM(sm.households_visited), 0) AS households_visited
       FROM woredas w
       JOIN zones z ON z.id = w.zone_id
       LEFT JOIN campaign_targets ct ON ct.campaign_id = $1 AND ct.woreda_id = w.id AND ct.settlement_id IS NULL
       LEFT JOIN daily_reports dr ON dr.campaign_id = $1 AND dr.woreda_id = w.id AND dr.settlement_id IS NULL
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       LEFT JOIN vaccine_inventory vi ON vi.daily_report_id = dr.id
       LEFT JOIN zero_dose_records zd ON zd.daily_report_id = dr.id
       LEFT JOIN under_vaccinated_records uv ON uv.daily_report_id = dr.id
       LEFT JOIN social_mobilization_records sm ON sm.daily_report_id = dr.id
       WHERE w.is_active = 1 ${extraWhere} AND ${scope.sql}
       GROUP BY w.id, w.name, z.id, z.name, ct.total_planned_target
       ORDER BY z.name, w.name`,
      [...params, ...scope.params]
    );

    const summary = rows.map((r) => {
      const total0_59 =
        Number(r.age_0_11m_vacc) + Number(r.age_0_11m_unvacc) + Number(r.age_12_59m_vacc) + Number(r.age_12_59m_unvacc);
      const total60_120 = Number(r.age_60_120m_vacc) + Number(r.age_60_120m_unvacc);
      const numerator = campaign.include_60_120m_in_total ? total0_59 + total60_120 : total0_59;
      const planned = Number(r.total_planned_target || 0);
      return {
        ...r,
        total_vaccinated_0_59m: total0_59,
        total_vaccinated_60_120m: total60_120,
        total_vaccinated_0_120m: total0_59 + total60_120,
        cumulative_coverage_pct: planned > 0 ? Number(((numerator / planned) * 100).toFixed(2)) : 0,
      };
    });

    res.json({ summary });
  }));

  // Get single full report + history + correction requests
  router.get('/:id', requirePermission('daily_report:read'), asyncHandler(async (req: Request, res: Response) => {
    const user = req.authUser!;
    const reportId = parsePositiveInt(req.params.id);
    if (!reportId) {
      res.status(400).json({ detail: 'Invalid report ID.' });
      return;
    }
    const full = await hydrateFullReport(reportId);
    if (!full) {
      res.status(404).json({ detail: 'Daily report not found.' });
      return;
    }
    if (!(await canAccessWoreda(db, user, Number((full as Record<string, unknown>).woreda_id)))) {
      res.status(403).json({ detail: 'Geographical access denied.' });
      return;
    }
    res.json({ report: full });
  }));

  // Upsert / Save Draft daily report with server-side validation & calculations
  async function saveReportBody(userId: number, existingReportId: number | null, body: ReportMutationInput) {
    const campaign = await db.queryOne<{
      id: number;
      nopv2_doses_per_vial: number;
      bopv_doses_per_vial: number;
      include_60_120m_in_total: number;
      include_lost_in_wastage: number;
      wastage_alert_threshold_pct: number;
    }>(`SELECT * FROM campaigns WHERE id = $1`, [body.campaignId]);
    if (!campaign) throw new Error('CAMPAIGN_NOT_FOUND');

    const cDay = await db.queryOne<{ id: number; campaign_date: string; is_locked: number }>(
      `SELECT id, campaign_date, is_locked FROM campaign_days WHERE id = $1 AND campaign_id = $2`,
      [body.campaignDayId, body.campaignId]
    );
    if (!cDay) throw new Error('CAMPAIGN_DAY_NOT_FOUND');
    if (cDay.is_locked) throw new Error('CAMPAIGN_DAY_LOCKED');

    const v = body.vaccination ?? ({} as ReportMutationInput['vaccination']);
    const nopv2 = body.nopv2 ?? ({} as ReportMutationInput['nopv2']);
    const bopv = body.bopv ?? ({} as ReportMutationInput['bopv']);
    const zeroDose = body.zeroDose ?? { identified_count: 0, linked_count: 0, vaccinated_count: 0 };
    const underVaccinated = body.underVaccinated ?? { identified_count: 0, linked_count: 0, vaccinated_count: 0 };
    const teams = body.teams ?? { teams_deployed: 0, teams_expected_to_report: 0, teams_reported: 0 };
    const socialMobilization = body.socialMobilization ?? {
      households_visited: 0,
      caregivers_group_discussions: 0,
      caregivers_home_ipc: 0,
    };

    const total0_59 =
      Number(v.age_0_11m_vaccinated_before || 0) +
      Number(v.age_0_11m_not_vaccinated_before || 0) +
      Number(v.age_12_59m_vaccinated_before || 0) +
      Number(v.age_12_59m_not_vaccinated_before || 0);
    const total0_120 =
      total0_59 +
      Number(v.age_60_120m_vaccinated_before || 0) +
      Number(v.age_60_120m_not_vaccinated_before || 0);
    const dosesAdmin = campaign.include_60_120m_in_total ? total0_120 : total0_59;
    const includeLost = Boolean(campaign.include_lost_in_wastage);
    const threshold = Number(campaign.wastage_alert_threshold_pct || 15);
    const now = new Date().toISOString();

    const warnings: string[] = [];
    if (Number(zeroDose.vaccinated_count || 0) > Number(zeroDose.identified_count || 0)) {
      warnings.push('Zero-dose vaccinated exceeds zero-dose identified.');
    }
    if (Number(underVaccinated.vaccinated_count || 0) > Number(underVaccinated.identified_count || 0)) {
      warnings.push('Under-vaccinated children vaccinated exceeds identified.');
    }
    if (Number(teams.teams_reported || 0) > Number(teams.teams_expected_to_report || 0)) {
      warnings.push('Teams reported exceeds teams expected to report.');
    }

    const reportId = await db.transaction(async (tx) => {
      let rid = existingReportId;
      if (!rid) {
        const reqUnitId = (body as unknown as { administrativeUnitId?: number | null }).administrativeUnitId;
        let resolvedUnitId: number | null = reqUnitId && Number.isFinite(Number(reqUnitId)) ? Number(reqUnitId) : null;
        if (!resolvedUnitId) {
          const mapped = await tx.queryOne<{ new_unit_id: number }>(
            `SELECT m.new_unit_id FROM administrative_unit_mappings m
             JOIN administrative_structure_units u ON u.id = m.new_unit_id
             JOIN administrative_structures s ON s.id = u.structure_id
             WHERE s.code = 'NEW_OROMIA' AND m.old_woreda_id = $1 AND m.mapping_status = 'CONFIRMED'
             LIMIT 1`,
            [body.woredaId]
          );
          if (mapped) resolvedUnitId = Number(mapped.new_unit_id);
        }
        rid = await tx.insertReturningId(
          `INSERT INTO daily_reports (
            campaign_id, campaign_day_id, woreda_id, settlement_id, report_scope,
            status, remarks, created_by, updated_at, structure_code, administrative_unit_id
          ) VALUES ($1, $2, $3, $4, $5, 'DRAFT', $6, $7, $8, 'NEW_OROMIA', $9)`,
          [
            body.campaignId,
            body.campaignDayId,
            body.woredaId,
            body.settlementId ?? null,
            body.settlementId ? 'SETTLEMENT_SECURITY' : 'WOREDA',
            body.remarks ?? null,
            userId,
            now,
            resolvedUnitId,
          ]
        );
      } else {
        await tx.execute(
          `UPDATE daily_reports SET remarks = $1, status = CASE WHEN status = 'RETURNED' THEN 'DRAFT' ELSE status END, updated_at = $2 WHERE id = $3`,
          [body.remarks ?? null, now, rid]
        );
      }

      // Vaccination
      const existingVacc = await tx.queryOne<{ id: number }>(
        `SELECT id FROM vaccination_records WHERE daily_report_id = $1`,
        [rid]
      );
      if (existingVacc) {
        await tx.execute(
          `UPDATE vaccination_records SET
            age_0_11m_vaccinated_before = $1, age_0_11m_not_vaccinated_before = $2,
            age_12_59m_vaccinated_before = $3, age_12_59m_not_vaccinated_before = $4,
            age_60_120m_vaccinated_before = $5, age_60_120m_not_vaccinated_before = $6,
            updated_at = $7
           WHERE daily_report_id = $8`,
          [
            Math.max(0, Number(v.age_0_11m_vaccinated_before || 0)),
            Math.max(0, Number(v.age_0_11m_not_vaccinated_before || 0)),
            Math.max(0, Number(v.age_12_59m_vaccinated_before || 0)),
            Math.max(0, Number(v.age_12_59m_not_vaccinated_before || 0)),
            Math.max(0, Number(v.age_60_120m_vaccinated_before || 0)),
            Math.max(0, Number(v.age_60_120m_not_vaccinated_before || 0)),
            now,
            rid,
          ]
        );
      } else {
        await tx.execute(
          `INSERT INTO vaccination_records (
            daily_report_id, age_0_11m_vaccinated_before, age_0_11m_not_vaccinated_before,
            age_12_59m_vaccinated_before, age_12_59m_not_vaccinated_before,
            age_60_120m_vaccinated_before, age_60_120m_not_vaccinated_before, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            rid,
            Math.max(0, Number(v.age_0_11m_vaccinated_before || 0)),
            Math.max(0, Number(v.age_0_11m_not_vaccinated_before || 0)),
            Math.max(0, Number(v.age_12_59m_vaccinated_before || 0)),
            Math.max(0, Number(v.age_12_59m_not_vaccinated_before || 0)),
            Math.max(0, Number(v.age_60_120m_vaccinated_before || 0)),
            Math.max(0, Number(v.age_60_120m_not_vaccinated_before || 0)),
            now,
          ]
        );
      }

      // Vaccine inventory (nOPV2 + bOPV)
      for (const [vType, vData, dosesPerVial] of [
        ['nOPV2', nopv2, campaign.nopv2_doses_per_vial],
        ['bOPV', bopv, campaign.bopv_doses_per_vial],
      ] as const) {
        const opening = Math.max(0, Number(vData.vials_opening || 0));
        const received = Math.max(0, Number(vData.vials_received || 0));
        const distributed = Math.max(0, Number(vData.vials_distributed || 0));
        const used = Math.max(0, Number(vData.vials_used || 0));
        const partial = Math.max(0, Number(vData.vials_partially_used || 0));
        const retGood = Math.max(0, Number(vData.vials_returned_unused_good || 0));
        const broken = Math.max(0, Number(vData.vials_broken || 0));
        const badVvm = Math.max(0, Number(vData.vials_returned_bad_vvm || 0));
        const lost = Math.max(0, Number(vData.vials_lost || 0));

        const closing = opening + received - distributed - used - partial - retGood - broken - badVvm - lost;
        const wastage = computeWastageRatePct(
          { vials_used: used, vials_partially_used: partial, vials_broken: broken, vials_returned_bad_vvm: badVvm, vials_lost: lost },
          dosesPerVial,
          dosesAdmin,
          includeLost
        );
        const flagIssues: string[] = [];
        if (closing < 0) flagIssues.push('Negative closing stock balance');
        if (wastage > threshold || wastage < 0) flagIssues.push(`Unusual wastage rate (${wastage}%)`);
        const discFlag = flagIssues.length > 0 ? 1 : 0;
        const discNote = flagIssues.join('; ') || null;
        if (discFlag) warnings.push(`${vType}: ${discNote}`);

        const exInv = await tx.queryOne<{ id: number }>(
          `SELECT id FROM vaccine_inventory WHERE daily_report_id = $1 AND vaccine_type = $2`,
          [rid, vType]
        );
        if (exInv) {
          await tx.execute(
            `UPDATE vaccine_inventory SET
              doses_per_vial = $1, vials_opening = $2, vials_received = $3, vials_distributed = $4,
              vials_used = $5, vials_partially_used = $6, vials_returned_unused_good = $7,
              vials_broken = $8, vials_returned_bad_vvm = $9, vials_lost = $10,
              vials_closing = $11, computed_wastage_rate_pct = $12, discrepancy_flag = $13, discrepancy_note = $14, updated_at = $15
             WHERE id = $16`,
            [dosesPerVial, opening, received, distributed, used, partial, retGood, broken, badVvm, lost, closing, wastage, discFlag, discNote, now, exInv.id]
          );
        } else {
          await tx.execute(
            `INSERT INTO vaccine_inventory (
              daily_report_id, vaccine_type, doses_per_vial, vials_opening, vials_received, vials_distributed,
              vials_used, vials_partially_used, vials_returned_unused_good, vials_broken, vials_returned_bad_vvm,
              vials_lost, vials_closing, computed_wastage_rate_pct, discrepancy_flag, discrepancy_note, updated_at
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
            [rid, vType, dosesPerVial, opening, received, distributed, used, partial, retGood, broken, badVvm, lost, closing, wastage, discFlag, discNote, now]
          );
        }
      }

      // Surveillance Alerts (AFP & AEFI)
      for (const [aType, count] of [
        ['AFP', Math.max(0, Number(body.afpAlertsCount || 0))],
        ['AEFI', Math.max(0, Number(body.aefiAlertsCount || 0))],
      ] as const) {
        const exSurv = await tx.queryOne<{ id: number }>(
          `SELECT id FROM surveillance_alerts WHERE daily_report_id = $1 AND alert_type = $2`,
          [rid, aType]
        );
        if (exSurv) {
          await tx.execute(
            `UPDATE surveillance_alerts SET alert_count = $1, updated_at = $2 WHERE id = $3`,
            [count, now, exSurv.id]
          );
        } else {
          await tx.execute(
            `INSERT INTO surveillance_alerts (
              daily_report_id, campaign_id, campaign_day_id, woreda_id, settlement_id,
              alert_type, alert_count, reporting_date, status, created_by, updated_at
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'OPEN',$9,$10)`,
            [rid, body.campaignId, body.campaignDayId, body.woredaId, body.settlementId ?? null, aType, count, cDay.campaign_date, userId, now]
          );
        }
      }

      // Zero Dose
      const exZd = await tx.queryOne<{ id: number }>(`SELECT id FROM zero_dose_records WHERE daily_report_id = $1`, [rid]);
      if (exZd) {
        await tx.execute(
          `UPDATE zero_dose_records SET identified_count = $1, linked_count = $2, vaccinated_count = $3, updated_at = $4 WHERE id = $5`,
          [Math.max(0, Number(zeroDose.identified_count || 0)), Math.max(0, Number(zeroDose.linked_count || 0)), Math.max(0, Number(zeroDose.vaccinated_count || 0)), now, exZd.id]
        );
      } else {
        await tx.execute(
          `INSERT INTO zero_dose_records (
            daily_report_id, campaign_id, campaign_day_id, woreda_id, settlement_id,
            identified_count, linked_count, vaccinated_count, recorded_by, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [rid, body.campaignId, body.campaignDayId, body.woredaId, body.settlementId ?? null, Math.max(0, Number(zeroDose.identified_count || 0)), Math.max(0, Number(zeroDose.linked_count || 0)), Math.max(0, Number(zeroDose.vaccinated_count || 0)), userId, now]
        );
      }

      // Under Vaccinated
      const exUv = await tx.queryOne<{ id: number }>(`SELECT id FROM under_vaccinated_records WHERE daily_report_id = $1`, [rid]);
      if (exUv) {
        await tx.execute(
          `UPDATE under_vaccinated_records SET identified_count = $1, linked_count = $2, vaccinated_count = $3, updated_at = $4 WHERE id = $5`,
          [Math.max(0, Number(underVaccinated.identified_count || 0)), Math.max(0, Number(underVaccinated.linked_count || 0)), Math.max(0, Number(underVaccinated.vaccinated_count || 0)), now, exUv.id]
        );
      } else {
        await tx.execute(
          `INSERT INTO under_vaccinated_records (
            daily_report_id, campaign_id, campaign_day_id, woreda_id, settlement_id,
            identified_count, linked_count, vaccinated_count, recorded_by, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [rid, body.campaignId, body.campaignDayId, body.woredaId, body.settlementId ?? null, Math.max(0, Number(underVaccinated.identified_count || 0)), Math.max(0, Number(underVaccinated.linked_count || 0)), Math.max(0, Number(underVaccinated.vaccinated_count || 0)), userId, now]
        );
      }

      // Vaccination Teams (note: settlement reports skip overwriting woreda team totals unless no woreda row exists)
      if (!body.settlementId) {
        const exTm = await tx.queryOne<{ id: number }>(
          `SELECT id FROM vaccination_teams WHERE campaign_id = $1 AND campaign_day_id = $2 AND woreda_id = $3`,
          [body.campaignId, body.campaignDayId, body.woredaId]
        );
        if (exTm) {
          await tx.execute(
            `UPDATE vaccination_teams SET daily_report_id = $1, teams_deployed = $2, teams_expected_to_report = $3, teams_reported = $4, updated_at = $5 WHERE id = $6`,
            [rid, Math.max(0, Number(teams.teams_deployed || 0)), Math.max(0, Number(teams.teams_expected_to_report || 0)), Math.max(0, Number(teams.teams_reported || 0)), now, exTm.id]
          );
        } else {
          await tx.execute(
            `INSERT INTO vaccination_teams (
              daily_report_id, campaign_id, campaign_day_id, woreda_id,
              teams_deployed, teams_expected_to_report, teams_reported, updated_at
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
            [rid, body.campaignId, body.campaignDayId, body.woredaId, Math.max(0, Number(teams.teams_deployed || 0)), Math.max(0, Number(teams.teams_expected_to_report || 0)), Math.max(0, Number(teams.teams_reported || 0)), now]
          );
        }

        const exSm = await tx.queryOne<{ id: number }>(
          `SELECT id FROM social_mobilization_records WHERE campaign_id = $1 AND campaign_day_id = $2 AND woreda_id = $3`,
          [body.campaignId, body.campaignDayId, body.woredaId]
        );
        if (exSm) {
          await tx.execute(
            `UPDATE social_mobilization_records SET daily_report_id = $1, households_visited = $2, caregivers_group_discussions = $3, caregivers_home_ipc = $4, updated_at = $5 WHERE id = $6`,
            [rid, Math.max(0, Number(socialMobilization.households_visited || 0)), Math.max(0, Number(socialMobilization.caregivers_group_discussions || 0)), Math.max(0, Number(socialMobilization.caregivers_home_ipc || 0)), now, exSm.id]
          );
        } else {
          await tx.execute(
            `INSERT INTO social_mobilization_records (
              daily_report_id, campaign_id, campaign_day_id, woreda_id,
              households_visited, caregivers_group_discussions, caregivers_home_ipc, updated_at
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
            [rid, body.campaignId, body.campaignDayId, body.woredaId, Math.max(0, Number(socialMobilization.households_visited || 0)), Math.max(0, Number(socialMobilization.caregivers_group_discussions || 0)), Math.max(0, Number(socialMobilization.caregivers_home_ipc || 0)), now]
          );
        }
      }

      return rid;
    });

    return { reportId, warnings };
  }

  // Create draft daily report
  router.post('/', requirePermission('daily_report:create'), asyncHandler(async (req: Request, res: Response) => {
    const user = req.authUser!;
    const body = req.body as ReportMutationInput;
    const campaignId = parsePositiveInt(body?.campaignId);
    const campaignDayId = parsePositiveInt(body?.campaignDayId);
    const woredaId = parsePositiveInt(body?.woredaId);
    if (!campaignId || !campaignDayId || !woredaId) {
      res.status(400).json({ detail: 'Valid positive integer campaignId, campaignDayId, and woredaId are required.' });
      return;
    }
    body.campaignId = campaignId;
    body.campaignDayId = campaignDayId;
    body.woredaId = woredaId;
    if (!(await canAccessWoreda(db, user, Number(body.woredaId)))) {
      res.status(403).json({ detail: 'Cannot create a report outside your assigned geographical area.' });
      return;
    }

    const dup = body.settlementId
      ? await db.queryOne<{ id: number }>(
          `SELECT id FROM daily_reports WHERE campaign_id = $1 AND campaign_day_id = $2 AND settlement_id = $3`,
          [body.campaignId, body.campaignDayId, body.settlementId]
        )
      : await db.queryOne<{ id: number }>(
          `SELECT id FROM daily_reports WHERE campaign_id = $1 AND campaign_day_id = $2 AND woreda_id = $3 AND settlement_id IS NULL`,
          [body.campaignId, body.campaignDayId, body.woredaId]
        );

    if (dup) {
      res.status(409).json({ detail: 'A daily report already exists for this campaign day and geographical unit.', existingReportId: dup.id });
      return;
    }

    const roundState = await db.queryOne<{ is_active: number }>(
      `SELECT is_active FROM campaign_rounds WHERE campaign_id = $1`,
      [body.campaignId]
    );
    if (roundState && !roundState.is_active) {
      res.status(409).json({ detail: 'This campaign round is currently deactivated and cannot accept new reports.' });
      return;
    }

    let saveResult: { reportId: number; warnings: string[] };
    try {
      saveResult = await saveReportBody(user.id, null, body);
    } catch (err) {
      const code = err instanceof Error ? err.message : '';
      if (code === 'CAMPAIGN_NOT_FOUND') {
        res.status(404).json({ detail: 'Campaign not found.' });
        return;
      }
      if (code === 'CAMPAIGN_DAY_NOT_FOUND') {
        res.status(404).json({ detail: 'Campaign day not found for this campaign.' });
        return;
      }
      if (code === 'CAMPAIGN_DAY_LOCKED') {
        res.status(409).json({ detail: 'This campaign day is locked and cannot accept reports.' });
        return;
      }
      throw err;
    }
    const { reportId, warnings } = saveResult;
    const full = await hydrateFullReport(reportId);
    await recordAuditLog(db, {
      actorUserId: user.id,
      actorUsername: user.username,
      action: 'DAILY_REPORT_CREATED',
      entityType: 'daily_reports',
      entityId: reportId,
      afterState: { woredaId: body.woredaId, campaignDayId: body.campaignDayId },
      req,
    });

    if (body.afpAlertsCount > 0 || body.aefiAlertsCount > 0) {
      await notifyScopedReviewers(
        db,
        body.woredaId,
        ['SURVEILLANCE_OFFICER', 'ZONE_COORDINATOR', 'REGIONAL_COORDINATOR'],
        'Surveillance Alert Reported',
        `AFP (${body.afpAlertsCount}) / AEFI (${body.aefiAlertsCount}) alerts logged on report #${reportId}.`,
        'SURVEILLANCE',
        'daily_reports',
        reportId,
        user.id
      );

      if (body.afpAlertsCount > 0) {
        const woredaInfo = await db.queryOne<{ woreda_name: string; campaign_year: number; round_label: string | null; round_number: number }>(
          `SELECT w.name AS woreda_name, c.campaign_year, c.round_label, c.round_number
           FROM woredas w, campaigns c
           WHERE w.id = $1 AND c.id = $2`,
          [body.woredaId, body.campaignId]
        );
        void sendEmailNotification(db, {
          eventKey: 'IMPORTANT_SYSTEM_ALERT',
          variables: {
            campaign_year: woredaInfo ? String(woredaInfo.campaign_year) : undefined,
            campaign_round: woredaInfo ? woredaInfo.round_label || `Round ${woredaInfo.round_number}` : undefined,
            alert_title: `AFP Surveillance Alert Reported (${woredaInfo?.woreda_name || 'Woreda'})`,
            alert_severity: 'CRITICAL',
            error_summary: `AFP alerts: ${body.afpAlertsCount}, AEFI alerts: ${body.aefiAlertsCount} on daily report #${reportId}. Immediate field investigation required.`,
          },
          dedupKey: `report_afp:${reportId}`,
          triggeredByUserId: user.id,
        }).catch(() => undefined);
      }
    }

    res.status(201).json({ report: full, warnings });
  }));

  // Update draft or returned report (rejects if SUBMITTED/APPROVED/LOCKED)
  router.put('/:id', requirePermission('daily_report:update'), asyncHandler(async (req: Request, res: Response) => {
    const user = req.authUser!;
    const reportId = parsePositiveInt(req.params.id);
    if (!reportId) {
      res.status(400).json({ detail: 'Invalid report ID.' });
      return;
    }
    const existing = await db.queryOne<{ id: number; woreda_id: number; status: string; is_locked: number }>(
      `SELECT id, woreda_id, status, is_locked FROM daily_reports WHERE id = $1`,
      [reportId]
    );
    if (!existing) {
      res.status(404).json({ detail: 'Report not found.' });
      return;
    }
    if (!(await canAccessWoreda(db, user, existing.woreda_id))) {
      res.status(403).json({ detail: 'Geographical access denied.' });
      return;
    }
    if (existing.is_locked || existing.status === 'APPROVED') {
      res.status(409).json({ detail: 'Approved reports are locked. Submit an authorized Correction Request to modify this record.' });
      return;
    }
    if (existing.status === 'SUBMITTED' || existing.status === 'UNDER_REVIEW') {
      res.status(409).json({ detail: 'Submitted reports cannot be edited directly unless returned for revision.' });
      return;
    }

    const body = req.body as ReportMutationInput;
    const roundState = await db.queryOne<{ is_active: number }>(
      `SELECT cr.is_active FROM daily_reports dr LEFT JOIN campaign_rounds cr ON cr.campaign_id = dr.campaign_id WHERE dr.id = $1`,
      [reportId]
    );
    if (roundState && roundState.is_active === 0) {
      res.status(409).json({ detail: 'This campaign round is currently deactivated and locked for edits.' });
      return;
    }
    const { warnings } = await saveReportBody(user.id, reportId, body);
    const full = await hydrateFullReport(reportId);
    await recordAuditLog(db, {
      actorUserId: user.id,
      actorUsername: user.username,
      action: 'DAILY_REPORT_UPDATED',
      entityType: 'daily_reports',
      entityId: reportId,
      beforeState: existing,
      afterState: { status: (full as Record<string, unknown> | null)?.status ?? existing.status },
      req,
    });
    res.json({ report: full, warnings });
  }));

  // Delete draft report only
  router.delete('/:id', requirePermission('daily_report:delete'), asyncHandler(async (req: Request, res: Response) => {
    const user = req.authUser!;
    const reportId = parsePositiveInt(req.params.id);
    if (!reportId) {
      res.status(400).json({ detail: 'Invalid report ID.' });
      return;
    }
    const existing = await db.queryOne<{ id: number; woreda_id: number; status: string; is_locked: number }>(
      `SELECT id, woreda_id, status, is_locked FROM daily_reports WHERE id = $1`,
      [reportId]
    );
    if (!existing) {
      res.status(404).json({ detail: 'Report not found.' });
      return;
    }
    if (!(await canAccessWoreda(db, user, existing.woreda_id))) {
      res.status(403).json({ detail: 'Geographical access denied.' });
      return;
    }
    if (existing.is_locked || !['DRAFT', 'RETURNED'].includes(existing.status)) {
      res.status(409).json({ detail: 'Only DRAFT or RETURNED reports can be deleted.' });
      return;
    }

    await db.execute(`DELETE FROM daily_reports WHERE id = $1`, [reportId]);
    await recordAuditLog(db, {
      actorUserId: user.id,
      actorUsername: user.username,
      action: 'DAILY_REPORT_DELETED',
      entityType: 'daily_reports',
      entityId: reportId,
      beforeState: existing,
      req,
    });
    res.json({ ok: true });
  }));

  // Submit report for review
  router.post('/:id/submit', requirePermission('daily_report:submit'), asyncHandler(async (req: Request, res: Response) => {
    const user = req.authUser!;
    const reportId = parsePositiveInt(req.params.id);
    if (!reportId) {
      res.status(400).json({ detail: 'Invalid report ID.' });
      return;
    }
    const full = await hydrateFullReport(reportId);
    if (!full) {
      res.status(404).json({ detail: 'Report not found.' });
      return;
    }
    const woredaId = Number((full as Record<string, unknown>).woreda_id);
    if (!(await canAccessWoreda(db, user, woredaId))) {
      res.status(403).json({ detail: 'Geographical access denied.' });
      return;
    }
    if (!['DRAFT', 'RETURNED'].includes(String((full as Record<string, unknown>).status))) {
      res.status(409).json({ detail: 'Only DRAFT or RETURNED reports can be submitted.' });
      return;
    }

    const now = new Date().toISOString();
    const { note } = req.body ?? {};
    const countRow = await db.queryOne<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM report_submissions WHERE daily_report_id = $1`,
      [reportId]
    );
    const nextNum = Number(countRow?.cnt || 0) + 1;

    await db.transaction(async (tx) => {
      await tx.execute(
        `UPDATE daily_reports SET status = 'SUBMITTED', submitted_by = $1, submitted_at = $2, rejection_reason = NULL, updated_at = $3 WHERE id = $4`,
        [user.id, now, now, reportId]
      );
      const subId = await tx.insertReturningId(
        `INSERT INTO report_submissions (daily_report_id, submission_number, submitted_by, submitted_at, snapshot_payload_json, submission_note)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [reportId, nextNum, user.id, now, JSON.stringify(full), note || null]
      );
      await tx.execute(
        `INSERT INTO report_approvals (daily_report_id, submission_id, action, actor_id, actor_role_code, comments)
         VALUES ($1, $2, 'SUBMITTED', $3, $4, $5)`,
        [reportId, subId, user.id, user.roleCode, note || 'Submitted for review']
      );
    });

    await notifyScopedReviewers(
      db,
      woredaId,
      ['WOREDA_ADMIN', 'ZONE_COORDINATOR', 'REGIONAL_COORDINATOR', 'REGIONAL_ADMIN'],
      'Daily Report Submitted',
      `${(full as Record<string, unknown>).woreda_name} (${(full as Record<string, unknown>).day_label}) submitted for approval.`,
      'APPROVAL',
      'daily_reports',
      reportId,
      user.id
    );

    await recordAuditLog(db, {
      actorUserId: user.id,
      actorUsername: user.username,
      action: 'DAILY_REPORT_SUBMITTED',
      entityType: 'daily_reports',
      entityId: reportId,
      req,
    });
    res.json({ report: await hydrateFullReport(reportId) });
  }));

  // Review / Return with reason
  router.post('/:id/reject', requirePermission('daily_report:review'), asyncHandler(async (req: Request, res: Response) => {
    const user = req.authUser!;
    const reportId = parsePositiveInt(req.params.id);
    if (!reportId) {
      res.status(400).json({ detail: 'Invalid report ID.' });
      return;
    }
    const { reason } = req.body ?? {};
    if (!reason || String(reason).trim().length < 5) {
      res.status(400).json({ detail: 'A rejection reason (minimum 5 characters) is required.' });
      return;
    }

    const report = await db.queryOne<{ id: number; woreda_id: number; status: string; submitted_by: number | null; created_by: number | null }>(
      `SELECT id, woreda_id, status, submitted_by, created_by FROM daily_reports WHERE id = $1`,
      [reportId]
    );
    if (!report) {
      res.status(404).json({ detail: 'Report not found.' });
      return;
    }
    if (!(await canAccessWoreda(db, user, report.woreda_id))) {
      res.status(403).json({ detail: 'Geographical access denied.' });
      return;
    }
    if (!['SUBMITTED', 'UNDER_REVIEW'].includes(report.status)) {
      res.status(409).json({ detail: 'Only submitted or under-review reports can be returned.' });
      return;
    }

    const latestSub = await db.queryOne<{ id: number }>(
      `SELECT id FROM report_submissions WHERE daily_report_id = $1 ORDER BY submission_number DESC LIMIT 1`,
      [reportId]
    );
    if (!latestSub) {
      res.status(409).json({ detail: 'No submission record found.' });
      return;
    }

    const now = new Date().toISOString();
    await db.transaction(async (tx) => {
      await tx.execute(
        `UPDATE daily_reports SET status = 'RETURNED', rejection_reason = $1, reviewed_by = $2, reviewed_at = $3, updated_at = $4 WHERE id = $5`,
        [String(reason).trim(), user.id, now, now, reportId]
      );
      await tx.execute(
        `INSERT INTO report_approvals (daily_report_id, submission_id, action, actor_id, actor_role_code, comments)
         VALUES ($1, $2, 'RETURNED', $3, $4, $5)`,
        [reportId, latestSub.id, user.id, user.roleCode, String(reason).trim()]
      );
    });

    const notifyUid = report.submitted_by || report.created_by;
    if (notifyUid) {
      await createNotification(db, {
        recipientUserId: notifyUid,
        title: 'Daily Report Returned for Revision',
        message: `Report #${reportId} was returned: ${String(reason).trim()}`,
        category: 'RETURNED',
        relatedEntityType: 'daily_reports',
        relatedEntityId: reportId,
      });
    }

    await recordAuditLog(db, {
      actorUserId: user.id,
      actorUsername: user.username,
      action: 'DAILY_REPORT_REJECTED',
      entityType: 'daily_reports',
      entityId: reportId,
      afterState: { reason: String(reason).trim() },
      req,
    });
    res.json({ report: await hydrateFullReport(reportId) });
  }));

  // Approve & lock report (strict segregation of duties: submitter != approver)
  router.post('/:id/approve', requirePermission('daily_report:approve'), asyncHandler(async (req: Request, res: Response) => {
    const user = req.authUser!;
    const reportId = parsePositiveInt(req.params.id);
    if (!reportId) {
      res.status(400).json({ detail: 'Invalid report ID.' });
      return;
    }
    const { comment } = req.body ?? {};
    const report = await db.queryOne<{ id: number; woreda_id: number; status: string; submitted_by: number | null }>(
      `SELECT id, woreda_id, status, submitted_by FROM daily_reports WHERE id = $1`,
      [reportId]
    );
    if (!report) {
      res.status(404).json({ detail: 'Report not found.' });
      return;
    }
    if (!(await canAccessWoreda(db, user, report.woreda_id))) {
      res.status(403).json({ detail: 'Geographical access denied.' });
      return;
    }
    if (!['SUBMITTED', 'UNDER_REVIEW'].includes(report.status)) {
      res.status(409).json({ detail: 'Only submitted or under-review reports can be approved.' });
      return;
    }
    if (report.submitted_by === user.id) {
      res.status(403).json({ detail: 'Segregation of duties violation: You cannot approve your own submission.' });
      return;
    }

    const latestSub = await db.queryOne<{ id: number }>(
      `SELECT id FROM report_submissions WHERE daily_report_id = $1 ORDER BY submission_number DESC LIMIT 1`,
      [reportId]
    );
    if (!latestSub) {
      res.status(409).json({ detail: 'No submission record found.' });
      return;
    }

    const now = new Date().toISOString();
    await db.transaction(async (tx) => {
      await tx.execute(
        `UPDATE daily_reports SET status = 'APPROVED', is_locked = 1, approved_by = $1, approved_at = $2, updated_at = $3 WHERE id = $4`,
        [user.id, now, now, reportId]
      );
      await tx.execute(
        `INSERT INTO report_approvals (daily_report_id, submission_id, action, actor_id, actor_role_code, comments)
         VALUES ($1, $2, 'APPROVED', $3, $4, $5)`,
        [reportId, latestSub.id, user.id, user.roleCode, comment || 'Approved and locked']
      );
    });

    await recordAuditLog(db, {
      actorUserId: user.id,
      actorUsername: user.username,
      action: 'DAILY_REPORT_APPROVED',
      entityType: 'daily_reports',
      entityId: reportId,
      afterState: { status: 'APPROVED', isLocked: true },
      req,
    });
    res.json({ report: await hydrateFullReport(reportId) });
  }));

  // Request correction on an approved & locked report
  router.post('/:id/correction-requests', requirePermission('daily_report:correction_request'), asyncHandler(async (req: Request, res: Response) => {
    const user = req.authUser!;
    const reportId = parsePositiveInt(req.params.id);
    if (!reportId) {
      res.status(400).json({ detail: 'Invalid report ID.' });
      return;
    }
    const { reason, proposedChanges } = req.body ?? {};
    if (!reason || !proposedChanges || typeof proposedChanges !== 'object') {
      res.status(400).json({ detail: 'Reason and proposedChanges object are required.' });
      return;
    }

    const report = await db.queryOne<{ id: number; woreda_id: number; status: string }>(
      `SELECT id, woreda_id, status FROM daily_reports WHERE id = $1`,
      [reportId]
    );
    if (!report) {
      res.status(404).json({ detail: 'Report not found.' });
      return;
    }
    if (!(await canAccessWoreda(db, user, report.woreda_id))) {
      res.status(403).json({ detail: 'Geographical access denied.' });
      return;
    }
    if (report.status !== 'APPROVED') {
      res.status(409).json({ detail: 'Correction requests apply only to APPROVED locked reports.' });
      return;
    }

    const latestSub = await db.queryOne<{ id: number }>(
      `SELECT id FROM report_submissions WHERE daily_report_id = $1 ORDER BY submission_number DESC LIMIT 1`,
      [reportId]
    );

    const reqId = await db.transaction(async (tx) => {
      const id = await tx.insertReturningId(
        `INSERT INTO report_correction_requests (daily_report_id, requested_by, reason, proposed_changes_json, status)
         VALUES ($1, $2, $3, $4, 'PENDING')`,
        [reportId, user.id, String(reason).trim(), JSON.stringify(proposedChanges)]
      );
      if (latestSub) {
        await tx.execute(
          `INSERT INTO report_approvals (daily_report_id, submission_id, action, actor_id, actor_role_code, comments)
           VALUES ($1, $2, 'CORRECTION_REQUESTED', $3, $4, $5)`,
          [reportId, latestSub.id, user.id, user.roleCode, String(reason).trim()]
        );
      }
      return id;
    });

    await notifyScopedReviewers(
      db,
      report.woreda_id,
      ['ZONE_COORDINATOR', 'REGIONAL_COORDINATOR', 'REGIONAL_ADMIN', 'SUPER_ADMIN'],
      'Correction Request Submitted',
      `Authorized correction requested for locked report #${reportId}: ${String(reason).trim()}`,
      'APPROVAL',
      'daily_reports',
      reportId,
      user.id
    );

    await recordAuditLog(db, {
      actorUserId: user.id,
      actorUsername: user.username,
      action: 'CORRECTION_REQUESTED',
      entityType: 'report_correction_requests',
      entityId: reqId,
      afterState: { reportId, reason, proposedChanges },
      req,
    });
    res.status(201).json({ id: reqId });
  }));

  // Approve or Reject a correction request (unlocks, applies version++, re-locks or returns)
  router.post('/correction-requests/:reqId/resolve', requirePermission('daily_report:correction_approve'), asyncHandler(async (req: Request, res: Response) => {
    const user = req.authUser!;
    const reqId = parsePositiveInt(req.params.reqId);
    if (!reqId) {
      res.status(400).json({ detail: 'Invalid correction request ID.' });
      return;
    }
    const { decision, reviewComment } = req.body ?? {};
    if (!['APPROVED', 'REJECTED'].includes(decision)) {
      res.status(400).json({ detail: 'decision must be APPROVED or REJECTED.' });
      return;
    }

    const cr = await db.queryOne<{
      id: number;
      daily_report_id: number;
      requested_by: number;
      reason: string;
      proposed_changes_json: string;
      status: string;
    }>(`SELECT * FROM report_correction_requests WHERE id = $1`, [reqId]);
    if (!cr) {
      res.status(404).json({ detail: 'Correction request not found.' });
      return;
    }
    if (cr.status !== 'PENDING') {
      res.status(409).json({ detail: 'Correction request has already been resolved.' });
      return;
    }
    if (cr.requested_by === user.id && user.roleCode !== 'SUPER_ADMIN') {
      res.status(403).json({ detail: 'Requester cannot approve their own correction request.' });
      return;
    }

    const beforeReport = await hydrateFullReport(cr.daily_report_id);
    if (!beforeReport) {
      res.status(404).json({ detail: 'Parent daily report not found.' });
      return;
    }
    const woredaId = Number((beforeReport as Record<string, unknown>).woreda_id);
    if (!(await canAccessWoreda(db, user, woredaId))) {
      res.status(403).json({ detail: 'Geographical access denied.' });
      return;
    }

    const latestSub = await db.queryOne<{ id: number }>(
      `SELECT id FROM report_submissions WHERE daily_report_id = $1 ORDER BY submission_number DESC LIMIT 1`,
      [cr.daily_report_id]
    );
    const now = new Date().toISOString();

    if (decision === 'APPROVED') {
      const proposed = JSON.parse(cr.proposed_changes_json) as Partial<ReportMutationInput>;
      const existingVacc = (beforeReport as Record<string, unknown>).vaccination as Record<string, number>;
      const existingZd = (beforeReport as Record<string, unknown>).zero_dose as Record<string, number>;
      const existingUv = (beforeReport as Record<string, unknown>).under_vaccinated as Record<string, number>;
      const existingTm = (beforeReport as Record<string, unknown>).teams as Record<string, number>;
      const existingSm = (beforeReport as Record<string, unknown>).social_mobilization as Record<string, number>;
      const invArr = ((beforeReport as Record<string, unknown>).vaccine_inventory as Array<Record<string, number>>) || [];
      const nopv2Inv = invArr.find((i) => String(i.vaccine_type) === 'nOPV2') || {};
      const bopvInv = invArr.find((i) => String(i.vaccine_type) === 'bOPV') || {};
      const survArr = ((beforeReport as Record<string, unknown>).surveillance as Array<Record<string, unknown>>) || [];
      const afpCount = Number(survArr.find((s) => s.alert_type === 'AFP')?.alert_count ?? 0);
      const aefiCount = Number(survArr.find((s) => s.alert_type === 'AEFI')?.alert_count ?? 0);

      await saveReportBody(user.id, cr.daily_report_id, {
        campaignId: Number((beforeReport as Record<string, unknown>).campaign_id),
        campaignDayId: Number((beforeReport as Record<string, unknown>).campaign_day_id),
        woredaId,
        settlementId: (beforeReport as Record<string, unknown>).settlement_id as number | null,
        remarks: proposed.remarks !== undefined ? proposed.remarks : ((beforeReport as Record<string, unknown>).remarks as string | null),
        vaccination: {
          age_0_11m_vaccinated_before: proposed.vaccination?.age_0_11m_vaccinated_before ?? Number(existingVacc?.age_0_11m_vaccinated_before || 0),
          age_0_11m_not_vaccinated_before: proposed.vaccination?.age_0_11m_not_vaccinated_before ?? Number(existingVacc?.age_0_11m_not_vaccinated_before || 0),
          age_12_59m_vaccinated_before: proposed.vaccination?.age_12_59m_vaccinated_before ?? Number(existingVacc?.age_12_59m_vaccinated_before || 0),
          age_12_59m_not_vaccinated_before: proposed.vaccination?.age_12_59m_not_vaccinated_before ?? Number(existingVacc?.age_12_59m_not_vaccinated_before || 0),
          age_60_120m_vaccinated_before: proposed.vaccination?.age_60_120m_vaccinated_before ?? Number(existingVacc?.age_60_120m_vaccinated_before || 0),
          age_60_120m_not_vaccinated_before: proposed.vaccination?.age_60_120m_not_vaccinated_before ?? Number(existingVacc?.age_60_120m_not_vaccinated_before || 0),
        },
        nopv2: {
          vials_opening: proposed.nopv2?.vials_opening ?? Number(nopv2Inv.vials_opening || 0),
          vials_received: proposed.nopv2?.vials_received ?? Number(nopv2Inv.vials_received || 0),
          vials_distributed: proposed.nopv2?.vials_distributed ?? Number(nopv2Inv.vials_distributed || 0),
          vials_used: proposed.nopv2?.vials_used ?? Number(nopv2Inv.vials_used || 0),
          vials_partially_used: proposed.nopv2?.vials_partially_used ?? Number(nopv2Inv.vials_partially_used || 0),
          vials_returned_unused_good: proposed.nopv2?.vials_returned_unused_good ?? Number(nopv2Inv.vials_returned_unused_good || 0),
          vials_broken: proposed.nopv2?.vials_broken ?? Number(nopv2Inv.vials_broken || 0),
          vials_returned_bad_vvm: proposed.nopv2?.vials_returned_bad_vvm ?? Number(nopv2Inv.vials_returned_bad_vvm || 0),
          vials_lost: proposed.nopv2?.vials_lost ?? Number(nopv2Inv.vials_lost || 0),
        },
        bopv: {
          vials_opening: proposed.bopv?.vials_opening ?? Number(bopvInv.vials_opening || 0),
          vials_received: proposed.bopv?.vials_received ?? Number(bopvInv.vials_received || 0),
          vials_distributed: proposed.bopv?.vials_distributed ?? Number(bopvInv.vials_distributed || 0),
          vials_used: proposed.bopv?.vials_used ?? Number(bopvInv.vials_used || 0),
          vials_partially_used: proposed.bopv?.vials_partially_used ?? Number(bopvInv.vials_partially_used || 0),
          vials_returned_unused_good: proposed.bopv?.vials_returned_unused_good ?? Number(bopvInv.vials_returned_unused_good || 0),
          vials_broken: proposed.bopv?.vials_broken ?? Number(bopvInv.vials_broken || 0),
          vials_returned_bad_vvm: proposed.bopv?.vials_returned_bad_vvm ?? Number(bopvInv.vials_returned_bad_vvm || 0),
          vials_lost: proposed.bopv?.vials_lost ?? Number(bopvInv.vials_lost || 0),
        },
        afpAlertsCount: proposed.afpAlertsCount ?? afpCount,
        aefiAlertsCount: proposed.aefiAlertsCount ?? aefiCount,
        zeroDose: {
          identified_count: proposed.zeroDose?.identified_count ?? Number(existingZd?.identified_count || 0),
          linked_count: proposed.zeroDose?.linked_count ?? Number(existingZd?.linked_count || 0),
          vaccinated_count: proposed.zeroDose?.vaccinated_count ?? Number(existingZd?.vaccinated_count || 0),
        },
        underVaccinated: {
          identified_count: proposed.underVaccinated?.identified_count ?? Number(existingUv?.identified_count || 0),
          linked_count: proposed.underVaccinated?.linked_count ?? Number(existingUv?.linked_count || 0),
          vaccinated_count: proposed.underVaccinated?.vaccinated_count ?? Number(existingUv?.vaccinated_count || 0),
        },
        teams: {
          teams_deployed: proposed.teams?.teams_deployed ?? Number(existingTm?.teams_deployed || 0),
          teams_expected_to_report: proposed.teams?.teams_expected_to_report ?? Number(existingTm?.teams_expected_to_report || 0),
          teams_reported: proposed.teams?.teams_reported ?? Number(existingTm?.teams_reported || 0),
        },
        socialMobilization: {
          households_visited: proposed.socialMobilization?.households_visited ?? Number(existingSm?.households_visited || 0),
          caregivers_group_discussions: proposed.socialMobilization?.caregivers_group_discussions ?? Number(existingSm?.caregivers_group_discussions || 0),
          caregivers_home_ipc: proposed.socialMobilization?.caregivers_home_ipc ?? Number(existingSm?.caregivers_home_ipc || 0),
        },
      });
    }

    await db.transaction(async (tx) => {
      await tx.execute(
        `UPDATE report_correction_requests SET status = $1, reviewed_by = $2, reviewed_at = $3, review_comment = $4 WHERE id = $5`,
        [decision, user.id, now, reviewComment || null, reqId]
      );
      if (decision === 'APPROVED') {
        await tx.execute(
          `UPDATE daily_reports SET status = 'APPROVED', is_locked = 1, version_number = version_number + 1, updated_at = $1 WHERE id = $2`,
          [now, cr.daily_report_id]
        );
      }
      if (latestSub) {
        await tx.execute(
          `INSERT INTO report_approvals (daily_report_id, submission_id, action, actor_id, actor_role_code, comments)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            cr.daily_report_id,
            latestSub.id,
            decision === 'APPROVED' ? 'CORRECTION_APPROVED' : 'CORRECTION_REJECTED',
            user.id,
            user.roleCode,
            reviewComment || cr.reason,
          ]
        );
      }
    });

    const afterReport = await hydrateFullReport(cr.daily_report_id);
    await recordAuditLog(db, {
      actorUserId: user.id,
      actorUsername: user.username,
      action: `CORRECTION_${decision}`,
      entityType: 'daily_reports',
      entityId: cr.daily_report_id,
      beforeState: beforeReport,
      afterState: afterReport,
      req,
    });
    res.json({ report: afterReport });
  }));

  return router;
}
