import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RefreshCw,
  X,
} from 'lucide-react';
import { useBranding } from '../context/BrandingContext.tsx';
import { apiRequest, ApiError } from '../lib/api.ts';
import type { Campaign } from '../types/pcms.ts';

interface CommandRoomData {
  meta: {
    campaignName: string;
    campaignCode: string;
    currentReportingDate: string;
    currentCampaignDayNumber: number;
    currentCampaignDayLabel: string;
    currentDayType: string;
    generatedAt: string;
    warnings: string[];
  };
  screen1RegionalOverview: {
    totalWoredas: number;
    totalPlannedTarget: number;
    totalVaccinated0_59m: number;
    totalVaccinated60_120m: number;
    coveragePct: number;
    zoneRankings: Array<{
      zone_id: number;
      zone_name: string;
      woredas_count: number;
      planned_target: number;
      vaccinated_0_59m: number;
      coverage_pct: number;
      reports_submitted: number;
      expected_reports: number;
    }>;
  };
  screen2VaccinationPerformance: {
    dailySeries: Array<{
      day_number: number;
      day_label: string;
      campaign_date: string;
      day_type: string;
      reports_submitted: number;
      vaccinated_0_59m: number;
      vaccinated_60_120m: number;
      cumulative_0_59m: number;
    }>;
    ageGroups: {
      age0_11m: number;
      age12_59m: number;
      age60_120m: number;
      vaccinatedBefore0_59m: number;
      notVaccinatedBefore0_59m: number;
    };
    topWoredas: Array<{ woreda_id: number; woreda_name: string; zone_name: string; planned_target: number; vaccinated_0_59m: number; coverage_pct: number }>;
    bottomWoredas: Array<{ woreda_id: number; woreda_name: string; zone_name: string; planned_target: number; vaccinated_0_59m: number; coverage_pct: number }>;
  };
  screen3VaccineManagement: {
    stocks: Array<{
      vaccine_type: string;
      opening: number;
      received: number;
      distributed: number;
      used: number;
      partially_used: number;
      returned_good: number;
      broken: number;
      damaged_vvm: number;
      lost: number;
      closing: number;
      avg_wastage_pct: number;
    }>;
    accountabilityAlerts: Array<{
      zone_name: string;
      woreda_name: string;
      day_label: string;
      vaccine_type: string;
      computed_wastage_rate_pct: number | null;
      vials_lost: number;
      vials_broken: number;
      discrepancy_flag: number;
      discrepancy_note: string | null;
    }>;
    wastageThresholdPct: number;
  };
  screen4SurveillanceAndSecurity: {
    surveillanceAlerts: Array<{
      id: number;
      alert_type: string;
      alert_count: number;
      reporting_date: string;
      status: string;
      zone_name: string;
      woreda_name: string;
    }>;
    securityBreakdown: Array<{
      accessibility_status: string;
      settlements_count: number;
      unreached_population: number;
    }>;
    inaccessibleAreas: Array<{
      id: number;
      settlement_name: string;
      woreda_name: string;
      zone_name: string;
      accessibility_status: string;
      unreached_population: number;
    }>;
  };
  screen5ReportingCompliance: {
    expectedReports: number;
    submittedReports: number;
    approvedReports: number;
    pendingReports: number;
    returnedReports: number;
    draftReports: number;
    lateReports: number;
    missingReports: number;
    completenessPct: number;
    approvalPct: number;
    teamsCompliance: {
      deployed: number;
      expected: number;
      reported: number;
      missing: number;
    };
    zoneCompliance: Array<{
      zone_id: number;
      zone_name: string;
      expected_reports: number;
      reports_submitted: number;
      approved_reports: number;
      missing_reports: number;
      completeness_pct: number;
    }>;
  };
}

const SCREEN_TITLES = [
  'SCREEN 1: REGIONAL OVERVIEW',
  'SCREEN 2: VACCINATION PERFORMANCE',
  'SCREEN 3: VACCINE MANAGEMENT',
  'SCREEN 4: SURVEILLANCE AND SECURITY',
  'SCREEN 5: REPORTING COMPLIANCE',
] as const;

export function CommandRoomPage({
  campaign,
  onExit,
}: {
  campaign: Campaign | null;
  onExit: () => void;
}) {
  const { branding, getLogoUrl } = useBranding();
  const containerRef = useRef<HTMLDivElement>(null);
  const [data, setData] = useState<CommandRoomData | null>(null);
  const [screenIndex, setScreenIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(15);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    if (!campaign) return;
    try {
      const res = await apiRequest<CommandRoomData>(`/admin/command-room?campaignId=${campaign.id}`);
      setData(res);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to refresh Command Room feed.');
    }
  }, [campaign]);

  useEffect(() => {
    loadData();
    const refreshId = window.setInterval(loadData, 30000);
    return () => window.clearInterval(refreshId);
  }, [loadData]);

  useEffect(() => {
    if (paused) return;
    const timer = window.setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          setScreenIndex((s) => (s + 1) % 5);
          return 15;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [paused]);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  async function toggleFullscreen() {
    try {
      if (!document.fullscreenElement && containerRef.current?.requestFullscreen) {
        await containerRef.current.requestFullscreen();
      } else if (document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen();
      }
    } catch {
      setIsFullscreen((v) => !v);
    }
  }

  function goScreen(nextIndex: number) {
    setScreenIndex(((nextIndex % 5) + 5) % 5);
    setSecondsLeft(15);
  }

  if (!campaign) return null;

  return (
    <div
      ref={containerRef}
      className={`${
        isFullscreen ? 'fixed inset-0 z-50 overflow-y-auto' : 'rounded-xl'
      } bg-slate-950 text-white min-h-[calc(100vh-2rem)] p-5 lg:p-8 flex flex-col gap-6 border border-[#485EA9]/40`}
    >
      {/* Command Room Top Control Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#485EA9]/40 pb-4">
        <div className="flex items-center gap-4">
          <img
            src={getLogoUrl('primary_logo')}
            alt={`${branding.organizationName} Logo`}
            className="h-12 w-12 object-contain shrink-0 bg-white rounded-md p-1"
          />
          <div>
            <div className="text-xs font-bold uppercase tracking-widest text-[#3A99CF]">
              {branding.organizationName.toUpperCase()} · EXECUTIVE POLIO COMMAND ROOM · {campaign.campaign_year} · {campaign.round_label || `ROUND ${campaign.round_number}`}
            </div>
            <h1 className="text-2xl lg:text-3xl font-bold text-white mt-0.5">
              {data?.meta.campaignName || campaign.name}
            </h1>
            <div className="text-sm text-slate-300 mt-1 flex flex-wrap gap-4 tabular-nums">
              <span>
                Reporting Day: <strong className="text-white">{data?.meta.currentCampaignDayLabel || 'Day 1'}</strong> ({data?.meta.currentDayType || 'REGULAR'})
              </span>
              <span>
                Reporting Date: <strong className="text-white">{data?.meta.currentReportingDate || campaign.start_date}</strong>
              </span>
              <span className="text-slate-400">
                Updated: {data ? new Date(data.meta.generatedAt).toLocaleTimeString() : 'Syncing...'}
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="px-3 py-1.5 rounded bg-slate-900 border border-[#3A99CF]/60 text-xs font-mono tabular-nums text-[#3A99CF]">
            {paused ? 'PAUSED' : `NEXT IN ${secondsLeft}s`}
          </div>
          <button
            type="button"
            onClick={() => goScreen(screenIndex - 1)}
            className="p-2 rounded bg-slate-900 border border-slate-700 hover:border-[#3A99CF]"
            aria-label="Previous screen"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setPaused((p) => !p)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded bg-slate-900 border border-slate-700 hover:border-[#3A99CF] text-xs font-medium"
          >
            {paused ? <Play className="h-3.5 w-3.5 text-[#3A99CF]" /> : <Pause className="h-3.5 w-3.5 text-[#D29441]" />}
            <span>{paused ? 'Resume' : 'Pause'}</span>
          </button>
          <button
            type="button"
            onClick={() => goScreen(screenIndex + 1)}
            className="p-2 rounded bg-slate-900 border border-slate-700 hover:border-[#3A99CF]"
            aria-label="Next screen"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={loadData}
            className="p-2 rounded bg-slate-900 border border-slate-700 hover:border-[#3A99CF]"
            aria-label="Refresh now"
          >
            <RefreshCw className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={toggleFullscreen}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded bg-[#485EA9] hover:bg-[#3A99CF] text-xs font-bold text-white transition-colors"
          >
            {isFullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
            <span>{isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}</span>
          </button>
          <button
            type="button"
            onClick={onExit}
            className="inline-flex items-center gap-1 px-3 py-2 rounded bg-slate-800 hover:bg-slate-700 text-xs"
          >
            <X className="h-3.5 w-3.5" />
            <span>Close</span>
          </button>
        </div>
      </div>

      {/* Screen Switcher Tabs */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
        {SCREEN_TITLES.map((title, idx) => (
          <button
            key={title}
            type="button"
            onClick={() => goScreen(idx)}
            className={`px-3 py-2.5 rounded text-left text-xs font-bold border transition-colors ${
              screenIndex === idx
                ? 'bg-[#485EA9] border-[#3A99CF] text-white'
                : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
            }`}
          >
            {title}
          </button>
        ))}
      </div>

      {/* Warning Indicators Banner */}
      {data && data.meta.warnings.length > 0 && (
        <div className="bg-[#D29441]/15 border border-[#D29441]/60 rounded-lg px-4 py-3 flex items-start gap-3 text-xs text-white">
          <AlertTriangle className="h-4 w-4 shrink-0 text-[#D29441] mt-0.5" />
          <div className="flex flex-wrap gap-x-6 gap-y-1">
            {data.meta.warnings.map((w, idx) => (
              <span key={idx}>• {w}</span>
            ))}
          </div>
        </div>
      )}

      {error && <div className="p-3 bg-[#D29441]/20 border border-[#D29441] rounded text-xs text-white">{error}</div>}

      {/* Active Screen Viewport */}
      {data && (
        <div className="flex-1">
          {screenIndex === 0 && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-slate-900 border border-[#485EA9]/40 rounded-xl p-5">
                  <div className="text-xs text-slate-400 uppercase">Total Planned Target</div>
                  <div className="mt-2 text-3xl lg:text-4xl font-bold tabular-nums text-white">
                    {data.screen1RegionalOverview.totalPlannedTarget.toLocaleString()}
                  </div>
                  <div className="mt-1 text-xs text-slate-400">{data.screen1RegionalOverview.totalWoredas} Woredas &amp; Towns</div>
                </div>
                <div className="bg-slate-900 border border-[#485EA9]/40 rounded-xl p-5">
                  <div className="text-xs text-slate-400 uppercase">Vaccinated (0–59m)</div>
                  <div className="mt-2 text-3xl lg:text-4xl font-bold tabular-nums text-[#3A99CF]">
                    {data.screen1RegionalOverview.totalVaccinated0_59m.toLocaleString()}
                  </div>
                  <div className="mt-1 text-xs text-slate-400">Primary Target Cohort</div>
                </div>
                <div className="bg-slate-900 border border-[#485EA9]/40 rounded-xl p-5">
                  <div className="text-xs text-slate-400 uppercase">Regional Coverage</div>
                  <div className="mt-2 text-3xl lg:text-4xl font-bold tabular-nums text-white">
                    {data.screen1RegionalOverview.coveragePct}%
                  </div>
                  <div className="mt-1 text-xs text-slate-400">0–59m vs Planned Target</div>
                </div>
                <div className="bg-slate-900 border border-[#485EA9]/40 rounded-xl p-5">
                  <div className="text-xs text-slate-400 uppercase">Vaccinated (60–120m)</div>
                  <div className="mt-2 text-3xl lg:text-4xl font-bold tabular-nums text-[#D29441]">
                    {data.screen1RegionalOverview.totalVaccinated60_120m.toLocaleString()}
                  </div>
                  <div className="mt-1 text-xs text-slate-400">Older Child Cohort</div>
                </div>
              </div>

              <div className="bg-slate-900 border border-[#485EA9]/40 rounded-xl p-5">
                <h2 className="text-base font-bold text-white mb-4">Zone Performance Rankings</h2>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 max-h-[420px] overflow-y-auto">
                  {data.screen1RegionalOverview.zoneRankings.map((z, idx) => (
                    <div key={z.zone_id} className="p-3 bg-slate-950 border border-slate-800 rounded-lg text-xs">
                      <div className="flex justify-between font-bold text-white">
                        <span>#{idx + 1} {z.zone_name}</span>
                        <span className="font-mono text-[#3A99CF] tabular-nums">{z.coverage_pct}%</span>
                      </div>
                      <svg className="w-full h-2 mt-2 rounded bg-slate-800" viewBox="0 0 100 4" preserveAspectRatio="none">
                        <rect x="0" y="0" width={Math.min(100, Math.max(0, z.coverage_pct))} height="4" fill="#3A99CF" />
                      </svg>
                      <div className="mt-1.5 flex justify-between text-slate-400 tabular-nums">
                        <span>{z.vaccinated_0_59m.toLocaleString()} / {z.planned_target.toLocaleString()}</span>
                        <span>Rpts: {z.reports_submitted}/{z.expected_reports}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {screenIndex === 1 && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="bg-slate-900 border border-[#485EA9]/40 rounded-xl p-5 space-y-4">
                <h2 className="text-base font-bold text-white">Daily &amp; Cumulative Vaccination Trajectory</h2>
                <div className="space-y-3">
                  {data.screen2VaccinationPerformance.dailySeries.map((d) => {
                    const maxCum = Math.max(1, ...data.screen2VaccinationPerformance.dailySeries.map((x) => x.cumulative_0_59m));
                    const pct = Math.round((d.cumulative_0_59m / maxCum) * 100);
                    return (
                      <div key={d.day_number} className="space-y-1 text-xs">
                        <div className="flex justify-between">
                          <span className="font-bold text-white">{d.day_label} ({d.campaign_date})</span>
                          <span className="font-mono tabular-nums text-[#3A99CF]">
                            Daily +{d.vaccinated_0_59m.toLocaleString()} · Cum {d.cumulative_0_59m.toLocaleString()}
                          </span>
                        </div>
                        <svg className="w-full h-3 rounded bg-slate-800" viewBox="0 0 100 6" preserveAspectRatio="none">
                          <rect x="0" y="0" width={d.cumulative_0_59m > 0 ? Math.max(pct, 2) : 0} height="6" fill="#485EA9" />
                        </svg>
                      </div>
                    );
                  })}
                </div>

                <div className="pt-4 border-t border-slate-800 grid grid-cols-3 gap-3 text-center">
                  <div className="p-3 bg-slate-950 rounded border border-slate-800">
                    <div className="text-[11px] text-slate-400">0–11 Months</div>
                    <div className="text-xl font-bold text-white tabular-nums mt-1">
                      {data.screen2VaccinationPerformance.ageGroups.age0_11m.toLocaleString()}
                    </div>
                  </div>
                  <div className="p-3 bg-slate-950 rounded border border-slate-800">
                    <div className="text-[11px] text-slate-400">12–59 Months</div>
                    <div className="text-xl font-bold text-[#3A99CF] tabular-nums mt-1">
                      {data.screen2VaccinationPerformance.ageGroups.age12_59m.toLocaleString()}
                    </div>
                  </div>
                  <div className="p-3 bg-slate-950 rounded border border-slate-800">
                    <div className="text-[11px] text-slate-400">60–120 Months</div>
                    <div className="text-xl font-bold text-[#D29441] tabular-nums mt-1">
                      {data.screen2VaccinationPerformance.ageGroups.age60_120m.toLocaleString()}
                    </div>
                  </div>
                </div>
              </div>

              <div className="bg-slate-900 border border-[#485EA9]/40 rounded-xl p-5 space-y-4">
                <h2 className="text-base font-bold text-white">Top &amp; Lagging Woredas (0–59m Coverage)</h2>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                  <div>
                    <div className="text-[#3A99CF] font-bold mb-2">Highest Coverage Woredas</div>
                    <div className="space-y-1.5">
                      {data.screen2VaccinationPerformance.topWoredas.map((w) => (
                        <div key={w.woreda_id} className="p-2 bg-slate-950 rounded border border-slate-800 flex justify-between">
                          <span className="truncate pr-2">{w.woreda_name} ({w.zone_name})</span>
                          <span className="font-mono text-[#3A99CF] tabular-nums">{w.coverage_pct}%</span>
                        </div>
                      ))}
                    </div>
                  </div>
                  <div>
                    <div className="text-[#D29441] font-bold mb-2">Lowest Coverage Woredas</div>
                    <div className="space-y-1.5">
                      {data.screen2VaccinationPerformance.bottomWoredas.map((w) => (
                        <div key={w.woreda_id} className="p-2 bg-slate-950 rounded border border-slate-800 flex justify-between">
                          <span className="truncate pr-2">{w.woreda_name} ({w.zone_name})</span>
                          <span className="font-mono text-[#D29441] tabular-nums">{w.coverage_pct}%</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {screenIndex === 2 && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {['nOPV2', 'bOPV'].map((vt) => {
                  const s = data.screen3VaccineManagement.stocks.find((x) => x.vaccine_type === vt);
                  return (
                    <div key={vt} className="bg-slate-900 border border-[#485EA9]/40 rounded-xl p-5">
                      <div className="flex justify-between items-center pb-3 border-b border-slate-800">
                        <h2 className="text-lg font-bold text-white">{vt} Stock &amp; Accountability</h2>
                        <span className="text-xs font-mono text-[#D29441] tabular-nums">
                          Avg Wastage: {s?.avg_wastage_pct != null ? Number(s.avg_wastage_pct).toFixed(1) : '0.0'}% (Limit {data.screen3VaccineManagement.wastageThresholdPct}%)
                        </span>
                      </div>
                      <div className="grid grid-cols-3 sm:grid-cols-5 gap-3 mt-4 text-xs tabular-nums">
                        <div><div className="text-slate-400">Opening</div><div className="text-lg font-bold">{Number(s?.opening || 0).toLocaleString()}</div></div>
                        <div><div className="text-slate-400">Received</div><div className="text-lg font-bold">{Number(s?.received || 0).toLocaleString()}</div></div>
                        <div><div className="text-slate-400">Used</div><div className="text-lg font-bold text-[#3A99CF]">{Number(s?.used || 0).toLocaleString()}</div></div>
                        <div><div className="text-slate-400">Lost/Brk</div><div className="text-lg font-bold text-[#D29441]">{Number((s?.lost || 0) + (s?.broken || 0)).toLocaleString()}</div></div>
                        <div><div className="text-slate-400">Closing</div><div className="text-lg font-bold text-white">{Number(s?.closing || 0).toLocaleString()}</div></div>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="bg-slate-900 border border-[#485EA9]/40 rounded-xl p-5">
                <h2 className="text-base font-bold text-white mb-3">Vaccine Accountability &amp; High-Wastage Alerts</h2>
                {data.screen3VaccineManagement.accountabilityAlerts.length === 0 ? (
                  <div className="text-xs text-slate-400">No vaccine accountability discrepancies or wastage threshold breaches logged.</div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-800 text-slate-400">
                          <th className="py-2 px-3">Zone / Woreda</th>
                          <th className="py-2 px-3">Day</th>
                          <th className="py-2 px-3">Vaccine</th>
                          <th className="py-2 px-3 text-right">Wastage %</th>
                          <th className="py-2 px-3 text-right">Lost / Broken</th>
                          <th className="py-2 px-3">Note</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800">
                        {data.screen3VaccineManagement.accountabilityAlerts.map((a, idx) => (
                          <tr key={idx}>
                            <td className="py-2 px-3 font-medium text-white">{a.zone_name} / {a.woreda_name}</td>
                            <td className="py-2 px-3">{a.day_label}</td>
                            <td className="py-2 px-3 font-mono">{a.vaccine_type}</td>
                            <td className="py-2 px-3 text-right font-mono text-[#D29441]">{a.computed_wastage_rate_pct ?? 0}%</td>
                            <td className="py-2 px-3 text-right font-mono text-[#D29441]">{a.vials_lost} / {a.vials_broken}</td>
                            <td className="py-2 px-3 text-slate-300">{a.discrepancy_note || 'Threshold exceeded'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {screenIndex === 3 && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="bg-slate-900 border border-[#485EA9]/40 rounded-xl p-5 space-y-4">
                <h2 className="text-base font-bold text-white">AFP &amp; AEFI Surveillance Alerts</h2>
                {data.screen4SurveillanceAndSecurity.surveillanceAlerts.length === 0 ? (
                  <div className="text-xs text-slate-400">No AFP or AEFI alerts currently logged.</div>
                ) : (
                  <div className="space-y-2 max-h-[380px] overflow-y-auto text-xs">
                    {data.screen4SurveillanceAndSecurity.surveillanceAlerts.map((sa) => (
                      <div key={sa.id} className="p-3 bg-slate-950 border border-slate-800 rounded flex justify-between items-center">
                        <div>
                          <div className="font-bold text-white">
                            [{sa.alert_type}] {sa.woreda_name}, {sa.zone_name}
                          </div>
                          <div className="text-slate-400">Reported {sa.reporting_date} · Count: {sa.alert_count}</div>
                        </div>
                        <span className={`px-2 py-1 rounded font-mono ${sa.status === 'OPEN' ? 'bg-[#D29441] text-white' : 'bg-[#485EA9] text-white'}`}>
                          {sa.status}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="bg-slate-900 border border-[#485EA9]/40 rounded-xl p-5 space-y-4">
                <h2 className="text-base font-bold text-white">Security-Affected &amp; Inaccessible Settlements</h2>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs tabular-nums">
                  {data.screen4SurveillanceAndSecurity.securityBreakdown.map((sb) => (
                    <div key={sb.accessibility_status} className="p-3 bg-slate-950 border border-slate-800 rounded">
                      <div className="text-slate-400 truncate">{sb.accessibility_status.replace(/_/g, ' ')}</div>
                      <div className="text-xl font-bold text-white mt-1">{Number(sb.settlements_count).toLocaleString()}</div>
                      <div className="text-[11px] text-[#D29441]">Unreached: {Number(sb.unreached_population).toLocaleString()}</div>
                    </div>
                  ))}
                </div>
                <div className="text-xs text-slate-300 font-bold pt-2">Highest Priority Inaccessible / Partial Settlements</div>
                <div className="space-y-1.5 max-h-[220px] overflow-y-auto text-xs">
                  {data.screen4SurveillanceAndSecurity.inaccessibleAreas.map((ia) => (
                    <div key={ia.id} className="p-2.5 bg-slate-950 border border-slate-800 rounded flex justify-between">
                      <span>{ia.settlement_name} ({ia.woreda_name}, {ia.zone_name})</span>
                      <span className="font-mono text-[#D29441] tabular-nums">{ia.unreached_population.toLocaleString()} unreached</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {screenIndex === 4 && (
            <div className="space-y-6">
              <div className="grid grid-cols-2 md:grid-cols-6 gap-4">
                {[
                  { label: 'Expected Reports', val: data.screen5ReportingCompliance.expectedReports, cls: 'text-white' },
                  { label: 'Submitted', val: data.screen5ReportingCompliance.submittedReports, cls: 'text-[#3A99CF]' },
                  { label: 'Approved', val: data.screen5ReportingCompliance.approvedReports, cls: 'text-white' },
                  { label: 'Pending Review', val: data.screen5ReportingCompliance.pendingReports, cls: 'text-[#D29441]' },
                  { label: 'Late Reports', val: data.screen5ReportingCompliance.lateReports, cls: 'text-[#D29441]' },
                  { label: 'Missing Reports', val: data.screen5ReportingCompliance.missingReports, cls: 'text-[#D29441]' },
                ].map((card) => (
                  <div key={card.label} className="bg-slate-900 border border-[#485EA9]/40 rounded-xl p-4">
                    <div className="text-[11px] text-slate-400 uppercase">{card.label}</div>
                    <div className={`text-2xl lg:text-3xl font-bold tabular-nums mt-1 ${card.cls}`}>{card.val.toLocaleString()}</div>
                  </div>
                ))}
              </div>

              <div className="bg-slate-900 border border-[#485EA9]/40 rounded-xl p-5">
                <div className="flex flex-wrap justify-between items-center gap-3 mb-4">
                  <h2 className="text-base font-bold text-white">Zone Reporting Completeness Matrix</h2>
                  <div className="text-xs text-slate-300 tabular-nums">
                    Teams Reported: {data.screen5ReportingCompliance.teamsCompliance.reported.toLocaleString()} / {data.screen5ReportingCompliance.teamsCompliance.expected.toLocaleString()} (Missing: {data.screen5ReportingCompliance.teamsCompliance.missing.toLocaleString()})
                  </div>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 max-h-[360px] overflow-y-auto text-xs">
                  {data.screen5ReportingCompliance.zoneCompliance.map((zc) => (
                    <div key={zc.zone_id} className="p-3 bg-slate-950 border border-slate-800 rounded flex justify-between items-center">
                      <div>
                        <div className="font-bold text-white">{zc.zone_name}</div>
                        <div className="text-slate-400 tabular-nums">
                          Sub: {zc.reports_submitted}/{zc.expected_reports} · Appr: {zc.approved_reports} · Miss: {zc.missing_reports}
                        </div>
                      </div>
                      <span className={`font-mono font-bold tabular-nums ${zc.completeness_pct >= 80 ? 'text-[#3A99CF]' : 'text-[#D29441]'}`}>
                        {zc.completeness_pct}%
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      <footer className="border-t border-[#485EA9]/40 pt-3 flex items-center justify-between text-xs text-slate-400">
        <span>{branding.footerText}</span>
        {branding.copyrightText && <span>{branding.copyrightText}</span>}
      </footer>
    </div>
  );
}
