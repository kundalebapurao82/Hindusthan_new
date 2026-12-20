import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { HttpError } from '../utils/httpError';

export interface BillPurgeResult {
  invoice_no: string;
  order_number: string;
  deleted: Record<string, number>;
}

/**
 * "Save as…" clean-up: once the Excel bill is saved to a folder, every database
 * row of that order inside this tenant is deleted while stock stays deducted.
 */
export async function purgeBillAfterSaveAs(
  tenantId: string,
  invoiceId: string,
  actorId: string
): Promise<BillPurgeResult> {
  return prisma.$transaction(
    async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string; order_id: string; invoice_no: string }>>(
        Prisma.sql`SELECT id, order_id, invoice_no FROM sales_invoices WHERE id = ${invoiceId} AND tenant_id = ${tenantId} FOR UPDATE`
      );
      const invoice = locked[0];
      if (!invoice) throw new HttpError(404, 'This bill was not found. It may already have been deleted.');

      const order = await tx.order.findFirst({
        where: { id: invoice.order_id, tenant_id: tenantId },
        select: { id: true, order_number: true },
      });
      if (!order) throw new HttpError(404, 'The order of this bill was not found');
      await tx.$queryRaw(Prisma.sql`SELECT id FROM orders WHERE id = ${order.id} AND tenant_id = ${tenantId} FOR UPDATE`);

      const [creditNotes, payments, pending] = await Promise.all([
        tx.creditNote.findMany({ where: { invoice_id: invoice.id, tenant_id: tenantId }, select: { id: true } }),
        tx.payment.findMany({ where: { invoice_id: invoice.id, tenant_id: tenantId }, select: { id: true } }),
        tx.pendingOrderItem.findMany({ where: { order_id: order.id, tenant_id: tenantId }, select: { id: true } }),
      ]);
      const relatedIds = [
        order.id,
        invoice.id,
        ...creditNotes.map((c) => c.id),
        ...payments.map((p) => p.id),
        ...pending.map((p) => p.id),
      ];

      const deleted: Record<string, number> = {};
      deleted.credit_note_items = (
        await tx.creditNoteItem.deleteMany({
          where: { tenant_id: tenantId, credit_note_id: { in: creditNotes.map((c) => c.id) } },
        })
      ).count;
      deleted.credit_notes = (await tx.creditNote.deleteMany({ where: { tenant_id: tenantId, invoice_id: invoice.id } })).count;
      deleted.payments = (await tx.payment.deleteMany({ where: { tenant_id: tenantId, invoice_id: invoice.id } })).count;
      deleted.sales_invoice_items = (await tx.salesInvoiceItem.deleteMany({ where: { tenant_id: tenantId, invoice_id: invoice.id } })).count;
      deleted.sales_invoices = (await tx.salesInvoice.deleteMany({ where: { tenant_id: tenantId, id: invoice.id } })).count;
      deleted.pending_order_items = (await tx.pendingOrderItem.deleteMany({ where: { tenant_id: tenantId, order_id: order.id } })).count;
      deleted.order_items = (await tx.orderItem.deleteMany({ where: { tenant_id: tenantId, order_id: order.id } })).count;
      deleted.notifications = (await tx.notification.deleteMany({ where: { tenant_id: tenantId, order_id: order.id } })).count;
      await tx.order.updateMany({ where: { tenant_id: tenantId, parent_order_id: order.id }, data: { parent_order_id: null } });
      deleted.orders = (await tx.order.deleteMany({ where: { tenant_id: tenantId, id: order.id } })).count;
      deleted.activity_logs = await tx.$executeRaw(
        Prisma.sql`DELETE FROM activity_logs
                   WHERE tenant_id = ${tenantId}
                     AND (entity_id IN (${Prisma.join(relatedIds)})
                      OR details_json::text LIKE ${'%' + order.id + '%'}
                      OR details_json::text LIKE ${'%' + order.order_number + '%'})`
      );

      await tx.activityLog.create({
        data: {
          tenant_id: tenantId,
          actor_id: actorId,
          action_type: 'DELETE_BILL_AFTER_SAVE_AS',
          entity_type: 'INVOICE',
          entity_id: null,
          details_json: { invoice_no: invoice.invoice_no },
        },
      });

      return { invoice_no: invoice.invoice_no, order_number: order.order_number, deleted };
    },
    { timeout: 30_000 }
  );
}
