import { z } from 'zod';

/** One returned product: the variant (company / product / size), packs and the MRP to credit per piece. */
export const creditNoteProductLineSchema = z.object({
  variant_id: z.string().trim().min(1, 'Select a product'),
  packs: z.coerce.number().int('Packs must be a whole number').min(1, 'Packs must be at least 1').max(100_000),
  /** Credit per piece; defaults to the product MRP when left out. */
  mrp: z.coerce.number().finite().min(0, 'MRP cannot be negative').max(10_000_000).optional().nullable(),
});

/** New credit note: party -> products -> generate. Returned packs always go back into stock. */
export const createCreditNoteSchema = z.object({
  party_id: z.string().trim().min(1, 'Select a party'),
  note_date: z
    .string()
    .trim()
    .optional()
    .refine((v) => !v || !Number.isNaN(Date.parse(v)), 'Valid credit note date is required'),
  remarks: z
    .string()
    .trim()
    .max(500)
    .optional()
    .nullable()
    .transform((v) => (v && v.length > 0 ? v : null)),
  items: z.array(creditNoteProductLineSchema).min(1, 'Add at least one product').max(500),
});

export const cancelCreditNoteSchema = z.object({
  reason: z.string().trim().min(3, 'Enter a reason for cancelling').max(300),
});

export const updateCreditNoteSchema = z.object({
  remarks: z
    .string()
    .trim()
    .max(500)
    .nullable()
    .transform((v) => (v && v.length > 0 ? v : null)),
});
