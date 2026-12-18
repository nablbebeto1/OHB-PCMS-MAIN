import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Layers, Monitor, Network } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiRequest, ApiError, downloadProtectedFile } from '../lib/api.ts';
import type { Campaign, RegionItem, WoredaItem, ZoneItem } from '../types/pcms.ts';

interface VaccineSummary {
  vaccineType: string;
  vialsOpening: number;
  vialsReceived: number;
  vialsDistributed: number;
  vialsUsed: number;
  vialsPartiallyUsed: number;
  vialsReturnedGood: number;
  vialsBroken: number;
  vialsDamagedVvm: number;
  vialsLost: number;
  vialsClosing: number;
  avgWastagePct: number;
  discrepancyCount: number;
  highWastageCount: number;
}

interface StructureMeta {
  code: 'OLD' | 'NEW';
  structureCode: 'OLD_OROMIA' | 'NEW_OROMIA';
  name: string;
  version?: string;
  sourceChecksum?: string | null;
  totalUnits: number;
  zonesCount: number;
  administrationsCount: number;
  mappedUnitsCount: number;
  unmappedUnitsCount: number;
}

interface NewHierarchyUnit {
  id: number;
  zone_town_city: string;
  administration: string;
  administration_full_name: string;
  woreda_name: string;
  mapping_status: string;
  old_woreda_id: number | null;
}

interface DashboardData {
  structureMeta?: StructureMeta;
  campaignMeta: {
    currentDayNumber: number;
    currentDayLabel: string;
    currentReportingDate: string;
    elapsedDaysCount: number;
  };
  kpis: {
    totalWoredas: number;
    totalPlannedTarget: number;
    dailyTarget: number;
    totalReports: number;
    approvedReports: number;
    pendingReviewReports: number;
    returnedReports: number;
    draftReports: number;
    lateReports: number;
    expectedReports: number;
    missingReports: number;
    completenessPct: number;
    approvalPct: number;
    totalVaccinated0_59m: number;
    totalVaccinated60_120m: number;
    overallCoveragePct: number;
    dailyVaccinated0_59m: number;
    dailyVaccinated60_120m: number;
    dailyCoveragePct: number;
    ageGroups: {
      age0_11m: { vaccinatedBefore: number; notVaccinatedBefore: number; total: number };
      age12_59m: { vaccinatedBefore: number; notVaccinatedBefore: number; total: number };
      age60_120m: { vaccinatedBefore: number; notVaccinatedBefore: number; total: number };
      vaccinatedBeforeTotal: number;
      notVaccinatedBeforeTotal: number;
    };
    vaccines: {
      nopv2: VaccineSummary;
      bopv: VaccineSummary;
    };
    surveillance: {
      afpTotal: number;
      afpOpen: number;
      aefiTotal: number;
      aefiOpen: number;
    };
    zeroDose: { identified: number; linked: number; vaccinated: number };
    underVaccinated: { identified: number; linked: number; vaccinated: number };
    teams: { deployed: number; expectedToReport: number; reported: number; missingReports: number };
    socialMobilization: { householdsVisited: number; groupDiscussions: number; homeIpc: number };
    security: {
      totalSettlements: number;
      accessible: number;
      partiallyAccessible: number;
      inaccessible: number;
      accessRestored: number;
      underAssessment: number;
      unreachedPopulation: number;
    };
  };
  dailyTrend: Array<{
    campaign_day_id: number;
    day_number: number;
    day_label: string;
    campaign_date: string;
    day_type: string;
    reports_submitted: number;
    approved_reports: number;
    vaccinated_0_59m: number;
    vaccinated_60_120m: number;
    cumulative_0_59m: number;
    daily_target: number;
    daily_coverage_pct: number;
    cumulative_coverage_pct: number;
  }>;
  zonePerformance: Array<{
    zone_id: number;
    zone_name: string;
    zone_town_city?: string;
    administration?: string;
    administration_full_name?: string;
    woredas_count: number;
    mapped_woredas_count?: number;
    unmapped_woredas_count?: number;
    planned_target: number;
    reports_submitted: number;
    approved_reports: number;
    vaccinated_0_59m: number;
    vaccinated_60_120m: number;
  }>;
}

interface AnnualRoundStats {
  campaignId: number;
  code: string;
  name: string;
  roundNumber: number;
  roundLabel: string;
  status: string;
  isActive: boolean;
  startDate: string;
  endDate: string;
  totalWoredas: number;
  plannedTarget: number;
  vaccinated0_11m: number;
  vaccinated12_59m: number;
  vaccinated0_59m: number;
  vaccinated60_120m: number;
  coveragePct: number;
  expectedReports: number;
  submittedReports: number;
  approvedReports: number;
  completenessPct: number;
  nopv2UsedVials: number;
  nopv2WastagePct: number;
  bopvUsedVials: number;
  bopvWastagePct: number;
  afpTotal: number;
  aefiTotal: number;
  zeroDoseVaccinated: number;
  householdsVisited: number;
  inaccessibleSettlements: number;
  unreachedPopulation: number;
}

interface AnnualOverviewPayload {
  structureMeta?: StructureMeta;
  year: number;
  round1: AnnualRoundStats | null;
  round2: AnnualRoundStats | null;
  combined: {
    totalTargetSum: number;
    maxRoundTarget: number;
    totalDoses0_59m: number;
    totalDoses60_120m: number;
    combinedCoveragePct: number;
    expectedReports: number;
    submittedReports: number;
    approvedReports: number;
    completenessPct: number;
    nopv2UsedVials: number;
    bopvUsedVials: number;
    afpTotal: number;
    aefiTotal: number;
    zeroDoseVaccinated: number;
    householdsVisited: number;
  };
  zoneComparison: Array<{
    zoneId: number;
    zoneName: string;
    r1Target: number;
    r1Vaccinated0_59m: number;
    r1CoveragePct: number;
    r2Target: number;
    r2Vaccinated0_59m: number;
    r2CoveragePct: number;
    combinedTarget: number;
    combinedVaccinated0_59m: number;
  }>;
}

export function DashboardPage({
  campaign,
  rounds = [],
  onSelectCampaign,
  regions,
  zones,
  woredas,
  onOpenCommandRoom,
}: {
  campaign: Campaign | null;
  rounds?: Campaign[];
  onSelectCampaign?: (campaignId: number) => void;
  regions: RegionItem[];
  zones: ZoneItem[];
  woredas: WoredaItem[];
  onOpenCommandRoom?: () => void;
}) {
  const { t, hasPermission } = useAuth();
  const [structureType, setStructureType] = useState<'OLD' | 'NEW'>(() => {
    try {
      return localStorage.getItem('ohb_admin_structure_perspective') === 'NEW' ? 'NEW' : 'OLD';
    } catch {
      return 'OLD';
    }
  });
  const structureUserInteractedRef = useRef(false);
  const [viewMode, setViewMode] = useState<'round' | 'annual'>('round');
  const [regionId, setRegionId] = useState<string>('');
  const [zoneId, setZoneId] = useState<string>('');
  const [woredaId, setWoredaId] = useState<string>('');
  const [zoneTownCity, setZoneTownCity] = useState<string>('');
  const [administration, setAdministration] = useState<string>('');
  const [newUnitId, setNewUnitId] = useState<string>('');
  const [newHierarchyUnits, setNewHierarchyUnits] = useState<NewHierarchyUnit[]>([]);
  const [campaignDayId, setCampaignDayId] = useState<string>('');
  const [comparisonMode, setComparisonMode] = useState<'cumulative' | 'daily'>('cumulative');

  const [data, setData] = useState<DashboardData | null>(null);
  const [annualData, setAnnualData] = useState<AnnualOverviewPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    apiRequest<{ units: NewHierarchyUnit[] }>('/admin-structures/NEW/hierarchy')
      .then((res) => {
        if (active) setNewHierarchyUnits(res.units || []);
      })
      .catch(() => undefined);

    apiRequest<{ perspective: 'OLD' | 'NEW'; updatedAt?: string | null }>('/admin-structures/perspective')
      .then((res) => {
        if (!active || structureUserInteractedRef.current) return;
        const srv = res.perspective === 'NEW' ? 'NEW' : 'OLD';
        let localTs = 0;
        let hasLocal = false;
        try {
          hasLocal = Boolean(localStorage.getItem('ohb_admin_structure_perspective'));
          localTs = Number(localStorage.getItem('ohb_admin_structure_perspective_ts') || '0');
        } catch {
          hasLocal = false;
        }
        const srvTs = res.updatedAt ? Date.parse(res.updatedAt) : 0;
        if (!hasLocal || (srvTs && srvTs > localTs)) {
          setStructureType(srv);
          try {
            localStorage.setItem('ohb_admin_structure_perspective', srv);
            if (srvTs) localStorage.setItem('ohb_admin_structure_perspective_ts', String(srvTs));
          } catch {
            // ignore storage errors
          }
        }
      })
      .catch(() => undefined);

    return () => {
      active = false;
    };
  }, []);

  function handlePerspectiveChange(next: 'OLD' | 'NEW') {
    structureUserInteractedRef.current = true;
    setStructureType(next);
    if (next === 'NEW') {
      setRegionId('');
      setZoneId('');
      setWoredaId('');
    } else {
      setZoneTownCity('');
      setAdministration('');
      setNewUnitId('');
    }
    try {
      localStorage.setItem('ohb_admin_structure_perspective', next);
      localStorage.setItem('ohb_admin_structure_perspective_ts', String(Date.now()));
    } catch {
      // ignore storage errors
    }
    apiRequest('/admin-structures/perspective', {
      method: 'PUT',
      body: JSON.stringify({ perspective: next }),
    }).catch(() => undefined);
  }

  const filteredZones = useMemo(
    () => (regionId ? zones.filter((z) => String(z.region_id) === regionId) : zones),
    [zones, regionId]
  );

  const filteredWoredas = useMemo(
    () => (zoneId ? woredas.filter((w) => String(w.zone_id) === zoneId) : woredas),
    [woredas, zoneId]
  );

  const newZoneTownCities = useMemo(
    () => Array.from(new Set(newHierarchyUnits.map((u) => u.zone_town_city))),
    [newHierarchyUnits]
  );

  const newAdministrations = useMemo(() => {
    const scoped = zoneTownCity
      ? newHierarchyUnits.filter((u) => u.zone_town_city === zoneTownCity)
      : newHierarchyUnits;
    return Array.from(
      new Map(scoped.map((u) => [u.administration, u.administration_full_name])).entries()
    );
  }, [newHierarchyUnits, zoneTownCity]);

  const filteredNewWoredas = useMemo(() => {
    return newHierarchyUnits.filter((u) => {
      if (zoneTownCity && u.zone_town_city !== zoneTownCity) return false;
      if (administration && u.administration !== administration) return false;
      return true;
    });
  }, [newHierarchyUnits, zoneTownCity, administration]);

  useEffect(() => {
    setCampaignDayId('');
  }, [campaign?.id]);

  useEffect(() => {
    if (!campaign) return;
    let active = true;
    setLoading(true);
    setError(null);

    if (viewMode === 'annual') {
      const qs = new URLSearchParams({
        year: String(campaign.campaign_year),
        structure: structureType,
      });
      if (structureType === 'OLD') {
        if (regionId) qs.set('regionId', regionId);
        if (zoneId) qs.set('zoneId', zoneId);
        if (woredaId) qs.set('woredaId', woredaId);
      } else {
        if (zoneTownCity) qs.set('zoneTownCity', zoneTownCity);
        if (administration) qs.set('administration', administration);
        if (newUnitId) qs.set('newUnitId', newUnitId);
      }

      apiRequest<AnnualOverviewPayload>(`/admin/annual-overview?${qs.toString()}`)
        .then((res) => {
          if (active) setAnnualData(res);
        })
        .catch((err) => {
          if (active) setError(err instanceof ApiError ? err.message : 'Failed to load combined annual overview.');
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    } else {
      const qs = new URLSearchParams({
        campaignId: String(campaign.id),
        structure: structureType,
      });
      if (structureType === 'OLD') {
        if (regionId) qs.set('regionId', regionId);
        if (zoneId) qs.set('zoneId', zoneId);
        if (woredaId) qs.set('woredaId', woredaId);
      } else {
        if (zoneTownCity) qs.set('zoneTownCity', zoneTownCity);
        if (administration) qs.set('administration', administration);
        if (newUnitId) qs.set('newUnitId', newUnitId);
      }
      if (campaignDayId) qs.set('campaignDayId', campaignDayId);

      apiRequest<DashboardData>(`/admin/dashboard?${qs.toString()}`)
        .then((res) => {
          if (active) setData(res);
        })
        .catch((err) => {
          if (active) setError(err instanceof ApiError ? err.message : 'Failed to load dashboard.');
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }

    return () => {
      active = false;
    };
  }, [campaign, viewMode, structureType, regionId, zoneId, woredaId, zoneTownCity, administration, newUnitId, campaignDayId]);

  async function handleExport(fmt: 'xlsx' | 'csv' | 'pdf') {
    if (!campaign) return;
    setExporting(fmt);
    try {
      const reportType = viewMode === 'annual' ? 'annual_overview' : 'campaign_cumulative';
      const qs = new URLSearchParams({
        campaignId: String(campaign.id),
        year: String(campaign.campaign_year),
        format: fmt,
        reportType,
      });
      if (zoneId) qs.set('zoneId', zoneId);
      if (woredaId) qs.set('woredaId', woredaId);
      await downloadProtectedFile(
        `/imports/export?${qs.toString()}`,
        `ohb_pcms_${campaign.campaign_year}_${viewMode === 'annual' ? 'annual_overview' : campaign.code}.${fmt}`
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Export failed.');
    } finally {
      setExporting(null);
    }
  }

  if (loading && !data && !annualData) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 bg-white border border-slate-200 rounded-lg animate-pulse" />
          ))}
        </div>
        <div className="h-64 bg-white border border-slate-200 rounded-lg animate-pulse" />
      </div>
    );
  }

  if (error) {
    return <div className="p-4 bg-[#D29441]/10 border border-[#D29441] rounded-lg text-sm text-slate-900">{error}</div>;
  }

  if (!campaign) return null;

  return (
    <div className="space-y-6">
      {/* Header + View Switcher + Actions */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-[#485EA9]">{t('dashboard')}</h2>
          <p className="text-xs text-slate-600 mt-0.5 flex flex-wrap items-center gap-1.5">
            {viewMode === 'annual' ? (
              <span>
                <strong className="text-slate-900">{campaign.campaign_year} Combined Annual Overview</strong> · Round 1 + Round 2 Aggregate Performance
              </span>
            ) : (
              <span>
                <strong className="text-slate-900">{campaign.campaign_year} · {campaign.round_label || `Round ${campaign.round_number}`}</strong> · {campaign.name}
                {data && (
                  <>
                    {' '}· Current Day: {data.campaignMeta.currentDayLabel} ({data.campaignMeta.currentReportingDate})
                  </>
                )}
              </span>
            )}
            {loading && (data || annualData) && (
              <span className="inline-flex items-center px-2 py-0.5 rounded bg-[#3A99CF]/15 text-[#485EA9] text-[11px] font-bold">
                Updating view…
              </span>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Dashboard campaign round and overview switcher"
            className="inline-flex flex-wrap border border-slate-300 rounded overflow-hidden bg-white text-xs"
          >
            {(rounds.length > 0 ? rounds : [campaign]).map((r) => {
              const isRoundSelected = viewMode === 'round' && Number(r.id) === Number(campaign.id);
              const inactive = r.round_is_active === false;
              return (
                <button
                  key={r.id}
                  type="button"
                  aria-pressed={isRoundSelected}
                  onClick={() => {
                    setViewMode('round');
                    setCampaignDayId('');
                    if (onSelectCampaign && Number(r.id) !== Number(campaign.id)) {
                      onSelectCampaign(Number(r.id));
                    }
                  }}
                  className={`px-3 py-1.5 font-bold transition-colors border-r border-slate-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3A99CF] focus-visible:ring-inset ${
                    isRoundSelected
                      ? 'bg-[#485EA9] text-white shadow-inner'
                      : 'text-slate-700 hover:bg-[#F5F7FA] hover:text-[#485EA9]'
                  }`}
                >
                  <span>{r.round_label || `Round ${r.round_number}`}</span>
                  {inactive && <span className="ml-1 text-[10px] opacity-80">(Inactive)</span>}
                </button>
              );
            })}
            <button
              type="button"
              aria-pressed={viewMode === 'annual'}
              onClick={() => setViewMode('annual')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 font-bold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3A99CF] focus-visible:ring-inset ${
                viewMode === 'annual' ? 'bg-[#3A99CF] text-white shadow-inner' : 'text-slate-700 hover:bg-[#F5F7FA] hover:text-[#485EA9]'
              }`}
            >
              <Layers className="h-3.5 w-3.5" />
              <span>{t('annualOverview')} ({campaign.campaign_year})</span>
            </button>
          </div>

          {onOpenCommandRoom && (
            <button
              type="button"
              onClick={onOpenCommandRoom}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold bg-[#485EA9] hover:bg-[#3A99CF] rounded text-white whitespace-nowrap transition-colors"
            >
              <Monitor className="h-3.5 w-3.5" />
              <span>Launch 5-Screen Command Room</span>
            </button>
          )}
          {hasPermission('import_export:export') && (
            <>
              <button
                type="button"
                onClick={() => handleExport('xlsx')}
                disabled={exporting !== null}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 rounded hover:border-[#3A99CF] text-slate-700 whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5 text-[#3A99CF]" />
                <span>{exporting === 'xlsx' ? 'Exporting...' : t('exportXlsx')}</span>
              </button>
              <button
                type="button"
                onClick={() => handleExport('csv')}
                disabled={exporting !== null}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 rounded hover:border-[#3A99CF] text-slate-700 whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5 text-[#3A99CF]" />
                <span>{exporting === 'csv' ? 'Exporting...' : t('exportCsv')}</span>
              </button>
              <button
                type="button"
                onClick={() => handleExport('pdf')}
                disabled={exporting !== null}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold bg-[#3A99CF] hover:bg-[#485EA9] rounded text-white whitespace-nowrap transition-colors"
              >
                <Download className="h-3.5 w-3.5" />
                <span>{exporting === 'pdf' ? 'Exporting...' : t('exportPdf')}</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Administrative Structure Selector (New vs Old Oromia Administrative Structure) */}
      <div className="bg-white border border-slate-200 rounded-lg p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex items-center gap-2.5">
          <Network className="h-4 w-4 text-[#485EA9] shrink-0" />
          <div>
            <div className="font-bold text-slate-900">Administrative Structure Perspective</div>
            <div className="text-[11px] text-slate-500">
              {structureType === 'NEW'
                ? 'Showing New Oromia Administrative Structure (Zone / Town / City → Administration → Woreda). Uses only verified mappings.'
                : 'Showing Old Oromia Administrative Structure (preserved historical reporting hierarchy).'}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Administrative structure perspective switcher"
            className="inline-flex border border-slate-300 rounded overflow-hidden bg-white"
          >
            <button
              type="button"
              aria-pressed={structureType === 'NEW'}
              onClick={() => handlePerspectiveChange('NEW')}
              className={`px-3 py-1.5 font-bold transition-colors cursor-pointer ${
                structureType === 'NEW' ? 'bg-[#3A99CF] text-white' : 'text-slate-700 hover:bg-[#F5F7FA]'
              }`}
            >
              New Oromia Administrative Structure
            </button>
            <button
              type="button"
              aria-pressed={structureType === 'OLD'}
              onClick={() => handlePerspectiveChange('OLD')}
              className={`px-3 py-1.5 font-bold transition-colors cursor-pointer ${
                structureType === 'OLD' ? 'bg-[#485EA9] text-white' : 'text-slate-700 hover:bg-[#F5F7FA]'
              }`}
            >
              Old Oromia Administrative Structure
            </button>
          </div>
          {(viewMode === 'annual' ? annualData?.structureMeta : data?.structureMeta) && (() => {
            const metaInfo = (viewMode === 'annual' ? annualData?.structureMeta : data?.structureMeta)!;
            return (
              <span
                className="px-2.5 py-1 rounded bg-[#F5F7FA] border border-slate-200 font-mono text-[11px] text-slate-700 tabular-nums"
                title={metaInfo.sourceChecksum ? `Checksum SHA-256: ${metaInfo.sourceChecksum}` : undefined}
              >
                {metaInfo.version ? `${metaInfo.version} · ` : ''}
                {metaInfo.zonesCount} Groupings · {metaInfo.totalUnits} Units
                {metaInfo.code === 'NEW' ? ` · ${metaInfo.mappedUnitsCount} Mapped` : ''}
                {metaInfo.sourceChecksum ? ` · #${metaInfo.sourceChecksum.slice(0, 8)}` : ''}
              </span>
            );
          })()}
        </div>
      </div>

      {structureType === 'NEW' &&
        (viewMode === 'annual' ? annualData?.structureMeta : data?.structureMeta)?.unmappedUnitsCount ? (
        <div className="bg-[#D29441]/10 border border-[#D29441]/50 rounded-lg px-4 py-2.5 text-xs text-slate-800">
          <strong className="text-[#D29441]">New Structure Mapping Notice:</strong>{' '}
          {(viewMode === 'annual' ? annualData?.structureMeta : data?.structureMeta)!.mappedUnitsCount} of{' '}
          {(viewMode === 'annual' ? annualData?.structureMeta : data?.structureMeta)!.totalUnits} New Oromia units are confirmed against historical woredas.{' '}
          {(viewMode === 'annual' ? annualData?.structureMeta : data?.structureMeta)!.unmappedUnitsCount} unmapped unit(s) are explicitly excluded from aggregation rather than fuzzy-matched.
        </div>
      ) : null}

      {/* Geographical Cascade Filters + Mode */}
      <div className="bg-white border border-slate-200 rounded-lg p-3.5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
        {structureType === 'OLD' ? (
          <>
            <div>
              <label className="block text-slate-500 mb-1">{t('region')}</label>
              <select
                value={regionId}
                onChange={(e) => {
                  setRegionId(e.target.value);
                  setZoneId('');
                  setWoredaId('');
                }}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
              >
                <option value="">{t('allRegions')}</option>
                {regions.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-slate-500 mb-1">{t('zone')}</label>
              <select
                value={zoneId}
                onChange={(e) => {
                  setZoneId(e.target.value);
                  setWoredaId('');
                }}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
              >
                <option value="">{t('allZones')}</option>
                {filteredZones.map((z) => (
                  <option key={z.id} value={z.id}>
                    {z.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-slate-500 mb-1">{t('woreda')}</label>
              <select
                value={woredaId}
                onChange={(e) => setWoredaId(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
              >
                <option value="">{t('allWoredas')}</option>
                {filteredWoredas.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            </div>
          </>
        ) : (
          <>
            <div>
              <label className="block text-slate-500 mb-1">Zone / Town / City</label>
              <select
                value={zoneTownCity}
                onChange={(e) => {
                  setZoneTownCity(e.target.value);
                  setAdministration('');
                  setNewUnitId('');
                }}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
              >
                <option value="">All Zone / Town / City ({newZoneTownCities.length})</option>
                {newZoneTownCities.map((ztc) => (
                  <option key={ztc} value={ztc}>
                    {ztc}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-slate-500 mb-1">Administration</label>
              <select
                value={administration}
                onChange={(e) => {
                  setAdministration(e.target.value);
                  setNewUnitId('');
                }}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
              >
                <option value="">All Administrations ({newAdministrations.length})</option>
                {newAdministrations.map(([code, fullName]) => (
                  <option key={code} value={code}>
                    {fullName}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-slate-500 mb-1">New Woreda Unit</label>
              <select
                value={newUnitId}
                onChange={(e) => setNewUnitId(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
              >
                <option value="">All New Woredas ({filteredNewWoredas.length})</option>
                {filteredNewWoredas.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.woreda_name} ({u.administration})
                  </option>
                ))}
              </select>
            </div>
          </>
        )}

        {viewMode === 'round' ? (
          <>
            <div>
              <label className="block text-slate-500 mb-1">{t('reportingDay')}</label>
              <select
                value={campaignDayId}
                onChange={(e) => setCampaignDayId(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
              >
                <option value="">{t('allDays')}</option>
                {campaign.days.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.day_label} ({d.campaign_date})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-slate-500 mb-1">Performance Mode</label>
              <div className="grid grid-cols-2 border border-slate-300 rounded overflow-hidden">
                <button
                  type="button"
                  onClick={() => setComparisonMode('cumulative')}
                  className={`py-1.5 font-bold ${comparisonMode === 'cumulative' ? 'bg-[#485EA9] text-white' : 'bg-white text-slate-700'}`}
                >
                  Cumulative
                </button>
                <button
                  type="button"
                  onClick={() => setComparisonMode('daily')}
                  className={`py-1.5 font-bold ${comparisonMode === 'daily' ? 'bg-[#485EA9] text-white' : 'bg-white text-slate-700'}`}
                >
                  Daily
                </button>
              </div>
            </div>
          </>
        ) : (
          <div className="lg:col-span-2 flex items-center text-xs text-slate-600 bg-[#F5F7FA] px-3 py-2 rounded border border-slate-200">
            Comparing <strong className="mx-1 text-[#485EA9]">Round 1</strong> and <strong className="mx-1 text-[#3A99CF]">Round 2</strong> for Campaign Year <strong className="ml-1 text-slate-900">{campaign.campaign_year}</strong>.
          </div>
        )}
      </div>

      {/* ANNUAL COMBINED VIEW */}
      {viewMode === 'annual' && annualData && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-lg p-4 border-t-4 border-t-[#485EA9]">
              <div className="text-xs text-slate-500">Combined Annual Doses (0–59m)</div>
              <div className="mt-1 text-2xl font-bold text-[#485EA9] tabular-nums">
                {annualData.combined.totalDoses0_59m.toLocaleString()}
              </div>
              <div className="mt-1 text-xs text-slate-600 tabular-nums">
                60–120m: {annualData.combined.totalDoses60_120m.toLocaleString()}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4 border-t-4 border-t-[#3A99CF]">
              <div className="text-xs text-slate-500">Annual Target Sum (R1 + R2)</div>
              <div className="mt-1 text-2xl font-bold text-slate-900 tabular-nums">
                {annualData.combined.totalTargetSum.toLocaleString()}
              </div>
              <div className="mt-1 text-xs text-slate-600 tabular-nums">
                Combined Coverage: {annualData.combined.combinedCoveragePct}%
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4 border-t-4 border-t-[#485EA9]">
              <div className="text-xs text-slate-500">Annual Reporting Compliance</div>
              <div className="mt-1 text-2xl font-bold text-slate-900 tabular-nums">
                {annualData.combined.completenessPct}%
              </div>
              <div className="mt-1 text-xs text-slate-600 tabular-nums">
                Submitted: {annualData.combined.submittedReports} · Approved: {annualData.combined.approvedReports}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4 border-t-4 border-t-[#D29441]">
              <div className="text-xs text-slate-500">Annual Vaccines, Alerts &amp; Zero-Dose</div>
              <div className="mt-1 text-lg font-bold text-slate-900 tabular-nums">
                nOPV2 {annualData.combined.nopv2UsedVials.toLocaleString()} · bOPV {annualData.combined.bopvUsedVials.toLocaleString()} vials
              </div>
              <div className="mt-1 text-xs text-slate-600 tabular-nums">
                AFP: {annualData.combined.afpTotal} · AEFI: {annualData.combined.aefiTotal} · ZD: {annualData.combined.zeroDoseVaccinated.toLocaleString()}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {[annualData.round1, annualData.round2].map((r, idx) =>
              r ? (
                <div key={r.campaignId} className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
                  <div className="flex items-center justify-between pb-3 border-b border-slate-200">
                    <div>
                      <h3 className="text-sm font-bold text-[#485EA9]">
                        {annualData.year} · {r.roundLabel}
                      </h3>
                      <div className="text-xs text-slate-500 tabular-nums">
                        {r.code} · {r.startDate} to {r.endDate}
                      </div>
                    </div>
                    <span
                      className={`text-xs font-bold px-2 py-0.5 rounded ${
                        r.isActive ? 'bg-[#3A99CF]/15 text-[#485EA9]' : 'bg-[#D29441]/15 text-[#D29441]'
                      }`}
                    >
                      {r.isActive ? r.status : 'INACTIVE'}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-3 text-xs tabular-nums">
                    <div>
                      <div className="text-slate-500">Planned Target</div>
                      <div className="text-base font-bold text-slate-900">{r.plannedTarget.toLocaleString()}</div>
                    </div>
                    <div>
                      <div className="text-slate-500">Vaccinated (0–59m)</div>
                      <div className="text-base font-bold text-[#3A99CF]">{r.vaccinated0_59m.toLocaleString()}</div>
                    </div>
                    <div>
                      <div className="text-slate-500">Coverage %</div>
                      <div className="text-base font-bold text-[#485EA9]">{r.coveragePct}%</div>
                    </div>
                    <div>
                      <div className="text-slate-500">Reports (Appr/Exp)</div>
                      <div className="font-bold text-slate-800">{r.approvedReports} / {r.expectedReports}</div>
                    </div>
                    <div>
                      <div className="text-slate-500">nOPV2 / bOPV Vials</div>
                      <div className="font-bold text-slate-800">{r.nopv2UsedVials} / {r.bopvUsedVials}</div>
                    </div>
                    <div>
                      <div className="text-slate-500">Inaccessible Settl.</div>
                      <div className="font-bold text-[#D29441]">{r.inaccessibleSettlements}</div>
                    </div>
                  </div>
                </div>
              ) : (
                <div key={idx} className="bg-white border border-slate-200 rounded-lg p-5 text-xs text-slate-500">
                  Round {idx + 1} is not configured for {annualData.year}.
                </div>
              )
            )}
          </div>

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#485EA9]">
                {annualData.year} Zone Comparison (Round 1 vs Round 2 &amp; Combined Annual)
              </h3>
              <span className="text-xs text-slate-500 tabular-nums">{annualData.zoneComparison.length} Zones</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-[#F5F7FA] border-b border-slate-200 text-slate-700">
                    <th className="py-2.5 px-4">Zone / City Admin</th>
                    <th className="py-2.5 px-4 text-right">R1 Target</th>
                    <th className="py-2.5 px-4 text-right">R1 Vacc (0–59m)</th>
                    <th className="py-2.5 px-4 text-right">R1 Cov %</th>
                    <th className="py-2.5 px-4 text-right">R2 Target</th>
                    <th className="py-2.5 px-4 text-right">R2 Vacc (0–59m)</th>
                    <th className="py-2.5 px-4 text-right">R2 Cov %</th>
                    <th className="py-2.5 px-4 text-right">Combined Doses</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {annualData.zoneComparison.map((zc) => (
                    <tr key={zc.zoneId} className="hover:bg-[#F5F7FA]">
                      <td className="py-2 px-4 font-bold text-slate-900">{zc.zoneName}</td>
                      <td className="py-2 px-4 text-right font-mono tabular-nums">{zc.r1Target.toLocaleString()}</td>
                      <td className="py-2 px-4 text-right font-mono tabular-nums text-[#485EA9]">{zc.r1Vaccinated0_59m.toLocaleString()}</td>
                      <td className="py-2 px-4 text-right font-mono tabular-nums">{zc.r1CoveragePct}%</td>
                      <td className="py-2 px-4 text-right font-mono tabular-nums">{zc.r2Target.toLocaleString()}</td>
                      <td className="py-2 px-4 text-right font-mono tabular-nums text-[#3A99CF]">{zc.r2Vaccinated0_59m.toLocaleString()}</td>
                      <td className="py-2 px-4 text-right font-mono tabular-nums">{zc.r2CoveragePct}%</td>
                      <td className="py-2 px-4 text-right font-mono tabular-nums font-bold text-slate-900">
                        {zc.combinedVaccinated0_59m.toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* SELECTED ROUND VIEW */}
      {viewMode === 'round' && data && (() => {
        const { kpis, dailyTrend, zonePerformance, campaignMeta } = data;
        const maxTrendVal = Math.max(
          1,
          ...dailyTrend.map((d) => (comparisonMode === 'daily' ? d.vaccinated_0_59m : d.cumulative_0_59m))
        );
        const ageTotalAll =
          kpis.ageGroups.age0_11m.total + kpis.ageGroups.age12_59m.total + kpis.ageGroups.age60_120m.total;

        return (
          <>
            {/* Primary KPI Grid (16 Executive Indicators) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="bg-white border border-slate-200 rounded-lg p-4 border-t-4 border-t-[#485EA9]">
                <div className="text-xs text-slate-500">Campaign Target ({kpis.totalWoredas} Woredas)</div>
                <div className="mt-1 text-2xl font-bold text-slate-900 tabular-nums">
                  {kpis.totalPlannedTarget.toLocaleString()}
                </div>
                <div className="mt-1 text-xs text-slate-600 tabular-nums">
                  Daily Target: {kpis.dailyTarget.toLocaleString()} (÷ {campaign.target_divisor_days}d)
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-lg p-4 border-t-4 border-t-[#3A99CF]">
                <div className="text-xs text-slate-500">Cumulative Vaccinated (0–59m)</div>
                <div className="mt-1 text-2xl font-bold text-[#485EA9] tabular-nums">
                  {kpis.totalVaccinated0_59m.toLocaleString()}
                </div>
                <div className="mt-1 text-xs text-slate-600 tabular-nums">
                  Coverage: {kpis.overallCoveragePct}% · 60–120m: {kpis.totalVaccinated60_120m.toLocaleString()}
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-lg p-4 border-t-4 border-t-[#3A99CF]">
                <div className="text-xs text-slate-500">
                  Daily Performance ({campaignMeta.currentDayLabel})
                </div>
                <div className="mt-1 text-2xl font-bold text-slate-900 tabular-nums">
                  {kpis.dailyVaccinated0_59m.toLocaleString()}
                </div>
                <div className="mt-1 text-xs text-slate-600 tabular-nums">
                  Daily Coverage: {kpis.dailyCoveragePct}% · 60–120m: {kpis.dailyVaccinated60_120m.toLocaleString()}
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-lg p-4 border-t-4 border-t-[#485EA9]">
                <div className="text-xs text-slate-500">Reporting Compliance</div>
                <div className="mt-1 text-2xl font-bold text-slate-900 tabular-nums">
                  {kpis.completenessPct}%
                </div>
                <div className="mt-1 text-xs text-slate-600 tabular-nums">
                  Approved: {kpis.approvedReports} · Pending: {kpis.pendingReviewReports} · Missing: {kpis.missingReports} · Late: {kpis.lateReports}
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-lg p-4">
                <div className="text-xs text-slate-500">nOPV2 Utilization &amp; Wastage</div>
                <div className="mt-1 text-xl font-bold text-slate-900 tabular-nums">
                  {kpis.vaccines.nopv2.vialsUsed.toLocaleString()} vials used
                </div>
                <div className="mt-1 text-xs text-slate-600 tabular-nums">
                  Wastage: {kpis.vaccines.nopv2.avgWastagePct}% · Closing: {kpis.vaccines.nopv2.vialsClosing.toLocaleString()} · Flags: {kpis.vaccines.nopv2.discrepancyCount}
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-lg p-4">
                <div className="text-xs text-slate-500">bOPV Utilization &amp; Wastage</div>
                <div className="mt-1 text-xl font-bold text-slate-900 tabular-nums">
                  {kpis.vaccines.bopv.vialsUsed.toLocaleString()} vials used
                </div>
                <div className="mt-1 text-xs text-slate-600 tabular-nums">
                  Wastage: {kpis.vaccines.bopv.avgWastagePct}% · Closing: {kpis.vaccines.bopv.vialsClosing.toLocaleString()} · Flags: {kpis.vaccines.bopv.discrepancyCount}
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-lg p-4">
                <div className="text-xs text-slate-500">AFP &amp; AEFI Surveillance Alerts</div>
                <div className="mt-1 text-xl font-bold text-slate-900 tabular-nums">
                  AFP: {kpis.surveillance.afpTotal} · AEFI: {kpis.surveillance.aefiTotal}
                </div>
                <div className="mt-1 text-xs text-slate-600 tabular-nums">
                  Open Investigation: {kpis.surveillance.afpOpen} AFP / {kpis.surveillance.aefiOpen} AEFI
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-lg p-4">
                <div className="text-xs text-slate-500">Zero-Dose &amp; Under-Vaccinated</div>
                <div className="mt-1 text-xl font-bold text-slate-900 tabular-nums">
                  ZD: {kpis.zeroDose.vaccinated.toLocaleString()} / UV: {kpis.underVaccinated.vaccinated.toLocaleString()}
                </div>
                <div className="mt-1 text-xs text-slate-600 tabular-nums">
                  Identified: {kpis.zeroDose.identified.toLocaleString()} ZD · {kpis.underVaccinated.identified.toLocaleString()} UV
                </div>
              </div>
            </div>

            {/* Operational Strip */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="bg-white border border-slate-200 rounded-lg p-4">
                <div className="text-xs font-bold text-[#485EA9]">Vaccination Teams</div>
                <div className="mt-2 grid grid-cols-3 gap-2 text-xs tabular-nums">
                  <div>
                    <div className="text-slate-500">Deployed</div>
                    <div className="text-lg font-bold text-slate-900">{kpis.teams.deployed.toLocaleString()}</div>
                  </div>
                  <div>
                    <div className="text-slate-500">Reported</div>
                    <div className="text-lg font-bold text-[#3A99CF]">{kpis.teams.reported.toLocaleString()}</div>
                  </div>
                  <div>
                    <div className="text-slate-500">Missing</div>
                    <div className="text-lg font-bold text-[#D29441]">{kpis.teams.missingReports.toLocaleString()}</div>
                  </div>
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-lg p-4">
                <div className="text-xs font-bold text-[#485EA9]">Social Mobilization Performance</div>
                <div className="mt-2 grid grid-cols-3 gap-2 text-xs tabular-nums">
                  <div>
                    <div className="text-slate-500">HH Visited</div>
                    <div className="text-lg font-bold text-slate-900">{kpis.socialMobilization.householdsVisited.toLocaleString()}</div>
                  </div>
                  <div>
                    <div className="text-slate-500">Group Disc.</div>
                    <div className="text-lg font-bold text-slate-900">{kpis.socialMobilization.groupDiscussions.toLocaleString()}</div>
                  </div>
                  <div>
                    <div className="text-slate-500">Home IPC</div>
                    <div className="text-lg font-bold text-slate-900">{kpis.socialMobilization.homeIpc.toLocaleString()}</div>
                  </div>
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-lg p-4">
                <div className="text-xs font-bold text-[#485EA9]">Security-Affected Settlements ({kpis.security.totalSettlements})</div>
                <div className="mt-2 grid grid-cols-3 gap-2 text-xs tabular-nums">
                  <div>
                    <div className="text-slate-500">Inaccessible</div>
                    <div className="text-lg font-bold text-[#D29441]">{kpis.security.inaccessible}</div>
                  </div>
                  <div>
                    <div className="text-slate-500">Partial/Assess</div>
                    <div className="text-lg font-bold text-[#3A99CF]">{kpis.security.partiallyAccessible + kpis.security.underAssessment}</div>
                  </div>
                  <div>
                    <div className="text-slate-500">Unreached Pop</div>
                    <div className="text-lg font-bold text-slate-900">{kpis.security.unreachedPopulation.toLocaleString()}</div>
                  </div>
                </div>
              </div>
            </div>

            {/* Daily vs Cumulative Performance + Age-Group Analysis */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              <div className="lg:col-span-2 bg-white border border-slate-200 rounded-lg p-5">
                <div className="flex items-center justify-between pb-3 border-b border-slate-200">
                  <h3 className="text-sm font-bold text-[#485EA9]">
                    {comparisonMode === 'daily' ? 'Daily Vaccination Trajectory' : 'Cumulative Vaccination Progress'} (Days 1–{campaign.total_days})
                  </h3>
                  <span className="text-xs text-slate-500">0–59m Target Divisor: {campaign.target_divisor_days} days</span>
                </div>
                <div className="mt-4 space-y-3">
                  {dailyTrend.map((d) => {
                    const value = comparisonMode === 'daily' ? d.vaccinated_0_59m : d.cumulative_0_59m;
                    const pctWidth = Math.round((value / maxTrendVal) * 100);
                    const covPct = comparisonMode === 'daily' ? d.daily_coverage_pct : d.cumulative_coverage_pct;
                    return (
                      <div key={d.campaign_day_id} className="grid grid-cols-12 items-center gap-3 text-xs">
                        <div className="col-span-3 sm:col-span-2 font-medium text-slate-800 whitespace-nowrap">
                          {d.day_label} <span className="text-slate-400">· {d.day_type === 'MOP_UP' ? 'Mop' : 'Reg'}</span>
                        </div>
                        <div className="col-span-5 sm:col-span-6">
                          <svg className="w-full h-5 rounded bg-[#F5F7FA]" viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true">
                            <rect
                              x="0"
                              y="0"
                              width={value > 0 ? Math.max(pctWidth, 2) : 0}
                              height="10"
                              fill={comparisonMode === 'daily' ? '#3A99CF' : '#485EA9'}
                            />
                          </svg>
                        </div>
                        <div className="col-span-4 text-right font-mono tabular-nums text-slate-700">
                          {value.toLocaleString()} ({covPct}%)
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
                <div className="pb-3 border-b border-slate-200">
                  <h3 className="text-sm font-bold text-[#485EA9]">Age-Group &amp; Prior-Dose Analysis</h3>
                </div>
                <div className="space-y-3 text-xs">
                  {[
                    { label: '0–11 Months', group: kpis.ageGroups.age0_11m, color: '#485EA9' },
                    { label: '12–59 Months', group: kpis.ageGroups.age12_59m, color: '#3A99CF' },
                    { label: '60–120 Months', group: kpis.ageGroups.age60_120m, color: '#D29441' },
                  ].map((item) => {
                    const share = ageTotalAll > 0 ? Math.round((item.group.total / ageTotalAll) * 100) : 0;
                    return (
                      <div key={item.label} className="space-y-1">
                        <div className="flex justify-between font-medium text-slate-800">
                          <span>{item.label}</span>
                          <span className="font-mono tabular-nums">{item.group.total.toLocaleString()} ({share}%)</span>
                        </div>
                        <svg className="w-full h-2.5 rounded bg-[#F5F7FA]" viewBox="0 0 100 6" preserveAspectRatio="none">
                          <rect x="0" y="0" width={item.group.total > 0 ? Math.max(share, 2) : 0} height="6" fill={item.color} />
                        </svg>
                        <div className="flex justify-between text-[11px] text-slate-500 tabular-nums">
                          <span>Vacc Before: {item.group.vaccinatedBefore.toLocaleString()}</span>
                          <span>First-Time: {item.group.notVaccinatedBefore.toLocaleString()}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="pt-3 border-t border-slate-200 text-xs flex justify-between tabular-nums">
                  <span className="text-slate-600">Prior Vaccinated: <strong className="text-slate-900">{kpis.ageGroups.vaccinatedBeforeTotal.toLocaleString()}</strong></span>
                  <span className="text-slate-600">Not Vacc Before: <strong className="text-[#485EA9]">{kpis.ageGroups.notVaccinatedBeforeTotal.toLocaleString()}</strong></span>
                </div>
              </div>
            </div>

            {/* Zone / Administration Performance Table */}
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
                <h3 className="text-sm font-bold text-[#485EA9]">
                  {structureType === 'NEW'
                    ? `New Oromia Administration Performance (${campaign.campaign_year} · ${campaign.round_label || `Round ${campaign.round_number}`})`
                    : `Zone & City Administration Performance (${campaign.campaign_year} · ${campaign.round_label || `Round ${campaign.round_number}`})`}
                </h3>
                <span className="text-xs text-slate-500 tabular-nums">{zonePerformance.length} Administrative Units</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-[#F5F7FA] border-b border-slate-200 text-slate-700">
                      {structureType === 'NEW' && <th className="py-2.5 px-4 font-bold">Zone / Town / City</th>}
                      <th className="py-2.5 px-4 font-bold">
                        {structureType === 'NEW' ? 'Administration (Full Name)' : 'Zone / Town / City'}
                      </th>
                      <th className="py-2.5 px-4 font-bold text-right">
                        {structureType === 'NEW' ? 'New Woredas (Mapped)' : 'Woredas'}
                      </th>
                      <th className="py-2.5 px-4 font-bold text-right">Planned Target</th>
                      <th className="py-2.5 px-4 font-bold text-right">Vaccinated (0–59m)</th>
                      <th className="py-2.5 px-4 font-bold text-right">60–120m</th>
                      <th className="py-2.5 px-4 font-bold text-right">Reports (Appr / Sub)</th>
                      <th className="py-2.5 px-4 font-bold text-right">Coverage (%)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {zonePerformance.map((z) => {
                      const target = Number(z.planned_target || 0);
                      const vacc = Number(z.vaccinated_0_59m || 0);
                      const pct = target > 0 ? ((vacc / target) * 100).toFixed(1) : '0.0';
                      return (
                        <tr key={z.zone_id} className="hover:bg-[#F5F7FA]">
                          {structureType === 'NEW' && (
                            <td className="py-2 px-4 text-slate-600 font-medium">{z.zone_town_city}</td>
                          )}
                          <td className="py-2 px-4 font-medium text-slate-900">
                            {structureType === 'NEW' ? z.administration_full_name || z.zone_name : z.zone_name}
                          </td>
                          <td className="py-2 px-4 text-right font-mono tabular-nums text-slate-600">
                            {structureType === 'NEW'
                              ? `${z.woredas_count} (${z.mapped_woredas_count ?? 0})`
                              : z.woredas_count}
                          </td>
                          <td className="py-2 px-4 text-right font-mono tabular-nums text-slate-700">{target.toLocaleString()}</td>
                          <td className="py-2 px-4 text-right font-mono tabular-nums text-[#485EA9] font-bold">{vacc.toLocaleString()}</td>
                          <td className="py-2 px-4 text-right font-mono tabular-nums text-slate-600">{Number(z.vaccinated_60_120m || 0).toLocaleString()}</td>
                          <td className="py-2 px-4 text-right font-mono tabular-nums text-slate-600">
                            {Number(z.approved_reports || 0)} / {Number(z.reports_submitted || 0)}
                          </td>
                          <td className="py-2 px-4 text-right font-mono tabular-nums text-slate-900 font-bold">{pct}%</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        );
      })()}
    </div>
  );
}
