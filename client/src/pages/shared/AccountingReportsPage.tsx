import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Archive,
  BookOpen,
  Boxes,
  Calculator,
  Calendar,
  CheckCircle2,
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
  TrendingUp,
  Upload,
  Wallet,
  X,
} from 'lucide-react';
import { CustomDatePicker } from '../../components/ui/CustomDatePicker';
import { CustomSelect } from '../../components/ui/CustomSelect';
import { PageHeader } from '../../components/ui/PageHeader';
import {
  SearchAutocomplete,
  type SearchAutocompleteOption,
} from '../../components/ui/SearchAutocomplete';
import { TableRowsSkeleton } from '../../components/ui/Skeleton';
import { TallyStatementView, type TallyStatement } from '../../components/TallyStatementView';
import { useBackClose } from '../../hooks/useBackClose';
import { ApiError, apiFetch } from '../../lib/api';
import { isAdminLike } from '../../lib/constants';
import { fetchAuthorizedDownload, triggerBlobDownload } from '../../lib/pdfDownload';
import { useAuthStore } from '../../stores/authStore';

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
  period?: { fromDate: string; toDate: string; label: string };
  sheetName: string;
  allSheets: Array<{ sheetName: string; rowCount: number }>;
  columns: ColumnMeta[];
  rows: Array<Record<string, string | number>>;
  totalsRow: Record<string, string | number> | null;
  filterOptions?: Record<string, string[]>;
  searchSuggestions?: SearchAutocompleteOption[];
  wasFiltered?: boolean;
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

const DATE_COLUMN_KEYS = new Set([
  'Date',
  'Bill_Date',
  'Invoice_Date',
  'Receipt_Date',
  'Credit_Note_Date',
  'Debit_Note_Date',
  'Expense_Date',
  'Payment_Date',
  'Paid_Date',
  'Note_Date',
  'Voucher_Date',
]);

const NON_SUMMABLE_KEYS = new Set([
  'GST_Rate_Pct',
  'CGST_Rate',
  'SGST_Rate',
  'IGST_Rate',
  'MRP',
  'Rate_Per_Pc',
  'Wholesale_Rate',
  'Due_Days',
  'Days_Inactive',
  'Gross_Margin_Pct',
  'Margin_Pct',
  'Pcs_Per_Pack',
  'Running_Balance',
]);

const FILTERABLE_COLUMN_KEYS = new Set([
  'Account_Name',
  'Party_Name',
  'Supplier_Name',
  'Customer_Name',
  'Vendor_Name',
  'Group',
  'Voucher_Type',
  'Payment_Mode',
  'Mode',
  'Mode_Or_Tax',
  'Bank_Account',
  'Cash_Bank_Ledger',
  'GST_Rate_Pct',
  'Supply_Type',
  'Customer_Type',
  'City',
  'State',
  'Party_State',
  'Supplier_State',
  'Status',
  'Category',
  'Company',
  'Brand',
]);

const ACCOUNT_COL_KEYS = new Set([
  'Account_Name',
  'Party_Name',
  'Supplier_Name',
  'Customer_Name',
  'Vendor_Name',
]);

function getIstParts(date = new Date()) {
  const ist = new Date(date.getTime() + 5.5 * 60 * 60 * 1000);
  return { y: ist.getUTCFullYear(), m: ist.getUTCMonth(), d: ist.getUTCDate() };
}

const pad2 = (n: number) => String(n).padStart(2, '0');
const fmtYmd = (y: number, mZero: number, d: number) => `${y}-${pad2(mZero + 1)}-${pad2(d)}`;

function todayIstYmd(): string {
  const { y, m, d } = getIstParts();
  return fmtYmd(y, m, d);
}

function currentFyDates(): { from: string; to: string } {
  const { y, m } = getIstParts();
  const fyStartYear = m >= 3 ? y : y - 1;
  return { from: fmtYmd(fyStartYear, 3, 1), to: fmtYmd(fyStartYear + 1, 2, 31) };
}

function quickPeriodDates(
  preset: 'fy' | 'this_month' | 'last_month' | 'this_quarter'
): { from: string; to: string } {
  const { y, m } = getIstParts();
  if (preset === 'fy') return currentFyDates();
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
  const qStartMonth = Math.floor(m / 3) * 3;
  const qEndDate = new Date(Date.UTC(y, qStartMonth + 3, 0));
  return {
    from: fmtYmd(y, qStartMonth, 1),
    to: fmtYmd(qEndDate.getUTCFullYear(), qEndDate.getUTCMonth(), qEndDate.getUTCDate()),
  };
}

function fmtShortYmd(ymd: string): string {
  const p = ymd.split('-');
  return p.length === 3 ? `${p[2]}-${p[1]}-${p[0]}` : ymd;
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

function isLedgerBalanceRow(row: Record<string, string | number>): boolean {
  const vt = String(row.Voucher_Type ?? '').trim().toLowerCase();
  return vt === 'opening balance' || vt === 'closing balance';
}

function computeClientTotals(
  columns: ColumnMeta[],
  rows: Array<Record<string, string | number>>,
  baseTotals: Record<string, string | number> | null
): Record<string, string | number> | null {
  if (!baseTotals) return null;
  const hasBalRows = rows.some(isLedgerBalanceRow);
  const summable = hasBalRows ? rows.filter((r) => !isLedgerBalanceRow(r)) : rows;
  const out: Record<string, string | number> = {};
  const firstTextKey = columns.find((c) => c.kind === 'text')?.key;

  for (const col of columns) {
    if (col.key === 'Running_Balance') {
      const last = rows[rows.length - 1];
      out[col.key] = last ? (last[col.key] ?? '') : '';
      continue;
    }
    if (
      (col.kind === 'currency' || col.kind === 'int') &&
      !NON_SUMMABLE_KEYS.has(col.key) &&
      baseTotals[col.key] !== undefined
    ) {
      let sumP = 0;
      for (const r of summable) {
        const val = r[col.key];
        if (typeof val === 'number' && Number.isFinite(val)) {
          sumP += col.kind === 'currency' ? Math.round(val * 100) : Math.round(val);
        }
      }
      out[col.key] = col.kind === 'currency' ? Math.round(sumP) / 100 : sumP;
    } else if (col.key === firstTextKey) {
      out[col.key] = baseTotals[col.key] ?? 'GRAND TOTAL';
    } else if (typeof baseTotals[col.key] === 'string' && String(baseTotals[col.key]).toUpperCase().includes('TOTAL')) {
      out[col.key] = baseTotals[col.key];
    }
  }
  return out;
}

export function AccountingReportsPage() {
  const user = useAuthStore((s) => s.user);
  const canEditConfig = isAdminLike(user?.role ?? 'WORKER');
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();

  const defaultFy = useMemo(() => currentFyDates(), []);

  // Landing page state — clean & minimal (no external filter bar or KPIs!)
  const [activeTab, setActiveTab] = useState<HubTab>('books');
  const [salesViewMode, setSalesViewMode] = useState<
    'bill_wise' | 'item_wise' | 'party_wise' | 'month_wise' | 'brand_wise'
  >('bill_wise');
  const [purchaseViewMode, setPurchaseViewMode] = useState<
    'bill_wise' | 'item_wise' | 'party_wise' | 'month_wise'
  >('bill_wise');
  const [slowDays, setSlowDays] = useState<30 | 60 | 90>(30);
  const [partyScope, setPartyScope] = useState<'active_in_period' | 'all_active'>('active_in_period');
  const [cardBankAccountId, setCardBankAccountId] = useState<string>('');
  const [reminderPartyId, setReminderPartyId] = useState<string>('');

  const [warningsOpen, setWarningsOpen] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  const [configForm, setConfigForm] = useState<AccountingConfig>(DEFAULT_CONFIG);
  const [configMsg, setConfigMsg] = useState<string | null>(null);
  const [downloadMsg, setDownloadMsg] = useState<string | null>(null);
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);

  // Opened Report Modal State — always initializes to Current Indian Financial Year with all filters cleared
  const [previewReport, setPreviewReport] = useState<ReportKey | null>(null);
  const [previewOverrideView, setPreviewOverrideView] = useState<string | undefined>(undefined);
  const [modalFrom, setModalFrom] = useState<string>(defaultFy.from);
  const [modalTo, setModalTo] = useState<string>(defaultFy.to);
  const [modalBankAccountId, setModalBankAccountId] = useState<string>('');
  const [modalSearch, setModalSearch] = useState<string>('');
  const [modalAccountName, setModalAccountName] = useState<string>('');
  const [modalColFilters, setModalColFilters] = useState<Record<string, string>>({});
  const [previewPage, setPreviewPage] = useState<number>(1);

  // Popover state inside preview modal
  const [datePopoverOpen, setDatePopoverOpen] = useState(false);
  const [draftFrom, setDraftFrom] = useState<string>(defaultFy.from);
  const [draftTo, setDraftTo] = useState<string>(defaultFy.to);
  const [openColFilter, setOpenColFilter] = useState<string | null>(null);
  const [tallyDetailMode, setTallyDetailMode] = useState<'detailed' | 'condensed'>('detailed');

  const [gstr2bModalOpen, setGstr2bModalOpen] = useState(false);
  const [gstr2bResult, setGstr2bResult] = useState<Gstr2bReconcileResult | null>(null);
  const [gstr2bError, setGstr2bError] = useState<string | null>(null);

  const closePreview = () => {
    setPreviewReport(null);
    setDatePopoverOpen(false);
    setOpenColFilter(null);
    setTallyDetailMode('detailed');
  };

  useBackClose(previewReport !== null, closePreview);
  useBackClose(configOpen, () => setConfigOpen(false));
  useBackClose(gstr2bModalOpen, () => setGstr2bModalOpen(false));

  // Overview loaded for Current FY solely for report card counts, warnings, banks, and ledger config
  const overviewQuery = useQuery<OverviewResponse>({
    queryKey: ['accounting-overview', defaultFy.from, defaultFy.to, partyScope, slowDays],
    queryFn: () =>
      apiFetch<OverviewResponse>(
        `/api/accounting/overview?from=${defaultFy.from}&to=${defaultFy.to}&partyScope=${partyScope}&slowDays=${slowDays}`
      ),
    staleTime: 30_000,
  });

  useEffect(() => {
    if (overviewQuery.data?.accountingConfig) {
      setConfigForm(overviewQuery.data.accountingConfig);
    }
  }, [overviewQuery.data?.accountingConfig]);

  const resetModalFilters = () => {
    const fy = currentFyDates();
    setModalFrom(fy.from);
    setModalTo(fy.to);
    setDraftFrom(fy.from);
    setDraftTo(fy.to);
    setModalSearch('');
    setModalAccountName('');
    setModalColFilters({});
    setPreviewPage(1);
    setDatePopoverOpen(false);
    setOpenColFilter(null);
  };

  const openPreview = (reportKey: ReportKey, viewOverride?: string) => {
    const fy = currentFyDates();
    setPreviewReport(reportKey);
    setPreviewOverrideView(viewOverride);
    setModalFrom(fy.from);
    setModalTo(fy.to);
    setDraftFrom(fy.from);
    setDraftTo(fy.to);
    setModalBankAccountId(reportKey === 'bank-book' ? cardBankAccountId : '');
    setModalSearch('');
    setModalAccountName('');
    setModalColFilters({});
    setPreviewPage(1);
    setDatePopoverOpen(false);
    setOpenColFilter(null);
  };

  const buildModalQueryString = (includePagination: boolean) => {
    const sp = new URLSearchParams();
    sp.set('from', modalFrom);
    sp.set('to', modalTo);
    if (previewOverrideView) sp.set('viewMode', previewOverrideView);
    if (previewReport === 'sales-vouchers') {
      sp.set('mode', salesViewMode === 'item_wise' ? 'item_wise' : 'bill_wise');
    }
    if (modalBankAccountId) sp.set('bankAccountId', modalBankAccountId);
    if (modalSearch.trim()) sp.set('q', modalSearch.trim());
    if (modalAccountName.trim()) sp.set('accountName', modalAccountName.trim());
    if (Object.keys(modalColFilters).length > 0) {
      sp.set('columnFilters', JSON.stringify(modalColFilters));
    }
    sp.set('slowDays', String(slowDays));
    sp.set('partyScope', partyScope);
    if (includePagination) {
      sp.set('page', String(previewPage));
      sp.set('pageSize', '50');
    }
    return sp.toString();
  };

  const modalParamsKey = useMemo(
    () => buildModalQueryString(false),
    [
      previewReport,
      modalFrom,
      modalTo,
      previewOverrideView,
      salesViewMode,
      modalBankAccountId,
      modalSearch,
      modalAccountName,
      modalColFilters,
      slowDays,
      partyScope,
    ] // eslint-disable-line react-hooks/exhaustive-deps
  );

  const previewQuery = useQuery<PreviewResponse>({
    queryKey: ['accounting-preview', previewReport, modalParamsKey, previewPage],
    queryFn: () =>
      apiFetch<PreviewResponse>(
        `/api/accounting/preview/${previewReport}?${buildModalQueryString(true)}`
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
      setConfigMsg('Ledger mapping saved.');
      void queryClient.invalidateQueries({ queryKey: ['accounting-overview'] });
    },
    onError: (err) => setConfigMsg(err instanceof Error ? err.message : 'Unable to save mapping'),
  });

  const gstr2bMutation = useMutation({
    mutationFn: async (file: File) => {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('from', defaultFy.from);
      fd.append('to', defaultFy.to);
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

  // Card-level direct export uses Current FY (plus any card-local selector)
  const handleCardExport = (reportKey: ReportKey, format: 'xlsx' | 'pdf', viewOverride?: string) => {
    const sp = new URLSearchParams();
    sp.set('from', defaultFy.from);
    sp.set('to', defaultFy.to);
    if (viewOverride) sp.set('viewMode', viewOverride);
    if (reportKey === 'sales-vouchers') {
      sp.set('mode', salesViewMode === 'item_wise' ? 'item_wise' : 'bill_wise');
    }
    if (reportKey === 'bank-book' && cardBankAccountId) {
      sp.set('bankAccountId', cardBankAccountId);
    }
    sp.set('slowDays', String(slowDays));
    sp.set('partyScope', partyScope);
    sp.set('format', format);
    void triggerDownload(
      `/api/accounting/export/${reportKey}?${sp.toString()}`,
      `${reportKey}.${format}`,
      `${reportKey}:${format}`
    );
  };

  // In-modal export ALWAYS sends exact active modal filters!
  const handleModalExport = (format: 'xlsx' | 'pdf') => {
    if (!previewReport) return;
    const sp = new URLSearchParams(buildModalQueryString(false));
    sp.set('format', format);
    void triggerDownload(
      `/api/accounting/export/${previewReport}?${sp.toString()}`,
      `${previewReport}_${modalFrom}_to_${modalTo}.${format}`,
      `${previewReport}:${format}:modal`
    );
  };

  const handleDownloadCompleteZip = () => {
    const rawFirm = user?.shop_settings?.firm_name || user?.tenant?.shop_name || 'Wholesale_Shop';
    const safeFirm = rawFirm.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'Wholesale_Shop';
    void triggerDownload(
      `/api/accounting/export/complete-pack?from=${defaultFy.from}&to=${defaultFy.to}`,
      `${safeFirm}_Accounting_Pack_${defaultFy.from}_to_${defaultFy.to}.zip`,
      'complete-zip'
    );
  };

  const handleWhatsAppLedgerShare = () => {
    const firm = user?.shop_settings?.firm_name || 'Wholesale Shop';
    const msg = `*${firm} — Account Statement (${defaultFy.from} to ${defaultFy.to})*\nPlease verify your ledger balance and reply if any discrepancy.`;
    window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, '_blank', 'noopener,noreferrer');
  };

  // Open report directly when launched from Alt+G Go To palette (?openReport=<key>)
  useEffect(() => {
    const requested = searchParams.get('openReport') as ReportKey | null;
    if (!requested) return;
    openPreview(requested);
    const next = new URLSearchParams(searchParams);
    next.delete('openReport');
    setSearchParams(next, { replace: true });
  }, [searchParams]); // eslint-disable-line react-hooks/exhaustive-deps

  // Contextual Tally shortcuts inside the open Report Preview Modal (F2, Alt+F5, Alt+E, Alt+P)
  useEffect(() => {
    if (!previewReport) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const lower = e.key.toLowerCase();
      if (e.key === 'F2' && !e.altKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        setDraftFrom(modalFrom);
        setDraftTo(modalTo);
        setOpenColFilter(null);
        setDatePopoverOpen((v) => !v);
      } else if (e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'F5') {
        if (previewQuery.data?.tallyStatement) {
          e.preventDefault();
          setTallyDetailMode((m) => (m === 'detailed' ? 'condensed' : 'detailed'));
        }
      } else if (e.altKey && !e.ctrlKey && !e.metaKey && lower === 'e') {
        e.preventDefault();
        handleModalExport('xlsx');
      } else if (e.altKey && !e.ctrlKey && !e.metaKey && lower === 'p') {
        e.preventDefault();
        handleModalExport('pdf');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [previewReport, modalFrom, modalTo, previewQuery.data?.tallyStatement]); // eslint-disable-line react-hooks/exhaustive-deps

  const isCustomDateRange = modalFrom !== defaultFy.from || modalTo !== defaultFy.to;

  const activeChips = useMemo(() => {
    const chips: Array<{ id: string; label: string; onRemove: () => void }> = [];
    if (isCustomDateRange) {
      const toDisplay = modalTo === todayIstYmd() ? 'Today' : fmtShortYmd(modalTo);
      chips.push({
        id: 'date',
        label: `Date: ${fmtShortYmd(modalFrom)} → ${toDisplay}`,
        onRemove: () => {
          const fy = currentFyDates();
          setModalFrom(fy.from);
          setModalTo(fy.to);
          setDraftFrom(fy.from);
          setDraftTo(fy.to);
          setPreviewPage(1);
        },
      });
    }
    if (modalAccountName) {
      chips.push({
        id: 'account',
        label: `Account: ${modalAccountName}`,
        onRemove: () => {
          setModalAccountName('');
          setPreviewPage(1);
        },
      });
    }
    for (const [key, val] of Object.entries(modalColFilters)) {
      chips.push({
        id: `col-${key}`,
        label: `${key.replace(/_/g, ' ')}: ${val}`,
        onRemove: () => {
          setModalColFilters((prev) => {
            const next = { ...prev };
            delete next[key];
            return next;
          });
          setPreviewPage(1);
        },
      });
    }
    if (modalSearch.trim()) {
      chips.push({
        id: 'q',
        label: `Search: "${modalSearch.trim()}"`,
        onRemove: () => {
          setModalSearch('');
          setPreviewPage(1);
        },
      });
    }
    return chips;
  }, [isCustomDateRange, modalFrom, modalTo, modalAccountName, modalColFilters, modalSearch]);

  const overview = overviewQuery.data;
  const warnings = overview?.warnings ?? [];
  const countOf = (k: ReportKey) => overview?.counts?.[k] ?? 0;

  const visibleRows = previewQuery.data?.rows ?? [];
  const displayTotalsRow = useMemo(() => {
    if (!previewQuery.data?.totalsRow) return null;
    if (previewQuery.data.pagination.totalPages > 1) {
      // Multi-page: trust server-computed totals across ALL filtered rows
      return previewQuery.data.totalsRow;
    }
    return computeClientTotals(
      previewQuery.data.columns,
      visibleRows,
      previewQuery.data.totalsRow
    );
  }, [previewQuery.data, visibleRows]);

  const isTallyPreview = Boolean(previewQuery.data?.tallyStatement);
  const totalRowCount = previewQuery.data?.pagination.totalRows ?? 0;

  return (
    <div className="space-y-5">
      <PageHeader
        icon={FileSpreadsheet}
        title="Accounting & GST Reports"
        subtitle={`Clean books, registers, ageing, ITC, GSTR-1/3B & TallyPrime Final Accounts (Default: FY ${fmtShortYmd(defaultFy.from)} to ${fmtShortYmd(defaultFy.to)})`}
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
                ? 'Building CA Pack...'
                : 'Download Complete CA Pack (.zip)'}
            </button>
          </div>
        }
      />

      {downloadMsg && (
        <div className="rounded-xl bg-red-50 border border-red-200 px-4 py-2.5 text-xs text-red-700">
          {downloadMsg}
        </div>
      )}

      {/* Compact Data Health / Warnings Banner (collapsed by default) */}
      <div
        className={`rounded-2xl border px-4 py-2.5 text-xs ${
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
                <span>All sales, purchases, GSTINs &amp; HSN codes verified for the current financial year.</span>
              </>
            ) : (
              <>
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                <span>{warnings.length} GST / data check warning(s) found in current financial year</span>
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

      {/* 6 Clean Report Tabs */}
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
            title="Party-Wise Ledger"
            description="Retailers & Suppliers ledger with Opening, Dr/Cr entries, Running Balance & Closing."
            count={countOf('party-ledger')}
            onPreview={() => openPreview('party-ledger')}
            onExcel={() => handleCardExport('party-ledger', 'xlsx')}
            onPdf={() => handleCardExport('party-ledger', 'pdf')}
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
            onExcel={() => handleCardExport('day-book', 'xlsx')}
            onPdf={() => handleCardExport('day-book', 'pdf')}
          />
          <ReportCard
            icon={Wallet}
            title="Cash Book"
            description="Opening Cash-in-Hand, Cash Receipts (Dr), Cash Payments/Expenses (Cr) & Closing."
            count={countOf('cash-book')}
            onPreview={() => openPreview('cash-book')}
            onExcel={() => handleCardExport('cash-book', 'xlsx')}
            onPdf={() => handleCardExport('cash-book', 'pdf')}
          />
          <ReportCard
            icon={Landmark}
            title="Bank & UPI Book"
            description="Opening Bank balance, UPI/NEFT/RTGS/Cheque inflows, supplier transfers & expenses."
            count={countOf('bank-book')}
            onPreview={() => openPreview('bank-book')}
            onExcel={() => handleCardExport('bank-book', 'xlsx')}
            onPdf={() => handleCardExport('bank-book', 'pdf')}
            extra={
              (overview?.bankAccounts?.length ?? 0) > 0 ? (
                <select
                  value={cardBankAccountId}
                  onChange={(e) => setCardBankAccountId(e.target.value)}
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
              ) : undefined
            }
          />
          <ReportCard
            icon={FileSpreadsheet}
            title="Party Master (Debtors Export)"
            description="Clean retailer master with GSTIN, Billing/Shipping Address & State Codes."
            count={countOf('party-master')}
            onPreview={() => openPreview('party-master')}
            onExcel={() => handleCardExport('party-master', 'xlsx')}
            extra={
              <div className="flex gap-1 text-[11px]">
                <button
                  type="button"
                  onClick={() => setPartyScope('active_in_period')}
                  className={`px-2 py-0.5 rounded-full font-semibold ${
                    partyScope === 'active_in_period' ? 'bg-[#1E3A5F] text-white' : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  Active in FY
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
            onExcel={() => handleCardExport('reconciliation', 'xlsx')}
            onPdf={() => handleCardExport('reconciliation', 'pdf')}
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
            onExcel={() => handleCardExport('sales-vouchers', 'xlsx', salesViewMode)}
            onPdf={() => handleCardExport('sales-vouchers', 'pdf', salesViewMode)}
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
            description="Factory/mill inward bills with GST slabs, freight charges & ITC status."
            count={countOf('purchase-register')}
            onPreview={() => openPreview('purchase-register', purchaseViewMode)}
            onExcel={() => handleCardExport('purchase-register', 'xlsx', purchaseViewMode)}
            onPdf={() => handleCardExport('purchase-register', 'pdf', purchaseViewMode)}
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
            icon={RotateCcw}
            title="Credit Notes (Sales Returns)"
            description="Active & cancelled sales return credit notes with GST reversal breakup."
            count={countOf('credit-notes')}
            onPreview={() => openPreview('credit-notes')}
            onExcel={() => handleCardExport('credit-notes', 'xlsx')}
            onPdf={() => handleCardExport('credit-notes', 'pdf')}
          />
          <ReportCard
            icon={RotateCcw}
            title="Debit Notes (Purchase Returns)"
            description="Goods returned to factories/mills reducing supplier payable & ITC."
            count={countOf('debit-notes')}
            onPreview={() => openPreview('debit-notes')}
            onExcel={() => handleCardExport('debit-notes', 'xlsx')}
            onPdf={() => handleCardExport('debit-notes', 'pdf')}
          />
          <ReportCard
            icon={IndianRupee}
            title="Customer Payment Receipts"
            description="All Cash, UPI, NEFT, RTGS & Cheque collections received from retailers."
            count={countOf('receipt-vouchers')}
            onPreview={() => openPreview('receipt-vouchers')}
            onExcel={() => handleCardExport('receipt-vouchers', 'xlsx')}
            onPdf={() => handleCardExport('receipt-vouchers', 'pdf')}
          />
          <ReportCard
            icon={IndianRupee}
            title="Supplier Payments Register"
            description="Payments made to factories/mills mapped against purchase invoices or on-account."
            count={countOf('supplier-payments')}
            onPreview={() => openPreview('supplier-payments')}
            onExcel={() => handleCardExport('supplier-payments', 'xlsx')}
            onPdf={() => handleCardExport('supplier-payments', 'pdf')}
          />
          <ReportCard
            icon={Wallet}
            title="Business & GST Expenses"
            description="Freight, rent, salary, light bill, vehicle/fuel, packing & office expense register."
            count={countOf('expense-register')}
            onPreview={() => openPreview('expense-register')}
            onExcel={() => handleCardExport('expense-register', 'xlsx')}
            onPdf={() => handleCardExport('expense-register', 'pdf')}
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
            onExcel={() => handleCardExport('outstanding-receivable', 'xlsx')}
            onPdf={() => handleCardExport('outstanding-receivable', 'pdf')}
            extra={
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={reminderPartyId}
                  onChange={(e) => setReminderPartyId(e.target.value)}
                  className="h-8 px-2 rounded-lg border border-slate-300 bg-white text-[11px] font-semibold text-slate-700 max-w-[180px]"
                >
                  <option value="">Select retailer…</option>
                  {(overview?.parties ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={!reminderPartyId}
                  onClick={() => {
                    if (!reminderPartyId) return;
                    void triggerDownload(
                      `/api/accounting/export/collection-reminder?partyId=${encodeURIComponent(reminderPartyId)}&to=${encodeURIComponent(defaultFy.to)}`,
                      `Payment_Reminder_${defaultFy.to}.pdf`,
                      'reminder-pdf'
                    );
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#C2410C] hover:bg-[#9A3412] disabled:bg-slate-200 disabled:text-slate-400 text-white text-xs font-semibold"
                >
                  <Download className="w-3.5 h-3.5" />
                  Reminder PDF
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
            onExcel={() => handleCardExport('outstanding-payable', 'xlsx')}
            onPdf={() => handleCardExport('outstanding-payable', 'pdf')}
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
            onExcel={() => handleCardExport('stock-ledger', 'xlsx')}
            onPdf={() => handleCardExport('stock-ledger', 'pdf')}
          />
          <ReportCard
            icon={Boxes}
            title="Closing Stock Valuation"
            description="Brand, Category, Color, Size & HSN-wise valuation at Wholesale Rate & MRP."
            count={countOf('closing-stock')}
            onPreview={() => openPreview('closing-stock')}
            onExcel={() => handleCardExport('closing-stock', 'xlsx')}
            onPdf={() => handleCardExport('closing-stock', 'pdf')}
          />
          <ReportCard
            icon={PackageMinus}
            title="Non-Moving / Slow-Moving Stock"
            description="Garment SKUs in stock with zero sales in the last 30 / 60 / 90 days."
            count={countOf('slow-moving-stock')}
            onPreview={() => openPreview('slow-moving-stock')}
            onExcel={() => handleCardExport('slow-moving-stock', 'xlsx')}
            onPdf={() => handleCardExport('slow-moving-stock', 'pdf')}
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
            onExcel={() => handleCardExport('sales-purchase-margin', 'xlsx')}
            onPdf={() => handleCardExport('sales-purchase-margin', 'pdf')}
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
            onExcel={() => handleCardExport('gstr1-summary', 'xlsx')}
            onPdf={() => handleCardExport('gstr1-summary', 'pdf')}
          />
          <ReportCard
            icon={Upload}
            title="Purchase ITC & GSTR-2B Match"
            description="All ITC-eligible purchase bills & GST expenses + reconcile against GSTR-2B CSV/Excel."
            count={countOf('purchase-itc-register')}
            onPreview={() => openPreview('purchase-itc-register')}
            onExcel={() => handleCardExport('purchase-itc-register', 'xlsx')}
            onPdf={() => handleCardExport('purchase-itc-register', 'pdf')}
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
            onExcel={() => handleCardExport('gstr3b-net', 'xlsx')}
            onPdf={() => handleCardExport('gstr3b-net', 'pdf')}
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
            onExcel={() => handleCardExport('trial-balance', 'xlsx')}
            onPdf={() => handleCardExport('trial-balance', 'pdf')}
          />
          <ReportCard
            icon={TrendingUp}
            title="Trading & Profit & Loss Account"
            description="Tally Standard Format — Horizontal T-Account with Gross Profit c/o, b/f & Nett Profit."
            count={countOf('trading-pl')}
            onPreview={() => openPreview('trading-pl')}
            onExcel={() => handleCardExport('trading-pl', 'xlsx')}
            onPdf={() => handleCardExport('trading-pl', 'pdf')}
          />
          <ReportCard
            icon={Landmark}
            title="Balance Sheet"
            description="Tally Standard Format — Liabilities vs Assets T-Format with individual Bank Accounts."
            count={countOf('balance-sheet')}
            onPreview={() => openPreview('balance-sheet')}
            onExcel={() => handleCardExport('balance-sheet', 'xlsx')}
            onPdf={() => handleCardExport('balance-sheet', 'pdf')}
          />
        </div>
      )}

      {/* Opened Report Preview Modal (with In-Report Column-Header Filters + Autocomplete + Accurate Filtered Totals) */}
      {previewReport && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-2 sm:p-4"
          onClick={closePreview}
        >
          <div
            className="w-full max-w-[96vw] xl:max-w-7xl max-h-[92vh] bg-white rounded-2xl shadow-2xl flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="px-4 sm:px-5 py-3 bg-[#1E3A5F] text-white flex flex-wrap items-center justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <h3 className="font-bold text-sm sm:text-base truncate">
                  {previewQuery.data?.title ?? 'Loading report...'}
                </h3>
                <p className="text-[11px] text-slate-200 mt-0.5">
                  {isTallyPreview
                    ? `TallyPrime Standard Format • ${fmtShortYmd(modalFrom)} to ${fmtShortYmd(modalTo)}`
                    : `Showing ${totalRowCount} row${totalRowCount === 1 ? '' : 's'} • ${fmtShortYmd(modalFrom)} to ${fmtShortYmd(modalTo)}`}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {isTallyPreview ? (
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => {
                        setDraftFrom(modalFrom);
                        setDraftTo(modalTo);
                        setDatePopoverOpen((v) => !v);
                      }}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                        isCustomDateRange
                          ? 'bg-amber-400 text-slate-900 border-amber-300'
                          : 'bg-white/15 text-white border-white/25 hover:bg-white/25'
                      }`}
                    >
                      <Calendar className="w-3.5 h-3.5" />
                      Period: {fmtShortYmd(modalFrom)} – {fmtShortYmd(modalTo)}
                    </button>
                    {datePopoverOpen && (
                      <DateFilterPopover
                        draftFrom={draftFrom}
                        draftTo={draftTo}
                        onChangeFrom={(v) => {
                          setDraftFrom(v);
                          if (v) setDraftTo(todayIstYmd());
                        }}
                        onChangeTo={setDraftTo}
                        onQuickPreset={(p) => {
                          const d = quickPeriodDates(p);
                          setDraftFrom(d.from);
                          setDraftTo(d.to);
                        }}
                        onReset={() => {
                          const fy = currentFyDates();
                          setModalFrom(fy.from);
                          setModalTo(fy.to);
                          setDraftFrom(fy.from);
                          setDraftTo(fy.to);
                          setDatePopoverOpen(false);
                        }}
                        onApply={() => {
                          if (draftFrom && draftTo && draftTo >= draftFrom) {
                            setModalFrom(draftFrom);
                            setModalTo(draftTo);
                            setPreviewPage(1);
                          }
                          setDatePopoverOpen(false);
                        }}
                        onClose={() => setDatePopoverOpen(false)}
                        align="right"
                      />
                    )}
                  </div>
                ) : (
                  <SearchAutocomplete
                    value={modalSearch}
                    onChange={(v) => {
                      setModalSearch(v);
                      setPreviewPage(1);
                    }}
                    onSelect={(opt) => {
                      if (opt.sublabel && ['Account', 'Party', 'Supplier', 'Vendor', 'Sundry Debtors', 'Sundry Creditors'].includes(opt.sublabel)) {
                        setModalAccountName(opt.value);
                        setModalSearch('');
                      } else {
                        setModalSearch(opt.value);
                      }
                      setPreviewPage(1);
                    }}
                    options={previewQuery.data?.searchSuggestions ?? []}
                    placeholder="Search party, bill no, HSN..."
                    darkSurface
                    className="w-56 sm:w-64"
                  />
                )}

                <button
                  type="button"
                  title="Export Excel (Alt+E)"
                  onClick={() => handleModalExport('xlsx')}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1"
                >
                  <Download className="w-3.5 h-3.5" />
                  Excel
                </button>
                <button
                  type="button"
                  title="Export PDF (Alt+P)"
                  onClick={() => handleModalExport('pdf')}
                  className="px-3 py-1.5 rounded-lg bg-white text-[#1E3A5F] hover:bg-slate-100 text-xs font-semibold inline-flex items-center gap-1"
                >
                  <FileText className="w-3.5 h-3.5" />
                  PDF
                </button>
                <button
                  type="button"
                  onClick={closePreview}
                  aria-label="Close preview"
                  className="p-1.5 rounded-lg hover:bg-white/15"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Slim Active Filter Chips Strip (only visible when at least 1 filter is active) */}
            {activeChips.length > 0 && (
              <div className="px-4 sm:px-5 py-2 bg-indigo-50/70 border-b border-indigo-200/80 flex flex-wrap items-center gap-1.5 text-xs shrink-0">
                <span className="font-semibold text-[#1E3A5F] mr-1">Active Filters:</span>
                {activeChips.map((chip) => (
                  <span
                    key={chip.id}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white border border-indigo-200 text-[#1E3A5F] font-semibold"
                  >
                    {chip.label}
                    <button
                      type="button"
                      onClick={chip.onRemove}
                      className="text-slate-400 hover:text-rose-600"
                      aria-label={`Remove ${chip.label}`}
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}
                <button
                  type="button"
                  onClick={resetModalFilters}
                  className="ml-auto text-[11px] font-bold text-[#C2410C] hover:underline"
                >
                  Clear All
                </button>
              </div>
            )}

            {/* Modal Body */}
            <div className="flex-1 overflow-auto p-3 sm:p-4">
              {previewQuery.isLoading ? (
                <TableRowsSkeleton rows={8} cols={6} />
              ) : previewQuery.error ? (
                <div className="py-10 text-center text-sm text-red-600">
                  {previewQuery.error instanceof Error ? previewQuery.error.message : 'Unable to load preview'}
                </div>
              ) : previewQuery.data?.tallyStatement ? (
                <TallyStatementView
                  statement={previewQuery.data.tallyStatement}
                  detailMode={tallyDetailMode}
                  onDetailModeChange={setTallyDetailMode}
                />
              ) : visibleRows.length === 0 ? (
                <div className="py-16 text-center space-y-3">
                  <p className="text-sm font-medium text-slate-600">
                    No matching records for the selected filters.
                  </p>
                  {activeChips.length > 0 && (
                    <button
                      type="button"
                      onClick={resetModalFilters}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#1E3A5F] text-white text-xs font-semibold hover:bg-[#152a45]"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      Reset Filters
                    </button>
                  )}
                </div>
              ) : (
                <table className="w-full text-xs border border-slate-200 border-collapse">
                  <thead className="bg-slate-100 text-slate-700 sticky top-0 z-20">
                    <tr>
                      {previewQuery.data?.columns.map((c, cIdx) => {
                        const isDateCol = DATE_COLUMN_KEYS.has(c.key);
                        const isAcctCol = ACCOUNT_COL_KEYS.has(c.key);
                        const colOpts = previewQuery.data?.filterOptions?.[c.key] ?? [];
                        const isFilterableCol =
                          FILTERABLE_COLUMN_KEYS.has(c.key) && colOpts.length > 0;
                        const activeColVal = isAcctCol
                          ? modalAccountName
                          : modalColFilters[c.key] ?? '';
                        const alignRight = cIdx >= (previewQuery.data?.columns.length ?? 0) - 2;

                        return (
                          <th
                            key={c.key}
                            className={`relative px-3 py-2.5 border-b border-slate-300 whitespace-nowrap font-bold ${
                              c.kind === 'text' ? 'text-left' : 'text-right'
                            }`}
                          >
                            <div
                              className={`inline-flex items-center gap-1.5 ${
                                c.kind === 'text' ? 'justify-start' : 'justify-end'
                              }`}
                            >
                              <span>{c.label.replace(/_/g, ' ')}</span>

                              {isDateCol && (
                                <button
                                  type="button"
                                  title="Filter date range (F2)"
                                  onClick={() => {
                                    setDraftFrom(modalFrom);
                                    setDraftTo(modalTo);
                                    setOpenColFilter(null);
                                    setDatePopoverOpen((v) => !v);
                                  }}
                                  className={`p-0.5 rounded transition-colors ${
                                    isCustomDateRange
                                      ? 'bg-[#C2410C] text-white'
                                      : 'text-slate-400 hover:text-[#1E3A5F] hover:bg-slate-200'
                                  }`}
                                >
                                  <Filter className="w-3.5 h-3.5" />
                                </button>
                              )}

                              {!isDateCol && isFilterableCol && (
                                <button
                                  type="button"
                                  title={`Filter ${c.label.replace(/_/g, ' ')}`}
                                  onClick={() => {
                                    setDatePopoverOpen(false);
                                    setOpenColFilter((prev) => (prev === c.key ? null : c.key));
                                  }}
                                  className={`p-0.5 rounded transition-colors ${
                                    activeColVal
                                      ? 'bg-[#C2410C] text-white'
                                      : 'text-slate-400 hover:text-[#1E3A5F] hover:bg-slate-200'
                                  }`}
                                >
                                  <Filter className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>

                            {isDateCol && datePopoverOpen && (
                              <DateFilterPopover
                                draftFrom={draftFrom}
                                draftTo={draftTo}
                                onChangeFrom={(v) => {
                                  setDraftFrom(v);
                                  if (v) setDraftTo(todayIstYmd());
                                }}
                                onChangeTo={setDraftTo}
                                onQuickPreset={(p) => {
                                  const d = quickPeriodDates(p);
                                  setDraftFrom(d.from);
                                  setDraftTo(d.to);
                                }}
                                onReset={() => {
                                  const fy = currentFyDates();
                                  setModalFrom(fy.from);
                                  setModalTo(fy.to);
                                  setDraftFrom(fy.from);
                                  setDraftTo(fy.to);
                                  setPreviewPage(1);
                                  setDatePopoverOpen(false);
                                }}
                                onApply={() => {
                                  if (draftFrom && draftTo && draftTo >= draftFrom) {
                                    setModalFrom(draftFrom);
                                    setModalTo(draftTo);
                                    setPreviewPage(1);
                                  }
                                  setDatePopoverOpen(false);
                                }}
                                onClose={() => setDatePopoverOpen(false)}
                                align={alignRight ? 'right' : 'left'}
                              />
                            )}

                            {!isDateCol && openColFilter === c.key && (
                              <ColumnValueFilterPopover
                                label={c.label.replace(/_/g, ' ')}
                                options={colOpts}
                                selected={activeColVal}
                                align={alignRight ? 'right' : 'left'}
                                onSelect={(val) => {
                                  if (isAcctCol) {
                                    setModalAccountName(val);
                                  } else {
                                    setModalColFilters((prev) => {
                                      const next = { ...prev };
                                      if (!val) delete next[c.key];
                                      else next[c.key] = val;
                                      return next;
                                    });
                                  }
                                  setPreviewPage(1);
                                  setOpenColFilter(null);
                                }}
                                onClose={() => setOpenColFilter(null)}
                              />
                            )}
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {visibleRows.map((row, rIdx) => (
                      <tr
                        key={rIdx}
                        className={`${
                          isLedgerBalanceRow(row)
                            ? 'bg-slate-50/90 font-semibold'
                            : 'hover:bg-slate-50'
                        }`}
                      >
                        {previewQuery.data?.columns.map((c) => (
                          <td
                            key={c.key}
                            className={`px-3 py-2 whitespace-nowrap ${
                              c.kind === 'text'
                                ? 'text-left text-slate-800'
                                : 'text-right tabular-nums text-slate-900 font-medium'
                            }`}
                          >
                            {formatPreviewCell(c, row[c.key])}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                  {displayTotalsRow && (
                    <tfoot className="bg-slate-100 font-bold text-slate-900 border-t-2 border-slate-300 sticky bottom-0 z-10">
                      <tr>
                        {previewQuery.data?.columns.map((c) => (
                          <td
                            key={c.key}
                            className={`px-3 py-2.5 whitespace-nowrap ${
                              c.kind === 'text' ? 'text-left' : 'text-right tabular-nums'
                            }`}
                          >
                            {formatPreviewCell(c, displayTotalsRow[c.key])}
                          </td>
                        ))}
                      </tr>
                    </tfoot>
                  )}
                </table>
              )}
            </div>

            {!isTallyPreview &&
              previewQuery.data &&
              previewQuery.data.pagination.totalPages > 1 && (
                <div className="px-5 py-2.5 border-t border-slate-200 bg-slate-50 flex items-center justify-between text-xs shrink-0">
                  <span>
                    Page {previewQuery.data.pagination.page} of {previewQuery.data.pagination.totalPages} ({totalRowCount} rows)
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
                  Upload GSTR-2B CSV / Excel / JSON exported from GST Portal for FY{' '}
                  <strong>{fmtShortYmd(defaultFy.from)} to {fmtShortYmd(defaultFy.to)}</strong>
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

// ============================================================================
// IN-REPORT POPOVERS (Date Range & Searchable Column Value Filter)
// ============================================================================

function DateFilterPopover({
  draftFrom,
  draftTo,
  onChangeFrom,
  onChangeTo,
  onQuickPreset,
  onReset,
  onApply,
  onClose,
  align = 'left',
}: {
  draftFrom: string;
  draftTo: string;
  onChangeFrom: (v: string) => void;
  onChangeTo: (v: string) => void;
  onQuickPreset: (p: 'fy' | 'this_month' | 'last_month' | 'this_quarter') => void;
  onReset: () => void;
  onApply: () => void;
  onClose: () => void;
  align?: 'left' | 'right';
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  return (
    <div
      ref={ref}
      onClick={(e) => e.stopPropagation()}
      className={`absolute top-full mt-2 w-72 bg-white border border-slate-200 rounded-xl shadow-xl p-3.5 z-[70] text-left font-normal text-slate-800 space-y-3 ${
        align === 'right' ? 'right-0' : 'left-0'
      }`}
    >
      <div className="flex items-center justify-between">
        <span className="text-xs font-bold text-[#1E3A5F]">Filter by Date Range</span>
        <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-700">
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="space-y-2">
        <div>
          <label className="block text-[11px] font-semibold text-slate-600 mb-0.5">
            From Date <span className="text-slate-400 font-normal">(auto-sets To = Today)</span>
          </label>
          <CustomDatePicker value={draftFrom} onChange={onChangeFrom} />
        </div>
        <div>
          <label className="block text-[11px] font-semibold text-slate-600 mb-0.5">To Date</label>
          <CustomDatePicker value={draftTo} onChange={onChangeTo} />
        </div>
      </div>

      <div className="flex flex-wrap gap-1 pt-1 border-t border-slate-100">
        {(
          [
            ['fy', 'Full FY'],
            ['this_month', 'This Month'],
            ['last_month', 'Last Month'],
            ['this_quarter', 'This Quarter'],
          ] as const
        ).map(([p, lbl]) => (
          <button
            key={p}
            type="button"
            onClick={() => onQuickPreset(p)}
            className="px-2 py-1 rounded-md bg-slate-100 hover:bg-indigo-50 hover:text-[#1E3A5F] text-[10px] font-semibold text-slate-700"
          >
            {lbl}
          </button>
        ))}
        <button
          type="button"
          onClick={onReset}
          className="px-2 py-1 rounded-md bg-rose-50 hover:bg-rose-100 text-[10px] font-semibold text-rose-700"
        >
          Reset
        </button>
      </div>

      <div className="flex justify-end gap-1.5 pt-1 border-t border-slate-100">
        <button
          type="button"
          onClick={onClose}
          className="px-3 py-1.5 rounded-lg border border-slate-200 text-[11px] font-semibold text-slate-600 hover:bg-slate-50"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={onApply}
          className="px-3.5 py-1.5 rounded-lg bg-[#1E3A5F] text-white text-[11px] font-bold hover:bg-[#152a45]"
        >
          Apply
        </button>
      </div>
    </div>
  );
}

function ColumnValueFilterPopover({
  label,
  options,
  selected,
  onSelect,
  onClose,
  align = 'left',
}: {
  label: string;
  options: string[];
  selected: string;
  onSelect: (value: string) => void;
  onClose: () => void;
  align?: 'left' | 'right';
}) {
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const ref = useRef<HTMLDivElement>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? options.filter((o) => o.toLowerCase().includes(q)) : options;
  }, [options, query]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [onClose]);

  return (
    <div
      ref={ref}
      onClick={(e) => e.stopPropagation()}
      className={`absolute top-full mt-2 w-60 bg-white border border-slate-200 rounded-xl shadow-xl p-2.5 z-[70] text-left font-normal text-slate-800 space-y-2 ${
        align === 'right' ? 'right-0' : 'left-0'
      }`}
    >
      <div className="flex items-center justify-between px-0.5">
        <span className="text-[11px] font-bold text-[#1E3A5F]">Filter {label}</span>
        {selected && (
          <button
            type="button"
            onClick={() => onSelect('')}
            className="text-[10px] font-bold text-[#C2410C] hover:underline"
          >
            Clear
          </button>
        )}
      </div>

      <input
        type="text"
        autoFocus
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActiveIdx(0);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose();
          else if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActiveIdx((prev) => (filtered.length ? (prev + 1) % filtered.length : 0));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActiveIdx((prev) => (filtered.length ? (prev - 1 + filtered.length) % filtered.length : 0));
          } else if (e.key === 'Enter' && filtered.length > 0) {
            e.preventDefault();
            onSelect(filtered[activeIdx] ?? filtered[0]);
          }
        }}
        placeholder={`Search ${label}...`}
        className="w-full h-8 px-2.5 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]"
      />

      <ul className="max-h-52 overflow-y-auto divide-y divide-slate-100 text-xs">
        <li
          onMouseDown={(e) => {
            e.preventDefault();
            onSelect('');
          }}
          className={`px-2.5 py-1.5 cursor-pointer rounded-md font-semibold ${
            !selected ? 'bg-indigo-50 text-[#1E3A5F]' : 'text-slate-600 hover:bg-slate-50'
          }`}
        >
          All / Clear
        </li>
        {filtered.length === 0 ? (
          <li className="px-2.5 py-2 text-[11px] text-slate-400">No matches</li>
        ) : (
          filtered.map((opt, idx) => (
            <li
              key={opt}
              onMouseEnter={() => setActiveIdx(idx)}
              onMouseDown={(e) => {
                e.preventDefault();
                onSelect(opt);
              }}
              className={`px-2.5 py-1.5 cursor-pointer rounded-md truncate ${
                selected === opt
                  ? 'bg-[#1E3A5F] text-white font-semibold'
                  : idx === activeIdx
                    ? 'bg-indigo-50 text-[#1E3A5F]'
                    : 'text-slate-700 hover:bg-slate-50'
              }`}
            >
              {opt}
            </li>
          ))
        )}
      </ul>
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
            <h3 className="text-sm font-bold text-slate-900 leading-snug">{title}</h3>
          </div>
          <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 text-[11px] font-bold tabular-nums shrink-0">
            {count}
          </span>
        </div>
        <p className="text-xs text-slate-600 leading-relaxed">{description}</p>
        {extra && <div className="pt-0.5">{extra}</div>}
      </div>

      <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-slate-100">
        <button
          type="button"
          onClick={onPreview}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1E3A5F] hover:bg-[#152a45] text-white text-xs font-semibold transition-colors"
        >
          <Eye className="w-3.5 h-3.5" />
          Preview
        </button>
        <button
          type="button"
          onClick={onExcel}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-semibold transition-colors"
        >
          <Download className="w-3.5 h-3.5" />
          Excel
        </button>
        {onPdf && (
          <button
            type="button"
            onClick={onPdf}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors"
          >
            <FileText className="w-3.5 h-3.5" />
            PDF
          </button>
        )}
      </div>
    </div>
  );
}
