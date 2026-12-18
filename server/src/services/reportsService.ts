import { OrderStatus, TaxType } from '@prisma/client';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { prisma } from '../lib/prisma';
import { sortSizeLabels } from '../utils/sizeOrder';
import { round2 } from './pricingService';
import type { InvoiceSnapshot } from './invoicePdfService';

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export type ReportTab = 'sales-register' | 'party-summary' | 'product-summary' | 'gst-summary';

export interface ReportFilterParams {
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  companyId?: string;
  categoryId?: string;
}

function parseIstDateRange(dateFromRaw?: string, dateToRaw?: string): {
  from: Date;
  to: Date;
  fromLabel: string;
  toLabel: string;
} {
  const nowIst = new Date(Date.now() + IST_OFFSET_MS);
  const y = nowIst.getUTCFullYear();
  const m = nowIst.getUTCMonth();

  const defaultFrom = new Date(Date.UTC(y, m, 1) - IST_OFFSET_MS);
  const defaultTo = new Date(Date.UTC(y, m + 1, 0, 23, 59, 59, 999) - IST_OFFSET_MS);

  let from = defaultFrom;
  let to = defaultTo;

  if (dateFromRaw && /^\d{4}-\d{2}-\d{2}$/.test(dateFromRaw.trim())) {
    const [yy, mm, dd] = dateFromRaw.trim().split('-').map(Number);
    from = new Date(Date.UTC(yy, mm - 1, dd, 0, 0, 0, 0) - IST_OFFSET_MS);
  }
  if (dateToRaw && /^\d{4}-\d{2}-\d{2}$/.test(dateToRaw.trim())) {
    const [yy, mm, dd] = dateToRaw.trim().split('-').map(Number);
    to = new Date(Date.UTC(yy, mm - 1, dd, 23, 59, 59, 999) - IST_OFFSET_MS);
  }

  const fmt = (d: Date) =>
    d.toLocaleDateString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });

  return {
    from,
    to,
    fromLabel: fmt(from),
    toLabel: fmt(to),
  };
}

async function fetchBilledInvoicesInRange(dateFrom?: string, dateTo?: string) {
  const range = parseIstDateRange(dateFrom, dateTo);
  const invoices = await prisma.salesInvoice.findMany({
    where: {
      created_at: { gte: range.from, lte: range.to },
      order: {
        status: { in: [OrderStatus.BILLED, OrderStatus.DISPATCHED] },
      },
    },
    include: {
      order: {
        select: {
          id: true,
          order_number: true,
          status: true,
          party_id: true,
          party: {
            select: {
              id: true,
              firm_name: true,
              owner_name: true,
              gstin: true,
              state: true,
            },
          },
        },
      },
    },
    orderBy: [{ created_at: 'desc' }, { invoice_no: 'desc' }],
  });

  return { range, invoices };
}

export async function getSalesRegisterReport(filters: ReportFilterParams) {
  const { range, invoices } = await fetchBilledInvoicesInRange(filters.dateFrom, filters.dateTo);
  const q = filters.search?.trim().toLowerCase() ?? '';

  const rows = invoices
    .map((inv) => ({
      invoiceId: inv.id,
      invoiceNo: inv.invoice_no,
      invoiceDate: inv.created_at,
      orderId: inv.order_id,
      orderNumber: inv.order.order_number,
      orderStatus: inv.order.status,
      partyId: inv.order.party.id,
      partyName: inv.order.party.firm_name,
      gstin: inv.order.party.gstin || 'Unregistered',
      state: inv.order.party.state,
      taxType: inv.tax_type,
      taxableValue: Number(inv.subtotal),
      cgst: Number(inv.cgst_amount),
      sgst: Number(inv.sgst_amount),
      igst: Number(inv.igst_amount),
      discount: Number(inv.discount_amount),
      roundOff: Number(inv.round_off),
      grandTotal: Number(inv.grand_total),
    }))
    .filter((row) => {
      if (!q) return true;
      return (
        row.invoiceNo.toLowerCase().includes(q) ||
        row.orderNumber.toLowerCase().includes(q) ||
        row.partyName.toLowerCase().includes(q) ||
        row.gstin.toLowerCase().includes(q) ||
        row.state.toLowerCase().includes(q)
      );
    });

  const totals = rows.reduce(
    (acc, r) => ({
      invoiceCount: acc.invoiceCount + 1,
      taxableValue: round2(acc.taxableValue + r.taxableValue),
      cgst: round2(acc.cgst + r.cgst),
      sgst: round2(acc.sgst + r.sgst),
      igst: round2(acc.igst + r.igst),
      discount: round2(acc.discount + r.discount),
      roundOff: round2(acc.roundOff + r.roundOff),
      grandTotal: round2(acc.grandTotal + r.grandTotal),
    }),
    {
      invoiceCount: 0,
      taxableValue: 0,
      cgst: 0,
      sgst: 0,
      igst: 0,
      discount: 0,
      roundOff: 0,
      grandTotal: 0,
    }
  );

  return {
    period: { from: range.from, to: range.to, fromLabel: range.fromLabel, toLabel: range.toLabel },
    rows,
    totals,
  };
}

export async function getPartySummaryReport(filters: ReportFilterParams) {
  const { range, invoices } = await fetchBilledInvoicesInRange(filters.dateFrom, filters.dateTo);
  const q = filters.search?.trim().toLowerCase() ?? '';

  const map = new Map<
    string,
    {
      partyId: string;
      partyName: string;
      state: string;
      gstin: string;
      totalInvoices: number;
      totalPacks: number;
      totalPcs: number;
      taxableValue: number;
      totalGst: number;
      totalBilledValue: number;
    }
  >();

  for (const inv of invoices) {
    const party = inv.order.party;
    if (
      q &&
      !party.firm_name.toLowerCase().includes(q) &&
      !party.gstin.toLowerCase().includes(q) &&
      !party.state.toLowerCase().includes(q)
    ) {
      continue;
    }

    const snap = inv.snapshot_json as unknown as InvoiceSnapshot | null;
    const packs = Number(snap?.totals?.total_packs ?? 0);
    const pcs = Number(snap?.totals?.total_pcs ?? 0);
    const taxable = Number(inv.subtotal);
    const gst = round2(Number(inv.cgst_amount) + Number(inv.sgst_amount) + Number(inv.igst_amount));
    const grand = Number(inv.grand_total);

    const existing = map.get(party.id) ?? {
      partyId: party.id,
      partyName: party.firm_name,
      state: party.state,
      gstin: party.gstin || 'Unregistered',
      totalInvoices: 0,
      totalPacks: 0,
      totalPcs: 0,
      taxableValue: 0,
      totalGst: 0,
      totalBilledValue: 0,
    };

    existing.totalInvoices += 1;
    existing.totalPacks += packs;
    existing.totalPcs += pcs;
    existing.taxableValue = round2(existing.taxableValue + taxable);
    existing.totalGst = round2(existing.totalGst + gst);
    existing.totalBilledValue = round2(existing.totalBilledValue + grand);
    map.set(party.id, existing);
  }

  const rows = Array.from(map.values()).sort(
    (a, b) => b.totalBilledValue - a.totalBilledValue || a.partyName.localeCompare(b.partyName)
  );

  const totals = rows.reduce(
    (acc, r) => ({
      partyCount: acc.partyCount + 1,
      totalInvoices: acc.totalInvoices + r.totalInvoices,
      totalPacks: acc.totalPacks + r.totalPacks,
      totalPcs: acc.totalPcs + r.totalPcs,
      taxableValue: round2(acc.taxableValue + r.taxableValue),
      totalGst: round2(acc.totalGst + r.totalGst),
      totalBilledValue: round2(acc.totalBilledValue + r.totalBilledValue),
    }),
    {
      partyCount: 0,
      totalInvoices: 0,
      totalPacks: 0,
      totalPcs: 0,
      taxableValue: 0,
      totalGst: 0,
      totalBilledValue: 0,
    }
  );

  return {
    period: { from: range.from, to: range.to, fromLabel: range.fromLabel, toLabel: range.toLabel },
    rows,
    totals,
  };
}

export async function getProductSummaryReport(filters: ReportFilterParams) {
  const { range, invoices } = await fetchBilledInvoicesInRange(filters.dateFrom, filters.dateTo);
  const q = filters.search?.trim().toLowerCase() ?? '';

  const [productsMeta, companiesMeta, categoriesMeta] = await Promise.all([
    prisma.product.findMany({
      select: {
        id: true,
        name: true,
        company_id: true,
        category_id: true,
        company: { select: { id: true, name: true } },
        category: { select: { id: true, name: true } },
      },
    }),
    prisma.company.findMany({
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    }),
    prisma.category.findMany({
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    }),
  ]);

  const productMetaById = new Map(productsMeta.map((p) => [p.id, p]));

  const companyMap = new Map<
    string,
    {
      companyId: string;
      companyName: string;
      productKeys: Set<string>;
      totalPacks: number;
      totalPcs: number;
      totalSalesValue: number;
    }
  >();

  const productMap = new Map<
    string,
    {
      productId: string;
      companyId: string;
      companyName: string;
      productName: string;
      categoryId: string;
      categoryName: string;
      sizePacks: Map<string, number>;
      totalPacks: number;
      totalPcs: number;
      totalSalesValue: number;
    }
  >();

  for (const inv of invoices) {
    const snap = inv.snapshot_json as unknown as InvoiceSnapshot | null;
    const lines = Array.isArray(snap?.lines) ? snap.lines : [];

    for (const line of lines) {
      if ((line.packs ?? 0) <= 0 && (line.qty_pcs ?? 0) <= 0) continue;

      const meta = line.product_id ? productMetaById.get(line.product_id) : undefined;
      const companyId = meta?.company_id ?? line.product_name;
      const companyName = meta?.company.name ?? line.product_name;
      const categoryId = meta?.category_id ?? '';
      const categoryName = meta?.category.name ?? 'General';
      const productName = meta?.name ?? line.item_style;
      const productId = meta?.id ?? `${companyName}::${productName}`;

      if (filters.companyId && companyId !== filters.companyId) continue;
      if (filters.categoryId && categoryId !== filters.categoryId) continue;
      if (
        q &&
        !companyName.toLowerCase().includes(q) &&
        !productName.toLowerCase().includes(q) &&
        !categoryName.toLowerCase().includes(q)
      ) {
        continue;
      }

      const packs = Number(line.packs ?? 0);
      const pcs = Number(line.qty_pcs ?? 0);
      const amt = Number(line.taxable_amount ?? 0);
      const sizeLabel = line.size_label || 'Std';

      const compAgg = companyMap.get(companyId) ?? {
        companyId,
        companyName,
        productKeys: new Set<string>(),
        totalPacks: 0,
        totalPcs: 0,
        totalSalesValue: 0,
      };
      compAgg.productKeys.add(productId);
      compAgg.totalPacks += packs;
      compAgg.totalPcs += pcs;
      compAgg.totalSalesValue = round2(compAgg.totalSalesValue + amt);
      companyMap.set(companyId, compAgg);

      const prodAgg = productMap.get(productId) ?? {
        productId,
        companyId,
        companyName,
        productName,
        categoryId,
        categoryName,
        sizePacks: new Map<string, number>(),
        totalPacks: 0,
        totalPcs: 0,
        totalSalesValue: 0,
      };
      prodAgg.sizePacks.set(sizeLabel, (prodAgg.sizePacks.get(sizeLabel) ?? 0) + packs);
      prodAgg.totalPacks += packs;
      prodAgg.totalPcs += pcs;
      prodAgg.totalSalesValue = round2(prodAgg.totalSalesValue + amt);
      productMap.set(productId, prodAgg);
    }
  }

  const companyRows = Array.from(companyMap.values())
    .map((c) => ({
      companyId: c.companyId,
      companyName: c.companyName,
      productsSold: c.productKeys.size,
      totalPacks: c.totalPacks,
      totalPcs: c.totalPcs,
      totalSalesValue: c.totalSalesValue,
    }))
    .sort((a, b) => b.totalSalesValue - a.totalSalesValue || b.totalPacks - a.totalPacks);

  const productRows = Array.from(productMap.values())
    .map((p) => {
      const orderedSizes = sortSizeLabels(Array.from(p.sizePacks.keys()));
      const sizeBreakdown = orderedSizes.map((sz) => ({
        size: sz,
        packs: p.sizePacks.get(sz) ?? 0,
      }));
      return {
        productId: p.productId,
        companyId: p.companyId,
        companyName: p.companyName,
        productName: p.productName,
        categoryId: p.categoryId,
        categoryName: p.categoryName,
        sizeBreakdown,
        sizeBreakdownText: sizeBreakdown.map((s) => `${s.size}: ${s.packs}`).join(', '),
        totalPacks: p.totalPacks,
        totalPcs: p.totalPcs,
        totalSalesValue: p.totalSalesValue,
      };
    })
    .sort((a, b) => b.totalPacks - a.totalPacks || b.totalSalesValue - a.totalSalesValue);

  const companyTotals = companyRows.reduce(
    (acc, r) => ({
      companyCount: acc.companyCount + 1,
      totalPacks: acc.totalPacks + r.totalPacks,
      totalPcs: acc.totalPcs + r.totalPcs,
      totalSalesValue: round2(acc.totalSalesValue + r.totalSalesValue),
    }),
    { companyCount: 0, totalPacks: 0, totalPcs: 0, totalSalesValue: 0 }
  );

  const productTotals = productRows.reduce(
    (acc, r) => ({
      productCount: acc.productCount + 1,
      totalPacks: acc.totalPacks + r.totalPacks,
      totalPcs: acc.totalPcs + r.totalPcs,
      totalSalesValue: round2(acc.totalSalesValue + r.totalSalesValue),
    }),
    { productCount: 0, totalPacks: 0, totalPcs: 0, totalSalesValue: 0 }
  );

  return {
    period: { from: range.from, to: range.to, fromLabel: range.fromLabel, toLabel: range.toLabel },
    companyRows,
    companyTotals,
    productRows,
    productTotals,
    filters: {
      companies: companiesMeta,
      categories: categoriesMeta,
    },
  };
}

export async function getGstSummaryReport(filters: ReportFilterParams) {
  const { range, invoices } = await fetchBilledInvoicesInRange(filters.dateFrom, filters.dateTo);

  const slabMap = new Map<
    string,
    {
      slabLabel: string;
      gstPct: number;
      supplyType: string;
      invoiceIds: Set<string>;
      taxableValue: number;
      cgst: number;
      sgst: number;
      igst: number;
      totalTax: number;
      invoiceTotal: number;
    }
  >();

  const b2bB2cMap = new Map<
    string,
    {
      category: string;
      invoiceCount: number;
      taxableValue: number;
      cgst: number;
      sgst: number;
      igst: number;
      totalTax: number;
      grandTotal: number;
    }
  >([
    [
      'B2B',
      {
        category: 'Registered B2B (Valid GSTIN)',
        invoiceCount: 0,
        taxableValue: 0,
        cgst: 0,
        sgst: 0,
        igst: 0,
        totalTax: 0,
        grandTotal: 0,
      },
    ],
    [
      'B2C',
      {
        category: 'Unregistered / B2C (No GSTIN)',
        invoiceCount: 0,
        taxableValue: 0,
        cgst: 0,
        sgst: 0,
        igst: 0,
        totalTax: 0,
        grandTotal: 0,
      },
    ],
  ]);

  const hsnMap = new Map<
    string,
    {
      hsnCode: string;
      totalPcs: number;
      taxableValue: number;
      cgst: number;
      sgst: number;
      igst: number;
      totalTax: number;
    }
  >();

  for (const inv of invoices) {
    const snap = inv.snapshot_json as unknown as InvoiceSnapshot | null;
    const lines = Array.isArray(snap?.lines) ? snap.lines : [];
    const supplyType =
      inv.tax_type === TaxType.CGST_SGST
        ? 'Intra-State (CGST + SGST)'
        : 'Inter-State (IGST)';

    const gstinClean = (inv.order.party.gstin ?? '').trim();
    const isRegistered = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(gstinClean);
    const bKey = isRegistered ? 'B2B' : 'B2C';
    const bRow = b2bB2cMap.get(bKey)!;
    const invTax = round2(
      Number(inv.cgst_amount) + Number(inv.sgst_amount) + Number(inv.igst_amount)
    );
    bRow.invoiceCount += 1;
    bRow.taxableValue = round2(bRow.taxableValue + Number(inv.subtotal));
    bRow.cgst = round2(bRow.cgst + Number(inv.cgst_amount));
    bRow.sgst = round2(bRow.sgst + Number(inv.sgst_amount));
    bRow.igst = round2(bRow.igst + Number(inv.igst_amount));
    bRow.totalTax = round2(bRow.totalTax + invTax);
    bRow.grandTotal = round2(bRow.grandTotal + Number(inv.grand_total));

    for (const line of lines) {
      if ((line.packs ?? 0) <= 0 && (line.qty_pcs ?? 0) <= 0) continue;
      const gstPct = Number(line.gst_pct ?? 5);
      const slabKey = `${gstPct}::${inv.tax_type}`;
      const slabRow = slabMap.get(slabKey) ?? {
        slabLabel: `${gstPct}% GST`,
        gstPct,
        supplyType,
        invoiceIds: new Set<string>(),
        taxableValue: 0,
        cgst: 0,
        sgst: 0,
        igst: 0,
        totalTax: 0,
        invoiceTotal: 0,
      };
      const taxable = Number(line.taxable_amount ?? 0);
      const cgst = Number(line.cgst_amount ?? 0);
      const sgst = Number(line.sgst_amount ?? 0);
      const igst = Number(line.igst_amount ?? 0);
      const totalTax = Number(line.total_tax ?? round2(cgst + sgst + igst));

      slabRow.invoiceIds.add(inv.id);
      slabRow.taxableValue = round2(slabRow.taxableValue + taxable);
      slabRow.cgst = round2(slabRow.cgst + cgst);
      slabRow.sgst = round2(slabRow.sgst + sgst);
      slabRow.igst = round2(slabRow.igst + igst);
      slabRow.totalTax = round2(slabRow.totalTax + totalTax);
      slabRow.invoiceTotal = round2(slabRow.invoiceTotal + taxable + totalTax);
      slabMap.set(slabKey, slabRow);

      const hsnCode = line.hsn_code || '6212';
      const hsnRow = hsnMap.get(hsnCode) ?? {
        hsnCode,
        totalPcs: 0,
        taxableValue: 0,
        cgst: 0,
        sgst: 0,
        igst: 0,
        totalTax: 0,
      };
      hsnRow.totalPcs += Number(line.qty_pcs ?? 0);
      hsnRow.taxableValue = round2(hsnRow.taxableValue + taxable);
      hsnRow.cgst = round2(hsnRow.cgst + cgst);
      hsnRow.sgst = round2(hsnRow.sgst + sgst);
      hsnRow.igst = round2(hsnRow.igst + igst);
      hsnRow.totalTax = round2(hsnRow.totalTax + totalTax);
      hsnMap.set(hsnCode, hsnRow);
    }
  }

  const slabRows = Array.from(slabMap.values())
    .map((s) => ({
      slabLabel: s.slabLabel,
      gstPct: s.gstPct,
      supplyType: s.supplyType,
      invoiceCount: s.invoiceIds.size,
      taxableValue: s.taxableValue,
      cgst: s.cgst,
      sgst: s.sgst,
      igst: s.igst,
      totalTax: s.totalTax,
      invoiceTotal: s.invoiceTotal,
    }))
    .sort((a, b) => a.gstPct - b.gstPct || a.supplyType.localeCompare(b.supplyType));

  const slabTotals = slabRows.reduce(
    (acc, r) => ({
      taxableValue: round2(acc.taxableValue + r.taxableValue),
      cgst: round2(acc.cgst + r.cgst),
      sgst: round2(acc.sgst + r.sgst),
      igst: round2(acc.igst + r.igst),
      totalTax: round2(acc.totalTax + r.totalTax),
      invoiceTotal: round2(acc.invoiceTotal + r.invoiceTotal),
    }),
    { taxableValue: 0, cgst: 0, sgst: 0, igst: 0, totalTax: 0, invoiceTotal: 0 }
  );

  const b2bVsB2cRows = Array.from(b2bB2cMap.values());
  const hsnRows = Array.from(hsnMap.values()).sort((a, b) =>
    a.hsnCode.localeCompare(b.hsnCode)
  );

  return {
    period: { from: range.from, to: range.to, fromLabel: range.fromLabel, toLabel: range.toLabel },
    slabRows,
    slabTotals,
    b2bVsB2cRows,
    hsnRows,
  };
}

function styleExcelHeaderRow(row: ExcelJS.Row) {
  row.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  row.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF1B2A4A' },
  };
}

export async function exportReportExcelBuffer(
  tab: ReportTab,
  filters: ReportFilterParams & { productView?: 'company' | 'product' }
): Promise<{ buffer: Buffer; filename: string }> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'M/S Hindustan-Brassiers';

  if (tab === 'sales-register') {
    const data = await getSalesRegisterReport(filters);
    const ws = wb.addWorksheet('Sales Register');
    ws.addRow(['Invoice No', 'Invoice Date', 'Party Name', 'Amount']);
    styleExcelHeaderRow(ws.getRow(1));
    for (const r of data.rows) {
      ws.addRow([
        r.invoiceNo,
        new Date(r.invoiceDate).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' }),
        r.partyName,
        r.grandTotal,
      ]);
    }
    const tot = ws.addRow([`TOTAL (${data.totals.invoiceCount} bills)`, '', '', data.totals.grandTotal]);
    tot.font = { bold: true };
    ws.columns.forEach((c) => {
      c.width = 16;
    });
    const out = await wb.xlsx.writeBuffer();
    return { buffer: Buffer.from(out), filename: 'Sales-Register.xlsx' };
  }

  if (tab === 'party-summary') {
    const data = await getPartySummaryReport(filters);
    const ws = wb.addWorksheet('Party Summary');
    ws.addRow(['Party Name', 'Total Bills', 'Total Amount']);
    styleExcelHeaderRow(ws.getRow(1));
    for (const r of data.rows) {
      ws.addRow([r.partyName, r.totalInvoices, r.totalBilledValue]);
    }
    const tot = ws.addRow([`TOTAL (${data.totals.partyCount} Parties)`, data.totals.totalInvoices, data.totals.totalBilledValue]);
    tot.font = { bold: true };
    ws.columns.forEach((c) => {
      c.width = 18;
    });
    const out = await wb.xlsx.writeBuffer();
    return { buffer: Buffer.from(out), filename: 'Party-Wise-Summary.xlsx' };
  }

  if (tab === 'product-summary') {
    const data = await getProductSummaryReport(filters);
    const wsComp = wb.addWorksheet('Company-Wise Summary');
    wsComp.addRow([
      'Company Name',
      'Products Sold',
      'Total Packs Sold',
      'Total Pcs Sold',
      'Total Sales Value',
    ]);
    styleExcelHeaderRow(wsComp.getRow(1));
    for (const r of data.companyRows) {
      wsComp.addRow([r.companyName, r.productsSold, r.totalPacks, r.totalPcs, r.totalSalesValue]);
    }
    const cTot = wsComp.addRow([
      `TOTAL (${data.companyTotals.companyCount})`,
      '',
      data.companyTotals.totalPacks,
      data.companyTotals.totalPcs,
      data.companyTotals.totalSalesValue,
    ]);
    cTot.font = { bold: true };
    wsComp.columns.forEach((c) => {
      c.width = 20;
    });

    const wsProd = wb.addWorksheet('Product-Wise Summary');
    wsProd.addRow([
      'Company',
      'Product / Style',
      'Category',
      'Size-Wise Breakdown (Pkts)',
      'Total Packs',
      'Total Pcs',
      'Total Sales Value',
    ]);
    styleExcelHeaderRow(wsProd.getRow(1));
    for (const r of data.productRows) {
      wsProd.addRow([
        r.companyName,
        r.productName,
        r.categoryName,
        r.sizeBreakdownText,
        r.totalPacks,
        r.totalPcs,
        r.totalSalesValue,
      ]);
    }
    const pTot = wsProd.addRow([
      `TOTAL (${data.productTotals.productCount})`,
      '',
      '',
      '',
      data.productTotals.totalPacks,
      data.productTotals.totalPcs,
      data.productTotals.totalSalesValue,
    ]);
    pTot.font = { bold: true };
    wsProd.columns.forEach((c) => {
      c.width = 22;
    });

    const out = await wb.xlsx.writeBuffer();
    return { buffer: Buffer.from(out), filename: 'Product-Company-Summary.xlsx' };
  }

  // GST Summary
  const data = await getGstSummaryReport(filters);
  const wsSlab = wb.addWorksheet('GST Slab Summary');
  wsSlab.addRow([
    'Slab',
    'Supply Type',
    'Invoices',
    'Taxable Value',
    'CGST',
    'SGST',
    'IGST',
    'Total Tax',
    'Total With Tax',
  ]);
  styleExcelHeaderRow(wsSlab.getRow(1));
  for (const r of data.slabRows) {
    wsSlab.addRow([
      r.slabLabel,
      r.supplyType,
      r.invoiceCount,
      r.taxableValue,
      r.cgst,
      r.sgst,
      r.igst,
      r.totalTax,
      r.invoiceTotal,
    ]);
  }
  const sTot = wsSlab.addRow([
    'TOTAL',
    '',
    '',
    data.slabTotals.taxableValue,
    data.slabTotals.cgst,
    data.slabTotals.sgst,
    data.slabTotals.igst,
    data.slabTotals.totalTax,
    data.slabTotals.invoiceTotal,
  ]);
  sTot.font = { bold: true };
  wsSlab.columns.forEach((c) => {
    c.width = 18;
  });

  const wsB2b = wb.addWorksheet('B2B vs B2C');
  wsB2b.addRow([
    'Category',
    'Invoices',
    'Taxable Value',
    'CGST',
    'SGST',
    'IGST',
    'Total Tax',
    'Grand Total',
  ]);
  styleExcelHeaderRow(wsB2b.getRow(1));
  for (const r of data.b2bVsB2cRows) {
    wsB2b.addRow([
      r.category,
      r.invoiceCount,
      r.taxableValue,
      r.cgst,
      r.sgst,
      r.igst,
      r.totalTax,
      r.grandTotal,
    ]);
  }
  wsB2b.columns.forEach((c) => {
    c.width = 20;
  });

  const wsHsn = wb.addWorksheet('HSN Summary');
  wsHsn.addRow(['HSN Code', 'Total Pcs', 'Taxable Value', 'CGST', 'SGST', 'IGST', 'Total Tax']);
  styleExcelHeaderRow(wsHsn.getRow(1));
  for (const r of data.hsnRows) {
    wsHsn.addRow([r.hsnCode, r.totalPcs, r.taxableValue, r.cgst, r.sgst, r.igst, r.totalTax]);
  }
  wsHsn.columns.forEach((c) => {
    c.width = 18;
  });

  const out = await wb.xlsx.writeBuffer();
  return { buffer: Buffer.from(out), filename: 'GST-Summary-GSTR1.xlsx' };
}

export async function exportReportPdfBuffer(
  tab: ReportTab,
  filters: ReportFilterParams & { productView?: 'company' | 'product' }
): Promise<{ buffer: Buffer; filename: string }> {
  let title = 'Sales Register';
  let periodText = '';
  let headers: string[] = [];
  let colWidths: number[] = [];
  let aligns: Array<'left' | 'right' | 'center'> = [];
  let rows: string[][] = [];
  let totalsRow: string[] | null = null;
  let filename = 'Report.pdf';

  const fmtNum = (n: number) => n.toFixed(2);

  if (tab === 'sales-register') {
    const data = await getSalesRegisterReport(filters);
    title = 'Sales Register Report';
    filename = 'Sales-Register.pdf';
    periodText = `${data.period.fromLabel} to ${data.period.toLabel}`;
    headers = ['Invoice', 'Date', 'Party Name', 'Amount'];
    colWidths = [120, 110, 380, 160];
    aligns = ['left', 'left', 'left', 'right'];
    rows = data.rows.map((r) => [
      r.invoiceNo,
      new Date(r.invoiceDate).toLocaleDateString('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: '2-digit',
        year: '2-digit',
      }),
      r.partyName,
      fmtNum(r.grandTotal),
    ]);
    totalsRow = [`TOTAL (${data.totals.invoiceCount} bills)`, '', '', fmtNum(data.totals.grandTotal)];
  } else if (tab === 'party-summary') {
    const data = await getPartySummaryReport(filters);
    title = 'Party-Wise Sales Summary';
    filename = 'Party-Wise-Summary.pdf';
    periodText = `${data.period.fromLabel} to ${data.period.toLabel}`;
    headers = ['Party Name', 'Total Bills', 'Total Amount'];
    colWidths = [450, 140, 180];
    aligns = ['left', 'right', 'right'];
    rows = data.rows.map((r) => [r.partyName, String(r.totalInvoices), fmtNum(r.totalBilledValue)]);
    totalsRow = [
      `TOTAL (${data.totals.partyCount} parties)`,
      String(data.totals.totalInvoices),
      fmtNum(data.totals.totalBilledValue),
    ];
  } else if (tab === 'product-summary') {
    const data = await getProductSummaryReport(filters);
    if (filters.productView === 'company') {
      title = 'Company-Wise Sales Summary';
      filename = 'Company-Wise-Summary.pdf';
      periodText = `${data.period.fromLabel} to ${data.period.toLabel}`;
      headers = ['Company Name', 'Products Sold', 'Total Packs', 'Total Pcs', 'Sales Value (Rs.)'];
      colWidths = [290, 100, 110, 110, 160];
      aligns = ['left', 'right', 'right', 'right', 'right'];
      rows = data.companyRows.map((r) => [
        r.companyName,
        String(r.productsSold),
        String(r.totalPacks),
        String(r.totalPcs),
        fmtNum(r.totalSalesValue),
      ]);
      totalsRow = [
        `TOTAL (${data.companyTotals.companyCount})`,
        '',
        String(data.companyTotals.totalPacks),
        String(data.companyTotals.totalPcs),
        fmtNum(data.companyTotals.totalSalesValue),
      ];
    } else {
      title = 'Product-Wise Sales Summary';
      filename = 'Product-Wise-Summary.pdf';
      periodText = `${data.period.fromLabel} to ${data.period.toLabel}`;
      headers = ['Company', 'Product / Style', 'Category', 'Size Breakdown', 'Packs', 'Pcs', 'Sales Value'];
      colWidths = [110, 140, 80, 210, 58, 62, 110];
      aligns = ['left', 'left', 'left', 'left', 'right', 'right', 'right'];
      rows = data.productRows.map((r) => [
        r.companyName,
        r.productName,
        r.categoryName,
        r.sizeBreakdownText,
        String(r.totalPacks),
        String(r.totalPcs),
        fmtNum(r.totalSalesValue),
      ]);
      totalsRow = [
        `TOTAL (${data.productTotals.productCount})`,
        '',
        '',
        '',
        String(data.productTotals.totalPacks),
        String(data.productTotals.totalPcs),
        fmtNum(data.productTotals.totalSalesValue),
      ];
    }
  } else {
    const data = await getGstSummaryReport(filters);
    title = 'GST Summary Report (CA / GSTR-1)';
    filename = 'GST-Summary-GSTR1.pdf';
    periodText = `${data.period.fromLabel} to ${data.period.toLabel}`;
    headers = ['Slab', 'Supply Type', 'Invoices', 'Taxable', 'CGST', 'SGST', 'IGST', 'Total Tax', 'With Tax'];
    colWidths = [64, 156, 56, 86, 76, 76, 76, 84, 96];
    aligns = ['left', 'left', 'right', 'right', 'right', 'right', 'right', 'right', 'right'];
    rows = data.slabRows.map((r) => [
      r.slabLabel,
      r.supplyType,
      String(r.invoiceCount),
      fmtNum(r.taxableValue),
      fmtNum(r.cgst),
      fmtNum(r.sgst),
      fmtNum(r.igst),
      fmtNum(r.totalTax),
      fmtNum(r.invoiceTotal),
    ]);
    totalsRow = [
      'TOTAL',
      '',
      '',
      fmtNum(data.slabTotals.taxableValue),
      fmtNum(data.slabTotals.cgst),
      fmtNum(data.slabTotals.sgst),
      fmtNum(data.slabTotals.igst),
      fmtNum(data.slabTotals.totalTax),
      fmtNum(data.slabTotals.invoiceTotal),
    ];
  }

  const buffer = await new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      layout: 'landscape',
      margin: 28,
      info: { Title: title, Author: 'M/S Hindustan-Brassiers' },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const LEFT = 36;
    const NAVY = '#1B2A4A';
    const BORDER = '#CBD5E1';
    const TOTAL_W = colWidths.reduce((s, w) => s + w, 0);

    let y = 28;
    doc.font('Helvetica-Bold').fontSize(14).fillColor(NAVY).text('M/S Hindustan-Brassiers', LEFT, y);
    y += 18;
    doc
      .font('Helvetica-Bold')
      .fontSize(11)
      .fillColor('#334155')
      .text(`${title}  (${periodText})`, LEFT, y);
    y += 20;

    const drawHeader = (topY: number) => {
      doc.rect(LEFT, topY, TOTAL_W, 22).fill(NAVY);
      let cx = LEFT;
      doc.font('Helvetica-Bold').fontSize(8).fillColor('#FFFFFF');
      for (let i = 0; i < headers.length; i += 1) {
        doc.text(headers[i], cx + 4, topY + 6, {
          width: colWidths[i] - 8,
          align: aligns[i],
          lineBreak: false,
          ellipsis: true,
        });
        cx += colWidths[i];
      }
      return topY + 22;
    };

    y = drawHeader(y);

    for (let idx = 0; idx < rows.length; idx += 1) {
      const r = rows[idx];
      if (y > 530) {
        doc.addPage();
        y = 28;
        y = drawHeader(y);
      }
      if (idx % 2 === 1) {
        doc.rect(LEFT, y, TOTAL_W, 20).fill('#F8FAFC');
      }
      doc.rect(LEFT, y, TOTAL_W, 20).strokeColor(BORDER).lineWidth(0.4).stroke();
      let cx = LEFT;
      doc.font('Helvetica').fontSize(8).fillColor('#0F172A');
      for (let i = 0; i < r.length; i += 1) {
        doc.text(r[i], cx + 4, y + 6, {
          width: colWidths[i] - 8,
          align: aligns[i],
          lineBreak: false,
          ellipsis: true,
        });
        cx += colWidths[i];
      }
      y += 20;
    }

    if (totalsRow) {
      doc.rect(LEFT, y, TOTAL_W, 22).fillAndStroke('#E2E8F0', NAVY);
      let cx = LEFT;
      doc.font('Helvetica-Bold').fontSize(8.5).fillColor(NAVY);
      for (let i = 0; i < totalsRow.length; i += 1) {
        doc.text(totalsRow[i], cx + 4, y + 6, {
          width: colWidths[i] - 8,
          align: aligns[i],
          lineBreak: false,
          ellipsis: true,
        });
        cx += colWidths[i];
      }
    }

    doc.end();
  });

  return { buffer, filename };
}
