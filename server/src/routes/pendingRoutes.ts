import { Role } from '@prisma/client';
import { Router } from 'express';
import { requireAuth, requireProfileCompleted, requirePermission, requireRole } from '../middleware/auth';
import {
  countMasterPendingItems,
  deleteMasterPendingItem,
  deletePendingItemsByParty,
  deletePendingItemsByProduct,
  listMasterPendingItems,
} from '../services/pendingService';

export const pendingRouter = Router();

pendingRouter.use(
  requireAuth,
  requireProfileCompleted,
  requireRole(Role.ADMIN, Role.WORKER)
);

pendingRouter.get('/count', async (_req, res, next) => {
  try {
    const count = await countMasterPendingItems();
    res.json({ count });
  } catch (err) {
    next(err);
  }
});

pendingRouter.get('/', async (req, res, next) => {
  try {
    const partyIdRaw =
      typeof req.query.partyId === 'string' && req.query.partyId
        ? req.query.partyId
        : typeof req.query.retailerId === 'string' && req.query.retailerId
          ? req.query.retailerId
          : undefined;
    const result = await listMasterPendingItems({
      partyId: partyIdRaw,
      productId:
        typeof req.query.productId === 'string' && req.query.productId
          ? req.query.productId
          : undefined,
      size: typeof req.query.size === 'string' && req.query.size ? req.query.size : undefined,
      search:
        typeof req.query.search === 'string'
          ? req.query.search
          : typeof req.query.q === 'string'
            ? req.query.q
            : undefined,
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

pendingRouter.delete('/party/:partyId', requirePermission('pending.manage'), async (req, res, next) => {
  try {
    const result = await deletePendingItemsByParty(
      String(req.params.partyId),
      req.authUser!.id,
      {
        productId:
          typeof req.query.productId === 'string' && req.query.productId
            ? req.query.productId
            : undefined,
        size: typeof req.query.size === 'string' && req.query.size ? req.query.size : undefined,
      }
    );
    res.json({
      message: 'Cleared pending items for party',
      deletedCount: result.deletedCount,
      clearedPacks: result.clearedPacks,
    });
  } catch (err) {
    next(err);
  }
});

pendingRouter.delete('/product/:productId', requirePermission('pending.manage'), async (req, res, next) => {
  try {
    const partyIdRaw =
      typeof req.query.partyId === 'string' && req.query.partyId
        ? req.query.partyId
        : typeof req.query.retailerId === 'string' && req.query.retailerId
          ? req.query.retailerId
          : undefined;
    const result = await deletePendingItemsByProduct(
      String(req.params.productId),
      req.authUser!.id,
      {
        partyId: partyIdRaw,
        size: typeof req.query.size === 'string' && req.query.size ? req.query.size : undefined,
      }
    );
    res.json({
      message: 'Cleared pending items for product',
      deletedCount: result.deletedCount,
      clearedPacks: result.clearedPacks,
    });
  } catch (err) {
    next(err);
  }
});

pendingRouter.delete('/:id', requirePermission('pending.manage'), async (req, res, next) => {
  try {
    await deleteMasterPendingItem(String(req.params.id), req.authUser!.id);
    res.json({ message: 'Pending item deleted' });
  } catch (err) {
    next(err);
  }
});
