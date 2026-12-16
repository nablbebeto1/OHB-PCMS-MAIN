import React, { useCallback, useEffect, useState } from 'react';
import { KeyRound, Lock, Plus, ShieldOff, UserCog } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiRequest, ApiError } from '../lib/api.ts';
import type { SettlementItem, WoredaItem, ZoneItem } from '../types/pcms.ts';

interface GeoAssignmentRow {
  id: number;
  scope_level: string;
  region_id: number | null;
  zone_id: number | null;
  woreda_id: number | null;
  settlement_id: number | null;
  region_name: string | null;
  zone_name: string | null;
  woreda_name: string | null;
  settlement_name: string | null;
}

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
  assignments: GeoAssignmentRow[];
}

interface RoleRow {
  id: number;
  code: string;
  name: string;
  description: string;
  is_read_only: number;
  permission_count: number;
}

type ScopeLevel = 'NATIONAL' | 'REGION' | 'ZONE' | 'WOREDA' | 'SETTLEMENT';

export function UsersPage({ zones, woredas }: { zones: ZoneItem[]; woredas: WoredaItem[] }) {
  const { user: currentUser, hasPermission } = useAuth();
  const [users, setUsers] = useState<UserRow[]>([]);
  const [roles, setRoles] = useState<RoleRow[]>([]);
  const [settlementsByWoreda, setSettlementsByWoreda] = useState<Record<number, SettlementItem[]>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [resetTokenBanner, setResetTokenBanner] = useState<{ username: string; token: string } | null>(null);

  // Create User Modal State
  const [showCreate, setShowCreate] = useState(false);
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [roleCode, setRoleCode] = useState('DATA_ENTRY_OFFICER');
  const [scopeLevel, setScopeLevel] = useState<ScopeLevel>('WOREDA');
  const [zoneId, setZoneId] = useState<number>(zones[0]?.id ?? 0);
  const [woredaId, setWoredaId] = useState<number>(woredas[0]?.id ?? 0);
  const [settlementId, setSettlementId] = useState<number>(0);

  // Change Role & Geographical Assignment Modal State
  const [editingUser, setEditingUser] = useState<UserRow | null>(null);
  const [editRoleCode, setEditRoleCode] = useState<string>('');
  const [editScopeLevel, setEditScopeLevel] = useState<ScopeLevel>('WOREDA');
  const [editZoneId, setEditZoneId] = useState<number>(0);
  const [editWoredaId, setEditWoredaId] = useState<number>(0);
  const [editSettlementId, setEditSettlementId] = useState<number>(0);
  const [savingEdit, setSavingEdit] = useState(false);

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

  const loadSettlementsForWoreda = useCallback(
    async (wid: number): Promise<SettlementItem[]> => {
      if (!wid) return [];
      if (settlementsByWoreda[wid]) return settlementsByWoreda[wid];
      try {
        const res = await apiRequest<{ settlements: SettlementItem[] }>(`/geography/settlements?woredaId=${wid}`);
        setSettlementsByWoreda((prev) => ({ ...prev, [wid]: res.settlements }));
        return res.settlements;
      } catch {
        return [];
      }
    },
    [settlementsByWoreda]
  );

  // Filter roles actor is authorized to assign
  const assignableRoles = roles.filter((r) => {
    if (currentUser?.roleCode === 'SUPER_ADMIN') return true;
    if (r.code === 'SUPER_ADMIN') return false;
    if (currentUser?.roleCode === 'REGIONAL_COORDINATOR' && r.code === 'REGIONAL_ADMIN') return false;
    if (
      currentUser?.roleCode === 'WOREDA_ADMIN' &&
      ['REGIONAL_ADMIN', 'REGIONAL_COORDINATOR', 'ZONE_COORDINATOR'].includes(r.code)
    ) {
      return false;
    }
    return true;
  });

  const canAssignNational =
    currentUser?.roleCode === 'SUPER_ADMIN' ||
    (currentUser?.roleCode === 'REGIONAL_ADMIN' && currentUser.assignments.some((a) => a.scope_level === 'NATIONAL'));

  function canActorManageUser(target: UserRow): boolean {
    if (!hasPermission('user:manage')) return false;
    if (target.id === currentUser?.id) return false;
    if (target.role_code === 'SUPER_ADMIN' && currentUser?.roleCode !== 'SUPER_ADMIN') return false;
    if (target.role_code === 'REGIONAL_ADMIN' && currentUser?.roleCode === 'REGIONAL_COORDINATOR') return false;
    return true;
  }

  function buildAssignmentPayload(
    lvl: ScopeLevel,
    zId: number,
    wId: number,
    sId: number
  ) {
    const regionId = zones.find((z) => z.id === zId)?.region_id ?? zones[0]?.region_id ?? 1;
    if (lvl === 'NATIONAL') return [{ scopeLevel: 'NATIONAL' }];
    if (lvl === 'REGION') return [{ scopeLevel: 'REGION', regionId }];
    if (lvl === 'ZONE') return [{ scopeLevel: 'ZONE', regionId, zoneId: zId || zones[0]?.id }];
    if (lvl === 'WOREDA') {
      const w = woredas.find((item) => item.id === wId) || woredas[0];
      return [{ scopeLevel: 'WOREDA', regionId: w?.region_id ?? regionId, zoneId: w?.zone_id ?? zId, woredaId: w?.id }];
    }
    const w = woredas.find((item) => item.id === wId) || woredas[0];
    return [
      {
        scopeLevel: 'SETTLEMENT',
        regionId: w?.region_id ?? regionId,
        zoneId: w?.zone_id ?? zId,
        woredaId: w?.id,
        settlementId: sId,
      },
    ];
  }

  async function handleCreateUser(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setMessage(null);
    const assignments = buildAssignmentPayload(scopeLevel, zoneId, woredaId, settlementId);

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
      setMessage(`User "${username.trim()}" created cleanly.`);
      await loadUsers();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create user.');
    }
  }

  async function openEditModal(u: UserRow) {
    setError(null);
    setMessage(null);
    const first = u.assignments[0];
    const initScope = (first?.scope_level as ScopeLevel) || 'WOREDA';
    const initZone = first?.zone_id || zones[0]?.id || 0;
    const initWoreda =
      first?.woreda_id ||
      woredas.find((w) => !initZone || w.zone_id === initZone)?.id ||
      woredas[0]?.id ||
      0;
    const initSettlement = first?.settlement_id || 0;

    setEditingUser(u);
    setEditRoleCode(u.role_code);
    setEditScopeLevel(initScope);
    setEditZoneId(initZone);
    setEditWoredaId(initWoreda);
    setEditSettlementId(initSettlement);

    if (initWoreda && initScope === 'SETTLEMENT') {
      const list = await loadSettlementsForWoreda(initWoreda);
      if (!initSettlement && list[0]) setEditSettlementId(list[0].id);
    }
  }

  async function handleSaveRoleAndGeo(e: React.FormEvent) {
    e.preventDefault();
    if (!editingUser) return;
    setSavingEdit(true);
    setError(null);
    setMessage(null);
    try {
      const assignments = buildAssignmentPayload(editScopeLevel, editZoneId, editWoredaId, editSettlementId);
      await apiRequest(`/users/${editingUser.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          roleCode: editRoleCode,
          assignments,
        }),
      });
      setMessage(`Updated role and geographical assignment for ${editingUser.full_name} (${editingUser.username}).`);
      setEditingUser(null);
      await loadUsers();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update role & geographical assignment.');
    } finally {
      setSavingEdit(false);
    }
  }

  async function toggleStatus(u: UserRow) {
    setError(null);
    setMessage(null);
    try {
      await apiRequest(`/users/${u.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !u.is_active }),
      });
      setMessage(`${u.username} ${u.is_active ? 'deactivated' : 'activated'}.`);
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
    setMessage(null);
    try {
      await apiRequest(`/users/${u.id}/sessions/revoke-all`, { method: 'POST', body: JSON.stringify({}) });
      setMessage(`All active sessions revoked for ${u.username}.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to revoke sessions.');
    }
  }

  const filteredCreateWoredas = zoneId ? woredas.filter((w) => w.zone_id === zoneId) : woredas;
  const createSettlements = settlementsByWoreda[woredaId] || [];

  const filteredEditWoredas = editZoneId ? woredas.filter((w) => w.zone_id === editZoneId) : woredas;
  const editSettlements = settlementsByWoreda[editWoredaId] || [];

  function formatAssignmentText(a: GeoAssignmentRow): string {
    if (a.scope_level === 'SETTLEMENT') {
      return `SETTLEMENT: ${a.settlement_name || 'Kebele'} (${a.woreda_name || ''}, ${a.zone_name || ''})`;
    }
    return `${a.scope_level}: ${a.woreda_name || a.zone_name || a.region_name || 'Global'}`;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900">User Management &amp; Geographical Access</h2>
          <p className="text-xs text-slate-600 mt-0.5">
            12-role RBAC enforcement · Region → Zone → Woreda → Settlement scoping · Role &amp; assignment governance
          </p>
        </div>
        {hasPermission('user:manage') && (
          <button
            type="button"
            onClick={() => {
              const firstZone = zones[0]?.id ?? 0;
              const firstWoreda = woredas.find((w) => w.zone_id === firstZone)?.id ?? woredas[0]?.id ?? 0;
              setZoneId(firstZone);
              setWoredaId(firstWoreda);
              setSettlementId(0);
              if (assignableRoles.length > 0 && !assignableRoles.some((r) => r.code === roleCode)) {
                setRoleCode(assignableRoles[0].code);
              }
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
      {message && <div className="p-3 bg-[#3A99CF]/10 border border-[#3A99CF] rounded text-xs text-[#485EA9] font-medium">{message}</div>}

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
                {users.map((u) => {
                  const isProtectedSuperAdmin = u.role_code === 'SUPER_ADMIN' && currentUser?.roleCode !== 'SUPER_ADMIN';
                  const manageable = canActorManageUser(u);

                  return (
                    <tr key={u.id} className="hover:bg-slate-50">
                      <td className="py-2.5 px-3">
                        <div className="font-medium text-slate-900">{u.full_name}</div>
                        <div className="text-slate-500 font-mono">{u.username} · {u.email}</div>
                      </td>
                      <td className="py-2.5 px-3 font-medium text-slate-800">{u.role_name}</td>
                      <td className="py-2.5 px-3 text-slate-600">
                        {u.assignments.length === 0
                          ? 'Unassigned'
                          : u.assignments.map(formatAssignmentText).join(', ')}
                      </td>
                      <td className="py-2.5 px-3">
                        <span className={u.is_active ? 'text-[#3A99CF] font-bold' : 'text-[#D29441] font-bold'}>
                          {u.is_active ? 'Active' : 'Deactivated'}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 font-mono text-slate-500">{u.last_login_at ? u.last_login_at.slice(0, 19) : 'Never'}</td>
                      <td className="py-2.5 px-3 text-right whitespace-nowrap space-x-1.5">
                        {isProtectedSuperAdmin ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500">
                            <Lock className="h-3 w-3" />
                            <span>Protected System Account</span>
                          </span>
                        ) : (
                          manageable && (
                            <>
                              <button
                                type="button"
                                onClick={() => openEditModal(u)}
                                className="inline-flex items-center gap-1 px-2 py-1 border border-[#3A99CF] text-[#485EA9] rounded hover:bg-[#3A99CF]/10 font-bold"
                              >
                                <UserCog className="h-3 w-3" />
                                <span>Change Role &amp; Geo</span>
                              </button>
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
                          )
                        )}
                      </td>
                    </tr>
                  );
                })}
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

      {/* Create User Modal */}
      {showCreate && (
        <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center p-4 z-50">
          <form onSubmit={handleCreateUser} className="bg-white border border-slate-200 rounded-lg max-w-lg w-full p-5 space-y-3.5">
            <h3 className="text-sm font-bold text-slate-900">Create Campaign User &amp; Assign Geography</h3>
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
                <select value={roleCode} onChange={(e) => setRoleCode(e.target.value)} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white">
                  {assignableRoles.map((r) => (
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
                <select
                  value={scopeLevel}
                  onChange={async (e) => {
                    const nextScope = e.target.value as ScopeLevel;
                    setScopeLevel(nextScope);
                    if (nextScope === 'SETTLEMENT' && woredaId) {
                      const list = await loadSettlementsForWoreda(woredaId);
                      if (list[0]) setSettlementId(list[0].id);
                    }
                  }}
                  className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white"
                >
                  {canAssignNational && <option value="NATIONAL">National / Global</option>}
                  <option value="REGION">Region (Oromia)</option>
                  <option value="ZONE">Zone</option>
                  <option value="WOREDA">Woreda</option>
                  <option value="SETTLEMENT">Settlement / Kebele</option>
                </select>
              </div>
              {scopeLevel === 'ZONE' && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Assigned Zone</label>
                  <select value={zoneId} onChange={(e) => setZoneId(Number(e.target.value))} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white">
                    {zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
                  </select>
                </div>
              )}
              {(scopeLevel === 'WOREDA' || scopeLevel === 'SETTLEMENT') && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Zone Filter</label>
                  <select
                    value={zoneId}
                    onChange={async (e) => {
                      const nz = Number(e.target.value);
                      setZoneId(nz);
                      const firstW = woredas.find((w) => w.zone_id === nz);
                      if (firstW) {
                        setWoredaId(firstW.id);
                        if (scopeLevel === 'SETTLEMENT') {
                          const list = await loadSettlementsForWoreda(firstW.id);
                          setSettlementId(list[0]?.id || 0);
                        }
                      }
                    }}
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white"
                  >
                    {zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
                  </select>
                </div>
              )}
            </div>

            {(scopeLevel === 'WOREDA' || scopeLevel === 'SETTLEMENT') && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Assigned Woreda</label>
                  <select
                    value={woredaId}
                    onChange={async (e) => {
                      const nw = Number(e.target.value);
                      setWoredaId(nw);
                      if (scopeLevel === 'SETTLEMENT') {
                        const list = await loadSettlementsForWoreda(nw);
                        setSettlementId(list[0]?.id || 0);
                      }
                    }}
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white"
                  >
                    {filteredCreateWoredas.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
                  </select>
                </div>
                {scopeLevel === 'SETTLEMENT' && (
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Assigned Settlement / Kebele</label>
                    <select
                      required
                      value={settlementId}
                      onChange={(e) => setSettlementId(Number(e.target.value))}
                      className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white"
                    >
                      {createSettlements.length === 0 ? (
                        <option value={0}>No settlements in selected woreda</option>
                      ) : (
                        createSettlements.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name} {s.kebele_name ? `(${s.kebele_name})` : ''}
                          </option>
                        ))
                      )}
                    </select>
                  </div>
                )}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowCreate(false)} className="px-3 py-1.5 text-xs border border-slate-300 rounded">Cancel</button>
              <button type="submit" className="px-3 py-1.5 text-xs bg-[#485EA9] hover:bg-[#3A99CF] text-white rounded font-bold transition-colors">Create User</button>
            </div>
          </form>
        </div>
      )}

      {/* Change Role & Geographical Assignment Modal */}
      {editingUser && (
        <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center p-4 z-50">
          <form onSubmit={handleSaveRoleAndGeo} className="bg-white border border-slate-200 rounded-lg max-w-lg w-full p-5 space-y-4 text-xs">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Change Role &amp; Geographical Assignment</h3>
              <p className="text-slate-600 mt-0.5">
                Updating <strong className="text-slate-900">{editingUser.full_name}</strong> (<span className="font-mono">{editingUser.username}</span>)
              </p>
            </div>

            <div className="p-3 bg-[#F5F7FA] border border-slate-200 rounded space-y-1">
              <div className="text-[11px] text-slate-500 uppercase font-bold">Current Assignment</div>
              <div>Role: <strong>{editingUser.role_name}</strong></div>
              <div>
                Scope:{' '}
                <strong>
                  {editingUser.assignments.length === 0
                    ? 'Unassigned'
                    : editingUser.assignments.map(formatAssignmentText).join(', ')}
                </strong>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-medium text-slate-700 mb-1">New Role</label>
                <select
                  value={editRoleCode}
                  onChange={(e) => setEditRoleCode(e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white font-medium"
                >
                  {assignableRoles.map((r) => (
                    <option key={r.code} value={r.code}>{r.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">New Geographical Level</label>
                <select
                  value={editScopeLevel}
                  onChange={async (e) => {
                    const nextScope = e.target.value as ScopeLevel;
                    setEditScopeLevel(nextScope);
                    if (nextScope === 'SETTLEMENT' && editWoredaId) {
                      const list = await loadSettlementsForWoreda(editWoredaId);
                      setEditSettlementId(list[0]?.id || 0);
                    }
                  }}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                >
                  {canAssignNational && <option value="NATIONAL">National / Global</option>}
                  <option value="REGION">Region (Oromia)</option>
                  <option value="ZONE">Zone</option>
                  <option value="WOREDA">Woreda</option>
                  <option value="SETTLEMENT">Settlement / Kebele</option>
                </select>
              </div>
            </div>

            {editScopeLevel === 'ZONE' && (
              <div>
                <label className="block font-medium text-slate-700 mb-1">Assigned Zone</label>
                <select
                  value={editZoneId}
                  onChange={(e) => setEditZoneId(Number(e.target.value))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                >
                  {zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
                </select>
              </div>
            )}

            {(editScopeLevel === 'WOREDA' || editScopeLevel === 'SETTLEMENT') && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Zone</label>
                  <select
                    value={editZoneId}
                    onChange={async (e) => {
                      const nz = Number(e.target.value);
                      setEditZoneId(nz);
                      const firstW = woredas.find((w) => w.zone_id === nz);
                      if (firstW) {
                        setEditWoredaId(firstW.id);
                        if (editScopeLevel === 'SETTLEMENT') {
                          const list = await loadSettlementsForWoreda(firstW.id);
                          setEditSettlementId(list[0]?.id || 0);
                        }
                      }
                    }}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                  >
                    {zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Woreda</label>
                  <select
                    value={editWoredaId}
                    onChange={async (e) => {
                      const nw = Number(e.target.value);
                      setEditWoredaId(nw);
                      if (editScopeLevel === 'SETTLEMENT') {
                        const list = await loadSettlementsForWoreda(nw);
                        setEditSettlementId(list[0]?.id || 0);
                      }
                    }}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                  >
                    {filteredEditWoredas.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
                  </select>
                </div>
              </div>
            )}

            {editScopeLevel === 'SETTLEMENT' && (
              <div>
                <label className="block font-medium text-slate-700 mb-1">Settlement / Kebele</label>
                <select
                  required
                  value={editSettlementId}
                  onChange={(e) => setEditSettlementId(Number(e.target.value))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                >
                  {editSettlements.length === 0 ? (
                    <option value={0}>No settlements found in selected woreda</option>
                  ) : (
                    editSettlements.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} {s.kebele_name ? `(${s.kebele_name})` : ''}
                      </option>
                    ))
                  )}
                </select>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingUser(null)}
                className="px-3 py-1.5 border border-slate-300 rounded"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingEdit || (editScopeLevel === 'SETTLEMENT' && !editSettlementId)}
                className="px-3.5 py-1.5 bg-[#485EA9] hover:bg-[#3A99CF] text-white rounded font-bold disabled:opacity-40 transition-colors"
              >
                {savingEdit ? 'Saving Changes...' : 'Save Role & Geographical Assignment'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
