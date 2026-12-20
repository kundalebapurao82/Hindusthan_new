import { purgeBillAfterSaveAs } from '../services/billPurgeService';
import { emitOrderUpdated, emitPendingUpdated } from '../lib/socketHub';
import { generateTaxInvoiceXlsx } from '../services/invoiceExcelService';
import { OrderStatus, Prisma, Role } from '@prisma/client';
import { Router } from 'express';
import { prisma } from '../lib/prisma';
import { requireAuth, requireProfileCompleted, requirePermission, requireRole, requireTenant } from '../middleware/auth';
import {
  getInvoiceBalances,
  getPartyAccountSummary,
  listInvoicePayments,
  recordInvoicePayment,
} from '../services/paymentService';
import { roleHasPermission } from '../services/permissions';
import {
  generateTaxInvoicePdf,
  type InvoiceSnapshot,
} from '../services/invoicePdfService';
import { HttpError } from '../utils/httpError';

export const invoiceRouter = Router();

invoiceRouter.use(
  requireAuth,
  requireTenant,
  requireProfileCompleted,
  requireRole(Role.ADMIN, Role.WORKER)
);

// Staff need `invoices.view` to see invoices.
invoiceRouter.use(requirePermission('invoices.view'));

invoiceRouter.get('/account-summary', requirePermission('payments.view'), async (req, res, next) => {
  try {
    const partyId = typeof req.query.partyId === 'string' ? req.query.partyId : '';
    if (!partyId) throw new HttpError(400, 'partyId is required');
    res.json({ account: await getPartyAccountSummary(req.tenantId!, partyId) });
  } catch (err) {
    next(err);
  }
});

invoiceRouter.get('/', async (req, res, next) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const invoiceNo =
      typeof req.query.invoiceNo === 'string' ? req.query.invoiceNo.trim() : '';
    const partySearch =
      typeof req.query.party === 'string'
        ? req.query.party.trim()
        : typeof req.query.retailer === 'string'
          ? req.query.retailer.trim()
          : '';
    const dateFromRaw =
      typeof req.query.dateFrom === 'string' ? req.query.dateFrom.trim() : '';
    const dateToRaw =
      typeof req.query.dateTo === 'string' ? req.query.dateTo.trim() : '';
    const minTotalRaw =
      typeof req.query.minTotal === 'string' ? req.query.minTotal.trim() : '';
    const maxTotalRaw =
      typeof req.query.maxTotal === 'string' ? req.query.maxTotal.trim() : '';

    const andConditions: Prisma.SalesInvoiceWhereInput[] = [
      {
        tenant_id: req.tenantId!,
        order: {
          status: { in: [OrderStatus.BILLED, OrderStatus.DISPATCHED] },
        },
      },
    ];

    if (q) {
      andConditions.push({
        OR: [
          { invoice_no: { contains: q, mode: 'insensitive' } },
          { order: { order_number: { contains: q, mode: 'insensitive' } } },
          { order: { party: { firm_name: { contains: q, mode: 'insensitive' } } } },
        ],
      });
    }

    if (invoiceNo) {
      andConditions.push({
        invoice_no: { contains: invoiceNo, mode: 'insensitive' },
      });
    }

    if (partySearch) {
      andConditions.push({
        order: {
          party: {
            OR: [
              { firm_name: { contains: partySearch, mode: 'insensitive' } },
              { owner_name: { contains: partySearch, mode: 'insensitive' } },
            ],
          },
        },
      });
    }

    if (dateFromRaw || dateToRaw) {
      const createdAtFilter: Prisma.DateTimeFilter = {};
      if (dateFromRaw) {
        const fromDate = dateFromRaw.includes('T')
          ? new Date(dateFromRaw)
          : new Date(`${dateFromRaw}T00:00:00.000Z`);
        if (Number.isNaN(fromDate.getTime())) {
          throw new HttpError(400, 'Invalid dateFrom filter');
        }
        createdAtFilter.gte = fromDate;
      }
      if (dateToRaw) {
        const toDate = dateToRaw.includes('T')
          ? new Date(dateToRaw)
          : new Date(`${dateToRaw}T23:59:59.999Z`);
        if (Number.isNaN(toDate.getTime())) {
          throw new HttpError(400, 'Invalid dateTo filter');
        }
        createdAtFilter.lte = toDate;
      }
      andConditions.push({ created_at: createdAtFilter });
    }

    if (minTotalRaw || maxTotalRaw) {
      const totalFilter: Prisma.DecimalFilter = {};
      if (minTotalRaw) {
        const minTotal = Number(minTotalRaw);
        if (!Number.isFinite(minTotal) || minTotal < 0) {
          throw new HttpError(400, 'Invalid minTotal filter');
        }
        totalFilter.gte = new Prisma.Decimal(minTotal.toFixed(2));
      }
      if (maxTotalRaw) {
        const maxTotal = Number(maxTotalRaw);
        if (!Number.isFinite(maxTotal) || maxTotal < 0) {
          throw new HttpError(400, 'Invalid maxTotal filter');
        }
        totalFilter.lte = new Prisma.Decimal(maxTotal.toFixed(2));
      }
      andConditions.push({ grand_total: totalFilter });
    }

    const invoices = await prisma.salesInvoice.findMany({
      where: andConditions.length > 0 ? { AND: andConditions } : undefined,
      select: {
        id: true,
        invoice_no: true,
        order_id: true,
        tax_type: true,
        grand_total: true,
        created_at: true,
        order: {
          select: {
            id: true,
            order_number: true,
            order_type: true,
            status: true,
            party: {
              select: {
                firm_name: true,
                owner_name: true,
                gstin: true,
                state: true,
              },
            },
          },
        },
      },
      orderBy: { created_at: 'desc' },
    });

    const canSeeBalances = await roleHasPermission(req.authUser!.role, 'payments.view', req.tenantId!);
    const balances = canSeeBalances
      ? await getInvoiceBalances(req.tenantId!, invoices.map((i) => i.id))
      : new Map();

    res.json({
      invoices: invoices.map((inv) => ({
        ...(canSeeBalances ? { balance: balances.get(inv.id) ?? null } : {}),
        id: inv.id,
        invoice_no: inv.invoice_no,
        order_id: inv.order_id,
        order_number: inv.order.order_number,
        order_type: inv.order.order_type,
        order_status: inv.order.status,
        tax_type: inv.tax_type,
        grand_total: Number(inv.grand_total),
        created_at: inv.created_at,
        party_firm_name: inv.order.party.firm_name,
        party_gstin: inv.order.party.gstin,
        party_state: inv.order.party.state,
      })),
    });
  } catch (err) {
    next(err);
  }
});

invoiceRouter.get('/:id/payments', requirePermission('payments.view'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const invoice = await prisma.salesInvoice.findFirst({
      where: { id: String(req.params.id), tenant_id: tenantId },
      select: { id: true },
    });
    if (!invoice) throw new HttpError(404, 'Sales invoice not found');
    const [payments, balances] = await Promise.all([
      listInvoicePayments(tenantId, invoice.id),
      getInvoiceBalances(tenantId, [invoice.id]),
    ]);
    res.json({ payments, balance: balances.get(invoice.id) ?? null });
  } catch (err) {
    next(err);
  }
});

invoiceRouter.post('/:id/payments', requirePermission('payments.record'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const payment = await recordInvoicePayment(tenantId, String(req.params.id), req.authUser!.id, req.body);
    const balances = await getInvoiceBalances(tenantId, [String(req.params.id)]);
    res.status(201).json({ payment, balance: balances.get(String(req.params.id)) ?? null });
  } catch (err) {
    next(err);
  }
});

invoiceRouter.get('/:id', async (req, res, next) => {
  try {
    const invoice = await prisma.salesInvoice.findFirst({
      where: { id: String(req.params.id), tenant_id: req.tenantId! },
      include: {
        order: {
          select: {
            status: true,
            no_of_parcels: true,
            transport_name: true,
          },
        },
      },
    });

    if (!invoice) {
      throw new HttpError(404, 'Sales invoice not found');
    }

    res.json({
      invoice: {
        id: invoice.id,
        invoice_no: invoice.invoice_no,
        order_id: invoice.order_id,
        tax_type: invoice.tax_type,
        grand_total: Number(invoice.grand_total),
        created_at: invoice.created_at,
        no_of_parcels: invoice.order.no_of_parcels,
        transport_name: invoice.order.transport_name,
        snapshot: invoice.snapshot_json as unknown as InvoiceSnapshot,
      },
    });
  } catch (err) {
    next(err);
  }
});

// "Save as…" clean-up: the Excel bill was saved to a folder, now delete the bill and its order
invoiceRouter.post('/:id/delete-after-save-as', requirePermission('invoices.delete_after_save_as'), async (req, res, next) => {
  try {
    if (req.body?.confirm !== true) throw new HttpError(400, 'Confirmation is required to delete this bill');
    const tenantId = req.tenantId!;
    const result = await purgeBillAfterSaveAs(tenantId, String(req.params.id), req.authUser!.id);
    emitOrderUpdated(tenantId, { order_id: '', order_number: result.order_number, party_id: '', status: 'DELETED' });
    emitPendingUpdated(tenantId);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

invoiceRouter.get('/:id/xlsx', async (req, res, next) => {
  try {
    const invoice = await prisma.salesInvoice.findFirst({
      where: { id: String(req.params.id), tenant_id: req.tenantId! },
      include: { order: { select: { no_of_parcels: true, transport_name: true } } },
    });
    if (!invoice) throw new HttpError(404, 'Sales invoice not found');
    const buffer = await generateTaxInvoiceXlsx(invoice.snapshot_json as unknown as InvoiceSnapshot, {
      no_of_parcels: invoice.order.no_of_parcels,
      transport_name: invoice.order.transport_name,
    });
    const name = `Invoice-${invoice.invoice_no.replace(/[^a-zA-Z0-9_-]/g, '_')}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name)}`);
    res.setHeader('Content-Length', String(buffer.length));
    res.end(buffer);
  } catch (err) {
    next(err);
  }
});

invoiceRouter.get('/:id/pdf', async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const invoice = await prisma.salesInvoice.findFirst({
      where: { id: String(req.params.id), tenant_id: tenantId },
      include: {
        order: {
          select: {
            status: true,
            no_of_parcels: true,
            transport_name: true,
          },
        },
      },
    });

    if (!invoice) {
      throw new HttpError(404, 'Sales invoice not found');
    }

    const snapshot = invoice.snapshot_json as unknown as InvoiceSnapshot;
    const preparer = invoice.created_by
      ? await prisma.user.findFirst({
          where: { id: invoice.created_by, tenant_id: tenantId },
          select: { username: true, worker_profile: { select: { full_name: true } } },
        })
      : null;
    const pdfBuffer = await generateTaxInvoicePdf(snapshot, {
      no_of_parcels: invoice.order.no_of_parcels,
      transport_name: invoice.order.transport_name,
      prepared_by: preparer ? preparer.worker_profile?.full_name ?? preparer.username : null,
    });

    const safeFilename = `Invoice-${invoice.invoice_no.replace(/[^a-zA-Z0-9_-]/g, '_')}.pdf`;
    const isInline = req.query.inline === '1';

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader(
      'Content-Disposition',
      `${isInline ? 'inline' : 'attachment'}; filename="${safeFilename}"; filename*=UTF-8''${encodeURIComponent(safeFilename)}`
    );
    res.setHeader('Content-Length', String(pdfBuffer.length));
    res.send(pdfBuffer);
  } catch (err) {
    next(err);
  }
});
