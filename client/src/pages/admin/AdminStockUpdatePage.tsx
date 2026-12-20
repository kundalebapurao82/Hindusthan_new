import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Boxes, CheckCircle2, ImageIcon, PackageCheck, Search, X } from 'lucide-react';
import { ApiError, apiFetch, resolveAssetUrl } from '../../lib/api';
import { useBackClose } from '../../hooks/useBackClose';
import type { CompanyDto, InventoryProductDto } from '../../types/inventory';
import { CustomSelect } from '../../components/ui/CustomSelect';
import { PageHeader } from '../../components/ui/PageHeader';
import { CardGridSkeleton } from '../../components/ui/Skeleton';

export function AdminStockUpdatePage() {
  const queryClient = useQueryClient();

  const [search, setSearch] = useState('');
  const [selectedCompanyId, setSelectedCompanyId] = useState('');
  const [selectedProductIdFilter, setSelectedProductIdFilter] = useState('');
  const [activeProductId, setActiveProductId] = useState<string | null>(null);
  const [selectedColor, setSelectedColor] = useState<string>('');
  const [stockDrafts, setStockDrafts] = useState<Record<string, string>>({});
  const [modalError, setModalError] = useState<string | null>(null);
  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);

  const companiesQuery = useQuery({
    queryKey: ['companies'],
    queryFn: () => apiFetch<{ companies: CompanyDto[] }>('/api/companies'),
  });

  // Load unfiltered products for Company/Product dropdowns
  const allProductsQuery = useQuery({
    queryKey: ['stock-products', 'all'],
    queryFn: () => apiFetch<{ products: InventoryProductDto[] }>('/api/admin/stock/products'),
  });

  const stockProductsQuery = useQuery({
    queryKey: ['stock-products', selectedCompanyId, selectedProductIdFilter, search],
    queryFn: () => {
      const params = new URLSearchParams();
      if (selectedCompanyId) params.set('companyId', selectedCompanyId);
      if (selectedProductIdFilter) params.set('productId', selectedProductIdFilter);
      if (search.trim()) params.set('search', search.trim());
      const qs = params.toString();
      return apiFetch<{ products: InventoryProductDto[] }>(
        `/api/admin/stock/products${qs ? `?${qs}` : ''}`
      );
    },
  });

  const activeDetailQuery = useQuery({
    queryKey: ['stock-product-detail', activeProductId],
    enabled: Boolean(activeProductId),
    queryFn: () =>
      apiFetch<{ product: InventoryProductDto }>(`/api/admin/stock/products/${activeProductId}`),
  });

  const activeProduct = activeDetailQuery.data?.product ?? null;

  useBackClose(Boolean(activeProductId), () => setActiveProductId(null));

  useEffect(() => {
    if (!activeProduct) return;
    const initial: Record<string, string> = {};
    for (const v of activeProduct.variants) {
      initial[v.id] = String(v.stock_packs ?? 0);
    }
    setStockDrafts(initial);
    setSelectedColor(activeProduct.colors[0] ?? '');
    setModalError(null);
  }, [activeProduct]);

  useEffect(() => {
    if (!activeProductId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setActiveProductId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeProductId]);

  const updateStockMutation = useMutation({
    mutationFn: () => {
      if (!activeProduct) throw new Error('No product selected');
      const updates = activeProduct.variants.map((v) => {
        const raw = stockDrafts[v.id] ?? '0';
        const val = Math.max(0, Math.floor(Number(raw || 0)));
        return {
          variant_id: v.id,
          stock_packs: Number.isFinite(val) ? val : 0,
        };
      });

      return apiFetch<{ product: InventoryProductDto; updated_count: number }>(
        `/api/admin/stock/products/${activeProduct.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ updates }),
        }
      );
    },
    onSuccess: (res) => {
      setModalError(null);
      setBannerSuccess(
        `Updated stock for ${res.product.company_name} — ${res.product.name} (${res.updated_count} variants).`
      );
      setActiveProductId(null);
      void queryClient.invalidateQueries({ queryKey: ['stock-products'] });
      void queryClient.invalidateQueries({ queryKey: ['stock-product-detail', res.product.id] });
      void queryClient.invalidateQueries({ queryKey: ['company-products', res.product.company_id] });
      void queryClient.invalidateQueries({ queryKey: ['worker-inventory'] });
    },
    onError: (err) => {
      setModalError(err instanceof ApiError ? err.message : 'Unable to update stock');
    },
  });

  const companies = companiesQuery.data?.companies ?? [];
  const allProducts = allProductsQuery.data?.products ?? [];
  const productDropdownOptions = useMemo(() => {
    if (!selectedCompanyId) return allProducts;
    return allProducts.filter((p) => p.company_id === selectedCompanyId);
  }, [allProducts, selectedCompanyId]);

  const gridProducts = stockProductsQuery.data?.products ?? [];

  const colorVariants = useMemo(() => {
    if (!activeProduct) return [];
    const targetColor = selectedColor || activeProduct.colors[0] || '';
    return activeProduct.variants.filter((v) => v.color === targetColor);
  }, [activeProduct, selectedColor]);

  return (
    <div className="space-y-4">
      <PageHeader
        icon={PackageCheck}
        title="Update Stock"
        subtitle="Adjust live pack quantities across garment colors and sizes"
      />

      <section className="bg-white border border-slate-200/80 rounded-2xl p-4 sm:p-5 shadow-xs space-y-4">

        {bannerSuccess && (
          <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 text-xs font-semibold text-emerald-800 flex items-center justify-between gap-2">
            <span className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              {bannerSuccess}
            </span>
            <button
              type="button"
              onClick={() => setBannerSuccess(null)}
              className="text-emerald-700 hover:text-emerald-900"
              aria-label="Dismiss"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Search + Company + Product Filter Bar */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              placeholder="Search product or company..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-navy"
            />
          </div>

          <CustomSelect
            ariaLabel="Filter by Company"
            label="Filter by Company"
            value={selectedCompanyId}
            onChange={(val) => {
              setSelectedCompanyId(val);
              setSelectedProductIdFilter('');
            }}
            options={[
              { value: '', label: 'All Companies' },
              ...companies.map((c) => ({ value: c.id, label: c.name })),
            ]}
          />

          <CustomSelect
            ariaLabel="Filter by Product"
            label="Filter by Product"
            value={selectedProductIdFilter}
            onChange={setSelectedProductIdFilter}
            options={[
              { value: '', label: 'All Products' },
              ...productDropdownOptions.map((p) => ({
                value: p.id,
                label: selectedCompanyId ? p.name : `${p.company_name} — ${p.name}`,
              })),
            ]}
          />
        </div>

        {/* Amazon-Style Compact Cards Grid */}
        {stockProductsQuery.isLoading ? (
          <CardGridSkeleton count={5} colsClass="grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5" />
        ) : gridProducts.length === 0 ? (
          <div className="py-12 text-center space-y-2 border border-dashed border-slate-300 rounded-xl bg-slate-50">
            <Boxes className="w-8 h-8 text-slate-400 mx-auto" />
            <div className="text-sm font-semibold text-navy">No matching products found.</div>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
            {gridProducts.map((product) => {
              const cover = product.image_urls[0];
              const totalPacks = product.total_stock_packs ?? 0;

              return (
                <button
                  key={product.id}
                  type="button"
                  onClick={() => {
                    setBannerSuccess(null);
                    setActiveProductId(product.id);
                  }}
                  className="text-left group border border-slate-200 hover:border-amberB2B rounded-xl bg-white overflow-hidden shadow-xs hover:shadow-md transition-all flex flex-col cursor-pointer"
                >
                  <div className="relative aspect-square w-full bg-slate-50 border-b border-slate-100 overflow-hidden">
                    {cover ? (
                      <img
                        src={resolveAssetUrl(cover)}
                        alt={product.name}
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-slate-300">
                        <ImageIcon className="w-8 h-8" />
                      </div>
                    )}
                    <span
                      className={`absolute top-2 right-2 px-2 py-0.5 rounded-full text-[10px] font-bold shadow-xs ${
                        totalPacks > 0
                          ? 'bg-emerald-600 text-white'
                          : 'bg-red-600 text-white'
                      }`}
                    >
                      {totalPacks} pkts
                    </span>
                  </div>

                  <div className="p-2.5 sm:p-3 space-y-1 w-full">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-amberB2B truncate">
                      {product.company_name}
                    </div>
                    <div className="font-bold text-navy text-xs sm:text-sm truncate">
                      {product.name}
                    </div>
                    <div className="text-[11px] text-slate-500 flex items-center justify-between gap-1">
                      <span>Pack of {product.pieces_per_pack} pcs</span>
                      <span>{product.colors.length}c</span>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Update Stock Modal */}
      {activeProductId && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4"
          onClick={() => setActiveProductId(null)}
          role="dialog"
          aria-modal="true"
          aria-labelledby="stock-modal-title"
        >
          <div
            className="bg-white w-full max-w-lg max-h-[90dvh] rounded-2xl shadow-2xl border border-slate-200 flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 bg-navy text-white flex items-center justify-between shrink-0">
              <div className="min-w-0">
                <h3 id="stock-modal-title" className="text-sm sm:text-base font-bold truncate">
                  {activeProduct ? activeProduct.name : 'Loading...'}
                </h3>
                {activeProduct && (
                  <p className="text-[11px] text-slate-300 truncate">
                    {activeProduct.company_name} • Pack of {activeProduct.pieces_per_pack} pcs
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setActiveProductId(null)}
                className="p-1.5 rounded-lg hover:bg-white/15 text-slate-200 hover:text-white"
                aria-label="Close"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5 space-y-4">
              {modalError && (
                <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700 font-medium">
                  {modalError}
                </div>
              )}

              {activeDetailQuery.isLoading || !activeProduct ? (
                <div className="py-10 text-center text-sm text-slate-500">
                  Loading product variants...
                </div>
              ) : (
                <>
                  {/* Color Pills */}
                  {activeProduct.colors.length > 0 && (
                    <div className="space-y-1.5">
                      <span className="block text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        Select Color
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {activeProduct.colors.map((color) => {
                          const isSelected = color === selectedColor;
                          const colorSum = activeProduct.variants
                            .filter((v) => v.color === color)
                            .reduce(
                              (sum, v) =>
                                sum +
                                Math.max(0, Math.floor(Number(stockDrafts[v.id] ?? v.stock_packs ?? 0))),
                              0
                            );
                          return (
                            <button
                              key={color}
                              type="button"
                              onClick={() => setSelectedColor(color)}
                              className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors ${
                                isSelected
                                  ? 'bg-navy text-white border-navy'
                                  : 'bg-slate-50 text-slate-700 border-slate-300 hover:border-navy'
                              }`}
                            >
                              {color} ({colorSum})
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Size Stock Grid */}
                  <div className="border border-slate-200 rounded-xl divide-y divide-slate-200 overflow-hidden">
                    <div className="bg-slate-50 px-3.5 py-2 flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-slate-600">
                      <span>Size</span>
                      <span>Current</span>
                      <span>New Stock (pkts)</span>
                    </div>
                    {colorVariants.map((variant) => {
                      const currentVal = variant.stock_packs ?? 0;
                      const draftVal = stockDrafts[variant.id] ?? String(currentVal);
                      const numericDraft = Math.max(0, Math.floor(Number(draftVal || 0)));

                      return (
                        <div
                          key={variant.id}
                          className="px-3.5 py-2.5 flex items-center justify-between gap-3 bg-white"
                        >
                          <span className="font-bold text-navy text-sm min-w-[60px]">
                            {variant.size}
                          </span>
                          <div className="text-center text-xs text-slate-600">
                            <strong className="text-navy">{currentVal}</strong> pkts
                            <span className="block text-[10px] text-slate-400">
                              {currentVal * activeProduct.pieces_per_pack} pcs
                            </span>
                          </div>
                          <div className="flex flex-col items-end">
                            <input
                              type="number"
                              min={0}
                              step={1}
                              inputMode="numeric"
                              value={draftVal}
                              onChange={(e) =>
                                setStockDrafts((prev) => ({
                                  ...prev,
                                  [variant.id]: e.target.value,
                                }))
                              }
                              className="w-24 px-2.5 py-1.5 text-sm text-right font-bold border border-slate-300 rounded-lg text-navy focus:outline-none focus:ring-2 focus:ring-amberB2B"
                            />
                            <span className="text-[10px] text-slate-400 mt-0.5">
                              {numericDraft * activeProduct.pieces_per_pack} pcs
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </div>

            <div className="px-4 sm:px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setActiveProductId(null)}
                className="min-h-[40px] px-3.5 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-100"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={updateStockMutation.isPending || !activeProduct}
                onClick={() => updateStockMutation.mutate()}
                className="min-h-[40px] inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold shadow-xs"
              >
                <PackageCheck className="w-4 h-4" />
                {updateStockMutation.isPending ? 'Updating...' : 'Update Stock'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
