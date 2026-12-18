import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeft,
  Building2,
  CheckCircle2,
  Pencil,
  Plus,
  Search,
  Tags,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import type {
  CategoryDto,
  CategoryProductDto,
  CategoryWithProductsDto,
} from '../types/inventory';
import { CategoryFormModal } from './CategoryFormModal';
import { ImageGalleryModal, ProductThumbnail } from './ImageGalleryModal';
import { ProductFormModal } from './ProductFormModal';
import { formatMrp } from '../lib/price';

interface CategoriesManagementViewProps {
  categories: CategoryDto[];
  onBack: () => void;
}

export function CategoriesManagementView({
  categories,
  onBack,
}: CategoriesManagementViewProps) {
  const [search, setSearch] = useState('');
  const [categoryModalOpen, setCategoryModalOpen] = useState(false);
  const [editingCategory, setEditingCategory] = useState<CategoryWithProductsDto | null>(null);
  const [editingProduct, setEditingProduct] = useState<CategoryProductDto | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [galleryState, setGalleryState] = useState<{
    images: string[];
    title: string;
    subtitle: string;
  } | null>(null);

  useEffect(() => {
    if (!toastMessage) return;
    const timer = window.setTimeout(() => setToastMessage(null), 4500);
    return () => window.clearTimeout(timer);
  }, [toastMessage]);

  const categoriesQuery = useQuery({
    queryKey: ['admin-categories-with-products'],
    queryFn: () =>
      apiFetch<{ categories: CategoryWithProductsDto[] }>('/api/admin/categories-with-products'),
  });

  const rows = categoriesQuery.data?.categories ?? [];

  const filteredCategories = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) {
      return rows.map((cat) => ({
        category: cat,
        visibleProducts: cat.products,
      }));
    }

    const result: Array<{
      category: CategoryWithProductsDto;
      visibleProducts: CategoryProductDto[];
    }> = [];

    for (const cat of rows) {
      const catMatch =
        cat.name.toLowerCase().includes(q) ||
        cat.sizes.some((sz) => sz.toLowerCase().includes(q));
      if (catMatch) {
        result.push({ category: cat, visibleProducts: cat.products });
        continue;
      }

      const matchingProducts = cat.products.filter(
        (p) =>
          p.name.toLowerCase().includes(q) || p.company.name.toLowerCase().includes(q)
      );
      if (matchingProducts.length > 0) {
        result.push({ category: cat, visibleProducts: matchingProducts });
      }
    }

    return result;
  }, [rows, search]);

  return (
    <div className="space-y-4">
      <section className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 shadow-sm space-y-4">
        {/* Top Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-navy"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to Companies
          </button>

          <button
            type="button"
            onClick={() => {
              setEditingCategory(null);
              setCategoryModalOpen(true);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-navy hover:bg-navy-light text-white text-xs sm:text-sm font-bold shadow-xs"
          >
            <Plus className="w-4 h-4" />
            Add Category
          </button>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-slate-100">
          <div className="min-w-0">
            <h2 className="text-lg sm:text-xl font-bold text-navy flex items-center gap-2">
              <Tags className="w-5 h-5 text-amberB2B shrink-0" />
              Categories
            </h2>
          </div>

          <div className="relative w-full sm:w-72">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              placeholder="Search category or product..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-navy"
            />
          </div>
        </div>

        {toastMessage && (
          <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 text-xs font-semibold text-emerald-800 flex items-center justify-between gap-2">
            <span className="flex items-center gap-2 min-w-0">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span className="truncate">{toastMessage}</span>
            </span>
            <button
              type="button"
              onClick={() => setToastMessage(null)}
              className="text-emerald-700 hover:text-emerald-900 shrink-0"
              aria-label="Dismiss"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Categories List */}
        {categoriesQuery.isLoading ? (
          <div className="py-12 text-center text-sm text-slate-500">Loading categories...</div>
        ) : filteredCategories.length === 0 ? (
          <div className="py-12 text-center space-y-2 border border-dashed border-slate-300 rounded-xl bg-slate-50">
            <Tags className="w-8 h-8 text-slate-400 mx-auto" />
            <div className="text-sm font-semibold text-navy">
              {search ? 'No categories or products match your search.' : 'No categories added yet.'}
            </div>
            {!search && (
              <p className="text-xs text-slate-500">
                Click &ldquo;+ Add Category&rdquo; above to define size grids for products.
              </p>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            {filteredCategories.map(({ category, visibleProducts }) => {
              const countSummary =
                category.product_count === 0
                  ? '0 products'
                  : `${category.product_count} ${
                      category.product_count === 1 ? 'product' : 'products'
                    } across ${category.company_count} ${
                      category.company_count === 1 ? 'company' : 'companies'
                    }`;

              return (
                <div
                  key={category.id}
                  className="border border-slate-200 rounded-xl bg-white shadow-xs overflow-hidden"
                >
                  {/* Category Header */}
                  <div className="bg-slate-50/90 border-b border-slate-200 px-3.5 sm:px-4 py-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <h3 className="font-bold text-navy text-sm sm:text-base truncate">
                        {category.name}
                      </h3>
                      <span className="px-2 py-0.5 rounded-full bg-white border border-slate-200 text-slate-600 text-[11px] font-semibold">
                        {countSummary}
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        setEditingCategory(category);
                        setCategoryModalOpen(true);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-navy/25 bg-white hover:bg-navy hover:text-white text-navy text-xs font-bold transition-colors shrink-0"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      Edit Category
                    </button>
                  </div>

                  {/* Size Chips */}
                  <div className="px-3.5 sm:px-4 py-2.5 border-b border-slate-100 flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 mr-1">
                      Sizes:
                    </span>
                    {category.sizes.map((sz) => (
                      <span
                        key={sz}
                        className="px-2 py-0.5 rounded-full bg-navy/10 text-navy text-[11px] font-bold"
                      >
                        {sz}
                      </span>
                    ))}
                  </div>

                  {/* Cross-Company Products under this Category */}
                  <div className="p-3.5 sm:p-4">
                    {visibleProducts.length === 0 ? (
                      <p className="text-xs text-slate-500">
                        No products assigned to this category yet.
                      </p>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                        {visibleProducts.map((product) => (
                          <div
                            key={product.id}
                            className="flex items-center gap-2.5 p-2.5 rounded-xl border border-slate-200 bg-white hover:border-navy/30 transition-colors min-w-0"
                          >
                            <ProductThumbnail
                              images={product.image_urls ?? []}
                              alt={product.name}
                              size="sm"
                              onClick={() => {
                                if ((product.image_urls ?? []).length > 0) {
                                  setGalleryState({
                                    images: product.image_urls,
                                    title: `${product.company_name} — ${product.name}`,
                                    subtitle: `${category.name} • Pack of ${product.pieces_per_pack} pcs • ${formatMrp(product.mrp)}`,
                                  });
                                }
                              }}
                            />

                            <div className="min-w-0 flex-1 space-y-0.5">
                              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 text-amberB2B text-[10px] font-bold max-w-full truncate">
                                  <Building2 className="w-2.5 h-2.5 shrink-0" />
                                  <span className="truncate">{product.company.name}</span>
                                </span>
                              </div>
                              <div className="font-bold text-navy text-xs sm:text-sm truncate">
                                {product.name}
                              </div>
                              <div className="flex flex-wrap items-center gap-x-2 text-[11px] text-slate-600">
                                <span className="font-semibold text-navy">
                                  {formatMrp(product.mrp, 0)}
                                </span>
                                <span>Pack of {product.pieces_per_pack}</span>
                              </div>
                              <div className="text-[10px] text-slate-500 truncate">
                                {product.active_color_count} color
                                {product.active_color_count !== 1 ? 's' : ''} •{' '}
                                {product.active_size_count} size
                                {product.active_size_count !== 1 ? 's' : ''}
                              </div>
                            </div>

                            <button
                              type="button"
                              onClick={() => setEditingProduct(product)}
                              className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-slate-50 hover:bg-slate-100 text-navy text-[11px] font-semibold"
                            >
                              <Pencil className="w-3 h-3" />
                              Edit
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <CategoryFormModal
        isOpen={categoryModalOpen}
        editingCategory={editingCategory}
        onClose={() => {
          setCategoryModalOpen(false);
          setEditingCategory(null);
        }}
        onSaved={(saved, mode) => {
          setToastMessage(
            mode === 'edit'
              ? `Updated category "${saved.name}" (${saved.sizes.length} sizes).`
              : `Created category "${saved.name}".`
          );
        }}
      />

      <ProductFormModal
        isOpen={Boolean(editingProduct)}
        companyId={editingProduct?.company_id ?? ''}
        companyName={editingProduct?.company_name ?? ''}
        categories={categories}
        editingProduct={editingProduct}
        onClose={() => setEditingProduct(null)}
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
