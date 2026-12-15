import React, { useCallback, useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiRequest, ApiError } from '../lib/api.ts';
import type { Campaign, WoredaItem } from '../types/pcms.ts';

interface ChildCohortRow {
  id: number;
  woreda_name: string;
  zone_name: string;
  day_label: string | null;
  identified_count: number;
  linked_count: number;
  vaccinated_count: number;
  unique_child_code: string | null;
  dedup_verified: number;
  follow_up_notes: string | null;
}

export function ZeroDosePage({ campaign, woredas }: { campaign: Campaign | null; woredas: WoredaItem[] }) {
  const { hasPermission } = useAuth();
  const [zeroDose, setZeroDose] = useState<ChildCohortRow[]>([]);
  const [underVaccinated, setUnderVaccinated] = useState<ChildCohortRow[]>([]);
  const [tab, setTab] = useState<'ZERO_DOSE' | 'UNDER_VACCINATED'>('ZERO_DOSE');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [showAdd, setShowAdd] = useState(false);
  const [woredaId, setWoredaId] = useState(woredas[0]?.id ?? 0);
  const [campaignDayId, setCampaignDayId] = useState(campaign?.days[0]?.id ?? 0);
  const [uniqueCode, setUniqueCode] = useState('');
  const [identified, setIdentified] = useState(1);
  const [linked, setLinked] = useState(1);
  const [vaccinated, setVaccinated] = useState(1);
  const [notes, setNotes] = useState('');

  const loadData = useCallback(async () => {
    if (!campaign) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ zeroDose: ChildCohortRow[]; underVaccinated: ChildCohortRow[] }>(
        `/zero-dose?campaignId=${campaign.id}`
      );
      setZeroDose(res.zeroDose);
      setUnderVaccinated(res.underVaccinated);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load zero-dose records.');
    } finally {
      setLoading(false);
    }
  }, [campaign]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!campaign) return;
    setError(null);
    try {
      await apiRequest('/zero-dose', {
        method: 'POST',
        body: JSON.stringify({
          recordType: tab,
          campaignId: campaign.id,
          campaignDayId: campaignDayId || campaign.days[0]?.id,
          woredaId: woredaId || woredas[0]?.id,
          identifiedCount: identified,
          linkedCount: linked,
          vaccinatedCount: vaccinated,
          uniqueChildCode: uniqueCode || null,
          followUpNotes: notes || null,
        }),
      });
      setShowAdd(false);
      setUniqueCode('');
      setNotes('');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save record.');
    }
  }

  if (!campaign) return null;

  const activeRows = tab === 'ZERO_DOSE' ? zeroDose : underVaccinated;
  const totals = activeRows.reduce(
    (acc, r) => {
      acc.id += Number(r.identified_count || 0);
      acc.lnk += Number(r.linked_count || 0);
      acc.vacc += Number(r.vaccinated_count || 0);
      return acc;
    },
    { id: 0, lnk: 0, vacc: 0 }
  );
  const remaining = Math.max(0, totals.id - totals.vacc);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900">Zero-Dose &amp; Under-Vaccinated Integration</h2>
          <p className="text-xs text-slate-600 mt-0.5">
            {campaign.campaign_year} · {campaign.round_label || `Round ${campaign.round_number}`} — Unique child registry deduplication prevents double-counting across Days 1–{campaign.total_days}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="inline-flex bg-[#F5F7FA] border border-slate-200 p-1 rounded-md text-xs">
            <button
              type="button"
              onClick={() => setTab('ZERO_DOSE')}
              className={`px-3 py-1.5 rounded font-medium ${tab === 'ZERO_DOSE' ? 'bg-white text-[#485EA9] shadow-sm font-bold' : 'text-slate-600'}`}
            >
              Zero-Dose Children
            </button>
            <button
              type="button"
              onClick={() => setTab('UNDER_VACCINATED')}
              className={`px-3 py-1.5 rounded font-medium ${tab === 'UNDER_VACCINATED' ? 'bg-white text-[#485EA9] shadow-sm font-bold' : 'text-slate-600'}`}
            >
              Under-Vaccinated Children
            </button>
          </div>
          {hasPermission('zero_dose:manage') && (
            <button
              type="button"
              onClick={() => {
                setWoredaId(woredas[0]?.id ?? 0);
                setCampaignDayId(campaign.days[0]?.id ?? 0);
                setShowAdd(true);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#485EA9] hover:bg-[#3A99CF] text-white text-xs font-bold rounded transition-colors"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Record Deduplicated Entry</span>
            </button>
          )}
        </div>
      </div>

      {error && <div className="p-3 bg-[#D29441]/10 border border-[#D29441] rounded text-xs text-slate-900">{error}</div>}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">Children Identified</div>
          <div className="text-2xl font-bold tabular-nums text-slate-900 mt-1">{totals.id.toLocaleString()}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">Linked to RI Services</div>
          <div className="text-2xl font-bold tabular-nums text-[#3A99CF] mt-1">{totals.lnk.toLocaleString()}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">Vaccinated</div>
          <div className="text-2xl font-bold tabular-nums text-[#485EA9] mt-1">{totals.vacc.toLocaleString()}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">Remaining Follow-Up</div>
          <div className="text-2xl font-bold tabular-nums text-[#D29441] mt-1">{remaining.toLocaleString()}</div>
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {loading ? (
          <div className="h-36 animate-pulse bg-slate-50" />
        ) : activeRows.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">No entries recorded yet for this category.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <th className="py-2.5 px-3">Day</th>
                  <th className="py-2.5 px-3">Zone / Woreda</th>
                  <th className="py-2.5 px-3">Unique Child Code</th>
                  <th className="py-2.5 px-3 text-right">Identified</th>
                  <th className="py-2.5 px-3 text-right">Linked</th>
                  <th className="py-2.5 px-3 text-right">Vaccinated</th>
                  <th className="py-2.5 px-3 text-right">Remaining</th>
                  <th className="py-2.5 px-3">Follow-Up Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {activeRows.map((r) => {
                  const rem = Math.max(0, Number(r.identified_count) - Number(r.vaccinated_count));
                  return (
                    <tr key={r.id} className="hover:bg-slate-50">
                      <td className="py-2 px-3">{r.day_label || '-'}</td>
                      <td className="py-2 px-3">{r.zone_name} · <span className="font-medium text-slate-900">{r.woreda_name}</span></td>
                      <td className="py-2 px-3 font-mono">{r.unique_child_code || 'Cohort Aggregate'}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{r.identified_count}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{r.linked_count}</td>
                      <td className="py-2 px-3 text-right tabular-nums font-bold text-[#485EA9]">{r.vaccinated_count}</td>
                      <td className="py-2 px-3 text-right tabular-nums font-medium text-[#D29441]">{rem}</td>
                      <td className="py-2 px-3 text-slate-600">{r.follow_up_notes || '-'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {showAdd && (
        <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center p-4 z-50">
          <form onSubmit={handleAdd} className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-5 space-y-3.5">
            <h3 className="text-sm font-semibold text-slate-900">
              Record {tab === 'ZERO_DOSE' ? 'Zero-Dose' : 'Under-Vaccinated'} Child / Cohort
            </h3>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Day</label>
                <select value={campaignDayId} onChange={(e) => setCampaignDayId(Number(e.target.value))} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded">
                  {campaign.days.map((d) => (
                    <option key={d.id} value={d.id}>{d.day_label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Woreda</label>
                <select value={woredaId} onChange={(e) => setWoredaId(Number(e.target.value))} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded">
                  {woredas.map((w) => (
                    <option key={w.id} value={w.id}>{w.zone_name} · {w.name}</option>
                  ))}
                </select>
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Unique Child Code (prevents double-counting across days)</label>
              <input type="text" placeholder={`e.g. OR-ARS-${campaign.campaign_year}-00412`} value={uniqueCode} onChange={(e) => setUniqueCode(e.target.value)} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded" />
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Identified</label>
                <input type="number" min={0} value={identified} onChange={(e) => setIdentified(Number(e.target.value))} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Linked</label>
                <input type="number" min={0} value={linked} onChange={(e) => setLinked(Number(e.target.value))} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Vaccinated</label>
                <input type="number" min={0} value={vaccinated} onChange={(e) => setVaccinated(Number(e.target.value))} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded" />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Follow-Up Notes</label>
              <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded" />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowAdd(false)} className="px-3 py-1.5 text-xs border border-slate-300 rounded">Cancel</button>
              <button type="submit" className="px-3 py-1.5 text-xs bg-[#485EA9] hover:bg-[#3A99CF] text-white rounded font-bold transition-colors">Save Record</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
