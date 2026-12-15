import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle, RefreshCw, ShieldAlert } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiRequest, ApiError } from '../lib/api.ts';
import type { Campaign } from '../types/pcms.ts';

interface OperationalAlert {
  id: number;
  alert_code: string;
  category: string;
  severity: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
  title: string;
  description: string;
  metric_value: string | null;
  threshold_value: string | null;
  status: 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED';
  woreda_name: string | null;
  zone_name: string | null;
  settlement_name: string | null;
  day_label: string | null;
  acknowledged_by_name: string | null;
  acknowledged_at: string | null;
  acknowledgement_note: string | null;
  resolved_by_name: string | null;
  resolved_at: string | null;
  resolution_note: string | null;
  first_detected_at: string;
  last_detected_at: string;
}

export function EarlyWarningsPage({ campaign }: { campaign: Campaign | null }) {
  const { hasPermission } = useAuth();
  const [alerts, setAlerts] = useState<OperationalAlert[]>([]);
  const [counts, setCounts] = useState({ total: 0, open: 0, acknowledged: 0, resolved: 0, critical: 0, high: 0 });
  const [statusFilter, setStatusFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const [activeAlert, setActiveAlert] = useState<{ id: number; mode: 'acknowledge' | 'resolve'; title: string } | null>(null);
  const [noteInput, setNoteInput] = useState('');

  const loadAlerts = useCallback(async (runScan = true) => {
    if (!campaign) return;
    setLoading(true);
    setError(null);
    const qs = new URLSearchParams({ campaignId: String(campaign.id), scan: String(runScan) });
    if (statusFilter) qs.set('status', statusFilter);
    if (categoryFilter) qs.set('category', categoryFilter);
    try {
      const res = await apiRequest<{ alerts: OperationalAlert[]; counts: typeof counts }>(`/admin/early-warnings?${qs.toString()}`);
      setAlerts(res.alerts);
      setCounts(res.counts);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load early-warning alerts.');
    } finally {
      setLoading(false);
    }
  }, [campaign, statusFilter, categoryFilter]);

  useEffect(() => {
    loadAlerts(true);
  }, [loadAlerts]);

  async function handleManualScan() {
    if (!campaign) return;
    setScanning(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiRequest<{ detectedCount: number; newlyInserted: number }>('/admin/early-warnings/scan', {
        method: 'POST',
        body: JSON.stringify({ campaignId: campaign.id }),
      });
      setMessage(`Early-warning scan finished: ${res.detectedCount} active rule condition(s) evaluated, ${res.newlyInserted} new alert(s) logged.`);
      await loadAlerts(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Early-warning scan failed.');
    } finally {
      setScanning(false);
    }
  }

  async function submitAction(e: React.FormEvent) {
    e.preventDefault();
    if (!activeAlert) return;
    setError(null);
    try {
      await apiRequest(`/admin/early-warnings/${activeAlert.id}/${activeAlert.mode}`, {
        method: 'POST',
        body: JSON.stringify({ note: noteInput }),
      });
      setMessage(`Alert #${activeAlert.id} ${activeAlert.mode === 'acknowledge' ? 'acknowledged' : 'resolved'}.`);
      setActiveAlert(null);
      setNoteInput('');
      await loadAlerts(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Action failed.');
    }
  }

  if (!campaign) return null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900">Operational Early-Warning System</h2>
          <p className="text-xs text-slate-600 mt-0.5">
            {campaign.campaign_year} · {campaign.round_label || `Round ${campaign.round_number}`} — Automated detection of missing/late reports, coverage anomalies, vaccine losses/wastage/discrepancies, inaccessible security areas, missing teams, and unresolved AFP/AEFI alerts
          </p>
        </div>
        {hasPermission('alert:manage') && (
          <button
            type="button"
            onClick={handleManualScan}
            disabled={scanning}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold bg-[#485EA9] text-white rounded hover:bg-[#3A99CF] transition-colors disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${scanning ? 'animate-spin' : ''}`} />
            <span>{scanning ? 'Scanning...' : 'Run Live Detection Scan'}</span>
          </button>
        )}
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <div className="text-xs text-slate-500">Open Alerts</div>
          <div className="text-2xl font-bold text-[#D29441] tabular-nums mt-1">{counts.open}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <div className="text-xs text-slate-500">Critical Unresolved</div>
          <div className="text-2xl font-bold text-[#D29441] tabular-nums mt-1">{counts.critical}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <div className="text-xs text-slate-500">High Unresolved</div>
          <div className="text-2xl font-bold text-[#485EA9] tabular-nums mt-1">{counts.high}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <div className="text-xs text-slate-500">Acknowledged</div>
          <div className="text-2xl font-bold text-[#3A99CF] tabular-nums mt-1">{counts.acknowledged}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-3.5">
          <div className="text-xs text-slate-500">Resolved History</div>
          <div className="text-2xl font-bold text-slate-900 tabular-nums mt-1">{counts.resolved}</div>
        </div>
      </div>

      {error && <div className="p-3 bg-[#D29441]/10 border border-[#D29441] rounded text-xs text-slate-900">{error}</div>}
      {message && <div className="p-3 bg-[#3A99CF]/10 border border-[#3A99CF] rounded text-xs text-[#485EA9]">{message}</div>}

      {/* Acknowledge / Resolve Form Drawer */}
      {activeAlert && (
        <form onSubmit={submitAction} className="bg-white border border-[#3A99CF] rounded-lg p-4 space-y-3">
          <div className="text-sm font-bold text-slate-900">
            {activeAlert.mode === 'acknowledge' ? 'Acknowledge Alert' : 'Resolve Alert'}: {activeAlert.title}
          </div>
          <textarea
            rows={2}
            required={activeAlert.mode === 'resolve'}
            value={noteInput}
            onChange={(e) => setNoteInput(e.target.value)}
            placeholder={
              activeAlert.mode === 'resolve'
                ? 'Describe corrective action taken to resolve this early warning (required)...'
                : 'Optional acknowledgement note...'
            }
            className="w-full px-3 py-2 text-xs border border-slate-300 rounded"
          />
          <div className="flex gap-2">
            <button type="submit" className="px-3 py-1.5 text-xs font-bold bg-[#485EA9] text-white rounded hover:bg-[#3A99CF] transition-colors">
              Confirm {activeAlert.mode === 'acknowledge' ? 'Acknowledge' : 'Resolve'}
            </button>
            <button type="button" onClick={() => setActiveAlert(null)} className="px-3 py-1.5 text-xs border border-slate-300 rounded">
              Cancel
            </button>
          </div>
        </form>
      )}

      {/* Filters */}
      <div className="flex flex-wrap gap-3 text-xs">
        <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="px-2.5 py-1.5 border border-slate-300 rounded bg-white">
          <option value="">All Statuses</option>
          <option value="OPEN">OPEN</option>
          <option value="ACKNOWLEDGED">ACKNOWLEDGED</option>
          <option value="RESOLVED">RESOLVED</option>
        </select>
        <select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)} className="px-2.5 py-1.5 border border-slate-300 rounded bg-white">
          <option value="">All Categories</option>
          <option value="REPORTING">REPORTING</option>
          <option value="COVERAGE">COVERAGE</option>
          <option value="VACCINE">VACCINE</option>
          <option value="SECURITY">SECURITY</option>
          <option value="TEAMS">TEAMS</option>
          <option value="SURVEILLANCE">SURVEILLANCE</option>
        </select>
      </div>

      {/* Alert List */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {loading ? (
          <div className="p-6 text-xs text-slate-500">Evaluating early-warning indicators...</div>
        ) : alerts.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">No operational alerts match the selected filter.</div>
        ) : (
          <div className="divide-y divide-slate-100">
            {alerts.map((a) => (
              <div key={a.id} className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-[#F5F7FA]">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span
                      className={`px-2 py-0.5 rounded font-semibold ${
                        a.severity === 'CRITICAL'
                          ? 'bg-[#D29441] text-white'
                          : a.severity === 'HIGH'
                            ? 'bg-[#D29441]/15 text-[#D29441] border border-[#D29441]/40'
                            : 'bg-[#F5F7FA] text-slate-700 border border-slate-200'
                      }`}
                    >
                      {a.severity}
                    </span>
                    <span className="text-slate-500">{a.category} · {a.alert_code}</span>
                    <span
                      className={`px-2 py-0.5 rounded font-medium ${
                        a.status === 'RESOLVED'
                          ? 'bg-[#3A99CF]/15 text-[#485EA9]'
                          : a.status === 'ACKNOWLEDGED'
                            ? 'bg-[#485EA9]/10 text-[#485EA9]'
                            : 'bg-[#D29441]/15 text-[#D29441]'
                      }`}
                    >
                      {a.status}
                    </span>
                  </div>
                  <div className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                    {a.status === 'RESOLVED' ? (
                      <CheckCircle className="h-4 w-4 text-[#3A99CF] shrink-0" />
                    ) : a.severity === 'CRITICAL' ? (
                      <ShieldAlert className="h-4 w-4 text-[#D29441] shrink-0" />
                    ) : (
                      <AlertTriangle className="h-4 w-4 text-[#D29441] shrink-0" />
                    )}
                    <span>{a.title}</span>
                  </div>
                  <p className="text-xs text-slate-600">{a.description}</p>
                  <div className="text-[11px] text-slate-500 flex flex-wrap gap-4 tabular-nums">
                    {a.zone_name && <span>Area: {a.zone_name} / {a.woreda_name}</span>}
                    {a.metric_value && <span>Observed: <strong>{a.metric_value}</strong> (Threshold: {a.threshold_value})</span>}
                    <span>Last Detected: {new Date(a.last_detected_at).toLocaleString()}</span>
                  </div>
                  {a.acknowledgement_note && (
                    <div className="text-[11px] text-[#3A99CF]">
                      Acknowledged by {a.acknowledged_by_name}: {a.acknowledgement_note}
                    </div>
                  )}
                  {a.resolution_note && (
                    <div className="text-[11px] text-[#485EA9]">
                      Resolved by {a.resolved_by_name}: {a.resolution_note}
                    </div>
                  )}
                </div>

                {hasPermission('alert:manage') && a.status !== 'RESOLVED' && (
                  <div className="flex items-center gap-2 shrink-0 text-xs">
                    {a.status === 'OPEN' && (
                      <button
                        type="button"
                        onClick={() => {
                          setActiveAlert({ id: a.id, mode: 'acknowledge', title: a.title });
                          setNoteInput('');
                        }}
                        className="px-3 py-1.5 border border-slate-300 rounded hover:bg-slate-100"
                      >
                        Acknowledge
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setActiveAlert({ id: a.id, mode: 'resolve', title: a.title });
                        setNoteInput('');
                      }}
                      className="px-3 py-1.5 bg-[#485EA9] text-white rounded hover:bg-[#3A99CF] transition-colors font-medium"
                    >
                      Resolve
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
