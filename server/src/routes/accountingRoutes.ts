import { Prisma, Role } from '@prisma/client';
import { Router } from 'express';
import multer from 'multer';
import { prisma } from '../lib/prisma';
import { emitAuditCreated } from '../lib/socketHub';
import { requireAuth, requirePermission, requireProfileCompleted, requireRole, requireTenant } from '../middleware/auth';
import {
  exportAccountingReportBuffer,
  exportCompleteAccountingZip,
  getAccountingOverview,
  previewAccountingReport,
} from '../services/accountingExportService';
import {
  ensureAccountingConfigColumn,
  readAccountingConfigSafe,
} from '../services/accountingNormalizer';
import {
  generateCollectionReminderPdf,
  reconcileGstr2bUpload,
} from '../services/miracleReportsService';
import { HttpError } from '../utils/httpError';
import {
  REPORT_KEYS,
  accountingConfigSchema,
  accountingFiltersSchema,
  type AccountingReportKey,
} from '../validators/accountingSchemas';

const gstr2bUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

export const accountingRouter = Router();

accountingRouter.use(requireAuth, requireTenant, requireProfileCompleted, requirePermission('accounting.export'));

function parseReportKey(raw: string): AccountingReportKey {
  if ((REPORT_KEYS as readonly string[]).includes(raw)) {
    return raw as AccountingReportKey;
  }
  throw new HttpError(400, `Unknown accounting report "${raw}"`);
}

function parseFilters(query: Record<string, unknown>) {
  const s = (k: string) =>
    typeof query[k] === 'string' && String(query[k]).trim() ? String(query[k]).trim() : undefined;
  return accountingFiltersSchema.parse({
    from: s('from'),
    to: s('to'),
    partyId: s('partyId'),
    supplierId: s('supplierId'),
    bankAccountId: s('bankAccountId'),
    accountGroup: s('accountGroup'),
    city: s('city'),
    state: s('state'),
    companyId: s('companyId'),
    categoryId: s('categoryId'),
    productId: s('productId'),
    customerType: s('customerType'),
    supplyType: s('supplyType'),
    gstRate: s('gstRate'),
    paymentMode: s('paymentMode'),
    voucherType: s('voucherType'),
    preset: s('preset'),
    mode: s('mode'),
    viewMode: s('viewMode'),
    slowDays: query.slowDays,
    search: s('search') ?? s('q'),
    q: s('q'),
    accountName: s('accountName'),
    columnFilters: s('columnFilters'),
    partyScope: s('partyScope'),
    format: s('format'),
    page: query.page,
    pageSize: query.pageSize,
  });
}

accountingRouter.get('/overview', async (req, res, next) => {
  try {
    const filters = parseFilters(req.query);
    res.json(await getAccountingOverview(req.tenantId!, filters));
  } catch (err) {
    next(err);
  }
});

accountingRouter.get('/config', async (req, res, next) => {
  try {
    res.json({ config: await readAccountingConfigSafe(req.tenantId!) });
  } catch (err) {
    next(err);
  }
});

accountingRouter.put('/config', requireRole(Role.ADMIN), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const parsed = accountingConfigSchema.parse(req.body);
    await ensureAccountingConfigColumn();
    const settings = await prisma.shopSettings.upsert({
      where: { tenant_id: tenantId },
      update: { accounting_config_json: parsed as unknown as Prisma.InputJsonValue },
      create: { tenant_id: tenantId, accounting_config_json: parsed as unknown as Prisma.InputJsonValue },
      select: { id: true },
    });
    const log = await prisma.activityLog.create({
      data: {
        tenant_id: tenantId,
        actor_id: req.authUser!.id,
        action_type: 'UPDATE_ACCOUNTING_CONFIG',
        entity_type: 'SHOP_SETTINGS',
        entity_id: settings.id,
        details_json: parsed as unknown as Prisma.InputJsonValue,
      },
    });
    emitAuditCreated(tenantId, {
      id: log.id,
      actor_id: req.authUser!.id,
      action_type: log.action_type,
      entity_type: log.entity_type,
      entity_id: log.entity_id,
      details_json: log.details_json,
      timestamp: log.timestamp.toISOString(),
    });
    res.json({ config: parsed });
  } catch (err) {
    next(err);
  }
});

accountingRouter.get('/preview/:reportKey', async (req, res, next) => {
  try {
    const reportKey = parseReportKey(String(req.params.reportKey));
    const filters = parseFilters(req.query);
    res.json(await previewAccountingReport(req.tenantId!, reportKey, filters));
  } catch (err) {
    next(err);
  }
});

accountingRouter.post(
  '/gstr2b-reconcile',
  gstr2bUpload.single('file'),
  async (req, res, next) => {
    try {
      if (!req.file) throw new HttpError(400, 'Upload a GSTR-2B CSV, Excel, or JSON file');
      const from = typeof req.body?.from === 'string' ? req.body.from : undefined;
      const to = typeof req.body?.to === 'string' ? req.body.to : undefined;
      res.json(
        await reconcileGstr2bUpload(
          req.tenantId!,
          { buffer: req.file.buffer, originalname: req.file.originalname },
          from,
          to
        )
      );
    } catch (err) {
      next(err);
    }
  }
);

accountingRouter.get('/export/collection-reminder', async (req, res, next) => {
  try {
    const partyId = typeof req.query.partyId === 'string' ? req.query.partyId.trim() : '';
    if (!partyId) throw new HttpError(400, 'Select a Party to generate a collection reminder letter');
    const to = typeof req.query.to === 'string' ? req.query.to.trim() : undefined;
    const { buffer, filename } = await generateCollectionReminderPdf(req.tenantId!, partyId, to);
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

accountingRouter.get('/export/complete-pack', async (req, res, next) => {
  try {
    const filters = parseFilters(req.query);
    const { buffer, filename } = await exportCompleteAccountingZip(req.tenantId!, filters);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', String(buffer.length));
    res.send(buffer);
  } catch (err) {
    next(err);
  }
});

accountingRouter.get('/export/:reportKey', async (req, res, next) => {
  try {
    const reportKey = parseReportKey(String(req.params.reportKey));
    const filters = parseFilters(req.query);
    const { buffer, filename, contentType } = await exportAccountingReportBuffer(
      req.tenantId!,
      reportKey,
      filters
    );
    res.setHeader('Content-Type', contentType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', String(buffer.length));
    res.send(buffer);
  } catch (err) {
    next(err);
  }
});
