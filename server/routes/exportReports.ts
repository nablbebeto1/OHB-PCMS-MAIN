import ExcelJS from 'exceljs';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import type { Request, Response } from 'express';
import type { DbClient } from '../db/client.ts';
import { buildWoredaScopeFilter, recordAuditLog } from '../middleware/auth.ts';
import { resolveActiveCampaignId } from '../utils/newOromiaScope.ts';

export type ReportType =
  | 'daily_admin'
  | 'campaign_cumulative'
  | 'regional_performance'
  | 'zone_performance'
  | 'woreda_performance'
  | 'vaccine_accountability'
  | 'security_affected_areas'
  | 'surveillance'
  | 'social_mobilization'
  | 'reporting_compliance'
  | 'annual_overview';

export const REPORT_CATALOG: Array<{ id: ReportType; title: string; subtitle: string }> = [
  { id: 'daily_admin', title: 'Daily Administrative Report', subtitle: 'Day-by-day woreda vaccination, target, and workflow status' },
  { id: 'campaign_cumulative', title: 'Campaign Cumulative Summary', subtitle: 'Cumulative campaign performance per woreda across all days' },
  { id: 'annual_overview', title: 'Combined Annual Overview (R1 + R2)', subtitle: 'Combined Round 1 vs Round 2 annual performance comparison by zone' },
  { id: 'regional_performance', title: 'Regional Performance Report', subtitle: 'Region-level targets, coverage, and reporting completeness' },
  { id: 'zone_performance', title: 'Zone Performance Report', subtitle: 'Zone-by-zone targets, 0–59m & 60–120m coverage rankings' },
  { id: 'woreda_performance', title: 'Woreda Performance Report', subtitle: 'Woreda targets, approved vs provisional coverage, and completeness' },
  { id: 'vaccine_accountability', title: 'Vaccine Accountability Report', subtitle: 'nOPV2 & bOPV opening, received, used, wastage, losses & balance' },
  { id: 'security_affected_areas', title: 'Security-Affected Areas Report', subtitle: '621+ security settlements, accessibility status & unreached pop.' },
  { id: 'surveillance', title: 'Surveillance Report (AFP / AEFI)', subtitle: 'AFP & AEFI alert counts, status, officers & follow-up notes' },
  { id: 'social_mobilization', title: 'Social Mobilization & Zero-Dose Report', subtitle: 'Households visited, group discussions, IPC, zero-dose & under-vacc.' },
  { id: 'reporting_compliance', title: 'Reporting Compliance Report', subtitle: 'Expected vs submitted, approved, late, pending & missing reports' },
];

export async function handleStructuredExport(db: DbClient, req: Request, res: Response): Promise<void> {
  const user = req.authUser!;
  const format = String(req.query.format || 'xlsx').toLowerCase();
  const reportType = (String(req.query.reportType || 'campaign_cumulative') as ReportType);
  const campaignId = await resolveActiveCampaignId(db, req.query.campaignId);
  const zoneId = req.query.zoneId ? Number(req.query.zoneId) : null;
  const woredaId = req.query.woredaId ? Number(req.query.woredaId) : null;
  const campaignDayId = req.query.campaignDayId ? Number(req.query.campaignDayId) : null;

  const scope = buildWoredaScopeFilter(user, 2, 'w.id', 'z.id', 'z.region_id');
  const clauses = [scope.sql];
  const geoParams: unknown[] = [...scope.params];
  let idx = scope.nextIndex;
  if (zoneId) {
    clauses.push(`z.id = $${idx++}`);
    geoParams.push(zoneId);
  }
  if (woredaId) {
    clauses.push(`w.id = $${idx++}`);
    geoParams.push(woredaId);
  }
  const geoWhere = clauses.join(' AND ');

  const campaign = await db.queryOne<{ name: string; code: string; total_days: number }>(`SELECT name, code, total_days FROM campaigns WHERE id = $1`, [campaignId]);
  const generatedAt = new Date().toISOString();
  const catalogEntry = REPORT_CATALOG.find((c) => c.id === reportType) || REPORT_CATALOG[1];

  let headers: string[] = [];
  let tableRows: Array<Array<string | number>> = [];

  if (reportType === 'daily_admin') {
    const dayFilter = campaignDayId ? ` AND dr.campaign_day_id = $${idx++}` : '';
    const params = campaignDayId ? [campaignId, ...geoParams, campaignDayId] : [campaignId, ...geoParams];
    const rows = await db.query<Record<string, unknown>>(
      `SELECT cd.day_label, cd.campaign_date, z.name AS zone_name, w.name AS woreda_name, dr.status,
              COALESCE(ct.total_planned_target, 0) AS planned_target,
              COALESCE(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before, 0) AS a0_11,
              COALESCE(vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before, 0) AS a12_59,
              COALESCE(vr.age_60_120m_vaccinated_before + vr.age_60_120m_not_vaccinated_before, 0) AS a60_120,
              COALESCE(vt.teams_reported, 0) AS teams_reported
       FROM daily_reports dr
       JOIN campaign_days cd ON cd.id = dr.campaign_day_id
       JOIN woredas w ON w.id = dr.woreda_id
       JOIN zones z ON z.id = w.zone_id
       LEFT JOIN campaign_targets ct ON ct.campaign_id = dr.campaign_id AND ct.woreda_id = w.id AND ct.settlement_id IS NULL
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       LEFT JOIN vaccination_teams vt ON vt.daily_report_id = dr.id
       WHERE dr.campaign_id = $1 AND dr.settlement_id IS NULL AND ${geoWhere}${dayFilter}
       ORDER BY cd.day_number, z.name, w.name`,
      params
    );
    headers = ['Day', 'Date', 'Zone', 'Woreda', 'Status', 'Planned Target', '0-11m', '12-59m', 'Total 0-59m', '60-120m', 'Teams'];
    tableRows = rows.map((r) => {
      const t059 = Number(r.a0_11) + Number(r.a12_59);
      return [String(r.day_label), String(r.campaign_date), String(r.zone_name), String(r.woreda_name), String(r.status), Number(r.planned_target), Number(r.a0_11), Number(r.a12_59), t059, Number(r.a60_120), Number(r.teams_reported)];
    });
  } else if (reportType === 'regional_performance') {
    const rows = await db.query<Record<string, unknown>>(
      `SELECT r.name AS region_name, COUNT(DISTINCT z.id) AS zones_count, COUNT(DISTINCT w.id) AS woredas_count,
              COALESCE((SELECT SUM(ct2.total_planned_target) FROM campaign_targets ct2 JOIN woredas w2 ON w2.id = ct2.woreda_id JOIN zones z2 ON z2.id = w2.zone_id WHERE ct2.campaign_id = $1 AND ct2.settlement_id IS NULL AND z2.region_id = r.id), 0) AS planned_target,
              COUNT(DISTINCT dr.id) AS reports_submitted,
              COUNT(DISTINCT CASE WHEN dr.status = 'APPROVED' THEN dr.id END) AS approved_reports,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS v059,
              COALESCE(SUM(vr.age_60_120m_vaccinated_before + vr.age_60_120m_not_vaccinated_before), 0) AS v60
       FROM regions r JOIN zones z ON z.region_id = r.id JOIN woredas w ON w.zone_id = z.id
       LEFT JOIN daily_reports dr ON dr.campaign_id = $1 AND dr.woreda_id = w.id AND dr.settlement_id IS NULL
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE w.is_active = 1 AND ${geoWhere}
       GROUP BY r.id, r.name ORDER BY r.name`,
      [campaignId, ...geoParams]
    );
    headers = ['Region', 'Zones', 'Woredas', 'Planned Target', 'Vaccinated 0-59m', 'Coverage %', 'Vaccinated 60-120m', 'Reports Submitted', 'Approved'];
    tableRows = rows.map((r) => {
      const t = Number(r.planned_target);
      const v = Number(r.v059);
      return [String(r.region_name), Number(r.zones_count), Number(r.woredas_count), t, v, t > 0 ? Number(((v / t) * 100).toFixed(1)) : 0, Number(r.v60), Number(r.reports_submitted), Number(r.approved_reports)];
    });
  } else if (reportType === 'zone_performance') {
    const rows = await db.query<Record<string, unknown>>(
      `SELECT z.name AS zone_name, COUNT(DISTINCT w.id) AS woredas_count,
              COALESCE((SELECT SUM(ct2.total_planned_target) FROM campaign_targets ct2 JOIN woredas w2 ON w2.id = ct2.woreda_id WHERE ct2.campaign_id = $1 AND ct2.settlement_id IS NULL AND w2.zone_id = z.id), 0) AS planned_target,
              COUNT(DISTINCT dr.id) AS reports_submitted,
              COUNT(DISTINCT CASE WHEN dr.status = 'APPROVED' THEN dr.id END) AS approved_reports,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS v059,
              COALESCE(SUM(vr.age_60_120m_vaccinated_before + vr.age_60_120m_not_vaccinated_before), 0) AS v60
       FROM zones z JOIN woredas w ON w.zone_id = z.id
       LEFT JOIN daily_reports dr ON dr.campaign_id = $1 AND dr.woreda_id = w.id AND dr.settlement_id IS NULL
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE w.is_active = 1 AND ${geoWhere}
       GROUP BY z.id, z.name ORDER BY z.name`,
      [campaignId, ...geoParams]
    );
    headers = ['Zone', 'Woredas', 'Planned Target', 'Vaccinated 0-59m', 'Coverage %', 'Vaccinated 60-120m', 'Reports Submitted', 'Approved'];
    tableRows = rows.map((r) => {
      const t = Number(r.planned_target);
      const v = Number(r.v059);
      return [String(r.zone_name), Number(r.woredas_count), t, v, t > 0 ? Number(((v / t) * 100).toFixed(1)) : 0, Number(r.v60), Number(r.reports_submitted), Number(r.approved_reports)];
    });
  } else if (reportType === 'woreda_performance') {
    const rows = await db.query<Record<string, unknown>>(
      `SELECT z.name AS zone_name, w.name AS woreda_name, COALESCE(ct.total_planned_target, 0) AS planned_target,
              COUNT(DISTINCT dr.id) AS reports_submitted,
              COUNT(DISTINCT CASE WHEN dr.status = 'APPROVED' THEN dr.id END) AS approved_reports,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS v059,
              COALESCE(SUM(CASE WHEN dr.status = 'APPROVED' THEN vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before ELSE 0 END), 0) AS app_v059
       FROM woredas w JOIN zones z ON z.id = w.zone_id
       LEFT JOIN campaign_targets ct ON ct.campaign_id = $1 AND ct.woreda_id = w.id AND ct.settlement_id IS NULL
       LEFT JOIN daily_reports dr ON dr.campaign_id = $1 AND dr.woreda_id = w.id AND dr.settlement_id IS NULL
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE w.is_active = 1 AND ${geoWhere}
       GROUP BY w.id, w.name, z.name, ct.total_planned_target ORDER BY z.name, w.name`,
      [campaignId, ...geoParams]
    );
    headers = ['Zone', 'Woreda', 'Planned Target', 'Reported 0-59m', 'Coverage %', 'Approved 0-59m', 'Approved Cov %', 'Submitted Days', 'Approved Days'];
    tableRows = rows.map((r) => {
      const t = Number(r.planned_target);
      const v = Number(r.v059);
      const av = Number(r.app_v059);
      return [String(r.zone_name), String(r.woreda_name), t, v, t > 0 ? Number(((v / t) * 100).toFixed(1)) : 0, av, t > 0 ? Number(((av / t) * 100).toFixed(1)) : 0, Number(r.reports_submitted), Number(r.approved_reports)];
    });
  } else if (reportType === 'vaccine_accountability') {
    const rows = await db.query<Record<string, unknown>>(
      `SELECT z.name AS zone_name, w.name AS woreda_name, cd.day_label, vi.vaccine_type, vi.doses_per_vial,
              vi.vials_opening, vi.vials_received, vi.vials_used, vi.vials_partially_used,
              vi.vials_returned_unused_good, vi.vials_broken, vi.vials_returned_bad_vvm, vi.vials_lost, vi.vials_closing,
              vi.computed_wastage_rate_pct, vi.discrepancy_flag
       FROM vaccine_inventory vi
       JOIN daily_reports dr ON dr.id = vi.daily_report_id
       JOIN campaign_days cd ON cd.id = dr.campaign_day_id
       JOIN woredas w ON w.id = dr.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE dr.campaign_id = $1 AND ${geoWhere}
       ORDER BY cd.day_number, z.name, w.name, vi.vaccine_type`,
      [campaignId, ...geoParams]
    );
    headers = ['Zone', 'Woreda', 'Day', 'Vaccine', 'Opening', 'Received', 'Used', 'Partial', 'Ret Good', 'Broken', 'Bad VVM', 'Lost', 'Closing', 'Wastage %', 'Flag'];
    tableRows = rows.map((r) => [
      String(r.zone_name), String(r.woreda_name), String(r.day_label), String(r.vaccine_type),
      Number(r.vials_opening), Number(r.vials_received), Number(r.vials_used), Number(r.vials_partially_used),
      Number(r.vials_returned_unused_good), Number(r.vials_broken), Number(r.vials_returned_bad_vvm),
      Number(r.vials_lost), Number(r.vials_closing), r.computed_wastage_rate_pct != null ? Number(r.computed_wastage_rate_pct) : 0, Number(r.discrepancy_flag) ? 'YES' : 'NO',
    ]);
  } else if (reportType === 'security_affected_areas') {
    const rows = await db.query<Record<string, unknown>>(
      `SELECT saa.source_sn, z.name AS zone_name, w.name AS woreda_name, s.name AS settlement_name,
              saa.security_classification, saa.accessibility_status, saa.unreached_population,
              saa.responsible_officer_name, saa.operational_remarks
       FROM security_affected_areas saa
       JOIN settlements s ON s.id = saa.settlement_id
       JOIN woredas w ON w.id = saa.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE saa.campaign_id = $1 AND ${geoWhere}
       ORDER BY COALESCE(saa.source_sn, 99999), z.name, w.name, s.name`,
      [campaignId, ...geoParams]
    );
    headers = ['S.N', 'Zone', 'Woreda', 'Settlement', 'Classification', 'Accessibility Status', 'Unreached Pop', 'Officer', 'Remarks'];
    tableRows = rows.map((r) => [
      r.source_sn != null ? Number(r.source_sn) : '', String(r.zone_name), String(r.woreda_name), String(r.settlement_name),
      String(r.security_classification), String(r.accessibility_status), Number(r.unreached_population),
      String(r.responsible_officer_name || ''), String(r.operational_remarks || ''),
    ]);
  } else if (reportType === 'surveillance') {
    const rows = await db.query<Record<string, unknown>>(
      `SELECT sa.reporting_date, z.name AS zone_name, w.name AS woreda_name, sa.alert_type,
              sa.alert_count, sa.status, sa.responsible_officer_name, sa.follow_up_notes
       FROM surveillance_alerts sa
       JOIN woredas w ON w.id = sa.woreda_id
       JOIN zones z ON z.id = w.zone_id
       WHERE sa.campaign_id = $1 AND ${geoWhere}
       ORDER BY sa.reporting_date DESC, z.name, w.name`,
      [campaignId, ...geoParams]
    );
    headers = ['Date', 'Zone', 'Woreda', 'Type', 'Count', 'Status', 'Responsible Officer', 'Follow-Up Notes'];
    tableRows = rows.map((r) => [
      String(r.reporting_date), String(r.zone_name), String(r.woreda_name), String(r.alert_type),
      Number(r.alert_count), String(r.status), String(r.responsible_officer_name || ''), String(r.follow_up_notes || ''),
    ]);
  } else if (reportType === 'social_mobilization') {
    const rows = await db.query<Record<string, unknown>>(
      `SELECT z.name AS zone_name, w.name AS woreda_name,
              COALESCE(SUM(sm.households_visited), 0) AS hh,
              COALESCE(SUM(sm.caregivers_group_discussions), 0) AS grp,
              COALESCE(SUM(sm.caregivers_home_ipc), 0) AS ipc,
              COALESCE((SELECT SUM(zd.identified_count) FROM zero_dose_records zd WHERE zd.campaign_id = $1 AND zd.woreda_id = w.id), 0) AS zd_id,
              COALESCE((SELECT SUM(zd.vaccinated_count) FROM zero_dose_records zd WHERE zd.campaign_id = $1 AND zd.woreda_id = w.id), 0) AS zd_vacc,
              COALESCE((SELECT SUM(uv.identified_count) FROM under_vaccinated_records uv WHERE uv.campaign_id = $1 AND uv.woreda_id = w.id), 0) AS uv_id,
              COALESCE((SELECT SUM(uv.vaccinated_count) FROM under_vaccinated_records uv WHERE uv.campaign_id = $1 AND uv.woreda_id = w.id), 0) AS uv_vacc
       FROM woredas w JOIN zones z ON z.id = w.zone_id
       LEFT JOIN social_mobilization_records sm ON sm.campaign_id = $1 AND sm.woreda_id = w.id
       WHERE w.is_active = 1 AND ${geoWhere}
       GROUP BY w.id, w.name, z.name ORDER BY z.name, w.name`,
      [campaignId, ...geoParams]
    );
    headers = ['Zone', 'Woreda', 'Households Visited', 'Group Discussions', 'Home IPC', 'Zero-Dose ID', 'Zero-Dose Vacc', 'Under-Vacc ID', 'Under-Vacc Vacc'];
    tableRows = rows.map((r) => [
      String(r.zone_name), String(r.woreda_name), Number(r.hh), Number(r.grp), Number(r.ipc),
      Number(r.zd_id), Number(r.zd_vacc), Number(r.uv_id), Number(r.uv_vacc),
    ]);
  } else if (reportType === 'reporting_compliance') {
    const totalDays = Math.max(1, Number(campaign?.total_days || 6));
    const rows = await db.query<Record<string, unknown>>(
      `SELECT z.name AS zone_name, w.name AS woreda_name,
              COUNT(DISTINCT dr.id) AS total_reports,
              SUM(CASE WHEN dr.status = 'APPROVED' THEN 1 ELSE 0 END) AS approved,
              SUM(CASE WHEN dr.status IN ('SUBMITTED','UNDER_REVIEW') THEN 1 ELSE 0 END) AS pending,
              SUM(CASE WHEN dr.status = 'RETURNED' THEN 1 ELSE 0 END) AS returned,
              SUM(CASE WHEN dr.status = 'DRAFT' THEN 1 ELSE 0 END) AS draft,
              SUM(CASE WHEN dr.submitted_at IS NOT NULL AND substr(CAST(dr.submitted_at AS TEXT), 1, 10) > cd.campaign_date THEN 1 ELSE 0 END) AS late
       FROM woredas w JOIN zones z ON z.id = w.zone_id
       LEFT JOIN daily_reports dr ON dr.campaign_id = $1 AND dr.woreda_id = w.id AND dr.settlement_id IS NULL
       LEFT JOIN campaign_days cd ON cd.id = dr.campaign_day_id
       WHERE w.is_active = 1 AND ${geoWhere}
       GROUP BY w.id, w.name, z.name ORDER BY z.name, w.name`,
      [campaignId, ...geoParams]
    );
    headers = ['Zone', 'Woreda', 'Expected Days', 'Submitted/Total', 'Approved', 'Pending', 'Returned', 'Draft', 'Late', 'Missing'];
    tableRows = rows.map((r) => {
      const sub = Number(r.total_reports) - Number(r.draft);
      return [
        String(r.zone_name), String(r.woreda_name), totalDays, sub, Number(r.approved),
        Number(r.pending), Number(r.returned), Number(r.draft), Number(r.late), Math.max(0, totalDays - sub),
      ];
    });
  } else if (reportType === 'annual_overview') {
    const campMeta = await db.queryOne<{ campaign_year: number }>(`SELECT campaign_year FROM campaigns WHERE id = $1`, [campaignId]);
    const yearVal = Number(req.query.year || campMeta?.campaign_year || 2026);
    const rounds = await db.query<{ id: number; round_number: number }>(
      `SELECT id, round_number FROM campaigns WHERE campaign_year = $1 ORDER BY round_number ASC`,
      [yearVal]
    );
    const r1Id = rounds.find((r) => Number(r.round_number) === 1)?.id ?? -1;
    const r2Id = rounds.find((r) => Number(r.round_number) === 2)?.id ?? -1;
    const annualScope = buildWoredaScopeFilter(user, 3, 'w.id', 'z.id', 'z.region_id');
    const annualClauses = [annualScope.sql];
    const annualParams: unknown[] = [...annualScope.params];
    let aIdx = annualScope.nextIndex;
    if (zoneId) {
      annualClauses.push(`z.id = $${aIdx++}`);
      annualParams.push(zoneId);
    }
    if (woredaId) {
      annualClauses.push(`w.id = $${aIdx++}`);
      annualParams.push(woredaId);
    }
    const rows = await db.query<Record<string, unknown>>(
      `SELECT z.name AS zone_name,
              COALESCE((SELECT SUM(ct1.total_planned_target) FROM campaign_targets ct1 JOIN woredas w1 ON w1.id = ct1.woreda_id WHERE ct1.campaign_id = $1 AND ct1.settlement_id IS NULL AND w1.zone_id = z.id), 0) AS r1_target,
              COALESCE((SELECT SUM(ct2.total_planned_target) FROM campaign_targets ct2 JOIN woredas w2 ON w2.id = ct2.woreda_id WHERE ct2.campaign_id = $2 AND ct2.settlement_id IS NULL AND w2.zone_id = z.id), 0) AS r2_target,
              COALESCE(SUM(CASE WHEN dr.campaign_id = $1 THEN vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before ELSE 0 END), 0) AS r1_v059,
              COALESCE(SUM(CASE WHEN dr.campaign_id = $2 THEN vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before + vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before ELSE 0 END), 0) AS r2_v059
       FROM zones z
       JOIN woredas w ON w.zone_id = z.id
       LEFT JOIN daily_reports dr ON dr.woreda_id = w.id AND dr.settlement_id IS NULL AND dr.campaign_id IN ($1, $2)
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       WHERE w.is_active = 1 AND ${annualClauses.join(' AND ')}
       GROUP BY z.id, z.name ORDER BY z.name`,
      [r1Id, r2Id, ...annualParams]
    );
    headers = ['Zone', 'R1 Target', 'R1 Vacc 0-59m', 'R1 Cov %', 'R2 Target', 'R2 Vacc 0-59m', 'R2 Cov %', 'Annual Combined Vacc'];
    tableRows = rows.map((r) => {
      const r1t = Number(r.r1_target || 0);
      const r1v = Number(r.r1_v059 || 0);
      const r2t = Number(r.r2_target || 0);
      const r2v = Number(r.r2_v059 || 0);
      return [
        String(r.zone_name),
        r1t,
        r1v,
        r1t > 0 ? Number(((r1v / r1t) * 100).toFixed(1)) : 0,
        r2t,
        r2v,
        r2t > 0 ? Number(((r2v / r2t) * 100).toFixed(1)) : 0,
        r1v + r2v,
      ];
    });
  } else {
    // Default: campaign_cumulative
    const rows = await db.query<Record<string, unknown>>(
      `SELECT z.name AS zone_name, w.name AS woreda_name,
              COALESCE(ct.total_planned_target, 0) AS planned_target,
              COUNT(DISTINCT dr.id) AS days_reported,
              COALESCE(SUM(vr.age_0_11m_vaccinated_before + vr.age_0_11m_not_vaccinated_before), 0) AS age_0_11m,
              COALESCE(SUM(vr.age_12_59m_vaccinated_before + vr.age_12_59m_not_vaccinated_before), 0) AS age_12_59m,
              COALESCE(SUM(vr.age_60_120m_vaccinated_before + vr.age_60_120m_not_vaccinated_before), 0) AS age_60_120m,
              COALESCE(SUM(zd.vaccinated_count), 0) AS zero_dose_vaccinated,
              COALESCE(SUM(uv.vaccinated_count), 0) AS under_vacc_vaccinated,
              COALESCE(SUM(sm.households_visited), 0) AS households_visited
       FROM woredas w
       JOIN zones z ON z.id = w.zone_id
       LEFT JOIN campaign_targets ct ON ct.campaign_id = $1 AND ct.woreda_id = w.id AND ct.settlement_id IS NULL
       LEFT JOIN daily_reports dr ON dr.campaign_id = $1 AND dr.woreda_id = w.id AND dr.settlement_id IS NULL
       LEFT JOIN vaccination_records vr ON vr.daily_report_id = dr.id
       LEFT JOIN zero_dose_records zd ON zd.daily_report_id = dr.id
       LEFT JOIN under_vaccinated_records uv ON uv.daily_report_id = dr.id
       LEFT JOIN social_mobilization_records sm ON sm.daily_report_id = dr.id
       WHERE w.is_active = 1 AND ${geoWhere}
       GROUP BY w.id, w.name, z.name, ct.total_planned_target
       ORDER BY z.name, w.name`,
      [campaignId, ...geoParams]
    );
    headers = ['Zone', 'Woreda', 'Planned Target', 'Days Reported', '0-11m', '12-59m', 'Total 0-59m', '60-120m', 'Zero-Dose Vacc', 'Under-Vacc', 'HH Visited'];
    tableRows = rows.map((r) => [
      String(r.zone_name), String(r.woreda_name), Number(r.planned_target), Number(r.days_reported),
      Number(r.age_0_11m), Number(r.age_12_59m), Number(r.age_0_11m) + Number(r.age_12_59m),
      Number(r.age_60_120m), Number(r.zero_dose_vaccinated), Number(r.under_vacc_vaccinated), Number(r.households_visited),
    ]);
  }

  await recordAuditLog(db, {
    actorUserId: user.id,
    actorUsername: user.username,
    action: `EXPORT_${reportType.toUpperCase()}_${format.toUpperCase()}`,
    entityType: 'campaigns',
    entityId: campaignId,
    afterState: { reportType, format, rowCount: tableRows.length },
    req,
  });

  const fileSlug = `ohb_pcms_${campaign?.code || campaignId}_${reportType}_${generatedAt.slice(0, 10)}`;

  if (format === 'csv') {
    const escapeCell = (v: string | number) => {
      const s = String(v ?? '');
      return /[,"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const metaLines = [
      `# Oromia Health Bureau (OHB) — ${catalogEntry.title}`,
      `# Campaign: ${campaign?.name || campaignId} | Generated: ${generatedAt}`,
    ];
    const lines = [...metaLines, headers.map(escapeCell).join(','), ...tableRows.map((row) => row.map(escapeCell).join(','))];
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${fileSlug}.csv"`);
    res.send(lines.join('\n'));
    return;
  }

  if (format === 'pdf') {
    const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
    doc.setFontSize(13);
    doc.text(`Oromia Health Bureau (OHB) — ${catalogEntry.title}`, 40, 36);
    doc.setFontSize(8.5);
    doc.text(`Campaign: ${campaign?.name || campaignId} | Generated: ${generatedAt} | Records: ${tableRows.length}`, 40, 52);
    autoTable(doc, {
      startY: 64,
      head: [headers],
      body: tableRows,
      styles: { fontSize: 7 },
      headStyles: { fillColor: [72, 94, 169] },
    });
    const pdfBytes = Buffer.from(doc.output('arraybuffer'));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${fileSlug}.pdf"`);
    res.send(pdfBytes);
    return;
  }

  // Default XLSX
  const wb = new ExcelJS.Workbook();
  const safeSheetName = catalogEntry.title.replace(/[*?:\\/[\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 31) || 'Report';
  const ws = wb.addWorksheet(safeSheetName);
  ws.addRow([`Oromia Health Bureau (OHB) — ${catalogEntry.title}`]);
  ws.addRow([`Campaign: ${campaign?.name || campaignId}`, `Generated: ${generatedAt}`, `Rows: ${tableRows.length}`]);
  ws.addRow([]);
  ws.addRow(headers);
  for (const r of tableRows) {
    ws.addRow(r);
  }
  const buf = await wb.xlsx.writeBuffer();
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${fileSlug}.xlsx"`);
  res.send(Buffer.from(buf));
}
