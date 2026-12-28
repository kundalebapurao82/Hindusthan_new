import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Archive,
  BookOpen,
  Boxes,
  Calculator,
  CheckCircle2,
  Clock,
  Download,
  Eye,
  FileCheck2,
  FileSpreadsheet,
  FileText,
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
import { CustomSelect } from '../../components/ui/CustomSelect';
import { PageHeader } from '../../components/ui/PageHeader';
import { useBackClose } from '../../hooks/useBackClose';
import { ApiError, apiFetch } from '../../lib/api';
import { isAdminLike } from '../../lib/constants';
import { fetchAuthorizedDownload, triggerBlobDownload } from '../../lib/pdfDownload';
import { useAuthStore } from '../../stores/authStore';
import type { AccountingReportKey } from './AccountingReportDetailPage';

type SoftwarePreset = 'UNIVERSAL' | 'MIRACLE' | 'TALLY' | 'BUSY' | 'ZOHO';
type HubTab = 'books' | 'registers' | 'outstanding' | 'stock' | 'gst' | 'final';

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

function currentFyDates(): { from: string; to: string } {
  const { y, m } = getIstParts();
  const fyStartYear = m >= 3 ? y : y - 1;
  return { from: fmtYmd(fyStartYear, 3, 1), to: fmtYmd(fyStartYear + 1, 2, 31) };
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

export function AccountingReportsPage() {
  const user = useAuthStore((s) => s.user);
  const canEditConfig = isAdminLike(user?.role ?? 'WORKER');
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const basePath = user?.role === 'WORKER' ? '/worker' : '/admin';

  const defaultFy = useMemo(() => currentFyDates(), []);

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

  const [gstr2bModalOpen, setGstr2bModalOpen] = useState(false);
  const [gstr2bResult, setGstr2bResult] = useState<Gstr2bReconcileResult | null>(null);
  const [gstr2bError, setGstr2bError] = useState<string | null>(null);

  useBackClose(configOpen, () => setConfigOpen(false));
  useBackClose(gstr2bModalOpen, () => setGstr2bModalOpen(false));

  // Redirect legacy ?openReport=<key> links straight to the full-page report route
  useEffect(() => {
    const requested = searchParams.get('openReport');
    if (!requested) return;
    const next = new URLSearchParams(searchParams);
    next.delete('openReport');
    setSearchParams(next, { replace: true });
    navigate(`${basePath}/accounting/report/${encodeURIComponent(requested)}`, { replace: true });
  }, [searchParams, basePath, navigate, setSearchParams]);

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

  const openReportPage = (reportKey: AccountingReportKey, viewOverride?: string) => {
    const sp = new URLSearchParams();
    if (viewOverride) sp.set('view', viewOverride);
    if (reportKey === 'bank-book' && cardBankAccountId) {
      sp.set('bankAccountId', cardBankAccountId);
    }
    if (reportKey === 'slow-moving-stock') {
      sp.set('slowDays', String(slowDays));
    }
    if (reportKey === 'party-master') {
      sp.set('partyScope', partyScope);
    }
    const qs = sp.toString();
    navigate(`${basePath}/accounting/report/${reportKey}${qs ? `?${qs}` : ''}`);
  };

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

  const handleCardExport = (
    reportKey: AccountingReportKey,
    format: 'xlsx' | 'pdf',
    viewOverride?: string
  ) => {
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

  const overview = overviewQuery.data;
  const warnings = overview?.warnings ?? [];
  const countOf = (k: AccountingReportKey) => overview?.counts?.[k] ?? 0;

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
            onOpen={() => openReportPage('party-ledger')}
            onExcel={() => handleCardExport('party-ledger', 'xlsx')}
            onPdf={() => handleCardExport('party-ledger', 'pdf')}
            extra={
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handleWhatsAppLedgerShare();
                }}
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
            onOpen={() => openReportPage('day-book')}
            onExcel={() => handleCardExport('day-book', 'xlsx')}
            onPdf={() => handleCardExport('day-book', 'pdf')}
          />
          <ReportCard
            icon={Wallet}
            title="Cash Book"
            description="Opening Cash-in-Hand, Cash Receipts (Dr), Cash Payments/Expenses (Cr) & Closing."
            count={countOf('cash-book')}
            onOpen={() => openReportPage('cash-book')}
            onExcel={() => handleCardExport('cash-book', 'xlsx')}
            onPdf={() => handleCardExport('cash-book', 'pdf')}
          />
          <ReportCard
            icon={Landmark}
            title="Bank & UPI Book"
            description="Opening Bank balance, UPI/NEFT/RTGS/Cheque inflows, supplier transfers & expenses."
            count={countOf('bank-book')}
            onOpen={() => openReportPage('bank-book')}
            onExcel={() => handleCardExport('bank-book', 'xlsx')}
            onPdf={() => handleCardExport('bank-book', 'pdf')}
            extra={
              (overview?.bankAccounts?.length ?? 0) > 0 ? (
                <select
                  value={cardBankAccountId}
                  onClick={(e) => e.stopPropagation()}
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
            onOpen={() => openReportPage('party-master')}
            onExcel={() => handleCardExport('party-master', 'xlsx')}
            extra={
              <div className="flex gap-1 text-[11px]" onClick={(e) => e.stopPropagation()}>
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
            onOpen={() => openReportPage('reconciliation')}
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
            onOpen={() => openReportPage('sales-vouchers', salesViewMode)}
            onExcel={() => handleCardExport('sales-vouchers', 'xlsx', salesViewMode)}
            onPdf={() => handleCardExport('sales-vouchers', 'pdf', salesViewMode)}
            extra={
              <div className="flex flex-wrap gap-1 text-[11px]" onClick={(e) => e.stopPropagation()}>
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
            onOpen={() => openReportPage('purchase-register', purchaseViewMode)}
            onExcel={() => handleCardExport('purchase-register', 'xlsx', purchaseViewMode)}
            onPdf={() => handleCardExport('purchase-register', 'pdf', purchaseViewMode)}
            extra={
              <div className="flex flex-wrap gap-1 text-[11px]" onClick={(e) => e.stopPropagation()}>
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
            onOpen={() => openReportPage('credit-notes')}
            onExcel={() => handleCardExport('credit-notes', 'xlsx')}
            onPdf={() => handleCardExport('credit-notes', 'pdf')}
          />
          <ReportCard
            icon={RotateCcw}
            title="Debit Notes (Purchase Returns)"
            description="Goods returned to factories/mills reducing supplier payable & ITC."
            count={countOf('debit-notes')}
            onOpen={() => openReportPage('debit-notes')}
            onExcel={() => handleCardExport('debit-notes', 'xlsx')}
            onPdf={() => handleCardExport('debit-notes', 'pdf')}
          />
          <ReportCard
            icon={IndianRupee}
            title="Customer Payment Receipts"
            description="All Cash, UPI, NEFT, RTGS & Cheque collections received from retailers."
            count={countOf('receipt-vouchers')}
            onOpen={() => openReportPage('receipt-vouchers')}
            onExcel={() => handleCardExport('receipt-vouchers', 'xlsx')}
            onPdf={() => handleCardExport('receipt-vouchers', 'pdf')}
          />
          <ReportCard
            icon={IndianRupee}
            title="Supplier Payments Register"
            description="Payments made to factories/mills mapped against purchase invoices or on-account."
            count={countOf('supplier-payments')}
            onOpen={() => openReportPage('supplier-payments')}
            onExcel={() => handleCardExport('supplier-payments', 'xlsx')}
            onPdf={() => handleCardExport('supplier-payments', 'pdf')}
          />
          <ReportCard
            icon={Wallet}
            title="Business & GST Expenses"
            description="Freight, rent, salary, light bill, vehicle/fuel, packing & office expense register."
            count={countOf('expense-register')}
            onOpen={() => openReportPage('expense-register')}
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
            onOpen={() => openReportPage('outstanding-receivable')}
            onExcel={() => handleCardExport('outstanding-receivable', 'xlsx')}
            onPdf={() => handleCardExport('outstanding-receivable', 'pdf')}
            extra={
              <div className="flex flex-wrap items-center gap-2" onClick={(e) => e.stopPropagation()}>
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
            onOpen={() => openReportPage('outstanding-payable')}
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
            onOpen={() => openReportPage('stock-ledger')}
            onExcel={() => handleCardExport('stock-ledger', 'xlsx')}
            onPdf={() => handleCardExport('stock-ledger', 'pdf')}
          />
          <ReportCard
            icon={Boxes}
            title="Closing Stock Valuation"
            description="Brand, Category, Color, Size & HSN-wise valuation at Wholesale Rate & MRP."
            count={countOf('closing-stock')}
            onOpen={() => openReportPage('closing-stock')}
            onExcel={() => handleCardExport('closing-stock', 'xlsx')}
            onPdf={() => handleCardExport('closing-stock', 'pdf')}
          />
          <ReportCard
            icon={PackageMinus}
            title="Non-Moving / Slow-Moving Stock"
            description="Garment SKUs in stock with zero sales in the last 30 / 60 / 90 days."
            count={countOf('slow-moving-stock')}
            onOpen={() => openReportPage('slow-moving-stock')}
            onExcel={() => handleCardExport('slow-moving-stock', 'xlsx')}
            onPdf={() => handleCardExport('slow-moving-stock', 'pdf')}
            extra={
              <div className="flex gap-1 text-[11px]" onClick={(e) => e.stopPropagation()}>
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
            onOpen={() => openReportPage('sales-purchase-margin')}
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
            onOpen={() => openReportPage('gstr1-summary')}
            onExcel={() => handleCardExport('gstr1-summary', 'xlsx')}
            onPdf={() => handleCardExport('gstr1-summary', 'pdf')}
          />
          <ReportCard
            icon={Upload}
            title="Purchase ITC & GSTR-2B Match"
            description="All ITC-eligible purchase bills & GST expenses + reconcile against GSTR-2B CSV/Excel."
            count={countOf('purchase-itc-register')}
            onOpen={() => openReportPage('purchase-itc-register')}
            onExcel={() => handleCardExport('purchase-itc-register', 'xlsx')}
            onPdf={() => handleCardExport('purchase-itc-register', 'pdf')}
            extra={
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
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
            onOpen={() => openReportPage('gstr3b-net')}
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
            onOpen={() => openReportPage('trial-balance')}
            onExcel={() => handleCardExport('trial-balance', 'xlsx')}
            onPdf={() => handleCardExport('trial-balance', 'pdf')}
          />
          <ReportCard
            icon={TrendingUp}
            title="Trading & Profit & Loss Account"
            description="Tally Standard Format — Horizontal T-Account with Gross Profit c/o, b/f & Nett Profit."
            count={countOf('trading-pl')}
            onOpen={() => openReportPage('trading-pl')}
            onExcel={() => handleCardExport('trading-pl', 'xlsx')}
            onPdf={() => handleCardExport('trading-pl', 'pdf')}
          />
          <ReportCard
            icon={Landmark}
            title="Balance Sheet"
            description="Tally Standard Format — Liabilities vs Assets T-Format with individual Bank Accounts."
            count={countOf('balance-sheet')}
            onOpen={() => openReportPage('balance-sheet')}
            onExcel={() => handleCardExport('balance-sheet', 'xlsx')}
            onPdf={() => handleCardExport('balance-sheet', 'pdf')}
          />
        </div>
      )}

      {/* GSTR-2B Reconciliation Modal (100% opaque backdrop) */}
      {gstr2bModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#F1F5F9] p-3"
          onClick={() => setGstr2bModalOpen(false)}
        >
          <div
            className="w-full max-w-3xl max-h-[88vh] bg-white border border-slate-200 rounded-2xl shadow-xl flex flex-col overflow-hidden"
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

      {/* Right-Side Ledger Mapping Slide-Over Drawer (100% opaque backdrop) */}
      {configOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-[#F1F5F9]"
          onClick={() => setConfigOpen(false)}
        >
          <aside
            className="w-full max-w-lg bg-white h-full border-l border-slate-200 shadow-xl flex flex-col overflow-hidden"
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
  onOpen: () => void;
  onExcel: () => void;
  onPdf?: () => void;
  extra?: React.ReactNode;
}

function ReportCard({
  icon: Icon,
  title,
  description,
  count,
  onOpen,
  onExcel,
  onPdf,
  extra,
}: ReportCardProps) {
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen();
        }
      }}
      className="bg-white border border-slate-200/80 hover:border-[#1E3A5F]/40 rounded-2xl p-4 sm:p-5 shadow-xs hover:shadow-sm transition-all flex flex-col justify-between gap-4 cursor-pointer text-left"
    >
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

      <div
        className="flex flex-wrap items-center gap-2 pt-3 border-t border-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onOpen}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1E3A5F] hover:bg-[#152a45] text-white text-xs font-semibold transition-colors"
        >
          <Eye className="w-3.5 h-3.5" />
          Open Report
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
