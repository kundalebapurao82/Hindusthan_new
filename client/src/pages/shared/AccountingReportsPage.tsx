import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Eye,
  FileSpreadsheet,
  FileText,
  Settings2,
  X,
} from 'lucide-react';
import { CustomDatePicker } from '../../components/ui/CustomDatePicker';
import { CustomSelect } from '../../components/ui/CustomSelect';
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
  { value: 'UNIVERSAL', label: 'Universal Excel (All Software)' },
  { value: 'MIRACLE', label: 'Miracle Accounting' },
  { value: 'TALLY', label: 'TallyPrime (DD-MMM-YYYY)' },
  { value: 'BUSY', label: 'BUSY Accounting' },
  { value: 'ZOHO', label: 'Zoho Books (YYYY-MM-DD)' },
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

function fyLabel(fyStartYear: number): string {
  return `${fyStartYear}-${String(fyStartYear + 1).slice(-2)}`;
}

function presetDates(preset: Exclude<PeriodPreset, 'custom'>, fyStartYear: number): { from: string; to: string } {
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
  `₹${(Number(n) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function AccountingReportsPage() {
  const userRole = useAuthStore((s) => s.user?.role) ?? 'WORKER';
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

  const [warningsOpen, setWarningsOpen] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  const [configForm, setConfigForm] = useState<AccountingConfig>(DEFAULT_CONFIG);
  const [configMsg, setConfigMsg] = useState<string | null>(null);
  const [downloadMsg, setDownloadMsg] = useState<string | null>(null);
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);

  const [previewReport, setPreviewReport] = useState<ReportKey | null>(null);
  const [previewPage, setPreviewPage] = useState<number>(1);
  useBackClose(previewReport !== null, () => setPreviewReport(null));

  const applyPreset = (p: Exclude<PeriodPreset, 'custom'>) => {
    setPeriodPreset(p);
    const d = presetDates(p, fyStartYear);
    setFromDate(d.from);
    setToDate(d.to);
  };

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
      setConfigMsg('Ledger mapping saved.');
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
    void triggerDownload(
      `/api/accounting/export/complete-pack?${baseQueryParams}`,
      `Hindustan_Brassiers_Accounting_Pack.zip`,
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

  return (
    <div className="space-y-5">
      {/* Header Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs flex flex-col md:flex-row md:items-center md:justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <FileSpreadsheet className="w-5 h-5 text-navy" />
            <h1 className="text-lg font-extrabold text-navy tracking-tight">Accounting &amp; GST Reports</h1>
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            Export clean Excel &amp; PDF files ready for Miracle, Tally, BUSY, Zoho Books, or your CA
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setConfigMsg(null);
              setConfigOpen((v) => !v);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-navy"
          >
            <Settings2 className="w-4 h-4" />
            Ledger Mapping
          </button>

          <button
            type="button"
            onClick={handleDownloadCompleteZip}
            disabled={downloadingKey !== null}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#1B2A4A] hover:bg-navy-light disabled:opacity-60 text-white text-xs font-bold shadow-xs"
          >
            <Archive className="w-4 h-4" />
            {downloadingKey === 'complete-pack'
              ? 'Building CA Pack…'
              : 'Download Complete CA Pack (.zip)'}
          </button>
        </div>
      </div>

      {/* Collapsible Ledger Mapping Drawer */}
      {configOpen && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs space-y-3">
          <div className="flex items-center justify-between border-b border-slate-100 pb-2">
            <div>
              <h2 className="text-sm font-bold text-navy">Ledger &amp; Software Mapping</h2>
              <p className="text-[11px] text-slate-500">
                Use <code className="px-1 py-0.5 bg-slate-100 rounded">{'{rate}'}</code> in sales ledger templates so slabs (5%, 12%, 18%) map automatically.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setConfigOpen(false)}
              className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500"
              aria-label="Close ledger mapping"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            <div>
              <span className="block text-[11px] font-semibold text-slate-600 mb-1">Default Software Preset</span>
              <CustomSelect
                value={configForm.defaultSoftwarePreset}
                onChange={(v) => setConfigForm((f) => ({ ...f, defaultSoftwarePreset: v as SoftwarePreset }))}
                options={SOFTWARE_OPTIONS}
                disabled={!canEditConfig}
              />
            </div>

            <ConfigField
              label="Party Account Group"
              value={configForm.partyAccountGroup}
              onChange={(v) => setConfigForm((f) => ({ ...f, partyAccountGroup: v }))}
              disabled={!canEditConfig}
            />
            <ConfigField
              label="Local Sales Ledger ({rate})"
              value={configForm.salesLedgerLocalTemplate}
              onChange={(v) => setConfigForm((f) => ({ ...f, salesLedgerLocalTemplate: v }))}
              disabled={!canEditConfig}
            />
            <ConfigField
              label="IGST Sales Ledger ({rate})"
              value={configForm.salesLedgerIgstTemplate}
              onChange={(v) => setConfigForm((f) => ({ ...f, salesLedgerIgstTemplate: v }))}
              disabled={!canEditConfig}
            />
            <ConfigField
              label="Sales Return Ledger"
              value={configForm.salesReturnLedger}
              onChange={(v) => setConfigForm((f) => ({ ...f, salesReturnLedger: v }))}
              disabled={!canEditConfig}
            />
            <ConfigField
              label="Freight / Charges Ledger"
              value={configForm.chargesLedger}
              onChange={(v) => setConfigForm((f) => ({ ...f, chargesLedger: v }))}
              disabled={!canEditConfig}
            />
            <ConfigField
              label="Round Off Ledger"
              value={configForm.roundOffLedger}
              onChange={(v) => setConfigForm((f) => ({ ...f, roundOffLedger: v }))}
              disabled={!canEditConfig}
            />
            <ConfigField
              label="Cash Ledger"
              value={configForm.cashLedger}
              onChange={(v) => setConfigForm((f) => ({ ...f, cashLedger: v }))}
              disabled={!canEditConfig}
            />
            <ConfigField
              label="Bank / UPI Ledger"
              value={configForm.bankLedger}
              onChange={(v) => setConfigForm((f) => ({ ...f, bankLedger: v }))}
              disabled={!canEditConfig}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
            <div className="text-xs">
              {configMsg && <span className="font-medium text-emerald-700">{configMsg}</span>}
              {!canEditConfig && (
                <span className="text-slate-500">Only Admins can modify default ledger names.</span>
              )}
            </div>
            {canEditConfig && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setConfigForm(DEFAULT_CONFIG)}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700"
                >
                  Reset Defaults
                </button>
                <button
                  type="button"
                  disabled={saveConfigMutation.isPending}
                  onClick={() => saveConfigMutation.mutate(configForm)}
                  className="px-4 py-1.5 rounded-lg bg-[#1B2A4A] hover:bg-navy-light disabled:opacity-60 text-white text-xs font-bold"
                >
                  {saveConfigMutation.isPending ? 'Saving…' : 'Save Mapping'}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Filter Card */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              { key: 'this_month', label: 'This Month' },
              { key: 'last_month', label: 'Last Month' },
              { key: 'this_quarter', label: 'This Quarter' },
              { key: 'fy', label: `Full FY ${fyLabel(fyStartYear)}` },
              { key: 'custom', label: 'Custom Dates' },
            ] as Array<{ key: PeriodPreset; label: string }>
          ).map((btn) => {
            const active = periodPreset === btn.key;
            return (
              <button
                key={btn.key}
                type="button"
                onClick={() =>
                  btn.key === 'custom' ? setPeriodPreset('custom') : applyPreset(btn.key)
                }
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                  active
                    ? 'bg-[#1B2A4A] text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {btn.label}
              </button>
            );
          })}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <CustomDatePicker
            label="From Date"
            value={fromDate}
            onChange={(v) => {
              setPeriodPreset('custom');
              setFromDate(v);
            }}
          />
          <CustomDatePicker
            label="To Date"
            value={toDate}
            onChange={(v) => {
              setPeriodPreset('custom');
              setToDate(v);
            }}
          />
          <div>
            <span className="block text-[11px] font-semibold text-slate-600 mb-1">Financial Year</span>
            <CustomSelect
              value={String(fyStartYear)}
              onChange={(v) => {
                const yr = Number(v);
                setFyStartYear(yr);
                setPeriodPreset('fy');
                const d = fyDates(yr);
                setFromDate(d.from);
                setToDate(d.to);
              }}
              options={fyOptions}
            />
          </div>
          <div>
            <span className="block text-[11px] font-semibold text-slate-600 mb-1">
              Accounting Software Format
            </span>
            <CustomSelect
              value={effectivePreset}
              onChange={(v) => setPreset(v as SoftwarePreset)}
              options={SOFTWARE_OPTIONS}
            />
          </div>
          <div>
            <span className="block text-[11px] font-semibold text-slate-600 mb-1">Party (Customer)</span>
            <CustomSelect
              value={partyId}
              onChange={setPartyId}
              options={partyOptions}
              searchable
            />
          </div>
          <div>
            <span className="block text-[11px] font-semibold text-slate-600 mb-1">GST Type</span>
            <CustomSelect
              value={customerType}
              onChange={(v) => setCustomerType(v as 'ALL' | 'B2B' | 'B2C')}
              options={[
                { value: 'ALL', label: 'All Customers (B2B + B2C)' },
                { value: 'B2B', label: 'B2B (Registered GSTIN)' },
                { value: 'B2C', label: 'B2C (Unregistered)' },
              ]}
            />
          </div>
          <div>
            <span className="block text-[11px] font-semibold text-slate-600 mb-1">Supply Type</span>
            <CustomSelect
              value={supplyType}
              onChange={(v) => setSupplyType(v as 'ALL' | 'INTRA' | 'INTER')}
              options={[
                { value: 'ALL', label: 'All Supplies' },
                { value: 'INTRA', label: 'Local (Intra-State CGST+SGST)' },
                { value: 'INTER', label: 'Interstate (IGST)' },
              ]}
            />
          </div>
          <div>
            <span className="block text-[11px] font-semibold text-slate-600 mb-1">GST Slab</span>
            <CustomSelect
              value={gstRate}
              onChange={setGstRate}
              options={slabOptions}
            />
          </div>
        </div>
      </div>

      {downloadMsg && (
        <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700 font-medium">
          {downloadMsg}
        </div>
      )}

      {/* 4 KPI Tiles */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <KpiTile
          title="Net Sales (After Returns)"
          value={ov ? fmtInr(ov.kpis.net_sales) : '—'}
          sub={
            ov
              ? `${ov.kpis.invoice_count} bills (${fmtInr(ov.kpis.gross_sales)}) − ${ov.kpis.credit_note_count} CN (${fmtInr(ov.kpis.active_credit_notes)})`
              : 'Loading…'
          }
        />
        <KpiTile
          title="Net GST Liability"
          value={ov ? fmtInr(ov.kpis.net_gst_liability) : '—'}
          sub="Output GST minus Active Credit Notes"
        />
        <KpiTile
          title="Payments Received"
          value={ov ? fmtInr(ov.kpis.payments_received) : '—'}
          sub={ov ? `${ov.kpis.payment_count} receipt voucher(s)` : 'Loading…'}
        />
        <KpiTile
          title="Closing Stock Value"
          value={ov ? fmtInr(ov.kpis.closing_stock_value) : '—'}
          sub="At wholesale rate (all active SKUs)"
        />
      </div>

      {/* Health Check Banner */}
      {ov && (
        ov.warnings.length === 0 ? (
          <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-3 flex items-center gap-2.5 text-xs font-semibold text-emerald-800">
            <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
            <span>All invoices verified — ready to send to your accountant.</span>
          </div>
        ) : (
          <div className="rounded-xl bg-amber-50 border border-amber-200 overflow-hidden">
            <button
              type="button"
              onClick={() => setWarningsOpen((v) => !v)}
              className="w-full px-4 py-3 flex items-center justify-between gap-2 text-left text-xs font-semibold text-amber-900 hover:bg-amber-100/60"
            >
              <span className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600" />
                <span>
                  {ov.warnings.length} data check {ov.warnings.length === 1 ? 'warning' : 'warnings'} in this period — click to review
                </span>
              </span>
              {warningsOpen ? <ChevronUp className="w-4 h-4 shrink-0" /> : <ChevronDown className="w-4 h-4 shrink-0" />}
            </button>
            {warningsOpen && (
              <ul className="border-t border-amber-200 divide-y divide-amber-100 bg-white/80 max-h-60 overflow-y-auto">
                {ov.warnings.map((w, idx) => (
                  <li key={`${w.code}-${w.entityId}-${idx}`} className="px-4 py-2 text-xs flex items-start gap-2">
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 ${
                        w.severity === 'error'
                          ? 'bg-red-100 text-red-700'
                          : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      {w.code}
                    </span>
                    <span className="text-slate-700">{w.message}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )
      )}

      {/* Section A: Accounting Software Imports */}
      <ReportSection title="Section A: Accounting Software Imports">
        <ReportCard
          title="Sales Register / Vouchers"
          description="Use this to import sales bills into Miracle, Tally, BUSY, or Zoho. Bill-wise keeps 1 row per GST slab."
          count={ov?.counts['sales-vouchers']}
          countLabel="rows"
          downloadingKey={downloadingKey}
          reportKey="sales-vouchers"
          onPreview={() => openPreview('sales-vouchers')}
          onExcel={() => handleExportReport('sales-vouchers', 'xlsx')}
          onPdf={() => handleExportReport('sales-vouchers', 'pdf')}
          toggle={
            <div className="inline-flex rounded-lg bg-slate-100 p-0.5 text-[11px] font-semibold">
              <button
                type="button"
                onClick={() => setSalesMode('bill_wise')}
                className={`px-2.5 py-1 rounded-md ${
                  salesMode === 'bill_wise' ? 'bg-white text-navy shadow-xs' : 'text-slate-600'
                }`}
              >
                Bill-Wise (Slab)
              </button>
              <button
                type="button"
                onClick={() => setSalesMode('item_wise')}
                className={`px-2.5 py-1 rounded-md ${
                  salesMode === 'item_wise' ? 'bg-white text-navy shadow-xs' : 'text-slate-600'
                }`}
              >
                Item-Wise
              </button>
            </div>
          }
        />

        <ReportCard
          title="Credit Notes / Sales Returns"
          description="Active sales return credit notes split by GST rate (cancelled notes excluded from totals)."
          count={ov?.counts['credit-notes']}
          countLabel="rows"
          downloadingKey={downloadingKey}
          reportKey="credit-notes"
          onPreview={() => openPreview('credit-notes')}
          onExcel={() => handleExportReport('credit-notes', 'xlsx')}
          onPdf={() => handleExportReport('credit-notes', 'pdf')}
        />

        <ReportCard
          title="Payment Receipts Register"
          description="All Cash, UPI, Bank Transfer, and Cheque receipts mapped to Cash / Bank ledgers."
          count={ov?.counts['receipt-vouchers']}
          countLabel="receipts"
          downloadingKey={downloadingKey}
          reportKey="receipt-vouchers"
          onPreview={() => openPreview('receipt-vouchers')}
          onExcel={() => handleExportReport('receipt-vouchers', 'xlsx')}
          onPdf={() => handleExportReport('receipt-vouchers', 'pdf')}
        />
      </ReportSection>

      {/* Section B: Party Ledgers & Year-End Closing */}
      <ReportSection title="Section B: Party Ledgers &amp; Year-End Closing">
        <ReportCard
          title="Party (Customer) Master"
          description="Import buyer firms, addresses, GSTINs, and state codes as Sundry Debtors before importing bills."
          count={ov?.counts['party-master']}
          countLabel="parties"
          downloadingKey={downloadingKey}
          reportKey="party-master"
          onPreview={() => openPreview('party-master')}
          onExcel={() => handleExportReport('party-master', 'xlsx')}
          toggle={
            <div className="inline-flex rounded-lg bg-slate-100 p-0.5 text-[11px] font-semibold">
              <button
                type="button"
                onClick={() => setPartyScope('active_in_period')}
                className={`px-2.5 py-1 rounded-md ${
                  partyScope === 'active_in_period' ? 'bg-white text-navy shadow-xs' : 'text-slate-600'
                }`}
              >
                Active in Period
              </button>
              <button
                type="button"
                onClick={() => setPartyScope('all_active')}
                className={`px-2.5 py-1 rounded-md ${
                  partyScope === 'all_active' ? 'bg-white text-navy shadow-xs' : 'text-slate-600'
                }`}
              >
                All Active
              </button>
            </div>
          }
        />

        <ReportCard
          title="Party Ledger, Reconciliation &amp; Ageing"
          description="3-sheet workbook: All Parties Summary, chronological Party Ledger Statement, and 0/30/60/90+ day Ageing."
          count={ov?.counts.reconciliation}
          countLabel="parties"
          downloadingKey={downloadingKey}
          reportKey="reconciliation"
          onPreview={() => openPreview('reconciliation')}
          onExcel={() => handleExportReport('reconciliation', 'xlsx')}
          onPdf={() => handleExportReport('reconciliation', 'pdf')}
        />

        <ReportCard
          title="Closing Stock Valuation"
          description="Year-end (31 March) godown stock report per color &amp; size valued at both Wholesale Rate and MRP."
          count={ov?.counts['closing-stock']}
          countLabel="SKUs"
          downloadingKey={downloadingKey}
          reportKey="closing-stock"
          onPreview={() => openPreview('closing-stock')}
          onExcel={() => handleExportReport('closing-stock', 'xlsx')}
          onPdf={() => handleExportReport('closing-stock', 'pdf')}
        />
      </ReportSection>

      {/* Section C: GST Return Filing (GSTR-1 & GSTR-3B) */}
      <ReportSection title="Section C: GST Return Filing (GSTR-1 &amp; GSTR-3B)">
        <ReportCard
          title="GSTR-1 &amp; GSTR-3B Complete Filing Pack"
          description="8 sheets matching GST Portal format: b2b, b2cs, cdnr, cdnur, hsn_b2b, hsn_b2c, docs (Table 13), and gstr3b_summary."
          count={ov?.counts['gstr1-summary']}
          countLabel="docs"
          downloadingKey={downloadingKey}
          reportKey="gstr1-summary"
          onPreview={() => openPreview('gstr1-summary')}
          onExcel={() => handleExportReport('gstr1-summary', 'xlsx')}
          onPdf={() => handleExportReport('gstr1-summary', 'pdf')}
        />
      </ReportSection>

      {/* Preview Modal */}
      {previewReport && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4"
          onClick={() => setPreviewReport(null)}
        >
          <div
            className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-6xl max-h-[90vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-2 bg-slate-50">
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-navy truncate">
                  {previewQuery.data?.title ?? 'Loading preview…'}
                </h3>
                {previewQuery.data?.allSheets && previewQuery.data.allSheets.length > 1 && (
                  <div className="flex flex-wrap gap-1.5 mt-1">
                    {previewQuery.data.allSheets.map((sh) => (
                      <span
                        key={sh.sheetName}
                        className="px-2 py-0.5 rounded bg-slate-200 text-slate-700 text-[10px] font-semibold"
                      >
                        {sh.sheetName} ({sh.rowCount})
                      </span>
                    ))}
                  </div>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => handleExportReport(previewReport, 'xlsx')}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#1B2A4A] text-white text-xs font-semibold hover:bg-navy-light"
                >
                  <Download className="w-3.5 h-3.5" />
                  Excel
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewReport(null)}
                  className="p-1.5 rounded-lg hover:bg-slate-200 text-slate-600"
                  aria-label="Close preview"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-auto">
              {previewQuery.isLoading ? (
                <div className="p-8 text-center text-xs text-slate-500">Loading rows…</div>
              ) : previewQuery.isError ? (
                <div className="p-8 text-center text-xs text-red-600">
                  {previewQuery.error instanceof Error ? previewQuery.error.message : 'Unable to load preview'}
                </div>
              ) : !previewQuery.data || previewQuery.data.rows.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500">No rows in selected period/filters.</div>
              ) : (
                <table className="min-w-full text-xs border-collapse">
                  <thead className="sticky top-0 bg-[#1B2A4A] text-white z-10">
                    <tr>
                      {previewQuery.data.columns.map((col) => (
                        <th
                          key={col.key}
                          className={`px-3 py-2 font-semibold whitespace-nowrap border-b border-slate-700 ${
                            col.kind === 'text' ? 'text-left' : 'text-right'
                          }`}
                        >
                          {col.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {previewQuery.data.rows.map((row, idx) => (
                      <tr key={idx} className={idx % 2 === 1 ? 'bg-slate-50' : 'bg-white'}>
                        {previewQuery.data!.columns.map((col) => {
                          const raw = row[col.key];
                          const text =
                            col.kind === 'currency'
                              ? Number(raw ?? 0).toLocaleString('en-IN', {
                                  minimumFractionDigits: 2,
                                  maximumFractionDigits: 2,
                                })
                              : String(raw ?? '');
                          return (
                            <td
                              key={col.key}
                              className={`px-3 py-1.5 whitespace-nowrap ${
                                col.kind === 'text' ? 'text-left text-slate-700' : 'text-right tabular-nums text-slate-800'
                              }`}
                            >
                              {text}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                  {previewQuery.data.totalsRow && (
                    <tfoot className="bg-slate-200 font-bold text-navy border-t-2 border-slate-300">
                      <tr>
                        {previewQuery.data.columns.map((col) => {
                          const raw = previewQuery.data!.totalsRow![col.key];
                          const text =
                            raw === undefined
                              ? ''
                              : typeof raw === 'number' && col.kind === 'currency'
                                ? raw.toLocaleString('en-IN', {
                                    minimumFractionDigits: 2,
                                    maximumFractionDigits: 2,
                                  })
                                : String(raw);
                          return (
                            <td
                              key={col.key}
                              className={`px-3 py-2 whitespace-nowrap ${
                                col.kind === 'text' ? 'text-left' : 'text-right tabular-nums'
                              }`}
                            >
                              {text}
                            </td>
                          );
                        })}
                      </tr>
                    </tfoot>
                  )}
                </table>
              )}
            </div>

            {previewQuery.data && previewQuery.data.pagination.totalPages > 1 && (
              <div className="px-4 py-2.5 border-t border-slate-200 bg-slate-50 flex items-center justify-between text-xs text-slate-600">
                <span>
                  Page {previewQuery.data.pagination.page} of {previewQuery.data.pagination.totalPages} ({previewQuery.data.pagination.totalRows} rows)
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={previewPage <= 1}
                    onClick={() => setPreviewPage((p) => Math.max(1, p - 1))}
                    className="px-2.5 py-1 rounded border border-slate-300 bg-white disabled:opacity-40 font-semibold"
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    disabled={previewPage >= previewQuery.data.pagination.totalPages}
                    onClick={() => setPreviewPage((p) => p + 1)}
                    className="px-2.5 py-1 rounded border border-slate-300 bg-white disabled:opacity-40 font-semibold"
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

function ConfigField({
  label,
  value,
  onChange,
  disabled,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
}) {
  return (
    <label className="block">
      <span className="block text-[11px] font-semibold text-slate-600 mb-1">{label}</span>
      <input
        type="text"
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-navy focus:outline-none focus:ring-2 focus:ring-navy disabled:bg-slate-100 disabled:text-slate-500"
      />
    </label>
  );
}

function KpiTile({ title, value, sub }: { title: string; value: string; sub: string }) {
  return (
    <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs min-w-0">
      <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{title}</div>
      <div className="text-xl font-extrabold text-navy mt-1 tabular-nums truncate">{value}</div>
      <div className="text-[11px] text-slate-500 mt-1 truncate">{sub}</div>
    </div>
  );
}

function ReportSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2.5">
      <h2 className="text-sm font-extrabold text-navy tracking-tight">{title}</h2>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">{children}</div>
    </section>
  );
}

function ReportCard({
  title,
  description,
  count,
  countLabel,
  reportKey,
  downloadingKey,
  toggle,
  onPreview,
  onExcel,
  onPdf,
}: {
  title: string;
  description: string;
  count: number | undefined;
  countLabel: string;
  reportKey: ReportKey;
  downloadingKey: string | null;
  toggle?: React.ReactNode;
  onPreview: () => void;
  onExcel: () => void;
  onPdf?: () => void;
}) {
  return (
    <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs flex flex-col justify-between gap-3 min-w-0">
      <div className="space-y-2">
        <div className="flex items-start justify-between gap-2">
          <h3 className="text-sm font-bold text-navy">{title}</h3>
          <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 text-[11px] font-bold shrink-0 tabular-nums">
            {count === undefined ? '…' : `${count} ${countLabel}`}
          </span>
        </div>
        <p className="text-xs text-slate-600 leading-relaxed">{description}</p>
        {toggle && <div>{toggle}</div>}
      </div>

      <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
        <button
          type="button"
          onClick={onPreview}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-navy"
        >
          <Eye className="w-3.5 h-3.5" />
          Preview
        </button>

        <button
          type="button"
          disabled={downloadingKey !== null}
          onClick={onExcel}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1B2A4A] hover:bg-navy-light disabled:opacity-60 text-white text-xs font-semibold"
        >
          <FileSpreadsheet className="w-3.5 h-3.5" />
          {downloadingKey === `${reportKey}:xlsx` ? 'Exporting…' : 'Excel'}
        </button>

        {onPdf && (
          <button
            type="button"
            disabled={downloadingKey !== null}
            onClick={onPdf}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-60 text-xs font-semibold text-slate-700"
          >
            <FileText className="w-3.5 h-3.5" />
            {downloadingKey === `${reportKey}:pdf` ? 'Building PDF…' : 'PDF'}
          </button>
        )}
      </div>
    </div>
  );
}
