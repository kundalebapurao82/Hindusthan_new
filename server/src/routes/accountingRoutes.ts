import { Prisma, Role } from '@prisma/client';
import { Router } from 'express';
import { prisma } from '../lib/prisma';
import { emitAuditCreated } from '../lib/socketHub';
import { requireAuth, requirePermission, requireProfileCompleted, requireRole } from '../middleware/auth';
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
import { HttpError } from '../utils/httpError';
import {
  REPORT_KEYS,
  accountingConfigSchema,
  accountingFiltersSchema,
  type AccountingReportKey,
} from '../validators/accountingSchemas';

export const accountingRouter = Router();

accountingRouter.use(requireAuth, requireProfileCompleted, requirePermission('accounting.export'));

function parseReportKey(raw: string): AccountingReportKey {
  if ((REPORT_KEYS as readonly string[]).includes(raw)) {
    return raw as AccountingReportKey;
  }
  throw new HttpError(400, `Unknown accounting report "${raw}"`);
}

function parseFilters(query: Record<string, unknown>) {
  return accountingFiltersSchema.parse({
    from: typeof query.from === 'string' ? query.from : undefined,
    to: typeof query.to === 'string' ? query.to : undefined,
    partyId: typeof query.partyId === 'string' && query.partyId.trim() ? query.partyId.trim() : undefined,
    customerType: typeof query.customerType === 'string' ? query.customerType : undefined,
    supplyType: typeof query.supplyType === 'string' ? query.supplyType : undefined,
    gstRate: typeof query.gstRate === 'string' ? query.gstRate : undefined,
    preset: typeof query.preset === 'string' && query.preset.trim() ? query.preset.trim() : undefined,
    mode: typeof query.mode === 'string' ? query.mode : undefined,
    partyScope: typeof query.partyScope === 'string' ? query.partyScope : undefined,
    format: typeof query.format === 'string' ? query.format : undefined,
    page: query.page,
    pageSize: query.pageSize,
  });
}

accountingRouter.get('/overview', async (req, res, next) => {
  try {
    const filters = parseFilters(req.query);
    res.json(await getAccountingOverview(filters));
  } catch (err) {
    next(err);
  }
});

accountingRouter.get('/config', async (_req, res, next) => {
  try {
    res.json({ config: await readAccountingConfigSafe() });
  } catch (err) {
    next(err);
  }
});

accountingRouter.put('/config', requireRole(Role.ADMIN), async (req, res, next) => {
  try {
    const parsed = accountingConfigSchema.parse(req.body);
    await ensureAccountingConfigColumn();
    await prisma.shopSettings.upsert({
      where: { id: 1 },
      update: { accounting_config_json: parsed as unknown as Prisma.InputJsonValue },
      create: { id: 1, accounting_config_json: parsed as unknown as Prisma.InputJsonValue },
    });
    const log = await prisma.activityLog.create({
      data: {
        actor_id: req.authUser!.id,
        action_type: 'UPDATE_ACCOUNTING_CONFIG',
        entity_type: 'SHOP_SETTINGS',
        entity_id: '1',
        details_json: parsed as unknown as Prisma.InputJsonValue,
      },
    });
    emitAuditCreated({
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
    res.json(await previewAccountingReport(reportKey, filters));
  } catch (err) {
    next(err);
  }
});

accountingRouter.get('/export/complete-pack', async (req, res, next) => {
  try {
    const filters = parseFilters(req.query);
    const { buffer, filename } = await exportCompleteAccountingZip(filters);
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
    const { buffer, filename, contentType } = await exportAccountingReportBuffer(reportKey, filters);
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
