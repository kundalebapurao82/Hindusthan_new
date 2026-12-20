import { z } from 'zod';

export const SOFTWARE_PRESETS = ['UNIVERSAL', 'MIRACLE', 'TALLY', 'BUSY', 'ZOHO'] as const;
export type SoftwarePreset = (typeof SOFTWARE_PRESETS)[number];

export const REPORT_KEYS = [
  'sales-vouchers',
  'credit-notes',
  'receipt-vouchers',
  'party-master',
  'reconciliation',
  'closing-stock',
  'gstr1-summary',
] as const;
export type AccountingReportKey = (typeof REPORT_KEYS)[number];

export interface AccountingExportConfig {
  defaultSoftwarePreset: SoftwarePreset;
  partyAccountGroup: string;
  salesLedgerLocalTemplate: string;
  salesLedgerIgstTemplate: string;
  salesReturnLedger: string;
  chargesLedger: string;
  roundOffLedger: string;
  cashLedger: string;
  bankLedger: string;
}

export const DEFAULT_ACCOUNTING_CONFIG: AccountingExportConfig = {
  defaultSoftwarePreset: 'UNIVERSAL',
  partyAccountGroup: 'Sundry Debtors',
  salesLedgerLocalTemplate: 'GST Sales {rate}% Local',
  salesLedgerIgstTemplate: 'GST Sales {rate}% IGST',
  salesReturnLedger: 'Sales Return (GST)',
  chargesLedger: 'Freight & Packing Charges',
  roundOffLedger: 'Round Off',
  cashLedger: 'Cash',
  bankLedger: 'Bank / UPI',
};

export const accountingConfigSchema = z.object({
  defaultSoftwarePreset: z.enum(SOFTWARE_PRESETS).default('UNIVERSAL'),
  partyAccountGroup: z.string().trim().min(1, 'Party account group is required').max(120),
  salesLedgerLocalTemplate: z.string().trim().min(1, 'Local sales ledger template is required').max(120),
  salesLedgerIgstTemplate: z.string().trim().min(1, 'IGST sales ledger template is required').max(120),
  salesReturnLedger: z.string().trim().min(1, 'Sales return ledger is required').max(120),
  chargesLedger: z.string().trim().min(1, 'Charges ledger is required').max(120),
  roundOffLedger: z.string().trim().min(1, 'Round off ledger is required').max(120),
  cashLedger: z.string().trim().min(1, 'Cash ledger is required').max(120),
  bankLedger: z.string().trim().min(1, 'Bank/UPI ledger is required').max(120),
});

export const accountingFiltersSchema = z.object({
  from: z.string().trim().optional(),
  to: z.string().trim().optional(),
  partyId: z.string().trim().optional(),
  customerType: z.enum(['ALL', 'B2B', 'B2C']).default('ALL'),
  supplyType: z.enum(['ALL', 'INTRA', 'INTER']).default('ALL'),
  gstRate: z
    .string()
    .trim()
    .optional()
    .transform((v) => {
      if (!v || v === 'ALL') return undefined;
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? n : undefined;
    }),
  preset: z.enum(SOFTWARE_PRESETS).optional(),
  mode: z.enum(['bill_wise', 'item_wise']).default('bill_wise'),
  partyScope: z.enum(['active_in_period', 'all_active']).default('active_in_period'),
  format: z.enum(['xlsx', 'pdf']).default('xlsx'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

export type AccountingFilterInput = z.infer<typeof accountingFiltersSchema>;
