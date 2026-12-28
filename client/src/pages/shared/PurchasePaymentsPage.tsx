import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  CheckCircle2,
  History,
  IndianRupee,
  Landmark,
  Plus,
  X,
} from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import type { BankAccountDto } from '../../components/BankAccountsSettingsPanel';
import { SearchAutocomplete } from '../../components/ui/SearchAutocomplete';
import { CustomSelect } from '../../components/ui/CustomSelect';
import { PageHeader } from '../../components/ui/PageHeader';
import { TableRowsSkeleton } from '../../components/ui/Skeleton';
import { useBackClose } from '../../hooks/useBackClose';
import { ApiError, apiFetch } from '../../lib/api';
import { fmtInr } from '../../lib/invoiceSummary';
import { usePermission } from '../../lib/permissions';

interface FactorySummaryDto {
  id: string;
  firm_name: string;
  city: string;
  state: string;
  mobile: string | null;
  total_purchases: number;
  total_debit_notes: number;
  total_paid: number;
  closing_payable: number;
  remaining_payable: number;
  advance_paid: number;
  status: 'DUE' | 'SETTLED' | 'ADVANCE';
  last_paid_date: string | null;
  last_paid_amount: number | null;
}

interface FactorySummariesResponse {
  suppliers: FactorySummaryDto[];
}

interface PurchaseBillLite {
  id: string;
  invoice_no: string;
  grand_total: number;
  invoice_date: string;
  status: string;
}

const PAY_MODES = [
  { value: 'NEFT', label: 'NEFT / RTGS / Net Banking' },
  { value: 'UPI', label: 'UPI / Online' },
  { value: 'CHEQUE', label: 'Cheque' },
  { value: 'CASH', label: 'Cash' },
] as const;

function todayYmd(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function fmtShortDate(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  });
}

export function PurchasePaymentsPage() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const canManage = usePermission('purchases.manage');
  const suppliersBasePath = location.pathname.startsWith('/worker')
    ? '/worker/suppliers'
    : '/admin/suppliers';

  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Factory-Wise Payables filters
  const [sumQuery, setSumQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'DUE' | 'SETTLED' | 'ADVANCE'>('ALL');

  // Modal state
  const [payOpen, setPayOpen] = useState(false);
  const [supplierId, setSupplierId] = useState('');
  const [purchaseInvoiceId, setPurchaseInvoiceId] = useState('');
  const [paidAt, setPaidAt] = useState(todayYmd());
  const [amount, setAmount] = useState('');
  const [mode, setMode] = useState<string>('NEFT');
  const [bankAccountId, setBankAccountId] = useState('');
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [modalError, setModalError] = useState<string | null>(null);

  useBackClose(payOpen, () => setPayOpen(false));

  const bankAccountsQuery = useQuery({
    queryKey: ['bank-accounts', 'active'],
    queryFn: () => apiFetch<{ bank_accounts: BankAccountDto[] }>('/api/bank-accounts'),
  });
  const bankAccounts = bankAccountsQuery.data?.bank_accounts ?? [];

  useEffect(() => {
    if (payOpen && mode !== 'CASH' && !bankAccountId && bankAccounts.length > 0) {
      const def = bankAccounts.find((b) => b.is_default) ?? bankAccounts[0];
      setBankAccountId(def.id);
    }
  }, [payOpen, mode, bankAccountId, bankAccounts]);

  const allFactoriesQuery = useQuery({
    queryKey: ['purchase-payment-summaries', '', 'ALL'],
    queryFn: () => apiFetch<FactorySummariesResponse>('/api/purchases/payments/summaries'),
  });

  const sumQs = useMemo(() => {
    const p = new URLSearchParams();
    if (sumQuery.trim()) p.set('q', sumQuery.trim());
    if (statusFilter !== 'ALL') p.set('status', statusFilter);
    return p.toString() ? `?${p.toString()}` : '';
  }, [sumQuery, statusFilter]);

  const summariesQuery = useQuery({
    queryKey: ['purchase-payment-summaries', sumQuery.trim(), statusFilter],
    queryFn: () => apiFetch<FactorySummariesResponse>(`/api/purchases/payments/summaries${sumQs}`),
  });

  const supplierBillsQuery = useQuery({
    queryKey: ['purchases', 'for-supplier', supplierId],
    enabled: payOpen && Boolean(supplierId),
    queryFn: () =>
      apiFetch<{ purchases: PurchaseBillLite[] }>(
        `/api/purchases?supplierId=${encodeURIComponent(supplierId)}`
      ),
  });

  const allFactories = allFactoriesQuery.data?.suppliers ?? [];
  const visibleFactories = summariesQuery.data?.suppliers ?? [];
  const selectedFactory = allFactories.find((s) => s.id === supplierId) ?? null;

  const invalidateAll = () => {
    void queryClient.invalidateQueries({ queryKey: ['purchase-payment-summaries'] });
    void queryClient.invalidateQueries({ queryKey: ['purchase-payments'] });
    void queryClient.invalidateQueries({ queryKey: ['supplier-payments'] });
    void queryClient.invalidateQueries({ queryKey: ['suppliers'] });
    void queryClient.invalidateQueries({ queryKey: ['bank-accounts'] });
    void queryClient.invalidateQueries({ queryKey: ['accounting-overview'] });
    void queryClient.invalidateQueries({ queryKey: ['accounting-preview'] });
  };

  const payMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ payment: { voucher_no: string | null; amount: number; supplier_name: string } }>(
        '/api/purchases/payments',
        {
          method: 'POST',
          body: JSON.stringify({
            supplier_id: supplierId,
            purchase_invoice_id: purchaseInvoiceId || null,
            amount: Number(amount),
            paid_at: paidAt || todayYmd(),
            mode,
            bank_account_id: mode === 'CASH' ? null : bankAccountId || null,
            reference: reference.trim() || null,
            notes: notes.trim() || null,
          }),
        }
      ),
    onSuccess: (res) => {
      invalidateAll();
      setPayOpen(false);
      setBanner({
        type: 'ok',
        text: `Recorded ${res.payment.voucher_no ?? ''} — Paid ${fmtInr(res.payment.amount)} to ${res.payment.supplier_name}.`,
      });
    },
    onError: (err) => {
      setModalError(err instanceof ApiError ? err.message : 'Failed to record factory payment');
    },
  });

  const openPayModal = (presetSupplierId = '') => {
    setSupplierId(presetSupplierId);
    setPurchaseInvoiceId('');
    setPaidAt(todayYmd());
    setAmount('');
    setMode('NEFT');
    const def = bankAccounts.find((b) => b.is_default) ?? bankAccounts[0];
    setBankAccountId(def?.id ?? '');
    setReference('');
    setNotes('');
    setModalError(null);
    setPayOpen(true);
  };

  return (
    <div className="space-y-4">
      <PageHeader
        icon={Landmark}
        title="Purchase Payments"
        subtitle="Track factory payables, record payments against purchase bills, and link bank accounts"
        actions={
          canManage ? (
            <button
              type="button"
              onClick={() => openPayModal('')}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#C2410C] hover:bg-[#9A3412] text-white text-sm font-semibold shadow-xs transition-colors"
            >
              <Plus className="w-4 h-4" />
              Pay Factory
            </button>
          ) : null
        }
      />

      {banner && (
        <div
          className={`flex items-center justify-between gap-2 px-4 py-3 rounded-xl border text-sm ${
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
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Factory-Wise Payables */}
      <section className="bg-white border border-slate-200/80 rounded-2xl shadow-xs overflow-hidden">
        <div className="p-4 sm:p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
            <SearchAutocomplete
              value={sumQuery}
              onChange={setSumQuery}
              options={allFactories.map((s) => ({
                value: s.firm_name,
                label: s.firm_name,
                sublabel: [s.city || s.state, s.mobile].filter(Boolean).join(' • ') || undefined,
              }))}
              placeholder="Search factory, city, GSTIN..."
              className="flex-1 max-w-sm"
            />
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  ['ALL', 'All'],
                  ['DUE', 'Due'],
                  ['SETTLED', 'Settled'],
                  ['ADVANCE', 'Advance'],
                ] as const
              ).map(([v, l]) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setStatusFilter(v)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${
                    statusFilter === v
                      ? 'bg-[#1E3A5F] text-white border-[#1E3A5F]'
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {l}
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-left border-collapse min-w-[820px]">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  <th className="py-2.5 px-3.5">Factory / Supplier</th>
                  <th className="py-2.5 px-3 text-right">Total Purchases</th>
                  <th className="py-2.5 px-3 text-right">Debit Notes</th>
                  <th className="py-2.5 px-3 text-right">Total Paid</th>
                  <th className="py-2.5 px-3 text-right">Remaining Payable</th>
                  <th className="py-2.5 px-3">Last Paid</th>
                  <th className="py-2.5 px-3.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {summariesQuery.isLoading ? (
                  <TableRowsSkeleton cols={7} rows={5} />
                ) : visibleFactories.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-sm text-slate-500">
                      No factories match your filter.
                    </td>
                  </tr>
                ) : (
                  visibleFactories.map((s) => (
                    <tr key={s.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-3.5">
                        <div className="font-semibold text-slate-900">{s.firm_name}</div>
                        <div className="text-xs text-slate-500">
                          {[s.city || s.state, s.mobile].filter(Boolean).join(' • ')}
                        </div>
                      </td>
                      <td className="py-3 px-3 text-right tabular-nums text-slate-700">
                        {fmtInr(s.total_purchases)}
                      </td>
                      <td className="py-3 px-3 text-right tabular-nums text-slate-600">
                        {s.total_debit_notes > 0 ? fmtInr(s.total_debit_notes) : '—'}
                      </td>
                      <td className="py-3 px-3 text-right tabular-nums font-medium text-emerald-700">
                        {fmtInr(s.total_paid)}
                      </td>
                      <td className="py-3 px-3 text-right tabular-nums">
                        {s.status === 'DUE' ? (
                          <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-100 text-amber-900 border border-amber-200">
                            {fmtInr(s.remaining_payable)}
                          </span>
                        ) : s.status === 'ADVANCE' ? (
                          <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-sky-100 text-sky-800 border border-sky-200">
                            Adv {fmtInr(s.advance_paid)}
                          </span>
                        ) : (
                          <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800">
                            Settled
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-3 text-xs text-slate-600">
                        {s.last_paid_date ? (
                          <div>
                            <div className="font-medium text-slate-800">{fmtShortDate(s.last_paid_date)}</div>
                            {s.last_paid_amount !== null && (
                              <div className="tabular-nums text-slate-500">{fmtInr(s.last_paid_amount)}</div>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-400">No payments yet</span>
                        )}
                      </td>
                      <td className="py-3 px-3.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {canManage && (
                            <button
                              type="button"
                              onClick={() => openPayModal(s.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#C2410C]/10 hover:bg-[#C2410C] text-[#C2410C] hover:text-white text-xs font-semibold transition-colors"
                            >
                              <IndianRupee className="w-3.5 h-3.5" />
                              Pay Factory
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => navigate(`${suppliersBasePath}?history=${encodeURIComponent(s.id)}`)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold"
                            title="View payment history under Suppliers"
                          >
                            <History className="w-3.5 h-3.5" />
                            History
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* + Pay Factory Modal */}
      {payOpen && (
        <div
          className="fixed inset-0 z-[65] bg-[#F1F5F9] flex items-center justify-center p-3"
          onClick={() => setPayOpen(false)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="bg-white rounded-2xl shadow-2xl w-full max-w-xl max-h-[92dvh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 bg-[#1E3A5F] text-white flex items-center justify-between rounded-t-2xl">
              <div>
                <h2 className="text-base font-bold">Pay Factory / Supplier</h2>
                <p className="text-xs text-white/75 mt-0.5">
                  Reduces Sundry Creditors &amp; selected Bank Account (never double-counted as P&amp;L Expense)
                </p>
              </div>
              <button type="button" onClick={() => setPayOpen(false)} className="p-1 rounded hover:bg-white/15">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                setModalError(null);
                if (!supplierId) {
                  setModalError('Please select a factory / supplier.');
                  return;
                }
                if (!(Number(amount) > 0)) {
                  setModalError('Enter a valid amount greater than ₹0.');
                  return;
                }
                payMutation.mutate();
              }}
              className="p-5 space-y-3.5 text-sm"
            >
              {modalError && (
                <div className="rounded-xl bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700 font-medium">
                  {modalError}
                </div>
              )}

              <div>
                <label className="block text-xs font-bold uppercase text-slate-600 mb-1">
                  1. Select Factory / Company *
                </label>
                <CustomSelect
                  value={supplierId}
                  onChange={(v) => {
                    setSupplierId(v);
                    setPurchaseInvoiceId('');
                  }}
                  searchable
                  placeholder="Choose factory..."
                  options={allFactories.map((s) => ({
                    value: s.id,
                    label:
                      s.remaining_payable > 0
                        ? `${s.firm_name} — Payable ${fmtInr(s.remaining_payable)}`
                        : `${s.firm_name} — Settled`,
                  }))}
                />
                {selectedFactory && (
                  <div className="mt-2 rounded-xl border border-indigo-200 bg-indigo-50/60 px-3.5 py-2.5 flex items-center justify-between text-xs">
                    <span className="text-slate-700">
                      Purchases: <strong>{fmtInr(selectedFactory.total_purchases)}</strong> • Paid:{' '}
                      <strong className="text-emerald-700">{fmtInr(selectedFactory.total_paid)}</strong>
                    </span>
                    <span className="font-bold text-[#C2410C] tabular-nums">
                      Payable: {fmtInr(selectedFactory.remaining_payable)}
                    </span>
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Purchase Invoice No. (Optional)
                </label>
                <CustomSelect
                  value={purchaseInvoiceId}
                  onChange={setPurchaseInvoiceId}
                  searchable
                  placeholder="On-Account / General Payment"
                  options={[
                    { value: '', label: 'On-Account / General Payment' },
                    ...(supplierBillsQuery.data?.purchases ?? [])
                      .filter((b) => b.status !== 'CANCELLED')
                      .map((b) => ({
                        value: b.id,
                        label: `${b.invoice_no} — ${fmtInr(b.grand_total)} (${fmtShortDate(b.invoice_date)})`,
                      })),
                  ]}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Payment Date</label>
                  <input
                    type="date"
                    value={paidAt}
                    onChange={(e) => setPaidAt(e.target.value)}
                    className="w-full h-10 px-3 border border-slate-300 rounded-lg bg-white"
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-semibold text-slate-700">Amount (₹) *</label>
                    {selectedFactory && selectedFactory.remaining_payable > 0 && (
                      <button
                        type="button"
                        onClick={() => setAmount(selectedFactory.remaining_payable.toFixed(2))}
                        className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 text-[10px] font-bold"
                      >
                        Fill Full Due
                      </button>
                    )}
                  </div>
                  <input
                    type="number"
                    required
                    min="0.01"
                    step="0.01"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    placeholder="0.00"
                    className="w-full h-10 px-3 border border-slate-300 rounded-lg font-bold tabular-nums"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Payment Mode</label>
                  <select
                    value={mode}
                    onChange={(e) => setMode(e.target.value)}
                    className="w-full h-10 px-3 border border-slate-300 rounded-lg bg-white"
                  >
                    {PAY_MODES.map((m) => (
                      <option key={m.value} value={m.value}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </div>

                {mode !== 'CASH' && (
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Paid From Bank Account
                    </label>
                    {bankAccounts.length === 0 ? (
                      <div className="h-10 px-3 rounded-lg border border-dashed border-amber-300 bg-amber-50 flex items-center text-[11px] text-amber-900">
                        No banks added.{' '}
                        <Link to="/admin/settings" className="ml-1 font-bold underline">
                          Add in Settings
                        </Link>
                      </div>
                    ) : (
                      <select
                        value={bankAccountId}
                        onChange={(e) => setBankAccountId(e.target.value)}
                        className="w-full h-10 px-3 border border-slate-300 rounded-lg bg-white"
                      >
                        {bankAccounts.map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.bank_name} — ••••{b.last4}
                            {b.branch_name ? ` (${b.branch_name})` : ''}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Reference / UTR / Cheque</label>
                  <input
                    value={reference}
                    onChange={(e) => setReference(e.target.value)}
                    placeholder="Optional UTR / Cheque No."
                    className="w-full h-10 px-3 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Notes</label>
                  <input
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Optional remarks"
                    className="w-full h-10 px-3 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setPayOpen(false)}
                  className="px-4 py-2.5 rounded-xl border border-slate-300 text-xs font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={payMutation.isPending}
                  className="px-5 py-2.5 rounded-xl bg-[#C2410C] hover:bg-[#9A3412] text-white text-xs font-bold disabled:opacity-50"
                >
                  {payMutation.isPending ? 'Saving...' : 'Record Payment'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
