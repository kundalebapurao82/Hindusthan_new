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
  // Miracle-equivalent Accounting, Inventory Analysis, ITC & Year-End Statements
  'party-ledger',
  'day-book',
  'cash-book',
  'bank-book',
  'purchase-register',
  'debit-notes',
  'supplier-payments',
  'expense-register',
  'outstanding-receivable',
  'outstanding-payable',
  'stock-ledger',
  'slow-moving-stock',
  'sales-purchase-margin',
  'purchase-itc-register',
  'gstr3b-net',
  'trial-balance',
  'trading-pl',
  'balance-sheet',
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
  supplierId: z.string().trim().optional(),
  bankAccountId: z.string().trim().optional(),
  accountGroup: z.enum(['ALL', 'DEBTORS', 'CREDITORS']).default('ALL'),
  city: z.string().trim().optional(),
  state: z.string().trim().optional(),
  companyId: z.string().trim().optional(),
  categoryId: z.string().trim().optional(),
  productId: z.string().trim().optional(),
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
  paymentMode: z
    .enum(['ALL', 'CASH', 'UPI', 'NET_BANKING', 'BANK', 'NEFT', 'RTGS', 'CHEQUE'])
    .default('ALL'),
  voucherType: z
    .enum([
      'ALL',
      'SALES',
      'PURCHASE',
      'RECEIPT',
      'SUPPLIER_PAYMENT',
      'CREDIT_NOTE',
      'DEBIT_NOTE',
      'EXPENSE',
    ])
    .default('ALL'),
  preset: z.enum(SOFTWARE_PRESETS).optional(),
  mode: z.enum(['bill_wise', 'item_wise']).default('bill_wise'),
  viewMode: z
    .enum(['bill_wise', 'item_wise', 'party_wise', 'month_wise', 'brand_wise'])
    .optional(),
  slowDays: z.coerce.number().int().min(1).max(365).default(30),
  search: z.string().trim().optional(),
  q: z.string().trim().optional(),
  accountName: z.string().trim().optional(),
  columnFilters: z
    .string()
    .optional()
    .transform((raw): Record<string, string> | undefined => {
      if (!raw || !raw.trim()) return undefined;
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof v === 'string' && v.trim()) out[k] = v.trim();
        }
        return Object.keys(out).length > 0 ? out : undefined;
      } catch {
        return undefined;
      }
    }),
  partyScope: z.enum(['active_in_period', 'all_active']).default('active_in_period'),
  format: z.enum(['xlsx', 'pdf']).default('xlsx'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

export type AccountingFilterInput = z.infer<typeof accountingFiltersSchema>;
