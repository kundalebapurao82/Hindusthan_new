import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { prisma } from '../lib/prisma';
import { emitAuditCreated, emitPendingUpdated } from '../lib/socketHub';
import { HttpError } from '../utils/httpError';
import { sortSizeLabels } from '../utils/sizeOrder';
import { deletePendingQueueItem } from './fulfillmentService';

export interface MasterPendingFilters {
  companyId?: string;
  partyId?: string;
  productId?: string;
  size?: string;
  search?: string;
}

export interface PendingMatrixBreakdownEntry {
  partyId: string;
  partyName: string;
  orderCode: string;
  orderId: string;
  color: string;
  packs: number;
  stockPacks: number;
}

export interface PendingMatrixRow {
  rowKey: string;
  companyId: string;
  companyName: string;
  productId: string;
  productName: string;
  color: string | null;
  piecesPerPack: number;
  sizeTotals: Record<string, number>;
  sizeBreakdowns: Record<string, PendingMatrixBreakdownEntry[]>;
  totalPendingPacks: number;
  totalPendingPieces: number;
  partyCount: number;
}

export interface MasterPendingMatrixResult {
  groupByColor: boolean;
  sizes: string[];
  rows: PendingMatrixRow[];
  totals: {
    columnTotals: Record<string, number>;
    grandTotalPacks: number;
    grandTotalPieces: number;
    totalRows: number;
  };
  filters: {
    companies: Array<{ id: string; name: string }>;
    parties: Array<{ id: string; firmName: string; ownerName: string }>;
    products: Array<{ id: string; name: string; companyName: string }>;
    sizes: string[];
  };
}

function formatDateDdMmYyyy(d: Date = new Date()): string {
  const ist = new Date(d.getTime() + 330 * 60_000);
  const dd = String(ist.getUTCDate()).padStart(2, '0');
  const mm = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = ist.getUTCFullYear();
  return `${dd}-${mm}-${yyyy}`;
}

async function fetchFilteredPendingData(tenantId: string, filters: MasterPendingFilters = {}) {
  const rows = await prisma.pendingOrderItem.findMany({
    where: { tenant_id: tenantId, unfulfilled_packs: { gt: 0 } },
    include: {
      order: {
        select: {
          id: true,
          order_number: true,
          status: true,
          created_at: true,
        },
      },
      party: {
        select: {
          id: true,
          firm_name: true,
          owner_name: true,
          mobile: true,
        },
      },
      variant: {
        select: {
          id: true,
          color: true,
          size: true,
          stock_packs: true,
          product: {
            select: {
              id: true,
              name: true,
              pieces_per_pack: true,
              image_urls: true,
              company: {
                select: {
                  id: true,
                  name: true,
                },
              },
            },
          },
        },
      },
    },
    orderBy: { created_at: 'desc' },
  });

  const companyMap = new Map<string, { id: string; name: string }>();
  const partyMap = new Map<string, { id: string; firmName: string; ownerName: string }>();
  const productMap = new Map<string, { id: string; name: string; companyName: string }>();
  const sizeSet = new Set<string>();

  for (const r of rows) {
    const p = r.variant.product;
    if (!companyMap.has(p.company.id)) {
      companyMap.set(p.company.id, {
        id: p.company.id,
        name: p.company.name,
      });
    }
    if (!partyMap.has(r.party.id)) {
      partyMap.set(r.party.id, {
        id: r.party.id,
        firmName: r.party.firm_name,
        ownerName: r.party.owner_name,
      });
    }
    if (!productMap.has(p.id)) {
      productMap.set(p.id, {
        id: p.id,
        name: p.name,
        companyName: p.company.name,
      });
    }
    sizeSet.add(r.variant.size);
  }

  const companyOptions = Array.from(companyMap.values()).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
  const partyOptions = Array.from(partyMap.values()).sort((a, b) =>
    a.firmName.localeCompare(b.firmName)
  );
  const productOptions = Array.from(productMap.values()).sort((a, b) => {
    const compCmp = a.companyName.localeCompare(b.companyName);
    return compCmp !== 0 ? compCmp : a.name.localeCompare(b.name);
  });
  const sizeOptions = sortSizeLabels(Array.from(sizeSet));

  const q = filters.search?.trim().toLowerCase() ?? '';
  const filtered = rows.filter((r) => {
    if (filters.companyId && r.variant.product.company.id !== filters.companyId) return false;
    if (filters.partyId && r.party_id !== filters.partyId) return false;
    if (filters.productId && r.variant.product.id !== filters.productId) return false;
    if (filters.size && r.variant.size !== filters.size) return false;
    if (q) {
      const firmName = r.party.firm_name.toLowerCase();
      const ownerName = r.party.owner_name.toLowerCase();
      const orderNo = r.order.order_number.toLowerCase();
      const prodName = r.variant.product.name.toLowerCase();
      const compName = r.variant.product.company.name.toLowerCase();
      const color = r.variant.color.toLowerCase();
      const size = r.variant.size.toLowerCase();
      if (
        !firmName.includes(q) &&
        !ownerName.includes(q) &&
        !orderNo.includes(q) &&
        !prodName.includes(q) &&
        !compName.includes(q) &&
        !color.includes(q) &&
        !size.includes(q)
      ) {
        return false;
      }
    }
    return true;
  });

  return {
    rows,
    filtered,
    filterOptions: {
      companies: companyOptions,
      parties: partyOptions,
      products: productOptions,
      sizes: sizeOptions,
    },
  };
}

function buildFilterSubtitle(
  filters: MasterPendingFilters & { groupByColor?: boolean },
  options: MasterPendingMatrixResult['filters']
): string {
  const parts: string[] = [];
  if (filters.companyId) {
    const comp = options.companies.find((c) => c.id === filters.companyId);
    parts.push(`Brand: ${comp?.name ?? filters.companyId}`);
  }
  if (filters.partyId) {
    const party = options.parties.find((p) => p.id === filters.partyId);
    parts.push(`Party: ${party?.firmName ?? filters.partyId}`);
  }
  if (filters.productId) {
    const prod = options.products.find((p) => p.id === filters.productId);
    parts.push(`Product: ${prod ? `${prod.companyName} — ${prod.name}` : filters.productId}`);
  }
  if (filters.size) {
    parts.push(`Size: ${filters.size}`);
  }
  if (filters.search?.trim()) {
    parts.push(`Search: "${filters.search.trim()}"`);
  }
  parts.push(filters.groupByColor ? 'View: Product + Color' : 'View: Product-Wise');
  return parts.join(' | ');
}

export async function countMasterPendingItems(tenantId: string): Promise<number> {
  return prisma.pendingOrderItem.count({
    where: { tenant_id: tenantId, unfulfilled_packs: { gt: 0 } },
  });
}

export async function listMasterPendingItems(tenantId: string, filters: MasterPendingFilters = {}) {
  const { rows, filtered, filterOptions } = await fetchFilteredPendingData(tenantId, filters);

  const items = filtered.map((r) => ({
    id: r.id,
    unfulfilledPacks: r.unfulfilled_packs,
    createdAt: r.created_at,
    order: {
      id: r.order.id,
      orderCode: r.order.order_number,
      status: r.order.status,
    },
    party: {
      id: r.party.id,
      firmName: r.party.firm_name,
      ownerName: r.party.owner_name,
      mobile: r.party.mobile,
    },
    variant: {
      id: r.variant.id,
      color: r.variant.color,
      size: r.variant.size,
      stockPacks: r.variant.stock_packs,
      product: {
        id: r.variant.product.id,
        name: r.variant.product.name,
        piecesPerPack: r.variant.product.pieces_per_pack,
        imageUrls: r.variant.product.image_urls ?? [],
        company: {
          id: r.variant.product.company.id,
          name: r.variant.product.company.name,
        },
      },
    },
  }));

  return {
    items,
    filters: filterOptions,
    summary: {
      totalPendingPacks: items.reduce((s, i) => s + i.unfulfilledPacks, 0),
      totalParties: new Set(items.map((i) => i.party.id)).size,
      totalProducts: new Set(items.map((i) => i.variant.product.id)).size,
      totalActiveParties: filterOptions.parties.length,
      totalActiveProducts: filterOptions.products.length,
      totalActivePacks: rows.reduce((s, r) => s + r.unfulfilled_packs, 0),
    },
  };
}

export async function buildMasterPendingMatrix(
  tenantId: string,
  filters: MasterPendingFilters & { groupByColor?: boolean } = {}
): Promise<MasterPendingMatrixResult> {
  const groupByColor = Boolean(filters.groupByColor);
  const { filtered, filterOptions } = await fetchFilteredPendingData(tenantId, filters);

  const activeSizeSet = new Set<string>();
  const rowAccMap = new Map<
    string,
    {
      rowKey: string;
      companyId: string;
      companyName: string;
      productId: string;
      productName: string;
      color: string | null;
      piecesPerPack: number;
      sizeTotals: Record<string, number>;
      sizeBreakdowns: Record<string, PendingMatrixBreakdownEntry[]>;
      partyIds: Set<string>;
      totalPendingPacks: number;
    }
  >();

  for (const r of filtered) {
    const prod = r.variant.product;
    const comp = prod.company;
    const sz = r.variant.size;
    activeSizeSet.add(sz);

    const rowKey = groupByColor
      ? `${comp.id}::${prod.id}::${r.variant.color}`
      : `${comp.id}::${prod.id}`;

    let acc = rowAccMap.get(rowKey);
    if (!acc) {
      acc = {
        rowKey,
        companyId: comp.id,
        companyName: comp.name,
        productId: prod.id,
        productName: prod.name,
        color: groupByColor ? r.variant.color : null,
        piecesPerPack: prod.pieces_per_pack,
        sizeTotals: {},
        sizeBreakdowns: {},
        partyIds: new Set<string>(),
        totalPendingPacks: 0,
      };
      rowAccMap.set(rowKey, acc);
    }

    acc.sizeTotals[sz] = (acc.sizeTotals[sz] ?? 0) + r.unfulfilled_packs;
    acc.totalPendingPacks += r.unfulfilled_packs;
    acc.partyIds.add(r.party.id);

    if (!acc.sizeBreakdowns[sz]) acc.sizeBreakdowns[sz] = [];
    acc.sizeBreakdowns[sz].push({
      partyId: r.party.id,
      partyName: r.party.firm_name,
      orderCode: r.order.order_number,
      orderId: r.order.id,
      color: r.variant.color,
      packs: r.unfulfilled_packs,
      stockPacks: r.variant.stock_packs,
    });
  }

  const sizes = sortSizeLabels(Array.from(activeSizeSet));

  const sortedAcc = Array.from(rowAccMap.values()).sort((a, b) => {
    const compCmp = a.companyName.localeCompare(b.companyName);
    if (compCmp !== 0) return compCmp;
    const prodCmp = a.productName.localeCompare(b.productName);
    if (prodCmp !== 0) return prodCmp;
    return (a.color ?? '').localeCompare(b.color ?? '');
  });

  const columnTotals: Record<string, number> = {};
  for (const sz of sizes) columnTotals[sz] = 0;

  let grandTotalPacks = 0;
  let grandTotalPieces = 0;

  const matrixRows: PendingMatrixRow[] = sortedAcc.map((acc) => {
    for (const sz of sizes) {
      const val = acc.sizeTotals[sz] ?? 0;
      if (val > 0) columnTotals[sz] = (columnTotals[sz] ?? 0) + val;
      if (acc.sizeBreakdowns[sz]) {
        acc.sizeBreakdowns[sz].sort(
          (a, b) =>
            a.partyName.localeCompare(b.partyName) ||
            a.orderCode.localeCompare(b.orderCode)
        );
      }
    }
    const totalPendingPieces = acc.totalPendingPacks * acc.piecesPerPack;
    grandTotalPacks += acc.totalPendingPacks;
    grandTotalPieces += totalPendingPieces;
    return {
      rowKey: acc.rowKey,
      companyId: acc.companyId,
      companyName: acc.companyName,
      productId: acc.productId,
      productName: acc.productName,
      color: acc.color,
      piecesPerPack: acc.piecesPerPack,
      sizeTotals: acc.sizeTotals,
      sizeBreakdowns: acc.sizeBreakdowns,
      totalPendingPacks: acc.totalPendingPacks,
      totalPendingPieces,
      partyCount: acc.partyIds.size,
    };
  });

  return {
    groupByColor,
    sizes,
    rows: matrixRows,
    totals: {
      columnTotals,
      grandTotalPacks,
      grandTotalPieces,
      totalRows: matrixRows.length,
    },
    filters: filterOptions,
  };
}

export async function exportMasterPendingMatrixXlsx(
  tenantId: string,
  filters: MasterPendingFilters & { groupByColor?: boolean } = {}
): Promise<{ buffer: Buffer; filename: string }> {
  const [matrix, settings] = await Promise.all([
    buildMasterPendingMatrix(tenantId, filters),
    prisma.shopSettings.findUnique({
      where: { tenant_id: tenantId },
      select: { firm_name: true },
    }),
  ]);

  const firmName = settings?.firm_name?.trim() || 'Wholesale Shop';
  const dateStr = formatDateDdMmYyyy();
  const subtitle = `${buildFilterSubtitle(filters, matrix.filters)} | Generated: ${dateStr}`;

  const wb = new ExcelJS.Workbook();
  wb.creator = firmName;
  wb.created = new Date();
  const ws = wb.addWorksheet('Pending Sheet');

  const headers: string[] = [
    'Sr.',
    'Brand / Company',
    'Product',
    ...(matrix.groupByColor ? ['Color'] : []),
    ...matrix.sizes,
    'Total Packs',
    'Total Pcs',
  ];
  const totalCols = headers.length;
  const fixedLeftCols = matrix.groupByColor ? 4 : 3;

  // Row 1: Title Banner
  ws.mergeCells(1, 1, 1, totalCols);
  const titleCell = ws.getCell(1, 1);
  titleCell.value = `${firmName} — Master Pending Sheet`;
  titleCell.font = { bold: true, size: 14, color: { argb: 'FFFFFFFF' } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  ws.getRow(1).height = 28;

  // Row 2: Subtitle + date
  ws.mergeCells(2, 1, 2, totalCols);
  const subCell = ws.getCell(2, 1);
  subCell.value = subtitle;
  subCell.font = { italic: true, size: 10, color: { argb: 'FF334155' } };
  subCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEEF2FF' } };
  subCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  ws.getRow(2).height = 20;

  // Row 3: Spacer
  ws.getRow(3).height = 8;

  // Row 4: Styled Header Row
  const headerRow = ws.getRow(4);
  headerRow.values = headers;
  headerRow.height = 24;
  headerRow.font = { bold: true, size: 10, color: { argb: 'FFFFFFFF' } };
  headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF334155' } };
  headerRow.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  headerRow.eachCell((cell, colNum) => {
    cell.border = {
      top: { style: 'thin', color: { argb: 'FF1E293B' } },
      bottom: { style: 'medium', color: { argb: 'FF1E3A5F' } },
      left: { style: 'thin', color: { argb: 'FF475569' } },
      right: { style: 'thin', color: { argb: 'FF475569' } },
    };
    if (colNum >= 2 && colNum <= fixedLeftCols) {
      cell.alignment = { vertical: 'middle', horizontal: 'left' };
    }
  });

  // Track max lengths for auto-fitting widths
  const colWidths = headers.map((h, idx) => {
    if (idx === 0) return 6;
    if (idx === 1) return Math.max(16, h.length + 2);
    if (idx === 2) return Math.max(22, h.length + 2);
    if (matrix.groupByColor && idx === 3) return Math.max(13, h.length + 2);
    if (idx >= totalCols - 2) return Math.max(13, h.length + 2);
    return Math.max(8, h.length + 3);
  });

  matrix.rows.forEach((r, idx) => {
    const vals: Array<string | number> = [
      idx + 1,
      r.companyName,
      r.productName,
      ...(matrix.groupByColor ? [r.color ?? ''] : []),
      ...matrix.sizes.map((sz) => r.sizeTotals[sz] ?? 0),
      r.totalPendingPacks,
      r.totalPendingPieces,
    ];
    const row = ws.addRow(vals);
    row.height = 20;

    colWidths[1] = Math.min(34, Math.max(colWidths[1], r.companyName.length + 3));
    colWidths[2] = Math.min(40, Math.max(colWidths[2], r.productName.length + 3));
    if (matrix.groupByColor && r.color) {
      colWidths[3] = Math.min(22, Math.max(colWidths[3], r.color.length + 3));
    }

    const isEven = idx % 2 === 1;
    row.eachCell((cell, colNum) => {
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      };

      if (colNum === totalCols - 1) {
        // Highlighted Total Packs column
        cell.font = { bold: true, color: { argb: 'FF1E3A5F' }, size: 10 };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEEF2FF' } };
        cell.alignment = { vertical: 'middle', horizontal: 'center' };
        cell.numFmt = '#,##0';
      } else if (colNum === totalCols) {
        cell.font = { color: { argb: 'FF475569' }, size: 10 };
        if (isEven) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
        cell.alignment = { vertical: 'middle', horizontal: 'center' };
        cell.numFmt = '#,##0';
      } else if (colNum > fixedLeftCols) {
        const numVal = Number(cell.value ?? 0);
        cell.alignment = { vertical: 'middle', horizontal: 'center' };
        cell.numFmt = '#,##0';
        if (numVal > 0) {
          cell.font = { bold: true, color: { argb: 'FF0F172A' }, size: 10 };
        } else {
          cell.value = '';
          cell.font = { color: { argb: 'FFCBD5E1' }, size: 9 };
        }
        if (isEven) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
      } else {
        if (isEven) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
        cell.alignment = {
          vertical: 'middle',
          horizontal: colNum === 1 ? 'center' : 'left',
        };
        cell.font = {
          size: 10,
          bold: colNum === 3,
          color: { argb: 'FF0F172A' },
        };
      }
    });
  });

  // Grand Total footer row
  const grandVals: Array<string | number> = [
    '',
    'GRAND TOTAL',
    `${matrix.totals.totalRows} Row${matrix.totals.totalRows === 1 ? '' : 's'}`,
    ...(matrix.groupByColor ? [''] : []),
    ...matrix.sizes.map((sz) => matrix.totals.columnTotals[sz] ?? 0),
    matrix.totals.grandTotalPacks,
    matrix.totals.grandTotalPieces,
  ];
  const footerRow = ws.addRow(grandVals);
  footerRow.height = 24;
  footerRow.eachCell((cell, colNum) => {
    cell.font = { bold: true, size: 10, color: { argb: 'FF1E3A5F' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
    cell.border = {
      top: { style: 'medium', color: { argb: 'FF1E3A5F' } },
      bottom: { style: 'double', color: { argb: 'FF1E3A5F' } },
      left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    };
    if (colNum > fixedLeftCols) {
      cell.alignment = { vertical: 'middle', horizontal: 'center' };
      cell.numFmt = '#,##0';
    } else {
      cell.alignment = { vertical: 'middle', horizontal: 'left' };
    }
  });

  colWidths.forEach((w, idx) => {
    ws.getColumn(idx + 1).width = w;
  });

  ws.views = [{ state: 'frozen', ySplit: 4 }];

  const raw = await wb.xlsx.writeBuffer();
  const safeName = `Master_Pending_Sheet_${dateStr}.xlsx`;
  return {
    buffer: Buffer.from(raw as ArrayBuffer),
    filename: safeName,
  };
}

export async function exportMasterPendingMatrixPdf(
  tenantId: string,
  filters: MasterPendingFilters & { groupByColor?: boolean } = {}
): Promise<{ buffer: Buffer; filename: string }> {
  const [matrix, settings] = await Promise.all([
    buildMasterPendingMatrix(tenantId, filters),
    prisma.shopSettings.findUnique({
      where: { tenant_id: tenantId },
      select: { firm_name: true },
    }),
  ]);

  const firmName = settings?.firm_name?.trim() || 'Wholesale Shop';
  const dateStr = formatDateDdMmYyyy();
  const filterSubtitle = buildFilterSubtitle(filters, matrix.filters);
  const isLandscape = matrix.sizes.length > 6;

  const margin = 28;
  const pageWidth = isLandscape ? 841.89 : 595.28;
  const pageHeight = isLandscape ? 595.28 : 841.89;
  const contentWidth = pageWidth - margin * 2;

  // Build column definitions & proportional widths
  interface PdfCol {
    header: string;
    width: number;
    align: 'left' | 'center';
  }

  const fixedSpecs: Array<{ header: string; baseWidth: number; align: 'left' | 'center' }> = [
    { header: 'Sr.', baseWidth: 26, align: 'center' },
    { header: 'Brand', baseWidth: isLandscape ? 85 : 70, align: 'left' },
    { header: 'Product', baseWidth: isLandscape ? 135 : 105, align: 'left' },
    ...(matrix.groupByColor
      ? [{ header: 'Color', baseWidth: isLandscape ? 70 : 55, align: 'left' as const }]
      : []),
  ];
  const rightSpecs: Array<{ header: string; baseWidth: number; align: 'left' | 'center' }> = [
    { header: 'Tot\nPkts', baseWidth: 42, align: 'center' },
    { header: 'Tot\nPcs', baseWidth: 42, align: 'center' },
  ];

  const usedFixed =
    fixedSpecs.reduce((s, c) => s + c.baseWidth, 0) +
    rightSpecs.reduce((s, c) => s + c.baseWidth, 0);
  const sizeCount = Math.max(1, matrix.sizes.length);
  const availForSizes = Math.max(60, contentWidth - usedFixed);
  const sizeColWidth = Math.min(46, availForSizes / sizeCount);
  const actualSizesWidth = sizeColWidth * matrix.sizes.length;

  // If space remains, give extra width to Product column
  const leftover = contentWidth - (usedFixed + actualSizesWidth);
  const columns: PdfCol[] = [
    ...fixedSpecs.map((c) => ({
      header: c.header,
      width: c.header === 'Product' && leftover > 0 ? c.baseWidth + leftover : c.baseWidth,
      align: c.align,
    })),
    ...matrix.sizes.map((sz) => ({
      header: sz,
      width: sizeColWidth,
      align: 'center' as const,
    })),
    ...rightSpecs.map((c) => ({
      header: c.header,
      width: c.baseWidth,
      align: c.align,
    })),
  ];

  const fixedLeftCount = fixedSpecs.length;
  const totalColCount = columns.length;
  const headerFontSize = matrix.sizes.length > 12 ? 6.5 : 7.5;
  const cellFontSize = matrix.sizes.length > 12 ? 6.5 : 7.5;

  const buffer = await new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      layout: isLandscape ? 'landscape' : 'portrait',
      margin,
      bufferPages: true,
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const drawPageHeader = () => {
      let y = margin;
      doc.fillColor('#1E3A5F').font('Helvetica-Bold').fontSize(13).text(firmName, margin, y);
      doc
        .fillColor('#475569')
        .font('Helvetica')
        .fontSize(8)
        .text(`Date: ${dateStr}`, margin, y + 3, { width: contentWidth, align: 'right' });
      y += 17;
      doc
        .fillColor('#0F172A')
        .font('Helvetica-Bold')
        .fontSize(10)
        .text('Master Pending Sheet (Size-Wise)', margin, y);
      y += 13;
      doc
        .fillColor('#64748B')
        .font('Helvetica')
        .fontSize(7.5)
        .text(filterSubtitle, margin, y, { width: contentWidth });
      return y + 14;
    };

    const drawTableHeader = (y: number) => {
      const h = 24;
      let x = margin;
      doc.rect(margin, y, contentWidth, h).fill('#1E3A5F');
      columns.forEach((col, i) => {
        doc
          .strokeColor('#334155')
          .lineWidth(0.4)
          .rect(x, y, col.width, h)
          .stroke();
        doc
          .fillColor('#FFFFFF')
          .font('Helvetica-Bold')
          .fontSize(headerFontSize)
          .text(col.header, x + 2, y + (col.header.includes('\n') ? 4 : 8), {
            width: col.width - 4,
            align: col.align,
            lineBreak: true,
            ellipsis: true,
          });
        void i;
        x += col.width;
      });
      return y + h;
    };

    const drawDataRow = (
      y: number,
      values: string[],
      options: { isEven?: boolean; isFooter?: boolean } = {}
    ) => {
      const h = options.isFooter ? 20 : 17;
      let x = margin;
      if (options.isFooter) {
        doc.rect(margin, y, contentWidth, h).fill('#E2E8F0');
      } else if (options.isEven) {
        doc.rect(margin, y, contentWidth, h).fill('#F8FAFC');
      }

      columns.forEach((col, idx) => {
        const isTotPacks = idx === totalColCount - 2;
        if (!options.isFooter && isTotPacks) {
          doc.rect(x, y, col.width, h).fill('#EEF2FF');
        }
        doc
          .strokeColor(options.isFooter ? '#1E3A5F' : '#CBD5E1')
          .lineWidth(options.isFooter ? 0.7 : 0.4)
          .rect(x, y, col.width, h)
          .stroke();

        const val = values[idx] ?? '';
        const isBold =
          options.isFooter ||
          isTotPacks ||
          idx === 2 ||
          (idx >= fixedLeftCount && idx < totalColCount - 2 && val !== '-' && val !== '');
        doc
          .fillColor(
            options.isFooter || isTotPacks
              ? '#1E3A5F'
              : val === '-'
                ? '#94A3B8'
                : '#0F172A'
          )
          .font(isBold ? 'Helvetica-Bold' : 'Helvetica')
          .fontSize(cellFontSize)
          .text(val, x + 2, y + (h - cellFontSize) / 2 - 1, {
            width: col.width - 4,
            align: col.align,
            lineBreak: false,
            ellipsis: true,
          });
        x += col.width;
      });

      return y + h;
    };

    let y = drawPageHeader();
    y = drawTableHeader(y);

    if (matrix.rows.length === 0) {
      doc
        .fillColor('#64748B')
        .font('Helvetica')
        .fontSize(9)
        .text('No pending items match the selected filters.', margin, y + 18, {
          width: contentWidth,
          align: 'center',
        });
    } else {
      matrix.rows.forEach((r, idx) => {
        if (y + 18 > pageHeight - margin - 26) {
          doc.addPage({ size: 'A4', layout: isLandscape ? 'landscape' : 'portrait', margin });
          y = drawPageHeader();
          y = drawTableHeader(y);
        }
        const vals: string[] = [
          String(idx + 1),
          r.companyName,
          r.productName,
          ...(matrix.groupByColor ? [r.color ?? ''] : []),
          ...matrix.sizes.map((sz) => {
            const v = r.sizeTotals[sz] ?? 0;
            return v > 0 ? String(v) : '-';
          }),
          String(r.totalPendingPacks),
          String(r.totalPendingPieces),
        ];
        y = drawDataRow(y, vals, { isEven: idx % 2 === 1 });
      });

      if (y + 22 > pageHeight - margin - 14) {
        doc.addPage({ size: 'A4', layout: isLandscape ? 'landscape' : 'portrait', margin });
        y = drawPageHeader();
        y = drawTableHeader(y);
      }

      const footerVals: string[] = [
        '',
        'GRAND TOTAL',
        `${matrix.totals.totalRows} Row${matrix.totals.totalRows === 1 ? '' : 's'}`,
        ...(matrix.groupByColor ? [''] : []),
        ...matrix.sizes.map((sz) => String(matrix.totals.columnTotals[sz] ?? 0)),
        String(matrix.totals.grandTotalPacks),
        String(matrix.totals.grandTotalPieces),
      ];
      drawDataRow(y, footerVals, { isFooter: true });
    }

    doc.end();
  });

  const safeName = `Master_Pending_Sheet_${dateStr}.pdf`;
  return { buffer, filename: safeName };
}

export async function deleteMasterPendingItem(tenantId: string, pendingItemId: string, actorId: string) {
  return deletePendingQueueItem(tenantId, pendingItemId, actorId);
}

export async function deletePendingItemsByParty(
  tenantId: string,
  partyId: string,
  actorId: string,
  scope: { productId?: string; size?: string } = {}
) {
  const res = await prisma.$transaction(async (tx) => {
    const matches = await tx.pendingOrderItem.findMany({
      where: {
        tenant_id: tenantId,
        party_id: partyId,
        ...(scope.productId || scope.size
          ? {
              variant: {
                ...(scope.productId ? { product_id: scope.productId } : {}),
                ...(scope.size ? { size: scope.size } : {}),
              },
            }
          : {}),
      },
      include: {
        party: {
          select: { firm_name: true },
        },
      },
    });

    if (matches.length === 0) {
      throw new HttpError(404, 'No pending items found for this party');
    }

    const matchIds = matches.map((m) => m.id);
    const clearedPacks = matches.reduce((s, m) => s + m.unfulfilled_packs, 0);
    const firmName = matches[0].party.firm_name;

    await tx.pendingOrderItem.deleteMany({
      where: { id: { in: matchIds }, tenant_id: tenantId },
    });

    const logEntry = await tx.activityLog.create({
      data: {
        tenant_id: tenantId,
        actor_id: actorId,
        action_type: 'DELETE_PENDING_ITEM',
        entity_type: 'PARTY',
        entity_id: partyId,
        details_json: {
          scope: 'PARTY',
          party_firm_name: firmName,
          cleared_items_count: matchIds.length,
          cleared_packs: clearedPacks,
          ...(scope.productId ? { product_id: scope.productId } : {}),
          ...(scope.size ? { size: scope.size } : {}),
        },
      },
    });

    return {
      deletedCount: matchIds.length,
      clearedPacks,
      logEntry,
    };
  });

  emitPendingUpdated(tenantId);
  emitAuditCreated(tenantId, {
    id: res.logEntry.id,
    actor_id: actorId,
    action_type: 'DELETE_PENDING_ITEM',
    entity_type: 'PARTY',
    entity_id: partyId,
    details_json: res.logEntry.details_json,
    timestamp: new Date().toISOString(),
  });

  return {
    deletedCount: res.deletedCount,
    clearedPacks: res.clearedPacks,
  };
}

export async function deletePendingItemsByProduct(
  tenantId: string,
  productId: string,
  actorId: string,
  scope: { partyId?: string; size?: string } = {}
) {
  const res = await prisma.$transaction(async (tx) => {
    const matches = await tx.pendingOrderItem.findMany({
      where: {
        tenant_id: tenantId,
        ...(scope.partyId ? { party_id: scope.partyId } : {}),
        variant: {
          product_id: productId,
          ...(scope.size ? { size: scope.size } : {}),
        },
      },
      include: {
        variant: {
          select: {
            product: {
              select: {
                name: true,
                company: { select: { name: true } },
              },
            },
          },
        },
      },
    });

    if (matches.length === 0) {
      throw new HttpError(404, 'No pending items found for this product');
    }

    const matchIds = matches.map((m) => m.id);
    const clearedPacks = matches.reduce((s, m) => s + m.unfulfilled_packs, 0);
    const prodName = matches[0].variant.product.name;
    const compName = matches[0].variant.product.company.name;

    await tx.pendingOrderItem.deleteMany({
      where: { id: { in: matchIds }, tenant_id: tenantId },
    });

    const logEntry = await tx.activityLog.create({
      data: {
        tenant_id: tenantId,
        actor_id: actorId,
        action_type: 'DELETE_PENDING_ITEM',
        entity_type: 'PRODUCT',
        entity_id: productId,
        details_json: {
          scope: 'PRODUCT',
          company_name: compName,
          product_name: prodName,
          cleared_items_count: matchIds.length,
          cleared_packs: clearedPacks,
          ...(scope.partyId ? { party_id: scope.partyId } : {}),
          ...(scope.size ? { size: scope.size } : {}),
        },
      },
    });

    return {
      deletedCount: matchIds.length,
      clearedPacks,
      logEntry,
    };
  });

  emitPendingUpdated(tenantId);
  emitAuditCreated(tenantId, {
    id: res.logEntry.id,
    actor_id: actorId,
    action_type: 'DELETE_PENDING_ITEM',
    entity_type: 'PRODUCT',
    entity_id: productId,
    details_json: res.logEntry.details_json,
    timestamp: new Date().toISOString(),
  });

  return {
    deletedCount: res.deletedCount,
    clearedPacks: res.clearedPacks,
  };
}
