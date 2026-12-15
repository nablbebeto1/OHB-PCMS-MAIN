import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Plus } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiRequest, ApiError } from '../lib/api.ts';
import type { Campaign, WoredaItem } from '../types/pcms.ts';

export function VaccinesPage({ campaign, woredas }: { campaign: Campaign | null; woredas: WoredaItem[] }) {
  const { hasPermission } = useAuth();
  const [inventory, setInventory] = useState<Array<Record<string, unknown>>>([]);
  const [summary, setSummary] = useState<Array<Record<string, unknown>>>([]);
  const [transactions, setTransactions] = useState<Array<Record<string, unknown>>>([]);
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showTxnModal, setShowTxnModal] = useState(false);

  const [txnWoredaId, setTxnWoredaId] = useState(woredas[0]?.id ?? 0);
  const [txnVaccine, setTxnVaccine] = useState('nOPV2');
  const [txnType, setTxnType] = useState('RECEIVED');
  const [txnVials, setTxnVials] = useState(0);
  const [txnBatch, setTxnBatch] = useState('');
  const [txnVvm, setTxnVvm] = useState('');
  const [txnNote, setTxnNote] = useState('');

  const loadVaccines = useCallback(async () => {
    if (!campaign) return;
    setLoading(true);
    setError(null);
    try {
      const [invRes, txnRes] = await Promise.all([
        apiRequest<{ inventory: Array<Record<string, unknown>>; summary: Array<Record<string, unknown>> }>(
          `/vaccines/inventory?campaignId=${campaign.id}&flaggedOnly=${flaggedOnly}`
        ),
        apiRequest<{ transactions: Array<Record<string, unknown>> }>(`/vaccines/transactions?campaignId=${campaign.id}`),
      ]);
      setInventory(invRes.inventory);
      setSummary(invRes.summary);
      setTransactions(txnRes.transactions);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load vaccine management data.');
    } finally {
      setLoading(false);
    }
  }, [campaign, flaggedOnly]);

  useEffect(() => {
    loadVaccines();
  }, [loadVaccines]);

  async function handleRecordTxn(e: React.FormEvent) {
    e.preventDefault();
    if (!campaign) return;
    setError(null);
    try {
      await apiRequest('/vaccines/transactions', {
        method: 'POST',
        body: JSON.stringify({
          campaignId: campaign.id,
          woredaId: txnWoredaId || woredas[0]?.id,
          vaccineType: txnVaccine,
          txnType,
          vialsCount: txnVials,
          batchNumber: txnBatch || null,
          vvmStage: txnVvm ? Number(txnVvm) : null,
          referenceNote: txnNote || null,
        }),
      });
      setShowTxnModal(false);
      setTxnVials(0);
      setTxnNote('');
      await loadVaccines();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to record stock transaction.');
    }
  }

  if (!campaign) return null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900">nOPV2 &amp; bOPV Vaccine Accountability</h2>
          <p className="text-xs text-slate-600 mt-0.5">
            {campaign.campaign_year} · {campaign.round_label || `Round ${campaign.round_number}`} — Configured doses/vial: nOPV2 = {campaign.nopv2_doses_per_vial}, bOPV = {campaign.bopv_doses_per_vial} · Wastage alert threshold: {campaign.wastage_alert_threshold_pct}%
          </p>
        </div>
        <div className="flex items-center gap-3">
          <label className="inline-flex items-center gap-2 text-xs text-slate-700">
            <input type="checkbox" checked={flaggedOnly} onChange={(e) => setFlaggedOnly(e.target.checked)} />
            <span>Flagged Discrepancies Only</span>
          </label>
          {hasPermission('vaccine:manage') && (
            <button
              type="button"
              onClick={() => {
                setTxnWoredaId(woredas[0]?.id ?? 0);
                setShowTxnModal(true);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#485EA9] hover:bg-[#3A99CF] text-white text-xs font-bold rounded transition-colors"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Record Stock Transaction</span>
            </button>
          )}
        </div>
      </div>

      {error && <div className="p-3 bg-[#D29441]/10 border border-[#D29441] rounded text-xs text-slate-900">{error}</div>}

      {/* Summary Cards per Vaccine Type */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {summary.length === 0 ? (
          <div className="md:col-span-2 bg-white border border-slate-200 rounded-lg p-6 text-xs text-slate-600">
            No daily vaccine inventory entries recorded yet for {campaign.name}.
          </div>
        ) : (
          summary.map((s) => (
            <div key={String(s.vaccine_type)} className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
              <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                <span className="text-sm font-bold text-[#485EA9]">
                  {String(s.vaccine_type)} ({String(s.doses_per_vial)} doses/vial)
                </span>
                {Number(s.discrepancy_count || 0) > 0 && (
                  <span className="inline-flex items-center gap-1 text-xs font-bold text-[#D29441]">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    <span>{String(s.discrepancy_count)} flagged</span>
                  </span>
                )}
              </div>
              <div className="grid grid-cols-5 gap-2 text-xs">
                <div><div className="text-slate-500">Opening</div><div className="tabular-nums font-medium">{Number(s.total_opening).toLocaleString()}</div></div>
                <div><div className="text-slate-500">Received</div><div className="tabular-nums font-medium">{Number(s.total_received).toLocaleString()}</div></div>
                <div><div className="text-slate-500">Used+Part</div><div className="tabular-nums font-medium">{(Number(s.total_used) + Number(s.total_partially_used)).toLocaleString()}</div></div>
                <div><div className="text-slate-500">Brk/VVM/Lost</div><div className="tabular-nums font-bold text-[#D29441]">{(Number(s.total_broken) + Number(s.total_bad_vvm) + Number(s.total_lost)).toLocaleString()}</div></div>
                <div><div className="text-slate-500">Closing</div><div className="tabular-nums font-bold text-[#485EA9]">{Number(s.total_closing).toLocaleString()}</div></div>
              </div>
            </div>
          ))
        )}
      </div>

      {/* Daily Vaccine Inventory Breakdown */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 text-sm font-semibold text-slate-900">
          Daily Report Vaccine Utilization &amp; Wastage
        </div>
        {loading ? (
          <div className="h-32 animate-pulse bg-slate-50" />
        ) : inventory.length === 0 ? (
          <div className="p-6 text-xs text-slate-500">No inventory records match the current filter.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <th className="py-2 px-3">Day</th>
                  <th className="py-2 px-3">Zone / Woreda</th>
                  <th className="py-2 px-3">Vaccine</th>
                  <th className="py-2 px-3 text-right">Recv</th>
                  <th className="py-2 px-3 text-right">Used</th>
                  <th className="py-2 px-3 text-right">Part.</th>
                  <th className="py-2 px-3 text-right">Ret Good</th>
                  <th className="py-2 px-3 text-right">Broken</th>
                  <th className="py-2 px-3 text-right">Bad VVM</th>
                  <th className="py-2 px-3 text-right">Lost</th>
                  <th className="py-2 px-3 text-right">Closing</th>
                  <th className="py-2 px-3 text-right">Wastage (%)</th>
                  <th className="py-2 px-3">Audit Flag</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {inventory.map((r) => (
                  <tr key={String(r.id)} className="hover:bg-slate-50">
                    <td className="py-2 px-3 font-medium">{String(r.day_label)}</td>
                    <td className="py-2 px-3">{String(r.zone_name)} · {String(r.woreda_name)}</td>
                    <td className="py-2 px-3 font-mono font-medium">{String(r.vaccine_type)}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{Number(r.vials_received)}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{Number(r.vials_used)}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{Number(r.vials_partially_used)}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{Number(r.vials_returned_unused_good)}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{Number(r.vials_broken)}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{Number(r.vials_returned_bad_vvm)}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{Number(r.vials_lost)}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold">{Number(r.vials_closing)}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums">{Number(r.computed_wastage_rate_pct ?? 0).toFixed(2)}%</td>
                    <td className="py-2 px-3">
                      {r.discrepancy_flag ? (
                        <span className="text-[#D29441] font-bold">{String(r.discrepancy_note || 'Discrepancy')}</span>
                      ) : (
                        <span className="text-[#3A99CF] font-medium">Nominal</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Immutable Stock Transactions Ledger */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 text-sm font-semibold text-slate-900">
          Cold-Chain Stock Ledger Transactions
        </div>
        {transactions.length === 0 ? (
          <div className="p-6 text-xs text-slate-500">No stock ledger transactions recorded yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <th className="py-2 px-3">Timestamp</th>
                  <th className="py-2 px-3">Zone / Woreda</th>
                  <th className="py-2 px-3">Vaccine</th>
                  <th className="py-2 px-3">Type</th>
                  <th className="py-2 px-3 text-right">Vials Delta</th>
                  <th className="py-2 px-3">Batch / VVM</th>
                  <th className="py-2 px-3">Recorded By</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {transactions.map((tx) => (
                  <tr key={String(tx.id)}>
                    <td className="py-2 px-3 font-mono text-slate-500">{String(tx.created_at).slice(0, 19)}</td>
                    <td className="py-2 px-3">{String(tx.zone_name)} · {String(tx.woreda_name)}</td>
                    <td className="py-2 px-3 font-mono">{String(tx.vaccine_type)}</td>
                    <td className="py-2 px-3">{String(tx.txn_type)}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums font-medium">{Number(tx.vials_delta)}</td>
                    <td className="py-2 px-3">{tx.batch_number ? String(tx.batch_number) : '-'} {tx.vvm_stage ? `· VVM ${String(tx.vvm_stage)}` : ''}</td>
                    <td className="py-2 px-3">{String(tx.recorded_by_name || '')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {showTxnModal && (
        <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center p-4 z-50">
          <form onSubmit={handleRecordTxn} className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-5 space-y-3.5">
            <h3 className="text-sm font-semibold text-slate-900">Record Vaccine Stock Transaction</h3>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Woreda</label>
              <select value={txnWoredaId} onChange={(e) => setTxnWoredaId(Number(e.target.value))} className="w-full px-3 py-2 text-xs border border-slate-300 rounded">
                {woredas.map((w) => (
                  <option key={w.id} value={w.id}>{w.zone_name} · {w.name}</option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Vaccine</label>
                <select value={txnVaccine} onChange={(e) => setTxnVaccine(e.target.value)} className="w-full px-3 py-2 text-xs border border-slate-300 rounded">
                  <option value="nOPV2">nOPV2</option>
                  <option value="bOPV">bOPV</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Transaction Type</label>
                <select value={txnType} onChange={(e) => setTxnType(e.target.value)} className="w-full px-3 py-2 text-xs border border-slate-300 rounded">
                  <option value="OPENING_BALANCE">Opening Stock</option>
                  <option value="RECEIVED">Received</option>
                  <option value="DISTRIBUTED">Distributed</option>
                  <option value="RETURNED_GOOD">Returned Good</option>
                  <option value="BROKEN">Broken</option>
                  <option value="DAMAGED_VVM">Damaged (VVM 3/4)</option>
                  <option value="LOST">Lost</option>
                  <option value="ADJUSTMENT">Adjustment</option>
                </select>
              </div>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Vials Count</label>
                <input type="number" required value={txnVials} onChange={(e) => setTxnVials(Number(e.target.value))} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Batch #</label>
                <input type="text" value={txnBatch} onChange={(e) => setTxnBatch(e.target.value)} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">VVM (1–4)</label>
                <input type="number" min={1} max={4} value={txnVvm} onChange={(e) => setTxnVvm(e.target.value)} className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded" />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Reference Note</label>
              <input type="text" value={txnNote} onChange={(e) => setTxnNote(e.target.value)} className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded" />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowTxnModal(false)} className="px-3 py-1.5 text-xs border border-slate-300 rounded">Cancel</button>
              <button type="submit" className="px-3 py-1.5 text-xs bg-[#485EA9] hover:bg-[#3A99CF] text-white rounded font-bold transition-colors">Save Transaction</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
