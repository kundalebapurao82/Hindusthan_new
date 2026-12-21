import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Building2,
  Edit2,
  KeyRound,
  Plus,
  Search,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { ApiError, apiFetch } from '../../lib/api';
import { INDIAN_STATES } from '../../lib/indianStates';
import { useBackClose } from '../../hooks/useBackClose';
import { CustomSelect } from '../../components/ui/CustomSelect';
import { PageHeader } from '../../components/ui/PageHeader';
import { TableRowsSkeleton } from '../../components/ui/Skeleton';
import type { PartyDto } from '../../types/auth';
import { ROLE_LABELS, type UserRole } from '../../lib/constants';
import { usePermission } from '../../lib/permissions';

type StaffRole = 'WORKER' | 'ADMIN';

function RoleBadge({ role }: { role: UserRole }) {
  const tone =
    role === 'SUPER_ADMIN'
      ? 'bg-navy text-white'
      : role === 'ADMIN'
        ? 'bg-indigo-100 text-indigo-800'
        : 'bg-slate-200 text-slate-800';
  return (
    <span className={`inline-block px-2 py-0.5 rounded text-[11px] font-semibold ${tone}`}>
      {ROLE_LABELS[role] ?? role}
    </span>
  );
}

interface ManagedUserDto {
  id: string;
  username: string;
  role: UserRole;
  mobile: string | null;
  profile_completed: boolean;
  is_active: boolean;
  created_at: string;
  worker_profile: {
    full_name: string;
    mobile: string;
    email: string;
    address: string;
  } | null;
}

interface PartyFormState {
  id?: string;
  firm_name: string;
  owner_name: string;
  mobile: string;
  email: string;
  gstin: string;
  bill_address: string;
  ship_address: string;
  city: string;
  state: string;
  opening_balance: string;
  opening_balance_type: 'DR' | 'CR';
  credit_days: string;
  shop_id_opt: string;
  is_active: boolean;
}

const EMPTY_PARTY_FORM: PartyFormState = {
  firm_name: '',
  owner_name: '',
  mobile: '',
  email: '',
  gstin: '',
  bill_address: '',
  ship_address: '',
  city: '',
  state: 'Maharashtra',
  opening_balance: '0',
  opening_balance_type: 'DR',
  credit_days: '30',
  shop_id_opt: '',
  is_active: true,
};

export function AdminAccountsPage() {
  const queryClient = useQueryClient();
  const canManageParties = usePermission('parties.manage');
  const canManageWorkers = usePermission('workers.manage');
  const canManageAdmins = usePermission('admins.manage');
  const canManageStaff = canManageWorkers || canManageAdmins;
  const [tabChoice, setActiveTab] = useState<'PARTIES' | 'STAFF'>('PARTIES');
  // Tabs follow permissions (Super Admin can hand parts of this page to other roles)
  const activeTab: 'PARTIES' | 'STAFF' =
    tabChoice === 'PARTIES' && !canManageParties ? 'STAFF' : tabChoice === 'STAFF' && !canManageStaff ? 'PARTIES' : tabChoice;
  const roleOptions: Array<{ value: StaffRole; label: string }> = [
    ...(canManageWorkers ? [{ value: 'WORKER' as const, label: 'Worker (shop staff)' }] : []),
    ...(canManageAdmins ? [{ value: 'ADMIN' as const, label: 'Admin (shop co-owner / manager)' }] : []),
  ];
  const [newRole, setNewRole] = useState<StaffRole>(canManageWorkers ? 'WORKER' : 'ADMIN');

  // --- Parties State ---
  const [partySearch, setPartySearch] = useState('');
  const [partyModalOpen, setPartyModalOpen] = useState(false);
  const [partyForm, setPartyForm] = useState<PartyFormState>(EMPTY_PARTY_FORM);
  const [sameAsBill, setSameAsBill] = useState(true);
  const [partyError, setPartyError] = useState<string | null>(null);
  const [partySuccess, setPartySuccess] = useState<string | null>(null);
  const [deletePartyTarget, setDeletePartyTarget] = useState<PartyDto | null>(null);
  const [deletePartyError, setDeletePartyError] = useState<string | null>(null);

  // --- Staff Accounts State ---
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [resetTarget, setResetTarget] = useState<{ id: string; username: string } | null>(
    null
  );
  const [newPassword, setNewPassword] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; username: string } | null>(
    null
  );
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useBackClose(partyModalOpen, () => {
    setPartyModalOpen(false);
    setPartyError(null);
  });

  useBackClose(Boolean(deletePartyTarget), () => {
    setDeletePartyTarget(null);
    setDeletePartyError(null);
  });

  useBackClose(Boolean(resetTarget), () => {
    setResetTarget(null);
    setNewPassword('');
  });

  useBackClose(Boolean(deleteTarget), () => {
    setDeleteTarget(null);
    setDeleteError(null);
  });

  // --- Parties Queries & Mutations ---
  const partiesQuery = useQuery({
    queryKey: ['admin-parties', partySearch],
    enabled: canManageParties,
    queryFn: () =>
      apiFetch<{ parties: PartyDto[] }>(
        `/api/admin/parties?includeInactive=true${
          partySearch.trim() ? `&search=${encodeURIComponent(partySearch.trim())}` : ''
        }`
      ),
  });

  const savePartyMutation = useMutation({
    mutationFn: () => {
      const payload = {
        firm_name: partyForm.firm_name.trim(),
        owner_name: partyForm.owner_name.trim(),
        mobile: partyForm.mobile.trim(),
        email: partyForm.email.trim(),
        gstin: partyForm.gstin.trim().toUpperCase(),
        bill_address: partyForm.bill_address.trim(),
        ship_address: (sameAsBill ? partyForm.bill_address : partyForm.ship_address).trim(),
        city: partyForm.city.trim(),
        state: partyForm.state.trim(),
        opening_balance: Number(partyForm.opening_balance) || 0,
        opening_balance_type: partyForm.opening_balance_type,
        credit_days: Number(partyForm.credit_days) || 30,
        shop_id_opt: partyForm.shop_id_opt.trim(),
        is_active: partyForm.is_active,
      };
      if (partyForm.id) {
        return apiFetch<{ party: PartyDto }>(`/api/admin/parties/${partyForm.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      }
      return apiFetch<{ party: PartyDto }>('/api/admin/parties', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },
    onSuccess: (res) => {
      setPartyError(null);
      setPartySuccess(
        partyForm.id
          ? `Party "${res.party.firm_name}" updated.`
          : `Party "${res.party.firm_name}" added.`
      );
      setPartyModalOpen(false);
      setPartyForm(EMPTY_PARTY_FORM);
      void queryClient.invalidateQueries({ queryKey: ['admin-parties'] });
      void queryClient.invalidateQueries({ queryKey: ['parties'] });
    },
    onError: (err) => {
      setPartyError(err instanceof ApiError ? err.message : 'Unable to save party');
    },
  });

  const togglePartyStatusMutation = useMutation({
    mutationFn: (p: PartyDto) =>
      apiFetch<{ party: PartyDto }>(`/api/admin/parties/${p.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          firm_name: p.firm_name,
          owner_name: p.owner_name,
          mobile: p.mobile,
          email: p.email ?? '',
          gstin: p.gstin ?? '',
          bill_address: p.bill_address,
          ship_address: p.ship_address,
          state: p.state,
          shop_id_opt: p.shop_id_opt ?? '',
          is_active: !p.is_active,
        }),
      }),
    onSuccess: (res) => {
      setPartyError(null);
      setPartySuccess(
        `Party "${res.party.firm_name}" ${res.party.is_active ? 'activated' : 'deactivated'}.`
      );
      void queryClient.invalidateQueries({ queryKey: ['admin-parties'] });
      void queryClient.invalidateQueries({ queryKey: ['parties'] });
    },
    onError: (err) => {
      setPartyError(err instanceof ApiError ? err.message : 'Unable to update party status');
    },
  });

  const deletePartyMutation = useMutation({
    mutationFn: (id: string) =>
      apiFetch<{ message: string; deleted_id: string }>(`/api/admin/parties/${id}`, {
        method: 'DELETE',
      }),
    onSuccess: (res) => {
      setDeletePartyError(null);
      setPartySuccess(res.message);
      setDeletePartyTarget(null);
      void queryClient.invalidateQueries({ queryKey: ['admin-parties'] });
      void queryClient.invalidateQueries({ queryKey: ['parties'] });
    },
    onError: (err) => {
      setDeletePartyError(err instanceof ApiError ? err.message : 'Failed to delete party');
    },
  });

  // --- Staff Queries & Mutations ---
  const { data: usersData, isLoading: usersLoading } = useQuery({
    queryKey: ['admin-users'],
    enabled: canManageStaff,
    queryFn: () => apiFetch<{ users: ManagedUserDto[] }>('/api/admin/users'),
  });

  const createMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ user: ManagedUserDto }>('/api/admin/users', {
        method: 'POST',
        body: JSON.stringify({ username: username.trim(), password, role: newRole }),
      }),
    onSuccess: (res) => {
      setErrorMsg(null);
      setSuccessMsg(
        `Created ${ROLE_LABELS[res.user.role] ?? res.user.role} account "${res.user.username}". Share the credentials directly with your staff member.`
      );
      setUsername('');
      setPassword('');
      void queryClient.invalidateQueries({ queryKey: ['admin-users'] });
    },
    onError: (err) => {
      setSuccessMsg(null);
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to create staff account');
    },
  });

  const toggleStatusMutation = useMutation({
    mutationFn: ({ id, is_active }: { id: string; is_active: boolean }) =>
      apiFetch(`/api/admin/users/${id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active }),
      }),
    onSuccess: (_res, vars) => {
      setErrorMsg(null);
      setSuccessMsg(
        vars.is_active ? 'Staff account activated.' : 'Staff account deactivated.'
      );
      void queryClient.invalidateQueries({ queryKey: ['admin-users'] });
    },
    onError: (err) => {
      setSuccessMsg(null);
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to update account status');
    },
  });

  const changeRoleMutation = useMutation({
    mutationFn: ({ id, role }: { id: string; role: StaffRole }) =>
      apiFetch<{ user: ManagedUserDto }>(`/api/admin/users/${id}/role`, {
        method: 'PATCH',
        body: JSON.stringify({ role }),
      }),
    onSuccess: (res) => {
      setErrorMsg(null);
      setSuccessMsg(
        `${res.user.username} is now ${ROLE_LABELS[res.user.role] ?? res.user.role}. Their open sessions were signed out.`
      );
      void queryClient.invalidateQueries({ queryKey: ['admin-users'] });
    },
    onError: (err) => {
      setSuccessMsg(null);
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to change role');
    },
  });

  const resetPasswordMutation = useMutation({
    mutationFn: () => {
      if (!resetTarget) return Promise.resolve();
      return apiFetch(`/api/admin/users/${resetTarget.id}/reset-password`, {
        method: 'PATCH',
        body: JSON.stringify({ newPassword }),
      });
    },
    onSuccess: () => {
      setErrorMsg(null);
      setSuccessMsg(`Password updated for ${resetTarget?.username}.`);
      setResetTarget(null);
      setNewPassword('');
    },
    onError: (err) => {
      setSuccessMsg(null);
      setErrorMsg(err instanceof ApiError ? err.message : 'Password reset failed');
    },
  });

  const deleteAccountMutation = useMutation({
    mutationFn: (id: string) =>
      apiFetch<{ message: string; deleted_id: string }>(`/api/admin/users/${id}`, {
        method: 'DELETE',
      }),
    onSuccess: (res) => {
      setErrorMsg(null);
      setDeleteError(null);
      setSuccessMsg(res.message);
      setDeleteTarget(null);
      void queryClient.invalidateQueries({ queryKey: ['admin-users'] });
    },
    onError: (err) => {
      setDeleteError(err instanceof ApiError ? err.message : 'Failed to delete account');
    },
  });

  const openCreateParty = () => {
    setPartyError(null);
    setPartyForm(EMPTY_PARTY_FORM);
    setSameAsBill(true);
    setPartyModalOpen(true);
  };

  const openEditParty = (p: PartyDto) => {
    setPartyError(null);
    setPartyForm({
      id: p.id,
      firm_name: p.firm_name,
      owner_name: p.owner_name,
      mobile: p.mobile,
      email: p.email ?? '',
      gstin: p.gstin ?? '',
      bill_address: p.bill_address,
      ship_address: p.ship_address,
      city: p.city ?? '',
      state: p.state,
      opening_balance: String(p.opening_balance ?? 0),
      opening_balance_type: p.opening_balance_type ?? 'DR',
      credit_days: String(p.credit_days ?? 30),
      shop_id_opt: p.shop_id_opt ?? '',
      is_active: p.is_active,
    });
    setSameAsBill(p.bill_address === p.ship_address);
    setPartyModalOpen(true);
  };

  const parties = partiesQuery.data?.parties ?? [];

  return (
    <div className="space-y-5">
      <PageHeader
        icon={Users}
        title="Accounts & Parties"
        subtitle="Manage retailer parties with GSTINs and provision counter staff accounts"
      />

      {/* Top Tabs */}
      <div className="bg-white border border-slate-200/80 rounded-2xl p-2 shadow-xs flex flex-wrap gap-2">
        {canManageParties && (
        <button
          type="button"
          onClick={() => setActiveTab('PARTIES')}
          className={`flex-1 sm:flex-none inline-flex items-center justify-center gap-2 px-4 py-2.5 min-h-[42px] rounded-xl text-xs sm:text-sm font-bold transition-colors cursor-pointer ${
            activeTab === 'PARTIES'
              ? 'bg-[#1E3A5F] text-white shadow-xs'
              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
          }`}
        >
          <Building2 className="w-4 h-4 shrink-0" />
          Parties (Retailers)
          {partiesQuery.isLoading ? (
            <span className="h-4 w-6 rounded-full bg-slate-200/80 animate-pulse" />
          ) : (
            <span
              className={`px-1.5 py-0.5 rounded-full text-[11px] font-bold tabular-nums ${
                activeTab === 'PARTIES'
                  ? 'bg-white/20 text-white'
                  : 'bg-slate-100 text-slate-700'
              }`}
            >
              {parties.length}
            </span>
          )}
        </button>
        )}

        {canManageStaff && (
        <button
          type="button"
          onClick={() => setActiveTab('STAFF')}
          className={`flex-1 sm:flex-none inline-flex items-center justify-center gap-2 px-4 py-2.5 min-h-[42px] rounded-xl text-xs sm:text-sm font-bold transition-colors cursor-pointer ${
            activeTab === 'STAFF'
              ? 'bg-[#1E3A5F] text-white shadow-xs'
              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
          }`}
        >
          <Users className="w-4 h-4 shrink-0" />
          Staff Accounts
          {!usersData ? (
            <span className="h-4 w-6 rounded-full bg-slate-200/80 animate-pulse" />
          ) : (
            <span
              className={`px-1.5 py-0.5 rounded-full text-[11px] font-bold tabular-nums ${
                activeTab === 'STAFF'
                  ? 'bg-white/20 text-white'
                  : 'bg-slate-100 text-slate-700'
              }`}
            >
              {usersData.users.length}
            </span>
          )}
        </button>
        )}
      </div>

      {/* TAB 1: PARTIES (RETAILERS MASTER DIRECTORY) */}
      {activeTab === 'PARTIES' && canManageParties && (
        <section className="bg-white border border-slate-200/80 rounded-2xl shadow-xs p-4 sm:p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <h2 className="font-display text-lg font-bold text-slate-900 flex items-center gap-2">
                <Building2 className="w-5 h-5 text-[#C2410C]" />
                Parties (Retailers) Directory
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Buyer profiles used for Create Order, GST Tax Invoices (CGST+SGST vs. IGST), and Party-Wise Reports.
              </p>
            </div>

            <button
              type="button"
              onClick={openCreateParty}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 min-h-[42px] rounded-xl bg-[#C2410C] hover:bg-[#9A3412] text-white text-xs sm:text-sm font-semibold shadow-xs transition-colors cursor-pointer shrink-0"
            >
              <Plus className="w-4 h-4" />
              + Add Party
            </button>
          </div>

          {partySuccess && (
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 text-sm text-emerald-800">
              {partySuccess}
            </div>
          )}

          <div className="relative w-full">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={partySearch}
              onChange={(e) => setPartySearch(e.target.value)}
              placeholder="Search party name, owner, mobile, GSTIN, state..."
              className="w-full h-10 pl-10 pr-3 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]/20 focus:border-[#1E3A5F]"
            />
          </div>

          {partiesQuery.isLoading ? (
            <TableRowsSkeleton rows={6} cols={6} />
          ) : parties.length === 0 ? (
            <div className="py-10 text-center text-sm text-slate-500">
              No parties registered yet. Click &ldquo;+ Add Party&rdquo; to add your first buyer.
            </div>
          ) : (
            <>
              {/* Mobile Cards (< md) */}
              <div className="md:hidden space-y-3">
                {parties.map((p) => (
                  <div
                    key={p.id}
                    className="border border-slate-200 rounded-xl p-3.5 bg-white space-y-2 shadow-xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-bold text-navy text-sm truncate">{p.firm_name}</div>
                        <div className="text-xs text-slate-600">{p.owner_name}</div>
                      </div>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[11px] font-semibold shrink-0 ${
                          p.is_active
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-red-100 text-red-700'
                        }`}
                      >
                        {p.is_active ? 'Active' : 'Inactive'}
                      </span>
                    </div>

                    <div className="text-xs text-slate-700 space-y-0.5 border-t border-slate-100 pt-2">
                      <div>
                        State: <span className="font-semibold text-navy">{p.state}</span> • Mobile:{' '}
                        <span className="font-mono">{p.mobile}</span>
                      </div>
                      <div>
                        GSTIN:{' '}
                        <span className="font-mono">
                          {p.gstin ? p.gstin : 'Unregistered'}
                        </span>
                      </div>
                      <div className="text-slate-500 break-words">Bill To: {p.bill_address}</div>
                      <div className="text-slate-500">
                        Orders: <strong>{p.orders_count ?? 0}</strong>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-2 pt-2 border-t border-slate-100">
                      <button
                        type="button"
                        onClick={() => openEditParty(p)}
                        className="flex-1 min-h-[38px] inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold hover:bg-slate-100"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => togglePartyStatusMutation.mutate(p)}
                        className={`flex-1 min-h-[38px] px-2.5 py-1.5 rounded-lg text-xs font-semibold ${
                          p.is_active
                            ? 'bg-amber-50 text-amberB2B border border-amber-200 hover:bg-amber-100'
                            : 'bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100'
                        }`}
                      >
                        {p.is_active ? 'Deactivate' : 'Activate'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setDeletePartyError(null);
                          setDeletePartyTarget(p);
                        }}
                        className="min-h-[38px] inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg border border-red-200 text-red-700 hover:bg-red-50 text-xs font-semibold"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Desktop Table (>= md) */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-100 text-slate-700 text-xs">
                    <tr>
                      <th className="text-left px-3 py-2.5">Firm &amp; Owner</th>
                      <th className="text-left px-3 py-2.5">Contact &amp; GSTIN</th>
                      <th className="text-left px-3 py-2.5">Address</th>
                      <th className="text-center px-3 py-2.5">Orders</th>
                      <th className="text-center px-3 py-2.5">Status</th>
                      <th className="text-right px-3 py-2.5">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {parties.map((p) => (
                      <tr key={p.id} className="align-top hover:bg-slate-50">
                        <td className="px-3 py-3">
                          <div className="font-bold text-navy">{p.firm_name}</div>
                          <div className="text-xs text-slate-600">{p.owner_name}</div>
                        </td>
                        <td className="px-3 py-3 text-xs text-slate-700 space-y-0.5">
                          <div>
                            {p.mobile} • <span className="font-semibold">{p.state}</span>
                          </div>
                          <div className="font-mono text-slate-600">
                            {p.gstin || 'Unregistered'}
                          </div>
                          {p.email && <div className="text-slate-500">{p.email}</div>}
                        </td>
                        <td className="px-3 py-3 text-xs text-slate-600 max-w-xs space-y-0.5">
                          <div>Bill: {p.bill_address}</div>
                          {p.ship_address !== p.bill_address && (
                            <div className="text-slate-500">Ship: {p.ship_address}</div>
                          )}
                        </td>
                        <td className="px-3 py-3 text-center text-xs font-bold text-navy tabular-nums">
                          {p.orders_count ?? 0}
                        </td>
                        <td className="px-3 py-3 text-center">
                          <span
                            className={`px-2 py-0.5 rounded-full text-xs font-semibold ${
                              p.is_active
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-red-100 text-red-700'
                            }`}
                          >
                            {p.is_active ? 'Active' : 'Inactive'}
                          </span>
                        </td>
                        <td className="px-3 py-3 text-right space-x-2 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => openEditParty(p)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 text-xs font-medium hover:bg-slate-100"
                          >
                            <Edit2 className="w-3 h-3" />
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => togglePartyStatusMutation.mutate(p)}
                            className={`px-2.5 py-1 rounded text-xs font-semibold ${
                              p.is_active
                                ? 'bg-amber-50 text-amberB2B border border-amber-200 hover:bg-amber-100'
                                : 'bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100'
                            }`}
                          >
                            {p.is_active ? 'Deactivate' : 'Activate'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setDeletePartyError(null);
                              setDeletePartyTarget(p);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-red-200 bg-white text-red-700 hover:bg-red-50 text-xs font-semibold"
                          >
                            <Trash2 className="w-3 h-3" />
                            Delete
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>
      )}

      {/* TAB 2: STAFF ACCOUNTS (WORKERS) */}
      {activeTab === 'STAFF' && canManageStaff && (
        <div className="space-y-6">
          <section className="bg-white border border-slate-200 rounded-xl shadow-sm p-4 sm:p-6">
            <div className="flex items-center gap-2 mb-4">
              <UserPlus className="w-5 h-5 text-amberB2B" />
              <h2 className="text-lg font-bold text-navy">Create Staff Account</h2>
            </div>

            {errorMsg && (
              <div className="mb-4 rounded-lg bg-red-50 border border-red-200 px-3.5 py-2.5 text-sm text-red-700">
                {errorMsg}
              </div>
            )}
            {successMsg && (
              <div className="mb-4 rounded-lg bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 text-sm text-emerald-800">
                {successMsg}
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                createMutation.mutate();
              }}
              className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end"
            >
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Username *
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. suresh_staff"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Initial Password *
                </label>
                <input
                  type="text"
                  required
                  minLength={6}
                  placeholder="Min 6 characters"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Role *</label>
                <CustomSelect
                  label="Account Role"
                  value={newRole}
                  onChange={(val) => setNewRole(val as StaffRole)}
                  options={roleOptions}
                />
              </div>

              <button
                type="submit"
                disabled={createMutation.isPending}
                className="py-2 px-4 min-h-[40px] rounded-lg bg-navy hover:bg-navy-light text-white text-sm font-semibold"
              >
                {createMutation.isPending ? 'Creating...' : 'Create Account'}
              </button>
            </form>
          </section>

          <section className="bg-white border border-slate-200 rounded-xl shadow-sm p-4 sm:p-6">
            <h2 className="text-lg font-bold text-navy mb-4">Staff Accounts</h2>

            {usersLoading ? (
              <div className="py-8 text-center text-sm text-slate-500">Loading staff accounts...</div>
            ) : !usersData?.users.length ? (
              <div className="py-8 text-center text-sm text-slate-500">
                No staff accounts yet.
              </div>
            ) : (
              <>
                <div className="md:hidden space-y-3">
                  {usersData.users.map((u) => (
                    <div
                      key={u.id}
                      className="border border-slate-200 rounded-xl p-3.5 bg-white space-y-2.5 shadow-xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-bold text-navy text-sm truncate">{u.username}</div>
                          <div className="flex flex-wrap items-center gap-1.5 mt-1">
                            <RoleBadge role={u.role} />
                            <span
                              className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                                u.profile_completed
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-amber-100 text-amber-800'
                              }`}
                            >
                              {u.profile_completed ? 'Onboarded' : 'Pending Onboarding'}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                                u.is_active
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-red-100 text-red-700'
                              }`}
                            >
                              {u.is_active ? 'Active' : 'Deactivated'}
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="text-xs text-slate-700 space-y-0.5 border-t border-slate-100 pt-2">
                        {u.worker_profile ? (
                          <>
                            <div className="font-semibold text-navy">{u.worker_profile.full_name}</div>
                            <div className="break-all">
                              {u.worker_profile.mobile} • {u.worker_profile.email}
                            </div>
                            <div className="text-slate-500">{u.worker_profile.address}</div>
                          </>
                        ) : (
                          <span className="text-slate-400 italic">
                            Awaiting first-login registration
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap gap-2 pt-1 border-t border-slate-100">
                        <button
                          type="button"
                          onClick={() => setResetTarget({ id: u.id, username: u.username })}
                          className="flex-1 min-h-[38px] inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold hover:bg-slate-100"
                        >
                          <KeyRound className="w-3.5 h-3.5" />
                          Reset Password
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            toggleStatusMutation.mutate({ id: u.id, is_active: !u.is_active })
                          }
                          className={`flex-1 min-h-[38px] px-2.5 py-1.5 rounded-lg text-xs font-semibold ${
                            u.is_active
                              ? 'bg-red-50 text-red-700 border border-red-200 hover:bg-red-100'
                              : 'bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100'
                          }`}
                        >
                          {u.is_active ? 'Deactivate' : 'Activate'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setDeleteError(null);
                            setDeleteTarget({ id: u.id, username: u.username });
                          }}
                          className="min-h-[38px] inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg border border-red-200 bg-white text-red-700 hover:bg-red-50 text-xs font-semibold"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-100 text-slate-700 text-xs">
                      <tr>
                        <th className="text-left px-3 py-2.5">Username</th>
                        <th className="text-left px-3 py-2.5">Registration Details</th>
                        <th className="text-center px-3 py-2.5">Onboarding</th>
                        <th className="text-center px-3 py-2.5">Status</th>
                        <th className="text-right px-3 py-2.5">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {usersData.users.map((u) => (
                        <tr key={u.id} className="align-top hover:bg-slate-50">
                          <td className="px-3 py-3">
                            <div className="font-bold text-navy">{u.username}</div>
                            <div className="mt-1">
                              {canManageAdmins ? (
                                <select
                                  aria-label={`Role for ${u.username}`}
                                  value={u.role}
                                  disabled={changeRoleMutation.isPending}
                                  onChange={(e) => {
                                    const next = e.target.value as StaffRole;
                                    if (
                                      next !== u.role &&
                                      window.confirm(
                                        `Change ${u.username} to ${ROLE_LABELS[next]}? They will be signed out and get that role's access.`
                                      )
                                    ) {
                                      changeRoleMutation.mutate({ id: u.id, role: next });
                                    }
                                  }}
                                  className="px-1.5 py-0.5 text-xs border border-slate-300 rounded bg-white"
                                >
                                  <option value="WORKER">Worker</option>
                                  <option value="ADMIN">Admin</option>
                                  <option value="SUPER_ADMIN">Super Admin</option>
                                </select>
                              ) : (
                                <RoleBadge role={u.role} />
                              )}
                            </div>
                          </td>
                          <td className="px-3 py-3 text-xs text-slate-700 space-y-0.5">
                            {u.worker_profile ? (
                              <>
                                <div className="font-semibold text-navy">
                                  {u.worker_profile.full_name}
                                </div>
                                <div>
                                  Mobile: {u.worker_profile.mobile} • {u.worker_profile.email}
                                </div>
                                <div className="text-slate-500">{u.worker_profile.address}</div>
                              </>
                            ) : (
                              <span className="text-slate-400 italic">
                                Awaiting first-login registration
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-3 text-center">
                            <span
                              className={`px-2 py-0.5 rounded-full text-xs font-semibold ${
                                u.profile_completed
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-amber-100 text-amber-800'
                              }`}
                            >
                              {u.profile_completed ? 'Completed' : 'Pending'}
                            </span>
                          </td>
                          <td className="px-3 py-3 text-center">
                            <span
                              className={`px-2 py-0.5 rounded-full text-xs font-semibold ${
                                u.is_active
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-red-100 text-red-700'
                              }`}
                            >
                              {u.is_active ? 'Active' : 'Deactivated'}
                            </span>
                          </td>
                          <td className="px-3 py-3 text-right space-x-2 whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => setResetTarget({ id: u.id, username: u.username })}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 text-xs font-medium hover:bg-slate-100"
                            >
                              <KeyRound className="w-3 h-3" />
                              Reset Password
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                toggleStatusMutation.mutate({ id: u.id, is_active: !u.is_active })
                              }
                              className={`px-2.5 py-1 rounded text-xs font-semibold ${
                                u.is_active
                                  ? 'bg-red-50 text-red-700 border border-red-200 hover:bg-red-100'
                                  : 'bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100'
                              }`}
                            >
                              {u.is_active ? 'Deactivate' : 'Activate'}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setDeleteError(null);
                                setDeleteTarget({ id: u.id, username: u.username });
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-red-200 bg-white text-red-700 hover:bg-red-50 text-xs font-semibold"
                            >
                              <Trash2 className="w-3 h-3" />
                              Delete
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>
        </div>
      )}

      {/* Add / Edit Party Modal (2-child single scroll) */}
      {partyModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-2 sm:p-4"
          onClick={() => setPartyModalOpen(false)}
        >
          <div
            className="flex flex-col w-full max-w-lg max-h-[92dvh] bg-white rounded-xl shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="shrink-0 flex items-center justify-between px-4 py-3 sm:px-5 bg-navy text-white">
              <h3 className="text-sm sm:text-base font-bold">
                {partyForm.id ? 'Edit Party (Retailer)' : 'Add New Party (Retailer)'}
              </h3>
              <button
                type="button"
                onClick={() => setPartyModalOpen(false)}
                className="p-1.5 rounded-lg hover:bg-white/15"
                aria-label="Close party modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                setPartyError(null);
                savePartyMutation.mutate();
              }}
              className="flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5 space-y-3.5 text-sm"
            >
              {partyError && (
                <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700 font-medium">
                  {partyError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Firm / Shop Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={partyForm.firm_name}
                    onChange={(e) => setPartyForm({ ...partyForm, firm_name: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Owner Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={partyForm.owner_name}
                    onChange={(e) => setPartyForm({ ...partyForm, owner_name: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Mobile Number *
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="10-digit Indian mobile"
                    value={partyForm.mobile}
                    onChange={(e) => setPartyForm({ ...partyForm, mobile: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    State * (determines CGST+SGST vs IGST)
                  </label>
                  <CustomSelect
                    label="State"
                    value={partyForm.state}
                    onChange={(val) => setPartyForm({ ...partyForm, state: val })}
                    searchable
                    options={INDIAN_STATES.map((st) => ({ value: st, label: st }))}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    GSTIN (Optional)
                  </label>
                  <input
                    type="text"
                    placeholder="15-char GSTIN or leave blank"
                    value={partyForm.gstin}
                    onChange={(e) =>
                      setPartyForm({ ...partyForm, gstin: e.target.value.toUpperCase() })
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Email (Optional)
                  </label>
                  <input
                    type="email"
                    value={partyForm.email}
                    onChange={(e) => setPartyForm({ ...partyForm, email: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    City (Optional)
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. Kolhapur"
                    value={partyForm.city}
                    onChange={(e) => setPartyForm({ ...partyForm, city: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Opening Balance (₹)
                  </label>
                  <div className="flex gap-1.5">
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      value={partyForm.opening_balance}
                      onChange={(e) =>
                        setPartyForm({ ...partyForm, opening_balance: e.target.value })
                      }
                      className="w-full px-2.5 py-2 border border-slate-300 rounded-lg tabular-nums"
                    />
                    <select
                      aria-label="Opening Balance Type"
                      value={partyForm.opening_balance_type}
                      onChange={(e) =>
                        setPartyForm({
                          ...partyForm,
                          opening_balance_type: e.target.value as 'DR' | 'CR',
                        })
                      }
                      className="px-2 py-2 border border-slate-300 rounded-lg bg-white text-xs font-semibold"
                    >
                      <option value="DR">Dr</option>
                      <option value="CR">Cr</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Credit Days
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={3650}
                    value={partyForm.credit_days}
                    onChange={(e) => setPartyForm({ ...partyForm, credit_days: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg tabular-nums"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Billing Address *
                </label>
                <textarea
                  rows={2}
                  required
                  value={partyForm.bill_address}
                  onChange={(e) => setPartyForm({ ...partyForm, bill_address: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs font-semibold text-slate-700">
                    Shipping Address *
                  </label>
                  <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={sameAsBill}
                      onChange={(e) => setSameAsBill(e.target.checked)}
                    />
                    Same as Billing Address
                  </label>
                </div>
                <textarea
                  rows={2}
                  required={!sameAsBill}
                  disabled={sameAsBill}
                  value={sameAsBill ? partyForm.bill_address : partyForm.ship_address}
                  onChange={(e) => setPartyForm({ ...partyForm, ship_address: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg disabled:bg-slate-100"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setPartyModalOpen(false)}
                  className="px-3.5 py-2 rounded-lg border border-slate-300 text-xs font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savePartyMutation.isPending}
                  className="px-4 py-2 rounded-lg bg-navy hover:bg-navy-light text-white text-xs font-bold disabled:opacity-60"
                >
                  {savePartyMutation.isPending
                    ? 'Saving...'
                    : partyForm.id
                      ? 'Save Changes'
                      : 'Add Party'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Party Confirmation */}
      {deletePartyTarget && (
        <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-xl max-w-sm w-full p-5 shadow-lg space-y-3">
            <div>
              <h3 className="font-bold text-navy">Delete Party?</h3>
              <p className="text-xs text-slate-600 mt-1">
                Permanently delete{' '}
                <strong className="text-navy">{deletePartyTarget.firm_name}</strong>? Parties with
                existing orders or tax invoices cannot be deleted — deactivate them instead.
              </p>
            </div>
            {deletePartyError && (
              <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700">
                {deletePartyError}
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setDeletePartyTarget(null);
                  setDeletePartyError(null);
                }}
                className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletePartyMutation.isPending}
                onClick={() => deletePartyMutation.mutate(deletePartyTarget.id)}
                className="px-4 py-1.5 text-xs font-semibold rounded-lg bg-red-600 hover:bg-red-700 text-white disabled:opacity-60"
              >
                {deletePartyMutation.isPending ? 'Deleting...' : 'Delete Party'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Staff Reset Password Modal */}
      {resetTarget && (
        <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-xl max-w-sm w-full p-5 shadow-lg">
            <h3 className="font-bold text-navy">Reset Password for {resetTarget.username}</h3>
            <p className="text-xs text-slate-600 mt-1">Revokes active sessions immediately.</p>
            <input
              type="text"
              minLength={6}
              placeholder="New temporary password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="mt-3 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setResetTarget(null);
                  setNewPassword('');
                }}
                className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => resetPasswordMutation.mutate()}
                className="px-4 py-1.5 text-xs font-semibold rounded-lg bg-navy text-white"
              >
                Update Password
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Staff Delete Confirmation */}
      {deleteTarget && (
        <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-xl max-w-sm w-full p-5 shadow-lg space-y-3">
            <div>
              <h3 className="font-bold text-navy">Delete Staff Account?</h3>
              <p className="text-xs text-slate-600 mt-1">
                Permanently delete <strong className="text-navy">{deleteTarget.username}</strong>{' '}
                and their profile? Accounts with processed orders or activity logs cannot be deleted
                — deactivate them instead.
              </p>
            </div>

            {deleteError && (
              <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700">
                {deleteError}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={deleteAccountMutation.isPending}
                onClick={() => {
                  setDeleteTarget(null);
                  setDeleteError(null);
                }}
                className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleteAccountMutation.isPending}
                onClick={() => deleteAccountMutation.mutate(deleteTarget.id)}
                className="inline-flex items-center gap-1 px-4 py-1.5 text-xs font-semibold rounded-lg bg-red-600 hover:bg-red-700 text-white disabled:opacity-60"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {deleteAccountMutation.isPending ? 'Deleting...' : 'Delete Account'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
