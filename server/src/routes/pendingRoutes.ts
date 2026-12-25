import { Role } from '@prisma/client';
import { Router } from 'express';
import { requireAuth, requireProfileCompleted, requirePermission, requireRole, requireTenant } from '../middleware/auth';
import {
  buildMasterPendingMatrix,
  countMasterPendingItems,
  deleteMasterPendingItem,
  deletePendingItemsByParty,
  deletePendingItemsByProduct,
  exportMasterPendingMatrixPdf,
  exportMasterPendingMatrixXlsx,
  listMasterPendingItems,
  type MasterPendingFilters,
} from '../services/pendingService';

export const pendingRouter = Router();

pendingRouter.use(
  requireAuth,
  requireTenant,
  requireProfileCompleted,
  requireRole(Role.ADMIN, Role.WORKER)
);

function parsePendingFilters(
  query: Record<string, unknown>
): MasterPendingFilters & { groupByColor: boolean } {
  const s = (k: string) =>
    typeof query[k] === 'string' && String(query[k]).trim() ? String(query[k]).trim() : undefined;
  const partyIdRaw = s('partyId') ?? s('retailerId');
  const searchRaw = s('search') ?? s('q');
  const groupByColor = query.groupByColor === 'true' || query.groupByColor === '1';

  return {
    companyId: s('companyId'),
    partyId: partyIdRaw,
    productId: s('productId'),
    size: s('size'),
    search: searchRaw,
    groupByColor,
  };
}

pendingRouter.get('/count', async (req, res, next) => {
  try {
    const count = await countMasterPendingItems(req.tenantId!);
    res.json({ count });
  } catch (err) {
    next(err);
  }
});

pendingRouter.get('/matrix', async (req, res, next) => {
  try {
    const filters = parsePendingFilters(req.query);
    res.json(await buildMasterPendingMatrix(req.tenantId!, filters));
  } catch (err) {
    next(err);
  }
});

pendingRouter.get('/export/matrix.xlsx', async (req, res, next) => {
  try {
    const filters = parsePendingFilters(req.query);
    const { buffer, filename } = await exportMasterPendingMatrixXlsx(req.tenantId!, filters);
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', String(buffer.length));
    res.end(buffer);
  } catch (err) {
    next(err);
  }
});

pendingRouter.get('/export/matrix.pdf', async (req, res, next) => {
  try {
    const filters = parsePendingFilters(req.query);
    const { buffer, filename } = await exportMasterPendingMatrixPdf(req.tenantId!, filters);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', String(buffer.length));
    res.send(buffer);
  } catch (err) {
    next(err);
  }
});

pendingRouter.get('/', async (req, res, next) => {
  try {
    const filters = parsePendingFilters(req.query);
    const result = await listMasterPendingItems(req.tenantId!, {
      companyId: filters.companyId,
      partyId: filters.partyId,
      productId: filters.productId,
      size: filters.size,
      search: filters.search,
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

pendingRouter.delete('/party/:partyId', requirePermission('pending.manage'), async (req, res, next) => {
  try {
    const result = await deletePendingItemsByParty(
      req.tenantId!,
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
      req.tenantId!,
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
    await deleteMasterPendingItem(req.tenantId!, String(req.params.id), req.authUser!.id);
    res.json({ message: 'Pending item deleted' });
  } catch (err) {
    next(err);
  }
});
