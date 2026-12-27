import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';

// ============================================================================
// STANDARD TALLYPRIME FINAL ACCOUNTS TYPES
// ============================================================================

export interface TallyHeaderMeta {
  firmName: string;
  address: string;
  gstin: string;
  state: string;
  reportTitle: string;
  periodLabel: string; // e.g., "01-Dec-2026 to 31-Dec-2026" or "as at 31-Dec-2026"
  fromDateDisplay: string;
  toDateDisplay: string;
}

export interface TallyTrialBalanceLine {
  id: string;
  label: string;
  level: 0 | 1 | 2; // 0 = Primary Group, 1 = Sub-Group / Ledger, 2 = Bank/Sub-Ledger
  isBold: boolean;
  isItalic?: boolean;
  openingDr: number;
  openingCr: number;
  txDr: number;
  txCr: number;
  closingDr: number;
  closingCr: number;
}

export interface TallyTrialBalanceStatement {
  kind: 'trial-balance';
  header: TallyHeaderMeta;
  hasOpeningBalances: boolean;
  rows: TallyTrialBalanceLine[];
  totals: {
    openingDr: number;
    openingCr: number;
    txDr: number;
    txCr: number;
    closingDr: number;
    closingCr: number;
  };
  isBalanced: boolean;
}

export interface TallyTLine {
  id: string;
  label: string;
  level: 0 | 1 | 2; // 0 = Primary Group / Result, 1 = Sub-Ledger / Indented Item, 2 = Nested Bank
  innerAmount: number | null; // Displayed in Inner column (sub-ledgers)
  outerAmount: number | null; // Displayed in Outer column (primary group totals)
  isBold?: boolean;
  isItalic?: boolean;
  isResult?: boolean; // Gross Profit c/o, b/f, Nett Profit, etc.
  pctOfSales: number | null; // % of Net Sales (for optional F12 toggle)
}

export interface TallyTradingPlStatement {
  kind: 'trading-pl';
  header: TallyHeaderMeta;
  netSalesAmount: number;
  trading: {
    left: TallyTLine[];
    right: TallyTLine[];
    leftTotal: number;
    rightTotal: number;
    isBalanced: boolean;
  };
  pl: {
    left: TallyTLine[];
    right: TallyTLine[];
    leftTotal: number;
    rightTotal: number;
    isBalanced: boolean;
  };
  grossProfit: number; // >= 0 profit, < 0 loss
  grossProfitPct: number;
  netProfit: number; // >= 0 profit, < 0 loss
  netProfitPct: number;
}

export interface TallyBalanceSheetStatement {
  kind: 'balance-sheet';
  header: TallyHeaderMeta;
  liabilities: TallyTLine[];
  assets: TallyTLine[];
  totalLiabilities: number;
  totalAssets: number;
  isBalanced: boolean;
}

export type TallyStatement =
  | TallyTrialBalanceStatement
  | TallyTradingPlStatement
  | TallyBalanceSheetStatement;

// ============================================================================
// FORMATTING HELPERS
// ============================================================================

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatTallyDate(ymd: string): string {
  const parts = (ymd || '').split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return ymd;
  const [y, m, d] = parts;
  const mon = MONTHS_SHORT[m - 1] ?? 'Jan';
  return `${String(d).padStart(2, '0')}-${mon}-${y}`;
}

export function fmtTallyInr(value: number | null | undefined, blankIfZero = true): string {
  if (value === null || value === undefined) return '';
  if (blankIfZero && Math.abs(value) < 0.005) return '';
  return value.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

const INR_NUM_FMT = '#,##,##0.00;(#,##,##0.00);"-"';
const THIN_SLATE: ExcelJS.Border = { style: 'thin', color: { argb: 'FFCBD5E1' } };
const MED_NAVY: ExcelJS.Border = { style: 'medium', color: { argb: 'FF1E3A5F' } };
const DOUBLE_NAVY: ExcelJS.Border = { style: 'double', color: { argb: 'FF1E3A5F' } };

const NAVY_HEX = 'FF1E3A5F';
const SUB_HDR_BG = 'FFEEF2F7';
const SUB_TOT_BG = 'FFF1F5F9';
const GRAND_TOT_BG = 'FFE2E8F0';
const GROUP_TEXT = 'FF0F172A';
const SUB_TEXT = 'FF334155';

function applyMergedBanner(
  ws: ExcelJS.Worksheet,
  header: TallyHeaderMeta,
  colCount: number
): number {
  let r = 1;
  ws.mergeCells(r, 1, r, colCount);
  const firmCell = ws.getCell(r, 1);
  firmCell.value = header.firmName;
  firmCell.font = { bold: true, size: 14, color: { argb: NAVY_HEX } };
  firmCell.alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(r).height = 24;
  r += 1;

  const addrLine = [header.address, header.gstin ? `GSTIN: ${header.gstin}` : '']
    .filter(Boolean)
    .join('  |  ');
  if (addrLine) {
    ws.mergeCells(r, 1, r, colCount);
    const addrCell = ws.getCell(r, 1);
    addrCell.value = addrLine;
    addrCell.font = { size: 9, color: { argb: 'FF475569' } };
    addrCell.alignment = { horizontal: 'center', vertical: 'middle' };
    ws.getRow(r).height = 16;
    r += 1;
  }

  ws.mergeCells(r, 1, r, colCount);
  const titleCell = ws.getCell(r, 1);
  titleCell.value = header.reportTitle;
  titleCell.font = { bold: true, size: 12, color: { argb: GROUP_TEXT } };
  titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(r).height = 20;
  r += 1;

  ws.mergeCells(r, 1, r, colCount);
  const periodCell = ws.getCell(r, 1);
  periodCell.value = header.periodLabel;
  periodCell.font = { italic: true, size: 9.5, color: { argb: 'FF334155' } };
  periodCell.alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(r).height = 17;
  r += 1;

  ws.getRow(r).height = 8;
  r += 1;
  return r;
}

// ============================================================================
// EXCEL (.xlsx) RENDERERS
// ============================================================================

export function appendTallyTrialBalanceSheet(
  wb: ExcelJS.Workbook,
  stmt: TallyTrialBalanceStatement,
  sheetName = 'Trial_Balance'
): void {
  const ws = wb.addWorksheet(sheetName.slice(0, 31));
  const showOpen = stmt.hasOpeningBalances;
  const colCount = showOpen ? 7 : 5;

  ws.getColumn(1).width = 42;
  for (let c = 2; c <= colCount; c++) {
    ws.getColumn(c).width = 18;
  }

  let r = applyMergedBanner(ws, stmt.header, colCount);

  // Two-row grouped header
  const topHdr = r;
  const subHdr = r + 1;

  ws.mergeCells(topHdr, 1, subHdr, 1);
  ws.getCell(topHdr, 1).value = 'Particulars';

  let col = 2;
  if (showOpen) {
    ws.mergeCells(topHdr, col, topHdr, col + 1);
    ws.getCell(topHdr, col).value = 'Opening Balance';
    ws.getCell(subHdr, col).value = 'Debit (₹)';
    ws.getCell(subHdr, col + 1).value = 'Credit (₹)';
    col += 2;
  }

  ws.mergeCells(topHdr, col, topHdr, col + 1);
  ws.getCell(topHdr, col).value = 'Transactions';
  ws.getCell(subHdr, col).value = 'Debit (₹)';
  ws.getCell(subHdr, col + 1).value = 'Credit (₹)';
  col += 2;

  ws.mergeCells(topHdr, col, topHdr, col + 1);
  ws.getCell(topHdr, col).value = 'Closing Balance';
  ws.getCell(subHdr, col).value = 'Debit (₹)';
  ws.getCell(subHdr, col + 1).value = 'Credit (₹)';

  for (const hr of [topHdr, subHdr]) {
    const row = ws.getRow(hr);
    row.height = 19;
    for (let c = 1; c <= colCount; c++) {
      const cell = row.getCell(c);
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: SUB_HDR_BG } };
      cell.font = { bold: true, size: 9.5, color: { argb: NAVY_HEX } };
      cell.alignment = {
        horizontal: c === 1 && hr === topHdr ? 'left' : 'center',
        vertical: 'middle',
      };
      cell.border = {
        top: hr === topHdr ? MED_NAVY : THIN_SLATE,
        bottom: hr === subHdr ? MED_NAVY : THIN_SLATE,
        left: c === 1 || (showOpen ? [2, 4, 6].includes(c) : [2, 4].includes(c)) ? THIN_SLATE : undefined,
        right: c === colCount ? THIN_SLATE : undefined,
      };
    }
  }
  r = subHdr + 1;

  for (const line of stmt.rows) {
    const row = ws.getRow(r);
    const indentPrefix = line.level === 0 ? '' : line.level === 1 ? '   ' : '      ';
    const labelCell = row.getCell(1);
    labelCell.value = `${indentPrefix}${line.label}`;
    labelCell.font = {
      bold: line.isBold,
      italic: Boolean(line.isItalic),
      size: line.level === 0 ? 10 : 9.5,
      color: { argb: line.level === 0 ? GROUP_TEXT : SUB_TEXT },
    };
    labelCell.alignment = { horizontal: 'left', vertical: 'middle' };

    const vals = showOpen
      ? [line.openingDr, line.openingCr, line.txDr, line.txCr, line.closingDr, line.closingCr]
      : [line.txDr, line.txCr, line.closingDr, line.closingCr];

    vals.forEach((v, idx) => {
      const c = idx + 2;
      const cell = row.getCell(c);
      cell.value = Math.abs(v) < 0.005 ? null : v;
      cell.numFmt = INR_NUM_FMT;
      cell.font = {
        bold: line.isBold,
        italic: Boolean(line.isItalic),
        size: line.level === 0 ? 10 : 9.5,
        color: { argb: line.level === 0 ? GROUP_TEXT : SUB_TEXT },
      };
      cell.alignment = { horizontal: 'right', vertical: 'middle' };
    });

    for (let c = 1; c <= colCount; c++) {
      const cell = row.getCell(c);
      if (line.level === 0) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
      }
      cell.border = {
        bottom: { style: 'hair', color: { argb: 'FFE2E8F0' } },
        left: c === 1 || (showOpen ? [2, 4, 6].includes(c) : [2, 4].includes(c)) ? THIN_SLATE : undefined,
        right: c === colCount ? THIN_SLATE : undefined,
      };
    }
    row.height = line.level === 0 ? 19 : 17;
    r += 1;
  }

  // Grand Total row with double underline
  const totRow = ws.getRow(r);
  totRow.height = 22;
  totRow.getCell(1).value = 'Grand Total';
  totRow.getCell(1).alignment = { horizontal: 'left', vertical: 'middle' };

  const totVals = showOpen
    ? [
        stmt.totals.openingDr,
        stmt.totals.openingCr,
        stmt.totals.txDr,
        stmt.totals.txCr,
        stmt.totals.closingDr,
        stmt.totals.closingCr,
      ]
    : [stmt.totals.txDr, stmt.totals.txCr, stmt.totals.closingDr, stmt.totals.closingCr];

  totVals.forEach((v, idx) => {
    const cell = totRow.getCell(idx + 2);
    cell.value = v;
    cell.numFmt = INR_NUM_FMT;
    cell.alignment = { horizontal: 'right', vertical: 'middle' };
  });

  for (let c = 1; c <= colCount; c++) {
    const cell = totRow.getCell(c);
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: GRAND_TOT_BG } };
    cell.font = { bold: true, size: 10, color: { argb: NAVY_HEX } };
    cell.border = {
      top: MED_NAVY,
      bottom: DOUBLE_NAVY,
      left: c === 1 || (showOpen ? [2, 4, 6].includes(c) : [2, 4].includes(c)) ? THIN_SLATE : undefined,
      right: c === colCount ? THIN_SLATE : undefined,
    };
  }

  ws.views = [{ state: 'frozen', ySplit: subHdr }];
  ws.pageSetup = { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
}

function writeTSectionRowsExcel(
  ws: ExcelJS.Worksheet,
  startRow: number,
  left: TallyTLine[],
  right: TallyTLine[],
  leftTotal: number,
  rightTotal: number,
  totalLabel: string,
  isGrandTotal: boolean
): number {
  const maxLen = Math.max(left.length, right.length);
  let r = startRow;

  const paintSide = (row: ExcelJS.Row, offset: 0 | 3, line: TallyTLine | undefined) => {
    const nameCell = row.getCell(offset + 1);
    const innerCell = row.getCell(offset + 2);
    const outerCell = row.getCell(offset + 3);

    if (line) {
      const indent = line.level === 0 ? '' : line.level === 1 ? '   ' : '      ';
      nameCell.value = `${indent}${line.label}`;
      nameCell.font = {
        bold: Boolean(line.isBold || line.isResult),
        italic: Boolean(line.isItalic),
        size: line.level === 0 ? 10 : 9.2,
        color: { argb: line.isResult ? NAVY_HEX : line.level === 0 ? GROUP_TEXT : SUB_TEXT },
      };
      nameCell.alignment = { horizontal: 'left', vertical: 'middle' };

      if (line.innerAmount !== null && Math.abs(line.innerAmount) >= 0.005) {
        innerCell.value = line.innerAmount;
        innerCell.numFmt = INR_NUM_FMT;
        innerCell.font = {
          italic: true,
          size: 9.2,
          color: { argb: SUB_TEXT },
        };
      }
      innerCell.alignment = { horizontal: 'right', vertical: 'middle' };

      if (line.outerAmount !== null && (line.level === 0 || line.isResult)) {
        outerCell.value = line.outerAmount;
        outerCell.numFmt = INR_NUM_FMT;
        outerCell.font = {
          bold: Boolean(line.isBold || line.isResult),
          size: 10,
          color: { argb: line.isResult ? NAVY_HEX : GROUP_TEXT },
        };
      }
      outerCell.alignment = { horizontal: 'right', vertical: 'middle' };
    }

    nameCell.border = { left: offset === 0 ? MED_NAVY : MED_NAVY };
    outerCell.border = { right: offset === 3 ? MED_NAVY : undefined };
  };

  for (let i = 0; i < maxLen; i++) {
    const row = ws.getRow(r);
    paintSide(row, 0, left[i]);
    paintSide(row, 3, right[i]);
    const isRes = Boolean(left[i]?.isResult || right[i]?.isResult);
    row.height = isRes ? 20 : 17;
    if (isRes) {
      for (let c = 1; c <= 6; c++) {
        row.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
      }
    }
    r += 1;
  }

  // Balanced total row
  const totRow = ws.getRow(r);
  totRow.height = isGrandTotal ? 22 : 20;
  totRow.getCell(1).value = totalLabel;
  totRow.getCell(1).alignment = { horizontal: 'left', vertical: 'middle' };
  totRow.getCell(3).value = leftTotal;
  totRow.getCell(3).numFmt = INR_NUM_FMT;
  totRow.getCell(3).alignment = { horizontal: 'right', vertical: 'middle' };

  totRow.getCell(4).value = totalLabel;
  totRow.getCell(4).alignment = { horizontal: 'left', vertical: 'middle' };
  totRow.getCell(6).value = rightTotal;
  totRow.getCell(6).numFmt = INR_NUM_FMT;
  totRow.getCell(6).alignment = { horizontal: 'right', vertical: 'middle' };

  for (let c = 1; c <= 6; c++) {
    const cell = totRow.getCell(c);
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: isGrandTotal ? GRAND_TOT_BG : SUB_TOT_BG },
    };
    cell.font = { bold: true, size: 10, color: { argb: NAVY_HEX } };
    cell.border = {
      top: THIN_SLATE,
      bottom: isGrandTotal ? DOUBLE_NAVY : MED_NAVY,
      left: c === 1 || c === 4 ? MED_NAVY : undefined,
      right: c === 6 ? MED_NAVY : undefined,
    };
  }

  return r + 1;
}

function writeTFormatHeadersExcel(
  ws: ExcelJS.Worksheet,
  rowIdx: number,
  leftHeading: string,
  rightHeading: string
): number {
  const row = ws.getRow(rowIdx);
  row.height = 20;
  const labels = [leftHeading, 'Inner (₹)', 'Amount (₹)', rightHeading, 'Inner (₹)', 'Amount (₹)'];
  labels.forEach((lbl, idx) => {
    const c = idx + 1;
    const cell = row.getCell(c);
    cell.value = lbl;
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: SUB_HDR_BG } };
    cell.font = { bold: true, size: 9.5, color: { argb: NAVY_HEX } };
    cell.alignment = { horizontal: c === 1 || c === 4 ? 'left' : 'right', vertical: 'middle' };
    cell.border = {
      top: MED_NAVY,
      bottom: MED_NAVY,
      left: c === 1 || c === 4 ? MED_NAVY : undefined,
      right: c === 6 ? MED_NAVY : undefined,
    };
  });
  return rowIdx + 1;
}

export function appendTallyTradingPlSheet(
  wb: ExcelJS.Workbook,
  stmt: TallyTradingPlStatement,
  sheetName = 'Trading_And_PL'
): void {
  const ws = wb.addWorksheet(sheetName.slice(0, 31));
  ws.getColumn(1).width = 34;
  ws.getColumn(2).width = 16;
  ws.getColumn(3).width = 17;
  ws.getColumn(4).width = 34;
  ws.getColumn(5).width = 16;
  ws.getColumn(6).width = 17;

  let r = applyMergedBanner(ws, stmt.header, 6);
  r = writeTFormatHeadersExcel(ws, r, 'Dr.  Particulars (Trading A/c)', 'Cr.  Particulars (Trading A/c)');
  r = writeTSectionRowsExcel(
    ws,
    r,
    stmt.trading.left,
    stmt.trading.right,
    stmt.trading.leftTotal,
    stmt.trading.rightTotal,
    'Trading Sub-Total',
    false
  );

  // Brief spacer + P&L section
  ws.getRow(r).height = 8;
  r += 1;

  r = writeTFormatHeadersExcel(ws, r, 'Dr.  Particulars (Profit & Loss A/c)', 'Cr.  Particulars (Profit & Loss A/c)');
  writeTSectionRowsExcel(
    ws,
    r,
    stmt.pl.left,
    stmt.pl.right,
    stmt.pl.leftTotal,
    stmt.pl.rightTotal,
    'Total',
    true
  );

  ws.views = [{ state: 'frozen', ySplit: 6 }];
  ws.pageSetup = { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 1 };
}

export function appendTallyBalanceSheetSheet(
  wb: ExcelJS.Workbook,
  stmt: TallyBalanceSheetStatement,
  sheetName = 'Balance_Sheet'
): void {
  const ws = wb.addWorksheet(sheetName.slice(0, 31));
  ws.getColumn(1).width = 34;
  ws.getColumn(2).width = 16;
  ws.getColumn(3).width = 17;
  ws.getColumn(4).width = 34;
  ws.getColumn(5).width = 16;
  ws.getColumn(6).width = 17;

  let r = applyMergedBanner(ws, stmt.header, 6);
  r = writeTFormatHeadersExcel(ws, r, 'Liabilities', 'Assets');
  writeTSectionRowsExcel(
    ws,
    r,
    stmt.liabilities,
    stmt.assets,
    stmt.totalLiabilities,
    stmt.totalAssets,
    'Total',
    true
  );

  ws.views = [{ state: 'frozen', ySplit: 6 }];
  ws.pageSetup = { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 1 };
}

export async function buildTallyWorkbookBuffer(
  statements: TallyStatement[],
  creator = 'Wholesale Billing & GST Portal'
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = creator;
  wb.created = new Date();
  for (const s of statements) {
    if (s.kind === 'trial-balance') appendTallyTrialBalanceSheet(wb, s);
    else if (s.kind === 'trading-pl') appendTallyTradingPlSheet(wb, s);
    else appendTallyBalanceSheetSheet(wb, s);
  }
  const out = await wb.xlsx.writeBuffer();
  return Buffer.from(out);
}

// ============================================================================
// PRINT-READY A4 PDF RENDERERS (TallyPrime Layout with Page Footers)
// ============================================================================

function addPdfFooters(doc: PDFKit.PDFDocument, firmName: string) {
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const pageH = doc.page.height;
    const pageW = doc.page.width;
    doc
      .strokeColor('#CBD5E1')
      .lineWidth(0.5)
      .moveTo(28, pageH - 28)
      .lineTo(pageW - 28, pageH - 28)
      .stroke();
    doc
      .fillColor('#64748B')
      .font('Helvetica')
      .fontSize(7.5)
      .text(
        `Generated from ${firmName}  •  Page ${i - range.start + 1} of ${range.count}`,
        28,
        pageH - 22,
        { width: pageW - 56, align: 'center' }
      );
  }
}

function drawPdfHeader(
  doc: PDFKit.PDFDocument,
  header: TallyHeaderMeta,
  left: number,
  width: number
): number {
  let y = 24;
  doc.fillColor('#1E3A5F').font('Helvetica-Bold').fontSize(14).text(header.firmName, left, y, {
    width,
    align: 'center',
  });
  y += 17;

  const addrLine = [header.address, header.gstin ? `GSTIN: ${header.gstin}` : '']
    .filter(Boolean)
    .join('  |  ');
  if (addrLine) {
    doc.fillColor('#475569').font('Helvetica').fontSize(8.2).text(addrLine, left, y, {
      width,
      align: 'center',
    });
    y += 12;
  }

  doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(11.5).text(header.reportTitle, left, y, {
    width,
    align: 'center',
  });
  y += 14;

  doc.fillColor('#334155').font('Helvetica-Oblique').fontSize(8.8).text(header.periodLabel, left, y, {
    width,
    align: 'center',
  });
  y += 16;

  return y;
}

export function renderTallyStatementPdf(stmt: TallyStatement): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      layout: 'landscape',
      margin: 28,
      bufferPages: true,
      info: { Title: stmt.header.reportTitle },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const LEFT = 28;
    const WIDTH = doc.page.width - 56; // ~786pt

    if (stmt.kind === 'trial-balance') {
      drawTrialBalancePdf(doc, stmt, LEFT, WIDTH);
    } else if (stmt.kind === 'trading-pl') {
      drawTFormatPdf(
        doc,
        stmt.header,
        [
          {
            leftTitle: 'Dr.  Particulars (Trading A/c)',
            rightTitle: 'Cr.  Particulars (Trading A/c)',
            left: stmt.trading.left,
            right: stmt.trading.right,
            leftTotal: stmt.trading.leftTotal,
            rightTotal: stmt.trading.rightTotal,
            totalLabel: 'Trading Sub-Total',
            isGrand: false,
          },
          {
            leftTitle: 'Dr.  Particulars (Profit & Loss A/c)',
            rightTitle: 'Cr.  Particulars (Profit & Loss A/c)',
            left: stmt.pl.left,
            right: stmt.pl.right,
            leftTotal: stmt.pl.leftTotal,
            rightTotal: stmt.pl.rightTotal,
            totalLabel: 'Total',
            isGrand: true,
          },
        ],
        LEFT,
        WIDTH
      );
    } else {
      drawTFormatPdf(
        doc,
        stmt.header,
        [
          {
            leftTitle: 'Liabilities',
            rightTitle: 'Assets',
            left: stmt.liabilities,
            right: stmt.assets,
            leftTotal: stmt.totalLiabilities,
            rightTotal: stmt.totalAssets,
            totalLabel: 'Total',
            isGrand: true,
          },
        ],
        LEFT,
        WIDTH
      );
    }

    addPdfFooters(doc, stmt.header.firmName);
    doc.end();
  });
}

function drawTrialBalancePdf(
  doc: PDFKit.PDFDocument,
  stmt: TallyTrialBalanceStatement,
  LEFT: number,
  WIDTH: number
) {
  const showOpen = stmt.hasOpeningBalances;
  const numCols = showOpen ? 6 : 4;
  const partW = showOpen ? 294 : 378;
  const valW = Math.floor((WIDTH - partW) / numCols);
  const actualW = partW + valW * numCols;

  const drawColHeaders = (y: number): number => {
    doc.rect(LEFT, y, actualW, 30).fill('#EEF2F7');
    doc.strokeColor('#1E3A5F').lineWidth(0.9).rect(LEFT, y, actualW, 30).stroke();

    doc.fillColor('#1E3A5F').font('Helvetica-Bold').fontSize(8.5);
    doc.text('Particulars', LEFT + 6, y + 10, { width: partW - 12 });

    let cx = LEFT + partW;
    const groups = showOpen
      ? ['Opening Balance', 'Transactions', 'Closing Balance']
      : ['Transactions', 'Closing Balance'];

    for (const g of groups) {
      doc.strokeColor('#CBD5E1').lineWidth(0.6).moveTo(cx, y).lineTo(cx, y + 30).stroke();
      doc.text(g, cx, y + 4, { width: valW * 2, align: 'center' });
      doc.moveTo(cx, y + 15).lineTo(cx + valW * 2, y + 15).stroke();
      doc.fontSize(7.6);
      doc.text('Debit (Rs)', cx + 3, y + 18, { width: valW - 6, align: 'right' });
      doc.text('Credit (Rs)', cx + valW + 3, y + 18, { width: valW - 6, align: 'right' });
      doc.fontSize(8.5);
      cx += valW * 2;
    }
    return y + 30;
  };

  let y = drawPdfHeader(doc, stmt.header, LEFT, actualW);
  y = drawColHeaders(y);

  const pageBottom = doc.page.height - 46;

  for (const row of stmt.rows) {
    const rh = row.level === 0 ? 17 : 14.5;
    if (y + rh > pageBottom) {
      doc.addPage();
      y = drawPdfHeader(doc, stmt.header, LEFT, actualW);
      y = drawColHeaders(y);
    }

    if (row.level === 0) {
      doc.rect(LEFT, y, actualW, rh).fill('#F8FAFC');
    }
    doc
      .strokeColor('#E2E8F0')
      .lineWidth(0.4)
      .moveTo(LEFT, y + rh)
      .lineTo(LEFT + actualW, y + rh)
      .stroke();

    const indent = row.level === 0 ? 6 : row.level === 1 ? 18 : 30;
    doc
      .fillColor(row.level === 0 ? '#0F172A' : '#334155')
      .font(row.isBold ? 'Helvetica-Bold' : row.isItalic ? 'Helvetica-Oblique' : 'Helvetica')
      .fontSize(row.level === 0 ? 8.3 : 7.8)
      .text(row.label, LEFT + indent, y + (rh - 8) / 2, {
        width: partW - indent - 6,
        lineBreak: false,
        ellipsis: true,
      });

    const vals = showOpen
      ? [row.openingDr, row.openingCr, row.txDr, row.txCr, row.closingDr, row.closingCr]
      : [row.txDr, row.txCr, row.closingDr, row.closingCr];

    let cx = LEFT + partW;
    vals.forEach((v, idx) => {
      if (idx % 2 === 0) {
        doc.strokeColor('#E2E8F0').lineWidth(0.4).moveTo(cx, y).lineTo(cx, y + rh).stroke();
      }
      const txt = fmtTallyInr(v, true);
      if (txt) {
        doc.text(txt, cx + 3, y + (rh - 8) / 2, {
          width: valW - 6,
          align: 'right',
          lineBreak: false,
        });
      }
      cx += valW;
    });

    // Outer borders
    doc
      .strokeColor('#1E3A5F')
      .lineWidth(0.6)
      .moveTo(LEFT, y)
      .lineTo(LEFT, y + rh)
      .moveTo(LEFT + actualW, y)
      .lineTo(LEFT + actualW, y + rh)
      .stroke();

    y += rh;
  }

  // Grand Total row with double underline
  const th = 22;
  if (y + th > pageBottom) {
    doc.addPage();
    y = drawPdfHeader(doc, stmt.header, LEFT, actualW);
    y = drawColHeaders(y);
  }
  doc.rect(LEFT, y, actualW, th).fill('#E2E8F0');
  doc.fillColor('#1E3A5F').font('Helvetica-Bold').fontSize(8.5);
  doc.text('Grand Total', LEFT + 6, y + 6, { width: partW - 12 });

  const totVals = showOpen
    ? [
        stmt.totals.openingDr,
        stmt.totals.openingCr,
        stmt.totals.txDr,
        stmt.totals.txCr,
        stmt.totals.closingDr,
        stmt.totals.closingCr,
      ]
    : [stmt.totals.txDr, stmt.totals.txCr, stmt.totals.closingDr, stmt.totals.closingCr];

  let cx = LEFT + partW;
  totVals.forEach((v, idx) => {
    if (idx % 2 === 0) {
      doc.strokeColor('#94A3B8').lineWidth(0.5).moveTo(cx, y).lineTo(cx, y + th).stroke();
    }
    doc.text(fmtTallyInr(v, false), cx + 3, y + 6, {
      width: valW - 6,
      align: 'right',
      lineBreak: false,
    });
    cx += valW;
  });

  doc
    .strokeColor('#1E3A5F')
    .lineWidth(0.9)
    .moveTo(LEFT, y)
    .lineTo(LEFT + actualW, y)
    .moveTo(LEFT, y + th - 2)
    .lineTo(LEFT + actualW, y + th - 2)
    .moveTo(LEFT, y + th + 0.8)
    .lineTo(LEFT + actualW, y + th + 0.8)
    .moveTo(LEFT, y)
    .lineTo(LEFT, y + th + 0.8)
    .moveTo(LEFT + actualW, y)
    .lineTo(LEFT + actualW, y + th + 0.8)
    .stroke();
}

interface PdfTSection {
  leftTitle: string;
  rightTitle: string;
  left: TallyTLine[];
  right: TallyTLine[];
  leftTotal: number;
  rightTotal: number;
  totalLabel: string;
  isGrand: boolean;
}

function drawTFormatPdf(
  doc: PDFKit.PDFDocument,
  header: TallyHeaderMeta,
  sections: PdfTSection[],
  LEFT: number,
  WIDTH: number
) {
  const halfW = Math.floor(WIDTH / 2);
  const actualW = halfW * 2;
  const innerW = 78;
  const outerW = 84;
  const descW = halfW - innerW - outerW;
  const midX = LEFT + halfW;
  const pageBottom = doc.page.height - 46;

  let y = drawPdfHeader(doc, header, LEFT, actualW);

  const drawSectionHeader = (leftTitle: string, rightTitle: string) => {
    doc.rect(LEFT, y, actualW, 20).fill('#EEF2F7');
    doc.strokeColor('#1E3A5F').lineWidth(0.8).rect(LEFT, y, actualW, 20).stroke();
    doc.moveTo(midX, y).lineTo(midX, y + 20).stroke();

    doc.fillColor('#1E3A5F').font('Helvetica-Bold').fontSize(8.5);
    doc.text(leftTitle, LEFT + 6, y + 6, { width: descW - 10, lineBreak: false });
    doc.text('Inner', LEFT + descW, y + 6, { width: innerW - 6, align: 'right', lineBreak: false });
    doc.text('Amount (Rs)', LEFT + descW + innerW, y + 6, { width: outerW - 6, align: 'right', lineBreak: false });

    doc.text(rightTitle, midX + 6, y + 6, { width: descW - 10, lineBreak: false });
    doc.text('Inner', midX + descW, y + 6, { width: innerW - 6, align: 'right', lineBreak: false });
    doc.text('Amount (Rs)', midX + descW + innerW, y + 6, { width: outerW - 6, align: 'right', lineBreak: false });
    y += 20;
  };

  for (const sec of sections) {
    if (y + 52 > pageBottom) {
      doc.addPage();
      y = drawPdfHeader(doc, header, LEFT, actualW);
    }
    drawSectionHeader(sec.leftTitle, sec.rightTitle);

    const maxLen = Math.max(sec.left.length, sec.right.length);
    for (let i = 0; i < maxLen; i++) {
      const rh = 15.5;
      if (y + rh + 22 > pageBottom) {
        doc.addPage();
        y = drawPdfHeader(doc, header, LEFT, actualW);
        drawSectionHeader(sec.leftTitle, sec.rightTitle);
      }

      const l = sec.left[i];
      const r = sec.right[i];
      if (l?.isResult || r?.isResult) {
        doc.rect(LEFT, y, actualW, rh).fill('#F8FAFC');
      }

      const drawCell = (ox: number, line: TallyTLine | undefined) => {
        if (!line) return;
        const indent = line.level === 0 ? 6 : line.level === 1 ? 18 : 30;
        doc
          .fillColor(line.isResult ? '#1E3A5F' : line.level === 0 ? '#0F172A' : '#334155')
          .font(line.isBold || line.isResult ? 'Helvetica-Bold' : line.isItalic ? 'Helvetica-Oblique' : 'Helvetica')
          .fontSize(line.level === 0 ? 8.2 : 7.7)
          .text(line.label, ox + indent, y + 4, {
            width: descW - indent - 4,
            lineBreak: false,
            ellipsis: true,
          });

        if (line.innerAmount !== null && Math.abs(line.innerAmount) >= 0.005) {
          doc
            .font('Helvetica-Oblique')
            .fontSize(7.6)
            .fillColor('#334155')
            .text(fmtTallyInr(line.innerAmount, true), ox + descW, y + 4, {
              width: innerW - 6,
              align: 'right',
              lineBreak: false,
            });
        }
        if (line.outerAmount !== null && (line.level === 0 || line.isResult)) {
          doc
            .font(line.isBold || line.isResult ? 'Helvetica-Bold' : 'Helvetica')
            .fontSize(8.2)
            .fillColor(line.isResult ? '#1E3A5F' : '#0F172A')
            .text(fmtTallyInr(line.outerAmount, false), ox + descW + innerW, y + 4, {
              width: outerW - 6,
              align: 'right',
              lineBreak: false,
            });
        }
      };

      drawCell(LEFT, l);
      drawCell(midX, r);

      doc
        .strokeColor('#1E3A5F')
        .lineWidth(0.7)
        .moveTo(LEFT, y)
        .lineTo(LEFT, y + rh)
        .moveTo(midX, y)
        .lineTo(midX, y + rh)
        .moveTo(LEFT + actualW, y)
        .lineTo(LEFT + actualW, y + rh)
        .stroke();

      y += rh;
    }

    // Balanced section total row
    const th = sec.isGrand ? 22 : 19;
    doc.rect(LEFT, y, actualW, th).fill(sec.isGrand ? '#E2E8F0' : '#F1F5F9');
    doc.fillColor('#1E3A5F').font('Helvetica-Bold').fontSize(8.6);
    doc.text(sec.totalLabel, LEFT + 6, y + (th - 8) / 2, { width: descW - 10 });
    doc.text(fmtTallyInr(sec.leftTotal, false), LEFT + descW + innerW, y + (th - 8) / 2, {
      width: outerW - 6,
      align: 'right',
    });
    doc.text(sec.totalLabel, midX + 6, y + (th - 8) / 2, { width: descW - 10 });
    doc.text(fmtTallyInr(sec.rightTotal, false), midX + descW + innerW, y + (th - 8) / 2, {
      width: outerW - 6,
      align: 'right',
    });

    doc.strokeColor('#1E3A5F').lineWidth(0.8);
    doc.moveTo(LEFT, y).lineTo(LEFT + actualW, y);
    if (sec.isGrand) {
      doc.moveTo(LEFT, y + th - 2).lineTo(LEFT + actualW, y + th - 2);
      doc.moveTo(LEFT, y + th + 0.8).lineTo(LEFT + actualW, y + th + 0.8);
    } else {
      doc.moveTo(LEFT, y + th).lineTo(LEFT + actualW, y + th);
    }
    doc
      .moveTo(LEFT, y)
      .lineTo(LEFT, y + th + (sec.isGrand ? 0.8 : 0))
      .moveTo(midX, y)
      .lineTo(midX, y + th + (sec.isGrand ? 0.8 : 0))
      .moveTo(LEFT + actualW, y)
      .lineTo(LEFT + actualW, y + th + (sec.isGrand ? 0.8 : 0))
      .stroke();

    y += th + 12;
  }
}
