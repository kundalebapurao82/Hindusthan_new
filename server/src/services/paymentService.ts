import { CreditNoteStatus, Prisma } from '@prisma/client';
import ExcelJS from 'exceljs';
import { prisma } from '../lib/prisma';
import { emitAuditCreated } from '../lib/socketHub';
import { HttpError } from '../utils/httpError';
import { recordPartyPaymentSchema, recordPaymentSchema } from '../validators/billingSchemas';
import { formatBankAccountLabel, resolveBankAccountIdForMode } from './bankAccountService';

const toPaise = (v: unknown) => Math.round((Number(v ?? 0) || 0) * 100);
const toRupees = (p: number) => Math.round(p) / 100;

const IST_OFFSET_MIN = 330;

function getIstParts(d: Date) {
  const ist = new Date(d.getTime() + IST_OFFSET_MIN * 60_000);
  return {
    year: ist.getUTCFullYear(),
    month: ist.getUTCMonth() + 1,
    day: ist.getUTCDate(),
  };
}

function getIstDayBounds(now: Date = new Date()) {
  const { year, month, day } = getIstParts(now);
  const startOfToday = new Date(Date.UTC(year, month - 1, day) - IST_OFFSET_MIN * 60_000);
  const startOfTomorrow = new Date(startOfToday.getTime() + 86_400_000);
  const startOfMonth = new Date(Date.UTC(year, month - 1, 1) - IST_OFFSET_MIN * 60_000);
  const startOfNextMonth = new Date(Date.UTC(year, month, 1) - IST_OFFSET_MIN * 60_000);
  return { startOfToday, startOfTomorrow, startOfMonth, startOfNextMonth };
}

function parseIstDateInput(raw: string | undefined, endOfDay: boolean): Date | undefined {
  if (!raw || !raw.trim()) return undefined;
  const trimmed = raw.trim();
  const ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (ymd) {
    const start = new Date(
      Date.UTC(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3])) - IST_OFFSET_MIN * 60_000
    );
    return endOfDay ? new Date(start.getTime() + 86_400_000 - 1) : start;
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    throw new HttpError(400, `Invalid date "${trimmed}"`);
  }
  return parsed;
}

function formatPaymentDateForExcel(d: Date | null): string {
  if (!d) return '-';
  const { year, month, day } = getIstParts(d);
  return `${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}/${year}`;
}

export function formatPaymentModeLabel(mode: string): string {
  const upper = mode.trim().toUpperCase();
  switch (upper) {
    case 'CASH':
      return 'Cash';
    case 'UPI':
      return 'UPI / Online';
    case 'ONLINE':
      return 'UPI / Online';
    case 'NET_BANKING':
    case 'BANK_TRANSFER':
    case 'BANK':
    case 'NEFT':
    case 'RTGS':
    case 'IMPS':
      return upper === 'NEFT' || upper === 'RTGS' || upper === 'IMPS'
        ? `Net Banking (${upper})`
        : 'Net Banking';
    case 'CHEQUE':
      return 'Cheque';
    case 'CARD':
      return 'Card';
    default:
      return mode.replace(/_/g, ' ');
  }
}

export function isCashPaymentMode(mode: string): boolean {
  return mode.trim().toUpperCase() === 'CASH';
}

export interface InvoiceBalance {
  grand_total: number;
  paid: number;
  credited: number;
  balance: number;
  status: 'PAID' | 'PARTIAL' | 'UNPAID' | 'CREDITED';
}

export interface PartyAccountSummary {
  party_id: string;
  party_name: string;
  owner_name: string;
  city: string;
  state: string;
  mobile: string;
  gstin: string;
  opening_balance: number;
  opening_balance_type: 'DR' | 'CR';
  opening_dr: number;
  opening_cr: number;
  opening_signed: number;
  invoices_count: number;
  unpaid_invoices_count: number;
  total_billed: number;
  total_credited: number;
  total_paid: number;
  net_balance: number;
  remaining_due: number;
  advance_credit: number;
  /** Alias for remaining_due (kept for backward compatibility). */
  outstanding: number;
  last_payment_date: string | null;
  last_payment_amount: number | null;
  payments_count: number;
  status: 'DUE' | 'SETTLED' | 'ADVANCE';
}

export interface PartyPaymentSummaryFilters {
  q?: string;
  status?: 'ALL' | 'DUE' | 'SETTLED' | 'ADVANCE';
}

export interface PaymentHistoryFilters {
  partyId?: string;
  from?: string;
  to?: string;
  mode?: string;
  q?: string;
}

export interface PaymentAllocationItem {
  invoice_id: string;
  invoice_no: string;
  allocated_amount: number;
}

export interface PaymentListItem {
  id: string;
  receipt_no: string | null;
  party_id: string;
  party_name: string;
  party_mobile: string;
  invoice_id: string | null;
  bank_account_id: string | null;
  bank_account: {
    id: string;
    bank_name: string;
    account_number: string;
    branch_name: string;
    ifsc_code: string;
    label: string;
  } | null;
  amount: number;
  unallocated_amount: number;
  mode: string;
  mode_label: string;
  reference: string | null;
  notes: string | null;
  paid_at: string;
  recorded_by: string;
  allocations: PaymentAllocationItem[];
  adjusted_against_label: string;
}

/**
 * Atomically increment ShopSettings.receipt_seq for a tenant and return sequential receipt number
 * like "RCPT-0001".
 */
export async function generateNextReceiptNo(
  tx: Prisma.TransactionClient,
  tenantId: string
): Promise<string> {
  const settings = await tx.shopSettings.upsert({
    where: { tenant_id: tenantId },
    update: { receipt_seq: { increment: 1 } },
    create: {
      tenant_id: tenantId,
      receipt_prefix: 'RCPT',
      receipt_seq: 1,
    },
    select: { receipt_prefix: true, receipt_seq: true },
  });
  const prefix = (settings.receipt_prefix || 'RCPT').trim().toUpperCase();
  return `${prefix}-${String(settings.receipt_seq).padStart(4, '0')}`;
}

/**
 * Outstanding per invoice = grand total - paid - active credit notes (never below 0).
 * Paid is computed from PaymentAllocation (SUM(allocated_amount)) PLUS legacy direct Payment rows
 * where invoice_id = inv.id AND allocations count is 0 (zero double-counting).
 */
export async function getInvoiceBalances(
  tenantId: string,
  invoiceIds: string[]
): Promise<Map<string, InvoiceBalance>> {
  const result = new Map<string, InvoiceBalance>();
  if (invoiceIds.length === 0) return result;
  const [invoices, allocatedSums, legacyDirectSums, credits] = await Promise.all([
    prisma.salesInvoice.findMany({
      where: { tenant_id: tenantId, id: { in: invoiceIds } },
      select: { id: true, grand_total: true },
    }),
    prisma.paymentAllocation.groupBy({
      by: ['invoice_id'],
      where: { tenant_id: tenantId, invoice_id: { in: invoiceIds } },
      _sum: { allocated_amount: true },
    }),
    prisma.payment.groupBy({
      by: ['invoice_id'],
      where: {
        tenant_id: tenantId,
        invoice_id: { in: invoiceIds },
        allocations: { none: {} },
      },
      _sum: { amount: true },
    }),
    prisma.creditNote.groupBy({
      by: ['invoice_id'],
      where: { tenant_id: tenantId, invoice_id: { in: invoiceIds }, status: CreditNoteStatus.ACTIVE },
      _sum: { total_amount: true },
    }),
  ]);

  const paidBy = new Map<string, number>();
  for (const a of allocatedSums) {
    paidBy.set(a.invoice_id, (paidBy.get(a.invoice_id) ?? 0) + toPaise(a._sum.allocated_amount));
  }
  for (const p of legacyDirectSums) {
    if (p.invoice_id) {
      paidBy.set(p.invoice_id, (paidBy.get(p.invoice_id) ?? 0) + toPaise(p._sum.amount));
    }
  }
  const creditBy = new Map<string, number>();
  for (const c of credits) {
    if (c.invoice_id) creditBy.set(c.invoice_id, toPaise(c._sum.total_amount));
  }

  for (const inv of invoices) {
    const total = toPaise(inv.grand_total);
    const paid = paidBy.get(inv.id) ?? 0;
    const credited = creditBy.get(inv.id) ?? 0;
    const balance = Math.max(0, total - paid - credited);
    result.set(inv.id, {
      grand_total: toRupees(total),
      paid: toRupees(paid),
      credited: toRupees(credited),
      balance: toRupees(balance),
      status:
        credited >= total && total > 0
          ? 'CREDITED'
          : balance === 0
            ? 'PAID'
            : paid + credited > 0
              ? 'PARTIAL'
              : 'UNPAID',
    });
  }
  return result;
}

/**
 * Lists all payments touching a single invoice (both direct legacy payments and FIFO lump-sum allocations).
 */
export async function listInvoicePayments(tenantId: string, invoiceId: string) {
  const payments = await prisma.payment.findMany({
    where: {
      tenant_id: tenantId,
      OR: [
        { invoice_id: invoiceId },
        { allocations: { some: { invoice_id: invoiceId } } },
      ],
    },
    orderBy: [{ paid_at: 'asc' }, { created_at: 'asc' }],
    include: {
      creator: { select: { username: true, worker_profile: { select: { full_name: true } } } },
      allocations: {
        where: { invoice_id: invoiceId },
        select: { allocated_amount: true },
      },
    },
  });
  return payments.map((p) => {
    const allocList = p.allocations ?? [];
    const allocatedPaise =
      allocList.length > 0
        ? allocList.reduce((s, a) => s + toPaise(a.allocated_amount), 0)
        : toPaise(p.amount);
    return {
      id: p.id,
      receipt_no: p.receipt_no,
      amount: toRupees(allocatedPaise),
      total_payment_amount: Number(p.amount),
      is_lump_sum: p.invoice_id === null,
      mode: p.mode,
      reference: p.reference,
      notes: p.notes,
      paid_at: p.paid_at,
      recorded_by: p.creator.worker_profile?.full_name ?? p.creator.username,
    };
  });
}

function buildAdjustedLabel(
  allocations: PaymentAllocationItem[],
  unallocatedAmount: number
): string {
  const parts = allocations.map((a) => a.invoice_no);
  if (unallocatedAmount > 0.004) {
    if (parts.length > 0) {
      parts.push(`Adv ₹${unallocatedAmount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
    } else {
      return 'On-Account / Advance';
    }
  }
  if (parts.length === 0) return 'On-Account / Advance';
  return parts.join(', ');
}

function computeInvoicePaidFromMaps(
  invId: string,
  allocByInv: Map<string, number>,
  legacyByInv: Map<string, number>
): number {
  return (allocByInv.get(invId) ?? 0) + (legacyByInv.get(invId) ?? 0);
}

/**
 * Single source of truth for one party's audit-grade account summary.
 */
export async function getPartyAccountSummary(
  tenantId: string,
  partyId: string
): Promise<PartyAccountSummary> {
  const party = await prisma.party.findFirst({
    where: { id: partyId, tenant_id: tenantId },
    select: {
      id: true,
      firm_name: true,
      owner_name: true,
      city: true,
      state: true,
      mobile: true,
      gstin: true,
      opening_balance: true,
      opening_balance_type: true,
    },
  });
  if (!party) throw new HttpError(404, 'Party not found');

  const [invoices, credits, payments, allocations] = await Promise.all([
    prisma.salesInvoice.findMany({
      where: { tenant_id: tenantId, order: { party_id: partyId, tenant_id: tenantId } },
      select: { id: true, grand_total: true },
    }),
    prisma.creditNote.findMany({
      where: { tenant_id: tenantId, party_id: partyId, status: CreditNoteStatus.ACTIVE },
      select: { invoice_id: true, total_amount: true },
    }),
    prisma.payment.findMany({
      where: { tenant_id: tenantId, party_id: partyId },
      orderBy: [{ paid_at: 'desc' }, { created_at: 'desc' }],
      select: { id: true, invoice_id: true, amount: true, paid_at: true },
    }),
    prisma.paymentAllocation.findMany({
      where: { tenant_id: tenantId, payment: { party_id: partyId } },
      select: { payment_id: true, invoice_id: true, allocated_amount: true },
    }),
  ]);

  const paymentIdsWithAlloc = new Set(allocations.map((a) => a.payment_id));
  const allocByInv = new Map<string, number>();
  for (const a of allocations) {
    allocByInv.set(a.invoice_id, (allocByInv.get(a.invoice_id) ?? 0) + toPaise(a.allocated_amount));
  }
  const legacyByInv = new Map<string, number>();
  let totalPaidP = 0;
  for (const p of payments) {
    totalPaidP += toPaise(p.amount);
    if (p.invoice_id && !paymentIdsWithAlloc.has(p.id)) {
      legacyByInv.set(p.invoice_id, (legacyByInv.get(p.invoice_id) ?? 0) + toPaise(p.amount));
    }
  }

  const creditByInv = new Map<string, number>();
  let totalCreditedP = 0;
  for (const c of credits) {
    const amtP = toPaise(c.total_amount);
    totalCreditedP += amtP;
    if (c.invoice_id) creditByInv.set(c.invoice_id, (creditByInv.get(c.invoice_id) ?? 0) + amtP);
  }

  let totalBilledP = 0;
  let unpaidInvoicesCount = 0;
  for (const inv of invoices) {
    const invTotalP = toPaise(inv.grand_total);
    totalBilledP += invTotalP;
    const paidP = computeInvoicePaidFromMaps(inv.id, allocByInv, legacyByInv);
    const credP = creditByInv.get(inv.id) ?? 0;
    if (invTotalP - paidP - credP > 0) unpaidInvoicesCount += 1;
  }

  const openingRawP = toPaise(party.opening_balance);
  const openingType: 'DR' | 'CR' =
    (party.opening_balance_type || 'DR').toUpperCase() === 'CR' ? 'CR' : 'DR';
  const openingDrP = openingType === 'DR' ? openingRawP : 0;
  const openingCrP = openingType === 'CR' ? openingRawP : 0;
  const openingSignedP = openingDrP - openingCrP;

  const netBalanceP = openingSignedP + totalBilledP - totalCreditedP - totalPaidP;
  const remainingDueP = netBalanceP > 0 ? netBalanceP : 0;
  const advanceCreditP = netBalanceP < 0 ? Math.abs(netBalanceP) : 0;
  const lastPayment = payments[0] ?? null;

  return {
    party_id: party.id,
    party_name: party.firm_name,
    owner_name: party.owner_name,
    city: party.city || '',
    state: party.state,
    mobile: party.mobile,
    gstin: party.gstin || '',
    opening_balance: toRupees(openingRawP),
    opening_balance_type: openingType,
    opening_dr: toRupees(openingDrP),
    opening_cr: toRupees(openingCrP),
    opening_signed: toRupees(openingSignedP),
    invoices_count: invoices.length,
    unpaid_invoices_count: unpaidInvoicesCount,
    total_billed: toRupees(totalBilledP),
    total_credited: toRupees(totalCreditedP),
    total_paid: toRupees(totalPaidP),
    net_balance: toRupees(netBalanceP),
    remaining_due: toRupees(remainingDueP),
    advance_credit: toRupees(advanceCreditP),
    outstanding: toRupees(remainingDueP),
    last_payment_date: lastPayment ? lastPayment.paid_at.toISOString() : null,
    last_payment_amount: lastPayment ? Number(lastPayment.amount) : null,
    payments_count: payments.length,
    status: remainingDueP > 0 ? 'DUE' : advanceCreditP > 0 ? 'ADVANCE' : 'SETTLED',
  };
}

/**
 * Batch list of all active parties with live balances and top-level KPI totals.
 */
export async function listPartyPaymentSummaries(
  tenantId: string,
  filters: PartyPaymentSummaryFilters = {}
) {
  const { startOfToday, startOfTomorrow, startOfMonth, startOfNextMonth } = getIstDayBounds();

  const [parties, invoices, credits, payments, allocations] = await Promise.all([
    prisma.party.findMany({
      where: { tenant_id: tenantId, is_active: true },
      orderBy: { firm_name: 'asc' },
      select: {
        id: true,
        firm_name: true,
        owner_name: true,
        city: true,
        state: true,
        mobile: true,
        gstin: true,
        opening_balance: true,
        opening_balance_type: true,
      },
    }),
    prisma.salesInvoice.findMany({
      where: { tenant_id: tenantId },
      select: { id: true, grand_total: true, order: { select: { party_id: true } } },
    }),
    prisma.creditNote.findMany({
      where: { tenant_id: tenantId, status: CreditNoteStatus.ACTIVE },
      select: { party_id: true, invoice_id: true, total_amount: true },
    }),
    prisma.payment.findMany({
      where: { tenant_id: tenantId },
      orderBy: [{ paid_at: 'desc' }, { created_at: 'desc' }],
      select: { id: true, party_id: true, invoice_id: true, amount: true, paid_at: true },
    }),
    prisma.paymentAllocation.findMany({
      where: { tenant_id: tenantId },
      select: { payment_id: true, invoice_id: true, allocated_amount: true },
    }),
  ]);

  const paymentIdsWithAlloc = new Set(allocations.map((a) => a.payment_id));
  const allocByInv = new Map<string, number>();
  for (const a of allocations) {
    allocByInv.set(a.invoice_id, (allocByInv.get(a.invoice_id) ?? 0) + toPaise(a.allocated_amount));
  }

  const legacyByInv = new Map<string, number>();
  const paidByParty = new Map<string, number>();
  const payCountByParty = new Map<string, number>();
  const lastPayByParty = new Map<string, { paid_at: Date; amount: number }>();

  let collectedTodayP = 0;
  let collectedMonthP = 0;

  for (const p of payments) {
    const amtP = toPaise(p.amount);
    paidByParty.set(p.party_id, (paidByParty.get(p.party_id) ?? 0) + amtP);
    payCountByParty.set(p.party_id, (payCountByParty.get(p.party_id) ?? 0) + 1);
    if (!lastPayByParty.has(p.party_id)) {
      lastPayByParty.set(p.party_id, { paid_at: p.paid_at, amount: Number(p.amount) });
    }
    if (p.invoice_id && !paymentIdsWithAlloc.has(p.id)) {
      legacyByInv.set(p.invoice_id, (legacyByInv.get(p.invoice_id) ?? 0) + amtP);
    }
    if (p.paid_at >= startOfToday && p.paid_at < startOfTomorrow) {
      collectedTodayP += amtP;
    }
    if (p.paid_at >= startOfMonth && p.paid_at < startOfNextMonth) {
      collectedMonthP += amtP;
    }
  }

  const creditByInv = new Map<string, number>();
  const creditByParty = new Map<string, number>();
  for (const c of credits) {
    const amtP = toPaise(c.total_amount);
    creditByParty.set(c.party_id, (creditByParty.get(c.party_id) ?? 0) + amtP);
    if (c.invoice_id) creditByInv.set(c.invoice_id, (creditByInv.get(c.invoice_id) ?? 0) + amtP);
  }

  const invStatsByParty = new Map<string, { count: number; unpaid: number; billedP: number }>();
  for (const inv of invoices) {
    const pid = inv.order.party_id;
    const totalP = toPaise(inv.grand_total);
    const stat = invStatsByParty.get(pid) ?? { count: 0, unpaid: 0, billedP: 0 };
    stat.count += 1;
    stat.billedP += totalP;
    const paidP = computeInvoicePaidFromMaps(inv.id, allocByInv, legacyByInv);
    const credP = creditByInv.get(inv.id) ?? 0;
    if (totalP - paidP - credP > 0) stat.unpaid += 1;
    invStatsByParty.set(pid, stat);
  }

  let totalReceivableP = 0;
  let partiesWithDue = 0;

  const allSummaries: PartyAccountSummary[] = parties.map((party) => {
    const openingRawP = toPaise(party.opening_balance);
    const openingType: 'DR' | 'CR' =
      (party.opening_balance_type || 'DR').toUpperCase() === 'CR' ? 'CR' : 'DR';
    const openingDrP = openingType === 'DR' ? openingRawP : 0;
    const openingCrP = openingType === 'CR' ? openingRawP : 0;
    const openingSignedP = openingDrP - openingCrP;

    const invStat = invStatsByParty.get(party.id) ?? { count: 0, unpaid: 0, billedP: 0 };
    const totalCreditedP = creditByParty.get(party.id) ?? 0;
    const totalPaidP = paidByParty.get(party.id) ?? 0;
    const netBalanceP = openingSignedP + invStat.billedP - totalCreditedP - totalPaidP;
    const remainingDueP = netBalanceP > 0 ? netBalanceP : 0;
    const advanceCreditP = netBalanceP < 0 ? Math.abs(netBalanceP) : 0;

    if (remainingDueP > 0) {
      totalReceivableP += remainingDueP;
      partiesWithDue += 1;
    }

    const lastPay = lastPayByParty.get(party.id) ?? null;

    return {
      party_id: party.id,
      party_name: party.firm_name,
      owner_name: party.owner_name,
      city: party.city || '',
      state: party.state,
      mobile: party.mobile,
      gstin: party.gstin || '',
      opening_balance: toRupees(openingRawP),
      opening_balance_type: openingType,
      opening_dr: toRupees(openingDrP),
      opening_cr: toRupees(openingCrP),
      opening_signed: toRupees(openingSignedP),
      invoices_count: invStat.count,
      unpaid_invoices_count: invStat.unpaid,
      total_billed: toRupees(invStat.billedP),
      total_credited: toRupees(totalCreditedP),
      total_paid: toRupees(totalPaidP),
      net_balance: toRupees(netBalanceP),
      remaining_due: toRupees(remainingDueP),
      advance_credit: toRupees(advanceCreditP),
      outstanding: toRupees(remainingDueP),
      last_payment_date: lastPay ? lastPay.paid_at.toISOString() : null,
      last_payment_amount: lastPay ? lastPay.amount : null,
      payments_count: payCountByParty.get(party.id) ?? 0,
      status: remainingDueP > 0 ? 'DUE' : advanceCreditP > 0 ? 'ADVANCE' : 'SETTLED',
    };
  });

  const qLower = (filters.q ?? '').trim().toLowerCase();
  const statusFilter = filters.status ?? 'ALL';

  const filtered = allSummaries.filter((s) => {
    if (statusFilter !== 'ALL' && s.status !== statusFilter) return false;
    if (qLower) {
      const hay = `${s.party_name} ${s.owner_name} ${s.city} ${s.state} ${s.mobile} ${s.gstin}`.toLowerCase();
      if (!hay.includes(qLower)) return false;
    }
    return true;
  });

  // Sort: highest remaining due first, then advance, then alphabetical
  filtered.sort((a, b) => {
    if (b.remaining_due !== a.remaining_due) return b.remaining_due - a.remaining_due;
    if (b.advance_credit !== a.advance_credit) return b.advance_credit - a.advance_credit;
    return a.party_name.localeCompare(b.party_name);
  });

  return {
    parties: filtered,
    kpis: {
      total_receivable: toRupees(totalReceivableP),
      collected_today: toRupees(collectedTodayP),
      collected_this_month: toRupees(collectedMonthP),
      parties_with_due: partiesWithDue,
    },
  };
}

/**
 * List payments across all parties with optional filters.
 */
export async function listPayments(
  tenantId: string,
  filters: PaymentHistoryFilters = {}
): Promise<PaymentListItem[]> {
  const andWhere: Prisma.PaymentWhereInput[] = [{ tenant_id: tenantId }];

  if (filters.partyId) {
    andWhere.push({ party_id: filters.partyId });
  }
  const fromDate = parseIstDateInput(filters.from, false);
  const toDate = parseIstDateInput(filters.to, true);
  if (fromDate || toDate) {
    const paidAt: Prisma.DateTimeFilter = {};
    if (fromDate) paidAt.gte = fromDate;
    if (toDate) paidAt.lte = toDate;
    andWhere.push({ paid_at: paidAt });
  }
  if (filters.mode && filters.mode.toUpperCase() !== 'ALL') {
    const modeUpper = filters.mode.trim().toUpperCase();
    if (modeUpper === 'NET_BANKING') {
      andWhere.push({
        mode: { in: ['NET_BANKING', 'BANK_TRANSFER', 'BANK', 'NEFT', 'RTGS', 'IMPS'], mode: 'insensitive' },
      });
    } else if (modeUpper === 'UPI') {
      andWhere.push({ mode: { in: ['UPI', 'ONLINE'], mode: 'insensitive' } });
    } else {
      andWhere.push({ mode: { equals: modeUpper, mode: 'insensitive' } });
    }
  }
  if (filters.q && filters.q.trim()) {
    const q = filters.q.trim();
    andWhere.push({
      OR: [
        { receipt_no: { contains: q, mode: 'insensitive' } },
        { reference: { contains: q, mode: 'insensitive' } },
        { notes: { contains: q, mode: 'insensitive' } },
        { party: { firm_name: { contains: q, mode: 'insensitive' } } },
      ],
    });
  }

  const rows = await prisma.payment.findMany({
    where: { AND: andWhere },
    orderBy: [{ paid_at: 'desc' }, { created_at: 'desc' }],
    include: {
      party: { select: { firm_name: true, mobile: true } },
      invoice: { select: { invoice_no: true } },
      bank_account: {
        select: {
          id: true,
          bank_name: true,
          account_number: true,
          branch_name: true,
          ifsc_code: true,
        },
      },
      creator: { select: { username: true, worker_profile: { select: { full_name: true } } } },
      allocations: {
        orderBy: { created_at: 'asc' },
        select: {
          invoice_id: true,
          allocated_amount: true,
          invoice: { select: { invoice_no: true } },
        },
      },
    },
  });

  return rows.map((p) => {
    const allocs: PaymentAllocationItem[] =
      p.allocations && p.allocations.length > 0
        ? p.allocations.map((a) => ({
            invoice_id: a.invoice_id,
            invoice_no: a.invoice.invoice_no,
            allocated_amount: Number(a.allocated_amount),
          }))
        : p.invoice_id && p.invoice
          ? [
              {
                invoice_id: p.invoice_id,
                invoice_no: p.invoice.invoice_no,
                allocated_amount: Number(p.amount),
              },
            ]
          : [];

    const unallocated = Number(p.unallocated_amount ?? 0);
    const ba = (p as {
      bank_account?: {
        id: string;
        bank_name: string;
        account_number: string;
        branch_name: string;
        ifsc_code: string;
      } | null;
    }).bank_account;
    return {
      id: p.id,
      receipt_no: p.receipt_no,
      party_id: p.party_id,
      party_name: p.party.firm_name,
      party_mobile: p.party.mobile,
      invoice_id: p.invoice_id,
      bank_account_id: p.bank_account_id ?? null,
      bank_account: ba
        ? {
            ...ba,
            label: formatBankAccountLabel(ba),
          }
        : null,
      amount: Number(p.amount),
      unallocated_amount: unallocated,
      mode: p.mode,
      mode_label: formatPaymentModeLabel(p.mode),
      reference: p.reference,
      notes: p.notes,
      paid_at: p.paid_at.toISOString(),
      recorded_by: p.creator.worker_profile?.full_name ?? p.creator.username,
      allocations: allocs,
      adjusted_against_label: buildAdjustedLabel(allocs, unallocated),
    };
  });
}

/**
 * Detailed view for one party: live summary, chronological payment history, and currently unpaid bills.
 */
export async function getPartyPaymentDetail(tenantId: string, partyId: string) {
  const [summary, payments, invoices] = await Promise.all([
    getPartyAccountSummary(tenantId, partyId),
    listPayments(tenantId, { partyId }),
    prisma.salesInvoice.findMany({
      where: { tenant_id: tenantId, order: { party_id: partyId, tenant_id: tenantId } },
      orderBy: [{ created_at: 'asc' }, { invoice_no: 'asc' }],
      select: { id: true, invoice_no: true, grand_total: true, created_at: true },
    }),
  ]);

  const balances = await getInvoiceBalances(
    tenantId,
    invoices.map((i) => i.id)
  );
  const unpaidInvoices = invoices
    .map((inv) => {
      const b = balances.get(inv.id);
      return {
        id: inv.id,
        invoice_no: inv.invoice_no,
        created_at: inv.created_at.toISOString(),
        grand_total: b?.grand_total ?? Number(inv.grand_total),
        paid: b?.paid ?? 0,
        credited: b?.credited ?? 0,
        balance: b?.balance ?? Number(inv.grand_total),
        status: b?.status ?? 'UNPAID',
      };
    })
    .filter((i) => i.balance > 0);

  return {
    summary,
    payments,
    unpaid_invoices: unpaidInvoices,
  };
}

/**
 * Unified FIFO lump-sum / on-account party payment recorder.
 * Inside a single transaction:
 *  - Locks the party row
 *  - Generates sequential receipt_no (RCPT-0001)
 *  - Creates ONE Payment row
 *  - Auto-allocates across unpaid invoices FIFO (prioritizing payload.invoice_id if provided)
 *  - Stores any excess as unallocated_amount (Advance credit)
 *  - Logs RECORD_PARTY_PAYMENT in ActivityLog
 */
export async function recordPartyPayment(
  tenantId: string,
  actorId: string,
  rawBody: unknown
) {
  const parsed = recordPartyPaymentSchema.parse(rawBody);
  const amountP = toPaise(parsed.amount);
  const paidAt = parsed.paid_at ? new Date(parsed.paid_at.includes('T') ? parsed.paid_at : `${parsed.paid_at}T12:00:00+05:30`) : new Date();
  if (Number.isNaN(paidAt.getTime())) {
    throw new HttpError(400, 'Valid payment date is required');
  }

  const txResult = await prisma.$transaction(async (tx) => {
    const lockedParties = await tx.$queryRaw<Array<{ id: string; firm_name: string }>>(
      Prisma.sql`SELECT id, firm_name FROM "parties" WHERE id = ${parsed.party_id} AND tenant_id = ${tenantId} FOR UPDATE`
    );
    const party = lockedParties[0];
    if (!party) throw new HttpError(404, 'Party not found');

    if (parsed.invoice_id) {
      const targetInv = await tx.salesInvoice.findFirst({
        where: { id: parsed.invoice_id, tenant_id: tenantId, order: { party_id: party.id, tenant_id: tenantId } },
        select: { id: true },
      });
      if (!targetInv) {
        throw new HttpError(404, 'Selected invoice not found for this party');
      }
    }

    const receiptNo = await generateNextReceiptNo(tx, tenantId);
    const resolvedBankAccountId = await resolveBankAccountIdForMode(
      tx,
      tenantId,
      parsed.mode,
      parsed.bank_account_id
    );
    // Load all invoices for this party ordered oldest-first (FIFO)
    const [invoices, existingAllocs, legacyPayments, activeCredits] = await Promise.all([
      tx.salesInvoice.findMany({
        where: { tenant_id: tenantId, order: { party_id: party.id, tenant_id: tenantId } },
        orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
        select: { id: true, invoice_no: true, grand_total: true, created_at: true },
      }),
      tx.paymentAllocation.findMany({
        where: { tenant_id: tenantId, payment: { party_id: party.id } },
        select: { payment_id: true, invoice_id: true, allocated_amount: true },
      }),
      tx.payment.findMany({
        where: { tenant_id: tenantId, party_id: party.id, invoice_id: { not: null }, allocations: { none: {} } },
        select: { invoice_id: true, amount: true },
      }),
      tx.creditNote.findMany({
        where: { tenant_id: tenantId, party_id: party.id, invoice_id: { not: null }, status: CreditNoteStatus.ACTIVE },
        select: { invoice_id: true, total_amount: true },
      }),
    ]);

    const settledByInv = new Map<string, number>();
    for (const a of existingAllocs) {
      settledByInv.set(a.invoice_id, (settledByInv.get(a.invoice_id) ?? 0) + toPaise(a.allocated_amount));
    }
    for (const lp of legacyPayments) {
      if (lp.invoice_id) {
        settledByInv.set(lp.invoice_id, (settledByInv.get(lp.invoice_id) ?? 0) + toPaise(lp.amount));
      }
    }
    for (const cn of activeCredits) {
      if (cn.invoice_id) {
        settledByInv.set(cn.invoice_id, (settledByInv.get(cn.invoice_id) ?? 0) + toPaise(cn.total_amount));
      }
    }

    // Order invoices: explicit target invoice_id first (if provided), then oldest first (FIFO)
    const orderedInvoices = parsed.invoice_id
      ? [
          ...invoices.filter((i) => i.id === parsed.invoice_id),
          ...invoices.filter((i) => i.id !== parsed.invoice_id),
        ]
      : invoices;

    let remainingP = amountP;
    const allocationsToCreate: Array<{
      invoice_id: string;
      invoice_no: string;
      allocated_amount_p: number;
      remaining_after_p: number;
      status_after: 'PAID' | 'PARTIAL';
    }> = [];

    for (const inv of orderedInvoices) {
      if (remainingP <= 0) break;
      const totalP = toPaise(inv.grand_total);
      const alreadySettledP = settledByInv.get(inv.id) ?? 0;
      const dueP = Math.max(0, totalP - alreadySettledP);
      if (dueP <= 0) continue;

      const allocP = Math.min(remainingP, dueP);
      remainingP -= allocP;
      const afterP = dueP - allocP;
      allocationsToCreate.push({
        invoice_id: inv.id,
        invoice_no: inv.invoice_no,
        allocated_amount_p: allocP,
        remaining_after_p: afterP,
        status_after: afterP === 0 ? 'PAID' : 'PARTIAL',
      });
    }

    const payment = await tx.payment.create({
      data: {
        tenant_id: tenantId,
        receipt_no: receiptNo,
        party_id: party.id,
        invoice_id: parsed.invoice_id ?? null,
        bank_account_id: resolvedBankAccountId,
        amount: new Prisma.Decimal(toRupees(amountP).toFixed(2)),
        unallocated_amount: new Prisma.Decimal(toRupees(remainingP).toFixed(2)),
        mode: parsed.mode,
        reference: parsed.reference ?? null,
        notes: parsed.notes ?? null,
        paid_at: paidAt,
        created_by: actorId,
      },
    });

    if (allocationsToCreate.length > 0) {
      await tx.paymentAllocation.createMany({
        data: allocationsToCreate.map((a) => ({
          tenant_id: tenantId,
          payment_id: payment.id,
          invoice_id: a.invoice_id,
          allocated_amount: new Prisma.Decimal(toRupees(a.allocated_amount_p).toFixed(2)),
        })),
      });
    }

    const settledLabels = allocationsToCreate.map((a) =>
      a.status_after === 'PARTIAL' ? `${a.invoice_no} (Part)` : a.invoice_no
    );

    const logEntry = await tx.activityLog.create({
      data: {
        tenant_id: tenantId,
        actor_id: actorId,
        action_type: 'RECORD_PARTY_PAYMENT',
        entity_type: 'PAYMENT',
        entity_id: payment.id,
        details_json: {
          receipt_no: receiptNo,
          party_id: party.id,
          party_name: party.firm_name,
          amount: toRupees(amountP),
          unallocated_amount: toRupees(remainingP),
          mode: parsed.mode,
          reference: parsed.reference ?? null,
          settled_invoices: settledLabels.join(', ') || 'On-Account / Advance',
          allocations: allocationsToCreate.map((a) => ({
            invoice_no: a.invoice_no,
            allocated_amount: toRupees(a.allocated_amount_p),
            status: a.status_after,
          })),
        },
      },
    });

    return { payment, party, allocationsToCreate, unallocatedP: remainingP, logEntry };
  });

  emitAuditCreated(tenantId, {
    id: txResult.logEntry.id,
    actor_id: actorId,
    action_type: 'RECORD_PARTY_PAYMENT',
    entity_type: 'PAYMENT',
    entity_id: txResult.payment.id,
    details_json: txResult.logEntry.details_json,
    timestamp: txResult.logEntry.timestamp.toISOString(),
  });

  const partySummary = await getPartyAccountSummary(tenantId, parsed.party_id);

  return {
    payment: {
      id: txResult.payment.id,
      receipt_no: txResult.payment.receipt_no,
      party_id: txResult.payment.party_id,
      party_name: txResult.party.firm_name,
      invoice_id: txResult.payment.invoice_id,
      amount: Number(txResult.payment.amount),
      unallocated_amount: toRupees(txResult.unallocatedP),
      mode: txResult.payment.mode,
      mode_label: formatPaymentModeLabel(txResult.payment.mode),
      reference: txResult.payment.reference,
      notes: txResult.payment.notes,
      paid_at: txResult.payment.paid_at.toISOString(),
    },
    settled_bills: txResult.allocationsToCreate.map((a) => ({
      invoice_id: a.invoice_id,
      invoice_no: a.invoice_no,
      allocated_amount: toRupees(a.allocated_amount_p),
      remaining_balance: toRupees(a.remaining_after_p),
      status: a.status_after,
    })),
    party_summary: partySummary,
  };
}

/**
 * Existing single-invoice payment endpoint helper (used from Sales Transactions).
 * Now also generates sequential receipt_no and creates a matching PaymentAllocation row
 * so both entry points behave identically.
 */
export async function recordInvoicePayment(
  tenantId: string,
  invoiceId: string,
  actorId: string,
  rawBody: unknown
) {
  const parsed = recordPaymentSchema.parse(rawBody);
  const result = await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<
      Array<{ id: string; grand_total: Prisma.Decimal; invoice_no: string; order_id: string }>
    >(
      Prisma.sql`SELECT id, grand_total, invoice_no, order_id FROM "sales_invoices" WHERE id = ${invoiceId} AND tenant_id = ${tenantId} FOR UPDATE`
    );
    const invoice = rows[0];
    if (!invoice) throw new HttpError(404, 'Sales invoice not found');
    const order = await tx.order.findFirst({
      where: { id: invoice.order_id, tenant_id: tenantId },
      select: { party_id: true },
    });
    const [allocAgg, legacyPaidAgg, creditAgg] = await Promise.all([
      tx.paymentAllocation.aggregate({
        where: { invoice_id: invoiceId, tenant_id: tenantId },
        _sum: { allocated_amount: true },
      }),
      tx.payment.aggregate({
        where: { invoice_id: invoiceId, tenant_id: tenantId, allocations: { none: {} } },
        _sum: { amount: true },
      }),
      tx.creditNote.aggregate({
        where: { invoice_id: invoiceId, tenant_id: tenantId, status: CreditNoteStatus.ACTIVE },
        _sum: { total_amount: true },
      }),
    ]);
    const paidSoFar = toPaise(allocAgg._sum.allocated_amount) + toPaise(legacyPaidAgg._sum.amount);
    const outstanding = toPaise(invoice.grand_total) - paidSoFar - toPaise(creditAgg._sum.total_amount);
    if (toPaise(parsed.amount) > outstanding) {
      throw new HttpError(
        400,
        `Payment exceeds the outstanding amount of ₹${toRupees(Math.max(0, outstanding)).toFixed(2)}`
      );
    }

    const receiptNo = await generateNextReceiptNo(tx, tenantId);
    const resolvedBankAccountId = await resolveBankAccountIdForMode(
      tx,
      tenantId,
      parsed.mode,
      parsed.bank_account_id
    );
    const payment = await tx.payment.create({
      data: {
        tenant_id: tenantId,
        receipt_no: receiptNo,
        invoice_id: invoiceId,
        party_id: order!.party_id,
        bank_account_id: resolvedBankAccountId,
        amount: new Prisma.Decimal(parsed.amount.toFixed(2)),
        unallocated_amount: new Prisma.Decimal('0.00'),
        mode: parsed.mode,
        reference: parsed.reference,
        notes: parsed.notes,
        paid_at: parsed.paid_at ? new Date(parsed.paid_at) : new Date(),
        created_by: actorId,
      },
    });
    await tx.paymentAllocation.create({
      data: {
        tenant_id: tenantId,
        payment_id: payment.id,
        invoice_id: invoiceId,
        allocated_amount: new Prisma.Decimal(parsed.amount.toFixed(2)),
      },
    });
    const logEntry = await tx.activityLog.create({
      data: {
        tenant_id: tenantId,
        actor_id: actorId,
        action_type: 'RECORD_PAYMENT',
        entity_type: 'INVOICE',
        entity_id: invoiceId,
        details_json: {
          receipt_no: receiptNo,
          invoice_no: invoice.invoice_no,
          amount: parsed.amount,
          mode: parsed.mode,
          reference: parsed.reference,
        },
      },
    });
    return { payment, logEntry };
  });
  emitAuditCreated(tenantId, {
    id: result.logEntry.id,
    actor_id: actorId,
    action_type: 'RECORD_PAYMENT',
    entity_type: 'INVOICE',
    entity_id: invoiceId,
    details_json: result.logEntry.details_json,
    timestamp: result.logEntry.timestamp.toISOString(),
  });
  return {
    id: result.payment.id,
    receipt_no: result.payment.receipt_no,
    amount: Number(result.payment.amount),
  };
}

/**
 * Audit-safe payment reversal (Admin only).
 * Deleting the Payment cascades its PaymentAllocation rows so settled invoices reopen
 * to their exact prior balances automatically.
 */
export async function deletePayment(tenantId: string, paymentId: string, actorId: string) {
  const result = await prisma.$transaction(async (tx) => {
    const existing = await tx.payment.findFirst({
      where: { id: paymentId, tenant_id: tenantId },
      include: {
        party: { select: { firm_name: true } },
        allocations: {
          select: {
            invoice_id: true,
            allocated_amount: true,
            invoice: { select: { invoice_no: true } },
          },
        },
      },
    });
    if (!existing) throw new HttpError(404, 'Payment not found');

    await tx.payment.delete({ where: { id: existing.id } });

    const logEntry = await tx.activityLog.create({
      data: {
        tenant_id: tenantId,
        actor_id: actorId,
        action_type: 'DELETE_PAYMENT',
        entity_type: 'PAYMENT',
        entity_id: existing.id,
        details_json: {
          receipt_no: existing.receipt_no,
          party_id: existing.party_id,
          party_name: existing.party.firm_name,
          amount: Number(existing.amount),
          mode: existing.mode,
          reference: existing.reference,
          reversed_allocations: existing.allocations.map((a) => ({
            invoice_no: a.invoice.invoice_no,
            allocated_amount: Number(a.allocated_amount),
          })),
        },
      },
    });

    return { existing, logEntry };
  });

  emitAuditCreated(tenantId, {
    id: result.logEntry.id,
    actor_id: actorId,
    action_type: 'DELETE_PAYMENT',
    entity_type: 'PAYMENT',
    entity_id: result.existing.id,
    details_json: result.logEntry.details_json,
    timestamp: result.logEntry.timestamp.toISOString(),
  });

  return {
    deleted_id: result.existing.id,
    receipt_no: result.existing.receipt_no,
    party_id: result.existing.party_id,
    amount: Number(result.existing.amount),
  };
}

// ---------- Excel Export Builders ----------

function styleHeaderRow(row: ExcelJS.Row) {
  row.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
  row.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF1E3A5F' },
  };
  row.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  row.height = 24;
  row.eachCell((cell) => {
    cell.border = {
      top: { style: 'thin', color: { argb: 'FF1E3A5F' } },
      bottom: { style: 'thin', color: { argb: 'FF1E3A5F' } },
      left: { style: 'thin', color: { argb: 'FF334155' } },
      right: { style: 'thin', color: { argb: 'FF334155' } },
    };
  });
}

function styleTotalsRow(row: ExcelJS.Row) {
  row.font = { bold: true, color: { argb: 'FF0F172A' }, size: 10 };
  row.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFF1F5F9' },
  };
  row.height = 22;
  row.eachCell((cell) => {
    cell.border = {
      top: { style: 'medium', color: { argb: 'FF1E3A5F' } },
      bottom: { style: 'double', color: { argb: 'FF1E3A5F' } },
      left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    };
  });
}

function applyThinBorders(row: ExcelJS.Row) {
  row.eachCell((cell) => {
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
    };
  });
}

export async function exportPartySummariesExcel(
  tenantId: string,
  filters: PartyPaymentSummaryFilters = {}
): Promise<{ buffer: Buffer; filename: string }> {
  const [{ parties }, settings] = await Promise.all([
    listPartyPaymentSummaries(tenantId, filters),
    prisma.shopSettings.findUnique({ where: { tenant_id: tenantId }, select: { firm_name: true } }),
  ]);

  const wb = new ExcelJS.Workbook();
  wb.creator = settings?.firm_name || 'Wholesale SaaS';
  wb.created = new Date();
  const ws = wb.addWorksheet('Party Payments Summary');

  const columns = [
    { header: 'Party Name', key: 'party_name', width: 28 },
    { header: 'City', key: 'city', width: 16 },
    { header: 'GSTIN', key: 'gstin', width: 19 },
    { header: 'Opening Balance', key: 'opening_balance', width: 18 },
    { header: 'Total Billed (₹)', key: 'total_billed', width: 17 },
    { header: 'Credit Notes (₹)', key: 'total_credited', width: 16 },
    { header: 'Total Paid (₹)', key: 'total_paid', width: 17 },
    { header: 'Remaining Payable (₹)', key: 'remaining_due', width: 20 },
    { header: 'Advance Credit (₹)', key: 'advance_credit', width: 18 },
    { header: 'Last Payment Date', key: 'last_payment_date', width: 16 },
    { header: 'Status', key: 'status', width: 12 },
  ];
  ws.columns = columns;
  styleHeaderRow(ws.getRow(1));
  ws.views = [{ state: 'frozen', ySplit: 1 }];

  let totBilledP = 0;
  let totCreditedP = 0;
  let totPaidP = 0;
  let totDueP = 0;
  let totAdvanceP = 0;

  for (const p of parties) {
    totBilledP += toPaise(p.total_billed);
    totCreditedP += toPaise(p.total_credited);
    totPaidP += toPaise(p.total_paid);
    totDueP += toPaise(p.remaining_due);
    totAdvanceP += toPaise(p.advance_credit);

    const row = ws.addRow({
      party_name: p.party_name,
      city: p.city || '-',
      gstin: p.gstin || '-',
      opening_balance:
        p.opening_balance > 0
          ? `${p.opening_balance.toFixed(2)} ${p.opening_balance_type}`
          : '0.00',
      total_billed: p.total_billed,
      total_credited: p.total_credited,
      total_paid: p.total_paid,
      remaining_due: p.remaining_due,
      advance_credit: p.advance_credit,
      last_payment_date: p.last_payment_date
        ? formatPaymentDateForExcel(new Date(p.last_payment_date))
        : '-',
      status: p.status === 'DUE' ? 'Due' : p.status === 'ADVANCE' ? 'Advance' : 'Settled',
    });
    row.getCell('gstin').numFmt = '@';
    for (const key of ['total_billed', 'total_credited', 'total_paid', 'remaining_due', 'advance_credit']) {
      row.getCell(key).numFmt = '₹#,##0.00';
      row.getCell(key).alignment = { horizontal: 'right' };
    }
    row.getCell('opening_balance').alignment = { horizontal: 'right' };
    row.getCell('last_payment_date').alignment = { horizontal: 'center' };
    row.getCell('status').alignment = { horizontal: 'center' };
    applyThinBorders(row);
  }

  const totalRow = ws.addRow({
    party_name: `TOTAL (${parties.length} Parties)`,
    city: '',
    gstin: '',
    opening_balance: '',
    total_billed: toRupees(totBilledP),
    total_credited: toRupees(totCreditedP),
    total_paid: toRupees(totPaidP),
    remaining_due: toRupees(totDueP),
    advance_credit: toRupees(totAdvanceP),
    last_payment_date: '',
    status: '',
  });
  for (const key of ['total_billed', 'total_credited', 'total_paid', 'remaining_due', 'advance_credit']) {
    totalRow.getCell(key).numFmt = '₹#,##0.00';
    totalRow.getCell(key).alignment = { horizontal: 'right' };
  }
  styleTotalsRow(totalRow);

  const raw = await wb.xlsx.writeBuffer();
  return {
    buffer: Buffer.from(raw as ArrayBuffer),
    filename: 'Party_Wise_Payments_Summary.xlsx',
  };
}

export async function exportPaymentHistoryExcel(
  tenantId: string,
  filters: PaymentHistoryFilters = {}
): Promise<{ buffer: Buffer; filename: string }> {
  const [payments, settings] = await Promise.all([
    listPayments(tenantId, filters),
    prisma.shopSettings.findUnique({ where: { tenant_id: tenantId }, select: { firm_name: true } }),
  ]);

  const wb = new ExcelJS.Workbook();
  wb.creator = settings?.firm_name || 'Wholesale SaaS';
  wb.created = new Date();
  const ws = wb.addWorksheet('Received Payments Register');

  const columns = [
    { header: 'Date', key: 'date', width: 13 },
    { header: 'Receipt No', key: 'receipt_no', width: 14 },
    { header: 'Party Name', key: 'party_name', width: 26 },
    { header: 'Amount Received (₹)', key: 'amount', width: 19 },
    { header: 'Payment Mode', key: 'mode', width: 18 },
    { header: 'Bank Account', key: 'bank_account', width: 22 },
    { header: 'Reference / UTR', key: 'reference', width: 20 },
    { header: 'Adjusted Against Bills', key: 'adjusted', width: 28 },
    { header: 'Unallocated Advance (₹)', key: 'unallocated', width: 21 },
    { header: 'Notes', key: 'notes', width: 26 },
    { header: 'Recorded By', key: 'recorded_by', width: 18 },
  ];
  ws.columns = columns;
  styleHeaderRow(ws.getRow(1));
  ws.views = [{ state: 'frozen', ySplit: 1 }];

  let totalAmtP = 0;
  let totalAdvP = 0;

  for (const p of payments) {
    totalAmtP += toPaise(p.amount);
    totalAdvP += toPaise(p.unallocated_amount);
    const bankLabel = isCashPaymentMode(p.mode)
      ? 'Cash'
      : p.bank_account
        ? `${p.bank_account.bank_name} (••${p.bank_account.account_number.slice(-4)})`
        : 'Bank / UPI';
    const row = ws.addRow({
      date: formatPaymentDateForExcel(new Date(p.paid_at)),
      receipt_no: p.receipt_no || '-',
      party_name: p.party_name,
      amount: p.amount,
      mode: p.mode_label,
      bank_account: bankLabel,
      reference: p.reference || '-',
      adjusted: p.adjusted_against_label,
      unallocated: p.unallocated_amount,
      notes: p.notes || '',
      recorded_by: p.recorded_by,
    });
    row.getCell('receipt_no').numFmt = '@';
    row.getCell('reference').numFmt = '@';
    row.getCell('amount').numFmt = '₹#,##0.00';
    row.getCell('amount').alignment = { horizontal: 'right' };
    row.getCell('unallocated').numFmt = '₹#,##0.00';
    row.getCell('unallocated').alignment = { horizontal: 'right' };
    row.getCell('date').alignment = { horizontal: 'center' };
    row.getCell('mode').alignment = { horizontal: 'center' };
    applyThinBorders(row);
  }

  const totalRow = ws.addRow({
    date: 'TOTAL',
    receipt_no: `${payments.length} Receipts`,
    party_name: '',
    amount: toRupees(totalAmtP),
    mode: '',
    bank_account: '',
    reference: '',
    adjusted: '',
    unallocated: toRupees(totalAdvP),
    notes: '',
    recorded_by: '',
  });
  totalRow.getCell('amount').numFmt = '₹#,##0.00';
  totalRow.getCell('amount').alignment = { horizontal: 'right' };
  totalRow.getCell('unallocated').numFmt = '₹#,##0.00';
  totalRow.getCell('unallocated').alignment = { horizontal: 'right' };
  styleTotalsRow(totalRow);

  const raw = await wb.xlsx.writeBuffer();
  return {
    buffer: Buffer.from(raw as ArrayBuffer),
    filename: 'Received_Payments_Register.xlsx',
  };
}
