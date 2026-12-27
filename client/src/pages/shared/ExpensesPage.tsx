import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Receipt, Trash2, X } from 'lucide-react';
import { CustomDatePicker } from '../../components/ui/CustomDatePicker';
import { SearchAutocomplete } from '../../components/ui/SearchAutocomplete';
import { CustomSelect } from '../../components/ui/CustomSelect';
import { PageHeader } from '../../components/ui/PageHeader';
import { TableRowsSkeleton } from '../../components/ui/Skeleton';
import { useBackClose } from '../../hooks/useBackClose';
import { ApiError, apiFetch } from '../../lib/api';
import { fmtInr } from '../../lib/invoiceSummary';
import { usePermission } from '../../lib/permissions';
import { useAuthStore } from '../../stores/authStore';

interface BankAccountOption {
  id: string;
  bank_name: string;
  account_number: string;
  branch_name: string;
  is_default: boolean;
}

interface ExpenseDto {
  id: string;
  voucher_no: string;
  expense_date: string;
  category: string;
  vendor_name: string | null;
  vendor_gstin: string | null;
  payment_mode: string;
  bank_account_id?: string | null;
  bank_account?: {
    id: string;
    bank_name: string;
    account_number: string;
    branch_name: string;
    label: string;
  } | null;
  taxable_amount: number;
  gst_pct: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  total_amount: number;
  itc_eligible: boolean;
  notes: string | null;
}

const CATEGORIES = [
  { value: 'FREIGHT', label: 'Freight / Transport' },
  { value: 'RENT', label: 'Shop / Godown Rent' },
  { value: 'SALARY', label: 'Staff Salary' },
  { value: 'ELECTRICITY', label: 'Light Bill / Electricity' },
  { value: 'VEHICLE', label: 'Vehicle / Fuel' },
  { value: 'PACKING', label: 'Packing Material' },
  { value: 'OFFICE', label: 'Office Expenses' },
  { value: 'OTHER', label: 'Other' },
] as const;

type CategoryValue = (typeof CATEGORIES)[number]['value'];

const categoryLabel = (cat: string) =>
  CATEGORIES.find((c) => c.value === cat)?.label ?? cat;

const todayYmd = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);

export function ExpensesPage() {
  const canManage = usePermission('expenses.manage');
  const user = useAuthStore((s) => s.user);
  const isAdmin = user?.role === 'ADMIN' || user?.role === 'SUPER_ADMIN';
  const queryClient = useQueryClient();

  const [q, setQ] = useState('');
  const [catFilter, setCatFilter] = useState('');
  const [modalOpen, setModalOpen] = useState(false);

  const [expenseDate, setExpenseDate] = useState(todayYmd());
  const [category, setCategory] = useState<CategoryValue>('FREIGHT');
  const [vendorName, setVendorName] = useState('');
  const [vendorGstin, setVendorGstin] = useState('');
  const [paymentMode, setPaymentMode] = useState<'CASH' | 'BANK' | 'UPI' | 'CHEQUE'>('CASH');
  const [bankAccountId, setBankAccountId] = useState('');
  const [taxableAmount, setTaxableAmount] = useState('');
  const [gstPct, setGstPct] = useState('0');
  const [supplyType, setSupplyType] = useState<'INTRA' | 'INTER'>('INTRA');
  const [itcEligible, setItcEligible] = useState(false);
  const [notes, setNotes] = useState('');
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useBackClose(modalOpen, () => setModalOpen(false));

  const qs = new URLSearchParams();
  if (q.trim()) qs.set('q', q.trim());
  if (catFilter) qs.set('category', catFilter);

  const listQuery = useQuery({
    queryKey: ['expenses', qs.toString()],
    queryFn: () => apiFetch<{ expenses: ExpenseDto[] }>(`/api/expenses?${qs.toString()}`),
  });

  const bankAccountsQuery = useQuery({
    queryKey: ['bank-accounts', 'active'],
    queryFn: () => apiFetch<{ bank_accounts: BankAccountOption[] }>('/api/bank-accounts'),
  });
  const bankAccounts = bankAccountsQuery.data?.bank_accounts ?? [];
  const defaultBankId = useMemo(
    () => bankAccounts.find((b) => b.is_default)?.id ?? bankAccounts[0]?.id ?? '',
    [bankAccounts]
  );

  useEffect(() => {
    if (modalOpen && paymentMode !== 'CASH' && !bankAccountId && defaultBankId) {
      setBankAccountId(defaultBankId);
    }
  }, [modalOpen, paymentMode, bankAccountId, defaultBankId]);

  const createMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/expenses', {
        method: 'POST',
        body: JSON.stringify({
          expense_date: expenseDate,
          category,
          vendor_name: vendorName.trim() || null,
          vendor_gstin: vendorGstin.trim().toUpperCase() || null,
          payment_mode: paymentMode,
          bank_account_id: paymentMode === 'CASH' ? null : bankAccountId || null,
          taxable_amount: Number(taxableAmount),
          gst_pct: Number(gstPct) || 0,
          supply_type: supplyType,
          itc_eligible: itcEligible,
          notes: notes.trim() || null,
        }),
      }),
    onSuccess: () => {
      setMsg({ type: 'ok', text: 'Expense voucher recorded.' });
      setModalOpen(false);
      setVendorName('');
      setVendorGstin('');
      setTaxableAmount('');
      setNotes('');
      void queryClient.invalidateQueries({ queryKey: ['expenses'] });
      void queryClient.invalidateQueries({ queryKey: ['bank-accounts'] });
      void queryClient.invalidateQueries({ queryKey: ['accounting-overview'] });
      void queryClient.invalidateQueries({ queryKey: ['accounting-preview'] });
    },
    onError: (err) => setMsg({ type: 'err', text: err instanceof ApiError ? err.message : 'Failed to save expense' }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/expenses/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setMsg({ type: 'ok', text: 'Expense deleted.' });
      void queryClient.invalidateQueries({ queryKey: ['expenses'] });
      void queryClient.invalidateQueries({ queryKey: ['bank-accounts'] });
      void queryClient.invalidateQueries({ queryKey: ['accounting-overview'] });
      void queryClient.invalidateQueries({ queryKey: ['accounting-preview'] });
    },
  });

  const expenses = listQuery.data?.expenses ?? [];
  const totalExpenses = expenses.reduce((s, e) => s + e.total_amount, 0);
  const totalItc = expenses
    .filter((e) => e.itc_eligible)
    .reduce((s, e) => s + e.cgst_amount + e.sgst_amount + e.igst_amount, 0);

  return (
    <div className="space-y-5">
      <PageHeader
        icon={Receipt}
        title="Business & GST Expenses"
        subtitle="Track shop rent, freight, salaries, light bill, vehicle/fuel, packing & eligible GST input expenses"
        actions={
          canManage ? (
            <button
              type="button"
              onClick={() => {
                setMsg(null);
                setBankAccountId(defaultBankId);
                setModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#C2410C] hover:bg-[#9A3412] text-white text-xs sm:text-sm font-semibold shadow-xs"
            >
              <Plus className="w-4 h-4" />
              Add Expense
            </button>
          ) : undefined
        }
      />

      {msg && (
        <div
          className={`rounded-xl px-4 py-2.5 text-xs font-medium border ${
            msg.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          {msg.text}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="lg:col-span-2 bg-white border border-slate-200/80 rounded-2xl p-4 shadow-xs flex flex-col sm:flex-row gap-3">
          <SearchAutocomplete
            value={q}
            onChange={setQ}
            options={expenses
              .flatMap((e) => [
                { value: e.voucher_no, label: e.voucher_no, sublabel: e.vendor_name || categoryLabel(e.category), badge: 'Voucher' },
                ...(e.vendor_name ? [{ value: e.vendor_name, label: e.vendor_name, sublabel: categoryLabel(e.category) }] : []),
                { value: e.category, label: categoryLabel(e.category), sublabel: 'Category' },
              ])
              .filter((item, idx, arr) => arr.findIndex((x) => x.value === item.value) === idx)}
            placeholder="Search voucher no, vendor, notes..."
            className="flex-1"
          />
          <div className="w-full sm:w-44">
            <CustomSelect
              label="Category"
              value={catFilter}
              onChange={setCatFilter}
              options={[
                { value: '', label: 'All Categories' },
                ...CATEGORIES.map((c) => ({ value: c.value, label: c.label })),
              ]}
            />
          </div>
        </div>
        <div className="bg-rose-50/70 border border-rose-200 border-l-4 border-l-rose-600 rounded-2xl p-4 shadow-xs">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-rose-800">Total Expenses</p>
          <p className="mt-1 text-xl font-extrabold text-slate-900 tabular-nums">{fmtInr(totalExpenses)}</p>
        </div>
        <div className="bg-indigo-50/70 border border-indigo-200 border-l-4 border-l-[#1E3A5F] rounded-2xl p-4 shadow-xs">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-[#1E3A5F]">Eligible ITC</p>
          <p className="mt-1 text-xl font-extrabold text-slate-900 tabular-nums">{fmtInr(totalItc)}</p>
        </div>
      </div>

      <section className="bg-white border border-slate-200/80 rounded-2xl shadow-xs overflow-hidden">
        {listQuery.isLoading ? (
          <div className="p-4">
            <TableRowsSkeleton rows={5} cols={7} />
          </div>
        ) : expenses.length === 0 ? (
          <div className="py-12 text-center text-sm text-slate-500">No expense vouchers recorded yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-600 text-xs uppercase border-b border-slate-200">
                <tr>
                  <th className="text-left px-4 py-3">Voucher &amp; Date</th>
                  <th className="text-left px-4 py-3">Category &amp; Vendor</th>
                  <th className="text-center px-4 py-3">Mode / ITC</th>
                  <th className="text-left px-4 py-3">Bank Account</th>
                  <th className="text-right px-4 py-3">Taxable</th>
                  <th className="text-right px-4 py-3">Total (₹)</th>
                  <th className="text-right px-4 py-3">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {expenses.map((e) => (
                  <tr key={e.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3">
                      <div className="font-bold text-slate-900">{e.voucher_no}</div>
                      <div className="text-xs text-slate-500">
                        {new Date(e.expense_date).toLocaleDateString('en-IN')}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-800 text-[11px] font-bold">
                        {categoryLabel(e.category)}
                      </span>
                      <div className="text-xs text-slate-700 mt-1">{e.vendor_name || e.notes || '—'}</div>
                    </td>
                    <td className="px-4 py-3 text-center text-xs space-x-1">
                      <span className="px-2 py-0.5 rounded-full bg-slate-100 font-semibold">
                        {e.payment_mode}
                      </span>
                      {e.itc_eligible && (
                        <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-semibold">
                          ITC
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs whitespace-nowrap">
                      {e.payment_mode.toUpperCase() === 'CASH' ? (
                        <span className="text-slate-500">Cash</span>
                      ) : e.bank_account ? (
                        <span className="font-medium text-slate-800">{e.bank_account.label}</span>
                      ) : (
                        <span className="text-slate-400">Bank / UPI</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums">{fmtInr(e.taxable_amount)}</td>
                    <td className="px-4 py-3 text-right font-bold tabular-nums text-slate-900">
                      {fmtInr(e.total_amount)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {canManage && (
                        <button
                          type="button"
                          onClick={() => deleteMutation.mutate(e.id)}
                          className="p-1.5 rounded-lg border border-red-200 text-red-700 hover:bg-red-50"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3"
          onClick={() => setModalOpen(false)}
        >
          <div className="w-full max-w-lg bg-white rounded-2xl shadow-2xl overflow-hidden" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between px-5 py-3.5 bg-[#1E3A5F] text-white">
              <h3 className="font-bold text-sm">Record Expense Voucher</h3>
              <button type="button" onClick={() => setModalOpen(false)} className="p-1">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                createMutation.mutate();
              }}
              className="p-5 space-y-3 text-sm"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Date *</label>
                  <CustomDatePicker value={expenseDate} onChange={setExpenseDate} />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Category *</label>
                  <CustomSelect
                    label="Category"
                    value={category}
                    onChange={(v) => setCategory(v as CategoryValue)}
                    options={CATEGORIES.map((c) => ({ value: c.value, label: c.label }))}
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Vendor / Payee</label>
                  <input
                    value={vendorName}
                    onChange={(e) => setVendorName(e.target.value)}
                    placeholder="e.g. VRL Logistics / Landlord"
                    className="w-full h-10 px-3 border border-slate-300 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Vendor GSTIN</label>
                  <input
                    value={vendorGstin}
                    onChange={(e) => setVendorGstin(e.target.value.toUpperCase())}
                    placeholder="Optional 15-char GSTIN"
                    className="w-full h-10 px-3 border border-slate-300 rounded-xl font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Taxable Amount (₹) *</label>
                  <input
                    type="number"
                    required
                    min={1}
                    step="0.01"
                    value={taxableAmount}
                    onChange={(e) => setTaxableAmount(e.target.value)}
                    className="w-full h-10 px-3 border border-slate-300 rounded-xl tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Payment Mode</label>
                  <CustomSelect
                    label="Payment Mode"
                    value={paymentMode}
                    onChange={(v) => {
                      const next = v as 'CASH' | 'BANK' | 'UPI' | 'CHEQUE';
                      setPaymentMode(next);
                      if (next !== 'CASH' && !bankAccountId && defaultBankId) {
                        setBankAccountId(defaultBankId);
                      }
                    }}
                    options={[
                      { value: 'CASH', label: 'Cash' },
                      { value: 'BANK', label: 'Bank / NEFT' },
                      { value: 'UPI', label: 'UPI' },
                      { value: 'CHEQUE', label: 'Cheque' },
                    ]}
                  />
                </div>
                {paymentMode !== 'CASH' && (
                  <div className="sm:col-span-2">
                    <div className="flex items-center justify-between mb-1">
                      <label className="block text-xs font-semibold text-slate-700">Paid From Bank Account</label>
                      {isAdmin && bankAccounts.length === 0 && (
                        <Link
                          to="/admin/settings"
                          className="text-[11px] font-semibold text-[#C2410C] hover:underline"
                        >
                          + Add bank in Settings
                        </Link>
                      )}
                    </div>
                    {bankAccounts.length > 0 ? (
                      <select
                        value={bankAccountId}
                        onChange={(e) => setBankAccountId(e.target.value)}
                        className="w-full h-10 px-3 border border-slate-300 rounded-xl bg-white text-sm"
                      >
                        <option value="">General Bank / UPI (Unspecified)</option>
                        {bankAccounts.map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.bank_name} — ••••{b.account_number.slice(-4)}
                            {b.branch_name ? ` (${b.branch_name})` : ''}
                            {b.is_default ? ' ★ Default' : ''}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
                        No bank accounts configured yet. Expense will post to general Bank / UPI ledger.
                      </p>
                    )}
                  </div>
                )}
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">GST %</label>
                  <input
                    type="number"
                    min={0}
                    max={40}
                    step="0.5"
                    value={gstPct}
                    onChange={(e) => setGstPct(e.target.value)}
                    className="w-full h-10 px-3 border border-slate-300 rounded-xl tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Supply Type</label>
                  <CustomSelect
                    label="Supply Type"
                    value={supplyType}
                    onChange={(v) => setSupplyType(v as 'INTRA' | 'INTER')}
                    options={[
                      { value: 'INTRA', label: 'Local (CGST+SGST)' },
                      { value: 'INTER', label: 'Interstate (IGST)' },
                    ]}
                  />
                </div>
              </div>

              <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700">
                <input
                  type="checkbox"
                  checked={itcEligible}
                  onChange={(e) => setItcEligible(e.target.checked)}
                />
                Claim GST Input Tax Credit (ITC Eligible)
              </label>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Notes</label>
                <input
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="w-full h-10 px-3 border border-slate-300 rounded-xl"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 rounded-xl border border-slate-300 text-xs font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={createMutation.isPending}
                  className="px-4 py-2 rounded-xl bg-[#C2410C] text-white text-xs font-semibold"
                >
                  {createMutation.isPending ? 'Saving...' : 'Save Expense'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
