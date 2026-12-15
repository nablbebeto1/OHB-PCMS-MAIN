import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { MapPin, Plus } from 'lucide-react';
import { AccessibilityStatusText } from '../components/StatusText.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { apiRequest, ApiError } from '../lib/api.ts';
import type { Campaign, WoredaItem, ZoneItem } from '../types/pcms.ts';

interface SecurityAreaRow {
  id: number;
  woreda_id: number;
  settlement_id: number;
  source_sn: number | null;
  security_classification: string;
  accessibility_status: string;
  unreached_population: number;
  sub_zone_note: string | null;
  last_status_update: string;
  operational_remarks: string | null;
  responsible_officer_name: string | null;
  settlement_name: string;
  kebele_name: string | null;
  latitude: number | null;
  longitude: number | null;
  coords_verified: boolean;
  woreda_name: string;
  zone_id: number;
  zone_name: string;
  total_planned_target: number;
  total_vaccinated_0_59m: number;
  total_vaccinated_60_120m: number;
}

export function SecurityAreasPage({
  campaign,
  zones,
  woredas,
}: {
  campaign: Campaign | null;
  zones: ZoneItem[];
  woredas: WoredaItem[];
}) {
  const { hasPermission } = useAuth();
  const [areas, setAreas] = useState<SecurityAreaRow[]>([]);
  const [summary, setSummary] = useState<{
    totalSettlements: number;
    statusCounts: Record<string, number>;
    totalUnreachedPopulation: number;
    verifiedCoordinatesCount: number;
  } | null>(null);
  const [zoneId, setZoneId] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [search, setSearch] = useState('');
  const [viewMode, setViewMode] = useState<'table' | 'map'>('table');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Edit modal
  const [editing, setEditing] = useState<SecurityAreaRow | null>(null);
  const [editStatus, setEditStatus] = useState('UNDER_ASSESSMENT');
  const [editClass, setEditClass] = useState('CONFLICT_AFFECTED');
  const [editUnreached, setEditUnreached] = useState(0);
  const [editOfficer, setEditOfficer] = useState('');
  const [editRemarks, setEditRemarks] = useState('');
  const [editLat, setEditLat] = useState('');
  const [editLng, setEditLng] = useState('');

  // Add modal
  const [showAdd, setShowAdd] = useState(false);
  const [newWoredaId, setNewWoredaId] = useState(woredas[0]?.id ?? 0);
  const [newSettlement, setNewSettlement] = useState('');
  const [newStatus, setNewStatus] = useState('UNDER_ASSESSMENT');
  const [newUnreached, setNewUnreached] = useState(0);
  const [newRemarks, setNewRemarks] = useState('');

  const loadAreas = useCallback(async () => {
    if (!campaign) return;
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ campaignId: String(campaign.id) });
      if (zoneId) qs.set('zoneId', zoneId);
      if (statusFilter) qs.set('status', statusFilter);
      if (search.trim()) qs.set('search', search.trim());

      const res = await apiRequest<{
        areas: SecurityAreaRow[];
        summary: typeof summary;
      }>(`/security-areas?${qs.toString()}`);
      setAreas(res.areas);
      setSummary(res.summary);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load security-affected settlements.');
    } finally {
      setLoading(false);
    }
  }, [campaign, zoneId, statusFilter, search]);

  useEffect(() => {
    loadAreas();
  }, [loadAreas]);

  const mappedAreas = useMemo(
    () => areas.filter((a) => a.coords_verified && a.latitude != null && a.longitude != null),
    [areas]
  );

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editing) return;
    setError(null);
    try {
      await apiRequest(`/security-areas/${editing.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          accessibilityStatus: editStatus,
          securityClassification: editClass,
          unreachedPopulation: editUnreached,
          responsibleOfficerName: editOfficer,
          operationalRemarks: editRemarks,
        }),
      });
      if (editLat.trim() !== '' && editLng.trim() !== '') {
        await apiRequest(`/geography/settlements/${editing.settlement_id}/coordinates`, {
          method: 'PATCH',
          body: JSON.stringify({
            latitude: Number(editLat),
            longitude: Number(editLng),
            coordsVerified: true,
          }),
        });
      }
      setEditing(null);
      await loadAreas();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update settlement status.');
    }
  }

  async function handleAddSettlement(e: React.FormEvent) {
    e.preventDefault();
    if (!campaign) return;
    setError(null);
    try {
      await apiRequest('/security-areas', {
        method: 'POST',
        body: JSON.stringify({
          campaignId: campaign.id,
          woredaId: newWoredaId || woredas[0]?.id,
          settlementName: newSettlement,
          accessibilityStatus: newStatus,
          unreachedPopulation: newUnreached,
          operationalRemarks: newRemarks,
        }),
      });
      setShowAdd(false);
      setNewSettlement('');
      setNewRemarks('');
      await loadAreas();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to add settlement.');
    }
  }

  if (!campaign) return null;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900">Security-Affected Settlements</h2>
          <p className="text-xs text-slate-600 mt-0.5">
            {campaign.campaign_year} · {campaign.round_label || `Round ${campaign.round_number}`} — 621 baseline settlements (including auto-unshifted Arsi Zone records) · Accessibility &amp; unreached population tracking
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="inline-flex bg-[#F5F7FA] border border-slate-200 p-1 rounded-md text-xs">
            <button
              type="button"
              onClick={() => setViewMode('table')}
              className={`px-3 py-1.5 rounded font-medium ${viewMode === 'table' ? 'bg-white text-[#485EA9] shadow-sm font-bold' : 'text-slate-600'}`}
            >
              Settlements Registry
            </button>
            <button
              type="button"
              onClick={() => setViewMode('map')}
              className={`px-3 py-1.5 rounded font-medium ${viewMode === 'map' ? 'bg-white text-[#485EA9] shadow-sm font-bold' : 'text-slate-600'}`}
            >
              Verified Coordinate Map ({summary?.verifiedCoordinatesCount ?? 0})
            </button>
          </div>
          {hasPermission('security_area:manage') && (
            <button
              type="button"
              onClick={() => {
                setNewWoredaId(woredas[0]?.id ?? 0);
                setShowAdd(true);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 bg-[#485EA9] hover:bg-[#3A99CF] text-white text-xs font-bold rounded transition-colors"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Register Settlement</span>
            </button>
          )}
        </div>
      </div>

      {error && <div className="p-3 bg-[#D29441]/10 border border-[#D29441] rounded text-xs text-slate-900">{error}</div>}

      {/* Summary Strip */}
      {summary && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          <div className="bg-white border border-slate-200 rounded-lg p-3">
            <div className="text-xs text-slate-500">Total Settlements</div>
            <div className="text-lg font-bold tabular-nums text-slate-900">{summary.totalSettlements}</div>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-3">
            <div className="text-xs text-[#3A99CF] font-medium">Accessible / Restored</div>
            <div className="text-lg font-bold tabular-nums text-[#3A99CF]">
              {(summary.statusCounts.ACCESSIBLE || 0) + (summary.statusCounts.ACCESS_RESTORED || 0)}
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-3">
            <div className="text-xs text-[#485EA9] font-medium">Partially Accessible</div>
            <div className="text-lg font-bold tabular-nums text-[#485EA9]">{summary.statusCounts.PARTIALLY_ACCESSIBLE || 0}</div>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-3">
            <div className="text-xs text-[#D29441] font-medium">Inaccessible</div>
            <div className="text-lg font-bold tabular-nums text-[#D29441]">{summary.statusCounts.INACCESSIBLE || 0}</div>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-3">
            <div className="text-xs text-slate-500">Under Assessment</div>
            <div className="text-lg font-bold tabular-nums text-slate-900">{summary.statusCounts.UNDER_ASSESSMENT || 0}</div>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg p-3">
            <div className="text-xs text-slate-500">Unreached Population</div>
            <div className="text-lg font-bold tabular-nums text-slate-900">{summary.totalUnreachedPopulation.toLocaleString()}</div>
          </div>
        </div>
      )}

      {/* Filter Bar */}
      <div className="bg-white border border-slate-200 rounded-lg p-3.5 flex flex-wrap items-center gap-3">
        <select value={zoneId} onChange={(e) => setZoneId(e.target.value)} className="px-3 py-1.5 text-xs border border-slate-300 rounded bg-white">
          <option value="">All Zones</option>
          {zones.map((z) => (
            <option key={z.id} value={z.id}>{z.name}</option>
          ))}
        </select>
        <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="px-3 py-1.5 text-xs border border-slate-300 rounded bg-white">
          <option value="">All Accessibility Statuses</option>
          <option value="ACCESSIBLE">Accessible</option>
          <option value="PARTIALLY_ACCESSIBLE">Partially Accessible</option>
          <option value="INACCESSIBLE">Inaccessible</option>
          <option value="ACCESS_RESTORED">Access Restored</option>
          <option value="UNDER_ASSESSMENT">Under Assessment</option>
        </select>
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search settlement or woreda..."
          className="px-3 py-1.5 text-xs border border-slate-300 rounded w-64"
        />
      </div>

      {viewMode === 'map' ? (
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">Verified Settlement Coordinates (Oromia Bounding Box: 3°–11°N, 34°–43°E)</h3>
            <span className="text-xs text-slate-500">{mappedAreas.length} verified coordinate points</span>
          </div>
          {mappedAreas.length === 0 ? (
            <div className="p-8 text-center border border-dashed border-slate-300 rounded bg-slate-50">
              <MapPin className="h-6 w-6 text-slate-400 mx-auto mb-2" />
              <p className="text-sm text-slate-700 font-medium">No verified GPS coordinates recorded yet</p>
              <p className="text-xs text-slate-500 mt-1 max-w-lg mx-auto">
                The baseline Security Affected Areas CSV does not include latitude/longitude coordinates. Use "Update" on any settlement to enter verified field GPS coordinates without synthetic placement.
              </p>
            </div>
          ) : (
            <div className="relative w-full h-80 bg-slate-50 border border-slate-200 rounded overflow-hidden">
              <svg viewBox="0 0 800 400" className="w-full h-full">
                {/* Simple latitude/longitude graticule */}
                {[100, 200, 300].map((y) => (
                  <line key={y} x1={0} y1={y} x2={800} y2={y} stroke="#e2e8f0" strokeDasharray="4 4" />
                ))}
                {[200, 400, 600].map((x) => (
                  <line key={x} x1={x} y1={0} x2={x} y2={400} stroke="#e2e8f0" strokeDasharray="4 4" />
                ))}
                {mappedAreas.map((a) => {
                  const x = ((Number(a.longitude) - 34) / (43 - 34)) * 760 + 20;
                  const y = 380 - ((Number(a.latitude) - 3.5) / (10.5 - 3.5)) * 360;
                  const color =
                    a.accessibility_status === 'INACCESSIBLE'
                      ? '#D29441'
                      : a.accessibility_status === 'PARTIALLY_ACCESSIBLE'
                        ? '#485EA9'
                        : '#3A99CF';
                  return (
                    <g key={a.id}>
                      <circle cx={x} cy={y} r={5} fill={color} stroke="#fff" strokeWidth={1.5} />
                      <title>{`${a.settlement_name} (${a.woreda_name}) · ${a.accessibility_status} · ${a.latitude}, ${a.longitude}`}</title>
                    </g>
                  );
                })}
              </svg>
            </div>
          )}
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          {loading ? (
            <div className="h-48 animate-pulse bg-slate-50" />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <th className="py-2.5 px-3 font-medium">S.N</th>
                    <th className="py-2.5 px-3 font-medium">Zone / Woreda</th>
                    <th className="py-2.5 px-3 font-medium">Settlement</th>
                    <th className="py-2.5 px-3 font-medium">Accessibility</th>
                    <th className="py-2.5 px-3 font-medium text-right">Unreached</th>
                    <th className="py-2.5 px-3 font-medium text-right">Vacc (0–59m)</th>
                    <th className="py-2.5 px-3 font-medium">Officer &amp; Remarks</th>
                    <th className="py-2.5 px-3 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {areas.slice(0, 200).map((a) => (
                    <tr key={a.id} className="hover:bg-slate-50">
                      <td className="py-2 px-3 font-mono tabular-nums text-slate-500">{a.source_sn ?? '-'}</td>
                      <td className="py-2 px-3">
                        <div className="font-medium text-slate-800">{a.zone_name}</div>
                        <div className="text-slate-500">{a.woreda_name}</div>
                      </td>
                      <td className="py-2 px-3">
                        <div className="font-medium text-slate-900">{a.settlement_name}</div>
                        {a.sub_zone_note && <div className="text-slate-500">Note: {a.sub_zone_note}</div>}
                        {a.coords_verified && (
                          <div className="font-mono text-[#3A99CF]">{a.latitude?.toFixed(4)}, {a.longitude?.toFixed(4)}</div>
                        )}
                      </td>
                      <td className="py-2 px-3">
                        <AccessibilityStatusText status={a.accessibility_status} />
                        <div className="text-slate-400 font-mono mt-0.5">{String(a.last_status_update).slice(0, 10)}</div>
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{Number(a.unreached_population).toLocaleString()}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{Number(a.total_vaccinated_0_59m).toLocaleString()}</td>
                      <td className="py-2 px-3 max-w-[240px]">
                        {a.responsible_officer_name && <div className="font-medium text-slate-700">{a.responsible_officer_name}</div>}
                        <div className="text-slate-500 truncate" title={a.operational_remarks || ''}>{a.operational_remarks || '-'}</div>
                      </td>
                      <td className="py-2 px-3 text-right">
                        {hasPermission('security_area:manage') && (
                          <button
                            type="button"
                            onClick={() => {
                              setEditing(a);
                              setEditStatus(a.accessibility_status);
                              setEditClass(a.security_classification);
                              setEditUnreached(a.unreached_population);
                              setEditOfficer(a.responsible_officer_name || '');
                              setEditRemarks(a.operational_remarks || '');
                              setEditLat(a.latitude != null ? String(a.latitude) : '');
                              setEditLng(a.longitude != null ? String(a.longitude) : '');
                            }}
                            className="px-2.5 py-1 border border-slate-300 rounded text-slate-700 hover:bg-slate-100"
                          >
                            Update
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {areas.length > 200 && (
                <div className="p-3 text-xs text-slate-500 bg-slate-50 border-t border-slate-200">
                  Showing first 200 of {areas.length} matching settlements. Filter by Zone or search term to narrow results.
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {editing && (
        <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center p-4 z-50">
          <form onSubmit={handleSaveEdit} className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-5 space-y-3.5">
            <h3 className="text-sm font-semibold text-slate-900">
              Update Security Status · {editing.settlement_name} ({editing.woreda_name})
            </h3>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Accessibility Status</label>
                <select value={editStatus} onChange={(e) => setEditStatus(e.target.value)} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded">
                  <option value="ACCESSIBLE">Accessible</option>
                  <option value="PARTIALLY_ACCESSIBLE">Partially Accessible</option>
                  <option value="INACCESSIBLE">Inaccessible</option>
                  <option value="ACCESS_RESTORED">Access Restored</option>
                  <option value="UNDER_ASSESSMENT">Under Assessment</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Unreached Population</label>
                <input type="number" min={0} value={editUnreached} onChange={(e) => setEditUnreached(Number(e.target.value))} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Classification</label>
                <input type="text" value={editClass} onChange={(e) => setEditClass(e.target.value)} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Responsible Officer</label>
                <input type="text" value={editOfficer} onChange={(e) => setEditOfficer(e.target.value)} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Verified Lat (optional)</label>
                <input type="number" step="0.0001" value={editLat} onChange={(e) => setEditLat(e.target.value)} placeholder="e.g. 8.5400" className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Verified Lng (optional)</label>
                <input type="number" step="0.0001" value={editLng} onChange={(e) => setEditLng(e.target.value)} placeholder="e.g. 39.2700" className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded" />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Operational Remarks</label>
              <textarea rows={2} value={editRemarks} onChange={(e) => setEditRemarks(e.target.value)} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded" />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setEditing(null)} className="px-3 py-1.5 text-xs border border-slate-300 rounded">Cancel</button>
              <button type="submit" className="px-3 py-1.5 text-xs bg-[#485EA9] hover:bg-[#3A99CF] text-white rounded font-bold transition-colors">Save Status</button>
            </div>
          </form>
        </div>
      )}

      {showAdd && (
        <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center p-4 z-50">
          <form onSubmit={handleAddSettlement} className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-5 space-y-3.5">
            <h3 className="text-sm font-semibold text-slate-900">Register Security-Affected Settlement</h3>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Woreda</label>
              <select value={newWoredaId} onChange={(e) => setNewWoredaId(Number(e.target.value))} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded">
                {woredas.map((w) => (
                  <option key={w.id} value={w.id}>{w.zone_name} · {w.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Settlement Name</label>
              <input type="text" required value={newSettlement} onChange={(e) => setNewSettlement(e.target.value)} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Accessibility Status</label>
                <select value={newStatus} onChange={(e) => setNewStatus(e.target.value)} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded">
                  <option value="UNDER_ASSESSMENT">Under Assessment</option>
                  <option value="INACCESSIBLE">Inaccessible</option>
                  <option value="PARTIALLY_ACCESSIBLE">Partially Accessible</option>
                  <option value="ACCESSIBLE">Accessible</option>
                  <option value="ACCESS_RESTORED">Access Restored</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Unreached Pop.</label>
                <input type="number" min={0} value={newUnreached} onChange={(e) => setNewUnreached(Number(e.target.value))} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded" />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Operational Remarks</label>
              <textarea rows={2} value={newRemarks} onChange={(e) => setNewRemarks(e.target.value)} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded" />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowAdd(false)} className="px-3 py-1.5 text-xs border border-slate-300 rounded">Cancel</button>
              <button type="submit" className="px-3 py-1.5 text-xs bg-[#485EA9] hover:bg-[#3A99CF] text-white rounded font-bold transition-colors">Register</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
