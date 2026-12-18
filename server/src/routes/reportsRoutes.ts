import { Role } from '@prisma/client';
import { Router } from 'express';
import { requireAuth, requireProfileCompleted, requirePermission, requireRole } from '../middleware/auth';
import {
  exportReportExcelBuffer,
  exportReportPdfBuffer,
  getGstSummaryReport,
  getPartySummaryReport,
  getProductSummaryReport,
  getSalesRegisterReport,
  type ReportTab,
} from '../services/reportsService';
import { HttpError } from '../utils/httpError';

export const reportsRouter = Router();

reportsRouter.use(
  requireAuth,
  requireProfileCompleted,
  requireRole(Role.ADMIN, Role.WORKER)
);

function parseFilters(query: Record<string, unknown>) {
  return {
    dateFrom: typeof query.dateFrom === 'string' ? query.dateFrom : undefined,
    dateTo: typeof query.dateTo === 'string' ? query.dateTo : undefined,
    search: typeof query.search === 'string' ? query.search : undefined,
    companyId: typeof query.companyId === 'string' && query.companyId ? query.companyId : undefined,
    categoryId:
      typeof query.categoryId === 'string' && query.categoryId ? query.categoryId : undefined,
  };
}

reportsRouter.get('/sales-register', requirePermission('reports.sales'), async (req, res, next) => {
  try {
    const report = await getSalesRegisterReport(parseFilters(req.query));
    res.json(report);
  } catch (err) {
    next(err);
  }
});

reportsRouter.get('/party-summary', requirePermission('reports.sales'), async (req, res, next) => {
  try {
    const report = await getPartySummaryReport(parseFilters(req.query));
    res.json(report);
  } catch (err) {
    next(err);
  }
});

reportsRouter.get('/product-summary', requirePermission('reports.sales'), async (req, res, next) => {
  try {
    const report = await getProductSummaryReport(parseFilters(req.query));
    res.json(report);
  } catch (err) {
    next(err);
  }
});

reportsRouter.get('/gst-summary', requirePermission('reports.sales'), async (req, res, next) => {
  try {
    const report = await getGstSummaryReport(parseFilters(req.query));
    res.json(report);
  } catch (err) {
    next(err);
  }
});

reportsRouter.get('/export', requirePermission('reports.sales'), async (req, res, next) => {
  try {
    const tabRaw = typeof req.query.tab === 'string' ? req.query.tab : 'sales-register';
    const formatRaw = typeof req.query.format === 'string' ? req.query.format : 'xlsx';
    const validTabs = new Set<ReportTab>([
      'sales-register',
      'party-summary',
      'product-summary',
      'gst-summary',
    ]);
    if (!validTabs.has(tabRaw as ReportTab)) {
      throw new HttpError(400, 'Invalid report tab');
    }
    const tab = tabRaw as ReportTab;
    const filters = {
      ...parseFilters(req.query),
      productView:
        req.query.productView === 'company' ? ('company' as const) : ('product' as const),
    };

    if (formatRaw === 'pdf') {
      const { buffer, filename } = await exportReportPdfBuffer(tab, filters);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Content-Length', String(buffer.length));
      res.send(buffer);
      return;
    }

    const { buffer, filename } = await exportReportExcelBuffer(tab, filters);
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', String(buffer.length));
    res.send(buffer);
  } catch (err) {
    next(err);
  }
});
