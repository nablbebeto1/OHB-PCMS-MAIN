import React, { useCallback, useEffect, useState } from 'react';
import { Database, Download, RotateCcw, Upload } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiRequest, ApiError, downloadProtectedFile, getAccessToken, resolveApiBase } from '../lib/api.ts';
import type { Campaign, WoredaItem, ZoneItem } from '../types/pcms.ts';

interface SheetInfo {
  worksheet: string;
  rowCount: number;
  previewRows: Array<Record<string, string | number>>;
}

interface ValidationResult {
  batchId: number;
  validCount: number;
  errorCount: number;
  duplicateCount: number;
  errors: Array<{ worksheet: string; rowNumber: number; code: string; message: string }>;
  duplicates: Array<{ worksheet: string; rowNumber: number; zone: string; woreda: string }>;
  validPreview: Array<{ worksheet: string; rowNumber: number; zone: string; woreda: string; total0_59m: number }>;
}

interface ReportCatalogItem {
  id: string;
  title: string;
  subtitle: string;
}

interface BackupItem {
  id: number;
  backup_type: string;
  file_name: string;
  checksum_sha256: string;
  size_bytes: number;
  status: string;
  triggered_by_name: string | null;
  notes: string | null;
  created_at: string;
}

export function ImportExportPage({
  campaign,
  zones = [],
  woredas = [],
}: {
  campaign: Campaign | null;
  zones?: ZoneItem[];
  woredas?: WoredaItem[];
}) {
  const { user, hasPermission } = useAuth();
  const isSuperAdmin = user?.roleCode === 'SUPER_ADMIN';
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [history, setHistory] = useState<Array<Record<string, unknown>>>([]);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  // Structured 10-Report Export State
  const [reportCatalog, setReportCatalog] = useState<ReportCatalogItem[]>([]);
  const [selectedReportType, setSelectedReportType] = useState('daily_admin');
  const [exportZoneId, setExportZoneId] = useState('');
  const [exportWoredaId, setExportWoredaId] = useState('');
  const [exportDayId, setExportDayId] = useState('');
  const [exportingFmt, setExportingFmt] = useState<string | null>(null);

  // Backups State
  const [backups, setBackups] = useState<BackupItem[]>([]);
  const [creatingBackup, setCreatingBackup] = useState(false);

  // Upload & Wizard State
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [batchId, setBatchId] = useState<number | null>(null);
  const [sheets, setSheets] = useState<SheetInfo[]>([]);
  const [selectedSheets, setSelectedSheets] = useState<string[]>([]);
  const [columns, setColumns] = useState<string[]>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [validation, setValidation] = useState<ValidationResult | null>(null);
  const [allowPartial, setAllowPartial] = useState(false);

  const loadHistory = useCallback(async () => {
    try {
      const res = await apiRequest<{ batches: Array<Record<string, unknown>> }>('/imports/history');
      setHistory(res.batches);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load import history.');
    }
  }, []);

  const loadExportsAndBackups = useCallback(async () => {
    if (hasPermission('import_export:export')) {
      try {
        const res = await apiRequest<{ reports: ReportCatalogItem[] }>('/imports/export-catalog');
        setReportCatalog(res.reports);
      } catch {
        // Ignore if disabled
      }
    }
    if (isSuperAdmin) {
      try {
        const bRes = await apiRequest<{ backups: BackupItem[] }>('/admin/backups');
        setBackups(bRes.backups);
      } catch {
        // Ignore
      }
    }
  }, [hasPermission, isSuperAdmin]);

  useEffect(() => {
    loadHistory();
    loadExportsAndBackups();
  }, [loadHistory, loadExportsAndBackups]);

  async function handleStructuredDownload(fmt: 'xlsx' | 'csv' | 'pdf') {
    if (!campaign) return;
    setExportingFmt(fmt);
    setError(null);
    try {
      const qs = new URLSearchParams({
        campaignId: String(campaign.id),
        year: String(campaign.campaign_year),
        reportType: selectedReportType,
        format: fmt,
      });
      if (exportZoneId) qs.set('zoneId', exportZoneId);
      if (exportWoredaId) qs.set('woredaId', exportWoredaId);
      if (exportDayId) qs.set('campaignDayId', exportDayId);
      await downloadProtectedFile(
        `/imports/export?${qs.toString()}`,
        `ohb_pcms_${campaign.code}_${selectedReportType}.${fmt}`
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Report export failed.');
    } finally {
      setExportingFmt(null);
    }
  }

  async function handleCreateBackup() {
    setCreatingBackup(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiRequest<{ fileName: string; checksum: string }>('/admin/backups/snapshot', {
        method: 'POST',
        body: JSON.stringify({ notes: `Triggered from Reporting & Backup Console (${campaign?.code || ''})` }),
      });
      setMessage(`Database logical snapshot created: ${res.fileName} (SHA-256: ${res.checksum.slice(0, 12)}...)`);
      await loadExportsAndBackups();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Backup snapshot failed.');
    } finally {
      setCreatingBackup(false);
    }
  }

  async function handleUpload(e: React.FormEvent) {
    e.preventDefault();
    if (!file || !campaign) return;
    setUploading(true);
    setError(null);
    setMessage(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('campaignId', String(campaign.id));

      const token = getAccessToken();
      const res = await fetch(`${resolveApiBase()}/imports/upload`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}`, 'X-Requested-With': 'OHB-PCMS' } : { 'X-Requested-With': 'OHB-PCMS' },
        credentials: 'include',
        body: fd,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Upload failed');

      setBatchId(data.batchId);
      setSheets(data.sheets);
      setSelectedSheets(
        (data.sheets as SheetInfo[])
          .map((s) => s.worksheet)
          .filter((name) => /^day\s*\d+/i.test(name) || name === 'CSV_Default')
      );
      setColumns(data.columns);
      setMapping(data.defaultMapping || {});
      setStep(2);
      await loadHistory();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setUploading(false);
    }
  }

  async function handleValidate() {
    if (!batchId) return;
    setError(null);
    try {
      const res = await apiRequest<ValidationResult>(`/imports/${batchId}/validate`, {
        method: 'POST',
        body: JSON.stringify({ selectedWorksheets: selectedSheets, mapping }),
      });
      setValidation(res);
      setStep(3);
      await loadHistory();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Validation failed.');
    }
  }

  async function handleConfirmImport() {
    if (!batchId) return;
    setError(null);
    try {
      const res = await apiRequest<{ importedCount: number }>(`/imports/${batchId}/confirm`, {
        method: 'POST',
        body: JSON.stringify({
          selectedWorksheets: selectedSheets,
          mapping,
          allowPartialWithErrors: allowPartial,
        }),
      });
      setMessage(`Import batch #${batchId} committed cleanly: ${res.importedCount} daily records saved.`);
      setStep(4);
      await loadHistory();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Import confirmation failed.');
    }
  }

  async function handleRollback(id: number) {
    setError(null);
    setMessage(null);
    try {
      await apiRequest(`/imports/${id}/rollback`, { method: 'POST', body: JSON.stringify({}) });
      setMessage(`Import batch #${id} rolled back successfully.`);
      await loadHistory();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Rollback failed.');
    }
  }

  if (!campaign) return null;

  const activeReportMeta = reportCatalog.find((r) => r.id === selectedReportType);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900">Reporting, Excel / CSV Import &amp; Backup Center</h2>
          <p className="text-xs text-slate-600 mt-0.5">
            {campaign.campaign_year} · {campaign.round_label || `Round ${campaign.round_number}`} — 11 official OHB campaign reports (Excel, CSV, PDF), 10-step validated workbook ingestion, and authorized database snapshots
          </p>
        </div>
      </div>

      {error && <div className="p-3 bg-[#D29441]/10 border border-[#D29441] rounded text-xs text-slate-900">{error}</div>}
      {message && <div className="p-3 bg-[#3A99CF]/10 border border-[#3A99CF] rounded text-xs text-[#485EA9]">{message}</div>}

      {/* 11-Report Structured Export Studio */}
      {hasPermission('import_export:export') && (
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div>
            <h3 className="text-sm font-bold text-slate-900">Structured Campaign Report Exports (11 Official Reports)</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Select a report template and geographical scope to generate formatted Excel (.xlsx), CSV, or PDF files stamped with generation date for {campaign.campaign_year} {campaign.round_label || `Round ${campaign.round_number}`}.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <div className="lg:col-span-2">
              <label className="block text-slate-600 mb-1">Report Type</label>
              <select
                value={selectedReportType}
                onChange={(e) => setSelectedReportType(e.target.value)}
                className="w-full px-2.5 py-2 border border-slate-300 rounded bg-white font-medium"
              >
                {reportCatalog.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.title}
                  </option>
                ))}
              </select>
              {activeReportMeta && <div className="text-[11px] text-slate-500 mt-1">{activeReportMeta.subtitle}</div>}
            </div>

            <div>
              <label className="block text-slate-600 mb-1">Filter by Zone</label>
              <select
                value={exportZoneId}
                onChange={(e) => {
                  setExportZoneId(e.target.value);
                  setExportWoredaId('');
                }}
                className="w-full px-2.5 py-2 border border-slate-300 rounded bg-white"
              >
                <option value="">All Zones in Scope</option>
                {zones.map((z) => (
                  <option key={z.id} value={z.id}>{z.name}</option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-slate-600 mb-1">Filter by Woreda / Day</label>
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={exportWoredaId}
                  onChange={(e) => setExportWoredaId(e.target.value)}
                  className="w-full px-2 py-2 border border-slate-300 rounded bg-white"
                >
                  <option value="">All Woredas</option>
                  {woredas
                    .filter((w) => !exportZoneId || String(w.zone_id) === exportZoneId)
                    .map((w) => (
                      <option key={w.id} value={w.id}>{w.name}</option>
                    ))}
                </select>
                <select
                  value={exportDayId}
                  onChange={(e) => setExportDayId(e.target.value)}
                  className="w-full px-2 py-2 border border-slate-300 rounded bg-white"
                >
                  <option value="">All Days</option>
                  {campaign.days.map((d) => (
                    <option key={d.id} value={d.id}>{d.day_label}</option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              disabled={exportingFmt !== null}
              onClick={() => handleStructuredDownload('xlsx')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs border border-slate-300 rounded bg-white hover:bg-slate-50 font-medium"
            >
              <Download className="h-3.5 w-3.5" />
              <span>{exportingFmt === 'xlsx' ? 'Generating...' : 'Download Excel (.xlsx)'}</span>
            </button>
            <button
              type="button"
              disabled={exportingFmt !== null}
              onClick={() => handleStructuredDownload('csv')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs border border-slate-300 rounded bg-white hover:bg-slate-50 font-medium"
            >
              <Download className="h-3.5 w-3.5" />
              <span>{exportingFmt === 'csv' ? 'Generating...' : 'Download CSV'}</span>
            </button>
            <button
              type="button"
              disabled={exportingFmt !== null}
              onClick={() => handleStructuredDownload('pdf')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs bg-[#485EA9] text-white rounded hover:bg-[#3A99CF] transition-colors font-bold"
            >
              <Download className="h-3.5 w-3.5" />
              <span>{exportingFmt === 'pdf' ? 'Generating...' : 'Download PDF'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Database Backup Snapshot Console (Super Administrator Only) */}
      {isSuperAdmin && (
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Quick Backup Snapshots (Super Administrator Only)</h3>
              <p className="text-xs text-slate-500">
                Creates SHA-256 verified logical snapshots. For full ZIP/SQLite downloads, backup restoration, and campaign data reset, open Settings Visibility, Backup &amp; Reset.
              </p>
            </div>
            <button
              type="button"
              onClick={handleCreateBackup}
              disabled={creatingBackup}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-900 text-white rounded hover:bg-slate-800 disabled:opacity-50"
            >
              <Database className="h-3.5 w-3.5" />
              <span>{creatingBackup ? 'Creating Snapshot...' : 'Create Backup Snapshot'}</span>
            </button>
          </div>
          {backups.length > 0 && (
            <div className="overflow-x-auto border border-slate-200 rounded">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <th className="py-2 px-3">Snapshot File</th>
                    <th className="py-2 px-3">Checksum (SHA-256)</th>
                    <th className="py-2 px-3 text-right">Size</th>
                    <th className="py-2 px-3">Created</th>
                    <th className="py-2 px-3 text-right">Download</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {backups.slice(0, 8).map((b) => (
                    <tr key={b.id}>
                      <td className="py-2 px-3 font-mono">{b.file_name}</td>
                      <td className="py-2 px-3 font-mono text-[11px] text-slate-500">{b.checksum_sha256.slice(0, 16)}…</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{(b.size_bytes / 1024).toFixed(1)} KB</td>
                      <td className="py-2 px-3 text-slate-600">{new Date(b.created_at).toLocaleString()}</td>
                      <td className="py-2 px-3 text-right">
                        <button
                          type="button"
                          onClick={() => downloadProtectedFile(`/admin/backups/${b.id}/download`, b.file_name)}
                          className="px-2.5 py-1 border border-slate-300 rounded hover:bg-slate-100"
                        >
                          Download
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {hasPermission('import_export:import') && (
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
          {/* Step Progress Header */}
          <div className="flex flex-wrap items-center gap-4 pb-4 border-b border-slate-200 text-xs">
            {[
              { n: 1, label: '1. Upload File' },
              { n: 2, label: '2–4. Worksheets, Preview & Mapping' },
              { n: 3, label: '5–8. Validation, Duplicates & Confirm' },
              { n: 4, label: '9–10. Committed & Rollback Ready' },
            ].map((s) => (
              <div key={s.n} className={`font-medium ${step === s.n ? 'text-[#485EA9] font-bold' : step > s.n ? 'text-slate-900' : 'text-slate-400'}`}>
                {s.label}
              </div>
            ))}
          </div>

          {step === 1 && (
            <form onSubmit={handleUpload} className="space-y-4 max-w-xl">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Upload Combined Workbook (.xlsx or .csv) — Importing into {campaign.campaign_year} · {campaign.round_label || `Round ${campaign.round_number}`}
                </label>
                <input
                  type="file"
                  accept=".csv,.xlsx"
                  required
                  onChange={(e) => setFile(e.target.files?.[0] || null)}
                  className="block w-full text-xs text-slate-600 file:mr-4 file:py-2 file:px-4 file:rounded file:border file:border-slate-300 file:bg-[#F5F7FA] file:text-xs file:font-medium hover:file:bg-slate-100"
                />
              </div>
              <button
                type="submit"
                disabled={!file || uploading}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#485EA9] hover:bg-[#3A99CF] text-white text-xs font-bold rounded transition-colors disabled:opacity-50"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>{uploading ? 'Parsing Workbook...' : 'Upload & Inspect Worksheets'}</span>
              </button>
            </form>
          )}

          {step === 2 && (
            <div className="space-y-5">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 mb-2">Detected Worksheets</h3>
                <div className="flex flex-wrap gap-3">
                  {sheets.map((s) => (
                    <label key={s.worksheet} className="inline-flex items-center gap-2 px-3 py-2 border border-slate-200 rounded text-xs">
                      <input
                        type="checkbox"
                        checked={selectedSheets.includes(s.worksheet)}
                        onChange={(e) =>
                          setSelectedSheets((prev) =>
                            e.target.checked ? [...prev, s.worksheet] : prev.filter((x) => x !== s.worksheet)
                          )
                        }
                      />
                      <span className="font-medium">{s.worksheet}</span>
                      <span className="text-slate-500 font-mono">({s.rowCount} rows)</span>
                    </label>
                  ))}
                </div>
              </div>

              <div>
                <h3 className="text-sm font-semibold text-slate-900 mb-2">Primary Column Mapping</h3>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                  {([
                    ['zoneCol', 'Zone Column'],
                    ['woredaCol', 'Woreda Column'],
                    ['targetCol', 'Planned Target (F)'],
                    ['age0_11VaccCol', '0–11m Vacc Before (H)'],
                    ['age0_11UnvaccCol', '0–11m Not Vacc (I)'],
                    ['age12_59VaccCol', '12–59m Vacc Before (J)'],
                    ['age12_59UnvaccCol', '12–59m Not Vacc (K)'],
                    ['nopv2UsedCol', 'nOPV2 Vials Used (R)'],
                  ] as const).map(([key, label]) => (
                    <div key={key}>
                      <label className="block text-slate-600 mb-1">{label}</label>
                      <select
                        value={mapping[key] || ''}
                        onChange={(e) => setMapping({ ...mapping, [key]: e.target.value })}
                        className="w-full px-2 py-1.5 border border-slate-300 rounded bg-white font-mono"
                      >
                        {columns.map((c) => <option key={c} value={c}>{c}</option>)}
                      </select>
                    </div>
                  ))}
                </div>
              </div>

              {sheets[0] && (
                <div>
                  <h3 className="text-sm font-semibold text-slate-900 mb-2">Data Preview ({sheets[0].worksheet})</h3>
                  <div className="overflow-x-auto border border-slate-200 rounded">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                          <th className="py-1.5 px-2">Row</th>
                          <th className="py-1.5 px-2">B (Region)</th>
                          <th className="py-1.5 px-2">C (Zone)</th>
                          <th className="py-1.5 px-2">D (Woreda)</th>
                          <th className="py-1.5 px-2">F (Target)</th>
                          <th className="py-1.5 px-2">H (0–11m)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 font-mono">
                        {sheets[0].previewRows.slice(0, 8).map((r) => (
                          <tr key={String(r.rowNumber)}>
                            <td className="py-1.5 px-2 text-slate-500">{r.rowNumber}</td>
                            <td className="py-1.5 px-2">{String(r.column_B || '')}</td>
                            <td className="py-1.5 px-2">{String(r.column_C || '')}</td>
                            <td className="py-1.5 px-2">{String(r.column_D || '')}</td>
                            <td className="py-1.5 px-2">{String(r.column_F || '')}</td>
                            <td className="py-1.5 px-2">{String(r.column_H || '')}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              <div className="flex gap-2">
                <button type="button" onClick={() => setStep(1)} className="px-3 py-1.5 text-xs border border-slate-300 rounded">Back</button>
                <button type="button" onClick={handleValidate} className="px-4 py-1.5 text-xs bg-[#485EA9] text-white rounded hover:bg-[#3A99CF] font-bold transition-colors">
                  Run Validation &amp; Duplicate Detection
                </button>
              </div>
            </div>
          )}

          {step === 3 && validation && (
            <div className="space-y-4">
              <div className="grid grid-cols-3 gap-4">
                <div className="p-3.5 border border-slate-200 rounded">
                  <div className="text-xs text-slate-500">Valid Rows Ready</div>
                  <div className="text-xl font-bold text-[#485EA9] tabular-nums">{validation.validCount}</div>
                </div>
                <div className="p-3.5 border border-slate-200 rounded">
                  <div className="text-xs text-slate-500">Validation Errors</div>
                  <div className="text-xl font-bold text-[#D29441] tabular-nums">{validation.errorCount}</div>
                </div>
                <div className="p-3.5 border border-slate-200 rounded">
                  <div className="text-xs text-slate-500">Duplicate Rows Detected</div>
                  <div className="text-xl font-bold text-[#D29441] tabular-nums">{validation.duplicateCount}</div>
                </div>
              </div>

              {(validation.errorCount > 0 || validation.duplicateCount > 0) && (
                <div className="border border-[#D29441] bg-[#D29441]/10 rounded p-3 space-y-2 text-xs">
                  <div className="font-bold text-slate-900">Detected Anomalies (Never Silently Discarded):</div>
                  <div className="max-h-40 overflow-y-auto space-y-1 font-mono text-slate-800">
                    {validation.duplicates.map((d, idx) => (
                      <div key={`dup-${idx}`}>[DUPLICATE] {d.worksheet} Row {d.rowNumber}: {d.zone} / {d.woreda}</div>
                    ))}
                    {validation.errors.map((e, idx) => (
                      <div key={`err-${idx}`}>[{e.code}] {e.worksheet} Row {e.rowNumber}: {e.message}</div>
                    ))}
                  </div>
                  <label className="inline-flex items-center gap-2 pt-2 text-slate-900 font-medium">
                    <input type="checkbox" checked={allowPartial} onChange={(e) => setAllowPartial(e.target.checked)} />
                    <span>I acknowledge these errors/duplicates and authorize importing the {validation.validCount} valid rows only</span>
                  </label>
                </div>
              )}

              <div className="flex gap-2">
                <button type="button" onClick={() => setStep(2)} className="px-3 py-1.5 text-xs border border-slate-300 rounded">Back to Mapping</button>
                <button
                  type="button"
                  onClick={handleConfirmImport}
                  disabled={validation.validCount === 0 || ((validation.errorCount > 0 || validation.duplicateCount > 0) && !allowPartial)}
                  className="px-4 py-1.5 text-xs bg-[#485EA9] text-white rounded hover:bg-[#3A99CF] font-bold transition-colors disabled:opacity-50"
                >
                  Confirm Authorized Import
                </button>
              </div>
            </div>
          )}

          {step === 4 && (
            <div className="flex items-center justify-between">
              <div className="text-xs text-slate-700">Batch #{batchId} has been persisted. You can inspect or roll it back from Import History below.</div>
              <button type="button" onClick={() => { setStep(1); setFile(null); setValidation(null); }} className="px-3 py-1.5 text-xs bg-slate-900 text-white rounded">
                Start Another Import
              </button>
            </div>
          )}
        </div>
      )}

      {/* Import History & Rollback Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 text-sm font-semibold text-slate-900">Import History &amp; Rollback</div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <th className="py-2 px-3">Batch</th>
                <th className="py-2 px-3">File Name</th>
                <th className="py-2 px-3">Type / Status</th>
                <th className="py-2 px-3 text-right">Valid</th>
                <th className="py-2 px-3 text-right">Errors / Dups</th>
                <th className="py-2 px-3">Uploaded By</th>
                <th className="py-2 px-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {history.map((b) => (
                <tr key={String(b.id)} className="hover:bg-slate-50">
                  <td className="py-2 px-3 font-mono">#{String(b.id)}</td>
                  <td className="py-2 px-3 font-medium text-slate-900">{String(b.file_name)}</td>
                  <td className="py-2 px-3">{String(b.import_type)} · <span className="font-medium">{String(b.status)}</span></td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums">{Number(b.valid_rows)}</td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums">{Number(b.error_rows)} / {Number(b.duplicate_rows)}</td>
                  <td className="py-2 px-3">{String(b.uploaded_by_name || 'System Seed')}</td>
                  <td className="py-2 px-3 text-right">
                    {hasPermission('import_export:rollback') &&
                      b.import_type !== 'BASELINE_MASTER_SEED' &&
                      b.status === 'IMPORTED' && (
                        <button
                          type="button"
                          onClick={() => handleRollback(Number(b.id))}
                          className="inline-flex items-center gap-1 px-2.5 py-1 border border-[#D29441] text-[#D29441] rounded hover:bg-[#D29441]/10"
                        >
                          <RotateCcw className="h-3 w-3" />
                          <span>Rollback</span>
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
  );
}
