/**
 * Pure bill calculation engine (v2). Shared verbatim with the client
 * (client/src/lib/billingCalc.ts) so the live preview and the server agree;
 * the server always re-runs it before saving or finalizing a bill.
 *
 * All money is handled in integer paise to avoid floating-point drift.
 *
 * Calculation order:
 *   1. Line gross        = qty_pcs x rate
 *   2. Line discount     = % of gross or fixed amount (capped at gross)  -> line net
 *   3. Bill discounts    = applied in entry order on the remaining amount; % applies to what
 *                          is left after earlier discounts, fixed amounts are capped at what is left.
 *                          Each bill discount is spread over lines in proportion to their net value.
 *   4. Additional charges = taxable, at their own GST % (default: highest line rate)
 *   5. GST               = CGST+SGST (half each) when place of supply is the seller's state, else IGST.
 *                          Tax is computed per rate slab on the aggregated taxable value.
 *   6. Grand total       = taxable + tax, rounded to the nearest rupee (Round Off shown separately).
 */

export type DiscountType = 'PERCENT' | 'AMOUNT';
export type BillTaxType = 'CGST_SGST' | 'IGST';

export interface BillLineInput {
  key: string;
  qty_pcs: number;
  rate: number;
  mrp?: number | null;
  discount_type?: DiscountType | null;
  discount_value?: number | null;
  gst_pct: number;
}

export interface BillDiscountInput {
  name: string;
  type: DiscountType;
  value: number;
}

export interface BillChargeInput {
  name: string;
  amount: number;
  gst_pct?: number | null;
}

export interface BillCalcInput {
  lines: BillLineInput[];
  discounts?: BillDiscountInput[];
  charges?: BillChargeInput[];
  seller_state: string;
  place_of_supply_state: string;
}

export interface BillLineResult {
  key: string;
  qty_pcs: number;
  rate: number;
  gst_pct: number;
  gross_amount: number;
  item_discount_amount: number;
  net_amount: number;
  bill_discount_amount: number;
  taxable_amount: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  line_total: number;
}

export interface BillDiscountResult extends BillDiscountInput {
  amount: number;
}

export interface BillChargeResult {
  name: string;
  amount: number;
  gst_pct: number;
}

export interface TaxSlabResult {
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

export interface BillSummary {
  total_products: number;
  total_quantity: number;
  gross_subtotal: number;
  item_discount_total: number;
  bill_discount_total: number;
  total_discount: number;
  charges_total: number;
  taxable_amount: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  total_tax: number;
  amount_before_round_off: number;
  round_off: number;
  grand_total: number;
}

export interface BillCalcResult {
  tax_type: BillTaxType;
  lines: BillLineResult[];
  discounts: BillDiscountResult[];
  charges: BillChargeResult[];
  tax_slabs: TaxSlabResult[];
  summary: BillSummary;
  errors: string[];
  is_valid: boolean;
}

const toPaise = (rupees: number): number => Math.round((Number(rupees) || 0) * 100);
const toRupees = (paise: number): number => Math.round(paise) / 100;
const pctOf = (paise: number, pct: number): number => Math.round((paise * pct) / 100);

export function normalizeStateName(state: string | null | undefined): string {
  return String(state ?? '')
    .replace(/^\s*\d{1,2}\s*-\s*/, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/&/g, 'and');
}

export function resolveBillTaxType(sellerState: string, placeOfSupplyState: string): BillTaxType {
  return normalizeStateName(sellerState) === normalizeStateName(placeOfSupplyState)
    ? 'CGST_SGST'
    : 'IGST';
}

/** Splits `totalPaise` across `weights` proportionally; the parts always sum exactly to the total. */
export function allocateProportionally(totalPaise: number, weights: number[]): number[] {
  const weightSum = weights.reduce((s, w) => s + Math.max(0, w), 0);
  if (totalPaise <= 0 || weightSum <= 0) return weights.map(() => 0);
  const raw = weights.map((w) => (totalPaise * Math.max(0, w)) / weightSum);
  const floors = raw.map((r) => Math.floor(r));
  let remainder = totalPaise - floors.reduce((s, f) => s + f, 0);
  const order = raw
    .map((r, i) => ({ i, frac: r - Math.floor(r) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of order) {
    if (remainder <= 0) break;
    floors[i] += 1;
    remainder -= 1;
  }
  return floors;
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

export function calculateBill(input: BillCalcInput): BillCalcResult {
  const errors: string[] = [];
  const taxType = resolveBillTaxType(input.seller_state, input.place_of_supply_state);

  if (!String(input.place_of_supply_state ?? '').trim()) {
    errors.push('Place of supply (state) is required');
  }
  if (input.lines.length === 0) {
    errors.push('Bill must contain at least one product line');
  }

  // 1-2. Line gross and line discount
  const lineWork = input.lines.map((line, idx) => {
    const label = `Line ${idx + 1}`;
    const qty = Number(line.qty_pcs);
    const rate = Number(line.rate);
    const gstPct = Number(line.gst_pct);
    if (!Number.isInteger(qty) || qty <= 0) errors.push(`${label}: quantity must be a whole number above 0`);
    if (!isFiniteNumber(rate) || rate <= 0) errors.push(`${label}: rate must be greater than 0`);
    if (line.mrp !== null && line.mrp !== undefined && (!isFiniteNumber(Number(line.mrp)) || Number(line.mrp) < 0)) {
      errors.push(`${label}: MRP cannot be negative`);
    }
    if (!isFiniteNumber(gstPct) || gstPct < 0 || gstPct > 40) errors.push(`${label}: GST % must be between 0 and 40`);

    const grossPaise = Math.max(0, Math.round(Math.max(0, qty) * toPaise(Math.max(0, rate))));
    let itemDiscPaise = 0;
    const dv = Number(line.discount_value ?? 0);
    if (line.discount_type && dv !== 0) {
      if (!isFiniteNumber(dv) || dv < 0) {
        errors.push(`${label}: discount cannot be negative`);
      } else if (line.discount_type === 'PERCENT') {
        if (dv > 100) errors.push(`${label}: discount % cannot exceed 100`);
        itemDiscPaise = pctOf(grossPaise, Math.min(dv, 100));
      } else {
        itemDiscPaise = toPaise(dv);
        if (itemDiscPaise > grossPaise) errors.push(`${label}: discount cannot exceed the line amount`);
      }
    }
    itemDiscPaise = Math.min(itemDiscPaise, grossPaise);
    return {
      key: line.key,
      qty,
      rate,
      gstPct: isFiniteNumber(gstPct) ? gstPct : 0,
      grossPaise,
      itemDiscPaise,
      netPaise: grossPaise - itemDiscPaise,
      billDiscPaise: 0,
    };
  });

  // 3. Bill discounts, sequential on the remaining amount
  const discounts: BillDiscountResult[] = [];
  let remainingPaise = lineWork.reduce((s, l) => s + l.netPaise, 0);
  (input.discounts ?? []).forEach((d, idx) => {
    const label = `Discount ${idx + 1}${d.name ? ` (${d.name})` : ''}`;
    const value = Number(d.value);
    let amountPaise = 0;
    if (!isFiniteNumber(value) || value < 0) {
      errors.push(`${label}: value cannot be negative`);
    } else if (d.type === 'PERCENT') {
      if (value > 100) errors.push(`${label}: % cannot exceed 100`);
      amountPaise = pctOf(remainingPaise, Math.min(value, 100));
    } else {
      amountPaise = toPaise(value);
      if (amountPaise > remainingPaise) {
        errors.push(`${label}: cannot exceed the remaining bill amount`);
        amountPaise = remainingPaise;
      }
    }
    amountPaise = Math.max(0, Math.min(amountPaise, remainingPaise));
    // Spread over lines in proportion to what each line still has left
    const shares = allocateProportionally(
      amountPaise,
      lineWork.map((l) => l.netPaise - l.billDiscPaise)
    );
    shares.forEach((share, i) => {
      lineWork[i].billDiscPaise += share;
    });
    remainingPaise -= amountPaise;
    discounts.push({ name: d.name, type: d.type, value, amount: toRupees(amountPaise) });
  });

  // 4. Additional charges
  const maxLineGst = lineWork.reduce((m, l) => Math.max(m, l.gstPct), 0);
  const charges: BillChargeResult[] = [];
  const chargeWork: Array<{ paise: number; gstPct: number }> = [];
  (input.charges ?? []).forEach((c, idx) => {
    const amount = Number(c.amount);
    if (!isFiniteNumber(amount) || amount < 0) {
      errors.push(`Charge ${idx + 1}: amount cannot be negative`);
      return;
    }
    const gstPct = c.gst_pct === null || c.gst_pct === undefined ? maxLineGst : Number(c.gst_pct);
    if (!isFiniteNumber(gstPct) || gstPct < 0 || gstPct > 40) {
      errors.push(`Charge ${idx + 1}: GST % must be between 0 and 40`);
      return;
    }
    if (amount === 0) return;
    chargeWork.push({ paise: toPaise(amount), gstPct });
    charges.push({ name: c.name, amount: toRupees(toPaise(amount)), gst_pct: gstPct });
  });

  // 5. GST per rate slab on aggregated taxable value
  const slabTaxable = new Map<number, number>();
  for (const l of lineWork) {
    const taxable = l.netPaise - l.billDiscPaise;
    slabTaxable.set(l.gstPct, (slabTaxable.get(l.gstPct) ?? 0) + taxable);
  }
  for (const c of chargeWork) {
    slabTaxable.set(c.gstPct, (slabTaxable.get(c.gstPct) ?? 0) + c.paise);
  }

  const taxSlabs: TaxSlabResult[] = [];
  let cgstTotal = 0;
  let sgstTotal = 0;
  let igstTotal = 0;
  for (const [gstPct, taxablePaise] of [...slabTaxable.entries()].sort((a, b) => a[0] - b[0])) {
    if (taxablePaise <= 0 && gstPct > 0) continue;
    if (taxType === 'CGST_SGST') {
      const half = gstPct / 2;
      const cgst = pctOf(taxablePaise, half);
      const sgst = pctOf(taxablePaise, half);
      cgstTotal += cgst;
      sgstTotal += sgst;
      taxSlabs.push({
        gst_pct: gstPct,
        taxable_amount: toRupees(taxablePaise),
        cgst_pct: half,
        sgst_pct: half,
        igst_pct: 0,
        cgst_amount: toRupees(cgst),
        sgst_amount: toRupees(sgst),
        igst_amount: 0,
        total_tax: toRupees(cgst + sgst),
      });
    } else {
      const igst = pctOf(taxablePaise, gstPct);
      igstTotal += igst;
      taxSlabs.push({
        gst_pct: gstPct,
        taxable_amount: toRupees(taxablePaise),
        cgst_pct: 0,
        sgst_pct: 0,
        igst_pct: gstPct,
        cgst_amount: 0,
        sgst_amount: 0,
        igst_amount: toRupees(igst),
        total_tax: toRupees(igst),
      });
    }
  }

  // Line-level tax (for reports / credit notes); slab totals above are authoritative for the invoice.
  const lines: BillLineResult[] = lineWork.map((l) => {
    const taxable = l.netPaise - l.billDiscPaise;
    let cgst = 0;
    let sgst = 0;
    let igst = 0;
    if (taxType === 'CGST_SGST') {
      cgst = pctOf(taxable, l.gstPct / 2);
      sgst = pctOf(taxable, l.gstPct / 2);
    } else {
      igst = pctOf(taxable, l.gstPct);
    }
    return {
      key: l.key,
      qty_pcs: l.qty,
      rate: l.rate,
      gst_pct: l.gstPct,
      gross_amount: toRupees(l.grossPaise),
      item_discount_amount: toRupees(l.itemDiscPaise),
      net_amount: toRupees(l.netPaise),
      bill_discount_amount: toRupees(l.billDiscPaise),
      taxable_amount: toRupees(taxable),
      cgst_amount: toRupees(cgst),
      sgst_amount: toRupees(sgst),
      igst_amount: toRupees(igst),
      line_total: toRupees(taxable + cgst + sgst + igst),
    };
  });

  const grossPaise = lineWork.reduce((s, l) => s + l.grossPaise, 0);
  const itemDiscPaise = lineWork.reduce((s, l) => s + l.itemDiscPaise, 0);
  const billDiscPaise = lineWork.reduce((s, l) => s + l.billDiscPaise, 0);
  const chargesPaise = chargeWork.reduce((s, c) => s + c.paise, 0);
  const taxablePaise = grossPaise - itemDiscPaise - billDiscPaise + chargesPaise;
  const taxPaise = cgstTotal + sgstTotal + igstTotal;
  const beforeRoundPaise = taxablePaise + taxPaise;
  const grandPaise = Math.round(beforeRoundPaise / 100) * 100;

  if (beforeRoundPaise < 0) errors.push('Final amount cannot be negative');
  if (lineWork.length > 0 && grandPaise <= 0) errors.push('Final payable amount must be greater than 0');

  const summary: BillSummary = {
    total_products: lineWork.length,
    total_quantity: lineWork.reduce((s, l) => s + Math.max(0, l.qty), 0),
    gross_subtotal: toRupees(grossPaise),
    item_discount_total: toRupees(itemDiscPaise),
    bill_discount_total: toRupees(billDiscPaise),
    total_discount: toRupees(itemDiscPaise + billDiscPaise),
    charges_total: toRupees(chargesPaise),
    taxable_amount: toRupees(taxablePaise),
    cgst_amount: toRupees(cgstTotal),
    sgst_amount: toRupees(sgstTotal),
    igst_amount: toRupees(igstTotal),
    total_tax: toRupees(taxPaise),
    amount_before_round_off: toRupees(beforeRoundPaise),
    round_off: toRupees(grandPaise - beforeRoundPaise),
    grand_total: toRupees(grandPaise),
  };

  const uniqueErrors = [...new Set(errors)];
  return {
    tax_type: taxType,
    lines,
    discounts,
    charges,
    tax_slabs: taxSlabs,
    summary,
    errors: uniqueErrors,
    is_valid: uniqueErrors.length === 0,
  };
}

/** Garment GST slab: product override wins, else rate per piece <= threshold -> low, else high. */
export function resolveGarmentGstPct(
  ratePerPiece: number,
  slab: { threshold: number; low: number; high: number },
  productOverride?: number | null
): number {
  if (productOverride !== null && productOverride !== undefined && Number.isFinite(Number(productOverride))) {
    return Number(productOverride);
  }
  return ratePerPiece <= slab.threshold ? slab.low : slab.high;
}

/** Summaries match when every figure the user saw equals the server's recalculation. */
export function summariesMatch(a: Partial<BillSummary> | null | undefined, b: BillSummary): boolean {
  if (!a) return false;
  const keys: Array<keyof BillSummary> = [
    'gross_subtotal',
    'total_discount',
    'taxable_amount',
    'cgst_amount',
    'sgst_amount',
    'igst_amount',
    'round_off',
    'grand_total',
  ];
  return keys.every((k) => Math.round(Number(a[k]) * 100) === Math.round(Number(b[k]) * 100));
}
