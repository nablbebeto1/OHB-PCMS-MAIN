import React, { useCallback, useEffect, useState } from 'react';
import { Calendar, CheckCircle2, Plus, Power, Save, Star } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiRequest, ApiError } from '../lib/api.ts';
import type { Campaign, CampaignDay, CampaignYear } from '../types/pcms.ts';

interface TargetRow {
  id: number;
  woreda_id: number;
  woreda_name: string;
  zone_name: string;
  total_planned_target: number;
  computed_daily_target: number;
}

export function CampaignSettingsPage({
  campaign,
  campaigns,
  campaignYears = [],
  onCampaignsChanged,
  onSelectCampaign,
}: {
  campaign: Campaign | null;
  campaigns: Campaign[];
  campaignYears?: CampaignYear[];
  onCampaignsChanged: () => Promise<void>;
  onSelectCampaign?: (campaignId: number) => void;
}) {
  const { hasPermission } = useAuth();
  const [yearsList, setYearsList] = useState<CampaignYear[]>(campaignYears);
  const [targets, setTargets] = useState<TargetRow[]>([]);
  const [editedTargets, setEditedTargets] = useState<Record<number, number>>({});
  const [daysDraft, setDaysDraft] = useState<CampaignDay[]>([]);
  const [nopv2Doses, setNopv2Doses] = useState(50);
  const [bopvDoses, setBopvDoses] = useState(20);
  const [divisorDays, setDivisorDays] = useState(4);
  const [include60, setInclude60] = useState(false);
  const [includeLost, setIncludeLost] = useState(false);
  const [thresholdPct, setThresholdPct] = useState(15);
  const [targetSearch, setTargetSearch] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Add Campaign Year modal (initializes Round 1 & Round 2 dynamically)
  const nextSuggestedYear =
    yearsList.length > 0 ? Math.max(...yearsList.map((y) => y.year)) + 1 : new Date().getFullYear() + 1;
  const [showNewYear, setShowNewYear] = useState(false);
  const [newYearNum, setNewYearNum] = useState(nextSuggestedYear);
  const [newYearName, setNewYearName] = useState(`${nextSuggestedYear} Polio SIA Campaign Year`);
  const [newYearStatus, setNewYearStatus] = useState<'PLANNED' | 'ACTIVE'>('PLANNED');
  const [newYearDefault, setNewYearDefault] = useState(false);
  const [newYearR1Start, setNewYearR1Start] = useState(`${nextSuggestedYear}-03-01`);
  const [newYearR2Start, setNewYearR2Start] = useState(`${nextSuggestedYear}-09-01`);
  const [newYearTotalDays, setNewYearTotalDays] = useState(6);

  useEffect(() => {
    setYearsList(campaignYears);
  }, [campaignYears]);

  const loadYearsDetail = useCallback(async () => {
    try {
      const res = await apiRequest<{ years: CampaignYear[] }>('/campaigns/years');
      setYearsList(res.years);
    } catch {
      // Keep prop snapshot if unavailable
    }
  }, []);

  useEffect(() => {
    loadYearsDetail();
  }, [loadYearsDetail]);

  useEffect(() => {
    if (!campaign) return;
    setNopv2Doses(campaign.nopv2_doses_per_vial);
    setBopvDoses(campaign.bopv_doses_per_vial);
    setDivisorDays(campaign.target_divisor_days);
    setInclude60(campaign.include_60_120m_in_total);
    setIncludeLost(campaign.include_lost_in_wastage);
    setThresholdPct(campaign.wastage_alert_threshold_pct);
    setDaysDraft(campaign.days || []);
  }, [campaign]);

  const loadTargets = useCallback(async () => {
    if (!campaign) return;
    try {
      const res = await apiRequest<{ targets: TargetRow[] }>(`/campaigns/${campaign.id}/targets`);
      setTargets(res.targets);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load targets.');
    }
  }, [campaign]);

  useEffect(() => {
    loadTargets();
  }, [loadTargets]);

  function openNewYearModal() {
    const sug = yearsList.length > 0 ? Math.max(...yearsList.map((y) => y.year)) + 1 : new Date().getFullYear() + 1;
    setNewYearNum(sug);
    setNewYearName(`${sug} Polio SIA Campaign Year`);
    setNewYearStatus('PLANNED');
    setNewYearDefault(false);
    setNewYearR1Start(`${sug}-03-01`);
    setNewYearR2Start(`${sug}-09-01`);
    setNewYearTotalDays(6);
    setShowNewYear(true);
  }

  async function handleCreateYear(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      const res = await apiRequest<{ id: number; year: number; round1CampaignId: number }>('/campaigns/years', {
        method: 'POST',
        body: JSON.stringify({
          year: newYearNum,
          name: newYearName.trim(),
          status: newYearStatus,
          isDefault: newYearDefault,
          totalDays: newYearTotalDays,
          targetDivisorDays: 4,
          round1StartDate: newYearR1Start,
          round2StartDate: newYearR2Start,
        }),
      });
      setShowNewYear(false);
      await Promise.all([onCampaignsChanged(), loadYearsDetail()]);
      if (newYearDefault && onSelectCampaign && res.round1CampaignId) {
        onSelectCampaign(res.round1CampaignId);
      }
      setMessage(`Campaign Year ${res.year} created with Round 1 and Round 2 initialized across all Woredas and settlements.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create campaign year.');
    }
  }

  async function handleSetDefaultYear(yearId: number, yearNum: number) {
    setError(null);
    setMessage(null);
    try {
      const res = await apiRequest<{ ok: boolean; defaultCampaignId?: number | null }>(
        `/campaigns/years/${yearId}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ isDefault: true, isActive: true, status: 'ACTIVE' }),
        }
      );
      await Promise.all([onCampaignsChanged(), loadYearsDetail()]);
      if (onSelectCampaign && res.defaultCampaignId) {
        onSelectCampaign(res.defaultCampaignId);
      }
      setMessage(`Campaign Year ${yearNum} set as the default active campaign year.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update default year.');
    }
  }

  async function handleToggleRoundStatus(campaignId: number, currentlyActive: boolean, label: string) {
    setError(null);
    setMessage(null);
    try {
      await apiRequest(`/campaigns/${campaignId}/round-status`, {
        method: 'PATCH',
        body: JSON.stringify({
          isActive: !currentlyActive,
          status: !currentlyActive ? 'ACTIVE' : 'ARCHIVED',
        }),
      });
      await Promise.all([onCampaignsChanged(), loadYearsDetail()]);
      setMessage(`${label} ${!currentlyActive ? 'activated' : 'deactivated'}.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update round status.');
    }
  }

  async function saveCampaignRules(e: React.FormEvent) {
    e.preventDefault();
    if (!campaign) return;
    setError(null);
    setMessage(null);
    try {
      await apiRequest(`/campaigns/${campaign.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          nopv2DosesPerVial: nopv2Doses,
          bopvDosesPerVial: bopvDoses,
          targetDivisorDays: divisorDays,
          include60120mInTotal: include60,
          includeLostInWastage: includeLost,
          wastageAlertThresholdPct: thresholdPct,
        }),
      });
      await onCampaignsChanged();
      await loadTargets();
      setMessage('Campaign configuration updated.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save campaign settings.');
    }
  }

  async function saveReportingDays() {
    if (!campaign) return;
    setError(null);
    setMessage(null);
    try {
      await apiRequest(`/campaigns/${campaign.id}/days`, {
        method: 'PUT',
        body: JSON.stringify({
          days: daysDraft.map((d) => ({
            id: d.id || undefined,
            dayNumber: d.day_number,
            dayLabel: d.day_label,
            campaignDate: d.campaign_date,
            dayType: d.day_type,
            isLocked: Boolean(d.is_locked),
          })),
        }),
      });
      await onCampaignsChanged();
      setMessage('Reporting days configuration saved.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update reporting days.');
    }
  }

  async function saveTargets() {
    if (!campaign) return;
    const entries = Object.entries(editedTargets);
    if (entries.length === 0) return;
    setError(null);
    setMessage(null);
    try {
      await apiRequest(`/campaigns/${campaign.id}/targets`, {
        method: 'PUT',
        body: JSON.stringify({
          items: entries.map(([wId, total]) => ({
            woredaId: Number(wId),
            totalPlannedTarget: total,
          })),
        }),
      });
      setEditedTargets({});
      await Promise.all([loadTargets(), loadYearsDetail()]);
      setMessage(`Updated targets for ${entries.length} Woreda(s) in ${campaign.campaign_year} ${campaign.round_label || `Round ${campaign.round_number}`}.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update targets.');
    }
  }

  if (!campaign) return null;
  const canManageCampaign = hasPermission('campaign:manage');
  const canManageTargets = hasPermission('target:manage');
  const filteredTargets = targets.filter(
    (t) =>
      !targetSearch.trim() ||
      t.woreda_name.toLowerCase().includes(targetSearch.toLowerCase()) ||
      t.zone_name.toLowerCase().includes(targetSearch.toLowerCase())
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-[#485EA9]">Campaign Years, Rounds &amp; Targets</h2>
          <p className="text-xs text-slate-600 mt-0.5">
            Active Selection: <strong className="text-slate-900">{campaign.campaign_year} · {campaign.round_label || `Round ${campaign.round_number}`}</strong> ({campaigns.length} configured rounds across {yearsList.length} year(s))
          </p>
        </div>
        {canManageCampaign && (
          <button
            type="button"
            onClick={openNewYearModal}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#485EA9] hover:bg-[#3A99CF] text-white text-xs font-bold rounded transition-colors"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Add Campaign Year (R1 &amp; R2)</span>
          </button>
        )}
      </div>

      {error && (
        <div className="p-3 bg-[#D29441]/10 border border-[#D29441] rounded text-xs text-slate-900 font-medium" role="alert">
          {error}
        </div>
      )}
      {message && (
        <div className="p-3 bg-[#3A99CF]/10 border border-[#3A99CF] rounded text-xs text-[#485EA9] font-medium">
          {message}
        </div>
      )}

      {/* Campaign Year & Round Governance */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex items-center justify-between pb-3 border-b border-slate-200">
          <div className="flex items-center gap-2">
            <Calendar className="h-4 w-4 text-[#3A99CF]" />
            <h3 className="text-sm font-bold text-[#485EA9]">Campaign Year &amp; Round Governance</h3>
          </div>
          <span className="text-xs text-slate-500">Each campaign year maintains isolated Round 1 &amp; Round 2 datasets</span>
        </div>

        <div className="space-y-4">
          {yearsList.map((yr) => (
            <div
              key={yr.id}
              className={`border rounded-lg p-4 space-y-3 ${
                yr.is_default ? 'border-[#485EA9] bg-[#F5F7FA]/60' : 'border-slate-200 bg-white'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <span className="text-base font-bold text-[#485EA9] tabular-nums">{yr.year}</span>
                  <span className="text-xs font-medium text-slate-800">{yr.name}</span>
                  {yr.is_default && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[#485EA9] bg-[#3A99CF]/15 px-2 py-0.5 rounded">
                      <CheckCircle2 className="h-3 w-3 text-[#3A99CF]" />
                      Default Active Year
                    </span>
                  )}
                </div>
                {canManageCampaign && !yr.is_default && (
                  <button
                    type="button"
                    onClick={() => handleSetDefaultYear(yr.id, yr.year)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium border border-[#485EA9] text-[#485EA9] hover:bg-[#485EA9] hover:text-white rounded transition-colors"
                  >
                    <Star className="h-3 w-3" />
                    <span>Set as Default Year</span>
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {yr.rounds.map((r) => {
                  const isSelected = campaign.id === r.campaign_id;
                  return (
                    <div
                      key={r.campaign_id}
                      className={`p-3.5 rounded border text-xs space-y-2.5 bg-white ${
                        isSelected ? 'border-[#3A99CF] ring-1 ring-[#3A99CF]/30' : 'border-slate-200'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <div className="font-bold text-slate-900">
                            {r.round_label} · <span className="font-mono text-slate-600">{r.code}</span>
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                            {r.start_date} to {r.end_date} ({r.total_days} days)
                          </div>
                        </div>
                        <span
                          className={`text-[11px] font-bold px-2 py-0.5 rounded ${
                            r.is_active
                              ? 'bg-[#3A99CF]/15 text-[#485EA9]'
                              : 'bg-[#D29441]/15 text-[#D29441]'
                          }`}
                        >
                          {r.is_active ? r.status : 'INACTIVE'}
                        </span>
                      </div>

                      <div className="grid grid-cols-3 gap-2 pt-1 border-t border-slate-100 tabular-nums text-[11px]">
                        <div>
                          <span className="text-slate-500 block">Planned Target</span>
                          <strong className="text-slate-900">{(r.total_planned_target ?? 0).toLocaleString()}</strong>
                        </div>
                        <div>
                          <span className="text-slate-500 block">Reports</span>
                          <strong className="text-slate-900">{r.total_reports ?? 0}</strong>
                        </div>
                        <div>
                          <span className="text-slate-500 block">Approved</span>
                          <strong className="text-[#485EA9]">{r.approved_reports ?? 0}</strong>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                        {onSelectCampaign && (
                          <button
                            type="button"
                            onClick={() => onSelectCampaign(r.campaign_id)}
                            className={`px-2.5 py-1 rounded text-xs font-bold transition-colors ${
                              isSelected
                                ? 'bg-[#485EA9] text-white'
                                : 'bg-[#F5F7FA] text-[#485EA9] hover:bg-[#3A99CF] hover:text-white'
                            }`}
                          >
                            {isSelected ? 'Selected in Header' : `Switch to ${r.round_label}`}
                          </button>
                        )}
                        {canManageCampaign && (
                          <button
                            type="button"
                            onClick={() =>
                              handleToggleRoundStatus(r.campaign_id, r.is_active, `${yr.year} ${r.round_label}`)
                            }
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-medium border transition-colors ${
                              r.is_active
                                ? 'border-[#D29441] text-[#D29441] hover:bg-[#D29441]/10'
                                : 'border-[#3A99CF] text-[#485EA9] hover:bg-[#3A99CF]/10'
                            }`}
                          >
                            <Power className="h-3 w-3" />
                            <span>{r.is_active ? 'Deactivate Round' : 'Activate Round'}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Formula & Doses-per-Vial Settings */}
      <form onSubmit={saveCampaignRules} className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex items-center justify-between pb-3 border-b border-slate-200">
          <h3 className="text-sm font-bold text-[#485EA9]">
            Approved Formula &amp; Vaccine Assumptions ({campaign.campaign_year} · {campaign.round_label || `Round ${campaign.round_number}`})
          </h3>
          {canManageCampaign && (
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#485EA9] hover:bg-[#3A99CF] text-white text-xs font-bold rounded transition-colors"
            >
              <Save className="h-3.5 w-3.5" />
              <span>Save Rules</span>
            </button>
          )}
        </div>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-xs">
          <div>
            <label className="block text-slate-600 mb-1">nOPV2 Doses / Vial</label>
            <input
              type="number"
              min={1}
              disabled={!canManageCampaign}
              value={nopv2Doses}
              onChange={(e) => setNopv2Doses(Number(e.target.value))}
              className="w-full px-2.5 py-1.5 font-mono border border-slate-300 rounded focus:border-[#3A99CF] focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-slate-600 mb-1">bOPV Doses / Vial</label>
            <input
              type="number"
              min={1}
              disabled={!canManageCampaign}
              value={bopvDoses}
              onChange={(e) => setBopvDoses(Number(e.target.value))}
              className="w-full px-2.5 py-1.5 font-mono border border-slate-300 rounded focus:border-[#3A99CF] focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-slate-600 mb-1">Daily Target Divisor (Days)</label>
            <input
              type="number"
              min={1}
              disabled={!canManageCampaign}
              value={divisorDays}
              onChange={(e) => setDivisorDays(Number(e.target.value))}
              className="w-full px-2.5 py-1.5 font-mono border border-slate-300 rounded focus:border-[#3A99CF] focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-slate-600 mb-1">Wastage Alert Threshold (%)</label>
            <input
              type="number"
              min={1}
              step="0.5"
              disabled={!canManageCampaign}
              value={thresholdPct}
              onChange={(e) => setThresholdPct(Number(e.target.value))}
              className="w-full px-2.5 py-1.5 font-mono border border-slate-300 rounded focus:border-[#3A99CF] focus:outline-none"
            />
          </div>
        </div>
        <div className="flex flex-wrap gap-6 text-xs text-slate-700 pt-1">
          <label className="inline-flex items-center gap-2">
            <input
              type="checkbox"
              disabled={!canManageCampaign}
              checked={include60}
              onChange={(e) => setInclude60(e.target.checked)}
            />
            <span>Include 60–120m cohort in Total Vaccinated coverage numerator</span>
          </label>
          <label className="inline-flex items-center gap-2">
            <input
              type="checkbox"
              disabled={!canManageCampaign}
              checked={includeLost}
              onChange={(e) => setIncludeLost(e.target.checked)}
            />
            <span>Include Lost vials in Vaccine Wastage Rate calculation</span>
          </label>
        </div>
      </form>

      {/* Reporting Days Configuration */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex items-center justify-between pb-3 border-b border-slate-200">
          <h3 className="text-sm font-bold text-[#485EA9]">Configured Reporting Days</h3>
          {canManageCampaign && (
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  const nextNum = daysDraft.length + 1;
                  setDaysDraft([
                    ...daysDraft,
                    {
                      id: 0,
                      campaign_id: campaign.id,
                      day_number: nextNum,
                      day_label: `Day ${nextNum}`,
                      campaign_date: campaign.end_date,
                      day_type: 'MOP_UP',
                      is_locked: false,
                    },
                  ]);
                }}
                className="px-2.5 py-1 text-xs border border-slate-300 rounded hover:border-[#485EA9] hover:text-[#485EA9]"
              >
                + Add Day
              </button>
              <button
                type="button"
                onClick={saveReportingDays}
                className="px-3 py-1 text-xs bg-[#3A99CF] hover:bg-[#485EA9] text-white font-bold rounded transition-colors"
              >
                Save Days
              </button>
            </div>
          )}
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {daysDraft.map((d, idx) => (
            <div key={d.day_number} className="p-3 border border-slate-200 rounded text-xs space-y-2 bg-[#F5F7FA]/40">
              <div className="flex items-center justify-between">
                <span className="font-bold text-[#485EA9]">Day #{d.day_number}</span>
                <label className="inline-flex items-center gap-1 text-slate-600">
                  <input
                    type="checkbox"
                    disabled={!canManageCampaign}
                    checked={Boolean(d.is_locked)}
                    onChange={(e) => {
                      const copy = [...daysDraft];
                      copy[idx] = { ...d, is_locked: e.target.checked };
                      setDaysDraft(copy);
                    }}
                  />
                  <span>Lock Entry</span>
                </label>
              </div>
              <input
                type="text"
                disabled={!canManageCampaign}
                value={d.day_label}
                onChange={(e) => {
                  const copy = [...daysDraft];
                  copy[idx] = { ...d, day_label: e.target.value };
                  setDaysDraft(copy);
                }}
                className="w-full px-2 py-1 border border-slate-300 rounded bg-white"
              />
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="date"
                  disabled={!canManageCampaign}
                  value={d.campaign_date}
                  onChange={(e) => {
                    const copy = [...daysDraft];
                    copy[idx] = { ...d, campaign_date: e.target.value };
                    setDaysDraft(copy);
                  }}
                  className="px-2 py-1 border border-slate-300 rounded bg-white"
                />
                <select
                  disabled={!canManageCampaign}
                  value={d.day_type}
                  onChange={(e) => {
                    const copy = [...daysDraft];
                    copy[idx] = { ...d, day_type: e.target.value as 'REGULAR' | 'MOP_UP' };
                    setDaysDraft(copy);
                  }}
                  className="px-2 py-1 border border-slate-300 rounded bg-white"
                >
                  <option value="REGULAR">Regular</option>
                  <option value="MOP_UP">Mop-up</option>
                </select>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Woreda Planned Targets Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <h3 className="text-sm font-bold text-[#485EA9]">
              Woreda Planned Targets ({campaign.campaign_year} · {campaign.round_label || `Round ${campaign.round_number}`})
            </h3>
            <input
              type="text"
              placeholder="Search zone or woreda..."
              value={targetSearch}
              onChange={(e) => setTargetSearch(e.target.value)}
              className="px-2.5 py-1 text-xs border border-slate-300 rounded w-56 focus:border-[#3A99CF] focus:outline-none"
            />
          </div>
          {canManageTargets && Object.keys(editedTargets).length > 0 && (
            <button
              type="button"
              onClick={saveTargets}
              className="px-3 py-1.5 text-xs bg-[#485EA9] hover:bg-[#3A99CF] text-white font-bold rounded transition-colors"
            >
              Save {Object.keys(editedTargets).length} Target Change(s)
            </button>
          )}
        </div>
        <div className="overflow-x-auto max-h-96">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-[#F5F7FA] border-b border-slate-200 text-slate-700 sticky top-0">
                <th className="py-2 px-3">Zone</th>
                <th className="py-2 px-3">Woreda</th>
                <th className="py-2 px-3 text-right">Total Planned Target (n)</th>
                <th className="py-2 px-3 text-right">Daily Target (÷{divisorDays})</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredTargets.map((t) => {
                const currentVal = editedTargets[t.woreda_id] ?? t.total_planned_target;
                return (
                  <tr key={t.id} className="hover:bg-[#F5F7FA]">
                    <td className="py-1.5 px-3 text-slate-600">{t.zone_name}</td>
                    <td className="py-1.5 px-3 font-medium text-slate-900">{t.woreda_name}</td>
                    <td className="py-1.5 px-3 text-right">
                      {canManageTargets ? (
                        <input
                          type="number"
                          min={0}
                          value={currentVal}
                          onChange={(e) =>
                            setEditedTargets((prev) => ({
                              ...prev,
                              [t.woreda_id]: Math.max(0, Number(e.target.value)),
                            }))
                          }
                          className="w-28 px-2 py-1 text-right font-mono tabular-nums border border-slate-300 rounded focus:border-[#3A99CF] focus:outline-none"
                        />
                      ) : (
                        <span className="font-mono tabular-nums">{currentVal.toLocaleString()}</span>
                      )}
                    </td>
                    <td className="py-1.5 px-3 text-right font-mono tabular-nums text-slate-600">
                      {(currentVal / Math.max(1, divisorDays)).toFixed(1)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {showNewYear && (
        <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center p-4 z-50">
          <form
            onSubmit={handleCreateYear}
            className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-5 space-y-3.5 shadow-lg"
          >
            <h3 className="text-sm font-bold text-[#485EA9]">
              Add Campaign Year (Auto-Initializes Round 1 &amp; Round 2)
            </h3>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Campaign Year</label>
                <input
                  type="number"
                  min={2020}
                  max={2100}
                  required
                  value={newYearNum}
                  onChange={(e) => {
                    const y = Number(e.target.value);
                    setNewYearNum(y);
                    setNewYearName(`${y} Polio SIA Campaign Year`);
                    setNewYearR1Start(`${y}-03-01`);
                    setNewYearR2Start(`${y}-09-01`);
                  }}
                  className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Initial Status</label>
                <select
                  value={newYearStatus}
                  onChange={(e) => setNewYearStatus(e.target.value as 'PLANNED' | 'ACTIVE')}
                  className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white"
                >
                  <option value="PLANNED">PLANNED</option>
                  <option value="ACTIVE">ACTIVE</option>
                </select>
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Year Label</label>
              <input
                type="text"
                required
                value={newYearName}
                onChange={(e) => setNewYearName(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded"
              />
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Round 1 Start</label>
                <input
                  type="date"
                  required
                  value={newYearR1Start}
                  onChange={(e) => setNewYearR1Start(e.target.value)}
                  className="w-full px-2 py-1.5 text-xs border border-slate-300 rounded"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Round 2 Start</label>
                <input
                  type="date"
                  required
                  value={newYearR2Start}
                  onChange={(e) => setNewYearR2Start(e.target.value)}
                  className="w-full px-2 py-1.5 text-xs border border-slate-300 rounded"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Days / Round</label>
                <input
                  type="number"
                  min={1}
                  max={15}
                  value={newYearTotalDays}
                  onChange={(e) => setNewYearTotalDays(Number(e.target.value))}
                  className="w-full px-2 py-1.5 text-xs font-mono border border-slate-300 rounded"
                />
              </div>
            </div>
            <label className="inline-flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={newYearDefault}
                onChange={(e) => setNewYearDefault(e.target.checked)}
              />
              <span>Set {newYearNum} as the default active campaign year</span>
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowNewYear(false)}
                className="px-3 py-1.5 text-xs border border-slate-300 rounded"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-3 py-1.5 text-xs bg-[#485EA9] hover:bg-[#3A99CF] text-white font-bold rounded"
              >
                Create Year &amp; Rounds
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
