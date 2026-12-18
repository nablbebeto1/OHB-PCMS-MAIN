import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Database,
  Download,
  FileSpreadsheet,
  History,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import { useBranding } from '../context/BrandingContext.tsx';
import { apiRequest, ApiError, downloadProtectedFile, getAccessToken, resolveApiBase } from '../lib/api.ts';
import type { Campaign } from '../types/pcms.ts';

interface DatasetFieldDef {
  key: string;
  label: string;
  required?: boolean;
  type: string;
  description: string;
}

interface DatasetDefinition {
  id: string;
  title: string;
  subtitle: string;
  targetTables: string[];
  supportsMultiDaySheets: boolean;
  fields: DatasetFieldDef[];
}

interface ColumnInfo {
  colKey: string;
  colLetter: string;
  label: string;
  sampleValues: string[];
}

interface SheetInfo {
  worksheet: string;
  isSummarySheet: boolean;
  detectedDayNumber: number | null;
  headerRowNumber: number;
  dataStartRowNumber: number;
  dataRowCount: number;
  isOhbPositionalLayout: boolean;
  sampleRows: Array<Record<string, string | number>>;
}

interface UploadInitResponse {
  jobId: number;
  syncStatus: string;
  fileName: string;
  fileExt: string;
  campaign: { id: number; campaign_year: number; round_number: number; round_label: string | null; name: string };
  detectedDatasetType: string;
  totalRows: number;
  sheets: SheetInfo[];
  allColumns: ColumnInfo[];
  suggestedMapping: Record<string, string>;
  matchedHeaders: Record<string, string>;
  unrecognizedColumns: Array<{ colKey: string; label: string; sampleValues: string[] }>;
  missingRequiredFields: string[];
}

interface PreviewRow {
  worksheet: string;
  rowNumber: number;
  businessKey: string;
  zone: string;
  woreda: string;
  settlement: string;
  dayNumber: number | null;
  dayLabel: string;
  validationStatus: 'VALID' | 'INVALID' | 'DUPLICATE_IDENTICAL' | 'AMBIGUOUS_DUPLICATE';
  dbMatchStatus: 'NEW' | 'EXISTING' | 'LOCKED_CONFLICT' | 'N/A';
  plannedAction: 'INSERT' | 'UPDATE' | 'SKIP' | 'REVIEW_REQUIRED';
  issueMessages: string[];
  normalizedValues: Record<string, string | number | null>;
}

interface ValidationResult {
  jobId: number;
  syncStatus: string;
  datasetType: string;
  campaign: { id: number; name: string; campaign_year: number; round_number: number; round_label: string | null };
  conflictMode: 'INSERT_NEW' | 'UPDATE_EXISTING' | 'UPSERT';
  targetReportStatus: 'DRAFT' | 'SUBMITTED' | 'APPROVED';
  selectedWorksheets: string[];
  mapping: Record<string, string>;
  unrecognizedColumns: Array<{ colKey: string; label: string; sampleValues: string[] }>;
  missingRequiredFields: string[];
  counts: {
    totalRows: number;
    validRows: number;
    invalidRows: number;
    duplicateRows: number;
    ambiguousRows: number;
    newRowsPlanned: number;
    updateRowsPlanned: number;
    skippedRowsPlanned: number;
    lockedConflictRows: number;
  };
  errors: Array<{ worksheet: string; rowNumber: number; code: string; severity: string; message: string }>;
  previewRows: PreviewRow[];
}

interface SyncJobHistoryItem {
  id: number;
  campaign_id: number;
  campaign_year: number;
  round_number: number;
  round_label: string | null;
  campaign_name: string | null;
  dataset_type: string;
  file_name: string;
  file_ext: string;
  file_size_bytes: number;
  sync_status: string;
  conflict_mode: string;
  target_report_status: string;
  total_rows: number;
  valid_rows: number;
  invalid_rows: number;
  duplicate_rows: number;
  ambiguous_rows: number;
  inserted_rows: number;
  updated_rows: number;
  skipped_rows: number;
  failed_rows: number;
  pre_import_backup_file: string | null;
  uploaded_by_name: string | null;
  confirmed_by_name: string | null;
  rolled_back_by_name: string | null;
  created_at: string;
  completed_at: string | null;
  rolled_back_at: string | null;
}

const SYNC_LIFECYCLE_LABELS: Record<string, string> = {
  PENDING_VALIDATION: 'Pending Validation',
  VALIDATION_COMPLETED: 'Validation Completed',
  READY_TO_IMPORT: 'Ready to Import',
  IMPORTING: 'Importing',
  SUCCESSFULLY_SYNCHRONIZED: 'Successfully Synchronized',
  PARTIALLY_SYNCHRONIZED: 'Partially Synchronized',
  FAILED: 'Failed',
  ROLLED_BACK: 'Rolled Back',
};

export function ExcelSyncPage({
  campaign,
  campaigns,
  onDataSynced,
}: {
  campaign: Campaign | null;
  campaigns: Campaign[];
  onDataSynced: () => Promise<void> | void;
}) {
  const { branding } = useBranding();

  const [datasets, setDatasets] = useState<DatasetDefinition[]>([]);
  const [history, setHistory] = useState<SyncJobHistoryItem[]>([]);
  const [targetCampaignId, setTargetCampaignId] = useState<number>(campaign?.id || 1);
  const [selectedDatasetType, setSelectedDatasetType] = useState<string>('COMBINED_DAILY_WORKBOOK');
  const [file, setFile] = useState<File | null>(null);

  const [uploadInit, setUploadInit] = useState<UploadInitResponse | null>(null);
  const [selectedWorksheets, setSelectedWorksheets] = useState<string[]>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [conflictMode, setConflictMode] = useState<'INSERT_NEW' | 'UPDATE_EXISTING' | 'UPSERT'>('UPSERT');
  const [targetReportStatus, setTargetReportStatus] = useState<'DRAFT' | 'SUBMITTED' | 'APPROVED'>('APPROVED');
  const [showAllMappingFields, setShowAllMappingFields] = useState(false);

  const [validation, setValidation] = useState<ValidationResult | null>(null);
  const [previewFilter, setPreviewFilter] = useState<'ALL' | 'VALID' | 'CONFLICTS' | 'INVALID'>('ALL');
  const [excludeInvalidConfirmed, setExcludeInvalidConfirmed] = useState(false);

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmRollbackId, setConfirmRollbackId] = useState<number | null>(null);

  useEffect(() => {
    if (campaign?.id && !uploadInit) {
      setTargetCampaignId(campaign.id);
    }
  }, [campaign?.id, uploadInit]);

  const loadDatasetsAndHistory = useCallback(async () => {
    try {
      const [dsRes, histRes] = await Promise.all([
        apiRequest<{ datasets: DatasetDefinition[] }>('/excel-sync/datasets'),
        apiRequest<{ jobs: SyncJobHistoryItem[] }>('/excel-sync/jobs'),
      ]);
      setDatasets(dsRes.datasets);
      setHistory(histRes.jobs);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load Excel Synchronization metadata.');
    }
  }, []);

  useEffect(() => {
    void loadDatasetsAndHistory();
  }, [loadDatasetsAndHistory]);

  const activeDatasetDef = datasets.find((d) => d.id === selectedDatasetType) || datasets[0] || null;
  const currentSyncStatus = validation?.syncStatus || uploadInit?.syncStatus || 'PENDING_VALIDATION';

  async function handleUploadAndInspect(e: React.FormEvent) {
    e.preventDefault();
    if (!file) {
      setError('Select an .xlsx, .xls, or .csv file first.');
      return;
    }
    setError(null);
    setNotice(null);
    setBusyAction('uploading');
    setValidation(null);
    setExcludeInvalidConfirmed(false);

    try {
      const formData = new FormData();
      formData.append('file', file);
      formData.append('campaignId', String(targetCampaignId));
      formData.append('datasetType', selectedDatasetType);

      const token = getAccessToken();
      const resp = await fetch(`${resolveApiBase()}/excel-sync/upload`, {
        method: 'POST',
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          'X-Requested-With': 'OHB-PCMS',
        },
        credentials: 'include',
        body: formData,
      });
      if (!resp.ok) {
        const body = (await resp.json().catch(() => ({}))) as { detail?: string };
        throw new Error(body.detail || `Upload failed (${resp.status})`);
      }
      const data = (await resp.json()) as UploadInitResponse;
      setUploadInit(data);
      setSelectedDatasetType(data.detectedDatasetType);
      setSelectedWorksheets(data.sheets.filter((s) => !s.isSummarySheet).map((s) => s.worksheet));
      setMapping(data.suggestedMapping);
      setNotice(
        `Uploaded "${data.fileName}" (${data.totalRows.toLocaleString()} data rows across ${data.sheets.length} worksheet(s)). Review column mapping and run validation.`
      );
      await loadDatasetsAndHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to upload spreadsheet.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleValidate() {
    if (!uploadInit) return;
    setError(null);
    setNotice(null);
    setBusyAction('validating');
    setExcludeInvalidConfirmed(false);

    try {
      const res = await apiRequest<ValidationResult>(`/excel-sync/jobs/${uploadInit.jobId}/validate`, {
        method: 'POST',
        body: JSON.stringify({
          campaignId: targetCampaignId,
          datasetType: selectedDatasetType,
          selectedWorksheets,
          mapping,
          conflictMode,
          targetReportStatus,
        }),
      });
      setValidation(res);
      setNotice(
        `Validation completed (${SYNC_LIFECYCLE_LABELS[res.syncStatus] || res.syncStatus}): ${res.counts.validRows} valid row(s), ${res.counts.invalidRows} invalid, ${res.counts.duplicateRows} identical duplicate(s), ${res.counts.ambiguousRows} ambiguous conflict(s).`
      );
      await loadDatasetsAndHistory();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Validation failed.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleConfirmSync() {
    if (!validation) return;
    setError(null);
    setNotice(null);
    setBusyAction('importing');

    try {
      const res = await apiRequest<{
        ok: boolean;
        jobId: number;
        syncStatus: string;
        insertedRows: number;
        updatedRows: number;
        skippedRows: number;
        failedRows: number;
        preImportBackupFile: string;
      }>(`/excel-sync/jobs/${validation.jobId}/confirm`, {
        method: 'POST',
        body: JSON.stringify({
          allowPartialWithErrors: excludeInvalidConfirmed,
          conflictMode,
          targetReportStatus,
        }),
      });
      setValidation((prev) => (prev ? { ...prev, syncStatus: res.syncStatus } : null));
      setNotice(
        `Synchronization ${SYNC_LIFECYCLE_LABELS[res.syncStatus] || res.syncStatus}: ${res.insertedRows} inserted, ${res.updatedRows} updated, ${res.skippedRows} skipped. Safety backup "${res.preImportBackupFile}" created automatically.`
      );
      await Promise.all([loadDatasetsAndHistory(), onDataSynced()]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Synchronization failed.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRollback(jobId: number) {
    setError(null);
    setNotice(null);
    setBusyAction(`rollback-${jobId}`);
    try {
      const res = await apiRequest<{ ok: boolean; revertedInserts: number; revertedUpdates: number }>(
        `/excel-sync/jobs/${jobId}/rollback`,
        { method: 'POST', body: '{}' }
      );
      setConfirmRollbackId(null);
      setNotice(
        `Job #${jobId} rolled back surgically: ${res.revertedInserts} inserted record(s) removed and ${res.revertedUpdates} updated record(s) restored to pre-import values.`
      );
      await Promise.all([loadDatasetsAndHistory(), onDataSynced()]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Rollback failed.');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDownloadTemplate() {
    setError(null);
    try {
      await downloadProtectedFile(
        `/excel-sync/templates/${selectedDatasetType}`,
        `OHB_PCMS_Template_${selectedDatasetType}.xlsx`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to download template.');
    }
  }

  async function handleDownloadJobArtifact(jobId: number, kind: 'summary' | 'errors' | 'failed' | 'original', origName?: string) {
    setError(null);
    const defaultNames = {
      summary: `excel_sync_summary_${jobId}.json`,
      errors: `excel_sync_errors_${jobId}.csv`,
      failed: `excel_sync_failed_records_${jobId}.csv`,
      original: origName || `upload_${jobId}.xlsx`,
    };
    try {
      await downloadProtectedFile(`/excel-sync/jobs/${jobId}/download/${kind}`, defaultNames[kind]);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to download ${kind} artifact.`);
    }
  }

  const filteredPreview = (validation?.previewRows || []).filter((r) => {
    if (previewFilter === 'VALID') return r.validationStatus === 'VALID';
    if (previewFilter === 'CONFLICTS')
      return r.validationStatus === 'DUPLICATE_IDENTICAL' || r.validationStatus === 'AMBIGUOUS_DUPLICATE' || r.dbMatchStatus === 'EXISTING' || r.dbMatchStatus === 'LOCKED_CONFLICT';
    if (previewFilter === 'INVALID') return r.validationStatus === 'INVALID' || r.validationStatus === 'AMBIGUOUS_DUPLICATE';
    return true;
  });

  const hasIssuesRequiringAck =
    Boolean(validation && (validation.counts.invalidRows > 0 || validation.counts.ambiguousRows > 0));

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <Database className="h-5 w-5" style={{ color: branding.secondaryColor }} />
            <h1 className="text-base font-bold" style={{ color: branding.secondaryColor }}>
              Data Management · Excel Import & Synchronization
            </h1>
          </div>
          <p className="text-xs text-slate-600 mt-1 max-w-3xl">
            Super Administrator dataset integration pipeline for Round 1 historical workbooks (.xlsx, .xls, .csv) and ongoing
            multi-dataset synchronization with automatic column recognition, conflict detection, safety checkpoints, and targeted rollback.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleDownloadTemplate}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold border border-slate-300 bg-white rounded hover:border-[#3A99CF] transition-colors"
            style={{ color: branding.secondaryColor }}
          >
            <Download className="h-3.5 w-3.5" style={{ color: branding.primaryColor }} />
            <span>Download Official Template (.xlsx)</span>
          </button>
          <button
            type="button"
            onClick={() => void loadDatasetsAndHistory()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-slate-300 bg-white rounded hover:border-[#485EA9] text-slate-700"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Sync Lifecycle Status Bar */}
      {uploadInit && (
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-[11px] font-bold uppercase tracking-wide text-slate-500 mb-2">
            Synchronization Job #{uploadInit.jobId} Lifecycle Status
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2 text-[11px]">
            {[
              'PENDING_VALIDATION',
              'VALIDATION_COMPLETED',
              'READY_TO_IMPORT',
              'IMPORTING',
              'SUCCESSFULLY_SYNCHRONIZED',
              'PARTIALLY_SYNCHRONIZED',
              'FAILED',
            ].map((st) => {
              const isCurrent = currentSyncStatus === st;
              return (
                <div
                  key={st}
                  className="px-2.5 py-2 border rounded text-center font-bold"
                  style={
                    isCurrent
                      ? {
                          backgroundColor: st === 'FAILED' ? '#D29441' : branding.secondaryColor,
                          borderColor: st === 'FAILED' ? '#D29441' : branding.secondaryColor,
                          color: '#FFFFFF',
                        }
                      : { backgroundColor: '#F5F7FA', borderColor: '#E2E8F0', color: '#64748B' }
                  }
                >
                  {SYNC_LIFECYCLE_LABELS[st]}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {error && (
        <div
          className="p-3 border rounded text-xs font-medium flex items-start gap-2"
          style={{ borderColor: '#D29441', backgroundColor: '#D2944118', color: '#0F172A' }}
          role="alert"
        >
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-[#D29441]" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div
          className="p-3 border rounded text-xs font-medium flex items-start gap-2"
          style={{ borderColor: '#3A99CF', backgroundColor: '#3A99CF14', color: '#0F172A' }}
        >
          <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 text-[#3A99CF]" />
          <span>{notice}</span>
        </div>
      )}

      {/* Step 1: Target Campaign, Dataset Selection & File Upload */}
      <form onSubmit={handleUploadAndInspect} className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex items-center justify-between gap-2 border-b border-slate-200 pb-3">
          <h2 className="text-sm font-bold text-slate-900">1. Upload Dataset & Target Campaign Context</h2>
          <span className="text-[11px] font-medium text-slate-500">Formats: .xlsx, .xls, .csv</span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">Target Campaign Year & Round</label>
            <select
              value={targetCampaignId}
              onChange={(e) => setTargetCampaignId(Number(e.target.value))}
              className="w-full px-3 py-2 text-xs font-medium border border-slate-300 rounded bg-white"
            >
              {campaigns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.campaign_year} · {c.round_label || `Round ${c.round_number}`} — {c.name} ({c.status})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">Dataset Type</label>
            <select
              value={selectedDatasetType}
              onChange={(e) => setSelectedDatasetType(e.target.value)}
              className="w-full px-3 py-2 text-xs font-medium border border-slate-300 rounded bg-white"
            >
              {datasets.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">Select Excel / CSV File</label>
            <input
              type="file"
              accept=".xlsx,.xls,.csv"
              onChange={(e) => setFile(e.target.files?.[0] || null)}
              className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white"
            />
          </div>
        </div>

        {activeDatasetDef && (
          <div className="bg-[#F5F7FA] border border-slate-200 rounded p-3 text-xs flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="font-bold text-slate-800">{activeDatasetDef.title}: </span>
              <span className="text-slate-600">{activeDatasetDef.subtitle}</span>
            </div>
            <div className="text-[11px] font-mono text-slate-600">
              Targets: {activeDatasetDef.targetTables.join(', ')}
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-[11px] text-slate-500">
            Original files are validated, checksummed (SHA-256), and archived securely for audit & recovery.
          </div>
          <button
            type="submit"
            disabled={busyAction !== null || !file}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold rounded text-white disabled:opacity-50"
            style={{ backgroundColor: branding.buttonBg }}
          >
            <Upload className="h-3.5 w-3.5" />
            <span>{busyAction === 'uploading' ? 'Analyzing Workbook...' : 'Upload & Inspect Structure'}</span>
          </button>
        </div>
      </form>

      {/* Step 2: Worksheet Selection, Auto & Manual Column Mapping & Conflict Options */}
      {uploadInit && activeDatasetDef && (
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                2. Intelligent Recognition, Mapping & Conflict Strategy — {uploadInit.fileName}
              </h2>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Auto-detected layout & headers. Verify worksheet selection, adjust any column mapping overrides, and validate.
              </p>
            </div>
            <span className="text-xs font-bold tabular-nums text-[#485EA9]">
              {uploadInit.totalRows.toLocaleString()} detected data rows
            </span>
          </div>

          {/* Worksheet checkboxes */}
          <div>
            <div className="text-xs font-bold text-slate-700 mb-2">Detected Worksheets</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {uploadInit.sheets.map((sh) => {
                const checked = selectedWorksheets.includes(sh.worksheet);
                return (
                  <label
                    key={sh.worksheet}
                    className="flex items-center justify-between gap-2 px-3 py-2 border border-slate-200 rounded bg-[#F5F7FA] text-xs cursor-pointer"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setSelectedWorksheets((prev) => Array.from(new Set([...prev, sh.worksheet])));
                          } else {
                            setSelectedWorksheets((prev) => prev.filter((x) => x !== sh.worksheet));
                          }
                        }}
                      />
                      <span className="font-bold truncate">{sh.worksheet}</span>
                      {sh.isSummarySheet && (
                        <span className="text-[10px] font-bold text-[#D29441]">(Summary Rollup)</span>
                      )}
                    </span>
                    <span className="text-[11px] tabular-nums text-slate-600 shrink-0">
                      {sh.dataRowCount} rows {sh.detectedDayNumber ? `· Day ${sh.detectedDayNumber}` : ''}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>

          {/* Unrecognized / Missing warnings */}
          {((validation?.unrecognizedColumns || uploadInit.unrecognizedColumns).length > 0 ||
            (validation?.missingRequiredFields || uploadInit.missingRequiredFields).length > 0) && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
              {(validation?.missingRequiredFields || uploadInit.missingRequiredFields).length > 0 && (
                <div className="p-3 border border-[#D29441] bg-[#D29441]/10 rounded">
                  <div className="font-bold text-[#D29441]">Missing Required Mapped Columns</div>
                  <div className="text-slate-700 mt-1">
                    {(validation?.missingRequiredFields || uploadInit.missingRequiredFields).join(', ')}
                  </div>
                </div>
              )}
              {(validation?.unrecognizedColumns || uploadInit.unrecognizedColumns).length > 0 && (
                <div className="p-3 border border-slate-200 bg-slate-50 rounded">
                  <div className="font-bold text-slate-700">
                    Unrecognized / Unmapped Spreadsheet Columns (
                    {(validation?.unrecognizedColumns || uploadInit.unrecognizedColumns).length})
                  </div>
                  <div className="text-[11px] text-slate-600 mt-1 truncate">
                    {(validation?.unrecognizedColumns || uploadInit.unrecognizedColumns)
                      .slice(0, 8)
                      .map((c) => `${c.label} (${c.colKey.replace('column_', 'Col ')})`)
                      .join(', ')}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Column Mapping Grid */}
          <div>
            <div className="flex items-center justify-between gap-2 mb-2">
              <div className="text-xs font-bold text-slate-700">Column Mapping (Auto-Matched & Manual Override)</div>
              <button
                type="button"
                onClick={() => setShowAllMappingFields((v) => !v)}
                className="text-xs font-bold text-[#3A99CF] hover:underline"
              >
                {showAllMappingFields
                  ? 'Show Core & Mapped Fields Only'
                  : `Show All ${activeDatasetDef.fields.length} Dataset Fields`}
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 max-h-[360px] overflow-y-auto p-1">
              {activeDatasetDef.fields
                .filter((f) => showAllMappingFields || f.required || Boolean(mapping[f.key]))
                .map((field) => (
                  <div key={field.key} className="border border-slate-200 rounded p-2.5 bg-[#F5F7FA]">
                    <div className="flex items-center justify-between gap-1 text-xs mb-1">
                      <span className="font-bold text-slate-800">{field.label}</span>
                      {field.required && <span className="text-[10px] font-bold text-[#D29441]">REQUIRED</span>}
                    </div>
                    <select
                      value={mapping[field.key] || ''}
                      onChange={(e) =>
                        setMapping((prev) => ({
                          ...prev,
                          [field.key]: e.target.value,
                        }))
                      }
                      className="w-full px-2 py-1.5 text-xs border border-slate-300 rounded bg-white"
                    >
                      <option value="">-- Not Mapped --</option>
                      {uploadInit.allColumns.map((col) => (
                        <option key={col.colKey} value={col.colKey}>
                          {col.colLetter}: {col.label}
                          {col.sampleValues[0] ? ` (e.g. "${col.sampleValues[0].slice(0, 22)}")` : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
            </div>
          </div>

          {/* Conflict Strategy & Approval Target */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 border-t border-slate-200 pt-4">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Duplicate & Existing Record Conflict Strategy
              </label>
              <select
                value={conflictMode}
                onChange={(e) => setConflictMode(e.target.value as 'INSERT_NEW' | 'UPDATE_EXISTING' | 'UPSERT')}
                className="w-full px-3 py-2 text-xs font-medium border border-slate-300 rounded bg-white"
              >
                <option value="UPSERT">Insert New & Update Existing (Non-Blank Merge — Recommended)</option>
                <option value="INSERT_NEW">Insert New Records Only (Skip Existing Records)</option>
                <option value="UPDATE_EXISTING">Update Existing Records Only (Skip New Records)</option>
              </select>
              <p className="text-[11px] text-slate-500 mt-1">
                Blank Excel cells never overwrite existing non-empty database values. Approved/locked reports are preserved.
              </p>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Synchronized Daily Report Workflow Status
              </label>
              <select
                value={targetReportStatus}
                onChange={(e) => setTargetReportStatus(e.target.value as 'DRAFT' | 'SUBMITTED' | 'APPROVED')}
                className="w-full px-3 py-2 text-xs font-medium border border-slate-300 rounded bg-white"
              >
                <option value="APPROVED">Approved & Verified (Reflects Immediately on Executive Dashboard)</option>
                <option value="SUBMITTED">Submitted (Pending Review)</option>
                <option value="DRAFT">Draft (Staging)</option>
              </select>
              <p className="text-[11px] text-slate-500 mt-1">
                Use Approved for already-collected official Round 1 datasets so dashboards and reports reflect them immediately.
              </p>
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => void handleValidate()}
              disabled={busyAction !== null || selectedWorksheets.length === 0}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold rounded text-white disabled:opacity-50"
              style={{ backgroundColor: branding.primaryColor }}
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>{busyAction === 'validating' ? 'Validating Records...' : 'Validate & Preview Synchronization'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Step 3: Validation Summary, Interactive Preview & Confirmation */}
      {validation && (
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
            <h2 className="text-sm font-bold text-slate-900">
              3. Validation Results & Synchronization Preview — {validation.campaign.campaign_year} ·{' '}
              {validation.campaign.round_label || `Round ${validation.campaign.round_number}`}
            </h2>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void handleDownloadJobArtifact(validation.jobId, 'errors')}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-bold border border-slate-300 rounded bg-white hover:border-[#3A99CF]"
              >
                <Download className="h-3 w-3" />
                <span>Errors CSV</span>
              </button>
              <button
                type="button"
                onClick={() => void handleDownloadJobArtifact(validation.jobId, 'failed')}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-bold border border-slate-300 rounded bg-white hover:border-[#3A99CF]"
              >
                <Download className="h-3 w-3" />
                <span>Failed Records CSV</span>
              </button>
            </div>
          </div>

          {/* 6 KPI Summary Cards */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            <div className="border border-slate-200 rounded p-3 bg-[#F5F7FA]">
              <div className="text-[11px] text-slate-600">Total Data Rows</div>
              <div className="text-lg font-bold tabular-nums text-slate-900">{validation.counts.totalRows}</div>
            </div>
            <div className="border border-slate-200 rounded p-3 bg-[#F5F7FA]">
              <div className="text-[11px] text-slate-600">New Inserts Planned</div>
              <div className="text-lg font-bold tabular-nums text-[#485EA9]">{validation.counts.newRowsPlanned}</div>
            </div>
            <div className="border border-slate-200 rounded p-3 bg-[#F5F7FA]">
              <div className="text-[11px] text-slate-600">Existing Updates Planned</div>
              <div className="text-lg font-bold tabular-nums text-[#3A99CF]">{validation.counts.updateRowsPlanned}</div>
            </div>
            <div className="border border-slate-200 rounded p-3 bg-[#F5F7FA]">
              <div className="text-[11px] text-slate-600">Identical Duplicates</div>
              <div className="text-lg font-bold tabular-nums text-slate-700">{validation.counts.duplicateRows}</div>
            </div>
            <div className="border border-slate-200 rounded p-3 bg-[#F5F7FA]">
              <div className="text-[11px] text-slate-600">Invalid / Missing Rows</div>
              <div className="text-lg font-bold tabular-nums text-[#D29441]">{validation.counts.invalidRows}</div>
            </div>
            <div className="border border-slate-200 rounded p-3 bg-[#F5F7FA]">
              <div className="text-[11px] text-slate-600">Ambiguous / Locked Skip</div>
              <div className="text-lg font-bold tabular-nums text-[#D29441]">
                {validation.counts.ambiguousRows} / {validation.counts.lockedConflictRows}
              </div>
            </div>
          </div>

          {/* Preview Filter Tabs */}
          <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-2 text-xs">
            {(
              [
                ['ALL', `All Rows (${validation.previewRows.length})`],
                ['VALID', `Valid (${validation.counts.validRows})`],
                ['CONFLICTS', 'Duplicates & Existing'],
                ['INVALID', `Invalid & Ambiguous (${validation.counts.invalidRows + validation.counts.ambiguousRows})`],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setPreviewFilter(k)}
                className={`px-3 py-1.5 rounded font-bold border ${
                  previewFilter === k
                    ? 'bg-[#485EA9] text-white border-[#485EA9]'
                    : 'bg-white text-slate-700 border-slate-200 hover:border-[#3A99CF]'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>

          {/* Preview Table */}
          <div className="overflow-x-auto border border-slate-200 rounded max-h-[340px]">
            <table className="w-full text-xs text-left border-collapse">
              <thead className="bg-[#F5F7FA] text-slate-700 sticky top-0 border-b border-slate-200">
                <tr>
                  <th className="px-3 py-2 font-bold">Sheet / Row</th>
                  <th className="px-3 py-2 font-bold">Zone</th>
                  <th className="px-3 py-2 font-bold">Woreda</th>
                  <th className="px-3 py-2 font-bold">Day / Scope</th>
                  <th className="px-3 py-2 font-bold">Validation</th>
                  <th className="px-3 py-2 font-bold">DB Match</th>
                  <th className="px-3 py-2 font-bold">Planned Action</th>
                  <th className="px-3 py-2 font-bold">Notes / Errors</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredPreview.slice(0, 120).map((row, idx) => (
                  <tr key={`${row.worksheet}-${row.rowNumber}-${idx}`} className="hover:bg-slate-50">
                    <td className="px-3 py-2 tabular-nums whitespace-nowrap">
                      {row.worksheet} #{row.rowNumber}
                    </td>
                    <td className="px-3 py-2">{row.zone || '—'}</td>
                    <td className="px-3 py-2 font-medium">{row.woreda || '—'}</td>
                    <td className="px-3 py-2 whitespace-nowrap">{row.dayLabel}</td>
                    <td className="px-3 py-2 font-bold whitespace-nowrap">
                      <span
                        style={{
                          color:
                            row.validationStatus === 'VALID'
                              ? '#485EA9'
                              : row.validationStatus === 'DUPLICATE_IDENTICAL'
                              ? '#64748B'
                              : '#D29441',
                        }}
                      >
                        {row.validationStatus}
                      </span>
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">{row.dbMatchStatus}</td>
                    <td className="px-3 py-2 font-bold whitespace-nowrap">{row.plannedAction}</td>
                    <td className="px-3 py-2 text-[11px] text-slate-600">
                      {row.issueMessages.length > 0 ? row.issueMessages.join('; ') : 'Ready'}
                    </td>
                  </tr>
                ))}
                {filteredPreview.length === 0 && (
                  <tr>
                    <td colSpan={8} className="px-3 py-6 text-center text-slate-500">
                      No rows match the selected preview filter.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* Explicit confirmation & execution */}
          <div className="bg-[#F5F7FA] border border-slate-200 rounded p-4 space-y-3">
            {hasIssuesRequiringAck && (
              <label className="flex items-start gap-2 text-xs text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={excludeInvalidConfirmed}
                  onChange={(e) => setExcludeInvalidConfirmed(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  I have reviewed the <strong>{validation.counts.invalidRows}</strong> invalid row(s) and{' '}
                  <strong>{validation.counts.ambiguousRows}</strong> ambiguous duplicate(s), and confirm excluding invalid/ambiguous
                  rows while synchronizing only valid records.
                </span>
              </label>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="text-[11px] text-slate-600">
                An automatic pre-import full safety backup checkpoint is created prior to transactional database synchronization.
              </div>
              <button
                type="button"
                onClick={() => void handleConfirmSync()}
                disabled={
                  busyAction !== null ||
                  validation.counts.validRows === 0 ||
                  (hasIssuesRequiringAck && !excludeInvalidConfirmed) ||
                  ['SUCCESSFULLY_SYNCHRONIZED', 'PARTIALLY_SYNCHRONIZED'].includes(validation.syncStatus)
                }
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold rounded text-white disabled:opacity-50"
                style={{ backgroundColor: branding.secondaryColor }}
              >
                <FileSpreadsheet className="h-3.5 w-3.5" />
                <span>
                  {busyAction === 'importing'
                    ? 'Synchronizing Database...'
                    : `Confirm & Synchronize (${validation.counts.newRowsPlanned} Insert, ${validation.counts.updateRowsPlanned} Update)`}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Step 4: Import History, Downloads & Targeted Rollback */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
        <div className="flex items-center justify-between gap-2 border-b border-slate-200 pb-3">
          <div className="flex items-center gap-2">
            <History className="h-4 w-4" style={{ color: branding.secondaryColor }} />
            <h2 className="text-sm font-bold text-slate-900">Import & Synchronization History</h2>
          </div>
          <span className="text-[11px] text-slate-500">{history.length} recent job(s)</span>
        </div>

        <div className="overflow-x-auto border border-slate-200 rounded">
          <table className="w-full text-xs text-left border-collapse">
            <thead className="bg-[#F5F7FA] text-slate-700 border-b border-slate-200">
              <tr>
                <th className="px-3 py-2 font-bold">Job</th>
                <th className="px-3 py-2 font-bold">File & Dataset</th>
                <th className="px-3 py-2 font-bold">Campaign Year / Round</th>
                <th className="px-3 py-2 font-bold">Status</th>
                <th className="px-3 py-2 font-bold tabular-nums">Rows (Ins / Upd / Skip / Fail)</th>
                <th className="px-3 py-2 font-bold">Uploaded By</th>
                <th className="px-3 py-2 font-bold">Reports & Recovery</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {history.map((job) => {
                const canRollback =
                  job.sync_status === 'SUCCESSFULLY_SYNCHRONIZED' || job.sync_status === 'PARTIALLY_SYNCHRONIZED';
                return (
                  <tr key={job.id} className="hover:bg-slate-50">
                    <td className="px-3 py-2.5 font-mono tabular-nums">#{job.id}</td>
                    <td className="px-3 py-2.5">
                      <div className="font-bold text-slate-900">{job.file_name}</div>
                      <div className="text-[11px] text-slate-500">{job.dataset_type}</div>
                      {job.pre_import_backup_file && (
                        <div className="text-[10px] text-slate-500 font-mono">Backup: {job.pre_import_backup_file}</div>
                      )}
                    </td>
                    <td className="px-3 py-2.5 tabular-nums whitespace-nowrap">
                      {job.campaign_year} · {job.round_label || `Round ${job.round_number}`}
                    </td>
                    <td className="px-3 py-2.5 font-bold whitespace-nowrap">
                      <span
                        style={{
                          color:
                            job.sync_status === 'SUCCESSFULLY_SYNCHRONIZED'
                              ? '#485EA9'
                              : job.sync_status === 'FAILED' || job.sync_status === 'ROLLED_BACK'
                              ? '#D29441'
                              : '#3A99CF',
                        }}
                      >
                        {SYNC_LIFECYCLE_LABELS[job.sync_status] || job.sync_status}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 tabular-nums whitespace-nowrap">
                      {job.total_rows} total ·{' '}
                      <span className="font-bold text-[#485EA9]">{job.inserted_rows}</span> /{' '}
                      <span className="font-bold text-[#3A99CF]">{job.updated_rows}</span> / {job.skipped_rows} /{' '}
                      <span className="font-bold text-[#D29441]">{job.failed_rows + job.invalid_rows}</span>
                    </td>
                    <td className="px-3 py-2.5">
                      <div>{job.uploaded_by_name || 'Super Admin'}</div>
                      <div className="text-[10px] text-slate-500 tabular-nums">
                        {job.created_at ? job.created_at.slice(0, 19).replace('T', ' ') : ''}
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleDownloadJobArtifact(job.id, 'summary')}
                          className="px-2 py-1 text-[11px] border border-slate-200 rounded bg-white hover:border-[#3A99CF]"
                        >
                          Summary
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDownloadJobArtifact(job.id, 'errors')}
                          className="px-2 py-1 text-[11px] border border-slate-200 rounded bg-white hover:border-[#3A99CF]"
                        >
                          Errors
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDownloadJobArtifact(job.id, 'failed')}
                          className="px-2 py-1 text-[11px] border border-slate-200 rounded bg-white hover:border-[#3A99CF]"
                        >
                          Failed
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDownloadJobArtifact(job.id, 'original', job.file_name)}
                          className="px-2 py-1 text-[11px] border border-slate-200 rounded bg-white hover:border-[#3A99CF]"
                        >
                          Source File
                        </button>
                        {canRollback && confirmRollbackId !== job.id && (
                          <button
                            type="button"
                            onClick={() => setConfirmRollbackId(job.id)}
                            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-bold border border-[#D29441] text-[#D29441] rounded bg-white hover:bg-[#D29441]/10"
                          >
                            <RotateCcw className="h-3 w-3" />
                            <span>Rollback</span>
                          </button>
                        )}
                        {canRollback && confirmRollbackId === job.id && (
                          <div className="inline-flex items-center gap-1 bg-[#D29441]/10 border border-[#D29441] rounded px-2 py-0.5">
                            <span className="text-[10px] font-bold text-slate-800">Revert only this batch?</span>
                            <button
                              type="button"
                              disabled={busyAction !== null}
                              onClick={() => void handleRollback(job.id)}
                              className="px-1.5 py-0.5 text-[10px] font-bold bg-[#D29441] text-white rounded"
                            >
                              Confirm
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmRollbackId(null)}
                              className="px-1.5 py-0.5 text-[10px] text-slate-700"
                            >
                              Cancel
                            </button>
                          </div>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {history.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-3 py-6 text-center text-slate-500">
                    No Excel synchronization jobs recorded yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
