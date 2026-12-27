import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import {
  Boxes,
  Check,
  Clock,
  Copy,
  FileDown,
  FileSpreadsheet,
  Layers,
  RotateCcw,
  Store,
  Table2,
  Trash2,
  X,
} from 'lucide-react';
import { ApiError, apiFetch } from '../lib/api';
import { fetchAuthorizedDownload, triggerBlobDownload } from '../lib/pdfDownload';
import { useBackClose } from '../hooks/useBackClose';
import type { OrderStatus } from '../utils/orderStatus';
import { ProductThumbnail } from './ImageGalleryModal';
import { CustomSelect } from './ui/CustomSelect';
import { SearchAutocomplete } from './ui/SearchAutocomplete';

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
    companies?: Array<{ id: string; name: string }>;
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

interface PendingMatrixBreakdownEntry {
  partyId: string;
  partyName: string;
  orderCode: string;
  orderId: string;
  color: string;
  packs: number;
  stockPacks: number;
}

interface PendingMatrixRow {
  rowKey: string;
  companyId: string;
  companyName: string;
  productId: string;
  productName: string;
  color: string | null;
  piecesPerPack: number;
  sizeTotals: Record<string, number>;
  sizeBreakdowns: Record<string, PendingMatrixBreakdownEntry[]>;
  totalPendingPacks: number;
  totalPendingPieces: number;
  partyCount: number;
}

interface MasterPendingMatrixResponse {
  groupByColor: boolean;
  sizes: string[];
  rows: PendingMatrixRow[];
  totals: {
    columnTotals: Record<string, number>;
    grandTotalPacks: number;
    grandTotalPieces: number;
    totalRows: number;
  };
  filters: {
    companies: Array<{ id: string; name: string }>;
    parties: Array<{ id: string; firmName: string; ownerName: string }>;
    products: Array<{ id: string; name: string; companyName: string }>;
    sizes: string[];
  };
}

interface InspectedCell {
  row: PendingMatrixRow;
  size: string;
  totalPacks: number;
  entries: PendingMatrixBreakdownEntry[];
}

interface MasterPendingPanelProps {
  onSelectOrder: (orderId: string) => void;
  onOpenGallery: (gallery: {
    images: string[];
    title: string;
    subtitle: string;
  }) => void;
}

type PendingTab = 'parties' | 'products' | 'sheet';

function parsePendingTab(raw: string | null): PendingTab {
  if (raw === 'products') return 'products';
  if (raw === 'sheet') return 'sheet';
  return 'parties';
}

export function MasterPendingPanel({
  onSelectOrder,
  onOpenGallery,
}: MasterPendingPanelProps) {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const urlTab = searchParams.get('tab');
  const [activeTab, setActiveTab] = useState<PendingTab>(parsePendingTab(urlTab));

  useEffect(() => {
    setActiveTab(parsePendingTab(urlTab));
  }, [urlTab]);
  const [search, setSearch] = useState('');
  const [companyId, setCompanyId] = useState('');
  const [partyId, setPartyId] = useState('');
  const [productId, setProductId] = useState('');
  const [size, setSize] = useState('');
  const [groupByColor, setGroupByColor] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);
  const [exportingFormat, setExportingFormat] = useState<'xlsx' | 'pdf' | null>(null);
  const [copiedWhatsApp, setCopiedWhatsApp] = useState(false);
  const [inspectedCell, setInspectedCell] = useState<InspectedCell | null>(null);

  useBackClose(Boolean(inspectedCell), () => setInspectedCell(null));

  const queryParams = useMemo(() => {
    const params = new URLSearchParams();
    if (activeTab === 'products' && partyId) params.set('partyId', partyId);
    if (activeTab === 'parties' && productId) params.set('productId', productId);
    if (size) params.set('size', size);
    if (search.trim()) params.set('search', search.trim());
    const qs = params.toString();
    return qs ? `?${qs}` : '';
  }, [activeTab, partyId, productId, size, search]);

  const matrixQueryParams = useMemo(() => {
    const params = new URLSearchParams();
    if (companyId) params.set('companyId', companyId);
    if (partyId) params.set('partyId', partyId);
    if (search.trim()) params.set('search', search.trim());
    if (groupByColor) params.set('groupByColor', 'true');
    const qs = params.toString();
    return qs ? `?${qs}` : '';
  }, [companyId, partyId, search, groupByColor]);

  const pendingQuery = useQuery({
    queryKey: ['master-pending', queryParams],
    queryFn: () => apiFetch<MasterPendingResponse>(`/api/pending-items${queryParams}`),
  });

  const matrixQuery = useQuery({
    queryKey: ['master-pending', 'matrix', matrixQueryParams],
    enabled: activeTab === 'sheet',
    queryFn: () =>
      apiFetch<MasterPendingMatrixResponse>(`/api/pending-items/matrix${matrixQueryParams}`),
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
      (activeTab === 'sheet'
        ? companyId || partyId
        : size || (activeTab === 'parties' ? productId : partyId))
  );

  const clearFilters = () => {
    setSearch('');
    setCompanyId('');
    setPartyId('');
    setProductId('');
    setSize('');
  };

  const switchTab = (next: PendingTab) => {
    if (next === activeTab) return;
    setActiveTab(next);
    setSearch('');
    setCompanyId('');
    setPartyId('');
    setProductId('');
    setSize('');
    setFeedback(null);
    setInspectedCell(null);
    const params = new URLSearchParams(searchParams);
    params.set('tab', next);
    setSearchParams(params);
  };

  const matrixData = matrixQuery.data;
  const matrixFilterOptions = matrixData?.filters ?? {
    companies: filterOptions.companies ?? [],
    parties: filterOptions.parties,
    products: filterOptions.products,
    sizes: filterOptions.sizes,
  };

  const handleExportMatrix = async (format: 'xlsx' | 'pdf') => {
    setExportingFormat(format);
    setFeedback(null);
    try {
      const endpoint = `/api/pending-items/export/matrix.${format}${matrixQueryParams}`;
      const { blob, filename } = await fetchAuthorizedDownload(
        endpoint,
        `Master_Pending_Sheet.${format}`
      );
      triggerBlobDownload(blob, filename);
    } catch (err) {
      setFeedback({
        type: 'err',
        msg: err instanceof Error ? err.message : `Failed to export ${format.toUpperCase()}`,
      });
    } finally {
      setExportingFormat(null);
    }
  };

  const handleCopyWhatsApp = async () => {
    if (!matrixData || matrixData.rows.length === 0) return;
    const selectedBrand = companyId
      ? matrixFilterOptions.companies.find((c) => c.id === companyId)?.name
      : null;
    const lines: string[] = [
      `*Master Pending Sheet*${selectedBrand ? ` (${selectedBrand})` : ''}`,
      '',
    ];
    for (const r of matrixData.rows) {
      const sizeParts = matrixData.sizes
        .filter((sz) => (r.sizeTotals[sz] ?? 0) > 0)
        .map((sz) => `${sz}(${r.sizeTotals[sz]})`);
      const label = r.color
        ? `${r.companyName} ${r.productName} [${r.color}]`
        : `${r.companyName} ${r.productName}`;
      lines.push(`${label}: ${sizeParts.join(', ')} = ${r.totalPendingPacks} packs`);
    }
    lines.push('');
    lines.push(
      `*Grand Total: ${matrixData.totals.grandTotalPacks} packs (${matrixData.totals.grandTotalPieces} pcs)*`
    );

    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopiedWhatsApp(true);
      setFeedback({ type: 'ok', msg: 'Copied for WhatsApp — ready to paste to factory.' });
      window.setTimeout(() => setCopiedWhatsApp(false), 2500);
    } catch {
      setFeedback({ type: 'err', msg: 'Could not copy to clipboard. Please try again.' });
    }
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

        {/* 3-Button Segmented Toggle */}
        <div className="grid grid-cols-1 sm:inline-flex bg-slate-100 p-1 rounded-xl border border-slate-200 shrink-0 gap-1 sm:gap-0">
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
            <span className="truncate">By Parties</span>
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
            <span className="truncate">By Products</span>
          </button>
          <button
            type="button"
            onClick={() => switchTab('sheet')}
            className={`inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold transition-colors ${
              activeTab === 'sheet'
                ? 'bg-navy text-white shadow-xs'
                : 'text-slate-600 hover:text-navy'
            }`}
          >
            <Table2 className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">Pending Sheet (Size Matrix)</span>
          </button>
        </div>
      </div>

      {/* Tab-Specific Filter Bar */}
      {activeTab === 'sheet' ? (
        <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-2.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2.5 items-center">
            <SearchAutocomplete
              value={search}
              onChange={setSearch}
              options={[
                ...matrixFilterOptions.companies.map((c) => ({ value: c.name, label: c.name, sublabel: 'Brand' })),
                ...matrixFilterOptions.parties.map((p) => ({ value: p.firmName, label: p.firmName, sublabel: 'Party' })),
                ...matrixFilterOptions.products.map((pr) => ({ value: pr.name, label: pr.name, sublabel: 'Product' })),
              ].filter((item, idx, arr) => arr.findIndex((x) => x.value === item.value) === idx)}
              placeholder="Search brand, product, color, party..."
              className="lg:col-span-4"
            />

            <div className="lg:col-span-3">
              <CustomSelect
                ariaLabel="Filter by brand or company"
                label="Brand / Company"
                value={companyId}
                onChange={setCompanyId}
                searchable
                options={[
                  { value: '', label: 'All Brands / Companies' },
                  ...matrixFilterOptions.companies.map((c) => ({
                    value: c.id,
                    label: c.name,
                  })),
                ]}
              />
            </div>

            <div className={hasActiveFilter ? 'lg:col-span-3' : 'lg:col-span-5'}>
              <CustomSelect
                ariaLabel="Filter by party"
                label="Party"
                value={partyId}
                onChange={setPartyId}
                searchable
                options={[
                  { value: '', label: 'All Parties' },
                  ...matrixFilterOptions.parties.map((r) => ({
                    value: r.id,
                    label: `${r.firmName}${r.ownerName ? ` (${r.ownerName})` : ''}`,
                  })),
                ]}
              />
            </div>

            {hasActiveFilter && (
              <div className="lg:col-span-2">
                <button
                  type="button"
                  onClick={clearFilters}
                  className="w-full min-h-[40px] inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-navy"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Reset</span>
                </button>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-200/70">
            {/* View Toggle Pill */}
            <div className="inline-flex bg-white p-0.5 rounded-lg border border-slate-200">
              <button
                type="button"
                onClick={() => setGroupByColor(false)}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors ${
                  !groupByColor
                    ? 'bg-[#1E3A5F] text-white'
                    : 'text-slate-600 hover:text-navy'
                }`}
              >
                Product-Wise
              </button>
              <button
                type="button"
                onClick={() => setGroupByColor(true)}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors ${
                  groupByColor
                    ? 'bg-[#1E3A5F] text-white'
                    : 'text-slate-600 hover:text-navy'
                }`}
              >
                Product + Color
              </button>
            </div>

            {/* Right-Aligned Action Buttons */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!matrixData || matrixData.rows.length === 0}
                onClick={handleCopyWhatsApp}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-semibold disabled:opacity-50 transition-colors"
              >
                {copiedWhatsApp ? (
                  <Check className="w-3.5 h-3.5" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                {copiedWhatsApp ? 'Copied!' : 'WhatsApp Copy'}
              </button>
              <button
                type="button"
                disabled={exportingFormat !== null || !matrixData || matrixData.rows.length === 0}
                onClick={() => void handleExportMatrix('xlsx')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-[#1E3A5F] text-xs font-semibold disabled:opacity-50 transition-colors"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                {exportingFormat === 'xlsx' ? 'Exporting...' : 'Excel (.xlsx)'}
              </button>
              <button
                type="button"
                disabled={exportingFormat !== null || !matrixData || matrixData.rows.length === 0}
                onClick={() => void handleExportMatrix('pdf')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 text-xs font-semibold disabled:opacity-50 transition-colors"
              >
                <FileDown className="w-3.5 h-3.5" />
                {exportingFormat === 'pdf' ? 'Generating...' : 'Print / PDF'}
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2.5 items-center">
            <SearchAutocomplete
              value={search}
              onChange={setSearch}
              options={[
                ...filterOptions.parties.map((p) => ({ value: p.firmName, label: p.firmName, sublabel: 'Party' })),
                ...filterOptions.products.map((pr) => ({ value: pr.name, label: pr.name, sublabel: 'Product' })),
              ].filter((item, idx, arr) => arr.findIndex((x) => x.value === item.value) === idx)}
              placeholder={
                activeTab === 'parties'
                  ? 'Search party, owner, product, or order...'
                  : 'Search product, company, or order...'
              }
              className="lg:col-span-5"
            />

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
      )}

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

      {activeTab === 'sheet' ? (
        matrixQuery.isLoading ? (
          <div className="py-10 text-center text-sm text-slate-500">
            Building size matrix...
          </div>
        ) : !matrixData || matrixData.rows.length === 0 ? (
          <div className="py-10 text-center space-y-1.5 border border-dashed border-slate-300 rounded-xl bg-slate-50">
            <Table2 className="w-7 h-7 text-slate-400 mx-auto" />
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
        ) : (
          <div className="border border-slate-200 rounded-xl overflow-hidden bg-white">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-xs sm:text-[13px]">
                <thead>
                  <tr className="bg-[#1E3A5F] text-white">
                    <th className="sticky left-0 z-20 bg-[#1E3A5F] text-left px-3 py-2.5 font-bold whitespace-nowrap min-w-[180px] border-r border-white/15">
                      Brand / Product
                    </th>
                    {matrixData.groupByColor && (
                      <th className="sticky left-[180px] z-20 bg-[#1E3A5F] text-left px-3 py-2.5 font-bold whitespace-nowrap min-w-[100px] border-r border-white/15">
                        Color
                      </th>
                    )}
                    {matrixData.sizes.map((sz) => (
                      <th
                        key={sz}
                        className="px-2.5 py-2.5 text-center font-bold whitespace-nowrap min-w-[56px] border-r border-white/10"
                      >
                        {sz}
                      </th>
                    ))}
                    <th className="px-3 py-2.5 text-right font-bold whitespace-nowrap bg-[#172E4D] border-l border-white/20">
                      Total Packs
                    </th>
                    <th className="px-3 py-2.5 text-right font-semibold whitespace-nowrap bg-[#172E4D] text-white/85">
                      Total Pcs
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {matrixData.rows.map((row, idx) => {
                    const rowBg = idx % 2 === 1 ? 'bg-slate-50/70' : 'bg-white';
                    return (
                      <tr key={row.rowKey} className={`${rowBg} hover:bg-indigo-50/30 transition-colors`}>
                        <td
                          className={`sticky left-0 z-10 ${rowBg} px-3 py-2.5 border-r border-slate-200 align-middle`}
                        >
                          <div className="text-[10px] font-bold uppercase tracking-wider text-amberB2B leading-tight">
                            {row.companyName}
                          </div>
                          <div className="font-semibold text-navy leading-snug">
                            {row.productName}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            {row.partyCount} part{row.partyCount === 1 ? 'y' : 'ies'} • {row.piecesPerPack} pcs/pkt
                          </div>
                        </td>
                        {matrixData.groupByColor && (
                          <td
                            className={`sticky left-[180px] z-10 ${rowBg} px-3 py-2.5 font-medium text-slate-700 border-r border-slate-200 whitespace-nowrap`}
                          >
                            {row.color ?? '—'}
                          </td>
                        )}
                        {matrixData.sizes.map((sz) => {
                          const packs = row.sizeTotals[sz] ?? 0;
                          const entries = row.sizeBreakdowns[sz] ?? [];
                          return (
                            <td
                              key={sz}
                              className="px-1.5 py-2 text-center border-r border-slate-100 whitespace-nowrap"
                            >
                              {packs > 0 ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setInspectedCell({
                                      row,
                                      size: sz,
                                      totalPacks: packs,
                                      entries,
                                    })
                                  }
                                  title="Click to see party & order breakdown"
                                  className="min-w-[36px] px-2 py-1 rounded-md tabular-nums font-semibold text-[#1E3A5F] bg-indigo-50/70 hover:bg-indigo-100 transition-colors"
                                >
                                  {packs}
                                </button>
                              ) : (
                                <span className="text-slate-300 select-none">—</span>
                              )}
                            </td>
                          );
                        })}
                        <td className="px-3 py-2.5 text-right font-bold text-[#1E3A5F] bg-indigo-50/50 tabular-nums whitespace-nowrap border-l border-slate-200">
                          {row.totalPendingPacks}
                        </td>
                        <td className="px-3 py-2.5 text-right text-slate-500 tabular-nums whitespace-nowrap">
                          {row.totalPendingPieces}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="bg-slate-100 border-t-2 border-[#1E3A5F] font-bold text-[#1E3A5F]">
                    <td className="sticky left-0 z-10 bg-slate-100 px-3 py-2.5 border-r border-slate-200 whitespace-nowrap">
                      Grand Total ({matrixData.totals.totalRows} row
                      {matrixData.totals.totalRows === 1 ? '' : 's'})
                    </td>
                    {matrixData.groupByColor && (
                      <td className="sticky left-[180px] z-10 bg-slate-100 px-3 py-2.5 border-r border-slate-200" />
                    )}
                    {matrixData.sizes.map((sz) => (
                      <td
                        key={sz}
                        className="px-2 py-2.5 text-center tabular-nums border-r border-slate-200 whitespace-nowrap"
                      >
                        {matrixData.totals.columnTotals[sz] ?? 0}
                      </td>
                    ))}
                    <td className="px-3 py-2.5 text-right tabular-nums bg-indigo-100/80 border-l border-slate-300 whitespace-nowrap">
                      {matrixData.totals.grandTotalPacks}
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-slate-600 whitespace-nowrap">
                      {matrixData.totals.grandTotalPieces}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        )
      ) : pendingQuery.isLoading ? (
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

      {/* Click-to-Inspect Cell Breakdown Modal */}
      {inspectedCell && (
        <div
          className="fixed inset-0 z-[70] bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3"
          onClick={() => setInspectedCell(null)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="bg-white rounded-2xl shadow-2xl w-full max-w-lg max-h-[85dvh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3.5 bg-[#1E3A5F] text-white flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-sm sm:text-base font-bold leading-snug">
                  {inspectedCell.row.companyName} — {inspectedCell.row.productName} • Size{' '}
                  {inspectedCell.size}
                </h3>
                <p className="text-xs text-white/80 mt-0.5">
                  {inspectedCell.row.color ? `Color: ${inspectedCell.row.color} • ` : ''}
                  Total Pending: <strong>{inspectedCell.totalPacks} packs</strong> (
                  {inspectedCell.totalPacks * inspectedCell.row.piecesPerPack} pcs)
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectedCell(null)}
                className="p-1 rounded-lg hover:bg-white/15 shrink-0"
                aria-label="Close breakdown"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="overflow-y-auto divide-y divide-slate-100 p-2">
              {inspectedCell.entries.map((entry, idx) => (
                <div
                  key={`${entry.orderId}-${entry.color}-${idx}`}
                  className="flex items-center justify-between gap-3 px-3 py-2.5 hover:bg-slate-50 rounded-lg text-xs sm:text-sm"
                >
                  <div className="min-w-0">
                    <div className="font-semibold text-navy truncate">{entry.partyName}</div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mt-0.5">
                      <button
                        type="button"
                        onClick={() => {
                          setInspectedCell(null);
                          onSelectOrder(entry.orderId);
                        }}
                        className="font-mono font-bold text-[#1E3A5F] hover:text-amberB2B hover:underline"
                      >
                        {entry.orderCode}
                      </button>
                      {!inspectedCell.row.color && entry.color && (
                        <>
                          <span>•</span>
                          <span>{entry.color}</span>
                        </>
                      )}
                      <span>•</span>
                      <span>Stock: {entry.stockPacks} pkts</span>
                    </div>
                  </div>
                  <span className="px-2.5 py-1 rounded-full bg-amber-100 text-amberB2B font-bold text-xs tabular-nums shrink-0">
                    {entry.packs} pack{entry.packs === 1 ? '' : 's'}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
