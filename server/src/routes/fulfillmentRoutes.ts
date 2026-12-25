import { Role } from '@prisma/client';
import { Router } from 'express';
import { requireAuth, requireProfileCompleted, requirePermission, requireRole, requireTenant } from '../middleware/auth';
import {
  billOrderAtomically,
  createWholesalerOrder,
  deletePendingOrder,
  deletePendingQueueItem,
  dispatchOrderAtomically,
  listFulfillmentOrders,
  listPendingQueue,
  moveOrderToPendingAtomically,
} from '../services/fulfillmentService';

export const fulfillmentRouter = Router();

fulfillmentRouter.use(
  requireAuth,
  requireTenant,
  requireProfileCompleted,
  requireRole(Role.WORKER, Role.ADMIN)
);

fulfillmentRouter.get('/orders', requirePermission('orders.process', 'billing.create', 'invoices.view'), async (req, res, next) => {
  try {
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const search =
      typeof req.query.search === 'string'
        ? req.query.search
        : typeof req.query.q === 'string'
          ? req.query.q
          : undefined;
    const orders = await listFulfillmentOrders(req.tenantId!, status, search);
    res.json({ orders });
  } catch (err) {
    next(err);
  }
});

fulfillmentRouter.post('/orders', requirePermission('orders.process'), async (req, res, next) => {
  try {
    const order = await createWholesalerOrder(req.tenantId!, req.authUser!.id, req.body);
    res.status(201).json({ order });
  } catch (err) {
    next(err);
  }
});

fulfillmentRouter.post('/orders/:id/bill', requirePermission('billing.finalize'), async (req, res, next) => {
  try {
    const result = await billOrderAtomically(
      req.tenantId!,
      String(req.params.id),
      req.authUser!.id,
      req.body,
      req.authUser!.role
    );
    res.json(result);
  } catch (err) {
    next(err);
  }
});

fulfillmentRouter.post(
  '/orders/:id/move-to-pending',
  requirePermission('orders.process', 'billing.finalize', 'pending.manage'),
  async (req, res, next) => {
    try {
      const result = await moveOrderToPendingAtomically(
        req.tenantId!,
        String(req.params.id),
        req.authUser!.id,
        req.body
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

fulfillmentRouter.post('/orders/:id/dispatch', requirePermission('orders.process'), async (req, res, next) => {
  try {
    const order = await dispatchOrderAtomically(
      req.tenantId!,
      String(req.params.id),
      req.authUser!.id,
      req.body
    );
    res.json({ order });
  } catch (err) {
    next(err);
  }
});

fulfillmentRouter.get('/pending-items', requirePermission('orders.process', 'pending.manage'), async (req, res, next) => {
  try {
    const pendingItems = await listPendingQueue(req.tenantId!);
    res.json({ pendingItems });
  } catch (err) {
    next(err);
  }
});

fulfillmentRouter.delete('/pending-items/:id', requirePermission('pending.manage'), async (req, res, next) => {
  try {
    await deletePendingQueueItem(req.tenantId!, String(req.params.id), req.authUser!.id);
    res.json({ message: 'Pending item deleted' });
  } catch (err) {
    next(err);
  }
});

fulfillmentRouter.delete('/pending-orders/:orderId', requirePermission('pending.manage'), async (req, res, next) => {
  try {
    const result = await deletePendingOrder(req.tenantId!, String(req.params.orderId), req.authUser!.id);
    res.json({ message: 'Pending order items cleared', deletedCount: result.deletedCount });
  } catch (err) {
    next(err);
  }
});
