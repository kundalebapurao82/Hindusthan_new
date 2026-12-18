import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { HttpError } from '../utils/httpError';

export interface BillPurgeResult {
  invoice_no: string;
  order_number: string;
  deleted: Record<string, number>;
}

/**
 * "Save as…" clean-up, as the client asked: once the Excel bill is saved to a folder, every database
 * row of that order is deleted (order, order items, Master Pending lines, invoice, invoice lines,
 * payments, credit notes, notifications and audit entries that point at them).
 *
 * Stock is NOT touched: the packs sold stay deducted. This cannot be undone. One audit entry records
 * who deleted which invoice number (no amounts, no order id) so a deletion can always be explained.
 */
export async function purgeBillAfterSaveAs(invoiceId: string, actorId: string): Promise<BillPurgeResult> {
  return prisma.$transaction(
    async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string; order_id: string; invoice_no: string }>>(
        Prisma.sql`SELECT id, order_id, invoice_no FROM sales_invoices WHERE id = ${invoiceId} FOR UPDATE`
      );
      const invoice = locked[0];
      if (!invoice) throw new HttpError(404, 'This bill was not found. It may already have been deleted.');

      const order = await tx.order.findUnique({
        where: { id: invoice.order_id },
        select: { id: true, order_number: true },
      });
      if (!order) throw new HttpError(404, 'The order of this bill was not found');
      await tx.$queryRaw(Prisma.sql`SELECT id FROM orders WHERE id = ${order.id} FOR UPDATE`);

      const [creditNotes, payments, pending] = await Promise.all([
        tx.creditNote.findMany({ where: { invoice_id: invoice.id }, select: { id: true } }),
        tx.payment.findMany({ where: { invoice_id: invoice.id }, select: { id: true } }),
        tx.pendingOrderItem.findMany({ where: { order_id: order.id }, select: { id: true } }),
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
        await tx.creditNoteItem.deleteMany({ where: { credit_note_id: { in: creditNotes.map((c) => c.id) } } })
      ).count;
      deleted.credit_notes = (await tx.creditNote.deleteMany({ where: { invoice_id: invoice.id } })).count;
      deleted.payments = (await tx.payment.deleteMany({ where: { invoice_id: invoice.id } })).count;
      deleted.sales_invoice_items = (await tx.salesInvoiceItem.deleteMany({ where: { invoice_id: invoice.id } })).count;
      deleted.sales_invoices = (await tx.salesInvoice.deleteMany({ where: { id: invoice.id } })).count;
      deleted.pending_order_items = (await tx.pendingOrderItem.deleteMany({ where: { order_id: order.id } })).count;
      deleted.order_items = (await tx.orderItem.deleteMany({ where: { order_id: order.id } })).count;
      deleted.notifications = (await tx.notification.deleteMany({ where: { order_id: order.id } })).count;
      // Additional orders that pointed at this one keep existing, without the link
      await tx.order.updateMany({ where: { parent_order_id: order.id }, data: { parent_order_id: null } });
      deleted.orders = (await tx.order.deleteMany({ where: { id: order.id } })).count;
      deleted.activity_logs = await tx.$executeRaw(
        Prisma.sql`DELETE FROM activity_logs
                   WHERE entity_id IN (${Prisma.join(relatedIds)})
                      OR details_json::text LIKE ${'%' + order.id + '%'}
                      OR details_json::text LIKE ${'%' + order.order_number + '%'}`
      );

      await tx.activityLog.create({
        data: {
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
