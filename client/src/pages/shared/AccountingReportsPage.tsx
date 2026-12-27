import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Archive,
  BookOpen,
  Boxes,
  Calculator,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  Eye,
  FileCheck2,
  FileSpreadsheet,
  FileText,
  Filter,
  IndianRupee,
  Landmark,
  MessageCircle,
  PackageMinus,
  ReceiptText,
  RotateCcw,
  Settings2,
  SlidersHorizontal,
  TrendingUp,
  Upload,
  Wallet,
  X,
} from 'lucide-react';
import { CustomDatePicker } from '../../components/ui/CustomDatePicker';
import { CustomSelect } from '../../components/ui/CustomSelect';
import { PageHeader } from '../../components/ui/PageHeader';
import { CardGridSkeleton, TableRowsSkeleton } from '../../components/ui/Skeleton';
import { TallyStatementView, type TallyStatement } from '../../components/TallyStatementView';
import { useBackClose } from '../../hooks/useBackClose';
import { ApiError, apiFetch } from '../../lib/api';
import { isAdminLike } from '../../lib/constants';
import { fetchAuthorizedDownload, triggerBlobDownload } from '../../lib/pdfDownload';
import { useAuthStore } from '../../stores/authStore';

type PeriodPreset = 'today' | 'this_month' | 'last_month' | 'this_quarter' | 'fy' | 'custom';
type SoftwarePreset = 'UNIVERSAL' | 'MIRACLE' | 'TALLY' | 'BUSY' | 'ZOHO';
type HubTab = 'books' | 'registers' | 'outstanding' | 'stock' | 'gst' | 'final';

type ReportKey =
  | 'sales-vouchers'
  | 'credit-notes'
  | 'receipt-vouchers'
  | 'party-master'
  | 'reconciliation'
  | 'closing-stock'
  | 'gstr1-summary'
  | 'party-ledger'
  | 'day-book'
  | 'cash-book'
  | 'bank-book'
  | 'purchase-register'
  | 'debit-notes'
  | 'supplier-payments'
  | 'expense-register'
  | 'outstanding-receivable'
  | 'outstanding-payable'
  | 'stock-ledger'
  | 'slow-moving-stock'
  | 'sales-purchase-margin'
  | 'purchase-itc-register'
  | 'gstr3b-net'
  | 'trial-balance'
  | 'trading-pl'
  | 'balance-sheet';

interface AccountingConfig {
  defaultSoftwarePreset: SoftwarePreset;
  partyAccountGroup: string;
  salesLedgerLocalTemplate: string;
  salesLedgerIgstTemplate: string;
  salesReturnLedger: string;
  chargesLedger: string;
  roundOffLedger: string;
  cashLedger: string;
  bankLedger: string;
}

interface ValidationWarning {
  severity: 'error' | 'warning';
  code: string;
  entityType: string;
  entityId: string;
  label: string;
  message: string;
}

interface OverviewResponse {
  period: { fromDate: string; toDate: string; label: string };
  preset: SoftwarePreset;
  accountingConfig: AccountingConfig;
  availableGstRates: number[];
  parties: Array<{ id: string; label: string }>;
  suppliers: Array<{ id: string; label: string }>;
  bankAccounts?: Array<{ id: string; label: string; is_default: boolean }>;
  companies: Array<{ id: string; label: string }>;
  categories: Array<{ id: string; label: string }>;
  cities: string[];
  states: string[];
  kpis: {
    gross_sales: number;
    active_credit_notes: number;
    net_sales: number;
    net_gst_liability: number;
    payments_received: number;
    closing_stock_value: number;
    total_purchases: number;
    eligible_itc: number;
    net_gst_payable: number;
    total_expenses: number;
    invoice_count: number;
    purchase_count: number;
    credit_note_count: number;
    debit_note_count: number;
    cancelled_credit_note_count: number;
    payment_count: number;
  };
  counts: Record<string, number>;
  warnings: ValidationWarning[];
}

interface ColumnMeta {
  key: string;
  label: string;
  kind: 'text' | 'currency' | 'int' | 'rate';
}

interface PreviewResponse {
  reportKey: ReportKey;
  title: string;
  sheetName: string;
  allSheets: Array<{ sheetName: string; rowCount: number }>;
  columns: ColumnMeta[];
  rows: Array<Record<string, string | number>>;
  totalsRow: Record<string, string | number> | null;
  tallyStatement?: TallyStatement | null;
  pagination: {
    page: number;
    pageSize: number;
    totalRows: number;
    totalPages: number;
  };
}

interface Gstr2bReconcileResult {
  summary: {
    matched: number;
    value_mismatch: number;
    missing_in_books: number;
    missing_in_2b: number;
  };
  rows: Array<{
    status: string;
    supplier_gstin: string;
    supplier_name: string;
    invoice_no: string;
    books_tax: number;
    portal_tax: number;
    diff: number;
  }>;
}

const DEFAULT_CONFIG: AccountingConfig = {
  defaultSoftwarePreset: 'UNIVERSAL',
  partyAccountGroup: 'Sundry Debtors',
  salesLedgerLocalTemplate: 'GST Sales {rate}% Local',
  salesLedgerIgstTemplate: 'GST Sales {rate}% IGST',
  salesReturnLedger: 'Sales Return (GST)',
  chargesLedger: 'Freight & Packing Charges',
  roundOffLedger: 'Round Off',
  cashLedger: 'Cash',
  bankLedger: 'Bank / UPI',
};

const SOFTWARE_OPTIONS: Array<{ value: SoftwarePreset; label: string }> = [
  { value: 'UNIVERSAL', label: 'Universal Excel' },
  { value: 'MIRACLE', label: 'Miracle' },
  { value: 'TALLY', label: 'TallyPrime' },
  { value: 'BUSY', label: 'BUSY' },
  { value: 'ZOHO', label: 'Zoho Books' },
];

const TABS: Array<{ id: HubTab; label: string }> = [
  { id: 'books', label: 'Account Books' },
  { id: 'registers', label: 'Sales & Purchase Registers' },
  { id: 'outstanding', label: 'Outstanding (Ageing)' },
  { id: 'stock', label: 'Stock & Analysis' },
  { id: 'gst', label: 'GST Returns & ITC' },
  { id: 'final', label: 'Final Accounts' },
];

function getIstParts(date = new Date()) {
  const ist = new Date(date.getTime() + 5.5 * 60 * 60 * 1000);
  return { y: ist.getUTCFullYear(), m: ist.getUTCMonth(), d: ist.getUTCDate() };
}

const pad2 = (n: number) => String(n).padStart(2, '0');
const fmtYmd = (y: number, mZero: number, d: number) => `${y}-${pad2(mZero + 1)}-${pad2(d)}`;

function currentFyStartYear(): number {
  const { y, m } = getIstParts();
  return m >= 3 ? y : y - 1;
}

function fyDates(fyStartYear: number): { from: string; to: string } {
  return { from: fmtYmd(fyStartYear, 3, 1), to: fmtYmd(fyStartYear + 1, 2, 31) };
}

function presetDates(
  preset: Exclude<PeriodPreset, 'custom'>,
  fyStartYear: number
): { from: string; to: string } {
  const { y, m, d } = getIstParts();
  if (preset === 'today') {
    const today = fmtYmd(y, m, d);
    return { from: today, to: today };
  }
  if (preset === 'this_month') {
    const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    return { from: fmtYmd(y, m, 1), to: fmtYmd(y, m, lastDay) };
  }
  if (preset === 'last_month') {
    const prev = new Date(Date.UTC(y, m - 1, 1));
    const py = prev.getUTCFullYear();
    const pm = prev.getUTCMonth();
    const lastDay = new Date(Date.UTC(py, pm + 1, 0)).getUTCDate();
    return { from: fmtYmd(py, pm, 1), to: fmtYmd(py, pm, lastDay) };
  }
  if (preset === 'this_quarter') {
    const qStartMonth = Math.floor(m / 3) * 3;
    const qEndDate = new Date(Date.UTC(y, qStartMonth + 3, 0));
    return {
      from: fmtYmd(y, qStartMonth, 1),
      to: fmtYmd(qEndDate.getUTCFullYear(), qEndDate.getUTCMonth(), qEndDate.getUTCDate()),
    };
  }
  return fyDates(fyStartYear);
}

const fmtInr = (n: number) =>
  `₹${(Number(n) || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

function formatPreviewCell(col: ColumnMeta, raw: string | number | undefined) {
  if (raw === undefined || raw === null || raw === '') return '—';
  if (col.kind === 'currency' && typeof raw === 'number') {
    return raw.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  if (col.kind === 'int' && typeof raw === 'number') {
    return raw.toLocaleString('en-IN');
  }
  return String(raw);
}

export function AccountingReportsPage() {
  const user = useAuthStore((s) => s.user);
  const canEditConfig = isAdminLike(user?.role ?? 'WORKER');
  const queryClient = useQueryClient();

  const defaultFy = useMemo(() => currentFyStartYear(), []);
  const [activeTab, setActiveTab] = useState<HubTab>('books');
  const [fyStartYear, setFyStartYear] = useState<number>(defaultFy);
  const [periodPreset, setPeriodPreset] = useState<PeriodPreset>('this_month');
  const initialDates = useMemo(() => presetDates('this_month', defaultFy), [defaultFy]);

  const [fromDate, setFromDate] = useState<string>(initialDates.from);
  const [toDate, setToDate] = useState<string>(initialDates.to);
  const [searchFilter, setSearchFilter] = useState<string>('');
  const [preset, setPreset] = useState<SoftwarePreset | ''>('');
  const [accountGroup, setAccountGroup] = useState<'ALL' | 'DEBTORS' | 'CREDITORS'>('ALL');
  const [partyId, setPartyId] = useState<string>('');
  const [supplierId, setSupplierId] = useState<string>('');
  const [bankAccountId, setBankAccountId] = useState<string>('');
  const [cityFilter, setCityFilter] = useState<string>('');
  const [stateFilter, setStateFilter] = useState<string>('');
  const [companyId, setCompanyId] = useState<string>('');
  const [categoryId, setCategoryId] = useState<string>('');
  const [customerType, setCustomerType] = useState<'ALL' | 'B2B' | 'B2C'>('ALL');
  const [supplyType, setSupplyType] = useState<'ALL' | 'INTRA' | 'INTER'>('ALL');
  const [gstRate, setGstRate] = useState<string>('ALL');
  const [paymentMode, setPaymentMode] = useState<string>('ALL');
  const [voucherType, setVoucherType] = useState<string>('ALL');

  const [salesViewMode, setSalesViewMode] = useState<
    'bill_wise' | 'item_wise' | 'party_wise' | 'month_wise' | 'brand_wise'
  >('bill_wise');
  const [purchaseViewMode, setPurchaseViewMode] = useState<
    'bill_wise' | 'item_wise' | 'party_wise' | 'month_wise'
  >('bill_wise');
  const [slowDays, setSlowDays] = useState<30 | 60 | 90>(30);
  const [partyScope, setPartyScope] = useState<'active_in_period' | 'all_active'>('active_in_period');

  const [moreFiltersOpen, setMoreFiltersOpen] = useState(false);
  const [warningsOpen, setWarningsOpen] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  const [configForm, setConfigForm] = useState<AccountingConfig>(DEFAULT_CONFIG);
  const [configMsg, setConfigMsg] = useState<string | null>(null);
  const [downloadMsg, setDownloadMsg] = useState<string | null>(null);
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);

  const [previewReport, setPreviewReport] = useState<ReportKey | null>(null);
  const [previewOverrideView, setPreviewOverrideView] = useState<string | undefined>(undefined);
  const [previewPage, setPreviewPage] = useState<number>(1);
  const [previewSearch, setPreviewSearch] = useState<string>('');

  const [gstr2bModalOpen, setGstr2bModalOpen] = useState(false);
  const [gstr2bResult, setGstr2bResult] = useState<Gstr2bReconcileResult | null>(null);
  const [gstr2bError, setGstr2bError] = useState<string | null>(null);

  useBackClose(previewReport !== null, () => setPreviewReport(null));
  useBackClose(configOpen, () => setConfigOpen(false));
  useBackClose(gstr2bModalOpen, () => setGstr2bModalOpen(false));

  const applyPreset = (p: Exclude<PeriodPreset, 'custom'>) => {
    setPeriodPreset(p);
    const d = presetDates(p, fyStartYear);
    setFromDate(d.from);
    setToDate(d.to);
  };

  const resetExtraFilters = () => {
    setFyStartYear(defaultFy);
    setAccountGroup('ALL');
    setPartyId('');
    setSupplierId('');
    setBankAccountId('');
    setCityFilter('');
    setStateFilter('');
    setCompanyId('');
    setCategoryId('');
    setCustomerType('ALL');
    setSupplyType('ALL');
    setGstRate('ALL');
    setPaymentMode('ALL');
    setVoucherType('ALL');
  };

  const activeExtraFilterCount = useMemo(() => {
    let c = 0;
    if (fyStartYear !== defaultFy) c += 1;
    if (accountGroup !== 'ALL') c += 1;
    if (partyId) c += 1;
    if (supplierId) c += 1;
    if (bankAccountId) c += 1;
    if (cityFilter) c += 1;
    if (stateFilter) c += 1;
    if (companyId) c += 1;
    if (categoryId) c += 1;
    if (customerType !== 'ALL') c += 1;
    if (supplyType !== 'ALL') c += 1;
    if (gstRate !== 'ALL') c += 1;
    if (paymentMode !== 'ALL') c += 1;
    if (voucherType !== 'ALL') c += 1;
    return c;
  }, [
    fyStartYear,
    defaultFy,
    accountGroup,
    partyId,
    supplierId,
    bankAccountId,
    cityFilter,
    stateFilter,
    companyId,
    categoryId,
    customerType,
    supplyType,
    gstRate,
    paymentMode,
    voucherType,
  ]);

  const baseQueryParams = useMemo(() => {
    const sp = new URLSearchParams();
    if (fromDate) sp.set('from', fromDate);
    if (toDate) sp.set('to', toDate);
    if (searchFilter.trim()) sp.set('search', searchFilter.trim());
    if (accountGroup !== 'ALL') sp.set('accountGroup', accountGroup);
    if (partyId) sp.set('partyId', partyId);
    if (supplierId) sp.set('supplierId', supplierId);
    if (bankAccountId) sp.set('bankAccountId', bankAccountId);
    if (cityFilter) sp.set('city', cityFilter);
    if (stateFilter) sp.set('state', stateFilter);
    if (companyId) sp.set('companyId', companyId);
    if (categoryId) sp.set('categoryId', categoryId);
    if (customerType !== 'ALL') sp.set('customerType', customerType);
    if (supplyType !== 'ALL') sp.set('supplyType', supplyType);
    if (gstRate !== 'ALL') sp.set('gstRate', gstRate);
    if (paymentMode !== 'ALL') sp.set('paymentMode', paymentMode);
    if (voucherType !== 'ALL') sp.set('voucherType', voucherType);
    if (preset) sp.set('preset', preset);
    sp.set('mode', salesViewMode === 'item_wise' ? 'item_wise' : 'bill_wise');
    sp.set('slowDays', String(slowDays));
    sp.set('partyScope', partyScope);
    return sp.toString();
  }, [
    fromDate,
    toDate,
    searchFilter,
    accountGroup,
    partyId,
    supplierId,
    bankAccountId,
    cityFilter,
    stateFilter,
    companyId,
    categoryId,
    customerType,
    supplyType,
    gstRate,
    paymentMode,
    voucherType,
    preset,
    salesViewMode,
    slowDays,
    partyScope,
  ]);

  const overviewQuery = useQuery<OverviewResponse>({
    queryKey: ['accounting-overview', baseQueryParams],
    queryFn: () => apiFetch<OverviewResponse>(`/api/accounting/overview?${baseQueryParams}`),
    staleTime: 20_000,
  });

  useEffect(() => {
    if (overviewQuery.data?.accountingConfig) {
      setConfigForm(overviewQuery.data.accountingConfig);
      if (!preset) setPreset(overviewQuery.data.accountingConfig.defaultSoftwarePreset);
    }
  }, [overviewQuery.data?.accountingConfig]); // eslint-disable-line react-hooks/exhaustive-deps

  const previewParams = useMemo(() => {
    const sp = new URLSearchParams(baseQueryParams);
    if (previewOverrideView) sp.set('viewMode', previewOverrideView);
    return sp.toString();
  }, [baseQueryParams, previewOverrideView]);

  const previewQuery = useQuery<PreviewResponse>({
    queryKey: ['accounting-preview', previewReport, previewParams, previewPage],
    queryFn: () =>
      apiFetch<PreviewResponse>(
        `/api/accounting/preview/${previewReport}?${previewParams}&page=${previewPage}&pageSize=50`
      ),
    enabled: previewReport !== null,
  });

  const saveConfigMutation = useMutation({
    mutationFn: (payload: AccountingConfig) =>
      apiFetch<{ config: AccountingConfig }>('/api/accounting/config', {
        method: 'PUT',
        body: JSON.stringify(payload),
      }),
    onSuccess: (res) => {
      setConfigForm(res.config);
      setPreset(res.config.defaultSoftwarePreset);
      setConfigMsg('Ledger mapping saved.');
      void queryClient.invalidateQueries({ queryKey: ['accounting-overview'] });
    },
    onError: (err) => setConfigMsg(err instanceof Error ? err.message : 'Unable to save mapping'),
  });

  const gstr2bMutation = useMutation({
    mutationFn: async (file: File) => {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('from', fromDate);
      fd.append('to', toDate);
      return apiFetch<Gstr2bReconcileResult>('/api/accounting/gstr2b-reconcile', {
        method: 'POST',
        body: fd,
      });
    },
    onSuccess: (res) => {
      setGstr2bError(null);
      setGstr2bResult(res);
    },
    onError: (err) =>
      setGstr2bError(err instanceof ApiError ? err.message : 'Failed to reconcile GSTR-2B file'),
  });

  const triggerDownload = async (endpoint: string, fallbackName: string, key: string) => {
    setDownloadMsg(null);
    setDownloadingKey(key);
    try {
      const { blob, filename } = await fetchAuthorizedDownload(endpoint, fallbackName);
      triggerBlobDownload(blob, filename);
    } catch (err) {
      setDownloadMsg(err instanceof Error ? err.message : 'Export failed');
    } finally {
      setDownloadingKey(null);
    }
  };

  const handleExportReport = (reportKey: ReportKey, format: 'xlsx' | 'pdf', viewOverride?: string) => {
    const sp = new URLSearchParams(baseQueryParams);
    if (viewOverride) sp.set('viewMode', viewOverride);
    sp.set('format', format);
    void triggerDownload(
      `/api/accounting/export/${reportKey}?${sp.toString()}`,
      `${reportKey}.${format}`,
      `${reportKey}:${format}`
    );
  };

  const handleDownloadCompleteZip = () => {
    const rawFirm = user?.shop_settings?.firm_name || user?.tenant?.shop_name || 'Wholesale_Shop';
    const safeFirm = rawFirm.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'Wholesale_Shop';
    void triggerDownload(
      `/api/accounting/export/complete-pack?${baseQueryParams}`,
      `${safeFirm}_Accounting_Pack_${fromDate}_to_${toDate}.zip`,
      'complete-zip'
    );
  };

  const handleWhatsAppLedgerShare = () => {
    const kpis = overviewQuery.data?.kpis;
    const selectedParty = overviewQuery.data?.parties.find((p) => p.id === partyId)?.label;
    const selectedSup = overviewQuery.data?.suppliers.find((s) => s.id === supplierId)?.label;
    const firm = user?.shop_settings?.firm_name || 'Wholesale Shop';
    const lines = [
      `*${firm} — Account Statement (${fromDate} to ${toDate})*`,
      ...(selectedParty ? [`Party: ${selectedParty}`] : []),
      ...(selectedSup ? [`Supplier: ${selectedSup}`] : []),
      ...(kpis
        ? [
            `Net Sales: ${fmtInr(kpis.net_sales)}`,
            `Receipts: ${fmtInr(kpis.payments_received)}`,
            `Net Purchases: ${fmtInr(kpis.total_purchases)}`,
          ]
        : []),
      `Please verify and reply if any discrepancy.`,
    ];
    window.open(`https://wa.me/?text=${encodeURIComponent(lines.join('\n'))}`, '_blank', 'noopener,noreferrer');
  };

  const openPreview = (reportKey: ReportKey, viewOverride?: string) => {
    setPreviewReport(reportKey);
    setPreviewOverrideView(viewOverride);
    setPreviewPage(1);
    setPreviewSearch('');
  };

  const overview = overviewQuery.data;
  const kpis = overview?.kpis;
  const warnings = overview?.warnings ?? [];

  const filteredPreviewRows = useMemo(() => {
    const rows = previewQuery.data?.rows ?? [];
    const q = previewSearch.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) =>
      Object.values(r).some((val) => String(val ?? '').toLowerCase().includes(q))
    );
  }, [previewQuery.data?.rows, previewSearch]);

  const countOf = (k: ReportKey) => overview?.counts?.[k] ?? 0;

  return (
    <div className="space-y-5">
      <PageHeader
        icon={FileSpreadsheet}
        title="Accounting & GST Reports"
        subtitle="Complete Miracle-equivalent account books, registers, ageing, ITC, GSTR-1/3B & Final Accounts"
        actions={
          <div className="flex flex-wrap items-center gap-2.5">
            {canEditConfig && (
              <button
                type="button"
                onClick={() => {
                  setConfigMsg(null);
                  setConfigOpen(true);
                }}
                className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs sm:text-sm font-semibold transition-colors cursor-pointer"
              >
                <Settings2 className="w-4 h-4 text-[#1E3A5F]" />
                Ledger Mapping
              </button>
            )}
            <button
              type="button"
              disabled={downloadingKey === 'complete-zip'}
              onClick={handleDownloadCompleteZip}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#C2410C] hover:bg-[#9A3412] disabled:bg-slate-200 disabled:text-slate-400 text-white text-xs sm:text-sm font-semibold shadow-xs transition-colors cursor-pointer"
            >
              <Archive className="w-4 h-4" />
              {downloadingKey === 'complete-zip'
                ? 'Building Year-End Pack...'
                : 'Download Year-End Pack (.zip)'}
            </button>
          </div>
        }
      />

      {downloadMsg && (
        <div className="rounded-xl bg-red-50 border border-red-200 px-4 py-2.5 text-xs text-red-700">
          {downloadMsg}
        </div>
      )}

      {/* Miracle-Style Universal Filter Bar */}
      <section className="bg-white border border-slate-200/80 rounded-2xl p-4 sm:p-5 shadow-xs space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ['today', 'Today'],
                ['this_month', 'This Month'],
                ['last_month', 'Last Month'],
                ['this_quarter', 'This Quarter'],
                ['fy', `Full FY`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => applyPreset(key)}
                className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-colors ${
                  periodPreset === key
                    ? 'bg-[#1E3A5F] text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setPeriodPreset('custom')}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold ${
                periodPreset === 'custom'
                  ? 'bg-[#1E3A5F] text-white'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              Custom
            </button>
          </div>

          <button
            type="button"
            onClick={() => setMoreFiltersOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-[#1E3A5F]" />
            More Filters
            {activeExtraFilterCount > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-[#C2410C] text-white text-[10px] font-bold">
                {activeExtraFilterCount}
              </span>
            )}
            {moreFiltersOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        </div>

        {/* Always-Visible Row */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">From Date</label>
            <CustomDatePicker
              value={fromDate}
              onChange={(v) => {
                setPeriodPreset('custom');
                setFromDate(v);
              }}
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">To Date</label>
            <CustomDatePicker
              value={toDate}
              onChange={(v) => {
                setPeriodPreset('custom');
                setToDate(v);
              }}
            />
          </div>
          <div className="lg:col-span-2">
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Quick Search (Party / Supplier / Bill No)
            </label>
            <div className="relative">
              <Filter className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                value={searchFilter}
                onChange={(e) => setSearchFilter(e.target.value)}
                placeholder="Filter by retailer, mill name, or voucher number..."
                className="w-full h-10 pl-8 pr-3 text-sm border border-slate-300 rounded-xl"
              />
            </div>
          </div>
        </div>

        {/* Collapsible Miracle More Filters */}
        {moreFiltersOpen && (
          <div className="pt-3 border-t border-slate-200 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Account Group</label>
              <CustomSelect
                label="Account Group"
                value={accountGroup}
                onChange={(v) => setAccountGroup(v as typeof accountGroup)}
                options={[
                  { value: 'ALL', label: 'All Accounts' },
                  { value: 'DEBTORS', label: 'Retailers (Sundry Debtors)' },
                  { value: 'CREDITORS', label: 'Factories (Sundry Creditors)' },
                ]}
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Retailer (Party)</label>
              <CustomSelect
                label="Party"
                value={partyId}
                onChange={setPartyId}
                searchable
                options={[
                  { value: '', label: 'All Retailers' },
                  ...(overview?.parties ?? []).map((p) => ({ value: p.id, label: p.label })),
                ]}
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Factory (Supplier)</label>
              <CustomSelect
                label="Supplier"
                value={supplierId}
                onChange={setSupplierId}
                searchable
                options={[
                  { value: '', label: 'All Suppliers' },
                  ...(overview?.suppliers ?? []).map((s) => ({ value: s.id, label: s.label })),
                ]}
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Bank Account</label>
              <CustomSelect
                label="Bank Account"
                value={bankAccountId}
                onChange={setBankAccountId}
                searchable
                options={[
                  { value: '', label: 'All Bank Accounts' },
                  ...(overview?.bankAccounts ?? []).map((b) => ({
                    value: b.id,
                    label: b.is_default ? `${b.label} ★` : b.label,
                  })),
                ]}
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Export Format</label>
              <CustomSelect
                label="Format"
                value={preset || 'UNIVERSAL'}
                onChange={(v) => setPreset(v as SoftwarePreset)}
                options={SOFTWARE_OPTIONS}
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">GST Type</label>
              <CustomSelect
                label="GST Type"
                value={customerType}
                onChange={(v) => setCustomerType(v as 'ALL' | 'B2B' | 'B2C')}
                options={[
                  { value: 'ALL', label: 'All (B2B + B2C)' },
                  { value: 'B2B', label: 'B2B (GSTIN)' },
                  { value: 'B2C', label: 'B2C (Unregistered)' },
                ]}
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Supply Type</label>
              <CustomSelect
                label="Supply Type"
                value={supplyType}
                onChange={(v) => setSupplyType(v as 'ALL' | 'INTRA' | 'INTER')}
                options={[
                  { value: 'ALL', label: 'All Supplies' },
                  { value: 'INTRA', label: 'Local (CGST+SGST)' },
                  { value: 'INTER', label: 'Interstate (IGST)' },
                ]}
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">GST Slab</label>
              <CustomSelect
                label="GST Slab"
                value={gstRate}
                onChange={setGstRate}
                options={[
                  { value: 'ALL', label: 'All GST Slabs' },
                  ...(overview?.availableGstRates ?? [5, 12, 18]).map((r) => ({
                    value: String(r),
                    label: `${r}% GST`,
                  })),
                ]}
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Payment Mode</label>
              <CustomSelect
                label="Payment Mode"
                value={paymentMode}
                onChange={setPaymentMode}
                options={[
                  { value: 'ALL', label: 'All Modes' },
                  { value: 'CASH', label: 'Cash' },
                  { value: 'UPI', label: 'UPI' },
                  { value: 'NEFT', label: 'NEFT' },
                  { value: 'RTGS', label: 'RTGS' },
                  { value: 'CHEQUE', label: 'Cheque' },
                  { value: 'BANK', label: 'Bank' },
                ]}
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Voucher Type (Day Book)</label>
              <CustomSelect
                label="Voucher Type"
                value={voucherType}
                onChange={setVoucherType}
                options={[
                  { value: 'ALL', label: 'All Vouchers' },
                  { value: 'SALES', label: 'Sales' },
                  { value: 'PURCHASE', label: 'Purchases' },
                  { value: 'RECEIPT', label: 'Customer Receipts' },
                  { value: 'SUPPLIER_PAYMENT', label: 'Supplier Payments' },
                  { value: 'CREDIT_NOTE', label: 'Credit Notes' },
                  { value: 'DEBIT_NOTE', label: 'Debit Notes' },
                  { value: 'EXPENSE', label: 'Expenses' },
                ]}
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">City</label>
              <CustomSelect
                label="City"
                value={cityFilter}
                onChange={setCityFilter}
                searchable
                options={[
                  { value: '', label: 'All Cities' },
                  ...(overview?.cities ?? []).map((c) => ({ value: c, label: c })),
                ]}
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">State</label>
              <CustomSelect
                label="State"
                value={stateFilter}
                onChange={setStateFilter}
                searchable
                options={[
                  { value: '', label: 'All States' },
                  ...(overview?.states ?? []).map((s) => ({ value: s, label: s })),
                ]}
              />
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={resetExtraFilters}
                className="h-10 inline-flex items-center gap-1.5 px-4 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reset Filters
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Semantic KPI Summary Cards + GST Integrity Banner */}
      {overviewQuery.isLoading ? (
        <CardGridSkeleton count={4} colsClass="grid-cols-1 sm:grid-cols-2 lg:grid-cols-4" />
      ) : (
        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-emerald-50/70 border border-emerald-200 border-l-4 border-l-emerald-600 rounded-2xl p-4 shadow-xs">
            <div className="flex items-center justify-between text-emerald-800 text-xs font-semibold uppercase">
              <span>Net Sales (Excl. Returns)</span>
              <IndianRupee className="w-4 h-4" />
            </div>
            <p className="mt-1.5 text-2xl font-extrabold text-slate-900 tabular-nums">
              {fmtInr(kpis?.net_sales ?? 0)}
            </p>
            <p className="text-[11px] text-slate-600 mt-1">
              {kpis?.invoice_count ?? 0} bills • {kpis?.credit_note_count ?? 0} credit notes
            </p>
          </div>

          <div className="bg-amber-50/70 border border-amber-200 border-l-4 border-l-amber-600 rounded-2xl p-4 shadow-xs">
            <div className="flex items-center justify-between text-amber-800 text-xs font-semibold uppercase">
              <span>Net Purchases (Less DN)</span>
              <ReceiptText className="w-4 h-4" />
            </div>
            <p className="mt-1.5 text-2xl font-extrabold text-slate-900 tabular-nums">
              {fmtInr(kpis?.total_purchases ?? 0)}
            </p>
            <p className="text-[11px] text-slate-600 mt-1">
              {kpis?.purchase_count ?? 0} factory bills • {kpis?.debit_note_count ?? 0} debit notes
            </p>
          </div>

          <div className="bg-indigo-50/70 border border-indigo-200 border-l-4 border-l-[#1E3A5F] rounded-2xl p-4 shadow-xs">
            <div className="flex items-center justify-between text-[#1E3A5F] text-xs font-semibold uppercase">
              <span>Net GST Payable (Out - ITC)</span>
              <Landmark className="w-4 h-4" />
            </div>
            <p className="mt-1.5 text-2xl font-extrabold text-slate-900 tabular-nums">
              {fmtInr(kpis?.net_gst_payable ?? 0)}
            </p>
            <p className="text-[11px] text-slate-600 mt-1">
              Output {fmtInr(kpis?.net_gst_liability ?? 0)} − ITC {fmtInr(kpis?.eligible_itc ?? 0)}
            </p>
          </div>

          <div className="bg-violet-50/70 border border-violet-200 border-l-4 border-l-violet-600 rounded-2xl p-4 shadow-xs">
            <div className="flex items-center justify-between text-violet-800 text-xs font-semibold uppercase">
              <span>Closing Stock Value</span>
              <Boxes className="w-4 h-4" />
            </div>
            <p className="mt-1.5 text-2xl font-extrabold text-slate-900 tabular-nums">
              {fmtInr(kpis?.closing_stock_value ?? 0)}
            </p>
            <p className="text-[11px] text-slate-600 mt-1">
              Receipts {fmtInr(kpis?.payments_received ?? 0)} • Exp {fmtInr(kpis?.total_expenses ?? 0)}
            </p>
          </div>
        </section>
      )}

      {/* GST Integrity Banner */}
      <div
        className={`rounded-2xl border px-4 py-3 text-xs ${
          warnings.length === 0
            ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
            : 'bg-amber-50 border-amber-200 text-amber-900'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-semibold">
            {warnings.length === 0 ? (
              <>
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>All sales, purchases, GSTINs &amp; HSN codes verified — ready for GST filing.</span>
              </>
            ) : (
              <>
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                <span>{warnings.length} GST / accounting check warning(s) detected in selected period</span>
              </>
            )}
          </div>
          {warnings.length > 0 && (
            <button
              type="button"
              onClick={() => setWarningsOpen((v) => !v)}
              className="font-bold underline shrink-0"
            >
              {warningsOpen ? 'Hide' : 'Review'}
            </button>
          )}
        </div>
        {warningsOpen && warnings.length > 0 && (
          <ul className="mt-2.5 space-y-1 border-t border-amber-200/80 pt-2">
            {warnings.map((w, idx) => (
              <li key={idx}>
                <span className="font-mono font-bold mr-1.5">[{w.code}]</span>
                {w.message}
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* 6 Miracle Report Tabs */}
      <div className="bg-white border border-slate-200/80 rounded-2xl p-2 shadow-xs flex flex-wrap gap-1.5">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setActiveTab(t.id)}
            className={`px-3.5 py-2 rounded-xl text-xs sm:text-[13px] font-bold transition-colors ${
              activeTab === t.id
                ? 'bg-[#1E3A5F] text-white shadow-xs'
                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* TAB 1: ACCOUNT BOOKS */}
      {activeTab === 'books' && (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          <ReportCard
            icon={BookOpen}
            title="Party-Wise Ledger (Miracle Format)"
            description="Retailers & Suppliers ledger with Opening, Dr/Cr entries, Running Balance & Closing."
            count={countOf('party-ledger')}
            onPreview={() => openPreview('party-ledger')}
            onExcel={() => handleExportReport('party-ledger', 'xlsx')}
            onPdf={() => handleExportReport('party-ledger', 'pdf')}
            extra={
              <button
                type="button"
                onClick={handleWhatsAppLedgerShare}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100 text-xs font-semibold"
              >
                <MessageCircle className="w-3.5 h-3.5" />
                WhatsApp Summary
              </button>
            }
          />
          <ReportCard
            icon={FileText}
            title="Day Book (All Vouchers)"
            description="Chronological register of Sales, Purchases, Receipts, Payments, CN, DN & Expenses."
            count={countOf('day-book')}
            onPreview={() => openPreview('day-book')}
            onExcel={() => handleExportReport('day-book', 'xlsx')}
            onPdf={() => handleExportReport('day-book', 'pdf')}
          />
          <ReportCard
            icon={Wallet}
            title="Cash Book"
            description="Opening Cash-in-Hand, Cash Receipts (Dr), Cash Payments/Expenses (Cr) & Closing."
            count={countOf('cash-book')}
            onPreview={() => openPreview('cash-book')}
            onExcel={() => handleExportReport('cash-book', 'xlsx')}
            onPdf={() => handleExportReport('cash-book', 'pdf')}
          />
          <ReportCard
            icon={Landmark}
            title="Bank & UPI Book"
            description="Opening Bank balance, UPI/NEFT/RTGS/Cheque inflows, supplier transfers & expenses."
            count={countOf('bank-book')}
            onPreview={() => openPreview('bank-book')}
            onExcel={() => handleExportReport('bank-book', 'xlsx')}
            onPdf={() => handleExportReport('bank-book', 'pdf')}
            extra={
              (overview?.bankAccounts?.length ?? 0) > 0 ? (
                <div className="flex items-center gap-1.5">
                  <select
                    value={bankAccountId}
                    onChange={(e) => setBankAccountId(e.target.value)}
                    aria-label="Filter Bank Book by Bank Account"
                    className="h-7 px-2 rounded-lg border border-slate-300 bg-white text-[11px] font-semibold text-slate-700"
                  >
                    <option value="">All Bank Accounts</option>
                    {(overview?.bankAccounts ?? []).map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.label}
                        {b.is_default ? ' ★' : ''}
                      </option>
                    ))}
                  </select>
                </div>
              ) : undefined
            }
          />
          <ReportCard
            icon={FileSpreadsheet}
            title="Party Master (Debtors Export)"
            description="Clean retailer master with GSTIN, Billing/Shipping Address & State Codes."
            count={countOf('party-master')}
            onPreview={() => openPreview('party-master')}
            onExcel={() => handleExportReport('party-master', 'xlsx')}
            extra={
              <div className="flex gap-1 text-[11px]">
                <button
                  type="button"
                  onClick={() => setPartyScope('active_in_period')}
                  className={`px-2 py-0.5 rounded-full font-semibold ${
                    partyScope === 'active_in_period' ? 'bg-[#1E3A5F] text-white' : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  Active in Period
                </button>
                <button
                  type="button"
                  onClick={() => setPartyScope('all_active')}
                  className={`px-2 py-0.5 rounded-full font-semibold ${
                    partyScope === 'all_active' ? 'bg-[#1E3A5F] text-white' : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  All Active
                </button>
              </div>
            }
          />
          <ReportCard
            icon={FileCheck2}
            title="Party Reconciliation (3-Sheet)"
            description="All Parties Summary + Ledger Statement + 0/30/60/90+ Ageing in one workbook."
            count={countOf('reconciliation')}
            onPreview={() => openPreview('reconciliation')}
            onExcel={() => handleExportReport('reconciliation', 'xlsx')}
            onPdf={() => handleExportReport('reconciliation', 'pdf')}
          />
        </div>
      )}

      {/* TAB 2: SALES & PURCHASE REGISTERS */}
      {activeTab === 'registers' && (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          <ReportCard
            icon={TrendingUp}
            title="Sales Register"
            description="Flexible views: Bill/Slab-Wise, Item-Wise, Party-Wise, Month-Wise & Brand-Wise."
            count={countOf('sales-vouchers')}
            onPreview={() => openPreview('sales-vouchers', salesViewMode)}
            onExcel={() => handleExportReport('sales-vouchers', 'xlsx', salesViewMode)}
            onPdf={() => handleExportReport('sales-vouchers', 'pdf', salesViewMode)}
            extra={
              <div className="flex flex-wrap gap-1 text-[11px]">
                {(
                  [
                    ['bill_wise', 'Bill/Slab'],
                    ['item_wise', 'Item-Wise'],
                    ['party_wise', 'Party-Wise'],
                    ['month_wise', 'Month'],
                    ['brand_wise', 'Brand'],
                  ] as const
                ).map(([m, lbl]) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setSalesViewMode(m)}
                    className={`px-2 py-0.5 rounded-full font-semibold ${
                      salesViewMode === m ? 'bg-[#1E3A5F] text-white' : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            }
          />
          <ReportCard
            icon={ReceiptText}
            title="Purchase Register"
            description="Factory bills with Taxable, CGST/SGST/IGST & ITC eligibility across 4 summary views."
            count={countOf('purchase-register')}
            onPreview={() => openPreview('purchase-register', purchaseViewMode)}
            onExcel={() => handleExportReport('purchase-register', 'xlsx', purchaseViewMode)}
            onPdf={() => handleExportReport('purchase-register', 'pdf', purchaseViewMode)}
            extra={
              <div className="flex flex-wrap gap-1 text-[11px]">
                {(
                  [
                    ['bill_wise', 'Bill-Wise'],
                    ['item_wise', 'Item-Wise'],
                    ['party_wise', 'Supplier'],
                    ['month_wise', 'Month'],
                  ] as const
                ).map(([m, lbl]) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setPurchaseViewMode(m)}
                    className={`px-2 py-0.5 rounded-full font-semibold ${
                      purchaseViewMode === m ? 'bg-[#1E3A5F] text-white' : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            }
          />
          <ReportCard
            icon={FileText}
            title="Credit Notes (Sales Returns)"
            description="Active sales return notes reducing taxable sales & output GST liability."
            count={countOf('credit-notes')}
            onPreview={() => openPreview('credit-notes')}
            onExcel={() => handleExportReport('credit-notes', 'xlsx')}
            onPdf={() => handleExportReport('credit-notes', 'pdf')}
          />
          <ReportCard
            icon={FileText}
            title="Debit Notes (Purchase Returns)"
            description="Goods returned to mills/factories reducing supplier payable & Input ITC."
            count={countOf('debit-notes')}
            onPreview={() => openPreview('debit-notes')}
            onExcel={() => handleExportReport('debit-notes', 'xlsx')}
            onPdf={() => handleExportReport('debit-notes', 'pdf')}
          />
          <ReportCard
            icon={IndianRupee}
            title="Customer Payment Receipts"
            description="All Cash, UPI, NEFT, RTGS & Cheque collections received from retailers."
            count={countOf('receipt-vouchers')}
            onPreview={() => openPreview('receipt-vouchers')}
            onExcel={() => handleExportReport('receipt-vouchers', 'xlsx')}
            onPdf={() => handleExportReport('receipt-vouchers', 'pdf')}
          />
          <ReportCard
            icon={IndianRupee}
            title="Supplier Payments Register"
            description="Payments made to factories/mills mapped against purchase invoices or on-account."
            count={countOf('supplier-payments')}
            onPreview={() => openPreview('supplier-payments')}
            onExcel={() => handleExportReport('supplier-payments', 'xlsx')}
            onPdf={() => handleExportReport('supplier-payments', 'pdf')}
          />
          <ReportCard
            icon={Wallet}
            title="Business & GST Expenses"
            description="Freight, rent, salary, electricity, packing & office expense register."
            count={countOf('expense-register')}
            onPreview={() => openPreview('expense-register')}
            onExcel={() => handleExportReport('expense-register', 'xlsx')}
            onPdf={() => handleExportReport('expense-register', 'pdf')}
          />
        </div>
      )}

      {/* TAB 3: OUTSTANDING (RECEIVABLE & PAYABLE) */}
      {activeTab === 'outstanding' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <ReportCard
            icon={Clock}
            title="Bill-to-Bill Receivable & Ageing (Retailers)"
            description="Unpaid sales bills with Bill Amt, Paid, Balance Due, Due Days & 0-30/31-60/61-90/90+ ageing."
            count={countOf('outstanding-receivable')}
            onPreview={() => openPreview('outstanding-receivable')}
            onExcel={() => handleExportReport('outstanding-receivable', 'xlsx')}
            onPdf={() => handleExportReport('outstanding-receivable', 'pdf')}
            extra={
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={!partyId}
                  onClick={() => {
                    if (!partyId) return;
                    void triggerDownload(
                      `/api/accounting/export/collection-reminder?partyId=${encodeURIComponent(partyId)}&to=${encodeURIComponent(toDate)}`,
                      `Payment_Reminder_${toDate}.pdf`,
                      'reminder-pdf'
                    );
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#C2410C] hover:bg-[#9A3412] disabled:bg-slate-200 disabled:text-slate-400 text-white text-xs font-semibold"
                >
                  <Download className="w-3.5 h-3.5" />
                  {partyId ? 'Print Payment Reminder PDF' : 'Select Retailer in More Filters for Reminder PDF'}
                </button>
              </div>
            }
          />
          <ReportCard
            icon={Clock}
            title="Bill-to-Bill Payable & Ageing (Factories)"
            description="Unpaid factory purchase bills owed to mills/suppliers with due dates & ageing buckets."
            count={countOf('outstanding-payable')}
            onPreview={() => openPreview('outstanding-payable')}
            onExcel={() => handleExportReport('outstanding-payable', 'xlsx')}
            onPdf={() => handleExportReport('outstanding-payable', 'pdf')}
          />
        </div>
      )}

      {/* TAB 4: STOCK & ANALYSIS REPORTS */}
      {activeTab === 'stock' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <ReportCard
            icon={Boxes}
            title="Item-Wise Stock Ledger (Inward vs Outward)"
            description="Opening + Purchases In + Sales Returns In − Sales Out − Purchase Returns = Closing Stock."
            count={countOf('stock-ledger')}
            onPreview={() => openPreview('stock-ledger')}
            onExcel={() => handleExportReport('stock-ledger', 'xlsx')}
            onPdf={() => handleExportReport('stock-ledger', 'pdf')}
          />
          <ReportCard
            icon={Boxes}
            title="Closing Stock Valuation"
            description="Brand, Category, Color, Size & HSN-wise valuation at Wholesale Rate & MRP."
            count={countOf('closing-stock')}
            onPreview={() => openPreview('closing-stock')}
            onExcel={() => handleExportReport('closing-stock', 'xlsx')}
            onPdf={() => handleExportReport('closing-stock', 'pdf')}
          />
          <ReportCard
            icon={PackageMinus}
            title="Non-Moving / Slow-Moving Stock"
            description="Garment SKUs in stock with zero sales in the last 30 / 60 / 90 days."
            count={countOf('slow-moving-stock')}
            onPreview={() => openPreview('slow-moving-stock')}
            onExcel={() => handleExportReport('slow-moving-stock', 'xlsx')}
            onPdf={() => handleExportReport('slow-moving-stock', 'pdf')}
            extra={
              <div className="flex gap-1 text-[11px]">
                {([30, 60, 90] as const).map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setSlowDays(d)}
                    className={`px-2 py-0.5 rounded-full font-semibold ${
                      slowDays === d ? 'bg-[#1E3A5F] text-white' : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {d} Days
                  </button>
                ))}
              </div>
            }
          />
          <ReportCard
            icon={TrendingUp}
            title="Sales vs Purchase & Gross Margin"
            description="Month-wise Net Sales vs Net Purchases comparison with Gross Margin ₹ & %."
            count={countOf('sales-purchase-margin')}
            onPreview={() => openPreview('sales-purchase-margin')}
            onExcel={() => handleExportReport('sales-purchase-margin', 'xlsx')}
            onPdf={() => handleExportReport('sales-purchase-margin', 'pdf')}
          />
        </div>
      )}

      {/* TAB 5: GST RETURNS & ITC */}
      {activeTab === 'gst' && (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          <ReportCard
            icon={FileCheck2}
            title="GSTR-1 Complete Workbook"
            description="Official portal sheets: B2B, B2CS, CDNR, CDNUR, HSN B2B/B2C, Docs Issued & 3.1(a)."
            count={countOf('gstr1-summary')}
            onPreview={() => openPreview('gstr1-summary')}
            onExcel={() => handleExportReport('gstr1-summary', 'xlsx')}
            onPdf={() => handleExportReport('gstr1-summary', 'pdf')}
          />
          <ReportCard
            icon={Upload}
            title="Purchase ITC & GSTR-2B Match"
            description="All ITC-eligible purchase bills & GST expenses + reconcile against GSTR-2B CSV/Excel."
            count={countOf('purchase-itc-register')}
            onPreview={() => openPreview('purchase-itc-register')}
            onExcel={() => handleExportReport('purchase-itc-register', 'xlsx')}
            onPdf={() => handleExportReport('purchase-itc-register', 'pdf')}
            extra={
              <button
                type="button"
                onClick={() => {
                  setGstr2bError(null);
                  setGstr2bModalOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-50 text-[#1E3A5F] border border-indigo-200 hover:bg-indigo-100 text-xs font-semibold"
              >
                <Upload className="w-3.5 h-3.5" />
                Match GSTR-2B File
              </button>
            }
          />
          <ReportCard
            icon={Calculator}
            title="Complete GSTR-3B & Net Tax Payable"
            description="Table 3.1(a) Output GST − Table 4(A) Input ITC = Net GST Cash Payable / Carryforward."
            count={countOf('gstr3b-net')}
            onPreview={() => openPreview('gstr3b-net')}
            onExcel={() => handleExportReport('gstr3b-net', 'xlsx')}
            onPdf={() => handleExportReport('gstr3b-net', 'pdf')}
          />
        </div>
      )}

      {/* TAB 6: FINAL ACCOUNTS */}
      {activeTab === 'final' && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <ReportCard
            icon={Calculator}
            title="Trial Balance"
            description="Tally Standard Format — Opening, Transactions & Closing Dr/Cr by primary groups."
            count={countOf('trial-balance')}
            onPreview={() => openPreview('trial-balance')}
            onExcel={() => handleExportReport('trial-balance', 'xlsx')}
            onPdf={() => handleExportReport('trial-balance', 'pdf')}
          />
          <ReportCard
            icon={TrendingUp}
            title="Trading & Profit & Loss Account"
            description="Tally Standard Format — Horizontal T-Account with Gross Profit c/o, b/f & Nett Profit."
            count={countOf('trading-pl')}
            onPreview={() => openPreview('trading-pl')}
            onExcel={() => handleExportReport('trading-pl', 'xlsx')}
            onPdf={() => handleExportReport('trading-pl', 'pdf')}
          />
          <ReportCard
            icon={Landmark}
            title="Balance Sheet"
            description="Tally Standard Format — Liabilities vs Assets T-Format with individual Bank Accounts."
            count={countOf('balance-sheet')}
            onPreview={() => openPreview('balance-sheet')}
            onExcel={() => handleExportReport('balance-sheet', 'xlsx')}
            onPdf={() => handleExportReport('balance-sheet', 'pdf')}
          />
        </div>
      )}

      {/* Preview Modal */}
      {previewReport && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-2 sm:p-4"
          onClick={() => setPreviewReport(null)}
        >
          <div
            className="w-full max-w-6xl max-h-[90vh] bg-white rounded-2xl shadow-2xl flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 bg-[#1E3A5F] text-white flex flex-wrap items-center justify-between gap-3 shrink-0">
              <div>
                <h3 className="font-bold text-sm sm:text-base">
                  {previewQuery.data?.title ?? 'Loading preview...'}
                </h3>
                <p className="text-[11px] text-slate-200">
                  {previewQuery.data?.tallyStatement
                    ? `TallyPrime Standard Format • ${previewQuery.data.tallyStatement.header.periodLabel}`
                    : `${previewQuery.data?.pagination.totalRows ?? 0} total rows • ${fromDate} to ${toDate}`}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {!previewQuery.data?.tallyStatement && (
                  <input
                    type="text"
                    value={previewSearch}
                    onChange={(e) => setPreviewSearch(e.target.value)}
                    placeholder="Search inside preview..."
                    className="px-2.5 py-1.5 rounded-lg bg-white/15 text-white placeholder:text-slate-300 text-xs focus:outline-none"
                  />
                )}
                <button
                  type="button"
                  onClick={() => handleExportReport(previewReport, 'xlsx', previewOverrideView)}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1"
                >
                  <Download className="w-3.5 h-3.5" />
                  Excel
                </button>
                <button
                  type="button"
                  onClick={() => handleExportReport(previewReport, 'pdf', previewOverrideView)}
                  className="px-3 py-1.5 rounded-lg bg-white text-[#1E3A5F] hover:bg-slate-100 text-xs font-semibold inline-flex items-center gap-1"
                >
                  <FileText className="w-3.5 h-3.5" />
                  PDF
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewReport(null)}
                  className="p-1.5 rounded-lg hover:bg-white/15"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-auto p-4">
              {previewQuery.isLoading ? (
                <TableRowsSkeleton rows={8} cols={6} />
              ) : previewQuery.error ? (
                <div className="py-10 text-center text-sm text-red-600">
                  {previewQuery.error instanceof Error ? previewQuery.error.message : 'Unable to load preview'}
                </div>
              ) : previewQuery.data?.tallyStatement ? (
                <TallyStatementView statement={previewQuery.data.tallyStatement} />
              ) : filteredPreviewRows.length === 0 ? (
                <div className="py-12 text-center text-sm text-slate-500">
                  No records match your current period and filters.
                </div>
              ) : (
                <table className="w-full text-xs border border-slate-200">
                  <thead className="bg-slate-100 text-slate-700 sticky top-0 z-10">
                    <tr>
                      {previewQuery.data?.columns.map((c) => (
                        <th
                          key={c.key}
                          className={`px-3 py-2.5 border-b border-slate-200 whitespace-nowrap font-bold ${
                            c.kind === 'text' ? 'text-left' : 'text-right'
                          }`}
                        >
                          {c.label.replace(/_/g, ' ')}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {filteredPreviewRows.map((row, rIdx) => (
                      <tr key={rIdx} className="hover:bg-slate-50">
                        {previewQuery.data?.columns.map((c) => (
                          <td
                            key={c.key}
                            className={`px-3 py-2 whitespace-nowrap ${
                              c.kind === 'text' ? 'text-left text-slate-800' : 'text-right tabular-nums text-slate-900 font-medium'
                            }`}
                          >
                            {formatPreviewCell(c, row[c.key])}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                  {previewQuery.data?.totalsRow && (
                    <tfoot className="bg-slate-100 font-bold text-slate-900 border-t-2 border-slate-300 sticky bottom-0">
                      <tr>
                        {previewQuery.data.columns.map((c) => (
                          <td
                            key={c.key}
                            className={`px-3 py-2.5 whitespace-nowrap ${
                              c.kind === 'text' ? 'text-left' : 'text-right tabular-nums'
                            }`}
                          >
                            {formatPreviewCell(c, previewQuery.data?.totalsRow?.[c.key])}
                          </td>
                        ))}
                      </tr>
                    </tfoot>
                  )}
                </table>
              )}
            </div>

            {!previewQuery.data?.tallyStatement &&
              previewQuery.data &&
              previewQuery.data.pagination.totalPages > 1 && (
              <div className="px-5 py-2.5 border-t border-slate-200 bg-slate-50 flex items-center justify-between text-xs">
                <span>
                  Page {previewQuery.data.pagination.page} of {previewQuery.data.pagination.totalPages}
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={previewPage <= 1}
                    onClick={() => setPreviewPage((p) => Math.max(1, p - 1))}
                    className="px-3 py-1 rounded-lg border border-slate-300 bg-white disabled:opacity-50"
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    disabled={previewPage >= previewQuery.data.pagination.totalPages}
                    onClick={() => setPreviewPage((p) => p + 1)}
                    className="px-3 py-1 rounded-lg border border-slate-300 bg-white disabled:opacity-50"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* GSTR-2B Reconciliation Modal */}
      {gstr2bModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3"
          onClick={() => setGstr2bModalOpen(false)}
        >
          <div
            className="w-full max-w-3xl max-h-[88vh] bg-white rounded-2xl shadow-2xl flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 bg-[#1E3A5F] text-white flex items-center justify-between">
              <h3 className="font-bold text-sm">GSTR-2B vs Books ITC Reconciliation</h3>
              <button type="button" onClick={() => setGstr2bModalOpen(false)} className="p-1">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4 overflow-y-auto text-sm">
              <div className="border border-dashed border-slate-300 rounded-xl p-4 text-center space-y-2">
                <p className="text-xs text-slate-600">
                  Upload GSTR-2B CSV / Excel / JSON exported from GST Portal for period{' '}
                  <strong>{fromDate} to {toDate}</strong>
                </p>
                <label className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#1E3A5F] text-white text-xs font-semibold cursor-pointer">
                  <Upload className="w-3.5 h-3.5" />
                  {gstr2bMutation.isPending ? 'Comparing...' : 'Upload GSTR-2B File'}
                  <input
                    type="file"
                    accept=".csv,.xlsx,.json"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) gstr2bMutation.mutate(f);
                      e.target.value = '';
                    }}
                  />
                </label>
                {gstr2bError && <p className="text-xs text-red-600">{gstr2bError}</p>}
              </div>

              {gstr2bResult && (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                    <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-2.5">
                      <div className="text-emerald-700 font-semibold">Matched</div>
                      <div className="text-lg font-bold">{gstr2bResult.summary.matched}</div>
                    </div>
                    <div className="bg-amber-50 border border-amber-200 rounded-xl p-2.5">
                      <div className="text-amber-700 font-semibold">Value Mismatch</div>
                      <div className="text-lg font-bold">{gstr2bResult.summary.value_mismatch}</div>
                    </div>
                    <div className="bg-red-50 border border-red-200 rounded-xl p-2.5">
                      <div className="text-red-700 font-semibold">Missing in Books</div>
                      <div className="text-lg font-bold">{gstr2bResult.summary.missing_in_books}</div>
                    </div>
                    <div className="bg-slate-100 border border-slate-300 rounded-xl p-2.5">
                      <div className="text-slate-700 font-semibold">Missing in 2B</div>
                      <div className="text-lg font-bold">{gstr2bResult.summary.missing_in_2b}</div>
                    </div>
                  </div>
                  <div className="overflow-x-auto border border-slate-200 rounded-xl">
                    <table className="w-full text-xs">
                      <thead className="bg-slate-100">
                        <tr>
                          <th className="text-left px-3 py-2">Status</th>
                          <th className="text-left px-3 py-2">GSTIN</th>
                          <th className="text-left px-3 py-2">Invoice</th>
                          <th className="text-right px-3 py-2">Books Tax</th>
                          <th className="text-right px-3 py-2">2B Tax</th>
                          <th className="text-right px-3 py-2">Diff</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {gstr2bResult.rows.map((r, i) => (
                          <tr key={i}>
                            <td className="px-3 py-2 font-bold">{r.status}</td>
                            <td className="px-3 py-2 font-mono">{r.supplier_gstin}</td>
                            <td className="px-3 py-2">{r.invoice_no}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{fmtInr(r.books_tax)}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{fmtInr(r.portal_tax)}</td>
                            <td className="px-3 py-2 text-right tabular-nums font-semibold">{fmtInr(r.diff)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Right-Side Ledger Mapping Slide-Over Drawer */}
      {configOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-slate-900/40"
          onClick={() => setConfigOpen(false)}
        >
          <aside
            className="w-full max-w-lg bg-white h-full shadow-2xl flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 bg-[#1E3A5F] text-white flex items-center justify-between">
              <div>
                <h3 className="font-bold text-base">Accounting Ledger Mapping</h3>
                <p className="text-[11px] text-slate-200">
                  Customize ledger names for Miracle, TallyPrime, BUSY &amp; Zoho exports
                </p>
              </div>
              <button type="button" onClick={() => setConfigOpen(false)} className="p-1.5 rounded-lg hover:bg-white/15">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                saveConfigMutation.mutate(configForm);
              }}
              className="flex-1 overflow-y-auto p-5 space-y-3.5 text-sm"
            >
              {configMsg && (
                <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-3 py-2 text-xs text-emerald-800">
                  {configMsg}
                </div>
              )}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Default Export Software</label>
                <CustomSelect
                  label="Software"
                  value={configForm.defaultSoftwarePreset}
                  onChange={(v) =>
                    setConfigForm({ ...configForm, defaultSoftwarePreset: v as SoftwarePreset })
                  }
                  options={SOFTWARE_OPTIONS}
                />
              </div>
              {(
                [
                  ['partyAccountGroup', 'Party Account Group'],
                  ['salesLedgerLocalTemplate', 'Local Sales Ledger Template ({rate})'],
                  ['salesLedgerIgstTemplate', 'IGST Sales Ledger Template ({rate})'],
                  ['salesReturnLedger', 'Sales Return Ledger'],
                  ['chargesLedger', 'Charges / Freight Ledger'],
                  ['roundOffLedger', 'Round Off Ledger'],
                  ['cashLedger', 'Cash Ledger'],
                  ['bankLedger', 'Bank / UPI Ledger'],
                ] as const
              ).map(([key, label]) => (
                <div key={key}>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">{label}</label>
                  <input
                    required
                    value={configForm[key]}
                    onChange={(e) => setConfigForm({ ...configForm, [key]: e.target.value })}
                    className="w-full h-10 px-3 border border-slate-300 rounded-xl"
                  />
                </div>
              ))}
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setConfigOpen(false)}
                  className="px-4 py-2 rounded-xl border border-slate-300 text-xs font-semibold"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={saveConfigMutation.isPending}
                  className="px-5 py-2 rounded-xl bg-[#1E3A5F] text-white text-xs font-semibold"
                >
                  {saveConfigMutation.isPending ? 'Saving...' : 'Save Mapping'}
                </button>
              </div>
            </form>
          </aside>
        </div>
      )}
    </div>
  );
}

interface ReportCardProps {
  icon: typeof FileSpreadsheet;
  title: string;
  description: string;
  count: number;
  onPreview: () => void;
  onExcel: () => void;
  onPdf?: () => void;
  extra?: React.ReactNode;
}

function ReportCard({
  icon: Icon,
  title,
  description,
  count,
  onPreview,
  onExcel,
  onPdf,
  extra,
}: ReportCardProps) {
  return (
    <div className="bg-white border border-slate-200/80 rounded-2xl p-4 sm:p-5 shadow-xs flex flex-col justify-between gap-4">
      <div className="space-y-2.5">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-indigo-50 text-[#1E3A5F] flex items-center justify-center shrink-0">
              <Icon className="w-4 h-4" />
            </div>
            <h3 className="font-display text-sm font-bold text-slate-900 leading-snug">{title}</h3>
          </div>
          <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 text-[11px] font-bold tabular-nums shrink-0">
            {count}
          </span>
        </div>
        <p className="text-xs text-slate-600 leading-relaxed">{description}</p>
        {extra && <div className="pt-1">{extra}</div>}
      </div>

      <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-slate-100">
        <button
          type="button"
          onClick={onPreview}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
        >
          <Eye className="w-3.5 h-3.5" />
          Preview
        </button>
        <button
          type="button"
          onClick={onExcel}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#1E3A5F] hover:bg-[#162D4A] text-white text-xs font-semibold cursor-pointer"
        >
          <Download className="w-3.5 h-3.5" />
          Excel
        </button>
        {onPdf && (
          <button
            type="button"
            onClick={onPdf}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold cursor-pointer"
          >
            <FileText className="w-3.5 h-3.5" />
            PDF
          </button>
        )}
      </div>
    </div>
  );
}
