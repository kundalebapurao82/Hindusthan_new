import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import {
  Boxes,
  Clock,
  Layers,
  RotateCcw,
  Search,
  Store,
  Trash2,
} from 'lucide-react';
import { ApiError, apiFetch } from '../lib/api';
import type { OrderStatus } from '../utils/orderStatus';
import { ProductThumbnail } from './ImageGalleryModal';
import { CustomSelect } from './ui/CustomSelect';

export interface MasterPendingItemDto {
  id: string;
  unfulfilledPacks: number;
  createdAt: string;
  order: {
    id: string;
    orderCode: string;
    status: OrderStatus;
  };
  party: {
    id: string;
    firmName: string;
    ownerName: string;
    mobile: string;
  };
  variant: {
    id: string;
    color: string;
    size: string;
    stockPacks: number;
    product: {
      id: string;
      name: string;
      piecesPerPack: number;
      imageUrls: string[];
      company: {
        id: string;
        name: string;
      };
    };
  };
}

export interface MasterPendingResponse {
  items: MasterPendingItemDto[];
  filters: {
    parties: Array<{ id: string; firmName: string; ownerName: string }>;
    products: Array<{ id: string; name: string; companyName: string }>;
    sizes: string[];
  };
  summary: {
    totalPendingPacks: number;
    totalParties: number;
    totalProducts: number;
    totalActiveParties: number;
    totalActiveProducts: number;
    totalActivePacks: number;
  };
}

interface MasterPendingPanelProps {
  onSelectOrder: (orderId: string) => void;
  onOpenGallery: (gallery: {
    images: string[];
    title: string;
    subtitle: string;
  }) => void;
}

type PendingTab = 'parties' | 'products';

export function MasterPendingPanel({
  onSelectOrder,
  onOpenGallery,
}: MasterPendingPanelProps) {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const urlTab = searchParams.get('tab');
  const [activeTab, setActiveTab] = useState<PendingTab>(
    urlTab === 'products' ? 'products' : 'parties'
  );

  useEffect(() => {
    setActiveTab(urlTab === 'products' ? 'products' : 'parties');
  }, [urlTab]);
  const [search, setSearch] = useState('');
  const [partyId, setPartyId] = useState('');
  const [productId, setProductId] = useState('');
  const [size, setSize] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);

  const queryParams = useMemo(() => {
    const params = new URLSearchParams();
    if (activeTab === 'products' && partyId) params.set('partyId', partyId);
    if (activeTab === 'parties' && productId) params.set('productId', productId);
    if (size) params.set('size', size);
    if (search.trim()) params.set('search', search.trim());
    const qs = params.toString();
    return qs ? `?${qs}` : '';
  }, [activeTab, partyId, productId, size, search]);

  const pendingQuery = useQuery({
    queryKey: ['master-pending', queryParams],
    queryFn: () => apiFetch<MasterPendingResponse>(`/api/pending-items${queryParams}`),
  });

  const invalidatePending = () => {
    void queryClient.invalidateQueries({ queryKey: ['master-pending'] });
    void queryClient.invalidateQueries({ queryKey: ['fulfillment-pending'] });
    void queryClient.invalidateQueries({ queryKey: ['fulfillment-orders'] });
  };

  const deleteItemMutation = useMutation({
    mutationFn: (id: string) =>
      apiFetch<{ message: string }>(`/api/pending-items/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setFeedback({ type: 'ok', msg: 'Pending item deleted from queue.' });
      invalidatePending();
    },
    onError: (err) => {
      setFeedback({
        type: 'err',
        msg: err instanceof ApiError ? err.message : 'Failed to delete pending item',
      });
    },
  });

  const deletePartyMutation = useMutation({
    mutationFn: (targetPartyId: string) => {
      const scope = new URLSearchParams();
      if (productId) scope.set('productId', productId);
      if (size) scope.set('size', size);
      const qs = scope.toString();
      return apiFetch<{ deletedCount: number; clearedPacks: number }>(
        `/api/pending-items/party/${targetPartyId}${qs ? `?${qs}` : ''}`,
        { method: 'DELETE' }
      );
    },
    onSuccess: (res) => {
      setFeedback({
        type: 'ok',
        msg: `Cleared ${res.clearedPacks} pending pack(s) across ${res.deletedCount} item(s) for party.`,
      });
      invalidatePending();
    },
    onError: (err) => {
      setFeedback({
        type: 'err',
        msg: err instanceof ApiError ? err.message : 'Failed to clear party pending items',
      });
    },
  });

  const deleteProductMutation = useMutation({
    mutationFn: (targetProductId: string) => {
      const scope = new URLSearchParams();
      if (partyId) scope.set('partyId', partyId);
      if (size) scope.set('size', size);
      const qs = scope.toString();
      return apiFetch<{ deletedCount: number; clearedPacks: number }>(
        `/api/pending-items/product/${targetProductId}${qs ? `?${qs}` : ''}`,
        { method: 'DELETE' }
      );
    },
    onSuccess: (res) => {
      setFeedback({
        type: 'ok',
        msg: `Cleared ${res.clearedPacks} pending pack(s) across ${res.deletedCount} item(s) for product.`,
      });
      invalidatePending();
    },
    onError: (err) => {
      setFeedback({
        type: 'err',
        msg: err instanceof ApiError ? err.message : 'Failed to clear product pending items',
      });
    },
  });

  const items = pendingQuery.data?.items ?? [];
  const filterOptions = pendingQuery.data?.filters ?? {
    parties: [],
    products: [],
    sizes: [],
  };
  const summary = pendingQuery.data?.summary ?? {
    totalPendingPacks: 0,
    totalParties: 0,
    totalProducts: 0,
    totalActiveParties: 0,
    totalActiveProducts: 0,
    totalActivePacks: 0,
  };

  const hasActiveFilter = Boolean(
    search.trim() ||
      size ||
      (activeTab === 'parties' ? productId : partyId)
  );

  const clearFilters = () => {
    setSearch('');
    setPartyId('');
    setProductId('');
    setSize('');
  };

  const switchTab = (next: PendingTab) => {
    if (next === activeTab) return;
    setActiveTab(next);
    setSearch('');
    setPartyId('');
    setProductId('');
    setSize('');
    setFeedback(null);
    const params = new URLSearchParams(searchParams);
    params.set('tab', next);
    setSearchParams(params);
  };

  const partyGroups = useMemo(() => {
    const map = new Map<
      string,
      {
        party: MasterPendingItemDto['party'];
        totalPacks: number;
        items: MasterPendingItemDto[];
      }
    >();
    for (const item of items) {
      const existing = map.get(item.party.id) ?? {
        party: item.party,
        totalPacks: 0,
        items: [],
      };
      existing.totalPacks += item.unfulfilledPacks;
      existing.items.push(item);
      map.set(item.party.id, existing);
    }
    return Array.from(map.values()).sort((a, b) =>
      a.party.firmName.localeCompare(b.party.firmName)
    );
  }, [items]);

  const productGroups = useMemo(() => {
    const map = new Map<
      string,
      {
        product: MasterPendingItemDto['variant']['product'];
        totalPacks: number;
        sizeTotals: Map<string, number>;
        items: MasterPendingItemDto[];
      }
    >();
    for (const item of items) {
      const prod = item.variant.product;
      const existing = map.get(prod.id) ?? {
        product: prod,
        totalPacks: 0,
        sizeTotals: new Map<string, number>(),
        items: [],
      };
      existing.totalPacks += item.unfulfilledPacks;
      existing.sizeTotals.set(
        item.variant.size,
        (existing.sizeTotals.get(item.variant.size) ?? 0) + item.unfulfilledPacks
      );
      existing.items.push(item);
      map.set(prod.id, existing);
    }
    return Array.from(map.values()).sort((a, b) => {
      const compCmp = a.product.company.name.localeCompare(b.product.company.name);
      return compCmp !== 0 ? compCmp : a.product.name.localeCompare(b.product.name);
    });
  }, [items]);

  const openThumbGallery = (item: MasterPendingItemDto) => {
    const urls = item.variant.product.imageUrls ?? [];
    if (urls.length === 0) return;
    onOpenGallery({
      images: urls,
      title: `${item.variant.product.company.name} — ${item.variant.product.name}`,
      subtitle: `${item.variant.color} / ${item.variant.size} • Pack of ${item.variant.product.piecesPerPack} pcs`,
    });
  };

  return (
    <section className="bg-white border border-slate-200 rounded-xl shadow-sm p-3.5 sm:p-5 space-y-4">
      {/* Header & Summary Strip */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 pb-3 border-b border-slate-200">
        <div className="space-y-1.5 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base sm:text-lg font-bold text-navy flex items-center gap-2">
              <Clock className="w-5 h-5 text-amberB2B shrink-0" />
              Master Pending
            </h2>
            <span className="inline-flex flex-wrap items-center gap-1 px-2.5 py-1 rounded-full bg-amber-50 border border-amber-200 text-amberB2B text-[11px] font-bold">
              <span>{summary.totalPendingPacks} Total Pending Packs</span>
              <span>•</span>
              <span>
                {summary.totalParties} Part{summary.totalParties === 1 ? 'y' : 'ies'}
              </span>
              <span>•</span>
              <span>
                {summary.totalProducts} Product{summary.totalProducts === 1 ? '' : 's'}
              </span>
            </span>
          </div>
        </div>

        {/* 2-Button Segmented Toggle */}
        <div className="grid grid-cols-2 sm:inline-flex bg-slate-100 p-1 rounded-xl border border-slate-200 shrink-0">
          <button
            type="button"
            onClick={() => switchTab('parties')}
            className={`inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold transition-colors ${
              activeTab === 'parties'
                ? 'bg-navy text-white shadow-xs'
                : 'text-slate-600 hover:text-navy'
            }`}
          >
            <Store className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">Pending by Parties</span>
          </button>
          <button
            type="button"
            onClick={() => switchTab('products')}
            className={`inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold transition-colors ${
              activeTab === 'products'
                ? 'bg-navy text-white shadow-xs'
                : 'text-slate-600 hover:text-navy'
            }`}
          >
            <Boxes className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">Pending by Products</span>
          </button>
        </div>
      </div>

      {/* Tab-Specific Filter Bar (Mobile-First, Zero Overflow) */}
      <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2.5 items-center">
          <div className="relative lg:col-span-5">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder={
                activeTab === 'parties'
                  ? 'Search party, owner, product, or order...'
                  : 'Search product, company, or order...'
              }
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full min-h-[40px] pl-9 pr-3 py-2 text-xs sm:text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-navy"
            />
          </div>

          <div className="lg:col-span-4">
            {activeTab === 'parties' ? (
              <CustomSelect
                ariaLabel="Filter by product"
                label="Filter by Product"
                value={productId}
                onChange={setProductId}
                options={[
                  { value: '', label: 'All Products' },
                  ...filterOptions.products.map((p) => ({
                    value: p.id,
                    label: `${p.companyName} — ${p.name}`,
                  })),
                ]}
              />
            ) : (
              <CustomSelect
                ariaLabel="Filter by party"
                label="Filter by Party"
                value={partyId}
                onChange={setPartyId}
                options={[
                  { value: '', label: 'All Parties' },
                  ...filterOptions.parties.map((r) => ({
                    value: r.id,
                    label: `${r.firmName}${r.ownerName ? ` (${r.ownerName})` : ''}`,
                  })),
                ]}
              />
            )}
          </div>

          <div className={hasActiveFilter ? 'lg:col-span-2' : 'lg:col-span-3'}>
            <CustomSelect
              ariaLabel="Filter by size"
              label="Filter by Size"
              value={size}
              onChange={setSize}
              options={[
                { value: '', label: 'All Sizes' },
                ...filterOptions.sizes.map((sz) => ({ value: sz, label: sz })),
              ]}
            />
          </div>

          {hasActiveFilter && (
            <div className="lg:col-span-1">
              <button
                type="button"
                onClick={clearFilters}
                className="w-full min-h-[40px] inline-flex items-center justify-center gap-1 px-2.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-navy"
                title="Clear filters"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span className="lg:hidden">Clear Filters</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {feedback && (
        <div
          className={`rounded-lg px-3.5 py-2.5 text-xs sm:text-sm border ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          {feedback.msg}
        </div>
      )}

      {pendingQuery.isLoading ? (
        <div className="py-10 text-center text-sm text-slate-500">
          Loading pending queue...
        </div>
      ) : items.length === 0 ? (
        <div className="py-10 text-center space-y-1.5 border border-dashed border-slate-300 rounded-xl bg-slate-50">
          <Layers className="w-7 h-7 text-slate-400 mx-auto" />
          <div className="text-sm font-semibold text-navy">
            {hasActiveFilter
              ? 'No pending items match your filters.'
              : 'No pending items in the queue.'}
          </div>
          {hasActiveFilter && (
            <button
              type="button"
              onClick={clearFilters}
              className="text-xs font-semibold text-amberB2B hover:underline"
            >
              Clear Filters
            </button>
          )}
        </div>
      ) : activeTab === 'parties' ? (
        /* TAB 1: PENDING BY PARTIES */
        <div className="space-y-4">
          {partyGroups.map((group) => (
            <div
              key={group.party.id}
              className="border border-slate-200 rounded-xl overflow-hidden bg-white"
            >
              {/* Party Group Header */}
              <div className="bg-slate-50 px-3.5 sm:px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-bold text-navy text-sm sm:text-base truncate">
                      {group.party.firmName}
                    </h3>
                    <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amberB2B text-[11px] font-bold">
                      {group.totalPacks} pkts pending
                    </span>
                  </div>
                  {group.party.ownerName && (
                    <div className="text-xs text-slate-600 mt-0.5 truncate">
                      Owner: {group.party.ownerName}
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  disabled={deletePartyMutation.isPending}
                  onClick={() => {
                    if (
                      window.confirm(
                        `Delete all ${group.totalPacks} pending pack(s) for ${group.party.firmName}?`
                      )
                    ) {
                      deletePartyMutation.mutate(group.party.id);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 text-xs font-semibold shrink-0 disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Delete All
                </button>
              </div>

              {/* Mobile Stacked Cards (< md) */}
              <div className="md:hidden divide-y divide-slate-200">
                {group.items.map((item) => (
                  <div key={item.id} className="p-3 space-y-2 text-xs">
                    <div className="flex items-start gap-2.5">
                      <ProductThumbnail
                        images={item.variant.product.imageUrls}
                        alt={item.variant.product.name}
                        size="xs"
                        onClick={() => openThumbGallery(item)}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="text-[10px] font-bold uppercase tracking-wider text-amberB2B truncate">
                          {item.variant.product.company.name}
                        </div>
                        <div className="font-bold text-navy leading-snug">
                          {item.variant.product.name}
                        </div>
                        <div className="text-[11px] text-slate-600">
                          {item.variant.color} / {item.variant.size}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 rounded-lg px-2.5 py-2">
                      <button
                        type="button"
                        onClick={() => onSelectOrder(item.order.id)}
                        className="font-mono font-bold text-navy hover:text-amberB2B hover:underline text-[11px]"
                      >
                        {item.order.orderCode}
                      </button>
                      <div className="flex items-center gap-3 text-[11px]">
                        <span>
                          Pending:{' '}
                          <strong className="text-amberB2B">
                            {item.unfulfilledPacks} pkts
                          </strong>
                        </span>
                        <span className="text-slate-600">
                          Stock: <strong>{item.variant.stockPacks} pkts</strong>
                        </span>
                      </div>
                    </div>

                    <div className="flex justify-end">
                      <button
                        type="button"
                        disabled={deleteItemMutation.isPending}
                        onClick={() => {
                          if (window.confirm('Delete this pending item from the queue?')) {
                            deleteItemMutation.mutate(item.id);
                          }
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 text-xs font-semibold"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Delete
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Desktop Table (>= md) */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-xs sm:text-sm">
                  <thead className="bg-slate-100/70 text-slate-700 text-xs">
                    <tr>
                      <th className="text-left px-4 py-2">Product</th>
                      <th className="text-left px-3 py-2">Order Ref</th>
                      <th className="text-right px-3 py-2">Pending Packs</th>
                      <th className="text-right px-3 py-2">Live Stock</th>
                      <th className="text-right px-4 py-2">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {group.items.map((item) => (
                      <tr key={item.id} className="hover:bg-slate-50">
                        <td className="px-4 py-2.5">
                          <div className="flex items-center gap-2.5">
                            <ProductThumbnail
                              images={item.variant.product.imageUrls}
                              alt={item.variant.product.name}
                              size="xs"
                              onClick={() => openThumbGallery(item)}
                            />
                            <div>
                              <span className="font-semibold text-navy">
                                {item.variant.product.company.name} — {item.variant.product.name}
                              </span>{' '}
                              <span className="text-slate-600">
                                ({item.variant.color} / {item.variant.size})
                              </span>
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          <button
                            type="button"
                            onClick={() => onSelectOrder(item.order.id)}
                            className="font-mono text-xs font-bold text-navy hover:text-amberB2B hover:underline"
                          >
                            {item.order.orderCode}
                          </button>
                        </td>
                        <td className="px-3 py-2.5 text-right font-bold text-amberB2B tabular-nums">
                          {item.unfulfilledPacks} pkts
                        </td>
                        <td className="px-3 py-2.5 text-right font-semibold text-slate-700 tabular-nums">
                          {item.variant.stockPacks} pkts
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <button
                            type="button"
                            disabled={deleteItemMutation.isPending}
                            onClick={() => {
                              if (window.confirm('Delete this pending item from the queue?')) {
                                deleteItemMutation.mutate(item.id);
                              }
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 text-xs font-semibold"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            Delete
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      ) : (
        /* TAB 2: PENDING BY PRODUCTS */
        <div className="space-y-4">
          {productGroups.map((group) => {
            const sizeEntries = Array.from(group.sizeTotals.entries()).sort(([a], [b]) =>
              a.localeCompare(b, undefined, { numeric: true })
            );

            return (
              <div
                key={group.product.id}
                className="border border-slate-200 rounded-xl overflow-hidden bg-white"
              >
                {/* Product Group Header */}
                <div className="bg-slate-50 px-3.5 sm:px-4 py-3 border-b border-slate-200 space-y-2">
                  <div className="flex flex-wrap items-start justify-between gap-2.5">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <ProductThumbnail
                        images={group.product.imageUrls}
                        alt={group.product.name}
                        size="xs"
                        onClick={() => {
                          if (group.product.imageUrls.length > 0) {
                            onOpenGallery({
                              images: group.product.imageUrls,
                              title: `${group.product.company.name} — ${group.product.name}`,
                              subtitle: `Pack of ${group.product.piecesPerPack} pcs • ${group.totalPacks} pkts pending`,
                            });
                          }
                        }}
                      />
                      <div className="min-w-0">
                        <div className="text-[10px] font-bold uppercase tracking-wider text-amberB2B truncate">
                          {group.product.company.name}
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="font-bold text-navy text-sm sm:text-base">
                            {group.product.name}
                          </h3>
                          <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amberB2B text-[11px] font-bold">
                            {group.totalPacks} pkts total
                          </span>
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={deleteProductMutation.isPending}
                      onClick={() => {
                        if (
                          window.confirm(
                            `Delete all ${group.totalPacks} pending pack(s) for ${group.product.company.name} — ${group.product.name}?`
                          )
                        ) {
                          deleteProductMutation.mutate(group.product.id);
                        }
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 text-xs font-semibold shrink-0 disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Delete All
                    </button>
                  </div>

                  {/* Size-wise Subtotal Chips */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] font-semibold text-slate-500 mr-0.5">
                      Size Subtotals:
                    </span>
                    {sizeEntries.map(([sz, count]) => (
                      <span
                        key={sz}
                        className="px-2 py-0.5 rounded-full bg-white border border-slate-200 text-navy text-[11px] font-bold tabular-nums"
                      >
                        {sz}: {count} pkts
                      </span>
                    ))}
                  </div>
                </div>

                {/* Mobile Stacked Cards (< md) */}
                <div className="md:hidden divide-y divide-slate-200">
                  {group.items.map((item) => (
                    <div key={item.id} className="p-3 space-y-2 text-xs">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-bold text-navy truncate">
                            {item.party.firmName}
                          </div>
                          {item.party.ownerName && (
                            <div className="text-[11px] text-slate-500 truncate">
                              Owner: {item.party.ownerName}
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => onSelectOrder(item.order.id)}
                          className="font-mono font-bold text-navy hover:text-amberB2B hover:underline text-[11px] shrink-0"
                        >
                          {item.order.orderCode}
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 rounded-lg px-2.5 py-2 text-[11px]">
                        <span className="font-semibold text-slate-700">
                          {item.variant.color} / {item.variant.size}
                        </span>
                        <div className="flex items-center gap-3">
                          <span>
                            Pending:{' '}
                            <strong className="text-amberB2B">
                              {item.unfulfilledPacks} pkts
                            </strong>
                          </span>
                          <span className="text-slate-600">
                            Stock: <strong>{item.variant.stockPacks} pkts</strong>
                          </span>
                        </div>
                      </div>

                      <div className="flex justify-end">
                        <button
                          type="button"
                          disabled={deleteItemMutation.isPending}
                          onClick={() => {
                            if (window.confirm('Delete this pending item from the queue?')) {
                              deleteItemMutation.mutate(item.id);
                            }
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 text-xs font-semibold"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Delete
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Desktop Table (>= md) */}
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-xs sm:text-sm">
                    <thead className="bg-slate-100/70 text-slate-700 text-xs">
                      <tr>
                        <th className="text-left px-4 py-2">Party</th>
                        <th className="text-left px-3 py-2">Color / Size</th>
                        <th className="text-left px-3 py-2">Order Ref</th>
                        <th className="text-right px-3 py-2">Pending Packs</th>
                        <th className="text-right px-3 py-2">Live Stock</th>
                        <th className="text-right px-4 py-2">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {group.items.map((item) => (
                        <tr key={item.id} className="hover:bg-slate-50">
                          <td className="px-4 py-2.5">
                            <div className="font-semibold text-navy">
                              {item.party.firmName}
                            </div>
                            {item.party.ownerName && (
                              <div className="text-[11px] text-slate-500">
                                {item.party.ownerName}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-slate-700 font-medium">
                            {item.variant.color} / {item.variant.size}
                          </td>
                          <td className="px-3 py-2.5">
                            <button
                              type="button"
                              onClick={() => onSelectOrder(item.order.id)}
                              className="font-mono text-xs font-bold text-navy hover:text-amberB2B hover:underline"
                            >
                              {item.order.orderCode}
                            </button>
                          </td>
                          <td className="px-3 py-2.5 text-right font-bold text-amberB2B tabular-nums">
                            {item.unfulfilledPacks} pkts
                          </td>
                          <td className="px-3 py-2.5 text-right font-semibold text-slate-700 tabular-nums">
                            {item.variant.stockPacks} pkts
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            <button
                              type="button"
                              disabled={deleteItemMutation.isPending}
                              onClick={() => {
                                if (window.confirm('Delete this pending item from the queue?')) {
                                  deleteItemMutation.mutate(item.id);
                                }
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 text-xs font-semibold"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              Delete
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
