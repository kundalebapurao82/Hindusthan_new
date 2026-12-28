import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  MapPin,
  Phone,
  Plus,
  Search,
  Truck,
  UserCheck,
  X,
} from 'lucide-react';
import { ApiError, apiFetch } from '../lib/api';
import { downloadInvoicePdf } from '../lib/pdfDownload';
import { useAuthStore } from '../stores/authStore';
import {
  formatIstDateTime,
  getOrderStatusBadge,
  getOrderStatusLabel,
  type OrderStatus,
  type OrderViewerRole,
} from '../utils/orderStatus';
import { useBackClose } from '../hooks/useBackClose';
import { ImageGalleryModal } from './ImageGalleryModal';
import { InvoicePreviewModal } from './InvoicePreviewModal';
import {
  BillEditor,
  type BillDraftLine,
  type BillFinalizedResult,
  type BillWorkspace,
  type BillWorkspaceItem,
} from './BillEditor';
import { buildInvoiceSummaryRows, formatSummaryAmount, type SummarySnapshot } from '../lib/invoiceSummary';
import {
  OrderItemsSummary,
  type EditableBillItemRow,
  type OrderDetailItemDto,
} from './OrderItemsSummary';
import { CustomDatePicker } from './ui/CustomDatePicker';
import type { PartyDto } from '../types/auth';

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const fmtMoney = (n: number) =>
  `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export type { OrderDetailItemDto };

/** Builds an editable bill row from the server's billing details for a variant. */
function rowFromItem(
  it: BillWorkspaceItem,
  line: {
    ordered_packs: number;
    packs: number;
    pieces_per_pack: number;
    qty_pcs: number;
    rate: number;
    mrp: number | null;
    markdown_pct: number | null;
  }
): EditableBillItemRow {
  const mrp = line.mrp ?? 0;
  const markdown = line.markdown_pct ?? (mrp > 0 && line.rate > 0 ? round2((1 - line.rate / mrp) * 100) : 0);
  return {
    variant_id: it.variant_id,
    company_name: it.product_name,
    product_name: it.item_style,
    color: it.color,
    size: it.size_label,
    image_urls: it.image_urls ?? [],
    ordered_packs: line.ordered_packs,
    available_stock: it.available_packs,
    pieces_per_pack: line.pieces_per_pack,
    billed_packs: line.packs,
    total_pcs: line.qty_pcs,
    mrp,
    markdown_pct: Math.min(100, Math.max(0, markdown)),
    rate_per_pc: line.rate,
    line_amount: round2(line.qty_pcs * line.rate),
  };
}

export interface OrderDetailDto {
  id: string;
  order_number: string;
  order_type: 'FRESH' | 'ADDITIONAL';
  status: OrderStatus;
  shipping_date: string | null;
  no_of_parcels: number | null;
  transport_name: string | null;
  processed_by_name?: string | null;
  shop_state?: string | null;
  created_at: string;
  billed_at: string | null;
  dispatched_at: string | null;
  party: PartyDto;
  items: OrderDetailItemDto[];
  pending_count?: number;
  sales_invoice: {
    id: string;
    invoice_no: string;
    tax_type: 'CGST_SGST' | 'IGST' | string;
    subtotal?: number;
    cgst_amount?: number;
    sgst_amount?: number;
    igst_amount?: number;
    amount_with_gst?: number;
    discount_pct?: number;
    discount_amount?: number;
    round_off?: number;
    grand_total: number;
    created_at: string;
    snapshot?: SummarySnapshot | null;
  } | null;
}

interface CatalogProductPickerDto {
  id: string;
  company_name: string;
  name: string;
  mrp: number | null;
  markdown_pct: number | null;
  rate?: number | null;
  rate_is_manual?: boolean;
  gst_pct?: number | null;
  hsn_code?: string;
  pieces_per_pack: number;
  image_urls: string[];
  variants: Array<{
    id: string;
    color: string;
    size: string;
    stock_packs: number;
  }>;
}

interface OrderDetailModalProps {
  orderId: string | null;
  viewerRole?: OrderViewerRole;
  onClose: () => void;
  onActionSuccess?: (message: string) => void;
}

export function OrderDetailModal({
  orderId,
  viewerRole,
  onClose,
  onActionSuccess,
}: OrderDetailModalProps) {
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const effectiveRole: OrderViewerRole = viewerRole ?? user?.role ?? 'WORKER';

  const [shippingDate, setShippingDate] = useState(() =>
    new Date().toISOString().slice(0, 10)
  );
  const [noOfParcels, setNoOfParcels] = useState('');
  const [transportName, setTransportName] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);
  const [addItemBusy, setAddItemBusy] = useState(false);
  const [justBilled, setJustBilled] = useState(false);
  const [editableItems, setEditableItems] = useState<EditableBillItemRow[]>([]);
  const [addedWorkspaceItems, setAddedWorkspaceItems] = useState<BillWorkspaceItem[]>([]);
  const [customTotalFlags, setCustomTotalFlags] = useState<Record<string, boolean>>({});
  const [addItemOpen, setAddItemOpen] = useState(false);
  const [addItemSearch, setAddItemSearch] = useState('');
  const [previewInvoiceId, setPreviewInvoiceId] = useState<string | null>(null);
  const [galleryState, setGalleryState] = useState<{
    images: string[];
    title: string;
    subtitle: string;
  } | null>(null);

  useEffect(() => {
    setActionError(null);
    setShippingDate(new Date().toISOString().slice(0, 10));
    setNoOfParcels('');
    setTransportName('');
    setEditableItems([]);
    setAddedWorkspaceItems([]);
    setCustomTotalFlags({});
    setAddItemOpen(false);
    setAddItemSearch('');
    setPreviewInvoiceId(null);
    setJustBilled(false);
  }, [orderId]);

  useBackClose(Boolean(orderId), onClose);

  useEffect(() => {
    if (!orderId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !galleryState && !previewInvoiceId && !addItemOpen) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [orderId, galleryState, previewInvoiceId, addItemOpen, onClose]);

  const detailQuery = useQuery({
    queryKey: ['order-detail', orderId],
    enabled: Boolean(orderId),
    queryFn: () =>
      apiFetch<{ order: OrderDetailDto; bill_workspace?: BillWorkspace }>(
        `/api/orders/${orderId}?includeWorkspace=1`
      ),
  });

  const order = detailQuery.data?.order;

  // The bill was deleted from the database after "Save as…": close this order once its preview closes
  useEffect(() => {
    if (!previewInvoiceId && detailQuery.error instanceof ApiError && detailQuery.error.status === 404) {
      onClose();
    }
  }, [previewInvoiceId, detailQuery.error, onClose]);

  // Bill workspace (saved draft, live stock, prices) for a To Bill order — usually bundled in detailQuery
  const inlineWorkspace = detailQuery.data?.bill_workspace;
  const workspaceQuery = useQuery({
    queryKey: ['bill-workspace', orderId],
    enabled: Boolean(orderId) && order?.status === 'TO_BILL' && !inlineWorkspace && !justBilled,
    refetchOnWindowFocus: false,
    queryFn: () => apiFetch<BillWorkspace>(`/api/orders/${orderId}/bill-workspace`),
  });
  const workspace =
    order?.status === 'TO_BILL' && !justBilled ? (inlineWorkspace ?? workspaceQuery.data) : undefined;

  // Populate the editable product rows from the workspace (saved draft first, else the order)
  useEffect(() => {
    if (!workspace) return;
    const itemById = new Map(workspace.items.map((it) => [it.variant_id, it]));
    const custom: Record<string, boolean> = {};
    const rows: EditableBillItemRow[] = [];
    for (const line of workspace.draft.lines) {
      const it = itemById.get(line.variant_id);
      if (!it) continue;
      const row = rowFromItem(it, {
        ordered_packs: line.ordered_packs ?? (it.in_order ? it.ordered_packs : line.packs),
        packs: line.packs,
        pieces_per_pack: line.pieces_per_pack,
        qty_pcs: line.qty_pcs,
        rate: line.rate,
        mrp: line.mrp ?? null,
        markdown_pct: line.markdown_pct ?? null,
      });
      if (row.total_pcs !== row.billed_packs * row.pieces_per_pack) custom[row.variant_id] = true;
      rows.push(row);
    }
    setEditableItems(rows);
    setCustomTotalFlags(custom);
  }, [workspace]);

  const billLines: BillDraftLine[] = useMemo(
    () =>
      editableItems.map((r) => ({
        variant_id: r.variant_id,
        ordered_packs: r.ordered_packs,
        packs: r.billed_packs,
        pieces_per_pack: r.pieces_per_pack,
        qty_pcs: r.total_pcs,
        rate: r.rate_per_pc,
        mrp: r.mrp > 0 ? r.mrp : null,
        markdown_pct: r.mrp > 0 ? r.markdown_pct : null,
        discount_type: null,
        discount_value: null,
        gst_pct: null,
      })),
    [editableItems]
  );

  const catalogPickerQuery = useQuery({
    queryKey: ['catalog-products'],
    enabled: Boolean(addItemOpen),
    queryFn: () => apiFetch<{ products: CatalogProductPickerDto[] }>('/api/catalog-products'),
  });

  useEffect(() => {
    if (order?.id) {
      void queryClient.invalidateQueries({ queryKey: ['notifications'] });
    }
  }, [order?.id, queryClient]);

  const invalidateAll = () => {
    void queryClient.invalidateQueries({ queryKey: ['order-detail', orderId] });
    void queryClient.invalidateQueries({ queryKey: ['notifications'] });
    void queryClient.invalidateQueries({ queryKey: ['fulfillment-orders'] });
    void queryClient.invalidateQueries({ queryKey: ['fulfillment-pending'] });
    void queryClient.invalidateQueries({ queryKey: ['pending-items-count'] });
    void queryClient.invalidateQueries({ queryKey: ['master-pending'] });
    void queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] });
    void queryClient.invalidateQueries({ queryKey: ['sales-invoices'] });
  };

  const handleChangeEditableItem = (
    variantId: string,
    field:
      | 'pieces_per_pack'
      | 'billed_packs'
      | 'total_pcs'
      | 'mrp'
      | 'markdown_pct'
      | 'rate_per_pc'
      | 'line_amount',
    value: number
  ) => {
    setActionError(null);
    setEditableItems((prev) =>
      prev.map((row) => {
        if (row.variant_id !== variantId) return row;
        const next = { ...row };

        if (field === 'pieces_per_pack') {
          next.pieces_per_pack = Math.max(1, Math.floor(value));
          if (!customTotalFlags[variantId]) {
            next.total_pcs = next.billed_packs * next.pieces_per_pack;
          }
          next.line_amount = round2(next.total_pcs * next.rate_per_pc);
        } else if (field === 'billed_packs') {
          next.billed_packs = Math.max(0, Math.floor(value));
          next.total_pcs = next.billed_packs * next.pieces_per_pack;
          setCustomTotalFlags((flags) => ({ ...flags, [variantId]: false }));
          next.line_amount = round2(next.total_pcs * next.rate_per_pc);
        } else if (field === 'total_pcs') {
          next.total_pcs = Math.max(0, Math.floor(value));
          setCustomTotalFlags((flags) => ({ ...flags, [variantId]: true }));
          next.line_amount = round2(next.total_pcs * next.rate_per_pc);
        } else if (field === 'mrp') {
          next.mrp = Math.max(0, round2(value));
          // MRP is optional: without one the typed rate stays as it is
          if (next.mrp > 0) next.rate_per_pc = round2(next.mrp * (1 - next.markdown_pct / 100));
          next.line_amount = round2(next.total_pcs * next.rate_per_pc);
        } else if (field === 'markdown_pct') {
          next.markdown_pct = Math.min(100, Math.max(0, round2(value)));
          if (next.mrp > 0) next.rate_per_pc = round2(next.mrp * (1 - next.markdown_pct / 100));
          next.line_amount = round2(next.total_pcs * next.rate_per_pc);
        } else if (field === 'rate_per_pc') {
          next.rate_per_pc = Math.max(0, round2(value));
          if (next.mrp > 0) {
            const derivedMd = round2((1 - next.rate_per_pc / next.mrp) * 100);
            next.markdown_pct = Math.min(100, Math.max(0, derivedMd));
          }
          next.line_amount = round2(next.total_pcs * next.rate_per_pc);
        } else if (field === 'line_amount') {
          next.line_amount = Math.max(0, round2(value));
          if (next.total_pcs > 0) {
            next.rate_per_pc = round2(next.line_amount / next.total_pcs);
            if (next.mrp > 0) {
              const derivedMd = round2((1 - next.rate_per_pc / next.mrp) * 100);
              next.markdown_pct = Math.min(100, Math.max(0, derivedMd));
            }
          }
        }

        return next;
      })
    );
  };

  const handleAddVariantToBill = async (variantId: string) => {
    if (!orderId || editableItems.some((r) => r.variant_id === variantId)) return;

    const findFromCatalog = (): BillWorkspaceItem | null => {
      for (const prod of catalogPickerQuery.data?.products ?? []) {
        const v = prod.variants.find((x) => x.id === variantId);
        if (!v) continue;
        const mrp = prod.mrp === null || prod.mrp === undefined ? null : Number(prod.mrp);
        const markdownPct =
          prod.markdown_pct === null || prod.markdown_pct === undefined ? null : Number(prod.markdown_pct);
        const defaultRate =
          prod.rate !== null && prod.rate !== undefined
            ? Number(prod.rate)
            : mrp !== null
              ? Math.round(mrp * (100 - Number(markdownPct ?? 0))) / 100
              : null;
        return {
          variant_id: v.id,
          product_id: prod.id,
          product_name: prod.company_name,
          item_style: prod.name,
          hsn_code: prod.hsn_code ?? '6212',
          color: v.color,
          size_label: v.size,
          image_urls: prod.image_urls ?? [],
          pieces_per_pack: prod.pieces_per_pack,
          ordered_packs: 0,
          billed_packs: 0,
          available_packs: Number(v.stock_packs ?? 0),
          in_order: false,
          is_active: true,
          mrp,
          markdown_pct: markdownPct,
          default_rate: defaultRate,
          rate_is_manual: Boolean(prod.rate_is_manual),
          gst_override: prod.gst_pct === null || prod.gst_pct === undefined ? null : Number(prod.gst_pct),
        };
      }
      return null;
    };

    const cachedItem = findFromCatalog();
    if (cachedItem) {
      const packs = cachedItem.available_packs > 0 ? 1 : 0;
      setAddedWorkspaceItems((prev) =>
        prev.some((x) => x.variant_id === cachedItem.variant_id) ? prev : [...prev, cachedItem]
      );
      setEditableItems((prev) =>
        prev.some((r) => r.variant_id === variantId)
          ? prev
          : [
              ...prev,
              rowFromItem(cachedItem, {
                ordered_packs: packs,
                packs,
                pieces_per_pack: cachedItem.pieces_per_pack,
                qty_pcs: packs * cachedItem.pieces_per_pack,
                rate: cachedItem.default_rate ?? 0,
                mrp: cachedItem.mrp,
                markdown_pct: cachedItem.markdown_pct,
              }),
            ]
      );
      setAddItemOpen(false);
      setAddItemSearch('');
      return;
    }

    setAddItemBusy(true);
    try {
      const { item } = await apiFetch<{ item: BillWorkspaceItem }>(
        `/api/orders/${orderId}/bill/variants/${variantId}`
      );
      const packs = item.available_packs > 0 ? 1 : 0;
      setAddedWorkspaceItems((prev) =>
        prev.some((x) => x.variant_id === item.variant_id) ? prev : [...prev, item]
      );
      setEditableItems((prev) =>
        prev.some((r) => r.variant_id === variantId)
          ? prev
          : [
              ...prev,
              rowFromItem(item, {
                ordered_packs: packs,
                packs,
                pieces_per_pack: item.pieces_per_pack,
                qty_pcs: packs * item.pieces_per_pack,
                rate: item.default_rate ?? 0,
                mrp: item.mrp,
                markdown_pct: item.markdown_pct,
              }),
            ]
      );
      setAddItemOpen(false);
      setAddItemSearch('');
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Could not add this product');
    } finally {
      setAddItemBusy(false);
    }
  };

  const handleBillFinalized = (res: BillFinalizedResult) => {
    setJustBilled(true);
    setActionError(null);
    if (res.sales_invoice.snapshot && orderId) {
      queryClient.setQueryData(['invoice-detail', res.sales_invoice.id], {
        invoice: {
          id: res.sales_invoice.id,
          invoice_no: res.sales_invoice.invoice_no,
          order_id: orderId,
          tax_type: res.sales_invoice.tax_type ?? 'CGST_SGST',
          grand_total: res.sales_invoice.grand_total,
          created_at: res.sales_invoice.created_at ?? new Date().toISOString(),
          no_of_parcels: res.sales_invoice.no_of_parcels ?? null,
          transport_name: res.sales_invoice.transport_name ?? null,
          snapshot: res.sales_invoice.snapshot,
        },
      });
    }
    invalidateAll();
    // Open the bill so it can be saved (Enter saves to the default bills folder)
    setPreviewInvoiceId(res.sales_invoice.id);
    onActionSuccess?.(
      `Order ${res.order.order_number} billed — Invoice ${res.sales_invoice.invoice_no} generated (₹${res.sales_invoice.grand_total.toLocaleString('en-IN')}).`
    );
  };

  const dispatchMutation = useMutation({
    mutationFn: (id: string) =>
      apiFetch<{ order: { order_number: string } }>(`/api/fulfillment/orders/${id}/dispatch`, {
        method: 'POST',
        body: JSON.stringify({
          shipping_date: shippingDate,
          no_of_parcels: noOfParcels ? Number(noOfParcels) : null,
          transport_name: transportName.trim() || null,
        }),
      }),
    onSuccess: (res) => {
      setActionError(null);
      invalidateAll();
      onActionSuccess?.(`Order ${res.order.order_number} marked as Dispatched.`);
    },
    onError: (err) => {
      setActionError(err instanceof ApiError ? err.message : 'Failed to dispatch order');
    },
  });

  if (!orderId) return null;

  const timelineSteps = order
    ? order.status === 'PENDING'
      ? [
          {
            key: 'to_bill',
            label: 'Order Created',
            timestamp: order.created_at,
            reached: true,
          },
          {
            key: 'pending',
            label: 'Pending (No Stock)',
            timestamp: null,
            reached: true,
            meta: 'Moved directly to Master Pending — no GST bill created',
          },
        ]
      : [
          {
            key: 'to_bill',
            label: 'Order Created (To Bill)',
            timestamp: order.created_at,
            reached: true,
          },
          {
            key: 'billed',
            label: 'Billed',
            timestamp: order.billed_at,
            reached: Boolean(order.billed_at || order.status === 'BILLED' || order.status === 'DISPATCHED'),
            meta: order.sales_invoice ? `Invoice #${order.sales_invoice.invoice_no}` : undefined,
          },
          {
            key: 'dispatched',
            label: 'Dispatched',
            timestamp: order.dispatched_at,
            reached: Boolean(order.dispatched_at || order.status === 'DISPATCHED'),
            meta: [
              order.shipping_date
                ? `Shipped: ${new Date(order.shipping_date).toLocaleDateString('en-IN')}`
                : null,
              order.no_of_parcels ? `${order.no_of_parcels} parcel(s)` : null,
              order.transport_name || null,
            ]
              .filter(Boolean)
              .join(' • '),
          },
        ]
    : [];

  return (
    <>
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-[#F1F5F9] p-2 sm:p-4"
        onClick={onClose}
      >
        <div
          className="flex flex-col w-full max-w-5xl max-h-[92dvh] bg-white rounded-xl shadow-xl overflow-hidden"
          onClick={(e) => e.stopPropagation()}
        >
          {/* CHILD 1: Compact Header ONLY */}
          <div className="shrink-0 flex items-center justify-between gap-3 px-4 py-3 sm:px-6 border-b border-slate-200 bg-white">
            {order ? (
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <span className="font-mono font-bold text-base sm:text-lg text-navy truncate">
                  {order.order_number}
                </span>
                <span className="px-2 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-700 text-[11px] font-bold">
                  {order.order_type}
                </span>
                <span
                  className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${getOrderStatusBadge(
                    order.status,
                    effectiveRole
                  )}`}
                >
                  {getOrderStatusLabel(order.status, effectiveRole)}
                </span>
              </div>
            ) : (
              <span className="font-bold text-navy text-sm">Order Details</span>
            )}

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-500 hover:text-navy hover:bg-slate-100 shrink-0"
              aria-label="Close order details"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* CHILD 2: SINGLE SCROLLABLE BODY */}
          <div className="flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6 sm:py-5 pb-6 space-y-5">
            {detailQuery.isLoading ? (
              <div className="py-12 text-center text-sm text-slate-500">
                Loading order details...
              </div>
            ) : detailQuery.isError || !order ? (
              <div className="bg-red-50 border border-red-200 rounded-lg p-4 text-sm text-red-700">
                {detailQuery.error instanceof ApiError
                  ? detailQuery.error.message
                  : 'Unable to load order details.'}
              </div>
            ) : (
              <>
                {actionError && (
                  <div className="rounded-lg bg-red-50 border border-red-200 px-3.5 py-2.5 text-sm text-red-700 font-medium">
                    {actionError}
                  </div>
                )}

                {/* 1. Timeline + Party Details */}
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                  <div className="lg:col-span-6 bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-3">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 text-amberB2B" />
                      Order Status Timeline (IST)
                    </h3>

                    <ol className="space-y-3">
                      {timelineSteps.map((step) => (
                        <li key={step.key} className="flex items-start gap-3">
                          <div
                            className={`mt-0.5 w-5 h-5 rounded-full flex items-center justify-center shrink-0 ${
                              step.reached
                                ? 'bg-emerald-100 text-emerald-700'
                                : 'bg-slate-200 text-slate-400'
                            }`}
                          >
                            {step.reached ? (
                              <CheckCircle2 className="w-3.5 h-3.5" />
                            ) : (
                              <span className="w-2 h-2 rounded-full bg-slate-400" />
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                              <span
                                className={`text-xs font-bold ${
                                  step.reached ? 'text-navy' : 'text-slate-400'
                                }`}
                              >
                                {step.label}
                              </span>
                              <span className="text-[11px] font-medium text-slate-600">
                                {step.reached ? formatIstDateTime(step.timestamp) : 'Pending'}
                              </span>
                            </div>
                            {step.meta && (
                              <p className="text-[11px] text-slate-600 mt-0.5">{step.meta}</p>
                            )}
                          </div>
                        </li>
                      ))}
                    </ol>
                  </div>

                  <div className="lg:col-span-6 bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-2 text-xs">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
                      <UserCheck className="w-3.5 h-3.5 text-navy" />
                      Party (Retailer) Details
                    </h3>
                    <div className="space-y-1.5 text-slate-700">
                      <div className="text-sm font-bold text-navy">{order.party.firm_name}</div>
                      <div>
                        Owner: <strong>{order.party.owner_name}</strong> • State:{' '}
                        <strong>{order.party.state}</strong>
                      </div>
                      <div className="flex flex-wrap items-center gap-3">
                        <a
                          href={`tel:${order.party.mobile}`}
                          className="inline-flex items-center gap-1 text-navy font-semibold hover:underline"
                        >
                          <Phone className="w-3.5 h-3.5 text-amberB2B" />
                          {order.party.mobile}
                        </a>
                        <span>
                          GSTIN:{' '}
                          <span className="font-mono font-semibold">
                            {order.party.gstin || 'Unregistered'}
                          </span>
                        </span>
                      </div>
                      <div className="flex items-start gap-1.5 pt-1 text-[11px] text-slate-600">
                        <MapPin className="w-3.5 h-3.5 shrink-0 mt-0.5 text-slate-400" />
                        <div>
                          <div>
                            <strong>Bill To:</strong> {order.party.bill_address}
                          </div>
                          {order.party.ship_address !== order.party.bill_address && (
                            <div className="mt-0.5">
                              <strong>Ship To:</strong> {order.party.ship_address}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* 2. Unified Items Table (Editable when TO_BILL, Read-Only after) */}
                <OrderItemsSummary
                  items={order.items}
                  orderStatus={order.status}
                  viewerRole={effectiveRole}
                  editable={order.status === 'TO_BILL'}
                  editableItems={editableItems}
                  onChangeEditableItem={handleChangeEditableItem}
                  onRemoveEditableItem={(vid) =>
                    setEditableItems((prev) => prev.filter((r) => r.variant_id !== vid))
                  }
                  onOpenAddItem={() => setAddItemOpen(true)}
                  onOpenGallery={(item) => {
                    if (item.image_urls.length > 0) {
                      setGalleryState({
                        images: item.image_urls,
                        title: `${item.company_name ? `${item.company_name} — ` : ''}${item.product_name}`,
                        subtitle: `${item.color} / ${item.size} • Pack of ${item.pieces_per_pack} pcs ${item.mrp ? ` • MRP ₹${Number(item.mrp).toFixed(2)}/pc` : ''}`,
                      });
                    }
                  }}
                />

                {/* 3. Bill editor (TO_BILL) OR Saved Invoice Box (BILLED/DISPATCHED) */}
                {order.status === 'TO_BILL' && workspaceQuery.error && (
                  <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl px-4 py-3 font-medium">
                    {workspaceQuery.error instanceof ApiError
                      ? workspaceQuery.error.message
                      : 'Unable to load the bill editor'}
                  </div>
                )}
                {order.status === 'TO_BILL' && workspace && (
                  <BillEditor
                    orderId={order.id}
                    workspace={workspace}
                    extraItems={addedWorkspaceItems}
                    lines={billLines}
                    onFinalized={handleBillFinalized}
                    onMovedToPending={(res) => {
                      invalidateAll();
                      onActionSuccess?.(
                        `Moved ${res.pendingCount} item(s) (${res.totalPendingPacks} packs) from ${res.orderNumber} to Master Pending.`
                      );
                      onClose();
                    }}
                  />
                )}

                {order.sales_invoice && (
                  <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 sm:p-4 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs sm:text-sm font-bold text-navy">
                        Saved Invoice #{order.sales_invoice.invoice_no}
                      </span>
                      <span className="text-sm sm:text-base font-extrabold text-emerald-700 tabular-nums">
                        {fmtMoney(order.sales_invoice.grand_total)}
                      </span>
                    </div>
                    {order.sales_invoice.snapshot?.totals ? (
                      <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-1 text-xs">
                        {buildInvoiceSummaryRows(order.sales_invoice.snapshot)
                          .filter((row) => row.kind !== 'grand')
                          .map((row, idx) => (
                            <div
                              key={`${row.label}-${idx}`}
                              className={`flex justify-between ${
                                row.kind === 'discount'
                                  ? 'text-emerald-700 font-semibold'
                                  : row.kind === 'subtotal'
                                    ? 'font-semibold text-navy'
                                    : 'text-slate-600'
                              }`}
                            >
                              <span>{row.label}</span>
                              <span className="tabular-nums">{formatSummaryAmount(row)}</span>
                            </div>
                          ))}
                      </div>
                    ) : (
                      (order.sales_invoice.subtotal ?? 0) > 0 && (
                        <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-1 text-xs">
                          <div className="flex justify-between">
                            <span className="text-slate-500">Subtotal (Taxable)</span>
                            <span className="font-semibold text-navy tabular-nums">
                              {fmtMoney(order.sales_invoice.subtotal ?? 0)}
                            </span>
                          </div>
                        </div>
                      )
                    )}
                  </div>
                )}

                {/* 4. Dispatch Form (on BILLED) */}
                {order.status === 'BILLED' && (
                  <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 sm:p-4 space-y-3">
                    <h4 className="text-xs font-bold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
                      <Truck className="w-3.5 h-3.5 text-amberB2B" />
                      Dispatch Details
                    </h4>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                          Shipping Date *
                        </label>
                        <CustomDatePicker
                          ariaLabel="Shipping Date"
                          label="Shipping Date"
                          value={shippingDate}
                          onChange={setShippingDate}
                          placeholder="dd-mm-yyyy"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                          No. of Parcels
                        </label>
                        <input
                          type="number"
                          min={1}
                          placeholder="e.g. 3"
                          value={noOfParcels}
                          onChange={(e) => setNoOfParcels(e.target.value)}
                          className="w-full px-2.5 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                          Transport Name
                        </label>
                        <input
                          type="text"
                          placeholder="e.g. VRL Logistics"
                          value={transportName}
                          onChange={(e) => setTransportName(e.target.value)}
                          className="w-full px-2.5 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {/* 5. Action Buttons */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200">
                  <div className="flex flex-wrap items-center gap-2">
                    {order.sales_invoice && (
                      <>
                        <button
                          type="button"
                          onClick={() => setPreviewInvoiceId(order.sales_invoice!.id)}
                          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-navy"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          Preview Invoice
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void downloadInvoicePdf(
                              order.sales_invoice!.id,
                              order.sales_invoice!.invoice_no
                            ).catch((err) =>
                              setActionError(
                                err instanceof Error ? err.message : 'Excel download failed'
                              )
                            )
                          }
                          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-navy hover:bg-navy-light text-white text-xs font-semibold"
                        >
                          <Download className="w-3.5 h-3.5" />
                          Download Excel
                        </button>
                      </>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 ml-auto">
                    {order.status === 'BILLED' && (
                      <button
                        type="button"
                        disabled={dispatchMutation.isPending || !shippingDate}
                        onClick={() => dispatchMutation.mutate(order.id)}
                        className="inline-flex items-center justify-center gap-1.5 px-5 py-2.5 rounded-lg bg-amberB2B hover:bg-amberB2B-dark text-white text-xs sm:text-sm font-bold disabled:opacity-60 shadow-sm cursor-pointer"
                      >
                        <Truck className="w-4 h-4" />
                        {dispatchMutation.isPending ? 'Dispatching...' : 'Mark Dispatched'}
                      </button>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Add Product / Item Picker Sub-Modal */}
      {addItemOpen && (
        <div
          className="fixed inset-0 z-[60] bg-[#F1F5F9] flex items-center justify-center p-2 sm:p-4"
          onClick={() => setAddItemOpen(false)}
        >
          <div
            className="flex flex-col w-full max-w-xl max-h-[85dvh] bg-white rounded-xl shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="shrink-0 flex items-center justify-between px-4 py-3 bg-navy text-white">
              <h4 className="text-sm font-bold flex items-center gap-1.5">
                <Plus className="w-4 h-4 text-amberB2B" />
                Add Product Variant to Bill
              </h4>
              <button
                type="button"
                onClick={() => setAddItemOpen(false)}
                className="p-1 rounded-lg hover:bg-white/15"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={addItemSearch}
                  onChange={(e) => setAddItemSearch(e.target.value)}
                  placeholder="Search company, product, color, or size..."
                  className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>

              {catalogPickerQuery.isLoading ? (
                <div className="py-8 text-center text-xs text-slate-500">Loading catalog...</div>
              ) : (
                <div className="space-y-2">
                  {(catalogPickerQuery.data?.products ?? [])
                    .filter((p) => {
                      const q = addItemSearch.trim().toLowerCase();
                      if (!q) return true;
                      return (
                        p.name.toLowerCase().includes(q) ||
                        p.company_name.toLowerCase().includes(q) ||
                        p.variants.some(
                          (v) =>
                            v.color.toLowerCase().includes(q) ||
                            v.size.toLowerCase().includes(q)
                        )
                      );
                    })
                    .slice(0, 25)
                    .map((prod) => (
                      <div
                        key={prod.id}
                        className="border border-slate-200 rounded-lg p-3 space-y-2 bg-slate-50/50"
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-bold text-navy">
                            {prod.company_name} — {prod.name}
                          </span>
                          <span className="text-slate-500">
                            {prod.pieces_per_pack} pcs/pkt
                            {prod.mrp ? ` • MRP ₹${prod.mrp}` : ''}
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {prod.variants.map((v) => {
                            const alreadyOnBill = editableItems.some(
                              (r) => r.variant_id === v.id
                            );
                            return (
                              <button
                                key={v.id}
                                type="button"
                                disabled={alreadyOnBill || addItemBusy}
                                onClick={() => void handleAddVariantToBill(v.id)}
                                className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border transition-colors ${
                                  alreadyOnBill
                                    ? 'bg-slate-200 text-slate-500 border-slate-300 cursor-not-allowed'
                                    : 'bg-white hover:bg-navy hover:text-white text-navy border-slate-300 cursor-pointer'
                                }`}
                              >
                                {v.color} / {v.size} (Stk: {v.stock_packs})
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                </div>
              )}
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

      <InvoicePreviewModal
        invoiceId={previewInvoiceId}
        onClose={() => setPreviewInvoiceId(null)}
      />
    </>
  );
}
