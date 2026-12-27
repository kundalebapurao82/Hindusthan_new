import { CreditNoteStatus, Prisma, TaxType } from '@prisma/client';
import { prisma } from '../lib/prisma';
import {
  formatPlaceOfSupply,
  canonicalStateName,
  stateCodeOf,
} from '../utils/gstStates';
import { HttpError } from '../utils/httpError';
import {
  DEFAULT_ACCOUNTING_CONFIG,
  accountingConfigSchema,
  type AccountingExportConfig,
  type AccountingFilterInput,
  type SoftwarePreset,
} from '../validators/accountingSchemas';
import type {
  InvoiceChargeSnapshot,
  InvoiceSnapshot,
  InvoiceTaxSlabSnapshot,
} from './invoicePdfService';
import { DEFAULT_GST_SLAB, resolveBillingRate, resolveStatutoryGstPct, type GstSlabConfig } from './pricingService';

const IST_OFFSET_MIN = 330;
const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
const INVOICE_NO_REGEX = /^[A-Za-z0-9/-]{1,16}$/;
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

export const toPaise = (v: unknown): number => Math.round((Number(v ?? 0) || 0) * 100);
export const toRupees = (paise: number): number => Math.round(paise) / 100;

export function parseAccountingConfig(raw: unknown): AccountingExportConfig {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_ACCOUNTING_CONFIG };
  const merged = { ...DEFAULT_ACCOUNTING_CONFIG, ...(raw as Record<string, unknown>) };
  const parsed = accountingConfigSchema.safeParse(merged);
  return parsed.success ? parsed.data : { ...DEFAULT_ACCOUNTING_CONFIG };
}

export function formatRateLabel(rate: number): string {
  const clean = Math.round(rate * 100) / 100;
  return Number.isInteger(clean) ? String(clean) : String(clean);
}

export function resolveSalesLedgerName(
  config: AccountingExportConfig,
  taxType: TaxType,
  gstPct: number
): string {
  const rateStr = formatRateLabel(gstPct);
  const template =
    taxType === TaxType.IGST ? config.salesLedgerIgstTemplate : config.salesLedgerLocalTemplate;
  return template.replace(/\{rate\}/gi, rateStr);
}

export function getIstParts(d: Date) {
  const ist = new Date(d.getTime() + IST_OFFSET_MIN * 60_000);
  return {
    year: ist.getUTCFullYear(),
    month: ist.getUTCMonth() + 1,
    day: ist.getUTCDate(),
  };
}

export function istDateKey(d: Date): string {
  const p = getIstParts(d);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

export function formatPresetDate(d: Date, preset: SoftwarePreset | 'GSTR1'): string {
  const { year, month, day } = getIstParts(d);
  const dd = String(day).padStart(2, '0');
  const mm = String(month).padStart(2, '0');
  if (preset === 'TALLY' || preset === 'GSTR1') {
    return `${dd}-${MONTHS_SHORT[month - 1]}-${year}`;
  }
  if (preset === 'ZOHO') {
    return `${year}-${mm}-${dd}`;
  }
  return `${dd}/${mm}/${year}`;
}

export interface AccountingPeriod {
  from: Date;
  to: Date; // exclusive upper bound
  fromDate: string;
  toDate: string; // inclusive YYYY-MM-DD
  label: string;
}

function parseIstDateOnly(raw: string, fieldLabel: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  if (!m) throw new HttpError(400, `${fieldLabel} must be in YYYY-MM-DD format`);
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) - IST_OFFSET_MIN * 60_000);
  if (Number.isNaN(d.getTime())) throw new HttpError(400, `${fieldLabel} is invalid`);
  return d;
}

export function resolveAccountingPeriod(fromRaw?: string, toRaw?: string, now: Date = new Date()): AccountingPeriod {
  const ist = getIstParts(now);
  const dayMs = 86_400_000;
  let from: Date;
  let to: Date;

  if (fromRaw && toRaw) {
    from = parseIstDateOnly(fromRaw, 'From date');
    to = new Date(parseIstDateOnly(toRaw, 'To date').getTime() + dayMs);
    if (to <= from) throw new HttpError(400, 'To date must be on or after From date');
    if (to.getTime() - from.getTime() > 366 * 4 * dayMs) {
      throw new HttpError(400, 'Date range cannot exceed 4 years');
    }
  } else if (fromRaw && !toRaw) {
    from = parseIstDateOnly(fromRaw, 'From date');
    const todayStart = new Date(Date.UTC(ist.year, ist.month - 1, ist.day) - IST_OFFSET_MIN * 60_000);
    to = new Date(Math.max(from.getTime() + dayMs, todayStart.getTime() + dayMs));
  } else {
    // Default period = Current Indian Financial Year (01-04-YYYY to 31-03-(YYYY+1))
    const fyStartYear = ist.month >= 4 ? ist.year : ist.year - 1;
    from = new Date(Date.UTC(fyStartYear, 3, 1) - IST_OFFSET_MIN * 60_000);
    to = new Date(Date.UTC(fyStartYear + 1, 3, 1) - IST_OFFSET_MIN * 60_000);
  }

  const fromDate = istDateKey(from);
  const toDate = istDateKey(new Date(to.getTime() - 1));
  return {
    from,
    to,
    fromDate,
    toDate,
    label: `${fromDate} to ${toDate}`,
  };
}

export interface ValidationWarning {
  severity: 'error' | 'warning';
  code: 'INVALID_GSTIN' | 'MISSING_HSN' | 'INVALID_INVOICE_NO' | 'UNKNOWN_STATE' | 'MATH_MISMATCH';
  entityType: 'PARTY' | 'INVOICE' | 'INVOICE_ITEM';
  entityId: string;
  label: string;
  message: string;
}

export interface NormalizedSalesSlabRow {
  invoiceId: string;
  invoiceNo: string;
  createdAt: Date;
  partyId: string;
  partyName: string;
  partyGstin: string;
  partyState: string;
  placeOfSupply: string;
  taxType: TaxType;
  supplyType: 'Intra-State' | 'Inter-State';
  customerType: 'B2B' | 'B2C';
  salesLedgerName: string;
  hsnCode: string;
  uqc: 'PCS-PIECES';
  totalPcs: number;
  grossAmountP: number;
  itemDiscountP: number;
  billDiscountP: number;
  chargesAmountP: number;
  gstPct: number;
  taxableValueP: number;
  cgstPct: number;
  cgstAmountP: number;
  sgstPct: number;
  sgstAmountP: number;
  igstPct: number;
  igstAmountP: number;
  totalGstP: number;
  roundOffP: number;
  rowNetAmountP: number;
  invoiceGrandTotalP: number;
  orderNo: string;
  dispatchDate: Date | null;
  transportName: string;
  parcels: number | null;
  narration: string;
}

export interface NormalizedSalesItemRow {
  invoiceId: string;
  invoiceNo: string;
  createdAt: Date;
  partyId: string;
  partyName: string;
  partyGstin: string;
  partyState: string;
  placeOfSupply: string;
  taxType: TaxType;
  supplyType: 'Intra-State' | 'Inter-State';
  customerType: 'B2B' | 'B2C';
  salesLedgerName: string;
  isCharge: boolean;
  company: string;
  productName: string;
  itemStyle: string;
  hsnCode: string;
  color: string;
  size: string;
  packs: number;
  pcsPerPack: number;
  totalPcs: number;
  mrp: number | null;
  ratePerPc: number;
  grossAmountP: number;
  itemDiscountP: number;
  billDiscountP: number;
  chargesAmountP: number;
  gstPct: number;
  taxableValueP: number;
  cgstAmountP: number;
  sgstAmountP: number;
  igstAmountP: number;
  totalGstP: number;
  roundOffP: number;
  rowNetAmountP: number;
  invoiceGrandTotalP: number;
  orderNo: string;
  dispatchDate: Date | null;
  transportName: string;
  parcels: number | null;
}

export interface NormalizedInvoiceRecord {
  id: string;
  invoiceNo: string;
  createdAt: Date;
  calcVersion: number;
  partyId: string;
  partyName: string;
  partyGstin: string;
  partyState: string;
  placeOfSupply: string;
  taxType: TaxType;
  supplyType: 'Intra-State' | 'Inter-State';
  customerType: 'B2B' | 'B2C';
  orderNo: string;
  dispatchDate: Date | null;
  transportName: string;
  parcels: number | null;
  grossAmountP: number;
  itemDiscountP: number;
  billDiscountP: number;
  totalDiscountP: number;
  chargesTotalP: number;
  taxableAmountP: number;
  cgstAmountP: number;
  sgstAmountP: number;
  igstAmountP: number;
  totalTaxP: number;
  roundOffP: number;
  grandTotalP: number;
  slabRows: NormalizedSalesSlabRow[];
  itemRows: NormalizedSalesItemRow[];
  mathDriftP: number;
}

export interface NormalizedCreditNoteSlabRow {
  creditNoteId: string;
  creditNoteNo: string;
  noteDate: Date;
  originalInvoiceNo: string;
  originalInvoiceDate: Date | null;
  partyId: string;
  partyName: string;
  partyGstin: string;
  placeOfSupply: string;
  taxType: TaxType;
  supplyType: 'Intra-State' | 'Inter-State';
  customerType: 'B2B' | 'B2C';
  returnLedgerName: string;
  reason: string;
  hsnCode: string;
  gstPct: number;
  returnPcs: number;
  taxableValueP: number;
  cgstAmountP: number;
  sgstAmountP: number;
  igstAmountP: number;
  totalGstP: number;
  roundOffP: number;
  rowNetAmountP: number;
  creditNoteTotalP: number;
  remarks: string;
}

export interface NormalizedCreditNoteRecord {
  id: string;
  creditNoteNo: string;
  noteDate: Date;
  status: CreditNoteStatus;
  invoiceId: string | null;
  originalInvoiceNo: string;
  originalInvoiceDate: Date | null;
  partyId: string;
  partyName: string;
  partyGstin: string;
  partyState: string;
  placeOfSupply: string;
  taxType: TaxType;
  customerType: 'B2B' | 'B2C';
  taxableAmountP: number;
  cgstAmountP: number;
  sgstAmountP: number;
  igstAmountP: number;
  totalTaxP: number;
  roundOffP: number;
  totalAmountP: number;
  slabRows: NormalizedCreditNoteSlabRow[];
}

export interface NormalizedPaymentRecord {
  id: string;
  receiptNo: string;
  invoiceId: string | null;
  againstInvoiceNo: string;
  adjustedLabel: string;
  unallocatedAmountP: number;
  allocations: Array<{ invoiceId: string; invoiceNo: string; allocatedAmountP: number }>;
  partyId: string;
  partyName: string;
  partyGstin: string;
  partyState: string;
  bankAccountId: string | null;
  bankAccountLabel: string;
  paidAt: Date;
  mode: string;
  cashBankLedger: string;
  amountP: number;
  reference: string;
  notes: string;
}

export interface RawInvoiceInput {
  id: string;
  invoice_no: string;
  created_at: Date;
  calc_version: number;
  tax_type: TaxType;
  place_of_supply: string | null;
  subtotal: unknown;
  cgst_amount: unknown;
  sgst_amount: unknown;
  igst_amount: unknown;
  discount_amount: unknown;
  gross_amount: unknown;
  item_discount_total: unknown;
  bill_discount_total: unknown;
  total_discount: unknown;
  charges_total: unknown;
  taxable_amount: unknown;
  round_off: unknown;
  grand_total: unknown;
  charges_json: unknown;
  snapshot_json: unknown;
  order: {
    order_number: string;
    shipping_date: Date | null;
    dispatched_at: Date | null;
    transport_name: string | null;
    no_of_parcels: number | null;
    party: {
      id: string;
      firm_name: string;
      gstin: string;
      state: string;
    };
  };
  items: Array<{
    id: string;
    product_name: string;
    item_style: string;
    hsn_code: string;
    color: string;
    size_label: string;
    pieces_per_pack: number;
    packs: number;
    qty_pcs: number;
    mrp: unknown;
    rate: unknown;
    gross_amount: unknown;
    item_discount_amount: unknown;
    bill_discount_amount: unknown;
    taxable_amount: unknown;
    gst_pct: unknown;
    cgst_amount: unknown;
    sgst_amount: unknown;
    igst_amount: unknown;
    line_total: unknown;
    product?: { company?: { name: string } | null } | null;
  }>;
}

export interface RawCreditNoteInput {
  id: string;
  credit_note_no: string;
  invoice_id: string | null;
  note_date: Date;
  reason: string;
  remarks: string | null;
  status: CreditNoteStatus;
  tax_type: TaxType;
  place_of_supply: string | null;
  taxable_amount: unknown;
  cgst_amount: unknown;
  sgst_amount: unknown;
  igst_amount: unknown;
  total_tax: unknown;
  round_off: unknown;
  total_amount: unknown;
  snapshot_json: unknown;
  party: {
    id: string;
    firm_name: string;
    gstin: string;
    state: string;
  };
  invoice: {
    invoice_no: string;
    created_at: Date;
  } | null;
  items: Array<{
    id: string;
    qty_pcs: number;
    taxable_amount: unknown;
    gst_pct: unknown;
    cgst_amount: unknown;
    sgst_amount: unknown;
    igst_amount: unknown;
    line_total: unknown;
    invoice_item?: { hsn_code: string } | null;
    variant?: { product?: { hsn_code: string } | null } | null;
  }>;
}

/**
 * Normalizes a single SalesInvoice (v1 or v2) into slab rows and item+charge rows
 * whose Row_Net_Amount sums exactly to SalesInvoice.grand_total in integer paise.
 */
export function normalizeSalesInvoice(
  inv: RawInvoiceInput,
  config: AccountingExportConfig
): NormalizedInvoiceRecord {
  const snapshot = (inv.snapshot_json && typeof inv.snapshot_json === 'object'
    ? inv.snapshot_json
    : {}) as Partial<InvoiceSnapshot>;

  const partyName = snapshot.buyer?.shop_name?.trim() || inv.order.party.firm_name;
  const partyGstin = (snapshot.buyer?.gstin ?? inv.order.party.gstin ?? '').trim().toUpperCase();
  const partyStateRaw = snapshot.buyer?.state?.trim() || inv.order.party.state;
  const partyState = canonicalStateName(partyStateRaw);
  const posRaw = inv.place_of_supply?.trim() || snapshot.place_of_supply?.trim() || partyStateRaw;
  const placeOfSupply = formatPlaceOfSupply(posRaw);
  const supplyType = inv.tax_type === TaxType.IGST ? 'Inter-State' : 'Intra-State';
  const customerType = partyGstin.length > 0 ? 'B2B' : 'B2C';
  const dispatchDate = inv.order.shipping_date ?? inv.order.dispatched_at ?? null;
  const transportName = inv.order.transport_name ?? '';
  const parcels = inv.order.no_of_parcels ?? null;

  const isV2 = (inv.calc_version ?? 1) >= 2;
  const grandTotalP = toPaise(inv.grand_total);
  const cgstHeaderP = toPaise(inv.cgst_amount);
  const sgstHeaderP = toPaise(inv.sgst_amount);
  const igstHeaderP = toPaise(inv.igst_amount);
  const taxableHeaderP = isV2
    ? toPaise(inv.taxable_amount)
    : toPaise(inv.taxable_amount) > 0
      ? toPaise(inv.taxable_amount)
      : toPaise(inv.subtotal);
  const roundOffHeaderP = toPaise(inv.round_off);

  const chargesRaw: InvoiceChargeSnapshot[] = Array.isArray(inv.charges_json)
    ? (inv.charges_json as InvoiceChargeSnapshot[])
    : Array.isArray(snapshot.charges)
      ? snapshot.charges
      : [];

  // Map items + charges into per-rate buckets first
  const rateBuckets = new Map<
    number,
    {
      gstPct: number;
      hsnCodes: Set<string>;
      totalPcs: number;
      grossP: number;
      itemDiscP: number;
      billDiscP: number;
      chargesP: number;
      itemsTaxableP: number;
      itemsCgstP: number;
      itemsSgstP: number;
      itemsIgstP: number;
    }
  >();

  const ensureBucket = (gstPct: number) => {
    const cleanRate = Math.round(gstPct * 100) / 100;
    let b = rateBuckets.get(cleanRate);
    if (!b) {
      b = {
        gstPct: cleanRate,
        hsnCodes: new Set<string>(),
        totalPcs: 0,
        grossP: 0,
        itemDiscP: 0,
        billDiscP: 0,
        chargesP: 0,
        itemsTaxableP: 0,
        itemsCgstP: 0,
        itemsSgstP: 0,
        itemsIgstP: 0,
      };
      rateBuckets.set(cleanRate, b);
    }
    return b;
  };

  for (const item of inv.items) {
    const rate = Number(item.gst_pct ?? 0);
    const b = ensureBucket(rate);
    if (item.hsn_code?.trim()) b.hsnCodes.add(item.hsn_code.trim());
    b.totalPcs += item.qty_pcs;
    const gP = toPaise(item.gross_amount);
    const itemTaxableP = toPaise(item.taxable_amount);
    b.grossP += gP > 0 ? gP : itemTaxableP;
    b.itemDiscP += toPaise(item.item_discount_amount);
    b.billDiscP += toPaise(item.bill_discount_amount);
    b.itemsTaxableP += itemTaxableP;
    b.itemsCgstP += toPaise(item.cgst_amount);
    b.itemsSgstP += toPaise(item.sgst_amount);
    b.itemsIgstP += toPaise(item.igst_amount);
  }

  for (const ch of chargesRaw) {
    const chAmtP = toPaise(ch.amount);
    if (chAmtP <= 0) continue;
    const rate = Number(ch.gst_pct ?? 0);
    const b = ensureBucket(rate);
    b.chargesP += chAmtP;
  }

  if (rateBuckets.size === 0) {
    ensureBucket(0);
  }

  // Authoritative tax_slabs lookup (v2)
  const snapshotSlabs = new Map<number, InvoiceTaxSlabSnapshot>();
  for (const s of snapshot.tax_slabs ?? []) {
    const key = Math.round(Number(s.gst_pct) * 100) / 100;
    snapshotSlabs.set(key, s);
  }

  const sortedRates = [...rateBuckets.keys()].sort((a, b) => a - b);

  // Build provisional slab rows
  interface ProvisionalSlab {
    gstPct: number;
    hsnCode: string;
    totalPcs: number;
    grossP: number;
    itemDiscP: number;
    billDiscP: number;
    chargesP: number;
    taxableP: number;
    cgstPct: number;
    cgstP: number;
    sgstPct: number;
    sgstP: number;
    igstPct: number;
    igstP: number;
  }

  const provisional: ProvisionalSlab[] = sortedRates.map((rate) => {
    const b = rateBuckets.get(rate)!;
    const snap = snapshotSlabs.get(rate);
    const taxableP = snap ? toPaise(snap.taxable_amount) : b.itemsTaxableP + b.chargesP;

    let cgstP = 0;
    let sgstP = 0;
    let igstP = 0;
    let cgstPct = 0;
    let sgstPct = 0;
    let igstPct = 0;

    if (snap) {
      cgstP = toPaise(snap.cgst_amount);
      sgstP = toPaise(snap.sgst_amount);
      igstP = toPaise(snap.igst_amount);
      cgstPct = snap.cgst_pct;
      sgstPct = snap.sgst_pct;
      igstPct = snap.igst_pct;
    } else if (inv.tax_type === TaxType.IGST) {
      igstPct = rate;
      const chTaxP = b.chargesP > 0 ? Math.round((b.chargesP * rate) / 100) : 0;
      igstP = b.itemsIgstP + chTaxP;
    } else {
      cgstPct = rate / 2;
      sgstPct = rate / 2;
      const chTaxHalfP = b.chargesP > 0 ? Math.round((b.chargesP * (rate / 2)) / 100) : 0;
      cgstP = b.itemsCgstP + chTaxHalfP;
      sgstP = b.itemsSgstP + chTaxHalfP;
    }

    return {
      gstPct: rate,
      hsnCode: [...b.hsnCodes].sort().join(', '),
      totalPcs: b.totalPcs,
      grossP: b.grossP,
      itemDiscP: b.itemDiscP,
      billDiscP: b.billDiscP,
      chargesP: b.chargesP,
      taxableP,
      cgstPct,
      cgstP,
      sgstPct,
      sgstP,
      igstPct,
      igstP,
    };
  });

  // Reconcile slab sums against invoice header taxable/tax totals so SUM(slabs) === header
  const sumSlabTaxableP = provisional.reduce((s, x) => s + x.taxableP, 0);
  const sumSlabCgstP = provisional.reduce((s, x) => s + x.cgstP, 0);
  const sumSlabSgstP = provisional.reduce((s, x) => s + x.sgstP, 0);
  const sumSlabIgstP = provisional.reduce((s, x) => s + x.igstP, 0);

  if (provisional.length > 0) {
    provisional[0].taxableP += taxableHeaderP - sumSlabTaxableP;
    provisional[0].cgstP += cgstHeaderP - sumSlabCgstP;
    provisional[0].sgstP += sgstHeaderP - sumSlabSgstP;
    provisional[0].igstP += igstHeaderP - sumSlabIgstP;
  }

  // Legacy v1 post-GST discount support
  const legacyPostDiscountP =
    !isV2 && toPaise(inv.bill_discount_total) === 0 ? toPaise(inv.discount_amount) : 0;
  if (legacyPostDiscountP > 0 && provisional.length > 0) {
    provisional[0].billDiscP += legacyPostDiscountP;
  }

  const narrationParts: string[] = [`Order ${inv.order.order_number}`];
  if (transportName) narrationParts.push(`Transport: ${transportName}`);
  if (parcels !== null && parcels > 0) narrationParts.push(`Parcels: ${parcels}`);
  const narration = narrationParts.join(' | ');

  // Place exact reconciling delta (roundOff for v2, or roundOff - legacyPostDiscount for v1)
  // on row 0 so SUM(Row_Net_Amount) === SalesInvoice.grand_total to the exact paisa.
  const preRoundTotalP = provisional.reduce(
    (s, x) => s + x.taxableP + x.cgstP + x.sgstP + x.igstP,
    0
  );
  const totalDeltaForRow0P = grandTotalP - preRoundTotalP;

  const slabRows: NormalizedSalesSlabRow[] = provisional.map((s, idx) => {
    const totalGstP = s.cgstP + s.sgstP + s.igstP;
    const roundOffOnRowP = idx === 0 ? totalDeltaForRow0P : 0;
    const rowNetAmountP = s.taxableP + totalGstP + roundOffOnRowP;

    return {
      invoiceId: inv.id,
      invoiceNo: inv.invoice_no,
      createdAt: inv.created_at,
      partyId: inv.order.party.id,
      partyName,
      partyGstin,
      partyState,
      placeOfSupply,
      taxType: inv.tax_type,
      supplyType,
      customerType,
      salesLedgerName: resolveSalesLedgerName(config, inv.tax_type, s.gstPct),
      hsnCode: s.hsnCode,
      uqc: 'PCS-PIECES',
      totalPcs: s.totalPcs,
      grossAmountP: s.grossP,
      itemDiscountP: s.itemDiscP,
      billDiscountP: s.billDiscP,
      chargesAmountP: s.chargesP,
      gstPct: s.gstPct,
      taxableValueP: s.taxableP,
      cgstPct: s.cgstPct,
      cgstAmountP: s.cgstP,
      sgstPct: s.sgstPct,
      sgstAmountP: s.sgstP,
      igstPct: s.igstPct,
      igstAmountP: s.igstP,
      totalGstP,
      roundOffP: idx === 0 ? (isV2 ? roundOffHeaderP : totalDeltaForRow0P) : 0,
      rowNetAmountP,
      invoiceGrandTotalP: grandTotalP,
      orderNo: inv.order.order_number,
      dispatchDate,
      transportName,
      parcels,
      narration,
    };
  });

  // Build Item-Wise + Charge rows whose Row_Net_Amount also sums to grandTotalP
  const rawItemRows: NormalizedSalesItemRow[] = [];
  for (const it of inv.items) {
    const gstPct = Number(it.gst_pct ?? 0);
    const taxableP = toPaise(it.taxable_amount);
    const grossP = toPaise(it.gross_amount) > 0 ? toPaise(it.gross_amount) : taxableP;
    const cgstP = toPaise(it.cgst_amount);
    const sgstP = toPaise(it.sgst_amount);
    const igstP = toPaise(it.igst_amount);
    const totalGstP = cgstP + sgstP + igstP;
    rawItemRows.push({
      invoiceId: inv.id,
      invoiceNo: inv.invoice_no,
      createdAt: inv.created_at,
      partyId: inv.order.party.id,
      partyName,
      partyGstin,
      partyState,
      placeOfSupply,
      taxType: inv.tax_type,
      supplyType,
      customerType,
      salesLedgerName: resolveSalesLedgerName(config, inv.tax_type, gstPct),
      isCharge: false,
      company: it.product?.company?.name ?? it.product_name,
      productName: it.product_name,
      itemStyle: it.item_style,
      hsnCode: it.hsn_code,
      color: it.color,
      size: it.size_label,
      packs: it.packs,
      pcsPerPack: it.pieces_per_pack,
      totalPcs: it.qty_pcs,
      mrp: it.mrp === null || it.mrp === undefined ? null : Number(it.mrp),
      ratePerPc: Number(it.rate),
      grossAmountP: grossP,
      itemDiscountP: toPaise(it.item_discount_amount),
      billDiscountP: toPaise(it.bill_discount_amount),
      chargesAmountP: 0,
      gstPct,
      taxableValueP: taxableP,
      cgstAmountP: cgstP,
      sgstAmountP: sgstP,
      igstAmountP: igstP,
      totalGstP,
      roundOffP: 0,
      rowNetAmountP: taxableP + totalGstP,
      invoiceGrandTotalP: grandTotalP,
      orderNo: inv.order.order_number,
      dispatchDate,
      transportName,
      parcels,
    });
  }

  for (const ch of chargesRaw) {
    const chAmtP = toPaise(ch.amount);
    if (chAmtP <= 0) continue;
    const gstPct = Number(ch.gst_pct ?? 0);
    const cgstP = inv.tax_type === TaxType.CGST_SGST ? Math.round((chAmtP * (gstPct / 2)) / 100) : 0;
    const sgstP = inv.tax_type === TaxType.CGST_SGST ? Math.round((chAmtP * (gstPct / 2)) / 100) : 0;
    const igstP = inv.tax_type === TaxType.IGST ? Math.round((chAmtP * gstPct) / 100) : 0;
    const totalGstP = cgstP + sgstP + igstP;
    rawItemRows.push({
      invoiceId: inv.id,
      invoiceNo: inv.invoice_no,
      createdAt: inv.created_at,
      partyId: inv.order.party.id,
      partyName,
      partyGstin,
      partyState,
      placeOfSupply,
      taxType: inv.tax_type,
      supplyType,
      customerType,
      salesLedgerName: config.chargesLedger,
      isCharge: true,
      company: '',
      productName: ch.name || 'Additional Charge',
      itemStyle: 'Additional Charge',
      hsnCode: '9965',
      color: '',
      size: '',
      packs: 0,
      pcsPerPack: 0,
      totalPcs: 0,
      mrp: null,
      ratePerPc: toRupees(chAmtP),
      grossAmountP: 0,
      itemDiscountP: 0,
      billDiscountP: 0,
      chargesAmountP: chAmtP,
      gstPct,
      taxableValueP: chAmtP,
      cgstAmountP: cgstP,
      sgstAmountP: sgstP,
      igstAmountP: igstP,
      totalGstP,
      roundOffP: 0,
      rowNetAmountP: chAmtP + totalGstP,
      invoiceGrandTotalP: grandTotalP,
      orderNo: inv.order.order_number,
      dispatchDate,
      transportName,
      parcels,
    });
  }

  if (rawItemRows.length > 0) {
    const sumItemNetP = rawItemRows.reduce((s, r) => s + r.rowNetAmountP, 0);
    const diffP = grandTotalP - sumItemNetP;
    rawItemRows[0].roundOffP = diffP;
    rawItemRows[0].rowNetAmountP += diffP;
  }

  const headerGrossP = isV2
    ? toPaise(inv.gross_amount)
    : rawItemRows.reduce((s, r) => s + r.grossAmountP, 0);
  const headerItemDiscP = isV2 ? toPaise(inv.item_discount_total) : 0;
  const headerBillDiscP = isV2 ? toPaise(inv.bill_discount_total) : legacyPostDiscountP;
  const headerTotalDiscP = isV2 ? toPaise(inv.total_discount) : legacyPostDiscountP;
  const headerChargesP = isV2
    ? toPaise(inv.charges_total)
    : chargesRaw.reduce((s, c) => s + toPaise(c.amount), 0);

  const mathDriftP = isV2
    ? Math.abs(
        taxableHeaderP + cgstHeaderP + sgstHeaderP + igstHeaderP + roundOffHeaderP - grandTotalP
      )
    : 0;

  return {
    id: inv.id,
    invoiceNo: inv.invoice_no,
    createdAt: inv.created_at,
    calcVersion: inv.calc_version ?? 1,
    partyId: inv.order.party.id,
    partyName,
    partyGstin,
    partyState,
    placeOfSupply,
    taxType: inv.tax_type,
    supplyType,
    customerType,
    orderNo: inv.order.order_number,
    dispatchDate,
    transportName,
    parcels,
    grossAmountP: headerGrossP,
    itemDiscountP: headerItemDiscP,
    billDiscountP: headerBillDiscP,
    totalDiscountP: headerTotalDiscP,
    chargesTotalP: headerChargesP,
    taxableAmountP: taxableHeaderP,
    cgstAmountP: cgstHeaderP,
    sgstAmountP: sgstHeaderP,
    igstAmountP: igstHeaderP,
    totalTaxP: cgstHeaderP + sgstHeaderP + igstHeaderP,
    roundOffP: roundOffHeaderP,
    grandTotalP,
    slabRows,
    itemRows: rawItemRows,
    mathDriftP,
  };
}

export function normalizeCreditNote(
  note: RawCreditNoteInput,
  config: AccountingExportConfig
): NormalizedCreditNoteRecord {
  const snapshot = (note.snapshot_json && typeof note.snapshot_json === 'object'
    ? note.snapshot_json
    : {}) as {
    place_of_supply?: string;
    tax_slabs?: InvoiceTaxSlabSnapshot[];
    buyer?: { shop_name?: string; gstin?: string; state?: string };
    lines?: Array<{ hsn_code?: string; gst_pct?: number; qty_pcs?: number }>;
  };

  const partyName = snapshot.buyer?.shop_name?.trim() || note.party.firm_name;
  const partyGstin = (snapshot.buyer?.gstin ?? note.party.gstin ?? '').trim().toUpperCase();
  const partyStateRaw = snapshot.buyer?.state?.trim() || note.party.state;
  const partyState = canonicalStateName(partyStateRaw);
  const posRaw = note.place_of_supply?.trim() || snapshot.place_of_supply?.trim() || partyStateRaw;
  const placeOfSupply = formatPlaceOfSupply(posRaw);
  const supplyType = note.tax_type === TaxType.IGST ? 'Inter-State' : 'Intra-State';
  const customerType = partyGstin.length > 0 ? 'B2B' : 'B2C';

  const taxableP = toPaise(note.taxable_amount);
  const cgstP = toPaise(note.cgst_amount);
  const sgstP = toPaise(note.sgst_amount);
  const igstP = toPaise(note.igst_amount);
  const totalTaxP = cgstP + sgstP + igstP;
  const roundOffP = toPaise(note.round_off);
  const totalAmountP = toPaise(note.total_amount);

  // Build per-rate buckets from items (with snapshot.lines HSN fallback)
  const rateBuckets = new Map<
    number,
    {
      pcs: number;
      hsnCodes: Set<string>;
      taxableP: number;
      cgstP: number;
      sgstP: number;
      igstP: number;
    }
  >();

  const ensureRate = (r: number) => {
    const k = Math.round(r * 100) / 100;
    let b = rateBuckets.get(k);
    if (!b) {
      b = { pcs: 0, hsnCodes: new Set<string>(), taxableP: 0, cgstP: 0, sgstP: 0, igstP: 0 };
      rateBuckets.set(k, b);
    }
    return b;
  };

  for (const item of note.items) {
    const b = ensureRate(Number(item.gst_pct ?? 0));
    b.pcs += item.qty_pcs;
    const hsn = item.invoice_item?.hsn_code?.trim() || item.variant?.product?.hsn_code?.trim();
    if (hsn) b.hsnCodes.add(hsn);
    b.taxableP += toPaise(item.taxable_amount);
    b.cgstP += toPaise(item.cgst_amount);
    b.sgstP += toPaise(item.sgst_amount);
    b.igstP += toPaise(item.igst_amount);
  }

  for (const snapLine of snapshot.lines ?? []) {
    if (snapLine.hsn_code?.trim()) {
      ensureRate(Number(snapLine.gst_pct ?? 0)).hsnCodes.add(snapLine.hsn_code.trim());
    }
  }

  const snapSlabs = new Map<number, InvoiceTaxSlabSnapshot>();
  for (const s of snapshot.tax_slabs ?? []) {
    const k = Math.round(Number(s.gst_pct) * 100) / 100;
    snapSlabs.set(k, s);
    ensureRate(k);
  }

  if (rateBuckets.size === 0) ensureRate(0);

  const rates = [...rateBuckets.keys()].sort((a, b) => a - b);
  const provisional = rates.map((rate) => {
    const b = rateBuckets.get(rate)!;
    const snap = snapSlabs.get(rate);
    return {
      rate,
      pcs: b.pcs,
      hsn: [...b.hsnCodes].sort().join(', '),
      taxableP: snap ? toPaise(snap.taxable_amount) : b.taxableP,
      cgstP: snap ? toPaise(snap.cgst_amount) : b.cgstP,
      sgstP: snap ? toPaise(snap.sgst_amount) : b.sgstP,
      igstP: snap ? toPaise(snap.igst_amount) : b.igstP,
    };
  });

  if (provisional.length > 0) {
    provisional[0].taxableP += taxableP - provisional.reduce((s, x) => s + x.taxableP, 0);
    provisional[0].cgstP += cgstP - provisional.reduce((s, x) => s + x.cgstP, 0);
    provisional[0].sgstP += sgstP - provisional.reduce((s, x) => s + x.sgstP, 0);
    provisional[0].igstP += igstP - provisional.reduce((s, x) => s + x.igstP, 0);
  }

  const preRoundP = provisional.reduce((s, x) => s + x.taxableP + x.cgstP + x.sgstP + x.igstP, 0);
  const deltaP = totalAmountP - preRoundP;

  const slabRows: NormalizedCreditNoteSlabRow[] = provisional.map((s, idx) => {
    const gstP = s.cgstP + s.sgstP + s.igstP;
    const ro = idx === 0 ? deltaP : 0;
    return {
      creditNoteId: note.id,
      creditNoteNo: note.credit_note_no,
      noteDate: note.note_date,
      originalInvoiceNo: note.invoice?.invoice_no ?? '',
      originalInvoiceDate: note.invoice?.created_at ?? null,
      partyId: note.party.id,
      partyName,
      partyGstin,
      placeOfSupply,
      taxType: note.tax_type,
      supplyType,
      customerType,
      returnLedgerName: config.salesReturnLedger,
      reason: note.reason,
      hsnCode: s.hsn,
      gstPct: s.rate,
      returnPcs: s.pcs,
      taxableValueP: s.taxableP,
      cgstAmountP: s.cgstP,
      sgstAmountP: s.sgstP,
      igstAmountP: s.igstP,
      totalGstP: gstP,
      roundOffP: idx === 0 ? roundOffP : 0,
      rowNetAmountP: s.taxableP + gstP + ro,
      creditNoteTotalP: totalAmountP,
      remarks: note.remarks ?? '',
    };
  });

  return {
    id: note.id,
    creditNoteNo: note.credit_note_no,
    noteDate: note.note_date,
    status: note.status,
    invoiceId: note.invoice_id,
    originalInvoiceNo: note.invoice?.invoice_no ?? '',
    originalInvoiceDate: note.invoice?.created_at ?? null,
    partyId: note.party.id,
    partyName,
    partyGstin,
    partyState,
    placeOfSupply,
    taxType: note.tax_type,
    customerType,
    taxableAmountP: taxableP,
    cgstAmountP: cgstP,
    sgstAmountP: sgstP,
    igstAmountP: igstP,
    totalTaxP,
    roundOffP,
    totalAmountP,
    slabRows,
  };
}

export function validateAccountingPeriod(
  invoices: NormalizedInvoiceRecord[],
  rawInvoices: RawInvoiceInput[],
  parties: Array<{ id: string; firm_name: string; gstin: string; state: string }>
): ValidationWarning[] {
  const warnings: ValidationWarning[] = [];
  const seenPartyGstin = new Set<string>();
  const seenPartyState = new Set<string>();

  for (const p of parties) {
    const gstin = p.gstin.trim().toUpperCase();
    if (gstin.length > 0 && !GSTIN_REGEX.test(gstin) && !seenPartyGstin.has(p.id)) {
      seenPartyGstin.add(p.id);
      warnings.push({
        severity: 'warning',
        code: 'INVALID_GSTIN',
        entityType: 'PARTY',
        entityId: p.id,
        label: p.firm_name,
        message: `Party "${p.firm_name}" has an invalid GSTIN format ("${gstin}").`,
      });
    }
    if (!stateCodeOf(p.state) && !seenPartyState.has(p.id)) {
      seenPartyState.add(p.id);
      warnings.push({
        severity: 'warning',
        code: 'UNKNOWN_STATE',
        entityType: 'PARTY',
        entityId: p.id,
        label: p.firm_name,
        message: `Party "${p.firm_name}" has an unrecognized GST state "${p.state}".`,
      });
    }
  }

  const rawById = new Map(rawInvoices.map((r) => [r.id, r]));

  for (const inv of invoices) {
    if (inv.partyGstin.length > 0 && !GSTIN_REGEX.test(inv.partyGstin) && !seenPartyGstin.has(inv.partyId)) {
      seenPartyGstin.add(inv.partyId);
      warnings.push({
        severity: 'warning',
        code: 'INVALID_GSTIN',
        entityType: 'INVOICE',
        entityId: inv.id,
        label: inv.invoiceNo,
        message: `Invoice ${inv.invoiceNo} (${inv.partyName}) has an invalid GSTIN "${inv.partyGstin}".`,
      });
    }

    if (!INVOICE_NO_REGEX.test(inv.invoiceNo.trim())) {
      warnings.push({
        severity: 'warning',
        code: 'INVALID_INVOICE_NO',
        entityType: 'INVOICE',
        entityId: inv.id,
        label: inv.invoiceNo,
        message: `Invoice number "${inv.invoiceNo}" exceeds 16 chars or uses invalid GST Portal characters (CGST Rule 46(b)).`,
      });
    }

    const raw = rawById.get(inv.id);
    const posToCheck = raw?.place_of_supply?.trim() || inv.partyState;
    if (!stateCodeOf(posToCheck)) {
      warnings.push({
        severity: 'warning',
        code: 'UNKNOWN_STATE',
        entityType: 'INVOICE',
        entityId: inv.id,
        label: inv.invoiceNo,
        message: `Invoice ${inv.invoiceNo} has an unrecognized place of supply "${posToCheck}".`,
      });
    }

    if (raw) {
      const missingHsn = raw.items.filter((i) => !i.hsn_code?.trim());
      if (missingHsn.length > 0) {
        warnings.push({
          severity: 'warning',
          code: 'MISSING_HSN',
          entityType: 'INVOICE_ITEM',
          entityId: inv.id,
          label: inv.invoiceNo,
          message: `Invoice ${inv.invoiceNo} has ${missingHsn.length} item(s) with a missing HSN code (${missingHsn.map((i) => i.product_name).slice(0, 2).join(', ')}).`,
        });
      }
    }

    if (inv.calcVersion >= 2 && inv.mathDriftP > 2) {
      warnings.push({
        severity: 'error',
        code: 'MATH_MISMATCH',
        entityType: 'INVOICE',
        entityId: inv.id,
        label: inv.invoiceNo,
        message: `Invoice ${inv.invoiceNo} totals differ from grand total by ₹${toRupees(inv.mathDriftP).toFixed(2)}.`,
      });
    }
  }

  return warnings;
}

export interface LoadedAccountingDataset {
  tenantId: string;
  period: AccountingPeriod;
  config: AccountingExportConfig;
  preset: SoftwarePreset;
  gstSlab: GstSlabConfig;
  seller: {
    firmName: string;
    gstin: string;
    state: string;
    address: string;
  };
  invoices: NormalizedInvoiceRecord[];
  rawInvoices: RawInvoiceInput[];
  creditNotes: NormalizedCreditNoteRecord[]; // ALL notes in period (ACTIVE + CANCELLED)
  activeCreditNotes: NormalizedCreditNoteRecord[];
  cancelledCreditNotes: NormalizedCreditNoteRecord[];
  payments: NormalizedPaymentRecord[];
  warnings: ValidationWarning[];
  availableGstRates: number[];
}

function matchesCommonFilters(
  record: { customerType: 'B2B' | 'B2C'; taxType: TaxType },
  filters: AccountingFilterInput
): boolean {
  if (filters.customerType !== 'ALL' && record.customerType !== filters.customerType) return false;
  if (filters.supplyType === 'INTRA' && record.taxType !== TaxType.CGST_SGST) return false;
  if (filters.supplyType === 'INTER' && record.taxType !== TaxType.IGST) return false;
  return true;
}

let accountingColumnEnsured = false;

export async function ensureAccountingConfigColumn(): Promise<void> {
  if (accountingColumnEnsured) return;
  try {
    if (typeof (prisma as unknown as { $executeRawUnsafe?: unknown }).$executeRawUnsafe === 'function') {
      await prisma.$executeRawUnsafe(
        'ALTER TABLE "shop_settings" ADD COLUMN IF NOT EXISTS "accounting_config_json" JSONB'
      );
    }
    accountingColumnEnsured = true;
  } catch {
    // Non-fatal: e.g. mocked test client or restricted DB user
  }
}

export async function readAccountingConfigSafe(tenantId: string): Promise<AccountingExportConfig> {
  try {
    const row = await prisma.shopSettings.findUnique({
      where: { tenant_id: tenantId },
      select: { accounting_config_json: true },
    });
    accountingColumnEnsured = true;
    return parseAccountingConfig(row?.accounting_config_json);
  } catch {
    await ensureAccountingConfigColumn();
    try {
      const row = await prisma.shopSettings.findUnique({
        where: { tenant_id: tenantId },
        select: { accounting_config_json: true },
      });
      return parseAccountingConfig(row?.accounting_config_json);
    } catch {
      return { ...DEFAULT_ACCOUNTING_CONFIG };
    }
  }
}

export async function loadAccountingDataset(
  tenantId: string,
  filters: AccountingFilterInput
): Promise<LoadedAccountingDataset> {
  const period = resolveAccountingPeriod(filters.from, filters.to);

  const invoiceWhere: Prisma.SalesInvoiceWhereInput = {
    tenant_id: tenantId,
    created_at: { gte: period.from, lt: period.to },
    ...(filters.partyId ? { order: { party_id: filters.partyId } } : {}),
  };

  const creditNoteWhere: Prisma.CreditNoteWhereInput = {
    tenant_id: tenantId,
    note_date: { gte: period.from, lt: period.to },
    ...(filters.partyId ? { party_id: filters.partyId } : {}),
  };

  const paymentWhere: Prisma.PaymentWhereInput = {
    tenant_id: tenantId,
    paid_at: { gte: period.from, lt: period.to },
    ...(filters.partyId ? { party_id: filters.partyId } : {}),
  };

  const [settings, config, rawInvoices, rawCreditNotes, rawPayments] = await Promise.all([
    prisma.shopSettings.findUnique({
      where: { tenant_id: tenantId },
      select: {
        firm_name: true,
        address: true,
        state: true,
        gstin: true,
        gst_slab_threshold: true,
        gst_rate_low: true,
        gst_rate_high: true,
      },
    }),
    readAccountingConfigSafe(tenantId),
    prisma.salesInvoice.findMany({
      where: invoiceWhere,
      orderBy: [{ created_at: 'asc' }, { invoice_no: 'asc' }],
      include: {
        order: {
          select: {
            order_number: true,
            shipping_date: true,
            dispatched_at: true,
            transport_name: true,
            no_of_parcels: true,
            party: { select: { id: true, firm_name: true, gstin: true, state: true } },
          },
        },
        items: {
          include: {
            product: { select: { company: { select: { name: true } } } },
          },
        },
      },
    }),
    prisma.creditNote.findMany({
      where: creditNoteWhere,
      orderBy: [{ note_date: 'asc' }, { credit_note_no: 'asc' }],
      include: {
        party: { select: { id: true, firm_name: true, gstin: true, state: true } },
        invoice: { select: { invoice_no: true, created_at: true } },
        items: {
          include: {
            invoice_item: { select: { hsn_code: true } },
            variant: { select: { product: { select: { hsn_code: true } } } },
          },
        },
      },
    }),
    prisma.payment.findMany({
      where: paymentWhere,
      orderBy: [{ paid_at: 'asc' }, { created_at: 'asc' }],
      include: {
        party: { select: { id: true, firm_name: true, gstin: true, state: true } },
        invoice: { select: { invoice_no: true } },
        bank_account: {
          select: { id: true, bank_name: true, account_number: true },
        },
        allocations: {
          orderBy: { created_at: 'asc' },
          select: {
            invoice_id: true,
            allocated_amount: true,
            invoice: { select: { invoice_no: true } },
          },
        },
      },
    }),
  ]);

  const preset: SoftwarePreset = filters.preset ?? config.defaultSoftwarePreset;
  const gstSlab: GstSlabConfig = settings
    ? {
        threshold: Number(settings.gst_slab_threshold),
        low: Number(settings.gst_rate_low),
        high: Number(settings.gst_rate_high),
      }
    : DEFAULT_GST_SLAB;

  const rateSet = new Set<number>();

  let invoices = (rawInvoices as unknown as RawInvoiceInput[])
    .map((r) => normalizeSalesInvoice(r, config))
    .filter((inv) => matchesCommonFilters(inv, filters));

  for (const inv of invoices) {
    for (const s of inv.slabRows) rateSet.add(s.gstPct);
  }

  let creditNotes = (rawCreditNotes as unknown as RawCreditNoteInput[])
    .map((n) => normalizeCreditNote(n, config))
    .filter((cn) => matchesCommonFilters(cn, filters));

  for (const cn of creditNotes) {
    for (const s of cn.slabRows) rateSet.add(s.gstPct);
  }

  if (filters.gstRate !== undefined) {
    const targetRate = filters.gstRate;
    invoices = invoices
      .map((inv) => {
        const filteredSlabs = inv.slabRows.filter((s) => Math.abs(s.gstPct - targetRate) < 0.001);
        const filteredItems = inv.itemRows.filter((it) => Math.abs(it.gstPct - targetRate) < 0.001);
        return { ...inv, slabRows: filteredSlabs, itemRows: filteredItems };
      })
      .filter((inv) => inv.slabRows.length > 0);

    creditNotes = creditNotes
      .map((cn) => ({
        ...cn,
        slabRows: cn.slabRows.filter((s) => Math.abs(s.gstPct - targetRate) < 0.001),
      }))
      .filter((cn) => cn.slabRows.length > 0);
  }

  const partyIdsInPeriod = new Set<string>([
    ...invoices.map((i) => i.partyId),
    ...creditNotes.map((c) => c.partyId),
  ]);

  let payments: NormalizedPaymentRecord[] = rawPayments.map((p) => {
    const rawAllocations = (p as {
      allocations?: Array<{
        invoice_id: string;
        allocated_amount: unknown;
        invoice?: { invoice_no: string } | null;
      }>;
    }).allocations;
    const allocations =
      rawAllocations && rawAllocations.length > 0
        ? rawAllocations.map((a) => ({
            invoiceId: a.invoice_id,
            invoiceNo: a.invoice?.invoice_no ?? '',
            allocatedAmountP: toPaise(a.allocated_amount),
          }))
        : [];
    const receiptNo = (p as { receipt_no?: string | null }).receipt_no ?? '';
    const unallocatedAmountP = toPaise(
      (p as { unallocated_amount?: unknown }).unallocated_amount ?? 0
    );
    const invNoList = allocations.map((a) => a.invoiceNo).filter(Boolean);
    const adjustedParts = [...invNoList];
    if (invNoList.length === 0 && p.invoice?.invoice_no) {
      adjustedParts.push(p.invoice.invoice_no);
    }
    const adjustedLabel =
      adjustedParts.length > 0
        ? unallocatedAmountP > 0
          ? `${adjustedParts.join(', ')} (+Adv ₹${toRupees(unallocatedAmountP).toFixed(2)})`
          : adjustedParts.join(', ')
        : 'On-Account / Advance';

    const againstInvoiceNo =
      invNoList.length > 0 ? invNoList.join(', ') : p.invoice?.invoice_no ?? 'On Account';

    const isCash = p.mode.trim().toUpperCase() === 'CASH';
    const ba = (p as { bank_account?: { id: string; bank_name: string; account_number: string } | null }).bank_account;
    const bankAccountLabel = isCash
      ? config.cashLedger
      : ba
        ? `${ba.bank_name.trim()} (${ba.account_number.trim().slice(-4)})`
        : config.bankLedger;

    return {
      id: p.id,
      receiptNo,
      invoiceId: p.invoice_id,
      againstInvoiceNo,
      adjustedLabel,
      unallocatedAmountP,
      allocations,
      partyId: p.party.id,
      partyName: p.party.firm_name,
      partyGstin: p.party.gstin.trim().toUpperCase(),
      partyState: canonicalStateName(p.party.state),
      bankAccountId: ba?.id ?? (p as { bank_account_id?: string | null }).bank_account_id ?? null,
      bankAccountLabel,
      paidAt: p.paid_at,
      mode: p.mode,
      cashBankLedger: bankAccountLabel,
      amountP: toPaise(p.amount),
      reference: p.reference ?? '',
      notes: p.notes ?? '',
    };
  });

  if (filters.customerType !== 'ALL' || filters.supplyType !== 'ALL') {
    payments = payments.filter((p) => {
      const custType = p.partyGstin.length > 0 ? 'B2B' : 'B2C';
      if (filters.customerType !== 'ALL' && custType !== filters.customerType) return false;
      if (filters.supplyType !== 'ALL' && !partyIdsInPeriod.has(p.partyId)) return false;
      return true;
    });
  }

  const uniquePartiesMap = new Map<string, { id: string; firm_name: string; gstin: string; state: string }>();
  for (const r of rawInvoices) {
    const p = r.order.party;
    uniquePartiesMap.set(p.id, p);
  }
  for (const r of rawCreditNotes) {
    const p = r.party;
    uniquePartiesMap.set(p.id, p);
  }

  const warnings = validateAccountingPeriod(
    invoices,
    rawInvoices as unknown as RawInvoiceInput[],
    [...uniquePartiesMap.values()]
  );

  return {
    tenantId,
    period,
    config,
    preset,
    gstSlab,
    seller: {
      firmName: settings?.firm_name ?? 'My Wholesale Shop',
      gstin: settings?.gstin ?? '',
      state: settings?.state ?? 'Maharashtra',
      address: settings?.address ?? '',
    },
    invoices,
    rawInvoices: rawInvoices as unknown as RawInvoiceInput[],
    creditNotes,
    activeCreditNotes: creditNotes.filter((c) => c.status === CreditNoteStatus.ACTIVE),
    cancelledCreditNotes: creditNotes.filter((c) => c.status === CreditNoteStatus.CANCELLED),
    payments,
    warnings,
    availableGstRates: [...rateSet].sort((a, b) => a - b),
  };
}

export function resolveVariantStockValuation(
  product: {
    mrp: unknown;
    markdown_pct: unknown;
    rate: unknown;
    gst_pct: unknown;
    pieces_per_pack: number;
  },
  stockPacks: number,
  gstSlab: GstSlabConfig
) {
  const totalPcs = stockPacks * product.pieces_per_pack;
  const mrpNum = product.mrp === null || product.mrp === undefined ? null : Number(product.mrp);
  const wholesaleRate = resolveBillingRate(product) ?? mrpNum ?? 0;
  const effectiveGstPct =
    product.gst_pct !== null && product.gst_pct !== undefined
      ? Number(product.gst_pct)
      : resolveStatutoryGstPct(wholesaleRate, gstSlab);

  return {
    totalPcs,
    mrpNum,
    wholesaleRate,
    effectiveGstPct,
    stockValueAtRateP: Math.round(totalPcs * wholesaleRate * 100),
    stockValueAtMrpP: mrpNum !== null ? Math.round(totalPcs * mrpNum * 100) : 0,
  };
}
