import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Eye, Search } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { ImageGalleryModal, ProductThumbnail } from '../../components/ImageGalleryModal';
import { CustomSelect } from '../../components/ui/CustomSelect';
import type { CategoryDto, CompanyDto, InventoryProductDto } from '../../types/inventory';
import { formatMrp } from '../../lib/price';

export function WorkerInventoryPage() {
  const [search, setSearch] = useState('');
  const [selectedCompanyId, setSelectedCompanyId] = useState('');
  const [selectedCategoryId, setSelectedCategoryId] = useState('');
  const [galleryState, setGalleryState] = useState<{
    images: string[];
    title: string;
    subtitle: string;
  } | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ['worker-inventory', search, selectedCompanyId, selectedCategoryId],
    queryFn: () => {
      const params = new URLSearchParams();
      if (search.trim()) params.set('q', search.trim());
      if (selectedCompanyId) params.set('companyId', selectedCompanyId);
      if (selectedCategoryId) params.set('categoryId', selectedCategoryId);
      const qs = params.toString();
      return apiFetch<{ products: InventoryProductDto[] }>(
        `/api/worker/inventory${qs ? `?${qs}` : ''}`
      );
    },
  });

  const companiesQuery = useQuery({
    queryKey: ['companies'],
    queryFn: () => apiFetch<{ companies: CompanyDto[] }>('/api/companies'),
  });

  const categoriesQuery = useQuery({
    queryKey: ['categories'],
    queryFn: () => apiFetch<{ categories: CategoryDto[] }>('/api/categories'),
  });

  const companies = companiesQuery.data?.companies ?? [];
  const categories = categoriesQuery.data?.categories ?? [];
  const products = data?.products ?? [];

  return (
    <section className="bg-white border border-slate-200 rounded-xl shadow-sm p-4 sm:p-6 space-y-4">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-navy flex items-center gap-2">
            <Eye className="w-5 h-5 text-amberB2B" />
            Live Inventory (Read-Only)
          </h2>
          <p className="text-xs text-slate-600">
            Shop staff can check live pack counts. Managing companies, categories, products,
            or updating stock is restricted to the Shop Admin.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <CustomSelect
            ariaLabel="Filter by Company"
            label="Filter by Company"
            value={selectedCompanyId}
            onChange={setSelectedCompanyId}
            options={[
              { value: '', label: 'All Companies' },
              ...companies.map((c) => ({ value: c.id, label: c.name })),
            ]}
          />

          <CustomSelect
            ariaLabel="Filter by Category"
            label="Filter by Category"
            value={selectedCategoryId}
            onChange={setSelectedCategoryId}
            options={[
              { value: '', label: 'All Categories' },
              ...categories.map((cat) => ({ value: cat.id, label: cat.name })),
            ]}
          />

          <div className="relative w-full">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search product or color..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full min-h-[42px] pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </div>
        </div>
      </div>

      {isLoading ? (
        <div className="py-8 text-center text-sm text-slate-500">Loading stock...</div>
      ) : products.length === 0 ? (
        <div className="py-8 text-center text-sm text-slate-500">No products found.</div>
      ) : (
        <div className="space-y-4">
          {products.map((product) => (
            <div key={product.id} className="border border-slate-200 rounded-lg overflow-hidden">
              <div className="bg-slate-50 px-4 py-2.5 border-b border-slate-200 flex flex-wrap justify-between items-center gap-2">
                <div className="flex items-center gap-2.5">
                  <ProductThumbnail
                    images={product.image_urls ?? []}
                    alt={product.name}
                    size="xs"
                    onClick={() => {
                      if ((product.image_urls ?? []).length > 0) {
                        setGalleryState({
                          images: product.image_urls,
                          title: `${product.company_name} — ${product.name}`,
                          subtitle: `HSN: ${product.hsn_code} • Pack of ${product.pieces_per_pack} pcs • ${formatMrp(product.mrp)}/pc`,
                        });
                      }
                    }}
                  />
                  <span className="px-2 py-0.5 rounded bg-navy/10 text-navy text-[11px] font-semibold">
                    {product.category_name}
                  </span>
                  <span className="font-bold text-sm text-navy">
                    {product.company_name} — {product.name}
                  </span>
                </div>
                <span className="text-xs text-slate-600 font-medium">
                  Pack of {product.pieces_per_pack} pcs • {formatMrp(product.mrp)} • Total:{' '}
                  <strong className="text-navy">{product.total_stock_packs ?? 0} pkts</strong>
                </span>
              </div>

              {/* Mobile Compact Stock Cards (< md) */}
              <div className="md:hidden divide-y divide-slate-200">
                {product.colors.map((color) => (
                  <div key={`${product.id}-${color}-mob`} className="p-3.5 space-y-2">
                    <div className="text-xs font-bold text-navy">{color}</div>
                    <div className="flex flex-wrap gap-1.5">
                      {product.selected_sizes.map((sz) => {
                        const v = product.variants.find(
                          (x) => x.color === color && x.size === sz
                        );
                        if (!v) return null;
                        const stock = v.stock_packs ?? 0;
                        return (
                          <span
                            key={sz}
                            className={`px-2 py-1 rounded border text-[11px] font-semibold ${
                              stock === 0
                                ? 'bg-red-50 border-red-200 text-red-700'
                                : 'bg-emerald-50 border-emerald-200 text-emerald-800'
                            }`}
                          >
                            {sz}: {stock}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>

              {/* Desktop Matrix Table (>= md) */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-100/70 text-slate-700">
                    <tr>
                      <th className="text-left px-3 py-2">Color</th>
                      {product.selected_sizes.map((sz) => (
                        <th key={sz} className="text-center px-2 py-2">
                          {sz}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {product.colors.map((color) => (
                      <tr key={`${product.id}-${color}`}>
                        <td className="px-3 py-2 font-semibold text-navy">{color}</td>
                        {product.selected_sizes.map((sz) => {
                          const v = product.variants.find(
                            (x) => x.color === color && x.size === sz
                          );
                          const stock = v?.stock_packs ?? 0;
                          return (
                            <td
                              key={sz}
                              className={`text-center px-2 py-2 font-semibold ${
                                !v
                                  ? 'text-slate-300'
                                  : stock === 0
                                    ? 'text-red-600'
                                    : 'text-emerald-700'
                              }`}
                            >
                              {v ? stock : '—'}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      )}

      <ImageGalleryModal
        isOpen={Boolean(galleryState)}
        images={galleryState?.images ?? []}
        title={galleryState?.title ?? ''}
        subtitle={galleryState?.subtitle}
        onClose={() => setGalleryState(null)}
      />
    </section>
  );
}
