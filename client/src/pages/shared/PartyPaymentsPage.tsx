import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  History,
  IndianRupee,
  MessageCircle,
  Plus,
  RotateCcw,
  Trash2,
  TrendingUp,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { API_BASE, ApiError, apiFetch } from '../../lib/api';
import { useBackClose } from '../../hooks/useBackClose';
import { fmtInr } from '../../lib/invoiceSummary';
import { usePermission } from '../../lib/permissions';
import { useAuthStore } from '../../stores/authStore';
import { PageHeader } from '../../components/ui/PageHeader';
import { SearchAutocomplete } from '../../components/ui/SearchAutocomplete';
import { CustomSelect } from '../../components/ui/CustomSelect';
import { CustomDatePicker } from '../../components/ui/CustomDatePicker';
import { TableRowsSkeleton } from '../../components/ui/Skeleton';

interface PartyPaymentSummary {
  party_id: string;
  party_name: string;
  owner_name: string;
  city: string;
  state: string;
  mobile: string;
  gstin: string;
  opening_balance: number;
  opening_balance_type: 'DR' | 'CR';
  invoices_count: number;
  unpaid_invoices_count: number;
  total_billed: number;
  total_credited: number;
  total_paid: number;
  net_balance: number;
  remaining_due: number;
  advance_credit: number;
  last_payment_date: string | null;
  last_payment_amount: number | null;
  payments_count: number;
  status: 'DUE' | 'SETTLED' | 'ADVANCE';
}

interface PartySummariesResponse {
  parties: PartyPaymentSummary[];
  kpis: {
    total_receivable: number;
    collected_today: number;
    collected_this_month: number;
    parties_with_due: number;
  };
}

interface PaymentAllocationItem {
  invoice_id: string;
  invoice_no: string;
  allocated_amount: number;
}

interface BankAccountOption {
  id: string;
  bank_name: string;
  account_number: string;
  branch_name: string;
  ifsc_code: string;
  label: string;
  is_default: boolean;
  is_active: boolean;
}

interface PaymentHistoryItem {
  id: string;
  receipt_no: string | null;
  party_id: string;
  party_name: string;
  party_mobile: string;
  invoice_id: string | null;
  bank_account_id?: string | null;
  bank_account?: {
    id: string;
    bank_name: string;
    account_number: string;
    branch_name: string;
    ifsc_code: string;
    label: string;
  } | null;
  amount: number;
  unallocated_amount: number;
  mode: string;
  mode_label: string;
  reference: string | null;
  notes: string | null;
  paid_at: string;
  recorded_by: string;
  allocations: PaymentAllocationItem[];
  adjusted_against_label: string;
}

interface RecordPaymentResponse {
  payment: {
    id: string;
    receipt_no: string | null;
    party_name: string;
    amount: number;
    unallocated_amount: number;
    mode_label: string;
  };
  settled_bills: Array<{
    invoice_id: string;
    invoice_no: string;
    allocated_amount: number;
    remaining_balance: number;
    status: 'PAID' | 'PARTIAL';
  }>;
  party_summary: PartyPaymentSummary;
}

const STANDARD_MODES = [
  { value: 'CASH', label: 'Cash' },
  { value: 'UPI', label: 'UPI / Online' },
  { value: 'NET_BANKING', label: 'Net Banking / NEFT / RTGS' },
  { value: 'CHEQUE', label: 'Cheque' },
] as const;

const MODE_FILTER_OPTIONS = [
  { value: 'ALL', label: 'All Modes' },
  { value: 'CASH', label: 'Cash' },
  { value: 'UPI', label: 'UPI / Online' },
  { value: 'NET_BANKING', label: 'Net Banking / NEFT / RTGS' },
  { value: 'CHEQUE', label: 'Cheque' },
];

function todayLocalYmd(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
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

function modePillClass(mode: string): string {
  const u = mode.toUpperCase();
  if (u === 'CASH') return 'bg-emerald-50 text-emerald-700 border-emerald-200';
  if (u === 'UPI' || u === 'ONLINE') return 'bg-indigo-50 text-indigo-700 border-indigo-200';
  if (u === 'CHEQUE') return 'bg-amber-50 text-amber-700 border-amber-200';
  return 'bg-sky-50 text-sky-700 border-sky-200';
}

async function downloadExcelFromApi(path: string, fallbackName: string): Promise<void> {
  const response = await fetch(`${API_BASE}${path}`, {
    method: 'GET',
    credentials: 'include',
  });
  if (!response.ok) {
    let msg = `Export failed (${response.status})`;
    try {
      const data = await response.json();
      if (data?.error) msg = data.error;
    } catch {
      // ignore non-JSON
    }
    throw new Error(msg);
  }
  const cd = response.headers.get('Content-Disposition') || '';
  const utf8Match = /filename\*=UTF-8''([^;]+)/i.exec(cd);
  const plainMatch = /filename="([^"]+)"/i.exec(cd);
  const filename = utf8Match
    ? decodeURIComponent(utf8Match[1])
    : plainMatch
      ? plainMatch[1]
      : fallbackName;

  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function PartyPaymentsPage() {
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const canRecord = usePermission('payments.record');
  const isAdmin = user?.role === 'ADMIN' || user?.role === 'SUPER_ADMIN';
  const [searchParams, setSearchParams] = useSearchParams();

  const [activeTab, setActiveTab] = useState<'balances' | 'history'>('balances');
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [exporting, setExporting] = useState(false);

  // Tab 1 filters
  const [summaryQuery, setSummaryQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'DUE' | 'SETTLED' | 'ADVANCE'>('ALL');

  // Tab 2 filters
  const [historyPartyId, setHistoryPartyId] = useState('');
  const [historyFrom, setHistoryFrom] = useState('');
  const [historyTo, setHistoryTo] = useState('');
  const [historyMode, setHistoryMode] = useState('ALL');

  // Receive Payment modal state
  const [receiveOpen, setReceiveOpen] = useState(false);
  const [selectedPartyId, setSelectedPartyId] = useState('');
  const [amountInput, setAmountInput] = useState('');
  const [paidDate, setPaidDate] = useState(todayLocalYmd());
  const [payMode, setPayMode] = useState<string>('UPI');
  const [bankAccountId, setBankAccountId] = useState<string>('');
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [modalError, setModalError] = useState<string | null>(null);

  // Delete confirmation modal state
  const [deleteTarget, setDeleteTarget] = useState<PaymentHistoryItem | null>(null);

  const closeReceiveModal = () => {
    setReceiveOpen(false);
    setModalError(null);
  };

  useBackClose(receiveOpen, closeReceiveModal);
  useBackClose(Boolean(deleteTarget), () => setDeleteTarget(null));

  // Unfiltered list for searchable Party dropdowns & KPIs
  const allPartiesQuery = useQuery({
    queryKey: ['party-payment-summaries', '', 'ALL'],
    queryFn: () =>
      apiFetch<PartySummariesResponse>('/api/payments/party-summaries'),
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
    if (receiveOpen && payMode !== 'CASH' && !bankAccountId && defaultBankId) {
      setBankAccountId(defaultBankId);
    }
  }, [receiveOpen, payMode, bankAccountId, defaultBankId]);

  useEffect(() => {
    if (searchParams.get('action') === 'receive' && canRecord) {
      openReceiveForParty('');
      const next = new URLSearchParams(searchParams);
      next.delete('action');
      setSearchParams(next, { replace: true });
    }
  }, [searchParams, canRecord]); // eslint-disable-line react-hooks/exhaustive-deps

  // Filtered list for Tab 1
  const summaryQs = useMemo(() => {
    const p = new URLSearchParams();
    if (summaryQuery.trim()) p.set('q', summaryQuery.trim());
    if (statusFilter !== 'ALL') p.set('status', statusFilter);
    const s = p.toString();
    return s ? `?${s}` : '';
  }, [summaryQuery, statusFilter]);

  const summariesQuery = useQuery({
    queryKey: ['party-payment-summaries', summaryQuery.trim(), statusFilter],
    queryFn: () =>
      apiFetch<PartySummariesResponse>(`/api/payments/party-summaries${summaryQs}`),
  });

  // Tab 2 Payment History
  const historyQs = useMemo(() => {
    const p = new URLSearchParams();
    if (historyPartyId) p.set('partyId', historyPartyId);
    if (historyFrom) p.set('from', historyFrom);
    if (historyTo) p.set('to', historyTo);
    if (historyMode && historyMode !== 'ALL') p.set('mode', historyMode);
    const s = p.toString();
    return s ? `?${s}` : '';
  }, [historyPartyId, historyFrom, historyTo, historyMode]);

  const historyQuery = useQuery({
    queryKey: ['party-payments', historyQs],
    enabled: activeTab === 'history',
    queryFn: () =>
      apiFetch<{ payments: PaymentHistoryItem[] }>(`/api/payments${historyQs}`),
  });

  const kpis = summariesQuery.data?.kpis ?? allPartiesQuery.data?.kpis;
  const allParties = allPartiesQuery.data?.parties ?? [];
  const visibleParties = summariesQuery.data?.parties ?? [];
  const payments = historyQuery.data?.payments ?? [];

  const partySelectOptions = useMemo(
    () =>
      allParties.map((p) => ({
        value: p.party_id,
        label:
          p.remaining_due > 0
            ? `${p.party_name}${p.city ? ` (${p.city})` : ''} — Due ${fmtInr(p.remaining_due)}`
            : p.advance_credit > 0
              ? `${p.party_name}${p.city ? ` (${p.city})` : ''} — Adv ${fmtInr(p.advance_credit)}`
              : `${p.party_name}${p.city ? ` (${p.city})` : ''} — Settled`,
      })),
    [allParties]
  );

  const historyPartyOptions = useMemo(
    () => [
      { value: '', label: 'All Parties' },
      ...allParties.map((p) => ({
        value: p.party_id,
        label: p.city ? `${p.party_name} (${p.city})` : p.party_name,
      })),
    ],
    [allParties]
  );

  const selectedParty = useMemo(
    () => allParties.find((p) => p.party_id === selectedPartyId) ?? null,
    [allParties, selectedPartyId]
  );

  // Live post-payment balance calculation inside modal
  const enteredAmount = Number(amountInput);
  const hasValidAmount = Number.isFinite(enteredAmount) && enteredAmount > 0;
  const currentNet = selectedParty ? selectedParty.net_balance : 0;
  const projectedNet = hasValidAmount ? currentNet - enteredAmount : currentNet;

  const openReceiveForParty = (partyId = '') => {
    setSelectedPartyId(partyId);
    setAmountInput('');
    setPaidDate(todayLocalYmd());
    setPayMode('UPI');
    setBankAccountId(defaultBankId);
    setReference('');
    setNotes('');
    setModalError(null);
    setReceiveOpen(true);
  };

  const openHistoryForParty = (partyId: string) => {
    setHistoryPartyId(partyId);
    setActiveTab('history');
  };

  const invalidateAfterPaymentChange = () => {
    void queryClient.invalidateQueries({ queryKey: ['party-payment-summaries'] });
    void queryClient.invalidateQueries({ queryKey: ['party-payments'] });
    void queryClient.invalidateQueries({ queryKey: ['bank-accounts'] });
    void queryClient.invalidateQueries({ queryKey: ['sales-invoices'] });
    void queryClient.invalidateQueries({ queryKey: ['invoice-payments'] });
    void queryClient.invalidateQueries({ queryKey: ['accounting-overview'] });
    void queryClient.invalidateQueries({ queryKey: ['accounting-preview'] });
  };

  const recordMutation = useMutation({
    mutationFn: () =>
      apiFetch<RecordPaymentResponse>('/api/payments', {
        method: 'POST',
        body: JSON.stringify({
          party_id: selectedPartyId,
          amount: Number(amountInput),
          mode: payMode,
          bank_account_id: payMode === 'CASH' ? null : bankAccountId || null,
          paid_at: paidDate || todayLocalYmd(),
          reference: reference.trim() || null,
          notes: notes.trim() || null,
        }),
      }),
    onSuccess: (res) => {
      invalidateAfterPaymentChange();
      closeReceiveModal();
      const settledSummary =
        res.settled_bills.length > 0
          ? `Settled: ${res.settled_bills
              .map((b) => (b.status === 'PARTIAL' ? `${b.invoice_no} (Part)` : b.invoice_no))
              .join(', ')}`
          : 'Credited as On-Account Advance';
      const advNote =
        res.payment.unallocated_amount > 0 && res.settled_bills.length > 0
          ? ` • Advance: ${fmtInr(res.payment.unallocated_amount)}`
          : '';
      setBanner({
        type: 'success',
        text: `Recorded ${res.payment.receipt_no ?? ''} — ${fmtInr(res.payment.amount)} from ${res.payment.party_name}. ${settledSummary}${advNote}`,
      });
    },
    onError: (err) => {
      setModalError(err instanceof ApiError ? err.message : 'Failed to record payment');
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) =>
      apiFetch<{ receipt_no: string | null; amount: number }>(`/api/payments/${id}`, {
        method: 'DELETE',
      }),
    onSuccess: (res) => {
      invalidateAfterPaymentChange();
      setDeleteTarget(null);
      setBanner({
        type: 'success',
        text: `Reversed payment ${res.receipt_no ?? ''} (${fmtInr(res.amount)}). Adjusted bills have been reopened.`,
      });
    },
    onError: (err) => {
      setDeleteTarget(null);
      setBanner({
        type: 'error',
        text: err instanceof ApiError ? err.message : 'Failed to reverse payment',
      });
    },
  });

  const handleExportSummaries = async () => {
    setExporting(true);
    setBanner(null);
    try {
      await downloadExcelFromApi(
        `/api/payments/export/party-summaries${summaryQs}`,
        'Party_Wise_Payments_Summary.xlsx'
      );
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Could not export Excel',
      });
    } finally {
      setExporting(false);
    }
  };

  const handleExportHistory = async () => {
    setExporting(true);
    setBanner(null);
    try {
      await downloadExcelFromApi(
        `/api/payments/export/history${historyQs}`,
        'Received_Payments_Register.xlsx'
      );
    } catch (err) {
      setBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Could not export Excel',
      });
    } finally {
      setExporting(false);
    }
  };

  const handleWhatsAppShare = (p: PaymentHistoryItem) => {
    const firmName = user?.shop_settings?.firm_name || user?.tenant?.shop_name || 'Our Shop';
    const rawDigits = (p.party_mobile || '').replace(/\D/g, '');
    const phone = rawDigits.length === 10 ? `91${rawDigits}` : rawDigits;
    const summaryObj = allParties.find((x) => x.party_id === p.party_id);
    const remText = summaryObj
      ? summaryObj.remaining_due > 0
        ? `Remaining Payable: ${fmtInr(summaryObj.remaining_due)}`
        : summaryObj.advance_credit > 0
          ? `Advance Credit: ${fmtInr(summaryObj.advance_credit)}`
          : 'Account Status: Fully Settled (₹0.00)'
      : '';
    const msg = [
      `Namaste ${p.party_name},`,
      `Payment Receipt from *${firmName}*`,
      `Receipt No: ${p.receipt_no || '-'}`,
      `Date: ${fmtShortDate(p.paid_at)}`,
      `Amount Received: *${fmtInr(p.amount)}*`,
      `Mode: ${p.mode_label}${p.reference ? ` (Ref: ${p.reference})` : ''}`,
      `Adjusted Against: ${p.adjusted_against_label}`,
      remText,
      'Thank you for your business!',
    ]
      .filter(Boolean)
      .join('\n');

    const url = phone
      ? `https://wa.me/${phone}?text=${encodeURIComponent(msg)}`
      : `https://wa.me/?text=${encodeURIComponent(msg)}`;
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const hasHistoryFilters = Boolean(
    historyPartyId || historyFrom || historyTo || (historyMode && historyMode !== 'ALL')
  );

  const clearHistoryFilters = () => {
    setHistoryPartyId('');
    setHistoryFrom('');
    setHistoryTo('');
    setHistoryMode('ALL');
  };

  const handleSubmitReceive = (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    if (!selectedPartyId) {
      setModalError('Please select a retailer (party).');
      return;
    }
    if (!hasValidAmount) {
      setModalError('Enter a valid amount greater than ₹0.');
      return;
    }
    recordMutation.mutate();
  };

  return (
    <div className="space-y-4">
      <PageHeader
        icon={IndianRupee}
        title="Party Payments"
        subtitle="Track retailer dues and record lump-sum or bill payments"
        actions={
          canRecord ? (
            <button
              type="button"
              onClick={() => openReceiveForParty('')}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#C2410C] hover:bg-[#9A3412] text-white text-sm font-semibold shadow-xs transition-colors"
            >
              <Plus className="w-4 h-4" />
              Receive Payment
            </button>
          ) : null
        }
      />

      {banner && (
        <div
          className={`flex items-start justify-between gap-3 px-4 py-3 rounded-xl border text-sm ${
            banner.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          <div className="flex items-start gap-2">
            {banner.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0 text-emerald-600" />
            ) : (
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-red-600" />
            )}
            <span>{banner.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="text-current/70 hover:text-current p-0.5"
            aria-label="Dismiss"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* 4 Compact Semantic KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white border border-slate-200/80 rounded-2xl p-4 shadow-xs flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-amber-50 text-amber-700 flex items-center justify-center shrink-0">
            <Wallet className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 truncate">
              Total Market Receivable
            </p>
            <p className="text-lg font-bold text-slate-900 tabular-nums mt-0.5 truncate">
              {kpis ? fmtInr(kpis.total_receivable) : '—'}
            </p>
          </div>
        </div>

        <div className="bg-white border border-slate-200/80 rounded-2xl p-4 shadow-xs flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0">
            <IndianRupee className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 truncate">
              Collected Today
            </p>
            <p className="text-lg font-bold text-emerald-700 tabular-nums mt-0.5 truncate">
              {kpis ? fmtInr(kpis.collected_today) : '—'}
            </p>
          </div>
        </div>

        <div className="bg-white border border-slate-200/80 rounded-2xl p-4 shadow-xs flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-indigo-50 text-[#1E3A5F] flex items-center justify-center shrink-0">
            <TrendingUp className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 truncate">
              Collected This Month
            </p>
            <p className="text-lg font-bold text-[#1E3A5F] tabular-nums mt-0.5 truncate">
              {kpis ? fmtInr(kpis.collected_this_month) : '—'}
            </p>
          </div>
        </div>

        <div className="bg-white border border-slate-200/80 rounded-2xl p-4 shadow-xs flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-rose-50 text-rose-700 flex items-center justify-center shrink-0">
            <Users className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 truncate">
              Parties with Due
            </p>
            <p className="text-lg font-bold text-slate-900 tabular-nums mt-0.5">
              {kpis ? kpis.parties_with_due : '—'}
            </p>
          </div>
        </div>
      </div>

      {/* Main Card with 2 Tabs */}
      <section className="bg-white border border-slate-200/80 rounded-2xl shadow-xs overflow-hidden">
        {/* Tabs Header */}
        <div className="px-4 sm:px-5 pt-3 border-b border-slate-200 flex items-center gap-6">
          <button
            type="button"
            onClick={() => setActiveTab('balances')}
            className={`pb-3 text-sm font-semibold border-b-2 transition-colors ${
              activeTab === 'balances'
                ? 'border-[#1E3A5F] text-[#1E3A5F]'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            Party-Wise Balances
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('history')}
            className={`pb-3 text-sm font-semibold border-b-2 transition-colors ${
              activeTab === 'history'
                ? 'border-[#1E3A5F] text-[#1E3A5F]'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            Payment History
          </button>
        </div>

        {/* TAB 1: Party-Wise Balances */}
        {activeTab === 'balances' && (
          <div className="p-4 sm:p-5 space-y-4">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 flex-1">
                <SearchAutocomplete
                  value={summaryQuery}
                  onChange={setSummaryQuery}
                  options={allParties.map((p) => ({
                    value: p.party_name,
                    label: p.party_name,
                    sublabel: [p.city || p.state, p.mobile].filter(Boolean).join(' • ') || undefined,
                  }))}
                  placeholder="Search party, city, mobile..."
                  className="flex-1 max-w-sm"
                />

                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      ['ALL', 'All'],
                      ['DUE', 'Due'],
                      ['SETTLED', 'Settled'],
                      ['ADVANCE', 'Advance'],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setStatusFilter(val)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                        statusFilter === val
                          ? 'bg-[#1E3A5F] text-white border-[#1E3A5F]'
                          : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                disabled={exporting}
                onClick={handleExportSummaries}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-semibold transition-colors disabled:opacity-60 shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                Export Excel
              </button>
            </div>

            <div className="overflow-x-auto border border-slate-200 rounded-xl">
              <table className="w-full text-left border-collapse min-w-[820px]">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    <th className="py-2.5 px-3.5">Party Name</th>
                    <th className="py-2.5 px-3 text-right">Total Billed</th>
                    <th className="py-2.5 px-3 text-right">Returns (CN)</th>
                    <th className="py-2.5 px-3 text-right">Total Paid</th>
                    <th className="py-2.5 px-3 text-right">Remaining Due</th>
                    <th className="py-2.5 px-3">Last Payment</th>
                    <th className="py-2.5 px-3.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {summariesQuery.isLoading ? (
                    <TableRowsSkeleton cols={7} rows={6} />
                  ) : visibleParties.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-sm text-slate-500">
                        No parties match your current filter.
                      </td>
                    </tr>
                  ) : (
                    visibleParties.map((p) => (
                      <tr key={p.party_id} className="hover:bg-slate-50/70 transition-colors">
                        <td className="py-3 px-3.5">
                          <div className="font-semibold text-slate-900">{p.party_name}</div>
                          <div className="text-xs text-slate-500 mt-0.5">
                            {[p.city || p.state, p.mobile].filter(Boolean).join(' • ')}
                            {p.opening_balance > 0 && (
                              <span className="ml-1.5 text-slate-400">
                                (Op: {fmtInr(p.opening_balance)} {p.opening_balance_type})
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right font-medium text-slate-700 tabular-nums">
                          {fmtInr(p.total_billed)}
                        </td>
                        <td className="py-3 px-3 text-right text-slate-600 tabular-nums">
                          {p.total_credited > 0 ? fmtInr(p.total_credited) : '—'}
                        </td>
                        <td className="py-3 px-3 text-right font-medium text-emerald-700 tabular-nums">
                          {fmtInr(p.total_paid)}
                        </td>
                        <td className="py-3 px-3 text-right tabular-nums">
                          {p.status === 'DUE' ? (
                            <div className="inline-flex flex-col items-end">
                              <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-100 text-amber-900 border border-amber-200">
                                {fmtInr(p.remaining_due)}
                              </span>
                              {p.unpaid_invoices_count > 0 && (
                                <span className="text-[11px] text-slate-500 mt-0.5">
                                  {p.unpaid_invoices_count} unpaid bill
                                  {p.unpaid_invoices_count > 1 ? 's' : ''}
                                </span>
                              )}
                            </div>
                          ) : p.status === 'ADVANCE' ? (
                            <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-sky-100 text-sky-800 border border-sky-200">
                              Adv {fmtInr(p.advance_credit)}
                            </span>
                          ) : (
                            <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800">
                              Settled
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-3 text-xs text-slate-600">
                          {p.last_payment_date ? (
                            <div>
                              <div className="font-medium text-slate-800">
                                {fmtShortDate(p.last_payment_date)}
                              </div>
                              {p.last_payment_amount !== null && (
                                <div className="text-slate-500 tabular-nums">
                                  {fmtInr(p.last_payment_amount)}
                                </div>
                              )}
                            </div>
                          ) : (
                            <span className="text-slate-400">No payments yet</span>
                          )}
                        </td>
                        <td className="py-3 px-3.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {canRecord && (
                              <button
                                type="button"
                                onClick={() => openReceiveForParty(p.party_id)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#C2410C]/10 hover:bg-[#C2410C] text-[#C2410C] hover:text-white text-xs font-semibold transition-colors"
                              >
                                <IndianRupee className="w-3.5 h-3.5" />
                                Receive
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => openHistoryForParty(p.party_id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold transition-colors"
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
        )}

        {/* TAB 2: Payment History */}
        {activeTab === 'history' && (
          <div className="p-4 sm:p-5 space-y-4">
            <div className="bg-slate-50/80 border border-slate-200/80 rounded-xl p-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2.5 items-end">
                <div className="lg:col-span-3">
                  <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-1">
                    Party
                  </label>
                  <CustomSelect
                    value={historyPartyId}
                    onChange={setHistoryPartyId}
                    options={historyPartyOptions}
                    placeholder="All Parties"
                    searchable
                  />
                </div>
                <div className="lg:col-span-2">
                  <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-1">
                    From Date
                  </label>
                  <CustomDatePicker value={historyFrom} onChange={setHistoryFrom} placeholder="Start" />
                </div>
                <div className="lg:col-span-2">
                  <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-1">
                    To Date
                  </label>
                  <CustomDatePicker value={historyTo} onChange={setHistoryTo} placeholder="End" />
                </div>
                <div className="lg:col-span-2">
                  <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-1">
                    Mode
                  </label>
                  <CustomSelect
                    value={historyMode}
                    onChange={setHistoryMode}
                    options={MODE_FILTER_OPTIONS}
                    placeholder="All Modes"
                  />
                </div>
                <div className="lg:col-span-3 flex items-center gap-2 justify-end">
                  {hasHistoryFilters && (
                    <button
                      type="button"
                      onClick={clearHistoryFilters}
                      className="inline-flex items-center gap-1 px-3 py-2.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      Clear
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={exporting}
                    onClick={handleExportHistory}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-semibold disabled:opacity-60"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Export Excel
                  </button>
                </div>
              </div>
            </div>

            <div className="overflow-x-auto border border-slate-200 rounded-xl">
              <table className="w-full text-left border-collapse min-w-[1060px]">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    <th className="py-2.5 px-3">Date</th>
                    <th className="py-2.5 px-3">Receipt No</th>
                    <th className="py-2.5 px-3">Party</th>
                    <th className="py-2.5 px-3 text-right">Amount (₹)</th>
                    <th className="py-2.5 px-3">Mode</th>
                    <th className="py-2.5 px-3">Bank Account</th>
                    <th className="py-2.5 px-3">Reference / UTR</th>
                    <th className="py-2.5 px-3">Adjusted Against Bills</th>
                    <th className="py-2.5 px-3">Notes</th>
                    <th className="py-2.5 px-3">Recorded By</th>
                    <th className="py-2.5 px-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs sm:text-[13px]">
                  {historyQuery.isLoading ? (
                    <TableRowsSkeleton cols={11} rows={6} />
                  ) : payments.length === 0 ? (
                    <tr>
                      <td colSpan={11} className="py-10 text-center text-sm text-slate-500">
                        No payment receipts found for the selected filters.
                      </td>
                    </tr>
                  ) : (
                    payments.map((p) => (
                      <tr key={p.id} className="hover:bg-slate-50/70 transition-colors">
                        <td className="py-3 px-3 whitespace-nowrap text-slate-700">
                          {fmtShortDate(p.paid_at)}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <span className="font-mono text-xs font-semibold px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200">
                            {p.receipt_no || '—'}
                          </span>
                        </td>
                        <td className="py-3 px-3 font-semibold text-slate-900">{p.party_name}</td>
                        <td className="py-3 px-3 text-right font-bold text-emerald-700 tabular-nums whitespace-nowrap">
                          {fmtInr(p.amount)}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <span
                            className={`inline-flex px-2 py-0.5 rounded-full text-[11px] font-semibold border ${modePillClass(
                              p.mode
                            )}`}
                          >
                            {p.mode_label}
                          </span>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap text-xs text-slate-700">
                          {p.mode.toUpperCase() === 'CASH' ? (
                            <span className="text-slate-500">Cash</span>
                          ) : p.bank_account ? (
                            <span className="font-medium text-slate-800">{p.bank_account.label}</span>
                          ) : (
                            <span className="text-slate-400">Bank / UPI</span>
                          )}
                        </td>
                        <td className="py-3 px-3 font-mono text-xs text-slate-600">
                          {p.reference || '—'}
                        </td>
                        <td className="py-3 px-3">
                          <div className="flex flex-wrap gap-1">
                            {p.allocations.map((a) => (
                              <span
                                key={`${p.id}-${a.invoice_id}`}
                                title={`Adjusted ${fmtInr(a.allocated_amount)}`}
                                className="inline-flex items-center px-1.5 py-0.5 rounded bg-indigo-50 text-[#1E3A5F] border border-indigo-200/80 text-[11px] font-semibold"
                              >
                                {a.invoice_no}
                              </span>
                            ))}
                            {p.unallocated_amount > 0 && (
                              <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-sky-50 text-sky-800 border border-sky-200 text-[11px] font-semibold tabular-nums">
                                Adv {fmtInr(p.unallocated_amount)}
                              </span>
                            )}
                            {p.allocations.length === 0 && p.unallocated_amount <= 0 && (
                              <span className="text-xs text-slate-500">On-Account / Advance</span>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-xs text-slate-600 max-w-[180px] truncate">
                          {p.notes || '—'}
                        </td>
                        <td className="py-3 px-3 text-xs text-slate-600 whitespace-nowrap">
                          {p.recorded_by}
                        </td>
                        <td className="py-3 px-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => handleWhatsAppShare(p)}
                              title="Share receipt on WhatsApp"
                              className="p-1.5 rounded-lg text-emerald-600 hover:bg-emerald-50 border border-transparent hover:border-emerald-200 transition-colors"
                            >
                              <MessageCircle className="w-4 h-4" />
                            </button>
                            {isAdmin && (
                              <button
                                type="button"
                                onClick={() => setDeleteTarget(p)}
                                title="Reverse / delete payment"
                                className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50 border border-transparent hover:border-rose-200 transition-colors"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {/* + Receive Payment Modal (3-Second Counter Flow) */}
      {receiveOpen && (
        <div
          className="fixed inset-0 z-[65] bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3"
          onClick={closeReceiveModal}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="bg-white rounded-2xl shadow-2xl w-full max-w-xl max-h-[92dvh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 bg-[#1E3A5F] text-white flex items-center justify-between rounded-t-2xl">
              <div>
                <h2 className="text-base font-bold">Receive Party Payment</h2>
                <p className="text-xs text-white/75 mt-0.5">
                  Lump-sum or bill payment with FIFO auto-settlement
                </p>
              </div>
              <button
                type="button"
                onClick={closeReceiveModal}
                className="p-1.5 rounded-lg hover:bg-white/15"
                aria-label="Close modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmitReceive} className="p-5 space-y-4">
              {modalError && (
                <div className="rounded-xl px-3.5 py-2.5 bg-red-50 border border-red-200 text-red-700 text-xs font-medium flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{modalError}</span>
                </div>
              )}

              {/* Step 1: Select Retailer (Party) */}
              <div className="space-y-2">
                <label className="block text-xs font-bold uppercase tracking-wide text-slate-600">
                  1. Select Retailer (Party)
                </label>
                <CustomSelect
                  value={selectedPartyId}
                  onChange={(val) => {
                    setSelectedPartyId(val);
                    setModalError(null);
                  }}
                  options={partySelectOptions}
                  placeholder="Search & select party..."
                  searchable
                />

                {selectedParty && (
                  <div className="rounded-xl border border-indigo-200/80 bg-indigo-50/60 p-3 grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    <div>
                      <div className="text-[10px] font-bold uppercase text-slate-500">
                        Total Billed
                      </div>
                      <div className="text-xs sm:text-sm font-bold text-slate-800 tabular-nums mt-0.5">
                        {fmtInr(selectedParty.total_billed)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] font-bold uppercase text-slate-500">
                        Credit Notes
                      </div>
                      <div className="text-xs sm:text-sm font-bold text-slate-800 tabular-nums mt-0.5">
                        {fmtInr(selectedParty.total_credited)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] font-bold uppercase text-slate-500">
                        Paid So Far
                      </div>
                      <div className="text-xs sm:text-sm font-bold text-emerald-700 tabular-nums mt-0.5">
                        {fmtInr(selectedParty.total_paid)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] font-bold uppercase text-slate-500">
                        {selectedParty.remaining_due > 0
                          ? 'Remaining Payable'
                          : selectedParty.advance_credit > 0
                            ? 'Advance Credit'
                            : 'Balance'}
                      </div>
                      <div
                        className={`text-xs sm:text-sm font-extrabold tabular-nums mt-0.5 ${
                          selectedParty.remaining_due > 0
                            ? 'text-[#C2410C]'
                            : selectedParty.advance_credit > 0
                              ? 'text-sky-700'
                              : 'text-emerald-700'
                        }`}
                      >
                        {selectedParty.remaining_due > 0
                          ? fmtInr(selectedParty.remaining_due)
                          : selectedParty.advance_credit > 0
                            ? fmtInr(selectedParty.advance_credit)
                            : '₹0.00'}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Step 2: Amount Received Now */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="receive-amount-input"
                    className="block text-xs font-bold uppercase tracking-wide text-slate-600"
                  >
                    2. Amount Received Now (₹)
                  </label>
                  {selectedParty && selectedParty.remaining_due > 0 && (
                    <button
                      type="button"
                      onClick={() => setAmountInput(selectedParty.remaining_due.toFixed(2))}
                      className="px-2.5 py-1 rounded-full bg-amber-100 hover:bg-amber-200 text-amber-900 text-[11px] font-bold transition-colors tabular-nums"
                    >
                      Fill Full Due ({fmtInr(selectedParty.remaining_due)})
                    </button>
                  )}
                </div>

                <div className="relative">
                  <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-lg font-bold text-slate-400">
                    ₹
                  </span>
                  <input
                    id="receive-amount-input"
                    type="number"
                    min="0.01"
                    step="0.01"
                    placeholder="0.00"
                    value={amountInput}
                    onChange={(e) => setAmountInput(e.target.value)}
                    className="w-full pl-8 pr-4 py-3 text-xl font-bold text-slate-900 tabular-nums border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]"
                  />
                </div>

                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 text-xs">
                  {selectedParty && hasValidAmount ? (
                    projectedNet > 0.004 ? (
                      <span className="font-semibold text-amber-800 tabular-nums">
                        Remaining Payable After This Payment: {fmtInr(projectedNet)}
                      </span>
                    ) : projectedNet < -0.004 ? (
                      <span className="font-semibold text-sky-700 tabular-nums">
                        Advance Credit After This Payment: {fmtInr(Math.abs(projectedNet))}
                      </span>
                    ) : (
                      <span className="font-semibold text-emerald-700">
                        Account will be fully settled (₹0.00 due)
                      </span>
                    )
                  ) : (
                    <span className="text-slate-500">Enter the lump-sum or partial amount received</span>
                  )}
                </div>
                <p className="text-[11px] text-slate-500">
                  Automatically settles oldest unpaid bills first (FIFO).
                </p>
              </div>

              {/* Step 3: Payment Details */}
              <div className="space-y-3 pt-1 border-t border-slate-100">
                <p className="text-xs font-bold uppercase tracking-wide text-slate-600">
                  3. Payment Details
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1">
                      Payment Date
                    </label>
                    <input
                      type="date"
                      value={paidDate}
                      onChange={(e) => setPaidDate(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1">
                      Payment Mode
                    </label>
                    <select
                      value={payMode}
                      onChange={(e) => {
                        const next = e.target.value;
                        setPayMode(next);
                        if (next !== 'CASH' && !bankAccountId && defaultBankId) {
                          setBankAccountId(defaultBankId);
                        }
                      }}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]"
                    >
                      {STANDARD_MODES.map((m) => (
                        <option key={m.value} value={m.value}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {payMode !== 'CASH' && (
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <label className="block text-xs font-semibold text-slate-600">
                        Deposited Into Bank Account
                      </label>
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
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]"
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
                      <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                        No bank accounts configured yet. Payment will post to general Bank / UPI ledger.
                        {isAdmin ? ' Add accounts in Settings → Bank Accounts.' : ''}
                      </p>
                    )}
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    Reference / UTR / Cheque No. (Optional)
                  </label>
                  <input
                    type="text"
                    maxLength={120}
                    value={reference}
                    onChange={(e) => setReference(e.target.value)}
                    placeholder="e.g., UTR123456789 or Cheque #004521"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    Notes (Optional)
                  </label>
                  <input
                    type="text"
                    maxLength={300}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="e.g., Received via PhonePe at shop counter"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={closeReceiveModal}
                  className="px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-sm font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!selectedPartyId || !hasValidAmount || recordMutation.isPending}
                  className="px-5 py-2.5 rounded-xl bg-[#C2410C] hover:bg-[#9A3412] text-white text-sm font-bold disabled:opacity-50 transition-colors"
                >
                  {recordMutation.isPending ? 'Recording...' : 'Record Payment'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Admin Delete / Reverse Confirmation Modal */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-[70] bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3"
          onClick={() => setDeleteTarget(null)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="bg-white rounded-2xl shadow-2xl w-full max-w-md p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-rose-100 text-rose-700 flex items-center justify-center shrink-0">
                <Trash2 className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900">Reverse Payment?</h3>
                <p className="text-xs text-slate-600 mt-1">
                  This will delete receipt{' '}
                  <span className="font-mono font-semibold text-slate-800">
                    {deleteTarget.receipt_no || '—'}
                  </span>{' '}
                  of <span className="font-bold">{fmtInr(deleteTarget.amount)}</span> from{' '}
                  <span className="font-semibold">{deleteTarget.party_name}</span>. All invoices
                  adjusted by this payment will automatically reopen to their prior balance.
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-sm font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleteMutation.isPending}
                onClick={() => deleteMutation.mutate(deleteTarget.id)}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-sm font-bold disabled:opacity-50"
              >
                {deleteMutation.isPending ? 'Reversing...' : 'Reverse Payment'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
