import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  BarChart3,
  Building2,
  Download,
  FileSpreadsheet,
  Package,
  Receipt,
  Search,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { fetchAuthorizedDownload, triggerBlobDownload } from '../../lib/pdfDownload';
import { formatIstDateTime } from '../../utils/orderStatus';
import { CustomDatePicker } from '../../components/ui/CustomDatePicker';
import { CustomSelect } from '../../components/ui/CustomSelect';
import { InvoicePreviewModal } from '../../components/InvoicePreviewModal';

type ReportTabKey = 'sales-register' | 'party-summary' | 'product-summary';
type PeriodPreset = 'today' | 'month' | 'last-month' | 'fy' | 'custom';

function getIstDateParts(date = new Date()) {
  const ist = new Date(date.getTime() + 5.5 * 60 * 60 * 1000);
  const y = ist.getUTCFullYear();
  const m = ist.getUTCMonth(); // 0-indexed
  const d = ist.getUTCDate();
  return { y, m, d };
}

function pad2(n: number) {
  return String(n).padStart(2, '0');
}

function fmtYmd(y: number, mZero: number, d: number) {
  return `${y}-${pad2(mZero + 1)}-${pad2(d)}`;
}

function getPresetDates(preset: Exclude<PeriodPreset, 'custom'>): { from: string; to: string } {
  const { y, m, d } = getIstDateParts();
  if (preset === 'today') {
    const today = fmtYmd(y, m, d);
    return { from: today, to: today };
  }
  if (preset === 'month') {
    const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    return { from: fmtYmd(y, m, 1), to: fmtYmd(y, m, lastDay) };
  }
  if (preset === 'last-month') {
    const prevDate = new Date(Date.UTC(y, m - 1, 1));
    const py = prevDate.getUTCFullYear();
    const pm = prevDate.getUTCMonth();
    const lastDay = new Date(Date.UTC(py, pm + 1, 0)).getUTCDate();
    return { from: fmtYmd(py, pm, 1), to: fmtYmd(py, pm, lastDay) };
  }
  // Indian Financial Year (Apr 1 - Mar 31)
  const fyStartYear = m >= 3 ? y : y - 1;
  return { from: fmtYmd(fyStartYear, 3, 1), to: fmtYmd(fyStartYear + 1, 2, 31) };
}

const fmtMoney = (n: number) =>
  `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

interface SalesRegisterResponse {
  period: { fromLabel: string; toLabel: string };
  rows: Array<{
    invoiceId: string;
    invoiceNo: string;
    invoiceDate: string;
    orderNumber: string;
    partyName: string;
    gstin: string;
    state: string;
    taxType: string;
    taxableValue: number;
    cgst: number;
    sgst: number;
    igst: number;
    discount: number;
    roundOff: number;
    grandTotal: number;
  }>;
  totals: {
    invoiceCount: number;
    taxableValue: number;
    cgst: number;
    sgst: number;
    igst: number;
    discount: number;
    roundOff: number;
    grandTotal: number;
  };
}

interface PartySummaryResponse {
  period: { fromLabel: string; toLabel: string };
  rows: Array<{
    partyId: string;
    partyName: string;
    state: string;
    gstin: string;
    totalInvoices: number;
    totalPacks: number;
    totalPcs: number;
    taxableValue: number;
    totalGst: number;
    totalBilledValue: number;
  }>;
  totals: {
    partyCount: number;
    totalInvoices: number;
    totalPacks: number;
    totalPcs: number;
    taxableValue: number;
    totalGst: number;
    totalBilledValue: number;
  };
}

interface ProductSummaryResponse {
  period: { fromLabel: string; toLabel: string };
  companyRows: Array<{
    companyId: string;
    companyName: string;
    productsSold: number;
    totalPacks: number;
    totalPcs: number;
    totalSalesValue: number;
  }>;
  companyTotals: {
    companyCount: number;
    totalPacks: number;
    totalPcs: number;
    totalSalesValue: number;
  };
  productRows: Array<{
    productId: string;
    companyName: string;
    productName: string;
    categoryName: string;
    sizeBreakdownText: string;
    totalPacks: number;
    totalPcs: number;
    totalSalesValue: number;
  }>;
  productTotals: {
    productCount: number;
    totalPacks: number;
    totalPcs: number;
    totalSalesValue: number;
  };
  filters: {
    companies: Array<{ id: string; name: string }>;
    categories: Array<{ id: string; name: string }>;
  };
}


export function ReportsPage() {
  const initialRange = useMemo(() => getPresetDates('month'), []);
  const [activeTab, setActiveTab] = useState<ReportTabKey>('sales-register');
  const [productView, setProductView] = useState<'company' | 'product'>('product');
  const [preset, setPreset] = useState<PeriodPreset>('month');
  const [dateFrom, setDateFrom] = useState(initialRange.from);
  const [dateTo, setDateTo] = useState(initialRange.to);
  const [search, setSearch] = useState('');
  const [companyId, setCompanyId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [exporting, setExporting] = useState<'xlsx' | 'pdf' | null>(null);
  const [exportErr, setExportErr] = useState<string | null>(null);
  const [previewInvoiceId, setPreviewInvoiceId] = useState<string | null>(null);

  const selectPreset = (nextPreset: Exclude<PeriodPreset, 'custom'>) => {
    const r = getPresetDates(nextPreset);
    setPreset(nextPreset);
    setDateFrom(r.from);
    setDateTo(r.to);
  };

  const queryParams = useMemo(() => {
    const p = new URLSearchParams();
    if (dateFrom) p.set('dateFrom', dateFrom);
    if (dateTo) p.set('dateTo', dateTo);
    if (search.trim()) p.set('search', search.trim());
    if (activeTab === 'product-summary') {
      if (companyId) p.set('companyId', companyId);
      if (categoryId) p.set('categoryId', categoryId);
    }
    return p.toString();
  }, [dateFrom, dateTo, search, activeTab, companyId, categoryId]);

  const salesQuery = useQuery({
    queryKey: ['reports', 'sales-register', queryParams],
    enabled: activeTab === 'sales-register',
    queryFn: () => apiFetch<SalesRegisterResponse>(`/api/reports/sales-register?${queryParams}`),
  });

  const partyQuery = useQuery({
    queryKey: ['reports', 'party-summary', queryParams],
    enabled: activeTab === 'party-summary',
    queryFn: () => apiFetch<PartySummaryResponse>(`/api/reports/party-summary?${queryParams}`),
  });

  const productQuery = useQuery({
    queryKey: ['reports', 'product-summary', queryParams],
    enabled: activeTab === 'product-summary',
    queryFn: () =>
      apiFetch<ProductSummaryResponse>(`/api/reports/product-summary?${queryParams}`),
  });


  const handleExport = async (format: 'xlsx' | 'pdf') => {
    setExportErr(null);
    setExporting(format);
    try {
      const p = new URLSearchParams(queryParams);
      p.set('tab', activeTab);
      p.set('format', format);
      if (activeTab === 'product-summary') p.set('productView', productView);
      const { blob, filename } = await fetchAuthorizedDownload(
        `/api/reports/export?${p.toString()}`,
        `Hindustan-Brassiers-${activeTab}.${format}`
      );
      triggerBlobDownload(blob, filename);
    } catch (err) {
      setExportErr(err instanceof Error ? err.message : 'Export failed');
    } finally {
      setExporting(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* Header + Export Controls */}
      <section className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-navy flex items-center gap-2">
              <BarChart3 className="w-5 h-5 text-amberB2B" />
              Reports &amp; Business Summaries
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Sales Register, Party-Wise totals and Product movement.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={exporting !== null}
              onClick={() => void handleExport('xlsx')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[40px] rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-xs font-bold shadow-xs cursor-pointer"
            >
              <FileSpreadsheet className="w-4 h-4" />
              {exporting === 'xlsx' ? 'Exporting...' : 'Export Excel (.xlsx)'}
            </button>
            <button
              type="button"
              disabled={exporting !== null}
              onClick={() => void handleExport('pdf')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[40px] rounded-lg bg-navy hover:bg-navy-light disabled:opacity-60 text-white text-xs font-bold shadow-xs cursor-pointer"
            >
              <Download className="w-4 h-4" />
              {exporting === 'pdf' ? 'Generating...' : 'Download PDF'}
            </button>
          </div>
        </div>

        {exportErr && (
          <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700 font-medium">
            {exportErr}
          </div>
        )}

        {/* 4 Report Tabs */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 bg-slate-100 p-1.5 rounded-xl border border-slate-200">
          {(
            [
              { key: 'sales-register', label: 'Sales Register', icon: Receipt },
              { key: 'party-summary', label: 'Party-Wise Summary', icon: Building2 },
              { key: 'product-summary', label: 'Company & Product', icon: Package },
            ] as const
          ).map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.key;
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => setActiveTab(t.key)}
                className={`inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                  active ? 'bg-navy text-white shadow-xs' : 'text-slate-600 hover:text-navy'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{t.label}</span>
              </button>
            );
          })}
        </div>

        {/* Shared Period Filter Bar */}
        <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-3">
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                { key: 'today', label: 'Today' },
                { key: 'month', label: 'This Month' },
                { key: 'last-month', label: 'Last Month' },
                { key: 'fy', label: 'Financial Year' },
              ] as const
            ).map((p) => (
              <button
                key={p.key}
                type="button"
                onClick={() => selectPreset(p.key)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                  preset === p.key
                    ? 'bg-amberB2B text-white border-amberB2B'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 items-end">
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                From Date
              </label>
              <CustomDatePicker
                label="From Date"
                value={dateFrom}
                onChange={(val) => {
                  setPreset('custom');
                  setDateFrom(val);
                }}
              />
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                To Date
              </label>
              <CustomDatePicker
                label="To Date"
                value={dateTo}
                onChange={(val) => {
                  setPreset('custom');
                  setDateTo(val);
                }}
              />
            </div>

            {true && (
              <div className="sm:col-span-2 lg:col-span-2">
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Quick Search
                </label>
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={
                      activeTab === 'sales-register'
                        ? 'Search invoice #, order #, party, state...'
                        : activeTab === 'party-summary'
                          ? 'Search party name, state...'
                          : 'Search company, product, category...'
                    }
                    className="w-full min-h-[42px] pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  />
                </div>
              </div>
            )}
          </div>

          {activeTab === 'product-summary' && productQuery.data?.filters && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
              <CustomSelect
                label="Filter Company"
                value={companyId}
                onChange={setCompanyId}
                options={[
                  { value: '', label: 'All Companies' },
                  ...productQuery.data.filters.companies.map((c) => ({
                    value: c.id,
                    label: c.name,
                  })),
                ]}
              />
              <CustomSelect
                label="Filter Category"
                value={categoryId}
                onChange={setCategoryId}
                options={[
                  { value: '', label: 'All Categories' },
                  ...productQuery.data.filters.categories.map((c) => ({
                    value: c.id,
                    label: c.name,
                  })),
                ]}
              />
              <div className="grid grid-cols-2 bg-white border border-slate-300 rounded-lg p-1 text-xs font-bold">
                <button
                  type="button"
                  onClick={() => setProductView('product')}
                  className={`rounded py-1.5 cursor-pointer ${
                    productView === 'product' ? 'bg-navy text-white' : 'text-slate-600'
                  }`}
                >
                  By Product
                </button>
                <button
                  type="button"
                  onClick={() => setProductView('company')}
                  className={`rounded py-1.5 cursor-pointer ${
                    productView === 'company' ? 'bg-navy text-white' : 'text-slate-600'
                  }`}
                >
                  By Company
                </button>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* TAB 1: SALES REGISTER */}
      {activeTab === 'sales-register' && (
        <section className="bg-white border border-slate-200 rounded-xl shadow-xs p-4 space-y-3">
          {salesQuery.isLoading ? (
            <div className="py-10 text-center text-sm text-slate-500">
              Loading Sales Register...
            </div>
          ) : !salesQuery.data?.rows.length ? (
            <div className="py-10 text-center text-sm text-slate-500">
              No billed invoices found for the selected period.
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-2.5 text-xs">
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                  <div className="text-slate-500">Total Bills</div>
                  <div className="text-lg font-extrabold text-navy tabular-nums">
                    {salesQuery.data.totals.invoiceCount}
                  </div>
                </div>
                <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3">
                  <div className="text-emerald-700 font-semibold">Total Amount</div>
                  <div className="text-lg font-extrabold text-emerald-800 tabular-nums">
                    {fmtMoney(salesQuery.data.totals.grandTotal)}
                  </div>
                </div>
              </div>

              {/* Mobile Cards */}
              <div className="md:hidden space-y-2.5">
                {salesQuery.data.rows.map((r) => (
                  <button
                    key={r.invoiceId}
                    type="button"
                    onClick={() => setPreviewInvoiceId(r.invoiceId)}
                    className="w-full text-left border border-slate-200 rounded-xl p-3 space-y-1.5 text-xs hover:bg-slate-50 cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-bold text-navy">{r.invoiceNo}</span>
                      <span className="text-[11px] text-slate-500">
                        {formatIstDateTime(r.invoiceDate)}
                      </span>
                    </div>
                    <div className="font-semibold text-navy">{r.partyName}</div>
                    <div className="flex justify-between pt-1.5 border-t border-slate-100 tabular-nums">
                      <span>Amount</span>
                      <strong className="text-navy">{fmtMoney(r.grandTotal)}</strong>
                    </div>
                  </button>
                ))}
              </div>

              {/* Desktop Table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-100 text-slate-700">
                    <tr>
                      <th className="text-left px-3 py-2.5">Invoice #</th>
                      <th className="text-left px-3 py-2.5">Date</th>
                      <th className="text-left px-3 py-2.5">Party Name</th>
                      <th className="text-right px-3 py-2.5">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 tabular-nums">
                    {salesQuery.data.rows.map((r) => (
                      <tr
                        key={r.invoiceId}
                        onClick={() => setPreviewInvoiceId(r.invoiceId)}
                        className="hover:bg-slate-50 cursor-pointer"
                      >
                        <td className="px-3 py-2.5 font-mono font-bold text-navy">
                          {r.invoiceNo}
                        </td>
                        <td className="px-3 py-2.5 text-slate-600">
                          {new Date(r.invoiceDate).toLocaleDateString('en-IN')}
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="font-semibold text-navy">{r.partyName}</div>
                        </td>
                        <td className="px-3 py-2.5 text-right font-bold text-navy">
                          {fmtMoney(r.grandTotal)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="bg-slate-100 font-bold text-navy border-t-2 border-slate-300 tabular-nums">
                    <tr>
                      <td className="px-3 py-2.5" colSpan={3}>
                        TOTAL ({salesQuery.data.totals.invoiceCount} bills)
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        {fmtMoney(salesQuery.data.totals.grandTotal)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </>
          )}
        </section>
      )}

      {/* TAB 2: PARTY-WISE SUMMARY */}
      {activeTab === 'party-summary' && (
        <section className="bg-white border border-slate-200 rounded-xl shadow-xs p-4 space-y-3">
          {partyQuery.isLoading ? (
            <div className="py-10 text-center text-sm text-slate-500">
              Loading Party-Wise Summary...
            </div>
          ) : !partyQuery.data?.rows.length ? (
            <div className="py-10 text-center text-sm text-slate-500">
              No party billing records found for this period.
            </div>
          ) : (
            <>
              <div className="md:hidden space-y-2.5">
                {partyQuery.data.rows.map((r) => (
                  <div
                    key={r.partyId}
                    className="border border-slate-200 rounded-xl p-3 space-y-1.5 text-xs"
                  >
                    <div className="flex justify-between gap-2">
                      <span className="font-bold text-navy">{r.partyName}</span>
                      <span className="font-bold text-navy">{r.totalInvoices} bills</span>
                    </div>
                    <div className="grid grid-cols-1 gap-1 bg-slate-50 rounded p-2 text-center tabular-nums">
                      <div>
                        <span className="block text-[10px] text-slate-500">Total Amount</span>
                        <strong className="text-emerald-700">{fmtMoney(r.totalBilledValue)}</strong>
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-100 text-slate-700">
                    <tr>
                      <th className="text-left px-3 py-2.5">Party Name</th>
                      <th className="text-right px-2.5 py-2.5">Total Bills</th>
                      <th className="text-right px-3 py-2.5">Total Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 tabular-nums">
                    {partyQuery.data.rows.map((r) => (
                      <tr key={r.partyId} className="hover:bg-slate-50">
                        <td className="px-3 py-2.5 font-bold text-navy">{r.partyName}</td>
                        <td className="px-2.5 py-2.5 text-right">{r.totalInvoices}</td>
                        <td className="px-3 py-2.5 text-right font-bold text-navy">
                          {fmtMoney(r.totalBilledValue)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="bg-slate-100 font-bold text-navy border-t-2 border-slate-300 tabular-nums">
                    <tr>
                      <td className="px-3 py-2.5">
                        TOTAL ({partyQuery.data.totals.partyCount} parties)
                      </td>
                      <td className="px-2.5 py-2.5 text-right">
                        {partyQuery.data.totals.totalInvoices}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        {fmtMoney(partyQuery.data.totals.totalBilledValue)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </>
          )}
        </section>
      )}

      {/* TAB 3: COMPANY & PRODUCT SUMMARY */}
      {activeTab === 'product-summary' && (
        <section className="bg-white border border-slate-200 rounded-xl shadow-xs p-4 space-y-3">
          {productQuery.isLoading ? (
            <div className="py-10 text-center text-sm text-slate-500">
              Loading Product Summary...
            </div>
          ) : productView === 'company' ? (
            !productQuery.data?.companyRows.length ? (
              <div className="py-10 text-center text-sm text-slate-500">
                No company sales found in this period.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-100 text-slate-700">
                    <tr>
                      <th className="text-left px-3 py-2.5">Company / Brand</th>
                      <th className="text-right px-3 py-2.5">Products Sold</th>
                      <th className="text-right px-3 py-2.5">Total Packs</th>
                      <th className="text-right px-3 py-2.5">Total Pcs</th>
                      <th className="text-right px-3 py-2.5">Sales Value</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 tabular-nums">
                    {productQuery.data.companyRows.map((c) => (
                      <tr key={c.companyId} className="hover:bg-slate-50">
                        <td className="px-3 py-2.5 font-bold text-navy">{c.companyName}</td>
                        <td className="px-3 py-2.5 text-right">{c.productsSold}</td>
                        <td className="px-3 py-2.5 text-right">{c.totalPacks}</td>
                        <td className="px-3 py-2.5 text-right">{c.totalPcs}</td>
                        <td className="px-3 py-2.5 text-right font-bold text-navy">
                          {fmtMoney(c.totalSalesValue)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="bg-slate-100 font-bold text-navy border-t-2 border-slate-300 tabular-nums">
                    <tr>
                      <td className="px-3 py-2.5" colSpan={2}>
                        TOTAL ({productQuery.data.companyTotals.companyCount} companies)
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        {productQuery.data.companyTotals.totalPacks}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        {productQuery.data.companyTotals.totalPcs}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        {fmtMoney(productQuery.data.companyTotals.totalSalesValue)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )
          ) : !productQuery.data?.productRows.length ? (
            <div className="py-10 text-center text-sm text-slate-500">
              No product sales found in this period.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-100 text-slate-700">
                  <tr>
                    <th className="text-left px-3 py-2.5">Product</th>
                    <th className="text-left px-3 py-2.5">Category</th>
                    <th className="text-left px-3 py-2.5">Size Breakdown</th>
                    <th className="text-right px-2.5 py-2.5">Packs</th>
                    <th className="text-right px-2.5 py-2.5">Total Pcs</th>
                    <th className="text-right px-3 py-2.5">Sales Value</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 tabular-nums">
                  {productQuery.data.productRows.map((p) => (
                    <tr key={p.productId} className="hover:bg-slate-50">
                      <td className="px-3 py-2.5">
                        <div className="text-[10px] font-bold uppercase text-amberB2B">
                          {p.companyName}
                        </div>
                        <div className="font-bold text-navy">{p.productName}</div>
                      </td>
                      <td className="px-3 py-2.5 text-slate-600">{p.categoryName}</td>
                      <td className="px-3 py-2.5 text-slate-600 max-w-xs">
                        {p.sizeBreakdownText || '—'}
                      </td>
                      <td className="px-2.5 py-2.5 text-right font-semibold">{p.totalPacks}</td>
                      <td className="px-2.5 py-2.5 text-right font-semibold">{p.totalPcs}</td>
                      <td className="px-3 py-2.5 text-right font-bold text-navy">
                        {fmtMoney(p.totalSalesValue)}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="bg-slate-100 font-bold text-navy border-t-2 border-slate-300 tabular-nums">
                  <tr>
                    <td className="px-3 py-2.5" colSpan={3}>
                      TOTAL ({productQuery.data.productTotals.productCount} products)
                    </td>
                    <td className="px-2.5 py-2.5 text-right">
                      {productQuery.data.productTotals.totalPacks}
                    </td>
                    <td className="px-2.5 py-2.5 text-right">
                      {productQuery.data.productTotals.totalPcs}
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      {fmtMoney(productQuery.data.productTotals.totalSalesValue)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </section>
      )}

      <InvoicePreviewModal
        invoiceId={previewInvoiceId}
        onClose={() => setPreviewInvoiceId(null)}
      />
    </div>
  );
}
