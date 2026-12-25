import { z } from 'zod';

export const createOrderItemSchema = z.object({
  variant_id: z.string().uuid('Valid variant ID is required'),
  ordered_packs: z.coerce.number().int().positive('Packs must be greater than 0'),
});

export const createOrderSchema = z.object({
  party_id: z.string().uuid('Valid Party (Retailer) is required'),
  order_type: z.enum(['FRESH', 'ADDITIONAL']).default('FRESH'),
  send_all_to_pending: z.boolean().optional().default(false),
  items: z
    .array(createOrderItemSchema)
    .min(1, 'Add at least one product item to create an order'),
});

export const moveOrderToPendingSchema = z
  .object({
    lines: z
      .array(
        z.object({
          variant_id: z.string().trim().min(1, 'Variant ID is required'),
          ordered_packs: z.coerce.number().int().min(0, 'Packs cannot be negative'),
        })
      )
      .optional(),
  })
  .optional();

export const dispatchOrderSchema = z.object({
  shipping_date: z
    .string()
    .trim()
    .refine((val) => !Number.isNaN(Date.parse(val)), 'Valid shipping date is required'),
  no_of_parcels: z.coerce
    .number()
    .int()
    .positive('No. of parcels must be positive')
    .optional()
    .nullable(),
  transport_name: z
    .string()
    .trim()
    .max(150)
    .optional()
    .nullable()
    .transform((v) => (v && v.length > 0 ? v : null)),
});
