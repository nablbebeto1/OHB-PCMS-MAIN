import React, { useCallback, useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { AlertTriangle, MapPin, Save } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiRequest, ApiError } from '../lib/api.ts';
import type { Campaign, ZoneItem } from '../types/pcms.ts';

interface GisPoint {
  settlement_id: number;
  settlement_name: string;
  kebele_name: string | null;
  latitude: number;
  longitude: number;
  coords_verified: boolean;
  is_security_affected: number;
  woreda_id: number;
  woreda_name: string;
  zone_id: number;
  zone_name: string;
  accessibility_status: string | null;
  unreached_population: number;
  vaccinated_0_59m: number;
}

interface UnmappedSettlement {
  settlement_id: number;
  settlement_name: string;
  kebele_name: string | null;
  woreda_name: string;
  zone_name: string;
  accessibility_status: string | null;
  unreached_population: number;
}

interface GisPayload {
  coordinatesAudit: {
    totalSettlements: number;
    verifiedCoordinatesCount: number;
    unverifiedCoordinatesCount: number;
    boundariesVerified: boolean;
    notice: string;
  };
  mappedPoints: GisPoint[];
  unmappedSettlements: UnmappedSettlement[];
  woredas: Array<{
    woreda_id: number;
    woreda_name: string;
    zone_name: string;
    planned_target: number;
    vaccinated_0_59m: number;
    coverage_pct: number;
    security_settlements_count: number;
    inaccessible_count: number;
  }>;
}

export function GisMapPage({
  campaign,
  zones,
}: {
  campaign: Campaign | null;
  zones: ZoneItem[];
}) {
  const { hasPermission } = useAuth();
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapInstanceRef = useRef<L.Map | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);

  const [zoneId, setZoneId] = useState('');
  const [data, setData] = useState<GisPayload | null>(null);
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  // Verified GPS coordinate entry modal/panel for authorized officers
  const [editingSettlement, setEditingSettlement] = useState<UnmappedSettlement | null>(null);
  const [latInput, setLatInput] = useState('');
  const [lngInput, setLngInput] = useState('');

  const loadGisData = useCallback(async () => {
    if (!campaign) return;
    setError(null);
    const qs = new URLSearchParams({ campaignId: String(campaign.id) });
    if (zoneId) qs.set('zoneId', zoneId);
    try {
      const res = await apiRequest<GisPayload>(`/admin/gis-monitoring?${qs.toString()}`);
      setData(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load GIS monitoring data.');
    }
  }, [campaign, zoneId]);

  useEffect(() => {
    loadGisData();
  }, [loadGisData]);

  // Initialize Leaflet Map once
  useEffect(() => {
    if (!mapContainerRef.current || mapInstanceRef.current) return;
    const map = L.map(mapContainerRef.current, {
      center: [7.65, 39.2],
      zoom: 6,
      zoomControl: true,
    });
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 18,
    }).addTo(map);
    layerGroupRef.current = L.layerGroup().addTo(map);
    mapInstanceRef.current = map;

    return () => {
      map.remove();
      mapInstanceRef.current = null;
      layerGroupRef.current = null;
    };
  }, []);

  // Plot strictly verified coordinates onto Leaflet layer
  useEffect(() => {
    if (!layerGroupRef.current || !mapInstanceRef.current || !data) return;
    const group = layerGroupRef.current;
    group.clearLayers();

    const bounds: Array<[number, number]> = [];
    for (const pt of data.mappedPoints) {
      const status = pt.accessibility_status || 'UNCLASSIFIED';
      const fillColor =
        status === 'INACCESSIBLE'
          ? '#D29441'
          : status === 'PARTIALLY_ACCESSIBLE' || status === 'UNDER_ASSESSMENT'
            ? '#485EA9'
            : '#3A99CF';

      const marker = L.circleMarker([pt.latitude, pt.longitude], {
        radius: 7,
        color: '#ffffff',
        weight: 1.5,
        fillColor,
        fillOpacity: 0.9,
      });

      marker.bindPopup(
        `<div class="text-xs space-y-1">
          <div class="font-semibold">${pt.settlement_name}</div>
          <div>${pt.woreda_name}, ${pt.zone_name}</div>
          <div>Status: <strong>${status.replace(/_/g, ' ')}</strong></div>
          <div>Unreached Pop: ${Number(pt.unreached_population || 0).toLocaleString()}</div>
          <div>Vaccinated (0–59m): ${Number(pt.vaccinated_0_59m || 0).toLocaleString()}</div>
          <div class="font-mono text-[10px]">Verified GPS: ${pt.latitude.toFixed(4)}, ${pt.longitude.toFixed(4)}</div>
        </div>`
      );
      marker.addTo(group);
      bounds.push([pt.latitude, pt.longitude]);
    }

    if (bounds.length > 0) {
      mapInstanceRef.current.fitBounds(bounds, { padding: [36, 36], maxZoom: 11 });
    }
  }, [data]);

  async function handleSaveVerifiedCoords(e: React.FormEvent) {
    e.preventDefault();
    if (!editingSettlement) return;
    setError(null);
    setMessage(null);
    try {
      await apiRequest(`/geography/settlements/${editingSettlement.settlement_id}/coordinates`, {
        method: 'PATCH',
        body: JSON.stringify({
          latitude: Number(latInput),
          longitude: Number(lngInput),
          coordsVerified: true,
        }),
      });
      setMessage(`Verified GPS coordinates saved for ${editingSettlement.settlement_name} and plotted on the map.`);
      setEditingSettlement(null);
      setLatInput('');
      setLngInput('');
      await loadGisData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update coordinates.');
    }
  }

  if (!campaign) return null;

  const filteredUnmapped = (data?.unmappedSettlements || []).filter((s) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      s.settlement_name.toLowerCase().includes(q) ||
      s.woreda_name.toLowerCase().includes(q) ||
      s.zone_name.toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900">GIS &amp; Verified Geographical Monitoring</h2>
          <p className="text-xs text-slate-600 mt-0.5">
            {campaign.campaign_year} · {campaign.round_label || `Round ${campaign.round_number}`} — Leaflet spatial view plotting strictly verified field GPS coordinates alongside Woreda coverage &amp; accessibility tracking
          </p>
        </div>
        <select
          value={zoneId}
          onChange={(e) => setZoneId(e.target.value)}
          className="px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white"
        >
          <option value="">All Zones</option>
          {zones.map((z) => (
            <option key={z.id} value={z.id}>{z.name}</option>
          ))}
        </select>
      </div>

      {/* Strict Coordinate Verification Disclosure */}
      {data && (
        <div className="bg-[#D29441]/10 border border-[#D29441] rounded-lg p-3.5 flex items-start gap-3 text-xs text-slate-900">
          <AlertTriangle className="h-4 w-4 shrink-0 text-[#D29441] mt-0.5" />
          <div>
            <div className="font-bold">
              Verified GPS Integrity Policy · {data.coordinatesAudit.verifiedCoordinatesCount} Mapped / {data.coordinatesAudit.unverifiedCoordinatesCount} Awaiting Verified Coordinates
            </div>
            <div className="mt-0.5">{data.coordinatesAudit.notice}</div>
          </div>
        </div>
      )}

      {error && <div className="p-3 bg-[#D29441]/10 border border-[#D29441] rounded text-xs text-slate-900">{error}</div>}
      {message && <div className="p-3 bg-[#3A99CF]/10 border border-[#3A99CF] rounded text-xs text-[#485EA9]">{message}</div>}

      {/* Legend + Leaflet Canvas */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="font-bold text-slate-900 flex items-center gap-1.5">
            <MapPin className="h-4 w-4 text-[#485EA9]" />
            <span>Oromia Polio Campaign Verified Spatial Layer</span>
          </div>
          <div className="flex flex-wrap gap-4 text-[11px] text-slate-600">
            <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-[#3A99CF] inline-block" /> Accessible / Restored</span>
            <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-[#485EA9] inline-block" /> Partial / Under Assessment</span>
            <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-[#D29441] inline-block" /> Inaccessible</span>
          </div>
        </div>
        <div ref={mapContainerRef} className="h-[460px] w-full rounded border border-slate-200 z-0" />
      </div>

      {/* Verified Coordinate Entry Drawer */}
      {editingSettlement && (
        <form onSubmit={handleSaveVerifiedCoords} className="bg-white border border-[#3A99CF] rounded-lg p-4 space-y-3">
          <div className="text-sm font-bold text-slate-900">
            Register Verified Field GPS Coordinates: {editingSettlement.settlement_name} ({editingSettlement.woreda_name}, {editingSettlement.zone_name})
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div>
              <label className="block text-slate-600 mb-1">Latitude (3.0° to 15.0° N)</label>
              <input
                type="number"
                step="0.000001"
                min={3}
                max={15}
                required
                value={latInput}
                onChange={(e) => setLatInput(e.target.value)}
                placeholder="e.g. 7.0412"
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded font-mono"
              />
            </div>
            <div>
              <label className="block text-slate-600 mb-1">Longitude (33.0° to 48.0° E)</label>
              <input
                type="number"
                step="0.000001"
                min={33}
                max={48}
                required
                value={lngInput}
                onChange={(e) => setLngInput(e.target.value)}
                placeholder="e.g. 38.4763"
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded font-mono"
              />
            </div>
            <div className="flex items-end gap-2">
              <button type="submit" className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#485EA9] text-white rounded hover:bg-[#3A99CF] transition-colors font-medium">
                <Save className="h-3.5 w-3.5" />
                <span>Verify &amp; Plot</span>
              </button>
              <button type="button" onClick={() => setEditingSettlement(null)} className="px-3 py-1.5 border border-slate-300 rounded">
                Cancel
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Split Panels: Woreda Spatial Summary + Settlements Pending Verified GPS */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 text-sm font-semibold text-slate-900">
            Woreda Coverage &amp; Security Exposure ({data?.woredas.length || 0})
          </div>
          <div className="overflow-x-auto max-h-[380px] overflow-y-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2 px-3">Zone / Woreda</th>
                  <th className="py-2 px-3 text-right">Coverage</th>
                  <th className="py-2 px-3 text-right">Security Areas</th>
                  <th className="py-2 px-3 text-right">Inaccessible</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(data?.woredas || []).map((w) => (
                  <tr key={w.woreda_id} className="hover:bg-slate-50">
                    <td className="py-2 px-3">
                      <span className="font-medium text-slate-900">{w.woreda_name}</span>
                      <span className="text-slate-500"> · {w.zone_name}</span>
                    </td>
                    <td className="py-2 px-3 text-right tabular-nums">{w.coverage_pct}%</td>
                    <td className="py-2 px-3 text-right tabular-nums">{w.security_settlements_count}</td>
                    <td className="py-2 px-3 text-right tabular-nums font-bold text-[#D29441]">{w.inaccessible_count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-2">
            <span className="text-sm font-semibold text-slate-900">
              Settlements Pending Verified GPS ({filteredUnmapped.length})
            </span>
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search settlement or woreda..."
              className="px-2.5 py-1 text-xs border border-slate-300 rounded w-48"
            />
          </div>
          <div className="overflow-x-auto max-h-[380px] overflow-y-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2 px-3">Settlement</th>
                  <th className="py-2 px-3">Woreda / Zone</th>
                  <th className="py-2 px-3">Status</th>
                  <th className="py-2 px-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredUnmapped.slice(0, 120).map((s) => (
                  <tr key={s.settlement_id} className="hover:bg-slate-50">
                    <td className="py-2 px-3 font-medium text-slate-900">{s.settlement_name}</td>
                    <td className="py-2 px-3 text-slate-600">{s.woreda_name}, {s.zone_name}</td>
                    <td className="py-2 px-3 font-mono text-[11px]">{(s.accessibility_status || 'UNASSIGNED').replace(/_/g, ' ')}</td>
                    <td className="py-2 px-3 text-right">
                      {hasPermission('security_area:manage') && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingSettlement(s);
                            setLatInput('');
                            setLngInput('');
                          }}
                          className="px-2 py-1 border border-slate-300 rounded hover:bg-slate-100"
                        >
                          Add GPS
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
