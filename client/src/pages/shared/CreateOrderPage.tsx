import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Building2,
  FilePlus2,
  Minus,
  Package,
  Plus,
  RotateCcw,
  ShoppingBag,
  Trash2,
  X,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { ApiError, apiFetch, resolveAssetUrl } from '../../lib/api';
import { isAdminLike } from '../../lib/constants';
import { useAuthStore } from '../../stores/authStore';
import { useBackClose } from '../../hooks/useBackClose';
import { CustomSelect } from '../../components/ui/CustomSelect';
import { SearchAutocomplete } from '../../components/ui/SearchAutocomplete';
import { PageHeader } from '../../components/ui/PageHeader';
import { CardGridSkeleton } from '../../components/ui/Skeleton';
import { ImageGalleryModal } from '../../components/ImageGalleryModal';
import type { PartyDto } from '../../types/auth';

interface CatalogVariantDto {
  id: string;
  product_id: string;
  color: string;
  size: string;
  stock_packs: number;
}

interface CatalogProductDto {
  id: string;
  company_id: string;
  company_name: string;
  category_id: string;
  category_name: string;
  name: string;
  mrp: number;
  markdown_pct: number;
  pieces_per_pack: number;
  hsn_code: string;
  image_urls: string[];
  colors: string[];
  selected_sizes: string[];
  total_stock_packs: number;
  variants: CatalogVariantDto[];
}

interface DraftLine {
  variant_id: string;
  company_name: string;
  product_name: string;
  color: string;
  size: string;
  pieces_per_pack: number;
  mrp: number;
  markdown_pct: number;
  stock_packs: number;
  ordered_packs: number;
}

export function CreateOrderPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const role = user?.role ?? 'WORKER';
  const sellerState = user?.shop_settings?.state?.trim() || 'Maharashtra';
  const basePath = isAdminLike(role) ? '/admin' : '/worker';

  const [selectedPartyId, setSelectedPartyId] = useState('');
  const [orderType, setOrderType] = useState<'FRESH' | 'ADDITIONAL'>('FRESH');
  const [search, setSearch] = useState('');
  const [companyId, setCompanyId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [sizeFilter, setSizeFilter] = useState('');

  const [draftLines, setDraftLines] = useState<DraftLine[]>([]);
  const [activeProduct, setActiveProduct] = useState<CatalogProductDto | null>(null);
  const [activeColor, setActiveColor] = useState('');
  const [modalQtyByVariant, setModalQtyByVariant] = useState<Record<string, number>>({});
  const [galleryState, setGalleryState] = useState<{
    images: string[];
    title: string;
    subtitle: string;
  } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useBackClose(Boolean(activeProduct), () => setActiveProduct(null));

  const partiesQuery = useQuery({
    queryKey: ['parties', 'picker'],
    queryFn: () => apiFetch<{ parties: PartyDto[] }>('/api/parties?includeCounts=false'),
  });

  const catalogQuery = useQuery({
    queryKey: ['catalog-products'],
    queryFn: () => apiFetch<{ products: CatalogProductDto[] }>('/api/catalog-products'),
  });

  const createOrderMutation = useMutation({
    mutationFn: (sendAllToPending: boolean = false) =>
      apiFetch<{ order: { id: string; order_number: string; status: string } }>('/api/orders', {
        method: 'POST',
        body: JSON.stringify({
          party_id: selectedPartyId,
          order_type: orderType,
          send_all_to_pending: sendAllToPending,
          items: draftLines.map((l) => ({
            variant_id: l.variant_id,
            ordered_packs: l.ordered_packs,
          })),
        }),
      }),
    onSuccess: (res, sendAllToPending) => {
      setErrorMsg(null);
      setDraftLines([]);
      void queryClient.invalidateQueries({ queryKey: ['fulfillment-orders'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] });
      void queryClient.invalidateQueries({ queryKey: ['notifications'] });
      if (sendAllToPending) {
        void queryClient.invalidateQueries({ queryKey: ['master-pending'] });
        void queryClient.invalidateQueries({ queryKey: ['fulfillment-pending'] });
        void queryClient.invalidateQueries({ queryKey: ['pending-items-count'] });
        navigate(`${basePath}/orders?status=PENDING_QUEUE&tab=sheet`);
      } else {
        navigate(`${basePath}/orders?status=TO_BILL&open=${res.order.id}`);
      }
    },
    onError: (err) => {
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to save order');
    },
  });

  const parties = partiesQuery.data?.parties ?? [];
  const selectedParty = parties.find((p) => p.id === selectedPartyId) ?? null;
  const products = catalogQuery.data?.products ?? [];

  const filterMeta = useMemo(() => {
    const companies = new Map<string, string>();
    const categories = new Map<string, string>();
    const sizes = new Set<string>();
    for (const p of products) {
      companies.set(p.company_id, p.company_name);
      categories.set(p.category_id, p.category_name);
      for (const v of p.variants) sizes.add(v.size);
    }
    return {
      companies: Array.from(companies.entries())
        .map(([id, name]) => ({ id, name }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      categories: Array.from(categories.entries())
        .map(([id, name]) => ({ id, name }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      sizes: Array.from(sizes),
    };
  }, [products]);

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => {
      if (companyId && p.company_id !== companyId) return false;
      if (categoryId && p.category_id !== categoryId) return false;
      if (sizeFilter && !p.variants.some((v) => v.size === sizeFilter)) return false;
      if (q) {
        const hit =
          p.name.toLowerCase().includes(q) ||
          p.company_name.toLowerCase().includes(q) ||
          p.category_name.toLowerCase().includes(q) ||
          p.colors.some((c) => c.toLowerCase().includes(q));
        if (!hit) return false;
      }
      return true;
    });
  }, [products, companyId, categoryId, sizeFilter, search]);

  const openProductModal = (prod: CatalogProductDto) => {
    setActiveProduct(prod);
    setActiveColor(prod.colors[0] ?? '');
    const init: Record<string, number> = {};
    for (const v of prod.variants) {
      const existing = draftLines.find((l) => l.variant_id === v.id);
      if (existing) init[v.id] = existing.ordered_packs;
    }
    setModalQtyByVariant(init);
  };

  const applyModalToDraft = () => {
    if (!activeProduct) return;
    setDraftLines((prev) => {
      const nextMap = new Map(prev.map((l) => [l.variant_id, l]));
      for (const v of activeProduct.variants) {
        const qty = Math.max(0, Math.floor(modalQtyByVariant[v.id] ?? 0));
        if (qty > 0) {
          nextMap.set(v.id, {
            variant_id: v.id,
            company_name: activeProduct.company_name,
            product_name: activeProduct.name,
            color: v.color,
            size: v.size,
            pieces_per_pack: activeProduct.pieces_per_pack,
            mrp: activeProduct.mrp,
            markdown_pct: activeProduct.markdown_pct,
            stock_packs: v.stock_packs,
            ordered_packs: qty,
          });
        } else {
          nextMap.delete(v.id);
        }
      }
      return Array.from(nextMap.values());
    });
    setActiveProduct(null);
  };

  const draftPacksByProduct = useMemo(() => {
    const packsByVariant = new Map(draftLines.map((l) => [l.variant_id, l.ordered_packs]));
    const byProduct = new Map<string, number>();
    for (const p of products) {
      let sum = 0;
      for (const v of p.variants) {
        sum += packsByVariant.get(v.id) ?? 0;
      }
      if (sum > 0) byProduct.set(p.id, sum);
    }
    return byProduct;
  }, [products, draftLines]);

  const totalDraftPacks = draftLines.reduce((s, l) => s + l.ordered_packs, 0);
  const totalDraftPcs = draftLines.reduce((s, l) => s + l.ordered_packs * l.pieces_per_pack, 0);
  const allOutOfStock =
    draftLines.length > 0 && draftLines.every((l) => (l.stock_packs ?? 0) === 0);

  return (
    <div className="space-y-4">
      <PageHeader
        icon={FilePlus2}
        title="Create Order"
        subtitle="Select a party and pack quantities to send an order to billing"
        actions={
          <div className="inline-flex bg-slate-100 p-1 rounded-xl border border-slate-200 text-xs font-bold">
            <button
              type="button"
              onClick={() => setOrderType('FRESH')}
              className={`px-3 py-1.5 rounded-lg transition-colors cursor-pointer ${
                orderType === 'FRESH' ? 'bg-[#1E3A5F] text-white shadow-xs' : 'text-slate-600'
              }`}
            >
              Fresh Order
            </button>
            <button
              type="button"
              onClick={() => setOrderType('ADDITIONAL')}
              className={`px-3 py-1.5 rounded-lg transition-colors cursor-pointer ${
                orderType === 'ADDITIONAL' ? 'bg-[#1E3A5F] text-white shadow-xs' : 'text-slate-600'
              }`}
            >
              Additional
            </button>
          </div>
        }
      />

      {/* Step 1: Select Party */}
      <section className="bg-white border border-slate-200/80 rounded-2xl p-4 shadow-xs">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5 items-end">
          <div className="lg:col-span-6">
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Select Party (Retailer) *
            </label>
            <CustomSelect
              label="Select Party"
              value={selectedPartyId}
              onChange={setSelectedPartyId}
              searchable
              placeholder="Choose Buyer Party..."
              options={parties.map((p) => ({
                value: p.id,
                label: `${p.firm_name} (${p.state}${p.gstin ? ` • ${p.gstin}` : ''})`,
              }))}
            />
          </div>

          <div className="lg:col-span-6">
            {selectedParty ? (
              (() => {
                const isLocal =
                  selectedParty.state.trim().toLowerCase() === sellerState.toLowerCase();
                return (
                  <div className="bg-indigo-50/50 border border-indigo-200/80 rounded-xl px-3.5 py-2.5 text-xs text-slate-700 flex items-center justify-between gap-3">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <Building2 className="w-4 h-4 text-[#C2410C] shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <div className="font-bold text-slate-900 truncate">
                          {selectedParty.firm_name} • {selectedParty.owner_name}
                        </div>
                        <div className="truncate text-slate-600 mt-0.5">
                          {selectedParty.mobile} • {selectedParty.state} •{' '}
                          <span className="font-mono">
                            {selectedParty.gstin || 'Unregistered (B2C)'}
                          </span>
                        </div>
                      </div>
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-bold border ${
                        isLocal
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : 'bg-indigo-50 text-[#1E3A5F] border-indigo-200'
                      }`}
                    >
                      {isLocal ? 'CGST + SGST' : 'IGST'}
                    </span>
                  </div>
                );
              })()
            ) : (
              <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50/70 px-3.5 py-2.5 text-xs text-slate-500">
                Choose a party to auto-detect GSTIN, place of supply, and CGST+SGST vs IGST tax mode.
              </div>
            )}
          </div>
        </div>
      </section>

      {errorMsg && (
        <div className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs sm:text-sm text-red-700 font-medium">
          {errorMsg}
        </div>
      )}

      {/* Main Split: Catalog Grid + Draft Summary */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* Left: Product Search & Cards */}
        <div className="lg:col-span-8 space-y-3">
          <div className="bg-white border border-slate-200 rounded-xl p-3 shadow-xs space-y-2.5">
            <SearchAutocomplete
              value={search}
              onChange={setSearch}
              options={products
                .flatMap((p) => [
                  { value: p.name, label: p.name, sublabel: p.company_name || p.category_name },
                  ...(p.company_name ? [{ value: p.company_name, label: p.company_name, sublabel: 'Brand' }] : []),
                ])
                .filter((item, idx, arr) => arr.findIndex((x) => x.value === item.value) === idx)}
              placeholder="Search company, product, category, or color..."
            />

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <CustomSelect
                label="Company"
                value={companyId}
                onChange={setCompanyId}
                options={[
                  { value: '', label: 'All Companies' },
                  ...filterMeta.companies.map((c) => ({ value: c.id, label: c.name })),
                ]}
              />
              <CustomSelect
                label="Category"
                value={categoryId}
                onChange={setCategoryId}
                options={[
                  { value: '', label: 'All Categories' },
                  ...filterMeta.categories.map((c) => ({ value: c.id, label: c.name })),
                ]}
              />
              <div className="flex gap-2">
                <div className="flex-1">
                  <CustomSelect
                    label="Size"
                    value={sizeFilter}
                    onChange={setSizeFilter}
                    options={[
                      { value: '', label: 'All Sizes' },
                      ...filterMeta.sizes.map((s) => ({ value: s, label: s })),
                    ]}
                  />
                </div>
                {(companyId || categoryId || sizeFilter || search) && (
                  <button
                    type="button"
                    onClick={() => {
                      setCompanyId('');
                      setCategoryId('');
                      setSizeFilter('');
                      setSearch('');
                    }}
                    className="px-2.5 rounded-lg border border-slate-300 hover:bg-slate-100 text-xs font-semibold text-navy shrink-0"
                    title="Reset filters"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          </div>

          {catalogQuery.isLoading ? (
            <CardGridSkeleton count={8} colsClass="grid-cols-2 sm:grid-cols-3 xl:grid-cols-4" />
          ) : filteredProducts.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-500">
              No active products match your filters.
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-3">
              {filteredProducts.map((prod) => {
                const draftCount = draftPacksByProduct.get(prod.id) ?? 0;
                const rate = Number((prod.mrp * (1 - prod.markdown_pct / 100)).toFixed(2));
                const thumb = prod.image_urls[0] ? resolveAssetUrl(prod.image_urls[0]) : '';

                return (
                  <button
                    key={prod.id}
                    type="button"
                    onClick={() => openProductModal(prod)}
                    className={`text-left bg-white border rounded-xl overflow-hidden shadow-2xs transition-all cursor-pointer flex flex-col ${
                      draftCount > 0
                        ? 'border-amberB2B ring-2 ring-amberB2B/20'
                        : 'border-slate-200 hover:border-navy/50'
                    }`}
                  >
                    <div className="relative aspect-square bg-slate-100 w-full overflow-hidden">
                      {thumb ? (
                        <img
                          src={thumb}
                          alt={prod.name}
                          loading="lazy"
                          decoding="async"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-slate-300">
                          <Package className="w-8 h-8" />
                        </div>
                      )}
                      {draftCount > 0 && (
                        <span className="absolute top-1.5 right-1.5 px-2 py-0.5 rounded-full bg-amberB2B text-white text-[10px] font-extrabold shadow">
                          {draftCount} pkts
                        </span>
                      )}
                      <span
                        className={`absolute bottom-1.5 left-1.5 px-1.5 py-0.5 rounded text-[10px] font-bold ${
                          prod.total_stock_packs > 0
                            ? 'bg-emerald-700/90 text-white'
                            : 'bg-red-600/90 text-white'
                        }`}
                      >
                        Stock: {prod.total_stock_packs} pkts
                      </span>
                    </div>

                    <div className="p-2.5 space-y-1 flex-1 flex flex-col justify-between">
                      <div>
                        <div className="text-[10px] font-bold uppercase tracking-wider text-amberB2B truncate">
                          {prod.company_name}
                        </div>
                        <div className="text-xs font-bold text-navy line-clamp-2 leading-snug">
                          {prod.name}
                        </div>
                      </div>
                      <div className="text-[11px] text-slate-600 pt-1 border-t border-slate-100 flex items-center justify-between gap-1">
                        <span>MRP ₹{prod.mrp}</span>
                        <span className="font-bold text-navy">Rate ₹{rate}</span>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Right: Order Draft Panel */}
        <aside className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-4 shadow-xs space-y-3 lg:sticky lg:top-20">
          <div className="flex items-center justify-between border-b border-slate-200 pb-2.5">
            <h3 className="text-sm font-bold text-navy flex items-center gap-1.5">
              <ShoppingBag className="w-4 h-4 text-amberB2B" />
              Order Draft ({draftLines.length})
            </h3>
            <span className="text-xs font-bold text-navy tabular-nums">
              {totalDraftPacks} pkts • {totalDraftPcs} pcs
            </span>
          </div>

          {draftLines.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-500">
              Tap any product card to pick color &amp; size pack quantities.
            </div>
          ) : (
            <div className="max-h-[45dvh] overflow-y-auto divide-y divide-slate-100 pr-1">
              {draftLines.map((line) => (
                <div key={line.variant_id} className="py-2.5 space-y-1.5 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-bold text-navy truncate">
                        {line.company_name} — {line.product_name}
                      </div>
                      <div className="text-[11px] text-slate-600">
                        {line.color} / {line.size} • {line.pieces_per_pack} pcs/pkt •{' '}
                        <span
                          className={
                            line.ordered_packs > line.stock_packs
                              ? 'text-amberB2B font-bold'
                              : 'text-emerald-700 font-semibold'
                          }
                        >
                          Stock: {line.stock_packs}
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setDraftLines((prev) =>
                          prev.filter((l) => l.variant_id !== line.variant_id)
                        )
                      }
                      className="text-red-500 hover:text-red-700 p-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-slate-600 tabular-nums">
                      {line.ordered_packs * line.pieces_per_pack} pcs
                    </span>
                    <div className="inline-flex items-center border border-slate-300 rounded-lg overflow-hidden">
                      <button
                        type="button"
                        onClick={() =>
                          setDraftLines((prev) =>
                            prev
                              .map((l) =>
                                l.variant_id === line.variant_id
                                  ? { ...l, ordered_packs: l.ordered_packs - 1 }
                                  : l
                              )
                              .filter((l) => l.ordered_packs > 0)
                          )
                        }
                        className="px-2 py-1 hover:bg-slate-100"
                      >
                        <Minus className="w-3 h-3" />
                      </button>
                      <input
                        type="number"
                        min={1}
                        value={line.ordered_packs}
                        onChange={(e) => {
                          const v = Math.max(0, Math.floor(Number(e.target.value) || 0));
                          setDraftLines((prev) =>
                            v === 0
                              ? prev.filter((l) => l.variant_id !== line.variant_id)
                              : prev.map((l) =>
                                  l.variant_id === line.variant_id
                                    ? { ...l, ordered_packs: v }
                                    : l
                                )
                          );
                        }}
                        className="w-12 text-center font-bold text-navy py-1 text-xs tabular-nums"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setDraftLines((prev) =>
                            prev.map((l) =>
                              l.variant_id === line.variant_id
                                ? { ...l, ordered_packs: l.ordered_packs + 1 }
                                : l
                            )
                          )
                        }
                        className="px-2 py-1 hover:bg-slate-100"
                      >
                        <Plus className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {allOutOfStock && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900 font-medium">
              All selected items are currently out of stock. You can save and send them straight to
              Master Pending without creating a GST bill.
            </div>
          )}

          <div className="space-y-2">
            {allOutOfStock && (
              <button
                type="button"
                disabled={
                  createOrderMutation.isPending || !selectedPartyId || draftLines.length === 0
                }
                onClick={() => createOrderMutation.mutate(true)}
                className="w-full py-2.5 px-4 rounded-xl bg-[#C2410C] hover:bg-[#9A3412] disabled:opacity-50 disabled:cursor-not-allowed text-white text-sm font-bold shadow-xs transition-colors cursor-pointer"
              >
                {createOrderMutation.isPending
                  ? 'Sending to Pending...'
                  : 'Save & Send All to Pending'}
              </button>
            )}
            <button
              type="button"
              disabled={
                createOrderMutation.isPending || !selectedPartyId || draftLines.length === 0
              }
              onClick={() => createOrderMutation.mutate(false)}
              className="w-full py-3 px-4 rounded-xl bg-amberB2B hover:bg-amberB2B-dark disabled:opacity-50 disabled:cursor-not-allowed text-white text-sm font-bold shadow-xs transition-colors cursor-pointer"
            >
              {createOrderMutation.isPending
                ? 'Saving Order...'
                : 'Save Order (Ready to Bill)'}
            </button>
          </div>
        </aside>
      </div>

      {/* Variant Picker Modal */}
      {activeProduct && (
        <div
          className="fixed inset-0 z-50 bg-[#F1F5F9] flex items-center justify-center p-2 sm:p-4"
          onClick={() => setActiveProduct(null)}
        >
          <div
            className="flex flex-col w-full max-w-lg max-h-[92dvh] bg-white rounded-2xl shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="shrink-0 flex items-center justify-between px-4 py-3 bg-navy text-white">
              <div className="min-w-0">
                <div className="text-[10px] font-bold uppercase tracking-wider text-amber-300">
                  {activeProduct.company_name} • {activeProduct.category_name}
                </div>
                <h3 className="text-sm sm:text-base font-bold truncate">{activeProduct.name}</h3>
              </div>
              <button
                type="button"
                onClick={() => setActiveProduct(null)}
                className="p-1.5 rounded-lg hover:bg-white/15"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto overscroll-contain p-4 space-y-4">
              {activeProduct.image_urls.length > 0 && (
                <div className="flex gap-2 overflow-x-auto pb-1">
                  {activeProduct.image_urls.map((imgUrl, idx) => (
                    <button
                      key={`${imgUrl}-${idx}`}
                      type="button"
                      onClick={() =>
                        setGalleryState({
                          images: activeProduct.image_urls,
                          title: `${activeProduct.company_name} — ${activeProduct.name}`,
                          subtitle: `MRP ₹${activeProduct.mrp} • Pack of ${activeProduct.pieces_per_pack} pcs`,
                        })
                      }
                      className="w-16 h-16 rounded-lg overflow-hidden border border-slate-200 shrink-0"
                    >
                      <img
                        src={resolveAssetUrl(imgUrl)}
                        alt=""
                        className="w-full h-full object-cover"
                      />
                    </button>
                  ))}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-xs">
                <span>
                  Pack of <strong>{activeProduct.pieces_per_pack} pcs</strong> • MRP:{' '}
                  <strong>₹{activeProduct.mrp}</strong>
                </span>
                <span className="font-bold text-navy">
                  Default Rate: ₹
                  {(activeProduct.mrp * (1 - activeProduct.markdown_pct / 100)).toFixed(2)}/pc
                </span>
              </div>

              <div>
                <div className="text-xs font-bold text-slate-700 mb-1.5">Select Color</div>
                <div className="flex flex-wrap gap-2">
                  {activeProduct.colors.map((color) => (
                    <button
                      key={color}
                      type="button"
                      onClick={() => setActiveColor(color)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                        activeColor === color
                          ? 'bg-navy text-white border-navy'
                          : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                      }`}
                    >
                      {color}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="text-xs font-bold text-slate-700 mb-1.5">
                  Sizes ({activeColor}) — Enter Packs
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {activeProduct.variants
                    .filter((v) => v.color === activeColor)
                    .map((v) => {
                      const val = modalQtyByVariant[v.id] ?? 0;
                      const exceeds = val > v.stock_packs;
                      return (
                        <div
                          key={v.id}
                          className={`border rounded-xl p-2.5 space-y-1.5 ${
                            val > 0 ? 'border-amberB2B bg-amber-50/40' : 'border-slate-200'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-xs font-extrabold text-navy">{v.size}</span>
                            <span
                              className={`text-[10px] font-bold ${
                                v.stock_packs > 0 ? 'text-emerald-700' : 'text-red-600'
                              }`}
                            >
                              Stk: {v.stock_packs}
                            </span>
                          </div>
                          <div className="flex items-center justify-between border border-slate-300 rounded-lg bg-white overflow-hidden">
                            <button
                              type="button"
                              onClick={() =>
                                setModalQtyByVariant((prev) => ({
                                  ...prev,
                                  [v.id]: Math.max(0, (prev[v.id] ?? 0) - 1),
                                }))
                              }
                              className="px-2 py-1.5 hover:bg-slate-100"
                            >
                              <Minus className="w-3 h-3" />
                            </button>
                            <input
                              type="number"
                              min={0}
                              value={val}
                              onChange={(e) =>
                                setModalQtyByVariant((prev) => ({
                                  ...prev,
                                  [v.id]: Math.max(0, Math.floor(Number(e.target.value) || 0)),
                                }))
                              }
                              className="w-full text-center text-xs font-bold text-navy py-1 tabular-nums"
                            />
                            <button
                              type="button"
                              onClick={() =>
                                setModalQtyByVariant((prev) => ({
                                  ...prev,
                                  [v.id]: (prev[v.id] ?? 0) + 1,
                                }))
                              }
                              className="px-2 py-1.5 hover:bg-slate-100"
                            >
                              <Plus className="w-3 h-3" />
                            </button>
                          </div>
                          {exceeds && (
                            <div className="text-[10px] font-semibold text-amberB2B">
                              Shortfall to Pending
                            </div>
                          )}
                        </div>
                      );
                    })}
                </div>
              </div>

              <button
                type="button"
                onClick={applyModalToDraft}
                className="w-full py-3 rounded-xl bg-navy hover:bg-navy-light text-white text-sm font-bold"
              >
                Save Quantities to Draft
              </button>
            </div>
          </div>
        </div>
      )}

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
