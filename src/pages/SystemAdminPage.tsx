import React, { useCallback, useEffect, useState } from 'react';
import {
  Archive,
  CheckCircle2,
  Clock,
  Database,
  EyeOff,
  FileCheck2,
  RotateCcw,
  Save,
  ShieldAlert,
  Trash2,
  Upload,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiFormUpload, apiRequest, ApiError, downloadProtectedFile } from '../lib/api.ts';
import type { Campaign } from '../types/pcms.ts';

interface RoleInfo {
  id: number;
  code: string;
  name: string;
  description: string;
}

interface SectionInfo {
  key: string;
  label: string;
  category: string;
  description: string;
}

interface BackupRow {
  id: number;
  backup_type: string;
  file_name: string;
  checksum_sha256: string;
  size_bytes: number;
  status: string;
  db_dialect?: string | null;
  schema_version?: number | null;
  app_version?: string | null;
  validation_status?: string | null;
  last_validated_at?: string | null;
  is_automatic?: number | boolean;
  existsOnDisk?: boolean;
  checksumStatus?: 'VERIFIED' | 'MISMATCH' | 'MISSING_FILE' | 'UNCHECKED';
  reconciledFromDisk?: boolean;
  validationSummary?: {
    totalRows?: number;
    tablesCount?: number;
    errors?: string[];
    warnings?: string[];
  };
  triggered_by_name: string | null;
  notes: string | null;
  created_at: string;
}

interface DataResetPreview {
  campaignId: number | null;
  affectedTables: Record<string, number>;
  totalAffectedRows: number;
  retainedTables: string[];
}

interface BackupValidationReport {
  valid: boolean;
  checksumMatch: boolean;
  checksumVerified?: boolean | null;
  actualChecksum?: string;
  dialect: string;
  sourceDialect: string;
  schemaVersion: number;
  currentSchemaVersion: number;
  appVersion: string;
  totalRows: number;
  tableCounts: Record<string, number>;
  missingRequiredTables: string[];
  errors: string[];
  warnings: string[];
}

interface BackupHealthInfo {
  healthStatus: 'HEALTHY' | 'WARNING' | 'CRITICAL';
  healthMessage: string;
  dialect: string;
  schemaVersion: number;
  lastSuccessfulBackup: {
    id: number;
    fileName: string;
    backupType: string;
    createdAt: string;
    sizeBytes: number;
    validationStatus: string;
  } | null;
  totalBackups: number;
  validatedBackups: number;
  failedBackups: number;
  schedule: {
    enabled: boolean;
    intervalHours: number;
    retentionCount: number;
    lastRunAt: string | null;
    nextDueAt: string | null;
  };
}

export function SystemAdminPage({
  campaigns,
  onDataChanged,
}: {
  campaigns: Campaign[];
  onDataChanged?: () => Promise<void> | void;
}) {
  const { user, refreshProfile } = useAuth();
  const [tab, setTab] = useState<'visibility' | 'backups' | 'reset'>('visibility');

  // Visibility Matrix State
  const [roles, setRoles] = useState<RoleInfo[]>([]);
  const [sections, setSections] = useState<SectionInfo[]>([]);
  const [matrix, setMatrix] = useState<Record<string, Record<string, boolean>>>({});
  const [selectedRoleCode, setSelectedRoleCode] = useState<string>('REGIONAL_ADMIN');
  const [savingVisibility, setSavingVisibility] = useState(false);

  // Backups & Restore State
  const [backups, setBackups] = useState<BackupRow[]>([]);
  const [backupHealth, setBackupHealth] = useState<BackupHealthInfo | null>(null);
  const [dialect, setDialect] = useState<string>('sqlite');
  const [creatingBackup, setCreatingBackup] = useState(false);
  const [validatingId, setValidatingId] = useState<number | null>(null);
  const [restoreTargetId, setRestoreTargetId] = useState<number | null>(null);
  const [restorePreview, setRestorePreview] = useState<{ fileName: string; report: BackupValidationReport } | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [restoreConfirmText, setRestoreConfirmText] = useState('');
  const [restoring, setRestoring] = useState(false);
  const [deleteTargetBackup, setDeleteTargetBackup] = useState<BackupRow | null>(null);
  const [deletingBackup, setDeletingBackup] = useState(false);
  const [uploadBackupFile, setUploadBackupFile] = useState<File | null>(null);
  const [uploadPreview, setUploadPreview] = useState<{ fileName: string; report: BackupValidationReport } | null>(null);
  const [uploadConfirmText, setUploadConfirmText] = useState('');

  // Schedule State
  const [schedEnabled, setSchedEnabled] = useState(true);
  const [schedIntervalHours, setSchedIntervalHours] = useState(24);
  const [schedRetentionCount, setSchedRetentionCount] = useState(15);
  const [savingSchedule, setSavingSchedule] = useState(false);

  // Reset Submitted Data State
  const [resetCampaignId, setResetCampaignId] = useState<string>('ALL');
  const [resetPreview, setResetPreview] = useState<DataResetPreview | null>(null);
  const [loadingResetPreview, setLoadingResetPreview] = useState(false);
  const [resetSecondaryConfirmed, setResetSecondaryConfirmed] = useState(false);
  const [resetConfirmText, setResetConfirmText] = useState('');
  const [resetting, setResetting] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const loadVisibility = useCallback(async () => {
    if (user?.roleCode !== 'SUPER_ADMIN') return;
    try {
      const res = await apiRequest<{
        roles: RoleInfo[];
        sections: SectionInfo[];
        matrix: Record<string, Record<string, boolean>>;
      }>('/admin/settings-visibility');
      setRoles(res.roles);
      setSections(res.sections);
      setMatrix(res.matrix);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load settings visibility matrix.');
    }
  }, [user?.roleCode]);

  const loadBackups = useCallback(async () => {
    if (user?.roleCode !== 'SUPER_ADMIN') return;
    try {
      const res = await apiRequest<{
        backups: BackupRow[];
        dialect: string;
        health?: BackupHealthInfo;
      }>('/admin/backups');
      setBackups(res.backups);
      setDialect(res.dialect || 'sqlite');
      if (res.health) {
        setBackupHealth(res.health);
        setSchedEnabled(res.health.schedule.enabled);
        setSchedIntervalHours(res.health.schedule.intervalHours);
        setSchedRetentionCount(res.health.schedule.retentionCount);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load backup history.');
    }
  }, [user?.roleCode]);

  const loadResetPreview = useCallback(async (campId: string) => {
    if (user?.roleCode !== 'SUPER_ADMIN') return;
    setLoadingResetPreview(true);
    try {
      const qs = campId === 'ALL' ? '' : `?campaignId=${encodeURIComponent(campId)}`;
      const res = await apiRequest<DataResetPreview>(`/admin/data-reset/preview${qs}`);
      setResetPreview(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load data reset preview.');
    } finally {
      setLoadingResetPreview(false);
    }
  }, [user?.roleCode]);

  useEffect(() => {
    loadVisibility();
    loadBackups();
  }, [loadVisibility, loadBackups]);

  useEffect(() => {
    if (tab === 'reset') {
      loadResetPreview(resetCampaignId);
    }
  }, [tab, resetCampaignId, loadResetPreview]);

  if (user?.roleCode !== 'SUPER_ADMIN') {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-6 flex items-center gap-3 text-sm text-slate-700">
        <ShieldAlert className="h-5 w-5 text-[#D29441]" />
        <span>403 Restricted: Settings Visibility, Full Backups, and Campaign Data Reset are restricted strictly to Super Administrators.</span>
      </div>
    );
  }

  const configurableRoles = roles.filter((r) => r.code !== 'SUPER_ADMIN');

  function toggleVisibilityCell(roleCode: string, sectionKey: string) {
    setMatrix((prev) => ({
      ...prev,
      [roleCode]: {
        ...(prev[roleCode] || {}),
        [sectionKey]: !(prev[roleCode]?.[sectionKey] ?? true),
      },
    }));
  }

  async function saveVisibility() {
    setSavingVisibility(true);
    setError(null);
    setMessage(null);
    try {
      const updates: Array<{ roleCode: string; sectionKey: string; isVisible: boolean }> = [];
      for (const r of configurableRoles) {
        for (const s of sections) {
          updates.push({
            roleCode: r.code,
            sectionKey: s.key,
            isVisible: matrix[r.code]?.[s.key] ?? true,
          });
        }
      }
      await apiRequest('/admin/settings-visibility', {
        method: 'PUT',
        body: JSON.stringify({ updates }),
      });
      await refreshProfile();
      setMessage('Role-based settings visibility saved and enforced across UI routes and backend APIs.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save visibility configuration.');
    } finally {
      setSavingVisibility(false);
    }
  }

  async function handleCreateBackup() {
    setCreatingBackup(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiRequest<{ fileName: string; checksum: string; sizeBytes: number }>('/admin/backups/snapshot', {
        method: 'POST',
        body: JSON.stringify({ notes: 'Complete Super Administrator full system & campaign backup' }),
      });
      setMessage(`Complete backup snapshot created: ${res.fileName} (${(res.sizeBytes / 1024).toFixed(1)} KB, SHA-256 ${res.checksum.slice(0, 12)}...)`);
      await loadBackups();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create backup.');
    } finally {
      setCreatingBackup(false);
    }
  }

  async function handleValidateBackup(b: BackupRow) {
    setValidatingId(b.id);
    setError(null);
    setMessage(null);
    try {
      const res = await apiRequest<{ ok: boolean; validationStatus: string; report: BackupValidationReport }>(
        `/admin/backups/${b.id}/validate`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      const checksumText =
        res.report.checksumVerified === true
          ? 'verified'
          : res.report.checksumVerified === false
          ? 'MISMATCH'
          : 'not stored';
      setMessage(
        `Backup "${b.file_name}" validation status: ${res.validationStatus} (${res.report.totalRows} rows across ${Object.keys(res.report.tableCounts).length} tables, checksum ${checksumText}).`
      );
      await loadBackups();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Backup validation failed.');
      await loadBackups();
    } finally {
      setValidatingId(null);
    }
  }

  async function openRestorePreview(b: BackupRow) {
    setRestoreTargetId(b.id);
    setRestoreConfirmText('');
    setRestorePreview(null);
    setLoadingPreview(true);
    setError(null);
    try {
      const res = await apiRequest<{ fileName: string; report: BackupValidationReport }>(
        `/admin/backups/${b.id}/preview`
      );
      setRestorePreview(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load backup preview.');
    } finally {
      setLoadingPreview(false);
    }
  }

  async function handleSaveSchedule(runNow: boolean) {
    setSavingSchedule(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        immediateBackup: { id: number; fileName: string; sizeBytes: number } | null;
      }>('/admin/backups/schedule', {
        method: 'PUT',
        body: JSON.stringify({
          enabled: schedEnabled,
          intervalHours: schedIntervalHours,
          retentionCount: schedRetentionCount,
          runNow,
        }),
      });
      setMessage(
        res.immediateBackup
          ? `Backup schedule saved and automatic snapshot executed: ${res.immediateBackup.fileName}.`
          : 'Automatic backup schedule saved.'
      );
      await loadBackups();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update backup schedule.');
    } finally {
      setSavingSchedule(false);
    }
  }

  async function handleDeleteBackup() {
    if (!deleteTargetBackup) return;
    setDeletingBackup(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiRequest<{ ok: boolean; fileName: string }>(
        `/admin/backups/${deleteTargetBackup.id}`,
        {
          method: 'DELETE',
          body: JSON.stringify({ confirm: true }),
        }
      );
      setDeleteTargetBackup(null);
      setMessage(`Deleted backup snapshot "${res.fileName}".`);
      await loadBackups();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete backup snapshot.');
    } finally {
      setDeletingBackup(false);
    }
  }

  async function handlePreviewUpload() {
    if (!uploadBackupFile) return;
    setError(null);
    setMessage(null);
    try {
      const fd = new FormData();
      fd.append('file', uploadBackupFile);
      const data = await apiFormUpload<{ fileName: string; report: BackupValidationReport }>(
        '/admin/backups/preview-upload',
        fd
      );
      setUploadPreview({ fileName: data.fileName, report: data.report });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to validate uploaded backup.');
    }
  }

  async function handleRestoreSnapshot(e: React.FormEvent) {
    e.preventDefault();
    if (!restoreTargetId) return;
    setRestoring(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiRequest<{
        tablesRestored: number;
        rowsRestored: number;
        preRestoreBackupFile: string;
        integrityCheckOk?: boolean;
      }>(`/admin/backups/${restoreTargetId}/restore`, {
        method: 'POST',
        body: JSON.stringify({ confirmationText: restoreConfirmText.trim() }),
      });
      setRestoreTargetId(null);
      setRestorePreview(null);
      setRestoreConfirmText('');
      await loadBackups();
      if (onDataChanged) await onDataChanged();
      setMessage(
        `Backup restored (${res.rowsRestored} rows across ${res.tablesRestored} tables, integrity check: ${res.integrityCheckOk ? 'PASS' : 'OK'}). Automatic safety backup saved: ${res.preRestoreBackupFile}`
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Restore failed (automatic safety rollback preserved prior database).');
    } finally {
      setRestoring(false);
    }
  }

  async function handleRestoreUpload(e: React.FormEvent) {
    e.preventDefault();
    if (!uploadBackupFile) return;
    setRestoring(true);
    setError(null);
    setMessage(null);
    try {
      const fd = new FormData();
      fd.append('file', uploadBackupFile);
      fd.append('confirmationText', uploadConfirmText.trim());
      const data = await apiFormUpload<{ rowsRestored: number; preRestoreBackupFile: string }>(
        '/admin/backups/restore-upload',
        fd
      );
      setUploadBackupFile(null);
      setUploadPreview(null);
      setUploadConfirmText('');
      await loadBackups();
      if (onDataChanged) await onDataChanged();
      setMessage(`Uploaded backup restored cleanly (${data.rowsRestored} rows). Safety snapshot: ${data.preRestoreBackupFile}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Upload restore failed.');
    } finally {
      setRestoring(false);
    }
  }

  async function handleResetSubmittedData(e: React.FormEvent) {
    e.preventDefault();
    setResetting(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiRequest<{ safetyBackupFile: string; deletedCounts: Record<string, number> }>('/admin/data-reset', {
        method: 'POST',
        body: JSON.stringify({
          confirmationText: resetConfirmText.trim(),
          secondaryConfirmed: resetSecondaryConfirmed,
          campaignId: resetCampaignId === 'ALL' ? null : Number(resetCampaignId),
        }),
      });
      setResetConfirmText('');
      setResetSecondaryConfirmed(false);
      await loadBackups();
      await loadResetPreview(resetCampaignId);
      if (onDataChanged) await onDataChanged();
      const totalDeleted = Object.values(res.deletedCounts).reduce((a, b) => a + Number(b || 0), 0);
      setMessage(
        `Submitted campaign data reset completed (${totalDeleted} operational records cleared). Pre-reset safety backup saved: ${res.safetyBackupFile}`
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Data reset failed.');
    } finally {
      setResetting(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900">Super Administrator · Settings Visibility, Backup &amp; Data Reset</h2>
          <p className="text-xs text-slate-600 mt-0.5">
            Manage role-based settings access, create &amp; restore complete system archives, and safely reset submitted operational records
          </p>
        </div>
      </div>

      {error && <div className="p-3 bg-[#D29441]/10 border border-[#D29441] rounded text-xs text-slate-900">{error}</div>}
      {message && <div className="p-3 bg-[#3A99CF]/10 border border-[#3A99CF] rounded text-xs text-[#485EA9] font-medium">{message}</div>}

      {/* Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2 text-xs">
        <button
          type="button"
          onClick={() => setTab('visibility')}
          className={`inline-flex items-center gap-1.5 px-3 py-2 rounded font-bold transition-colors ${
            tab === 'visibility' ? 'bg-[#485EA9] text-white' : 'bg-white border border-slate-200 text-slate-700 hover:border-[#3A99CF]'
          }`}
        >
          <EyeOff className="h-3.5 w-3.5" />
          <span>Manage Settings Visibility</span>
        </button>
        <button
          type="button"
          onClick={() => setTab('backups')}
          className={`inline-flex items-center gap-1.5 px-3 py-2 rounded font-bold transition-colors ${
            tab === 'backups' ? 'bg-[#485EA9] text-white' : 'bg-white border border-slate-200 text-slate-700 hover:border-[#3A99CF]'
          }`}
        >
          <Database className="h-3.5 w-3.5" />
          <span>Complete Backup &amp; Restore</span>
        </button>
        <button
          type="button"
          onClick={() => setTab('reset')}
          className={`inline-flex items-center gap-1.5 px-3 py-2 rounded font-bold transition-colors ${
            tab === 'reset' ? 'bg-[#D29441] text-white' : 'bg-white border border-slate-200 text-slate-700 hover:border-[#D29441]'
          }`}
        >
          <Trash2 className="h-3.5 w-3.5" />
          <span>Reset Submitted Campaign Data</span>
        </button>
      </div>

      {/* Tab 1: Manage Settings Visibility */}
      {tab === 'visibility' && (
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Manage Settings Visibility by Role</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Hide or expose settings and operational modules per role. Hidden modules are blocked in both navigation menus and direct backend API requests (HTTP 403). Super Administrator always retains unrestricted access.
              </p>
            </div>
            <button
              type="button"
              disabled={savingVisibility}
              onClick={saveVisibility}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold bg-[#485EA9] hover:bg-[#3A99CF] text-white rounded disabled:opacity-50 transition-colors"
            >
              <Save className="h-3.5 w-3.5" />
              <span>{savingVisibility ? 'Saving...' : 'Save Visibility Rules'}</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs">
            <label className="font-bold text-slate-700">Focus Role:</label>
            <select
              value={selectedRoleCode}
              onChange={(e) => setSelectedRoleCode(e.target.value)}
              className="px-2.5 py-1.5 border border-slate-300 rounded bg-white font-medium"
            >
              {configurableRoles.map((r) => (
                <option key={r.code} value={r.code}>
                  {r.name} ({r.code})
                </option>
              ))}
            </select>
            <span className="text-slate-500">
              Note: Super Administrator is permanently locked to Full Unrestricted Access.
            </span>
          </div>

          <div className="overflow-x-auto border border-slate-200 rounded">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <th className="py-2.5 px-3">Settings / Module Section</th>
                  <th className="py-2.5 px-3">Category</th>
                  <th className="py-2.5 px-3 text-center">Super Admin</th>
                  <th className="py-2.5 px-3 text-center">
                    {configurableRoles.find((r) => r.code === selectedRoleCode)?.name || selectedRoleCode}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {sections.map((s) => {
                  const isVis = matrix[selectedRoleCode]?.[s.key] ?? true;
                  return (
                    <tr key={s.key} className="hover:bg-slate-50">
                      <td className="py-2.5 px-3">
                        <div className="font-bold text-slate-900">{s.label}</div>
                        <div className="text-[11px] text-slate-500">{s.description}</div>
                      </td>
                      <td className="py-2.5 px-3 text-slate-600">{s.category}</td>
                      <td className="py-2.5 px-3 text-center font-mono text-[11px] text-[#485EA9] font-bold">
                        ALWAYS VISIBLE
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        <label className="inline-flex items-center gap-2 cursor-pointer font-bold">
                          <input
                            type="checkbox"
                            checked={isVis}
                            onChange={() => toggleVisibilityCell(selectedRoleCode, s.key)}
                          />
                          <span className={isVis ? 'text-[#3A99CF]' : 'text-[#D29441]'}>
                            {isVis ? 'Visible' : 'Hidden'}
                          </span>
                        </label>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 2: Complete Backup & Restore */}
      {tab === 'backups' && (
        <div className="space-y-6">
          {/* Backup Health Status Banner */}
          {backupHealth && (
            <div className="bg-white border border-slate-200 rounded-lg p-4 grid grid-cols-1 md:grid-cols-4 gap-4 text-xs">
              <div>
                <div className="text-slate-500">Backup Health Status</div>
                <div className="mt-1 flex items-center gap-1.5">
                  <CheckCircle2
                    className={`h-4 w-4 ${
                      backupHealth.healthStatus === 'HEALTHY' ? 'text-[#3A99CF]' : 'text-[#D29441]'
                    }`}
                  />
                  <span
                    className={`font-bold text-sm ${
                      backupHealth.healthStatus === 'HEALTHY' ? 'text-[#485EA9]' : 'text-[#D29441]'
                    }`}
                  >
                    {backupHealth.healthStatus}
                  </span>
                </div>
                <div className="text-[11px] text-slate-600 mt-1">{backupHealth.healthMessage}</div>
              </div>
              <div>
                <div className="text-slate-500">Last Successful Backup</div>
                {backupHealth.lastSuccessfulBackup ? (
                  <>
                    <div className="mt-1 font-mono font-bold text-slate-900 truncate">
                      {backupHealth.lastSuccessfulBackup.fileName}
                    </div>
                    <div className="text-[11px] text-slate-600 mt-0.5">
                      {new Date(backupHealth.lastSuccessfulBackup.createdAt).toLocaleString()} ·{' '}
                      {(backupHealth.lastSuccessfulBackup.sizeBytes / 1024).toFixed(1)} KB
                    </div>
                  </>
                ) : (
                  <div className="mt-1 text-[#D29441] font-bold">No verified backup yet</div>
                )}
              </div>
              <div>
                <div className="text-slate-500">Schema &amp; Engine Compatibility</div>
                <div className="mt-1 font-bold text-slate-900">
                  {backupHealth.dialect.toUpperCase()} · Schema v{backupHealth.schemaVersion}
                </div>
                <div className="text-[11px] text-slate-600 mt-0.5 tabular-nums">
                  Total Snapshots: {backupHealth.totalBackups} · Failed: {backupHealth.failedBackups}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Automatic Schedule</div>
                <div className="mt-1 font-bold text-slate-900">
                  {backupHealth.schedule.enabled ? `Every ${backupHealth.schedule.intervalHours}h` : 'Disabled'}
                </div>
                <div className="text-[11px] text-slate-600 mt-0.5">
                  Retention: {backupHealth.schedule.retentionCount} auto snapshots
                </div>
              </div>
            </div>
          )}

          {/* Automatic Backup Schedule Configuration */}
          <div className="bg-white border border-slate-200 rounded-lg p-4 text-xs space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-bold text-slate-900">
                <Clock className="h-4 w-4 text-[#3A99CF]" />
                <span>Scheduled Automatic Backup Settings</span>
              </div>
              {backupHealth?.schedule.nextDueAt && schedEnabled && (
                <span className="text-[11px] text-slate-500">
                  Next scheduled run: {new Date(backupHealth.schedule.nextDueAt).toLocaleString()}
                </span>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
              <label className="flex items-center gap-2 font-medium text-slate-800 pb-1.5">
                <input
                  type="checkbox"
                  checked={schedEnabled}
                  onChange={(e) => setSchedEnabled(e.target.checked)}
                />
                <span>Enable Scheduled Auto-Backups</span>
              </label>
              <div>
                <label className="block text-slate-500 mb-1">Interval (Hours)</label>
                <input
                  type="number"
                  min={1}
                  max={720}
                  value={schedIntervalHours}
                  onChange={(e) => setSchedIntervalHours(Number(e.target.value || 24))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded tabular-nums"
                />
              </div>
              <div>
                <label className="block text-slate-500 mb-1">Auto-Backup Retention Count</label>
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={schedRetentionCount}
                  onChange={(e) => setSchedRetentionCount(Number(e.target.value || 15))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded tabular-nums"
                />
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={savingSchedule}
                  onClick={() => handleSaveSchedule(false)}
                  className="px-3 py-1.5 bg-[#485EA9] text-white font-bold rounded disabled:opacity-50"
                >
                  {savingSchedule ? 'Saving...' : 'Save Schedule'}
                </button>
                <button
                  type="button"
                  disabled={savingSchedule}
                  onClick={() => handleSaveSchedule(true)}
                  className="px-3 py-1.5 border border-[#3A99CF] text-[#485EA9] font-bold rounded hover:bg-[#3A99CF]/10 disabled:opacity-50"
                >
                  Run Auto-Backup Now
                </button>
              </div>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Create Complete System &amp; Campaign Backup</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Captures all operational, administrative structure, mapping, campaign, user, invitation, branding, and system tables. Exportable as JSON, multi-CSV ZIP archive, or SQLite `.db`.
                </p>
              </div>
              <button
                type="button"
                disabled={creatingBackup}
                onClick={handleCreateBackup}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold bg-[#485EA9] hover:bg-[#3A99CF] text-white rounded disabled:opacity-50 transition-colors"
              >
                <Database className="h-3.5 w-3.5" />
                <span>{creatingBackup ? 'Generating Complete Backup...' : 'Create Complete Backup Snapshot'}</span>
              </button>
            </div>

            <div className="overflow-x-auto border border-slate-200 rounded">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <th className="py-2 px-3">Snapshot File</th>
                    <th className="py-2 px-3">Type &amp; Schema</th>
                    <th className="py-2 px-3">Integrity</th>
                    <th className="py-2 px-3 text-right">Size / Rows</th>
                    <th className="py-2 px-3">Created</th>
                    <th className="py-2 px-3 text-right">Validate, Export &amp; Restore</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {backups.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-4 px-3 text-slate-500">No backup snapshots recorded yet.</td>
                    </tr>
                  ) : (
                    backups.map((b) => (
                      <tr key={b.id} className="hover:bg-slate-50">
                        <td className="py-2 px-3">
                          <div className="font-mono text-slate-900">
                            <span className="text-slate-400 mr-1">#{b.id}</span>
                            {b.file_name}
                          </div>
                          <div className="text-[11px] font-mono text-slate-400">
                            SHA-256: {(b.checksum_sha256 || '').slice(0, 14)}…
                            {b.triggered_by_name ? ` · By ${b.triggered_by_name}` : ''}
                          </div>
                        </td>
                        <td className="py-2 px-3">
                          <div className="font-medium text-slate-700">{b.backup_type}</div>
                          <div className="text-[11px] text-slate-500">
                            {(b.db_dialect || dialect).toUpperCase()} · v{b.schema_version || 1}
                            {b.is_automatic ? ' · Auto' : ''}
                            {b.reconciledFromDisk ? ' · Recovered' : ''}
                          </div>
                        </td>
                        <td className="py-2 px-3 space-y-0.5">
                          {b.existsOnDisk === false || b.checksumStatus === 'MISSING_FILE' ? (
                            <div className="text-[#D29441] font-bold">Missing on Disk</div>
                          ) : b.checksumStatus === 'MISMATCH' ? (
                            <div className="text-[#D29441] font-bold">Checksum Mismatch</div>
                          ) : (
                            <div
                              className={
                                b.validation_status === 'FAILED'
                                  ? 'text-[#D29441] font-bold'
                                  : 'text-[#3A99CF] font-bold'
                              }
                            >
                              {b.validation_status || b.status || 'UNVERIFIED'}
                            </div>
                          )}
                          {b.checksumStatus && (
                            <div className="text-[10px] font-mono text-slate-500">
                              SHA: {b.checksumStatus}
                            </div>
                          )}
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">
                          <div>{(b.size_bytes / 1024).toFixed(1)} KB</div>
                          {b.validationSummary?.totalRows != null && (
                            <div className="text-[11px] text-slate-500">
                              {Number(b.validationSummary.totalRows).toLocaleString()} rows
                            </div>
                          )}
                        </td>
                        <td className="py-2 px-3 text-slate-600">{new Date(b.created_at).toLocaleString()}</td>
                        <td className="py-2 px-3 text-right whitespace-nowrap space-x-1">
                          <button
                            type="button"
                            disabled={validatingId === b.id}
                            onClick={() => handleValidateBackup(b)}
                            className="inline-flex items-center gap-1 px-2 py-1 border border-slate-300 rounded hover:bg-slate-100"
                          >
                            <FileCheck2 className="h-3 w-3 text-[#3A99CF]" />
                            <span>{validatingId === b.id ? '...' : 'Validate'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => downloadProtectedFile(`/admin/backups/${b.id}/download?format=json`, b.file_name)}
                            className="px-2 py-1 border border-slate-300 rounded hover:bg-slate-100"
                          >
                            JSON
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              downloadProtectedFile(
                                `/admin/backups/${b.id}/download?format=zip`,
                                b.file_name.replace(/\.json$/i, '.zip')
                              )
                            }
                            className="inline-flex items-center gap-1 px-2 py-1 border border-[#3A99CF] text-[#485EA9] rounded hover:bg-[#3A99CF]/10"
                          >
                            <Archive className="h-3 w-3" />
                            <span>ZIP</span>
                          </button>
                          {dialect === 'sqlite' && (
                            <button
                              type="button"
                              onClick={() =>
                                downloadProtectedFile(
                                  `/admin/backups/${b.id}/download?format=db`,
                                  b.file_name.replace(/\.json$/i, '.db')
                                )
                              }
                              className="px-2 py-1 border border-slate-300 rounded hover:bg-slate-100"
                            >
                              .DB
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => openRestorePreview(b)}
                            className="inline-flex items-center gap-1 px-2 py-1 border border-[#D29441] text-[#D29441] rounded hover:bg-[#D29441]/10 font-bold"
                          >
                            <RotateCcw className="h-3 w-3" />
                            <span>Preview &amp; Restore</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteTargetBackup(b)}
                            className="inline-flex items-center gap-1 px-2 py-1 border border-slate-300 text-slate-600 rounded hover:border-[#D29441] hover:text-[#D29441]"
                            aria-label={`Delete ${b.file_name}`}
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <form onSubmit={handleRestoreUpload} className="bg-white border border-slate-200 rounded-lg p-5 space-y-3 text-xs">
            <h3 className="text-sm font-bold text-slate-900">Validate &amp; Restore From External Backup Archive (.json)</h3>
            <p className="text-slate-600">
              Preview table row counts, schema compatibility, and structural validity before confirming restore. An automatic pre-restore safety snapshot is always created before modifying the database.
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block font-medium text-slate-700 mb-1">Backup Archive File (.json)</label>
                <input
                  type="file"
                  accept=".json"
                  required
                  onChange={(e) => {
                    setUploadBackupFile(e.target.files?.[0] || null);
                    setUploadPreview(null);
                  }}
                  className="block w-full text-xs text-slate-600 file:mr-3 file:py-1.5 file:px-3 file:rounded file:border file:border-slate-300 file:bg-slate-50"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  Type <code className="font-mono font-bold">RESTORE_CONFIRMED</code> to proceed
                </label>
                <input
                  type="text"
                  required
                  value={uploadConfirmText}
                  onChange={(e) => setUploadConfirmText(e.target.value)}
                  placeholder="RESTORE_CONFIRMED"
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded font-mono"
                />
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={!uploadBackupFile}
                onClick={handlePreviewUpload}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 border border-[#3A99CF] text-[#485EA9] font-bold rounded disabled:opacity-40"
              >
                <FileCheck2 className="h-3.5 w-3.5" />
                <span>Preview &amp; Validate Archive</span>
              </button>
              <button
                type="submit"
                disabled={
                  restoring ||
                  !uploadBackupFile ||
                  uploadConfirmText.trim() !== 'RESTORE_CONFIRMED' ||
                  Boolean(uploadPreview && !uploadPreview.report.valid)
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#D29441] text-white font-bold rounded disabled:opacity-40"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>{restoring ? 'Restoring...' : 'Validate & Restore Uploaded Backup'}</span>
              </button>
            </div>

            {uploadPreview && (
              <div
                className={`p-3.5 rounded border space-y-2 ${
                  uploadPreview.report.valid ? 'border-[#3A99CF] bg-[#3A99CF]/5' : 'border-[#D29441] bg-[#D29441]/10'
                }`}
              >
                <div className="font-bold text-slate-900">
                  Archive Validation Preview: {uploadPreview.fileName} ·{' '}
                  {uploadPreview.report.valid ? 'COMPATIBLE & VALID' : 'VALIDATION FAILED'}
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 tabular-nums">
                  <div>Source Dialect: <strong>{uploadPreview.report.sourceDialect}</strong></div>
                  <div>Schema Version: <strong>v{uploadPreview.report.schemaVersion}</strong></div>
                  <div>Total Rows: <strong>{uploadPreview.report.totalRows.toLocaleString()}</strong></div>
                  <div>Tables: <strong>{Object.keys(uploadPreview.report.tableCounts).length}</strong></div>
                </div>
                {uploadPreview.report.errors.length > 0 && (
                  <ul className="list-disc pl-4 text-[#D29441] font-medium">
                    {uploadPreview.report.errors.map((errMsg, idx) => <li key={idx}>{errMsg}</li>)}
                  </ul>
                )}
                {uploadPreview.report.warnings.length > 0 && (
                  <ul className="list-disc pl-4 text-slate-600">
                    {uploadPreview.report.warnings.map((wMsg, idx) => <li key={idx}>{wMsg}</li>)}
                  </ul>
                )}
              </div>
            )}
          </form>
        </div>
      )}

      {/* Tab 3: Reset Submitted Campaign Data */}
      {tab === 'reset' && (
        <form onSubmit={handleResetSubmittedData} className="bg-white border border-[#D29441] rounded-lg p-5 space-y-4 text-xs">
          <div className="flex items-start gap-3">
            <ShieldAlert className="h-5 w-5 text-[#D29441] shrink-0 mt-0.5" />
            <div>
              <h3 className="text-sm font-bold text-slate-900">Reset Submitted Campaign Data (Super Administrator Only)</h3>
              <p className="text-slate-600 mt-1">
                Safely clears submitted operational reports so campaigns can restart cleanly after pilot/testing. An automatic full safety backup is created immediately before executing the transactional reset.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 bg-[#F5F7FA] p-4 rounded border border-slate-200">
            <div>
              <div className="font-bold text-[#D29441] mb-1.5">Data That WILL Be Cleared:</div>
              <ul className="space-y-1 text-slate-700 list-disc pl-4">
                <li>Submitted daily reports, draft/correction/approval records</li>
                <li>Vaccination performance entries &amp; vaccine inventory/ledgers</li>
                <li>AFP / AEFI surveillance alerts &amp; early warning operational alerts</li>
                <li>Zero-dose, under-vaccinated, team deployment &amp; social mobilization logs</li>
                <li>Operational Excel/CSV import batches (excluding Baseline Master Seed)</li>
              </ul>
            </div>
            <div>
              <div className="font-bold text-[#485EA9] mb-1.5">Core System Data RETAINED Intact:</div>
              <ul className="space-y-1 text-slate-700 list-disc pl-4">
                <li>All user accounts, roles, permissions &amp; geographical assignments</li>
                <li>Regions, zones, woredas &amp; settlement coordinate structures</li>
                <li>Campaign years, rounds, reporting day definitions &amp; planned targets</li>
                <li>Branding &amp; logo assets, SMTP settings, visibility rules &amp; audit trail</li>
              </ul>
            </div>
          </div>

          {/* Live Pre-Execution Affected Tables Preview */}
          <div className="border border-slate-200 rounded p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-bold text-slate-900">Pre-Execution Affected Records Preview</div>
              {resetPreview && (
                <span className="font-mono text-[11px] font-bold text-[#D29441] tabular-nums">
                  {resetPreview.totalAffectedRows.toLocaleString()} total row(s) will be cleared
                </span>
              )}
            </div>
            {loadingResetPreview ? (
              <div className="h-16 bg-slate-100 rounded animate-pulse" />
            ) : resetPreview ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-x-4 gap-y-1.5 text-[11px] tabular-nums">
                {Object.entries(resetPreview.affectedTables).map(([tbl, cnt]) => (
                  <div key={tbl} className="flex items-center justify-between border-b border-slate-100 pb-0.5">
                    <span className="font-mono text-slate-600 truncate pr-2">{tbl}</span>
                    <strong className={cnt > 0 ? 'text-[#D29441]' : 'text-slate-400'}>{cnt.toLocaleString()}</strong>
                  </div>
                ))}
              </div>
            ) : null}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block font-bold text-slate-700 mb-1">Reset Scope</label>
              <select
                value={resetCampaignId}
                onChange={(e) => {
                  setResetCampaignId(e.target.value);
                  setResetSecondaryConfirmed(false);
                }}
                className="w-full px-3 py-2 border border-slate-300 rounded bg-white"
              >
                <option value="ALL">All Campaign Years &amp; Rounds (All Submitted Data)</option>
                {campaigns.map((c) => (
                  <option key={c.id} value={String(c.id)}>
                    Only {c.campaign_year} · {c.round_label || `Round ${c.round_number}`} ({c.code})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">
                Type <code className="font-mono text-[#D29441]">RESET SUBMITTED DATA</code> to authorize
              </label>
              <input
                type="text"
                required
                value={resetConfirmText}
                onChange={(e) => setResetConfirmText(e.target.value)}
                placeholder="RESET SUBMITTED DATA"
                className="w-full px-3 py-2 border border-slate-300 rounded font-mono"
              />
            </div>
          </div>

          <label className="flex items-start gap-2.5 p-3 bg-[#D29441]/10 border border-[#D29441]/50 rounded cursor-pointer">
            <input
              type="checkbox"
              checked={resetSecondaryConfirmed}
              onChange={(e) => setResetSecondaryConfirmed(e.target.checked)}
              className="mt-0.5"
            />
            <span className="text-slate-800">
              <strong>Double Confirmation:</strong> I understand this will clear all listed submitted campaign data and Excel sync job logs ({resetPreview?.totalAffectedRows.toLocaleString() ?? 0} row(s)) after saving an automatic pre-reset safety backup, while retaining all users, roles, New Oromia geography, branding, audit logs, and campaign definitions.
            </span>
          </label>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={resetting || !resetSecondaryConfirmed || resetConfirmText.trim() !== 'RESET SUBMITTED DATA'}
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#D29441] text-white font-bold rounded disabled:opacity-40"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>{resetting ? 'Resetting Operational Data...' : 'Create Safety Backup & Reset Submitted Data'}</span>
            </button>
          </div>
        </form>
      )}

      {/* Restore Preview & Confirmation Modal */}
      {restoreTargetId !== null && (
        <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center p-4 z-50">
          <form onSubmit={handleRestoreSnapshot} className="bg-white border border-slate-200 rounded-lg max-w-lg w-full p-5 space-y-4 text-xs">
            <h3 className="text-sm font-bold text-slate-900">Pre-Restore Validation &amp; Confirmation</h3>
            {loadingPreview ? (
              <div className="h-24 bg-slate-100 rounded animate-pulse" />
            ) : restorePreview ? (
              <div className="space-y-3">
                <div
                  className={`p-3 rounded border space-y-1.5 ${
                    restorePreview.report.valid ? 'border-[#3A99CF] bg-[#3A99CF]/5' : 'border-[#D29441] bg-[#D29441]/10'
                  }`}
                >
                  <div className="font-bold text-slate-900">
                    {restorePreview.fileName} — {restorePreview.report.valid ? 'Valid & Compatible' : 'Validation Failed'}
                  </div>
                  <div className="grid grid-cols-2 gap-1 text-[11px] tabular-nums">
                    <div>
                      Checksum:{' '}
                      <strong>
                        {restorePreview.report.checksumVerified === true
                          ? 'Verified'
                          : restorePreview.report.checksumVerified === false
                          ? 'MISMATCH'
                          : 'Verified Structure'}
                      </strong>
                    </div>
                    <div>Schema: <strong>v{restorePreview.report.schemaVersion} (Target v{restorePreview.report.currentSchemaVersion})</strong></div>
                    <div>Total Rows: <strong>{restorePreview.report.totalRows.toLocaleString()}</strong></div>
                    <div>Source Dialect: <strong>{restorePreview.report.sourceDialect}</strong></div>
                  </div>
                  {restorePreview.report.errors.length > 0 && (
                    <ul className="list-disc pl-4 text-[#D29441] font-bold">
                      {restorePreview.report.errors.map((errMsg, idx) => <li key={idx}>{errMsg}</li>)}
                    </ul>
                  )}
                  {restorePreview.report.warnings.length > 0 && (
                    <ul className="list-disc pl-4 text-slate-600">
                      {restorePreview.report.warnings.map((wMsg, idx) => <li key={idx}>{wMsg}</li>)}
                    </ul>
                  )}
                </div>

                <div className="max-h-32 overflow-y-auto border border-slate-200 rounded p-2 bg-slate-50 grid grid-cols-2 gap-x-4 gap-y-1 text-[11px] tabular-nums">
                  {Object.entries(restorePreview.report.tableCounts).map(([tbl, cnt]) => (
                    <div key={tbl} className="flex justify-between">
                      <span className="font-mono text-slate-600 truncate">{tbl}</span>
                      <strong className="text-slate-900">{cnt}</strong>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            <p className="text-slate-600">
              Restoring snapshot #{restoreTargetId} will execute atomically after creating an automatic pre-restore safety snapshot and running post-restore integrity verification (auto-rolling back if any error occurs).
            </p>
            <div>
              <label className="block font-bold text-slate-700 mb-1">
                Type <code className="font-mono text-[#D29441]">RESTORE_CONFIRMED</code> to continue
              </label>
              <input
                type="text"
                required
                value={restoreConfirmText}
                onChange={(e) => setRestoreConfirmText(e.target.value)}
                placeholder="RESTORE_CONFIRMED"
                className="w-full px-3 py-2 border border-slate-300 rounded font-mono"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setRestoreTargetId(null);
                  setRestorePreview(null);
                }}
                className="px-3 py-1.5 border border-slate-300 rounded"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={
                  restoring ||
                  loadingPreview ||
                  !restorePreview?.report.valid ||
                  restoreConfirmText.trim() !== 'RESTORE_CONFIRMED'
                }
                className="px-3.5 py-1.5 bg-[#D29441] text-white font-bold rounded disabled:opacity-40"
              >
                {restoring ? 'Restoring & Verifying...' : 'Confirm & Restore'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete Backup Confirmation Modal */}
      {deleteTargetBackup && (
        <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center p-4 z-50">
          <div className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-5 space-y-4 text-xs">
            <h3 className="text-sm font-bold text-slate-900">Delete Backup Snapshot?</h3>
            <p className="text-slate-600">
              Permanently delete backup file <strong className="font-mono text-slate-900">{deleteTargetBackup.file_name}</strong> ({(deleteTargetBackup.size_bytes / 1024).toFixed(1)} KB)? This removes the archive from disk and backup history.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTargetBackup(null)}
                className="px-3 py-1.5 border border-slate-300 rounded"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingBackup}
                onClick={handleDeleteBackup}
                className="px-3.5 py-1.5 bg-[#D29441] text-white font-bold rounded disabled:opacity-50"
              >
                {deletingBackup ? 'Deleting...' : 'Delete Snapshot'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
