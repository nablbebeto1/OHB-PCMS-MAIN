import React, { useCallback, useEffect, useState } from 'react';
import { Lock, Plus } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiRequest, ApiError } from '../lib/api.ts';
import type { Campaign, WoredaItem } from '../types/pcms.ts';

interface AlertRow {
  id: number;
  alert_type: 'AFP' | 'AEFI';
  alert_count: number;
  reporting_date: string;
  status: string;
  follow_up_notes: string | null;
  responsible_officer_name: string | null;
  remarks: string | null;
  woreda_id: number;
  woreda_name: string;
  zone_name: string;
  day_label: string | null;
  sensitive_case_details: Record<string, unknown> | null;
  sensitive_case_restricted: boolean;
}

export function SurveillancePage({ campaign, woredas }: { campaign: Campaign | null; woredas: WoredaItem[] }) {
  const { hasPermission } = useAuth();
  const [alerts, setAlerts] = useState<AlertRow[]>([]);
  const [canReadSensitive, setCanReadSensitive] = useState(false);
  const [alertTypeFilter, setAlertTypeFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [showCreate, setShowCreate] = useState(false);
  const [woredaId, setWoredaId] = useState(woredas[0]?.id ?? 0);
  const [alertType, setAlertType] = useState<'AFP' | 'AEFI'>('AFP');
  const [alertCount, setAlertCount] = useState(1);
  const [reportingDate, setReportingDate] = useState(new Date().toISOString().slice(0, 10));
  const [followUpNotes, setFollowUpNotes] = useState('');
  const [caseAgeMonths, setCaseAgeMonths] = useState('');
  const [caseClinicalNotes, setCaseClinicalNotes] = useState('');

  const [editingAlert, setEditingAlert] = useState<AlertRow | null>(null);
  const [editStatus, setEditStatus] = useState('OPEN');
  const [editFollowUp, setEditFollowUp] = useState('');
  const [editRemarks, setEditRemarks] = useState('');

  const loadAlerts = useCallback(async () => {
    if (!campaign) return;
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ campaignId: String(campaign.id) });
      if (alertTypeFilter) qs.set('alertType', alertTypeFilter);
      const res = await apiRequest<{ alerts: AlertRow[]; canReadSensitive: boolean }>(`/surveillance?${qs.toString()}`);
      setAlerts(res.alerts);
      setCanReadSensitive(res.canReadSensitive);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load surveillance alerts.');
    } finally {
      setLoading(false);
    }
  }, [campaign, alertTypeFilter]);

  useEffect(() => {
    loadAlerts();
  }, [loadAlerts]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!campaign) return;
    setError(null);
    try {
      await apiRequest('/surveillance', {
        method: 'POST',
        body: JSON.stringify({
          campaignId: campaign.id,
          woredaId: woredaId || woredas[0]?.id,
          alertType,
          alertCount,
          reportingDate,
          followUpNotes,
          sensitiveCaseDetails: canReadSensitive
            ? { ageMonths: caseAgeMonths || undefined, clinicalSummary: caseClinicalNotes || undefined }
            : {},
        }),
      });
      setShowCreate(false);
      setFollowUpNotes('');
      setCaseClinicalNotes('');
      await loadAlerts();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create surveillance alert.');
    }
  }

  async function handleUpdate(e: React.FormEvent) {
    e.preventDefault();
    if (!editingAlert) return;
    setError(null);
    try {
      await apiRequest(`/surveillance/${editingAlert.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          status: editStatus,
          followUpNotes: editFollowUp,
          remarks: editRemarks,
        }),
      });
      setEditingAlert(null);
      await loadAlerts();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update surveillance alert.');
    }
  }

  if (!campaign) return null;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900">Surveillance Monitoring (AFP &amp; AEFI)</h2>
          <p className="text-xs text-slate-600 mt-0.5">
            {campaign.campaign_year} · {campaign.round_label || `Round ${campaign.round_number}`} — Acute Flaccid Paralysis (AFP) and Adverse Events Following Immunization (AEFI) tracking
          </p>
        </div>
        <div className="flex items-center gap-3">
          {!canReadSensitive && (
            <span className="inline-flex items-center gap-1.5 text-xs text-slate-600">
              <Lock className="h-3.5 w-3.5" />
              <span>Individual case metadata restricted</span>
            </span>
          )}
          {hasPermission('surveillance:manage') && (
            <button
              type="button"
              onClick={() => {
                setWoredaId(woredas[0]?.id ?? 0);
                setShowCreate(true);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#485EA9] hover:bg-[#3A99CF] text-white text-xs font-bold rounded transition-colors"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Log AFP / AEFI Alert</span>
            </button>
          )}
        </div>
      </div>

      {error && <div className="p-3 bg-[#D29441]/10 border border-[#D29441] rounded text-xs text-slate-900">{error}</div>}

      <div className="bg-white border border-slate-200 rounded-lg p-3.5 flex items-center gap-3">
        <select value={alertTypeFilter} onChange={(e) => setAlertTypeFilter(e.target.value)} className="px-3 py-1.5 text-xs border border-slate-300 rounded bg-white">
          <option value="">All Alert Types</option>
          <option value="AFP">AFP Alerts</option>
          <option value="AEFI">AEFI Alerts</option>
        </select>
      </div>

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {loading ? (
          <div className="h-40 animate-pulse bg-slate-50" />
        ) : alerts.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">No AFP or AEFI alerts recorded for this campaign.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <th className="py-2.5 px-3">Date / Day</th>
                  <th className="py-2.5 px-3">Zone / Woreda</th>
                  <th className="py-2.5 px-3">Type</th>
                  <th className="py-2.5 px-3 text-right">Count</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-3">Follow-Up &amp; Officer</th>
                  <th className="py-2.5 px-3">Sensitive Case Info</th>
                  <th className="py-2.5 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {alerts.map((a) => (
                  <tr key={a.id} className="hover:bg-slate-50">
                    <td className="py-2 px-3 font-mono whitespace-nowrap">
                      <div>{a.reporting_date}</div>
                      {a.day_label && <div className="text-slate-400">{a.day_label}</div>}
                    </td>
                    <td className="py-2 px-3">
                      <div className="font-medium text-slate-800">{a.woreda_name}</div>
                      <div className="text-slate-500">{a.zone_name}</div>
                    </td>
                    <td className="py-2 px-3 font-mono font-semibold text-slate-900">{a.alert_type}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold">{a.alert_count}</td>
                    <td className="py-2 px-3 font-medium">{a.status}</td>
                    <td className="py-2 px-3 max-w-[220px]">
                      <div className="text-slate-800">{a.responsible_officer_name || '-'}</div>
                      <div className="text-slate-500 truncate">{a.follow_up_notes || a.remarks || '-'}</div>
                    </td>
                    <td className="py-2 px-3 text-slate-600">
                      {a.sensitive_case_restricted ? (
                        <span className="inline-flex items-center gap-1 text-slate-400"><Lock className="h-3 w-3" /> Restricted</span>
                      ) : (
                        <span className="font-mono text-slate-700">
                          {Object.keys(a.sensitive_case_details || {}).length > 0
                            ? JSON.stringify(a.sensitive_case_details)
                            : 'None recorded'}
                        </span>
                      )}
                    </td>
                    <td className="py-2 px-3 text-right">
                      {hasPermission('surveillance:manage') && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingAlert(a);
                            setEditStatus(a.status);
                            setEditFollowUp(a.follow_up_notes || '');
                            setEditRemarks(a.remarks || '');
                          }}
                          className="px-2.5 py-1 border border-slate-300 rounded hover:bg-slate-100"
                        >
                          Follow-Up
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {showCreate && (
        <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center p-4 z-50">
          <form onSubmit={handleCreate} className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-5 space-y-3.5">
            <h3 className="text-sm font-semibold text-slate-900">Log Surveillance Alert</h3>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Woreda</label>
              <select value={woredaId} onChange={(e) => setWoredaId(Number(e.target.value))} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded">
                {woredas.map((w) => (
                  <option key={w.id} value={w.id}>{w.zone_name} · {w.name}</option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Alert Type</label>
                <select value={alertType} onChange={(e) => setAlertType(e.target.value as 'AFP' | 'AEFI')} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded">
                  <option value="AFP">AFP</option>
                  <option value="AEFI">AEFI</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Count</label>
                <input type="number" min={1} value={alertCount} onChange={(e) => setAlertCount(Number(e.target.value))} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Date</label>
                <input type="date" value={reportingDate} onChange={(e) => setReportingDate(e.target.value)} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded" />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Follow-Up Notes</label>
              <textarea rows={2} value={followUpNotes} onChange={(e) => setFollowUpNotes(e.target.value)} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded" />
            </div>
            {canReadSensitive && (
              <div className="p-3 bg-slate-50 border border-slate-200 rounded space-y-2">
                <div className="text-xs font-semibold text-slate-800">Restricted Case Details (Surveillance Only)</div>
                <input type="text" placeholder="Child age in months" value={caseAgeMonths} onChange={(e) => setCaseAgeMonths(e.target.value)} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white" />
                <input type="text" placeholder="Clinical presentation summary" value={caseClinicalNotes} onChange={(e) => setCaseClinicalNotes(e.target.value)} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white" />
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowCreate(false)} className="px-3 py-1.5 text-xs border border-slate-300 rounded">Cancel</button>
              <button type="submit" className="px-3 py-1.5 text-xs bg-[#485EA9] hover:bg-[#3A99CF] text-white rounded font-bold transition-colors">Submit Alert</button>
            </div>
          </form>
        </div>
      )}

      {editingAlert && (
        <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center p-4 z-50">
          <form onSubmit={handleUpdate} className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-5 space-y-3.5">
            <h3 className="text-sm font-semibold text-slate-900">Update {editingAlert.alert_type} Investigation · {editingAlert.woreda_name}</h3>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Status</label>
              <select value={editStatus} onChange={(e) => setEditStatus(e.target.value)} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded">
                <option value="OPEN">Open</option>
                <option value="UNDER_INVESTIGATION">Under Investigation</option>
                <option value="VERIFIED">Verified</option>
                <option value="DISCARDED">Discarded</option>
                <option value="CLOSED">Closed</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Follow-Up Actions</label>
              <textarea rows={2} value={editFollowUp} onChange={(e) => setEditFollowUp(e.target.value)} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Remarks</label>
              <input type="text" value={editRemarks} onChange={(e) => setEditRemarks(e.target.value)} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded" />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setEditingAlert(null)} className="px-3 py-1.5 text-xs border border-slate-300 rounded">Cancel</button>
              <button type="submit" className="px-3 py-1.5 text-xs bg-[#485EA9] hover:bg-[#3A99CF] text-white rounded font-bold transition-colors">Save Update</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
