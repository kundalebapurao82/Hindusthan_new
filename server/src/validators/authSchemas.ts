import { z } from 'zod';

export function normalizeIndianMobile(input: string): string {
  const digits = input.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    return digits.slice(2);
  }
  if (digits.length === 11 && digits.startsWith('0')) {
    return digits.slice(1);
  }
  return digits;
}

export const mobileSchema = z
  .string()
  .trim()
  .transform(normalizeIndianMobile)
  .refine((val) => /^[6-9]\d{9}$/.test(val), {
    message: 'Enter a valid 10-digit Indian mobile number',
  });

export const gstinSchema = z
  .string()
  .nullish()
  .transform((val) => (val ?? '').trim().toUpperCase())
  .refine(
    (val) =>
      val === '' || /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(val),
    {
      message: 'Enter a valid 15-character GSTIN (e.g., 27ABCDE1234F1Z5) or leave blank',
    }
  );

export const loginSchema = z.object({
  username: z.string().trim().min(1, 'Username is required'),
  password: z.string().min(1, 'Password is required'),
});

export const registerShopSchema = z.object({
  shopName: z.string().trim().min(2, 'Shop / firm name is required').max(150),
  ownerName: z.string().trim().min(2, 'Owner name is required').max(120),
  username: z
    .string()
    .trim()
    .min(3, 'Username must be at least 3 characters')
    .max(60)
    .regex(/^[a-zA-Z0-9._-]+$/, 'Username can contain letters, numbers, dot, underscore, and hyphen'),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(100, 'Password is too long'),
  mobile: mobileSchema,
  state: z.string().trim().min(2, 'State is required').max(80),
  gstin: gstinSchema.optional(),
  address: z
    .string()
    .trim()
    .max(500)
    .optional()
    .or(z.literal(''))
    .transform((v) => (v ?? '').trim()),
});

export const partyUpsertSchema = z.object({
  firm_name: z.string().trim().min(2, 'Firm / Shop name is required').max(150),
  owner_name: z.string().trim().min(2, 'Owner name is required').max(120),
  mobile: mobileSchema,
  email: z
    .string()
    .trim()
    .email('Enter a valid email address')
    .max(150)
    .optional()
    .nullable()
    .or(z.literal(''))
    .transform((v) => (v && v.length > 0 ? v : null)),
  gstin: gstinSchema,
  bill_address: z.string().trim().min(5, 'Full Bill-To address is required').max(500),
  ship_address: z.string().trim().min(5, 'Full Ship-To address is required').max(500),
  city: z
    .string()
    .trim()
    .max(100)
    .optional()
    .or(z.literal(''))
    .transform((v) => (v ?? '').trim()),
  state: z.string().trim().min(2, 'State is required').max(80),
  opening_balance: z.coerce.number().finite().min(0).max(100_000_000).optional().default(0),
  opening_balance_type: z.enum(['DR', 'CR']).optional().default('DR'),
  credit_days: z.coerce.number().int().min(0).max(3650).optional().default(30),
  shop_id_opt: z
    .string()
    .trim()
    .max(60)
    .optional()
    .nullable()
    .transform((v) => (v && v.length > 0 ? v : null)),
  is_active: z.boolean().optional(),
});

export const workerProfileSchema = z.object({
  full_name: z.string().trim().min(2, 'Full name is required').max(120),
  mobile: mobileSchema,
  email: z.string().trim().email('Enter a valid email address').max(150),
  address: z.string().trim().min(5, 'Address is required').max(500),
});

export const adminSelfProfileSchema = z.object({
  full_name: z.string().trim().min(2, 'Name is required').max(120),
  mobile: mobileSchema.optional().or(z.literal('')).transform((v) => (v && v.length > 0 ? v : null)),
  email: z
    .string()
    .trim()
    .email('Enter a valid email address')
    .max(150)
    .optional()
    .or(z.literal(''))
    .transform((v) => (v && v.length > 0 ? v : '')),
  address: z
    .string()
    .trim()
    .max(500)
    .optional()
    .or(z.literal(''))
    .transform((v) => (v ?? '').trim()),
});

export const otpRequestSchema = z.object({
  identifier: z.string().trim().min(2, 'Username or mobile number is required'),
});

export const otpVerifySchema = z.object({
  identifier: z.string().trim().min(2, 'Username or mobile number is required'),
  otp: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'Enter the 6-digit OTP'),
});

export const otpResetSchema = z.object({
  identifier: z.string().trim().min(2, 'Username or mobile number is required'),
  otp: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'Enter the 6-digit OTP'),
  newPassword: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(100, 'Password is too long'),
});

export const googleAuthSchema = z.object({
  idToken: z.string().trim().min(20, 'Google credential is required'),
});

export const googleRegisterShopSchema = z.object({
  googleSignupToken: z
    .string()
    .trim()
    .min(20, 'Google signup session expired. Please sign in with Google again.'),
  shopName: z.string().trim().min(2, 'Shop / firm name is required').max(150),
  ownerName: z.string().trim().min(2, 'Full name is required').max(120),
  mobile: mobileSchema,
  state: z.string().trim().min(2, 'State is required').max(80),
  gstin: gstinSchema.optional(),
  address: z.string().trim().min(5, 'Shop address is required').max(500),
});
