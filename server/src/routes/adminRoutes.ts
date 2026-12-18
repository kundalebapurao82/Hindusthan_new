import bcrypt from 'bcryptjs';
import { Prisma, Role } from '@prisma/client';
import { Router } from 'express';
import {
  invalidateAuthUserCache,
  requireAuth,
  requireProfileCompleted,
  requirePermission,
  requireRole,
} from '../middleware/auth';
import {
  assertCanManageRole,
  changeUserRole,
  guardSuperAdminRemoval,
  logUserAdminAction,
  manageableRoles,
} from '../services/userAdminService';
import {
  createCategoryRecord,
  listCategoriesWithProducts,
  updateCategoryRecord,
} from '../services/categoryService';
import {
  getBackupStatus,
  generateLocalSnapshotExport,
  runSupabaseBackup,
} from '../services/backupService';
import {
  createPartyRecord,
  deletePartyRecord,
  listParties,
  updatePartyRecord,
} from '../services/partyService';
import {
  createCompanyRecord,
  deleteCompanyRecord,
  updateCompanyRecord,
} from '../services/companyService';
import {
  createProductRecord,
  deleteProductRecord,
  getStockProductDetail,
  listStockProducts,
  updateProductRecord,
  updateProductStock,
} from '../services/inventoryService';
import {
  createUploadMiddleware,
  toPublicUploadUrl,
  verifyUploadedImagesMagicBytes,
} from '../services/storageService';
import { emitAuditCreated } from '../lib/socketHub';
import { prisma } from '../lib/prisma';
import { HttpError } from '../utils/httpError';
import {
  adminResetPasswordSchema,
  createUserAccountSchema,
  changeUserRoleSchema,
  gstSettingsSchema,
  shopSettingsSchema,
  toggleUserStatusSchema,
} from '../validators/adminSchemas';

export const adminRouter = Router();

// Staff only. Every route below carries its own permission gate, so Super Admin can grant
// individual admin capabilities to Workers without code changes.
adminRouter.use(requireAuth, requireProfileCompleted, requireRole(Role.ADMIN, Role.WORKER));

const companyImageUpload = createUploadMiddleware('companies');
const productImageUpload = createUploadMiddleware('products');
const logoUpload = createUploadMiddleware('logos');
const qrUpload = createUploadMiddleware('qr');

// --- Companies ---

adminRouter.post(
  '/uploads/company-image',
  requirePermission('products.manage'),
  companyImageUpload.single('image'),
  verifyUploadedImagesMagicBytes,
  (req, res, next) => {
    try {
      if (!req.file) {
        throw new HttpError(400, 'Select a company image file (PNG, JPG, WEBP)');
      }
      res.status(201).json({
        image_url: toPublicUploadUrl('companies', req.file.filename),
      });
    } catch (err) {
      next(err);
    }
  }
);

adminRouter.post(
  '/companies',
  requirePermission('products.manage'),
  companyImageUpload.single('image'),
  verifyUploadedImagesMagicBytes,
  async (req, res, next) => {
    try {
      const body = {
        ...req.body,
        ...(req.file ? { image_url: toPublicUploadUrl('companies', req.file.filename) } : {}),
      };
      const company = await createCompanyRecord(body);
      res.status(201).json({ company });
    } catch (err) {
      next(err);
    }
  }
);

adminRouter.patch(
  '/companies/:id',
  requirePermission('products.manage'),
  companyImageUpload.single('image'),
  verifyUploadedImagesMagicBytes,
  async (req, res, next) => {
    try {
      const body = {
        ...req.body,
        ...(req.file ? { image_url: toPublicUploadUrl('companies', req.file.filename) } : {}),
      };
      const company = await updateCompanyRecord(String(req.params.id), body);
      res.json({ company });
    } catch (err) {
      next(err);
    }
  }
);

adminRouter.delete('/companies/:id', requirePermission('products.manage'), async (req, res, next) => {
  try {
    await deleteCompanyRecord(String(req.params.id));
    res.json({ message: 'Company deleted' });
  } catch (err) {
    next(err);
  }
});

// --- Categories ---

adminRouter.get('/categories-with-products', requirePermission('products.manage'), async (_req, res, next) => {
  try {
    const categories = await listCategoriesWithProducts();
    res.json({ categories });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/categories', requirePermission('products.manage'), async (req, res, next) => {
  try {
    const category = await createCategoryRecord(req.body);
    res.status(201).json({ category });
  } catch (err) {
    next(err);
  }
});

adminRouter.patch('/categories/:id', requirePermission('products.manage'), async (req, res, next) => {
  try {
    const category = await updateCategoryRecord(
      String(req.params.id),
      req.body,
      req.authUser!.id
    );
    res.json({ category });
  } catch (err) {
    next(err);
  }
});

// --- Products ---

adminRouter.post(
  '/uploads/product-images',
  requirePermission('products.manage'),
  productImageUpload.array('images', 8),
  verifyUploadedImagesMagicBytes,
  (req, res, next) => {
    try {
      const files = Array.isArray(req.files) ? req.files : [];
      if (files.length === 0) {
        throw new HttpError(400, 'Select at least one image file (PNG, JPG, WEBP)');
      }
      res.status(201).json({
        image_urls: files.map((file) => toPublicUploadUrl('products', file.filename)),
      });
    } catch (err) {
      next(err);
    }
  }
);

adminRouter.post('/products', requirePermission('products.manage'), async (req, res, next) => {
  try {
    const product = await createProductRecord(req.body, req.authUser!.id);
    res.status(201).json({ product });
  } catch (err) {
    next(err);
  }
});

adminRouter.patch('/products/:id', requirePermission('products.manage'), async (req, res, next) => {
  try {
    const product = await updateProductRecord(String(req.params.id), req.body, req.authUser!.id);
    res.json({ product });
  } catch (err) {
    next(err);
  }
});

adminRouter.delete('/products/:id', requirePermission('products.manage'), async (req, res, next) => {
  try {
    await deleteProductRecord(String(req.params.id));
    res.json({ message: 'Product deleted' });
  } catch (err) {
    next(err);
  }
});

// --- Update Stock (Dedicated Admin Stock Management) ---

adminRouter.get('/stock/products', requirePermission('inventory.manage'), async (req, res, next) => {
  try {
    const products = await listStockProducts({
      companyId: typeof req.query.companyId === 'string' ? req.query.companyId : undefined,
      categoryId: typeof req.query.categoryId === 'string' ? req.query.categoryId : undefined,
      productId: typeof req.query.productId === 'string' ? req.query.productId : undefined,
      color: typeof req.query.color === 'string' ? req.query.color : undefined,
      search:
        typeof req.query.search === 'string'
          ? req.query.search
          : typeof req.query.q === 'string'
            ? req.query.q
            : undefined,
    });
    res.json({ products });
  } catch (err) {
    next(err);
  }
});

adminRouter.get('/stock/products/:id', requirePermission('inventory.manage'), async (req, res, next) => {
  try {
    const product = await getStockProductDetail(String(req.params.id));
    res.json({ product });
  } catch (err) {
    next(err);
  }
});

adminRouter.patch('/stock/products/:id', requirePermission('inventory.manage'), async (req, res, next) => {
  try {
    const result = await updateProductStock(
      String(req.params.id),
      req.body,
      req.authUser!.id
    );
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// --- Shop & Invoice Settings, Logo & UPI QR ---

adminRouter.get('/settings', requirePermission('settings.business', 'settings.gst'), async (_req, res, next) => {
  try {
    const settings = await prisma.shopSettings.findUnique({ where: { id: 1 } });
    if (!settings) {
      throw new HttpError(404, 'Shop settings not initialized');
    }
    res.json({ settings });
  } catch (err) {
    next(err);
  }
});

adminRouter.put('/settings', requirePermission('settings.business'), async (req, res, next) => {
  try {
    const parsed = shopSettingsSchema.parse(req.body);
    const settings = await prisma.shopSettings.upsert({
      where: { id: 1 },
      update: {
        firm_name: parsed.firm_name,
        address: parsed.address,
        state: parsed.state,
        gstin: parsed.gstin,
        email: parsed.email ? parsed.email : null,
        mobile: parsed.mobile ? parsed.mobile : null,
        invoice_seq: parsed.invoice_seq,
        invoice_fy: parsed.invoice_fy,
        terms_of_payment: parsed.terms_of_payment,
      },
      create: {
        id: 1,
        firm_name: parsed.firm_name,
        address: parsed.address,
        state: parsed.state,
        gstin: parsed.gstin,
        email: parsed.email ? parsed.email : null,
        mobile: parsed.mobile ? parsed.mobile : null,
        invoice_seq: parsed.invoice_seq,
        invoice_fy: parsed.invoice_fy,
        terms_of_payment: parsed.terms_of_payment,
      },
    });
    res.json({ settings });
  } catch (err) {
    next(err);
  }
});

adminRouter.post(
  '/settings/upload-logo',
  requirePermission('settings.business'),
  logoUpload.single('logo'),
  verifyUploadedImagesMagicBytes,
  async (req, res, next) => {
    try {
      if (!req.file) {
        throw new HttpError(400, 'Logo image file is required');
      }
      const logoUrl = toPublicUploadUrl('logos', req.file.filename);
      const settings = await prisma.shopSettings.update({
        where: { id: 1 },
        data: { logo_url: logoUrl },
      });
      res.json({ settings, logo_url: logoUrl });
    } catch (err) {
      next(err);
    }
  }
);

adminRouter.post(
  '/settings/upload-qr',
  requirePermission('settings.business'),
  qrUpload.single('qr'),
  verifyUploadedImagesMagicBytes,
  async (req, res, next) => {
  try {
    if (!req.file) {
      throw new HttpError(400, 'UPI QR image file is required');
    }
    const qrUrl = toPublicUploadUrl('qr', req.file.filename);
    const settings = await prisma.shopSettings.update({
      where: { id: 1 },
      data: { payment_qr_url: qrUrl },
    });
    res.json({ settings, payment_qr_url: qrUrl });
  } catch (err) {
    next(err);
  }
});

// --- Worker & Retailer Credential Provisioning & Account Management ---

adminRouter.get('/users', requirePermission('workers.manage', 'admins.manage'), async (req, res, next) => {
  try {
    const roles = await manageableRoles(req.authUser!.role);
    const users = await prisma.user.findMany({
      where: { role: { in: roles }, NOT: { id: req.authUser!.id } },
      select: {
        id: true,
        username: true,
        role: true,
        mobile: true,
        profile_completed: true,
        is_active: true,
        created_at: true,
        worker_profile: true,
      },
      orderBy: { created_at: 'desc' },
    });
    res.json({ users });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/users', requirePermission('workers.manage', 'admins.manage'), async (req, res, next) => {
  try {
    const parsed = createUserAccountSchema.parse(req.body);
    await assertCanManageRole(req.authUser!, parsed.role as Role);
    const existing = await prisma.user.findUnique({
      where: { username: parsed.username },
      select: { id: true },
    });
    if (existing) {
      throw new HttpError(409, 'Username already exists');
    }

    const passwordHash = await bcrypt.hash(parsed.password, 12);
    const created = await prisma.user.create({
      data: {
        username: parsed.username,
        password_hash: passwordHash,
        role: parsed.role as Role,
        profile_completed: false,
        is_active: true,
      },
      select: {
        id: true,
        username: true,
        role: true,
        mobile: true,
        profile_completed: true,
        is_active: true,
        created_at: true,
        worker_profile: true,
      },
    });

    await logUserAdminAction(req.authUser!.id, 'CREATE_USER_ACCOUNT', created);
    res.status(201).json({ user: created });
  } catch (err) {
    next(err);
  }
});

adminRouter.patch('/users/:id/status', requirePermission('workers.manage', 'admins.manage'), async (req, res, next) => {
  try {
    const parsed = toggleUserStatusSchema.parse(req.body);
    const targetId = String(req.params.id);
    const target = await prisma.user.findUnique({
      where: { id: targetId },
      select: { id: true, role: true },
    });
    if (!target) {
      throw new HttpError(404, 'User account not found');
    }
    await assertCanManageRole(req.authUser!, target.role, target.id);
    if (!parsed.is_active) await guardSuperAdminRemoval(target.id, target.role);

    const updated = await prisma.user.update({
      where: { id: targetId },
      data: {
        is_active: parsed.is_active,
        // Revoke active sessions immediately on deactivation
        ...(!parsed.is_active ? { token_version: { increment: 1 } } : {}),
      },
      select: {
        id: true,
        username: true,
        role: true,
        mobile: true,
        profile_completed: true,
        is_active: true,
        created_at: true,
        worker_profile: true,
      },
    });

    await logUserAdminAction(
      req.authUser!.id,
      parsed.is_active ? 'ACTIVATE_USER_ACCOUNT' : 'DEACTIVATE_USER_ACCOUNT',
      updated
    );
    invalidateAuthUserCache(targetId);
    res.json({ user: updated });
  } catch (err) {
    next(err);
  }
});

adminRouter.patch('/users/:id/reset-password', requirePermission('workers.manage', 'admins.manage'), async (req, res, next) => {
  try {
    const parsed = adminResetPasswordSchema.parse(req.body);
    const targetId = String(req.params.id);
    const target = await prisma.user.findUnique({
      where: { id: targetId },
      select: { id: true, role: true },
    });
    if (!target) {
      throw new HttpError(404, 'User account not found');
    }
    await assertCanManageRole(req.authUser!, target.role, target.id);

    const passwordHash = await bcrypt.hash(parsed.newPassword, 12);
    await prisma.user.update({
      where: { id: targetId },
      data: {
        password_hash: passwordHash,
        token_version: { increment: 1 },
      },
    });

    const resetTarget = await prisma.user.findUnique({
      where: { id: targetId },
      select: { id: true, username: true, role: true },
    });
    invalidateAuthUserCache(targetId);
    if (resetTarget) await logUserAdminAction(req.authUser!.id, 'RESET_USER_PASSWORD', resetTarget);
    res.json({ message: 'Password reset and previous sessions revoked' });
  } catch (err) {
    next(err);
  }
});

adminRouter.delete('/users/:id', requirePermission('workers.manage', 'admins.manage'), async (req, res, next) => {
  try {
    const targetId = String(req.params.id);
    const actorId = req.authUser!.id;

    const result = await prisma.$transaction(async (tx) => {
      const target = await tx.user.findUnique({
        where: { id: targetId },
        select: { id: true, username: true, role: true },
      });
      if (!target) {
        throw new HttpError(404, 'User account not found');
      }
      await assertCanManageRole(req.authUser!, target.role, target.id);
      if (target.role === Role.SUPER_ADMIN) {
        const others = await tx.user.count({
          where: { role: Role.SUPER_ADMIN, is_active: true, NOT: { id: target.id } },
        });
        if (others === 0) throw new HttpError(409, 'At least one active Super Admin account must remain');
      }

      const [processedOrdersCount, activityLogsCount] = await Promise.all([
        tx.order.count({ where: { processed_by: targetId } }),
        tx.activityLog.count({ where: { actor_id: targetId } }),
      ]);

      if (processedOrdersCount > 0 || activityLogsCount > 0) {
        throw new HttpError(
          409,
          'Cannot permanently delete this account because it has existing orders, invoices, or activity logs. Use Deactivate instead to preserve business records.'
        );
      }

      await tx.user.delete({ where: { id: targetId } });
      invalidateAuthUserCache(targetId);

      const logEntry = await tx.activityLog.create({
        data: {
          actor_id: actorId,
          action_type: 'DELETE_USER_ACCOUNT',
          entity_type: 'USER',
          entity_id: targetId,
          details_json: {
            username: target.username,
            role: target.role,
          },
        },
      });

      return { target, logEntry };
    });

    emitAuditCreated({
      id: result.logEntry.id,
      actor_id: actorId,
      action_type: 'DELETE_USER_ACCOUNT',
      entity_type: 'USER',
      entity_id: targetId,
      details_json: result.logEntry.details_json,
      timestamp: result.logEntry.timestamp.toISOString(),
    });

    res.json({
      message: `Account "${result.target.username}" deleted permanently.`,
      deleted_id: targetId,
    });
  } catch (err) {
    next(err);
  }
});

adminRouter.patch(
  '/users/:id/role',
  requirePermission('admins.manage'),
  async (req, res, next) => {
    try {
      const parsed = changeUserRoleSchema.parse(req.body);
      const user = await changeUserRole(req.authUser!, String(req.params.id), parsed.role as Role);
      res.json({ user });
    } catch (err) {
      next(err);
    }
  }
);


// --- GST slab & credit note numbering (Super Admin by default) ---

adminRouter.put('/settings/gst', requirePermission('settings.gst'), async (req, res, next) => {
  try {
    const parsed = gstSettingsSchema.parse(req.body);
    const before = await prisma.shopSettings.findUnique({ where: { id: 1 } });
    const settings = await prisma.shopSettings.update({
      where: { id: 1 },
      data: {
        gst_slab_threshold: new Prisma.Decimal(parsed.gst_slab_threshold.toFixed(2)),
        gst_rate_low: new Prisma.Decimal(parsed.gst_rate_low.toFixed(2)),
        gst_rate_high: new Prisma.Decimal(parsed.gst_rate_high.toFixed(2)),
        credit_note_prefix: parsed.credit_note_prefix,
        credit_note_seq: parsed.credit_note_seq,
      },
    });
    const logEntry = await prisma.activityLog.create({
      data: {
        actor_id: req.authUser!.id,
        action_type: 'UPDATE_GST_SETTINGS',
        entity_type: 'SETTINGS',
        entity_id: '1',
        details_json: {
          before: before
            ? {
                gst_slab_threshold: Number(before.gst_slab_threshold),
                gst_rate_low: Number(before.gst_rate_low),
                gst_rate_high: Number(before.gst_rate_high),
                credit_note_prefix: before.credit_note_prefix,
                credit_note_seq: before.credit_note_seq,
              }
            : null,
          after: parsed,
        },
      },
    });
    emitAuditCreated({
      id: logEntry.id,
      actor_id: req.authUser!.id,
      action_type: 'UPDATE_GST_SETTINGS',
      entity_type: 'SETTINGS',
      entity_id: '1',
      details_json: logEntry.details_json,
      timestamp: logEntry.timestamp.toISOString(),
    });
    res.json({ settings });
  } catch (err) {
    next(err);
  }
});

// --- Worker Activity Audit Logs ---

adminRouter.get('/audit-logs', requirePermission('audit.view'), async (req, res, next) => {
  try {
    const actionType =
      typeof req.query.actionType === 'string' && req.query.actionType.trim()
        ? req.query.actionType.trim()
        : undefined;
    const actorId =
      typeof req.query.actorId === 'string' && req.query.actorId.trim()
        ? req.query.actorId.trim()
        : undefined;
    const limitRaw = Number(req.query.limit ?? 100);
    const take = Number.isFinite(limitRaw)
      ? Math.min(200, Math.max(1, Math.floor(limitRaw)))
      : 100;

    const logs = await prisma.activityLog.findMany({
      where: {
        ...(actionType ? { action_type: actionType } : {}),
        ...(actorId ? { actor_id: actorId } : {}),
      },
      include: {
        actor: {
          select: {
            id: true,
            username: true,
            role: true,
            worker_profile: {
              select: { full_name: true },
            },
          },
        },
      },
      orderBy: { timestamp: 'desc' },
      take,
    });

    res.json({
      logs: logs.map((l) => ({
        id: l.id,
        actor_id: l.actor_id,
        actor_username: l.actor.username,
        actor_role: l.actor.role,
        actor_name: l.actor.worker_profile?.full_name ?? l.actor.username,
        action_type: l.action_type,
        entity_type: l.entity_type,
        entity_id: l.entity_id,
        details_json: l.details_json,
        timestamp: l.timestamp,
      })),
    });
  } catch (err) {
    next(err);
  }
});

// --- Parties (Retailers Master Directory) ---

adminRouter.get('/parties', requirePermission('parties.manage'), async (req, res, next) => {
  try {
    const includeInactive = req.query.includeInactive === 'true';
    const search = typeof req.query.search === 'string' ? req.query.search : undefined;
    const parties = await listParties({ includeInactive, search });
    res.json({ parties });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/parties', requirePermission('parties.manage'), async (req, res, next) => {
  try {
    const party = await createPartyRecord(req.body, req.authUser!.id);
    res.status(201).json({ party });
  } catch (err) {
    next(err);
  }
});

adminRouter.patch('/parties/:id', requirePermission('parties.manage'), async (req, res, next) => {
  try {
    const party = await updatePartyRecord(String(req.params.id), req.body, req.authUser!.id);
    res.json({ party });
  } catch (err) {
    next(err);
  }
});

adminRouter.delete('/parties/:id', requirePermission('parties.manage'), async (req, res, next) => {
  try {
    const result = await deletePartyRecord(String(req.params.id), req.authUser!.id);
    res.json({
      message: `Party "${result.firm_name}" deleted permanently.`,
      deleted_id: result.deleted_id,
    });
  } catch (err) {
    next(err);
  }
});

// --- Database Backups (Local Snapshot & Supabase Sync) ---

adminRouter.get('/backup/status', requirePermission('backups.manage'), async (_req, res, next) => {
  try {
    const status = await getBackupStatus();
    res.json(status);
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/backup/supabase', requirePermission('backups.manage'), async (_req, res, next) => {
  try {
    const result = await runSupabaseBackup('MANUAL');
    res.status(result.ok ? 200 : result.offline ? 503 : 400).json(result);
  } catch (err) {
    next(err);
  }
});

adminRouter.get('/backup/download', requirePermission('backups.manage'), async (_req, res, next) => {
  try {
    const { filename, jsonBuffer } = await generateLocalSnapshotExport();
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(jsonBuffer);
  } catch (err) {
    next(err);
  }
});
