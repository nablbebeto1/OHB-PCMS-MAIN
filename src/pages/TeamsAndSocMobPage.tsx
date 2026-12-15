import React, { useCallback, useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiRequest, ApiError } from '../lib/api.ts';
import type { Campaign, WoredaItem } from '../types/pcms.ts';

export function TeamsAndSocMobPage({ campaign, woredas }: { campaign: Campaign | null; woredas: WoredaItem[] }) {
  const { hasPermission } = useAuth();
  const [tab, setTab] = useState<'teams' | 'socmob'>('teams');
  const [teams, setTeams] = useState<Array<Record<string, unknown>>>([]);
  const [socDaily, setSocDaily] = useState<Array<Record<string, unknown>>>([]);
  const [socCum, setSocCum] = useState<Array<Record<string, unknown>>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [showModal, setShowModal] = useState(false);
  const [dayId, setDayId] = useState(campaign?.days[0]?.id ?? 0);
  const [woredaId, setWoredaId] = useState(woredas[0]?.id ?? 0);
  const [deployed, setDeployed] = useState(0);
  const [expected, setExpected] = useState(0);
  const [reported, setReported] = useState(0);
  const [geoNote, setGeoNote] = useState('');
  const [perfNote, setPerfNote] = useState('');
  const [hh, setHh] = useState(0);
  const [groupDisc, setGroupDisc] = useState(0);
  const [homeIpc, setHomeIpc] = useState(0);

  const loadData = useCallback(async () => {
    if (!campaign) return;
    setLoading(true);
    setError(null);
    try {
      const [tRes, sRes] = await Promise.all([
        apiRequest<{ teams: Array<Record<string, unknown>> }>(`/operations/teams?campaignId=${campaign.id}`),
        apiRequest<{ daily: Array<Record<string, unknown>>; cumulative: Array<Record<string, unknown>> }>(
          `/operations/social-mobilization?campaignId=${campaign.id}`
        ),
      ]);
      setTeams(tRes.teams);
      setSocDaily(sRes.daily);
      setSocCum(sRes.cumulative);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load teams and social mobilization data.');
    } finally {
      setLoading(false);
    }
  }, [campaign]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!campaign) return;
    setError(null);
    try {
      if (tab === 'teams') {
        await apiRequest('/operations/teams', {
          method: 'POST',
          body: JSON.stringify({
            campaignId: campaign.id,
            campaignDayId: dayId || campaign.days[0]?.id,
            woredaId: woredaId || woredas[0]?.id,
            teamsDeployed: deployed,
            teamsExpectedToReport: expected,
            teamsReported: reported,
            geographicalAssignmentNote: geoNote || null,
            performanceNotes: perfNote || null,
          }),
        });
      } else {
        await apiRequest('/operations/social-mobilization', {
          method: 'POST',
          body: JSON.stringify({
            campaignId: campaign.id,
            campaignDayId: dayId || campaign.days[0]?.id,
            woredaId: woredaId || woredas[0]?.id,
            householdsVisited: hh,
            caregiversGroupDiscussions: groupDisc,
            caregiversHomeIpc: homeIpc,
          }),
        });
      }
      setShowModal(false);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save record.');
    }
  }

  if (!campaign) return null;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900">Vaccination Teams &amp; Social Mobilization</h2>
          <p className="text-xs text-slate-600 mt-0.5">
            {campaign.campaign_year} · {campaign.round_label || `Round ${campaign.round_number}`} — Team reporting completeness, missing reports, and daily/cumulative community engagement
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="inline-flex bg-[#F5F7FA] border border-slate-200 p-1 rounded-md text-xs">
            <button
              type="button"
              onClick={() => setTab('teams')}
              className={`px-3 py-1.5 rounded font-medium ${tab === 'teams' ? 'bg-white text-[#485EA9] shadow-sm font-bold' : 'text-slate-600'}`}
            >
              Vaccination Teams
            </button>
            <button
              type="button"
              onClick={() => setTab('socmob')}
              className={`px-3 py-1.5 rounded font-medium ${tab === 'socmob' ? 'bg-white text-[#485EA9] shadow-sm font-bold' : 'text-slate-600'}`}
            >
              Social Mobilization
            </button>
          </div>
          {((tab === 'teams' && hasPermission('teams:manage')) || (tab === 'socmob' && hasPermission('socmob:manage'))) && (
            <button
              type="button"
              onClick={() => {
                setDayId(campaign.days[0]?.id ?? 0);
                setWoredaId(woredas[0]?.id ?? 0);
                setShowModal(true);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#485EA9] hover:bg-[#3A99CF] text-white text-xs font-bold rounded transition-colors"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{tab === 'teams' ? 'Log Team Performance' : 'Log Social Mobilization'}</span>
            </button>
          )}
        </div>
      </div>

      {error && <div className="p-3 bg-[#D29441]/10 border border-[#D29441] rounded text-xs text-slate-900">{error}</div>}

      {loading ? (
        <div className="h-40 bg-white border border-slate-200 rounded-lg animate-pulse" />
      ) : tab === 'teams' ? (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          {teams.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">No vaccination team performance entries recorded yet.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <th className="py-2.5 px-3">Day</th>
                    <th className="py-2.5 px-3">Zone / Woreda</th>
                    <th className="py-2.5 px-3 text-right">Deployed</th>
                    <th className="py-2.5 px-3 text-right">Expected</th>
                    <th className="py-2.5 px-3 text-right">Reported</th>
                    <th className="py-2.5 px-3 text-right">Missing</th>
                    <th className="py-2.5 px-3">Assignment / Performance</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {teams.map((tm) => (
                    <tr key={String(tm.id)} className="hover:bg-slate-50">
                      <td className="py-2 px-3 font-medium">{String(tm.day_label)}</td>
                      <td className="py-2 px-3">{String(tm.zone_name)} · {String(tm.woreda_name)}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{Number(tm.teams_deployed)}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{Number(tm.teams_expected_to_report)}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums font-medium">{Number(tm.teams_reported)}</td>
                      <td className="py-2 px-3 text-right tabular-nums font-bold text-[#D29441]">{Number(tm.missing_reports)}</td>
                      <td className="py-2 px-3 text-slate-600">
                        {String(tm.geographical_assignment_note || '')} {String(tm.performance_notes || '')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 text-sm font-semibold text-slate-900">
              Cumulative Social Mobilization Reach by Woreda
            </div>
            {socCum.length === 0 ? (
              <div className="p-6 text-xs text-slate-500">No social mobilization records logged yet.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <th className="py-2 px-3">Zone</th>
                      <th className="py-2 px-3">Woreda</th>
                      <th className="py-2 px-3 text-right">HHs Visited</th>
                      <th className="py-2 px-3 text-right">Group Discussions</th>
                      <th className="py-2 px-3 text-right">Home-to-Home IPC</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {socCum.map((c) => (
                      <tr key={String(c.woreda_id)}>
                        <td className="py-2 px-3 text-slate-600">{String(c.zone_name)}</td>
                        <td className="py-2 px-3 font-medium text-slate-900">{String(c.woreda_name)}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">{Number(c.total_households_visited).toLocaleString()}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">{Number(c.total_group_discussions).toLocaleString()}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">{Number(c.total_home_ipc).toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 text-sm font-semibold text-slate-900">Daily Breakdown</div>
            {socDaily.length === 0 ? (
              <div className="p-6 text-xs text-slate-500">No daily records yet.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <th className="py-2 px-3">Day</th>
                      <th className="py-2 px-3">Zone / Woreda</th>
                      <th className="py-2 px-3 text-right">HHs Visited</th>
                      <th className="py-2 px-3 text-right">Group Discussions</th>
                      <th className="py-2 px-3 text-right">Home IPC</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {socDaily.map((d) => (
                      <tr key={String(d.id)}>
                        <td className="py-2 px-3">{String(d.day_label)}</td>
                        <td className="py-2 px-3">{String(d.zone_name)} · {String(d.woreda_name)}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">{Number(d.households_visited).toLocaleString()}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">{Number(d.caregivers_group_discussions).toLocaleString()}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">{Number(d.caregivers_home_ipc).toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {showModal && (
        <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center p-4 z-50">
          <form onSubmit={handleSave} className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-5 space-y-3.5">
            <h3 className="text-sm font-semibold text-slate-900">
              {tab === 'teams' ? 'Record Daily Vaccination Teams' : 'Record Daily Social Mobilization'}
            </h3>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Day</label>
                <select value={dayId} onChange={(e) => setDayId(Number(e.target.value))} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded">
                  {campaign.days.map((d) => <option key={d.id} value={d.id}>{d.day_label}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Woreda</label>
                <select value={woredaId} onChange={(e) => setWoredaId(Number(e.target.value))} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded">
                  {woredas.map((w) => <option key={w.id} value={w.id}>{w.zone_name} · {w.name}</option>)}
                </select>
              </div>
            </div>
            {tab === 'teams' ? (
              <>
                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs text-slate-700 mb-1">Deployed</label>
                    <input type="number" min={0} value={deployed} onChange={(e) => setDeployed(Number(e.target.value))} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded" />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-700 mb-1">Expected</label>
                    <input type="number" min={0} value={expected} onChange={(e) => setExpected(Number(e.target.value))} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded" />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-700 mb-1">Reported</label>
                    <input type="number" min={0} value={reported} onChange={(e) => setReported(Number(e.target.value))} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded" />
                  </div>
                </div>
                <div>
                  <label className="block text-xs text-slate-700 mb-1">Geographical Assignment</label>
                  <input type="text" value={geoNote} onChange={(e) => setGeoNote(e.target.value)} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded" />
                </div>
                <div>
                  <label className="block text-xs text-slate-700 mb-1">Performance Notes</label>
                  <input type="text" value={perfNote} onChange={(e) => setPerfNote(e.target.value)} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded" />
                </div>
              </>
            ) : (
              <div className="space-y-2.5">
                <div>
                  <label className="block text-xs text-slate-700 mb-1"># of HHs visited by social mobilizers</label>
                  <input type="number" min={0} value={hh} onChange={(e) => setHh(Number(e.target.value))} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded" />
                </div>
                <div>
                  <label className="block text-xs text-slate-700 mb-1"># of parents/caregivers in group discussions</label>
                  <input type="number" min={0} value={groupDisc} onChange={(e) => setGroupDisc(Number(e.target.value))} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded" />
                </div>
                <div>
                  <label className="block text-xs text-slate-700 mb-1"># of parents/caregivers reached via home-to-home IPC</label>
                  <input type="number" min={0} value={homeIpc} onChange={(e) => setHomeIpc(Number(e.target.value))} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded" />
                </div>
              </div>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowModal(false)} className="px-3 py-1.5 text-xs border border-slate-300 rounded">Cancel</button>
              <button type="submit" className="px-3 py-1.5 text-xs bg-[#485EA9] hover:bg-[#3A99CF] text-white rounded font-bold transition-colors">Save</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
