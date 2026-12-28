import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeft,
  Calendar,
  Download,
  FileText,
  Filter,
  RotateCcw,
  X,
} from 'lucide-react';
import { CustomDatePicker } from '../../components/ui/CustomDatePicker';
import {
  SearchAutocomplete,
  type SearchAutocompleteOption,
} from '../../components/ui/SearchAutocomplete';
import { TableRowsSkeleton } from '../../components/ui/Skeleton';
import { TallyStatementView, type TallyStatement } from '../../components/TallyStatementView';
import { apiFetch } from '../../lib/api';
import { fetchAuthorizedDownload, triggerBlobDownload } from '../../lib/pdfDownload';
import { useAuthStore } from '../../stores/authStore';

export type AccountingReportKey =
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

interface ColumnMeta {
  key: string;
  label: string;
  kind: 'text' | 'currency' | 'int' | 'rate';
}

interface PreviewResponse {
  reportKey: AccountingReportKey;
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
    } else if (
      typeof baseTotals[col.key] === 'string' &&
      String(baseTotals[col.key]).toUpperCase().includes('TOTAL')
    ) {
      out[col.key] = baseTotals[col.key];
    }
  }
  return out;
}

export function AccountingReportDetailPage() {
  const { reportKey } = useParams<{ reportKey: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const backPath = user?.role === 'WORKER' ? '/worker/accounting' : '/admin/accounting';

  const defaultFy = useMemo(() => currentFyDates(), []);
  const initialFrom = searchParams.get('from') || defaultFy.from;
  const initialTo = searchParams.get('to') || defaultFy.to;
  const viewMode = searchParams.get('view') || undefined;
  const initialBankId = searchParams.get('bankAccountId') || '';
  const slowDays = searchParams.get('slowDays') || '30';
  const partyScope = searchParams.get('partyScope') || 'active_in_period';

  const [fromDate, setFromDate] = useState(initialFrom);
  const [toDate, setToDate] = useState(initialTo);
  const [bankAccountId, setBankAccountId] = useState(initialBankId);
  const [search, setSearch] = useState('');
  const [accountName, setAccountName] = useState('');
  const [colFilters, setColFilters] = useState<Record<string, string>>({});
  const [page, setPage] = useState(1);

  const [datePopoverOpen, setDatePopoverOpen] = useState(false);
  const [draftFrom, setDraftFrom] = useState(initialFrom);
  const [draftTo, setDraftTo] = useState(initialTo);
  const [openColFilter, setOpenColFilter] = useState<string | null>(null);
  const [tallyDetailMode, setTallyDetailMode] = useState<'detailed' | 'condensed'>('detailed');
  const [downloadMsg, setDownloadMsg] = useState<string | null>(null);

  // Reset local filters when switching directly between reports (e.g., via Alt+G)
  useEffect(() => {
    const fy = currentFyDates();
    const f = searchParams.get('from') || fy.from;
    const t = searchParams.get('to') || fy.to;
    setFromDate(f);
    setToDate(t);
    setDraftFrom(f);
    setDraftTo(t);
    setBankAccountId(searchParams.get('bankAccountId') || '');
    setSearch('');
    setAccountName('');
    setColFilters({});
    setPage(1);
    setDatePopoverOpen(false);
    setOpenColFilter(null);
    setTallyDetailMode('detailed');
    setDownloadMsg(null);
  }, [reportKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const resetAllFilters = () => {
    const fy = currentFyDates();
    setFromDate(fy.from);
    setToDate(fy.to);
    setDraftFrom(fy.from);
    setDraftTo(fy.to);
    setSearch('');
    setAccountName('');
    setColFilters({});
    setPage(1);
    setDatePopoverOpen(false);
    setOpenColFilter(null);
  };

  const buildQueryString = (includePagination: boolean) => {
    const sp = new URLSearchParams();
    sp.set('from', fromDate);
    sp.set('to', toDate);
    if (viewMode) sp.set('viewMode', viewMode);
    if (reportKey === 'sales-vouchers') {
      sp.set('mode', viewMode === 'item_wise' ? 'item_wise' : 'bill_wise');
    }
    if (bankAccountId) sp.set('bankAccountId', bankAccountId);
    if (search.trim()) sp.set('q', search.trim());
    if (accountName.trim()) sp.set('accountName', accountName.trim());
    if (Object.keys(colFilters).length > 0) {
      sp.set('columnFilters', JSON.stringify(colFilters));
    }
    sp.set('slowDays', slowDays);
    sp.set('partyScope', partyScope);
    if (includePagination) {
      sp.set('page', String(page));
      sp.set('pageSize', '50');
    }
    return sp.toString();
  };

  const paramsKey = useMemo(
    () => buildQueryString(false),
    [reportKey, fromDate, toDate, viewMode, bankAccountId, search, accountName, colFilters, slowDays, partyScope] // eslint-disable-line react-hooks/exhaustive-deps
  );

  const previewQuery = useQuery<PreviewResponse>({
    queryKey: ['accounting-preview', reportKey, paramsKey, page],
    queryFn: () =>
      apiFetch<PreviewResponse>(`/api/accounting/preview/${reportKey}?${buildQueryString(true)}`),
    enabled: Boolean(reportKey),
  });

  const handleExport = async (format: 'xlsx' | 'pdf') => {
    if (!reportKey) return;
    setDownloadMsg(null);
    const sp = new URLSearchParams(buildQueryString(false));
    sp.set('format', format);
    try {
      const { blob, filename } = await fetchAuthorizedDownload(
        `/api/accounting/export/${reportKey}?${sp.toString()}`,
        `${reportKey}_${fromDate}_to_${toDate}.${format}`
      );
      triggerBlobDownload(blob, filename);
    } catch (err) {
      setDownloadMsg(err instanceof Error ? err.message : 'Export failed');
    }
  };

  // In-report Tally shortcuts: F2, Alt+F5, Alt+E, Alt+P, Esc
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const lower = e.key.toLowerCase();
      if (e.key === 'F2' && !e.altKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        setDraftFrom(fromDate);
        setDraftTo(toDate);
        setOpenColFilter(null);
        setDatePopoverOpen((v) => !v);
      } else if (e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'F5') {
        if (previewQuery.data?.tallyStatement) {
          e.preventDefault();
          setTallyDetailMode((m) => (m === 'detailed' ? 'condensed' : 'detailed'));
        }
      } else if (e.altKey && !e.ctrlKey && !e.metaKey && lower === 'e') {
        e.preventDefault();
        void handleExport('xlsx');
      } else if (e.altKey && !e.ctrlKey && !e.metaKey && lower === 'p') {
        e.preventDefault();
        void handleExport('pdf');
      } else if (e.key === 'Escape') {
        if (datePopoverOpen) {
          e.preventDefault();
          setDatePopoverOpen(false);
        } else if (openColFilter) {
          e.preventDefault();
          setOpenColFilter(null);
        } else if (
          !(e.target instanceof HTMLElement && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA'))
        ) {
          e.preventDefault();
          navigate(backPath);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [fromDate, toDate, datePopoverOpen, openColFilter, navigate, backPath, previewQuery.data?.tallyStatement]); // eslint-disable-line react-hooks/exhaustive-deps

  const isCustomDateRange = fromDate !== defaultFy.from || toDate !== defaultFy.to;
  const isTallyReport = Boolean(previewQuery.data?.tallyStatement);
  const totalRowCount = previewQuery.data?.pagination.totalRows ?? 0;
  const visibleRows = previewQuery.data?.rows ?? [];

  const displayTotalsRow = useMemo(() => {
    if (!previewQuery.data?.totalsRow) return null;
    if (previewQuery.data.pagination.totalPages > 1) return previewQuery.data.totalsRow;
    return computeClientTotals(previewQuery.data.columns, visibleRows, previewQuery.data.totalsRow);
  }, [previewQuery.data, visibleRows]);

  const activeChips = useMemo(() => {
    const chips: Array<{ id: string; label: string; onRemove: () => void }> = [];
    if (isCustomDateRange) {
      const toDisplay = toDate === todayIstYmd() ? 'Today' : fmtShortYmd(toDate);
      chips.push({
        id: 'date',
        label: `Date: ${fmtShortYmd(fromDate)} → ${toDisplay}`,
        onRemove: () => {
          const fy = currentFyDates();
          setFromDate(fy.from);
          setToDate(fy.to);
          setDraftFrom(fy.from);
          setDraftTo(fy.to);
          setPage(1);
        },
      });
    }
    if (accountName) {
      chips.push({
        id: 'account',
        label: `Account: ${accountName}`,
        onRemove: () => {
          setAccountName('');
          setPage(1);
        },
      });
    }
    for (const [key, val] of Object.entries(colFilters)) {
      chips.push({
        id: `col-${key}`,
        label: `${key.replace(/_/g, ' ')}: ${val}`,
        onRemove: () => {
          setColFilters((prev) => {
            const next = { ...prev };
            delete next[key];
            return next;
          });
          setPage(1);
        },
      });
    }
    if (search.trim()) {
      chips.push({
        id: 'q',
        label: `Search: "${search.trim()}"`,
        onRemove: () => {
          setSearch('');
          setPage(1);
        },
      });
    }
    return chips;
  }, [isCustomDateRange, fromDate, toDate, accountName, colFilters, search]);

  return (
    <div className="space-y-3">
      {/* Full-Width Report Canvas (Like Tally) */}
      <section className="min-h-[calc(100vh-140px)] bg-white border border-slate-200 rounded-2xl shadow-xs flex flex-col overflow-hidden">
        {/* Clean Sticky Top Bar */}
        <div className="sticky top-0 z-30 px-4 sm:px-5 py-3 bg-[#1E3A5F] text-white flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => navigate(backPath)}
              title="Back to Reports (Esc)"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-white text-xs font-semibold transition-colors shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Back to Reports</span>
            </button>

            <div className="min-w-0">
              <h1 className="font-bold text-sm sm:text-base truncate">
                {previewQuery.data?.title ?? 'Loading report...'}
              </h1>
              <p className="text-[11px] text-slate-200 mt-0.5 truncate">
                {isTallyReport
                  ? `TallyPrime Standard Format • ${fmtShortYmd(fromDate)} to ${fmtShortYmd(toDate)}`
                  : `Showing ${totalRowCount} row${totalRowCount === 1 ? '' : 's'} • ${fmtShortYmd(fromDate)} to ${fmtShortYmd(toDate)}`}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isTallyReport ? (
              <div className="relative">
                <button
                  type="button"
                  title="Change Period (F2)"
                  onClick={() => {
                    setDraftFrom(fromDate);
                    setDraftTo(toDate);
                    setDatePopoverOpen((v) => !v);
                  }}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                    isCustomDateRange
                      ? 'bg-amber-400 text-slate-900 border-amber-300'
                      : 'bg-white/15 text-white border-white/25 hover:bg-white/25'
                  }`}
                >
                  <Calendar className="w-3.5 h-3.5" />
                  <span>
                    {fmtShortYmd(fromDate)} – {fmtShortYmd(toDate)}
                  </span>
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
                      setFromDate(fy.from);
                      setToDate(fy.to);
                      setDraftFrom(fy.from);
                      setDraftTo(fy.to);
                      setDatePopoverOpen(false);
                    }}
                    onApply={() => {
                      if (draftFrom && draftTo && draftTo >= draftFrom) {
                        setFromDate(draftFrom);
                        setToDate(draftTo);
                        setPage(1);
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
                value={search}
                onChange={(v) => {
                  setSearch(v);
                  setPage(1);
                }}
                onSelect={(opt) => {
                  if (
                    opt.sublabel &&
                    ['Account', 'Party', 'Supplier', 'Vendor', 'Sundry Debtors', 'Sundry Creditors'].includes(
                      opt.sublabel
                    )
                  ) {
                    setAccountName(opt.value);
                    setSearch('');
                  } else {
                    setSearch(opt.value);
                  }
                  setPage(1);
                }}
                options={previewQuery.data?.searchSuggestions ?? []}
                placeholder="Search party, bill no, HSN..."
                darkSurface
                className="w-56 sm:w-72"
              />
            )}

            <button
              type="button"
              title="Export Excel (Alt+E)"
              onClick={() => void handleExport('xlsx')}
              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1"
            >
              <Download className="w-3.5 h-3.5" />
              Excel
            </button>
            <button
              type="button"
              title="Export PDF (Alt+P)"
              onClick={() => void handleExport('pdf')}
              className="px-3 py-1.5 rounded-lg bg-white text-[#1E3A5F] hover:bg-slate-100 text-xs font-semibold inline-flex items-center gap-1"
            >
              <FileText className="w-3.5 h-3.5" />
              PDF
            </button>
          </div>
        </div>

        {downloadMsg && (
          <div className="px-5 py-2 bg-red-50 border-b border-red-200 text-xs text-red-700 shrink-0">
            {downloadMsg}
          </div>
        )}

        {/* Active Filter Chips Strip */}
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
              onClick={resetAllFilters}
              className="ml-auto text-[11px] font-bold text-[#C2410C] hover:underline"
            >
              Clear All
            </button>
          </div>
        )}

        {/* Full-Width Report Content */}
        <div className="flex-1 overflow-auto p-3 sm:p-5">
          {previewQuery.isLoading ? (
            <TableRowsSkeleton rows={10} cols={6} />
          ) : previewQuery.error ? (
            <div className="py-16 text-center text-sm text-red-600">
              {previewQuery.error instanceof Error ? previewQuery.error.message : 'Unable to load report'}
            </div>
          ) : previewQuery.data?.tallyStatement ? (
            <TallyStatementView
              statement={previewQuery.data.tallyStatement}
              detailMode={tallyDetailMode}
              onDetailModeChange={setTallyDetailMode}
            />
          ) : visibleRows.length === 0 ? (
            <div className="py-20 text-center space-y-3">
              <p className="text-sm font-medium text-slate-600">
                No matching records for the selected filters.
              </p>
              {activeChips.length > 0 && (
                <button
                  type="button"
                  onClick={resetAllFilters}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#1E3A5F] text-white text-xs font-semibold hover:bg-[#152a45]"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Reset Filters
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto border border-slate-200 rounded-xl">
              <table className="w-full text-xs border-collapse">
                <thead className="bg-slate-100 text-slate-700 sticky top-0 z-20">
                  <tr>
                    {previewQuery.data?.columns.map((c, cIdx) => {
                      const isDateCol = DATE_COLUMN_KEYS.has(c.key);
                      const isAcctCol = ACCOUNT_COL_KEYS.has(c.key);
                      const colOpts = previewQuery.data?.filterOptions?.[c.key] ?? [];
                      const isFilterableCol =
                        FILTERABLE_COLUMN_KEYS.has(c.key) && colOpts.length > 0;
                      const activeColVal = isAcctCol
                        ? accountName
                        : colFilters[c.key] ?? '';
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
                                  setDraftFrom(fromDate);
                                  setDraftTo(toDate);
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
                                setFromDate(fy.from);
                                setToDate(fy.to);
                                setDraftFrom(fy.from);
                                setDraftTo(fy.to);
                                setPage(1);
                                setDatePopoverOpen(false);
                              }}
                              onApply={() => {
                                if (draftFrom && draftTo && draftTo >= draftFrom) {
                                  setFromDate(draftFrom);
                                  setToDate(draftTo);
                                  setPage(1);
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
                                  setAccountName(val);
                                } else {
                                  setColFilters((prev) => {
                                    const next = { ...prev };
                                    if (!val) delete next[c.key];
                                    else next[c.key] = val;
                                    return next;
                                  });
                                }
                                setPage(1);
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
            </div>
          )}
        </div>

        {/* Pagination Footer */}
        {!isTallyReport &&
          previewQuery.data &&
          previewQuery.data.pagination.totalPages > 1 && (
            <div className="px-5 py-2.5 border-t border-slate-200 bg-slate-50 flex items-center justify-between text-xs shrink-0">
              <span>
                Page {previewQuery.data.pagination.page} of {previewQuery.data.pagination.totalPages} ({totalRowCount} rows)
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="px-3 py-1 rounded-lg border border-slate-300 bg-white disabled:opacity-50"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={page >= previewQuery.data.pagination.totalPages}
                  onClick={() => setPage((p) => p + 1)}
                  className="px-3 py-1 rounded-lg border border-slate-300 bg-white disabled:opacity-50"
                >
                  Next
                </button>
              </div>
            </div>
          )}
      </section>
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
