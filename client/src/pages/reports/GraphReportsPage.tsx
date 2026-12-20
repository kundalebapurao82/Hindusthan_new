import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BarChart3 } from 'lucide-react';
import { ApiError, apiFetch } from '../../lib/api';
import {
  DEFAULT_REPORT_FILTERS,
  ReportFilterBar,
  reportQueryString,
  type ReportFilterState,
} from '../../components/ReportFilterBar';
import {
  ChartCard,
  ColumnChart,
  LineChart,
  RankedBars,
  fmtRupees,
} from '../../components/charts/Charts';
import { PageHeader } from '../../components/ui/PageHeader';
import { CardGridSkeleton } from '../../components/ui/Skeleton';

interface Bucket {
  key: string;
  label: string;
  bills: number;
  quantity: number;
  discount: number;
  sales: number;
  net_sales: number;
  net_total: number;
}

interface ChartData {
  range: { label: string; from: string; to: string };
  daily: Array<{ date: string; sales: number; net_sales: number; discount: number; gst: number; bills: number }>;
  monthly: Array<{
    month: string;
    sales: number;
    net_sales: number;
    discount: number;
    cgst: number;
    sgst: number;
    igst: number;
    gst_reversed: number;
    credit_notes: number;
  }>;
  growth: Array<{ month: string; net_sales: number; growth_pct: number | null }>;
  by_product: Bucket[];
  by_category: Bucket[];
  by_party: Bucket[];
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthLabel = (ym: string) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(2, 4)}`;
const dayLabel = (ymd: string) => `${Number(ymd.slice(8, 10))} ${MONTHS[Number(ymd.slice(5, 7)) - 1]}`;
const pct = (n: number) => `${n > 0 ? '+' : ''}${n.toFixed(1)}%`;


export function GraphReportsPage() {
  const [filters, setFilters] = useState<ReportFilterState>(DEFAULT_REPORT_FILTERS);
  const query = reportQueryString(filters);
  const { data, isLoading, error, isFetching } = useQuery({
    queryKey: ['report-charts', query],
    enabled: query !== null,
    queryFn: () => apiFetch<ChartData>(`/api/reports/charts?${query}`),
    placeholderData: (prev) => prev,
  });

  const money = (rows: Array<[string, number]>) => rows.map(([l, v]) => [l, fmtRupees(v)]);

  return (
    <div className="space-y-4">
      <PageHeader
        icon={BarChart3}
        title="Graph Reports"
        subtitle={
          data
            ? `${data.range.label} • ${data.range.from} to ${data.range.to}`
            : 'Visual trends for daily sales, monthly GST, top products, and top parties'
        }
      />

      <ReportFilterBar value={filters} onChange={setFilters} />

      {error ? (
        <div className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">
          {error instanceof ApiError ? error.message : 'Unable to load charts'}
        </div>
      ) : isLoading || !data ? (
        query !== null && <CardGridSkeleton count={4} colsClass="grid-cols-1 xl:grid-cols-2" />
      ) : (
        <div className={`grid grid-cols-1 xl:grid-cols-2 gap-4 ${isFetching ? 'opacity-70' : ''}`}>
          <ChartCard
            title="Daily sales"
            subtitle="Total bill amount per day"
            empty={data.daily.every((d) => d.sales === 0)}
            table={{ columns: ['Date', 'Sales', 'Bills'], rows: data.daily.map((d) => [d.date, fmtRupees(d.sales), d.bills]) }}
          >
            {data.daily.length > 1 ? (
              <LineChart data={data.daily.map((d) => ({ label: dayLabel(d.date), value: d.sales }))} />
            ) : (
              <ColumnChart data={data.daily.map((d) => ({ label: dayLabel(d.date), value: d.sales }))} />
            )}
          </ChartCard>

          <ChartCard
            title="Monthly sales"
            subtitle="Last 12 months up to the selected period"
            empty={data.monthly.every((m) => m.sales === 0)}
            table={{ columns: ['Month', 'Sales'], rows: money(data.monthly.map((m) => [monthLabel(m.month), m.sales])) }}
          >
            <ColumnChart data={data.monthly.map((m) => ({ label: monthLabel(m.month), value: m.sales }))} />
          </ChartCard>

          <ChartCard
            title="Top products"
            subtitle="Total amount billed"
            empty={data.by_product.length === 0}
            table={{
              columns: ['Product', 'Total amount', 'Qty (pcs)'],
              rows: data.by_product.map((b) => [b.label, fmtRupees(b.sales), b.quantity]),
            }}
          >
            <RankedBars data={data.by_product.map((b) => ({ label: b.label, value: b.sales, detail: `${b.quantity} pcs • ${b.bills} bills` }))} />
          </ChartCard>

          <ChartCard
            title="Top parties"
            subtitle="Total amount billed"
            empty={data.by_party.length === 0}
            table={{
              columns: ['Party', 'Total amount', 'Total bills'],
              rows: data.by_party.map((b) => [b.label, fmtRupees(b.sales), b.bills]),
            }}
          >
            <RankedBars data={data.by_party.map((b) => ({ label: b.label, value: b.sales, detail: `${b.bills} bills` }))} />
          </ChartCard>

          <ChartCard
            title="Sales by category"
            subtitle="Total amount billed"
            empty={data.by_category.length === 0}
            table={{ columns: ['Category', 'Total amount'], rows: money(data.by_category.map((b) => [b.label, b.sales])) }}
          >
            <RankedBars data={data.by_category.map((b) => ({ label: b.label, value: b.sales, detail: `${b.quantity} pcs` }))} />
          </ChartCard>

          <ChartCard
            title="Sales growth"
            subtitle="Month-over-month change in net sales"
            empty={data.growth.every((g) => g.growth_pct === null)}
            table={{
              columns: ['Month', 'Net sales', 'Growth'],
              rows: data.growth.map((g) => [monthLabel(g.month), fmtRupees(g.net_sales), g.growth_pct === null ? '—' : pct(g.growth_pct)]),
            }}
          >
            <ColumnChart
              data={data.growth.map((g) => ({ label: monthLabel(g.month), value: g.growth_pct ?? 0 }))}
              format={pct}
              axisFormat={(n) => `${Math.round(n)}%`}
            />
          </ChartCard>
        </div>
      )}
    </div>
  );
}
