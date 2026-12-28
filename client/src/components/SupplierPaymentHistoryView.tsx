import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Download,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import type { BankAccountDto } from './BankAccountsSettingsPanel';
import { CustomDatePicker } from './ui/CustomDatePicker';
import { CustomSelect } from './ui/CustomSelect';
import { TableRowsSkeleton } from './ui/Skeleton';
import { useBackClose } from '../hooks/useBackClose';
import { ApiError, apiFetch } from '../lib/api';
import { fmtInr } from '../lib/invoiceSummary';
import { fetchAuthorizedDownload, triggerBlobDownload } from '../lib/pdfDownload';
import { useAuthStore } from '../stores/authStore';
import type { SupplierDto } from '../pages/shared/SuppliersPage';

export interface SupplierPaymentHistoryItem {
  id: string;
  voucher_no: string | null;
  supplier_id: string;
  supplier_name: string;
  purchase_invoice_id: string | null;
  purchase_invoice: {
    id: string;
    invoice_no: string;
    grand_total: number;
    invoice_date: string;
  } | null;
  bank_account_id: string | null;
  bank_account: {
    id: string;
    bank_name: string;
    account_number: string;
    branch_name: string;
    ifsc_code: string;
    label: string;
  } | null;
  amount: number;
  mode: string;
  reference: string | null;
  notes: string | null;
  paid_at: string;
  recorded_by: string;
}

const MODE_FILTER_OPTIONS = [
  { value: 'ALL', label: 'All Modes' },
  { value: 'CASH', label: 'CASH' },
  { value: 'UPI', label: 'UPI' },
  { value: 'NEFT', label: 'NEFT' },
  { value: 'RTGS', label: 'RTGS' },
  { value: 'IMPS', label: 'IMPS' },
  { value: 'CHEQUE', label: 'CHEQUE' },
  { value: 'NET_BANKING', label: 'NET_BANKING' },
];

function getIstTodayYmd(): string {
  const ist = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  return `${ist.getUTCFullYear()}-${String(ist.getUTCMonth() + 1).padStart(2, '0')}-${String(
    ist.getUTCDate()
  ).padStart(2, '0')}`;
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

function safeFileSlug(name: string): string {
  return name.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'Supplier';
}

export interface SupplierPaymentHistoryViewProps {
  supplier: SupplierDto;
  canManage: boolean;
  onBack: () => void;
  onPay: (supplier: SupplierDto) => void;
  externalBanner?: { type: 'ok' | 'err'; text: string } | null;
  onDismissExternalBanner?: () => void;
}

export function SupplierPaymentHistoryView({
  supplier,
  canManage,
  onBack,
  onPay,
  externalBanner,
  onDismissExternalBanner,
}: SupplierPaymentHistoryViewProps) {
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const isAdmin = user?.role === 'ADMIN' || user?.role === 'SUPER_ADMIN';

  const [bankAccountId, setBankAccountId] = useState('');
  const [mode, setMode] = useState('ALL');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [searchQ, setSearchQ] = useState('');
  const [exporting, setExporting] = useState(false);
  const [localBanner, setLocalBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<SupplierPaymentHistoryItem | null>(null);

  useBackClose(Boolean(deleteTarget), () => setDeleteTarget(null));

  const bankAccountsQuery = useQuery({
    queryKey: ['bank-accounts', 'active'],
    queryFn: () => apiFetch<{ bank_accounts: BankAccountDto[] }>('/api/bank-accounts'),
  });
  const bankAccounts = bankAccountsQuery.data?.bank_accounts ?? [];

  const queryParams = useMemo(() => {
    const p = new URLSearchParams();
    p.set('supplierId', supplier.id);
    if (bankAccountId) p.set('bankAccountId', bankAccountId);
    if (mode && mode !== 'ALL') p.set('mode', mode);
    if (fromDate) p.set('from', fromDate);
    if (toDate) p.set('to', toDate);
    if (searchQ.trim()) p.set('q', searchQ.trim());
    return `?${p.toString()}`;
  }, [supplier.id, bankAccountId, mode, fromDate, toDate, searchQ]);

  const paymentsQuery = useQuery({
    queryKey: ['supplier-payments', 'history', supplier.id, queryParams],
    queryFn: () =>
      apiFetch<{ payments: SupplierPaymentHistoryItem[] }>(`/api/purchases/payments${queryParams}`),
  });

  const payments = paymentsQuery.data?.payments ?? [];
  const filteredTotal = useMemo(
    () => payments.reduce((sum, p) => sum + Number(p.amount || 0), 0),
    [payments]
  );

  const hasFilters = Boolean(
    bankAccountId || (mode && mode !== 'ALL') || fromDate || toDate || searchQ.trim()
  );

  const handleFromChange = (val: string) => {
    setFromDate(val);
    if (val && !toDate) {
      setToDate(getIstTodayYmd());
    }
  };

  const resetFilters = () => {
    setBankAccountId('');
    setMode('ALL');
    setFromDate('');
    setToDate('');
    setSearchQ('');
  };

  const deleteMutation = useMutation({
    mutationFn: (id: string) =>
      apiFetch<{ voucher_no: string | null }>(`/api/purchases/payments/${id}`, {
        method: 'DELETE',
      }),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['suppliers'] });
      void queryClient.invalidateQueries({ queryKey: ['supplier-payments'] });
      void queryClient.invalidateQueries({ queryKey: ['purchase-payments'] });
      void queryClient.invalidateQueries({ queryKey: ['purchase-payment-summaries'] });
      void queryClient.invalidateQueries({ queryKey: ['bank-accounts'] });
      void queryClient.invalidateQueries({ queryKey: ['accounting-overview'] });
      void queryClient.invalidateQueries({ queryKey: ['accounting-preview'] });
      setDeleteTarget(null);
      setLocalBanner({
        type: 'ok',
        text: `Reversed payment ${res.voucher_no ?? ''}. Closing payable and bank balance restored.`,
      });
    },
    onError: (err) => {
      setDeleteTarget(null);
      setLocalBanner({
        type: 'err',
        text: err instanceof ApiError ? err.message : 'Failed to reverse payment',
      });
    },
  });

  const handleExport = async () => {
    setExporting(true);
    setLocalBanner(null);
    try {
      const { blob, filename } = await fetchAuthorizedDownload(
        `/api/purchases/payments/export.xlsx${queryParams}`,
        `${safeFileSlug(supplier.firm_name)}_Payment_History.xlsx`
      );
      triggerBlobDownload(blob, filename);
    } catch (err) {
      setLocalBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Excel export failed',
      });
    } finally {
      setExporting(false);
    }
  };

  const subtitleParts = [
    supplier.city && supplier.state ? `${supplier.city}, ${supplier.state}` : supplier.city || supplier.state,
    supplier.mobile,
    supplier.gstin ? `GSTIN: ${supplier.gstin}` : '',
  ].filter(Boolean);

  const activeBanner = localBanner ?? externalBanner ?? null;

  return (
    <div className="space-y-4">
      {/* Full-Page Header */}
      <div className="bg-white border border-slate-200/80 rounded-2xl p-4 sm:p-5 shadow-xs flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs sm:text-sm font-semibold shrink-0 transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to Suppliers
          </button>
          <div className="min-w-0">
            <h1 className="text-lg sm:text-xl font-bold text-slate-900 truncate">
              {supplier.firm_name}
            </h1>
            <p className="text-xs sm:text-sm text-slate-500 mt-0.5 truncate">
              Purchase Payments History
              {subtitleParts.length > 0 ? ` • ${subtitleParts.join(' • ')}` : ''}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {canManage && (
            <button
              type="button"
              onClick={() => onPay(supplier)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#C2410C] hover:bg-[#9A3412] text-white text-xs sm:text-sm font-semibold shadow-xs transition-colors"
            >
              <Plus className="w-4 h-4" />
              Pay
            </button>
          )}
          <button
            type="button"
            disabled={exporting}
            onClick={() => void handleExport()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs sm:text-sm font-semibold disabled:opacity-50 transition-colors"
          >
            <Download className="w-4 h-4" />
            {exporting ? 'Exporting...' : 'Export Excel'}
          </button>
        </div>
      </div>

      {activeBanner && (
        <div
          className={`flex items-center justify-between gap-2 px-4 py-3 rounded-xl border text-xs sm:text-sm ${
            activeBanner.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          <div className="flex items-center gap-2">
            {activeBanner.type === 'ok' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span>{activeBanner.text}</span>
          </div>
          <button
            type="button"
            onClick={() => {
              if (localBanner) setLocalBanner(null);
              else onDismissExternalBanner?.();
            }}
            aria-label="Dismiss"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Content Card: Strictly 4 Filters + History Table */}
      <section className="bg-white border border-slate-200/80 rounded-2xl shadow-xs overflow-hidden">
        <div className="p-4 sm:p-5 border-b border-slate-200 bg-slate-50/70">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 items-end">
            <div className="lg:col-span-2">
              <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-1">
                Bank Account
              </label>
              <CustomSelect
                value={bankAccountId}
                onChange={setBankAccountId}
                options={[
                  { value: '', label: 'All Banks' },
                  ...bankAccounts.map((b) => ({ value: b.id, label: b.label })),
                ]}
              />
            </div>

            <div className="lg:col-span-2">
              <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-1">
                Mode
              </label>
              <CustomSelect
                value={mode}
                onChange={setMode}
                options={MODE_FILTER_OPTIONS}
              />
            </div>

            <div className="sm:col-span-2 lg:col-span-4">
              <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-1">
                Date
              </label>
              <div className="grid grid-cols-2 gap-2">
                <CustomDatePicker
                  value={fromDate}
                  onChange={handleFromChange}
                  placeholder="From"
                  ariaLabel="From date"
                />
                <CustomDatePicker
                  value={toDate}
                  onChange={setToDate}
                  placeholder="To"
                  ariaLabel="To date"
                />
              </div>
            </div>

            <div className={hasFilters ? 'lg:col-span-3' : 'lg:col-span-4'}>
              <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-1">
                Search Inv/UTR
              </label>
              <input
                value={searchQ}
                onChange={(e) => setSearchQ(e.target.value)}
                placeholder="Search invoice no, voucher no, UTR..."
                className="w-full h-[42px] px-3 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]/20 focus:border-[#1E3A5F]"
              />
            </div>

            {hasFilters && (
              <div className="lg:col-span-1 flex lg:justify-end">
                <button
                  type="button"
                  onClick={resetFilters}
                  className="inline-flex items-center justify-center gap-1 h-[42px] w-full lg:w-auto px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Reset
                </button>
              </div>
            )}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[920px]">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                <th className="py-2.5 px-3.5">Date</th>
                <th className="py-2.5 px-3">Voucher No</th>
                <th className="py-2.5 px-3">Purchase Invoice No.</th>
                <th className="py-2.5 px-3 text-right">Amount (₹)</th>
                <th className="py-2.5 px-3">Mode</th>
                <th className="py-2.5 px-3">Paid From Bank</th>
                <th className="py-2.5 px-3">UTR / Ref</th>
                <th className="py-2.5 px-3">Notes</th>
                <th className="py-2.5 px-3">Recorded By</th>
                {isAdmin && <th className="py-2.5 px-3.5 text-right">Action</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs sm:text-[13px]">
              {paymentsQuery.isLoading ? (
                <TableRowsSkeleton cols={isAdmin ? 10 : 9} rows={5} />
              ) : payments.length === 0 ? (
                <tr>
                  <td
                    colSpan={isAdmin ? 10 : 9}
                    className="py-12 text-center text-sm text-slate-500"
                  >
                    No payments found for the selected filters
                  </td>
                </tr>
              ) : (
                payments.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-50/70">
                    <td className="py-3 px-3.5 whitespace-nowrap">{fmtShortDate(p.paid_at)}</td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      <span className="font-mono text-xs font-semibold px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200">
                        {p.voucher_no || '—'}
                      </span>
                    </td>
                    <td className="py-3 px-3 font-mono text-xs text-slate-700">
                      {p.purchase_invoice?.invoice_no ?? 'On Account'}
                    </td>
                    <td className="py-3 px-3 text-right font-bold text-[#C2410C] tabular-nums whitespace-nowrap">
                      {fmtInr(p.amount)}
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 text-[11px] font-semibold">
                        {p.mode}
                      </span>
                    </td>
                    <td className="py-3 px-3 text-xs font-medium text-[#1E3A5F] whitespace-nowrap">
                      {p.mode.toUpperCase() === 'CASH'
                        ? 'Cash'
                        : p.bank_account
                          ? p.bank_account.label
                          : 'Bank / UPI'}
                    </td>
                    <td className="py-3 px-3 font-mono text-xs text-slate-600">
                      {p.reference || '—'}
                    </td>
                    <td className="py-3 px-3 text-xs text-slate-600 max-w-[180px] truncate" title={p.notes || undefined}>
                      {p.notes || '—'}
                    </td>
                    <td className="py-3 px-3 text-xs text-slate-600 whitespace-nowrap">
                      {p.recorded_by}
                    </td>
                    {isAdmin && (
                      <td className="py-3 px-3.5 text-right">
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(p)}
                          className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50 transition-colors"
                          title="Delete / reverse payment"
                          aria-label={`Delete payment ${p.voucher_no || p.id}`}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
            {!paymentsQuery.isLoading && payments.length > 0 && (
              <tfoot>
                <tr className="bg-slate-50 border-t-2 border-slate-200 text-xs sm:text-sm font-bold text-slate-900">
                  <td colSpan={3} className="py-3 px-3.5">
                    Filtered Total{' '}
                    <span className="font-medium text-slate-500 ml-1">
                      ({payments.length} {payments.length === 1 ? 'payment' : 'payments'})
                    </span>
                  </td>
                  <td className="py-3 px-3 text-right text-[#C2410C] tabular-nums whitespace-nowrap">
                    {fmtInr(filteredTotal)}
                  </td>
                  <td colSpan={isAdmin ? 6 : 5} />
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </section>

      {deleteTarget && (
        <div
          className="fixed inset-0 z-[70] bg-[#F1F5F9] flex items-center justify-center p-3"
          onClick={() => setDeleteTarget(null)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="bg-white border border-slate-200 rounded-2xl shadow-xl w-full max-w-md p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-bold text-slate-900">Reverse Purchase Payment?</h3>
            <p className="text-xs text-slate-600">
              Delete voucher{' '}
              <span className="font-mono font-semibold">{deleteTarget.voucher_no || '—'}</span> of{' '}
              <strong>{fmtInr(deleteTarget.amount)}</strong> paid to{' '}
              <strong>{supplier.firm_name}</strong>? Closing payable and bank balance will be
              restored immediately.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 rounded-xl border border-slate-300 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleteMutation.isPending}
                onClick={() => deleteMutation.mutate(deleteTarget.id)}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold disabled:opacity-50"
              >
                {deleteMutation.isPending ? 'Deleting...' : 'Delete Payment'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
