import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Ban,
  Info,
  KeyRound,
  Lock,
  Mail,
  Plus,
  Search,
  Send,
  ShieldOff,
  Trash2,
  UserCog,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiRequest, ApiError } from '../lib/api.ts';
import type { WoredaItem, ZoneItem } from '../types/pcms.ts';

interface GeoAssignmentRow {
  id: number;
  scope_level: string;
  region_id: number | null;
  zone_id: number | null;
  woreda_id: number | null;
  settlement_id: number | null;
  zone_town_city?: string | null;
  administration?: string | null;
  administration_full_name?: string | null;
  administrative_unit_id?: number | null;
  region_name: string | null;
  zone_name: string | null;
  woreda_name: string | null;
  settlement_name: string | null;
}

interface NewOromiaUnit {
  id: number;
  zone_town_city: string;
  administration: string;
  administration_full_name: string;
  woreda_name: string;
  mapped_old_woreda_id?: number | null;
  old_woreda_id?: number | null;
}

interface InvitationSummary {
  id: number;
  status: string;
  expires_at: string;
  sent_at: string | null;
  activated_at: string | null;
  revoked_at: string | null;
  attempt_count: number;
  last_error: string | null;
  created_at: string;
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
  invitation_status?: string;
  activated_at?: string | null;
  invitation?: InvitationSummary | null;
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

type ScopeLevel = 'NATIONAL' | 'REGION' | 'ZONE' | 'ADMINISTRATION' | 'WOREDA';

function norm(v: string | null | undefined): string {
  return String(v || '').trim().toLowerCase();
}

export function UsersPage({ zones: _zones, woredas: _woredas }: { zones: ZoneItem[]; woredas: WoredaItem[] }) {
  const { user: currentUser, hasPermission } = useAuth();
  const [users, setUsers] = useState<UserRow[]>([]);
  const [roles, setRoles] = useState<RoleRow[]>([]);
  const [units, setUnits] = useState<NewOromiaUnit[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [resetTokenBanner, setResetTokenBanner] = useState<{ username: string; token: string } | null>(null);

  // User Directory Search
  const [directorySearch, setDirectorySearch] = useState('');

  // Create User Invitation Modal State
  const [showCreate, setShowCreate] = useState(false);
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [expirationHours, setExpirationHours] = useState<number>(72);
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [roleCode, setRoleCode] = useState('DATA_ENTRY_OFFICER');
  const [roleSearch, setRoleSearch] = useState('');
  const [scopeLevel, setScopeLevel] = useState<ScopeLevel>('WOREDA');
  const [geoSearch, setGeoSearch] = useState('');
  const [selectedZone, setSelectedZone] = useState('');
  const [selectedAdmin, setSelectedAdmin] = useState('');
  const [selectedUnitId, setSelectedUnitId] = useState<number>(0);

  // Invitation History Detail Modal State
  const [inspectingInviteUser, setInspectingInviteUser] = useState<{
    user: { fullName: string; username: string; email: string; roleName: string; invitationStatus: string; activatedAt?: string | null };
    invitations: Array<{
      id: number;
      status: string;
      expires_at: string;
      sent_at: string | null;
      activated_at: string | null;
      revoked_at: string | null;
      attempt_count: number;
      last_error: string | null;
      created_at: string;
    }>;
  } | null>(null);

  // Change Role & Geographical Assignment Modal State
  const [editingUser, setEditingUser] = useState<UserRow | null>(null);
  const [editRoleCode, setEditRoleCode] = useState<string>('');
  const [editRoleSearch, setEditRoleSearch] = useState('');
  const [editScopeLevel, setEditScopeLevel] = useState<ScopeLevel>('WOREDA');
  const [editGeoSearch, setEditGeoSearch] = useState('');
  const [editZone, setEditZone] = useState('');
  const [editAdmin, setEditAdmin] = useState('');
  const [editUnitId, setEditUnitId] = useState<number>(0);
  const [savingEdit, setSavingEdit] = useState(false);

  // Permanent Delete User Modal State
  const [deletingUser, setDeletingUser] = useState<UserRow | null>(null);
  const [deleteReason, setDeleteReason] = useState('');
  const [deleteConfirmUsername, setDeleteConfirmUsername] = useState('');
  const [deletingBusy, setDeletingBusy] = useState(false);

  const loadUsersAndGeo = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [uRes, rRes, gRes] = await Promise.all([
        apiRequest<{ users: UserRow[] }>('/users'),
        apiRequest<{ roles: RoleRow[] }>('/users/roles'),
        apiRequest<{ units: NewOromiaUnit[] }>('/geography/hierarchy'),
      ]);
      setUsers(uRes.users || []);
      setRoles(rRes.roles || []);
      setUnits(gRes.units || []);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load user directory.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadUsersAndGeo();
  }, [loadUsersAndGeo]);

  // Helper: dependent NEW_OROMIA options filtered by optional partial search
  const computeGeoOptions = useCallback(
    (zoneVal: string, adminVal: string, q: string) => {
      const nq = norm(q);
      const matchingUnits = nq
        ? units.filter((u) =>
            norm(`${u.zone_town_city} ${u.administration} ${u.administration_full_name} ${u.woreda_name}`).includes(nq)
          )
        : units;

      const zonesList = Array.from(new Set(matchingUnits.map((u) => u.zone_town_city))).sort((a, b) => a.localeCompare(b));
      const inZone = zoneVal ? matchingUnits.filter((u) => u.zone_town_city === zoneVal) : matchingUnits;
      const adminsMap = new Map<string, string>();
      for (const u of inZone) {
        if (!adminsMap.has(u.administration)) {
          adminsMap.set(u.administration, u.administration_full_name || u.administration);
        }
      }
      const adminsList = Array.from(adminsMap.entries()).sort((a, b) => a[1].localeCompare(b[1]));
      const inAdmin = adminVal ? inZone.filter((u) => u.administration === adminVal) : inZone;

      return { zonesList, adminsList, woredasList: inAdmin };
    },
    [units]
  );

  const createGeo = useMemo(
    () => computeGeoOptions(selectedZone, selectedAdmin, geoSearch),
    [computeGeoOptions, selectedZone, selectedAdmin, geoSearch]
  );

  const editGeo = useMemo(
    () => computeGeoOptions(editZone, editAdmin, editGeoSearch),
    [computeGeoOptions, editZone, editAdmin, editGeoSearch]
  );

  // Filter roles actor is authorized to assign
  const assignableRoles = useMemo(
    () =>
      roles.filter((r) => {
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
      }),
    [roles, currentUser?.roleCode]
  );

  const filteredCreateRoles = useMemo(() => {
    const q = norm(roleSearch);
    if (!q) return assignableRoles;
    return assignableRoles.filter((r) => norm(`${r.name} ${r.code} ${r.description}`).includes(q));
  }, [assignableRoles, roleSearch]);

  const filteredEditRoles = useMemo(() => {
    const q = norm(editRoleSearch);
    if (!q) return assignableRoles;
    return assignableRoles.filter((r) => norm(`${r.name} ${r.code} ${r.description}`).includes(q));
  }, [assignableRoles, editRoleSearch]);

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

  function formatAssignmentText(a: GeoAssignmentRow): string {
    if (a.scope_level === 'NATIONAL') return 'NATIONAL: All Oromia';
    if (a.scope_level === 'REGION') return `REGION: ${a.region_name || 'Oromia'}`;
    if (a.scope_level === 'ZONE') return `ZONE: ${a.zone_town_city || a.zone_name || 'Assigned Zone'}`;
    if (a.scope_level === 'ADMINISTRATION') {
      const z = a.zone_town_city || '';
      const adm = a.administration_full_name || a.administration || '';
      return `ADMINISTRATION: ${adm}${z ? ` (${z})` : ''}`;
    }
    const parts = [a.woreda_name, a.administration_full_name || a.administration, a.zone_town_city || a.zone_name].filter(Boolean);
    return `${a.scope_level}: ${parts.join(' / ') || 'Assigned Unit'}`;
  }

  const filteredUsers = useMemo(() => {
    const q = norm(directorySearch);
    if (!q) return users;
    return users.filter((u) => {
      const assignText = u.assignments.map(formatAssignmentText).join(' ');
      const haystack = norm(
        `${u.full_name} ${u.username} ${u.email} ${u.phone_number || ''} ${u.role_name} ${u.role_code} ${assignText}`
      );
      return haystack.includes(q);
    });
  }, [users, directorySearch]);

  function buildAssignmentPayload(
    lvl: ScopeLevel,
    zoneVal: string,
    adminVal: string,
    unitIdVal: number
  ) {
    if (lvl === 'NATIONAL') return [{ scopeLevel: 'NATIONAL' }];
    if (lvl === 'REGION') return [{ scopeLevel: 'REGION', regionId: 1 }];
    if (lvl === 'ZONE') {
      return [{ scopeLevel: 'ZONE', zoneTownCity: zoneVal }];
    }
    if (lvl === 'ADMINISTRATION') {
      const match = units.find((u) => u.administration === adminVal && (!zoneVal || u.zone_town_city === zoneVal));
      return [
        {
          scopeLevel: 'ADMINISTRATION',
          zoneTownCity: match?.zone_town_city || zoneVal,
          administration: match?.administration || adminVal,
        },
      ];
    }
    const unit = units.find((u) => u.id === unitIdVal);
    return [
      {
        scopeLevel: 'WOREDA',
        administrativeUnitId: unit?.id ?? unitIdVal,
        zoneTownCity: unit?.zone_town_city || zoneVal,
        administration: unit?.administration || adminVal,
      },
    ];
  }

  async function handleCreateUser(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setCreatingInvite(true);
    const assignments = buildAssignmentPayload(scopeLevel, selectedZone, selectedAdmin, selectedUnitId);

    try {
      const res = await apiRequest<{
        id: number;
        invitationStatus: string;
        emailSent: boolean;
        emailError?: string;
        expiresAt: string;
      }>('/users', {
        method: 'POST',
        body: JSON.stringify({
          username: username.trim(),
          email: email.trim(),
          fullName: fullName.trim(),
          phoneNumber: phone.trim() || null,
          roleCode,
          expirationHours,
          assignments,
        }),
      });
      const createdName = username.trim();
      const createdEmail = email.trim();
      setShowCreate(false);
      setUsername('');
      setEmail('');
      setFullName('');
      setPhone('');
      setRoleSearch('');
      setGeoSearch('');
      if (res.emailSent) {
        setMessage(
          `Invitation created and sent to ${createdEmail} for "${createdName}". Account stays inactive until they activate via link (expires ${new Date(res.expiresAt).toLocaleString()}).`
        );
      } else {
        setError(
          `User "${createdName}" created in Pending state, but the email could not be sent (${res.emailError || 'SMTP delivery failed'}). Verify SMTP settings and click "Resend Invite".`
        );
      }
      await loadUsersAndGeo();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create user invitation.');
    } finally {
      setCreatingInvite(false);
    }
  }

  async function handleResendInvitation(u: UserRow) {
    setError(null);
    setMessage(null);
    try {
      const res = await apiRequest<{ emailSent: boolean; emailError?: string; expiresAt: string }>(
        `/users/${u.id}/resend-invitation`,
        { method: 'POST', body: JSON.stringify({ expirationHours: 72 }) }
      );
      if (res.emailSent) {
        setMessage(
          `New invitation sent to ${u.email} (${u.username}). Expires ${new Date(res.expiresAt).toLocaleString()}.`
        );
      } else {
        setError(`Failed to deliver invitation to ${u.email}: ${res.emailError || 'Check SMTP configuration.'}`);
      }
      await loadUsersAndGeo();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to resend invitation.');
    }
  }

  async function handleRevokeInvitation(u: UserRow) {
    setError(null);
    setMessage(null);
    try {
      await apiRequest(`/users/${u.id}/revoke-invitation`, { method: 'POST', body: JSON.stringify({}) });
      setMessage(`Pending invitation revoked for ${u.username} (${u.email}).`);
      await loadUsersAndGeo();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to revoke invitation.');
    }
  }

  async function handleInspectInvitation(u: UserRow) {
    setError(null);
    try {
      const res = await apiRequest<{
        user: { fullName: string; username: string; email: string; roleName: string; invitationStatus: string; activatedAt?: string | null };
        invitations: Array<{
          id: number;
          status: string;
          expires_at: string;
          sent_at: string | null;
          activated_at: string | null;
          revoked_at: string | null;
          attempt_count: number;
          last_error: string | null;
          created_at: string;
        }>;
      }>(`/users/${u.id}/invitation`);
      setInspectingInviteUser(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load invitation details.');
    }
  }

  function openEditModal(u: UserRow) {
    setError(null);
    setMessage(null);
    setEditRoleSearch('');
    setEditGeoSearch('');
    const first = u.assignments[0];
    const rawLevel = String(first?.scope_level || 'WOREDA');
    const initScope: ScopeLevel = (
      ['NATIONAL', 'REGION', 'ZONE', 'ADMINISTRATION', 'WOREDA'].includes(rawLevel) ? rawLevel : 'WOREDA'
    ) as ScopeLevel;

    const unitMatch =
      (first?.administrative_unit_id ? units.find((item) => item.id === Number(first.administrative_unit_id)) : undefined) ||
      units[0];

    const initZone = first?.zone_town_city || unitMatch?.zone_town_city || '';
    const initAdmin =
      first?.administration ||
      units.find((item) => !initZone || item.zone_town_city === initZone)?.administration ||
      '';
    const initUnitId =
      (first?.administrative_unit_id ? Number(first.administrative_unit_id) : 0) ||
      units.find((item) => (!initZone || item.zone_town_city === initZone) && (!initAdmin || item.administration === initAdmin))?.id ||
      0;

    setEditingUser(u);
    setEditRoleCode(u.role_code);
    setEditScopeLevel(initScope);
    setEditZone(initZone);
    setEditAdmin(initAdmin);
    setEditUnitId(initUnitId);
  }

  async function handleSaveRoleAndGeo(e: React.FormEvent) {
    e.preventDefault();
    if (!editingUser) return;
    setSavingEdit(true);
    setError(null);
    setMessage(null);
    try {
      const assignments = buildAssignmentPayload(editScopeLevel, editZone, editAdmin, editUnitId);
      await apiRequest(`/users/${editingUser.id}`, {
        method: 'PUT',
        body: JSON.stringify({ roleCode: editRoleCode, assignments }),
      });
      setMessage(`Updated role and New Oromia assignment for ${editingUser.full_name} (${editingUser.username}).`);
      setEditingUser(null);
      await loadUsersAndGeo();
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
      await loadUsersAndGeo();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to change user status.');
    }
  }

  async function handlePermanentDelete(e: React.FormEvent) {
    e.preventDefault();
    if (!deletingUser) return;
    setDeletingBusy(true);
    setError(null);
    setMessage(null);
    try {
      await apiRequest(`/users/${deletingUser.id}`, {
        method: 'DELETE',
        body: JSON.stringify({ reason: deleteReason.trim() || 'Administrative permanent deletion' }),
      });
      const removedLabel = `${deletingUser.full_name} (${deletingUser.username})`;
      setDeletingUser(null);
      setDeleteReason('');
      setDeleteConfirmUsername('');
      setMessage(`Permanently deleted user account ${removedLabel}. Historical report attribution and audit logs were preserved.`);
      await loadUsersAndGeo();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to permanently delete user.');
    } finally {
      setDeletingBusy(false);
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

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900">User Management &amp; Geographical Access</h2>
          <p className="text-xs text-slate-600 mt-0.5">
            12-role RBAC · New Oromia hierarchy: Region → Zone / Town / City → Administration → Woreda
          </p>
        </div>
        {hasPermission('user:manage') && (
          <button
            type="button"
            onClick={() => {
              const firstUnit = units[0];
              setSelectedZone(firstUnit?.zone_town_city || '');
              setSelectedAdmin(firstUnit?.administration || '');
              setSelectedUnitId(firstUnit?.id || 0);
              setRoleSearch('');
              setGeoSearch('');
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
            One-time password reset token for <span className="font-bold">{resetTokenBanner.username}</span> (expires in 24h):{' '}
            <code className="font-mono bg-white px-2 py-0.5 border border-[#D29441] rounded select-all">{resetTokenBanner.token}</code>
          </div>
          <button type="button" onClick={() => setResetTokenBanner(null)} className="text-[#485EA9] font-bold underline">Dismiss</button>
        </div>
      )}

      {/* Search Users & Assignments */}
      <div className="bg-white border border-slate-200 rounded-lg p-3 flex flex-wrap items-center gap-3 text-xs">
        <div className="relative flex-1 min-w-[240px]">
          <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={directorySearch}
            onChange={(e) => setDirectorySearch(e.target.value)}
            placeholder="Search users by name, username, email, role, zone, administration, or woreda..."
            aria-label="Search users and assignments"
            className="w-full pl-9 pr-8 py-2 border border-slate-300 rounded bg-white focus:outline-none focus:ring-2 focus:ring-[#3A99CF]/40 focus:border-[#3A99CF]"
          />
          {directorySearch && (
            <button
              type="button"
              onClick={() => setDirectorySearch('')}
              aria-label="Clear user search"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
        <span className="text-slate-500 tabular-nums">
          Showing <strong>{filteredUsers.length}</strong> of {users.length} user(s)
        </span>
      </div>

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
                  <th className="py-2.5 px-3">Geographical Assignment (New Oromia)</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-3">Last Login</th>
                  <th className="py-2.5 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredUsers.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-6 px-3 text-center text-slate-500">
                      No users match "{directorySearch}".
                    </td>
                  </tr>
                ) : (
                  filteredUsers.map((u) => {
                    const isProtectedSuperAdmin = u.role_code === 'SUPER_ADMIN' && currentUser?.roleCode !== 'SUPER_ADMIN';
                    const manageable = canActorManageUser(u);
                    const invStatus = u.invitation_status || (u.is_active ? 'ACTIVATED' : 'PENDING');
                    const isActivated = invStatus === 'ACTIVATED';
                    const badgeStyle =
                      invStatus === 'ACTIVATED'
                        ? 'bg-[#3A99CF]/15 text-[#485EA9]'
                        : invStatus === 'SENT' || invStatus === 'PENDING'
                        ? 'bg-[#3A99CF]/10 text-[#3A99CF]'
                        : 'bg-[#D29441]/15 text-[#D29441]';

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
                        <td className="py-2.5 px-3 space-y-0.5">
                          <div className={u.is_active ? 'text-[#3A99CF] font-bold' : 'text-[#D29441] font-bold'}>
                            {u.is_active ? 'Active' : isActivated ? 'Deactivated' : 'Inactive (Pending)'}
                          </div>
                          <div className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-bold ${badgeStyle}`}>
                            {invStatus === 'ACTIVATED'
                              ? 'Activated'
                              : invStatus === 'SENT'
                              ? 'Invitation Sent'
                              : invStatus === 'FAILED'
                              ? 'Email Failed'
                              : invStatus === 'EXPIRED'
                              ? 'Invite Expired'
                              : invStatus === 'REVOKED'
                              ? 'Invite Revoked'
                              : 'Pending Invite'}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 font-mono text-slate-500">{u.last_login_at ? u.last_login_at.slice(0, 19) : 'Never'}</td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap space-x-1">
                          {isProtectedSuperAdmin ? (
                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500">
                              <Lock className="h-3 w-3" />
                              <span>Protected</span>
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
                                  <span>Role &amp; Geo</span>
                                </button>
                                {!isActivated ? (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => handleResendInvitation(u)}
                                      className="inline-flex items-center gap-1 px-2 py-1 border border-[#485EA9] bg-[#485EA9] text-white rounded hover:bg-[#3A99CF] font-bold"
                                    >
                                      <Send className="h-3 w-3" />
                                      <span>Resend</span>
                                    </button>
                                    {invStatus !== 'REVOKED' && (
                                      <button
                                        type="button"
                                        onClick={() => handleRevokeInvitation(u)}
                                        className="inline-flex items-center gap-1 px-2 py-1 border border-[#D29441] text-[#D29441] rounded hover:bg-[#D29441]/10"
                                      >
                                        <Ban className="h-3 w-3" />
                                        <span>Revoke</span>
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => handleInspectInvitation(u)}
                                      className="inline-flex items-center gap-1 px-2 py-1 border border-slate-300 rounded hover:bg-slate-100"
                                    >
                                      <Info className="h-3 w-3" />
                                      <span>Info</span>
                                    </button>
                                  </>
                                ) : (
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
                                      <span>Reset</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => revokeAllSessions(u)}
                                      className="inline-flex items-center gap-1 px-2 py-1 border border-[#D29441] text-[#D29441] rounded hover:bg-[#D29441]/10"
                                    >
                                      <ShieldOff className="h-3 w-3" />
                                      <span>Revoke</span>
                                    </button>
                                  </>
                                )}
                                <button
                                  type="button"
                                  onClick={() => {
                                    setDeletingUser(u);
                                    setDeleteReason('');
                                    setDeleteConfirmUsername('');
                                  }}
                                  className="inline-flex items-center gap-1 px-2 py-1 border border-[#D29441] text-[#D29441] rounded hover:bg-[#D29441] hover:text-white font-bold transition-colors"
                                  title="Permanently delete user account"
                                >
                                  <Trash2 className="h-3 w-3" />
                                  <span>Delete</span>
                                </button>
                              </>
                            )
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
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

      {/* Invite User Modal */}
      {showCreate && (
        <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center p-4 z-50">
          <form onSubmit={handleCreateUser} className="bg-white border border-slate-200 rounded-lg max-w-xl w-full p-5 space-y-3.5 max-h-[90vh] overflow-y-auto">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Invite Campaign User &amp; Assign New Oromia Geography</h3>
              <p className="text-[11px] text-slate-600 mt-0.5">
                An official activation link is emailed so the user sets their own password. Assignments follow Region → Zone / Town / City → Administration → Woreda.
              </p>
            </div>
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
                <label className="block text-xs font-medium text-slate-700 mb-1">Official Email</label>
                <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Phone</label>
                <input type="text" value={phone} onChange={(e) => setPhone(e.target.value)} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-700">Role</label>
                <input
                  type="text"
                  value={roleSearch}
                  onChange={(e) => setRoleSearch(e.target.value)}
                  placeholder="Filter roles..."
                  className="w-full px-2 py-1 text-[11px] border border-slate-200 rounded bg-slate-50"
                />
                <select value={roleCode} onChange={(e) => setRoleCode(e.target.value)} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white">
                  {filteredCreateRoles.map((r) => (
                    <option key={r.code} value={r.code}>{r.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Invitation Expiry (Hours)</label>
                <input
                  type="number"
                  min={1}
                  max={720}
                  required
                  value={expirationHours}
                  onChange={(e) => setExpirationHours(Number(e.target.value || 72))}
                  className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded tabular-nums"
                />
              </div>
            </div>

            <div className="border-t border-slate-200 pt-3 space-y-2.5 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Scope Level</label>
                  <select
                    value={scopeLevel}
                    onChange={(e) => setScopeLevel(e.target.value as ScopeLevel)}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                  >
                    {canAssignNational && <option value="NATIONAL">National / Global</option>}
                    <option value="REGION">Region (Oromia)</option>
                    <option value="ZONE">Zone / Town / City</option>
                    <option value="ADMINISTRATION">Administration</option>
                    <option value="WOREDA">Woreda</option>
                  </select>
                </div>
                {(scopeLevel === 'ZONE' || scopeLevel === 'ADMINISTRATION' || scopeLevel === 'WOREDA') && (
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">Search Places</label>
                    <input
                      type="text"
                      value={geoSearch}
                      onChange={(e) => setGeoSearch(e.target.value)}
                      placeholder="Type zone, admin, or woreda..."
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
                    />
                  </div>
                )}
              </div>

              {(scopeLevel === 'ZONE' || scopeLevel === 'ADMINISTRATION' || scopeLevel === 'WOREDA') && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">Zone / Town / City</label>
                    <select
                      required
                      value={selectedZone}
                      onChange={(e) => {
                        const nz = e.target.value;
                        setSelectedZone(nz);
                        const nextOpts = computeGeoOptions(nz, '', geoSearch);
                        const firstAdm = nextOpts.adminsList[0]?.[0] || '';
                        setSelectedAdmin(firstAdm);
                        const firstW = units.find((u) => u.zone_town_city === nz && (!firstAdm || u.administration === firstAdm));
                        setSelectedUnitId(firstW?.id || 0);
                      }}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                    >
                      <option value="">Select Zone / Town / City...</option>
                      {createGeo.zonesList.map((z) => (
                        <option key={z} value={z}>{z}</option>
                      ))}
                    </select>
                  </div>

                  {(scopeLevel === 'ADMINISTRATION' || scopeLevel === 'WOREDA') && (
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">Administration</label>
                      <select
                        required
                        value={selectedAdmin}
                        onChange={(e) => {
                          const na = e.target.value;
                          setSelectedAdmin(na);
                          const firstW = units.find(
                            (u) => (!selectedZone || u.zone_town_city === selectedZone) && u.administration === na
                          );
                          setSelectedUnitId(firstW?.id || 0);
                        }}
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                      >
                        <option value="">Select Administration...</option>
                        {createGeo.adminsList.map(([code, full]) => (
                          <option key={code} value={code}>{full}</option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
              )}

              {scopeLevel === 'WOREDA' && (
                <div>
                  <label className="block font-medium text-slate-700 mb-1">
                    Woreda ({createGeo.woredasList.length} matching selected parent)
                  </label>
                  <select
                    required
                    value={selectedUnitId}
                    onChange={(e) => setSelectedUnitId(Number(e.target.value))}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                  >
                    <option value={0}>Select Woreda...</option>
                    {createGeo.woredasList.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.woreda_name} ({u.administration_full_name})
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowCreate(false)} className="px-3 py-1.5 text-xs border border-slate-300 rounded">Cancel</button>
              <button
                type="submit"
                disabled={creatingInvite}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs bg-[#485EA9] hover:bg-[#3A99CF] text-white rounded font-bold disabled:opacity-50 transition-colors"
              >
                <Mail className="h-3.5 w-3.5" />
                <span>{creatingInvite ? 'Sending Invitation...' : 'Send User Invitation'}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Change Role & Geographical Assignment Modal */}
      {editingUser && (
        <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center p-4 z-50">
          <form onSubmit={handleSaveRoleAndGeo} className="bg-white border border-slate-200 rounded-lg max-w-xl w-full p-5 space-y-4 text-xs max-h-[90vh] overflow-y-auto">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Change Role &amp; New Oromia Assignment</h3>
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
              <div className="space-y-1">
                <label className="block font-medium text-slate-700">New Role</label>
                <input
                  type="text"
                  value={editRoleSearch}
                  onChange={(e) => setEditRoleSearch(e.target.value)}
                  placeholder="Filter roles..."
                  className="w-full px-2 py-1 text-[11px] border border-slate-200 rounded bg-slate-50"
                />
                <select
                  value={editRoleCode}
                  onChange={(e) => setEditRoleCode(e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white font-medium"
                >
                  {filteredEditRoles.map((r) => (
                    <option key={r.code} value={r.code}>{r.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">New Scope Level</label>
                <select
                  value={editScopeLevel}
                  onChange={(e) => setEditScopeLevel(e.target.value as ScopeLevel)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                >
                  {canAssignNational && <option value="NATIONAL">National / Global</option>}
                  <option value="REGION">Region (Oromia)</option>
                  <option value="ZONE">Zone / Town / City</option>
                  <option value="ADMINISTRATION">Administration</option>
                  <option value="WOREDA">Woreda</option>
                </select>
              </div>
            </div>

            {(editScopeLevel === 'ZONE' || editScopeLevel === 'ADMINISTRATION' || editScopeLevel === 'WOREDA') && (
              <div className="space-y-2.5">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Search Places</label>
                  <input
                    type="text"
                    value={editGeoSearch}
                    onChange={(e) => setEditGeoSearch(e.target.value)}
                    placeholder="Type partial zone, administration, or woreda name..."
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">Zone / Town / City</label>
                    <select
                      required
                      value={editZone}
                      onChange={(e) => {
                        const nz = e.target.value;
                        setEditZone(nz);
                        const nextOpts = computeGeoOptions(nz, '', editGeoSearch);
                        const firstAdm = nextOpts.adminsList[0]?.[0] || '';
                        setEditAdmin(firstAdm);
                        const firstW = units.find((u) => u.zone_town_city === nz && (!firstAdm || u.administration === firstAdm));
                        setEditUnitId(firstW?.id || 0);
                      }}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                    >
                      <option value="">Select Zone / Town / City...</option>
                      {editGeo.zonesList.map((z) => <option key={z} value={z}>{z}</option>)}
                    </select>
                  </div>
                  {(editScopeLevel === 'ADMINISTRATION' || editScopeLevel === 'WOREDA') && (
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">Administration</label>
                      <select
                        required
                        value={editAdmin}
                        onChange={(e) => {
                          const na = e.target.value;
                          setEditAdmin(na);
                          const firstW = units.find((u) => (!editZone || u.zone_town_city === editZone) && u.administration === na);
                          setEditUnitId(firstW?.id || 0);
                        }}
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                      >
                        <option value="">Select Administration...</option>
                        {editGeo.adminsList.map(([code, full]) => <option key={code} value={code}>{full}</option>)}
                      </select>
                    </div>
                  )}
                </div>
                {editScopeLevel === 'WOREDA' && (
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">
                      Woreda ({editGeo.woredasList.length} matching selected parent)
                    </label>
                    <select
                      required
                      value={editUnitId}
                      onChange={(e) => setEditUnitId(Number(e.target.value))}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                    >
                      <option value={0}>Select Woreda...</option>
                      {editGeo.woredasList.map((u) => (
                        <option key={u.id} value={u.id}>{u.woreda_name} ({u.administration_full_name})</option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setEditingUser(null)} className="px-3 py-1.5 border border-slate-300 rounded">
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingEdit || (editScopeLevel === 'WOREDA' && !editUnitId)}
                className="px-3.5 py-1.5 bg-[#485EA9] hover:bg-[#3A99CF] text-white rounded font-bold disabled:opacity-40 transition-colors"
              >
                {savingEdit ? 'Saving Changes...' : 'Save Role & Geographical Assignment'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Permanent Delete User Confirmation Modal */}
      {deletingUser && (
        <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center p-4 z-50">
          <form onSubmit={handlePermanentDelete} className="bg-white border border-[#D29441] rounded-lg max-w-md w-full p-5 space-y-4 text-xs">
            <div className="flex items-start gap-2.5">
              <Trash2 className="h-5 w-5 text-[#D29441] shrink-0 mt-0.5" />
              <div>
                <h3 className="text-sm font-bold text-slate-900">Permanently Delete User Account</h3>
                <p className="text-slate-600 mt-1">
                  You are about to permanently remove <strong>{deletingUser.full_name}</strong> (<span className="font-mono">{deletingUser.username}</span>). Sessions, tokens, and geographical assignments will be revoked immediately. Historical report attribution and audit logs are preserved.
                </p>
              </div>
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Deletion Reason (logged in audit trail)</label>
              <input
                type="text"
                required
                value={deleteReason}
                onChange={(e) => setDeleteReason(e.target.value)}
                placeholder="e.g. Account transferred / created in error"
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">
                Type <code className="font-mono font-bold text-[#D29441]">{deletingUser.username}</code> to confirm permanent deletion
              </label>
              <input
                type="text"
                required
                value={deleteConfirmUsername}
                onChange={(e) => setDeleteConfirmUsername(e.target.value)}
                placeholder={deletingUser.username}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded font-mono"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeletingUser(null)}
                className="px-3 py-1.5 border border-slate-300 rounded"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={deletingBusy || deleteConfirmUsername.trim() !== deletingUser.username || !deleteReason.trim()}
                className="px-3.5 py-1.5 bg-[#D29441] text-white font-bold rounded disabled:opacity-40"
              >
                {deletingBusy ? 'Deleting...' : 'Permanently Delete User'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Invitation Details & History Modal */}
      {inspectingInviteUser && (
        <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center p-4 z-50">
          <div className="bg-white border border-slate-200 rounded-lg max-w-lg w-full p-5 space-y-4 text-xs">
            <div className="flex items-start justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Invitation &amp; Activation Details</h3>
                <p className="text-slate-600 mt-0.5">
                  {inspectingInviteUser.user.fullName} ({inspectingInviteUser.user.username}) · {inspectingInviteUser.user.email}
                </p>
              </div>
              <span className="px-2 py-0.5 rounded bg-slate-100 font-bold text-[#485EA9]">
                {inspectingInviteUser.user.invitationStatus}
              </span>
            </div>
            <div className="space-y-2 max-h-64 overflow-y-auto">
              {inspectingInviteUser.invitations.length === 0 ? (
                <div className="text-slate-500">No invitation records recorded.</div>
              ) : (
                inspectingInviteUser.invitations.map((inv) => (
                  <div key={inv.id} className="p-3 bg-[#F5F7FA] border border-slate-200 rounded space-y-1">
                    <div className="flex items-center justify-between font-bold">
                      <span>Attempt #{inv.attempt_count}</span>
                      <span className={inv.status === 'FAILED' || inv.status === 'EXPIRED' ? 'text-[#D29441]' : 'text-[#485EA9]'}>
                        {inv.status}
                      </span>
                    </div>
                    <div className="text-slate-600">Created: {new Date(inv.created_at).toLocaleString()}</div>
                    <div className="text-slate-600">Expires: {new Date(inv.expires_at).toLocaleString()}</div>
                    {inv.sent_at && <div className="text-slate-600">Sent: {new Date(inv.sent_at).toLocaleString()}</div>}
                    {inv.revoked_at && <div className="text-[#D29441]">Revoked: {new Date(inv.revoked_at).toLocaleString()}</div>}
                    {inv.last_error && <div className="text-[#D29441] font-medium">Delivery Error: {inv.last_error}</div>}
                  </div>
                ))
              )}
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setInspectingInviteUser(null)}
                className="px-3.5 py-1.5 border border-slate-300 rounded font-medium"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
