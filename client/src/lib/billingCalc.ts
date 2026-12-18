/**
 * Pure client-side bill calculation engine (v2), kept identical to
 * `server/src/services/billingCalc.ts` and `evaluateBillDraft` so live editing
 * previews are instant (0 network RTT) while the server remains authoritative
 * on draft save and bill finalization.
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

const GST_STATE_CODES: Record<string, string> = {
  'Jammu and Kashmir': '01',
  'Himachal Pradesh': '02',
  Punjab: '03',
  Chandigarh: '04',
  Uttarakhand: '05',
  Haryana: '06',
  Delhi: '07',
  Rajasthan: '08',
  'Uttar Pradesh': '09',
  Bihar: '10',
  Sikkim: '11',
  'Arunachal Pradesh': '12',
  Nagaland: '13',
  Manipur: '14',
  Mizoram: '15',
  Tripura: '16',
  Meghalaya: '17',
  Assam: '18',
  'West Bengal': '19',
  Jharkhand: '20',
  Odisha: '21',
  Chhattisgarh: '22',
  'Madhya Pradesh': '23',
  Gujarat: '24',
  'Dadra and Nagar Haveli and Daman and Diu': '26',
  Maharashtra: '27',
  Karnataka: '29',
  Goa: '30',
  Lakshadweep: '31',
  Kerala: '32',
  'Tamil Nadu': '33',
  Puducherry: '34',
  'Andaman and Nicobar Islands': '35',
  Telangana: '36',
  'Andhra Pradesh': '37',
  Ladakh: '38',
};

const statesByNormalized = new Map(
  Object.entries(GST_STATE_CODES).map(([name, code]) => [normalizeStateName(name), { name, code }])
);

export function canonicalStateName(state: string | null | undefined): string {
  return statesByNormalized.get(normalizeStateName(state))?.name ?? String(state ?? '').trim();
}

export function isKnownGstState(state: string | null | undefined): boolean {
  return statesByNormalized.has(normalizeStateName(state));
}

export function formatPlaceOfSupply(state: string | null | undefined): string {
  const name = canonicalStateName(state);
  const code = statesByNormalized.get(normalizeStateName(name))?.code ?? null;
  return code ? `${code}-${name}` : name;
}

export function resolveBillTaxType(sellerState: string, placeOfSupplyState: string): BillTaxType {
  return normalizeStateName(sellerState) === normalizeStateName(placeOfSupplyState)
    ? 'CGST_SGST'
    : 'IGST';
}

function allocateProportionally(totalPaise: number, weights: number[]): number[] {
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

export interface LocalEvalContext {
  seller_state: string;
  gst_slab: { threshold: number; low: number; high: number };
  party_buyer: {
    shop_name: string;
    owner_name: string;
    gstin: string;
    mobile: string;
    email: string;
    bill_address: string;
    ship_address: string;
    state: string;
  };
  items: Array<{
    variant_id: string;
    product_name: string;
    item_style: string;
    color: string;
    size_label: string;
    available_packs: number;
    in_order: boolean;
    is_active: boolean;
    gst_override: number | null;
  }>;
}

export interface LocalDraftInput {
  lines: Array<{
    variant_id: string;
    packs: number;
    qty_pcs: number;
    rate: number;
    mrp?: number | null;
    discount_type?: DiscountType | null;
    discount_value?: number | null;
    gst_pct?: number | null;
  }>;
  discounts: BillDiscountInput[];
  charges: BillChargeInput[];
  place_of_supply_state: string;
  buyer?: Partial<LocalEvalContext['party_buyer']> | null;
}

/**
 * Mirrors `evaluateBillDraft` + `serializeEvaluation` on the server so live edits
 * produce the exact same numbers, validations, and summary without a network round-trip.
 */
export function evaluateBillDraftLocally(ctx: LocalEvalContext, draft: LocalDraftInput) {
  const errors: string[] = [];
  const itemsById = new Map(ctx.items.map((it) => [it.variant_id, it]));
  const seen = new Set<string>();
  const resolvedLines: Array<{
    variant_id: string;
    qty_pcs: number;
    rate: number;
    mrp: number | null;
    discount_type: DiscountType | null;
    discount_value: number;
    gst_pct: number;
    item_style: string;
    color: string;
    size_label: string;
  }> = [];

  for (const dl of draft.lines) {
    const item = itemsById.get(dl.variant_id);
    if (!item) {
      errors.push('Bill contains a product that no longer exists');
      continue;
    }
    const label = `${item.item_style} ${item.color}/${item.size_label}`;
    if (seen.has(dl.variant_id)) {
      errors.push(`${label} appears twice on the bill. Merge the quantities into one row.`);
      continue;
    }
    seen.add(dl.variant_id);
    if (!item.in_order && !item.is_active) {
      errors.push(`${label} is inactive and cannot be added to a bill`);
      continue;
    }
    if (dl.packs > item.available_packs) {
      errors.push(
        `Insufficient stock for ${item.product_name} — ${label}: available ${item.available_packs} pkts, billing ${dl.packs} pkts`
      );
    }

    const qtyPcs = dl.qty_pcs;
    const discountValue = Number(dl.discount_value ?? 0);
    const discountPerPiece =
      dl.discount_type === 'PERCENT'
        ? (dl.rate * Math.min(100, discountValue)) / 100
        : dl.discount_type === 'AMOUNT' && qtyPcs > 0
          ? discountValue / qtyPcs
          : 0;
    const gstPct =
      dl.gst_pct !== null && dl.gst_pct !== undefined
        ? Number(dl.gst_pct)
        : resolveGarmentGstPct(
            Math.max(0, dl.rate - discountPerPiece),
            ctx.gst_slab,
            item.gst_override
          );

    resolvedLines.push({
      variant_id: dl.variant_id,
      qty_pcs: qtyPcs,
      rate: dl.rate,
      mrp: dl.mrp ?? null,
      discount_type: dl.discount_type ?? null,
      discount_value: discountValue,
      gst_pct: gstPct,
      item_style: item.item_style,
      color: item.color,
      size_label: item.size_label,
    });
  }

  const lines = resolvedLines.filter((l) => l.qty_pcs > 0);
  if (lines.length === 0 && errors.length === 0) {
    errors.push('At least one product must have Total Pcs above 0 to generate a bill');
  }
  for (const l of lines) {
    if (l.rate <= 0) {
      errors.push(`${l.item_style} ${l.color}/${l.size_label}: enter a rate per piece`);
    }
  }

  const posState = canonicalStateName(draft.place_of_supply_state);
  if (!isKnownGstState(posState)) {
    errors.push(`"${draft.place_of_supply_state}" is not a valid Indian state / UT for place of supply`);
  }

  const calc = calculateBill({
    lines: lines.map((l) => ({
      key: l.variant_id,
      qty_pcs: l.qty_pcs,
      rate: l.rate,
      mrp: l.mrp,
      discount_type: l.discount_type,
      discount_value: l.discount_value,
      gst_pct: l.gst_pct,
    })),
    discounts: draft.discounts,
    charges: draft.charges,
    seller_state: ctx.seller_state,
    place_of_supply_state: posState,
  });

  const buyerOverride = draft.buyer ?? {};
  const customerEdited =
    Object.entries(buyerOverride).some(
      ([k, v]) => v !== undefined && v !== (ctx.party_buyer as Record<string, unknown>)[k]
    ) || canonicalStateName(ctx.party_buyer.state) !== posState;

  const allErrors = [...new Set([...errors, ...calc.errors])];
  const calcByKey = new Map(calc.lines.map((l) => [l.key, l]));

  return {
    tax_type: calc.tax_type,
    place_of_supply: formatPlaceOfSupply(posState),
    customer_edited: customerEdited,
    lines: lines.map((l) => ({
      variant_id: l.variant_id,
      ...calcByKey.get(l.variant_id)!,
    })),
    discounts: calc.discounts,
    charges: calc.charges,
    tax_slabs: calc.tax_slabs,
    summary: calc.summary,
    errors: allErrors,
    is_valid: allErrors.length === 0,
  };
}
