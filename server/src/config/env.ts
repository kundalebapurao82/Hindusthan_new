import 'dotenv/config';
import { z } from 'zod';

const KNOWN_DEV_JWT_SECRETS = new Set([
  'dev-only-jwt-secret-change-in-production',
  'hb-local-dev-jwt-secret-change-in-prod-9f4c2a8e1b',
]);

export function parseAllowedOrigins(rawOrigin: string): string[] {
  return rawOrigin
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    PORT: z.coerce.number().int().positive().default(4000),
    DATABASE_URL: z
      .string()
      .min(1)
      .default('postgresql://postgres:password@localhost:5432/wholesale_b2b'),
    SUPABASE_BACKUP_DATABASE_URL: z
      .string()
      .trim()
      .optional()
      .transform((v) => (v && v.length > 0 ? v : undefined)),
    /** Supabase project API (optional, server-side only). */
    SUPABASE_URL: z
      .string()
      .trim()
      .optional()
      .transform((v) => (v && v.length > 0 ? v : undefined)),
    SUPABASE_SECRET_KEY: z
      .string()
      .trim()
      .optional()
      .transform((v) => (v && v.length > 0 ? v : undefined)),
    SUPABASE_PUBLISHABLE_KEY: z
      .string()
      .trim()
      .optional()
      .transform((v) => (v && v.length > 0 ? v : undefined)),
    CLIENT_ORIGIN: z.string().min(1).default('http://localhost:5173'),
    JWT_SECRET: z.string().min(16).default('dev-only-jwt-secret-change-in-production'),
    JWT_EXPIRES_IN: z.string().default('7d'),
    COOKIE_SECURE: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    COOKIE_SAME_SITE: z.enum(['lax', 'none', 'strict']).default('lax'),
    UPLOADS_DIR: z.string().trim().optional(),
    SMS_PROVIDER: z.enum(['console', 'msg91', 'fast2sms', 'twilio']).default('console'),
    MSG91_AUTH_KEY: z.string().optional(),
    MSG91_TEMPLATE_ID: z.string().optional(),
    FAST2SMS_API_KEY: z.string().optional(),
    TWILIO_ACCOUNT_SID: z.string().optional(),
    TWILIO_AUTH_TOKEN: z.string().optional(),
    TWILIO_FROM_NUMBER: z.string().optional(),
    GOOGLE_CLIENT_ID: z
      .string()
      .trim()
      .optional()
      .transform((v) => (v && v.length > 0 ? v : undefined)),
  })
  .superRefine((data, ctx) => {
    const origins = parseAllowedOrigins(data.CLIENT_ORIGIN);
    if (origins.length === 0 || origins.some((o) => o === '*')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['CLIENT_ORIGIN'],
        message: 'CLIENT_ORIGIN must list explicit origin URL(s) and must never be wildcard "*"',
      });
    }

    for (const origin of origins) {
      if (origin === '*') continue;
      try {
        const url = new URL(origin);
        if (url.protocol !== 'http:' && url.protocol !== 'https:') {
          throw new Error('Unsupported protocol');
        }
      } catch {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['CLIENT_ORIGIN'],
          message: `Invalid CLIENT_ORIGIN URL "${origin}"`,
        });
      }
    }

    if (data.COOKIE_SAME_SITE === 'none' && !data.COOKIE_SECURE) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['COOKIE_SECURE'],
        message: 'COOKIE_SECURE must be true when COOKIE_SAME_SITE is "none"',
      });
    }

    if (data.NODE_ENV === 'production') {
      if (data.JWT_SECRET.length < 32 || KNOWN_DEV_JWT_SECRETS.has(data.JWT_SECRET)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['JWT_SECRET'],
          message:
            'In production, JWT_SECRET must be a unique strong secret of at least 32 characters',
        });
      }
    }
  });

export const env = envSchema.parse(process.env);
