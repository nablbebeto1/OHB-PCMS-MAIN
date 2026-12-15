import React, { useCallback, useEffect, useState } from 'react';
import { Bell, CheckCheck, Shield } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiRequest, ApiError } from '../lib/api.ts';

export function AuditAndNotificationsPage() {
  const { hasPermission } = useAuth();
  const [tab, setTab] = useState<'notifications' | 'audit' | 'security'>('notifications');
  const [notifications, setNotifications] = useState<Array<Record<string, unknown>>>([]);
  const [logs, setLogs] = useState<Array<Record<string, unknown>>>([]);
  const [sessions, setSessions] = useState<Array<Record<string, unknown>>>([]);
  const [currentJti, setCurrentJti] = useState('');
  const [actionFilter, setActionFilter] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setError(null);
    try {
      const [nRes, sRes] = await Promise.all([
        apiRequest<{ notifications: Array<Record<string, unknown>> }>('/admin/notifications'),
        apiRequest<{ sessions: Array<Record<string, unknown>>; currentJti: string }>('/auth/sessions'),
      ]);
      setNotifications(nRes.notifications);
      setSessions(sRes.sessions);
      setCurrentJti(sRes.currentJti);

      if (hasPermission('audit:read')) {
        const qs = actionFilter ? `?action=${encodeURIComponent(actionFilter)}` : '';
        const aRes = await apiRequest<{ logs: Array<Record<string, unknown>> }>(`/admin/audit-logs${qs}`);
        setLogs(aRes.logs);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load logs or notifications.');
    }
  }, [hasPermission, actionFilter]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  async function markRead(id: number) {
    await apiRequest(`/admin/notifications/${id}/read`, { method: 'POST', body: JSON.stringify({}) });
    await loadAll();
  }

  async function revokeSession(id: number) {
    await apiRequest(`/auth/sessions/${id}/revoke`, { method: 'POST', body: JSON.stringify({}) });
    await loadAll();
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      await apiRequest('/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      setCurrentPassword('');
      setNewPassword('');
      setMessage('Password updated successfully.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Password change failed.');
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900">Notifications, Audit Log &amp; Security</h2>
          <p className="text-xs text-slate-600 mt-0.5">Immutable compliance trail, workflow alerts, and active session controls</p>
        </div>
        <div className="inline-flex bg-[#F5F7FA] border border-slate-200 p-1 rounded-md text-xs">
          <button type="button" onClick={() => setTab('notifications')} className={`px-3 py-1.5 rounded font-medium ${tab === 'notifications' ? 'bg-white text-[#485EA9] shadow-sm font-bold' : 'text-slate-600'}`}>
            Notifications ({notifications.filter((n) => !n.is_read).length})
          </button>
          {hasPermission('audit:read') && (
            <button type="button" onClick={() => setTab('audit')} className={`px-3 py-1.5 rounded font-medium ${tab === 'audit' ? 'bg-white text-[#485EA9] shadow-sm font-bold' : 'text-slate-600'}`}>
              Audit Log
            </button>
          )}
          <button type="button" onClick={() => setTab('security')} className={`px-3 py-1.5 rounded font-medium ${tab === 'security' ? 'bg-white text-[#485EA9] shadow-sm font-bold' : 'text-slate-600'}`}>
            My Sessions &amp; Password
          </button>
        </div>
      </div>

      {error && <div className="p-3 bg-[#D29441]/10 border border-[#D29441] rounded text-xs text-slate-900">{error}</div>}
      {message && <div className="p-3 bg-[#3A99CF]/10 border border-[#3A99CF] rounded text-xs text-[#485EA9]">{message}</div>}

      {tab === 'notifications' && (
        <div className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-100">
          {notifications.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              <Bell className="h-5 w-5 mx-auto mb-2 text-slate-400" />
              <p>No notifications at this time.</p>
            </div>
          ) : (
            notifications.map((n) => (
              <div key={String(n.id)} className={`p-4 flex items-start justify-between gap-4 text-xs ${n.is_read ? 'opacity-65' : ''}`}>
                <div>
                  <div className="font-semibold text-slate-900">
                    {String(n.category)} · {String(n.title)}
                  </div>
                  <div className="text-slate-700 mt-1">{String(n.message)}</div>
                  <div className="text-slate-400 font-mono mt-1">{String(n.created_at).slice(0, 19)}</div>
                </div>
                {!n.is_read && (
                  <button
                    type="button"
                    onClick={() => markRead(Number(n.id))}
                    className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 rounded hover:bg-slate-50 whitespace-nowrap"
                  >
                    <CheckCheck className="h-3.5 w-3.5" />
                    <span>Mark Read</span>
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {tab === 'audit' && hasPermission('audit:read') && (
        <div className="space-y-3">
          <div className="bg-white border border-slate-200 rounded-lg p-3 flex items-center gap-3">
            <input
              type="text"
              placeholder="Filter by action (e.g. DAILY_REPORT_APPROVED)..."
              value={actionFilter}
              onChange={(e) => setActionFilter(e.target.value)}
              className="px-3 py-1.5 text-xs border border-slate-300 rounded w-72 font-mono"
            />
          </div>
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <th className="py-2 px-3">Timestamp</th>
                    <th className="py-2 px-3">Actor</th>
                    <th className="py-2 px-3">Action</th>
                    <th className="py-2 px-3">Entity</th>
                    <th className="py-2 px-3">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {logs.map((l) => (
                    <tr key={String(l.id)}>
                      <td className="py-2 px-3 font-mono text-slate-500 whitespace-nowrap">{String(l.created_at).slice(0, 19)}</td>
                      <td className="py-2 px-3 font-medium">{String(l.actor_username || 'system')}</td>
                      <td className="py-2 px-3 font-mono text-slate-900">{String(l.action)}</td>
                      <td className="py-2 px-3 font-mono">{String(l.entity_type)} #{String(l.entity_id ?? '-')}</td>
                      <td className="py-2 px-3 font-mono text-slate-500 max-w-md truncate">{String(l.after_state_json || '-')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === 'security' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <form onSubmit={handleChangePassword} className="bg-white border border-slate-200 rounded-lg p-5 space-y-3.5">
            <div className="flex items-center gap-2 pb-2 border-b border-slate-200">
              <Shield className="h-4 w-4 text-[#485EA9]" />
              <h3 className="text-sm font-bold text-slate-900">Change My Password</h3>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Current Password</label>
              <input type="password" required value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">New Password (min 10 characters)</label>
              <input type="password" required minLength={10} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded" />
            </div>
            <button type="submit" className="px-4 py-2 text-xs font-bold bg-[#485EA9] text-white rounded hover:bg-[#3A99CF] transition-colors">
              Update Password
            </button>
          </form>

          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
            <h3 className="text-sm font-bold text-slate-900 pb-2 border-b border-slate-200">Active &amp; Recent Sessions</h3>
            <div className="divide-y divide-slate-100 text-xs">
              {sessions.map((s) => (
                <div key={String(s.id)} className="py-2.5 flex items-center justify-between gap-3">
                  <div>
                    <div className="font-medium text-slate-800">
                      {s.jti === currentJti ? 'Current Session' : 'Session'} · {String(s.ip_address || 'Unknown IP')}
                    </div>
                    <div className="text-slate-500 font-mono truncate max-w-xs">{String(s.created_at).slice(0, 19)}</div>
                  </div>
                  {s.revoked_at ? (
                    <span className="text-slate-400">Revoked</span>
                  ) : (
                    <button type="button" onClick={() => revokeSession(Number(s.id))} className="px-2.5 py-1 border border-[#D29441] text-[#D29441] rounded hover:bg-[#D29441]/10">
                      Revoke
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
