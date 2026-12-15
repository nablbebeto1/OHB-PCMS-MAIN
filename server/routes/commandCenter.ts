import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Request, Response, Router } from 'express';
import type { DbClient } from '../db/client.ts';
import {
  buildWoredaScopeFilter,
  canAccessWoreda,
  notifyScopedReviewers,
  recordAuditLog,
  requirePermission,
  type AuthUser,
} from '../middleware/auth.ts';
import { sendEmailNotification } from '../services/emailService.ts';

function buildGeoFilterClause(
  user: AuthUser,
  startIdx: number,
  regionId: number | null,
  zoneId: number | null,
  woredaId: number | null
): { sql: string; params: unknown[]; nextIndex: number } {
  const scope = buildWoredaScopeFilter(user, startIdx, 'w.id', 'z.id', 'z.region_id');
  const clauses = [scope.sql];
  const params = [...scope.params];
  let idx = scope.nextIndex;
  if (regionId) {
    clauses.push(`z.region_id = $${idx++}`);
    params.push(regionId);
  }
  if (zoneId) {
    clauses.push(`z.id = $${idx++}`);
    params.push(zoneId);
  }
  if (woredaId) {
    clauses.push(`w.id = $${idx++}`);
    params.push(woredaId);
  }
  return { sql: clauses.join(' AND '), params, nextIndex: idx };
}

async function getCampaignMeta(db: DbClient, campaignId: number) {
  const campaign = await db.queryOne<{
    id: number;
    code: string;
    name: string;
    campaign_year: number;
    round_number: number;
    round_label: string | null;
    nopv2_doses_per_vial: number;
    bopv_doses_per_vial: number;
    total_days: number;
    target_divisor_days: number;
    include_60_120m_in_total: number;
    include_lost_in_wastage: number;
    wastage_alert_threshold_pct: number;
    start_date: string;
    end_date: string;
    status: string;
  }>(`SELECT * FROM campaigns WHERE id = $1`, [campaignId]);

  const days = await db.query<{
    id: number;
    day_number: number;
    day_label: string;
    campaign_date: string;
    day_type: string;
    is_locked: number;
  }>(
    `SELECT id, day_number, day_label, campaign_date, day_type, is_locked
     FROM campaign_days WHERE campaign_id = $1 ORDER BY day_number`,
    [campaignId]
  );

  // Determine active/latest campaign day with data or matching today
  const latestReportedDay = await db.queryOne<{ campaign_day_id: number }>(
    `SELECT dr.campaign_day_id
     FROM daily_reports dr
     JOIN campaign_days cd ON cd.id = dr.campaign_day_id
     WHERE dr.campaign_id = $1
     ORDER BY cd.day_number DESC LIMIT 1`,
    [campaignId]
  );

  const todayIso = new Date().toISOString().slice(0, 10);
  const matchingToday = days.find((d) => d.campaign_date === todayIso);
  const latestByReport = days.find((d) => d.id === latestReportedDay?.campaign_day_id);
  const currentDay = matchingToday || latestByReport || days[0] || null;

  const elapsedDays = days.filter((d) =>
    currentDay ? d.day_number <= currentDay.day_number : d.campaign_date <= todayIso
  );

  return { campaign, days, currentDay, elapsedDaysCount: Math.max(1, elapsedDays.length || days.length || 1) };
}

export function registerCommandCenterRoutes(router: Router, db: DbClient) {
  // 1. Extended Executive Dashboard
  router.get('/dashboard', async (req: Request, res: Response) => {
    const user = req.authUser!;
    const campaignId = Number(req.query.campaignId || 1);
    const regionId = req.query.regionId ? Number(req.query.regionId) : null;
    const zoneId = req.query.zoneId ? Number(req.query.zoneId) : null;
    const woredaId = req.query.woredaId ? Number(req.query.woredaId) : null;
    const campaignDayId = req.query.campaignDayId ? Number(req.query.campaignDayId) : null;

    const meta = await getCampaignMeta(db, campaignId);
    const filter = buildGeoFilterClause(user, 2, regionId, zoneId, woredaId);

    const geoTotals = await db.queryOne<{ total_woredas: number; total_planned_target: number }>(
      `SELECT COUNT(DISTINCT w.id) AS total_woredas,
              COALESCE(SUM(ct.total_planned_target), 0) AS total_planned_target
       FROM woredas w
       JOIN zones z ON z.id = w.zone_id
       LEFT JOIN campaign_targets ct ON ct.campaign_id = $1 AND ct.woreda_id = w.id AND ct.settlement_id IS NULL
       WHERE w.is_active = 1 AND ${filter.sql}`,
      [campaignId, ...filter.params]
    );

    const dayParamClause = campaignDayId ? ` AND dr.campaign_day_id = $${filter.nextIndex}` : '';
    const dayParams = campaignDayId ? [...filter.params, campaignDayId] : filter.params;

    const vaccTotals = await db.queryOne<Record<string, number>>(
      `SELECT COUNT(DISTINCT dr.id) AS total_reports,
              SUM(CASE WHEN dr.status = 'APPROVED' THEN 1 ELSE 0 END) AS approved_reports,
              SUM(CASE WHEN dr.status IN ('SUBMITTED','UNDER_REVIEW') THEN 1 ELSE 0 END) AS pending_reports,
              SUM(CASE WHEN dr.status = 'RETURNED' THEN 1 ELSE 0 END) AS returned_reports,
              SUM(CASE WHEN dr.status = 'DRAFT' THEN 1 ELSE 0 END) AS draft_reports,
              SUM(CASE WHEN dr.submitted_at IS NOT NULL AND substr(CAST(dr.submitted_at AS TEXT), 1, 10) > cd.campaign_date THEN 1 ELSE 0 END) AS late_reports,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before), 0) AS a0_11_vb,
              COALESCE(SUM(vr.age_0_11m_not_vaccinated_before), 0) AS a0_11_nvb,
              COALESCE(SUM(vr.age_12_59m_vaccinated_before), 0) AS a12_59_vb,
              COALESCE(SUM(vr.age_12_59m_not_vaccinated_before), 0) AS a12_59_nvb,
              COALESCE(SUM(vr.age_60_120m_vaccinated_before), 0) AS a60_120_vb,
              COALESCE(SUM(vr.age_60_120m_not_vaccinated_before), 0) AS a60_120_nvb
       FROM daily_reports dr
       JOIN campaign_days cd ON cd.id = dr.campaign_day_id
       JOIN woredas w ON w.id = dr.woreda_id
       JOIN zones z ON z.id = w.zone_id
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE dr.campaign_id = $1 AND dr.settlement_id IS NULL AND ${filter.sql}${dayParamClause}`,
      [campaignId, ...dayParams]
    );

    const targetDayForDaily = campaignDayId || meta.currentDay?.id || null;
    let dailySummary = { vaccinated_0_59m: 0, vaccinated_60_120m: 0, reports_count: 0 };
    if (targetDayForDaily) {
      const shifted = buildGeoFilterClause(user, 3, regionId, zoneId, woredaId);
      const dRowSafe = await db.queryOne<{ v059: number; v60: number; cnt: number }>(
        `SELECT COUNT(DISTINCT dr.id) AS cnt,
                COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS v059,
                COALESCE(SUM(vr.age_60_120m_vaccinated_before + vr.age_60_120m_not_vaccinated_before), 0) AS v60
         FROM daily_reports dr
         JOIN woredas w ON w.id = dr.woreda_id
         JOIN zones z ON z.id = w.zone_id
         LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
         WHERE dr.campaign_id = $1 AND dr.settlement_id IS NULL AND dr.campaign_day_id = $2 AND ${shifted.sql}`,
        [campaignId, targetDayForDaily, ...shifted.params]
      );
      dailySummary = {
        vaccinated_0_59m: Number(dRowSafe?.v059 || 0),
        vaccinated_60_120m: Number(dRowSafe?.v60 || 0),
        reports_count: Number(dRowSafe?.cnt || 0),
      };
    }

    const vaccineRows = await db.query<Record<string, unknown>>(
      `SELECT vi.vaccine_type,
              COALESCE(SUM(vi.vials_opening), 0) AS vials_opening,
              COALESCE(SUM(vi.vials_received), 0) AS vials_received,
              COALESCE(SUM(vi.vials_distributed), 0) AS vials_distributed,
              COALESCE(SUM(vi.vials_used), 0) AS vials_used,
              COALESCE(SUM(vi.vials_partially_used), 0) AS vials_partially_used,
              COALESCE(SUM(vi.vials_returned_unused_good), 0) AS vials_returned_good,
              COALESCE(SUM(vi.vials_broken), 0) AS vials_broken,
              COALESCE(SUM(vi.vials_returned_bad_vvm), 0) AS vials_damaged_vvm,
              COALESCE(SUM(vi.vials_lost), 0) AS vials_lost,
              COALESCE(SUM(vi.vials_closing), 0) AS vials_closing,
              AVG(vi.computed_wastage_rate_pct) AS avg_wastage_pct,
              SUM(CASE WHEN vi.discrepancy_flag = 1 THEN 1 ELSE 0 END) AS discrepancy_count,
              SUM(CASE WHEN COALESCE(vi.computed_wastage_rate_pct, 0) > $2 THEN 1 ELSE 0 END) AS high_wastage_count
       FROM vaccine_inventory vi
       JOIN daily_reports dr ON dr.id = vi.daily_report_id
       JOIN woredas w ON w.id = dr.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE dr.campaign_id = $1 AND ${buildGeoFilterClause(user, 3, regionId, zoneId, woredaId).sql}
       GROUP BY vi.vaccine_type`,
      [
        campaignId,
        Number(meta.campaign?.wastage_alert_threshold_pct ?? 15),
        ...buildGeoFilterClause(user, 3, regionId, zoneId, woredaId).params,
      ]
    );

    const zeroDoseTotals = await db.queryOne<{ identified: number; linked: number; vaccinated: number }>(
      `SELECT COALESCE(SUM(zd.identified_count), 0) AS identified,
              COALESCE(SUM(zd.linked_count), 0) AS linked,
              COALESCE(SUM(zd.vaccinated_count), 0) AS vaccinated
       FROM zero_dose_records zd
       JOIN woredas w ON w.id = zd.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE zd.campaign_id = $1 AND ${filter.sql}`,
      [campaignId, ...filter.params]
    );

    const underVaccTotals = await db.queryOne<{ identified: number; linked: number; vaccinated: number }>(
      `SELECT COALESCE(SUM(uv.identified_count), 0) AS identified,
              COALESCE(SUM(uv.linked_count), 0) AS linked,
              COALESCE(SUM(uv.vaccinated_count), 0) AS vaccinated
       FROM under_vaccinated_records uv
       JOIN woredas w ON w.id = uv.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE uv.campaign_id = $1 AND ${filter.sql}`,
      [campaignId, ...filter.params]
    );

    const teamsTotals = await db.queryOne<{ deployed: number; expected_to_report: number; reported: number }>(
      `SELECT COALESCE(SUM(vt.teams_deployed), 0) AS deployed,
              COALESCE(SUM(vt.teams_expected_to_report), 0) AS expected_to_report,
              COALESCE(SUM(vt.teams_reported), 0) AS reported
       FROM vaccination_teams vt
       JOIN woredas w ON w.id = vt.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE vt.campaign_id = $1 AND ${filter.sql}`,
      [campaignId, ...filter.params]
    );

    const socMobTotals = await db.queryOne<{ hh: number; groups: number; ipc: number }>(
      `SELECT COALESCE(SUM(sm.households_visited), 0) AS hh,
              COALESCE(SUM(sm.caregivers_group_discussions), 0) AS groups,
              COALESCE(SUM(sm.caregivers_home_ipc), 0) AS ipc
       FROM social_mobilization_records sm
       JOIN woredas w ON w.id = sm.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE sm.campaign_id = $1 AND ${filter.sql}`,
      [campaignId, ...filter.params]
    );

    const securitySummary = await db.query<Record<string, unknown>>(
      `SELECT saa.accessibility_status, COUNT(*) AS count, COALESCE(SUM(saa.unreached_population), 0) AS unreached_population
       FROM security_affected_areas saa
       JOIN woredas w ON w.id = saa.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE saa.campaign_id = $1 AND ${filter.sql}
       GROUP BY saa.accessibility_status`,
      [campaignId, ...filter.params]
    );

    const surveillanceSummary = await db.query<Record<string, unknown>>(
      `SELECT sa.alert_type, COALESCE(SUM(sa.alert_count), 0) AS total_alerts,
              SUM(CASE WHEN sa.status IN ('OPEN','UNDER_INVESTIGATION') THEN 1 ELSE 0 END) AS open_records
       FROM surveillance_alerts sa
       JOIN woredas w ON w.id = sa.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE sa.campaign_id = $1 AND ${filter.sql}
       GROUP BY sa.alert_type`,
      [campaignId, ...filter.params]
    );

    const dailyTrendRaw = await db.query<Record<string, unknown>>(
      `SELECT cd.id AS campaign_day_id, cd.day_number, cd.day_label, cd.campaign_date, cd.day_type,
              COUNT(DISTINCT dr.id) AS reports_submitted,
              SUM(CASE WHEN dr.status = 'APPROVED' THEN 1 ELSE 0 END) AS approved_reports,
              COALESCE(SUM(
                vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before +
                vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before
              ), 0) AS vaccinated_0_59m,
              COALESCE(SUM(vr.age_60_120m_vaccinated_before + vr.age_60_120m_not_vaccinated_before), 0) AS vaccinated_60_120m
       FROM campaign_days cd
       LEFT JOIN daily_reports dr ON dr.campaign_day_id = cd.id AND dr.campaign_id = $1 AND dr.settlement_id IS NULL
       LEFT JOIN woredas w ON w.id = dr.woreda_id
       LEFT JOIN zones z ON z.id = w.zone_id
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE cd.campaign_id = $1 AND (dr.id IS NULL OR ${filter.sql})
       GROUP BY cd.id, cd.day_number, cd.day_label, cd.campaign_date, cd.day_type
       ORDER BY cd.day_number`,
      [campaignId, ...filter.params]
    );

    const totalPlannedTarget = Number(geoTotals?.total_planned_target || 0);
    const divisorDays = Math.max(1, Number(meta.campaign?.target_divisor_days || 4));
    const dailyTarget = Number((totalPlannedTarget / divisorDays).toFixed(0));

    let running059 = 0;
    const dailyTrend = dailyTrendRaw.map((d) => {
      const v059 = Number(d.vaccinated_0_59m || 0);
      running059 += v059;
      return {
        ...d,
        vaccinated_0_59m: v059,
        vaccinated_60_120m: Number(d.vaccinated_60_120m || 0),
        reports_submitted: Number(d.reports_submitted || 0),
        approved_reports: Number(d.approved_reports || 0),
        cumulative_0_59m: running059,
        daily_target: dailyTarget,
        daily_coverage_pct: dailyTarget > 0 ? Number(((v059 / dailyTarget) * 100).toFixed(1)) : 0,
        cumulative_coverage_pct: totalPlannedTarget > 0 ? Number(((running059 / totalPlannedTarget) * 100).toFixed(1)) : 0,
      };
    });

    const zonePerformance = await db.query<Record<string, unknown>>(
      `SELECT z.id AS zone_id, z.name AS zone_name, COUNT(DISTINCT w.id) AS woredas_count,
              COALESCE(SUM(ct.total_planned_target), 0) AS planned_target,
              COUNT(DISTINCT dr.id) AS reports_submitted,
              SUM(CASE WHEN dr.status = 'APPROVED' THEN 1 ELSE 0 END) AS approved_reports,
              COALESCE(SUM(
                vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before +
                vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before
              ), 0) AS vaccinated_0_59m,
              COALESCE(SUM(vr.age_60_120m_vaccinated_before + vr.age_60_120m_not_vaccinated_before), 0) AS vaccinated_60_120m
       FROM zones z
       JOIN woredas w ON w.zone_id = z.id
       LEFT JOIN campaign_targets ct ON ct.campaign_id = $1 AND ct.woreda_id = w.id AND ct.settlement_id IS NULL
       LEFT JOIN daily_reports dr ON dr.campaign_id = $1 AND dr.woreda_id = w.id AND dr.settlement_id IS NULL
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE w.is_active = 1 AND ${filter.sql}
       GROUP BY z.id, z.name
       ORDER BY z.name`,
      [campaignId, ...filter.params]
    );

    const a0_11_vb = Number(vaccTotals?.a0_11_vb || 0);
    const a0_11_nvb = Number(vaccTotals?.a0_11_nvb || 0);
    const a12_59_vb = Number(vaccTotals?.a12_59_vb || 0);
    const a12_59_nvb = Number(vaccTotals?.a12_59_nvb || 0);
    const a60_120_vb = Number(vaccTotals?.a60_120_vb || 0);
    const a60_120_nvb = Number(vaccTotals?.a60_120_nvb || 0);
    const total059 = a0_11_vb + a0_11_nvb + a12_59_vb + a12_59_nvb;
    const total60120 = a60_120_vb + a60_120_nvb;

    const totalWoredas = Number(geoTotals?.total_woredas || 0);
    const expectedReports = totalWoredas * (campaignDayId ? 1 : meta.elapsedDaysCount);
    const totalReports = Number(vaccTotals?.total_reports || 0);
    const approvedReports = Number(vaccTotals?.approved_reports || 0);
    const pendingReviewReports = Number(vaccTotals?.pending_reports || 0);
    const returnedReports = Number(vaccTotals?.returned_reports || 0);
    const draftReports = Number(vaccTotals?.draft_reports || 0);
    const lateReports = Number(vaccTotals?.late_reports || 0);
    const submittedOrApproved = totalReports - draftReports;
    const missingReports = Math.max(0, expectedReports - submittedOrApproved);

    const mapVaccineRow = (vType: string) => {
      const row = vaccineRows.find((r) => r.vaccine_type === vType);
      return {
        vaccineType: vType,
        vialsOpening: Number(row?.vials_opening || 0),
        vialsReceived: Number(row?.vials_received || 0),
        vialsDistributed: Number(row?.vials_distributed || 0),
        vialsUsed: Number(row?.vials_used || 0),
        vialsPartiallyUsed: Number(row?.vials_partially_used || 0),
        vialsReturnedGood: Number(row?.vials_returned_good || 0),
        vialsBroken: Number(row?.vials_broken || 0),
        vialsDamagedVvm: Number(row?.vials_damaged_vvm || 0),
        vialsLost: Number(row?.vials_lost || 0),
        vialsClosing: Number(row?.vials_closing || 0),
        avgWastagePct: row?.avg_wastage_pct != null ? Number(Number(row.avg_wastage_pct).toFixed(2)) : 0,
        discrepancyCount: Number(row?.discrepancy_count || 0),
        highWastageCount: Number(row?.high_wastage_count || 0),
      };
    };

    const securityMap: Record<string, number> = {};
    let secTotalSettlements = 0;
    let secUnreachedPop = 0;
    for (const s of securitySummary) {
      const cnt = Number(s.count || 0);
      secTotalSettlements += cnt;
      secUnreachedPop += Number(s.unreached_population || 0);
      securityMap[String(s.accessibility_status)] = cnt;
    }

    const afpRow = surveillanceSummary.find((s) => s.alert_type === 'AFP');
    const aefiRow = surveillanceSummary.find((s) => s.alert_type === 'AEFI');

    res.json({
      campaignMeta: {
        currentDayNumber: meta.currentDay?.day_number || 1,
        currentDayLabel: meta.currentDay?.day_label || 'Day 1',
        currentReportingDate: meta.currentDay?.campaign_date || meta.campaign?.start_date || '',
        elapsedDaysCount: meta.elapsedDaysCount,
      },
      kpis: {
        totalWoredas,
        totalPlannedTarget,
        dailyTarget,
        totalReports,
        approvedReports,
        pendingReviewReports,
        returnedReports,
        draftReports,
        lateReports,
        expectedReports,
        missingReports,
        completenessPct: expectedReports > 0 ? Number(((submittedOrApproved / expectedReports) * 100).toFixed(1)) : 0,
        approvalPct: expectedReports > 0 ? Number(((approvedReports / expectedReports) * 100).toFixed(1)) : 0,
        totalVaccinated0_59m: total059,
        totalVaccinated60_120m: total60120,
        overallCoveragePct: totalPlannedTarget > 0 ? Number(((total059 / totalPlannedTarget) * 100).toFixed(1)) : 0,
        dailyVaccinated0_59m: dailySummary.vaccinated_0_59m,
        dailyVaccinated60_120m: dailySummary.vaccinated_60_120m,
        dailyCoveragePct: dailyTarget > 0 ? Number(((dailySummary.vaccinated_0_59m / dailyTarget) * 100).toFixed(1)) : 0,
        ageGroups: {
          age0_11m: { vaccinatedBefore: a0_11_vb, notVaccinatedBefore: a0_11_nvb, total: a0_11_vb + a0_11_nvb },
          age12_59m: { vaccinatedBefore: a12_59_vb, notVaccinatedBefore: a12_59_nvb, total: a12_59_vb + a12_59_nvb },
          age60_120m: { vaccinatedBefore: a60_120_vb, notVaccinatedBefore: a60_120_nvb, total: total60120 },
          vaccinatedBeforeTotal: a0_11_vb + a12_59_vb + a60_120_vb,
          notVaccinatedBeforeTotal: a0_11_nvb + a12_59_nvb + a60_120_nvb,
        },
        vaccines: {
          nopv2: mapVaccineRow('nOPV2'),
          bopv: mapVaccineRow('bOPV'),
        },
        surveillance: {
          afpTotal: Number(afpRow?.total_alerts || 0),
          afpOpen: Number(afpRow?.open_records || 0),
          aefiTotal: Number(aefiRow?.total_alerts || 0),
          aefiOpen: Number(aefiRow?.open_records || 0),
        },
        zeroDose: {
          identified: Number(zeroDoseTotals?.identified || 0),
          linked: Number(zeroDoseTotals?.linked || 0),
          vaccinated: Number(zeroDoseTotals?.vaccinated || 0),
        },
        underVaccinated: {
          identified: Number(underVaccTotals?.identified || 0),
          linked: Number(underVaccTotals?.linked || 0),
          vaccinated: Number(underVaccTotals?.vaccinated || 0),
        },
        teams: {
          deployed: Number(teamsTotals?.deployed || 0),
          expectedToReport: Number(teamsTotals?.expected_to_report || 0),
          reported: Number(teamsTotals?.reported || 0),
          missingReports: Math.max(0, Number(teamsTotals?.expected_to_report || 0) - Number(teamsTotals?.reported || 0)),
        },
        socialMobilization: {
          householdsVisited: Number(socMobTotals?.hh || 0),
          groupDiscussions: Number(socMobTotals?.groups || 0),
          homeIpc: Number(socMobTotals?.ipc || 0),
        },
        security: {
          totalSettlements: secTotalSettlements,
          accessible: securityMap.ACCESSIBLE || 0,
          partiallyAccessible: securityMap.PARTIALLY_ACCESSIBLE || 0,
          inaccessible: securityMap.INACCESSIBLE || 0,
          accessRestored: securityMap.ACCESS_RESTORED || 0,
          underAssessment: securityMap.UNDER_ASSESSMENT || 0,
          unreachedPopulation: secUnreachedPop,
        },
      },
      dailyTrend,
      securitySummary,
      surveillanceSummary,
      zonePerformance,
    });
  });

  // 2. Regional Performance Analytics (with strict incomplete/unapproved warnings)
  router.get('/analytics', async (req: Request, res: Response) => {
    const user = req.authUser!;
    const campaignId = Number(req.query.campaignId || 1);
    const regionId = req.query.regionId ? Number(req.query.regionId) : null;
    const zoneId = req.query.zoneId ? Number(req.query.zoneId) : null;
    const woredaId = req.query.woredaId ? Number(req.query.woredaId) : null;

    const meta = await getCampaignMeta(db, campaignId);
    const filter = buildGeoFilterClause(user, 2, regionId, zoneId, woredaId);

    const regionalRows = await db.query<Record<string, unknown>>(
      `SELECT r.id AS region_id, r.name AS region_name,
              COUNT(DISTINCT z.id) AS zones_count,
              COUNT(DISTINCT w.id) AS woredas_count,
              COALESCE((
                SELECT SUM(ct2.total_planned_target)
                FROM campaign_targets ct2
                JOIN woredas w2 ON w2.id = ct2.woreda_id
                JOIN zones z2 ON z2.id = w2.zone_id
                WHERE ct2.campaign_id = $1 AND ct2.settlement_id IS NULL AND z2.region_id = r.id
              ), 0) AS planned_target,
              COUNT(DISTINCT dr.id) AS reports_submitted,
              COUNT(DISTINCT CASE WHEN dr.status = 'APPROVED' THEN dr.id END) AS approved_reports,
              COUNT(DISTINCT CASE WHEN dr.status <> 'APPROVED' AND dr.id IS NOT NULL THEN dr.id END) AS unapproved_reports,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS vaccinated_0_59m,
              COALESCE(SUM(CASE WHEN dr.status = 'APPROVED' THEN vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before ELSE 0 END), 0) AS approved_vaccinated_0_59m,
              COALESCE(SUM(vr.age_60_120m_vaccinated_before + vr.age_60_120m_not_vaccinated_before), 0) AS vaccinated_60_120m
       FROM regions r
       JOIN zones z ON z.region_id = r.id
       JOIN woredas w ON w.zone_id = z.id
       LEFT JOIN daily_reports dr ON dr.campaign_id = $1 AND dr.woreda_id = w.id AND dr.settlement_id IS NULL
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE w.is_active = 1 AND ${filter.sql}
       GROUP BY r.id, r.name
       ORDER BY r.name`,
      [campaignId, ...filter.params]
    );

    const zoneRows = await db.query<Record<string, unknown>>(
      `SELECT z.id AS zone_id, z.name AS zone_name, r.name AS region_name,
              COUNT(DISTINCT w.id) AS woredas_count,
              COALESCE((
                SELECT SUM(ct2.total_planned_target)
                FROM campaign_targets ct2
                JOIN woredas w2 ON w2.id = ct2.woreda_id
                WHERE ct2.campaign_id = $1 AND ct2.settlement_id IS NULL AND w2.zone_id = z.id
              ), 0) AS planned_target,
              COUNT(DISTINCT dr.id) AS reports_submitted,
              COUNT(DISTINCT CASE WHEN dr.status = 'APPROVED' THEN dr.id END) AS approved_reports,
              COUNT(DISTINCT CASE WHEN dr.status <> 'APPROVED' AND dr.id IS NOT NULL THEN dr.id END) AS unapproved_reports,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS vaccinated_0_59m,
              COALESCE(SUM(CASE WHEN dr.status = 'APPROVED' THEN vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before ELSE 0 END), 0) AS approved_vaccinated_0_59m,
              COALESCE(SUM(vr.age_60_120m_vaccinated_before + vr.age_60_120m_not_vaccinated_before), 0) AS vaccinated_60_120m
       FROM zones z
       JOIN regions r ON r.id = z.region_id
       JOIN woredas w ON w.zone_id = z.id
       LEFT JOIN daily_reports dr ON dr.campaign_id = $1 AND dr.woreda_id = w.id AND dr.settlement_id IS NULL
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE w.is_active = 1 AND ${filter.sql}
       GROUP BY z.id, z.name, r.name
       ORDER BY z.name`,
      [campaignId, ...filter.params]
    );

    const woredaRows = await db.query<Record<string, unknown>>(
      `SELECT w.id AS woreda_id, w.name AS woreda_name, z.id AS zone_id, z.name AS zone_name,
              COALESCE(ct.total_planned_target, 0) AS planned_target,
              COUNT(DISTINCT dr.id) AS reports_submitted,
              COUNT(DISTINCT CASE WHEN dr.status = 'APPROVED' THEN dr.id END) AS approved_reports,
              COUNT(DISTINCT CASE WHEN dr.status <> 'APPROVED' AND dr.id IS NOT NULL THEN dr.id END) AS unapproved_reports,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS vaccinated_0_59m,
              COALESCE(SUM(CASE WHEN dr.status = 'APPROVED' THEN vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before ELSE 0 END), 0) AS approved_vaccinated_0_59m,
              COALESCE(SUM(vr.age_60_120m_vaccinated_before + vr.age_60_120m_not_vaccinated_before), 0) AS vaccinated_60_120m
       FROM woredas w
       JOIN zones z ON z.id = w.zone_id
       LEFT JOIN campaign_targets ct ON ct.campaign_id = $1 AND ct.woreda_id = w.id AND ct.settlement_id IS NULL
       LEFT JOIN daily_reports dr ON dr.campaign_id = $1 AND dr.woreda_id = w.id AND dr.settlement_id IS NULL
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE w.is_active = 1 AND ${filter.sql}
       GROUP BY w.id, w.name, z.id, z.name, ct.total_planned_target
       ORDER BY z.name, w.name`,
      [campaignId, ...filter.params]
    );

    const elapsed = meta.elapsedDaysCount;

    const enrichZone = zoneRows.map((z) => {
      const target = Number(z.planned_target || 0);
      const vacc = Number(z.vaccinated_0_59m || 0);
      const appVacc = Number(z.approved_vaccinated_0_59m || 0);
      const wCount = Number(z.woredas_count || 0);
      const expected = wCount * elapsed;
      const submitted = Number(z.reports_submitted || 0);
      const approved = Number(z.approved_reports || 0);
      const unapproved = Number(z.unapproved_reports || 0);
      const completenessPct = expected > 0 ? Number(((submitted / expected) * 100).toFixed(1)) : 0;
      const warnings: string[] = [];
      if (target <= 0) warnings.push('Missing campaign target');
      if (unapproved > 0) warnings.push(`${unapproved} unapproved report(s)`);
      if (submitted < expected) warnings.push(`${expected - submitted} missing report(s)`);
      return {
        zone_id: Number(z.zone_id),
        zone_name: String(z.zone_name),
        region_name: String(z.region_name),
        woredas_count: wCount,
        planned_target: target,
        vaccinated_0_59m: vacc,
        approved_vaccinated_0_59m: appVacc,
        vaccinated_60_120m: Number(z.vaccinated_60_120m || 0),
        coverage_pct: target > 0 ? Number(((vacc / target) * 100).toFixed(1)) : 0,
        approved_coverage_pct: target > 0 ? Number(((appVacc / target) * 100).toFixed(1)) : 0,
        expected_reports: expected,
        reports_submitted: submitted,
        approved_reports: approved,
        unapproved_reports: unapproved,
        completeness_pct: completenessPct,
        ranking_reliable: target > 0 && unapproved === 0 && submitted >= expected,
        warning_reason: warnings.join('; '),
      };
    });

    // Sort zone rankings by approved coverage when available, otherwise reported coverage, flagging unreliable entries
    const zoneRankings = [...enrichZone]
      .sort((a, b) => b.approved_coverage_pct - a.approved_coverage_pct || b.coverage_pct - a.coverage_pct)
      .map((z, idx) => ({ rank: idx + 1, ...z }));

    const enrichWoredas = woredaRows.map((w) => {
      const target = Number(w.planned_target || 0);
      const vacc = Number(w.vaccinated_0_59m || 0);
      const appVacc = Number(w.approved_vaccinated_0_59m || 0);
      const submitted = Number(w.reports_submitted || 0);
      const approved = Number(w.approved_reports || 0);
      const unapproved = Number(w.unapproved_reports || 0);
      const warnings: string[] = [];
      if (target <= 0) warnings.push('Missing target');
      if (unapproved > 0) warnings.push(`${unapproved} unapproved`);
      if (submitted < elapsed) warnings.push(`${elapsed - submitted} missing day(s)`);
      return {
        woreda_id: Number(w.woreda_id),
        woreda_name: String(w.woreda_name),
        zone_id: Number(w.zone_id),
        zone_name: String(w.zone_name),
        planned_target: target,
        vaccinated_0_59m: vacc,
        approved_vaccinated_0_59m: appVacc,
        vaccinated_60_120m: Number(w.vaccinated_60_120m || 0),
        coverage_pct: target > 0 ? Number(((vacc / target) * 100).toFixed(1)) : 0,
        approved_coverage_pct: target > 0 ? Number(((appVacc / target) * 100).toFixed(1)) : 0,
        expected_reports: elapsed,
        reports_submitted: submitted,
        approved_reports: approved,
        unapproved_reports: unapproved,
        ranking_reliable: target > 0 && unapproved === 0 && submitted >= elapsed,
        warning_reason: warnings.join('; '),
      };
    });

    const woredaRankings = [...enrichWoredas]
      .sort((a, b) => b.approved_coverage_pct - a.approved_coverage_pct || b.coverage_pct - a.coverage_pct)
      .map((w, idx) => ({ rank: idx + 1, ...w }));

    const underperformingAreas = enrichWoredas
      .filter((w) => (w.planned_target > 0 && w.coverage_pct < 80) || w.reports_submitted < elapsed)
      .sort((a, b) => a.coverage_pct - b.coverage_pct)
      .slice(0, 60);

    const ageDist = await db.queryOne<Record<string, number>>(
      `SELECT COALESCE(SUM(vr.age_0_11m_vaccinated_before), 0) AS a0_11_vb,
              COALESCE(SUM(vr.age_0_11m_not_vaccinated_before), 0) AS a0_11_nvb,
              COALESCE(SUM(vr.age_12_59m_vaccinated_before), 0) AS a12_59_vb,
              COALESCE(SUM(vr.age_12_59m_not_vaccinated_before), 0) AS a12_59_nvb,
              COALESCE(SUM(vr.age_60_120m_vaccinated_before), 0) AS a60_120_vb,
              COALESCE(SUM(vr.age_60_120m_not_vaccinated_before), 0) AS a60_120_nvb
       FROM daily_reports dr
       JOIN woredas w ON w.id = dr.woreda_id
       JOIN zones z ON z.id = w.zone_id
       JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE dr.campaign_id = $1 AND dr.settlement_id IS NULL AND ${filter.sql}`,
      [campaignId, ...filter.params]
    );

    const dailyTrendsRaw = await db.query<Record<string, unknown>>(
      `SELECT cd.id AS campaign_day_id, cd.day_number, cd.day_label, cd.campaign_date,
              COUNT(DISTINCT dr.id) AS reports_submitted,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS vaccinated_0_59m,
              COALESCE(SUM(vr.age_60_120m_vaccinated_before + vr.age_60_120m_not_vaccinated_before), 0) AS vaccinated_60_120m
       FROM campaign_days cd
       LEFT JOIN daily_reports dr ON dr.campaign_day_id = cd.id AND dr.campaign_id = $1 AND dr.settlement_id IS NULL
       LEFT JOIN woredas w ON w.id = dr.woreda_id
       LEFT JOIN zones z ON z.id = w.zone_id
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE cd.campaign_id = $1 AND (dr.id IS NULL OR ${filter.sql})
       GROUP BY cd.id, cd.day_number, cd.day_label, cd.campaign_date
       ORDER BY cd.day_number`,
      [campaignId, ...filter.params]
    );

    let cumulative = 0;
    const totalTargetAll = enrichZone.reduce((s, z) => s + z.planned_target, 0);
    const dailyTrends = dailyTrendsRaw.map((d) => {
      const v059 = Number(d.vaccinated_0_59m || 0);
      cumulative += v059;
      return {
        ...d,
        vaccinated_0_59m: v059,
        vaccinated_60_120m: Number(d.vaccinated_60_120m || 0),
        cumulative_0_59m: cumulative,
        cumulative_coverage_pct: totalTargetAll > 0 ? Number(((cumulative / totalTargetAll) * 100).toFixed(1)) : 0,
      };
    });

    const unapprovedTotal = enrichWoredas.reduce((s, w) => s + w.unapproved_reports, 0);
    const missingTotal = enrichWoredas.filter((w) => w.reports_submitted < elapsed).length;
    const zeroTargetCount = enrichWoredas.filter((w) => w.planned_target <= 0).length;

    const regionalComparison = regionalRows.map((r) => {
      const target = Number(r.planned_target || 0);
      const vacc = Number(r.vaccinated_0_59m || 0);
      const appVacc = Number(r.approved_vaccinated_0_59m || 0);
      const wCnt = Number(r.woredas_count || 0);
      const expected = wCnt * elapsed;
      const submitted = Number(r.reports_submitted || 0);
      return {
        region_id: Number(r.region_id),
        region_name: String(r.region_name),
        zones_count: Number(r.zones_count || 0),
        woredas_count: wCnt,
        planned_target: target,
        vaccinated_0_59m: vacc,
        approved_vaccinated_0_59m: appVacc,
        vaccinated_60_120m: Number(r.vaccinated_60_120m || 0),
        coverage_pct: target > 0 ? Number(((vacc / target) * 100).toFixed(1)) : 0,
        approved_coverage_pct: target > 0 ? Number(((appVacc / target) * 100).toFixed(1)) : 0,
        expected_reports: expected,
        reports_submitted: submitted,
        approved_reports: Number(r.approved_reports || 0),
        unapproved_reports: Number(r.unapproved_reports || 0),
        completeness_pct: expected > 0 ? Number(((submitted / expected) * 100).toFixed(1)) : 0,
      };
    });

    res.json({
      dataQualityWarning: {
        hasUnapprovedOrIncompleteData: unapprovedTotal > 0 || missingTotal > 0 || zeroTargetCount > 0,
        unapprovedReportCount: unapprovedTotal,
        incompleteWoredasCount: missingTotal,
        zeroTargetWoredaCount: zeroTargetCount,
        message:
          unapprovedTotal > 0 || missingTotal > 0 || zeroTargetCount > 0
            ? `Caution: Rankings include provisional data — ${unapprovedTotal} unapproved report(s), ${missingTotal} woreda(s) with incomplete days, and ${zeroTargetCount} woreda(s) without planned targets.`
            : 'All reports and targets in scope are approved and complete.',
      },
      regionalComparison,
      zoneRankings,
      woredaRankings,
      underperformingAreas,
      ageGroupDistribution: {
        age0_11m: Number(ageDist?.a0_11_vb || 0) + Number(ageDist?.a0_11_nvb || 0),
        age12_59m: Number(ageDist?.a12_59_vb || 0) + Number(ageDist?.a12_59_nvb || 0),
        age60_120m: Number(ageDist?.a60_120_vb || 0) + Number(ageDist?.a60_120_nvb || 0),
        vaccinatedBefore: Number(ageDist?.a0_11_vb || 0) + Number(ageDist?.a12_59_vb || 0) + Number(ageDist?.a60_120_vb || 0),
        notVaccinatedBefore: Number(ageDist?.a0_11_nvb || 0) + Number(ageDist?.a12_59_nvb || 0) + Number(ageDist?.a60_120_nvb || 0),
      },
      dailyTrends,
    });
  });

  // 3. Command Room 5-Screen Unified Payload
  router.get('/command-room', async (req: Request, res: Response) => {
    const user = req.authUser!;
    const campaignId = Number(req.query.campaignId || 1);
    const regionId = req.query.regionId ? Number(req.query.regionId) : null;
    const zoneId = req.query.zoneId ? Number(req.query.zoneId) : null;
    const woredaId = req.query.woredaId ? Number(req.query.woredaId) : null;

    const meta = await getCampaignMeta(db, campaignId);
    const filter = buildGeoFilterClause(user, 2, regionId, zoneId, woredaId);
    const elapsed = meta.elapsedDaysCount;

    // Screen 1: Regional & Zone Overview
    const geoTotals = await db.queryOne<{ total_woredas: number; total_planned_target: number }>(
      `SELECT COUNT(DISTINCT w.id) AS total_woredas,
              COALESCE(SUM(ct.total_planned_target), 0) AS total_planned_target
       FROM woredas w JOIN zones z ON z.id = w.zone_id
       LEFT JOIN campaign_targets ct ON ct.campaign_id = $1 AND ct.woreda_id = w.id AND ct.settlement_id IS NULL
       WHERE w.is_active = 1 AND ${filter.sql}`,
      [campaignId, ...filter.params]
    );

    const vaccSummary = await db.queryOne<Record<string, number>>(
      `SELECT COUNT(DISTINCT dr.id) AS total_reports,
              SUM(CASE WHEN dr.status = 'APPROVED' THEN 1 ELSE 0 END) AS approved_reports,
              SUM(CASE WHEN dr.status IN ('SUBMITTED','UNDER_REVIEW') THEN 1 ELSE 0 END) AS pending_reports,
              SUM(CASE WHEN dr.status = 'RETURNED' THEN 1 ELSE 0 END) AS returned_reports,
              SUM(CASE WHEN dr.status = 'DRAFT' THEN 1 ELSE 0 END) AS draft_reports,
              SUM(CASE WHEN dr.submitted_at IS NOT NULL AND substr(dr.submitted_at, 1, 10) > cd.campaign_date THEN 1 ELSE 0 END) AS late_reports,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before), 0) AS a0_11,
              COALESCE(SUM(vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS a12_59,
              COALESCE(SUM(vr.age_60_120m_vaccinated_before + vr.age_60_120m_not_vaccinated_before), 0) AS a60_120,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_12_59m_vaccinated_before), 0) AS vb_0_59,
              COALESCE(SUM(vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS nvb_0_59
       FROM daily_reports dr
       JOIN campaign_days cd ON cd.id = dr.campaign_day_id
       JOIN woredas w ON w.id = dr.woreda_id
       JOIN zones z ON z.id = w.zone_id
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE dr.campaign_id = $1 AND dr.settlement_id IS NULL AND ${filter.sql}`,
      [campaignId, ...filter.params]
    );

    const zoneOverview = await db.query<Record<string, unknown>>(
      `SELECT z.id AS zone_id, z.name AS zone_name, COUNT(DISTINCT w.id) AS woredas_count,
              COALESCE((
                SELECT SUM(ct2.total_planned_target) FROM campaign_targets ct2
                JOIN woredas w2 ON w2.id = ct2.woreda_id
                WHERE ct2.campaign_id = $1 AND ct2.settlement_id IS NULL AND w2.zone_id = z.id
              ), 0) AS planned_target,
              COUNT(DISTINCT dr.id) AS reports_submitted,
              SUM(CASE WHEN dr.status = 'APPROVED' THEN 1 ELSE 0 END) AS approved_reports,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS vaccinated_0_59m,
              COALESCE(SUM(vr.age_60_120m_vaccinated_before + vr.age_60_120m_not_vaccinated_before), 0) AS vaccinated_60_120m
       FROM zones z
       JOIN woredas w ON w.zone_id = z.id
       LEFT JOIN daily_reports dr ON dr.campaign_id = $1 AND dr.woreda_id = w.id AND dr.settlement_id IS NULL
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE w.is_active = 1 AND ${filter.sql}
       GROUP BY z.id, z.name
       ORDER BY z.name`,
      [campaignId, ...filter.params]
    );

    const rankedZones = zoneOverview
      .map((z) => {
        const target = Number(z.planned_target || 0);
        const vacc = Number(z.vaccinated_0_59m || 0);
        return {
          zone_id: Number(z.zone_id),
          zone_name: String(z.zone_name || ''),
          woredas_count: Number(z.woredas_count || 0),
          planned_target: target,
          vaccinated_0_59m: vacc,
          vaccinated_60_120m: Number(z.vaccinated_60_120m || 0),
          reports_submitted: Number(z.reports_submitted || 0),
          approved_reports: Number(z.approved_reports || 0),
          expected_reports: Number(z.woredas_count || 0) * elapsed,
          coverage_pct: target > 0 ? Number(((vacc / target) * 100).toFixed(1)) : 0,
        };
      })
      .sort((a, b) => b.coverage_pct - a.coverage_pct);

    // Screen 2: Daily & Cumulative + Top/Bottom Woredas
    const dailySeriesRaw = await db.query<Record<string, unknown>>(
      `SELECT cd.day_number, cd.day_label, cd.campaign_date, cd.day_type,
              COUNT(DISTINCT dr.id) AS reports_submitted,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS vaccinated_0_59m,
              COALESCE(SUM(vr.age_60_120m_vaccinated_before + vr.age_60_120m_not_vaccinated_before), 0) AS vaccinated_60_120m
       FROM campaign_days cd
       LEFT JOIN daily_reports dr ON dr.campaign_day_id = cd.id AND dr.campaign_id = $1 AND dr.settlement_id IS NULL
       LEFT JOIN woredas w ON w.id = dr.woreda_id
       LEFT JOIN zones z ON z.id = w.zone_id
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE cd.campaign_id = $1 AND (dr.id IS NULL OR ${filter.sql})
       GROUP BY cd.day_number, cd.day_label, cd.campaign_date, cd.day_type
       ORDER BY cd.day_number`,
      [campaignId, ...filter.params]
    );
    let cum059 = 0;
    const dailySeries = dailySeriesRaw.map((d) => {
      const v059 = Number(d.vaccinated_0_59m || 0);
      cum059 += v059;
      return { ...d, vaccinated_0_59m: v059, vaccinated_60_120m: Number(d.vaccinated_60_120m || 0), cumulative_0_59m: cum059 };
    });

    const woredaPerf = await db.query<Record<string, unknown>>(
      `SELECT w.id AS woreda_id, w.name AS woreda_name, z.name AS zone_name,
              COALESCE(ct.total_planned_target, 0) AS planned_target,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS vaccinated_0_59m
       FROM woredas w
       JOIN zones z ON z.id = w.zone_id
       LEFT JOIN campaign_targets ct ON ct.campaign_id = $1 AND ct.woreda_id = w.id AND ct.settlement_id IS NULL
       LEFT JOIN daily_reports dr ON dr.campaign_id = $1 AND dr.woreda_id = w.id AND dr.settlement_id IS NULL
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE w.is_active = 1 AND ${filter.sql}
       GROUP BY w.id, w.name, z.name, ct.total_planned_target`,
      [campaignId, ...filter.params]
    );
    const sortedWoredas = woredaPerf
      .map((w) => {
        const target = Number(w.planned_target || 0);
        const vacc = Number(w.vaccinated_0_59m || 0);
        return {
          ...w,
          planned_target: target,
          vaccinated_0_59m: vacc,
          coverage_pct: target > 0 ? Number(((vacc / target) * 100).toFixed(1)) : 0,
        };
      })
      .sort((a, b) => b.coverage_pct - a.coverage_pct);

    // Screen 3: Vaccine Accountability
    const vaccineStocks = await db.query<Record<string, unknown>>(
      `SELECT vi.vaccine_type,
              COALESCE(SUM(vi.vials_opening), 0) AS opening,
              COALESCE(SUM(vi.vials_received), 0) AS received,
              COALESCE(SUM(vi.vials_distributed), 0) AS distributed,
              COALESCE(SUM(vi.vials_used), 0) AS used,
              COALESCE(SUM(vi.vials_partially_used), 0) AS partially_used,
              COALESCE(SUM(vi.vials_returned_unused_good), 0) AS returned_good,
              COALESCE(SUM(vi.vials_broken), 0) AS broken,
              COALESCE(SUM(vi.vials_returned_bad_vvm), 0) AS damaged_vvm,
              COALESCE(SUM(vi.vials_lost), 0) AS lost,
              COALESCE(SUM(vi.vials_closing), 0) AS closing,
              AVG(vi.computed_wastage_rate_pct) AS avg_wastage_pct
       FROM vaccine_inventory vi
       JOIN daily_reports dr ON dr.id = vi.daily_report_id
       JOIN woredas w ON w.id = dr.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE dr.campaign_id = $1 AND ${filter.sql}
       GROUP BY vi.vaccine_type`,
      [campaignId, ...filter.params]
    );

    const vaccineAlerts = await db.query<Record<string, unknown>>(
      `SELECT z.name AS zone_name, w.name AS woreda_name, cd.day_label, vi.vaccine_type,
              vi.computed_wastage_rate_pct, vi.vials_lost, vi.vials_broken, vi.discrepancy_flag, vi.discrepancy_note
       FROM vaccine_inventory vi
       JOIN daily_reports dr ON dr.id = vi.daily_report_id
       JOIN campaign_days cd ON cd.id = dr.campaign_day_id
       JOIN woredas w ON w.id = dr.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE dr.campaign_id = $1 AND ${filter.sql}
         AND (vi.discrepancy_flag = 1 OR COALESCE(vi.computed_wastage_rate_pct, 0) > ${Number(meta.campaign?.wastage_alert_threshold_pct ?? 15)} OR vi.vials_lost > 0)
       ORDER BY vi.discrepancy_flag DESC, COALESCE(vi.computed_wastage_rate_pct, 0) DESC
       LIMIT 15`,
      [campaignId, ...filter.params]
    );

    // Screen 4: Surveillance & Security
    const survAlerts = await db.query<Record<string, unknown>>(
      `SELECT sa.id, sa.alert_type, sa.alert_count, sa.reporting_date, sa.status, sa.responsible_officer_name,
              w.name AS woreda_name, z.name AS zone_name
       FROM surveillance_alerts sa
       JOIN woredas w ON w.id = sa.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE sa.campaign_id = $1 AND ${filter.sql}
       ORDER BY CASE WHEN sa.status = 'OPEN' THEN 0 ELSE 1 END, sa.reporting_date DESC
       LIMIT 20`,
      [campaignId, ...filter.params]
    );

    const secBreakdown = await db.query<Record<string, unknown>>(
      `SELECT saa.accessibility_status, COUNT(*) AS settlements_count, COALESCE(SUM(saa.unreached_population), 0) AS unreached_population
       FROM security_affected_areas saa
       JOIN woredas w ON w.id = saa.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE saa.campaign_id = $1 AND ${filter.sql}
       GROUP BY saa.accessibility_status`,
      [campaignId, ...filter.params]
    );

    const inaccessibleAreas = await db.query<Record<string, unknown>>(
      `SELECT saa.id, s.name AS settlement_name, w.name AS woreda_name, z.name AS zone_name,
              saa.accessibility_status, saa.unreached_population, saa.operational_remarks
       FROM security_affected_areas saa
       JOIN settlements s ON s.id = saa.settlement_id
       JOIN woredas w ON w.id = saa.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE saa.campaign_id = $1 AND saa.accessibility_status IN ('INACCESSIBLE','PARTIALLY_ACCESSIBLE') AND ${filter.sql}
       ORDER BY saa.unreached_population DESC, z.name, w.name
       LIMIT 15`,
      [campaignId, ...filter.params]
    );

    const teamsTotals = await db.queryOne<{ deployed: number; expected: number; reported: number }>(
      `SELECT COALESCE(SUM(vt.teams_deployed), 0) AS deployed,
              COALESCE(SUM(vt.teams_expected_to_report), 0) AS expected,
              COALESCE(SUM(vt.teams_reported), 0) AS reported
       FROM vaccination_teams vt
       JOIN woredas w ON w.id = vt.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE vt.campaign_id = $1 AND ${filter.sql}`,
      [campaignId, ...filter.params]
    );

    const totalPlannedTarget = Number(geoTotals?.total_planned_target || 0);
    const totalWoredas = Number(geoTotals?.total_woredas || 0);
    const total059 = Number(vaccSummary?.a0_11 || 0) + Number(vaccSummary?.a12_59 || 0);
    const total60120 = Number(vaccSummary?.a60_120 || 0);
    const expectedReports = totalWoredas * elapsed;
    const totalReports = Number(vaccSummary?.total_reports || 0);
    const approvedReports = Number(vaccSummary?.approved_reports || 0);
    const pendingReports = Number(vaccSummary?.pending_reports || 0);
    const returnedReports = Number(vaccSummary?.returned_reports || 0);
    const draftReports = Number(vaccSummary?.draft_reports || 0);
    const lateReports = Number(vaccSummary?.late_reports || 0);
    const submittedTotal = totalReports - draftReports;
    const missingReports = Math.max(0, expectedReports - submittedTotal);

    const warnings: string[] = [];
    if (totalPlannedTarget <= 0) warnings.push('Campaign planned targets are not populated for all woredas in scope.');
    if (approvedReports < submittedTotal) warnings.push(`${submittedTotal - approvedReports} submitted report(s) are still awaiting approval.`);
    if (missingReports > 0) warnings.push(`${missingReports} expected woreda daily report(s) have not been submitted.`);
    if (vaccineAlerts.length > 0) warnings.push(`${vaccineAlerts.length} vaccine accountability or high-wastage alert(s) detected.`);

    res.json({
      meta: {
        campaignName: meta.campaign?.name || 'OHB Polio SIA Campaign',
        campaignCode: meta.campaign?.code || '',
        currentReportingDate: meta.currentDay?.campaign_date || meta.campaign?.start_date || new Date().toISOString().slice(0, 10),
        currentCampaignDayNumber: meta.currentDay?.day_number || 1,
        currentCampaignDayLabel: meta.currentDay?.day_label || 'Day 1',
        currentDayType: meta.currentDay?.day_type || 'REGULAR',
        generatedAt: new Date().toISOString(),
        warnings,
      },
      screen1RegionalOverview: {
        totalWoredas,
        totalPlannedTarget,
        totalVaccinated0_59m: total059,
        totalVaccinated60_120m: total60120,
        coveragePct: totalPlannedTarget > 0 ? Number(((total059 / totalPlannedTarget) * 100).toFixed(1)) : 0,
        zoneRankings: rankedZones,
      },
      screen2VaccinationPerformance: {
        dailySeries,
        ageGroups: {
          age0_11m: Number(vaccSummary?.a0_11 || 0),
          age12_59m: Number(vaccSummary?.a12_59 || 0),
          age60_120m: total60120,
          vaccinatedBefore0_59m: Number(vaccSummary?.vb_0_59 || 0),
          notVaccinatedBefore0_59m: Number(vaccSummary?.nvb_0_59 || 0),
        },
        topWoredas: sortedWoredas.slice(0, 8),
        bottomWoredas: [...sortedWoredas].reverse().slice(0, 8),
      },
      screen3VaccineManagement: {
        stocks: vaccineStocks,
        accountabilityAlerts: vaccineAlerts,
        wastageThresholdPct: Number(meta.campaign?.wastage_alert_threshold_pct ?? 15),
      },
      screen4SurveillanceAndSecurity: {
        surveillanceAlerts: survAlerts,
        securityBreakdown: secBreakdown,
        inaccessibleAreas,
      },
      screen5ReportingCompliance: {
        expectedReports,
        submittedReports: submittedTotal,
        approvedReports,
        pendingReports,
        returnedReports,
        draftReports,
        lateReports,
        missingReports,
        completenessPct: expectedReports > 0 ? Number(((submittedTotal / expectedReports) * 100).toFixed(1)) : 0,
        approvalPct: expectedReports > 0 ? Number(((approvedReports / expectedReports) * 100).toFixed(1)) : 0,
        teamsCompliance: {
          deployed: Number(teamsTotals?.deployed || 0),
          expected: Number(teamsTotals?.expected || 0),
          reported: Number(teamsTotals?.reported || 0),
          missing: Math.max(0, Number(teamsTotals?.expected || 0) - Number(teamsTotals?.reported || 0)),
        },
        zoneCompliance: rankedZones.map((z) => ({
          zone_id: z.zone_id,
          zone_name: z.zone_name,
          expected_reports: z.expected_reports,
          reports_submitted: z.reports_submitted,
          approved_reports: z.approved_reports,
          missing_reports: Math.max(0, z.expected_reports - z.reports_submitted),
          completeness_pct: z.expected_reports > 0 ? Number(((z.reports_submitted / z.expected_reports) * 100).toFixed(1)) : 0,
        })),
      },
    });
  });

  // 4. Operational Early-Warning System (Scan, List, Acknowledge, Resolve)
  async function runEarlyWarningScan(campaignId: number) {
    const meta = await getCampaignMeta(db, campaignId);
    const now = new Date().toISOString();
    const wastageLimit = Number(meta.campaign?.wastage_alert_threshold_pct ?? 15);
    const divisor = Math.max(1, Number(meta.campaign?.target_divisor_days || 4));

    interface DetectedAlert {
      campaignDayId: number | null;
      woredaId: number | null;
      settlementId: number | null;
      alertCode: string;
      category: 'REPORTING' | 'COVERAGE' | 'VACCINE' | 'SECURITY' | 'TEAMS' | 'SURVEILLANCE';
      severity: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
      title: string;
      description: string;
      metricValue: string;
      thresholdValue: string;
      dedupKey: string;
    }

    const detected: DetectedAlert[] = [];

    // Rule 1: Missing daily reports for the latest active campaign day (where at least 1 report exists in campaign or day is active)
    const activeDayIds = await db.query<{ id: number; day_label: string; campaign_date: string }>(
      `SELECT DISTINCT cd.id, cd.day_label, cd.campaign_date
       FROM campaign_days cd
       JOIN daily_reports dr ON dr.campaign_day_id = cd.id AND dr.campaign_id = $1
       ORDER BY cd.day_number`,
      [campaignId]
    );
    const daysToEvaluate = activeDayIds.length > 0 ? activeDayIds : meta.currentDay ? [meta.currentDay] : [];

    for (const day of daysToEvaluate) {
      const missingWoredas = await db.query<{ id: number; name: string; zone_name: string }>(
        `SELECT w.id, w.name, z.name AS zone_name
         FROM woredas w
         JOIN zones z ON z.id = w.zone_id
         LEFT JOIN daily_reports dr ON dr.campaign_id = $1 AND dr.campaign_day_id = $2 AND dr.woreda_id = w.id AND dr.settlement_id IS NULL
         WHERE w.is_active = 1 AND dr.id IS NULL
         LIMIT 80`,
        [campaignId, day.id]
      );
      for (const mw of missingWoredas) {
        detected.push({
          campaignDayId: day.id,
          woredaId: mw.id,
          settlementId: null,
          alertCode: 'MISSING_DAILY_REPORT',
          category: 'REPORTING',
          severity: 'HIGH',
          title: `Missing Daily Report: ${mw.name} (${day.day_label})`,
          description: `${mw.zone_name} / ${mw.name} has not submitted a daily administrative report for ${day.day_label} (${day.campaign_date}).`,
          metricValue: '0 submitted',
          thresholdValue: '1 expected',
          dedupKey: `c${campaignId}:d${day.id}:w${mw.id}:MISSING_DAILY_REPORT`,
        });
      }
    }

    // Rule 2: Late submissions (submitted_at date > campaign_date)
    const lateRows = await db.query<{ id: number; woreda_id: number; woreda_name: string; campaign_day_id: number; day_label: string; campaign_date: string; submitted_at: string }>(
      `SELECT dr.id, dr.woreda_id, w.name AS woreda_name, dr.campaign_day_id, cd.day_label, cd.campaign_date, dr.submitted_at
       FROM daily_reports dr
       JOIN woredas w ON w.id = dr.woreda_id
       JOIN campaign_days cd ON cd.id = dr.campaign_day_id
       WHERE dr.campaign_id = $1 AND dr.submitted_at IS NOT NULL AND substr(dr.submitted_at, 1, 10) > cd.campaign_date`,
      [campaignId]
    );
    for (const lr of lateRows) {
      detected.push({
        campaignDayId: lr.campaign_day_id,
        woredaId: lr.woreda_id,
        settlementId: null,
        alertCode: 'LATE_SUBMISSION',
        category: 'REPORTING',
        severity: 'MEDIUM',
        title: `Late Report Submission: ${lr.woreda_name} (${lr.day_label})`,
        description: `Report #${lr.id} for ${lr.day_label} (${lr.campaign_date}) was submitted late on ${String(lr.submitted_at).slice(0, 10)}.`,
        metricValue: String(lr.submitted_at).slice(0, 10),
        thresholdValue: lr.campaign_date,
        dedupKey: `c${campaignId}:d${lr.campaign_day_id}:w${lr.woreda_id}:LATE_SUBMISSION`,
      });
    }

    // Rule 3 & 4: Low Coverage (<75% when reports exist) & Vaccination Above Approved Target (>110%)
    const covRows = await db.query<{ woreda_id: number; woreda_name: string; zone_name: string; planned_target: number; vacc_0_59: number; days_reported: number }>(
      `SELECT w.id AS woreda_id, w.name AS woreda_name, z.name AS zone_name,
              ct.total_planned_target AS planned_target,
              COUNT(DISTINCT dr.id) AS days_reported,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS vacc_0_59
       FROM woredas w
       JOIN zones z ON z.id = w.zone_id
       JOIN campaign_targets ct ON ct.campaign_id = $1 AND ct.woreda_id = w.id AND ct.settlement_id IS NULL
       JOIN daily_reports dr ON dr.campaign_id = $1 AND dr.woreda_id = w.id AND dr.settlement_id IS NULL
       JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE w.is_active = 1 AND ct.total_planned_target > 0
       GROUP BY w.id, w.name, z.name, ct.total_planned_target`,
      [campaignId]
    );
    for (const cr of covRows) {
      const pct = (Number(cr.vacc_0_59) / Number(cr.planned_target)) * 100;
      const expectedByNowPct = Math.min(100, (Number(cr.days_reported) / divisor) * 100);
      if (pct < expectedByNowPct * 0.75 && Number(cr.days_reported) >= 1) {
        detected.push({
          campaignDayId: null,
          woredaId: cr.woreda_id,
          settlementId: null,
          alertCode: 'LOW_COVERAGE',
          category: 'COVERAGE',
          severity: pct < 50 ? 'CRITICAL' : 'HIGH',
          title: `Low Vaccination Coverage: ${cr.woreda_name}`,
          description: `${cr.zone_name} / ${cr.woreda_name} reached ${pct.toFixed(1)}% (${cr.vacc_0_59.toLocaleString()} / ${cr.planned_target.toLocaleString()}) across ${cr.days_reported} reported day(s).`,
          metricValue: `${pct.toFixed(1)}%`,
          thresholdValue: `${(expectedByNowPct * 0.75).toFixed(1)}%`,
          dedupKey: `c${campaignId}:w${cr.woreda_id}:LOW_COVERAGE`,
        });
      }
      if (pct > 110) {
        detected.push({
          campaignDayId: null,
          woredaId: cr.woreda_id,
          settlementId: null,
          alertCode: 'ABOVE_TARGET_VACCINATION',
          category: 'COVERAGE',
          severity: 'MEDIUM',
          title: `Vaccination Above Target: ${cr.woreda_name}`,
          description: `${cr.zone_name} / ${cr.woreda_name} reported ${pct.toFixed(1)}% coverage (${cr.vacc_0_59.toLocaleString()} vs target ${cr.planned_target.toLocaleString()}), exceeding 110% validation threshold.`,
          metricValue: `${pct.toFixed(1)}%`,
          thresholdValue: '110.0%',
          dedupKey: `c${campaignId}:w${cr.woreda_id}:ABOVE_TARGET_VACCINATION`,
        });
      }
    }

    // Rule 5, 6, 7: Vaccine Losses, High Wastage, Stock Discrepancy
    const vacIssues = await db.query<{
      woreda_id: number; woreda_name: string; campaign_day_id: number; day_label: string;
      vaccine_type: string; vials_lost: number; vials_broken: number; computed_wastage_rate_pct: number | null;
      discrepancy_flag: number; discrepancy_note: string | null;
    }>(
      `SELECT dr.woreda_id, w.name AS woreda_name, dr.campaign_day_id, cd.day_label,
              vi.vaccine_type, vi.vials_lost, vi.vials_broken, vi.computed_wastage_rate_pct,
              vi.discrepancy_flag, vi.discrepancy_note
       FROM vaccine_inventory vi
       JOIN daily_reports dr ON dr.id = vi.daily_report_id
       JOIN woredas w ON w.id = dr.woreda_id
       JOIN campaign_days cd ON cd.id = dr.campaign_day_id
       WHERE dr.campaign_id = $1
         AND (vi.vials_lost > 0 OR vi.vials_broken > 2 OR COALESCE(vi.computed_wastage_rate_pct, 0) > $2 OR vi.discrepancy_flag = 1)`,
      [campaignId, wastageLimit]
    );
    for (const vi of vacIssues) {
      if (Number(vi.vials_lost) > 0 || Number(vi.vials_broken) > 2) {
        detected.push({
          campaignDayId: vi.campaign_day_id,
          woredaId: vi.woreda_id,
          settlementId: null,
          alertCode: 'UNEXPECTED_VACCINE_LOSS',
          category: 'VACCINE',
          severity: Number(vi.vials_lost) > 0 ? 'CRITICAL' : 'HIGH',
          title: `Unexpected ${vi.vaccine_type} Loss/Breakage: ${vi.woreda_name}`,
          description: `${vi.woreda_name} (${vi.day_label}) reported ${vi.vials_lost} lost and ${vi.vials_broken} broken ${vi.vaccine_type} vials.`,
          metricValue: `${vi.vials_lost} lost, ${vi.vials_broken} broken`,
          thresholdValue: '0 lost',
          dedupKey: `c${campaignId}:d${vi.campaign_day_id}:w${vi.woreda_id}:${vi.vaccine_type}:UNEXPECTED_VACCINE_LOSS`,
        });
      }
      if (vi.computed_wastage_rate_pct != null && Number(vi.computed_wastage_rate_pct) > wastageLimit) {
        detected.push({
          campaignDayId: vi.campaign_day_id,
          woredaId: vi.woreda_id,
          settlementId: null,
          alertCode: 'HIGH_WASTAGE',
          category: 'VACCINE',
          severity: Number(vi.computed_wastage_rate_pct) > wastageLimit * 1.5 ? 'CRITICAL' : 'HIGH',
          title: `High ${vi.vaccine_type} Wastage (${Number(vi.computed_wastage_rate_pct).toFixed(1)}%): ${vi.woreda_name}`,
          description: `${vi.woreda_name} (${vi.day_label}) wastage rate reached ${Number(vi.computed_wastage_rate_pct).toFixed(1)}%, above campaign threshold (${wastageLimit}%).`,
          metricValue: `${Number(vi.computed_wastage_rate_pct).toFixed(1)}%`,
          thresholdValue: `${wastageLimit}%`,
          dedupKey: `c${campaignId}:d${vi.campaign_day_id}:w${vi.woreda_id}:${vi.vaccine_type}:HIGH_WASTAGE`,
        });
      }
      if (Number(vi.discrepancy_flag) === 1) {
        detected.push({
          campaignDayId: vi.campaign_day_id,
          woredaId: vi.woreda_id,
          settlementId: null,
          alertCode: 'STOCK_DISCREPANCY',
          category: 'VACCINE',
          severity: 'CRITICAL',
          title: `${vi.vaccine_type} Stock Balance Discrepancy: ${vi.woreda_name}`,
          description: vi.discrepancy_note || `Stock accountability equation mismatch detected in ${vi.woreda_name} (${vi.day_label}).`,
          metricValue: 'Discrepancy Flagged',
          thresholdValue: '0 discrepancy',
          dedupKey: `c${campaignId}:d${vi.campaign_day_id}:w${vi.woreda_id}:${vi.vaccine_type}:STOCK_DISCREPANCY`,
        });
      }
    }

    // Rule 8 & 9: Inaccessible settlements & Security-affected areas without vaccination progress
    const secIssues = await db.query<{
      woreda_id: number; woreda_name: string; settlement_id: number; settlement_name: string;
      accessibility_status: string; unreached_population: number; vacc_count: number;
    }>(
      `SELECT saa.woreda_id, w.name AS woreda_name, saa.settlement_id, s.name AS settlement_name,
              saa.accessibility_status, saa.unreached_population,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS vacc_count
       FROM security_affected_areas saa
       JOIN settlements s ON s.id = saa.settlement_id
       JOIN woredas w ON w.id = saa.woreda_id
       LEFT JOIN daily_reports dr ON dr.campaign_id = saa.campaign_id AND dr.settlement_id = saa.settlement_id
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE saa.campaign_id = $1
         AND (saa.accessibility_status = 'INACCESSIBLE' OR saa.unreached_population > 0)
       GROUP BY saa.id, saa.woreda_id, w.name, saa.settlement_id, s.name, saa.accessibility_status, saa.unreached_population
       LIMIT 100`,
      [campaignId]
    );
    for (const si of secIssues) {
      if (si.accessibility_status === 'INACCESSIBLE') {
        detected.push({
          campaignDayId: null,
          woredaId: si.woreda_id,
          settlementId: si.settlement_id,
          alertCode: 'INACCESSIBLE_SETTLEMENT',
          category: 'SECURITY',
          severity: 'CRITICAL',
          title: `Inaccessible Settlement: ${si.settlement_name} (${si.woreda_name})`,
          description: `${si.settlement_name} is marked INACCESSIBLE with ${Number(si.unreached_population || 0).toLocaleString()} estimated unreached children.`,
          metricValue: `${Number(si.unreached_population || 0)} unreached`,
          thresholdValue: 'Accessible',
          dedupKey: `c${campaignId}:s${si.settlement_id}:INACCESSIBLE_SETTLEMENT`,
        });
      } else if (Number(si.vacc_count) === 0 && Number(si.unreached_population) > 0) {
        detected.push({
          campaignDayId: null,
          woredaId: si.woreda_id,
          settlementId: si.settlement_id,
          alertCode: 'SECURITY_AREA_NO_PROGRESS',
          category: 'SECURITY',
          severity: 'HIGH',
          title: `No Vaccination Progress in Security Area: ${si.settlement_name}`,
          description: `Security-affected settlement ${si.settlement_name} (${si.woreda_name}) has 0 settlement vaccination records logged.`,
          metricValue: '0 vaccinated',
          thresholdValue: '>0 progress',
          dedupKey: `c${campaignId}:s${si.settlement_id}:SECURITY_AREA_NO_PROGRESS`,
        });
      }
    }

    // Rule 10: Missing team reports
    const teamIssues = await db.query<{
      woreda_id: number; woreda_name: string; campaign_day_id: number; day_label: string;
      teams_expected_to_report: number; teams_reported: number;
    }>(
      `SELECT vt.woreda_id, w.name AS woreda_name, vt.campaign_day_id, cd.day_label,
              vt.teams_expected_to_report, vt.teams_reported
       FROM vaccination_teams vt
       JOIN woredas w ON w.id = vt.woreda_id
       JOIN campaign_days cd ON cd.id = vt.campaign_day_id
       WHERE vt.campaign_id = $1 AND vt.teams_expected_to_report > vt.teams_reported`,
      [campaignId]
    );
    for (const ti of teamIssues) {
      const diff = Number(ti.teams_expected_to_report) - Number(ti.teams_reported);
      detected.push({
        campaignDayId: ti.campaign_day_id,
        woredaId: ti.woreda_id,
        settlementId: null,
        alertCode: 'MISSING_TEAM_REPORTS',
        category: 'TEAMS',
        severity: diff >= 5 ? 'HIGH' : 'MEDIUM',
        title: `Missing Team Reports (${diff}): ${ti.woreda_name} (${ti.day_label})`,
        description: `${ti.teams_reported} of ${ti.teams_expected_to_report} expected vaccination teams reported in ${ti.woreda_name} on ${ti.day_label}.`,
        metricValue: `${ti.teams_reported}/${ti.teams_expected_to_report}`,
        thresholdValue: `${ti.teams_expected_to_report}/${ti.teams_expected_to_report}`,
        dedupKey: `c${campaignId}:d${ti.campaign_day_id}:w${ti.woreda_id}:MISSING_TEAM_REPORTS`,
      });
    }

    // Rule 11: Unresolved AFP / AEFI alerts
    const survIssues = await db.query<{
      id: number; woreda_id: number; woreda_name: string; campaign_day_id: number | null;
      alert_type: string; alert_count: number; status: string; reporting_date: string;
    }>(
      `SELECT sa.id, sa.woreda_id, w.name AS woreda_name, sa.campaign_day_id, sa.alert_type, sa.alert_count, sa.status, sa.reporting_date
       FROM surveillance_alerts sa
       JOIN woredas w ON w.id = sa.woreda_id
       WHERE sa.campaign_id = $1 AND sa.status IN ('OPEN','UNDER_INVESTIGATION') AND sa.alert_count > 0`,
      [campaignId]
    );
    for (const si of survIssues) {
      detected.push({
        campaignDayId: si.campaign_day_id,
        woredaId: si.woreda_id,
        settlementId: null,
        alertCode: 'UNRESOLVED_SURVEILLANCE',
        category: 'SURVEILLANCE',
        severity: si.alert_type === 'AFP' ? 'CRITICAL' : 'HIGH',
        title: `Unresolved ${si.alert_type} Alert (${si.alert_count}): ${si.woreda_name}`,
        description: `${si.alert_count} ${si.alert_type} alert(s) reported on ${si.reporting_date} in ${si.woreda_name} remain ${si.status}.`,
        metricValue: `${si.alert_count} (${si.status})`,
        thresholdValue: 'VERIFIED/CLOSED',
        dedupKey: `c${campaignId}:sa${si.id}:UNRESOLVED_SURVEILLANCE`,
      });
    }

    let newlyInserted = 0;
    for (const a of detected) {
      const existing = await db.queryOne<{ id: number; status: string }>(
        `SELECT id, status FROM operational_alerts WHERE dedup_key = $1`,
        [a.dedupKey]
      );
      if (!existing) {
        const alertId = await db.insertReturningId(
          `INSERT INTO operational_alerts (
            campaign_id, campaign_day_id, woreda_id, settlement_id, alert_code, category,
            severity, title, description, metric_value, threshold_value, dedup_key, status,
            first_detected_at, last_detected_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'OPEN',$13,$14)`,
          [
            campaignId, a.campaignDayId, a.woredaId, a.settlementId, a.alertCode, a.category,
            a.severity, a.title, a.description, a.metricValue, a.thresholdValue, a.dedupKey, now, now,
          ]
        );
        newlyInserted++;
        if (a.woredaId && (a.severity === 'CRITICAL' || a.severity === 'HIGH')) {
          await notifyScopedReviewers(
            db,
            a.woredaId,
            ['SUPER_ADMIN', 'REGIONAL_ADMIN', 'REGIONAL_COORDINATOR', 'ZONE_COORDINATOR', 'WOREDA_ADMIN'],
            a.title,
            a.description,
            'EARLY_WARNING',
            'operational_alerts',
            alertId
          );
        }
        if (a.severity === 'CRITICAL') {
          void sendEmailNotification(db, {
            eventKey: 'IMPORTANT_SYSTEM_ALERT',
            variables: {
              campaign_year: meta.campaign ? String(meta.campaign.campaign_year) : '',
              campaign_round: meta.campaign ? (meta.campaign.round_label || `Round ${meta.campaign.round_number}`) : '',
              alert_title: a.title,
              alert_severity: a.severity,
              error_summary: a.description,
            },
            dedupKey: `sys_alert:${a.dedupKey}`,
          }).catch(() => undefined);
        }
      } else {
        await db.execute(
          `UPDATE operational_alerts SET title = $1, description = $2, metric_value = $3, severity = $4, last_detected_at = $5 WHERE id = $6`,
          [a.title, a.description, a.metricValue, a.severity, now, existing.id]
        );
      }
    }

    return { detectedCount: detected.length, newlyInserted };
  }

  router.post('/early-warnings/scan', requirePermission('alert:manage'), async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const campaignId = Number(req.body?.campaignId || req.query.campaignId || 1);
    const result = await runEarlyWarningScan(campaignId);
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'EARLY_WARNING_SCAN',
      entityType: 'operational_alerts',
      afterState: { campaignId, ...result },
      req,
    });
    res.json(result);
  });

  router.get('/early-warnings', requirePermission('alert:read'), async (req: Request, res: Response) => {
    const user = req.authUser!;
    const campaignId = Number(req.query.campaignId || 1);
    const runScan = req.query.scan !== 'false';
    const status = req.query.status ? String(req.query.status) : null;
    const severity = req.query.severity ? String(req.query.severity) : null;
    const category = req.query.category ? String(req.query.category) : null;

    if (runScan) {
      await runEarlyWarningScan(campaignId);
    }

    const params: unknown[] = [campaignId];
    let idx = 2;
    let where = 'oa.campaign_id = $1';
    if (status) {
      where += ` AND oa.status = $${idx++}`;
      params.push(status);
    }
    if (severity) {
      where += ` AND oa.severity = $${idx++}`;
      params.push(severity);
    }
    if (category) {
      where += ` AND oa.category = $${idx++}`;
      params.push(category);
    }

    const scope = buildWoredaScopeFilter(user, idx, 'w.id', 'z.id', 'z.region_id');
    const scopeClause = scope.sql === '1=1' ? '1=1' : `(oa.woreda_id IS NULL OR ${scope.sql})`;

    const alerts = await db.query<Record<string, unknown>>(
      `SELECT oa.*, w.name AS woreda_name, z.name AS zone_name, s.name AS settlement_name,
              cd.day_label, au.full_name AS acknowledged_by_name, ru.full_name AS resolved_by_name
       FROM operational_alerts oa
       LEFT JOIN woredas w ON w.id = oa.woreda_id
       LEFT JOIN zones z ON z.id = w.zone_id
       LEFT JOIN settlements s ON s.id = oa.settlement_id
       LEFT JOIN campaign_days cd ON cd.id = oa.campaign_day_id
       LEFT JOIN users au ON au.id = oa.acknowledged_by
       LEFT JOIN users ru ON ru.id = oa.resolved_by
       WHERE ${where} AND ${scopeClause}
       ORDER BY CASE oa.status WHEN 'OPEN' THEN 0 WHEN 'ACKNOWLEDGED' THEN 1 ELSE 2 END,
                CASE oa.severity WHEN 'CRITICAL' THEN 0 WHEN 'HIGH' THEN 1 WHEN 'MEDIUM' THEN 2 ELSE 3 END,
                oa.last_detected_at DESC
       LIMIT 300`,
      [...params, ...scope.params]
    );

    const counts = {
      total: alerts.length,
      open: alerts.filter((a) => a.status === 'OPEN').length,
      acknowledged: alerts.filter((a) => a.status === 'ACKNOWLEDGED').length,
      resolved: alerts.filter((a) => a.status === 'RESOLVED').length,
      critical: alerts.filter((a) => a.severity === 'CRITICAL' && a.status !== 'RESOLVED').length,
      high: alerts.filter((a) => a.severity === 'HIGH' && a.status !== 'RESOLVED').length,
    };

    res.json({ alerts, counts });
  });

  router.post('/early-warnings/:id/acknowledge', requirePermission('alert:manage'), async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const alertId = Number(req.params.id);
    const note = String(req.body?.note || '').trim();
    const alert = await db.queryOne<{ id: number; woreda_id: number | null; status: string }>(
      `SELECT id, woreda_id, status FROM operational_alerts WHERE id = $1`,
      [alertId]
    );
    if (!alert) {
      res.status(404).json({ detail: 'Operational alert not found.' });
      return;
    }
    if (alert.woreda_id && !(await canAccessWoreda(db, actor, alert.woreda_id))) {
      res.status(403).json({ detail: 'Geographical access denied.' });
      return;
    }
    const now = new Date().toISOString();
    await db.execute(
      `UPDATE operational_alerts SET status = 'ACKNOWLEDGED', acknowledged_by = $1, acknowledged_at = $2, acknowledgement_note = $3 WHERE id = $4`,
      [actor.id, now, note || 'Acknowledged by coordinator', alertId]
    );
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'EARLY_WARNING_ACKNOWLEDGED',
      entityType: 'operational_alerts',
      entityId: alertId,
      afterState: { note },
      req,
    });
    res.json({ ok: true });
  });

  router.post('/early-warnings/:id/resolve', requirePermission('alert:manage'), async (req: Request, res: Response) => {
    const actor = req.authUser!;
    const alertId = Number(req.params.id);
    const note = String(req.body?.note || '').trim();
    if (note.length < 3) {
      res.status(400).json({ detail: 'A resolution note (at least 3 characters) is required.' });
      return;
    }
    const alert = await db.queryOne<{ id: number; woreda_id: number | null }>(
      `SELECT id, woreda_id FROM operational_alerts WHERE id = $1`,
      [alertId]
    );
    if (!alert) {
      res.status(404).json({ detail: 'Operational alert not found.' });
      return;
    }
    if (alert.woreda_id && !(await canAccessWoreda(db, actor, alert.woreda_id))) {
      res.status(403).json({ detail: 'Geographical access denied.' });
      return;
    }
    const now = new Date().toISOString();
    await db.execute(
      `UPDATE operational_alerts SET status = 'RESOLVED', resolved_by = $1, resolved_at = $2, resolution_note = $3 WHERE id = $4`,
      [actor.id, now, note, alertId]
    );
    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'EARLY_WARNING_RESOLVED',
      entityType: 'operational_alerts',
      entityId: alertId,
      afterState: { note },
      req,
    });
    res.json({ ok: true });
  });

  // 5. GIS & Verified Geographical Monitoring (strictly verified GPS only — zero invented coordinates)
  router.get('/gis-monitoring', async (req: Request, res: Response) => {
    const user = req.authUser!;
    const campaignId = Number(req.query.campaignId || 1);
    const regionId = req.query.regionId ? Number(req.query.regionId) : null;
    const zoneId = req.query.zoneId ? Number(req.query.zoneId) : null;
    const woredaId = req.query.woredaId ? Number(req.query.woredaId) : null;

    const filter = buildGeoFilterClause(user, 2, regionId, zoneId, woredaId);

    const settlements = await db.query<Record<string, unknown>>(
      `SELECT s.id AS settlement_id, s.name AS settlement_name, s.kebele_name,
              s.latitude, s.longitude, s.coords_verified, s.is_security_affected,
              w.id AS woreda_id, w.name AS woreda_name, z.id AS zone_id, z.name AS zone_name, r.name AS region_name,
              saa.accessibility_status, COALESCE(saa.unreached_population, 0) AS unreached_population,
              saa.security_classification, saa.operational_remarks,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS vaccinated_0_59m
       FROM settlements s
       JOIN woredas w ON w.id = s.woreda_id
       JOIN zones z ON z.id = w.zone_id
       JOIN regions r ON r.id = z.region_id
       LEFT JOIN security_affected_areas saa ON saa.settlement_id = s.id AND saa.campaign_id = $1
       LEFT JOIN daily_reports dr ON dr.campaign_id = $1 AND dr.settlement_id = s.id
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE s.is_active = 1 AND ${filter.sql}
       GROUP BY s.id, w.id, z.id, r.id, saa.accessibility_status, saa.unreached_population, saa.security_classification, saa.operational_remarks
       ORDER BY s.coords_verified DESC, z.name, w.name, s.name`,
      [campaignId, ...filter.params]
    );

    const woredas = await db.query<Record<string, unknown>>(
      `SELECT w.id AS woreda_id, w.name AS woreda_name, z.id AS zone_id, z.name AS zone_name, r.name AS region_name,
              COALESCE(ct.total_planned_target, 0) AS planned_target,
              COUNT(DISTINCT dr.id) AS reports_submitted,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS vaccinated_0_59m,
              (SELECT COUNT(*) FROM security_affected_areas saa2 WHERE saa2.campaign_id = $1 AND saa2.woreda_id = w.id) AS security_settlements_count,
              (SELECT COUNT(*) FROM security_affected_areas saa3 WHERE saa3.campaign_id = $1 AND saa3.woreda_id = w.id AND saa3.accessibility_status = 'INACCESSIBLE') AS inaccessible_count
       FROM woredas w
       JOIN zones z ON z.id = w.zone_id
       JOIN regions r ON r.id = z.region_id
       LEFT JOIN campaign_targets ct ON ct.campaign_id = $1 AND ct.woreda_id = w.id AND ct.settlement_id IS NULL
       LEFT JOIN daily_reports dr ON dr.campaign_id = $1 AND dr.woreda_id = w.id AND dr.settlement_id IS NULL
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE w.is_active = 1 AND ${filter.sql}
       GROUP BY w.id, w.name, z.id, z.name, r.name, ct.total_planned_target
       ORDER BY z.name, w.name`,
      [campaignId, ...filter.params]
    );

    const verifiedSettlements = settlements.filter(
      (s) => Boolean(s.coords_verified) && s.latitude != null && s.longitude != null
    );
    const unverifiedCount = settlements.length - verifiedSettlements.length;

    res.json({
      coordinatesAudit: {
        totalSettlements: settlements.length,
        verifiedCoordinatesCount: verifiedSettlements.length,
        unverifiedCoordinatesCount: unverifiedCount,
        boundariesVerified: false,
        notice:
          unverifiedCount > 0
            ? `${unverifiedCount} settlement(s) do not yet have verified field GPS coordinates and are listed in the pending registry below rather than plotted at synthetic coordinates.`
            : 'All settlements in scope have verified field GPS coordinates.',
      },
      mappedPoints: verifiedSettlements.map((s) => ({
        ...s,
        coords_verified: true,
        latitude: Number(s.latitude),
        longitude: Number(s.longitude),
      })),
      unmappedSettlements: settlements.filter((s) => !Boolean(s.coords_verified) || s.latitude == null || s.longitude == null),
      woredas: woredas.map((w) => {
        const target = Number(w.planned_target || 0);
        const vacc = Number(w.vaccinated_0_59m || 0);
        return {
          ...w,
          planned_target: target,
          vaccinated_0_59m: vacc,
          coverage_pct: target > 0 ? Number(((vacc / target) * 100).toFixed(1)) : 0,
        };
      }),
    });
  });

  // 6. Database Backup Snapshots & Recovery Verification
  router.get('/backups', requirePermission('backup:manage'), async (_req: Request, res: Response) => {
    const backups = await db.query(
      `SELECT br.*, u.full_name AS triggered_by_name
       FROM backup_records br
       LEFT JOIN users u ON u.id = br.triggered_by
       ORDER BY br.created_at DESC LIMIT 50`
    );
    res.json({
      backups,
      backupEnabled: process.env.ENABLE_BACKUP?.toLowerCase() !== 'false',
      dialect: db.dialect,
    });
  });

  router.post('/backups/snapshot', requirePermission('backup:manage'), async (req: Request, res: Response) => {
    const actor = req.authUser!;
    if (process.env.ENABLE_BACKUP?.toLowerCase() === 'false') {
      res.status(400).json({ detail: 'Automated/manual backups are disabled via ENABLE_BACKUP=false.' });
      return;
    }

    const backupDir = path.resolve(process.cwd(), 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const fileName = `ohb_pcms_logical_snapshot_${stamp}.json`;
    const filePath = path.join(backupDir, fileName);

    // Export non-secret campaign operational tables cleanly (never dumps password_hash or session secrets)
    const snapshot = {
      metadata: {
        app: 'OHB-PCMS',
        dialect: db.dialect,
        createdAt: new Date().toISOString(),
        createdBy: actor.username,
        note: 'Logical application backup excluding password hashes and active session tokens. Use deploy/backup-postgres.sh for physical pg_dump backups.',
      },
      regions: await db.query(`SELECT * FROM regions`),
      zones: await db.query(`SELECT * FROM zones`),
      woredas: await db.query(`SELECT * FROM woredas`),
      settlements: await db.query(`SELECT * FROM settlements`),
      campaigns: await db.query(`SELECT * FROM campaigns`),
      campaign_years: await db.query(`SELECT * FROM campaign_years`),
      campaign_rounds: await db.query(`SELECT * FROM campaign_rounds`),
      campaign_days: await db.query(`SELECT * FROM campaign_days`),
      campaign_targets: await db.query(`SELECT * FROM campaign_targets`),
      daily_reports: await db.query(`SELECT * FROM daily_reports`),
      vaccination_records: await db.query(`SELECT * FROM vaccination_records`),
      vaccine_inventory: await db.query(`SELECT * FROM vaccine_inventory`),
      vaccine_transactions: await db.query(`SELECT * FROM vaccine_transactions`),
      surveillance_alerts: await db.query(`SELECT * FROM surveillance_alerts`),
      security_affected_areas: await db.query(`SELECT * FROM security_affected_areas`),
      zero_dose_records: await db.query(`SELECT * FROM zero_dose_records`),
      under_vaccinated_records: await db.query(`SELECT * FROM under_vaccinated_records`),
      vaccination_teams: await db.query(`SELECT * FROM vaccination_teams`),
      social_mobilization_records: await db.query(`SELECT * FROM social_mobilization_records`),
      operational_alerts: await db.query(`SELECT * FROM operational_alerts`),
      system_settings: await db.query(`SELECT * FROM system_settings`),
    };

    const payloadText = JSON.stringify(snapshot, null, 2);
    fs.writeFileSync(filePath, payloadText, 'utf8');
    const checksum = crypto.createHash('sha256').update(payloadText).digest('hex');
    const sizeBytes = Buffer.byteLength(payloadText, 'utf8');

    const id = await db.insertReturningId(
      `INSERT INTO backup_records (backup_type, file_name, checksum_sha256, size_bytes, status, triggered_by, notes)
       VALUES ('LOGICAL_JSON_SNAPSHOT', $1, $2, $3, 'COMPLETED', $4, $5)`,
      [fileName, checksum, sizeBytes, actor.id, String(req.body?.notes || 'Authorized administrator logical snapshot')]
    );

    await recordAuditLog(db, {
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'DATABASE_BACKUP_CREATED',
      entityType: 'backup_records',
      entityId: id,
      afterState: { fileName, checksum, sizeBytes },
      req,
    });

    res.status(201).json({ id, fileName, checksum, sizeBytes });
  });

  router.get('/backups/:id/download', requirePermission('backup:manage'), async (req: Request, res: Response) => {
    const backup = await db.queryOne<{ id: number; file_name: string }>(
      `SELECT id, file_name FROM backup_records WHERE id = $1`,
      [Number(req.params.id)]
    );
    if (!backup) {
      res.status(404).json({ detail: 'Backup record not found.' });
      return;
    }
    const safeName = path.basename(backup.file_name);
    const fullPath = path.resolve(process.cwd(), 'backups', safeName);
    if (!fs.existsSync(fullPath)) {
      res.status(404).json({ detail: 'Backup file no longer exists on disk.' });
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    res.sendFile(fullPath);
  });

  // Combined Annual Overview aggregating Round 1 and Round 2 for a selected Campaign Year
  router.get('/annual-overview', async (req: Request, res: Response) => {
    const user = req.authUser!;
    const requestedYear = req.query.year ? Number(req.query.year) : null;
    const regionId = req.query.regionId ? Number(req.query.regionId) : null;
    const zoneId = req.query.zoneId ? Number(req.query.zoneId) : null;
    const woredaId = req.query.woredaId ? Number(req.query.woredaId) : null;

    const yearRow = requestedYear
      ? await db.queryOne<Record<string, unknown>>(`SELECT * FROM campaign_years WHERE year = $1`, [requestedYear])
      : await db.queryOne<Record<string, unknown>>(
          `SELECT * FROM campaign_years ORDER BY is_default DESC, is_active DESC, year DESC LIMIT 1`
        );

    const targetYear = Number(yearRow?.year || requestedYear || new Date().getFullYear());
    const yearCampaigns = await db.query<Record<string, unknown>>(
      `SELECT c.*, COALESCE(cr.round_label, c.round_label, 'Round ' || CAST(c.round_number AS TEXT)) AS effective_round_label,
              COALESCE(cr.is_active, CASE WHEN c.status = 'ARCHIVED' THEN 0 ELSE 1 END) AS round_is_active
       FROM campaigns c
       LEFT JOIN campaign_rounds cr ON cr.campaign_id = c.id
       WHERE c.campaign_year = $1
       ORDER BY c.round_number ASC, c.id ASC`,
      [targetYear]
    );

    const computeRoundStats = async (c: Record<string, unknown>) => {
      const cid = Number(c.id);
      const filter = buildGeoFilterClause(user, 2, regionId, zoneId, woredaId);
      const meta = await getCampaignMeta(db, cid);

      const geoTotals = await db.queryOne<{ total_woredas: number; total_planned_target: number }>(
        `SELECT COUNT(DISTINCT w.id) AS total_woredas,
                COALESCE(SUM(ct.total_planned_target), 0) AS total_planned_target
         FROM woredas w
         JOIN zones z ON z.id = w.zone_id
         LEFT JOIN campaign_targets ct ON ct.campaign_id = $1 AND ct.woreda_id = w.id AND ct.settlement_id IS NULL
         WHERE w.is_active = 1 AND ${filter.sql}`,
        [cid, ...filter.params]
      );

      const vaccRow = await db.queryOne<Record<string, number>>(
        `SELECT COUNT(DISTINCT dr.id) AS total_reports,
                SUM(CASE WHEN dr.status = 'APPROVED' THEN 1 ELSE 0 END) AS approved_reports,
                SUM(CASE WHEN dr.status IN ('SUBMITTED','UNDER_REVIEW') THEN 1 ELSE 0 END) AS pending_reports,
                SUM(CASE WHEN dr.status = 'DRAFT' THEN 1 ELSE 0 END) AS draft_reports,
                COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before), 0) AS v0_11,
                COALESCE(SUM(vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS v12_59,
                COALESCE(SUM(vr.age_60_120m_vaccinated_before + vr.age_60_120m_not_vaccinated_before), 0) AS v60_120,
                COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_60_120m_vaccinated_before), 0) AS vb_total,
                COALESCE(SUM(vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_not_vaccinated_before + vr.age_60_120m_not_vaccinated_before), 0) AS nvb_total
         FROM daily_reports dr
         JOIN woredas w ON w.id = dr.woreda_id
         JOIN zones z ON z.id = w.zone_id
         LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
         WHERE dr.campaign_id = $1 AND dr.settlement_id IS NULL AND ${filter.sql}`,
        [cid, ...filter.params]
      );

      const vacRows = await db.query<Record<string, unknown>>(
        `SELECT vi.vaccine_type, COALESCE(SUM(vi.vials_used), 0) AS vials_used, AVG(vi.computed_wastage_rate_pct) AS avg_wastage
         FROM vaccine_inventory vi
         JOIN daily_reports dr ON dr.id = vi.daily_report_id
         JOIN woredas w ON w.id = dr.woreda_id
         JOIN zones z ON z.id = w.zone_id
         WHERE dr.campaign_id = $1 AND ${filter.sql}
         GROUP BY vi.vaccine_type`,
        [cid, ...filter.params]
      );

      const survRows = await db.query<Record<string, unknown>>(
        `SELECT sa.alert_type, COALESCE(SUM(sa.alert_count), 0) AS total_alerts
         FROM surveillance_alerts sa
         JOIN woredas w ON w.id = sa.woreda_id
         JOIN zones z ON z.id = w.zone_id
         WHERE sa.campaign_id = $1 AND ${filter.sql}
         GROUP BY sa.alert_type`,
        [cid, ...filter.params]
      );

      const zdRow = await db.queryOne<{ id_cnt: number; vacc_cnt: number }>(
        `SELECT COALESCE(SUM(zd.identified_count), 0) AS id_cnt, COALESCE(SUM(zd.vaccinated_count), 0) AS vacc_cnt
         FROM zero_dose_records zd JOIN woredas w ON w.id = zd.woreda_id JOIN zones z ON z.id = w.zone_id
         WHERE zd.campaign_id = $1 AND ${filter.sql}`,
        [cid, ...filter.params]
      );

      const socRow = await db.queryOne<{ hh: number }>(
        `SELECT COALESCE(SUM(sm.households_visited), 0) AS hh
         FROM social_mobilization_records sm JOIN woredas w ON w.id = sm.woreda_id JOIN zones z ON z.id = w.zone_id
         WHERE sm.campaign_id = $1 AND ${filter.sql}`,
        [cid, ...filter.params]
      );

      const secRow = await db.queryOne<{ inacc: number; unreached: number }>(
        `SELECT SUM(CASE WHEN saa.accessibility_status = 'INACCESSIBLE' THEN 1 ELSE 0 END) AS inacc,
                COALESCE(SUM(saa.unreached_population), 0) AS unreached
         FROM security_affected_areas saa JOIN woredas w ON w.id = saa.woreda_id JOIN zones z ON z.id = w.zone_id
         WHERE saa.campaign_id = $1 AND ${filter.sql}`,
        [cid, ...filter.params]
      );

      const totalWoredas = Number(geoTotals?.total_woredas || 0);
      const plannedTarget = Number(geoTotals?.total_planned_target || 0);
      const v059 = Number(vaccRow?.v0_11 || 0) + Number(vaccRow?.v12_59 || 0);
      const v60120 = Number(vaccRow?.v60_120 || 0);
      const totalReports = Number(vaccRow?.total_reports || 0);
      const draftReports = Number(vaccRow?.draft_reports || 0);
      const submittedReports = Math.max(0, totalReports - draftReports);
      const approvedReports = Number(vaccRow?.approved_reports || 0);
      const expectedReports = totalWoredas * meta.elapsedDaysCount;
      const nopv2 = vacRows.find((r) => r.vaccine_type === 'nOPV2');
      const bopv = vacRows.find((r) => r.vaccine_type === 'bOPV');
      const afp = survRows.find((r) => r.alert_type === 'AFP');
      const aefi = survRows.find((r) => r.alert_type === 'AEFI');

      return {
        campaignId: cid,
        code: String(c.code),
        name: String(c.name),
        roundNumber: Number(c.round_number),
        roundLabel: String(c.effective_round_label || `Round ${c.round_number}`),
        status: String(c.status),
        isActive: Boolean(c.round_is_active),
        startDate: String(c.start_date),
        endDate: String(c.end_date),
        totalWoredas,
        plannedTarget,
        vaccinated0_11m: Number(vaccRow?.v0_11 || 0),
        vaccinated12_59m: Number(vaccRow?.v12_59 || 0),
        vaccinated0_59m: v059,
        vaccinated60_120m: v60120,
        coveragePct: plannedTarget > 0 ? Number(((v059 / plannedTarget) * 100).toFixed(1)) : 0,
        vaccinatedBeforeTotal: Number(vaccRow?.vb_total || 0),
        notVaccinatedBeforeTotal: Number(vaccRow?.nvb_total || 0),
        expectedReports,
        submittedReports,
        approvedReports,
        completenessPct: expectedReports > 0 ? Number(((submittedReports / expectedReports) * 100).toFixed(1)) : 0,
        nopv2UsedVials: Number(nopv2?.vials_used || 0),
        nopv2WastagePct: nopv2?.avg_wastage != null ? Number(Number(nopv2.avg_wastage).toFixed(2)) : 0,
        bopvUsedVials: Number(bopv?.vials_used || 0),
        bopvWastagePct: bopv?.avg_wastage != null ? Number(Number(bopv.avg_wastage).toFixed(2)) : 0,
        afpTotal: Number(afp?.total_alerts || 0),
        aefiTotal: Number(aefi?.total_alerts || 0),
        zeroDoseIdentified: Number(zdRow?.id_cnt || 0),
        zeroDoseVaccinated: Number(zdRow?.vacc_cnt || 0),
        householdsVisited: Number(socRow?.hh || 0),
        inaccessibleSettlements: Number(secRow?.inacc || 0),
        unreachedPopulation: Number(secRow?.unreached || 0),
      };
    };

    const r1Camp = yearCampaigns.find((c) => Number(c.round_number) === 1) || null;
    const r2Camp = yearCampaigns.find((c) => Number(c.round_number) === 2) || null;
    const round1 = r1Camp ? await computeRoundStats(r1Camp) : null;
    const round2 = r2Camp ? await computeRoundStats(r2Camp) : null;

    const r1Id = round1?.campaignId || -1;
    const r2Id = round2?.campaignId || -1;
    const zoneFilter = buildGeoFilterClause(user, 3, regionId, zoneId, woredaId);
    const zoneRows = await db.query<Record<string, unknown>>(
      `SELECT z.id AS zone_id, z.name AS zone_name,
              COALESCE((SELECT SUM(ct1.total_planned_target) FROM campaign_targets ct1 JOIN woredas w1 ON w1.id = ct1.woreda_id WHERE ct1.campaign_id = $1 AND ct1.settlement_id IS NULL AND w1.zone_id = z.id), 0) AS r1_target,
              COALESCE((SELECT SUM(ct2.total_planned_target) FROM campaign_targets ct2 JOIN woredas w2 ON w2.id = ct2.woreda_id WHERE ct2.campaign_id = $2 AND ct2.settlement_id IS NULL AND w2.zone_id = z.id), 0) AS r2_target,
              COALESCE(SUM(CASE WHEN dr.campaign_id = $1 THEN vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before ELSE 0 END), 0) AS r1_v059,
              COALESCE(SUM(CASE WHEN dr.campaign_id = $2 THEN vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before ELSE 0 END), 0) AS r2_v059
       FROM zones z
       JOIN woredas w ON w.zone_id = z.id
       LEFT JOIN daily_reports dr ON dr.woreda_id = w.id AND dr.settlement_id IS NULL AND dr.campaign_id IN ($1, $2)
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE w.is_active = 1 AND ${zoneFilter.sql}
       GROUP BY z.id, z.name
       ORDER BY z.name`,
      [r1Id, r2Id, ...zoneFilter.params]
    );

    const r1Target = round1?.plannedTarget || 0;
    const r2Target = round2?.plannedTarget || 0;
    const r1Vacc = round1?.vaccinated0_59m || 0;
    const r2Vacc = round2?.vaccinated0_59m || 0;
    const totalTargetSum = r1Target + r2Target;
    const totalDoses0_59m = r1Vacc + r2Vacc;
    const totalExpected = (round1?.expectedReports || 0) + (round2?.expectedReports || 0);
    const totalSubmitted = (round1?.submittedReports || 0) + (round2?.submittedReports || 0);
    const totalApproved = (round1?.approvedReports || 0) + (round2?.approvedReports || 0);

    res.json({
      year: targetYear,
      yearMeta: yearRow
        ? {
            id: Number(yearRow.id),
            year: Number(yearRow.year),
            name: String(yearRow.name),
            status: String(yearRow.status),
            isActive: Boolean(yearRow.is_active),
            isDefault: Boolean(yearRow.is_default),
          }
        : null,
      round1,
      round2,
      combined: {
        totalTargetSum,
        maxRoundTarget: Math.max(r1Target, r2Target),
        totalDoses0_59m,
        totalDoses60_120m: (round1?.vaccinated60_120m || 0) + (round2?.vaccinated60_120m || 0),
        combinedCoveragePct: totalTargetSum > 0 ? Number(((totalDoses0_59m / totalTargetSum) * 100).toFixed(1)) : 0,
        expectedReports: totalExpected,
        submittedReports: totalSubmitted,
        approvedReports: totalApproved,
        completenessPct: totalExpected > 0 ? Number(((totalSubmitted / totalExpected) * 100).toFixed(1)) : 0,
        nopv2UsedVials: (round1?.nopv2UsedVials || 0) + (round2?.nopv2UsedVials || 0),
        bopvUsedVials: (round1?.bopvUsedVials || 0) + (round2?.bopvUsedVials || 0),
        afpTotal: (round1?.afpTotal || 0) + (round2?.afpTotal || 0),
        aefiTotal: (round1?.aefiTotal || 0) + (round2?.aefiTotal || 0),
        zeroDoseVaccinated: (round1?.zeroDoseVaccinated || 0) + (round2?.zeroDoseVaccinated || 0),
        householdsVisited: (round1?.householdsVisited || 0) + (round2?.householdsVisited || 0),
      },
      zoneComparison: zoneRows.map((zr) => {
        const zR1Target = Number(zr.r1_target || 0);
        const zR2Target = Number(zr.r2_target || 0);
        const zR1V = Number(zr.r1_v059 || 0);
        const zR2V = Number(zr.r2_v059 || 0);
        return {
          zoneId: Number(zr.zone_id),
          zoneName: String(zr.zone_name),
          r1Target: zR1Target,
          r1Vaccinated0_59m: zR1V,
          r1CoveragePct: zR1Target > 0 ? Number(((zR1V / zR1Target) * 100).toFixed(1)) : 0,
          r2Target: zR2Target,
          r2Vaccinated0_59m: zR2V,
          r2CoveragePct: zR2Target > 0 ? Number(((zR2V / zR2Target) * 100).toFixed(1)) : 0,
          combinedTarget: zR1Target + zR2Target,
          combinedVaccinated0_59m: zR1V + zR2V,
        };
      }),
    });
  });
}
