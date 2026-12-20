import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Building2,
  CheckCircle2,
  LogOut,
  PauseCircle,
  Search,
  Shield,
  Users,
  FileText,
} from 'lucide-react';
import { BrandMark } from '../../components/BrandMark';
import { apiFetch } from '../../lib/api';
import { useAuthStore } from '../../stores/authStore';

interface PlatformTenant {
  id: string;
  slug: string;
  shop_name: string;
  owner_name: string;
  owner_mobile: string | null;
  owner_email: string | null;
  plan: string;
  status: 'ACTIVE' | 'TRIAL' | 'SUSPENDED';
  trial_ends_at: string | null;
  created_at: string;
  user_count: number;
  invoice_count: number;
  party_count: number;
  firm_name: string | null;
  gstin: string | null;
  state: string | null;
}

const STATUS_BADGE: Record<PlatformTenant['status'], string> = {
  ACTIVE: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  TRIAL: 'bg-amber-50 text-amber-800 border-amber-200',
  SUSPENDED: 'bg-red-50 text-red-700 border-red-200',
};

export function PlatformTenantsPage() {
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const [search, setSearch] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ['platform', 'tenants'],
    queryFn: () => apiFetch<{ tenants: PlatformTenant[] }>('/api/platform/tenants'),
  });

  const statusMut = useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'ACTIVE' | 'SUSPENDED' }) =>
      apiFetch(`/api/platform/tenants/${id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      }),
    onSuccess: () => {
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: ['platform', 'tenants'] });
    },
    onError: (err) => {
      setActionError(err instanceof Error ? err.message : 'Unable to update tenant status');
    },
  });

  const tenants = data?.tenants ?? [];
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return tenants;
    return tenants.filter(
      (t) =>
        t.shop_name.toLowerCase().includes(q) ||
        t.owner_name.toLowerCase().includes(q) ||
        (t.gstin ?? '').toLowerCase().includes(q) ||
        (t.state ?? '').toLowerCase().includes(q)
    );
  }, [tenants, search]);

  const activeCount = tenants.filter((t) => t.status === 'ACTIVE').length;
  const trialCount = tenants.filter((t) => t.status === 'TRIAL').length;
  const suspendedCount = tenants.filter((t) => t.status === 'SUSPENDED').length;

  return (
    <div className="min-h-screen bg-[#F8F9FB] text-slate-900">
      <header className="sticky top-0 z-30 h-16 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <BrandMark size="md" showFallbackTitle />
          <span className="hidden sm:inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-semibold text-[#1E3A5F]">
            <Shield className="h-3.5 w-3.5" />
            Platform Owner
          </span>
        </div>
        <div className="flex items-center gap-3">
          <span className="hidden sm:inline text-xs font-medium text-slate-600">
            {user?.full_name || user?.username}
          </span>
          <button
            type="button"
            onClick={() => void logout()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign Out
          </button>
        </div>
      </header>

      <main className="max-w-6xl mx-auto p-4 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h1 className="font-display text-2xl font-bold text-slate-900">
              Wholesaler Workspaces
            </h1>
            <p className="text-sm text-slate-600">
              Manage active cloth wholesalers, trials, and tenant access across the platform.
            </p>
          </div>
          <div className="relative w-full sm:w-72">
            <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search shop, owner, GSTIN..."
              className="w-full h-10 pl-9 pr-3 rounded-xl border border-slate-300 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]/20 focus:border-[#1E3A5F]"
            />
          </div>
        </div>

        {/* Summary KPIs */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
          <div className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs border-l-[3px] border-l-[#1E3A5F]">
            <p className="text-xs font-medium text-slate-500">Total Shops</p>
            <p className="font-display text-2xl font-bold text-slate-900 tabular-nums mt-1">
              {isLoading ? '—' : tenants.length}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs border-l-[3px] border-l-emerald-500">
            <p className="text-xs font-medium text-slate-500">Active</p>
            <p className="font-display text-2xl font-bold text-emerald-700 tabular-nums mt-1">
              {isLoading ? '—' : activeCount}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs border-l-[3px] border-l-amber-500">
            <p className="text-xs font-medium text-slate-500">Free Trial</p>
            <p className="font-display text-2xl font-bold text-amber-700 tabular-nums mt-1">
              {isLoading ? '—' : trialCount}
            </p>
          </div>
          <div className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs border-l-[3px] border-l-red-500">
            <p className="text-xs font-medium text-slate-500">Suspended</p>
            <p className="font-display text-2xl font-bold text-red-700 tabular-nums mt-1">
              {isLoading ? '—' : suspendedCount}
            </p>
          </div>
        </div>

        {actionError && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700">
            {actionError}
          </div>
        )}

        <div className="rounded-2xl border border-slate-200/80 bg-white shadow-xs overflow-hidden">
          {isLoading ? (
            <div className="p-6 space-y-3">
              {[1, 2, 3, 4].map((i) => (
                <div key={i} className="h-12 rounded-xl bg-slate-100 animate-pulse" />
              ))}
            </div>
          ) : filtered.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              No wholesaler workspaces match your filter.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50/90 border-b border-slate-200 text-xs font-semibold text-slate-500 uppercase tracking-wider">
                  <tr>
                    <th className="text-left px-4 py-3">Shop &amp; GST</th>
                    <th className="text-left px-4 py-3">Owner</th>
                    <th className="text-right px-4 py-3">Staff</th>
                    <th className="text-right px-4 py-3">Invoices</th>
                    <th className="text-left px-4 py-3">Plan &amp; Status</th>
                    <th className="text-left px-4 py-3">Created</th>
                    <th className="text-right px-4 py-3">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filtered.map((t) => (
                    <tr key={t.id} className="hover:bg-slate-50/60">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2.5">
                          <span className="h-8 w-8 rounded-lg bg-indigo-50 text-[#1E3A5F] flex items-center justify-center shrink-0">
                            <Building2 className="h-4 w-4" />
                          </span>
                          <div>
                            <p className="font-semibold text-slate-900">{t.firm_name || t.shop_name}</p>
                            <p className="text-xs text-slate-500 font-mono">
                              {t.gstin || 'No GSTIN'} {t.state ? `• ${t.state}` : ''}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <p className="font-medium text-slate-800">{t.owner_name}</p>
                        <p className="text-xs text-slate-500 tabular-nums">
                          {t.owner_mobile || t.owner_email || '—'}
                        </p>
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-slate-700">
                        <span className="inline-flex items-center gap-1">
                          <Users className="h-3.5 w-3.5 text-slate-400" />
                          {t.user_count}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-slate-700">
                        <span className="inline-flex items-center gap-1">
                          <FileText className="h-3.5 w-3.5 text-slate-400" />
                          {t.invoice_count}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${STATUS_BADGE[t.status]}`}
                        >
                          {t.status}
                        </span>
                        <span className="block text-[11px] text-slate-400 mt-0.5">{t.plan}</span>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-500 tabular-nums">
                        {new Date(t.created_at).toLocaleDateString('en-IN')}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {t.status === 'SUSPENDED' ? (
                          <button
                            type="button"
                            disabled={statusMut.isPending}
                            onClick={() => statusMut.mutate({ id: t.id, status: 'ACTIVE' })}
                            className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white transition-colors"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            Activate
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={statusMut.isPending}
                            onClick={() => statusMut.mutate({ id: t.id, status: 'SUSPENDED' })}
                            className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 px-3 py-1.5 text-xs font-semibold text-red-700 transition-colors"
                          >
                            <PauseCircle className="h-3.5 w-3.5" />
                            Suspend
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
      </main>
    </div>
  );
}
