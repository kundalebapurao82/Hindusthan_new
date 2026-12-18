import ExcelJS from 'exceljs';
import {
  buildInvoiceDiscountRows,
  lineDisplayAmount,
  type InvoiceSnapshot,
} from './invoicePdfService';

const MONEY = '#,##0.00';

function istDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric' });
}

/** Ordered totals rows, matching the on-screen invoice and the PDF. */
function totalsRows(s: InvoiceSnapshot): Array<{ label: string; amount: number; bold?: boolean }> {
  const t = s.totals;
  const rows: Array<{ label: string; amount: number; bold?: boolean }> = [];
  const discounts = buildInvoiceDiscountRows(s);
  const taxRows = (): Array<{ label: string; amount: number }> => {
    const slabs = (s.tax_slabs ?? []).filter((x) => x.taxable_amount > 0 || x.total_tax > 0);
    if (slabs.length > 0) {
      return slabs.flatMap((x) =>
        s.tax_type === 'CGST_SGST'
          ? [
              { label: `CGST @ ${x.cgst_pct}%`, amount: x.cgst_amount },
              { label: `SGST @ ${x.sgst_pct}%`, amount: x.sgst_amount },
            ]
          : [{ label: `IGST @ ${x.igst_pct}%`, amount: x.igst_amount }]
      );
    }
    return s.tax_type === 'CGST_SGST'
      ? [
          { label: 'CGST', amount: t.total_cgst },
          { label: 'SGST', amount: t.total_sgst },
        ]
      : [{ label: 'IGST', amount: t.total_igst }];
  };

  if ((s.calc_version ?? 1) >= 2) {
    rows.push({ label: 'Gross Amount', amount: t.gross_subtotal ?? t.subtotal_taxable });
    for (const d of discounts) rows.push({ label: `Less: ${d.label}`, amount: -d.amount });
    if (discounts.length > 1) rows.push({ label: 'Total Discount', amount: -(t.total_discount ?? 0) });
    for (const c of s.charges ?? []) if (c.amount > 0) rows.push({ label: `Add: ${c.name}`, amount: c.amount });
    rows.push({ label: 'Taxable Amount', amount: t.taxable_amount ?? t.subtotal_taxable, bold: true });
    rows.push(...taxRows());
  } else {
    rows.push({ label: 'Subtotal (Taxable Value)', amount: t.subtotal_taxable });
    rows.push(...taxRows());
    rows.push({ label: 'Total with GST', amount: t.amount_with_gst ?? t.subtotal_taxable + t.total_tax, bold: true });
    for (const d of discounts) rows.push({ label: `Less: ${d.label}`, amount: -d.amount });
  }
  if (Math.abs(t.round_off ?? 0) >= 0.005) rows.push({ label: 'Round Off', amount: t.round_off });
  rows.push({ label: 'GRAND TOTAL (INR)', amount: t.grand_total, bold: true });
  return rows;
}

/** The tax invoice as an Excel workbook (.xlsx), built from the invoice's saved snapshot. */
export async function generateTaxInvoiceXlsx(
  s: InvoiceSnapshot,
  dispatch?: { no_of_parcels?: number | null; transport_name?: string | null }
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = s.seller.firm_name;
  wb.created = new Date();
  const ws = wb.addWorksheet('Tax Invoice', {
    pageSetup: { paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });
  ws.columns = [
    { width: 6 }, { width: 30 }, { width: 12 }, { width: 10 }, { width: 10 },
    { width: 9 }, { width: 9 }, { width: 10 }, { width: 12 }, { width: 14 }, { width: 8 },
  ];
  const lastCol = 11;
  const merge = (r: number, text: string, opts: Partial<ExcelJS.Font> = {}) => {
    ws.mergeCells(r, 1, r, lastCol);
    const c = ws.getCell(r, 1);
    c.value = text;
    c.font = { size: 10, ...opts };
    c.alignment = { wrapText: true, vertical: 'top' };
  };

  let r = 1;
  merge(r++, 'TAX INVOICE', { bold: true, size: 12 });
  merge(r++, s.seller.firm_name, { bold: true, size: 14 });
  merge(r++, s.seller.address);
  merge(
    r++,
    [`GSTIN: ${s.seller.gstin}`, `State: ${s.seller.state}`, s.seller.mobile ? `Mob: ${s.seller.mobile}` : '', s.seller.email ? `Email: ${s.seller.email}` : '']
      .filter(Boolean)
      .join('  |  ')
  );
  r++;

  const info: Array<[string, string]> = [
    ['Invoice No', s.invoice_no],
    ['Invoice Date', istDate(s.invoice_date)],
    ['Order Ref', s.order_number],
    ['Place of Supply', s.place_of_supply ?? s.buyer.state],
    ['Tax Type', s.tax_type === 'IGST' ? 'IGST' : 'CGST + SGST'],
    ['No. of Parcels', String(dispatch?.no_of_parcels ?? s.no_of_parcels ?? '—')],
    ['Transport', dispatch?.transport_name ?? s.transport_name ?? '—'],
    ['Terms', s.terms_of_payment],
  ];
  const buyer: Array<[string, string]> = [
    ['Billed To', s.buyer.shop_name],
    ['Proprietor', s.buyer.owner_name],
    ['GSTIN', s.buyer.gstin || 'N/A'],
    ['Mobile', s.buyer.mobile],
    ['Bill Address', s.buyer.bill_address],
    ['Ship Address', s.buyer.ship_address],
    ['State', s.buyer.state],
    ['', ''],
  ];
  for (let i = 0; i < info.length; i++) {
    const row = ws.getRow(r++);
    row.getCell(1).value = buyer[i][0];
    row.getCell(1).font = { bold: true, size: 9 };
    ws.mergeCells(row.number, 2, row.number, 5);
    row.getCell(2).value = buyer[i][1];
    row.getCell(2).alignment = { wrapText: true };
    ws.mergeCells(row.number, 7, row.number, 8);
    row.getCell(7).value = info[i][0];
    row.getCell(7).font = { bold: true, size: 9 };
    ws.mergeCells(row.number, 9, row.number, 11);
    row.getCell(9).value = info[i][1];
  }
  r++;

  const header = ws.getRow(r++);
  ['Sr.', 'Product Name', 'Color', 'Size', 'HSN', 'Pcs/Pkt', 'Packs', 'Total Pcs', 'Rate', 'Amount', 'GST %'].forEach((h, i) => {
    const c = header.getCell(i + 1);
    c.value = h;
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1B2A4A' } };
    c.alignment = { horizontal: i >= 5 ? 'right' : 'left' };
  });

  let sr = 0;
  for (const l of s.lines) {
    if (l.packs <= 0 && l.qty_pcs <= 0) continue;
    const row = ws.getRow(r++);
    row.values = [
      ++sr,
      l.product_name ? `${l.item_style} — ${l.product_name}` : l.item_style,
      l.color,
      l.size_label,
      l.hsn_code,
      l.pieces_per_pack,
      l.packs,
      l.qty_pcs,
      l.rate,
      lineDisplayAmount(l),
      l.gst_pct,
    ];
    row.getCell(9).numFmt = MONEY;
    row.getCell(10).numFmt = MONEY;
  }
  const tot = ws.getRow(r++);
  tot.getCell(2).value = 'TOTAL';
  tot.getCell(7).value = s.totals.total_packs;
  tot.getCell(8).value = s.totals.total_pcs;
  tot.font = { bold: true };
  r++;

  for (const t of totalsRows(s)) {
    const row = ws.getRow(r++);
    ws.mergeCells(row.number, 7, row.number, 9);
    row.getCell(7).value = t.label;
    row.getCell(10).value = t.amount;
    row.getCell(10).numFmt = MONEY;
    if (t.bold) {
      row.getCell(7).font = { bold: true };
      row.getCell(10).font = { bold: true };
    }
  }
  r++;
  merge(r++, `Amount in words: ${s.totals.grand_total_in_words}`, { italic: true });
  if (s.totals.tax_in_words) merge(r++, `Tax in words: ${s.totals.tax_in_words}`, { italic: true, size: 9 });

  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf as ArrayBuffer);
}
