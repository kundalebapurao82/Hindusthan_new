import { Role } from '@prisma/client';
import { Router } from 'express';
import { prisma } from '../lib/prisma';
import { requireAuth, requireProfileCompleted, requirePermission, requireRole, requireTenant } from '../middleware/auth';
import { buildChartData, buildSalesReport, salesReportToCsv, type ReportFilters } from '../services/reportService';
import { generateSalesReportPdf } from '../services/reportPdfService';

export const reportRouter = Router();

reportRouter.use(requireAuth, requireTenant, requireProfileCompleted, requireRole(Role.ADMIN, Role.WORKER));

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const filtersFrom = (query: Record<string, unknown>): ReportFilters => ({
  preset: str(query.preset),
  from: str(query.from),
  to: str(query.to),
  productId: str(query.productId),
  categoryId: str(query.categoryId),
  partyId: str(query.partyId),
});

reportRouter.get('/sales', requirePermission('reports.sales'), async (req, res, next) => {
  try {
    res.json(await buildSalesReport(req.tenantId!, filtersFrom(req.query)));
  } catch (err) {
    next(err);
  }
});

reportRouter.get('/sales/export', requirePermission('reports.sales'), async (req, res, next) => {
  try {
    const report = await buildSalesReport(req.tenantId!, filtersFrom(req.query));
    const base = `Sales-Report_${report.range.from}_to_${report.range.to}`;
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.query.format === 'pdf') {
      const settings = await prisma.shopSettings.findUnique({
        where: { tenant_id: req.tenantId! },
        select: { firm_name: true },
      });
      const pdf = await generateSalesReportPdf(report, settings?.firm_name ?? 'Sales Report');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${base}.pdf"`);
      res.send(pdf);
      return;
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${base}.csv"`);
    res.send(salesReportToCsv(report));
  } catch (err) {
    next(err);
  }
});

reportRouter.get('/charts', requirePermission('reports.graphs'), async (req, res, next) => {
  try {
    res.json(await buildChartData(req.tenantId!, filtersFrom(req.query)));
  } catch (err) {
    next(err);
  }
});

// Filter options (products, categories, parties) for report screens
reportRouter.get('/filters', requirePermission('reports.sales', 'reports.graphs'), async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;
    const [products, categories, parties] = await Promise.all([
      prisma.product.findMany({
        where: { tenant_id: tenantId },
        select: { id: true, name: true, company: { select: { name: true } } },
        orderBy: { name: 'asc' },
      }),
      prisma.category.findMany({
        where: { tenant_id: tenantId },
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
      }),
      prisma.party.findMany({
        where: { tenant_id: tenantId },
        select: { id: true, firm_name: true, is_active: true },
        orderBy: { firm_name: 'asc' },
      }),
    ]);
    res.json({
      products: products.map((p) => ({ id: p.id, label: `${p.name} (${p.company.name})` })),
      categories: categories.map((c) => ({ id: c.id, label: c.name })),
      parties: parties.map((p) => ({ id: p.id, label: p.is_active ? p.firm_name : `${p.firm_name} (inactive)` })),
    });
  } catch (err) {
    next(err);
  }
});
