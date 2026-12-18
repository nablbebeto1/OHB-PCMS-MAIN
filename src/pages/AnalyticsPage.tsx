import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiRequest, ApiError } from '../lib/api.ts';
import type { Campaign, RegionItem, ZoneItem } from '../types/pcms.ts';

interface AnalyticsPayload {
  dataQualityWarning: {
    hasUnapprovedOrIncompleteData: boolean;
    unapprovedReportCount: number;
    incompleteWoredasCount: number;
    zeroTargetWoredaCount: number;
    message: string;
  };
  regionalComparison: Array<{
    region_id: number;
    region_name: string;
    zones_count: number;
    woredas_count: number;
    planned_target: number;
    vaccinated_0_59m: number;
    approved_vaccinated_0_59m: number;
    vaccinated_60_120m: number;
    coverage_pct: number;
    approved_coverage_pct: number;
    expected_reports: number;
    reports_submitted: number;
    approved_reports: number;
    unapproved_reports: number;
    completeness_pct: number;
  }>;
  zoneRankings: Array<{
    rank: number;
    zone_id: number;
    zone_name: string;
    woredas_count: number;
    planned_target: number;
    vaccinated_0_59m: number;
    approved_vaccinated_0_59m: number;
    coverage_pct: number;
    approved_coverage_pct: number;
    expected_reports: number;
    reports_submitted: number;
    approved_reports: number;
    completeness_pct: number;
    ranking_reliable: boolean;
    warning_reason: string;
  }>;
  woredaRankings: Array<{
    rank: number;
    woreda_id: number;
    woreda_name: string;
    zone_name: string;
    planned_target: number;
    vaccinated_0_59m: number;
    approved_vaccinated_0_59m: number;
    coverage_pct: number;
    approved_coverage_pct: number;
    expected_reports: number;
    reports_submitted: number;
    approved_reports: number;
    ranking_reliable: boolean;
    warning_reason: string;
  }>;
  underperformingAreas: Array<{
    woreda_id: number;
    woreda_name: string;
    zone_name: string;
    planned_target: number;
    vaccinated_0_59m: number;
    coverage_pct: number;
    reports_submitted: number;
    expected_reports: number;
    warning_reason: string;
  }>;
  ageGroupDistribution: {
    age0_11m: number;
    age12_59m: number;
    age60_120m: number;
    vaccinatedBefore: number;
    notVaccinatedBefore: number;
  };
  dailyTrends: Array<{
    campaign_day_id: number;
    day_number: number;
    day_label: string;
    campaign_date: string;
    reports_submitted: number;
    vaccinated_0_59m: number;
    vaccinated_60_120m: number;
    cumulative_0_59m: number;
    cumulative_coverage_pct: number;
  }>;
}

interface AnnualZoneRow {
  zoneId: number;
  zoneName: string;
  r1Target: number;
  r1Vaccinated0_59m: number;
  r1CoveragePct: number;
  r2Target: number;
  r2Vaccinated0_59m: number;
  r2CoveragePct: number;
  combinedVaccinated0_59m: number;
}

export function AnalyticsPage({
  campaign,
  rounds = [],
  onSelectCampaign,
  regions,
  zones,
}: {
  campaign: Campaign | null;
  rounds?: Campaign[];
  onSelectCampaign?: (campaignId: number) => void;
  regions: RegionItem[];
  zones: ZoneItem[];
}) {
  const { t } = useAuth();
  const [regionId, setRegionId] = useState('');
  const [zoneId, setZoneId] = useState('');
  const [tab, setTab] = useState<'zones' | 'woredas' | 'underperforming' | 'annual'>('zones');
  const [data, setData] = useState<AnalyticsPayload | null>(null);
  const [annualZones, setAnnualZones] = useState<AnnualZoneRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!campaign) return;
    let active = true;
    setLoading(true);
    setError(null);
    const qs = new URLSearchParams({ campaignId: String(campaign.id) });
    if (regionId) qs.set('regionId', regionId);
    if (zoneId) qs.set('zoneId', zoneId);

    const aQs = new URLSearchParams({ year: String(campaign.campaign_year) });
    if (regionId) aQs.set('regionId', regionId);
    if (zoneId) aQs.set('zoneId', zoneId);

    Promise.all([
      apiRequest<AnalyticsPayload>(`/admin/analytics?${qs.toString()}`),
      apiRequest<{ zoneComparison: AnnualZoneRow[] }>(`/admin/annual-overview?${aQs.toString()}`),
    ])
      .then(([res, ann]) => {
        if (active) {
          setData(res);
          setAnnualZones(ann.zoneComparison || []);
        }
      })
      .catch((err) => {
        if (active) setError(err instanceof ApiError ? err.message : 'Failed to load analytics.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [campaign, regionId, zoneId]);

  if (loading && !data) {
    return <div className="h-64 bg-white border border-slate-200 rounded-lg animate-pulse" />;
  }
  if (error) {
    return <div className="p-4 bg-[#D29441]/10 border border-[#D29441] rounded-lg text-sm text-slate-900">{error}</div>;
  }
  if (!data || !campaign) return null;

  const { dataQualityWarning, regionalComparison, zoneRankings, woredaRankings, underperformingAreas, ageGroupDistribution, dailyTrends } = data;
  const maxDayCum = Math.max(1, ...dailyTrends.map((d) => d.cumulative_0_59m));
  const ageTotal = ageGroupDistribution.age0_11m + ageGroupDistribution.age12_59m + ageGroupDistribution.age60_120m;
  const availableRounds = rounds.length > 0 ? rounds : [campaign];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-[#485EA9]">{t('analytics')}</h2>
          <p className="text-xs text-slate-600 mt-0.5">
            <strong className="text-slate-900">{campaign.campaign_year} · {campaign.round_label || `Round ${campaign.round_number}`}</strong> · Regional comparisons, Zone &amp; Woreda rankings, Daily trends, and Combined Annual R1 vs R2 comparison
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {availableRounds.length > 1 && onSelectCampaign && (
            <div
              role="group"
              aria-label="Analytics round selector"
              className="inline-flex border border-slate-300 rounded overflow-hidden bg-white"
            >
              {availableRounds.map((r) => {
                const isSelected = Number(r.id) === Number(campaign.id);
                return (
                  <button
                    key={r.id}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => onSelectCampaign(Number(r.id))}
                    className={`px-3 py-1.5 font-bold transition-colors border-r last:border-r-0 border-slate-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3A99CF] focus-visible:ring-inset ${
                      isSelected ? 'bg-[#485EA9] text-white' : 'bg-white text-slate-700 hover:bg-[#F5F7FA]'
                    }`}
                  >
                    {r.round_label || `Round ${r.round_number}`}
                  </button>
                );
              })}
            </div>
          )}

          <select
            value={regionId}
            onChange={(e) => {
              setRegionId(e.target.value);
              setZoneId('');
            }}
            aria-label="Filter analytics by region"
            className="px-2.5 py-1.5 border border-slate-300 rounded bg-white"
          >
            <option value="">{t('allRegions')}</option>
            {regions.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>

          <select
            value={zoneId}
            onChange={(e) => setZoneId(e.target.value)}
            aria-label="Filter analytics by zone"
            className="px-2.5 py-1.5 border border-slate-300 rounded bg-white"
          >
            <option value="">{t('allZones')}</option>
            {zones
              .filter((z) => !regionId || String(z.region_id) === regionId)
              .map((z) => (
                <option key={z.id} value={z.id}>
                  {z.name}
                </option>
              ))}
          </select>
        </div>
      </div>

      {/* Mandatory Data Quality & Incomplete/Unapproved Ranking Warning */}
      <div
        className={`p-4 rounded-lg border flex items-start gap-3 text-xs ${
          dataQualityWarning.hasUnapprovedOrIncompleteData
            ? 'bg-[#D29441]/10 border-[#D29441] text-slate-900'
            : 'bg-[#3A99CF]/10 border-[#3A99CF] text-[#485EA9]'
        }`}
      >
        {dataQualityWarning.hasUnapprovedOrIncompleteData ? (
          <AlertTriangle className="h-4 w-4 shrink-0 text-[#D29441] mt-0.5" />
        ) : (
          <CheckCircle2 className="h-4 w-4 shrink-0 text-[#3A99CF] mt-0.5" />
        )}
        <div>
          <div className="font-bold">
            {dataQualityWarning.hasUnapprovedOrIncompleteData
              ? 'Provisional Ranking Notice — Incomplete or Unapproved Data Present'
              : 'Verified Complete Dataset'}
          </div>
          <div className="mt-0.5">{dataQualityWarning.message}</div>
        </div>
      </div>

      {/* Regional Comparison */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3 border-b border-slate-200 text-sm font-bold text-[#485EA9]">
          Regional Comparison (Planned vs Actual &amp; Approved Coverage)
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-[#F5F7FA] border-b border-slate-200 text-slate-700">
                <th className="py-2 px-4">Region</th>
                <th className="py-2 px-4 text-right">Zones / Woredas</th>
                <th className="py-2 px-4 text-right">Planned Target</th>
                <th className="py-2 px-4 text-right">Reported 0–59m</th>
                <th className="py-2 px-4 text-right">Approved 0–59m</th>
                <th className="py-2 px-4 text-right">Approved Cov (%)</th>
                <th className="py-2 px-4 text-right">Completeness (%)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {regionalComparison.map((r) => (
                <tr key={r.region_id} className="hover:bg-[#F5F7FA]">
                  <td className="py-2.5 px-4 font-bold text-slate-900">{r.region_name}</td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                    {r.zones_count} / {r.woredas_count}
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums">{r.planned_target.toLocaleString()}</td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums">{r.vaccinated_0_59m.toLocaleString()} ({r.coverage_pct}%)</td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums font-bold text-[#485EA9]">{r.approved_vaccinated_0_59m.toLocaleString()}</td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums">{r.approved_coverage_pct}%</td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums">{r.completeness_pct}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Daily Trend & Age-Group Distribution */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-white border border-slate-200 rounded-lg p-5">
          <h3 className="text-sm font-bold text-[#485EA9] pb-3 border-b border-slate-200">
            Daily Performance &amp; Cumulative Coverage Trajectory
          </h3>
          <div className="mt-4 space-y-3">
            {dailyTrends.map((d) => {
              const wPct = Math.round((d.cumulative_0_59m / maxDayCum) * 100);
              return (
                <div key={d.campaign_day_id} className="grid grid-cols-12 items-center gap-3 text-xs">
                  <div className="col-span-3 font-medium text-slate-800">
                    {d.day_label} <span className="text-slate-400">({d.campaign_date})</span>
                  </div>
                  <div className="col-span-5">
                    <svg className="w-full h-4 rounded bg-[#F5F7FA]" viewBox="0 0 100 8" preserveAspectRatio="none">
                      <rect x="0" y="0" width={d.cumulative_0_59m > 0 ? Math.max(wPct, 2) : 0} height="8" fill="#485EA9" />
                    </svg>
                  </div>
                  <div className="col-span-4 text-right font-mono tabular-nums text-slate-700">
                    +{d.vaccinated_0_59m.toLocaleString()} · Cum {d.cumulative_0_59m.toLocaleString()} ({d.cumulative_coverage_pct}%)
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
          <h3 className="text-sm font-bold text-[#485EA9] pb-3 border-b border-slate-200">
            Age-Group Distribution
          </h3>
          {[
            { name: '0–11 Months', val: ageGroupDistribution.age0_11m, color: '#485EA9' },
            { name: '12–59 Months', val: ageGroupDistribution.age12_59m, color: '#3A99CF' },
            { name: '60–120 Months', val: ageGroupDistribution.age60_120m, color: '#D29441' },
          ].map((row) => {
            const pct = ageTotal > 0 ? Math.round((row.val / ageTotal) * 100) : 0;
            return (
              <div key={row.name} className="text-xs space-y-1">
                <div className="flex justify-between">
                  <span className="font-medium text-slate-700">{row.name}</span>
                  <span className="font-mono tabular-nums">{row.val.toLocaleString()} ({pct}%)</span>
                </div>
                <svg className="w-full h-2.5 rounded bg-[#F5F7FA]" viewBox="0 0 100 6" preserveAspectRatio="none">
                  <rect x="0" y="0" width={row.val > 0 ? Math.max(pct, 2) : 0} height="6" fill={row.color} />
                </svg>
              </div>
            );
          })}
          <div className="pt-3 border-t border-slate-200 text-xs space-y-1 tabular-nums">
            <div className="flex justify-between">
              <span className="text-slate-600">Previously Vaccinated:</span>
              <span className="font-mono font-medium">{ageGroupDistribution.vaccinatedBefore.toLocaleString()}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-600">Not Vaccinated Before (First-Time):</span>
              <span className="font-mono font-bold text-[#485EA9]">{ageGroupDistribution.notVaccinatedBefore.toLocaleString()}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Rankings, Underperforming & Combined Annual Tabs */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-2 text-xs">
            <button
              type="button"
              onClick={() => setTab('zones')}
              className={`px-3 py-1.5 rounded font-bold ${tab === 'zones' ? 'bg-[#485EA9] text-white' : 'bg-[#F5F7FA] text-slate-700'}`}
            >
              Zone Rankings ({zoneRankings.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('woredas')}
              className={`px-3 py-1.5 rounded font-bold ${tab === 'woredas' ? 'bg-[#485EA9] text-white' : 'bg-[#F5F7FA] text-slate-700'}`}
            >
              Woreda Rankings ({woredaRankings.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('underperforming')}
              className={`px-3 py-1.5 rounded font-bold ${tab === 'underperforming' ? 'bg-[#D29441] text-white' : 'bg-[#F5F7FA] text-slate-700'}`}
            >
              Underperforming Areas ({underperformingAreas.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('annual')}
              className={`px-3 py-1.5 rounded font-bold ${tab === 'annual' ? 'bg-[#3A99CF] text-white' : 'bg-[#F5F7FA] text-slate-700'}`}
            >
              {campaign.campaign_year} Round 1 vs Round 2
            </button>
          </div>
        </div>

        <div className="overflow-x-auto max-h-[480px] overflow-y-auto">
          {tab === 'zones' && (
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 bg-[#F5F7FA] border-b border-slate-200 text-slate-700">
                <tr>
                  <th className="py-2 px-3">Rank</th>
                  <th className="py-2 px-3">Zone / Town</th>
                  <th className="py-2 px-3 text-right">Target</th>
                  <th className="py-2 px-3 text-right">Approved 0–59m</th>
                  <th className="py-2 px-3 text-right">Provisional 0–59m</th>
                  <th className="py-2 px-3 text-right">Completeness</th>
                  <th className="py-2 px-3">Ranking Reliability</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {zoneRankings.map((z) => (
                  <tr key={z.zone_id} className="hover:bg-[#F5F7FA]">
                    <td className="py-2 px-3 font-mono">#{z.rank}</td>
                    <td className="py-2 px-3 font-medium text-slate-900">{z.zone_name}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{z.planned_target.toLocaleString()}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums font-bold text-[#485EA9]">
                      {z.approved_vaccinated_0_59m.toLocaleString()} ({z.approved_coverage_pct}%)
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">
                      {z.vaccinated_0_59m.toLocaleString()} ({z.coverage_pct}%)
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{z.completeness_pct}%</td>
                    <td className="py-2 px-3">
                      {z.ranking_reliable ? (
                        <span className="text-[#3A99CF] font-bold">Verified Complete</span>
                      ) : (
                        <span className="text-[#D29441]">{z.warning_reason}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {tab === 'woredas' && (
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 bg-[#F5F7FA] border-b border-slate-200 text-slate-700">
                <tr>
                  <th className="py-2 px-3">Rank</th>
                  <th className="py-2 px-3">Zone</th>
                  <th className="py-2 px-3">Woreda</th>
                  <th className="py-2 px-3 text-right">Target</th>
                  <th className="py-2 px-3 text-right">Approved 0–59m</th>
                  <th className="py-2 px-3 text-right">Reported 0–59m</th>
                  <th className="py-2 px-3">Data Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {woredaRankings.slice(0, 150).map((w) => (
                  <tr key={w.woreda_id} className="hover:bg-[#F5F7FA]">
                    <td className="py-2 px-3 font-mono">#{w.rank}</td>
                    <td className="py-2 px-3 text-slate-600">{w.zone_name}</td>
                    <td className="py-2 px-3 font-medium text-slate-900">{w.woreda_name}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{w.planned_target.toLocaleString()}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums font-bold text-[#485EA9]">
                      {w.approved_vaccinated_0_59m.toLocaleString()} ({w.approved_coverage_pct}%)
                    </td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">
                      {w.vaccinated_0_59m.toLocaleString()} ({w.coverage_pct}%)
                    </td>
                    <td className="py-2 px-3">
                      {w.ranking_reliable ? (
                        <span className="text-[#3A99CF] font-bold">Verified</span>
                      ) : (
                        <span className="text-[#D29441]">{w.warning_reason}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {tab === 'underperforming' && (
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 bg-[#F5F7FA] border-b border-slate-200 text-slate-700">
                <tr>
                  <th className="py-2 px-3">Zone</th>
                  <th className="py-2 px-3">Woreda</th>
                  <th className="py-2 px-3 text-right">Planned Target</th>
                  <th className="py-2 px-3 text-right">Vaccinated (0–59m)</th>
                  <th className="py-2 px-3 text-right">Coverage (%)</th>
                  <th className="py-2 px-3 text-right">Days Reported</th>
                  <th className="py-2 px-3">Flagged Issue</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {underperformingAreas.map((u) => (
                  <tr key={u.woreda_id} className="hover:bg-[#F5F7FA]">
                    <td className="py-2 px-3 text-slate-600">{u.zone_name}</td>
                    <td className="py-2 px-3 font-medium text-slate-900">{u.woreda_name}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{u.planned_target.toLocaleString()}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{u.vaccinated_0_59m.toLocaleString()}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums text-[#D29441] font-bold">{u.coverage_pct}%</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{u.reports_submitted} / {u.expected_reports}</td>
                    <td className="py-2 px-3 text-[#D29441]">{u.warning_reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {tab === 'annual' && (
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 bg-[#F5F7FA] border-b border-slate-200 text-slate-700">
                <tr>
                  <th className="py-2 px-3">Zone / Town</th>
                  <th className="py-2 px-3 text-right">R1 Target</th>
                  <th className="py-2 px-3 text-right">R1 Vacc (0–59m)</th>
                  <th className="py-2 px-3 text-right">R1 Cov %</th>
                  <th className="py-2 px-3 text-right">R2 Target</th>
                  <th className="py-2 px-3 text-right">R2 Vacc (0–59m)</th>
                  <th className="py-2 px-3 text-right">R2 Cov %</th>
                  <th className="py-2 px-3 text-right">Annual Combined</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {annualZones.map((az) => (
                  <tr key={az.zoneId} className="hover:bg-[#F5F7FA]">
                    <td className="py-2 px-3 font-bold text-slate-900">{az.zoneName}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{az.r1Target.toLocaleString()}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums text-[#485EA9]">{az.r1Vaccinated0_59m.toLocaleString()}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{az.r1CoveragePct}%</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{az.r2Target.toLocaleString()}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums text-[#3A99CF]">{az.r2Vaccinated0_59m.toLocaleString()}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{az.r2CoveragePct}%</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums font-bold">{az.combinedVaccinated0_59m.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
