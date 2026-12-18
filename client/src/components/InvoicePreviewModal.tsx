import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { usePermission } from '../lib/permissions';
import { ExternalLink, FileText, QrCode, X } from 'lucide-react';
import { fetchApiPdf } from '../lib/pdfDownload';
import { ApiError, apiFetch, resolveAssetUrl } from '../lib/api';
import { useBackClose } from '../hooks/useBackClose';
import { safeXlsxName } from '../lib/billSaver';
import {
  buildInvoiceSummaryRows,
  formatSummaryAmount,
  isV2Snapshot,
  type SnapshotCharge,
  type SnapshotDiscount,
  type SnapshotTaxSlab,
} from '../lib/invoiceSummary';
import { BillSaveControls } from './BillSaveControls';
import { formatIstDateTime } from '../utils/orderStatus';

export interface InvoiceLineSnapshotDto {
  order_item_id: string;
  product_id: string;
  product_name: string;
  item_style: string;
  hsn_code: string;
  color: string;
  size_label: string;
  pieces_per_pack: number;
  packs: number;
  qty_pcs: number;
  mrp: number | null;
  rate: number;
  discount_pct?: number;
  gross_amount?: number;
  item_discount_amount?: number;
  bill_discount_amount?: number;
  line_total?: number;
  taxable_amount: number;
  gst_pct: number;
  cgst_pct: number;
  sgst_pct: number;
  igst_pct: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  total_tax: number;
}

export interface InvoiceSnapshotDto {
  calc_version?: number;
  place_of_supply?: string;
  discounts?: SnapshotDiscount[];
  charges?: SnapshotCharge[];
  tax_slabs?: SnapshotTaxSlab[];
  invoice_no: string;
  invoice_date: string;
  order_id: string;
  order_number: string;
  no_of_parcels: number | null;
  transport_name: string | null;
  terms_of_payment: string;
  seller: {
    firm_name: string;
    address: string;
    state: string;
    gstin: string;
    email: string | null;
    mobile: string | null;
    logo_url: string | null;
    payment_qr_url: string | null;
  };
  buyer: {
    shop_name: string;
    owner_name: string;
    gstin: string;
    mobile: string;
    email: string;
    bill_address: string;
    ship_address: string;
    state: string;
  };
  tax_type: 'CGST_SGST' | 'IGST';
  lines: InvoiceLineSnapshotDto[];
  hsn_summary: Array<{
    hsn_code: string;
    taxable_value: number;
    cgst_pct: number;
    cgst_amount: number;
    sgst_pct: number;
    sgst_amount: number;
    igst_pct: number;
    igst_amount: number;
    total_tax: number;
  }>;
  totals: {
    total_packs: number;
    total_pcs: number;
    subtotal_taxable: number;
    total_cgst: number;
    total_sgst: number;
    total_igst: number;
    total_tax: number;
    amount_with_gst?: number;
    discount_pct?: number;
    discount_amount?: number;
    gross_subtotal?: number;
    item_discount_total?: number;
    bill_discount_total?: number;
    total_discount?: number;
    charges_total?: number;
    taxable_amount?: number;
    round_off?: number;
    grand_total: number;
    tax_in_words: string;
    grand_total_in_words: string;
  };
}

interface InvoiceDetailResponse {
  invoice: {
    id: string;
    invoice_no: string;
    order_id: string;
    tax_type: 'CGST_SGST' | 'IGST';
    grand_total: number;
    created_at: string;
    no_of_parcels: number | null;
    transport_name: string | null;
    snapshot: InvoiceSnapshotDto;
  };
}

interface InvoicePreviewModalProps {
  invoiceId: string | null;
  onClose: () => void;
}

const fmtCurrency = (val: number) =>
  `₹${val.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

interface GroupedPreviewRow {
  product_label: string;
  pieces_per_pack: number;
  rate: number;
  packsBySize: Record<string, number>;
  total_packs: number;
  total_pcs: number;
  taxable_amount: number;
}

export function InvoicePreviewModal({ invoiceId, onClose }: InvoicePreviewModalProps) {
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [deletedFromDb, setDeletedFromDb] = useState(false);
  const canDeleteAfterSaveAs = usePermission('invoices.delete_after_save_as');
  const queryClient = useQueryClient();

  useBackClose(Boolean(invoiceId), onClose);

  useEffect(() => {
    setPdfError(null);
    setDeletedFromDb(false);
  }, [invoiceId]);

  useEffect(() => {
    if (!invoiceId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [invoiceId, onClose]);

  const { data, isLoading, error } = useQuery({
    queryKey: ['invoice-detail', invoiceId],
    enabled: Boolean(invoiceId),
    queryFn: () => apiFetch<InvoiceDetailResponse>(`/api/invoices/${invoiceId}`),
  });

  if (!invoiceId) return null;

  const inv = data?.invoice;
  const snap = inv?.snapshot;

  const v2 = snap ? isV2Snapshot(snap) : false;
  // Line amounts are qty x rate on new bills (discounts are listed in the summary)
  const lineAmount = (l: InvoiceLineSnapshotDto) => (v2 && l.gross_amount !== undefined ? l.gross_amount : l.taxable_amount);
  const matrixTotal = Number(
    (v2 ? snap?.totals?.gross_subtotal : undefined) ?? snap?.totals?.subtotal_taxable ?? 0
  );
  const summaryRows = snap ? buildInvoiceSummaryRows(snap) : [];

  const deliverableLines = (snap?.lines ?? []).filter((l) => l.packs > 0 || l.qty_pcs > 0);
  const dynamicSizes: string[] = [];
  const seenSizes = new Set<string>();
  for (const line of deliverableLines) {
    if (!seenSizes.has(line.size_label)) {
      seenSizes.add(line.size_label);
      dynamicSizes.push(line.size_label);
    }
  }
  const sizeLabels = dynamicSizes.length > 0 ? dynamicSizes : [];

  const groupedRowsMap = new Map<string, GroupedPreviewRow>();
  for (const line of deliverableLines) {
    const productLabel = line.color ? `${line.item_style} (${line.color})` : line.item_style;
    const key = `${line.item_style}::${line.color}::${line.pieces_per_pack}::${line.rate}`;
    const existing = groupedRowsMap.get(key) ?? {
      product_label: productLabel,
      pieces_per_pack: line.pieces_per_pack,
      rate: line.rate,
      packsBySize: {},
      total_packs: 0,
      total_pcs: 0,
      taxable_amount: 0,
    };
    existing.packsBySize[line.size_label] =
      (existing.packsBySize[line.size_label] ?? 0) + line.packs;
    existing.total_packs += line.packs;
    existing.total_pcs += line.qty_pcs;
    existing.taxable_amount =
      Math.round((existing.taxable_amount + lineAmount(line) + Number.EPSILON) * 100) / 100;
    groupedRowsMap.set(key, existing);
  }
  const matrixRows = Array.from(groupedRowsMap.values());

  const uniqueGstRates = Array.from(
    new Set(deliverableLines.map((l) => l.gst_pct))
  ).filter((n) => Number.isFinite(n));
  const singleGstPct = uniqueGstRates.length === 1 ? uniqueGstRates[0] : null;
  const legacyTaxLabel = (label: string) => {
    if (v2 || singleGstPct === null) return label;
    if (label === 'CGST' || label === 'SGST') return `${label} (${singleGstPct / 2}%)`;
    if (label === 'IGST') return `${label} (${singleGstPct}%)`;
    return label;
  };

  return (
    <div
      className="fixed inset-0 z-[60] bg-slate-900/65 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="invoice-preview-title"
    >
      <div
        className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-4xl max-h-[92dvh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Pinned Compact Header */}
        <div className="px-3.5 sm:px-6 py-3 border-b border-slate-200 bg-navy text-white flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <FileText className="w-5 h-5 text-amberB2B shrink-0" />
            <div className="min-w-0">
              <h2 id="invoice-preview-title" className="text-sm sm:text-base font-bold truncate">
                Tax Invoice Receipt {inv ? `— ${inv.invoice_no}` : ''}
              </h2>
              {snap && (
                <p className="text-[11px] text-slate-300 truncate">
                  Order #{snap.order_number} • {formatIstDateTime(snap.invoice_date)}
                </p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {inv && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    void fetchApiPdf(`/api/invoices/${inv.id}/pdf?inline=1`)
                      .then((blob) => {
                        const url = URL.createObjectURL(blob);
                        window.open(url, '_blank', 'noopener,noreferrer');
                        setTimeout(() => URL.revokeObjectURL(url), 60_000);
                      })
                      .catch((err) => setPdfError(err instanceof Error ? err.message : 'Could not open the PDF'))
                  }
                  title="Open the printable bill (PDF)"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 min-h-[36px] rounded-lg bg-white/15 hover:bg-white/25 text-white text-xs font-semibold"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Open PDF</span>
                </button>
                <BillSaveControls
                  pdfPath={`/api/invoices/${inv.id}/xlsx`}
                  fileName={safeXlsxName('Invoice', inv.invoice_no)}
                  enterToSave
                  disabled={deletedFromDb}
                  afterSaveAs={
                    canDeleteAfterSaveAs
                      ? {
                          run: async () => {
                            await apiFetch(`/api/invoices/${inv.id}/delete-after-save-as`, {
                              method: 'POST',
                              body: JSON.stringify({ confirm: true }),
                            });
                            setDeletedFromDb(true);
                            for (const key of ['sales-invoices', 'fulfillment-orders', 'order-detail', 'fulfillment-pending', 'master-pending', 'dashboard-summary', 'reports', 'credit-notes', 'notifications']) {
                              void queryClient.invalidateQueries({ queryKey: [key] });
                            }
                          },
                        }
                      : undefined
                  }
                  onMessage={(m) => {
                    if (m.type === 'error') setPdfError(m.text);
                  }}
                />
              </>
            )}
            <button
              type="button"
              onClick={onClose}
              className="w-9 h-9 flex items-center justify-center rounded-lg hover:bg-white/15 text-slate-200 hover:text-white"
              aria-label="Close invoice preview"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Single Scrollable Body */}
        <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden p-3 sm:p-6 bg-slate-100 space-y-4">
          {pdfError && (
            <div className="rounded-lg bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs text-red-700 font-medium">
              {pdfError}
            </div>
          )}

          {isLoading ? (
            <div className="py-16 text-center text-sm text-slate-500">
              Loading Tax Invoice...
            </div>
          ) : error || !snap ? (
            <div className="py-12 text-center text-sm text-red-600">
              {error instanceof ApiError ? error.message : 'Unable to load Tax Invoice'}
            </div>
          ) : (
            <div className="bg-white border border-slate-300 rounded-xl shadow-sm p-4 sm:p-6 space-y-5 text-xs text-slate-800">
              {/* Receipt Banner & Seller Header */}
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 border-b border-slate-200 pb-4">
                <div className="flex items-start gap-3">
                  {snap.seller.logo_url && (
                    <img
                      src={resolveAssetUrl(snap.seller.logo_url)}
                      alt={snap.seller.firm_name}
                      className="w-14 h-14 object-contain border border-slate-200 rounded-lg p-1 bg-white shrink-0"
                    />
                  )}
                  <div className="space-y-0.5">
                    <div className="text-[10px] font-bold uppercase tracking-widest text-amberB2B">
                      TAX INVOICE
                    </div>
                    <h3 className="text-base sm:text-lg font-extrabold text-navy">
                      {snap.seller.firm_name}
                    </h3>
                    <p className="text-[11px] text-slate-600 max-w-md">{snap.seller.address}</p>
                    <p className="text-[11px] text-slate-700">
                      GSTIN: <span className="font-mono font-bold">{snap.seller.gstin}</span> •
                      State: <strong>{snap.seller.state}</strong>
                    </p>
                    {(snap.seller.mobile || snap.seller.email) && (
                      <p className="text-[11px] text-slate-500">
                        {[snap.seller.mobile ? `Mob: ${snap.seller.mobile}` : null, snap.seller.email]
                          .filter(Boolean)
                          .join(' • ')}
                      </p>
                    )}
                  </div>
                </div>

                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-1 w-full sm:w-auto sm:min-w-[230px] text-[11px]">
                  <div className="flex justify-between gap-3">
                    <span className="text-slate-500">Invoice No:</span>
                    <strong className="font-mono text-navy">{snap.invoice_no}</strong>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-slate-500">Invoice Date:</span>
                    <strong className="text-right">{formatIstDateTime(snap.invoice_date)}</strong>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-slate-500">Order Ref:</span>
                    <strong className="font-mono">{snap.order_number}</strong>
                  </div>
                  {snap.place_of_supply && (
                    <div className="flex justify-between gap-3">
                      <span className="text-slate-500">Place of Supply:</span>
                      <strong className="text-right">{snap.place_of_supply}</strong>
                    </div>
                  )}
                  <div className="flex justify-between gap-3">
                    <span className="text-slate-500">Tax Type:</span>
                    <strong>{snap.tax_type === 'CGST_SGST' ? 'CGST + SGST' : 'IGST'}</strong>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-slate-500">Terms:</span>
                    <strong>{snap.terms_of_payment}</strong>
                  </div>
                  {(snap.no_of_parcels || snap.transport_name) && (
                    <div className="flex justify-between gap-3 pt-1 border-t border-slate-200">
                      <span className="text-slate-500">Dispatch:</span>
                      <span className="text-right font-medium">
                        {[
                          snap.no_of_parcels ? `${snap.no_of_parcels} Parcels` : null,
                          snap.transport_name,
                        ]
                          .filter(Boolean)
                          .join(' • ')}
                      </span>
                    </div>
                  )}
                </div>
              </div>

              {/* Buyer Info */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-slate-50 border border-slate-200 rounded-lg p-3.5 text-[11px]">
                <div className="space-y-0.5">
                  <div className="font-bold uppercase tracking-wider text-slate-500 text-[10px]">
                    Billed To (Buyer)
                  </div>
                  <div className="text-xs font-bold text-navy">{snap.buyer.shop_name}</div>
                  <div>
                    Prop: <strong>{snap.buyer.owner_name}</strong> • State:{' '}
                    <strong>{snap.buyer.state}</strong>
                  </div>
                  <div>
                    GSTIN:{' '}
                    <span className="font-mono font-semibold">{snap.buyer.gstin || 'N/A'}</span> •
                    Mob: {snap.buyer.mobile}
                  </div>
                  <div className="text-slate-600">{snap.buyer.bill_address}</div>
                </div>
                <div className="space-y-0.5">
                  <div className="font-bold uppercase tracking-wider text-slate-500 text-[10px]">
                    Shipped To (Delivery)
                  </div>
                  <div className="text-xs font-bold text-navy">{snap.buyer.shop_name}</div>
                  <div className="text-slate-600">{snap.buyer.ship_address}</div>
                </div>
              </div>

              {/* Mobile Zero-Scroll Tax Invoice Line Cards (< md) */}
              <div className="block md:hidden space-y-2.5">
                {matrixRows.map((row, idx) => {
                  const activeSizes = sizeLabels.filter(
                    (sz) => (row.packsBySize[sz] ?? 0) > 0
                  );
                  return (
                    <div
                      key={`${row.product_label}-${row.rate}-${idx}-mob`}
                      className="border border-slate-200 rounded-xl p-3 bg-slate-50/40 space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 font-bold text-navy text-xs leading-snug">
                          <span className="text-slate-400 mr-1.5">#{idx + 1}</span>
                          {row.product_label}
                        </div>
                        <div className="font-extrabold text-navy text-xs tabular-nums shrink-0">
                          {fmtCurrency(row.taxable_amount)}
                        </div>
                      </div>

                      {activeSizes.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {activeSizes.map((sz) => (
                            <span
                              key={sz}
                              className="px-2 py-0.5 rounded bg-slate-100 border border-slate-200 text-[11px] font-semibold text-navy"
                            >
                              {sz}: {row.packsBySize[sz]} pkt
                              {row.packsBySize[sz] === 1 ? '' : 's'}
                            </span>
                          ))}
                        </div>
                      )}

                      <div className="text-[11px] text-slate-600 tabular-nums">
                        {row.pieces_per_pack} pcs/pkt • {row.total_packs} Pkts •{' '}
                        {row.total_pcs} Pcs × {fmtCurrency(row.rate)}
                      </div>
                    </div>
                  );
                })}

                <div className="border border-slate-300 rounded-xl px-3.5 py-2.5 bg-slate-100 flex items-center justify-between gap-2 font-bold text-navy text-xs">
                  <span>
                    TOTAL: {snap.totals.total_packs} Pkts • {snap.totals.total_pcs} Pcs
                  </span>
                  <span className="tabular-nums">{fmtCurrency(matrixTotal)}</span>
                </div>
              </div>

              {/* Desktop Grouped Product x Size Matrix (>= md) */}
              <div className="hidden md:block overflow-x-auto border border-slate-200 rounded-lg">
                <table className="w-full text-[11px]">
                  <thead className="bg-navy text-white font-semibold">
                    <tr>
                      <th className="text-center px-2 py-2">Sr.</th>
                      <th className="text-left px-3 py-2">Product Name</th>
                      <th className="text-center px-2 py-2">Pcs/Pkt</th>
                      {sizeLabels.map((sz) => (
                        <th key={sz} className="text-center px-2 py-2 whitespace-nowrap">
                          {sz}
                        </th>
                      ))}
                      <th className="text-center px-2 py-2 whitespace-nowrap">Qty (Pkts)</th>
                      <th className="text-right px-2 py-2 whitespace-nowrap">Total Pcs</th>
                      <th className="text-right px-2 py-2">Rate</th>
                      <th className="text-right px-3 py-2">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {matrixRows.map((row, idx) => (
                      <tr key={`${row.product_label}-${row.rate}-${idx}`} className="hover:bg-slate-50/60">
                        <td className="px-2 py-2 text-center text-slate-500">{idx + 1}</td>
                        <td className="px-3 py-2 font-semibold text-navy whitespace-nowrap">
                          {row.product_label}
                        </td>
                        <td className="px-2 py-2 text-center">{row.pieces_per_pack}</td>
                        {sizeLabels.map((sz) => (
                          <td key={sz} className="px-2 py-2 text-center font-medium text-slate-700">
                            {row.packsBySize[sz] ? row.packsBySize[sz] : ''}
                          </td>
                        ))}
                        <td className="px-2 py-2 text-center font-semibold">{row.total_packs}</td>
                        <td className="px-2 py-2 text-right font-semibold">{row.total_pcs}</td>
                        <td className="px-2 py-2 text-right">{fmtCurrency(row.rate)}</td>
                        <td className="px-3 py-2 text-right font-bold text-navy">
                          {fmtCurrency(row.taxable_amount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="bg-slate-100 font-bold text-navy border-t border-slate-300">
                      <td className="px-2 py-2" />
                      <td className="px-3 py-2">TOTAL</td>
                      <td className="px-2 py-2" />
                      {sizeLabels.map((sz) => (
                        <td key={sz} className="px-2 py-2" />
                      ))}
                      <td className="px-2 py-2 text-center">{snap.totals.total_packs}</td>
                      <td className="px-2 py-2 text-right">{snap.totals.total_pcs}</td>
                      <td className="px-2 py-2" />
                      <td className="px-3 py-2 text-right">{fmtCurrency(matrixTotal)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>

              {/* Right-Aligned Totals Block */}
              <div className="flex justify-end">
                <div className="w-full sm:w-80 bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-1.5 text-xs">
                  {summaryRows.map((row, idx) => {
                    if (row.kind === 'grand') {
                      return (
                        <div key={idx} className="flex justify-between pt-2 border-t-2 border-navy text-sm font-extrabold text-navy">
                          <span>GRAND TOTAL (INR)</span>
                          <span>{formatSummaryAmount(row)}</span>
                        </div>
                      );
                    }
                    const tone =
                      row.kind === 'discount'
                        ? 'text-emerald-700 font-semibold'
                        : row.kind === 'subtotal'
                          ? 'pt-1.5 border-t border-slate-200 font-semibold text-navy'
                          : row.kind === 'roundoff'
                            ? 'text-[11px] text-slate-500'
                            : '';
                    return (
                      <div key={idx} className={`flex justify-between gap-3 ${tone}`}>
                        <span className={row.kind === 'base' || row.kind === 'tax' || row.kind === 'charge' ? 'text-slate-600' : ''}>
                          {legacyTaxLabel(row.label)}
                        </span>
                        <span className="tabular-nums">{formatSummaryAmount(row)}</span>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Grand Total (in words) + UPI QR + Signatory */}
              <div className="border-t border-slate-200 pt-4 space-y-3 text-[11px]">
                <div className="bg-amber-50/60 border border-amber-200 rounded-lg px-3 py-2">
                  <div>
                    <span className="text-slate-500">Grand Total (in words): </span>
                    <strong className="text-navy">{snap.totals.grand_total_in_words}</strong>
                  </div>
                </div>

                <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pt-1">
                  <div className="flex items-center justify-center sm:justify-start w-full sm:w-auto">
                    {snap.seller.payment_qr_url ? (
                      <div className="w-full sm:w-auto flex items-center justify-center gap-3 border border-slate-200 rounded-lg p-1.5 sm:p-2 bg-white">
                        <img
                          src={resolveAssetUrl(snap.seller.payment_qr_url)}
                          alt="UPI Payment QR"
                          className="w-24 h-24 sm:w-28 sm:h-28 object-contain shrink-0"
                        />
                        <div className="text-[11px] text-slate-600 pr-1.5">
                          <div className="font-bold text-navy flex items-center gap-1">
                            <QrCode className="w-3.5 h-3.5 text-amberB2B" />
                            Scan UPI QR to Pay
                          </div>
                          <div>Instant B2B UPI Settlement</div>
                        </div>
                      </div>
                    ) : (
                      <span className="text-slate-400 italic">
                        No UPI QR configured in Shop Settings
                      </span>
                    )}
                  </div>

                  <div className="text-center sm:text-right space-y-5 w-full sm:w-auto">
                    <div className="text-[10px] text-slate-500">
                      Subject to {snap.seller.state} Jurisdiction
                    </div>
                    <div className="font-bold text-navy">For {snap.seller.firm_name}</div>
                    <div className="text-[10px] text-slate-500 border-t border-slate-300 pt-1">
                      Authorised Signatory
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
