import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileCheck2,
  GitCompare,
  History,
  Layers,
  Link2,
  Save,
  Search,
  ShieldAlert,
  Upload,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiRequest, ApiError, getAccessToken, resolveApiBase } from '../lib/api.ts';

interface AdminStructureMeta {
  id: number;
  code: string;
  shortCode: 'NEW' | 'OLD';
  name: string;
  description: string | null;
  version?: string;
  sourceChecksum?: string | null;
  isSystemPreserved: boolean;
  isActive: boolean;
  updatedAt: string;
  stats: {
    totalUnits: number;
    zonesCount: number;
    administrationsCount: number;
    distinctWoredasCount: number;
    mappedCount: number;
    unmappedCount: number;
    unmatchedCount: number;
  };
}

interface CompareNewUnit {
  id: number;
  zone_town_city: string;
  administration: string;
  administration_full_name: string;
  woreda_name: string;
  display_order: number | null;
  mapping_status: 'UNMAPPED' | 'CONFIRMED' | 'UNMATCHED';
  old_woreda_id: number | null;
  mapping_notes: string | null;
  mapped_old_woreda_name: string | null;
  mapped_old_zone_name: string | null;
  exactCandidate: {
    woredaId: number;
    woredaName: string;
    zoneName: string;
  } | null;
}

interface OldWoredaRef {
  woreda_id: number;
  woreda_name: string;
  zone_id: number;
  zone_name: string;
  region_name: string;
}

interface ComparePayload {
  summary: {
    newTotalUnits: number;
    newZonesCount: number;
    newAdministrationsCount: number;
    newDistinctWoredasCount: number;
    oldZonesCount: number;
    oldWoredasCount: number;
    confirmedMappings: number;
    unmappedNewUnits: number;
    unmatchedNewUnits: number;
    unmappedOldWoredasCount: number;
  };
  duplicateWoredasAcrossNew: Array<{
    woredaName: string;
    occurrences: Array<{
      id: number;
      zoneTownCity: string;
      administration: string;
      administrationFullName: string;
    }>;
  }>;
  newUnits: CompareNewUnit[];
  oldWoredas: OldWoredaRef[];
  unmappedOldWoredas: OldWoredaRef[];
}

interface ImportHistoryRow {
  id: number;
  structure_code: string;
  structure_name: string;
  file_name: string;
  file_checksum_sha256: string;
  total_rows: number;
  valid_rows: number;
  error_rows: number;
  duplicate_rows: number;
  imported_rows: number;
  status: string;
  validation_summary_json: string;
  imported_by_name: string;
  created_at: string;
}

interface CsvValidationSummary {
  ok: boolean;
  fileName: string;
  checksumSha256: string;
  totalRows: number;
  validRows: number;
  errorRows: number;
  duplicateRows: number;
  uniqueZonesCount: number;
  uniqueAdministrationsCount: number;
  uniqueAdminFullNamesCount: number;
  uniqueWoredasCount: number;
  duplicateWoredaNamesAcrossGroupings: Array<{
    woredaName: string;
    occurrences: Array<{ rowNumber: number; zoneTownCity: string; administration: string; administrationFullName: string }>;
  }>;
  errors: Array<{ rowNumber: number; reason: string; raw?: string }>;
}

export function AdminStructuresPage() {
  const { user } = useAuth();
  const [subTab, setSubTab] = useState<'new' | 'old' | 'compare' | 'import'>('new');
  const [structures, setStructures] = useState<AdminStructureMeta[]>([]);
  const [compareData, setCompareData] = useState<ComparePayload | null>(null);
  const [importHistory, setImportHistory] = useState<ImportHistoryRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  // Filters for New & Old Tabs
  const [newSearch, setNewSearch] = useState('');
  const [newZoneFilter, setNewZoneFilter] = useState('');
  const [newAdminFilter, setNewAdminFilter] = useState('');
  const [oldSearch, setOldSearch] = useState('');
  const [oldZoneFilter, setOldZoneFilter] = useState('');

  // Mapping Tab State
  const [mappingFilterStatus, setMappingFilterStatus] = useState<'ALL' | 'UNMAPPED' | 'CONFIRMED' | 'UNMATCHED'>('ALL');
  const [mappingSearch, setMappingSearch] = useState('');
  const [draftMappings, setDraftMappings] = useState<
    Record<number, { mappingStatus: 'UNMAPPED' | 'CONFIRMED' | 'UNMATCHED'; oldWoredaId: number | null; notes: string }>
  >({});
  const [savingMappings, setSavingMappings] = useState(false);

  // CSV Validation & Import State
  const [csvFile, setCsvFile] = useState<File | null>(null);
  const [validationReport, setValidationReport] = useState<CsvValidationSummary | null>(null);
  const [validatingCsv, setValidatingCsv] = useState(false);
  const [importingCsv, setImportingCsv] = useState(false);

  const loadAll = useCallback(async () => {
    if (user?.roleCode !== 'SUPER_ADMIN') return;
    setLoading(true);
    setError(null);
    try {
      const [sRes, cRes, hRes] = await Promise.all([
        apiRequest<{ structures: AdminStructureMeta[] }>('/admin-structures'),
        apiRequest<ComparePayload>('/admin-structures/compare'),
        apiRequest<{ history: ImportHistoryRow[] }>('/admin-structures/imports'),
      ]);
      setStructures(sRes.structures);
      setCompareData(cRes);
      setImportHistory(hRes.history);
      setDraftMappings({});
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load administrative structures.');
    } finally {
      setLoading(false);
    }
  }, [user?.roleCode]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const newUnits = compareData?.newUnits || [];
  const oldWoredas = compareData?.oldWoredas || [];

  const newZoneOptions = useMemo(
    () => Array.from(new Set(newUnits.map((u) => u.zone_town_city))),
    [newUnits]
  );
  const newAdminOptions = useMemo(() => {
    const filtered = newZoneFilter ? newUnits.filter((u) => u.zone_town_city === newZoneFilter) : newUnits;
    return Array.from(
      new Map(filtered.map((u) => [u.administration, `${u.administration_full_name} (${u.administration})`])).entries()
    );
  }, [newUnits, newZoneFilter]);

  const filteredNewUnits = useMemo(() => {
    const q = newSearch.trim().toLowerCase();
    return newUnits.filter((u) => {
      if (newZoneFilter && u.zone_town_city !== newZoneFilter) return false;
      if (newAdminFilter && u.administration !== newAdminFilter) return false;
      if (
        q &&
        !u.woreda_name.toLowerCase().includes(q) &&
        !u.administration_full_name.toLowerCase().includes(q) &&
        !u.zone_town_city.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [newUnits, newZoneFilter, newAdminFilter, newSearch]);

  const oldZoneOptions = useMemo(
    () => Array.from(new Set(oldWoredas.map((w) => w.zone_name))).sort(),
    [oldWoredas]
  );
  const filteredOldWoredas = useMemo(() => {
    const q = oldSearch.trim().toLowerCase();
    return oldWoredas.filter((w) => {
      if (oldZoneFilter && w.zone_name !== oldZoneFilter) return false;
      if (q && !w.woreda_name.toLowerCase().includes(q) && !w.zone_name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [oldWoredas, oldZoneFilter, oldSearch]);

  const filteredMappingUnits = useMemo(() => {
    const q = mappingSearch.trim().toLowerCase();
    return newUnits.filter((u) => {
      const effectiveStatus = draftMappings[u.id]?.mappingStatus ?? u.mapping_status;
      if (mappingFilterStatus !== 'ALL' && effectiveStatus !== mappingFilterStatus) return false;
      if (
        q &&
        !u.woreda_name.toLowerCase().includes(q) &&
        !u.administration_full_name.toLowerCase().includes(q) &&
        !u.zone_town_city.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [newUnits, draftMappings, mappingFilterStatus, mappingSearch]);

  if (user?.roleCode !== 'SUPER_ADMIN') {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-6 flex items-center gap-3 text-sm text-slate-700">
        <ShieldAlert className="h-5 w-5 text-[#D29441]" />
        <span>403 Restricted: Administrative Structure management &amp; mapping are restricted strictly to Super Administrators.</span>
      </div>
    );
  }

  function updateDraftMapping(
    u: CompareNewUnit,
    patch: Partial<{ mappingStatus: 'UNMAPPED' | 'CONFIRMED' | 'UNMATCHED'; oldWoredaId: number | null; notes: string }>
  ) {
    setDraftMappings((prev) => {
      const base = prev[u.id] ?? {
        mappingStatus: u.mapping_status,
        oldWoredaId: u.old_woreda_id,
        notes: u.mapping_notes || '',
      };
      return {
        ...prev,
        [u.id]: { ...base, ...patch },
      };
    });
  }

  async function handleSaveMappings() {
    const entries = Object.entries(draftMappings);
    if (entries.length === 0) return;
    setSavingMappings(true);
    setError(null);
    setMessage(null);
    try {
      const payload = entries.map(([newUnitId, v]) => ({
        newUnitId: Number(newUnitId),
        mappingStatus: v.mappingStatus,
        oldWoredaId: v.mappingStatus === 'CONFIRMED' ? v.oldWoredaId : null,
        notes: v.notes || null,
      }));
      const res = await apiRequest<{ ok: boolean; updatedCount: number }>('/admin-structures/mappings', {
        method: 'PUT',
        body: JSON.stringify({ mappings: payload }),
      });
      setMessage(`Saved ${res.updatedCount} controlled administrative mapping update(s) successfully.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save controlled mappings.');
    } finally {
      setSavingMappings(false);
    }
  }

  async function runCsvValidation(useBundled: boolean) {
    if (!useBundled && !csvFile) return;
    setValidatingCsv(true);
    setError(null);
    setMessage(null);
    try {
      const token = getAccessToken();
      let res: Response;
      if (useBundled) {
        res = await fetch(`${resolveApiBase()}/admin-structures/new/validate`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            'X-Requested-With': 'OHB-PCMS',
          },
          credentials: 'include',
          body: JSON.stringify({ useBundled: true }),
        });
      } else {
        const fd = new FormData();
        fd.append('file', csvFile!);
        res = await fetch(`${resolveApiBase()}/admin-structures/new/validate`, {
          method: 'POST',
          headers: {
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            'X-Requested-With': 'OHB-PCMS',
          },
          credentials: 'include',
          body: fd,
        });
      }
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'CSV validation failed.');
      setValidationReport(data.validation);
      setMessage(
        data.validation.ok
          ? `CSV validated cleanly (${data.validation.validRows} rows, ${data.validation.uniqueZonesCount} Zone/Town/City, ${data.validation.uniqueAdministrationsCount} Administrations).`
          : `CSV validation detected ${data.validation.errorRows} error(s).`
      );
    } catch (err) {
      setError((err as Error).message || 'Failed to validate CSV.');
    } finally {
      setValidatingCsv(false);
    }
  }

  async function runCsvImport(useBundled: boolean) {
    if (!useBundled && !csvFile) return;
    setImportingCsv(true);
    setError(null);
    setMessage(null);
    try {
      const token = getAccessToken();
      let res: Response;
      if (useBundled) {
        res = await fetch(`${resolveApiBase()}/admin-structures/new/import`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            'X-Requested-With': 'OHB-PCMS',
          },
          credentials: 'include',
          body: JSON.stringify({ useBundled: true }),
        });
      } else {
        const fd = new FormData();
        fd.append('file', csvFile!);
        res = await fetch(`${resolveApiBase()}/admin-structures/new/import`, {
          method: 'POST',
          headers: {
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            'X-Requested-With': 'OHB-PCMS',
          },
          credentials: 'include',
          body: fd,
        });
      }
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'CSV import failed.');
      setValidationReport(data.validation);
      setMessage(
        `New Oromia Administrative Structure imported (${data.importedCount} units). Preserved ${data.preservedMappingsCount} confirmed mapping(s). Old Oromia structure untouched.`
      );
      await loadAll();
    } catch (err) {
      setError((err as Error).message || 'Failed to import New Oromia Structure CSV.');
    } finally {
      setImportingCsv(false);
    }
  }

  const newMeta = structures.find((s) => s.code === 'NEW_OROMIA');
  const oldMeta = structures.find((s) => s.code === 'OLD_OROMIA');
  const pendingDraftCount = Object.keys(draftMappings).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-[#485EA9]">Oromia Administrative Structures (New &amp; Old)</h2>
          <p className="text-xs text-slate-600 mt-0.5">
            Inspect New vs. Preserved Old Oromia administrative hierarchies, manage controlled mapping, and validate/import authoritative CSV datasets
          </p>
        </div>
      </div>

      {error && <div className="p-3 bg-[#D29441]/10 border border-[#D29441] rounded text-xs text-slate-900">{error}</div>}
      {message && <div className="p-3 bg-[#3A99CF]/10 border border-[#3A99CF] rounded text-xs text-[#485EA9] font-medium">{message}</div>}

      {/* Top Comparison Summary Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-4 border-t-4 border-t-[#3A99CF] space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-[#485EA9]">{newMeta?.name || 'New Oromia Administrative Structure'}</h3>
            <span className="text-[11px] font-bold px-2 py-0.5 rounded bg-[#3A99CF]/15 text-[#485EA9] tabular-nums">
              {newMeta?.version || '2026.1'}
              {newMeta?.sourceChecksum ? ` · #${newMeta.sourceChecksum.slice(0, 8)}` : ''}
            </span>
          </div>
          <p className="text-xs text-slate-600">{newMeta?.description}</p>
          <div className="grid grid-cols-4 gap-2 pt-1 text-xs tabular-nums">
            <div>
              <div className="text-slate-500">Total Units</div>
              <div className="text-lg font-bold text-slate-900">{newMeta?.stats.totalUnits ?? 0}</div>
            </div>
            <div>
              <div className="text-slate-500">Zone / Town / City</div>
              <div className="text-lg font-bold text-[#485EA9]">{newMeta?.stats.zonesCount ?? 0}</div>
            </div>
            <div>
              <div className="text-slate-500">Administrations</div>
              <div className="text-lg font-bold text-[#3A99CF]">{newMeta?.stats.administrationsCount ?? 0}</div>
            </div>
            <div>
              <div className="text-slate-500">Confirmed Maps</div>
              <div className="text-lg font-bold text-slate-900">
                {newMeta?.stats.mappedCount ?? 0} / {newMeta?.stats.totalUnits ?? 0}
              </div>
            </div>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4 border-t-4 border-t-[#485EA9] space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-slate-900">{oldMeta?.name || 'Old Oromia Administrative Structure'}</h3>
            <span className="text-[11px] font-bold px-2 py-0.5 rounded bg-slate-100 text-slate-700 tabular-nums">
              {oldMeta?.version || 'OLD'} · Preserved
              {oldMeta?.sourceChecksum ? ` · #${oldMeta.sourceChecksum.slice(0, 8)}` : ''}
            </span>
          </div>
          <p className="text-xs text-slate-600">{oldMeta?.description}</p>
          <div className="grid grid-cols-4 gap-2 pt-1 text-xs tabular-nums">
            <div>
              <div className="text-slate-500">Old Woredas</div>
              <div className="text-lg font-bold text-slate-900">{compareData?.summary.oldWoredasCount ?? oldMeta?.stats.totalUnits ?? 0}</div>
            </div>
            <div>
              <div className="text-slate-500">Old Zones</div>
              <div className="text-lg font-bold text-[#485EA9]">{compareData?.summary.oldZonesCount ?? oldMeta?.stats.zonesCount ?? 0}</div>
            </div>
            <div>
              <div className="text-slate-500">Unmapped New</div>
              <div className="text-lg font-bold text-[#D29441]">{compareData?.summary.unmappedNewUnits ?? 0}</div>
            </div>
            <div>
              <div className="text-slate-500">Unmapped Old</div>
              <div className="text-lg font-bold text-slate-700">{compareData?.summary.unmappedOldWoredasCount ?? 0}</div>
            </div>
          </div>
        </div>
      </div>

      {/* Sub-tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2 text-xs">
        <button
          type="button"
          onClick={() => setSubTab('new')}
          className={`inline-flex items-center gap-1.5 px-3 py-2 rounded font-bold transition-colors ${
            subTab === 'new' ? 'bg-[#485EA9] text-white' : 'bg-white border border-slate-200 text-slate-700 hover:border-[#3A99CF]'
          }`}
        >
          <Layers className="h-3.5 w-3.5" />
          <span>New Structure ({newUnits.length})</span>
        </button>
        <button
          type="button"
          onClick={() => setSubTab('old')}
          className={`inline-flex items-center gap-1.5 px-3 py-2 rounded font-bold transition-colors ${
            subTab === 'old' ? 'bg-[#485EA9] text-white' : 'bg-white border border-slate-200 text-slate-700 hover:border-[#3A99CF]'
          }`}
        >
          <History className="h-3.5 w-3.5" />
          <span>Old Structure ({oldWoredas.length})</span>
        </button>
        <button
          type="button"
          onClick={() => setSubTab('compare')}
          className={`inline-flex items-center gap-1.5 px-3 py-2 rounded font-bold transition-colors ${
            subTab === 'compare' ? 'bg-[#485EA9] text-white' : 'bg-white border border-slate-200 text-slate-700 hover:border-[#3A99CF]'
          }`}
        >
          <GitCompare className="h-3.5 w-3.5" />
          <span>Compare &amp; Controlled Mapping</span>
        </button>
        <button
          type="button"
          onClick={() => setSubTab('import')}
          className={`inline-flex items-center gap-1.5 px-3 py-2 rounded font-bold transition-colors ${
            subTab === 'import' ? 'bg-[#485EA9] text-white' : 'bg-white border border-slate-200 text-slate-700 hover:border-[#3A99CF]'
          }`}
        >
          <Upload className="h-3.5 w-3.5" />
          <span>CSV Validation &amp; Import History</span>
        </button>
      </div>

      {loading ? (
        <div className="h-48 bg-white border border-slate-200 rounded-lg animate-pulse" />
      ) : (
        <>
          {/* Tab 1: New Structure */}
          {subTab === 'new' && (
            <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                <div>
                  <label className="block text-slate-500 mb-1">Zone / Town / City</label>
                  <select
                    value={newZoneFilter}
                    onChange={(e) => {
                      setNewZoneFilter(e.target.value);
                      setNewAdminFilter('');
                    }}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                  >
                    <option value="">All Zone / Town / City ({newZoneOptions.length})</option>
                    {newZoneOptions.map((z) => (
                      <option key={z} value={z}>{z}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-slate-500 mb-1">Administration</label>
                  <select
                    value={newAdminFilter}
                    onChange={(e) => setNewAdminFilter(e.target.value)}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                  >
                    <option value="">All Administrations ({newAdminOptions.length})</option>
                    {newAdminOptions.map(([code, label]) => (
                      <option key={code} value={code}>{label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-slate-500 mb-1">Search Woreda or Administration</label>
                  <div className="relative">
                    <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-2" />
                    <input
                      type="text"
                      value={newSearch}
                      onChange={(e) => setNewSearch(e.target.value)}
                      placeholder="Filter by woreda or admin..."
                      className="w-full pl-8 pr-2.5 py-1.5 border border-slate-300 rounded"
                    />
                  </div>
                </div>
              </div>

              <div className="overflow-x-auto border border-slate-200 rounded max-h-[540px] overflow-y-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600 z-10">
                    <tr>
                      <th className="py-2 px-3">#</th>
                      <th className="py-2 px-3">Zone / Town / City</th>
                      <th className="py-2 px-3">Administration</th>
                      <th className="py-2 px-3">Administration (Full Name)</th>
                      <th className="py-2 px-3">Woreda</th>
                      <th className="py-2 px-3">Old Link Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredNewUnits.map((u, idx) => (
                      <tr key={u.id} className="hover:bg-slate-50">
                        <td className="py-2 px-3 font-mono text-slate-400">{u.display_order || idx + 1}</td>
                        <td className="py-2 px-3 font-medium text-slate-900">{u.zone_town_city}</td>
                        <td className="py-2 px-3 text-slate-700">{u.administration}</td>
                        <td className="py-2 px-3 text-[#485EA9] font-medium">{u.administration_full_name}</td>
                        <td className="py-2 px-3 font-bold text-slate-900">{u.woreda_name}</td>
                        <td className="py-2 px-3">
                          {u.mapping_status === 'CONFIRMED' && u.mapped_old_woreda_name ? (
                            <span className="text-[#3A99CF] font-bold">
                              Confirmed → {u.mapped_old_woreda_name} ({u.mapped_old_zone_name})
                            </span>
                          ) : u.mapping_status === 'UNMATCHED' ? (
                            <span className="text-[#D29441] font-bold">Marked Unmatched</span>
                          ) : (
                            <span className="text-slate-500">Unmapped</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="text-[11px] text-slate-500">
                Showing {filteredNewUnits.length} of {newUnits.length} authoritative New Oromia units.
              </div>
            </div>
          )}

          {/* Tab 2: Old Structure (Preserved) */}
          {subTab === 'old' && (
            <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-4">
              <div className="p-3 bg-[#F5F7FA] border border-slate-200 rounded text-xs text-slate-700">
                The <strong>Old Oromia Administrative Structure</strong> is preserved intact as the historical reporting reference so existing campaign years, targets, daily reports, and geographical assignments remain unbroken.
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="block text-slate-500 mb-1">Old Zone</label>
                  <select
                    value={oldZoneFilter}
                    onChange={(e) => setOldZoneFilter(e.target.value)}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                  >
                    <option value="">All Old Zones ({oldZoneOptions.length})</option>
                    {oldZoneOptions.map((z) => (
                      <option key={z} value={z}>{z}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-slate-500 mb-1">Search Old Woreda or Zone</label>
                  <input
                    type="text"
                    value={oldSearch}
                    onChange={(e) => setOldSearch(e.target.value)}
                    placeholder="Filter old woredas..."
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
                  />
                </div>
              </div>

              <div className="overflow-x-auto border border-slate-200 rounded max-h-[520px] overflow-y-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600 z-10">
                    <tr>
                      <th className="py-2 px-3">ID</th>
                      <th className="py-2 px-3">Region</th>
                      <th className="py-2 px-3">Old Zone</th>
                      <th className="py-2 px-3">Old Woreda</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredOldWoredas.map((w) => (
                      <tr key={w.woreda_id} className="hover:bg-slate-50">
                        <td className="py-2 px-3 font-mono text-slate-500">{w.woreda_id}</td>
                        <td className="py-2 px-3 text-slate-700">{w.region_name}</td>
                        <td className="py-2 px-3 font-medium text-[#485EA9]">{w.zone_name}</td>
                        <td className="py-2 px-3 font-bold text-slate-900">{w.woreda_name}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Tab 3: Compare & Controlled Mapping */}
          {subTab === 'compare' && compareData && (
            <div className="space-y-4">
              {compareData.duplicateWoredasAcrossNew.length > 0 && (
                <div className="bg-white border border-[#3A99CF]/40 rounded-lg p-4 text-xs space-y-2">
                  <div className="font-bold text-[#485EA9]">
                    Valid Cross-Grouping Duplicate Woreda Names in New Structure ({compareData.duplicateWoredasAcrossNew.length})
                  </div>
                  <p className="text-slate-600">
                    These woreda names legitimately exist under separate Zone / Town / City administrations and are preserved without merging or renaming:
                  </p>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                    {compareData.duplicateWoredasAcrossNew.map((d) => (
                      <div key={d.woredaName} className="p-2.5 bg-[#F5F7FA] border border-slate-200 rounded">
                        <div className="font-bold text-slate-900">{d.woredaName}</div>
                        <ul className="mt-1 space-y-0.5 text-slate-600 list-disc pl-4">
                          {d.occurrences.map((o) => (
                            <li key={o.id}>
                              {o.zoneTownCity} → {o.administrationFullName}
                            </li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">Controlled Administrative Unit Mapping</h3>
                    <p className="text-xs text-slate-600 mt-0.5">
                      Map New Oromia Woredas to Old Oromia Woredas explicitly so New Structure dashboard aggregations stay strictly verified. Unmapped units remain marked as Unmapped/Unmatched and are never fuzzy-linked.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={savingMappings || pendingDraftCount === 0}
                    onClick={handleSaveMappings}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold bg-[#485EA9] hover:bg-[#3A99CF] text-white rounded disabled:opacity-40 transition-colors"
                  >
                    <Save className="h-3.5 w-3.5" />
                    <span>
                      {savingMappings ? 'Saving...' : `Save Changed Mappings (${pendingDraftCount})`}
                    </span>
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  <div>
                    <label className="block text-slate-500 mb-1">Filter by Mapping Status</label>
                    <select
                      value={mappingFilterStatus}
                      onChange={(e) => setMappingFilterStatus(e.target.value as typeof mappingFilterStatus)}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                    >
                      <option value="ALL">All Units ({compareData.newUnits.length})</option>
                      <option value="UNMAPPED">Unmapped ({compareData.summary.unmappedNewUnits})</option>
                      <option value="CONFIRMED">Confirmed ({compareData.summary.confirmedMappings})</option>
                      <option value="UNMATCHED">Unmatched ({compareData.summary.unmatchedNewUnits})</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-slate-500 mb-1">Search Unit</label>
                    <input
                      type="text"
                      value={mappingSearch}
                      onChange={(e) => setMappingSearch(e.target.value)}
                      placeholder="Search New Woreda, Administration, or Zone..."
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
                    />
                  </div>
                </div>

                <div className="overflow-x-auto border border-slate-200 rounded max-h-[540px] overflow-y-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600 z-10">
                      <tr>
                        <th className="py-2 px-3">New Structure Unit</th>
                        <th className="py-2 px-3">Status</th>
                        <th className="py-2 px-3">Mapped Old Woreda</th>
                        <th className="py-2 px-3">Notes / Helper</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredMappingUnits.map((u) => {
                        const cur = draftMappings[u.id] ?? {
                          mappingStatus: u.mapping_status,
                          oldWoredaId: u.old_woreda_id,
                          notes: u.mapping_notes || '',
                        };
                        const isDirty = Boolean(draftMappings[u.id]);

                        return (
                          <tr key={u.id} className={isDirty ? 'bg-[#3A99CF]/5' : 'hover:bg-slate-50'}>
                            <td className="py-2 px-3">
                              <div className="font-bold text-slate-900">{u.woreda_name}</div>
                              <div className="text-[11px] text-slate-500">
                                {u.zone_town_city} · {u.administration_full_name}
                              </div>
                            </td>
                            <td className="py-2 px-3">
                              <select
                                value={cur.mappingStatus}
                                onChange={(e) => {
                                  const nextStatus = e.target.value as 'UNMAPPED' | 'CONFIRMED' | 'UNMATCHED';
                                  updateDraftMapping(u, {
                                    mappingStatus: nextStatus,
                                    oldWoredaId:
                                      nextStatus === 'CONFIRMED'
                                        ? cur.oldWoredaId || u.exactCandidate?.woredaId || null
                                        : null,
                                  });
                                }}
                                className="px-2 py-1 border border-slate-300 rounded bg-white font-medium"
                              >
                                <option value="UNMAPPED">UNMAPPED</option>
                                <option value="CONFIRMED">CONFIRMED</option>
                                <option value="UNMATCHED">UNMATCHED</option>
                              </select>
                            </td>
                            <td className="py-2 px-3">
                              <select
                                disabled={cur.mappingStatus !== 'CONFIRMED'}
                                value={cur.oldWoredaId ?? ''}
                                onChange={(e) =>
                                  updateDraftMapping(u, {
                                    oldWoredaId: e.target.value ? Number(e.target.value) : null,
                                  })
                                }
                                className="w-full min-w-[200px] px-2 py-1 border border-slate-300 rounded bg-white disabled:bg-slate-100 disabled:text-slate-400"
                              >
                                <option value="">-- Select Old Woreda --</option>
                                {oldWoredas.map((ow) => (
                                  <option key={ow.woreda_id} value={ow.woreda_id}>
                                    {ow.woreda_name} ({ow.zone_name})
                                  </option>
                                ))}
                              </select>
                            </td>
                            <td className="py-2 px-3 space-y-1">
                              <input
                                type="text"
                                value={cur.notes}
                                onChange={(e) => updateDraftMapping(u, { notes: e.target.value })}
                                placeholder="Mapping rationale (optional)"
                                className="w-full min-w-[160px] px-2 py-1 border border-slate-300 rounded"
                              />
                              {u.exactCandidate && cur.mappingStatus !== 'CONFIRMED' && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateDraftMapping(u, {
                                      mappingStatus: 'CONFIRMED',
                                      oldWoredaId: u.exactCandidate!.woredaId,
                                    })
                                  }
                                  className="inline-flex items-center gap-1 text-[11px] font-bold text-[#485EA9] hover:text-[#3A99CF]"
                                >
                                  <Link2 className="h-3 w-3" />
                                  <span>
                                    Apply Suggested Match: {u.exactCandidate.woredaName} ({u.exactCandidate.zoneName})
                                  </span>
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* Tab 4: CSV Validation & Import History */}
          {subTab === 'import' && (
            <div className="space-y-6">
              <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4 text-xs">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Validate &amp; Re-Import New Oromia Structure CSV</h3>
                  <p className="text-slate-600 mt-0.5">
                    Expected columns: <code className="font-mono bg-slate-100 px-1 rounded">Zone / Town / City</code>,{' '}
                    <code className="font-mono bg-slate-100 px-1 rounded">Administration</code>,{' '}
                    <code className="font-mono bg-slate-100 px-1 rounded">Administration (Full Name)</code>,{' '}
                    <code className="font-mono bg-slate-100 px-1 rounded">Woreda</code>. Existing Old Structure records and confirmed mappings are preserved safely.
                  </p>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-end">
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">Upload Updated CSV File (.csv)</label>
                    <input
                      type="file"
                      accept=".csv,text/csv"
                      onChange={(e) => setCsvFile(e.target.files?.[0] || null)}
                      className="block w-full text-xs text-slate-600 file:mr-3 file:py-1.5 file:px-3 file:rounded file:border file:border-slate-300 file:bg-slate-50"
                    />
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={validatingCsv || !csvFile}
                      onClick={() => runCsvValidation(false)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-[#3A99CF] text-[#485EA9] font-bold rounded disabled:opacity-40"
                    >
                      <FileCheck2 className="h-3.5 w-3.5" />
                      <span>{validatingCsv ? 'Validating...' : 'Validate Uploaded CSV'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={importingCsv || !csvFile}
                      onClick={() => runCsvImport(false)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#485EA9] text-white font-bold rounded disabled:opacity-40"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      <span>{importingCsv ? 'Importing...' : 'Import Uploaded CSV'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={validatingCsv}
                      onClick={() => runCsvValidation(true)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 text-slate-700 font-medium rounded hover:border-[#485EA9]"
                    >
                      <FileCheck2 className="h-3.5 w-3.5" />
                      <span>Validate Bundled 2026 CSV</span>
                    </button>
                    <button
                      type="button"
                      disabled={importingCsv}
                      onClick={() => runCsvImport(true)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#3A99CF] text-white font-bold rounded disabled:opacity-40"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      <span>Sync Bundled 2026 CSV</span>
                    </button>
                  </div>
                </div>

                {validationReport && (
                  <div
                    className={`p-4 rounded border space-y-2 ${
                      validationReport.ok ? 'border-[#3A99CF] bg-[#3A99CF]/5' : 'border-[#D29441] bg-[#D29441]/10'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2 font-bold text-slate-900">
                        {validationReport.ok ? (
                          <CheckCircle2 className="h-4 w-4 text-[#3A99CF]" />
                        ) : (
                          <AlertTriangle className="h-4 w-4 text-[#D29441]" />
                        )}
                        <span>Validation Report · {validationReport.fileName}</span>
                      </div>
                      <span className="font-mono text-[11px] text-slate-500">
                        SHA-256: {validationReport.checksumSha256.slice(0, 14)}…
                      </span>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 tabular-nums">
                      <div>Total Rows: <strong>{validationReport.totalRows}</strong></div>
                      <div>Valid Rows: <strong className="text-[#3A99CF]">{validationReport.validRows}</strong></div>
                      <div>Error Rows: <strong className="text-[#D29441]">{validationReport.errorRows}</strong></div>
                      <div>Zone/Town/City: <strong>{validationReport.uniqueZonesCount}</strong></div>
                      <div>Administrations: <strong>{validationReport.uniqueAdministrationsCount}</strong></div>
                    </div>
                    {validationReport.duplicateWoredaNamesAcrossGroupings.length > 0 && (
                      <div className="text-[11px] text-slate-600">
                        Cross-grouping duplicate Woreda names preserved:{' '}
                        {validationReport.duplicateWoredaNamesAcrossGroupings
                          .map((d) => `${d.woredaName} (${d.occurrences.map((o) => `${o.zoneTownCity} / ${o.administration}`).join(' & ')})`)
                          .join('; ')}
                      </div>
                    )}
                    {validationReport.errors.length > 0 && (
                      <ul className="list-disc pl-4 text-[#D29441] font-medium space-y-0.5">
                        {validationReport.errors.slice(0, 10).map((e, i) => (
                          <li key={i}>Row {e.rowNumber}: {e.reason}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>

              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 text-sm font-bold text-slate-900">
                  Administrative Structure Import History
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                        <th className="py-2 px-3">Date</th>
                        <th className="py-2 px-3">Structure</th>
                        <th className="py-2 px-3">Source File</th>
                        <th className="py-2 px-3 text-right">Total</th>
                        <th className="py-2 px-3 text-right">Valid</th>
                        <th className="py-2 px-3 text-right">Errors</th>
                        <th className="py-2 px-3">Status</th>
                        <th className="py-2 px-3">Imported By</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {importHistory.length === 0 ? (
                        <tr>
                          <td colSpan={8} className="py-4 px-3 text-slate-500">No import records found.</td>
                        </tr>
                      ) : (
                        importHistory.map((h) => (
                          <tr key={h.id} className="hover:bg-slate-50">
                            <td className="py-2 px-3 text-slate-600">{new Date(h.created_at).toLocaleString()}</td>
                            <td className="py-2 px-3 font-medium text-[#485EA9]">{h.structure_code}</td>
                            <td className="py-2 px-3 font-mono text-slate-800">
                              <div>{h.file_name}</div>
                              {h.file_checksum_sha256 && (
                                <div className="text-[10px] text-slate-400">#{h.file_checksum_sha256.slice(0, 12)}</div>
                              )}
                            </td>
                            <td className="py-2 px-3 text-right font-mono tabular-nums">{h.total_rows}</td>
                            <td className="py-2 px-3 text-right font-mono tabular-nums text-[#3A99CF] font-bold">{h.valid_rows}</td>
                            <td className="py-2 px-3 text-right font-mono tabular-nums text-[#D29441]">{h.error_rows}</td>
                            <td className="py-2 px-3 font-bold">
                              <span className={h.status === 'COMPLETED' ? 'text-[#3A99CF]' : 'text-[#D29441]'}>{h.status}</span>
                            </td>
                            <td className="py-2 px-3 text-slate-700">{h.imported_by_name}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
