/**
 * Builds the rows of an invoice's totals box from its immutable snapshot.
 * Mirrors buildInvoiceDiscountRows() in server/src/services/invoicePdfService.ts so the
 * on-screen preview and the PDF show the same thing:
 *  - legacy bills (calc_version 1): discount was applied after GST
 *  - new bills (calc_version 2): discounts are applied before GST
 *  - the discount section is left out entirely when no discount was applied.
 */

export interface SnapshotDiscount {
  name: string;
  type: 'PERCENT' | 'AMOUNT';
  value: number;
  amount: number;
}

export interface SnapshotCharge {
  name: string;
  amount: number;
  gst_pct: number;
}

export interface SnapshotTaxSlab {
  gst_pct: number;
  taxable_amount: number;
  cgst_pct: number;
  sgst_pct: number;
  igst_pct: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  total_tax: number;
}

export interface SnapshotTotals {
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
}

export interface SummarySnapshot {
  calc_version?: number;
  tax_type: 'CGST_SGST' | 'IGST';
  discounts?: SnapshotDiscount[];
  charges?: SnapshotCharge[];
  tax_slabs?: SnapshotTaxSlab[];
  totals: SnapshotTotals;
}

export type SummaryRowKind = 'base' | 'discount' | 'subtotal' | 'charge' | 'tax' | 'roundoff' | 'grand';

export interface SummaryRow {
  label: string;
  amount: number;
  kind: SummaryRowKind;
  /** Shown with a leading minus sign. */
  negative?: boolean;
}

export function isV2Snapshot(snap: SummarySnapshot): boolean {
  return (snap.calc_version ?? 1) >= 2;
}

export function invoiceDiscountRows(snap: SummarySnapshot): Array<{ label: string; amount: number }> {
  if (!isV2Snapshot(snap)) {
    const amt = Number(snap.totals.discount_amount ?? 0);
    return amt > 0 ? [{ label: `Discount (${snap.totals.discount_pct ?? 0}%)`, amount: amt }] : [];
  }
  const rows: Array<{ label: string; amount: number }> = [];
  if ((snap.totals.item_discount_total ?? 0) > 0) {
    rows.push({ label: 'Item Discounts', amount: Number(snap.totals.item_discount_total) });
  }
  for (const d of snap.discounts ?? []) {
    if (d.amount <= 0) continue;
    const name = d.name?.trim() || 'Discount applied';
    rows.push({ label: d.type === 'PERCENT' ? `${name} (${d.value}%)` : name, amount: d.amount });
  }
  return rows;
}

function taxRows(snap: SummarySnapshot): SummaryRow[] {
  const slabs = (snap.tax_slabs ?? []).filter((s) => s.taxable_amount > 0 || s.total_tax > 0);
  if (slabs.length > 0) {
    const rows: SummaryRow[] = [];
    for (const s of slabs) {
      if (snap.tax_type === 'CGST_SGST') {
        rows.push({ label: `GST applied: CGST @ ${s.cgst_pct}%`, amount: s.cgst_amount, kind: 'tax' });
        rows.push({ label: `GST applied: SGST @ ${s.sgst_pct}%`, amount: s.sgst_amount, kind: 'tax' });
      } else {
        rows.push({ label: `GST applied: IGST @ ${s.igst_pct}%`, amount: s.igst_amount, kind: 'tax' });
      }
    }
    return rows;
  }
  return snap.tax_type === 'CGST_SGST'
    ? [
        { label: 'CGST', amount: Number(snap.totals.total_cgst ?? 0), kind: 'tax' },
        { label: 'SGST', amount: Number(snap.totals.total_sgst ?? 0), kind: 'tax' },
      ]
    : [{ label: 'IGST', amount: Number(snap.totals.total_igst ?? 0), kind: 'tax' }];
}

/** Ordered rows for the invoice totals box. */
export function buildInvoiceSummaryRows(snap: SummarySnapshot): SummaryRow[] {
  const t = snap.totals;
  const discounts = invoiceDiscountRows(snap);
  const rows: SummaryRow[] = [];
  const roundOff = Number(t.round_off ?? 0);

  if (isV2Snapshot(snap)) {
    rows.push({ label: 'Gross Amount', amount: Number(t.gross_subtotal ?? t.subtotal_taxable), kind: 'base' });
    for (const d of discounts) rows.push({ label: d.label, amount: d.amount, kind: 'discount', negative: true });
    if (discounts.length > 1) {
      rows.push({ label: 'Total discount applied', amount: Number(t.total_discount ?? 0), kind: 'discount', negative: true });
    }
    for (const c of snap.charges ?? []) {
      if (c.amount > 0) rows.push({ label: `Charge applied: ${c.name}`, amount: c.amount, kind: 'charge' });
    }
    rows.push({ label: 'Taxable Amount', amount: Number(t.taxable_amount ?? t.subtotal_taxable), kind: 'subtotal' });
    rows.push(...taxRows(snap));
  } else {
    const subtotal = Number(t.subtotal_taxable ?? 0);
    const totalTax = Number(t.total_tax ?? 0);
    rows.push({ label: 'Subtotal (Taxable Value)', amount: subtotal, kind: 'base' });
    rows.push(...taxRows(snap));
    rows.push({
      label: 'Total with GST',
      amount: Number(t.amount_with_gst ?? Math.round((subtotal + totalTax) * 100) / 100),
      kind: 'subtotal',
    });
    for (const d of discounts) rows.push({ label: `Less: ${d.label}`, amount: d.amount, kind: 'discount', negative: true });
  }

  if (Math.abs(roundOff) >= 0.005) {
    rows.push({ label: 'Round off applied', amount: roundOff, kind: 'roundoff' });
  }
  rows.push({ label: 'Grand Total', amount: Number(t.grand_total ?? 0), kind: 'grand' });
  return rows;
}

export const fmtInr = (val: number) =>
  `₹${Number(val).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function formatSummaryAmount(row: SummaryRow): string {
  if (row.kind === 'roundoff') {
    return row.amount >= 0 ? `+₹${row.amount.toFixed(2)}` : `−₹${Math.abs(row.amount).toFixed(2)}`;
  }
  return `${row.negative ? '−' : ''}${fmtInr(row.amount)}`;
}
