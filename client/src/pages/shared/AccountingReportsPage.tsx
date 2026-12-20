import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Archive,
  Boxes,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Eye,
  FileSpreadsheet,
  FileText,
  Filter,
  IndianRupee,
  Landmark,
  ReceiptText,
  RotateCcw,
  Settings2,
  SlidersHorizontal,
  Wallet,
  X,
} from 'lucide-react';
import { CustomDatePicker } from '../../components/ui/CustomDatePicker';
import { CustomSelect } from '../../components/ui/CustomSelect';
import { PageHeader } from '../../components/ui/PageHeader';
import { CardGridSkeleton, TableRowsSkeleton } from '../../components/ui/Skeleton';
import { useBackClose } from '../../hooks/useBackClose';
import { apiFetch } from '../../lib/api';
import { isAdminLike } from '../../lib/constants';
import { fetchAuthorizedDownload, triggerBlobDownload } from '../../lib/pdfDownload';
import { useAuthStore } from '../../stores/authStore';

type PeriodPreset = 'this_month' | 'last_month' | 'this_quarter' | 'fy' | 'custom';
type SoftwarePreset = 'UNIVERSAL' | 'MIRACLE' | 'TALLY' | 'BUSY' | 'ZOHO';
type ReportKey =
  | 'sales-vouchers'
  | 'credit-notes'
  | 'receipt-vouchers'
  | 'party-master'
  | 'reconciliation'
  | 'closing-stock'
  | 'gstr1-summary';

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
  kpis: {
    gross_sales: number;
    active_credit_notes: number;
    net_sales: number;
    net_gst_liability: number;
    payments_received: number;
    closing_stock_value: number;
    invoice_count: number;
    credit_note_count: number;
    cancelled_credit_note_count: number;
    payment_count: number;
  };
  counts: Record<ReportKey, number>;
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
  pagination: {
    page: number;
    pageSize: number;
    totalRows: number;
    totalPages: number;
  };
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

const GSTR_SHEET_PILLS = [
  'B2B',
  'B2CS',
  'CDNR / CDNUR',
  'HSN Summary',
  'Table 13 Docs',
  'GSTR-3B 3.1(a)',
] as const;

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

function fyLabel(fyStartYear: number): string {
  return `${fyStartYear}-${String(fyStartYear + 1).slice(-2)}`;
}

function presetDates(
  preset: Exclude<PeriodPreset, 'custom'>,
  fyStartYear: number
): { from: string; to: string } {
  const { y, m } = getIstParts();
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
  const userRole = user?.role ?? 'WORKER';
  const canEditConfig = isAdminLike(userRole);
  const queryClient = useQueryClient();

  const defaultFy = useMemo(() => currentFyStartYear(), []);
  const [fyStartYear, setFyStartYear] = useState<number>(defaultFy);
  const [periodPreset, setPeriodPreset] = useState<PeriodPreset>('this_month');
  const initialDates = useMemo(() => presetDates('this_month', defaultFy), [defaultFy]);

  const [fromDate, setFromDate] = useState<string>(initialDates.from);
  const [toDate, setToDate] = useState<string>(initialDates.to);
  const [preset, setPreset] = useState<SoftwarePreset | ''>('');
  const [partyId, setPartyId] = useState<string>('');
  const [customerType, setCustomerType] = useState<'ALL' | 'B2B' | 'B2C'>('ALL');
  const [supplyType, setSupplyType] = useState<'ALL' | 'INTRA' | 'INTER'>('ALL');
  const [gstRate, setGstRate] = useState<string>('ALL');
  const [salesMode, setSalesMode] = useState<'bill_wise' | 'item_wise'>('bill_wise');
  const [partyScope, setPartyScope] = useState<'active_in_period' | 'all_active'>('active_in_period');

  const [moreFiltersOpen, setMoreFiltersOpen] = useState(false);
  const [warningsOpen, setWarningsOpen] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  const [configForm, setConfigForm] = useState<AccountingConfig>(DEFAULT_CONFIG);
  const [configMsg, setConfigMsg] = useState<string | null>(null);
  const [downloadMsg, setDownloadMsg] = useState<string | null>(null);
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);

  const [previewReport, setPreviewReport] = useState<ReportKey | null>(null);
  const [previewPage, setPreviewPage] = useState<number>(1);
  useBackClose(previewReport !== null, () => setPreviewReport(null));
  useBackClose(configOpen, () => setConfigOpen(false));

  useEffect(() => {
    if (!configOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setConfigOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [configOpen]);

  const applyPreset = (p: Exclude<PeriodPreset, 'custom'>) => {
    setPeriodPreset(p);
    const d = presetDates(p, fyStartYear);
    setFromDate(d.from);
    setToDate(d.to);
  };

  const resetSecondaryFilters = () => {
    setFyStartYear(defaultFy);
    setPartyId('');
    setCustomerType('ALL');
    setSupplyType('ALL');
    setGstRate('ALL');
  };

  const activeExtraFilterCount = useMemo(() => {
    let count = 0;
    if (fyStartYear !== defaultFy) count += 1;
    if (partyId) count += 1;
    if (customerType !== 'ALL') count += 1;
    if (supplyType !== 'ALL') count += 1;
    if (gstRate !== 'ALL') count += 1;
    return count;
  }, [fyStartYear, defaultFy, partyId, customerType, supplyType, gstRate]);

  const baseQueryParams = useMemo(() => {
    const sp = new URLSearchParams();
    if (fromDate) sp.set('from', fromDate);
    if (toDate) sp.set('to', toDate);
    if (partyId) sp.set('partyId', partyId);
    if (customerType !== 'ALL') sp.set('customerType', customerType);
    if (supplyType !== 'ALL') sp.set('supplyType', supplyType);
    if (gstRate !== 'ALL') sp.set('gstRate', gstRate);
    if (preset) sp.set('preset', preset);
    sp.set('mode', salesMode);
    sp.set('partyScope', partyScope);
    return sp.toString();
  }, [fromDate, toDate, partyId, customerType, supplyType, gstRate, preset, salesMode, partyScope]);

  const overviewQuery = useQuery<OverviewResponse>({
    queryKey: ['accounting-overview', baseQueryParams],
    queryFn: () => apiFetch<OverviewResponse>(`/api/accounting/overview?${baseQueryParams}`),
    staleTime: 20_000,
  });

  useEffect(() => {
    if (overviewQuery.data?.accountingConfig) {
      setConfigForm(overviewQuery.data.accountingConfig);
      if (!preset) {
        setPreset(overviewQuery.data.accountingConfig.defaultSoftwarePreset);
      }
    }
  }, [overviewQuery.data?.accountingConfig]); // eslint-disable-line react-hooks/exhaustive-deps

  const previewQuery = useQuery<PreviewResponse>({
    queryKey: ['accounting-preview', previewReport, baseQueryParams, previewPage],
    queryFn: () =>
      apiFetch<PreviewResponse>(
        `/api/accounting/preview/${previewReport}?${baseQueryParams}&page=${previewPage}&pageSize=50`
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
      setConfigMsg('Ledger mapping saved successfully.');
      void queryClient.invalidateQueries({ queryKey: ['accounting-overview'] });
    },
    onError: (err) => {
      setConfigMsg(err instanceof Error ? err.message : 'Unable to save mapping');
    },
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

  const handleExportReport = (reportKey: ReportKey, format: 'xlsx' | 'pdf') => {
    const ext = format === 'pdf' ? 'pdf' : 'xlsx';
    void triggerDownload(
      `/api/accounting/export/${reportKey}?${baseQueryParams}&format=${format}`,
      `${reportKey}.${ext}`,
      `${reportKey}:${format}`
    );
  };

  const handleDownloadCompleteZip = () => {
    const rawFirm = user?.shop_settings?.firm_name || user?.tenant?.shop_name || 'Wholesale_Shop';
    const safeFirm = rawFirm.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'Wholesale_Shop';
    void triggerDownload(
      `/api/accounting/export/complete-pack?${baseQueryParams}`,
      `${safeFirm}_Accounting_Pack.zip`,
      'complete-pack'
    );
  };

  const openPreview = (reportKey: ReportKey) => {
    setPreviewPage(1);
    setPreviewReport(reportKey);
  };

  const fyOptions = useMemo(
    () =>
      [defaultFy, defaultFy - 1, defaultFy - 2].map((y) => ({
        value: String(y),
        label: `FY ${fyLabel(y)}`,
      })),
    [defaultFy]
  );

  const slabOptions = useMemo(() => {
    const rates = new Set<number>([0, 5, 12, 18, ...(overviewQuery.data?.availableGstRates ?? [])]);
    return [
      { value: 'ALL', label: 'All GST Slabs' },
      ...[...rates]
        .sort((a, b) => a - b)
        .map((r) => ({ value: String(r), label: `${r}% GST` })),
    ];
  }, [overviewQuery.data?.availableGstRates]);

  const partyOptions = useMemo(
    () => [
      { value: '', label: 'All Parties' },
      ...(overviewQuery.data?.parties ?? []).map((p) => ({ value: p.id, label: p.label })),
    ],
    [overviewQuery.data?.parties]
  );

  const ov = overviewQuery.data;
  const effectivePreset: SoftwarePreset = preset || ov?.preset || 'UNIVERSAL';
  const warnings = ov?.warnings ?? [];

  const renderCardActions = (
    reportKey: ReportKey,
    options: { allowPdf?: boolean } = {}
  ) => {
    const { allowPdf = true } = options;
    const isXlsxBusy = downloadingKey === `${reportKey}:xlsx`;
    const isPdfBusy = downloadingKey === `${reportKey}:pdf`;
    return (
      <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-slate-100">
        <button
          type="button"
          onClick={() => openPreview(reportKey)}
          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 transition-colors"
        >
          <Eye className="w-3.5 h-3.5" />
          Preview
        </button>
        <button
          type="button"
          disabled={isXlsxBusy}
          onClick={() => handleExportReport(reportKey, 'xlsx')}
          className="inline-flex items-center gap-1.5 rounded-xl bg-[#1E3A5F] hover:bg-[#162D4A] text-white px-3.5 py-2 text-xs font-semibold transition-colors disabled:bg-slate-200 disabled:text-slate-400"
        >
          <Download className="w-3.5 h-3.5" />
          {isXlsxBusy ? 'Preparing...' : 'Excel'}
        </button>
        {allowPdf && (
          <button
            type="button"
            disabled={isPdfBusy}
            onClick={() => handleExportReport(reportKey, 'pdf')}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 transition-colors disabled:bg-slate-200 disabled:text-slate-400"
          >
            <FileText className="w-3.5 h-3.5" />
            {isPdfBusy ? 'Preparing...' : 'PDF'}
          </button>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-5">
      <PageHeader
        icon={FileSpreadsheet}
        title="Accounting & GST Reports"
        subtitle="Export clean Excel & PDF files ready for Miracle, Tally, BUSY, Zoho Books, or your CA"
        actions={
          <>
            <button
              type="button"
              onClick={() => {
                setConfigMsg(null);
                setConfigOpen(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 px-3.5 py-2.5 text-xs sm:text-sm font-semibold text-slate-700 transition-colors"
            >
              <Settings2 className="w-4 h-4 text-[#1E3A5F]" />
              Ledger Mapping
            </button>
            <button
              type="button"
              disabled={downloadingKey === 'complete-pack'}
              onClick={handleDownloadCompleteZip}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#C2410C] hover:bg-[#9A3412] text-white px-4 py-2.5 text-xs sm:text-sm font-semibold shadow-xs transition-colors disabled:bg-slate-200 disabled:text-slate-400"
            >
              <Archive className="w-4 h-4" />
              {downloadingKey === 'complete-pack'
                ? 'Preparing CA Pack...'
                : 'Download Complete CA Pack (.zip)'}
            </button>
          </>
        }
      />

      {downloadMsg && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700">
          {downloadMsg}
        </div>
      )}

      {/* Compact 2-Layer Filter Bar */}
      <section className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { key: 'this_month', label: 'This Month' },
                { key: 'last_month', label: 'Last Month' },
                { key: 'this_quarter', label: 'This Quarter' },
                { key: 'fy', label: `Full FY ${fyLabel(fyStartYear)}` },
                { key: 'custom', label: 'Custom' },
              ] as const
            ).map((btn) => {
              const active = periodPreset === btn.key;
              return (
                <button
                  key={btn.key}
                  type="button"
                  onClick={() => {
                    if (btn.key === 'custom') setPeriodPreset('custom');
                    else applyPreset(btn.key);
                  }}
                  className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-colors ${
                    active
                      ? 'bg-[#1E3A5F] text-white shadow-xs'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200/70'
                  }`}
                >
                  {btn.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => setMoreFiltersOpen((prev) => !prev)}
            className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition-colors ${
              moreFiltersOpen || activeExtraFilterCount > 0
                ? 'border-[#1E3A5F]/40 bg-indigo-50/70 text-[#1E3A5F]'
                : 'border-slate-300 bg-white hover:bg-slate-50 text-slate-700'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            More Filters
            {activeExtraFilterCount > 0 && (
              <span className="inline-flex items-center justify-center h-4 min-w-[16px] px-1 rounded-full bg-[#1E3A5F] text-white text-[10px] font-bold">
                {activeExtraFilterCount}
              </span>
            )}
            {moreFiltersOpen ? (
              <ChevronUp className="w-3.5 h-3.5" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5" />
            )}
          </button>
        </div>

        {/* Always-Visible Primary Row */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 items-end">
          <div className="lg:col-span-3">
            <CustomDatePicker
              label="From Date"
              value={fromDate}
              onChange={(v) => {
                setPeriodPreset('custom');
                setFromDate(v);
              }}
            />
          </div>
          <div className="lg:col-span-3">
            <CustomDatePicker
              label="To Date"
              value={toDate}
              onChange={(v) => {
                setPeriodPreset('custom');
                setToDate(v);
              }}
            />
          </div>
          <div className="lg:col-span-4 min-w-[210px]">
            <CustomSelect
              label="Accounting Software Format"
              value={effectivePreset}
              options={SOFTWARE_OPTIONS}
              onChange={(v) => setPreset(v as SoftwarePreset)}
            />
          </div>
          <div className="lg:col-span-2 flex items-center justify-end">
            <div className="w-full rounded-xl bg-slate-50 border border-slate-200 px-3 py-2 text-[11px] text-slate-500 flex items-center gap-1.5 h-[38px]">
              <Filter className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <span className="truncate font-medium">
                {ov ? `${ov.period.fromDate} → ${ov.period.toDate}` : 'Loading period...'}
              </span>
            </div>
          </div>
        </div>

        {/* Collapsible Secondary Filters */}
        {moreFiltersOpen && (
          <div className="pt-3 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
            <div>
              <CustomSelect
                label="Financial Year"
                value={String(fyStartYear)}
                options={fyOptions}
                onChange={(v) => {
                  const yr = Number(v);
                  setFyStartYear(yr);
                  if (periodPreset === 'fy') {
                    const d = fyDates(yr);
                    setFromDate(d.from);
                    setToDate(d.to);
                  }
                }}
              />
            </div>
            <div>
              <CustomSelect
                label="Party (Customer)"
                value={partyId}
                options={partyOptions}
                onChange={setPartyId}
              />
            </div>
            <div>
              <CustomSelect
                label="GST Type"
                value={customerType}
                options={[
                  { value: 'ALL', label: 'All (B2B + B2C)' },
                  { value: 'B2B', label: 'B2B (GSTIN)' },
                  { value: 'B2C', label: 'B2C (Unregistered)' },
                ]}
                onChange={(v) => setCustomerType(v as 'ALL' | 'B2B' | 'B2C')}
              />
            </div>
            <div>
              <CustomSelect
                label="Supply Type"
                value={supplyType}
                options={[
                  { value: 'ALL', label: 'All Supplies' },
                  { value: 'INTRA', label: 'Local (CGST+SGST)' },
                  { value: 'INTER', label: 'Interstate (IGST)' },
                ]}
                onChange={(v) => setSupplyType(v as 'ALL' | 'INTRA' | 'INTER')}
              />
            </div>
            <div>
              <CustomSelect
                label="GST Slab"
                value={gstRate}
                options={slabOptions}
                onChange={setGstRate}
              />
            </div>
            <div>
              <button
                type="button"
                onClick={resetSecondaryFilters}
                className="w-full h-[38px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 px-3 text-xs font-semibold text-slate-700 transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reset
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Semantic KPI Row */}
      {overviewQuery.isLoading ? (
        <CardGridSkeleton count={4} />
      ) : (
        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
          <div className="rounded-2xl border border-slate-200/80 border-l-[3px] border-l-emerald-500 bg-white p-4 shadow-xs flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-medium text-slate-500">Net Sales (Tax + Taxable)</p>
              <p className="font-display text-xl font-bold text-slate-900 tabular-nums mt-1">
                {fmtInr(ov?.kpis.net_sales ?? 0)}
              </p>
              <p className="text-[11px] text-slate-500 tabular-nums mt-1">
                {ov?.kpis.invoice_count ?? 0} bills • {ov?.kpis.credit_note_count ?? 0} returns
              </p>
            </div>
            <span className="h-9 w-9 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0">
              <IndianRupee className="w-4 h-4" />
            </span>
          </div>

          <div className="rounded-2xl border border-slate-200/80 border-l-[3px] border-l-[#1E3A5F] bg-white p-4 shadow-xs flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-medium text-slate-500">Net GST Liability</p>
              <p className="font-display text-xl font-bold text-[#1E3A5F] tabular-nums mt-1">
                {fmtInr(ov?.kpis.net_gst_liability ?? 0)}
              </p>
              <p className="text-[11px] text-slate-500 tabular-nums mt-1">
                Gross {fmtInr(ov?.kpis.gross_sales ?? 0)}
              </p>
            </div>
            <span className="h-9 w-9 rounded-xl bg-indigo-50 text-[#1E3A5F] flex items-center justify-center shrink-0">
              <ReceiptText className="w-4 h-4" />
            </span>
          </div>

          <div className="rounded-2xl border border-slate-200/80 border-l-[3px] border-l-teal-500 bg-white p-4 shadow-xs flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-medium text-slate-500">Payments Received</p>
              <p className="font-display text-xl font-bold text-emerald-700 tabular-nums mt-1">
                {fmtInr(ov?.kpis.payments_received ?? 0)}
              </p>
              <p className="text-[11px] text-slate-500 tabular-nums mt-1">
                {ov?.kpis.payment_count ?? 0} receipt entries
              </p>
            </div>
            <span className="h-9 w-9 rounded-xl bg-teal-50 text-teal-700 flex items-center justify-center shrink-0">
              <Wallet className="w-4 h-4" />
            </span>
          </div>

          <div className="rounded-2xl border border-slate-200/80 border-l-[3px] border-l-violet-500 bg-white p-4 shadow-xs flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-medium text-slate-500">Closing Stock Value</p>
              <p className="font-display text-xl font-bold text-slate-900 tabular-nums mt-1">
                {fmtInr(ov?.kpis.closing_stock_value ?? 0)}
              </p>
              <p className="text-[11px] text-slate-500 tabular-nums mt-1">
                {ov?.counts['closing-stock'] ?? 0} active SKUs
              </p>
            </div>
            <span className="h-9 w-9 rounded-xl bg-violet-50 text-violet-700 flex items-center justify-center shrink-0">
              <Boxes className="w-4 h-4" />
            </span>
          </div>
        </section>
      )}

      {/* Pre-Export Health Check Banner */}
      {!overviewQuery.isLoading && (
        <section>
          {warnings.length === 0 ? (
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50/70 px-4 py-3 flex items-center gap-2.5 text-xs sm:text-sm font-medium text-emerald-800">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              All invoices verified — ready to send to your accountant.
            </div>
          ) : (
            <div className="rounded-2xl border border-amber-200 bg-amber-50/80 px-4 py-3">
              <button
                type="button"
                onClick={() => setWarningsOpen((p) => !p)}
                className="w-full flex items-center justify-between gap-2 text-left text-xs sm:text-sm font-semibold text-amber-900"
              >
                <span className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                  {warnings.length} GST / data check{warnings.length === 1 ? '' : 's'} to review before filing
                </span>
                {warningsOpen ? (
                  <ChevronUp className="w-4 h-4 shrink-0" />
                ) : (
                  <ChevronDown className="w-4 h-4 shrink-0" />
                )}
              </button>
              {warningsOpen && (
                <ul className="mt-2.5 pt-2.5 border-t border-amber-200/80 space-y-1.5 text-xs text-amber-900">
                  {warnings.map((w, idx) => (
                    <li key={`${w.code}-${w.entityId}-${idx}`} className="flex items-start gap-2">
                      <span className="font-mono font-semibold text-amber-800 shrink-0">
                        [{w.code}]
                      </span>
                      <span>
                        <strong>{w.label}:</strong> {w.message}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </section>
      )}

      {/* Section A: Accounting Software Imports (3 Symmetric Cards) */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-base font-bold text-slate-900">
            Section A: Accounting Software Imports
          </h2>
          <span className="text-xs text-slate-500">Format: {SOFTWARE_OPTIONS.find((s) => s.value === effectivePreset)?.label ?? effectivePreset}</span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          <div className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs flex flex-col justify-between h-full">
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="font-display text-sm sm:text-base font-bold text-slate-900">
                    Sales Register / Vouchers
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Import finalized GST sales bills with multi-slab tax split and dispatch details.
                  </p>
                </div>
                <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-bold text-slate-700 tabular-nums shrink-0">
                  {ov?.counts['sales-vouchers'] ?? 0} rows
                </span>
              </div>

              <div className="inline-flex rounded-xl bg-slate-100 p-1 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setSalesMode('bill_wise')}
                  className={`px-2.5 py-1 rounded-lg transition-colors ${
                    salesMode === 'bill_wise'
                      ? 'bg-white text-[#1E3A5F] shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Bill / GST Slab-Wise
                </button>
                <button
                  type="button"
                  onClick={() => setSalesMode('item_wise')}
                  className={`px-2.5 py-1 rounded-lg transition-colors ${
                    salesMode === 'item_wise'
                      ? 'bg-white text-[#1E3A5F] shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Item-Wise
                </button>
              </div>
            </div>

            {renderCardActions('sales-vouchers')}
          </div>

          <div className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs flex flex-col justify-between h-full">
            <div className="space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="font-display text-sm sm:text-base font-bold text-slate-900">
                    Credit Notes / Sales Returns
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Active sales return vouchers linked to original bills for Miracle &amp; Tally import.
                  </p>
                </div>
                <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-bold text-slate-700 tabular-nums shrink-0">
                  {ov?.counts['credit-notes'] ?? 0} rows
                </span>
              </div>
            </div>

            {renderCardActions('credit-notes')}
          </div>

          <div className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs flex flex-col justify-between h-full">
            <div className="space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="font-display text-sm sm:text-base font-bold text-slate-900">
                    Payment Receipts Register
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Cash, UPI, NEFT, and Cheque receipts mapped cleanly to your Cash / Bank ledgers.
                  </p>
                </div>
                <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-bold text-slate-700 tabular-nums shrink-0">
                  {ov?.counts['receipt-vouchers'] ?? 0} rows
                </span>
              </div>
            </div>

            {renderCardActions('receipt-vouchers')}
          </div>
        </div>
      </section>

      {/* Section B: Party Ledgers & Year-End Closing (3 Symmetric Cards) */}
      <section className="space-y-3">
        <h2 className="font-display text-base font-bold text-slate-900">
          Section B: Party Ledgers &amp; Year-End Closing
        </h2>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          <div className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs flex flex-col justify-between h-full">
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="font-display text-sm sm:text-base font-bold text-slate-900">
                    Party (Retailer) Master
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Sundry Debtors master list with billing addresses, state codes, and GSTINs.
                  </p>
                </div>
                <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-bold text-slate-700 tabular-nums shrink-0">
                  {ov?.counts['party-master'] ?? 0} parties
                </span>
              </div>

              <div className="inline-flex rounded-xl bg-slate-100 p-1 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setPartyScope('active_in_period')}
                  className={`px-2.5 py-1 rounded-lg transition-colors ${
                    partyScope === 'active_in_period'
                      ? 'bg-white text-[#1E3A5F] shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Active in Period
                </button>
                <button
                  type="button"
                  onClick={() => setPartyScope('all_active')}
                  className={`px-2.5 py-1 rounded-lg transition-colors ${
                    partyScope === 'all_active'
                      ? 'bg-white text-[#1E3A5F] shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  All Active
                </button>
              </div>
            </div>

            {renderCardActions('party-master', { allowPdf: false })}
          </div>

          <div className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs flex flex-col justify-between h-full">
            <div className="space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="font-display text-sm sm:text-base font-bold text-slate-900">
                    Party Ledger &amp; Outstanding Ageing
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    3-sheet workbook: All Parties Summary, chronological Statement, and 30/60/90+ Ageing.
                  </p>
                </div>
                <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-bold text-slate-700 tabular-nums shrink-0">
                  {ov?.counts.reconciliation ?? 0} parties
                </span>
              </div>
            </div>

            {renderCardActions('reconciliation')}
          </div>

          <div className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs flex flex-col justify-between h-full">
            <div className="space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="font-display text-sm sm:text-base font-bold text-slate-900">
                    Closing Stock Valuation
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Year-end garment inventory valuation at wholesale rate and MRP by SKU &amp; HSN.
                  </p>
                </div>
                <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-bold text-slate-700 tabular-nums shrink-0">
                  {ov?.counts['closing-stock'] ?? 0} SKUs
                </span>
              </div>
            </div>

            {renderCardActions('closing-stock')}
          </div>
        </div>
      </section>

      {/* Section C: Full-Width Featured GSTR-1 & GSTR-3B Banner Card */}
      <section className="space-y-3">
        <h2 className="font-display text-base font-bold text-slate-900">
          Section C: GST Return Filing (GSTR-1 &amp; GSTR-3B)
        </h2>

        <div className="rounded-2xl border border-indigo-200/90 bg-white p-5 shadow-xs flex flex-col md:flex-row md:items-center md:justify-between gap-5">
          <div className="space-y-2.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="h-9 w-9 rounded-xl bg-indigo-50 text-[#1E3A5F] flex items-center justify-center shrink-0">
                <Landmark className="w-4 h-4" />
              </span>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-display text-base font-bold text-slate-900">
                    Complete GSTR-1 &amp; GSTR-3B Filing Workbook
                  </h3>
                  <span className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-bold text-[#1E3A5F] tabular-nums">
                    {ov?.counts['gstr1-summary'] ?? 0} documents
                  </span>
                </div>
                <p className="text-xs sm:text-sm text-slate-600 mt-0.5">
                  GST Portal &amp; CA-ready multi-sheet workbook reconciled to the exact paisa.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 pl-0 sm:pl-11">
              {GSTR_SHEET_PILLS.map((pill) => (
                <span
                  key={pill}
                  className="inline-flex items-center rounded-lg bg-slate-100 border border-slate-200/80 px-2.5 py-0.5 text-[11px] font-semibold text-slate-700"
                >
                  {pill}
                </span>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => openPreview('gstr1-summary')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 px-3.5 py-2.5 text-xs font-semibold text-slate-700 transition-colors"
            >
              <Eye className="w-3.5 h-3.5" />
              Preview
            </button>
            <button
              type="button"
              disabled={downloadingKey === 'gstr1-summary:xlsx'}
              onClick={() => handleExportReport('gstr1-summary', 'xlsx')}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#1E3A5F] hover:bg-[#162D4A] text-white px-4 py-2.5 text-xs font-semibold transition-colors disabled:bg-slate-200 disabled:text-slate-400"
            >
              <Download className="w-3.5 h-3.5" />
              {downloadingKey === 'gstr1-summary:xlsx' ? 'Preparing...' : 'Excel (.xlsx)'}
            </button>
            <button
              type="button"
              disabled={downloadingKey === 'gstr1-summary:pdf'}
              onClick={() => handleExportReport('gstr1-summary', 'pdf')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 px-3.5 py-2.5 text-xs font-semibold text-slate-700 transition-colors disabled:bg-slate-200 disabled:text-slate-400"
            >
              <FileText className="w-3.5 h-3.5" />
              {downloadingKey === 'gstr1-summary:pdf' ? 'Preparing...' : 'PDF Summary'}
            </button>
          </div>
        </div>
      </section>

      {/* Slide-Over Ledger Mapping Drawer */}
      {configOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-slate-900/45 backdrop-blur-xs"
          onClick={() => setConfigOpen(false)}
        >
          <div
            className="w-full max-w-lg bg-white h-full shadow-2xl border-l border-slate-200 flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-base font-bold text-slate-900">
                  Ledger Mapping &amp; Software Defaults
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Match ledger names with Miracle, TallyPrime, BUSY, or Zoho Books. Use{' '}
                  <code className="font-mono text-[#1E3A5F]">{'{rate}'}</code> for GST rate slabs.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setConfigOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
                aria-label="Close ledger mapping"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {configMsg && (
                <div className="rounded-xl border border-indigo-200 bg-indigo-50 px-3.5 py-2.5 text-xs font-medium text-[#1E3A5F]">
                  {configMsg}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 items-end">
                <div>
                  <CustomSelect
                    label="Default Software Format"
                    value={configForm.defaultSoftwarePreset}
                    options={SOFTWARE_OPTIONS}
                    disabled={!canEditConfig}
                    onChange={(v) =>
                      setConfigForm((f) => ({ ...f, defaultSoftwarePreset: v as SoftwarePreset }))
                    }
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Party Account Group
                  </label>
                  <input
                    type="text"
                    disabled={!canEditConfig}
                    value={configForm.partyAccountGroup}
                    onChange={(e) =>
                      setConfigForm((f) => ({ ...f, partyAccountGroup: e.target.value }))
                    }
                    className="w-full h-10 px-3 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]/20 focus:border-[#1E3A5F] disabled:bg-slate-100"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Local Sales Ledger Template
                  </label>
                  <input
                    type="text"
                    disabled={!canEditConfig}
                    value={configForm.salesLedgerLocalTemplate}
                    onChange={(e) =>
                      setConfigForm((f) => ({ ...f, salesLedgerLocalTemplate: e.target.value }))
                    }
                    className="w-full h-10 px-3 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]/20 focus:border-[#1E3A5F] disabled:bg-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Interstate IGST Ledger Template
                  </label>
                  <input
                    type="text"
                    disabled={!canEditConfig}
                    value={configForm.salesLedgerIgstTemplate}
                    onChange={(e) =>
                      setConfigForm((f) => ({ ...f, salesLedgerIgstTemplate: e.target.value }))
                    }
                    className="w-full h-10 px-3 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]/20 focus:border-[#1E3A5F] disabled:bg-slate-100"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Sales Return Ledger
                  </label>
                  <input
                    type="text"
                    disabled={!canEditConfig}
                    value={configForm.salesReturnLedger}
                    onChange={(e) =>
                      setConfigForm((f) => ({ ...f, salesReturnLedger: e.target.value }))
                    }
                    className="w-full h-10 px-3 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]/20 focus:border-[#1E3A5F] disabled:bg-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Charges Ledger
                  </label>
                  <input
                    type="text"
                    disabled={!canEditConfig}
                    value={configForm.chargesLedger}
                    onChange={(e) =>
                      setConfigForm((f) => ({ ...f, chargesLedger: e.target.value }))
                    }
                    className="w-full h-10 px-3 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]/20 focus:border-[#1E3A5F] disabled:bg-slate-100"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Round Off Ledger
                  </label>
                  <input
                    type="text"
                    disabled={!canEditConfig}
                    value={configForm.roundOffLedger}
                    onChange={(e) =>
                      setConfigForm((f) => ({ ...f, roundOffLedger: e.target.value }))
                    }
                    className="w-full h-10 px-3 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]/20 focus:border-[#1E3A5F] disabled:bg-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Cash Ledger
                  </label>
                  <input
                    type="text"
                    disabled={!canEditConfig}
                    value={configForm.cashLedger}
                    onChange={(e) =>
                      setConfigForm((f) => ({ ...f, cashLedger: e.target.value }))
                    }
                    className="w-full h-10 px-3 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]/20 focus:border-[#1E3A5F] disabled:bg-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Bank / UPI Ledger
                  </label>
                  <input
                    type="text"
                    disabled={!canEditConfig}
                    value={configForm.bankLedger}
                    onChange={(e) =>
                      setConfigForm((f) => ({ ...f, bankLedger: e.target.value }))
                    }
                    className="w-full h-10 px-3 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]/20 focus:border-[#1E3A5F] disabled:bg-slate-100"
                  />
                </div>
              </div>
            </div>

            <div className="px-5 py-4 border-t border-slate-200 bg-slate-50 flex items-center justify-between gap-3">
              {!canEditConfig ? (
                <span className="text-xs text-slate-500">
                  Only the Shop Admin can modify ledger names.
                </span>
              ) : (
                <span className="text-xs text-slate-500">Applies immediately to all exports</span>
              )}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setConfigOpen(false)}
                  className="h-10 px-4 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700"
                >
                  Close
                </button>
                {canEditConfig && (
                  <button
                    type="button"
                    disabled={saveConfigMutation.isPending}
                    onClick={() => saveConfigMutation.mutate(configForm)}
                    className="h-10 px-4 rounded-xl bg-[#1E3A5F] hover:bg-[#162D4A] text-white text-xs font-semibold transition-colors disabled:bg-slate-200 disabled:text-slate-400"
                  >
                    {saveConfigMutation.isPending ? 'Saving...' : 'Save Mapping'}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Preview Table Modal */}
      {previewReport && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 backdrop-blur-xs p-3 sm:p-5"
          onClick={() => setPreviewReport(null)}
        >
          <div
            className="w-full max-w-6xl max-h-[90vh] rounded-2xl bg-white border border-slate-200 shadow-2xl flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <h2 className="font-display text-base font-bold text-slate-900 truncate">
                  {previewQuery.data?.title ?? 'Report Preview'}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {previewQuery.data
                    ? `Sheet: ${previewQuery.data.sheetName} • ${previewQuery.data.pagination.totalRows} total rows • Scroll horizontally to inspect all columns`
                    : 'Fetching preview rows...'}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => handleExportReport(previewReport, 'xlsx')}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#1E3A5F] hover:bg-[#162D4A] text-white px-3.5 py-2 text-xs font-semibold"
                >
                  <Download className="w-3.5 h-3.5" />
                  Excel
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewReport(null)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
                  aria-label="Close preview"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-auto">
              {previewQuery.isLoading ? (
                <div className="p-4">
                  <TableRowsSkeleton rows={8} cols={7} />
                </div>
              ) : previewQuery.isError ? (
                <div className="p-8 text-center text-sm text-red-600">
                  {previewQuery.error instanceof Error
                    ? previewQuery.error.message
                    : 'Unable to load report preview.'}
                </div>
              ) : previewQuery.data && previewQuery.data.rows.length === 0 ? (
                <div className="p-10 text-center text-sm text-slate-500">
                  No rows match the selected filters for this period.
                </div>
              ) : previewQuery.data ? (
                <table className="w-full text-xs border-collapse">
                  <thead className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200 shadow-[0_1px_0_0_rgba(226,232,240,1)]">
                    <tr>
                      {previewQuery.data.columns.map((col) => {
                        const isNumeric = col.kind !== 'text';
                        return (
                          <th
                            key={col.key}
                            className={`px-3 py-2.5 font-semibold text-slate-600 whitespace-nowrap ${
                              isNumeric ? 'text-right' : 'text-left'
                            }`}
                          >
                            {col.label}
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {previewQuery.data.rows.map((row, rIdx) => (
                      <tr key={rIdx} className="hover:bg-slate-50/70">
                        {previewQuery.data!.columns.map((col) => {
                          const isNumeric = col.kind !== 'text';
                          return (
                            <td
                              key={col.key}
                              className={`px-3 py-2 whitespace-nowrap text-slate-700 ${
                                isNumeric ? 'text-right tabular-nums' : 'text-left'
                              }`}
                            >
                              {formatPreviewCell(col, row[col.key])}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                  {previewQuery.data.totalsRow && (
                    <tfoot className="bg-slate-100/90 border-t-2 border-slate-300 font-bold text-slate-900">
                      <tr>
                        {previewQuery.data.columns.map((col) => {
                          const isNumeric = col.kind !== 'text';
                          const raw = previewQuery.data!.totalsRow![col.key];
                          return (
                            <td
                              key={col.key}
                              className={`px-3 py-2.5 whitespace-nowrap ${
                                isNumeric ? 'text-right tabular-nums' : 'text-left'
                              }`}
                            >
                              {raw !== undefined && raw !== null && raw !== ''
                                ? formatPreviewCell(col, raw)
                                : ''}
                            </td>
                          );
                        })}
                      </tr>
                    </tfoot>
                  )}
                </table>
              ) : null}
            </div>

            {previewQuery.data && previewQuery.data.pagination.totalPages > 1 && (
              <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-between text-xs text-slate-600">
                <span className="tabular-nums">
                  Page {previewQuery.data.pagination.page} of{' '}
                  {previewQuery.data.pagination.totalPages}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={previewPage <= 1}
                    onClick={() => setPreviewPage((p) => Math.max(1, p - 1))}
                    className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 font-semibold disabled:opacity-40"
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    disabled={previewPage >= previewQuery.data.pagination.totalPages}
                    onClick={() => setPreviewPage((p) => p + 1)}
                    className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 font-semibold disabled:opacity-40"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
