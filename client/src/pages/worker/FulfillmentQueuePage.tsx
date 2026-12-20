import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, ClipboardCheck, FilePlus2, Search } from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { apiFetch } from '../../lib/api';
import { isAdminLike } from '../../lib/constants';
import { ImageGalleryModal } from '../../components/ImageGalleryModal';
import {
  MasterPendingPanel,
} from '../../components/MasterPendingPanel';
import { OrderDetailModal } from '../../components/OrderDetailModal';
import { PageHeader } from '../../components/ui/PageHeader';
import { useAuthStore } from '../../stores/authStore';
import {
  formatIstDateTime,
  getOrderStatusBadge,
  getOrderStatusLabel,
  type OrderStatus,
} from '../../utils/orderStatus';

interface FulfillmentOrderSummary {
  id: string;
  order_number: string;
  order_type: 'FRESH' | 'ADDITIONAL';
  status: OrderStatus;
  created_at: string;
  billed_at?: string | null;
  dispatched_at: string | null;
  party: {
    id: string;
    firm_name: string;
    owner_name: string;
    state: string;
    gstin: string;
  };
  total_items: number;
  total_packs: number;
  sales_invoice: {
    id: string;
    invoice_no: string;
    grand_total: number;
  } | null;
}

const FILTER_OPTIONS: Array<{ key: string; label: string }> = [
  { key: 'TO_BILL', label: 'To Bill' },
  { key: 'BILLED', label: 'Billed (To Dispatch)' },
  { key: 'DISPATCHED', label: 'Dispatched' },
  { key: 'ALL', label: 'All Orders' },
  { key: 'PENDING_QUEUE', label: 'Master Pending' },
];

const VALID_FILTER_KEYS = new Set(FILTER_OPTIONS.map((o) => o.key));

export function FulfillmentQueuePage() {
  const viewerRole = useAuthStore((s) => s.user?.role) ?? 'WORKER';
  const navigate = useNavigate();
  const basePath = isAdminLike(viewerRole) ? '/admin' : '/worker';
  const [searchParams, setSearchParams] = useSearchParams();
  const urlStatus = searchParams.get('status');
  const initialStatus = urlStatus && VALID_FILTER_KEYS.has(urlStatus) ? urlStatus : 'TO_BILL';
  const [statusFilter, setStatusFilter] = useState<string>(initialStatus);

  useEffect(() => {
    const nextStatus =
      urlStatus && VALID_FILTER_KEYS.has(urlStatus) ? urlStatus : 'TO_BILL';
    setStatusFilter(nextStatus);
  }, [urlStatus]);

  const [search, setSearch] = useState('');
  const openOrderId = searchParams.get('open');
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(openOrderId);

  useEffect(() => {
    if (openOrderId) {
      setSelectedOrderId(openOrderId);
    }
  }, [openOrderId]);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);
  const [galleryState, setGalleryState] = useState<{
    images: string[];
    title: string;
    subtitle: string;
  } | null>(null);

  const ordersQuery = useQuery({
    queryKey: ['fulfillment-orders', statusFilter, search.trim()],
    enabled: statusFilter !== 'PENDING_QUEUE',
    queryFn: () => {
      const params = new URLSearchParams();
      if (statusFilter !== 'ALL' && statusFilter !== 'PENDING_QUEUE') {
        params.set('status', statusFilter);
      }
      if (search.trim()) {
        params.set('search', search.trim());
      }
      const qs = params.toString();
      return apiFetch<{ orders: FulfillmentOrderSummary[] }>(
        `/api/fulfillment/orders${qs ? `?${qs}` : ''}`
      );
    },
  });

  const pendingCountQuery = useQuery({
    queryKey: ['pending-items-count'],
    queryFn: () => apiFetch<{ count: number }>('/api/pending-items/count'),
  });

  const allOrdersCountQuery = useQuery({
    queryKey: ['fulfillment-orders', 'ALL', ''],
    queryFn: () => apiFetch<{ orders: FulfillmentOrderSummary[] }>('/api/fulfillment/orders'),
    staleTime: 15_000,
  });

  const pendingBadgeCount = pendingCountQuery.data?.count ?? 0;
  const allOrders = allOrdersCountQuery.data?.orders;
  const countsByStatus: Record<string, number | undefined> = {
    TO_BILL: allOrders?.filter((o) => o.status === 'TO_BILL').length,
    BILLED: allOrders?.filter((o) => o.status === 'BILLED').length,
    DISPATCHED: allOrders?.filter((o) => o.status === 'DISPATCHED').length,
    ALL: allOrders?.length,
    PENDING_QUEUE: pendingBadgeCount,
  };

  return (
    <div className="space-y-4">
      <PageHeader
        icon={ClipboardCheck}
        title="Orders & Pending"
        subtitle="Bill saved orders, dispatch packed parcels, and clear pending shortfalls"
        actions={
          <button
            type="button"
            onClick={() => navigate(`${basePath}/create-order`)}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#C2410C] hover:bg-[#9A3412] text-white text-xs sm:text-sm font-semibold shadow-xs transition-colors shrink-0 cursor-pointer"
          >
            <FilePlus2 className="w-4 h-4" />
            + Create Order
          </button>
        }
      />

      <section className="bg-white border border-slate-200/80 rounded-2xl p-3.5 sm:p-4 shadow-xs space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          {FILTER_OPTIONS.map((opt) => {
            const active = statusFilter === opt.key;
            const count = countsByStatus[opt.key];
            return (
              <button
                key={opt.key}
                type="button"
                onClick={() => {
                  setFeedback(null);
                  setStatusFilter(opt.key);
                  setSearchParams({ status: opt.key });
                }}
                className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#1E3A5F] text-white shadow-xs'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200/70'
                }`}
              >
                <span>{opt.label}</span>
                {count !== undefined ? (
                  <span
                    className={`px-1.5 py-0.5 rounded-full text-[11px] font-bold tabular-nums ${
                      active ? 'bg-white/20 text-white' : 'bg-white text-slate-700'
                    }`}
                  >
                    {count}
                  </span>
                ) : (
                  <span className="h-4 w-5 rounded-full bg-slate-200 animate-pulse" />
                )}
              </button>
            );
          })}
        </div>

        {statusFilter !== 'PENDING_QUEUE' && (
          <div className="relative w-full">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search by Order No. or Party Firm Name..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full h-10 pl-9 pr-3 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]/20 focus:border-[#1E3A5F]"
            />
          </div>
        )}
      </section>

      {feedback && (
        <div
          className={`rounded-xl px-4 py-3 text-sm border ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          {feedback.msg}
        </div>
      )}

      {statusFilter === 'PENDING_QUEUE' ? (
        <MasterPendingPanel
          onSelectOrder={(orderId) => {
            setFeedback(null);
            setSelectedOrderId(orderId);
          }}
          onOpenGallery={(gallery) => setGalleryState(gallery)}
        />
      ) : ordersQuery.isLoading ? (
        <div className="space-y-2.5">
          {[1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className="bg-white border border-slate-200/80 rounded-2xl p-4 shadow-xs space-y-2.5"
            >
              <div className="flex items-center gap-2">
                <div className="h-4 w-32 rounded bg-slate-200 animate-pulse" />
                <div className="h-4 w-16 rounded-full bg-slate-100 animate-pulse" />
              </div>
              <div className="h-3.5 w-48 rounded bg-slate-100 animate-pulse" />
              <div className="h-3 w-40 rounded bg-slate-100 animate-pulse" />
            </div>
          ))}
        </div>
      ) : !ordersQuery.data?.orders.length ? (
        <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
          No orders found in this view.
        </div>
      ) : (
        <div className="space-y-2.5">
          {ordersQuery.data.orders.map((order) => (
            <button
              key={order.id}
              type="button"
              onClick={() => {
                setFeedback(null);
                setSelectedOrderId(order.id);
              }}
              className="w-full text-left bg-white border border-slate-200 hover:border-navy/40 hover:bg-slate-50/80 active:bg-slate-100 rounded-xl px-4 py-3.5 shadow-2xs transition-colors flex items-center justify-between gap-3 cursor-pointer"
            >
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono font-bold text-sm sm:text-base text-navy">
                    {order.order_number}
                  </span>
                  <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px] font-bold uppercase">
                    {order.order_type}
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[11px] font-bold border ${getOrderStatusBadge(
                      order.status,
                      viewerRole
                    )}`}
                  >
                    {getOrderStatusLabel(order.status, viewerRole)}
                  </span>
                </div>

                <div className="text-xs sm:text-sm font-semibold text-slate-800 truncate">
                  {order.party.firm_name}
                  {order.party.state ? (
                    <span className="font-normal text-slate-500"> • {order.party.state}</span>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
                  <span>{formatIstDateTime(order.created_at)}</span>
                  <span className="font-semibold text-navy">
                    {order.total_items} Item{order.total_items === 1 ? '' : 's'} •{' '}
                    {order.total_packs} Pack{order.total_packs === 1 ? '' : 's'}
                  </span>
                  {order.sales_invoice && (
                    <span className="font-bold text-emerald-700">
                      ₹
                      {order.sales_invoice.grand_total.toLocaleString('en-IN', {
                        minimumFractionDigits: 2,
                      })}
                    </span>
                  )}
                </div>
              </div>

              <ChevronRight className="w-5 h-5 text-slate-400 shrink-0" />
            </button>
          ))}
        </div>
      )}

      <OrderDetailModal
        orderId={selectedOrderId}
        viewerRole={viewerRole}
        onClose={() => setSelectedOrderId(null)}
        onActionSuccess={(msg) => setFeedback({ type: 'ok', msg })}
      />

      <ImageGalleryModal
        isOpen={Boolean(galleryState)}
        images={galleryState?.images ?? []}
        title={galleryState?.title ?? ''}
        subtitle={galleryState?.subtitle}
        onClose={() => setGalleryState(null)}
      />
    </div>
  );
}
