import { Role } from '@prisma/client';
import { Router } from 'express';
import {
  requireAuth,
  requirePermission,
  requireProfileCompleted,
  requireRole,
  requireTenant,
} from '../middleware/auth';
import {
  deletePayment,
  exportPaymentHistoryExcel,
  exportPartySummariesExcel,
  getPartyPaymentDetail,
  listPartyPaymentSummaries,
  listPayments,
  recordPartyPayment,
  type PartyPaymentSummaryFilters,
  type PaymentHistoryFilters,
} from '../services/paymentService';

export const paymentRouter = Router();

paymentRouter.use(
  requireAuth,
  requireTenant,
  requireProfileCompleted,
  requireRole(Role.ADMIN, Role.WORKER)
);

function parseSummaryFilters(query: Record<string, unknown>): PartyPaymentSummaryFilters {
  const q = typeof query.q === 'string' ? query.q.trim() : undefined;
  const rawStatus = typeof query.status === 'string' ? query.status.trim().toUpperCase() : 'ALL';
  const status =
    rawStatus === 'DUE' || rawStatus === 'SETTLED' || rawStatus === 'ADVANCE' ? rawStatus : 'ALL';
  return { q, status };
}

function parseHistoryFilters(query: Record<string, unknown>): PaymentHistoryFilters {
  const s = (k: string) =>
    typeof query[k] === 'string' && String(query[k]).trim() ? String(query[k]).trim() : undefined;
  return {
    partyId: s('partyId'),
    from: s('from'),
    to: s('to'),
    mode: s('mode'),
    q: s('q'),
  };
}

paymentRouter.get('/party-summaries', requirePermission('payments.view'), async (req, res, next) => {
  try {
    const filters = parseSummaryFilters(req.query);
    res.json(await listPartyPaymentSummaries(req.tenantId!, filters));
  } catch (err) {
    next(err);
  }
});

paymentRouter.get(
  '/export/party-summaries',
  requirePermission('payments.view'),
  async (req, res, next) => {
    try {
      const filters = parseSummaryFilters(req.query);
      const { buffer, filename } = await exportPartySummariesExcel(req.tenantId!, filters);
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`
      );
      res.setHeader('Content-Length', String(buffer.length));
      res.end(buffer);
    } catch (err) {
      next(err);
    }
  }
);

paymentRouter.get('/export/history', requirePermission('payments.view'), async (req, res, next) => {
  try {
    const filters = parseHistoryFilters(req.query);
    const { buffer, filename } = await exportPaymentHistoryExcel(req.tenantId!, filters);
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`
    );
    res.setHeader('Content-Length', String(buffer.length));
    res.end(buffer);
  } catch (err) {
    next(err);
  }
});

paymentRouter.get('/party/:partyId', requirePermission('payments.view'), async (req, res, next) => {
  try {
    res.json(await getPartyPaymentDetail(req.tenantId!, String(req.params.partyId)));
  } catch (err) {
    next(err);
  }
});

paymentRouter.get('/', requirePermission('payments.view'), async (req, res, next) => {
  try {
    const filters = parseHistoryFilters(req.query);
    const payments = await listPayments(req.tenantId!, filters);
    res.json({ payments });
  } catch (err) {
    next(err);
  }
});

paymentRouter.post('/', requirePermission('payments.record'), async (req, res, next) => {
  try {
    const result = await recordPartyPayment(req.tenantId!, req.authUser!.id, req.body);
    res.status(201).json(result);
  } catch (err) {
    next(err);
  }
});

paymentRouter.delete('/:id', requireRole(Role.ADMIN), async (req, res, next) => {
  try {
    res.json(await deletePayment(req.tenantId!, String(req.params.id), req.authUser!.id));
  } catch (err) {
    next(err);
  }
});
