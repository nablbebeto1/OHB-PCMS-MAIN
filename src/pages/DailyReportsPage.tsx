import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, FilePlus2, History, Lock, RotateCcw, Send } from 'lucide-react';
import { ReportStatusText } from '../components/StatusText.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { apiRequest, ApiError } from '../lib/api.ts';
import type { Campaign, WoredaItem, ZoneItem } from '../types/pcms.ts';

interface DailyReportRow {
  id: number;
  campaign_id: number;
  campaign_day_id: number;
  woreda_id: number;
  settlement_id: number | null;
  report_scope: string;
  status: string;
  version_number: number;
  is_locked: boolean;
  rejection_reason: string | null;
  day_number: number;
  day_label: string;
  campaign_date: string;
  woreda_name: string;
  zone_name: string;
  zone_id: number;
  settlement_name: string | null;
  total_planned_target: number;
  daily_target: number;
  total_0_59m: number;
  total_60_120m: number;
  daily_coverage_pct: number;
  teams_expected: number;
  teams_reported: number;
  zero_dose_vaccinated: number;
  households_visited: number;
  submitted_by: number | null;
  submitted_by_name: string | null;
  approved_by_name: string | null;
}

interface SummaryRow {
  woreda_id: number;
  woreda_name: string;
  zone_name: string;
  total_planned_target: number;
  reports_count: number;
  approved_reports_count: number;
  total_vaccinated_0_59m: number;
  total_vaccinated_60_120m: number;
  total_vaccinated_0_120m: number;
  cumulative_coverage_pct: number;
  nopv2_used: number;
  bopv_used: number;
  zero_dose_vaccinated: number;
  under_vacc_vaccinated: number;
  households_visited: number;
}

function emptyFormState(campaign: Campaign | null, zones: ZoneItem[], woredas: WoredaItem[]) {
  const firstZoneId = zones[0]?.id ?? 0;
  const firstWoreda = woredas.find((w) => w.zone_id === firstZoneId) || woredas[0];
  return {
    campaignDayId: campaign?.days[0]?.id ?? 0,
    zoneId: firstWoreda?.zone_id ?? firstZoneId,
    woredaId: firstWoreda?.id ?? 0,
    age_0_11m_vaccinated_before: 0,
    age_0_11m_not_vaccinated_before: 0,
    age_12_59m_vaccinated_before: 0,
    age_12_59m_not_vaccinated_before: 0,
    age_60_120m_vaccinated_before: 0,
    age_60_120m_not_vaccinated_before: 0,
    nopv2: {
      vials_opening: 0,
      vials_received: 0,
      vials_distributed: 0,
      vials_used: 0,
      vials_partially_used: 0,
      vials_returned_unused_good: 0,
      vials_broken: 0,
      vials_returned_bad_vvm: 0,
      vials_lost: 0,
    },
    bopv: {
      vials_opening: 0,
      vials_received: 0,
      vials_distributed: 0,
      vials_used: 0,
      vials_partially_used: 0,
      vials_returned_unused_good: 0,
      vials_broken: 0,
      vials_returned_bad_vvm: 0,
      vials_lost: 0,
    },
    afpAlertsCount: 0,
    aefiAlertsCount: 0,
    zdIdentified: 0,
    zdLinked: 0,
    zdVaccinated: 0,
    uvIdentified: 0,
    uvLinked: 0,
    uvVaccinated: 0,
    teamsDeployed: 0,
    teamsExpected: 0,
    teamsReported: 0,
    hhVisited: 0,
    groupDiscussions: 0,
    homeIpc: 0,
    remarks: '',
  };
}

export function DailyReportsPage({
  campaign,
  zones,
  woredas,
}: {
  campaign: Campaign | null;
  zones: ZoneItem[];
  woredas: WoredaItem[];
}) {
  const { user, t, hasPermission } = useAuth();
  const [tab, setTab] = useState<'daily' | 'summary' | 'editor'>('daily');
  const [reports, setReports] = useState<DailyReportRow[]>([]);
  const [summaryRows, setSummaryRows] = useState<SummaryRow[]>([]);
  const [targetsMap, setTargetsMap] = useState<Map<number, number>>(new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  // Filters
  const [filterDayId, setFilterDayId] = useState<string>('');
  const [filterZoneId, setFilterZoneId] = useState<string>('');
  const [filterStatus, setFilterStatus] = useState<string>('');

  // Form / detail state
  const [editingReportId, setEditingReportId] = useState<number | null>(null);
  const [editingStatus, setEditingStatus] = useState<string>('DRAFT');
  const [form, setForm] = useState(() => emptyFormState(campaign, zones, woredas));
  const [saving, setSaving] = useState(false);

  // History & workflow modals
  const [detailModalReport, setDetailModalReport] = useState<Record<string, unknown> | null>(null);
  const [rejectModalId, setRejectModalId] = useState<number | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [corrModalId, setCorrModalId] = useState<number | null>(null);
  const [corrReason, setCorrReason] = useState('');
  const [corrRemarks, setCorrRemarks] = useState('');
  const [corrVacc0_11, setCorrVacc0_11] = useState<number>(0);

  const loadData = useCallback(async () => {
    if (!campaign) return;
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ campaignId: String(campaign.id) });
      if (filterDayId) qs.set('campaignDayId', filterDayId);
      if (filterZoneId) qs.set('zoneId', filterZoneId);
      if (filterStatus) qs.set('status', filterStatus);

      const [rRes, sRes, tRes] = await Promise.all([
        apiRequest<{ reports: DailyReportRow[] }>(`/reports?${qs.toString()}`),
        apiRequest<{ summary: SummaryRow[] }>(`/reports/summary?campaignId=${campaign.id}${filterZoneId ? `&zoneId=${filterZoneId}` : ''}`),
        apiRequest<{ targets: Array<{ woreda_id: number; total_planned_target: number }> }>(`/campaigns/${campaign.id}/targets`),
      ]);
      setReports(rRes.reports);
      setSummaryRows(sRes.summary);
      const tMap = new Map<number, number>();
      for (const item of tRes.targets) {
        tMap.set(item.woreda_id, Number(item.total_planned_target || 0));
      }
      setTargetsMap(tMap);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load daily reports.');
    } finally {
      setLoading(false);
    }
  }, [campaign, filterDayId, filterZoneId, filterStatus]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const filteredWoredasForForm = useMemo(
    () => woredas.filter((w) => !form.zoneId || w.zone_id === Number(form.zoneId)),
    [woredas, form.zoneId]
  );

  // Live automatic calculations mirroring approved backend logic
  const calc = useMemo(() => {
    const t0_59 =
      Number(form.age_0_11m_vaccinated_before) +
      Number(form.age_0_11m_not_vaccinated_before) +
      Number(form.age_12_59m_vaccinated_before) +
      Number(form.age_12_59m_not_vaccinated_before);
    const t60_120 =
      Number(form.age_60_120m_vaccinated_before) +
      Number(form.age_60_120m_not_vaccinated_before);
    const t0_120 = t0_59 + t60_120;
    const dosesAdmin = campaign?.include_60_120m_in_total ? t0_120 : t0_59;
    const plannedTarget = targetsMap.get(Number(form.woredaId)) ?? 0;
    const divisor = Math.max(1, campaign?.target_divisor_days ?? 4);
    const dailyTarget = Number((plannedTarget / divisor).toFixed(2));
    const dailyCov = dailyTarget > 0 ? Number(((dosesAdmin / dailyTarget) * 100).toFixed(2)) : 0;
    const totalCov = plannedTarget > 0 ? Number(((dosesAdmin / plannedTarget) * 100).toFixed(2)) : 0;

    const calcWastage = (v: typeof form.nopv2, dPerVial: number) => {
      const wastedVials =
        Number(v.vials_used) +
        Number(v.vials_partially_used) +
        Number(v.vials_broken) +
        Number(v.vials_returned_bad_vvm) +
        (campaign?.include_lost_in_wastage ? Number(v.vials_lost) : 0);
      const issued = wastedVials * dPerVial;
      if (issued <= 0) return 0;
      return Number((((issued - dosesAdmin) / issued) * 100).toFixed(2));
    };

    const nopv2Wastage = calcWastage(form.nopv2, campaign?.nopv2_doses_per_vial ?? 50);
    const bopvWastage = calcWastage(form.bopv, campaign?.bopv_doses_per_vial ?? 20);
    return { t0_59, t60_120, t0_120, plannedTarget, dailyTarget, dailyCov, totalCov, nopv2Wastage, bopvWastage };
  }, [form, campaign, targetsMap]);

  function startNewReport() {
    setEditingReportId(null);
    setEditingStatus('DRAFT');
    setForm(emptyFormState(campaign, zones, woredas));
    setWarnings([]);
    setError(null);
    setTab('editor');
  }

  async function openReportForEditOrView(reportId: number, openModalOnly = false) {
    setError(null);
    try {
      const res = await apiRequest<{ report: Record<string, unknown> }>(`/reports/${reportId}`);
      const r = res.report;
      if (openModalOnly) {
        setDetailModalReport(r);
        return;
      }

      const v = (r.vaccination as Record<string, number>) || {};
      const invArr = (r.vaccine_inventory as Array<Record<string, number>>) || [];
      const nInv = invArr.find((i) => String(i.vaccine_type) === 'nOPV2') || {};
      const bInv = invArr.find((i) => String(i.vaccine_type) === 'bOPV') || {};
      const survArr = (r.surveillance as Array<Record<string, unknown>>) || [];
      const zd = (r.zero_dose as Record<string, number>) || {};
      const uv = (r.under_vaccinated as Record<string, number>) || {};
      const tm = (r.teams as Record<string, number>) || {};
      const sm = (r.social_mobilization as Record<string, number>) || {};

      setEditingReportId(Number(r.id));
      setEditingStatus(String(r.status));
      setForm({
        campaignDayId: Number(r.campaign_day_id),
        zoneId: Number(r.zone_id),
        woredaId: Number(r.woreda_id),
        age_0_11m_vaccinated_before: Number(v.age_0_11m_vaccinated_before || 0),
        age_0_11m_not_vaccinated_before: Number(v.age_0_11m_not_vaccinated_before || 0),
        age_12_59m_vaccinated_before: Number(v.age_12_59m_vaccinated_before || 0),
        age_12_59m_not_vaccinated_before: Number(v.age_12_59m_not_vaccinated_before || 0),
        age_60_120m_vaccinated_before: Number(v.age_60_120m_vaccinated_before || 0),
        age_60_120m_not_vaccinated_before: Number(v.age_60_120m_not_vaccinated_before || 0),
        nopv2: {
          vials_opening: Number(nInv.vials_opening || 0),
          vials_received: Number(nInv.vials_received || 0),
          vials_distributed: Number(nInv.vials_distributed || 0),
          vials_used: Number(nInv.vials_used || 0),
          vials_partially_used: Number(nInv.vials_partially_used || 0),
          vials_returned_unused_good: Number(nInv.vials_returned_unused_good || 0),
          vials_broken: Number(nInv.vials_broken || 0),
          vials_returned_bad_vvm: Number(nInv.vials_returned_bad_vvm || 0),
          vials_lost: Number(nInv.vials_lost || 0),
        },
        bopv: {
          vials_opening: Number(bInv.vials_opening || 0),
          vials_received: Number(bInv.vials_received || 0),
          vials_distributed: Number(bInv.vials_distributed || 0),
          vials_used: Number(bInv.vials_used || 0),
          vials_partially_used: Number(bInv.vials_partially_used || 0),
          vials_returned_unused_good: Number(bInv.vials_returned_unused_good || 0),
          vials_broken: Number(bInv.vials_broken || 0),
          vials_returned_bad_vvm: Number(bInv.vials_returned_bad_vvm || 0),
          vials_lost: Number(bInv.vials_lost || 0),
        },
        afpAlertsCount: Number(survArr.find((s) => s.alert_type === 'AFP')?.alert_count || 0),
        aefiAlertsCount: Number(survArr.find((s) => s.alert_type === 'AEFI')?.alert_count || 0),
        zdIdentified: Number(zd.identified_count || 0),
        zdLinked: Number(zd.linked_count || 0),
        zdVaccinated: Number(zd.vaccinated_count || 0),
        uvIdentified: Number(uv.identified_count || 0),
        uvLinked: Number(uv.linked_count || 0),
        uvVaccinated: Number(uv.vaccinated_count || 0),
        teamsDeployed: Number(tm.teams_deployed || 0),
        teamsExpected: Number(tm.teams_expected_to_report || 0),
        teamsReported: Number(tm.teams_reported || 0),
        hhVisited: Number(sm.households_visited || 0),
        groupDiscussions: Number(sm.caregivers_group_discussions || 0),
        homeIpc: Number(sm.caregivers_home_ipc || 0),
        remarks: String(r.remarks || ''),
      });
      setTab('editor');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to open report.');
    }
  }

  async function handleSaveDraft(submitAfter = false) {
    if (!campaign) return;
    setSaving(true);
    setError(null);
    setWarnings([]);
    setStatusMessage(null);
    const payload = {
      campaignId: campaign.id,
      campaignDayId: Number(form.campaignDayId),
      woredaId: Number(form.woredaId),
      remarks: form.remarks || null,
      vaccination: {
        age_0_11m_vaccinated_before: Number(form.age_0_11m_vaccinated_before),
        age_0_11m_not_vaccinated_before: Number(form.age_0_11m_not_vaccinated_before),
        age_12_59m_vaccinated_before: Number(form.age_12_59m_vaccinated_before),
        age_12_59m_not_vaccinated_before: Number(form.age_12_59m_not_vaccinated_before),
        age_60_120m_vaccinated_before: Number(form.age_60_120m_vaccinated_before),
        age_60_120m_not_vaccinated_before: Number(form.age_60_120m_not_vaccinated_before),
      },
      nopv2: form.nopv2,
      bopv: form.bopv,
      afpAlertsCount: Number(form.afpAlertsCount),
      aefiAlertsCount: Number(form.aefiAlertsCount),
      zeroDose: {
        identified_count: Number(form.zdIdentified),
        linked_count: Number(form.zdLinked),
        vaccinated_count: Number(form.zdVaccinated),
      },
      underVaccinated: {
        identified_count: Number(form.uvIdentified),
        linked_count: Number(form.uvLinked),
        vaccinated_count: Number(form.uvVaccinated),
      },
      teams: {
        teams_deployed: Number(form.teamsDeployed),
        teams_expected_to_report: Number(form.teamsExpected),
        teams_reported: Number(form.teamsReported),
      },
      socialMobilization: {
        households_visited: Number(form.hhVisited),
        caregivers_group_discussions: Number(form.groupDiscussions),
        caregivers_home_ipc: Number(form.homeIpc),
      },
    };

    try {
      let rid = editingReportId;
      if (rid) {
        const res = await apiRequest<{ report: { id: number; status: string }; warnings: string[] }>(`/reports/${rid}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        setWarnings(res.warnings || []);
        setEditingStatus(res.report.status);
      } else {
        const res = await apiRequest<{ report: { id: number; status: string }; warnings: string[] }>(`/reports`, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        rid = res.report.id;
        setEditingReportId(rid);
        setEditingStatus(res.report.status);
        setWarnings(res.warnings || []);
      }

      if (submitAfter && rid) {
        await apiRequest(`/reports/${rid}/submit`, { method: 'POST', body: JSON.stringify({}) });
        setStatusMessage('Daily report saved and submitted for approval.');
        setTab('daily');
      } else {
        setStatusMessage('Daily report draft saved.');
      }
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save daily report.');
    } finally {
      setSaving(false);
    }
  }

  async function handleApprove(reportId: number) {
    setError(null);
    try {
      await apiRequest(`/reports/${reportId}/approve`, { method: 'POST', body: JSON.stringify({ comment: 'Verified and approved' }) });
      setStatusMessage(`Report #${reportId} approved and locked.`);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Approval failed.');
    }
  }

  async function handleRejectSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!rejectModalId) return;
    try {
      await apiRequest(`/reports/${rejectModalId}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason: rejectReason }),
      });
      setRejectModalId(null);
      setRejectReason('');
      setStatusMessage('Report returned to submitter with reason.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Rejection failed.');
    }
  }

  async function handleCorrectionSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!corrModalId) return;
    try {
      await apiRequest(`/reports/${corrModalId}/correction-requests`, {
        method: 'POST',
        body: JSON.stringify({
          reason: corrReason,
          proposedChanges: {
            remarks: corrRemarks,
            vaccination: { age_0_11m_vaccinated_before: corrVacc0_11 },
          },
        }),
      });
      setCorrModalId(null);
      setCorrReason('');
      setStatusMessage('Correction request submitted for coordinator authorization.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Correction request failed.');
    }
  }

  async function handleResolveCorrection(reqId: number, decision: 'APPROVED' | 'REJECTED') {
    try {
      await apiRequest(`/reports/correction-requests/${reqId}/resolve`, {
        method: 'POST',
        body: JSON.stringify({ decision, reviewComment: `Resolved as ${decision}` }),
      });
      if (detailModalReport) {
        await openReportForEditOrView(Number(detailModalReport.id), true);
      }
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to resolve correction request.');
    }
  }

  if (!campaign) return null;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900">{t('dailyReports')}</h2>
          <p className="text-xs text-slate-600 mt-0.5">
            {campaign.campaign_year} · {campaign.round_label || `Round ${campaign.round_number}`} — Centralized Day 1–{campaign.total_days} administrative reporting · Strict segregation of duties &amp; locked approvals
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="inline-flex bg-[#F5F7FA] border border-slate-200 p-1 rounded-md text-xs">
            <button
              type="button"
              onClick={() => setTab('daily')}
              className={`px-3 py-1.5 rounded font-medium ${tab === 'daily' ? 'bg-white text-[#485EA9] shadow-sm font-bold' : 'text-slate-600'}`}
            >
              Daily Submissions
            </button>
            <button
              type="button"
              onClick={() => setTab('summary')}
              className={`px-3 py-1.5 rounded font-medium ${tab === 'summary' ? 'bg-white text-[#485EA9] shadow-sm font-bold' : 'text-slate-600'}`}
            >
              Cumulative Summary
            </button>
          </div>
          {hasPermission('daily_report:create') && (
            <button
              type="button"
              onClick={startNewReport}
              disabled={campaign.round_is_active === false}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#485EA9] hover:bg-[#3A99CF] text-white text-xs font-bold rounded whitespace-nowrap transition-colors disabled:opacity-50"
            >
              <FilePlus2 className="h-3.5 w-3.5" />
              <span>New Daily Report</span>
            </button>
          )}
        </div>
      </div>

      {error && <div className="p-3 bg-[#D29441]/10 border border-[#D29441] rounded text-xs text-slate-900">{error}</div>}
      {statusMessage && <div className="p-3 bg-[#3A99CF]/10 border border-[#3A99CF] rounded text-xs text-[#485EA9]">{statusMessage}</div>}
      {warnings.length > 0 && (
        <div className="p-3 bg-[#D29441]/10 border border-[#D29441] rounded text-xs text-slate-900">
          Validation notices: {warnings.join(' · ')}
        </div>
      )}

      {tab === 'editor' ? (
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200">
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                {editingReportId ? `Edit Daily Report #${editingReportId}` : 'New Daily Administrative Report'}
              </h3>
              <div className="text-xs text-slate-500 mt-1 flex items-center gap-2">
                <span>Status: {editingStatus}</span>
                <span>·</span>
                <span className="tabular-nums">Planned Target: {calc.plannedTarget.toLocaleString()}</span>
                <span>·</span>
                <span className="tabular-nums">Daily Target: {calc.dailyTarget.toLocaleString()}</span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setTab('daily')}
              className="px-3 py-1.5 text-xs border border-slate-300 rounded text-slate-700 hover:bg-slate-50"
            >
              Back to List
            </button>
          </div>

          {/* Geography & Day */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">{t('reportingDay')}</label>
              <select
                value={form.campaignDayId}
                disabled={Boolean(editingReportId)}
                onChange={(e) => setForm({ ...form, campaignDayId: Number(e.target.value) })}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded bg-white disabled:bg-slate-100"
              >
                {campaign.days.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.day_label} ({d.campaign_date}) · {d.day_type}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">{t('zone')}</label>
              <select
                value={form.zoneId}
                disabled={Boolean(editingReportId)}
                onChange={(e) => {
                  const zId = Number(e.target.value);
                  const firstW = woredas.find((w) => w.zone_id === zId);
                  setForm({ ...form, zoneId: zId, woredaId: firstW?.id ?? 0 });
                }}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded bg-white disabled:bg-slate-100"
              >
                {zones.map((z) => (
                  <option key={z.id} value={z.id}>{z.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">{t('woreda')}</label>
              <select
                value={form.woredaId}
                disabled={Boolean(editingReportId)}
                onChange={(e) => setForm({ ...form, woredaId: Number(e.target.value) })}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded bg-white disabled:bg-slate-100"
              >
                {filteredWoredasForForm.map((w) => (
                  <option key={w.id} value={w.id}>{w.name}</option>
                ))}
              </select>
            </div>
          </div>

          {/* Live Calculated Banner */}
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3 p-4 bg-slate-50 border border-slate-200 rounded">
            <div>
              <div className="text-xs text-slate-500">Total 0–59m (n)</div>
              <div className="text-lg font-semibold font-mono tabular-nums text-slate-900">{calc.t0_59.toLocaleString()}</div>
            </div>
            <div>
              <div className="text-xs text-slate-500">60–120m (n)</div>
              <div className="text-lg font-semibold font-mono tabular-nums text-slate-900">{calc.t60_120.toLocaleString()}</div>
            </div>
            <div>
              <div className="text-xs text-slate-500">Daily Covered (%)</div>
              <div className="text-lg font-bold tabular-nums text-[#485EA9]">{calc.dailyCov}%</div>
            </div>
            <div>
              <div className="text-xs text-slate-500">nOPV2 Wastage (%)</div>
              <div className="text-lg font-semibold font-mono tabular-nums text-slate-900">{calc.nopv2Wastage}%</div>
            </div>
            <div>
              <div className="text-xs text-slate-500">bOPV Wastage (%)</div>
              <div className="text-lg font-semibold font-mono tabular-nums text-slate-900">{calc.bopvWastage}%</div>
            </div>
          </div>

          {/* Vaccination by 3 Age Groups */}
          <div>
            <h4 className="text-sm font-semibold text-slate-900 mb-3">Vaccination by Age Group &amp; Prior Vaccination Status</h4>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {[
                { label: '0–11 months (n)', vKey: 'age_0_11m_vaccinated_before' as const, uKey: 'age_0_11m_not_vaccinated_before' as const },
                { label: '12–59 months (n)', vKey: 'age_12_59m_vaccinated_before' as const, uKey: 'age_12_59m_not_vaccinated_before' as const },
                { label: '60–120 months (n)', vKey: 'age_60_120m_vaccinated_before' as const, uKey: 'age_60_120m_not_vaccinated_before' as const },
              ].map((grp) => (
                <div key={grp.label} className="p-3.5 border border-slate-200 rounded space-y-2.5">
                  <div className="text-xs font-semibold text-slate-800">{grp.label}</div>
                  <div>
                    <label className="block text-xs text-slate-600 mb-1">Vaccinated before</label>
                    <input
                      type="number"
                      min={0}
                      value={form[grp.vKey]}
                      onChange={(e) => setForm({ ...form, [grp.vKey]: Math.max(0, Number(e.target.value)) })}
                      className="w-full px-2.5 py-1.5 text-sm font-mono tabular-nums border border-slate-300 rounded"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-600 mb-1">Not vaccinated before</label>
                    <input
                      type="number"
                      min={0}
                      value={form[grp.uKey]}
                      onChange={(e) => setForm({ ...form, [grp.uKey]: Math.max(0, Number(e.target.value)) })}
                      className="w-full px-2.5 py-1.5 text-sm font-mono tabular-nums border border-slate-300 rounded"
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Vaccine Utilization (nOPV2 & bOPV) */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {([
              { key: 'nopv2', title: `nOPV2 Vaccine Utilization (${campaign.nopv2_doses_per_vial} doses/vial)` },
              { key: 'bopv', title: `bOPV Vaccine Utilization (${campaign.bopv_doses_per_vial} doses/vial)` },
            ] as const).map((sec) => (
              <div key={sec.key} className="p-4 border border-slate-200 rounded space-y-3">
                <h4 className="text-xs font-semibold text-slate-900">{sec.title}</h4>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  {([
                    ['vials_opening', 'Opening Stock'],
                    ['vials_received', 'Vials Received'],
                    ['vials_distributed', 'Distributed'],
                    ['vials_used', 'Vials Used'],
                    ['vials_partially_used', 'Partially Used'],
                    ['vials_returned_unused_good', 'Returned Good'],
                    ['vials_broken', 'Vials Broken'],
                    ['vials_returned_bad_vvm', 'Bad VVM (3&4)'],
                    ['vials_lost', 'Vials Lost'],
                  ] as const).map(([field, label]) => (
                    <div key={field}>
                      <label className="block text-xs text-slate-600 mb-1">{label}</label>
                      <input
                        type="number"
                        min={0}
                        value={form[sec.key][field]}
                        onChange={(e) =>
                          setForm({
                            ...form,
                            [sec.key]: { ...form[sec.key], [field]: Math.max(0, Number(e.target.value)) },
                          })
                        }
                        className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-300 rounded"
                      />
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>

          {/* Surveillance, Zero-Dose, Under-Vaccinated, Teams & Social Mobilization */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="p-3.5 border border-slate-200 rounded space-y-2.5">
              <div className="text-xs font-semibold text-slate-900">Surveillance &amp; Teams</div>
              <div>
                <label className="block text-xs text-slate-600 mb-1"># of AFP alerts</label>
                <input type="number" min={0} value={form.afpAlertsCount} onChange={(e) => setForm({ ...form, afpAlertsCount: Number(e.target.value) })} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded" />
              </div>
              <div>
                <label className="block text-xs text-slate-600 mb-1"># of AEFI alerts</label>
                <input type="number" min={0} value={form.aefiAlertsCount} onChange={(e) => setForm({ ...form, aefiAlertsCount: Number(e.target.value) })} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded" />
              </div>
              <div>
                <label className="block text-xs text-slate-600 mb-1"># Vaccination Teams Expected</label>
                <input type="number" min={0} value={form.teamsExpected} onChange={(e) => setForm({ ...form, teamsExpected: Number(e.target.value), teamsDeployed: Number(e.target.value) })} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded" />
              </div>
              <div>
                <label className="block text-xs text-slate-600 mb-1"># Vaccination Teams Reported</label>
                <input type="number" min={0} value={form.teamsReported} onChange={(e) => setForm({ ...form, teamsReported: Number(e.target.value) })} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded" />
              </div>
            </div>

            <div className="p-3.5 border border-slate-200 rounded space-y-2.5">
              <div className="text-xs font-semibold text-slate-900">Zero-Dose Integration</div>
              <div>
                <label className="block text-xs text-slate-600 mb-1">Identified</label>
                <input type="number" min={0} value={form.zdIdentified} onChange={(e) => setForm({ ...form, zdIdentified: Number(e.target.value) })} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded" />
              </div>
              <div>
                <label className="block text-xs text-slate-600 mb-1">Linked to Services</label>
                <input type="number" min={0} value={form.zdLinked} onChange={(e) => setForm({ ...form, zdLinked: Number(e.target.value) })} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded" />
              </div>
              <div>
                <label className="block text-xs text-slate-600 mb-1">Vaccinated</label>
                <input type="number" min={0} value={form.zdVaccinated} onChange={(e) => setForm({ ...form, zdVaccinated: Number(e.target.value) })} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded" />
              </div>
            </div>

            <div className="p-3.5 border border-slate-200 rounded space-y-2.5">
              <div className="text-xs font-semibold text-slate-900">Under-Vaccinated Children</div>
              <div>
                <label className="block text-xs text-slate-600 mb-1">Identified</label>
                <input type="number" min={0} value={form.uvIdentified} onChange={(e) => setForm({ ...form, uvIdentified: Number(e.target.value) })} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded" />
              </div>
              <div>
                <label className="block text-xs text-slate-600 mb-1">Linked to Services</label>
                <input type="number" min={0} value={form.uvLinked} onChange={(e) => setForm({ ...form, uvLinked: Number(e.target.value) })} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded" />
              </div>
              <div>
                <label className="block text-xs text-slate-600 mb-1">Vaccinated</label>
                <input type="number" min={0} value={form.uvVaccinated} onChange={(e) => setForm({ ...form, uvVaccinated: Number(e.target.value) })} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded" />
              </div>
            </div>

            <div className="p-3.5 border border-slate-200 rounded space-y-2.5">
              <div className="text-xs font-semibold text-slate-900">Social Mobilization</div>
              <div>
                <label className="block text-xs text-slate-600 mb-1">HHs Visited</label>
                <input type="number" min={0} value={form.hhVisited} onChange={(e) => setForm({ ...form, hhVisited: Number(e.target.value) })} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded" />
              </div>
              <div>
                <label className="block text-xs text-slate-600 mb-1">Caregivers in Group Discussions</label>
                <input type="number" min={0} value={form.groupDiscussions} onChange={(e) => setForm({ ...form, groupDiscussions: Number(e.target.value) })} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded" />
              </div>
              <div>
                <label className="block text-xs text-slate-600 mb-1">Home-to-Home IPC</label>
                <input type="number" min={0} value={form.homeIpc} onChange={(e) => setForm({ ...form, homeIpc: Number(e.target.value) })} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded" />
              </div>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Any Remark</label>
            <textarea
              rows={2}
              value={form.remarks}
              onChange={(e) => setForm({ ...form, remarks: e.target.value })}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded"
            />
          </div>

          <div className="flex flex-wrap items-center justify-end gap-3 pt-4 border-t border-slate-200">
            <button
              type="button"
              disabled={saving}
              onClick={() => handleSaveDraft(false)}
              className="px-4 py-2 text-xs font-medium border border-slate-300 rounded bg-white hover:bg-slate-50 text-slate-800"
            >
              {saving ? 'Saving...' : t('saveDraft')}
            </button>
            {hasPermission('daily_report:submit') && (
              <button
                type="button"
                disabled={saving}
                onClick={() => handleSaveDraft(true)}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold bg-[#485EA9] hover:bg-[#3A99CF] text-white rounded transition-colors"
              >
                <Send className="h-3.5 w-3.5" />
                <span>{t('submitReport')}</span>
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          {/* Filter Toolbar */}
          <div className="bg-white border border-slate-200 rounded-lg p-3.5 flex flex-wrap items-center gap-3">
            {tab === 'daily' && (
              <select
                value={filterDayId}
                onChange={(e) => setFilterDayId(e.target.value)}
                className="px-3 py-1.5 text-xs border border-slate-300 rounded bg-white"
              >
                <option value="">All Reporting Days</option>
                {campaign.days.map((d) => (
                  <option key={d.id} value={d.id}>{d.day_label} ({d.campaign_date})</option>
                ))}
              </select>
            )}
            <select
              value={filterZoneId}
              onChange={(e) => setFilterZoneId(e.target.value)}
              className="px-3 py-1.5 text-xs border border-slate-300 rounded bg-white"
            >
              <option value="">All Zones</option>
              {zones.map((z) => (
                <option key={z.id} value={z.id}>{z.name}</option>
              ))}
            </select>
            {tab === 'daily' && (
              <select
                value={filterStatus}
                onChange={(e) => setFilterStatus(e.target.value)}
                className="px-3 py-1.5 text-xs border border-slate-300 rounded bg-white"
              >
                <option value="">All Statuses</option>
                <option value="DRAFT">Draft</option>
                <option value="SUBMITTED">Submitted</option>
                <option value="APPROVED">Approved</option>
                <option value="RETURNED">Returned</option>
              </select>
            )}
          </div>

          {loading ? (
            <div className="h-48 bg-white border border-slate-200 rounded-lg animate-pulse" />
          ) : tab === 'daily' ? (
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              {reports.length === 0 ? (
                <div className="p-8 text-center">
                  <p className="text-sm text-slate-600">{t('noRecords')}</p>
                  {hasPermission('daily_report:create') && campaign.round_is_active !== false && (
                    <button
                      type="button"
                      onClick={startNewReport}
                      className="mt-3 px-4 py-2 text-xs font-bold bg-[#485EA9] text-white rounded hover:bg-[#3A99CF] transition-colors"
                    >
                      Log First Daily Report
                    </button>
                  )}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                        <th className="py-2.5 px-3 font-medium">Day</th>
                        <th className="py-2.5 px-3 font-medium">Zone / Woreda</th>
                        <th className="py-2.5 px-3 font-medium text-right">Daily Target</th>
                        <th className="py-2.5 px-3 font-medium text-right">0–59m</th>
                        <th className="py-2.5 px-3 font-medium text-right">60–120m</th>
                        <th className="py-2.5 px-3 font-medium text-right">Cov (%)</th>
                        <th className="py-2.5 px-3 font-medium text-right">Teams</th>
                        <th className="py-2.5 px-3 font-medium">Status</th>
                        <th className="py-2.5 px-3 font-medium text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {reports.map((r) => {
                        const canApproveThis =
                          hasPermission('daily_report:approve') &&
                          ['SUBMITTED', 'UNDER_REVIEW'].includes(r.status) &&
                          r.submitted_by !== user?.id;
                        const canRejectThis =
                          hasPermission('daily_report:review') &&
                          ['SUBMITTED', 'UNDER_REVIEW'].includes(r.status);
                        return (
                          <tr key={r.id} className="hover:bg-slate-50">
                            <td className="py-2.5 px-3 whitespace-nowrap">
                              <div className="font-medium text-slate-900">{r.day_label}</div>
                              <div className="text-slate-500 font-mono">{r.campaign_date}</div>
                            </td>
                            <td className="py-2.5 px-3">
                              <div className="font-medium text-slate-900">{r.woreda_name}</div>
                              <div className="text-slate-500">{r.zone_name}{r.settlement_name ? ` · ${r.settlement_name}` : ''}</div>
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums">{Number(r.daily_target).toLocaleString()}</td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-slate-900">{Number(r.total_0_59m).toLocaleString()}</td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums">{Number(r.total_60_120m).toLocaleString()}</td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums">{r.daily_coverage_pct}%</td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums">{r.teams_reported}/{r.teams_expected}</td>
                            <td className="py-2.5 px-3">
                              <ReportStatusText status={r.status} />
                              {r.rejection_reason && (
                                <div className="text-[#D29441] mt-0.5 max-w-[180px] truncate" title={r.rejection_reason}>
                                  {r.rejection_reason}
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-3 text-right whitespace-nowrap space-x-1.5">
                              <button
                                type="button"
                                onClick={() => openReportForEditOrView(r.id, true)}
                                className="inline-flex items-center gap-1 px-2 py-1 border border-slate-300 rounded text-slate-700 hover:bg-slate-100"
                              >
                                <History className="h-3 w-3" />
                                <span>History</span>
                              </button>
                              {!r.is_locked && ['DRAFT', 'RETURNED'].includes(r.status) && hasPermission('daily_report:update') && (
                                <button
                                  type="button"
                                  onClick={() => openReportForEditOrView(r.id, false)}
                                  className="px-2 py-1 border border-slate-300 rounded text-slate-800 hover:bg-slate-100"
                                >
                                  Edit
                                </button>
                              )}
                              {canApproveThis && (
                                <button
                                  type="button"
                                  onClick={() => handleApprove(r.id)}
                                  className="inline-flex items-center gap-1 px-2 py-1 bg-[#485EA9] text-white rounded hover:bg-[#3A99CF] transition-colors"
                                >
                                  <Check className="h-3 w-3" />
                                  <span>{t('approve')}</span>
                                </button>
                              )}
                              {canRejectThis && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setRejectModalId(r.id);
                                    setRejectReason('');
                                  }}
                                  className="inline-flex items-center gap-1 px-2 py-1 border border-[#D29441] text-[#D29441] rounded hover:bg-[#D29441]/10"
                                >
                                  <RotateCcw className="h-3 w-3" />
                                  <span>Reject</span>
                                </button>
                              )}
                              {r.status === 'APPROVED' && hasPermission('daily_report:correction_request') && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setCorrModalId(r.id);
                                    setCorrReason('');
                                    setCorrRemarks('');
                                    setCorrVacc0_11(0);
                                  }}
                                  className="inline-flex items-center gap-1 px-2 py-1 border border-[#3A99CF] text-[#485EA9] rounded hover:bg-[#3A99CF]/10"
                                >
                                  <Lock className="h-3 w-3" />
                                  <span>Correct</span>
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : (
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 text-xs text-slate-600">
                Aggregated across all Days 1–{campaign.total_days} (replaces broken Excel Summary formulas)
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <th className="py-2 px-3 font-medium">Zone</th>
                      <th className="py-2 px-3 font-medium">Woreda</th>
                      <th className="py-2 px-3 font-medium text-right">Planned Target</th>
                      <th className="py-2 px-3 font-medium text-right">Days</th>
                      <th className="py-2 px-3 font-medium text-right">0–59m Total</th>
                      <th className="py-2 px-3 font-medium text-right">60–120m Total</th>
                      <th className="py-2 px-3 font-medium text-right">Cum. Cov (%)</th>
                      <th className="py-2 px-3 font-medium text-right">nOPV2 Used</th>
                      <th className="py-2 px-3 font-medium text-right">bOPV Used</th>
                      <th className="py-2 px-3 font-medium text-right">Zero-Dose</th>
                      <th className="py-2 px-3 font-medium text-right">HH Visited</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {summaryRows.map((s) => (
                      <tr key={s.woreda_id} className="hover:bg-slate-50">
                        <td className="py-2 px-3 text-slate-600">{s.zone_name}</td>
                        <td className="py-2 px-3 font-medium text-slate-900">{s.woreda_name}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">{Number(s.total_planned_target).toLocaleString()}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">{s.approved_reports_count}/{s.reports_count}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums font-medium">{Number(s.total_vaccinated_0_59m).toLocaleString()}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">{Number(s.total_vaccinated_60_120m).toLocaleString()}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">{s.cumulative_coverage_pct}%</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">{Number(s.nopv2_used).toLocaleString()}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">{Number(s.bopv_used).toLocaleString()}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">{Number(s.zero_dose_vaccinated).toLocaleString()}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">{Number(s.households_visited).toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      {/* Reject Reason Modal */}
      {rejectModalId && (
        <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center p-4 z-50">
          <form onSubmit={handleRejectSubmit} className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-5 space-y-4">
            <h3 className="text-sm font-semibold text-slate-900">Return Report #{rejectModalId} for Revision</h3>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Rejection Reason (required)</label>
              <textarea
                required
                minLength={5}
                rows={3}
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setRejectModalId(null)} className="px-3 py-1.5 text-xs border border-slate-300 rounded">
                Cancel
              </button>
              <button type="submit" className="px-3 py-1.5 text-xs bg-[#D29441] text-white rounded hover:opacity-90 font-bold">
                Return Report
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Correction Request Modal */}
      {corrModalId && (
        <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center p-4 z-50">
          <form onSubmit={handleCorrectionSubmit} className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-5 space-y-4">
            <h3 className="text-sm font-semibold text-slate-900">Request Authorized Correction (Report #{corrModalId})</h3>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Justification Reason</label>
              <textarea
                required
                minLength={5}
                rows={2}
                value={corrReason}
                onChange={(e) => setCorrReason(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Corrected 0–11m Vaccinated Before</label>
              <input
                type="number"
                min={0}
                value={corrVacc0_11}
                onChange={(e) => setCorrVacc0_11(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Updated Remark</label>
              <input
                type="text"
                value={corrRemarks}
                onChange={(e) => setCorrRemarks(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setCorrModalId(null)} className="px-3 py-1.5 text-xs border border-slate-300 rounded">
                Cancel
              </button>
              <button type="submit" className="px-3 py-1.5 text-xs bg-[#D29441] text-white rounded hover:opacity-90 font-bold">
                Submit Correction Request
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Reporting History & Correction Resolution Modal */}
      {detailModalReport && (
        <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center p-4 z-50">
          <div className="bg-white border border-slate-200 rounded-lg max-w-2xl w-full p-5 space-y-4 max-h-[85vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200">
              <h3 className="text-sm font-semibold text-slate-900">
                Report #{String(detailModalReport.id)} History · {String(detailModalReport.woreda_name)} ({String(detailModalReport.day_label)})
              </h3>
              <button type="button" onClick={() => setDetailModalReport(null)} className="text-xs text-slate-600 hover:text-slate-900">
                Close
              </button>
            </div>

            <div>
              <h4 className="text-xs font-semibold text-slate-800 mb-2">Workflow Approval Trail</h4>
              <div className="divide-y divide-slate-100 border border-slate-200 rounded">
                {((detailModalReport.approvals as Array<Record<string, unknown>>) || []).length === 0 ? (
                  <p className="p-3 text-xs text-slate-500">No workflow actions recorded yet.</p>
                ) : (
                  ((detailModalReport.approvals as Array<Record<string, unknown>>) || []).map((a) => (
                    <div key={String(a.id)} className="p-2.5 text-xs flex items-center justify-between gap-4">
                      <div>
                        <span className="font-medium text-slate-900">{String(a.action)}</span> · {String(a.actor_name)} ({String(a.actor_role_code)})
                        {a.comments ? <div className="text-slate-600 mt-0.5">{String(a.comments)}</div> : null}
                      </div>
                      <div className="font-mono text-slate-500 whitespace-nowrap">{String(a.created_at).slice(0, 19)}</div>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div>
              <h4 className="text-xs font-semibold text-slate-800 mb-2">Correction Requests</h4>
              <div className="divide-y divide-slate-100 border border-slate-200 rounded">
                {((detailModalReport.correction_requests as Array<Record<string, unknown>>) || []).length === 0 ? (
                  <p className="p-3 text-xs text-slate-500">No correction requests filed.</p>
                ) : (
                  ((detailModalReport.correction_requests as Array<Record<string, unknown>>) || []).map((cr) => (
                    <div key={String(cr.id)} className="p-3 text-xs space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-slate-900">
                          {String(cr.status)} · Requested by {String(cr.requested_by_name)}
                        </span>
                        <span className="font-mono text-slate-500">{String(cr.created_at).slice(0, 19)}</span>
                      </div>
                      <div className="text-slate-700">Reason: {String(cr.reason)}</div>
                      {cr.status === 'PENDING' && hasPermission('daily_report:correction_approve') && (
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => handleResolveCorrection(Number(cr.id), 'APPROVED')}
                            className="px-2.5 py-1 bg-[#485EA9] text-white rounded hover:bg-[#3A99CF] font-medium"
                          >
                            Approve Correction
                          </button>
                          <button
                            type="button"
                            onClick={() => handleResolveCorrection(Number(cr.id), 'REJECTED')}
                            className="px-2.5 py-1 border border-[#D29441] text-[#D29441] rounded hover:bg-[#D29441]/10"
                          >
                            Reject Correction
                          </button>
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
