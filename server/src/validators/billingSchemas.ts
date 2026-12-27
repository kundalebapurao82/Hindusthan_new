import { z } from 'zod';

const money = (label: string) =>
  z.coerce
    .number({ invalid_type_error: `${label} must be a valid number` })
    .finite(`${label} must be a valid number`)
    .min(0, `${label} cannot be negative`)
    .max(100_000_000, `${label} is too large`);

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .nullable()
    .transform((v) => (v && v.length > 0 ? v : null));

export const STANDARD_PAYMENT_MODES = ['CASH', 'UPI', 'NET_BANKING', 'CHEQUE'] as const;

export const PAYMENT_MODES = [
  'CASH',
  'UPI',
  'NET_BANKING',
  'CHEQUE',
  'BANK_TRANSFER',
  'BANK',
  'NEFT',
  'RTGS',
  'IMPS',
  'ONLINE',
  'CARD',
  'OTHER',
] as const;

export const billLineDraftSchema = z.object({
  variant_id: z.string().trim().min(1, 'Product variant is required').max(64),
  /** Packs the party ordered (kept for the Pending queue). New rows default to the billed packs. */
  ordered_packs: z.coerce.number().int().min(0).optional().nullable(),
  /** Packs billed now (deducted from stock). */
  packs: z.coerce.number().int('Packs must be a whole number').min(0, 'Packs cannot be negative'),
  pieces_per_pack: z.coerce.number().int('Pcs/Pkt must be a whole number').min(1, 'Pcs/Pkt must be at least 1'),
  /** Total pieces billed (normally packs x pcs/pkt, can be typed for loose pieces). */
  qty_pcs: z.coerce.number().int('Total pcs must be a whole number').min(0, 'Total pcs cannot be negative'),
  rate: money('Rate'),
  mrp: money('MRP').nullable().optional(),
  markdown_pct: z.coerce.number().min(0).max(100).nullable().optional(),
  discount_type: z.enum(['PERCENT', 'AMOUNT']).nullable().optional(),
  discount_value: money('Line discount').nullable().optional(),
  /** null = automatic (product override or garment slab) */
  gst_pct: z.coerce.number().min(0).max(40).nullable().optional(),
  hsn_code: z.string().trim().min(2).max(20).optional(),
});

export const billDiscountDraftSchema = z.object({
  name: z.string().trim().max(80).default(''),
  type: z.enum(['PERCENT', 'AMOUNT']),
  value: money('Discount'),
});

export const billChargeDraftSchema = z.object({
  name: z.string().trim().min(1, 'Charge name is required').max(80),
  amount: money('Charge amount'),
  gst_pct: z.coerce.number().min(0).max(40).nullable().optional(),
});

export const billBuyerOverrideSchema = z
  .object({
    shop_name: z.string().trim().min(1).max(160),
    owner_name: z.string().trim().max(160),
    gstin: z
      .string()
      .trim()
      .toUpperCase()
      .refine(
        (v) => v === '' || /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(v),
        'Enter a valid GSTIN'
      ),
    mobile: z.string().trim().max(20),
    email: z.string().trim().max(160),
    bill_address: z.string().trim().max(500),
    ship_address: z.string().trim().max(500),
  })
  .partial();

export const billPaymentDraftSchema = z.object({
  amount_received: money('Amount received').default(0),
  mode: z.enum(PAYMENT_MODES).default('CASH'),
  reference: optionalText(120),
});

export const billDraftSchema = z.object({
  lines: z.array(billLineDraftSchema).max(1000),
  discounts: z.array(billDiscountDraftSchema).max(20).default([]),
  charges: z.array(billChargeDraftSchema).max(10).default([]),
  place_of_supply_state: z.string().trim().min(2, 'Place of supply is required').max(80),
  buyer: billBuyerOverrideSchema.optional().nullable(),
  payment: billPaymentDraftSchema.optional().nullable(),
  no_of_parcels: z.coerce.number().int().positive().optional().nullable(),
  transport_name: optionalText(150),
  terms_of_payment: optionalText(120),
});

export type BillDraft = z.infer<typeof billDraftSchema>;

const summaryNumbers = z.object({
  gross_subtotal: z.number(),
  total_discount: z.number(),
  taxable_amount: z.number(),
  cgst_amount: z.number(),
  sgst_amount: z.number(),
  igst_amount: z.number(),
  round_off: z.number(),
  grand_total: z.number(),
});

/**
 * Finalize payload. New clients send `draft` + the `confirmed_summary` the user saw (mandatory summary);
 * legacy clients may still send `{ discountPct }` which becomes one percentage bill discount.
 */
/** Earlier client payload: edited rows + one discount %. Converted into a draft on the server. */
const legacyBillItemSchema = z.object({
  variant_id: z.string().uuid('Valid variant ID is required'),
  pieces_per_pack: z.coerce.number().int().positive('Pcs/Pkt must be greater than 0'),
  ordered_packs: z.coerce.number().int().min(0).optional(),
  billed_packs: z.coerce.number().int().min(0, 'Billed packs cannot be negative'),
  total_pcs: z.coerce.number().int().min(0, 'Total pcs cannot be negative'),
  mrp: z.coerce.number().min(0, 'MRP cannot be negative'),
  markdown_pct: z.coerce.number().min(0).max(100).default(0),
  rate_per_pc: z.coerce.number().min(0, 'Rate/pc cannot be negative'),
});

export const billFinalizeSchema = z.object({
  draft: billDraftSchema.optional(),
  items: z.array(legacyBillItemSchema).min(1, 'At least one item is required to bill').optional(),
  confirmed_summary: summaryNumbers.optional(),
  discountPct: z.coerce
    .number({ invalid_type_error: 'Discount (%) must be a valid number' })
    .min(0, 'Discount (%) cannot be negative')
    .max(100, 'Discount (%) cannot exceed 100')
    .optional(),
  no_of_parcels: z.coerce.number().int().positive().optional().nullable(),
  transport_name: optionalText(150),
});

export const recordPaymentSchema = z.object({
  amount: money('Amount').refine((v) => v > 0, 'Amount must be greater than 0'),
  mode: z.enum(PAYMENT_MODES),
  bank_account_id: optionalText(64),
  reference: optionalText(120),
  notes: optionalText(300),
  paid_at: z
    .string()
    .trim()
    .optional()
    .refine((v) => !v || !Number.isNaN(Date.parse(v)), 'Valid payment date is required'),
});

export const recordPartyPaymentSchema = z.object({
  party_id: z.string().trim().min(1, 'Please select a retailer (party)'),
  amount: money('Amount').refine((v) => v > 0, 'Amount must be greater than 0'),
  mode: z.enum(PAYMENT_MODES),
  bank_account_id: optionalText(64),
  paid_at: z
    .string()
    .trim()
    .optional()
    .refine((v) => !v || !Number.isNaN(Date.parse(v)), 'Valid payment date is required'),
  reference: optionalText(120),
  notes: optionalText(300),
  invoice_id: z
    .string()
    .trim()
    .optional()
    .nullable()
    .transform((v) => (v && v.length > 0 ? v : null)),
});
