import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { FileDown, FileSpreadsheet, TrendingUp } from 'lucide-react';
import { ApiError, API_BASE, apiFetch } from '../../lib/api';
import {
  DEFAULT_REPORT_FILTERS,
  ReportFilterBar,
  reportQueryString,
  type ReportFilterState,
} from '../../components/ReportFilterBar';
import { fmtInr } from '../../lib/invoiceSummary';
import { PageHeader } from '../../components/ui/PageHeader';
import { CardGridSkeleton, TableRowsSkeleton } from '../../components/ui/Skeleton';

interface Bucket {
  key: string;
  label: string;
  bills: number;
  quantity: number;
  gross_amount: number;
  discount: number;
  taxable_amount: number;
  gst: number;
  sales: number;
  credit_notes: number;
  net_sales: number;
  net_total: number;
}

export interface SalesReport {
  range: { preset: string; label: string; from: string; to: string };
  kpis: {
    total_sales: number;
    total_bills: number;
    total_products_sold: number;
    total_quantity_sold: number;
    gross_amount: number;
    total_discounts: number;
    gst_collected: number;
    gst_on_sales: number;
    gst_reversed: number;
    taxable_sales: number;
    credit_notes_count: number;
    credit_notes_total: number;
    net_sales: number;
    net_sales_incl_gst: number;
    amount_received: number | null;
    outstanding_amount: number | null;
  };
  by_product: Bucket[];
  by_party: Bucket[];
  by_category: Bucket[];
  by_date: Bucket[];
}

const TABS = [
  { key: 'by_product', label: 'By Product' },
  { key: 'by_party', label: 'By Party' },
  { key: 'by_category', label: 'By Category' },
  { key: 'by_date', label: 'By Date' },
] as const;

async function downloadReport(query: string, format: 'csv' | 'pdf') {
  const res = await fetch(`${API_BASE}/api/reports/sales/export?${query}&format=${format}`, { credentials: 'include' });
  if (!res.ok) {
    let msg = `Export failed (${res.status})`;
    try {
      msg = (await res.json()).error ?? msg;
    } catch {
      // not JSON
    }
    throw new Error(msg);
  }
  const cd = res.headers.get('content-disposition') ?? '';
  const name = /filename="?([^";]+)"?/.exec(cd)?.[1] ?? `sales-report.${format}`;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function SalesReportsPage() {
  const [filters, setFilters] = useState<ReportFilterState>(DEFAULT_REPORT_FILTERS);
  const [tab, setTab] = useState<(typeof TABS)[number]['key']>('by_product');
  const [exportError, setExportError] = useState<string | null>(null);
  const [exporting, setExporting] = useState<'csv' | 'pdf' | null>(null);
  const query = reportQueryString(filters);

  const { data, isLoading, error, isFetching } = useQuery({
    queryKey: ['sales-report', query],
    enabled: query !== null,
    queryFn: () => apiFetch<SalesReport>(`/api/reports/sales?${query}`),
    placeholderData: (prev) => prev,
  });

  const runExport = async (format: 'csv' | 'pdf') => {
    if (!query) return;
    setExportError(null);
    setExporting(format);
    try {
      await downloadReport(query, format);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Export failed');
    } finally {
      setExporting(null);
    }
  };

  const k = data?.kpis;
  const rows = data ? data[tab] : [];

  return (
    <div className="space-y-4">
      <PageHeader
        icon={TrendingUp}
        title="Sales Overview"
        subtitle={
          data
            ? `${data.range.label} • ${data.range.from} to ${data.range.to}`
            : 'Period breakdown by product, party, category, and date'
        }
        actions={
          <div className="flex gap-2">
            <button
              type="button"
              disabled={!query || exporting !== null}
              onClick={() => void runExport('csv')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 disabled:bg-slate-100 disabled:text-slate-400"
            >
              <FileSpreadsheet className="w-4 h-4" />
              {exporting === 'csv' ? 'Exporting…' : 'Excel (CSV)'}
            </button>
            <button
              type="button"
              disabled={!query || exporting !== null}
              onClick={() => void runExport('pdf')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#1E3A5F] hover:bg-[#162D4A] text-white text-xs font-semibold disabled:bg-slate-200 disabled:text-slate-400"
            >
              <FileDown className="w-4 h-4" />
              {exporting === 'pdf' ? 'Exporting…' : 'PDF'}
            </button>
          </div>
        }
      />

      <ReportFilterBar value={filters} onChange={setFilters} />

      {exportError && (
        <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs text-red-700">{exportError}</div>
      )}

      {error ? (
        <div className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">
          {error instanceof ApiError ? error.message : 'Unable to load the report'}
        </div>
      ) : isLoading || !k ? (
        query !== null && (
          <div className="space-y-4">
            <CardGridSkeleton count={2} colsClass="grid-cols-2 max-w-xl" />
            <div className="rounded-2xl border border-slate-200/80 bg-white">
              <TableRowsSkeleton rows={5} cols={4} />
            </div>
          </div>
        )
      ) : (
        <div className={`space-y-4 ${isFetching ? 'opacity-70' : ''}`}>
          <div className="grid grid-cols-2 gap-2.5 max-w-xl">
            <Kpi label="Total bills" value={String(k.total_bills)} strong />
            <Kpi label="Total amount" value={fmtInr(k.total_sales)} strong />
          </div>

          <section className="bg-white border border-slate-200 rounded-xl shadow-sm">
            <div className="flex flex-wrap gap-1 p-2 border-b border-slate-200">
              {TABS.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setTab(t.key)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
                    tab === t.key ? 'bg-navy text-white' : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
            {rows.length === 0 ? (
              <div className="py-10 text-center text-sm text-slate-500">No sales in this period for the selected filters.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs min-w-[420px]">
                  <thead className="bg-slate-50 text-slate-600">
                    <tr>
                      <th className="text-left px-3 py-2">{TABS.find((t) => t.key === tab)!.label.replace('By ', '')}</th>
                      <th className="text-right px-2 py-2">Total bills</th>
                      <th className="text-right px-3 py-2">Total amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {rows.map((r) => (
                      <tr key={r.key} className="hover:bg-slate-50/60">
                        <td className="px-3 py-2 font-semibold text-navy">{r.label}</td>
                        <td className="px-2 py-2 text-right tabular-nums">{r.bills}</td>
                        <td className="px-3 py-2 text-right tabular-nums font-bold text-navy">{fmtInr(r.sales)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

function Kpi({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`rounded-xl border p-3 ${strong ? 'bg-navy text-white border-navy' : 'bg-white border-slate-200'}`}>
      <div className={`text-[11px] font-semibold ${strong ? 'text-slate-200' : 'text-slate-500'}`}>{label}</div>
      <div className={`text-base font-extrabold tabular-nums mt-0.5 ${strong ? 'text-white' : 'text-navy'}`}>{value}</div>
    </div>
  );
}
