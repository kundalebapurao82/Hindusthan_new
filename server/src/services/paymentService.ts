import { CreditNoteStatus, Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { emitAuditCreated } from '../lib/socketHub';
import { HttpError } from '../utils/httpError';
import { recordPaymentSchema } from '../validators/billingSchemas';

const toPaise = (v: unknown) => Math.round(Number(v ?? 0) * 100);
const toRupees = (p: number) => Math.round(p) / 100;

export interface InvoiceBalance {
  grand_total: number;
  paid: number;
  credited: number;
  balance: number;
  status: 'PAID' | 'PARTIAL' | 'UNPAID' | 'CREDITED';
}

/** Outstanding per invoice = grand total - payments - active credit notes (never below 0). */
export async function getInvoiceBalances(
  tenantId: string,
  invoiceIds: string[]
): Promise<Map<string, InvoiceBalance>> {
  const result = new Map<string, InvoiceBalance>();
  if (invoiceIds.length === 0) return result;
  const [invoices, payments, credits] = await Promise.all([
    prisma.salesInvoice.findMany({
      where: { tenant_id: tenantId, id: { in: invoiceIds } },
      select: { id: true, grand_total: true },
    }),
    prisma.payment.groupBy({
      by: ['invoice_id'],
      where: { tenant_id: tenantId, invoice_id: { in: invoiceIds } },
      _sum: { amount: true },
    }),
    prisma.creditNote.groupBy({
      by: ['invoice_id'],
      where: { tenant_id: tenantId, invoice_id: { in: invoiceIds }, status: CreditNoteStatus.ACTIVE },
      _sum: { total_amount: true },
    }),
  ]);
  const paidBy = new Map(payments.map((p) => [p.invoice_id, toPaise(p._sum.amount)]));
  const creditBy = new Map(credits.map((c) => [c.invoice_id, toPaise(c._sum.total_amount)]));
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

export async function listInvoicePayments(tenantId: string, invoiceId: string) {
  const payments = await prisma.payment.findMany({
    where: { tenant_id: tenantId, invoice_id: invoiceId },
    orderBy: { paid_at: 'asc' },
    include: {
      creator: { select: { username: true, worker_profile: { select: { full_name: true } } } },
    },
  });
  return payments.map((p) => ({
    id: p.id,
    amount: Number(p.amount),
    mode: p.mode,
    reference: p.reference,
    notes: p.notes,
    paid_at: p.paid_at,
    recorded_by: p.creator.worker_profile?.full_name ?? p.creator.username,
  }));
}

export async function recordInvoicePayment(
  tenantId: string,
  invoiceId: string,
  actorId: string,
  rawBody: unknown
) {
  const parsed = recordPaymentSchema.parse(rawBody);
  const result = await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string; grand_total: Prisma.Decimal; invoice_no: string; order_id: string }>>(
      Prisma.sql`SELECT id, grand_total, invoice_no, order_id FROM "sales_invoices" WHERE id = ${invoiceId} AND tenant_id = ${tenantId} FOR UPDATE`
    );
    const invoice = rows[0];
    if (!invoice) throw new HttpError(404, 'Sales invoice not found');
    const order = await tx.order.findFirst({
      where: { id: invoice.order_id, tenant_id: tenantId },
      select: { party_id: true },
    });
    const [paidAgg, creditAgg] = await Promise.all([
      tx.payment.aggregate({ where: { invoice_id: invoiceId, tenant_id: tenantId }, _sum: { amount: true } }),
      tx.creditNote.aggregate({
        where: { invoice_id: invoiceId, tenant_id: tenantId, status: CreditNoteStatus.ACTIVE },
        _sum: { total_amount: true },
      }),
    ]);
    const outstanding =
      toPaise(invoice.grand_total) - toPaise(paidAgg._sum.amount) - toPaise(creditAgg._sum.total_amount);
    if (toPaise(parsed.amount) > outstanding) {
      throw new HttpError(
        400,
        `Payment exceeds the outstanding amount of ₹${toRupees(Math.max(0, outstanding)).toFixed(2)}`
      );
    }
    const payment = await tx.payment.create({
      data: {
        tenant_id: tenantId,
        invoice_id: invoiceId,
        party_id: order!.party_id,
        amount: new Prisma.Decimal(parsed.amount.toFixed(2)),
        mode: parsed.mode,
        reference: parsed.reference,
        notes: parsed.notes,
        paid_at: parsed.paid_at ? new Date(parsed.paid_at) : new Date(),
        created_by: actorId,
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
  return { id: result.payment.id, amount: Number(result.payment.amount) };
}

/** Party account statement: totals across all billed invoices. */
export async function getPartyAccountSummary(tenantId: string, partyId: string) {
  const invoices = await prisma.salesInvoice.findMany({
    where: { tenant_id: tenantId, order: { party_id: partyId, tenant_id: tenantId } },
    select: { id: true },
  });
  const balances = await getInvoiceBalances(tenantId, invoices.map((i) => i.id));
  let billed = 0;
  let paid = 0;
  let credited = 0;
  let outstanding = 0;
  for (const b of balances.values()) {
    billed += toPaise(b.grand_total);
    paid += toPaise(b.paid);
    credited += toPaise(b.credited);
    outstanding += toPaise(b.balance);
  }
  return {
    party_id: partyId,
    invoices_count: invoices.length,
    total_billed: toRupees(billed),
    total_paid: toRupees(paid),
    total_credited: toRupees(credited),
    outstanding: toRupees(outstanding),
  };
}
