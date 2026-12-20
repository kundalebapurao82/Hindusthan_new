import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  BarChart3,
  Building2,
  Calendar,
  CheckCircle2,
  Circle,
  FileCheck2,
  FilePlus2,
  Home,
  PackageCheck,
  Receipt,
  Sparkles,
  Truck,
  X,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { MonthlyOrdersBarChart } from '../../components/MonthlyOrdersBarChart';
import { PageHeader } from '../../components/ui/PageHeader';
import { CardGridSkeleton } from '../../components/ui/Skeleton';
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
  setupCounts?: {
    products: number;
    parties: number;
  };
  monthlyChart: Array<{
    month: string;
    billed: number;
    dispatched: number;
  }>;
}

export function StaffHomePage() {
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const role = user?.role ?? 'WORKER';
  const basePath = isAdminLike(role) ? '/admin' : '/worker';
  const canCreateOrder = usePermission('orders.process');
  const canSeeReports = usePermission('reports.sales');
  const canSetupShop = isAdminLike(role);
  const ordersBase = `${basePath}/orders`;
  const firmName = user?.shop_settings?.firm_name || user?.tenant?.shop_name || '';

  const [checklistDismissed, setChecklistDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(`setup_checklist_dismissed_${user?.tenant_id ?? 'shop'}`) === '1';
    } catch {
      return false;
    }
  });

  const dismissChecklist = () => {
    setChecklistDismissed(true);
    try {
      localStorage.setItem(`setup_checklist_dismissed_${user?.tenant_id ?? 'shop'}`, '1');
    } catch {
      // Ignore storage failures
    }
  };

  const summaryQuery = useQuery({
    queryKey: ['dashboard-summary'],
    queryFn: () => apiFetch<DashboardSummaryResponse>('/api/dashboard/summary'),
  });

  const data = summaryQuery.data;
  const needsSetup =
    canSetupShop &&
    !checklistDismissed &&
    data?.setupCounts &&
    (data.setupCounts.products === 0 || data.setupCounts.parties === 0);

  const hasGstin = Boolean(user?.shop_settings?.gstin?.trim());
  const hasProducts = (data?.setupCounts?.products ?? 0) > 0;
  const hasParties = (data?.setupCounts?.parties ?? 0) > 0;

  const queueAndTodayCards = [
    {
      key: 'toBill',
      label: 'Orders to Bill',
      subtitle: 'Saved orders ready for invoice',
      count: data?.toBill ?? 0,
      statusParam: 'TO_BILL',
      icon: Receipt,
      accent: 'border-amber-200 hover:border-[#C2410C] bg-amber-50/50',
      iconClass: 'bg-amber-100 text-[#C2410C]',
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
      <PageHeader
        icon={Home}
        title={firmName ? `Welcome, ${firmName}` : 'Counter Home'}
        subtitle={
          summaryQuery.isFetching
            ? 'Refreshing live order queue...'
            : "Order queue and today's wholesale work"
        }
        actions={
          <>
            {canCreateOrder && (
              <button
                type="button"
                onClick={() => navigate(`${basePath}/create-order`)}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#C2410C] hover:bg-[#9A3412] text-white text-xs sm:text-sm font-semibold shadow-xs transition-colors cursor-pointer"
              >
                <FilePlus2 className="w-4 h-4 shrink-0" />
                + Create Order
              </button>
            )}
            {canSeeReports && (
              <button
                type="button"
                onClick={() => navigate(`${basePath}/reports/sales`)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs sm:text-sm font-semibold transition-colors cursor-pointer"
              >
                <BarChart3 className="w-4 h-4 shrink-0 text-[#1E3A5F]" />
                Sales Overview
              </button>
            )}
          </>
        }
      />

      {/* Dismissible New Shop Setup Checklist */}
      {needsSetup && (
        <section className="rounded-2xl border border-indigo-200/80 bg-white p-4 sm:p-5 shadow-xs space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span className="h-9 w-9 rounded-xl bg-orange-50 text-[#C2410C] flex items-center justify-center shrink-0">
                <Sparkles className="h-4 w-4" />
              </span>
              <div>
                <h2 className="font-display text-sm sm:text-base font-bold text-slate-900">
                  New Shop Setup Checklist
                </h2>
                <p className="text-xs text-slate-500">
                  Complete these 3 quick steps to start generating GST wholesale bills.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={dismissChecklist}
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
              aria-label="Dismiss setup checklist"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <button
              type="button"
              onClick={() => navigate('/admin/settings')}
              className="text-left rounded-xl border border-slate-200 hover:border-[#1E3A5F] bg-slate-50/70 hover:bg-white p-3.5 transition-all flex items-start gap-2.5"
            >
              {hasGstin ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
              ) : (
                <Circle className="h-4 w-4 text-slate-400 shrink-0 mt-0.5" />
              )}
              <div>
                <p className="text-xs font-bold text-slate-900">1. Set Shop GSTIN &amp; UPI</p>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Configure invoice prefix, address, and UPI QR code.
                </p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => navigate('/admin/inventory')}
              className="text-left rounded-xl border border-slate-200 hover:border-[#1E3A5F] bg-slate-50/70 hover:bg-white p-3.5 transition-all flex items-start gap-2.5"
            >
              {hasProducts ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
              ) : (
                <Circle className="h-4 w-4 text-slate-400 shrink-0 mt-0.5" />
              )}
              <div>
                <p className="text-xs font-bold text-slate-900">2. Add Garment Brands &amp; Stock</p>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Add companies, styles, sizes, colors, and pack counts.
                </p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => navigate(hasParties ? `${basePath}/create-order` : '/admin/accounts')}
              className="text-left rounded-xl border border-slate-200 hover:border-[#1E3A5F] bg-slate-50/70 hover:bg-white p-3.5 transition-all flex items-start gap-2.5"
            >
              {hasParties ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
              ) : (
                <Building2 className="h-4 w-4 text-slate-400 shrink-0 mt-0.5" />
              )}
              <div>
                <p className="text-xs font-bold text-slate-900">3. Add Party &amp; Create First Bill</p>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Save retailer firms with GSTIN and create your first order.
                </p>
              </div>
            </button>
          </div>
        </section>
      )}

      {/* Section 1: 3 Clickable Queue Cards */}
      {summaryQuery.isLoading ? (
        <CardGridSkeleton count={3} colsClass="grid-cols-1 sm:grid-cols-3" />
      ) : (
        <section className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
          {queueAndTodayCards.map((card) => {
            const Icon = card.icon;
            return (
              <button
                key={card.key}
                type="button"
                onClick={() => navigate(`${ordersBase}?status=${card.statusParam}`)}
                className={`text-left border rounded-2xl p-4 shadow-xs transition-all cursor-pointer flex flex-col justify-between gap-2.5 ${card.accent}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${card.iconClass}`}
                  >
                    <Icon className="w-4 h-4" />
                  </span>
                  <span className="font-display text-3xl font-extrabold text-slate-900 tabular-nums">
                    {card.count}
                  </span>
                </div>
                <div className="space-y-0.5 min-w-0">
                  <div className="text-sm font-bold text-slate-900 leading-snug">{card.label}</div>
                  <div className="text-xs text-slate-500 leading-tight truncate">{card.subtitle}</div>
                </div>
              </button>
            );
          })}
        </section>
      )}

      {/* Section 2: This Month's Summary (2 Cards) */}
      <section className="space-y-3">
        <h2 className="font-display text-base sm:text-lg font-bold text-slate-900 flex items-center gap-2">
          <Calendar className="w-4 h-4 text-[#C2410C]" />
          This Month&apos;s Summary
        </h2>

        {summaryQuery.isLoading ? (
          <CardGridSkeleton count={2} colsClass="grid-cols-1 sm:grid-cols-2" />
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <button
              type="button"
              onClick={() => navigate(`${basePath}/sales`)}
              className="text-left bg-white border border-slate-200/80 hover:border-[#1E3A5F] rounded-2xl p-4 sm:p-5 shadow-xs transition-all cursor-pointer flex items-center justify-between gap-3"
            >
              <div className="space-y-1">
                <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Current Calendar Month
                </div>
                <div className="text-sm sm:text-base font-bold text-slate-900 flex items-center gap-2">
                  <FileCheck2 className="w-4 h-4 text-[#1E3A5F] shrink-0" />
                  Total Orders Billed (This Month)
                </div>
              </div>
              <div className="font-display text-3xl font-extrabold text-[#1E3A5F] tabular-nums">
                {data?.monthlyBilled ?? 0}
              </div>
            </button>

            <button
              type="button"
              onClick={() => navigate(`${ordersBase}?status=DISPATCHED`)}
              className="text-left bg-white border border-emerald-200 hover:border-emerald-600 rounded-2xl p-4 sm:p-5 shadow-xs transition-all cursor-pointer flex items-center justify-between gap-3"
            >
              <div className="space-y-1">
                <div className="text-xs font-semibold uppercase tracking-wider text-emerald-700">
                  Current Calendar Month
                </div>
                <div className="text-sm sm:text-base font-bold text-slate-900 flex items-center gap-2">
                  <Truck className="w-4 h-4 text-emerald-600 shrink-0" />
                  Total Orders Dispatched (This Month)
                </div>
              </div>
              <div className="font-display text-3xl font-extrabold text-emerald-700 tabular-nums">
                {data?.monthlyDispatched ?? 0}
              </div>
            </button>
          </div>
        )}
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
