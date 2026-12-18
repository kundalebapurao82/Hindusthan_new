import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { PackagePlus, Plus, Trash2, X } from 'lucide-react';
import { ApiError, apiFetch } from '../lib/api';
import { useBackClose } from '../hooks/useBackClose';
import type { CategoryDto, InventoryProductDto } from '../types/inventory';
import { MultiImageUploader } from './MultiImageUploader';
import { CategoryFormModal } from './CategoryFormModal';
import { CustomSelect } from './ui/CustomSelect';

interface ProductFormModalProps {
  isOpen: boolean;
  companyId: string;
  companyName: string;
  categories: CategoryDto[];
  editingProduct: InventoryProductDto | null;
  onClose: () => void;
}

/** Mirrors the server rule: MRP + Mark Down -> auto Rate; otherwise a typed Rate is manual. */
function resolvePricingPreview(mrp: string, markdownPct: string, rate: string) {
  const hasMrp = mrp.trim() !== '';
  const hasMd = markdownPct.trim() !== '';
  const hasRate = rate.trim() !== '';
  const mrpNum = Number(mrp);
  const mdNum = Number(markdownPct);
  const rateNum = Number(rate);
  let error: string | null = null;
  if (hasMrp && (!Number.isFinite(mrpNum) || mrpNum < 0)) error = 'MRP cannot be negative.';
  else if (hasMd && (!Number.isFinite(mdNum) || mdNum < 0 || mdNum > 100))
    error = 'Mark Down must be between 0 and 100%.';
  else if (hasRate && (!Number.isFinite(rateNum) || rateNum < 0)) error = 'Rate cannot be negative.';
  const autoRate = hasMrp && hasMd && !error ? Math.round(mrpNum * (100 - mdNum)) / 100 : null;
  const rateMode: 'AUTO' | 'MANUAL' | 'NONE' =
    autoRate !== null ? 'AUTO' : hasRate && !error ? 'MANUAL' : 'NONE';
  return { mrpNum, mdNum, autoRate, rateMode, error };
}

export function ProductFormModal({
  isOpen,
  companyId,
  companyName,
  categories,
  editingProduct,
  onClose,
}: ProductFormModalProps) {
  const queryClient = useQueryClient();

  const [categoryId, setCategoryId] = useState('');
  const [name, setName] = useState('');
  const [mrp, setMrp] = useState('');
  const [markdownPct, setMarkdownPct] = useState('');
  const [rate, setRate] = useState('');
  const [gstPct, setGstPct] = useState('');
  const [piecesPerPack, setPiecesPerPack] = useState('6');
  const [hsnCode, setHsnCode] = useState('6212');
  const [selectedSizes, setSelectedSizes] = useState<string[]>([]);
  const [colors, setColors] = useState<string[]>([]);
  const [colorInput, setColorInput] = useState('');
  const [imageUrls, setImageUrls] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [quickCatOpen, setQuickCatOpen] = useState(false);

  useBackClose(isOpen, onClose);

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    setColorInput('');

    if (editingProduct) {
      setCategoryId(editingProduct.category_id);
      setName(editingProduct.name);
      setMrp(editingProduct.mrp === null ? '' : String(editingProduct.mrp));
      setMarkdownPct(
        editingProduct.markdown_pct === null || editingProduct.markdown_pct === undefined
          ? ''
          : String(editingProduct.markdown_pct)
      );
      setRate(
        editingProduct.rate_is_manual && editingProduct.rate !== null && editingProduct.rate !== undefined
          ? String(editingProduct.rate)
          : ''
      );
      setGstPct(
        editingProduct.gst_pct === null || editingProduct.gst_pct === undefined
          ? ''
          : String(editingProduct.gst_pct)
      );
      setPiecesPerPack(String(editingProduct.pieces_per_pack));
      setHsnCode(editingProduct.hsn_code || '6212');
      setSelectedSizes(editingProduct.selected_sizes);
      setColors(editingProduct.colors);
      setImageUrls(editingProduct.image_urls ?? []);
    } else {
      setCategoryId(categories[0]?.id ?? '');
      setName('');
      setMrp('');
      setMarkdownPct('');
      setRate('');
      setGstPct('');
      setPiecesPerPack('6');
      setHsnCode('6212');
      setSelectedSizes([]);
      setColors([]);
      setImageUrls([]);
    }
  }, [isOpen, editingProduct]);

  useEffect(() => {
    if (!isOpen || editingProduct || categoryId || categories.length === 0) return;
    setCategoryId(categories[0].id);
  }, [isOpen, editingProduct, categoryId, categories]);

  const activeCategory = categories.find((c) => c.id === categoryId) ?? null;
  const availableSizes = activeCategory?.sizes ?? [];

  const handleCategoryChange = (nextCatId: string) => {
    setCategoryId(nextCatId);
    const nextCat = categories.find((c) => c.id === nextCatId);
    if (!nextCat) {
      setSelectedSizes([]);
      return;
    }
    const allowed = new Set(nextCat.sizes);
    setSelectedSizes((prev) => prev.filter((s) => allowed.has(s)));
  };

  const toggleSize = (size: string) => {
    setSelectedSizes((prev) =>
      prev.includes(size) ? prev.filter((s) => s !== size) : [...prev, size]
    );
  };

  const addColor = () => {
    const parts = colorInput
      .split(',')
      .map((c) => c.trim())
      .filter(Boolean);
    if (parts.length === 0) return;

    setColors((prev) => {
      const seen = new Set(prev.map((p) => p.toUpperCase()));
      const next = [...prev];
      for (const part of parts) {
        if (!seen.has(part.toUpperCase())) {
          seen.add(part.toUpperCase());
          next.push(part);
        }
      }
      return next;
    });
    setColorInput('');
  };

  const removeColor = (c: string) => {
    setColors((prev) => prev.filter((item) => item !== c));
  };

  const pricing = resolvePricingPreview(mrp, markdownPct, rate);

  const saveMutation = useMutation({
    mutationFn: () => {
      const pendingColors = colorInput
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean);
      const mergedColors = [...colors];
      const seenColors = new Set(mergedColors.map((c) => c.toUpperCase()));
      for (const c of pendingColors) {
        if (!seenColors.has(c.toUpperCase())) {
          seenColors.add(c.toUpperCase());
          mergedColors.push(c);
        }
      }

      const payload = {
        company_id: companyId,
        category_id: categoryId,
        name: name.trim(),
        mrp: mrp.trim() === '' ? null : Number(mrp),
        markdown_pct: markdownPct.trim() === '' ? null : Number(markdownPct),
        // When MRP + Mark Down are both filled the server calculates Rate itself
        rate: pricing.rateMode === 'AUTO' || rate.trim() === '' ? null : Number(rate),
        gst_pct: gstPct === '' ? null : Number(gstPct),
        pieces_per_pack: Number(piecesPerPack),
        hsn_code: hsnCode.trim() || '6212',
        selected_sizes: selectedSizes,
        colors: mergedColors,
        image_urls: imageUrls,
      };

      if (editingProduct) {
        return apiFetch<{ product: InventoryProductDto }>(
          `/api/admin/products/${editingProduct.id}`,
          {
            method: 'PATCH',
            body: JSON.stringify(payload),
          }
        );
      }

      return apiFetch<{ product: InventoryProductDto }>('/api/admin/products', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['company-products', companyId] });
      void queryClient.invalidateQueries({ queryKey: ['companies'] });
      void queryClient.invalidateQueries({ queryKey: ['categories'] });
      void queryClient.invalidateQueries({ queryKey: ['admin-categories-with-products'] });
      void queryClient.invalidateQueries({ queryKey: ['stock-products'] });
      void queryClient.invalidateQueries({ queryKey: ['stock-product-detail'] });
      void queryClient.invalidateQueries({ queryKey: ['worker-inventory'] });
      void queryClient.invalidateQueries({ queryKey: ['catalog-products'] });
      onClose();
    },
    onError: (err) => {
      setError(err instanceof ApiError ? err.message : 'Failed to save product');
    },
  });

  const deleteMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ message: string }>(`/api/admin/products/${editingProduct!.id}`, {
        method: 'DELETE',
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['company-products', companyId] });
      void queryClient.invalidateQueries({ queryKey: ['companies'] });
      void queryClient.invalidateQueries({ queryKey: ['categories'] });
      void queryClient.invalidateQueries({ queryKey: ['admin-categories-with-products'] });
      void queryClient.invalidateQueries({ queryKey: ['stock-products'] });
      void queryClient.invalidateQueries({ queryKey: ['stock-product-detail'] });
      void queryClient.invalidateQueries({ queryKey: ['worker-inventory'] });
      void queryClient.invalidateQueries({ queryKey: ['catalog-products'] });
      onClose();
    },
    onError: (err) => {
      setError(err instanceof ApiError ? err.message : 'Unable to delete product');
    },
  });

  if (!isOpen) return null;

  return (
    <>
      <div
        className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4"
        onClick={onClose}
        role="dialog"
        aria-modal="true"
        aria-labelledby="product-form-title"
      >
        <div
          className="bg-white w-full h-[94vh] sm:h-auto sm:max-h-[92vh] sm:max-w-2xl rounded-t-2xl sm:rounded-2xl shadow-2xl border border-slate-200 flex flex-col overflow-hidden"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Sticky Header */}
          <div className="px-4 sm:px-6 py-3.5 border-b border-slate-200 bg-navy text-white flex items-center justify-between shrink-0">
            <div className="min-w-0">
              <h3 id="product-form-title" className="text-sm sm:text-base font-bold flex items-center gap-2 truncate">
                <PackagePlus className="w-4 h-4 text-amberB2B shrink-0" />
                {editingProduct ? `Edit Product — ${editingProduct.name}` : `Add Product — ${companyName}`}
              </h3>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg hover:bg-white/15 text-slate-200 hover:text-white shrink-0"
              aria-label="Close"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Scrollable Form */}
          <form
            id="product-form-element"
            onSubmit={(e) => {
              e.preventDefault();
              setError(null);
              if (!categoryId) {
                setError('Please select a category.');
                return;
              }
              saveMutation.mutate();
            }}
            className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4"
          >
            {error && (
              <div className="rounded-lg bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs text-red-700 font-medium">
                {error}
              </div>
            )}

            {/* 1. Category Dropdown + inline + Add Category */}
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                1. Category *
              </label>
              <div className="flex gap-2 items-center">
                <div className="flex-1 min-w-0">
                  <CustomSelect
                    label="Select Category"
                    placeholder="Select category..."
                    value={categoryId}
                    onChange={handleCategoryChange}
                    options={categories.map((cat) => ({
                      value: cat.id,
                      label: cat.name,
                    }))}
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setQuickCatOpen(true)}
                  className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-navy/30 bg-navy/5 hover:bg-navy/10 text-navy text-xs font-bold shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Category
                </button>
              </div>
            </div>

            {/* 2. Product Name */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  2. Product Name *
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. KAVITA, NIMA C, AARINA(C-CUP)"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-navy"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  HSN Code
                </label>
                <input
                  type="text"
                  value={hsnCode}
                  onChange={(e) => setHsnCode(e.target.value)}
                  placeholder="6212"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-navy font-mono"
                />
              </div>
            </div>

            {/* 3. Pricing: MRP, Mark Down %, Rate (all optional) */}
            <div className="space-y-1.5">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label htmlFor="product-mrp" className="block text-xs font-semibold text-slate-700 mb-1">
                    3. MRP (₹/pc)
                  </label>
                  <input
                    id="product-mrp"
                    type="number"
                    min={0}
                    step="0.01"
                    placeholder="Optional"
                    value={mrp}
                    onChange={(e) => setMrp(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-navy"
                  />
                </div>

                <div>
                  <label htmlFor="product-markdown" className="block text-xs font-semibold text-slate-700 mb-1">
                    4. Mark Down (%)
                  </label>
                  <input
                    id="product-markdown"
                    type="number"
                    min={0}
                    max={100}
                    step="0.01"
                    placeholder="Optional"
                    value={markdownPct}
                    onChange={(e) => setMarkdownPct(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-navy"
                  />
                </div>

                <div>
                  <label
                    htmlFor="product-rate"
                    className="flex items-center justify-between text-xs font-semibold text-slate-700 mb-1"
                  >
                    <span>5. Rate (₹/pc)</span>
                    {pricing.rateMode === 'AUTO' && (
                      <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-bold">
                        AUTO
                      </span>
                    )}
                    {pricing.rateMode === 'MANUAL' && (
                      <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-bold">
                        MANUAL
                      </span>
                    )}
                  </label>
                  <input
                    id="product-rate"
                    type="number"
                    min={0}
                    step="0.01"
                    placeholder={pricing.rateMode === 'AUTO' ? '' : 'Optional'}
                    value={pricing.rateMode === 'AUTO' ? pricing.autoRate!.toFixed(2) : rate}
                    readOnly={pricing.rateMode === 'AUTO'}
                    onChange={(e) => setRate(e.target.value)}
                    className={`w-full px-3 py-2 text-sm border rounded-lg focus:outline-none focus:ring-2 focus:ring-navy ${
                      pricing.rateMode === 'AUTO'
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-900 font-semibold cursor-not-allowed'
                        : 'border-slate-300'
                    }`}
                  />
                </div>
              </div>
              {pricing.error ? (
                <p className="text-[11px] text-red-600 font-medium">{pricing.error}</p>
              ) : pricing.rateMode === 'AUTO' ? (
                <p className="text-[11px] text-emerald-700 font-medium">
                  Rate is calculated automatically: MRP ₹{pricing.mrpNum} − {pricing.mdNum}% = ₹
                  {pricing.autoRate!.toFixed(2)}. Clear MRP or Mark Down to type a rate yourself.
                </p>
              ) : pricing.rateMode === 'MANUAL' ? (
                <p className="text-[11px] text-amber-700 font-medium">
                  Manual rate. It is kept as entered because MRP and Mark Down are not both filled.
                </p>
              ) : (
                <p className="text-[11px] text-slate-500">
                  All pricing fields are optional. Fill MRP and Mark Down to calculate Rate, or type a Rate
                  directly. Without a rate, the bill uses MRP, or a rate entered while billing.
                </p>
              )}
            </div>

            {/* 6. Pack of Pieces & GST override */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  6. Pack of Pieces *
                </label>
                <input
                  type="number"
                  required
                  min={1}
                  step={1}
                  placeholder="e.g. 6"
                  value={piecesPerPack}
                  onChange={(e) => setPiecesPerPack(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-navy"
                />
              </div>
              <div className="sm:col-span-2">
                <label htmlFor="product-gst" className="block text-xs font-semibold text-slate-700 mb-1">
                  GST rate for this product
                </label>
                <select
                  id="product-gst"
                  value={gstPct}
                  onChange={(e) => setGstPct(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-navy"
                >
                  <option value="">Automatic (garment slab from Shop Settings)</option>
                  {[0, 5, 12, 18, 28].map((r) => (
                    <option key={r} value={String(r)}>
                      {r}% fixed
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* 6. Available Sizes */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-slate-700">
                  7. Available Sizes ({selectedSizes.length} selected) *
                </label>
                {availableSizes.length > 0 && (
                  <div className="flex items-center gap-2 text-[11px] font-semibold">
                    <button
                      type="button"
                      onClick={() => setSelectedSizes([...availableSizes])}
                      className="text-navy hover:underline"
                    >
                      Select All
                    </button>
                    <span className="text-slate-300">|</span>
                    <button
                      type="button"
                      onClick={() => setSelectedSizes([])}
                      className="text-slate-500 hover:underline"
                    >
                      Clear
                    </button>
                  </div>
                )}
              </div>

              {availableSizes.length === 0 ? (
                <div className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2.5">
                  Select or add a Category above to choose available sizes.
                </div>
              ) : (
                <div className="flex flex-wrap gap-2 bg-slate-50 border border-slate-200 rounded-xl p-3">
                  {availableSizes.map((sz) => {
                    const checked = selectedSizes.includes(sz);
                    return (
                      <button
                        key={sz}
                        type="button"
                        onClick={() => toggleSize(sz)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors ${
                          checked
                            ? 'bg-navy text-white border-navy shadow-xs'
                            : 'bg-white text-slate-700 border-slate-300 hover:border-navy'
                        }`}
                      >
                        {sz}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* 7. Colors */}
            <div className="space-y-2">
              <label className="block text-xs font-semibold text-slate-700">
                7. Colors ({colors.length}) *
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  placeholder="Type color (e.g. WHITE, SKIN, BLACK)"
                  value={colorInput}
                  onChange={(e) => setColorInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addColor();
                    }
                  }}
                  className="flex-1 px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-navy"
                />
                <button
                  type="button"
                  onClick={addColor}
                  className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-navy text-xs font-bold shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Color
                </button>
              </div>
              {colors.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {colors.map((c) => (
                    <span
                      key={c}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-50 border border-amber-200 text-navy text-xs font-semibold"
                    >
                      {c}
                      <button
                        type="button"
                        onClick={() => removeColor(c)}
                        className="text-slate-500 hover:text-red-600"
                        aria-label={`Remove color ${c}`}
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* 8. Product Photos */}
            <div>
              <MultiImageUploader
                images={imageUrls}
                onChange={setImageUrls}
                label="8. Product Photos"
              />
            </div>
          </form>

          {/* Sticky Footer */}
          <div className="px-4 sm:px-6 py-3.5 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2 shrink-0">
            {editingProduct ? (
              <button
                type="button"
                disabled={deleteMutation.isPending}
                onClick={() => {
                  if (window.confirm(`Delete product "${editingProduct.name}"?`)) {
                    deleteMutation.mutate();
                  }
                }}
                className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 text-xs font-bold"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {deleteMutation.isPending ? 'Deleting...' : 'Delete Product'}
              </button>
            ) : (
              <span className="text-[11px] text-slate-500">
                {colors.length * selectedSizes.length} variant(s) will be created
              </span>
            )}

            <div className="flex items-center gap-2 ml-auto">
              <button
                type="button"
                onClick={onClose}
                className="px-3.5 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-100"
              >
                Cancel
              </button>
              <button
                type="submit"
                form="product-form-element"
                disabled={saveMutation.isPending}
                className="px-4 py-2 rounded-lg bg-navy hover:bg-navy-light disabled:opacity-50 text-white text-xs font-bold shadow-xs"
              >
                {saveMutation.isPending
                  ? 'Saving...'
                  : editingProduct
                    ? 'Save Changes'
                    : 'Save Product'}
              </button>
            </div>
          </div>
        </div>
      </div>

      <CategoryFormModal
        isOpen={quickCatOpen}
        onClose={() => setQuickCatOpen(false)}
        onSaved={(newCat) => {
          setCategoryId(newCat.id);
          setSelectedSizes(newCat.sizes);
        }}
      />
    </>
  );
}
