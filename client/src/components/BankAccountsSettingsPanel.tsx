import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  CheckCircle2,
  Edit3,
  Landmark,
  Plus,
  Power,
  Star,
  X,
} from 'lucide-react';
import { useBackClose } from '../hooks/useBackClose';
import { ApiError, apiFetch } from '../lib/api';
import { fmtInr } from '../lib/invoiceSummary';

export interface BankAccountDto {
  id: string;
  bank_name: string;
  account_holder_name: string;
  account_number: string;
  ifsc_code: string;
  branch_name: string;
  account_type: 'CURRENT' | 'SAVINGS' | 'CC_OD';
  opening_balance: number;
  current_balance?: number;
  receipts_in?: number;
  supplier_payments_out?: number;
  expenses_out?: number;
  last4: string;
  label: string;
  is_default: boolean;
  is_active: boolean;
}

const ACCOUNT_TYPES = [
  { value: 'CURRENT', label: 'Current Account' },
  { value: 'SAVINGS', label: 'Savings Account' },
  { value: 'CC_OD', label: 'CC / Overdraft (CC/OD)' },
] as const;

function maskAccountNo(num: string): string {
  const clean = (num || '').trim();
  if (clean.length <= 4) return clean;
  return `••••${clean.slice(-4)}`;
}

export function BankAccountsSettingsPanel() {
  const queryClient = useQueryClient();
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<BankAccountDto | null>(null);
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [bankName, setBankName] = useState('');
  const [holderName, setHolderName] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [ifscCode, setIfscCode] = useState('');
  const [branchName, setBranchName] = useState('');
  const [accountType, setAccountType] = useState<'CURRENT' | 'SAVINGS' | 'CC_OD'>('CURRENT');
  const [openingBalance, setOpeningBalance] = useState('0');
  const [isDefault, setIsDefault] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useBackClose(modalOpen, () => setModalOpen(false));

  const query = useQuery({
    queryKey: ['bank-accounts', 'settings'],
    queryFn: () =>
      apiFetch<{ bank_accounts: BankAccountDto[] }>(
        '/api/bank-accounts?includeBalances=true&includeInactive=true'
      ),
  });

  const invalidateBanks = () => {
    void queryClient.invalidateQueries({ queryKey: ['bank-accounts'] });
    void queryClient.invalidateQueries({ queryKey: ['accounting-overview'] });
  };

  const openCreate = () => {
    setEditing(null);
    setBankName('');
    setHolderName('');
    setAccountNumber('');
    setIfscCode('');
    setBranchName('');
    setAccountType('CURRENT');
    setOpeningBalance('0');
    setIsDefault((query.data?.bank_accounts.filter((b) => b.is_active).length ?? 0) === 0);
    setFormError(null);
    setModalOpen(true);
  };

  const openEdit = (b: BankAccountDto) => {
    setEditing(b);
    setBankName(b.bank_name);
    setHolderName(b.account_holder_name || '');
    setAccountNumber(b.account_number);
    setIfscCode(b.ifsc_code || '');
    setBranchName(b.branch_name || '');
    setAccountType(b.account_type || 'CURRENT');
    setOpeningBalance(String(b.opening_balance ?? 0));
    setIsDefault(b.is_default);
    setFormError(null);
    setModalOpen(true);
  };

  const saveMutation = useMutation({
    mutationFn: () => {
      const payload = {
        bank_name: bankName.trim(),
        account_holder_name: holderName.trim(),
        account_number: accountNumber.trim(),
        ifsc_code: ifscCode.trim().toUpperCase(),
        branch_name: branchName.trim(),
        account_type: accountType,
        opening_balance: Number(openingBalance) || 0,
        is_default: isDefault,
      };
      if (editing) {
        return apiFetch(`/api/bank-accounts/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      }
      return apiFetch('/api/bank-accounts', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },
    onSuccess: () => {
      invalidateBanks();
      setModalOpen(false);
      setBanner({
        type: 'ok',
        text: editing ? 'Bank account updated.' : 'Bank account added.',
      });
    },
    onError: (err) => {
      setFormError(err instanceof ApiError ? err.message : 'Failed to save bank account');
    },
  });

  const toggleActiveMutation = useMutation({
    mutationFn: (b: BankAccountDto) =>
      b.is_active
        ? apiFetch<{ mode: 'deactivated' | 'deleted' }>(`/api/bank-accounts/${b.id}`, {
            method: 'DELETE',
          })
        : apiFetch(`/api/bank-accounts/${b.id}`, {
            method: 'PATCH',
            body: JSON.stringify({ is_active: true }),
          }),
    onSuccess: () => {
      invalidateBanks();
      setBanner({ type: 'ok', text: 'Bank account status updated.' });
    },
    onError: (err) => {
      setBanner({
        type: 'err',
        text: err instanceof ApiError ? err.message : 'Could not update bank account',
      });
    },
  });

  const setDefaultMutation = useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/api/bank-accounts/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_default: true }),
      }),
    onSuccess: () => {
      invalidateBanks();
      setBanner({ type: 'ok', text: 'Default bank account updated.' });
    },
  });

  const accounts = query.data?.bank_accounts ?? [];

  return (
    <section className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-xs space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-indigo-50 text-[#1E3A5F] flex items-center justify-center shrink-0">
            <Landmark className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-bold text-slate-900">Bank Accounts</h2>
            <p className="text-xs text-slate-500">
              Manage multiple shop bank accounts for retailer receipts, factory payments, expenses &amp; Bank Book reports
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#C2410C] hover:bg-[#9A3412] text-white text-xs font-semibold transition-colors"
        >
          <Plus className="w-4 h-4" />
          Add Bank Account
        </button>
      </div>

      {banner && (
        <div
          className={`flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl border text-xs font-medium ${
            banner.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          <div className="flex items-center gap-2">
            {banner.type === 'ok' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span>{banner.text}</span>
          </div>
          <button type="button" onClick={() => setBanner(null)} aria-label="Dismiss">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {query.isLoading ? (
        <div className="text-xs text-slate-500 py-6 text-center">Loading bank accounts...</div>
      ) : accounts.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center space-y-2">
          <Landmark className="w-7 h-7 text-slate-400 mx-auto" />
          <p className="text-sm font-semibold text-slate-800">No bank accounts added yet</p>
          <p className="text-xs text-slate-500">
            Add your Current, Savings, or CC/OD accounts to track individual bank balances and Bank Books.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto border border-slate-200 rounded-xl">
          <table className="w-full text-left text-xs sm:text-sm min-w-[780px]">
            <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wide text-slate-500">
              <tr>
                <th className="py-2.5 px-3.5">Bank &amp; Account</th>
                <th className="py-2.5 px-3">IFSC / Branch</th>
                <th className="py-2.5 px-3">Type</th>
                <th className="py-2.5 px-3 text-right">Opening Balance</th>
                <th className="py-2.5 px-3 text-right">Current Balance</th>
                <th className="py-2.5 px-3.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {accounts.map((b) => (
                <tr key={b.id} className={!b.is_active ? 'bg-slate-50 opacity-65' : 'hover:bg-slate-50/60'}>
                  <td className="py-3 px-3.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-bold text-slate-900">{b.bank_name}</span>
                      {b.is_default && (
                        <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-indigo-50 text-[#1E3A5F] border border-indigo-200 text-[10px] font-bold">
                          <Star className="w-2.5 h-2.5 fill-current" />
                          Default
                        </span>
                      )}
                      {!b.is_active && (
                        <span className="px-1.5 py-0.5 rounded-full bg-slate-200 text-slate-700 text-[10px] font-bold">
                          Inactive
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-slate-500 font-mono mt-0.5">
                      {maskAccountNo(b.account_number)}
                      {b.account_holder_name ? ` • ${b.account_holder_name}` : ''}
                    </div>
                  </td>
                  <td className="py-3 px-3 text-xs text-slate-600">
                    <div className="font-mono font-semibold text-slate-800">{b.ifsc_code || '—'}</div>
                    <div>{b.branch_name || '—'}</div>
                  </td>
                  <td className="py-3 px-3 text-xs">
                    <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-semibold">
                      {b.account_type === 'CC_OD'
                        ? 'CC/OD'
                        : b.account_type === 'SAVINGS'
                          ? 'Savings'
                          : 'Current'}
                    </span>
                  </td>
                  <td className="py-3 px-3 text-right tabular-nums text-slate-700">
                    {fmtInr(b.opening_balance)}
                  </td>
                  <td className="py-3 px-3 text-right tabular-nums font-bold text-[#1E3A5F]">
                    {fmtInr(b.current_balance ?? b.opening_balance)}
                  </td>
                  <td className="py-3 px-3.5 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-1.5">
                      {b.is_active && !b.is_default && (
                        <button
                          type="button"
                          onClick={() => setDefaultMutation.mutate(b.id)}
                          className="px-2 py-1 rounded-lg border border-indigo-200 bg-indigo-50/70 hover:bg-indigo-100 text-[#1E3A5F] text-[11px] font-semibold"
                        >
                          Set Default
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => openEdit(b)}
                        className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700"
                        title="Edit bank account"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleActiveMutation.mutate(b)}
                        className={`p-1.5 rounded-lg border ${
                          b.is_active
                            ? 'border-rose-200 text-rose-700 hover:bg-rose-50'
                            : 'border-emerald-200 text-emerald-700 hover:bg-emerald-50'
                        }`}
                        title={b.is_active ? 'Deactivate / delete' : 'Reactivate'}
                      >
                        <Power className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {modalOpen && (
        <div
          className="fixed inset-0 z-[70] bg-slate-900/55 flex items-center justify-center p-3"
          onClick={() => setModalOpen(false)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="bg-white rounded-2xl shadow-2xl w-full max-w-lg max-h-[90dvh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 bg-[#1E3A5F] text-white flex items-center justify-between rounded-t-2xl">
              <h3 className="font-bold text-sm">
                {editing ? 'Edit Bank Account' : 'Add Bank Account'}
              </h3>
              <button type="button" onClick={() => setModalOpen(false)} className="p-1 rounded hover:bg-white/15">
                <X className="w-4 h-4" />
              </button>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                setFormError(null);
                saveMutation.mutate();
              }}
              className="p-5 space-y-3 text-sm"
            >
              {formError && (
                <div className="rounded-xl bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700 font-medium">
                  {formError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Bank Name *</label>
                  <input
                    required
                    value={bankName}
                    onChange={(e) => setBankName(e.target.value)}
                    placeholder="e.g. HDFC Bank"
                    className="w-full h-10 px-3 border border-slate-300 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Account Type</label>
                  <select
                    value={accountType}
                    onChange={(e) => setAccountType(e.target.value as 'CURRENT' | 'SAVINGS' | 'CC_OD')}
                    className="w-full h-10 px-3 border border-slate-300 rounded-xl bg-white"
                  >
                    {ACCOUNT_TYPES.map((t) => (
                      <option key={t.value} value={t.value}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Account Number *</label>
                  <input
                    required
                    value={accountNumber}
                    onChange={(e) => setAccountNumber(e.target.value)}
                    placeholder="e.g. 50200012344512"
                    className="w-full h-10 px-3 border border-slate-300 rounded-xl font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">IFSC Code</label>
                  <input
                    maxLength={11}
                    value={ifscCode}
                    onChange={(e) => setIfscCode(e.target.value.toUpperCase())}
                    placeholder="e.g. HDFC0001234"
                    className="w-full h-10 px-3 border border-slate-300 rounded-xl font-mono uppercase"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Account Holder Name</label>
                  <input
                    value={holderName}
                    onChange={(e) => setHolderName(e.target.value)}
                    placeholder="Firm / Owner Name"
                    className="w-full h-10 px-3 border border-slate-300 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Branch Name</label>
                  <input
                    value={branchName}
                    onChange={(e) => setBranchName(e.target.value)}
                    placeholder="e.g. Laxmi Road, Pune"
                    className="w-full h-10 px-3 border border-slate-300 rounded-xl"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Opening Balance (₹)</label>
                <input
                  type="number"
                  step="0.01"
                  value={openingBalance}
                  onChange={(e) => setOpeningBalance(e.target.value)}
                  className="w-full h-10 px-3 border border-slate-300 rounded-xl tabular-nums"
                />
              </div>

              <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700">
                <input
                  type="checkbox"
                  checked={isDefault}
                  onChange={(e) => setIsDefault(e.target.checked)}
                />
                Set as default bank account for receipts, factory payments &amp; expenses
              </label>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 rounded-xl border border-slate-300 text-xs font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saveMutation.isPending}
                  className="px-4 py-2 rounded-xl bg-[#C2410C] hover:bg-[#9A3412] text-white text-xs font-bold disabled:opacity-50"
                >
                  {saveMutation.isPending ? 'Saving...' : editing ? 'Update Account' : 'Save Bank Account'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
}
