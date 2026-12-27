import { z } from 'zod';
import { gstinSchema, mobileSchema } from './authSchemas';

const optionalBlankMobile = z
  .string()
  .trim()
  .optional()
  .nullable()
  .or(z.literal(''))
  .transform((v) => {
    if (!v || v.trim() === '') return null;
    return v;
  })
  .refine(
    (v) => v === null || mobileSchema.safeParse(v).success,
    'Enter a valid 10-digit Indian mobile number or leave blank'
  )
  .transform((v) => (v ? mobileSchema.parse(v) : null));

export const supplierUpsertSchema = z.object({
  firm_name: z.string().trim().min(2, 'Supplier firm name is required').max(160),
  contact_person: z
    .string()
    .trim()
    .max(120)
    .optional()
    .nullable()
    .or(z.literal(''))
    .transform((v) => (v && v.length > 0 ? v : null)),
  mobile: optionalBlankMobile,
  email: z
    .string()
    .trim()
    .email('Enter a valid email address')
    .max(150)
    .optional()
    .nullable()
    .or(z.literal(''))
    .transform((v) => (v && v.length > 0 ? v : null)),
  gstin: gstinSchema.default(''),
  address: z
    .string()
    .trim()
    .max(500)
    .optional()
    .default('')
    .transform((v) => v.trim()),
  city: z
    .string()
    .trim()
    .max(100)
    .optional()
    .default('')
    .transform((v) => v.trim()),
  state: z.string().trim().min(2, 'State is required').max(80).default('Maharashtra'),
  opening_balance: z.coerce.number().finite().min(0).max(100_000_000).default(0),
  opening_balance_type: z.enum(['CR', 'DR']).default('CR'),
  credit_days: z.coerce.number().int().min(0).max(3650).default(30),
  is_active: z.boolean().optional(),
});

export const purchaseItemInputSchema = z.object({
  variant_id: z.string().uuid().optional().nullable(),
  product_name: z.string().trim().min(1, 'Product description is required').max(200),
  item_style: z.string().trim().max(100).optional().default(''),
  hsn_code: z.string().trim().max(20).optional().default(''),
  color: z.string().trim().max(60).optional().default(''),
  size_label: z.string().trim().max(40).optional().default(''),
  packs: z.coerce.number().int().min(0).max(1_000_000).default(0),
  pieces_per_pack: z.coerce.number().int().min(1).max(10_000).default(1),
  qty_pcs: z.coerce.number().int().min(1, 'Qty must be at least 1').max(10_000_000),
  rate: z.coerce.number().finite().min(0).max(10_000_000),
  discount_amount: z.coerce.number().finite().min(0).max(10_000_000).default(0),
  taxable_amount: z.coerce.number().finite().min(0).max(100_000_000),
  gst_pct: z.coerce.number().finite().min(0).max(40).default(5),
  cgst_amount: z.coerce.number().finite().min(0).max(100_000_000).default(0),
  sgst_amount: z.coerce.number().finite().min(0).max(100_000_000).default(0),
  igst_amount: z.coerce.number().finite().min(0).max(100_000_000).default(0),
  line_total: z.coerce.number().finite().min(0).max(100_000_000),
});

export const purchaseCreateSchema = z.object({
  supplier_id: z.string().uuid().optional().nullable(),
  supplier_name: z.string().trim().min(2, 'Supplier name is required').max(160),
  supplier_gstin: gstinSchema.default(''),
  supplier_state: z.string().trim().max(80).optional().default(''),
  invoice_no: z.string().trim().min(1, 'Invoice number is required').max(80),
  invoice_date: z.string().trim().min(4, 'Invoice date is required'),
  due_date: z.string().trim().optional().nullable(),
  tax_type: z.enum(['CGST_SGST', 'IGST']).default('CGST_SGST'),
  subtotal: z.coerce.number().finite().min(0).max(100_000_000).default(0),
  discount_total: z.coerce.number().finite().min(0).max(100_000_000).default(0),
  charges_total: z.coerce.number().finite().min(0).max(100_000_000).default(0),
  cgst_amount: z.coerce.number().finite().min(0).max(100_000_000).default(0),
  sgst_amount: z.coerce.number().finite().min(0).max(100_000_000).default(0),
  igst_amount: z.coerce.number().finite().min(0).max(100_000_000).default(0),
  round_off: z.coerce.number().finite().min(-1000).max(1000).default(0),
  grand_total: z.coerce.number().finite().min(0).max(100_000_000),
  itc_eligible: z.boolean().default(true),
  sync_stock: z.boolean().default(true),
  source_file_type: z
    .enum(['PT', 'PDF', 'IMAGE', 'EXCEL', 'MANUAL'])
    .optional()
    .nullable()
    .default('MANUAL'),
  source_file_name: z.string().trim().max(200).optional().nullable(),
  raw_parsed_json: z.unknown().optional().nullable(),
  notes: z.string().trim().max(1000).optional().nullable(),
  status: z.enum(['DRAFT', 'POSTED']).default('POSTED'),
  items: z.array(purchaseItemInputSchema).min(1, 'Add at least one line item'),
});

export const supplierPaymentSchema = z.object({
  supplier_id: z.string().uuid('Valid supplier is required'),
  purchase_invoice_id: z.string().uuid().optional().nullable(),
  bank_account_id: z
    .string()
    .trim()
    .optional()
    .nullable()
    .transform((v) => (v && v.length > 0 ? v : null)),
  amount: z.coerce.number().finite().positive('Amount must be greater than 0').max(100_000_000),
  mode: z.enum(['CASH', 'UPI', 'NET_BANKING', 'NEFT', 'RTGS', 'IMPS', 'CHEQUE', 'BANK']),
  reference: z.string().trim().max(120).optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
  paid_at: z.string().trim().optional(),
});

export const debitNoteCreateSchema = z.object({
  supplier_id: z.string().uuid('Valid supplier is required'),
  purchase_invoice_id: z.string().uuid().optional().nullable(),
  note_date: z.string().trim().optional(),
  reason: z.string().trim().min(2, 'Reason is required').max(120).default('PURCHASE_RETURN'),
  remarks: z.string().trim().max(500).optional().nullable(),
  tax_type: z.enum(['CGST_SGST', 'IGST']).default('CGST_SGST'),
  deduct_stock: z.boolean().default(true),
  items: z
    .array(
      z.object({
        purchase_invoice_item_id: z.string().uuid().optional().nullable(),
        variant_id: z.string().uuid().optional().nullable(),
        product_name: z.string().trim().min(1, 'Product name is required').max(200),
        hsn_code: z.string().trim().max(20).optional().default(''),
        color: z.string().trim().max(60).optional().default(''),
        size_label: z.string().trim().max(40).optional().default(''),
        packs: z.coerce.number().int().min(0).max(1_000_000).default(0),
        qty_pcs: z.coerce.number().int().min(1, 'Qty must be > 0').max(10_000_000),
        rate: z.coerce.number().finite().min(0).max(10_000_000),
        gst_pct: z.coerce.number().finite().min(0).max(40).default(5),
      })
    )
    .min(1, 'Add at least one item to return'),
});

export const expenseCreateSchema = z.object({
  expense_date: z.string().trim().min(4, 'Expense date is required'),
  category: z.enum([
    'FREIGHT',
    'RENT',
    'SALARY',
    'ELECTRICITY',
    'VEHICLE',
    'PACKING',
    'OFFICE',
    'OTHER',
  ]),
  vendor_name: z.string().trim().max(160).optional().nullable(),
  vendor_gstin: gstinSchema.optional().nullable().transform((v) => (v ? v : null)),
  payment_mode: z.enum(['CASH', 'BANK', 'UPI', 'CHEQUE']),
  bank_account_id: z
    .string()
    .trim()
    .optional()
    .nullable()
    .transform((v) => (v && v.length > 0 ? v : null)),
  taxable_amount: z.coerce.number().finite().positive('Amount must be greater than 0').max(100_000_000),
  gst_pct: z.coerce.number().finite().min(0).max(40).default(0),
  supply_type: z.enum(['INTRA', 'INTER']).default('INTRA'),
  itc_eligible: z.boolean().default(false),
  notes: z.string().trim().max(500).optional().nullable(),
});
