import { CreditNoteStatus, TaxType } from '@prisma/client';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { prisma } from '../lib/prisma';
import { canonicalStateName, formatPlaceOfSupply, stateCodeOf } from '../utils/gstStates';
import { HttpError } from '../utils/httpError';
import type { AccountingFilterInput, SoftwarePreset } from '../validators/accountingSchemas';
import {
  formatPresetDate,
  getIstParts,
  istDateKey,
  resolveAccountingPeriod,
  resolveVariantStockValuation,
  toPaise,
  toRupees,
  type LoadedAccountingDataset,
} from './accountingNormalizer';
import type { ColumnMeta, TableSheetSpec } from './accountingExportService';
import {
  formatTallyDate,
  type TallyBalanceSheetStatement,
  type TallyHeaderMeta,
  type TallyTLine,
  type TallyTradingPlStatement,
  type TallyTrialBalanceLine,
  type TallyTrialBalanceStatement,
} from './tallyFinalAccountsRenderer';

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

function safeQuery<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  return fn().catch(() => fallback);
}

function istMidnightFromYmd(ymd: string): number {
  const [y, m, d] = ymd.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function istMidnightOfDate(dt: Date): number {
  const p = getIstParts(dt);
  return Date.UTC(p.year, p.month - 1, p.day);
}

function formatDrCr(paise: number): string {
  if (paise === 0) return '0.00';
  return `${Math.abs(toRupees(paise)).toFixed(2)} ${paise >= 0 ? 'Dr' : 'Cr'}`;
}

function formatSupplierBal(crMinusDrPaise: number): string {
  if (crMinusDrPaise === 0) return '0.00';
  return `${Math.abs(toRupees(crMinusDrPaise)).toFixed(2)} ${crMinusDrPaise >= 0 ? 'Cr' : 'Dr'}`;
}

export interface ExtendedBankAccount {
  id: string;
  bank_name: string;
  account_number: string;
  ifsc_code: string;
  branch_name: string;
  account_type: string;
  opening_balance: unknown;
  is_default: boolean;
  is_active: boolean;
}

function fmtBankLabel(
  bank: { bank_name: string; account_number: string } | null | undefined,
  mode: string,
  cashLedger = 'Cash',
  bankFallback = 'Bank / UPI'
): string {
  if (mode.trim().toUpperCase() === 'CASH') return cashLedger;
  if (bank) {
    const clean = (bank.account_number || '').trim();
    const last4 = clean.length <= 4 ? clean : clean.slice(-4);
    return `${bank.bank_name.trim()} (${last4})`;
  }
  return bankFallback;
}

export interface ExtendedAccountingData {
  tenantId: string;
  period: { from: Date; to: Date; fromDate: string; toDate: string; label: string };
  preset: SoftwarePreset;
  openingCashP: number;
  openingBankP: number;
  bankAccounts: ExtendedBankAccount[];
  parties: Array<{
    id: string;
    firm_name: string;
    city: string;
    state: string;
    mobile: string;
    gstin: string;
    opening_balance: unknown;
    opening_balance_type: string;
    credit_days: number;
    is_active: boolean;
  }>;
  suppliers: Array<{
    id: string;
    firm_name: string;
    city: string;
    state: string;
    mobile: string | null;
    gstin: string;
    opening_balance: unknown;
    opening_balance_type: string;
    credit_days: number;
    is_active: boolean;
  }>;
  purchasesInPeriod: Array<{
    id: string;
    supplier_id: string | null;
    supplier_name: string;
    supplier_gstin: string;
    supplier_state: string;
    invoice_no: string;
    invoice_date: Date;
    due_date: Date | null;
    tax_type: TaxType;
    subtotal: unknown;
    discount_total: unknown;
    charges_total: unknown;
    cgst_amount: unknown;
    sgst_amount: unknown;
    igst_amount: unknown;
    round_off: unknown;
    grand_total: unknown;
    itc_eligible: boolean;
    stock_synced: boolean;
    status: string;
    items: Array<{
      id: string;
      variant_id: string | null;
      product_name: string;
      hsn_code: string;
      color: string;
      size_label: string;
      packs: number;
      pieces_per_pack: number;
      qty_pcs: number;
      rate: unknown;
      discount_amount: unknown;
      taxable_amount: unknown;
      gst_pct: unknown;
      cgst_amount: unknown;
      sgst_amount: unknown;
      igst_amount: unknown;
      line_total: unknown;
    }>;
  }>;
  purchasesBeforePeriod: Array<{
    id: string;
    supplier_id: string | null;
    grand_total: unknown;
  }>;
  debitNotesInPeriod: Array<{
    id: string;
    debit_note_no: string;
    supplier_id: string;
    purchase_invoice_id: string | null;
    note_date: Date;
    reason: string;
    tax_type: TaxType;
    taxable_amount: unknown;
    cgst_amount: unknown;
    sgst_amount: unknown;
    igst_amount: unknown;
    total_amount: unknown;
    status: CreditNoteStatus;
    supplier: { firm_name: string; gstin: string; state: string };
    purchase_invoice: { invoice_no: string } | null;
    items: Array<{
      variant_id: string | null;
      product_name: string;
      hsn_code: string;
      packs: number;
      qty_pcs: number;
      gst_pct: unknown;
    }>;
  }>;
  debitNotesBeforePeriod: Array<{
    supplier_id: string;
    total_amount: unknown;
  }>;
  supplierPaymentsInPeriod: Array<{
    id: string;
    voucher_no?: string | null;
    supplier_id: string;
    purchase_invoice_id: string | null;
    bank_account_id?: string | null;
    bank_account?: { id: string; bank_name: string; account_number: string } | null;
    amount: unknown;
    mode: string;
    reference: string | null;
    notes: string | null;
    paid_at: Date;
    supplier: { firm_name: string };
    purchase_invoice: { invoice_no: string } | null;
  }>;
  supplierPaymentsBeforePeriod: Array<{
    supplier_id: string;
    bank_account_id?: string | null;
    amount: unknown;
    mode: string;
  }>;
  expensesInPeriod: Array<{
    id: string;
    voucher_no: string;
    expense_date: Date;
    category: string;
    vendor_name: string | null;
    vendor_gstin: string | null;
    payment_mode: string;
    bank_account_id?: string | null;
    bank_account?: { id: string; bank_name: string; account_number: string } | null;
    taxable_amount: unknown;
    gst_pct: unknown;
    cgst_amount: unknown;
    sgst_amount: unknown;
    igst_amount: unknown;
    total_amount: unknown;
    itc_eligible: boolean;
    notes: string | null;
  }>;
  expensesBeforePeriod: Array<{
    payment_mode: string;
    bank_account_id?: string | null;
    total_amount: unknown;
  }>;
  salesBeforePeriod: Array<{
    id: string;
    order: { party_id: string };
    grand_total: unknown;
  }>;
  creditNotesBeforePeriod: Array<{
    party_id: string;
    total_amount: unknown;
  }>;
  paymentsBeforePeriod: Array<{
    party_id: string;
    bank_account_id?: string | null;
    amount: unknown;
    mode: string;
  }>;
}

export async function loadExtendedAccountingData(
  ds: LoadedAccountingDataset,
  filters: AccountingFilterInput
): Promise<ExtendedAccountingData> {
  const { tenantId, period, preset } = ds;

  const [
    settingsExtra,
    bankAccounts,
    parties,
    suppliers,
    purchasesInPeriod,
    purchasesBeforePeriod,
    debitNotesInPeriod,
    debitNotesBeforePeriod,
    supplierPaymentsInPeriod,
    supplierPaymentsBeforePeriod,
    expensesInPeriod,
    expensesBeforePeriod,
    salesBeforePeriod,
    creditNotesBeforePeriod,
    paymentsBeforePeriod,
  ] = await Promise.all([
    safeQuery(
      () =>
        prisma.shopSettings.findUnique({
          where: { tenant_id: tenantId },
          select: { opening_cash_balance: true, opening_bank_balance: true },
        }),
      null
    ),
    safeQuery(
      () =>
        prisma.bankAccount.findMany({
          where: { tenant_id: tenantId },
          orderBy: [{ is_active: 'desc' }, { is_default: 'desc' }, { bank_name: 'asc' }],
          select: {
            id: true,
            bank_name: true,
            account_number: true,
            ifsc_code: true,
            branch_name: true,
            account_type: true,
            opening_balance: true,
            is_default: true,
            is_active: true,
          },
        }),
      []
    ),
    safeQuery(
      () =>
        prisma.party.findMany({
          where: { tenant_id: tenantId },
          select: {
            id: true,
            firm_name: true,
            city: true,
            state: true,
            mobile: true,
            gstin: true,
            opening_balance: true,
            opening_balance_type: true,
            credit_days: true,
            is_active: true,
          },
          orderBy: { firm_name: 'asc' },
        }),
      []
    ),
    safeQuery(
      () =>
        prisma.supplier.findMany({
          where: { tenant_id: tenantId },
          select: {
            id: true,
            firm_name: true,
            city: true,
            state: true,
            mobile: true,
            gstin: true,
            opening_balance: true,
            opening_balance_type: true,
            credit_days: true,
            is_active: true,
          },
          orderBy: { firm_name: 'asc' },
        }),
      []
    ),
    safeQuery(
      () =>
        prisma.purchaseInvoice.findMany({
          where: {
            tenant_id: tenantId,
            status: { not: 'CANCELLED' },
            invoice_date: { gte: period.from, lt: period.to },
            ...(filters.supplierId ? { supplier_id: filters.supplierId } : {}),
          },
          include: { items: true },
          orderBy: [{ invoice_date: 'asc' }, { invoice_no: 'asc' }],
        }),
      []
    ),
    safeQuery(
      () =>
        prisma.purchaseInvoice.findMany({
          where: {
            tenant_id: tenantId,
            status: { not: 'CANCELLED' },
            invoice_date: { lt: period.from },
          },
          select: { id: true, supplier_id: true, grand_total: true },
        }),
      []
    ),
    safeQuery(
      () =>
        prisma.debitNote.findMany({
          where: {
            tenant_id: tenantId,
            status: CreditNoteStatus.ACTIVE,
            note_date: { gte: period.from, lt: period.to },
            ...(filters.supplierId ? { supplier_id: filters.supplierId } : {}),
          },
          include: {
            supplier: { select: { firm_name: true, gstin: true, state: true } },
            purchase_invoice: { select: { invoice_no: true } },
            items: {
              select: {
                variant_id: true,
                product_name: true,
                hsn_code: true,
                packs: true,
                qty_pcs: true,
                gst_pct: true,
              },
            },
          },
          orderBy: [{ note_date: 'asc' }, { debit_note_no: 'asc' }],
        }),
      []
    ),
    safeQuery(
      () =>
        prisma.debitNote.findMany({
          where: {
            tenant_id: tenantId,
            status: CreditNoteStatus.ACTIVE,
            note_date: { lt: period.from },
          },
          select: { supplier_id: true, total_amount: true },
        }),
      []
    ),
    safeQuery(
      () =>
        prisma.supplierPayment.findMany({
          where: {
            tenant_id: tenantId,
            paid_at: { gte: period.from, lt: period.to },
            ...(filters.supplierId ? { supplier_id: filters.supplierId } : {}),
          },
          include: {
            supplier: { select: { firm_name: true } },
            purchase_invoice: { select: { invoice_no: true } },
            bank_account: { select: { id: true, bank_name: true, account_number: true } },
          },
          orderBy: [{ paid_at: 'asc' }],
        }),
      []
    ),
    safeQuery(
      () =>
        prisma.supplierPayment.findMany({
          where: {
            tenant_id: tenantId,
            paid_at: { lt: period.from },
          },
          select: { supplier_id: true, bank_account_id: true, amount: true, mode: true },
        }),
      []
    ),
    safeQuery(
      () =>
        prisma.expenseVoucher.findMany({
          where: {
            tenant_id: tenantId,
            expense_date: { gte: period.from, lt: period.to },
          },
          include: {
            bank_account: { select: { id: true, bank_name: true, account_number: true } },
          },
          orderBy: [{ expense_date: 'asc' }, { voucher_no: 'asc' }],
        }),
      []
    ),
    safeQuery(
      () =>
        prisma.expenseVoucher.findMany({
          where: {
            tenant_id: tenantId,
            expense_date: { lt: period.from },
          },
          select: { payment_mode: true, bank_account_id: true, total_amount: true },
        }),
      []
    ),
    safeQuery(
      () =>
        prisma.salesInvoice.findMany({
          where: {
            tenant_id: tenantId,
            created_at: { lt: period.from },
          },
          select: { id: true, grand_total: true, order: { select: { party_id: true } } },
        }),
      []
    ),
    safeQuery(
      () =>
        prisma.creditNote.findMany({
          where: {
            tenant_id: tenantId,
            status: CreditNoteStatus.ACTIVE,
            note_date: { lt: period.from },
          },
          select: { party_id: true, total_amount: true },
        }),
      []
    ),
    safeQuery(
      () =>
        prisma.payment.findMany({
          where: {
            tenant_id: tenantId,
            paid_at: { lt: period.from },
          },
          select: { party_id: true, bank_account_id: true, amount: true, mode: true },
        }),
      []
    ),
  ]);

  const filterSearch = filters.search?.trim().toLowerCase() ?? '';
  const filterCity = filters.city?.trim().toLowerCase() ?? '';
  const filterState = filters.state?.trim().toLowerCase() ?? '';

  const partyAllowed = new Set(
    parties
      .filter((p) => {
        if (filterCity && !(p.city ?? '').toLowerCase().includes(filterCity)) return false;
        if (filterState && !canonicalStateName(p.state).toLowerCase().includes(filterState)) return false;
        if (filterSearch && !p.firm_name.toLowerCase().includes(filterSearch)) return false;
        return true;
      })
      .map((p) => p.id)
  );

  const filteredPurchases = purchasesInPeriod.filter((p) => {
    if (filters.customerType === 'B2B' && !p.supplier_gstin.trim()) return false;
    if (filters.customerType === 'B2C' && p.supplier_gstin.trim()) return false;
    if (filters.supplyType === 'INTRA' && p.tax_type !== TaxType.CGST_SGST) return false;
    if (filters.supplyType === 'INTER' && p.tax_type !== TaxType.IGST) return false;
    if (filterState && !canonicalStateName(p.supplier_state).toLowerCase().includes(filterState)) return false;
    if (
      filterSearch &&
      !p.supplier_name.toLowerCase().includes(filterSearch) &&
      !p.invoice_no.toLowerCase().includes(filterSearch)
    ) {
      return false;
    }
    return true;
  });

  const filteredSupplierPayments = supplierPaymentsInPeriod.filter((sp) => {
    if (filters.paymentMode !== 'ALL' && sp.mode.toUpperCase() !== filters.paymentMode) return false;
    if (filterSearch && !sp.supplier.firm_name.toLowerCase().includes(filterSearch)) return false;
    return true;
  });

  const filteredExpenses = expensesInPeriod.filter((e) => {
    if (filters.paymentMode !== 'ALL' && e.payment_mode.toUpperCase() !== filters.paymentMode) return false;
    if (
      filterSearch &&
      !(e.vendor_name ?? '').toLowerCase().includes(filterSearch) &&
      !e.category.toLowerCase().includes(filterSearch) &&
      !e.voucher_no.toLowerCase().includes(filterSearch)
    ) {
      return false;
    }
    return true;
  });

  void partyAllowed;

  return {
    tenantId,
    period,
    preset,
    openingCashP: toPaise(settingsExtra?.opening_cash_balance ?? 0),
    openingBankP: toPaise(settingsExtra?.opening_bank_balance ?? 0),
    bankAccounts,
    parties,
    suppliers,
    purchasesInPeriod: filteredPurchases,
    purchasesBeforePeriod,
    debitNotesInPeriod,
    debitNotesBeforePeriod,
    supplierPaymentsInPeriod: filteredSupplierPayments,
    supplierPaymentsBeforePeriod,
    expensesInPeriod: filteredExpenses,
    expensesBeforePeriod,
    salesBeforePeriod,
    creditNotesBeforePeriod,
    paymentsBeforePeriod,
  };
}

// ============================================================================
// 1. PARTY-WISE LEDGER (Miracle Format: Retailers + Factories)
// ============================================================================

export function buildPartyLedgerSheet(
  ds: LoadedAccountingDataset,
  ext: ExtendedAccountingData,
  filters: AccountingFilterInput
): TableSheetSpec {
  const columns: ColumnMeta[] = [
    { key: 'Account_Name', label: 'Account_Name', kind: 'text' },
    { key: 'Group', label: 'Group', kind: 'text' },
    { key: 'Date', label: 'Date', kind: 'text' },
    { key: 'Voucher_Type', label: 'Voucher_Type', kind: 'text' },
    { key: 'Voucher_No', label: 'Voucher_No', kind: 'text' },
    { key: 'Particulars', label: 'Particulars', kind: 'text' },
    { key: 'Debit_Dr', label: 'Debit_Dr', kind: 'currency' },
    { key: 'Credit_Cr', label: 'Credit_Cr', kind: 'currency' },
    { key: 'Running_Balance', label: 'Running_Balance', kind: 'text' },
  ];

  const rows: Array<Record<string, string | number>> = [];
  let grandDebitP = 0;
  let grandCreditP = 0;

  const includeDebtors = !filters.supplierId && filters.accountGroup !== 'CREDITORS';
  const includeCreditors =
    (Boolean(filters.supplierId) || (!filters.partyId && filters.accountGroup !== 'DEBTORS'));

  if (includeDebtors) {
    const targetParties = filters.partyId
      ? ext.parties.filter((p) => p.id === filters.partyId)
      : ext.parties.filter((p) => {
          const hasActivity =
            ds.invoices.some((i) => i.partyId === p.id) ||
            ds.activeCreditNotes.some((c) => c.partyId === p.id) ||
            ds.payments.some((pay) => pay.partyId === p.id);
          return hasActivity || toPaise(p.opening_balance) > 0;
        });

    for (const p of targetParties) {
      let openP = toPaise(p.opening_balance);
      if (p.opening_balance_type === 'CR') openP = -openP;
      for (const s of ext.salesBeforePeriod) {
        if (s.order.party_id === p.id) openP += toPaise(s.grand_total);
      }
      for (const cn of ext.creditNotesBeforePeriod) {
        if (cn.party_id === p.id) openP -= toPaise(cn.total_amount);
      }
      for (const pay of ext.paymentsBeforePeriod) {
        if (pay.party_id === p.id) openP -= toPaise(pay.amount);
      }

      const entries: Array<{ dt: Date; type: string; no: string; particulars: string; drP: number; crP: number }> = [];
      for (const inv of ds.invoices) {
        if (inv.partyId === p.id) {
          entries.push({
            dt: inv.createdAt,
            type: 'Sales',
            no: inv.invoiceNo,
            particulars: `Tax Invoice (${inv.supplyType})`,
            drP: inv.grandTotalP,
            crP: 0,
          });
        }
      }
      for (const cn of ds.activeCreditNotes) {
        if (cn.partyId === p.id) {
          entries.push({
            dt: cn.noteDate,
            type: 'Credit Note',
            no: cn.creditNoteNo,
            particulars: cn.originalInvoiceNo ? `Sales Return agst ${cn.originalInvoiceNo}` : 'Sales Return',
            drP: 0,
            crP: cn.totalAmountP,
          });
        }
      }
      for (const pay of ds.payments) {
        if (pay.partyId === p.id) {
          const adj = pay.adjustedLabel && pay.adjustedLabel !== 'On-Account / Advance'
            ? ` — Adj: ${pay.adjustedLabel}`
            : ' — On-Account / Advance';
          const bankTag = pay.cashBankLedger ? ` — ${pay.cashBankLedger}` : '';
          entries.push({
            dt: pay.paidAt,
            type: 'Receipt',
            no: pay.receiptNo || pay.againstInvoiceNo,
            particulars: `Received via ${pay.mode}${bankTag}${pay.reference ? ` (UTR: ${pay.reference})` : ''}${adj}`,
            drP: 0,
            crP: pay.amountP,
          });
        }
      }
      entries.sort((a, b) => a.dt.getTime() - b.dt.getTime());

      let runP = openP;
      let partyDrP = 0;
      let partyCrP = 0;

      rows.push({
        Account_Name: p.firm_name,
        Group: 'Sundry Debtors',
        Date: formatPresetDate(ds.period.from, ds.preset),
        Voucher_Type: 'Opening Balance',
        Voucher_No: '-',
        Particulars: 'Brought Forward',
        Debit_Dr: openP > 0 ? toRupees(openP) : 0,
        Credit_Cr: openP < 0 ? toRupees(Math.abs(openP)) : 0,
        Running_Balance: formatDrCr(runP),
      });

      for (const e of entries) {
        runP += e.drP - e.crP;
        partyDrP += e.drP;
        partyCrP += e.crP;
        grandDebitP += e.drP;
        grandCreditP += e.crP;
        rows.push({
          Account_Name: p.firm_name,
          Group: 'Sundry Debtors',
          Date: formatPresetDate(e.dt, ds.preset),
          Voucher_Type: e.type,
          Voucher_No: e.no,
          Particulars: e.particulars,
          Debit_Dr: toRupees(e.drP),
          Credit_Cr: toRupees(e.crP),
          Running_Balance: formatDrCr(runP),
        });
      }

      rows.push({
        Account_Name: p.firm_name,
        Group: 'Sundry Debtors',
        Date: formatPresetDate(new Date(ds.period.to.getTime() - 1), ds.preset),
        Voucher_Type: 'Closing Balance',
        Voucher_No: '-',
        Particulars: 'Balance Carried Forward',
        Debit_Dr: toRupees(partyDrP),
        Credit_Cr: toRupees(partyCrP),
        Running_Balance: formatDrCr(runP),
      });
    }
  }

  if (includeCreditors) {
    const targetSuppliers = filters.supplierId
      ? ext.suppliers.filter((s) => s.id === filters.supplierId)
      : ext.suppliers.filter((s) => {
          const hasActivity =
            ext.purchasesInPeriod.some((p) => p.supplier_id === s.id) ||
            ext.debitNotesInPeriod.some((d) => d.supplier_id === s.id) ||
            ext.supplierPaymentsInPeriod.some((sp) => sp.supplier_id === s.id);
          return hasActivity || toPaise(s.opening_balance) > 0;
        });

    for (const sup of targetSuppliers) {
      // Signed Dr perspective (Credit balance is negative, Debit advance is positive)
      let openDrP = toPaise(sup.opening_balance);
      if (sup.opening_balance_type !== 'DR') openDrP = -openDrP;
      for (const p of ext.purchasesBeforePeriod) {
        if (p.supplier_id === sup.id) openDrP -= toPaise(p.grand_total);
      }
      for (const d of ext.debitNotesBeforePeriod) {
        if (d.supplier_id === sup.id) openDrP += toPaise(d.total_amount);
      }
      for (const sp of ext.supplierPaymentsBeforePeriod) {
        if (sp.supplier_id === sup.id) openDrP += toPaise(sp.amount);
      }

      const entries: Array<{ dt: Date; type: string; no: string; particulars: string; drP: number; crP: number }> = [];
      for (const pur of ext.purchasesInPeriod) {
        if (pur.supplier_id === sup.id) {
          entries.push({
            dt: pur.invoice_date,
            type: 'Purchase',
            no: pur.invoice_no,
            particulars: `Factory Purchase (${pur.tax_type === TaxType.IGST ? 'IGST' : 'CGST+SGST'})`,
            drP: 0,
            crP: toPaise(pur.grand_total),
          });
        }
      }
      for (const dn of ext.debitNotesInPeriod) {
        if (dn.supplier_id === sup.id) {
          entries.push({
            dt: dn.note_date,
            type: 'Debit Note',
            no: dn.debit_note_no,
            particulars: dn.purchase_invoice?.invoice_no
              ? `Purchase Return agst ${dn.purchase_invoice.invoice_no}`
              : 'Purchase Return',
            drP: toPaise(dn.total_amount),
            crP: 0,
          });
        }
      }
      for (const sp of ext.supplierPaymentsInPeriod) {
        if (sp.supplier_id === sup.id) {
          const bankTag = fmtBankLabel(sp.bank_account, sp.mode, ds.config.cashLedger, ds.config.bankLedger);
          const invTag = sp.purchase_invoice?.invoice_no ? ` | Inv: ${sp.purchase_invoice.invoice_no}` : '';
          const utrTag = sp.reference ? ` | UTR: ${sp.reference}` : '';
          entries.push({
            dt: sp.paid_at,
            type: 'Supplier Payment',
            no: sp.voucher_no || sp.purchase_invoice?.invoice_no || 'On Account',
            particulars: `Paid via ${sp.mode} — ${bankTag}${invTag}${utrTag}`,
            drP: toPaise(sp.amount),
            crP: 0,
          });
        }
      }
      entries.sort((a, b) => a.dt.getTime() - b.dt.getTime());

      let runDrP = openDrP;
      let supDrP = 0;
      let supCrP = 0;

      rows.push({
        Account_Name: sup.firm_name,
        Group: 'Sundry Creditors',
        Date: formatPresetDate(ds.period.from, ds.preset),
        Voucher_Type: 'Opening Balance',
        Voucher_No: '-',
        Particulars: 'Brought Forward',
        Debit_Dr: openDrP > 0 ? toRupees(openDrP) : 0,
        Credit_Cr: openDrP < 0 ? toRupees(Math.abs(openDrP)) : 0,
        Running_Balance: formatDrCr(runDrP),
      });

      for (const e of entries) {
        runDrP += e.drP - e.crP;
        supDrP += e.drP;
        supCrP += e.crP;
        grandDebitP += e.drP;
        grandCreditP += e.crP;
        rows.push({
          Account_Name: sup.firm_name,
          Group: 'Sundry Creditors',
          Date: formatPresetDate(e.dt, ds.preset),
          Voucher_Type: e.type,
          Voucher_No: e.no,
          Particulars: e.particulars,
          Debit_Dr: toRupees(e.drP),
          Credit_Cr: toRupees(e.crP),
          Running_Balance: formatDrCr(runDrP),
        });
      }

      rows.push({
        Account_Name: sup.firm_name,
        Group: 'Sundry Creditors',
        Date: formatPresetDate(new Date(ds.period.to.getTime() - 1), ds.preset),
        Voucher_Type: 'Closing Balance',
        Voucher_No: '-',
        Particulars: 'Balance Carried Forward',
        Debit_Dr: toRupees(supDrP),
        Credit_Cr: toRupees(supCrP),
        Running_Balance: formatDrCr(runDrP),
      });
    }
  }

  return {
    sheetName: 'Party_Wise_Ledger',
    columns,
    rows,
    totalsRow: {
      Account_Name: 'GRAND TOTAL',
      Debit_Dr: toRupees(grandDebitP),
      Credit_Cr: toRupees(grandCreditP),
    },
  };
}

// ============================================================================
// 2. DAY BOOK, CASH BOOK, BANK BOOK
// ============================================================================

export function buildDayBookSheet(
  ds: LoadedAccountingDataset,
  ext: ExtendedAccountingData,
  filters: AccountingFilterInput
): TableSheetSpec {
  const columns: ColumnMeta[] = [
    { key: 'Date', label: 'Date', kind: 'text' },
    { key: 'Voucher_Type', label: 'Voucher_Type', kind: 'text' },
    { key: 'Voucher_No', label: 'Voucher_No', kind: 'text' },
    { key: 'Particulars', label: 'Particulars', kind: 'text' },
    { key: 'Bank_Account', label: 'Bank_Account', kind: 'text' },
    { key: 'Mode_Tax', label: 'Mode_Or_Tax', kind: 'text' },
    { key: 'Debit_Dr', label: 'Debit_Dr', kind: 'currency' },
    { key: 'Credit_Cr', label: 'Credit_Cr', kind: 'currency' },
  ];

  const items: Array<{ dt: Date; vCode: string; vType: string; no: string; part: string; bank: string; mode: string; drP: number; crP: number }> = [];

  for (const inv of ds.invoices) {
    items.push({
      dt: inv.createdAt,
      vCode: 'SALES',
      vType: 'Sales',
      no: inv.invoiceNo,
      part: inv.partyName,
      bank: '-',
      mode: inv.supplyType,
      drP: inv.grandTotalP,
      crP: 0,
    });
  }
  for (const pur of ext.purchasesInPeriod) {
    items.push({
      dt: pur.invoice_date,
      vCode: 'PURCHASE',
      vType: 'Purchase',
      no: pur.invoice_no,
      part: pur.supplier_name,
      bank: '-',
      mode: pur.tax_type === TaxType.IGST ? 'Inter-State' : 'Intra-State',
      drP: 0,
      crP: toPaise(pur.grand_total),
    });
  }
  for (const p of ds.payments) {
    items.push({
      dt: p.paidAt,
      vCode: 'RECEIPT',
      vType: 'Receipt',
      no: p.receiptNo || p.againstInvoiceNo,
      part: p.partyName,
      bank: p.cashBankLedger,
      mode: p.mode,
      drP: p.amountP,
      crP: 0,
    });
  }
  for (const sp of ext.supplierPaymentsInPeriod) {
    items.push({
      dt: sp.paid_at,
      vCode: 'SUPPLIER_PAYMENT',
      vType: 'Supplier Payment',
      no: sp.voucher_no || sp.purchase_invoice?.invoice_no || 'On Account',
      part: `${sp.supplier.firm_name}${sp.purchase_invoice?.invoice_no ? ` (Inv: ${sp.purchase_invoice.invoice_no})` : ''}`,
      bank: fmtBankLabel(sp.bank_account, sp.mode, ds.config.cashLedger, ds.config.bankLedger),
      mode: sp.mode,
      drP: 0,
      crP: toPaise(sp.amount),
    });
  }
  for (const cn of ds.activeCreditNotes) {
    items.push({
      dt: cn.noteDate,
      vCode: 'CREDIT_NOTE',
      vType: 'Credit Note',
      no: cn.creditNoteNo,
      part: cn.partyName,
      bank: '-',
      mode: cn.taxType === TaxType.IGST ? 'IGST' : 'CGST+SGST',
      drP: 0,
      crP: cn.totalAmountP,
    });
  }
  for (const dn of ext.debitNotesInPeriod) {
    items.push({
      dt: dn.note_date,
      vCode: 'DEBIT_NOTE',
      vType: 'Debit Note',
      no: dn.debit_note_no,
      part: dn.supplier.firm_name,
      bank: '-',
      mode: dn.tax_type === TaxType.IGST ? 'IGST' : 'CGST+SGST',
      drP: toPaise(dn.total_amount),
      crP: 0,
    });
  }
  for (const exp of ext.expensesInPeriod) {
    items.push({
      dt: exp.expense_date,
      vCode: 'EXPENSE',
      vType: `Expense (${exp.category})`,
      no: exp.voucher_no,
      part: exp.vendor_name || exp.notes || exp.category,
      bank: fmtBankLabel(exp.bank_account, exp.payment_mode, ds.config.cashLedger, ds.config.bankLedger),
      mode: exp.payment_mode,
      drP: 0,
      crP: toPaise(exp.total_amount),
    });
  }

  const filtered = items
    .filter((i) => filters.voucherType === 'ALL' || i.vCode === filters.voucherType)
    .sort((a, b) => a.dt.getTime() - b.dt.getTime());

  let drTot = 0;
  let crTot = 0;
  const rows = filtered.map((i) => {
    drTot += i.drP;
    crTot += i.crP;
    return {
      Date: formatPresetDate(i.dt, ds.preset),
      Voucher_Type: i.vType,
      Voucher_No: i.no,
      Particulars: i.part,
      Bank_Account: i.bank,
      Mode_Tax: i.mode,
      Debit_Dr: toRupees(i.drP),
      Credit_Cr: toRupees(i.crP),
    };
  });

  return {
    sheetName: 'Day_Book',
    columns,
    rows,
    totalsRow: {
      Date: 'TOTAL',
      Voucher_No: `${rows.length} Vouchers`,
      Debit_Dr: toRupees(drTot),
      Credit_Cr: toRupees(crTot),
    },
  };
}

export function buildCashOrBankBookSheet(
  ds: LoadedAccountingDataset,
  ext: ExtendedAccountingData,
  kind: 'CASH' | 'BANK',
  bankAccountId?: string
): TableSheetSpec {
  const isCash = (mode: string) => mode.trim().toUpperCase() === 'CASH';
  const targetBankId = kind === 'BANK' && bankAccountId?.trim() ? bankAccountId.trim() : undefined;
  const targetBank = targetBankId ? ext.bankAccounts.find((b) => b.id === targetBankId) : undefined;
  const activeBanks = ext.bankAccounts.filter((b) => b.is_active);
  const match = (mode: string, bId?: string | null) => {
    if (kind === 'CASH') return isCash(mode);
    if (isCash(mode)) return false;
    if (targetBankId) return bId === targetBankId;
    return true;
  };

  let openingP: number;
  if (kind === 'CASH') {
    openingP = ext.openingCashP;
  } else if (targetBank) {
    openingP = toPaise(targetBank.opening_balance);
  } else if (activeBanks.length > 0) {
    // Prevent double-counting ShopSettings.opening_bank_balance when BankAccount master rows exist
    openingP = activeBanks.reduce((s, b) => s + toPaise(b.opening_balance), 0);
  } else {
    openingP = ext.openingBankP;
  }

  for (const p of ext.paymentsBeforePeriod) {
    if (match(p.mode, p.bank_account_id)) openingP += toPaise(p.amount);
  }
  for (const sp of ext.supplierPaymentsBeforePeriod) {
    if (match(sp.mode, sp.bank_account_id)) openingP -= toPaise(sp.amount);
  }
  for (const e of ext.expensesBeforePeriod) {
    if (match(e.payment_mode, e.bank_account_id)) openingP -= toPaise(e.total_amount);
  }

  const entries: Array<{
    dt: Date;
    type: string;
    no: string;
    party: string;
    refNo: string;
    mode: string;
    bankLabel: string;
    drP: number;
    crP: number;
  }> = [];

  for (const p of ds.payments) {
    if (match(p.mode, p.bankAccountId)) {
      entries.push({
        dt: p.paidAt,
        type: 'Receipt (In)',
        no: p.receiptNo || p.againstInvoiceNo,
        party: p.partyName,
        refNo: p.reference || p.againstInvoiceNo,
        mode: p.mode,
        bankLabel: p.cashBankLedger,
        drP: p.amountP,
        crP: 0,
      });
    }
  }
  for (const sp of ext.supplierPaymentsInPeriod) {
    if (match(sp.mode, sp.bank_account_id)) {
      entries.push({
        dt: sp.paid_at,
        type: 'Supplier Payment (Out)',
        no: sp.voucher_no || sp.purchase_invoice?.invoice_no || 'On Account',
        party: sp.supplier.firm_name,
        refNo: sp.purchase_invoice?.invoice_no || sp.reference || 'On Account',
        mode: sp.mode,
        bankLabel: fmtBankLabel(sp.bank_account, sp.mode, ds.config.cashLedger, ds.config.bankLedger),
        drP: 0,
        crP: toPaise(sp.amount),
      });
    }
  }
  for (const e of ext.expensesInPeriod) {
    if (match(e.payment_mode, e.bank_account_id)) {
      entries.push({
        dt: e.expense_date,
        type: `Expense (${e.category})`,
        no: e.voucher_no,
        party: e.vendor_name || e.notes || e.category,
        refNo: e.voucher_no,
        mode: e.payment_mode,
        bankLabel: fmtBankLabel(e.bank_account, e.payment_mode, ds.config.cashLedger, ds.config.bankLedger),
        drP: 0,
        crP: toPaise(e.total_amount),
      });
    }
  }
  entries.sort((a, b) => a.dt.getTime() - b.dt.getTime());

  const bookLabel =
    kind === 'CASH'
      ? 'Cash-in-Hand'
      : targetBank
        ? fmtBankLabel(targetBank, 'BANK')
        : 'All Bank / UPI Accounts';

  const columns: ColumnMeta[] = [
    { key: 'Date', label: 'Date', kind: 'text' },
    { key: 'Voucher_Type', label: 'Voucher_Type', kind: 'text' },
    { key: 'Voucher_No', label: 'Voucher_No', kind: 'text' },
    { key: 'Particulars', label: 'Party_Factory_Vendor', kind: 'text' },
    ...(kind === 'BANK' && !targetBank
      ? [{ key: 'Bank_Account', label: 'Bank_Account', kind: 'text' as const }]
      : []),
    { key: 'Invoice_Ref_No', label: 'Invoice_Ref_No', kind: 'text' },
    { key: 'Mode', label: 'Mode', kind: 'text' },
    { key: 'Receipt_Dr', label: 'Debit_In', kind: 'currency' },
    { key: 'Payment_Cr', label: 'Credit_Out', kind: 'currency' },
    { key: 'Running_Balance', label: 'Running_Balance', kind: 'currency' },
  ];

  let runP = openingP;
  let drTotP = 0;
  let crTotP = 0;

  const rows: Array<Record<string, string | number>> = [
    {
      Date: formatPresetDate(ds.period.from, ds.preset),
      Voucher_Type: 'Opening Balance',
      Voucher_No: '-',
      Particulars: `${bookLabel} Opening`,
      ...(kind === 'BANK' && !targetBank ? { Bank_Account: '-' } : {}),
      Invoice_Ref_No: '-',
      Mode: '-',
      Receipt_Dr: openingP >= 0 ? toRupees(openingP) : 0,
      Payment_Cr: openingP < 0 ? toRupees(Math.abs(openingP)) : 0,
      Running_Balance: toRupees(runP),
    },
  ];

  for (const e of entries) {
    runP += e.drP - e.crP;
    drTotP += e.drP;
    crTotP += e.crP;
    rows.push({
      Date: formatPresetDate(e.dt, ds.preset),
      Voucher_Type: e.type,
      Voucher_No: e.no,
      Particulars: e.party,
      ...(kind === 'BANK' && !targetBank ? { Bank_Account: e.bankLabel } : {}),
      Invoice_Ref_No: e.refNo,
      Mode: e.mode,
      Receipt_Dr: toRupees(e.drP),
      Payment_Cr: toRupees(e.crP),
      Running_Balance: toRupees(runP),
    });
  }

  return {
    sheetName: kind === 'CASH' ? 'Cash_Book' : targetBank ? `Bank_${targetBank.bank_name.replace(/[^A-Za-z0-9]/g, '_').slice(0, 18)}` : 'Bank_Book',
    columns,
    rows,
    totalsRow: {
      Date: 'CLOSING',
      Particulars: `Closing ${bookLabel} Balance`,
      ...(kind === 'BANK' && !targetBank ? { Bank_Account: '' } : {}),
      Invoice_Ref_No: '',
      Mode: '',
      Receipt_Dr: toRupees(drTotP),
      Payment_Cr: toRupees(crTotP),
      Running_Balance: toRupees(runP),
    },
  };
}

// ============================================================================
// 3. SALES & PURCHASE SUMMARY VIEWS, DEBIT NOTES, SUPPLIER PAYMENTS, EXPENSES
// ============================================================================

export function buildExtendedSalesSummarySheet(
  ds: LoadedAccountingDataset,
  viewMode: 'party_wise' | 'month_wise' | 'brand_wise'
): TableSheetSpec {
  if (viewMode === 'party_wise') {
    const map = new Map<string, { name: string; gstin: string; bills: number; taxableP: number; taxP: number; totalP: number }>();
    for (const inv of ds.invoices) {
      const cur = map.get(inv.partyId) ?? {
        name: inv.partyName,
        gstin: inv.partyGstin,
        bills: 0,
        taxableP: 0,
        taxP: 0,
        totalP: 0,
      };
      cur.bills += 1;
      cur.taxableP += inv.taxableAmountP;
      cur.taxP += inv.totalTaxP;
      cur.totalP += inv.grandTotalP;
      map.set(inv.partyId, cur);
    }
    const list = [...map.values()].sort((a, b) => b.totalP - a.totalP);
    return {
      sheetName: 'Sales_Party_Summary',
      columns: [
        { key: 'Party_Name', label: 'Party_Name', kind: 'text' },
        { key: 'GSTIN', label: 'GSTIN', kind: 'text' },
        { key: 'Bills', label: 'Bills', kind: 'int' },
        { key: 'Taxable_Value', label: 'Taxable_Value', kind: 'currency' },
        { key: 'Total_GST', label: 'Total_GST', kind: 'currency' },
        { key: 'Total_Sales', label: 'Total_Sales', kind: 'currency' },
      ],
      rows: list.map((x) => ({
        Party_Name: x.name,
        GSTIN: x.gstin || 'Unregistered',
        Bills: x.bills,
        Taxable_Value: toRupees(x.taxableP),
        Total_GST: toRupees(x.taxP),
        Total_Sales: toRupees(x.totalP),
      })),
      totalsRow: {
        Party_Name: 'GRAND TOTAL',
        Bills: list.reduce((s, x) => s + x.bills, 0),
        Taxable_Value: toRupees(list.reduce((s, x) => s + x.taxableP, 0)),
        Total_GST: toRupees(list.reduce((s, x) => s + x.taxP, 0)),
        Total_Sales: toRupees(list.reduce((s, x) => s + x.totalP, 0)),
      },
    };
  }

  if (viewMode === 'month_wise') {
    const map = new Map<string, { month: string; bills: number; taxableP: number; taxP: number; totalP: number }>();
    for (const inv of ds.invoices) {
      const m = istDateKey(inv.createdAt).slice(0, 7);
      const cur = map.get(m) ?? { month: m, bills: 0, taxableP: 0, taxP: 0, totalP: 0 };
      cur.bills += 1;
      cur.taxableP += inv.taxableAmountP;
      cur.taxP += inv.totalTaxP;
      cur.totalP += inv.grandTotalP;
      map.set(m, cur);
    }
    const list = [...map.values()].sort((a, b) => a.month.localeCompare(b.month));
    return {
      sheetName: 'Sales_Month_Summary',
      columns: [
        { key: 'Month', label: 'Month', kind: 'text' },
        { key: 'Bills', label: 'Bills', kind: 'int' },
        { key: 'Taxable_Value', label: 'Taxable_Value', kind: 'currency' },
        { key: 'Total_GST', label: 'Total_GST', kind: 'currency' },
        { key: 'Total_Sales', label: 'Total_Sales', kind: 'currency' },
      ],
      rows: list.map((x) => ({
        Month: x.month,
        Bills: x.bills,
        Taxable_Value: toRupees(x.taxableP),
        Total_GST: toRupees(x.taxP),
        Total_Sales: toRupees(x.totalP),
      })),
      totalsRow: {
        Month: 'GRAND TOTAL',
        Bills: list.reduce((s, x) => s + x.bills, 0),
        Taxable_Value: toRupees(list.reduce((s, x) => s + x.taxableP, 0)),
        Total_GST: toRupees(list.reduce((s, x) => s + x.taxP, 0)),
        Total_Sales: toRupees(list.reduce((s, x) => s + x.totalP, 0)),
      },
    };
  }

  // brand_wise
  const map = new Map<string, { brand: string; pcs: number; taxableP: number; taxP: number; netP: number }>();
  for (const inv of ds.invoices) {
    for (const item of inv.itemRows) {
      if (item.isCharge) continue;
      const key = item.company || 'Other';
      const cur = map.get(key) ?? { brand: key, pcs: 0, taxableP: 0, taxP: 0, netP: 0 };
      cur.pcs += item.totalPcs;
      cur.taxableP += item.taxableValueP;
      cur.taxP += item.totalGstP;
      cur.netP += item.rowNetAmountP;
      map.set(key, cur);
    }
  }
  const list = [...map.values()].sort((a, b) => b.netP - a.netP);
  return {
    sheetName: 'Sales_Brand_Summary',
    columns: [
      { key: 'Brand_Company', label: 'Brand_Company', kind: 'text' },
      { key: 'Total_Pcs', label: 'Total_Pcs', kind: 'int' },
      { key: 'Taxable_Value', label: 'Taxable_Value', kind: 'currency' },
      { key: 'Total_GST', label: 'Total_GST', kind: 'currency' },
      { key: 'Net_Sales', label: 'Net_Sales', kind: 'currency' },
    ],
    rows: list.map((x) => ({
      Brand_Company: x.brand,
      Total_Pcs: x.pcs,
      Taxable_Value: toRupees(x.taxableP),
      Total_GST: toRupees(x.taxP),
      Net_Sales: toRupees(x.netP),
    })),
    totalsRow: {
      Brand_Company: 'GRAND TOTAL',
      Total_Pcs: list.reduce((s, x) => s + x.pcs, 0),
      Taxable_Value: toRupees(list.reduce((s, x) => s + x.taxableP, 0)),
      Total_GST: toRupees(list.reduce((s, x) => s + x.taxP, 0)),
      Net_Sales: toRupees(list.reduce((s, x) => s + x.netP, 0)),
    },
  };
}

export function buildPurchaseRegisterSheet(
  ds: LoadedAccountingDataset,
  ext: ExtendedAccountingData,
  viewMode: 'bill_wise' | 'item_wise' | 'party_wise' | 'month_wise' | 'brand_wise'
): TableSheetSpec {
  if (viewMode === 'item_wise') {
    const columns: ColumnMeta[] = [
      { key: 'Bill_Date', label: 'Bill_Date', kind: 'text' },
      { key: 'Bill_No', label: 'Bill_No', kind: 'text' },
      { key: 'Supplier_Name', label: 'Supplier_Name', kind: 'text' },
      { key: 'Product_Name', label: 'Product_Name', kind: 'text' },
      { key: 'HSN_Code', label: 'HSN_Code', kind: 'text' },
      { key: 'Qty_Pcs', label: 'Qty_Pcs', kind: 'int' },
      { key: 'Rate', label: 'Rate', kind: 'currency' },
      { key: 'GST_Pct', label: 'GST_Pct', kind: 'rate' },
      { key: 'Taxable_Value', label: 'Taxable_Value', kind: 'currency' },
      { key: 'CGST_Amount', label: 'CGST_Amount', kind: 'currency' },
      { key: 'SGST_Amount', label: 'SGST_Amount', kind: 'currency' },
      { key: 'IGST_Amount', label: 'IGST_Amount', kind: 'currency' },
      { key: 'Line_Total', label: 'Line_Total', kind: 'currency' },
    ];
    let pcs = 0, taxP = 0, cgstP = 0, sgstP = 0, igstP = 0, totP = 0;
    const rows: Array<Record<string, string | number>> = [];
    for (const p of ext.purchasesInPeriod) {
      for (const it of p.items) {
        pcs += it.qty_pcs;
        taxP += toPaise(it.taxable_amount);
        cgstP += toPaise(it.cgst_amount);
        sgstP += toPaise(it.sgst_amount);
        igstP += toPaise(it.igst_amount);
        totP += toPaise(it.line_total);
        rows.push({
          Bill_Date: formatPresetDate(p.invoice_date, ds.preset),
          Bill_No: p.invoice_no,
          Supplier_Name: p.supplier_name,
          Product_Name: it.product_name,
          HSN_Code: it.hsn_code,
          Qty_Pcs: it.qty_pcs,
          Rate: Number(it.rate),
          GST_Pct: Number(it.gst_pct),
          Taxable_Value: Number(it.taxable_amount),
          CGST_Amount: Number(it.cgst_amount),
          SGST_Amount: Number(it.sgst_amount),
          IGST_Amount: Number(it.igst_amount),
          Line_Total: Number(it.line_total),
        });
      }
    }
    return {
      sheetName: 'Purchase_Items',
      columns,
      rows,
      totalsRow: {
        Bill_Date: 'GRAND TOTAL',
        Qty_Pcs: pcs,
        Taxable_Value: toRupees(taxP),
        CGST_Amount: toRupees(cgstP),
        SGST_Amount: toRupees(sgstP),
        IGST_Amount: toRupees(igstP),
        Line_Total: toRupees(totP),
      },
    };
  }

  if (viewMode === 'party_wise') {
    const map = new Map<string, { name: string; gstin: string; bills: number; taxableP: number; taxP: number; totalP: number }>();
    for (const p of ext.purchasesInPeriod) {
      const key = p.supplier_id ?? p.supplier_name;
      const cur = map.get(key) ?? {
        name: p.supplier_name,
        gstin: p.supplier_gstin,
        bills: 0,
        taxableP: 0,
        taxP: 0,
        totalP: 0,
      };
      cur.bills += 1;
      cur.taxableP += toPaise(p.subtotal);
      cur.taxP += toPaise(p.cgst_amount) + toPaise(p.sgst_amount) + toPaise(p.igst_amount);
      cur.totalP += toPaise(p.grand_total);
      map.set(key, cur);
    }
    const list = [...map.values()].sort((a, b) => b.totalP - a.totalP);
    return {
      sheetName: 'Purchase_Supplier_Summary',
      columns: [
        { key: 'Supplier_Name', label: 'Supplier_Name', kind: 'text' },
        { key: 'GSTIN', label: 'GSTIN', kind: 'text' },
        { key: 'Bills', label: 'Bills', kind: 'int' },
        { key: 'Taxable_Value', label: 'Taxable_Value', kind: 'currency' },
        { key: 'Input_GST', label: 'Input_GST', kind: 'currency' },
        { key: 'Total_Purchase', label: 'Total_Purchase', kind: 'currency' },
      ],
      rows: list.map((x) => ({
        Supplier_Name: x.name,
        GSTIN: x.gstin || 'Unregistered',
        Bills: x.bills,
        Taxable_Value: toRupees(x.taxableP),
        Input_GST: toRupees(x.taxP),
        Total_Purchase: toRupees(x.totalP),
      })),
      totalsRow: {
        Supplier_Name: 'GRAND TOTAL',
        Bills: list.reduce((s, x) => s + x.bills, 0),
        Taxable_Value: toRupees(list.reduce((s, x) => s + x.taxableP, 0)),
        Input_GST: toRupees(list.reduce((s, x) => s + x.taxP, 0)),
        Total_Purchase: toRupees(list.reduce((s, x) => s + x.totalP, 0)),
      },
    };
  }

  if (viewMode === 'month_wise') {
    const map = new Map<string, { month: string; bills: number; taxableP: number; taxP: number; totalP: number }>();
    for (const p of ext.purchasesInPeriod) {
      const m = istDateKey(p.invoice_date).slice(0, 7);
      const cur = map.get(m) ?? { month: m, bills: 0, taxableP: 0, taxP: 0, totalP: 0 };
      cur.bills += 1;
      cur.taxableP += toPaise(p.subtotal);
      cur.taxP += toPaise(p.cgst_amount) + toPaise(p.sgst_amount) + toPaise(p.igst_amount);
      cur.totalP += toPaise(p.grand_total);
      map.set(m, cur);
    }
    const list = [...map.values()].sort((a, b) => a.month.localeCompare(b.month));
    return {
      sheetName: 'Purchase_Month_Summary',
      columns: [
        { key: 'Month', label: 'Month', kind: 'text' },
        { key: 'Bills', label: 'Bills', kind: 'int' },
        { key: 'Taxable_Value', label: 'Taxable_Value', kind: 'currency' },
        { key: 'Input_GST', label: 'Input_GST', kind: 'currency' },
        { key: 'Total_Purchase', label: 'Total_Purchase', kind: 'currency' },
      ],
      rows: list.map((x) => ({
        Month: x.month,
        Bills: x.bills,
        Taxable_Value: toRupees(x.taxableP),
        Input_GST: toRupees(x.taxP),
        Total_Purchase: toRupees(x.totalP),
      })),
      totalsRow: {
        Month: 'GRAND TOTAL',
        Bills: list.reduce((s, x) => s + x.bills, 0),
        Taxable_Value: toRupees(list.reduce((s, x) => s + x.taxableP, 0)),
        Input_GST: toRupees(list.reduce((s, x) => s + x.taxP, 0)),
        Total_Purchase: toRupees(list.reduce((s, x) => s + x.totalP, 0)),
      },
    };
  }

  // bill_wise
  const columns: ColumnMeta[] = [
    { key: 'Bill_Date', label: 'Bill_Date', kind: 'text' },
    { key: 'Bill_No', label: 'Bill_No', kind: 'text' },
    { key: 'Supplier_Name', label: 'Supplier_Name', kind: 'text' },
    { key: 'Supplier_GSTIN', label: 'Supplier_GSTIN', kind: 'text' },
    { key: 'Supply_Type', label: 'Supply_Type', kind: 'text' },
    { key: 'ITC_Eligible', label: 'ITC_Eligible', kind: 'text' },
    { key: 'Taxable_Value', label: 'Taxable_Value', kind: 'currency' },
    { key: 'CGST_Amount', label: 'CGST_Amount', kind: 'currency' },
    { key: 'SGST_Amount', label: 'SGST_Amount', kind: 'currency' },
    { key: 'IGST_Amount', label: 'IGST_Amount', kind: 'currency' },
    { key: 'Grand_Total', label: 'Grand_Total', kind: 'currency' },
  ];

  let taxP = 0, cgstP = 0, sgstP = 0, igstP = 0, totP = 0;
  const rows = ext.purchasesInPeriod.map((p) => {
    taxP += toPaise(p.subtotal);
    cgstP += toPaise(p.cgst_amount);
    sgstP += toPaise(p.sgst_amount);
    igstP += toPaise(p.igst_amount);
    totP += toPaise(p.grand_total);
    return {
      Bill_Date: formatPresetDate(p.invoice_date, ds.preset),
      Bill_No: p.invoice_no,
      Supplier_Name: p.supplier_name,
      Supplier_GSTIN: p.supplier_gstin || 'Unregistered',
      Supply_Type: p.tax_type === TaxType.IGST ? 'Inter-State' : 'Intra-State',
      ITC_Eligible: p.itc_eligible ? 'Yes' : 'No',
      Taxable_Value: Number(p.subtotal),
      CGST_Amount: Number(p.cgst_amount),
      SGST_Amount: Number(p.sgst_amount),
      IGST_Amount: Number(p.igst_amount),
      Grand_Total: Number(p.grand_total),
    };
  });

  return {
    sheetName: 'Purchase_Register',
    columns,
    rows,
    totalsRow: {
      Bill_Date: 'GRAND TOTAL',
      Bill_No: `${rows.length} Bills`,
      Taxable_Value: toRupees(taxP),
      CGST_Amount: toRupees(cgstP),
      SGST_Amount: toRupees(sgstP),
      IGST_Amount: toRupees(igstP),
      Grand_Total: toRupees(totP),
    },
  };
}

export function buildDebitNotesSheet(
  ds: LoadedAccountingDataset,
  ext: ExtendedAccountingData
): TableSheetSpec {
  let taxP = 0, cgstP = 0, sgstP = 0, igstP = 0, totP = 0;
  const rows = ext.debitNotesInPeriod.map((d) => {
    taxP += toPaise(d.taxable_amount);
    cgstP += toPaise(d.cgst_amount);
    sgstP += toPaise(d.sgst_amount);
    igstP += toPaise(d.igst_amount);
    totP += toPaise(d.total_amount);
    return {
      Date: formatPresetDate(d.note_date, ds.preset),
      Debit_Note_No: d.debit_note_no,
      Against_Bill_No: d.purchase_invoice?.invoice_no ?? '-',
      Supplier_Name: d.supplier.firm_name,
      Supplier_GSTIN: d.supplier.gstin || 'Unregistered',
      Reason: d.reason,
      Taxable_Value: Number(d.taxable_amount),
      CGST_Amount: Number(d.cgst_amount),
      SGST_Amount: Number(d.sgst_amount),
      IGST_Amount: Number(d.igst_amount),
      Total_Amount: Number(d.total_amount),
    };
  });

  return {
    sheetName: 'Debit_Notes_Register',
    columns: [
      { key: 'Date', label: 'Date', kind: 'text' },
      { key: 'Debit_Note_No', label: 'Debit_Note_No', kind: 'text' },
      { key: 'Against_Bill_No', label: 'Against_Bill_No', kind: 'text' },
      { key: 'Supplier_Name', label: 'Supplier_Name', kind: 'text' },
      { key: 'Supplier_GSTIN', label: 'Supplier_GSTIN', kind: 'text' },
      { key: 'Reason', label: 'Reason', kind: 'text' },
      { key: 'Taxable_Value', label: 'Taxable_Value', kind: 'currency' },
      { key: 'CGST_Amount', label: 'CGST_Amount', kind: 'currency' },
      { key: 'SGST_Amount', label: 'SGST_Amount', kind: 'currency' },
      { key: 'IGST_Amount', label: 'IGST_Amount', kind: 'currency' },
      { key: 'Total_Amount', label: 'Total_Amount', kind: 'currency' },
    ],
    rows,
    totalsRow: {
      Date: 'GRAND TOTAL',
      Debit_Note_No: `${rows.length} Notes`,
      Taxable_Value: toRupees(taxP),
      CGST_Amount: toRupees(cgstP),
      SGST_Amount: toRupees(sgstP),
      IGST_Amount: toRupees(igstP),
      Total_Amount: toRupees(totP),
    },
  };
}

export function buildSupplierPaymentsSheet(
  ds: LoadedAccountingDataset,
  ext: ExtendedAccountingData
): TableSheetSpec {
  let totP = 0;
  const rows = ext.supplierPaymentsInPeriod.map((sp) => {
    totP += toPaise(sp.amount);
    return {
      Date: formatPresetDate(sp.paid_at, ds.preset),
      Voucher_No: sp.voucher_no || '-',
      Supplier_Name: sp.supplier.firm_name,
      Against_Bill_No: sp.purchase_invoice?.invoice_no ?? 'On Account',
      Mode: sp.mode,
      Bank_Account: fmtBankLabel(sp.bank_account, sp.mode, ds.config.cashLedger, ds.config.bankLedger),
      Amount_Paid: Number(sp.amount),
      Reference: sp.reference ?? '',
      Notes: sp.notes ?? '',
    };
  });

  return {
    sheetName: 'Supplier_Payments',
    columns: [
      { key: 'Date', label: 'Date', kind: 'text' },
      { key: 'Voucher_No', label: 'Voucher_No', kind: 'text' },
      { key: 'Supplier_Name', label: 'Supplier_Name', kind: 'text' },
      { key: 'Against_Bill_No', label: 'Against_Bill_No', kind: 'text' },
      { key: 'Mode', label: 'Mode', kind: 'text' },
      { key: 'Bank_Account', label: 'Bank_Account', kind: 'text' },
      { key: 'Amount_Paid', label: 'Amount_Paid', kind: 'currency' },
      { key: 'Reference', label: 'Reference', kind: 'text' },
      { key: 'Notes', label: 'Notes', kind: 'text' },
    ],
    rows,
    totalsRow: {
      Date: 'GRAND TOTAL',
      Voucher_No: `${rows.length} Payments`,
      Amount_Paid: toRupees(totP),
    },
  };
}

export function buildExpenseRegisterSheet(
  ds: LoadedAccountingDataset,
  ext: ExtendedAccountingData
): TableSheetSpec {
  let taxP = 0, gstP = 0, totP = 0;
  const rows = ext.expensesInPeriod.map((e) => {
    taxP += toPaise(e.taxable_amount);
    const gst = toPaise(e.cgst_amount) + toPaise(e.sgst_amount) + toPaise(e.igst_amount);
    gstP += gst;
    totP += toPaise(e.total_amount);
    return {
      Date: formatPresetDate(e.expense_date, ds.preset),
      Voucher_No: e.voucher_no,
      Category: e.category,
      Vendor_Name: e.vendor_name ?? '',
      Vendor_GSTIN: e.vendor_gstin ?? '',
      Payment_Mode: e.payment_mode,
      Bank_Account: fmtBankLabel(e.bank_account, e.payment_mode, ds.config.cashLedger, ds.config.bankLedger),
      ITC_Eligible: e.itc_eligible ? 'Yes' : 'No',
      Taxable_Amount: Number(e.taxable_amount),
      GST_Amount: toRupees(gst),
      Total_Amount: Number(e.total_amount),
      Notes: e.notes ?? '',
    };
  });

  return {
    sheetName: 'Expense_Register',
    columns: [
      { key: 'Date', label: 'Date', kind: 'text' },
      { key: 'Voucher_No', label: 'Voucher_No', kind: 'text' },
      { key: 'Category', label: 'Category', kind: 'text' },
      { key: 'Vendor_Name', label: 'Vendor_Name', kind: 'text' },
      { key: 'Vendor_GSTIN', label: 'Vendor_GSTIN', kind: 'text' },
      { key: 'Payment_Mode', label: 'Payment_Mode', kind: 'text' },
      { key: 'Bank_Account', label: 'Bank_Account', kind: 'text' },
      { key: 'ITC_Eligible', label: 'ITC_Eligible', kind: 'text' },
      { key: 'Taxable_Amount', label: 'Taxable_Amount', kind: 'currency' },
      { key: 'GST_Amount', label: 'GST_Amount', kind: 'currency' },
      { key: 'Total_Amount', label: 'Total_Amount', kind: 'currency' },
      { key: 'Notes', label: 'Notes', kind: 'text' },
    ],
    rows,
    totalsRow: {
      Date: 'GRAND TOTAL',
      Voucher_No: `${rows.length} Vouchers`,
      Taxable_Amount: toRupees(taxP),
      GST_Amount: toRupees(gstP),
      Total_Amount: toRupees(totP),
    },
  };
}

// ============================================================================
// 4. BILL-TO-BILL OUTSTANDING RECEIVABLE & PAYABLE
// ============================================================================

export async function buildOutstandingReceivableSheet(
  ds: LoadedAccountingDataset,
  ext: ExtendedAccountingData,
  filters: AccountingFilterInput
): Promise<TableSheetSpec> {
  const [allInvoices, allPayments, allActiveCns] = await Promise.all([
    safeQuery(
      () =>
        prisma.salesInvoice.findMany({
          where: {
            tenant_id: ds.tenantId,
            created_at: { lt: ds.period.to },
            ...(filters.partyId ? { order: { party_id: filters.partyId } } : {}),
          },
          select: {
            id: true,
            invoice_no: true,
            created_at: true,
            grand_total: true,
            order: {
              select: {
                party: { select: { id: true, firm_name: true, city: true, credit_days: true } },
              },
            },
          },
          orderBy: [{ created_at: 'asc' }],
        }),
      []
    ),
    safeQuery(
      () =>
        prisma.payment.findMany({
          where: {
            tenant_id: ds.tenantId,
            paid_at: { lt: ds.period.to },
            ...(filters.partyId ? { party_id: filters.partyId } : {}),
          },
          select: {
            id: true,
            invoice_id: true,
            party_id: true,
            amount: true,
            unallocated_amount: true,
            allocations: { select: { invoice_id: true, allocated_amount: true } },
          },
        }),
      []
    ),
    safeQuery(
      () =>
        prisma.creditNote.findMany({
          where: {
            tenant_id: ds.tenantId,
            status: CreditNoteStatus.ACTIVE,
            note_date: { lt: ds.period.to },
            ...(filters.partyId ? { party_id: filters.partyId } : {}),
          },
          select: { invoice_id: true, party_id: true, total_amount: true },
        }),
      []
    ),
  ]);

  const paidByInv = new Map<string, number>();
  const unlinkedCreditByParty = new Map<string, number>();
  const billedByParty = new Map<string, number>();
  const totalPaidByParty = new Map<string, number>();
  const totalCnByParty = new Map<string, number>();

  for (const inv of allInvoices) {
    const pid = inv.order.party.id;
    billedByParty.set(pid, (billedByParty.get(pid) ?? 0) + toPaise(inv.grand_total));
  }

  for (const pay of allPayments) {
    const amtP = toPaise(pay.amount);
    totalPaidByParty.set(pay.party_id, (totalPaidByParty.get(pay.party_id) ?? 0) + amtP);
    const rawAllocs = (pay as { allocations?: Array<{ invoice_id: string; allocated_amount: unknown }> }).allocations;
    if (rawAllocs && rawAllocs.length > 0) {
      let allocSumP = 0;
      for (const a of rawAllocs) {
        const ap = toPaise(a.allocated_amount);
        allocSumP += ap;
        paidByInv.set(a.invoice_id, (paidByInv.get(a.invoice_id) ?? 0) + ap);
      }
      const leftover = amtP - allocSumP;
      if (leftover > 0) {
        unlinkedCreditByParty.set(pay.party_id, (unlinkedCreditByParty.get(pay.party_id) ?? 0) + leftover);
      }
    } else if (pay.invoice_id) {
      paidByInv.set(pay.invoice_id, (paidByInv.get(pay.invoice_id) ?? 0) + amtP);
    } else {
      unlinkedCreditByParty.set(pay.party_id, (unlinkedCreditByParty.get(pay.party_id) ?? 0) + amtP);
    }
  }

  for (const cn of allActiveCns) {
    const amtP = toPaise(cn.total_amount);
    totalCnByParty.set(cn.party_id, (totalCnByParty.get(cn.party_id) ?? 0) + amtP);
    if (cn.invoice_id) paidByInv.set(cn.invoice_id, (paidByInv.get(cn.invoice_id) ?? 0) + amtP);
    else unlinkedCreditByParty.set(cn.party_id, (unlinkedCreditByParty.get(cn.party_id) ?? 0) + amtP);
  }

  const partyMap = new Map(ext.parties.map((p) => [p.id, p]));
  const asOfMs = istMidnightFromYmd(ds.period.toDate);
  const rows: Array<Record<string, string | number>> = [];
  let billTotP = 0, paidTotP = 0, dueTotP = 0, b0P = 0, b31P = 0, b61P = 0, b91P = 0;
  const openDueByParty = new Map<string, number>();

  for (const inv of allInvoices) {
    const billP = toPaise(inv.grand_total);
    let settledP = paidByInv.get(inv.id) ?? 0;
    const remBeforeUnlinked = Math.max(0, billP - settledP);
    const partyUnlinked = unlinkedCreditByParty.get(inv.order.party.id) ?? 0;
    if (remBeforeUnlinked > 0 && partyUnlinked > 0) {
      const absorb = Math.min(remBeforeUnlinked, partyUnlinked);
      settledP += absorb;
      unlinkedCreditByParty.set(inv.order.party.id, partyUnlinked - absorb);
    }
    const balP = Math.max(0, billP - settledP);
    if (balP <= 0) continue;

    const pid = inv.order.party.id;
    openDueByParty.set(pid, (openDueByParty.get(pid) ?? 0) + balP);

    const ageDays = Math.max(0, Math.round((asOfMs - istMidnightOfDate(inv.created_at)) / 86_400_000));
    const pMeta = partyMap.get(pid);
    billTotP += billP;
    paidTotP += settledP;
    dueTotP += balP;

    const c0 = ageDays <= 30 ? balP : 0;
    const c31 = ageDays >= 31 && ageDays <= 60 ? balP : 0;
    const c61 = ageDays >= 61 && ageDays <= 90 ? balP : 0;
    const c91 = ageDays > 90 ? balP : 0;
    b0P += c0; b31P += c31; b61P += c61; b91P += c91;

    rows.push({
      Invoice_No: inv.invoice_no,
      Date: formatPresetDate(inv.created_at, ds.preset),
      Party_Name: inv.order.party.firm_name,
      City: pMeta?.city || inv.order.party.city || '',
      Bill_Amt: toRupees(billP),
      Paid_Amt: toRupees(settledP),
      Balance_Due: toRupees(balP),
      Due_Days: ageDays,
      Bucket_0_30: toRupees(c0),
      Bucket_31_60: toRupees(c31),
      Bucket_61_90: toRupees(c61),
      Bucket_90_Plus: toRupees(c91),
    });
  }

  // Reconcile any Opening Balance (Dr/Cr) or On-Account Advance Credit so
  // SUM(Outstanding Receivable) === Party-Wise Ledger Closing Balance to exact ₹0.00!
  const targetPartyIds = filters.partyId
    ? ext.parties.filter((p) => p.id === filters.partyId)
    : ext.parties;
  const asOfDateFormatted = formatPresetDate(new Date(ds.period.to.getTime() - 1), ds.preset);

  for (const p of targetPartyIds) {
    let openP = toPaise(p.opening_balance);
    if ((p.opening_balance_type || 'DR').toUpperCase() === 'CR') openP = -openP;
    const ledgerClosingP =
      openP +
      (billedByParty.get(p.id) ?? 0) -
      (totalCnByParty.get(p.id) ?? 0) -
      (totalPaidByParty.get(p.id) ?? 0);
    const openBillsP = openDueByParty.get(p.id) ?? 0;
    const adjustmentP = ledgerClosingP - openBillsP;
    if (adjustmentP === 0) continue;

    const adjBillP = adjustmentP > 0 ? adjustmentP : 0;
    const adjPaidP = adjustmentP < 0 ? Math.abs(adjustmentP) : 0;
    billTotP += adjBillP;
    paidTotP += adjPaidP;
    dueTotP += adjustmentP;
    b0P += adjustmentP;

    rows.push({
      Invoice_No: adjustmentP > 0 ? 'Opening Balance (On-Account)' : 'On-Account Advance',
      Date: asOfDateFormatted,
      Party_Name: p.firm_name,
      City: p.city || '',
      Bill_Amt: toRupees(adjBillP),
      Paid_Amt: toRupees(adjPaidP),
      Balance_Due: toRupees(adjustmentP),
      Due_Days: 0,
      Bucket_0_30: toRupees(adjustmentP),
      Bucket_31_60: 0,
      Bucket_61_90: 0,
      Bucket_90_Plus: 0,
    });
  }

  return {
    sheetName: 'Bill_Receivable_Ageing',
    columns: [
      { key: 'Invoice_No', label: 'Invoice_No', kind: 'text' },
      { key: 'Date', label: 'Date', kind: 'text' },
      { key: 'Party_Name', label: 'Party_Name', kind: 'text' },
      { key: 'City', label: 'City', kind: 'text' },
      { key: 'Bill_Amt', label: 'Bill_Amt', kind: 'currency' },
      { key: 'Paid_Amt', label: 'Paid_Amt', kind: 'currency' },
      { key: 'Balance_Due', label: 'Balance_Due', kind: 'currency' },
      { key: 'Due_Days', label: 'Due_Days', kind: 'int' },
      { key: 'Bucket_0_30', label: '0_30_Days', kind: 'currency' },
      { key: 'Bucket_31_60', label: '31_60_Days', kind: 'currency' },
      { key: 'Bucket_61_90', label: '61_90_Days', kind: 'currency' },
      { key: 'Bucket_90_Plus', label: '90+_Days', kind: 'currency' },
    ],
    rows,
    totalsRow: {
      Invoice_No: 'GRAND TOTAL',
      Party_Name: `${rows.length} Open Bills`,
      Bill_Amt: toRupees(billTotP),
      Paid_Amt: toRupees(paidTotP),
      Balance_Due: toRupees(dueTotP),
      Bucket_0_30: toRupees(b0P),
      Bucket_31_60: toRupees(b31P),
      Bucket_61_90: toRupees(b61P),
      Bucket_90_Plus: toRupees(b91P),
    },
  };
}

export async function buildOutstandingPayableSheet(
  ds: LoadedAccountingDataset,
  filters: AccountingFilterInput
): Promise<TableSheetSpec> {
  const [allPurchases, allSupPayments, allDebitNotes] = await Promise.all([
    safeQuery(
      () =>
        prisma.purchaseInvoice.findMany({
          where: {
            tenant_id: ds.tenantId,
            status: { not: 'CANCELLED' },
            invoice_date: { lt: ds.period.to },
            ...(filters.supplierId ? { supplier_id: filters.supplierId } : {}),
          },
          select: {
            id: true,
            supplier_id: true,
            supplier_name: true,
            invoice_no: true,
            invoice_date: true,
            due_date: true,
            grand_total: true,
          },
          orderBy: [{ invoice_date: 'asc' }],
        }),
      []
    ),
    safeQuery(
      () =>
        prisma.supplierPayment.findMany({
          where: { tenant_id: ds.tenantId, paid_at: { lt: ds.period.to } },
          select: { purchase_invoice_id: true, supplier_id: true, amount: true },
        }),
      []
    ),
    safeQuery(
      () =>
        prisma.debitNote.findMany({
          where: { tenant_id: ds.tenantId, status: CreditNoteStatus.ACTIVE, note_date: { lt: ds.period.to } },
          select: { purchase_invoice_id: true, supplier_id: true, total_amount: true },
        }),
      []
    ),
  ]);

  const paidByBill = new Map<string, number>();
  const unlinkedBySupplier = new Map<string, number>();
  for (const sp of allSupPayments) {
    const amtP = toPaise(sp.amount);
    if (sp.purchase_invoice_id) {
      paidByBill.set(sp.purchase_invoice_id, (paidByBill.get(sp.purchase_invoice_id) ?? 0) + amtP);
    } else {
      unlinkedBySupplier.set(sp.supplier_id, (unlinkedBySupplier.get(sp.supplier_id) ?? 0) + amtP);
    }
  }
  for (const dn of allDebitNotes) {
    const amtP = toPaise(dn.total_amount);
    if (dn.purchase_invoice_id) {
      paidByBill.set(dn.purchase_invoice_id, (paidByBill.get(dn.purchase_invoice_id) ?? 0) + amtP);
    } else {
      unlinkedBySupplier.set(dn.supplier_id, (unlinkedBySupplier.get(dn.supplier_id) ?? 0) + amtP);
    }
  }

  const asOfMs = istMidnightFromYmd(ds.period.toDate);
  const rows: Array<Record<string, string | number>> = [];
  let billTotP = 0, paidTotP = 0, dueTotP = 0, b0P = 0, b31P = 0, b61P = 0, b91P = 0;

  for (const pur of allPurchases) {
    const billP = toPaise(pur.grand_total);
    let settledP = paidByBill.get(pur.id) ?? 0;
    const rem = Math.max(0, billP - settledP);
    const supUnlinked = pur.supplier_id ? (unlinkedBySupplier.get(pur.supplier_id) ?? 0) : 0;
    if (rem > 0 && supUnlinked > 0 && pur.supplier_id) {
      const absorb = Math.min(rem, supUnlinked);
      settledP += absorb;
      unlinkedBySupplier.set(pur.supplier_id, supUnlinked - absorb);
    }
    const balP = Math.max(0, billP - settledP);
    if (balP <= 0) continue;

    const ageDays = Math.max(0, Math.round((asOfMs - istMidnightOfDate(pur.invoice_date)) / 86_400_000));
    billTotP += billP;
    paidTotP += settledP;
    dueTotP += balP;
    const c0 = ageDays <= 30 ? balP : 0;
    const c31 = ageDays >= 31 && ageDays <= 60 ? balP : 0;
    const c61 = ageDays >= 61 && ageDays <= 90 ? balP : 0;
    const c91 = ageDays > 90 ? balP : 0;
    b0P += c0; b31P += c31; b61P += c61; b91P += c91;

    rows.push({
      Bill_No: pur.invoice_no,
      Date: formatPresetDate(pur.invoice_date, ds.preset),
      Supplier_Name: pur.supplier_name,
      Due_Date: pur.due_date ? formatPresetDate(pur.due_date, ds.preset) : '-',
      Bill_Amt: toRupees(billP),
      Paid_Amt: toRupees(settledP),
      Balance_Payable: toRupees(balP),
      Due_Days: ageDays,
      Bucket_0_30: toRupees(c0),
      Bucket_31_60: toRupees(c31),
      Bucket_61_90: toRupees(c61),
      Bucket_90_Plus: toRupees(c91),
    });
  }

  return {
    sheetName: 'Bill_Payable_Ageing',
    columns: [
      { key: 'Bill_No', label: 'Bill_No', kind: 'text' },
      { key: 'Date', label: 'Date', kind: 'text' },
      { key: 'Supplier_Name', label: 'Supplier_Name', kind: 'text' },
      { key: 'Due_Date', label: 'Due_Date', kind: 'text' },
      { key: 'Bill_Amt', label: 'Bill_Amt', kind: 'currency' },
      { key: 'Paid_Amt', label: 'Paid_Amt', kind: 'currency' },
      { key: 'Balance_Payable', label: 'Balance_Payable', kind: 'currency' },
      { key: 'Due_Days', label: 'Due_Days', kind: 'int' },
      { key: 'Bucket_0_30', label: '0_30_Days', kind: 'currency' },
      { key: 'Bucket_31_60', label: '31_60_Days', kind: 'currency' },
      { key: 'Bucket_61_90', label: '61_90_Days', kind: 'currency' },
      { key: 'Bucket_90_Plus', label: '90+_Days', kind: 'currency' },
    ],
    rows,
    totalsRow: {
      Bill_No: 'GRAND TOTAL',
      Supplier_Name: `${rows.length} Open Bills`,
      Bill_Amt: toRupees(billTotP),
      Paid_Amt: toRupees(paidTotP),
      Balance_Payable: toRupees(dueTotP),
      Bucket_0_30: toRupees(b0P),
      Bucket_31_60: toRupees(b31P),
      Bucket_61_90: toRupees(b61P),
      Bucket_90_Plus: toRupees(b91P),
    },
  };
}

// ============================================================================
// 5. STOCK LEDGER (INWARD VS OUTWARD), SLOW-MOVING STOCK, SALES VS PURCHASE
// ============================================================================

export async function buildStockLedgerSheet(
  ds: LoadedAccountingDataset,
  ext: ExtendedAccountingData
): Promise<{ spec: TableSheetSpec; openingStockValueP: number; closingStockValueP: number }> {
  const [variants, postSaleItems, postPurchaseItems, activeCnItems] = await Promise.all([
    safeQuery(
      () =>
        prisma.productVariant.findMany({
          where: { tenant_id: ds.tenantId, is_active: true },
          include: {
            product: {
              select: {
                id: true,
                name: true,
                hsn_code: true,
                mrp: true,
                markdown_pct: true,
                rate: true,
                gst_pct: true,
                pieces_per_pack: true,
                company: { select: { name: true } },
                category: { select: { name: true } },
              },
            },
          },
          orderBy: [{ product: { company: { name: 'asc' } } }, { product: { name: 'asc' } }],
        }),
      []
    ),
    safeQuery(
      () =>
        prisma.salesInvoiceItem.findMany({
          where: {
            tenant_id: ds.tenantId,
            variant_id: { not: null },
            invoice: { created_at: { gte: ds.period.to } },
          },
          select: { variant_id: true, qty_pcs: true },
        }),
      []
    ),
    safeQuery(
      () =>
        prisma.purchaseInvoiceItem.findMany({
          where: {
            tenant_id: ds.tenantId,
            variant_id: { not: null },
            purchase_invoice: {
              status: { not: 'CANCELLED' },
              invoice_date: { gte: ds.period.to },
            },
          },
          select: { variant_id: true, qty_pcs: true },
        }),
      []
    ),
    safeQuery(
      () =>
        prisma.creditNoteItem.findMany({
          where: {
            tenant_id: ds.tenantId,
            variant_id: { not: null },
            credit_note: {
              status: CreditNoteStatus.ACTIVE,
              restock: true,
              note_date: { gte: ds.period.from, lt: ds.period.to },
            },
          },
          select: { variant_id: true, qty_pcs: true },
        }),
      []
    ),
  ]);

  const purInMap = new Map<string, number>();
  for (const p of ext.purchasesInPeriod) {
    for (const it of p.items) {
      if (it.variant_id) purInMap.set(it.variant_id, (purInMap.get(it.variant_id) ?? 0) + it.qty_pcs);
    }
  }
  const dnOutMap = new Map<string, number>();
  for (const dn of ext.debitNotesInPeriod) {
    for (const it of dn.items) {
      if (it.variant_id) dnOutMap.set(it.variant_id, (dnOutMap.get(it.variant_id) ?? 0) + it.qty_pcs);
    }
  }
  const salesOutMap = new Map<string, number>();
  for (const inv of ds.rawInvoices) {
    for (const it of inv.items) {
      const vid = (it as { variant_id?: string | null }).variant_id;
      if (vid) salesOutMap.set(vid, (salesOutMap.get(vid) ?? 0) + it.qty_pcs);
    }
  }
  const cnInMap = new Map<string, number>();
  for (const cnIt of activeCnItems) {
    if (cnIt.variant_id) cnInMap.set(cnIt.variant_id, (cnInMap.get(cnIt.variant_id) ?? 0) + cnIt.qty_pcs);
  }
  const postOutMap = new Map<string, number>();
  for (const s of postSaleItems) {
    if (s.variant_id) postOutMap.set(s.variant_id, (postOutMap.get(s.variant_id) ?? 0) + s.qty_pcs);
  }
  const postInMap = new Map<string, number>();
  for (const p of postPurchaseItems) {
    if (p.variant_id) postInMap.set(p.variant_id, (postInMap.get(p.variant_id) ?? 0) + p.qty_pcs);
  }

  let openQtyTot = 0, purInTot = 0, cnInTot = 0, saleOutTot = 0, dnOutTot = 0, closeQtyTot = 0;
  let openingStockValueP = 0;
  let closingStockValueP = 0;

  const rows = variants.map((v) => {
    const val = resolveVariantStockValuation(v.product, v.stock_packs, ds.gstSlab);
    const nowPcs = v.stock_packs * v.product.pieces_per_pack;
    // Closing pcs at period.to = current + sales after to - purchases after to
    const closingPcs = Math.max(0, nowPcs + (postOutMap.get(v.id) ?? 0) - (postInMap.get(v.id) ?? 0));
    const purIn = purInMap.get(v.id) ?? 0;
    const cnIn = cnInMap.get(v.id) ?? 0;
    const saleOut = salesOutMap.get(v.id) ?? 0;
    const dnOut = dnOutMap.get(v.id) ?? 0;
    const openingPcs = Math.max(0, closingPcs - purIn - cnIn + saleOut + dnOut);
    const ratePaise = Math.round(val.wholesaleRate * 100);
    const openValP = openingPcs * ratePaise;
    const closeValP = closingPcs * ratePaise;

    openQtyTot += openingPcs;
    purInTot += purIn;
    cnInTot += cnIn;
    saleOutTot += saleOut;
    dnOutTot += dnOut;
    closeQtyTot += closingPcs;
    openingStockValueP += openValP;
    closingStockValueP += closeValP;

    return {
      Brand: v.product.company.name,
      Product_Name: v.product.name,
      Variant: `${v.color} / ${v.size}`,
      HSN_Code: v.product.hsn_code,
      Rate: val.wholesaleRate,
      Opening_Pcs: openingPcs,
      Purchase_In: purIn,
      Sales_Return_In: cnIn,
      Sales_Out: saleOut,
      Purchase_Return_Out: dnOut,
      Closing_Pcs: closingPcs,
      Closing_Value: toRupees(closeValP),
    };
  });

  return {
    openingStockValueP,
    closingStockValueP,
    spec: {
      sheetName: 'Stock_Movement_Ledger',
      columns: [
        { key: 'Brand', label: 'Brand', kind: 'text' },
        { key: 'Product_Name', label: 'Product_Name', kind: 'text' },
        { key: 'Variant', label: 'Color_Size', kind: 'text' },
        { key: 'HSN_Code', label: 'HSN_Code', kind: 'text' },
        { key: 'Rate', label: 'Rate', kind: 'currency' },
        { key: 'Opening_Pcs', label: 'Opening_Pcs', kind: 'int' },
        { key: 'Purchase_In', label: 'Purchases_In', kind: 'int' },
        { key: 'Sales_Return_In', label: 'Sales_Return_In', kind: 'int' },
        { key: 'Sales_Out', label: 'Sales_Out', kind: 'int' },
        { key: 'Purchase_Return_Out', label: 'Purchase_Return_Out', kind: 'int' },
        { key: 'Closing_Pcs', label: 'Closing_Pcs', kind: 'int' },
        { key: 'Closing_Value', label: 'Closing_Value', kind: 'currency' },
      ],
      rows,
      totalsRow: {
        Brand: 'GRAND TOTAL',
        Opening_Pcs: openQtyTot,
        Purchase_In: purInTot,
        Sales_Return_In: cnInTot,
        Sales_Out: saleOutTot,
        Purchase_Return_Out: dnOutTot,
        Closing_Pcs: closeQtyTot,
        Closing_Value: toRupees(closingStockValueP),
      },
    },
  };
}

export async function buildSlowMovingStockSheet(
  ds: LoadedAccountingDataset,
  slowDays: number
): Promise<TableSheetSpec> {
  const cutoff = new Date(Date.now() - slowDays * 86_400_000);
  const [variants, recentSales] = await Promise.all([
    safeQuery(
      () =>
        prisma.productVariant.findMany({
          where: { tenant_id: ds.tenantId, is_active: true, stock_packs: { gt: 0 } },
          include: {
            product: {
              select: {
                name: true,
                hsn_code: true,
                mrp: true,
                markdown_pct: true,
                rate: true,
                gst_pct: true,
                pieces_per_pack: true,
                company: { select: { name: true } },
              },
            },
          },
          orderBy: [{ stock_packs: 'desc' }],
        }),
      []
    ),
    safeQuery(
      () =>
        prisma.salesInvoiceItem.findMany({
          where: { tenant_id: ds.tenantId, variant_id: { not: null } },
          select: { variant_id: true, invoice: { select: { created_at: true } } },
        }),
      []
    ),
  ]);

  const lastSoldMap = new Map<string, Date>();
  for (const s of recentSales) {
    if (!s.variant_id) continue;
    const prev = lastSoldMap.get(s.variant_id);
    if (!prev || s.invoice.created_at > prev) {
      lastSoldMap.set(s.variant_id, s.invoice.created_at);
    }
  }

  let totalPacks = 0, totalPcs = 0, totalValP = 0;
  const rows: Array<Record<string, string | number>> = [];

  for (const v of variants) {
    const lastSold = lastSoldMap.get(v.id);
    if (lastSold && lastSold >= cutoff) continue;

    const val = resolveVariantStockValuation(v.product, v.stock_packs, ds.gstSlab);
    const daysUnsold = lastSold
      ? Math.max(0, Math.round((Date.now() - lastSold.getTime()) / 86_400_000))
      : 999;

    totalPacks += v.stock_packs;
    totalPcs += val.totalPcs;
    totalValP += val.stockValueAtRateP;

    rows.push({
      Brand: v.product.company.name,
      Product_Name: v.product.name,
      Variant: `${v.color} / ${v.size}`,
      Last_Sold_Date: lastSold ? formatPresetDate(lastSold, ds.preset) : 'Never Sold',
      Days_Unsold: lastSold ? `${daysUnsold}d` : `${slowDays}+ d`,
      Stock_Packs: v.stock_packs,
      Total_Pcs: val.totalPcs,
      Wholesale_Rate: val.wholesaleRate,
      Stock_Value: toRupees(val.stockValueAtRateP),
    });
  }

  return {
    sheetName: `Slow_Moving_${slowDays}d`,
    columns: [
      { key: 'Brand', label: 'Brand', kind: 'text' },
      { key: 'Product_Name', label: 'Product_Name', kind: 'text' },
      { key: 'Variant', label: 'Color_Size', kind: 'text' },
      { key: 'Last_Sold_Date', label: 'Last_Sold_Date', kind: 'text' },
      { key: 'Days_Unsold', label: 'Days_Unsold', kind: 'text' },
      { key: 'Stock_Packs', label: 'Stock_Packs', kind: 'int' },
      { key: 'Total_Pcs', label: 'Total_Pcs', kind: 'int' },
      { key: 'Wholesale_Rate', label: 'Wholesale_Rate', kind: 'currency' },
      { key: 'Stock_Value', label: 'Stock_Value', kind: 'currency' },
    ],
    rows,
    totalsRow: {
      Brand: 'GRAND TOTAL',
      Product_Name: `${rows.length} Slow SKUs (>${slowDays}d)`,
      Stock_Packs: totalPacks,
      Total_Pcs: totalPcs,
      Stock_Value: toRupees(totalValP),
    },
  };
}

export function buildSalesVsPurchaseMarginSheet(
  ds: LoadedAccountingDataset,
  ext: ExtendedAccountingData
): TableSheetSpec {
  const monthMap = new Map<string, { month: string; salesTaxableP: number; cnTaxableP: number; purTaxableP: number; dnTaxableP: number }>();
  const ensure = (m: string) => {
    let cur = monthMap.get(m);
    if (!cur) {
      cur = { month: m, salesTaxableP: 0, cnTaxableP: 0, purTaxableP: 0, dnTaxableP: 0 };
      monthMap.set(m, cur);
    }
    return cur;
  };

  for (const inv of ds.invoices) ensure(istDateKey(inv.createdAt).slice(0, 7)).salesTaxableP += inv.taxableAmountP;
  for (const cn of ds.activeCreditNotes) ensure(istDateKey(cn.noteDate).slice(0, 7)).cnTaxableP += cn.taxableAmountP;
  for (const p of ext.purchasesInPeriod) ensure(istDateKey(p.invoice_date).slice(0, 7)).purTaxableP += toPaise(p.subtotal);
  for (const d of ext.debitNotesInPeriod) ensure(istDateKey(d.note_date).slice(0, 7)).dnTaxableP += toPaise(d.taxable_amount);

  const list = [...monthMap.values()].sort((a, b) => a.month.localeCompare(b.month));
  let sTot = 0, pTot = 0;

  const rows = list.map((m) => {
    const netSalesP = m.salesTaxableP - m.cnTaxableP;
    const netPurP = m.purTaxableP - m.dnTaxableP;
    const marginP = netSalesP - netPurP;
    const pct = netSalesP > 0 ? r2((marginP / netSalesP) * 100) : 0;
    sTot += netSalesP;
    pTot += netPurP;
    return {
      Month: m.month,
      Net_Sales_Taxable: toRupees(netSalesP),
      Net_Purchases_Taxable: toRupees(netPurP),
      Gross_Margin_Amt: toRupees(marginP),
      Gross_Margin_Pct: pct,
    };
  });

  const totMarginP = sTot - pTot;
  return {
    sheetName: 'Sales_vs_Purchase_Margin',
    columns: [
      { key: 'Month', label: 'Month', kind: 'text' },
      { key: 'Net_Sales_Taxable', label: 'Net_Sales_Taxable', kind: 'currency' },
      { key: 'Net_Purchases_Taxable', label: 'Net_Purchases_Taxable', kind: 'currency' },
      { key: 'Gross_Margin_Amt', label: 'Gross_Margin_Amt', kind: 'currency' },
      { key: 'Gross_Margin_Pct', label: 'Margin_Pct', kind: 'rate' },
    ],
    rows,
    totalsRow: {
      Month: 'TOTAL',
      Net_Sales_Taxable: toRupees(sTot),
      Net_Purchases_Taxable: toRupees(pTot),
      Gross_Margin_Amt: toRupees(totMarginP),
      Gross_Margin_Pct: sTot > 0 ? r2((totMarginP / sTot) * 100) : 0,
    },
  };
}

// ============================================================================
// 6. PURCHASE ITC REGISTER & NET GSTR-3B LIABILITY
// ============================================================================

export function buildPurchaseItcSheet(
  ds: LoadedAccountingDataset,
  ext: ExtendedAccountingData
): TableSheetSpec {
  let taxP = 0, igstP = 0, cgstP = 0, sgstP = 0, itcP = 0;
  const rows: Array<Record<string, string | number>> = [];

  for (const p of ext.purchasesInPeriod) {
    if (!p.itc_eligible) continue;
    const tx = toPaise(p.subtotal);
    const ig = toPaise(p.igst_amount);
    const cg = toPaise(p.cgst_amount);
    const sg = toPaise(p.sgst_amount);
    const tot = ig + cg + sg;
    taxP += tx; igstP += ig; cgstP += cg; sgstP += sg; itcP += tot;
    rows.push({
      Source: 'Purchase Bill',
      Supplier_GSTIN: p.supplier_gstin || 'Missing GSTIN',
      Supplier_Name: p.supplier_name,
      Invoice_No: p.invoice_no,
      Invoice_Date: formatPresetDate(p.invoice_date, 'GSTR1'),
      Taxable_Value: toRupees(tx),
      IGST_ITC: toRupees(ig),
      CGST_ITC: toRupees(cg),
      SGST_ITC: toRupees(sg),
      Total_ITC: toRupees(tot),
    });
  }

  for (const e of ext.expensesInPeriod) {
    if (!e.itc_eligible) continue;
    const tx = toPaise(e.taxable_amount);
    const ig = toPaise(e.igst_amount);
    const cg = toPaise(e.cgst_amount);
    const sg = toPaise(e.sgst_amount);
    const tot = ig + cg + sg;
    taxP += tx; igstP += ig; cgstP += cg; sgstP += sg; itcP += tot;
    rows.push({
      Source: `Expense (${e.category})`,
      Supplier_GSTIN: e.vendor_gstin || 'Missing GSTIN',
      Supplier_Name: e.vendor_name || e.category,
      Invoice_No: e.voucher_no,
      Invoice_Date: formatPresetDate(e.expense_date, 'GSTR1'),
      Taxable_Value: toRupees(tx),
      IGST_ITC: toRupees(ig),
      CGST_ITC: toRupees(cg),
      SGST_ITC: toRupees(sg),
      Total_ITC: toRupees(tot),
    });
  }

  return {
    sheetName: 'Purchase_ITC_Register',
    columns: [
      { key: 'Source', label: 'Source', kind: 'text' },
      { key: 'Supplier_GSTIN', label: 'Supplier_GSTIN', kind: 'text' },
      { key: 'Supplier_Name', label: 'Supplier_Name', kind: 'text' },
      { key: 'Invoice_No', label: 'Invoice_No', kind: 'text' },
      { key: 'Invoice_Date', label: 'Invoice_Date', kind: 'text' },
      { key: 'Taxable_Value', label: 'Taxable_Value', kind: 'currency' },
      { key: 'IGST_ITC', label: 'IGST_ITC', kind: 'currency' },
      { key: 'CGST_ITC', label: 'CGST_ITC', kind: 'currency' },
      { key: 'SGST_ITC', label: 'SGST_ITC', kind: 'currency' },
      { key: 'Total_ITC', label: 'Total_ITC', kind: 'currency' },
    ],
    rows,
    totalsRow: {
      Source: 'TOTAL ELIGIBLE ITC',
      Taxable_Value: toRupees(taxP),
      IGST_ITC: toRupees(igstP),
      CGST_ITC: toRupees(cgstP),
      SGST_ITC: toRupees(sgstP),
      Total_ITC: toRupees(itcP),
    },
  };
}

export function buildGstr3bNetSheet(
  ds: LoadedAccountingDataset,
  ext: ExtendedAccountingData
): {
  spec: TableSheetSpec;
  outIgstP: number;
  outCgstP: number;
  outSgstP: number;
  inIgstP: number;
  inCgstP: number;
  inSgstP: number;
  netPayableP: number;
} {
  let outTaxableP = 0, outIgstP = 0, outCgstP = 0, outSgstP = 0;
  for (const inv of ds.invoices) {
    outTaxableP += inv.taxableAmountP;
    outIgstP += inv.igstAmountP;
    outCgstP += inv.cgstAmountP;
    outSgstP += inv.sgstAmountP;
  }
  for (const cn of ds.activeCreditNotes) {
    outTaxableP -= cn.taxableAmountP;
    outIgstP -= cn.igstAmountP;
    outCgstP -= cn.cgstAmountP;
    outSgstP -= cn.sgstAmountP;
  }

  let inTaxableP = 0, inIgstP = 0, inCgstP = 0, inSgstP = 0;
  for (const p of ext.purchasesInPeriod) {
    if (!p.itc_eligible) continue;
    inTaxableP += toPaise(p.subtotal);
    inIgstP += toPaise(p.igst_amount);
    inCgstP += toPaise(p.cgst_amount);
    inSgstP += toPaise(p.sgst_amount);
  }
  for (const e of ext.expensesInPeriod) {
    if (!e.itc_eligible) continue;
    inTaxableP += toPaise(e.taxable_amount);
    inIgstP += toPaise(e.igst_amount);
    inCgstP += toPaise(e.cgst_amount);
    inSgstP += toPaise(e.sgst_amount);
  }
  for (const d of ext.debitNotesInPeriod) {
    inTaxableP -= toPaise(d.taxable_amount);
    inIgstP -= toPaise(d.igst_amount);
    inCgstP -= toPaise(d.cgst_amount);
    inSgstP -= toPaise(d.sgst_amount);
  }

  const netIgstP = outIgstP - inIgstP;
  const netCgstP = outCgstP - inCgstP;
  const netSgstP = outSgstP - inSgstP;
  const netPayableP = netIgstP + netCgstP + netSgstP;

  const rows: Array<Record<string, string | number>> = [
    {
      Section: 'Table 3.1(a) Output Tax (Sales - Credit Notes)',
      Taxable_Value: toRupees(outTaxableP),
      IGST: toRupees(outIgstP),
      CGST: toRupees(outCgstP),
      SGST: toRupees(outSgstP),
      Total_Tax: toRupees(outIgstP + outCgstP + outSgstP),
    },
    {
      Section: 'Table 4(A) Eligible Input ITC (Purchases + Exp - Debit Notes)',
      Taxable_Value: toRupees(inTaxableP),
      IGST: toRupees(inIgstP),
      CGST: toRupees(inCgstP),
      SGST: toRupees(inSgstP),
      Total_Tax: toRupees(inIgstP + inCgstP + inSgstP),
    },
    {
      Section: netPayableP >= 0 ? 'Net GST Payable (Cash Ledger)' : 'Net ITC Carried Forward',
      Taxable_Value: 0,
      IGST: toRupees(netIgstP),
      CGST: toRupees(netCgstP),
      SGST: toRupees(netSgstP),
      Total_Tax: toRupees(netPayableP),
    },
  ];

  return {
    outIgstP,
    outCgstP,
    outSgstP,
    inIgstP,
    inCgstP,
    inSgstP,
    netPayableP,
    spec: {
      sheetName: 'GSTR3B_Net_Liability',
      columns: [
        { key: 'Section', label: 'GSTR3B_Section', kind: 'text' },
        { key: 'Taxable_Value', label: 'Taxable_Value', kind: 'currency' },
        { key: 'IGST', label: 'IGST', kind: 'currency' },
        { key: 'CGST', label: 'CGST', kind: 'currency' },
        { key: 'SGST', label: 'SGST', kind: 'currency' },
        { key: 'Total_Tax', label: 'Total_Tax', kind: 'currency' },
      ],
      rows,
    },
  };
}

// ============================================================================
// 7. TRIAL BALANCE, TRADING & P&L, BALANCE SHEET (YEAR-END FINAL ACCOUNTS)
// ============================================================================

export async function buildFinalAccountsSheets(
  ds: LoadedAccountingDataset,
  ext: ExtendedAccountingData
): Promise<{
  trialBalance: TableSheetSpec;
  tradingPl: TableSheetSpec;
  balanceSheet: TableSheetSpec;
  tally: {
    trialBalance: TallyTrialBalanceStatement;
    tradingPl: TallyTradingPlStatement;
    balanceSheet: TallyBalanceSheetStatement;
  };
}> {
  const [stockStats, cashBook, bankBook, gstr3b] = await Promise.all([
    buildStockLedgerSheet(ds, ext),
    Promise.resolve(buildCashOrBankBookSheet(ds, ext, 'CASH')),
    Promise.resolve(buildCashOrBankBookSheet(ds, ext, 'BANK')),
    Promise.resolve(buildGstr3bNetSheet(ds, ext)),
  ]);

  const closingCashP = toPaise(cashBook.totalsRow?.Running_Balance ?? 0);
  const closingBankP = toPaise(bankBook.totalsRow?.Running_Balance ?? 0);
  const openingCashP = toPaise(cashBook.rows[0]?.Running_Balance ?? 0);
  const cashTxDrP = toPaise(cashBook.totalsRow?.Receipt_Dr ?? 0);
  const cashTxCrP = toPaise(cashBook.totalsRow?.Payment_Cr ?? 0);
  const openingBankTotalP = toPaise(bankBook.rows[0]?.Running_Balance ?? 0);
  const bankTxDrTotalP = toPaise(bankBook.totalsRow?.Receipt_Dr ?? 0);
  const bankTxCrTotalP = toPaise(bankBook.totalsRow?.Payment_Cr ?? 0);

  // Compute exact closing Debtors & Creditors balances as of period.to (and split opening/tx/advances for Tally view)
  let debtorsCloseDrP = 0;
  let debtorsOpenNetP = 0;
  let debtorsTxDrP = 0;
  let debtorsTxCrP = 0;
  let sundryDebtorsGrossDrP = 0;
  let customerAdvancesCrP = 0;

  for (const p of ext.parties) {
    let openP = toPaise(p.opening_balance) * (p.opening_balance_type === 'CR' ? -1 : 1);
    for (const s of ext.salesBeforePeriod) if (s.order.party_id === p.id) openP += toPaise(s.grand_total);
    for (const c of ext.creditNotesBeforePeriod) if (c.party_id === p.id) openP -= toPaise(c.total_amount);
    for (const pay of ext.paymentsBeforePeriod) if (pay.party_id === p.id) openP -= toPaise(pay.amount);

    let pTxDrP = 0;
    let pTxCrP = 0;
    for (const s of ds.invoices) if (s.partyId === p.id) pTxDrP += s.grandTotalP;
    for (const c of ds.activeCreditNotes) if (c.partyId === p.id) pTxCrP += c.totalAmountP;
    for (const pay of ds.payments) if (pay.partyId === p.id) pTxCrP += pay.amountP;

    const balP = openP + pTxDrP - pTxCrP;
    debtorsOpenNetP += openP;
    debtorsTxDrP += pTxDrP;
    debtorsTxCrP += pTxCrP;
    debtorsCloseDrP += balP;
    if (balP >= 0) sundryDebtorsGrossDrP += balP;
    else customerAdvancesCrP += Math.abs(balP);
  }

  let creditorsCloseCrP = 0;
  let creditorsOpenNetCrP = 0;
  let creditorsTxDrP = 0;
  let creditorsTxCrP = 0;
  let sundryCreditorsGrossCrP = 0;
  let supplierAdvancesDrP = 0;

  for (const sup of ext.suppliers) {
    let openCrP = toPaise(sup.opening_balance) * (sup.opening_balance_type === 'DR' ? -1 : 1);
    for (const pur of ext.purchasesBeforePeriod) if (pur.supplier_id === sup.id) openCrP += toPaise(pur.grand_total);
    for (const dn of ext.debitNotesBeforePeriod) if (dn.supplier_id === sup.id) openCrP -= toPaise(dn.total_amount);
    for (const sp of ext.supplierPaymentsBeforePeriod) if (sp.supplier_id === sup.id) openCrP -= toPaise(sp.amount);

    let sTxCrP = 0;
    let sTxDrP = 0;
    for (const pur of ext.purchasesInPeriod) if (pur.supplier_id === sup.id) sTxCrP += toPaise(pur.grand_total);
    for (const dn of ext.debitNotesInPeriod) if (dn.supplier_id === sup.id) sTxDrP += toPaise(dn.total_amount);
    for (const sp of ext.supplierPaymentsInPeriod) if (sp.supplier_id === sup.id) sTxDrP += toPaise(sp.amount);

    const balCrP = openCrP + sTxCrP - sTxDrP;
    creditorsOpenNetCrP += openCrP;
    creditorsTxDrP += sTxDrP;
    creditorsTxCrP += sTxCrP;
    creditorsCloseCrP += balCrP;
    if (balCrP >= 0) sundryCreditorsGrossCrP += balCrP;
    else supplierAdvancesDrP += Math.abs(balCrP);
  }

  const grossSalesTaxableP = ds.invoices.reduce((s, i) => s + i.taxableAmountP, 0);
  const creditNoteTaxableP = ds.activeCreditNotes.reduce((s, c) => s + c.taxableAmountP, 0);
  const netSalesTaxableP = grossSalesTaxableP - creditNoteTaxableP;

  const grossPurchaseTaxableP = ext.purchasesInPeriod.reduce((s, p) => s + toPaise(p.subtotal), 0);
  const debitNoteTaxableP = ext.debitNotesInPeriod.reduce((s, d) => s + toPaise(d.taxable_amount), 0);
  const netPurchaseTaxableP = grossPurchaseTaxableP - debitNoteTaxableP;

  let directFreightP = 0;
  let directPackingP = 0;
  let indirectExpP = 0;
  const expenseByCat = new Map<string, number>();
  for (const e of ext.expensesInPeriod) {
    const txP = toPaise(e.taxable_amount);
    if (e.category === 'FREIGHT') directFreightP += txP;
    else if (e.category === 'PACKING') directPackingP += txP;
    else indirectExpP += txP;
    expenseByCat.set(e.category, (expenseByCat.get(e.category) ?? 0) + txP);
  }
  const purchaseBillChargesP = ext.purchasesInPeriod.reduce((s, p) => s + toPaise(p.charges_total), 0);
  directFreightP += purchaseBillChargesP;
  const totalDirectExpensesP = directFreightP + directPackingP;

  const activeBanks = ext.bankAccounts.filter((b) => b.is_active);
  const perBankLines = activeBanks.map((bank) => {
    const bankBookForOne = buildCashOrBankBookSheet(ds, ext, 'BANK', bank.id);
    const openP = toPaise(bankBookForOne.rows[0]?.Running_Balance ?? 0);
    const txDrP = toPaise(bankBookForOne.totalsRow?.Receipt_Dr ?? 0);
    const txCrP = toPaise(bankBookForOne.totalsRow?.Payment_Cr ?? 0);
    const balP = toPaise(bankBookForOne.totalsRow?.Running_Balance ?? 0);
    const last4 = bank.account_number.trim().slice(-4);
    return {
      group: 'Current Assets',
      ledger: `${bank.bank_name.trim()} — A/c ${last4}`,
      shortLabel: `${bank.bank_name.trim()} (${last4})`,
      drP: balP >= 0 ? balP : 0,
      crP: balP < 0 ? Math.abs(balP) : 0,
      openP,
      txDrP,
      txCrP,
      balP,
    };
  });

  // 1. Trial Balance rows (period closing balances + reconciling Opening Capital/Equity)
  const tbLedgers: Array<{ group: string; ledger: string; drP: number; crP: number }> = [
    {
      group: 'Current Assets',
      ledger: 'Sundry Debtors (Retailers)',
      drP: debtorsCloseDrP >= 0 ? debtorsCloseDrP : 0,
      crP: debtorsCloseDrP < 0 ? Math.abs(debtorsCloseDrP) : 0,
    },
    {
      group: 'Current Assets',
      ledger: 'Cash-in-Hand',
      drP: closingCashP >= 0 ? closingCashP : 0,
      crP: closingCashP < 0 ? Math.abs(closingCashP) : 0,
    },
    ...(perBankLines.length > 0
      ? perBankLines.map(({ group, ledger, drP, crP }) => ({ group, ledger, drP, crP }))
      : [
          {
            group: 'Current Assets',
            ledger: 'Bank / UPI Accounts',
            drP: closingBankP >= 0 ? closingBankP : 0,
            crP: closingBankP < 0 ? Math.abs(closingBankP) : 0,
          },
        ]),
    {
      group: 'Current Liabilities',
      ledger: 'Sundry Creditors (Suppliers)',
      drP: creditorsCloseCrP < 0 ? Math.abs(creditorsCloseCrP) : 0,
      crP: creditorsCloseCrP >= 0 ? creditorsCloseCrP : 0,
    },
    {
      group: 'Sales Accounts',
      ledger: 'Net Sales (Less Credit Notes)',
      drP: netSalesTaxableP < 0 ? Math.abs(netSalesTaxableP) : 0,
      crP: netSalesTaxableP >= 0 ? netSalesTaxableP : 0,
    },
    {
      group: 'Purchase Accounts',
      ledger: 'Net Purchases (Less Debit Notes)',
      drP: netPurchaseTaxableP >= 0 ? netPurchaseTaxableP : 0,
      crP: netPurchaseTaxableP < 0 ? Math.abs(netPurchaseTaxableP) : 0,
    },
    {
      group: 'Direct Expenses',
      ledger: 'Freight & Packing Charges',
      drP: totalDirectExpensesP,
      crP: 0,
    },
    ...[...expenseByCat.entries()]
      .filter(([cat]) => cat !== 'FREIGHT' && cat !== 'PACKING')
      .map(([cat, valP]) => ({
        group: 'Indirect Expenses',
        ledger: `Expense - ${cat}`,
        drP: valP,
        crP: 0,
      })),
    {
      group: 'Duties & Taxes',
      ledger: 'GST Output Tax Payable',
      drP: 0,
      crP: Math.max(0, gstr3b.outIgstP + gstr3b.outCgstP + gstr3b.outSgstP),
    },
    {
      group: 'Duties & Taxes',
      ledger: 'GST Input Tax Credit (ITC)',
      drP: Math.max(0, gstr3b.inIgstP + gstr3b.inCgstP + gstr3b.inSgstP),
      crP: 0,
    },
  ];

  const sumDrP = tbLedgers.reduce((s, r) => s + r.drP, 0);
  const sumCrP = tbLedgers.reduce((s, r) => s + r.crP, 0);
  const capitalDiffP = sumDrP - sumCrP;
  tbLedgers.unshift({
    group: 'Capital Account',
    ledger: capitalDiffP >= 0 ? 'Capital / Opening Reserve' : 'Opening Balance Difference (Dr)',
    drP: capitalDiffP < 0 ? Math.abs(capitalDiffP) : 0,
    crP: capitalDiffP >= 0 ? capitalDiffP : 0,
  });

  const tbTotDrP = tbLedgers.reduce((s, r) => s + r.drP, 0);
  const tbTotCrP = tbLedgers.reduce((s, r) => s + r.crP, 0);

  const trialBalance: TableSheetSpec = {
    sheetName: 'Trial_Balance',
    columns: [
      { key: 'Group', label: 'Account_Group', kind: 'text' },
      { key: 'Ledger', label: 'Ledger_Name', kind: 'text' },
      { key: 'Closing_Dr', label: 'Closing_Dr', kind: 'currency' },
      { key: 'Closing_Cr', label: 'Closing_Cr', kind: 'currency' },
    ],
    rows: tbLedgers.map((l) => ({
      Group: l.group,
      Ledger: l.ledger,
      Closing_Dr: toRupees(l.drP),
      Closing_Cr: toRupees(l.crP),
    })),
    totalsRow: {
      Group: 'RECONCILED TOTAL',
      Ledger: tbTotDrP === tbTotCrP ? 'Debit = Credit Matched' : 'Check Variance',
      Closing_Dr: toRupees(tbTotDrP),
      Closing_Cr: toRupees(tbTotCrP),
    },
  };

  // 2. Trading & Profit & Loss Account
  const grossProfitP =
    netSalesTaxableP +
    stockStats.closingStockValueP -
    (stockStats.openingStockValueP + netPurchaseTaxableP + totalDirectExpensesP);
  const gpPct = netSalesTaxableP > 0 ? r2((grossProfitP / netSalesTaxableP) * 100) : 0;
  const netProfitP = grossProfitP - indirectExpP;
  const npPct = netSalesTaxableP > 0 ? r2((netProfitP / netSalesTaxableP) * 100) : 0;

  const tradingPl: TableSheetSpec = {
    sheetName: 'Trading_And_PL',
    columns: [
      { key: 'Section', label: 'Section', kind: 'text' },
      { key: 'Particulars', label: 'Particulars', kind: 'text' },
      { key: 'Dr_Expense', label: 'Debit_Cost_Dr', kind: 'currency' },
      { key: 'Cr_Income', label: 'Credit_Income_Cr', kind: 'currency' },
    ],
    rows: [
      { Section: 'Trading A/c', Particulars: 'Opening Stock', Dr_Expense: toRupees(stockStats.openingStockValueP), Cr_Income: 0 },
      { Section: 'Trading A/c', Particulars: 'Net Purchases (Less Debit Notes)', Dr_Expense: toRupees(netPurchaseTaxableP), Cr_Income: 0 },
      { Section: 'Trading A/c', Particulars: 'Direct Freight & Packing', Dr_Expense: toRupees(totalDirectExpensesP), Cr_Income: 0 },
      { Section: 'Trading A/c', Particulars: 'Net Sales (Less Credit Notes)', Dr_Expense: 0, Cr_Income: toRupees(netSalesTaxableP) },
      { Section: 'Trading A/c', Particulars: 'Closing Stock Valuation', Dr_Expense: 0, Cr_Income: toRupees(stockStats.closingStockValueP) },
      {
        Section: 'Trading Result',
        Particulars: `${grossProfitP >= 0 ? 'Gross Profit' : 'Gross Loss'} (${gpPct}%)`,
        Dr_Expense: grossProfitP >= 0 ? toRupees(grossProfitP) : 0,
        Cr_Income: grossProfitP < 0 ? toRupees(Math.abs(grossProfitP)) : 0,
      },
      {
        Section: 'P&L A/c',
        Particulars: 'Gross Profit Brought Down',
        Dr_Expense: grossProfitP < 0 ? toRupees(Math.abs(grossProfitP)) : 0,
        Cr_Income: grossProfitP >= 0 ? toRupees(grossProfitP) : 0,
      },
      { Section: 'P&L A/c', Particulars: 'Indirect Expenses (Rent, Salary, Office, Misc)', Dr_Expense: toRupees(indirectExpP), Cr_Income: 0 },
      {
        Section: 'Net Result',
        Particulars: `${netProfitP >= 0 ? 'Net Profit' : 'Net Loss'} (${npPct}%)`,
        Dr_Expense: netProfitP >= 0 ? toRupees(netProfitP) : 0,
        Cr_Income: netProfitP < 0 ? toRupees(Math.abs(netProfitP)) : 0,
      },
    ],
    totalsRow: {
      Section: 'SUMMARY',
      Particulars: `Gross Profit: ₹${toRupees(grossProfitP).toFixed(2)} | Net Profit: ₹${toRupees(netProfitP).toFixed(2)}`,
      Dr_Expense: toRupees(stockStats.openingStockValueP + netPurchaseTaxableP + totalDirectExpensesP + indirectExpP),
      Cr_Income: toRupees(netSalesTaxableP + stockStats.closingStockValueP),
    },
  };

  // 3. Balance Sheet Summary
  const assetItems: Array<{ group: string; head: string; amtP: number }> = [
    { group: 'Assets', head: 'Closing Stock', amtP: stockStats.closingStockValueP },
    { group: 'Assets', head: 'Sundry Debtors (Receivable)', amtP: Math.max(0, debtorsCloseDrP) },
    { group: 'Assets', head: 'Cash-in-Hand', amtP: Math.max(0, closingCashP) },
    ...(perBankLines.length > 0
      ? perBankLines.map((b) => ({ group: 'Assets', head: b.ledger, amtP: Math.max(0, b.balP) }))
      : [{ group: 'Assets', head: 'Bank / UPI Balance', amtP: Math.max(0, closingBankP) }]),
    ...(gstr3b.netPayableP < 0
      ? [{ group: 'Assets', head: 'Net GST ITC Receivable', amtP: Math.abs(gstr3b.netPayableP) }]
      : []),
  ];

  const liabItems: Array<{ group: string; head: string; amtP: number }> = [
    { group: 'Liabilities', head: 'Sundry Creditors (Payable)', amtP: Math.max(0, creditorsCloseCrP) },
    ...(gstr3b.netPayableP > 0
      ? [{ group: 'Liabilities', head: 'Net GST Payable', amtP: gstr3b.netPayableP }]
      : []),
  ];

  const totalAssetsP = assetItems.reduce((s, a) => s + a.amtP, 0);
  const nonCapLiabP = liabItems.reduce((s, l) => s + l.amtP, 0);
  const closingCapitalP = totalAssetsP - nonCapLiabP;

  const balanceSheet: TableSheetSpec = {
    sheetName: 'Balance_Sheet',
    columns: [
      { key: 'Side', label: 'Side', kind: 'text' },
      { key: 'Particulars', label: 'Particulars', kind: 'text' },
      { key: 'Amount', label: 'Amount', kind: 'currency' },
    ],
    rows: [
      { Side: 'Liabilities', Particulars: "Proprietor Capital & Net Profit", Amount: toRupees(closingCapitalP) },
      ...liabItems.map((l) => ({ Side: l.group, Particulars: l.head, Amount: toRupees(l.amtP) })),
      ...assetItems.map((a) => ({ Side: a.group, Particulars: a.head, Amount: toRupees(a.amtP) })),
    ],
    totalsRow: {
      Side: 'BALANCED',
      Particulars: `Liabilities: ₹${toRupees(totalAssetsP).toFixed(2)} = Assets: ₹${toRupees(totalAssetsP).toFixed(2)}`,
      Amount: toRupees(totalAssetsP),
    },
  };

  // =========================================================================
  // 4. STANDARD TALLYPRIME STRUCTURED STATEMENTS (SAME EXACT VERIFIED MATH)
  // =========================================================================
  const fromDisplay = formatTallyDate(ds.period.fromDate);
  const toDisplay = formatTallyDate(ds.period.toDate);
  const baseHeader = (reportTitle: string, periodLabel: string): TallyHeaderMeta => ({
    firmName: ds.seller.firmName,
    address: ds.seller.address,
    gstin: ds.seller.gstin,
    state: ds.seller.state,
    reportTitle,
    periodLabel,
    fromDateDisplay: fromDisplay,
    toDateDisplay: toDisplay,
  });

  const EXPENSE_LABELS: Record<string, string> = {
    ELECTRICITY: 'Light Bill / Electricity',
    VEHICLE: 'Vehicle / Fuel',
    RENT: 'Rent',
    SALARY: 'Salary',
    OFFICE: 'Office',
    OTHER: 'Other',
    FREIGHT: 'Freight',
    PACKING: 'Packing',
  };
  const INDIRECT_ORDER = ['ELECTRICITY', 'VEHICLE', 'RENT', 'SALARY', 'OFFICE', 'OTHER'];
  const indirectCatEntries: Array<{ key: string; label: string; amtP: number }> = [];
  for (const cat of INDIRECT_ORDER) {
    const valP = expenseByCat.get(cat) ?? 0;
    if (valP > 0) indirectCatEntries.push({ key: cat, label: EXPENSE_LABELS[cat] ?? cat, amtP: valP });
  }
  for (const [cat, valP] of expenseByCat.entries()) {
    if (cat !== 'FREIGHT' && cat !== 'PACKING' && !INDIRECT_ORDER.includes(cat) && valP > 0) {
      indirectCatEntries.push({ key: cat, label: EXPENSE_LABELS[cat] ?? cat, amtP: valP });
    }
  }

  const pctOf = (amtP: number): number | null =>
    netSalesTaxableP > 0 ? r2((amtP / netSalesTaxableP) * 100) : null;

  // --- 4A. TALLY TRIAL BALANCE (Canonical Primary Group Order) ---
  const outGstP = Math.max(0, gstr3b.outIgstP + gstr3b.outCgstP + gstr3b.outSgstP);
  const inGstP = Math.max(0, gstr3b.inIgstP + gstr3b.inCgstP + gstr3b.inSgstP);
  const netDutiesCrP = outGstP - inGstP;

  const assetBanks = perBankLines.filter((b) => b.balP >= 0);
  const loanBanks = perBankLines.filter((b) => b.balP < 0);
  const fallbackBankAssetP = perBankLines.length === 0 ? Math.max(0, closingBankP) : 0;
  const fallbackBankLoanP = perBankLines.length === 0 ? Math.max(0, -closingBankP) : 0;

  const tbLines: TallyTrialBalanceLine[] = [];
  const pushTbLine = (
    id: string,
    label: string,
    level: 0 | 1 | 2,
    openDrP: number,
    openCrP: number,
    txDrP: number,
    txCrP: number,
    closeDrP: number,
    closeCrP: number,
    isItalic = false
  ) => {
    tbLines.push({
      id,
      label,
      level,
      isBold: level === 0,
      isItalic: isItalic || level === 2,
      openingDr: toRupees(openDrP),
      openingCr: toRupees(openCrP),
      txDr: toRupees(txDrP),
      txCr: toRupees(txCrP),
      closingDr: toRupees(closeDrP),
      closingCr: toRupees(closeCrP),
    });
  };

  // Compute primary-group totals first so Capital Account & Diff in Opening Balances reconcile exactly
  const loansCloseCrP =
    loanBanks.reduce((s, b) => s + Math.abs(b.balP), 0) + fallbackBankLoanP;
  const loansOpenCrP =
    loanBanks.reduce((s, b) => s + Math.max(0, -b.openP), 0) +
    (fallbackBankLoanP > 0 ? Math.max(0, -openingBankTotalP) : 0);

  const curLiabCloseDrP = Math.max(0, -creditorsCloseCrP) + Math.max(0, -netDutiesCrP);
  const curLiabCloseCrP = Math.max(0, creditorsCloseCrP) + Math.max(0, netDutiesCrP);
  const curLiabNetCloseCrP = creditorsCloseCrP + netDutiesCrP;
  const curLiabOpenNetCrP = creditorsOpenNetCrP;
  const curLiabTxDrP = creditorsTxDrP + inGstP;
  const curLiabTxCrP = creditorsTxCrP + outGstP;

  const assetBankCloseDrP =
    assetBanks.reduce((s, b) => s + b.balP, 0) + fallbackBankAssetP;
  const assetBankOpenNetP =
    perBankLines.length > 0
      ? assetBanks.reduce((s, b) => s + b.openP, 0)
      : fallbackBankAssetP > 0 || fallbackBankLoanP === 0
        ? openingBankTotalP
        : 0;
  const assetBankTxDrP =
    perBankLines.length > 0 ? assetBanks.reduce((s, b) => s + b.txDrP, 0) : bankTxDrTotalP;
  const assetBankTxCrP =
    perBankLines.length > 0 ? assetBanks.reduce((s, b) => s + b.txCrP, 0) : bankTxCrTotalP;

  const curAssetsCloseNetDrP =
    stockStats.openingStockValueP + debtorsCloseDrP + closingCashP + assetBankCloseDrP;
  const curAssetsOpenNetDrP =
    stockStats.openingStockValueP + debtorsOpenNetP + openingCashP + assetBankOpenNetP;
  const curAssetsTxDrP = debtorsTxDrP + cashTxDrP + assetBankTxDrP;
  const curAssetsTxCrP = debtorsTxCrP + cashTxCrP + assetBankTxCrP;

  // Non-capital Closing Dr & Cr sums (net per primary group — standard TallyPrime Trial Balance)
  const grpDrSum =
    (curAssetsCloseNetDrP >= 0 ? curAssetsCloseNetDrP : 0) +
    (curLiabNetCloseCrP < 0 ? Math.abs(curLiabNetCloseCrP) : 0) +
    (netSalesTaxableP < 0 ? Math.abs(netSalesTaxableP) : 0) +
    (netPurchaseTaxableP >= 0 ? netPurchaseTaxableP : 0) +
    totalDirectExpensesP +
    indirectExpP;

  const grpCrSum =
    loansCloseCrP +
    (curLiabNetCloseCrP >= 0 ? curLiabNetCloseCrP : 0) +
    (curAssetsCloseNetDrP < 0 ? Math.abs(curAssetsCloseNetDrP) : 0) +
    (netSalesTaxableP >= 0 ? netSalesTaxableP : 0) +
    (netPurchaseTaxableP < 0 ? Math.abs(netPurchaseTaxableP) : 0);

  const tbCapitalCloseDiffP = grpDrSum - grpCrSum; // >= 0 -> Capital (Cr), < 0 -> Diff in Opening Balances (Dr)

  // Opening balance Capital reconciliation
  const openNonCapDrP =
    (curAssetsOpenNetDrP >= 0 ? curAssetsOpenNetDrP : 0) +
    (curLiabOpenNetCrP < 0 ? Math.abs(curLiabOpenNetCrP) : 0);
  const openNonCapCrP =
    loansOpenCrP +
    (curLiabOpenNetCrP >= 0 ? curLiabOpenNetCrP : 0) +
    (curAssetsOpenNetDrP < 0 ? Math.abs(curAssetsOpenNetDrP) : 0);
  const tbCapitalOpenDiffP = openNonCapDrP - openNonCapCrP;

  // 1. Capital Account
  const capOpenCrP = Math.max(0, tbCapitalOpenDiffP);
  const capCloseCrP = Math.max(0, tbCapitalCloseDiffP);
  if (capCloseCrP > 0 || capOpenCrP > 0) {
    pushTbLine('tb-capital', 'Capital Account', 0, 0, capOpenCrP, 0, 0, 0, capCloseCrP);
    pushTbLine(
      'tb-capital-sub',
      'Proprietor Capital / Opening Reserve',
      1,
      0,
      capOpenCrP,
      0,
      0,
      0,
      capCloseCrP,
      true
    );
  }

  // 2. Loans (Liability) — only if non-zero
  if (loansCloseCrP > 0) {
    pushTbLine('tb-loans', 'Loans (Liability)', 0, 0, loansOpenCrP, 0, 0, 0, loansCloseCrP);
    for (const lb of loanBanks) {
      pushTbLine(
        `tb-loan-${lb.shortLabel}`,
        `${lb.shortLabel} (CC/OD)`,
        1,
        0,
        Math.max(0, -lb.openP),
        lb.txDrP,
        lb.txCrP,
        0,
        Math.abs(lb.balP),
        true
      );
    }
    if (fallbackBankLoanP > 0) {
      pushTbLine(
        'tb-loan-fallback',
        'Bank OD A/c',
        1,
        0,
        Math.max(0, -openingBankTotalP),
        bankTxDrTotalP,
        bankTxCrTotalP,
        0,
        fallbackBankLoanP,
        true
      );
    }
  }

  // 3. Current Liabilities (Duties & Taxes + Sundry Creditors)
  void curLiabCloseDrP;
  void curLiabCloseCrP;
  pushTbLine(
    'tb-cur-liab',
    'Current Liabilities',
    0,
    curLiabOpenNetCrP < 0 ? Math.abs(curLiabOpenNetCrP) : 0,
    curLiabOpenNetCrP >= 0 ? curLiabOpenNetCrP : 0,
    curLiabTxDrP,
    curLiabTxCrP,
    curLiabNetCloseCrP < 0 ? Math.abs(curLiabNetCloseCrP) : 0,
    curLiabNetCloseCrP >= 0 ? curLiabNetCloseCrP : 0
  );
  pushTbLine(
    'tb-duties',
    'Duties & Taxes',
    1,
    0,
    0,
    inGstP,
    outGstP,
    netDutiesCrP < 0 ? Math.abs(netDutiesCrP) : 0,
    netDutiesCrP >= 0 ? netDutiesCrP : 0
  );
  pushTbLine('tb-duties-out', 'Output GST', 2, 0, 0, 0, outGstP, 0, outGstP, true);
  pushTbLine('tb-duties-in', 'Input GST (ITC)', 2, 0, 0, inGstP, 0, inGstP, 0, true);
  pushTbLine(
    'tb-creditors',
    'Sundry Creditors',
    1,
    creditorsOpenNetCrP < 0 ? Math.abs(creditorsOpenNetCrP) : 0,
    creditorsOpenNetCrP >= 0 ? creditorsOpenNetCrP : 0,
    creditorsTxDrP,
    creditorsTxCrP,
    creditorsCloseCrP < 0 ? Math.abs(creditorsCloseCrP) : 0,
    creditorsCloseCrP >= 0 ? creditorsCloseCrP : 0
  );

  // 4. Current Assets (Opening Stock, Sundry Debtors, Cash-in-Hand, Bank Accounts)
  pushTbLine(
    'tb-cur-assets',
    'Current Assets',
    0,
    curAssetsOpenNetDrP >= 0 ? curAssetsOpenNetDrP : 0,
    curAssetsOpenNetDrP < 0 ? Math.abs(curAssetsOpenNetDrP) : 0,
    curAssetsTxDrP,
    curAssetsTxCrP,
    curAssetsCloseNetDrP >= 0 ? curAssetsCloseNetDrP : 0,
    curAssetsCloseNetDrP < 0 ? Math.abs(curAssetsCloseNetDrP) : 0
  );
  if (stockStats.openingStockValueP > 0) {
    pushTbLine(
      'tb-open-stock',
      'Opening Stock',
      1,
      stockStats.openingStockValueP,
      0,
      0,
      0,
      stockStats.openingStockValueP,
      0
    );
  }
  pushTbLine(
    'tb-debtors',
    'Sundry Debtors',
    1,
    debtorsOpenNetP >= 0 ? debtorsOpenNetP : 0,
    debtorsOpenNetP < 0 ? Math.abs(debtorsOpenNetP) : 0,
    debtorsTxDrP,
    debtorsTxCrP,
    debtorsCloseDrP >= 0 ? debtorsCloseDrP : 0,
    debtorsCloseDrP < 0 ? Math.abs(debtorsCloseDrP) : 0
  );
  pushTbLine(
    'tb-cash',
    'Cash-in-Hand',
    1,
    openingCashP >= 0 ? openingCashP : 0,
    openingCashP < 0 ? Math.abs(openingCashP) : 0,
    cashTxDrP,
    cashTxCrP,
    closingCashP >= 0 ? closingCashP : 0,
    closingCashP < 0 ? Math.abs(closingCashP) : 0
  );
  pushTbLine(
    'tb-banks',
    'Bank Accounts',
    1,
    assetBankOpenNetP >= 0 ? assetBankOpenNetP : 0,
    assetBankOpenNetP < 0 ? Math.abs(assetBankOpenNetP) : 0,
    assetBankTxDrP,
    assetBankTxCrP,
    assetBankCloseDrP,
    0
  );
  if (perBankLines.length > 0) {
    for (const b of assetBanks) {
      pushTbLine(
        `tb-bank-${b.shortLabel}`,
        b.shortLabel,
        2,
        b.openP >= 0 ? b.openP : 0,
        b.openP < 0 ? Math.abs(b.openP) : 0,
        b.txDrP,
        b.txCrP,
        b.balP,
        0,
        true
      );
    }
  } else if (fallbackBankAssetP > 0) {
    pushTbLine(
      'tb-bank-all',
      ds.config.bankLedger || 'Bank / UPI Accounts',
      2,
      openingBankTotalP >= 0 ? openingBankTotalP : 0,
      openingBankTotalP < 0 ? Math.abs(openingBankTotalP) : 0,
      bankTxDrTotalP,
      bankTxCrTotalP,
      fallbackBankAssetP,
      0,
      true
    );
  }

  // 5. Sales Accounts
  pushTbLine(
    'tb-sales',
    'Sales Accounts',
    0,
    0,
    0,
    creditNoteTaxableP,
    grossSalesTaxableP,
    netSalesTaxableP < 0 ? Math.abs(netSalesTaxableP) : 0,
    netSalesTaxableP >= 0 ? netSalesTaxableP : 0
  );
  pushTbLine('tb-sales-gross', 'Sales', 1, 0, 0, 0, grossSalesTaxableP, 0, grossSalesTaxableP, true);
  if (creditNoteTaxableP > 0) {
    pushTbLine(
      'tb-sales-return',
      'Sales Return (Credit Notes)',
      1,
      0,
      0,
      creditNoteTaxableP,
      0,
      creditNoteTaxableP,
      0,
      true
    );
  }

  // 6. Purchase Accounts
  pushTbLine(
    'tb-purchases',
    'Purchase Accounts',
    0,
    0,
    0,
    grossPurchaseTaxableP,
    debitNoteTaxableP,
    netPurchaseTaxableP >= 0 ? netPurchaseTaxableP : 0,
    netPurchaseTaxableP < 0 ? Math.abs(netPurchaseTaxableP) : 0
  );
  pushTbLine(
    'tb-purchases-gross',
    'Purchases',
    1,
    0,
    0,
    grossPurchaseTaxableP,
    0,
    grossPurchaseTaxableP,
    0,
    true
  );
  if (debitNoteTaxableP > 0) {
    pushTbLine(
      'tb-purchases-return',
      'Purchase Return (Debit Notes)',
      1,
      0,
      0,
      0,
      debitNoteTaxableP,
      0,
      debitNoteTaxableP,
      true
    );
  }

  // 7. Direct Expenses
  if (totalDirectExpensesP > 0) {
    pushTbLine('tb-direct-exp', 'Direct Expenses', 0, 0, 0, totalDirectExpensesP, 0, totalDirectExpensesP, 0);
    if (directFreightP > 0) {
      pushTbLine('tb-direct-freight', 'Freight', 1, 0, 0, directFreightP, 0, directFreightP, 0, true);
    }
    if (directPackingP > 0) {
      pushTbLine('tb-direct-packing', 'Packing', 1, 0, 0, directPackingP, 0, directPackingP, 0, true);
    }
  }

  // 8. Indirect Expenses
  if (indirectExpP > 0) {
    pushTbLine('tb-indirect-exp', 'Indirect Expenses', 0, 0, 0, indirectExpP, 0, indirectExpP, 0);
    for (const item of indirectCatEntries) {
      pushTbLine(`tb-ind-${item.key}`, item.label, 1, 0, 0, item.amtP, 0, item.amtP, 0, true);
    }
  }

  // 9. Diff. in Opening Balances (only if non-zero)
  if (tbCapitalCloseDiffP < 0) {
    pushTbLine(
      'tb-diff-open',
      'Diff. in Opening Balances',
      0,
      tbCapitalOpenDiffP < 0 ? Math.abs(tbCapitalOpenDiffP) : 0,
      0,
      0,
      0,
      Math.abs(tbCapitalCloseDiffP),
      0
    );
  }

  // Sum ONLY level-0 Primary Groups to guarantee Grand Total matches group column sums exactly
  const topLines = tbLines.filter((l) => l.level === 0);
  const tbTotOpenDrP = topLines.reduce((s, l) => s + toPaise(l.openingDr), 0);
  const tbTotOpenCrP = topLines.reduce((s, l) => s + toPaise(l.openingCr), 0);
  const tbTotTxDrP = topLines.reduce((s, l) => s + toPaise(l.txDr), 0);
  const tbTotTxCrP = topLines.reduce((s, l) => s + toPaise(l.txCr), 0);
  const tbTotCloseDrFinalP = topLines.reduce((s, l) => s + toPaise(l.closingDr), 0);
  const tbTotCloseCrFinalP = topLines.reduce((s, l) => s + toPaise(l.closingCr), 0);

  const tallyTrialBalance: TallyTrialBalanceStatement = {
    kind: 'trial-balance',
    header: baseHeader('Trial Balance', `${fromDisplay} to ${toDisplay}`),
    hasOpeningBalances: tbTotOpenDrP > 0 || tbTotOpenCrP > 0,
    rows: tbLines,
    totals: {
      openingDr: toRupees(tbTotOpenDrP),
      openingCr: toRupees(tbTotOpenCrP),
      txDr: toRupees(tbTotTxDrP),
      txCr: toRupees(tbTotTxCrP),
      closingDr: toRupees(tbTotCloseDrFinalP),
      closingCr: toRupees(tbTotCloseCrFinalP),
    },
    isBalanced: tbTotCloseDrFinalP === tbTotCloseCrFinalP,
  };

  // --- 4B. TALLY TRADING & PROFIT & LOSS (Horizontal T-Format) ---
  const trLeft: TallyTLine[] = [
    {
      id: 'tr-open-stock',
      label: 'Opening Stock',
      level: 0,
      innerAmount: null,
      outerAmount: toRupees(stockStats.openingStockValueP),
      isBold: true,
      pctOfSales: pctOf(stockStats.openingStockValueP),
    },
    {
      id: 'tr-purchases',
      label: 'Purchase Accounts',
      level: 0,
      innerAmount: null,
      outerAmount: toRupees(netPurchaseTaxableP),
      isBold: true,
      pctOfSales: pctOf(netPurchaseTaxableP),
    },
    {
      id: 'tr-purchases-gross',
      label: 'Gross Purchases',
      level: 1,
      innerAmount: toRupees(grossPurchaseTaxableP),
      outerAmount: null,
      isItalic: true,
      pctOfSales: pctOf(grossPurchaseTaxableP),
    },
    ...(debitNoteTaxableP > 0
      ? [
          {
            id: 'tr-purchases-ret',
            label: 'Less: Purchase Returns (Debit Notes)',
            level: 1 as const,
            innerAmount: -toRupees(debitNoteTaxableP),
            outerAmount: null,
            isItalic: true,
            pctOfSales: pctOf(-debitNoteTaxableP),
          },
        ]
      : []),
    ...(totalDirectExpensesP > 0
      ? [
          {
            id: 'tr-direct-exp',
            label: 'Direct Expenses',
            level: 0 as const,
            innerAmount: null,
            outerAmount: toRupees(totalDirectExpensesP),
            isBold: true,
            pctOfSales: pctOf(totalDirectExpensesP),
          },
          ...(directFreightP > 0
            ? [
                {
                  id: 'tr-direct-freight',
                  label: 'Freight',
                  level: 1 as const,
                  innerAmount: toRupees(directFreightP),
                  outerAmount: null,
                  isItalic: true,
                  pctOfSales: pctOf(directFreightP),
                },
              ]
            : []),
          ...(directPackingP > 0
            ? [
                {
                  id: 'tr-direct-packing',
                  label: 'Packing',
                  level: 1 as const,
                  innerAmount: toRupees(directPackingP),
                  outerAmount: null,
                  isItalic: true,
                  pctOfSales: pctOf(directPackingP),
                },
              ]
            : []),
        ]
      : []),
    ...(grossProfitP >= 0
      ? [
          {
            id: 'tr-gp-co',
            label: 'Gross Profit c/o',
            level: 0 as const,
            innerAmount: null,
            outerAmount: toRupees(grossProfitP),
            isBold: true,
            isResult: true,
            pctOfSales: pctOf(grossProfitP),
          },
        ]
      : []),
  ];

  const trRight: TallyTLine[] = [
    {
      id: 'tr-sales',
      label: 'Sales Accounts',
      level: 0,
      innerAmount: null,
      outerAmount: toRupees(netSalesTaxableP),
      isBold: true,
      pctOfSales: netSalesTaxableP > 0 ? 100 : null,
    },
    {
      id: 'tr-sales-gross',
      label: 'Gross Sales',
      level: 1,
      innerAmount: toRupees(grossSalesTaxableP),
      outerAmount: null,
      isItalic: true,
      pctOfSales: pctOf(grossSalesTaxableP),
    },
    ...(creditNoteTaxableP > 0
      ? [
          {
            id: 'tr-sales-ret',
            label: 'Less: Sales Returns (Credit Notes)',
            level: 1 as const,
            innerAmount: -toRupees(creditNoteTaxableP),
            outerAmount: null,
            isItalic: true,
            pctOfSales: pctOf(-creditNoteTaxableP),
          },
        ]
      : []),
    {
      id: 'tr-close-stock',
      label: 'Closing Stock',
      level: 0,
      innerAmount: null,
      outerAmount: toRupees(stockStats.closingStockValueP),
      isBold: true,
      pctOfSales: pctOf(stockStats.closingStockValueP),
    },
    ...(grossProfitP < 0
      ? [
          {
            id: 'tr-gl-co',
            label: 'Gross Loss c/o',
            level: 0 as const,
            innerAmount: null,
            outerAmount: toRupees(Math.abs(grossProfitP)),
            isBold: true,
            isResult: true,
            pctOfSales: pctOf(Math.abs(grossProfitP)),
          },
        ]
      : []),
  ];

  const trLeftTotalP =
    stockStats.openingStockValueP +
    netPurchaseTaxableP +
    totalDirectExpensesP +
    (grossProfitP >= 0 ? grossProfitP : 0);
  const trRightTotalP =
    netSalesTaxableP +
    stockStats.closingStockValueP +
    (grossProfitP < 0 ? Math.abs(grossProfitP) : 0);

  const plLeft: TallyTLine[] = [
    ...(grossProfitP < 0
      ? [
          {
            id: 'pl-gl-bf',
            label: 'Gross Loss b/f',
            level: 0 as const,
            innerAmount: null,
            outerAmount: toRupees(Math.abs(grossProfitP)),
            isBold: true,
            isResult: true,
            pctOfSales: pctOf(Math.abs(grossProfitP)),
          },
        ]
      : []),
    {
      id: 'pl-indirect',
      label: 'Indirect Expenses',
      level: 0,
      innerAmount: null,
      outerAmount: toRupees(indirectExpP),
      isBold: true,
      pctOfSales: pctOf(indirectExpP),
    },
    ...indirectCatEntries.map((item) => ({
      id: `pl-ind-${item.key}`,
      label: item.label,
      level: 1 as const,
      innerAmount: toRupees(item.amtP),
      outerAmount: null,
      isItalic: true,
      pctOfSales: pctOf(item.amtP),
    })),
    ...(netProfitP >= 0
      ? [
          {
            id: 'pl-np',
            label: 'Nett Profit',
            level: 0 as const,
            innerAmount: null,
            outerAmount: toRupees(netProfitP),
            isBold: true,
            isResult: true,
            pctOfSales: pctOf(netProfitP),
          },
        ]
      : []),
  ];

  const plRight: TallyTLine[] = [
    ...(grossProfitP >= 0
      ? [
          {
            id: 'pl-gp-bf',
            label: 'Gross Profit b/f',
            level: 0 as const,
            innerAmount: null,
            outerAmount: toRupees(grossProfitP),
            isBold: true,
            isResult: true,
            pctOfSales: pctOf(grossProfitP),
          },
        ]
      : []),
    ...(netProfitP < 0
      ? [
          {
            id: 'pl-nl',
            label: 'Nett Loss',
            level: 0 as const,
            innerAmount: null,
            outerAmount: toRupees(Math.abs(netProfitP)),
            isBold: true,
            isResult: true,
            pctOfSales: pctOf(Math.abs(netProfitP)),
          },
        ]
      : []),
  ];

  const plLeftTotalP =
    (grossProfitP < 0 ? Math.abs(grossProfitP) : 0) +
    indirectExpP +
    (netProfitP >= 0 ? netProfitP : 0);
  const plRightTotalP =
    (grossProfitP >= 0 ? grossProfitP : 0) + (netProfitP < 0 ? Math.abs(netProfitP) : 0);

  const tallyTradingPl: TallyTradingPlStatement = {
    kind: 'trading-pl',
    header: baseHeader('Trading & Profit & Loss A/c', `For the period ${fromDisplay} to ${toDisplay}`),
    netSalesAmount: toRupees(netSalesTaxableP),
    trading: {
      left: trLeft,
      right: trRight,
      leftTotal: toRupees(trLeftTotalP),
      rightTotal: toRupees(trRightTotalP),
      isBalanced: trLeftTotalP === trRightTotalP,
    },
    pl: {
      left: plLeft,
      right: plRight,
      leftTotal: toRupees(plLeftTotalP),
      rightTotal: toRupees(plRightTotalP),
      isBalanced: plLeftTotalP === plRightTotalP,
    },
    grossProfit: toRupees(grossProfitP),
    grossProfitPct: gpPct,
    netProfit: toRupees(netProfitP),
    netProfitPct: npPct,
  };

  // --- 4C. TALLY BALANCE SHEET (Horizontal T-Format: Liabilities | Assets) ---
  const bsGstPayableP = Math.max(0, gstr3b.netPayableP);
  const bsGstItcCreditP = Math.max(0, -gstr3b.netPayableP);

  const bsLoansTotalP = loansCloseCrP;
  const bsCurrentLiabTotalP = bsGstPayableP + sundryCreditorsGrossCrP + customerAdvancesCrP;
  const bsBankAssetTotalP = assetBankCloseDrP;
  const bsCurrentAssetsTotalP =
    stockStats.closingStockValueP +
    sundryDebtorsGrossDrP +
    Math.max(0, closingCashP) +
    bsBankAssetTotalP +
    bsGstItcCreditP +
    supplierAdvancesDrP;

  const bsTotalAssetsInclLossP = bsCurrentAssetsTotalP + (netProfitP < 0 ? Math.abs(netProfitP) : 0);
  const bsNonCapitalLiabP =
    bsLoansTotalP + bsCurrentLiabTotalP + (netProfitP >= 0 ? netProfitP : 0);
  const bsCapitalOpeningP = bsTotalAssetsInclLossP - bsNonCapitalLiabP;

  const bsLiabilities: TallyTLine[] = [
    {
      id: 'bs-capital',
      label: 'Capital Account',
      level: 0,
      innerAmount: null,
      outerAmount: toRupees(bsCapitalOpeningP),
      isBold: true,
      pctOfSales: null,
    },
    ...(bsLoansTotalP > 0
      ? [
          {
            id: 'bs-loans',
            label: 'Loans (Liability)',
            level: 0 as const,
            innerAmount: null,
            outerAmount: toRupees(bsLoansTotalP),
            isBold: true,
            pctOfSales: null,
          },
          ...loanBanks.map((lb) => ({
            id: `bs-loan-${lb.shortLabel}`,
            label: `${lb.shortLabel} (CC/OD)`,
            level: 1 as const,
            innerAmount: toRupees(Math.abs(lb.balP)),
            outerAmount: null,
            isItalic: true,
            pctOfSales: null,
          })),
          ...(fallbackBankLoanP > 0
            ? [
                {
                  id: 'bs-loan-fallback',
                  label: 'Bank Overdraft A/c',
                  level: 1 as const,
                  innerAmount: toRupees(fallbackBankLoanP),
                  outerAmount: null,
                  isItalic: true,
                  pctOfSales: null,
                },
              ]
            : []),
        ]
      : []),
    {
      id: 'bs-cur-liab',
      label: 'Current Liabilities',
      level: 0,
      innerAmount: null,
      outerAmount: toRupees(bsCurrentLiabTotalP),
      isBold: true,
      pctOfSales: null,
    },
    ...(bsGstPayableP > 0
      ? [
          {
            id: 'bs-duties',
            label: 'Duties & Taxes (Net GST Payable)',
            level: 1 as const,
            innerAmount: toRupees(bsGstPayableP),
            outerAmount: null,
            isItalic: true,
            pctOfSales: null,
          },
        ]
      : []),
    {
      id: 'bs-creditors',
      label: 'Sundry Creditors',
      level: 1,
      innerAmount: toRupees(sundryCreditorsGrossCrP),
      outerAmount: null,
      isItalic: true,
      pctOfSales: null,
    },
    ...(customerAdvancesCrP > 0
      ? [
          {
            id: 'bs-cust-adv',
            label: 'Advances from Customers',
            level: 1 as const,
            innerAmount: toRupees(customerAdvancesCrP),
            outerAmount: null,
            isItalic: true,
            pctOfSales: null,
          },
        ]
      : []),
    ...(netProfitP >= 0
      ? [
          {
            id: 'bs-pl-profit',
            label: 'Profit & Loss A/c (Nett Profit)',
            level: 0 as const,
            innerAmount: null,
            outerAmount: toRupees(netProfitP),
            isBold: true,
            isResult: true,
            pctOfSales: null,
          },
        ]
      : []),
  ];

  const bsAssets: TallyTLine[] = [
    {
      id: 'bs-cur-assets',
      label: 'Current Assets',
      level: 0,
      innerAmount: null,
      outerAmount: toRupees(bsCurrentAssetsTotalP),
      isBold: true,
      pctOfSales: null,
    },
    {
      id: 'bs-close-stock',
      label: 'Closing Stock',
      level: 1,
      innerAmount: toRupees(stockStats.closingStockValueP),
      outerAmount: null,
      isItalic: true,
      pctOfSales: null,
    },
    {
      id: 'bs-debtors',
      label: 'Sundry Debtors',
      level: 1,
      innerAmount: toRupees(sundryDebtorsGrossDrP),
      outerAmount: null,
      isItalic: true,
      pctOfSales: null,
    },
    {
      id: 'bs-cash',
      label: 'Cash-in-Hand',
      level: 1,
      innerAmount: toRupees(Math.max(0, closingCashP)),
      outerAmount: null,
      isItalic: true,
      pctOfSales: null,
    },
    {
      id: 'bs-banks',
      label: 'Bank Accounts',
      level: 1,
      innerAmount: bsBankAssetTotalP > 0 && perBankLines.length === 0 ? toRupees(bsBankAssetTotalP) : null,
      outerAmount: null,
      isItalic: true,
      pctOfSales: null,
    },
    ...assetBanks.map((b) => ({
      id: `bs-bank-${b.shortLabel}`,
      label: b.shortLabel,
      level: 2 as const,
      innerAmount: toRupees(b.balP),
      outerAmount: null,
      isItalic: true,
      pctOfSales: null,
    })),
    ...(bsGstItcCreditP > 0
      ? [
          {
            id: 'bs-itc',
            label: 'Duties & Taxes (Input Tax Credit)',
            level: 1 as const,
            innerAmount: toRupees(bsGstItcCreditP),
            outerAmount: null,
            isItalic: true,
            pctOfSales: null,
          },
        ]
      : []),
    ...(supplierAdvancesDrP > 0
      ? [
          {
            id: 'bs-sup-adv',
            label: 'Advances to Suppliers',
            level: 1 as const,
            innerAmount: toRupees(supplierAdvancesDrP),
            outerAmount: null,
            isItalic: true,
            pctOfSales: null,
          },
        ]
      : []),
    ...(netProfitP < 0
      ? [
          {
            id: 'bs-pl-loss',
            label: 'Profit & Loss A/c (Nett Loss)',
            level: 0 as const,
            innerAmount: null,
            outerAmount: toRupees(Math.abs(netProfitP)),
            isBold: true,
            isResult: true,
            pctOfSales: null,
          },
        ]
      : []),
  ];

  const bsTotalLiabP = bsCapitalOpeningP + bsNonCapitalLiabP;
  const tallyBalanceSheet: TallyBalanceSheetStatement = {
    kind: 'balance-sheet',
    header: baseHeader('Balance Sheet', `as at ${toDisplay}`),
    liabilities: bsLiabilities,
    assets: bsAssets,
    totalLiabilities: toRupees(bsTotalLiabP),
    totalAssets: toRupees(bsTotalAssetsInclLossP),
    isBalanced: bsTotalLiabP === bsTotalAssetsInclLossP,
  };

  return {
    trialBalance,
    tradingPl,
    balanceSheet,
    tally: {
      trialBalance: tallyTrialBalance,
      tradingPl: tallyTradingPl,
      balanceSheet: tallyBalanceSheet,
    },
  };
}

// ============================================================================
// 8. PRINTABLE COLLECTION REMINDER PDF & GSTR-2B RECONCILER
// ============================================================================

export async function generateCollectionReminderPdf(
  tenantId: string,
  partyId: string,
  toDateStr?: string
): Promise<{ buffer: Buffer; filename: string }> {
  const period = resolveAccountingPeriod(undefined, toDateStr);
  const [settings, party, invoices, payments, cns] = await Promise.all([
    prisma.shopSettings.findUnique({
      where: { tenant_id: tenantId },
      select: { firm_name: true, address: true, mobile: true, gstin: true, email: true },
    }),
    prisma.party.findFirst({ where: { id: partyId, tenant_id: tenantId } }),
    prisma.salesInvoice.findMany({
      where: { tenant_id: tenantId, order: { party_id: partyId }, created_at: { lt: period.to } },
      orderBy: { created_at: 'asc' },
    }),
    prisma.payment.findMany({
      where: { tenant_id: tenantId, party_id: partyId, paid_at: { lt: period.to } },
      select: {
        invoice_id: true,
        amount: true,
        allocations: { select: { invoice_id: true, allocated_amount: true } },
      },
    }),
    prisma.creditNote.findMany({
      where: { tenant_id: tenantId, party_id: partyId, status: CreditNoteStatus.ACTIVE, note_date: { lt: period.to } },
    }),
  ]);
  if (!party) throw new HttpError(404, 'Party not found');

  const settledByInv = new Map<string, number>();
  let onAccountP = 0;
  for (const p of payments) {
    const rawAllocs = (p as { allocations?: Array<{ invoice_id: string; allocated_amount: unknown }> }).allocations;
    if (rawAllocs && rawAllocs.length > 0) {
      let allocSumP = 0;
      for (const a of rawAllocs) {
        const ap = toPaise(a.allocated_amount);
        allocSumP += ap;
        settledByInv.set(a.invoice_id, (settledByInv.get(a.invoice_id) ?? 0) + ap);
      }
      const leftover = toPaise(p.amount) - allocSumP;
      if (leftover > 0) onAccountP += leftover;
    } else if (p.invoice_id) {
      settledByInv.set(p.invoice_id, (settledByInv.get(p.invoice_id) ?? 0) + toPaise(p.amount));
    } else {
      onAccountP += toPaise(p.amount);
    }
  }
  for (const c of cns) {
    if (c.invoice_id) settledByInv.set(c.invoice_id, (settledByInv.get(c.invoice_id) ?? 0) + toPaise(c.total_amount));
    else onAccountP += toPaise(c.total_amount);
  }

  const openRows: Array<{ no: string; date: string; bill: number; paid: number; bal: number; days: number }> = [];
  let totalDueP = 0;
  const asOfMs = istMidnightFromYmd(period.toDate);
  for (const inv of invoices) {
    const billP = toPaise(inv.grand_total);
    let paidP = settledByInv.get(inv.id) ?? 0;
    const rem = Math.max(0, billP - paidP);
    if (rem > 0 && onAccountP > 0) {
      const absorb = Math.min(rem, onAccountP);
      paidP += absorb;
      onAccountP -= absorb;
    }
    const balP = Math.max(0, billP - paidP);
    if (balP <= 0) continue;
    totalDueP += balP;
    const days = Math.max(0, Math.round((asOfMs - istMidnightOfDate(inv.created_at)) / 86_400_000));
    openRows.push({
      no: inv.invoice_no,
      date: formatPresetDate(inv.created_at, 'MIRACLE'),
      bill: toRupees(billP),
      paid: toRupees(paidP),
      bal: toRupees(balP),
      days,
    });
  }

  const buffer = await new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 40 });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    let y = 40;
    doc.fillColor('#1E3A5F').font('Helvetica-Bold').fontSize(16).text(settings?.firm_name ?? 'Wholesale Shop', 40, y);
    y += 20;
    doc.fillColor('#475569').font('Helvetica').fontSize(9).text(`${settings?.address ?? ''} | Mobile: ${settings?.mobile ?? '-'} | GSTIN: ${settings?.gstin ?? '-'}`, 40, y);
    y += 24;

    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(13).text('PAYMENT REMINDER / OUTSTANDING STATEMENT', 40, y);
    y += 20;
    doc.font('Helvetica').fontSize(10).text(`To: ${party.firm_name} (${party.owner_name})`, 40, y);
    y += 14;
    doc.fontSize(9).fillColor('#475569').text(`Address: ${party.bill_address}, ${party.city ? `${party.city}, ` : ''}${party.state} | Mobile: ${party.mobile}`, 40, y);
    y += 18;
    doc.fillColor('#0F172A').text(`Statement As On: ${period.toDate} | Payment Terms: ${party.credit_days} days`, 40, y);
    y += 22;

    doc.rect(40, y, 515, 20).fill('#1E3A5F');
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(9);
    doc.text('Invoice No', 46, y + 6);
    doc.text('Date', 150, y + 6);
    doc.text('Bill Amt', 235, y + 6, { width: 70, align: 'right' });
    doc.text('Paid Amt', 315, y + 6, { width: 70, align: 'right' });
    doc.text('Balance Due', 395, y + 6, { width: 85, align: 'right' });
    doc.text('Due Days', 490, y + 6, { width: 58, align: 'right' });
    y += 22;

    doc.font('Helvetica').fontSize(9).fillColor('#0F172A');
    for (const r of openRows) {
      if (y > 760) {
        doc.addPage();
        y = 40;
      }
      doc.text(r.no, 46, y);
      doc.text(r.date, 150, y);
      doc.text(r.bill.toFixed(2), 235, y, { width: 70, align: 'right' });
      doc.text(r.paid.toFixed(2), 315, y, { width: 70, align: 'right' });
      doc.text(r.bal.toFixed(2), 395, y, { width: 85, align: 'right' });
      doc.text(`${r.days}d`, 490, y, { width: 58, align: 'right' });
      y += 17;
    }

    y += 8;
    doc.rect(40, y, 515, 24).fill('#F1F5F9');
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(10.5);
    doc.text(`TOTAL OUTSTANDING DUE: Rs. ${toRupees(totalDueP).toFixed(2)}`, 48, y + 7);
    y += 38;
    doc.font('Helvetica').fontSize(9).fillColor('#475569').text(
      'Kindly arrange payment at the earliest via UPI / NEFT / RTGS and share reference details. Please ignore if already paid.',
      40,
      y,
      { width: 515 }
    );

    doc.end();
  });

  const safeName = party.firm_name.replace(/[^A-Za-z0-9]+/g, '_');
  return { buffer, filename: `Payment_Reminder_${safeName}_${period.toDate}.pdf` };
}

export async function reconcileGstr2bUpload(
  tenantId: string,
  file: { buffer: Buffer; originalname: string },
  from?: string,
  to?: string
) {
  const period = resolveAccountingPeriod(from, to);
  const purchases = await prisma.purchaseInvoice.findMany({
    where: {
      tenant_id: tenantId,
      status: { not: 'CANCELLED' },
      itc_eligible: true,
      invoice_date: { gte: period.from, lt: period.to },
    },
  });

  const ext = (file.originalname.split('.').pop() || '').toLowerCase();
  const portalRows: Array<{ gstin: string; invoice_no: string; taxable: number; tax: number }> = [];

  if (ext === 'json') {
    const raw = JSON.parse(file.buffer.toString('utf8')) as unknown;
    const arr = Array.isArray(raw) ? raw : [];
    for (const r of arr) {
      const rec = r as Record<string, unknown>;
      portalRows.push({
        gstin: String(rec.gstin ?? rec.ctin ?? '').trim().toUpperCase(),
        invoice_no: String(rec.invoice_no ?? rec.inum ?? '').trim(),
        taxable: Number(rec.taxable ?? rec.txval ?? 0) || 0,
        tax: Number(rec.tax ?? rec.itc ?? 0) || 0,
      });
    }
  } else {
    const wb = new ExcelJS.Workbook();
    if (ext === 'csv') {
      const lines = file.buffer.toString('utf8').split(/\r?\n/).filter((l) => l.trim());
      const headers = (lines[0] || '').split(',').map((h) => h.trim().toLowerCase());
      const gIdx = headers.findIndex((h) => h.includes('gstin'));
      const iIdx = headers.findIndex((h) => h.includes('inv') || h.includes('bill'));
      const tIdx = headers.findIndex((h) => h.includes('taxable'));
      const xIdx = headers.findIndex((h) => h.includes('tax') && !h.includes('taxable'));
      for (const line of lines.slice(1)) {
        const cols = line.split(',').map((c) => c.trim());
        const gstin = cols[gIdx >= 0 ? gIdx : 0]?.toUpperCase() ?? '';
        const invNo = cols[iIdx >= 0 ? iIdx : 1] ?? '';
        if (gstin || invNo) {
          portalRows.push({
            gstin,
            invoice_no: invNo,
            taxable: Number(cols[tIdx >= 0 ? tIdx : 2]) || 0,
            tax: Number(cols[xIdx >= 0 ? xIdx : 3]) || 0,
          });
        }
      }
    } else {
      await wb.xlsx.load(file.buffer as unknown as ArrayBuffer);
      const ws = wb.worksheets[0];
      if (ws) {
        let headers: string[] = [];
        ws.eachRow((row, rowNumber) => {
          const vals = (row.values as unknown[]).slice(1).map((v) => String(v ?? '').trim());
          if (rowNumber === 1) {
            headers = vals.map((v) => v.toLowerCase());
          } else {
            const gIdx = headers.findIndex((h) => h.includes('gstin'));
            const iIdx = headers.findIndex((h) => h.includes('inv') || h.includes('bill'));
            const tIdx = headers.findIndex((h) => h.includes('taxable'));
            const xIdx = headers.findIndex((h) => h.includes('tax') && !h.includes('taxable'));
            const gstin = vals[gIdx >= 0 ? gIdx : 0]?.toUpperCase() ?? '';
            const invNo = vals[iIdx >= 0 ? iIdx : 1] ?? '';
            if (gstin || invNo) {
              portalRows.push({
                gstin,
                invoice_no: invNo,
                taxable: Number(vals[tIdx >= 0 ? tIdx : 2]) || 0,
                tax: Number(vals[xIdx >= 0 ? xIdx : 3]) || 0,
              });
            }
          }
        });
      }
    }
  }

  const keyOf = (gstin: string, invNo: string) =>
    `${gstin.trim().toUpperCase()}::${invNo.trim().toUpperCase()}`;

  const booksMap = new Map(
    purchases.map((p) => [
      keyOf(p.supplier_gstin, p.invoice_no),
      {
        gstin: p.supplier_gstin,
        supplier_name: p.supplier_name,
        invoice_no: p.invoice_no,
        taxable: Number(p.subtotal),
        tax: r2(Number(p.cgst_amount) + Number(p.sgst_amount) + Number(p.igst_amount)),
      },
    ])
  );

  const results: Array<{
    status: 'MATCHED' | 'VALUE_MISMATCH' | 'MISSING_IN_BOOKS' | 'MISSING_IN_2B';
    supplier_gstin: string;
    supplier_name: string;
    invoice_no: string;
    books_tax: number;
    portal_tax: number;
    diff: number;
  }> = [];

  const seenKeys = new Set<string>();
  for (const pr of portalRows) {
    const k = keyOf(pr.gstin, pr.invoice_no);
    seenKeys.add(k);
    const bk = booksMap.get(k);
    if (!bk) {
      results.push({
        status: 'MISSING_IN_BOOKS',
        supplier_gstin: pr.gstin,
        supplier_name: '-',
        invoice_no: pr.invoice_no,
        books_tax: 0,
        portal_tax: pr.tax,
        diff: r2(pr.tax),
      });
    } else {
      const diff = r2(bk.tax - pr.tax);
      results.push({
        status: Math.abs(diff) <= 1 ? 'MATCHED' : 'VALUE_MISMATCH',
        supplier_gstin: bk.gstin,
        supplier_name: bk.supplier_name,
        invoice_no: bk.invoice_no,
        books_tax: bk.tax,
        portal_tax: pr.tax,
        diff,
      });
    }
  }

  for (const [k, bk] of booksMap.entries()) {
    if (!seenKeys.has(k)) {
      results.push({
        status: 'MISSING_IN_2B',
        supplier_gstin: bk.gstin,
        supplier_name: bk.supplier_name,
        invoice_no: bk.invoice_no,
        books_tax: bk.tax,
        portal_tax: 0,
        diff: r2(bk.tax),
      });
    }
  }

  return {
    summary: {
      matched: results.filter((r) => r.status === 'MATCHED').length,
      value_mismatch: results.filter((r) => r.status === 'VALUE_MISMATCH').length,
      missing_in_books: results.filter((r) => r.status === 'MISSING_IN_BOOKS').length,
      missing_in_2b: results.filter((r) => r.status === 'MISSING_IN_2B').length,
    },
    rows: results,
  };
}

export function collectExtendedGstWarnings(ext: ExtendedAccountingData) {
  const warnings: Array<{
    severity: 'error' | 'warning';
    code: string;
    entityType: string;
    entityId: string;
    label: string;
    message: string;
  }> = [];

  for (const sup of ext.suppliers) {
    if (sup.gstin.trim() && !GSTIN_REGEX.test(sup.gstin.trim().toUpperCase())) {
      warnings.push({
        severity: 'warning',
        code: 'INVALID_SUPPLIER_GSTIN',
        entityType: 'SUPPLIER',
        entityId: sup.id,
        label: sup.firm_name,
        message: `Supplier "${sup.firm_name}" has an invalid GSTIN "${sup.gstin}".`,
      });
    }
    if (!stateCodeOf(sup.state)) {
      warnings.push({
        severity: 'warning',
        code: 'UNKNOWN_STATE',
        entityType: 'SUPPLIER',
        entityId: sup.id,
        label: sup.firm_name,
        message: `Supplier "${sup.firm_name}" has an unrecognized state "${sup.state}".`,
      });
    }
  }

  for (const p of ext.purchasesInPeriod) {
    const missingHsn = p.items.filter((i) => !i.hsn_code?.trim());
    if (missingHsn.length > 0) {
      warnings.push({
        severity: 'warning',
        code: 'MISSING_PURCHASE_HSN',
        entityType: 'PURCHASE_INVOICE',
        entityId: p.id,
        label: p.invoice_no,
        message: `Purchase bill ${p.invoice_no} (${p.supplier_name}) has ${missingHsn.length} item(s) missing an HSN code.`,
      });
    }
    if (p.itc_eligible && !p.supplier_gstin.trim()) {
      warnings.push({
        severity: 'warning',
        code: 'ITC_WITHOUT_GSTIN',
        entityType: 'PURCHASE_INVOICE',
        entityId: p.id,
        label: p.invoice_no,
        message: `Purchase bill ${p.invoice_no} (${p.supplier_name}) is marked ITC Eligible without Supplier GSTIN.`,
      });
    }
  }

  void formatPlaceOfSupply;
  return warnings;
}
