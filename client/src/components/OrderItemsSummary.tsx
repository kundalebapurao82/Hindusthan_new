import { useEffect, useState } from 'react';
import { Package, Plus, Trash2 } from 'lucide-react';
import type { OrderStatus, OrderViewerRole } from '../utils/orderStatus';
import { ProductThumbnail } from './ImageGalleryModal';

function useIsDesktopMd() {
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 768px)').matches : true
  );
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 768px)');
    const onChange = () => setIsDesktop(mq.matches);
    setIsDesktop(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return isDesktop;
}

export interface OrderDetailItemDto {
  id: string;
  variant_id: string;
  company_name?: string;
  productName: string;
  product_name: string;
  item_style: string;
  hsn_code: string;
  piecesPerPack: number;
  pieces_per_pack: number;
  imageUrls: string[];
  image_urls: string[];
  color: string;
  size: string;
  size_label: string;
  orderedPacks: number;
  ordered_packs: number;
  billedPacks?: number | null;
  billed_packs?: number;
  pendingPacks: number;
  pending_packs?: number;
  totalPcs: number;
  total_pcs?: number;
  mrp: number | null;
  mrp_snapshot: number | null;
  lineAmount?: number | null;
  line_amount?: number | null;
  availableStock?: number;
  available_packs?: number;
  markdown_pct?: number;
  sellingRate?: number;
  ratePerPiece?: number;
  rate_per_pc?: number;
  computed_rate?: number | null;
  discount_pct?: number | null;
}

export interface EditableBillItemRow {
  variant_id: string;
  company_name: string;
  product_name: string;
  color: string;
  size: string;
  image_urls: string[];
  ordered_packs: number;
  available_stock: number;
  pieces_per_pack: number;
  billed_packs: number;
  total_pcs: number;
  mrp: number;
  markdown_pct: number;
  rate_per_pc: number;
  line_amount: number;
}

interface OrderItemsSummaryProps {
  items: OrderDetailItemDto[];
  orderStatus: OrderStatus;
  viewerRole?: OrderViewerRole;
  editable?: boolean;
  editableItems?: EditableBillItemRow[];
  onChangeEditableItem?: (
    variantId: string,
    field: 'pieces_per_pack' | 'billed_packs' | 'total_pcs' | 'mrp' | 'markdown_pct' | 'rate_per_pc' | 'line_amount',
    value: number
  ) => void;
  onRemoveEditableItem?: (variantId: string) => void;
  onOpenAddItem?: () => void;
  onOpenGallery: (item: {
    image_urls: string[];
    company_name?: string;
    product_name: string;
    color: string;
    size: string;
    pieces_per_pack: number;
    mrp: number | null;
  }) => void;
}

const fmtCurrency = (value: number | null | undefined) =>
  value === null || value === undefined
    ? '—'
    : `₹${Number(value).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function OrderItemsSummary({
  items,
  orderStatus,
  editable = false,
  editableItems = [],
  onChangeEditableItem,
  onRemoveEditableItem,
  onOpenAddItem,
  onOpenGallery,
}: OrderItemsSummaryProps) {
  const isToBill = orderStatus === 'TO_BILL';
  const showEditable = editable && isToBill;
  const isDesktop = useIsDesktopMd();

  const totalOrderedPacks = showEditable
    ? editableItems.reduce((s, r) => s + r.ordered_packs, 0)
    : items.reduce((s, i) => s + (i.orderedPacks ?? i.ordered_packs), 0);

  const totalBilledPacks = showEditable
    ? editableItems.reduce((s, r) => s + r.billed_packs, 0)
    : items.reduce((s, i) => s + (i.billedPacks ?? i.billed_packs ?? 0), 0);

  const totalPcsAll = showEditable
    ? editableItems.reduce((s, r) => s + r.total_pcs, 0)
    : items.reduce((s, i) => s + (i.totalPcs ?? i.total_pcs ?? 0), 0);

  return (
    <div className="border border-slate-200 rounded-xl overflow-hidden bg-white">
      {/* Header Summary Bar */}
      <div className="bg-slate-50 px-3.5 sm:px-4 py-2.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
            <Package className="w-3.5 h-3.5 text-amberB2B" />
            {showEditable ? `Editable Billing Items (${editableItems.length})` : `Order Items (${items.length})`}
          </h3>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold text-navy tabular-nums">
            Ordered: {totalOrderedPacks} pkts • Billed: {totalBilledPacks} pkts ({totalPcsAll} pcs)
          </span>
          {showEditable && onOpenAddItem && (
            <button
              type="button"
              onClick={onOpenAddItem}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-navy hover:bg-navy-light text-white text-xs font-bold shadow-xs cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Product / Item
            </button>
          )}
        </div>
      </div>

      {/* EDITABLE BILLING MODE (TO_BILL) */}
      {showEditable ? (
        editableItems.length === 0 ? (
          <div className="p-6 text-center space-y-2 text-xs text-slate-500">
            <p>All items removed. Add at least one item before generating a tax invoice.</p>
            {onOpenAddItem && (
              <button
                type="button"
                onClick={onOpenAddItem}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-navy text-white font-bold"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Product / Item
              </button>
            )}
          </div>
        ) : (
          <>
            {/* Mobile Editable Cards (< md) */}
            {!isDesktop && <div className="divide-y divide-slate-200">
              {editableItems.map((row) => {
                const shortfall = Math.max(0, row.ordered_packs - row.billed_packs);
                const exceedsStock = row.billed_packs > row.available_stock;
                return (
                  <div key={row.variant_id} className="p-3.5 space-y-3 text-xs bg-white">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-2.5 min-w-0">
                        <ProductThumbnail
                          images={row.image_urls}
                          alt={row.product_name}
                          size="xs"
                          onClick={() => onOpenGallery(row)}
                        />
                        <div className="min-w-0">
                          {row.company_name && (
                            <div className="text-[10px] font-bold uppercase tracking-wider text-amberB2B truncate">
                              {row.company_name}
                            </div>
                          )}
                          <div className="font-bold text-navy leading-snug">{row.product_name}</div>
                          <div className="text-[11px] text-slate-600">
                            {row.color} / {row.size}
                          </div>
                          <div className="flex flex-wrap gap-2 mt-1 text-[10px]">
                            <span className="text-slate-500">Ord: {row.ordered_packs} pkts</span>
                            <span
                              className={`font-semibold ${
                                exceedsStock ? 'text-red-600' : 'text-emerald-700'
                              }`}
                            >
                              Stock: {row.available_stock} pkts
                            </span>
                            {shortfall > 0 && (
                              <span className="text-amberB2B font-bold">
                                Pending: {shortfall} pkts
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onRemoveEditableItem?.(row.variant_id)}
                        className="p-2 rounded-lg text-red-600 hover:bg-red-50 border border-red-200 shrink-0"
                        aria-label={`Remove ${row.product_name}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">
                          Pcs/Pkt
                        </label>
                        <input
                          type="number"
                          min={1}
                          step={1}
                          value={row.pieces_per_pack}
                          onChange={(e) =>
                            onChangeEditableItem?.(
                              row.variant_id,
                              'pieces_per_pack',
                              Math.max(1, Math.floor(Number(e.target.value) || 1))
                            )
                          }
                          className="w-full px-2 py-1.5 border border-slate-300 rounded-lg text-right font-semibold tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">
                          Packs
                        </label>
                        <input
                          type="number"
                          min={0}
                          step={1}
                          value={row.billed_packs}
                          onChange={(e) =>
                            onChangeEditableItem?.(
                              row.variant_id,
                              'billed_packs',
                              Math.max(0, Math.floor(Number(e.target.value) || 0))
                            )
                          }
                          className={`w-full px-2 py-1.5 border rounded-lg text-right font-bold tabular-nums ${
                            exceedsStock ? 'border-red-400 bg-red-50 text-red-700' : 'border-slate-300 text-navy'
                          }`}
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">
                          Total Pcs
                        </label>
                        <input
                          type="number"
                          min={0}
                          step={1}
                          value={row.total_pcs}
                          onChange={(e) =>
                            onChangeEditableItem?.(
                              row.variant_id,
                              'total_pcs',
                              Math.max(0, Math.floor(Number(e.target.value) || 0))
                            )
                          }
                          className="w-full px-2 py-1.5 border border-slate-300 rounded-lg text-right font-bold text-navy tabular-nums"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      <div>
                        <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">
                          MRP/pc (₹)
                        </label>
                        <input
                          type="number"
                          min={0}
                          step="0.01"
                          value={row.mrp}
                          onChange={(e) =>
                            onChangeEditableItem?.(
                              row.variant_id,
                              'mrp',
                              Math.max(0, Number(e.target.value) || 0)
                            )
                          }
                          className="w-full px-2 py-1.5 border border-slate-300 rounded-lg text-right tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">
                          Markdown %
                        </label>
                        <input
                          type="number"
                          min={0}
                          max={100}
                          step="0.01"
                          value={row.markdown_pct}
                          onChange={(e) =>
                            onChangeEditableItem?.(
                              row.variant_id,
                              'markdown_pct',
                              Math.min(100, Math.max(0, Number(e.target.value) || 0))
                            )
                          }
                          className="w-full px-2 py-1.5 border border-slate-300 rounded-lg text-right tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">
                          Rate/pc (₹)
                        </label>
                        <input
                          type="number"
                          min={0}
                          step="0.01"
                          value={row.rate_per_pc}
                          onChange={(e) =>
                            onChangeEditableItem?.(
                              row.variant_id,
                              'rate_per_pc',
                              Math.max(0, Number(e.target.value) || 0)
                            )
                          }
                          className="w-full px-2 py-1.5 border border-slate-300 rounded-lg text-right font-semibold text-navy tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">
                          Amount (₹)
                        </label>
                        <input
                          type="number"
                          min={0}
                          step="0.01"
                          value={row.line_amount}
                          onChange={(e) =>
                            onChangeEditableItem?.(
                              row.variant_id,
                              'line_amount',
                              Math.max(0, Number(e.target.value) || 0)
                            )
                          }
                          className="w-full px-2 py-1.5 border border-navy/40 rounded-lg text-right font-bold text-navy bg-slate-50 tabular-nums"
                        />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>}

            {/* Desktop Editable Table (>= md) */}
            {isDesktop && <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-100 text-slate-700 border-b border-slate-200">
                  <tr>
                    <th className="text-left px-3 py-2.5 font-semibold">Product</th>
                    <th className="text-right px-2 py-2.5 font-semibold w-16">Pcs/Pkt</th>
                    <th className="text-right px-2 py-2.5 font-semibold w-20">Packs</th>
                    <th className="text-right px-2 py-2.5 font-semibold w-20">Total Pcs</th>
                    <th className="text-right px-2 py-2.5 font-semibold w-24">MRP/pc</th>
                    <th className="text-right px-2 py-2.5 font-semibold w-20">Md %</th>
                    <th className="text-right px-2 py-2.5 font-semibold w-24">Rate/pc</th>
                    <th className="text-right px-2 py-2.5 font-semibold w-28">Amount</th>
                    <th className="text-center px-2 py-2.5 font-semibold w-10"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {editableItems.map((row) => {
                    const shortfall = Math.max(0, row.ordered_packs - row.billed_packs);
                    const exceedsStock = row.billed_packs > row.available_stock;
                    return (
                      <tr key={row.variant_id} className="hover:bg-slate-50/70 align-middle">
                        <td className="px-3 py-2">
                          <div className="flex items-center gap-2">
                            <ProductThumbnail
                              images={row.image_urls}
                              alt={row.product_name}
                              size="xs"
                              onClick={() => onOpenGallery(row)}
                            />
                            <div className="min-w-0">
                              {row.company_name && (
                                <div className="text-[10px] font-bold uppercase tracking-wider text-amberB2B">
                                  {row.company_name}
                                </div>
                              )}
                              <div className="font-bold text-navy leading-snug">
                                {row.product_name}
                              </div>
                              <div className="text-[11px] text-slate-600">
                                {row.color} / {row.size}
                              </div>
                              <div className="flex flex-wrap gap-2 text-[10px] mt-0.5">
                                <span className="text-slate-500">Ord: {row.ordered_packs}</span>
                                <span
                                  className={`font-semibold ${
                                    exceedsStock ? 'text-red-600' : 'text-emerald-700'
                                  }`}
                                >
                                  Stock: {row.available_stock}
                                </span>
                                {shortfall > 0 && (
                                  <span className="text-amberB2B font-bold">
                                    Pending: {shortfall}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="px-2 py-2">
                          <input
                            type="number"
                            min={1}
                            step={1}
                            value={row.pieces_per_pack}
                            onChange={(e) =>
                              onChangeEditableItem?.(
                                row.variant_id,
                                'pieces_per_pack',
                                Math.max(1, Math.floor(Number(e.target.value) || 1))
                              )
                            }
                            className="w-full px-1.5 py-1 border border-slate-300 rounded text-right tabular-nums"
                          />
                        </td>
                        <td className="px-2 py-2">
                          <input
                            type="number"
                            min={0}
                            step={1}
                            value={row.billed_packs}
                            onChange={(e) =>
                              onChangeEditableItem?.(
                                row.variant_id,
                                'billed_packs',
                                Math.max(0, Math.floor(Number(e.target.value) || 0))
                              )
                            }
                            className={`w-full px-1.5 py-1 border rounded text-right font-bold tabular-nums ${
                              exceedsStock
                                ? 'border-red-400 bg-red-50 text-red-700'
                                : 'border-slate-300 text-navy'
                            }`}
                          />
                        </td>
                        <td className="px-2 py-2">
                          <input
                            type="number"
                            min={0}
                            step={1}
                            value={row.total_pcs}
                            onChange={(e) =>
                              onChangeEditableItem?.(
                                row.variant_id,
                                'total_pcs',
                                Math.max(0, Math.floor(Number(e.target.value) || 0))
                              )
                            }
                            className="w-full px-1.5 py-1 border border-slate-300 rounded text-right font-bold text-navy tabular-nums"
                          />
                        </td>
                        <td className="px-2 py-2">
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            value={row.mrp}
                            onChange={(e) =>
                              onChangeEditableItem?.(
                                row.variant_id,
                                'mrp',
                                Math.max(0, Number(e.target.value) || 0)
                              )
                            }
                            className="w-full px-1.5 py-1 border border-slate-300 rounded text-right tabular-nums"
                          />
                        </td>
                        <td className="px-2 py-2">
                          <input
                            type="number"
                            min={0}
                            max={100}
                            step="0.01"
                            value={row.markdown_pct}
                            onChange={(e) =>
                              onChangeEditableItem?.(
                                row.variant_id,
                                'markdown_pct',
                                Math.min(100, Math.max(0, Number(e.target.value) || 0))
                              )
                            }
                            className="w-full px-1.5 py-1 border border-slate-300 rounded text-right tabular-nums"
                          />
                        </td>
                        <td className="px-2 py-2">
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            value={row.rate_per_pc}
                            onChange={(e) =>
                              onChangeEditableItem?.(
                                row.variant_id,
                                'rate_per_pc',
                                Math.max(0, Number(e.target.value) || 0)
                              )
                            }
                            className="w-full px-1.5 py-1 border border-slate-300 rounded text-right font-semibold text-navy tabular-nums"
                          />
                        </td>
                        <td className="px-2 py-2">
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            value={row.line_amount}
                            onChange={(e) =>
                              onChangeEditableItem?.(
                                row.variant_id,
                                'line_amount',
                                Math.max(0, Number(e.target.value) || 0)
                              )
                            }
                            className="w-full px-1.5 py-1 border border-navy/40 rounded text-right font-bold text-navy bg-slate-50 tabular-nums"
                          />
                        </td>
                        <td className="px-2 py-2 text-center">
                          <button
                            type="button"
                            onClick={() => onRemoveEditableItem?.(row.variant_id)}
                            className="p-1.5 rounded text-red-600 hover:bg-red-50"
                            aria-label={`Remove ${row.product_name}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>}
          </>
        )
      ) : (
        /* READ-ONLY VIEW (BILLED / DISPATCHED) */
        <>
          <div className="block md:hidden divide-y divide-slate-200">
            {items.map((item) => {
              const images = item.imageUrls ?? item.image_urls ?? [];
              const pcsPerPack = item.piecesPerPack ?? item.pieces_per_pack;
              const orderedPacks = item.orderedPacks ?? item.ordered_packs;
              const billedPacks = item.billedPacks ?? item.billed_packs ?? 0;
              const pendingPacks = item.pendingPacks ?? item.pending_packs ?? 0;
              const mrpVal = item.mrp ?? item.mrp_snapshot;
              const rateVal = item.ratePerPiece ?? item.rate_per_pc ?? item.computed_rate ?? 0;
              const lineAmt = item.lineAmount ?? item.line_amount ?? 0;
              const totalPcsVal = item.totalPcs ?? item.total_pcs ?? billedPacks * pcsPerPack;

              return (
                <div key={item.id} className="p-3.5 space-y-2.5 text-xs bg-white">
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <ProductThumbnail
                        images={images}
                        alt={item.productName || item.product_name}
                        size="xs"
                        onClick={() =>
                          onOpenGallery({
                            image_urls: images,
                            company_name: item.company_name,
                            product_name: item.productName || item.product_name,
                            color: item.color,
                            size: item.size || item.size_label,
                            pieces_per_pack: pcsPerPack,
                            mrp: mrpVal,
                          })
                        }
                      />
                      <div className="min-w-0">
                        {item.company_name && (
                          <div className="text-[10px] font-bold uppercase tracking-wider text-amberB2B truncate">
                            {item.company_name}
                          </div>
                        )}
                        <div className="font-bold text-navy leading-snug">
                          {item.productName || item.product_name}
                        </div>
                        <div className="text-[11px] text-slate-600">
                          ({item.color} / {item.size || item.size_label})
                        </div>
                      </div>
                    </div>
                    <span className="shrink-0 px-2 py-0.5 rounded bg-slate-100 border border-slate-200 text-[10px] font-bold text-navy">
                      Pcs/Pkt: {pcsPerPack}
                    </span>
                  </div>

                  <div className="grid grid-cols-4 gap-1.5 bg-slate-50 rounded-lg p-2 text-[11px] text-center tabular-nums">
                    <div>
                      <span className="text-slate-500 block text-[10px]">Ordered</span>
                      <strong className="text-navy">{orderedPacks}</strong>
                    </div>
                    <div>
                      <span className="text-slate-500 block text-[10px]">Billed</span>
                      <strong className="text-emerald-700">{billedPacks}</strong>
                    </div>
                    <div>
                      <span className="text-slate-500 block text-[10px]">Pending</span>
                      <strong className={pendingPacks > 0 ? 'text-amberB2B' : 'text-slate-500'}>
                        {pendingPacks}
                      </strong>
                    </div>
                    <div>
                      <span className="text-slate-500 block text-[10px]">Total Pcs</span>
                      <strong className="text-navy">{totalPcsVal}</strong>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] tabular-nums">
                    <div className="text-slate-600">
                      <span>MRP: {fmtCurrency(mrpVal)}</span>
                      <span className="mx-1.5 text-slate-300">•</span>
                      <span className="font-semibold text-navy">Rate: {fmtCurrency(rateVal)}</span>
                    </div>
                    <div className="text-xs font-extrabold text-navy">
                      Amt: {fmtCurrency(Number(lineAmt))}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-100 text-slate-700 border-b border-slate-200">
                <tr>
                  <th className="text-left px-3.5 py-2.5 font-semibold">Product</th>
                  <th className="text-right px-2.5 py-2.5 font-semibold">Pcs/Pkt</th>
                  <th className="text-right px-2.5 py-2.5 font-semibold">Ordered</th>
                  <th className="text-right px-2.5 py-2.5 font-semibold">Billed</th>
                  <th className="text-right px-2.5 py-2.5 font-semibold">Pending</th>
                  <th className="text-right px-2.5 py-2.5 font-semibold">Total Pcs</th>
                  <th className="text-right px-2.5 py-2.5 font-semibold">MRP/pc</th>
                  <th className="text-right px-2.5 py-2.5 font-semibold">Rate/pc</th>
                  <th className="text-right px-3.5 py-2.5 font-semibold">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {items.map((item) => {
                  const images = item.imageUrls ?? item.image_urls ?? [];
                  const pcsPerPack = item.piecesPerPack ?? item.pieces_per_pack;
                  const orderedPacks = item.orderedPacks ?? item.ordered_packs;
                  const billedPacks = item.billedPacks ?? item.billed_packs ?? 0;
                  const pendingPacks = item.pendingPacks ?? item.pending_packs ?? 0;
                  const mrpVal = item.mrp ?? item.mrp_snapshot;
                  const rateVal = item.ratePerPiece ?? item.rate_per_pc ?? item.computed_rate ?? 0;
                  const lineAmt = item.lineAmount ?? item.line_amount ?? 0;
                  const totalPcsVal = item.totalPcs ?? item.total_pcs ?? billedPacks * pcsPerPack;

                  return (
                    <tr key={item.id} className="hover:bg-slate-50/70">
                      <td className="px-3.5 py-2.5">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <ProductThumbnail
                            images={images}
                            alt={item.productName || item.product_name}
                            size="xs"
                            onClick={() =>
                              onOpenGallery({
                                image_urls: images,
                                company_name: item.company_name,
                                product_name: item.productName || item.product_name,
                                color: item.color,
                                size: item.size || item.size_label,
                                pieces_per_pack: pcsPerPack,
                                mrp: mrpVal,
                              })
                            }
                          />
                          <div className="min-w-0">
                            {item.company_name && (
                              <div className="text-[10px] font-bold uppercase tracking-wider text-amberB2B truncate">
                                {item.company_name}
                              </div>
                            )}
                            <div className="font-bold text-navy leading-snug">
                              {item.productName || item.product_name}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              ({item.color} / {item.size || item.size_label})
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="px-2.5 py-2.5 text-right tabular-nums text-slate-700 font-medium">
                        {pcsPerPack}
                      </td>
                      <td className="px-2.5 py-2.5 text-right tabular-nums font-semibold text-navy">
                        {orderedPacks} pkts
                      </td>
                      <td className="px-2.5 py-2.5 text-right tabular-nums font-bold text-emerald-700">
                        {billedPacks} pkts
                      </td>
                      <td className="px-2.5 py-2.5 text-right tabular-nums">
                        {pendingPacks > 0 ? (
                          <span className="inline-block px-1.5 py-0.5 rounded bg-amber-100 text-amberB2B font-bold">
                            {pendingPacks}
                          </span>
                        ) : (
                          <span className="text-slate-400">0</span>
                        )}
                      </td>
                      <td className="px-2.5 py-2.5 text-right tabular-nums font-semibold text-navy">
                        {totalPcsVal} pcs
                      </td>
                      <td className="px-2.5 py-2.5 text-right tabular-nums text-slate-700">
                        {fmtCurrency(mrpVal)}
                      </td>
                      <td className="px-2.5 py-2.5 text-right tabular-nums font-semibold text-navy">
                        {fmtCurrency(rateVal)}
                      </td>
                      <td className="px-3.5 py-2.5 text-right tabular-nums font-bold text-navy">
                        {fmtCurrency(Number(lineAmt))}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
