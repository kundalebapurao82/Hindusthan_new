import { Router } from 'express';
import { Role } from '@prisma/client';
import { requireAuth, requireProfileCompleted, requirePermission, requireRole, requireTenant } from '../middleware/auth';
import {
  discardBillDraft,
  getBillWorkspace,
  getBillableVariant,
  previewBill,
  saveBillDraft,
} from '../services/billingService';
import { getEditableProfile, updateOwnProfile } from '../services/authService';
import { listCategories } from '../services/categoryService';
import { listCompanies } from '../services/companyService';
import { getDashboardSummary } from '../services/dashboardService';
import { roleHasPermission } from '../services/permissions';
import {
  billOrderAtomically,
  createWholesalerOrder,
  getOrderDetailById,
} from '../services/fulfillmentService';
import {
  listCompanyProducts,
  listOrderCatalogProducts,
  listStockProducts,
} from '../services/inventoryService';
import { listParties } from '../services/partyService';

export const portalRouter = Router();

portalRouter.get(
  '/dashboard/summary',
  requireAuth,
  requireTenant,
  requireProfileCompleted,
  requireRole(Role.ADMIN, Role.WORKER),
  async (req, res, next) => {
    try {
      const summary = await getDashboardSummary(req.tenantId!);
      res.json(summary);
    } catch (err) {
      next(err);
    }
  }
);

portalRouter.get(
  '/profile/me',
  requireAuth,
  requireProfileCompleted,
  async (req, res, next) => {
    try {
      const result = await getEditableProfile(req.authUser!.id);
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

portalRouter.patch(
  '/profile/me',
  requireAuth,
  requireProfileCompleted,
  async (req, res, next) => {
    try {
      const result = await updateOwnProfile(
        req.authUser!.id,
        req.authUser!.role,
        req.body
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

portalRouter.get(
  '/admin/status',
  requireAuth,
  requireProfileCompleted,
  requireRole(Role.ADMIN),
  (req, res) => {
    res.json({ portal: 'ADMIN', username: req.authUser!.username });
  }
);

portalRouter.get(
  '/worker/status',
  requireAuth,
  requireProfileCompleted,
  requireRole(Role.WORKER, Role.ADMIN),
  (req, res) => {
    res.json({ portal: 'WORKER', username: req.authUser!.username });
  }
);

portalRouter.get(
  '/parties',
  requireAuth,
  requireTenant,
  requireProfileCompleted,
  requireRole(Role.ADMIN, Role.WORKER),
  async (req, res, next) => {
    try {
      const includeInactive =
        req.authUser!.role === Role.ADMIN && req.query.includeInactive === 'true';
      const search =
        typeof req.query.search === 'string'
          ? req.query.search
          : typeof req.query.q === 'string'
            ? req.query.q
            : undefined;
      const includeCounts = req.query.includeCounts !== 'false';
      const parties = await listParties(req.tenantId!, { includeInactive, search, includeCounts });
      res.json({ parties });
    } catch (err) {
      next(err);
    }
  }
);

portalRouter.get(
  '/catalog-products',
  requireAuth,
  requireTenant,
  requireProfileCompleted,
  requireRole(Role.ADMIN, Role.WORKER),
  async (req, res, next) => {
    try {
      const products = await listOrderCatalogProducts(req.tenantId!);
      res.json({ products });
    } catch (err) {
      next(err);
    }
  }
);

portalRouter.get(
  '/companies',
  requireAuth,
  requireTenant,
  requireProfileCompleted,
  requireRole(Role.ADMIN, Role.WORKER),
  async (req, res, next) => {
    try {
      const companies = await listCompanies(req.tenantId!);
      res.json({ companies });
    } catch (err) {
      next(err);
    }
  }
);

portalRouter.get(
  '/companies/:companyId/products',
  requireAuth,
  requireTenant,
  requireProfileCompleted,
  requireRole(Role.ADMIN, Role.WORKER),
  async (req, res, next) => {
    try {
      const result = await listCompanyProducts(
        req.tenantId!,
        String(req.params.companyId),
        req.authUser!.role,
        {
          search:
            typeof req.query.search === 'string'
              ? req.query.search
              : typeof req.query.q === 'string'
                ? req.query.q
                : undefined,
        }
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

portalRouter.get(
  '/categories',
  requireAuth,
  requireTenant,
  requireProfileCompleted,
  requireRole(Role.ADMIN, Role.WORKER),
  async (req, res, next) => {
    try {
      const categories = await listCategories(req.tenantId!);
      res.json({ categories });
    } catch (err) {
      next(err);
    }
  }
);

portalRouter.get(
  '/worker/inventory',
  requireAuth,
  requireTenant,
  requireProfileCompleted,
  requireRole(Role.WORKER, Role.ADMIN),
  requirePermission('inventory.view'),
  async (req, res, next) => {
    try {
      const products = await listStockProducts(req.tenantId!, {
        companyId: typeof req.query.companyId === 'string' ? req.query.companyId : undefined,
        categoryId: typeof req.query.categoryId === 'string' ? req.query.categoryId : undefined,
        productId: typeof req.query.productId === 'string' ? req.query.productId : undefined,
        color: typeof req.query.color === 'string' ? req.query.color : undefined,
        search: typeof req.query.q === 'string' ? req.query.q : undefined,
      });
      res.json({ products });
    } catch (err) {
      next(err);
    }
  }
);

portalRouter.post(
  '/orders',
  requireAuth,
  requireTenant,
  requireProfileCompleted,
  requireRole(Role.ADMIN, Role.WORKER),
  requirePermission('orders.process'),
  async (req, res, next) => {
    try {
      const order = await createWholesalerOrder(req.tenantId!, req.authUser!.id, req.body);
      res.status(201).json({ order });
    } catch (err) {
      next(err);
    }
  }
);

portalRouter.get(
  '/orders/:id',
  requireAuth,
  requireTenant,
  requireProfileCompleted,
  requireRole(Role.ADMIN, Role.WORKER),
  requirePermission('orders.process', 'billing.create', 'invoices.view'),
  async (req, res, next) => {
    try {
      const wantWorkspace =
        req.query.includeWorkspace === '1' &&
        (await roleHasPermission(req.authUser!.role, 'billing.create', req.tenantId!));
      const result = await getOrderDetailById(
        req.tenantId!,
        String(req.params.id),
        { id: req.authUser!.id },
        { includeWorkspace: wantWorkspace }
      );
      const { bill_workspace, ...order } = result;
      res.json({ order, ...(bill_workspace ? { bill_workspace } : {}) });
    } catch (err) {
      next(err);
    }
  }
);

portalRouter.post(
  '/orders/:id/bill',
  requireAuth,
  requireTenant,
  requireProfileCompleted,
  requireRole(Role.ADMIN, Role.WORKER),
  requirePermission('billing.finalize'),
  async (req, res, next) => {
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
  }
);

// --- Bill editor (draft -> live preview -> finalize). The server recalculates every figure. ---

portalRouter.get(
  '/orders/:id/bill-workspace',
  requireAuth,
  requireTenant,
  requireProfileCompleted,
  requireRole(Role.ADMIN, Role.WORKER),
  requirePermission('billing.create'),
  async (req, res, next) => {
    try {
      res.json(await getBillWorkspace(req.tenantId!, String(req.params.id)));
    } catch (err) {
      next(err);
    }
  }
);

portalRouter.post(
  '/orders/:id/bill/preview',
  requireAuth,
  requireTenant,
  requireProfileCompleted,
  requireRole(Role.ADMIN, Role.WORKER),
  requirePermission('billing.create'),
  async (req, res, next) => {
    try {
      res.json({ evaluation: await previewBill(req.tenantId!, String(req.params.id), req.body?.draft) });
    } catch (err) {
      next(err);
    }
  }
);

portalRouter.get(
  '/orders/:id/bill/variants/:variantId',
  requireAuth,
  requireTenant,
  requireProfileCompleted,
  requireRole(Role.ADMIN, Role.WORKER),
  requirePermission('billing.create'),
  async (req, res, next) => {
    try {
      res.json({
        item: await getBillableVariant(
          req.tenantId!,
          String(req.params.id),
          String(req.params.variantId)
        ),
      });
    } catch (err) {
      next(err);
    }
  }
);

portalRouter.put(
  '/orders/:id/bill/draft',
  requireAuth,
  requireTenant,
  requireProfileCompleted,
  requireRole(Role.ADMIN, Role.WORKER),
  requirePermission('billing.create'),
  async (req, res, next) => {
    try {
      const evaluation = await saveBillDraft(
        req.tenantId!,
        String(req.params.id),
        req.body?.draft,
        req.authUser!.id,
        req.authUser!.role
      );
      res.json({ evaluation, saved: true });
    } catch (err) {
      next(err);
    }
  }
);

portalRouter.delete(
  '/orders/:id/bill/draft',
  requireAuth,
  requireTenant,
  requireProfileCompleted,
  requireRole(Role.ADMIN, Role.WORKER),
  requirePermission('billing.create'),
  async (req, res, next) => {
    try {
      res.json(await discardBillDraft(req.tenantId!, String(req.params.id)));
    } catch (err) {
      next(err);
    }
  }
);
