import React, { useCallback, useEffect, useState } from 'react';
import { KeyRound, Plus, ShieldOff } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiRequest, ApiError } from '../lib/api.ts';
import type { WoredaItem, ZoneItem } from '../types/pcms.ts';

interface UserRow {
  id: number;
  username: string;
  email: string;
  full_name: string;
  phone_number: string | null;
  role_code: string;
  role_name: string;
  is_active: boolean;
  last_login_at: string | null;
  assignments: Array<{
    id: number;
    scope_level: string;
    region_name: string | null;
    zone_name: string | null;
    woreda_name: string | null;
    settlement_name: string | null;
  }>;
}

interface RoleRow {
  id: number;
  code: string;
  name: string;
  description: string;
  is_read_only: number;
  permission_count: number;
}

export function UsersPage({ zones, woredas }: { zones: ZoneItem[]; woredas: WoredaItem[] }) {
  const { user: currentUser, hasPermission } = useAuth();
  const [users, setUsers] = useState<UserRow[]>([]);
  const [roles, setRoles] = useState<RoleRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [resetTokenBanner, setResetTokenBanner] = useState<{ username: string; token: string } | null>(null);

  const [showCreate, setShowCreate] = useState(false);
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [roleCode, setRoleCode] = useState('DATA_ENTRY_OFFICER');
  const [scopeLevel, setScopeLevel] = useState<'NATIONAL' | 'REGION' | 'ZONE' | 'WOREDA'>('WOREDA');
  const [zoneId, setZoneId] = useState<number>(zones[0]?.id ?? 0);
  const [woredaId, setWoredaId] = useState<number>(woredas[0]?.id ?? 0);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [uRes, rRes] = await Promise.all([
        apiRequest<{ users: UserRow[] }>('/users'),
        apiRequest<{ roles: RoleRow[] }>('/users/roles'),
      ]);
      setUsers(uRes.users);
      setRoles(rRes.roles);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load user directory.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadUsers();
  }, [loadUsers]);

  async function handleCreateUser(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const regionId = zones[0]?.region_id ?? 1;
    const assignments =
      scopeLevel === 'NATIONAL'
        ? [{ scopeLevel: 'NATIONAL' }]
        : scopeLevel === 'REGION'
          ? [{ scopeLevel: 'REGION', regionId }]
          : scopeLevel === 'ZONE'
            ? [{ scopeLevel: 'ZONE', regionId, zoneId: zoneId || zones[0]?.id }]
            : [
                {
                  scopeLevel: 'WOREDA',
                  regionId,
                  zoneId: woredas.find((w) => w.id === woredaId)?.zone_id ?? zones[0]?.id,
                  woredaId: woredaId || woredas[0]?.id,
                },
              ];

    try {
      await apiRequest('/users', {
        method: 'POST',
        body: JSON.stringify({
          username: username.trim(),
          email: email.trim(),
          fullName: fullName.trim(),
          phoneNumber: phone.trim() || null,
          password,
          roleCode,
          assignments,
        }),
      });
      setShowCreate(false);
      setUsername('');
      setEmail('');
      setFullName('');
      setPassword('');
      await loadUsers();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create user.');
    }
  }

  async function toggleStatus(u: UserRow) {
    setError(null);
    try {
      await apiRequest(`/users/${u.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !u.is_active }),
      });
      await loadUsers();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to change user status.');
    }
  }

  async function issueResetToken(u: UserRow) {
    setError(null);
    try {
      const res = await apiRequest<{ resetToken: string; username: string }>(`/users/${u.id}/password-reset-token`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setResetTokenBanner({ username: res.username, token: res.resetToken });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to generate password reset token.');
    }
  }

  async function revokeAllSessions(u: UserRow) {
    setError(null);
    try {
      await apiRequest(`/users/${u.id}/sessions/revoke-all`, { method: 'POST', body: JSON.stringify({}) });
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to revoke sessions.');
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900">User Management &amp; Geographical Access</h2>
          <p className="text-xs text-slate-600 mt-0.5">
            12-role RBAC enforcement · Region → Zone → Woreda → Settlement scoping · Session control
          </p>
        </div>
        {hasPermission('user:manage') && (
          <button
            type="button"
            onClick={() => {
              setZoneId(zones[0]?.id ?? 0);
              setWoredaId(woredas[0]?.id ?? 0);
              setShowCreate(true);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#485EA9] hover:bg-[#3A99CF] text-white text-xs font-bold rounded transition-colors"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Add User</span>
          </button>
        )}
      </div>

      {error && <div className="p-3 bg-[#D29441]/10 border border-[#D29441] rounded text-xs text-slate-900">{error}</div>}
      {resetTokenBanner && (
        <div className="p-3.5 bg-[#D29441]/10 border border-[#D29441] rounded text-xs text-slate-900 flex items-center justify-between gap-4">
          <div>
            One-time password reset token for <span className="font-bold">{resetTokenBanner.username}</span> (share securely, expires in 24h):{' '}
            <code className="font-mono bg-white px-2 py-0.5 border border-[#D29441] rounded select-all">{resetTokenBanner.token}</code>
          </div>
          <button type="button" onClick={() => setResetTokenBanner(null)} className="text-[#485EA9] font-bold underline">Dismiss</button>
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {loading ? (
          <div className="h-40 animate-pulse bg-slate-50" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <th className="py-2.5 px-3">User</th>
                  <th className="py-2.5 px-3">Role</th>
                  <th className="py-2.5 px-3">Geographical Assignment</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-3">Last Login</th>
                  <th className="py-2.5 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {users.map((u) => (
                  <tr key={u.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-3">
                      <div className="font-medium text-slate-900">{u.full_name}</div>
                      <div className="text-slate-500 font-mono">{u.username} · {u.email}</div>
                    </td>
                    <td className="py-2.5 px-3 font-medium text-slate-800">{u.role_name}</td>
                    <td className="py-2.5 px-3 text-slate-600">
                      {u.assignments.length === 0
                        ? 'Unassigned'
                        : u.assignments
                            .map((a) => `${a.scope_level}: ${a.woreda_name || a.zone_name || a.region_name || 'Global'}`)
                            .join(', ')}
                    </td>
                    <td className="py-2.5 px-3">
                      <span className={u.is_active ? 'text-[#3A99CF] font-bold' : 'text-[#D29441] font-bold'}>
                        {u.is_active ? 'Active' : 'Deactivated'}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 font-mono text-slate-500">{u.last_login_at ? u.last_login_at.slice(0, 19) : 'Never'}</td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap space-x-1.5">
                      {hasPermission('user:manage') && u.id !== currentUser?.id && (
                        <>
                          <button
                            type="button"
                            onClick={() => toggleStatus(u)}
                            className="px-2 py-1 border border-slate-300 rounded hover:bg-slate-100"
                          >
                            {u.is_active ? 'Deactivate' : 'Activate'}
                          </button>
                          <button
                            type="button"
                            onClick={() => issueResetToken(u)}
                            className="inline-flex items-center gap-1 px-2 py-1 border border-slate-300 rounded hover:bg-slate-100"
                          >
                            <KeyRound className="h-3 w-3" />
                            <span>Reset Token</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => revokeAllSessions(u)}
                            className="inline-flex items-center gap-1 px-2 py-1 border border-[#D29441] text-[#D29441] rounded hover:bg-[#D29441]/10"
                          >
                            <ShieldOff className="h-3 w-3" />
                            <span>Revoke Sessions</span>
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Roles Reference */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 text-sm font-bold text-slate-900">OHB-PCMS Role Governance Matrix (12 Roles)</div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 divide-y md:divide-y-0 md:gap-px bg-slate-200">
          {roles.map((r) => (
            <div key={r.id} className="bg-white p-3.5 text-xs space-y-1">
              <div className="flex items-center justify-between">
                <span className="font-bold text-slate-900">{r.name}</span>
                <span className="font-mono text-slate-500">{r.permission_count} perms</span>
              </div>
              <div className="text-slate-600">{r.description}</div>
              {Boolean(r.is_read_only) && <div className="text-[#D29441] font-bold">Read-Only Enforced</div>}
            </div>
          ))}
        </div>
      </div>

      {showCreate && (
        <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center p-4 z-50">
          <form onSubmit={handleCreateUser} className="bg-white border border-slate-200 rounded-lg max-w-lg w-full p-5 space-y-3.5">
            <h3 className="text-sm font-semibold text-slate-900">Create Campaign User &amp; Assign Geography</h3>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Full Name</label>
                <input type="text" required value={fullName} onChange={(e) => setFullName(e.target.value)} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Username</label>
                <input type="text" required value={username} onChange={(e) => setUsername(e.target.value)} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Email</label>
                <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Phone</label>
                <input type="text" value={phone} onChange={(e) => setPhone(e.target.value)} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Role</label>
                <select value={roleCode} onChange={(e) => setRoleCode(e.target.value)} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded">
                  {roles.map((r) => (
                    <option key={r.code} value={r.code}>{r.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Initial Password (min 8 chars)</label>
                <input type="password" required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Scope Level</label>
                <select value={scopeLevel} onChange={(e) => setScopeLevel(e.target.value as typeof scopeLevel)} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded">
                  <option value="NATIONAL">National / Global</option>
                  <option value="REGION">Region (Oromia)</option>
                  <option value="ZONE">Zone</option>
                  <option value="WOREDA">Woreda</option>
                </select>
              </div>
              {scopeLevel === 'ZONE' && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Assigned Zone</label>
                  <select value={zoneId} onChange={(e) => setZoneId(Number(e.target.value))} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded">
                    {zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
                  </select>
                </div>
              )}
              {scopeLevel === 'WOREDA' && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Assigned Woreda</label>
                  <select value={woredaId} onChange={(e) => setWoredaId(Number(e.target.value))} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded">
                    {woredas.map((w) => <option key={w.id} value={w.id}>{w.zone_name} · {w.name}</option>)}
                  </select>
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowCreate(false)} className="px-3 py-1.5 text-xs border border-slate-300 rounded">Cancel</button>
              <button type="submit" className="px-3 py-1.5 text-xs bg-[#485EA9] hover:bg-[#3A99CF] text-white rounded font-bold transition-colors">Create User</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
