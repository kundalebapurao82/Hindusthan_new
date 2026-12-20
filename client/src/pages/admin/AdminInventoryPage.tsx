import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  Boxes,
  Building2,
  ChevronRight,
  ImageIcon,
  Pencil,
  Plus,
  Search,
  Tags,
  Trash2,
} from 'lucide-react';
import { CategoriesManagementView } from '../../components/CategoriesManagementView';
import { CompanyFormModal } from '../../components/CompanyFormModal';
import { ImageGalleryModal } from '../../components/ImageGalleryModal';
import { ProductFormModal } from '../../components/ProductFormModal';
import { PageHeader } from '../../components/ui/PageHeader';
import { CardGridSkeleton } from '../../components/ui/Skeleton';
import { ApiError, apiFetch, resolveAssetUrl } from '../../lib/api';
import type { CategoryDto, CompanyDto, InventoryProductDto } from '../../types/inventory';
import { formatMrp, staffBillingRate } from '../../lib/price';


export function AdminInventoryPage() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const selectedCompanyId = searchParams.get('company');
  const showCategories = !selectedCompanyId && searchParams.get('view') === 'categories';

  const openCompanyStep = (companyId: string) => {
    setSearchParams({ company: companyId });
  };

  const openCategoriesStep = () => {
    setSearchParams({ view: 'categories' });
  };

  const goBackToCompanies = () => {
    const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (idx > 0) {
      navigate(-1);
    } else {
      setSearchParams({}, { replace: true });
    }
  };

  const [companySearch, setCompanySearch] = useState('');
  const [productSearch, setProductSearch] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);

  // Modals
  const [companyModalOpen, setCompanyModalOpen] = useState(false);
  const [editingCompany, setEditingCompany] = useState<CompanyDto | null>(null);
  const [productModalOpen, setProductModalOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<InventoryProductDto | null>(null);

  const [galleryState, setGalleryState] = useState<{
    images: string[];
    title: string;
    subtitle: string;
  } | null>(null);

  const companiesQuery = useQuery({
    queryKey: ['companies'],
    queryFn: () => apiFetch<{ companies: CompanyDto[] }>('/api/companies'),
  });

  const categoriesQuery = useQuery({
    queryKey: ['categories'],
    queryFn: () => apiFetch<{ categories: CategoryDto[] }>('/api/categories'),
  });

  const companyProductsQuery = useQuery({
    queryKey: ['company-products', selectedCompanyId, productSearch],
    enabled: Boolean(selectedCompanyId),
    queryFn: () => {
      const qs = productSearch.trim()
        ? `?search=${encodeURIComponent(productSearch.trim())}`
        : '';
      return apiFetch<{
        company: { id: string; name: string; image_url: string | null };
        products: InventoryProductDto[];
      }>(`/api/companies/${selectedCompanyId}/products${qs}`);
    },
  });

  const deleteCompanyMutation = useMutation({
    mutationFn: (id: string) =>
      apiFetch<{ message: string }>(`/api/admin/companies/${id}`, {
        method: 'DELETE',
      }),
    onSuccess: () => {
      setActionError(null);
      setSearchParams({}, { replace: true });
      void queryClient.invalidateQueries({ queryKey: ['companies'] });
      void queryClient.invalidateQueries({ queryKey: ['stock-products'] });
    },
    onError: (err) => {
      setActionError(err instanceof ApiError ? err.message : 'Unable to delete company');
    },
  });

  const companies = companiesQuery.data?.companies ?? [];
  const categories = categoriesQuery.data?.categories ?? [];

  const filteredCompanies = useMemo(() => {
    const q = companySearch.trim().toLowerCase();
    if (!q) return companies;
    return companies.filter((c) => c.name.toLowerCase().includes(q));
  }, [companies, companySearch]);

  const activeCompany = useMemo(
    () => companies.find((c) => c.id === selectedCompanyId) ?? null,
    [companies, selectedCompanyId]
  );

  // --- LEVEL 1B: CATEGORIES MANAGEMENT VIEW ---
  if (!selectedCompanyId && showCategories) {
    return (
      <CategoriesManagementView
        categories={categories}
        onBack={goBackToCompanies}
      />
    );
  }

  // --- LEVEL 1: COMPANIES VIEW ---
  if (!selectedCompanyId) {
    const showCategoriesCard =
      !companySearch.trim() ||
      'categories'.includes(companySearch.trim().toLowerCase());

    return (
      <div className="space-y-4">
        <PageHeader
          icon={Boxes}
          title="Inventory Management"
          subtitle="Manage garment brands, categories, styles, MRP, HSN codes, and SKU grids"
          breadcrumbs={
            <div className="flex items-center gap-1 text-xs font-medium text-slate-500">
              <span className="text-[#1E3A5F] font-semibold">Companies</span>
              <ChevronRight className="w-3.5 h-3.5" />
              <span>Categories</span>
              <ChevronRight className="w-3.5 h-3.5" />
              <span>Products</span>
              <ChevronRight className="w-3.5 h-3.5" />
              <span>SKUs</span>
            </div>
          }
          actions={
            <button
              type="button"
              onClick={() => {
                setEditingCompany(null);
                setCompanyModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#C2410C] hover:bg-[#9A3412] text-white text-xs sm:text-sm font-semibold shadow-xs transition-colors"
            >
              <Plus className="w-4 h-4" />
              + Add Company
            </button>
          }
        />

        <section className="bg-white border border-slate-200/80 rounded-2xl p-4 sm:p-5 shadow-xs space-y-4">
          <div className="relative w-full">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search garment brands, companies, or categories..."
              value={companySearch}
              onChange={(e) => setCompanySearch(e.target.value)}
              className="w-full h-10 pl-10 pr-3 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]/20 focus:border-[#1E3A5F]"
            />
          </div>

          {companiesQuery.isLoading ? (
            <CardGridSkeleton count={5} colsClass="grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5" />
          ) : (
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
                {showCategoriesCard && (
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={openCategoriesStep}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        openCategoriesStep();
                      }
                    }}
                    className="group relative border border-amberB2B/45 hover:border-amberB2B rounded-xl bg-gradient-to-br from-amber-50/80 via-white to-slate-50 overflow-hidden shadow-xs hover:shadow-md transition-all cursor-pointer flex flex-col"
                  >
                    <span className="absolute top-2 right-2 z-10 inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-amber-100/90 border border-amber-200 text-[10px] font-bold text-amberB2B">
                      Manage
                    </span>

                    <div className="aspect-square flex flex-col items-center justify-center gap-2 p-3 border-b border-amber-100/80">
                      <div className="w-12 h-12 rounded-2xl bg-navy/10 border border-navy/15 flex items-center justify-center group-hover:scale-105 transition-transform">
                        <Tags className="w-6 h-6 text-amberB2B" />
                      </div>
                      {categories.length > 0 && (
                        <div className="flex flex-wrap justify-center gap-1 max-w-full px-1">
                          {categories.slice(0, 2).map((cat) => (
                            <span
                              key={cat.id}
                              className="px-1.5 py-0.5 rounded bg-white/90 border border-slate-200 text-[10px] font-semibold text-navy truncate max-w-[85px]"
                            >
                              {cat.name}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="p-2.5 sm:p-3">
                      <h3 className="font-bold text-navy text-xs sm:text-sm truncate">
                        Categories
                      </h3>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        {categories.length}{' '}
                        {categories.length === 1 ? 'category' : 'categories'}
                      </p>
                    </div>
                  </div>
                )}

                {filteredCompanies.map((company) => (
                  <div
                    key={company.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      setActionError(null);
                      setProductSearch('');
                      openCompanyStep(company.id);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setActionError(null);
                        setProductSearch('');
                        openCompanyStep(company.id);
                      }
                    }}
                    className="group relative border border-slate-200 hover:border-navy/40 rounded-xl bg-white overflow-hidden shadow-xs hover:shadow-md transition-all cursor-pointer flex flex-col"
                  >
                    {/* Edit button */}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setEditingCompany(company);
                        setCompanyModalOpen(true);
                      }}
                      className="absolute top-2 right-2 z-10 inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white/95 hover:bg-white border border-slate-200 shadow-xs text-[11px] font-semibold text-slate-700 hover:text-navy"
                      aria-label={`Edit ${company.name}`}
                    >
                      <Pencil className="w-3 h-3" />
                      <span className="hidden sm:inline">Edit</span>
                    </button>

                    {/* Square Image Area */}
                    <div className="aspect-square bg-slate-50 flex items-center justify-center overflow-hidden border-b border-slate-100">
                      {company.image_url ? (
                        <img
                          src={resolveAssetUrl(company.image_url)}
                          alt={company.name}
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                        />
                      ) : (
                        <Building2 className="w-10 h-10 text-slate-300" />
                      )}
                    </div>

                    {/* Card Footer */}
                    <div className="p-2.5 sm:p-3">
                      <h3 className="font-bold text-navy text-xs sm:text-sm truncate">
                        {company.name}
                      </h3>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        {company.product_count}{' '}
                        {company.product_count === 1 ? 'product' : 'products'}
                      </p>
                    </div>
                  </div>
                ))}
              </div>

              {filteredCompanies.length === 0 && (
                <div className="py-8 text-center space-y-2 border border-dashed border-slate-300 rounded-xl bg-slate-50">
                  <Building2 className="w-7 h-7 text-slate-400 mx-auto" />
                  <div className="text-sm font-semibold text-navy">
                    {companySearch ? 'No companies match your search.' : 'No companies added yet.'}
                  </div>
                </div>
              )}
            </div>
          )}
        </section>

        <CompanyFormModal
          isOpen={companyModalOpen}
          editingCompany={editingCompany}
          onClose={() => setCompanyModalOpen(false)}
          onDeleted={(id) => {
            if (selectedCompanyId === id) setSearchParams({}, { replace: true });
          }}
        />
      </div>
    );
  }

  // --- LEVEL 2: COMPANY PRODUCTS VIEW ---
  const companyHeader = companyProductsQuery.data?.company ?? activeCompany;
  const products = companyProductsQuery.data?.products ?? [];

  return (
    <div className="space-y-4">
      <PageHeader
        icon={Boxes}
        title={companyHeader?.name ?? 'Company Catalog'}
        subtitle={`${products.length} ${products.length === 1 ? 'product' : 'products'} in this brand`}
        breadcrumbs={
          <div className="flex items-center gap-1 text-xs font-medium text-slate-500">
            <button
              type="button"
              onClick={() => {
                setProductSearch('');
                setActionError(null);
                goBackToCompanies();
              }}
              className="hover:text-[#1E3A5F] hover:underline"
            >
              Companies
            </button>
            <ChevronRight className="w-3.5 h-3.5" />
            <span className="text-[#1E3A5F] font-semibold truncate max-w-[160px]">
              {companyHeader?.name ?? 'Company'}
            </span>
            <ChevronRight className="w-3.5 h-3.5" />
            <span>Products &amp; SKUs</span>
          </div>
        }
        actions={
          <button
            type="button"
            onClick={() => {
              setEditingProduct(null);
              setProductModalOpen(true);
            }}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#C2410C] hover:bg-[#9A3412] text-white text-xs sm:text-sm font-semibold shadow-xs shrink-0"
          >
            <Plus className="w-4 h-4" />
            + Add New Product
          </button>
        }
      />

      <section className="bg-white border border-slate-200/80 rounded-2xl p-4 sm:p-5 shadow-xs space-y-4">
        {/* Top Bar */}
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => {
                setProductSearch('');
                setActionError(null);
                goBackToCompanies();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back to Companies
            </button>

            <div className="flex items-center gap-2">
              {activeCompany && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingCompany(activeCompany);
                      setCompanyModalOpen(true);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                    Edit Company
                  </button>
                  <button
                    type="button"
                    disabled={deleteCompanyMutation.isPending}
                    onClick={() => {
                      if (
                        window.confirm(
                          `Delete "${activeCompany.name}" and all its products?`
                        )
                      ) {
                        deleteCompanyMutation.mutate(activeCompany.id);
                      }
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 text-xs font-semibold"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Delete
                  </button>
                </>
              )}
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-slate-100">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-11 h-11 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-center overflow-hidden shrink-0">
                {companyHeader?.image_url ? (
                  <img
                    src={resolveAssetUrl(companyHeader.image_url)}
                    alt={companyHeader.name}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <Building2 className="w-5 h-5 text-slate-400" />
                )}
              </div>
              <div className="relative flex-1 sm:min-w-[320px]">
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="Search products, HSN, or colors..."
                  value={productSearch}
                  onChange={(e) => setProductSearch(e.target.value)}
                  className="w-full h-10 pl-10 pr-3 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]/20 focus:border-[#1E3A5F]"
                />
              </div>
            </div>
          </div>
        </div>

        {actionError && (
          <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs text-red-700 font-medium">
            {actionError}
          </div>
        )}

        {/* Compact Square/Rectangular Product Grid */}
        {companyProductsQuery.isLoading ? (
          <CardGridSkeleton count={5} colsClass="grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5" />
        ) : products.length === 0 ? (
          <div className="py-12 text-center space-y-2 border border-dashed border-slate-300 rounded-xl bg-slate-50">
            <ImageIcon className="w-8 h-8 text-slate-400 mx-auto" />
            <div className="text-sm font-semibold text-navy">
              {productSearch
                ? 'No matching products under this company.'
                : 'No products added to this company yet.'}
            </div>
            {!productSearch && (
              <p className="text-xs text-slate-500">
                Click &ldquo;+ Add New Product&rdquo; to register styles, MRP, colors, and sizes.
              </p>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
            {products.map((product) => {
              const cover = product.image_urls[0];
              const extraPhotos = product.image_urls.length > 1 ? product.image_urls.length - 1 : 0;
              const billingRate = staffBillingRate(product);

              return (
                <div
                  key={product.id}
                  className="border border-slate-200 rounded-xl bg-white overflow-hidden shadow-xs hover:shadow-md transition-all flex flex-col"
                >
                  {/* Square Product Image (clickable to open ImageGalleryModal) */}
                  <div className="relative aspect-square bg-slate-50 border-b border-slate-100">
                    {cover ? (
                      <button
                        type="button"
                        onClick={() =>
                          setGalleryState({
                            images: product.image_urls,
                            title: `${product.company_name} — ${product.name}`,
                            subtitle: `${product.category_name} • Pack of ${product.pieces_per_pack} pcs • ${formatMrp(product.mrp)}`,
                          })
                        }
                        className="w-full h-full block cursor-pointer group"
                      >
                        <img
                          src={resolveAssetUrl(cover)}
                          alt={product.name}
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                        />
                        {extraPhotos > 0 && (
                          <span className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded bg-navy/85 text-white text-[10px] font-bold">
                            +{extraPhotos}
                          </span>
                        )}
                      </button>
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-slate-300">
                        <ImageIcon className="w-8 h-8" />
                      </div>
                    )}

                    <span className="absolute top-2 left-2 px-2 py-0.5 rounded-md bg-white/95 border border-slate-200 text-navy text-[10px] font-bold shadow-xs">
                      {product.category_name}
                    </span>
                  </div>

                  {/* Card Body */}
                  <div className="p-2.5 sm:p-3 flex-1 flex flex-col justify-between gap-2 text-xs">
                    <div className="space-y-1">
                      <h3 className="font-bold text-navy text-xs sm:text-sm leading-tight truncate">
                        {product.name}
                      </h3>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
                        <span className="font-bold text-navy">
                          {formatMrp(product.mrp, 0)}
                        </span>
                        <span className="text-slate-500">
                          Pack of {product.pieces_per_pack}
                        </span>
                      </div>
                      {billingRate !== null && billingRate !== product.mrp && (
                        <div className="text-[10px] text-emerald-700 font-semibold">
                          Rate ₹{billingRate.toFixed(2)}
                          {product.rate_is_manual
                            ? ' (manual)'
                            : (product.markdown_pct ?? 0) > 0
                              ? ` (−${product.markdown_pct}%)`
                              : ''}
                        </div>
                      )}
                      <div className="text-[10px] text-slate-500 line-clamp-1">
                        {product.colors.length} color{product.colors.length !== 1 ? 's' : ''} •{' '}
                        {product.selected_sizes.join(', ')}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        setEditingProduct(product);
                        setProductModalOpen(true);
                      }}
                      className="w-full inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-slate-50 hover:bg-slate-100 text-navy text-[11px] font-semibold"
                    >
                      <Pencil className="w-3 h-3" />
                      Edit
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <CompanyFormModal
        isOpen={companyModalOpen}
        editingCompany={editingCompany}
        onClose={() => setCompanyModalOpen(false)}
        onDeleted={() => setSearchParams({}, { replace: true })}
      />

      <ProductFormModal
        isOpen={productModalOpen}
        companyId={selectedCompanyId}
        companyName={companyHeader?.name ?? ''}
        categories={categories}
        editingProduct={editingProduct}
        onClose={() => setProductModalOpen(false)}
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
