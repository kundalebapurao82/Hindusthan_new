import { z } from 'zod';

const trimmedNonEmpty = (label: string, max = 120) =>
  z.string().trim().min(1, `${label} is required`).max(max);

/** Blank / null -> null; otherwise a finite non-negative number. */
const blankToNull = (v: unknown) =>
  v === undefined || v === null || (typeof v === 'string' && v.trim() === '') ? null : v;

const optionalMoney = (label: string) =>
  z.preprocess(
    blankToNull,
    z.coerce
      .number({ invalid_type_error: `${label} must be a valid number` })
      .finite(`${label} must be a valid number`)
      .min(0, `${label} cannot be negative`)
      .max(10_000_000, `${label} is too large`)
      .nullable()
  );

const optionalPct = (label: string, max: number) =>
  z.preprocess(
    blankToNull,
    z.coerce
      .number({ invalid_type_error: `${label} must be a valid number` })
      .finite(`${label} must be a valid number`)
      .min(0, `${label} cannot be negative`)
      .max(max, `${label} cannot exceed ${max}`)
      .nullable()
  );

export const companyCreateSchema = z.object({
  name: z.string().trim().min(2, 'Company name must be at least 2 characters').max(120),
  image_url: z.string().trim().optional().nullable(),
});

export const companyUpdateSchema = z
  .object({
    name: z.string().trim().min(2, 'Company name must be at least 2 characters').max(120).optional(),
    image_url: z.string().trim().optional().nullable(),
  })
  .refine((v) => v.name !== undefined || v.image_url !== undefined, {
    message: 'Provide company name or image to update',
  });

export const categoryCreateSchema = z.object({
  name: z.string().trim().min(2, 'Category name must be at least 2 characters').max(80),
  sizes: z
    .array(trimmedNonEmpty('Size label', 40))
    .min(1, 'Define at least one size for the category'),
});

export const categoryUpdateSchema = z
  .object({
    name: z.string().trim().min(2, 'Category name must be at least 2 characters').max(80).optional(),
    sizes: z
      .array(trimmedNonEmpty('Size label', 40))
      .min(1, 'Category must keep at least one size')
      .optional(),
  })
  .refine((v) => v.name !== undefined || v.sizes !== undefined, {
    message: 'Provide category name or sizes to update',
  });

export const productCreateSchema = z.object({
  company_id: z.string().uuid('Valid Company is required'),
  category_id: z.string().uuid('Valid Category is required'),
  name: trimmedNonEmpty('Product name', 120),
  mrp: optionalMoney('MRP'),
  markdown_pct: optionalPct('Mark Down %', 100),
  rate: optionalMoney('Rate'),
  gst_pct: optionalPct('GST %', 40),
  pieces_per_pack: z.coerce.number().int().positive('Pack of pieces must be > 0'),
  hsn_code: z.string().trim().min(2, 'HSN Code must be at least 2 characters').max(20).default('6212'),
  selected_sizes: z
    .array(trimmedNonEmpty('Size', 40))
    .min(1, 'Select at least one available size'),
  colors: z
    .array(trimmedNonEmpty('Color', 60))
    .min(1, 'Add at least one color'),
  image_urls: z
    .array(z.string().trim().min(1))
    .max(8, 'Maximum 8 photos allowed per product')
    .optional()
    .default([]),
});

export const productUpdateSchema = z.object({
  company_id: z.string().uuid('Valid Company is required').optional(),
  category_id: z.string().uuid('Valid Category is required').optional(),
  name: trimmedNonEmpty('Product name', 120).optional(),
  mrp: optionalMoney('MRP').optional(),
  markdown_pct: optionalPct('Mark Down %', 100).optional(),
  rate: optionalMoney('Rate').optional(),
  gst_pct: optionalPct('GST %', 40).optional(),
  pieces_per_pack: z.coerce.number().int().positive('Pack of pieces must be > 0').optional(),
  hsn_code: z.string().trim().min(2).max(20).optional(),
  selected_sizes: z
    .array(trimmedNonEmpty('Size', 40))
    .min(1, 'Select at least one available size')
    .optional(),
  colors: z
    .array(trimmedNonEmpty('Color', 60))
    .min(1, 'Keep at least one color')
    .optional(),
  image_urls: z
    .array(z.string().trim().min(1))
    .max(8, 'Maximum 8 photos allowed per product')
    .optional(),
});

export const stockVariantIdUpdateSchema = z.object({
  variant_id: z.string().uuid('Valid variant ID is required'),
  stock_packs: z.coerce.number().int().min(0, 'Stock packs cannot be negative'),
});

export const stockVariantColorSizeUpdateSchema = z.object({
  color: trimmedNonEmpty('Color', 60),
  size: trimmedNonEmpty('Size', 40),
  stock_packs: z.coerce.number().int().min(0, 'Stock packs cannot be negative'),
});

export const updateProductStockSchema = z
  .object({
    updates: z.array(stockVariantIdUpdateSchema).default([]),
    variants: z.array(stockVariantColorSizeUpdateSchema).default([]),
  })
  .refine((v) => v.updates.length > 0 || v.variants.length > 0, {
    message: 'Provide at least one variant stock quantity to update',
  });

export const shopSettingsSchema = z.object({
  firm_name: z.string().trim().min(2).max(160),
  address: z.string().trim().min(5).max(500),
  state: z.string().trim().min(2).max(80),
  gstin: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, 'Enter a valid GSTIN'),
  email: z
    .string()
    .trim()
    .email('Enter a valid email')
    .optional()
    .nullable()
    .or(z.literal('')),
  mobile: z.string().trim().max(20).optional().nullable(),
  invoice_seq: z.coerce.number().int().positive(),
  invoice_fy: z.string().trim().min(3).max(20),
  terms_of_payment: z.string().trim().min(1).max(200),
  opening_cash_balance: z.coerce.number().finite().min(0).max(100_000_000).optional(),
  opening_bank_balance: z.coerce.number().finite().min(0).max(100_000_000).optional(),
});

export const createUserAccountSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3, 'Username must be at least 3 characters')
    .max(60)
    .regex(/^[a-zA-Z0-9._-]+$/, 'Username can contain letters, numbers, ., _, and -'),
  password: z.string().min(6, 'Initial password must be at least 6 characters').max(100),
  role: z.enum(['WORKER', 'ADMIN', 'SUPER_ADMIN']).default('WORKER'),
});

export const changeUserRoleSchema = z.object({
  role: z.enum(['WORKER', 'ADMIN', 'SUPER_ADMIN']),
});


export const gstSettingsSchema = z
  .object({
    gst_slab_threshold: z.coerce.number().positive('Slab threshold must be greater than 0').max(10_000_000),
    gst_rate_low: z.coerce.number().min(0).max(40),
    gst_rate_high: z.coerce.number().min(0).max(40),
    credit_note_prefix: z
      .string()
      .trim()
      .min(1)
      .max(10)
      .regex(/^[A-Za-z0-9-]+$/, 'Prefix can contain letters, numbers and -'),
    credit_note_seq: z.coerce.number().int().positive(),
    debit_note_prefix: z
      .string()
      .trim()
      .min(1)
      .max(10)
      .regex(/^[A-Za-z0-9-]+$/, 'Prefix can contain letters, numbers and -')
      .optional(),
    debit_note_seq: z.coerce.number().int().positive().optional(),
  })
  .refine((v) => v.gst_rate_high >= v.gst_rate_low, {
    message: 'Higher slab rate cannot be lower than the lower slab rate',
    path: ['gst_rate_high'],
  });

export const toggleUserStatusSchema = z.object({
  is_active: z.boolean(),
});

export const adminResetPasswordSchema = z.object({
  newPassword: z.string().min(6, 'Password must be at least 6 characters').max(100),
});
