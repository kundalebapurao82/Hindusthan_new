import { useQuery } from '@tanstack/react-query';
import {
  BarChart3,
  Calendar,
  FileCheck2,
  FilePlus2,
  PackageCheck,
  Receipt,
  Truck,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { MonthlyOrdersBarChart } from '../../components/MonthlyOrdersBarChart';
import { apiFetch } from '../../lib/api';
import { isAdminLike } from '../../lib/constants';
import { usePermission } from '../../lib/permissions';
import { useAuthStore } from '../../stores/authStore';

interface DashboardSummaryResponse {
  toBill: number;
  billed: number;
  dispatchedToday: number;
  monthlyBilled: number;
  monthlyDispatched: number;
  monthlyChart: Array<{
    month: string;
    billed: number;
    dispatched: number;
  }>;
}

export function StaffHomePage() {
  const navigate = useNavigate();
  const role = useAuthStore((s) => s.user?.role) ?? 'WORKER';
  const basePath = isAdminLike(role) ? '/admin' : '/worker';
  const canCreateOrder = usePermission('orders.process');
  const canSeeReports = usePermission('reports.sales');
  const ordersBase = `${basePath}/orders`;

  const summaryQuery = useQuery({
    queryKey: ['dashboard-summary'],
    queryFn: () => apiFetch<DashboardSummaryResponse>('/api/dashboard/summary'),
  });

  const data = summaryQuery.data;
  const queueAndTodayCards = [
    {
      key: 'toBill',
      label: 'Orders to Bill',
      subtitle: 'Saved orders ready for invoice',
      count: data?.toBill ?? 0,
      statusParam: 'TO_BILL',
      icon: Receipt,
      accent: 'border-amber-200 hover:border-amberB2B bg-amber-50/50',
      iconClass: 'bg-amber-100 text-amberB2B',
    },
    {
      key: 'billed',
      label: 'Billed (To Dispatch)',
      subtitle: 'Tax invoice generated, ready to ship',
      count: data?.billed ?? 0,
      statusParam: 'BILLED',
      icon: PackageCheck,
      accent: 'border-violet-200 hover:border-violet-500 bg-violet-50/50',
      iconClass: 'bg-violet-100 text-violet-700',
    },
    {
      key: 'dispatchedToday',
      label: 'Dispatched Today',
      subtitle: 'Shipped today (IST)',
      count: data?.dispatchedToday ?? 0,
      statusParam: 'DISPATCHED',
      icon: Truck,
      accent: 'border-emerald-200 hover:border-emerald-600 bg-emerald-50/50',
      iconClass: 'bg-emerald-100 text-emerald-700',
    },
  ] as const;

  const monthlyChart = (data?.monthlyChart ?? []).map((pt) => ({
    month: pt.month,
    primary: pt.billed,
    secondary: pt.dispatched,
  }));

  return (
    <div className="space-y-5">
      {/* Quick Action Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base sm:text-lg font-bold text-navy">Activity</h2>
          <p className="text-xs text-slate-500">Order queue and today&apos;s work</p>
          {summaryQuery.isFetching && (
            <span className="text-[11px] text-slate-500">Refreshing...</span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canCreateOrder && (
          <button
            type="button"
            onClick={() => navigate(`${basePath}/create-order`)}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 min-h-[42px] rounded-xl bg-amberB2B hover:bg-amberB2B-dark text-white text-xs sm:text-sm font-bold shadow-xs transition-colors cursor-pointer"
          >
            <FilePlus2 className="w-4 h-4 shrink-0" />
            Create Order
          </button>
          )}
          {canSeeReports && (
          <button
            type="button"
            onClick={() => navigate(`${basePath}/reports/sales`)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2.5 min-h-[42px] rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-navy text-xs sm:text-sm font-semibold transition-colors cursor-pointer"
          >
            <BarChart3 className="w-4 h-4 shrink-0 text-amberB2B" />
            Sales Overview
          </button>
          )}
        </div>
      </div>

      {/* Section 1: 3 Clickable Queue Cards */}
      <section className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {queueAndTodayCards.map((card) => {
          const Icon = card.icon;
          return (
            <button
              key={card.key}
              type="button"
              onClick={() => navigate(`${ordersBase}?status=${card.statusParam}`)}
              className={`text-left border rounded-xl p-4 shadow-xs transition-all cursor-pointer flex flex-col justify-between gap-2.5 ${card.accent}`}
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${card.iconClass}`}
                >
                  <Icon className="w-4 h-4" />
                </span>
                <span className="text-3xl font-extrabold text-navy tabular-nums">
                  {summaryQuery.isLoading ? '—' : card.count}
                </span>
              </div>
              <div className="space-y-0.5 min-w-0">
                <div className="text-sm font-bold text-navy leading-snug">{card.label}</div>
                <div className="text-xs text-slate-500 leading-tight truncate">{card.subtitle}</div>
              </div>
            </button>
          );
        })}
      </section>

      {/* Section 2: This Month's Summary (2 Cards) */}
      <section className="space-y-3">
        <h2 className="text-base sm:text-lg font-bold text-navy flex items-center gap-2">
          <Calendar className="w-4 h-4 text-amberB2B" />
          This Month&apos;s Summary
        </h2>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => navigate(`${basePath}/sales`)}
            className="text-left bg-white border border-slate-200 hover:border-navy rounded-xl p-4 sm:p-5 shadow-xs transition-all cursor-pointer flex items-center justify-between gap-3"
          >
            <div className="space-y-1">
              <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Current Calendar Month
              </div>
              <div className="text-sm sm:text-base font-bold text-navy flex items-center gap-2">
                <FileCheck2 className="w-4 h-4 text-navy shrink-0" />
                Total Orders Billed (This Month)
              </div>
            </div>
            <div className="text-3xl font-extrabold text-navy tabular-nums">
              {summaryQuery.isLoading ? '—' : (data?.monthlyBilled ?? 0)}
            </div>
          </button>

          <button
            type="button"
            onClick={() => navigate(`${ordersBase}?status=DISPATCHED`)}
            className="text-left bg-white border border-emerald-200 hover:border-emerald-600 rounded-xl p-4 sm:p-5 shadow-xs transition-all cursor-pointer flex items-center justify-between gap-3"
          >
            <div className="space-y-1">
              <div className="text-xs font-semibold uppercase tracking-wider text-emerald-700">
                Current Calendar Month
              </div>
              <div className="text-sm sm:text-base font-bold text-navy flex items-center gap-2">
                <Truck className="w-4 h-4 text-emerald-600 shrink-0" />
                Total Orders Dispatched (This Month)
              </div>
            </div>
            <div className="text-3xl font-extrabold text-emerald-700 tabular-nums">
              {summaryQuery.isLoading ? '—' : (data?.monthlyDispatched ?? 0)}
            </div>
          </button>
        </div>
      </section>

      {/* Section 3: Monthly Orders Bar Graph (Billed vs. Dispatched) */}
      <MonthlyOrdersBarChart
        title="Monthly Orders (Billed vs. Dispatched)"
        data={monthlyChart}
        primaryLabel="Billed"
        secondaryLabel="Dispatched"
        isLoading={summaryQuery.isLoading}
      />
    </div>
  );
}
