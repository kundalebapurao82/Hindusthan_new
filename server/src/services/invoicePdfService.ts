import PDFDocument from 'pdfkit';
import { readStoredUploadBuffer } from './storageService';
import { formatPlaceOfSupply } from '../utils/gstStates';

export interface InvoiceLineSnapshot {
  order_item_id: string;
  product_id: string;
  product_name: string;
  item_style: string;
  hsn_code: string;
  color: string;
  size_label: string;
  pieces_per_pack: number;
  packs: number;
  qty_pcs: number;
  mrp: number;
  rate: number;
  discount_pct: number;
  taxable_amount: number;
  gst_pct: number;
  cgst_pct: number;
  sgst_pct: number;
  igst_pct: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  total_tax: number;
  // v2 billing engine
  gross_amount?: number;
  item_discount_amount?: number;
  bill_discount_amount?: number;
  line_total?: number;
}

export interface InvoiceDiscountSnapshot {
  name: string;
  type: 'PERCENT' | 'AMOUNT';
  value: number;
  amount: number;
}

export interface InvoiceChargeSnapshot {
  name: string;
  amount: number;
  gst_pct: number;
}

export interface InvoiceTaxSlabSnapshot {
  gst_pct: number;
  taxable_amount: number;
  cgst_pct: number;
  sgst_pct: number;
  igst_pct: number;
  cgst_amount: number;
  sgst_amount: number;
  igst_amount: number;
  total_tax: number;
}

export interface InvoiceSnapshot {
  calc_version?: number;
  place_of_supply?: string;
  discounts?: InvoiceDiscountSnapshot[];
  charges?: InvoiceChargeSnapshot[];
  tax_slabs?: InvoiceTaxSlabSnapshot[];
  invoice_no: string;
  invoice_date: string;
  order_id: string;
  order_number: string;
  no_of_parcels: number | null;
  transport_name: string | null;
  terms_of_payment: string;
  seller: {
    firm_name: string;
    address: string;
    state: string;
    gstin: string;
    email: string | null;
    mobile: string | null;
    logo_url: string | null;
    payment_qr_url: string | null;
  };
  buyer: {
    shop_name: string;
    owner_name: string;
    gstin: string;
    mobile: string;
    email: string;
    bill_address: string;
    ship_address: string;
    state: string;
    shop_id_opt?: string | null;
  };
  tax_type: 'CGST_SGST' | 'IGST';
  lines: InvoiceLineSnapshot[];
  hsn_summary: Array<{
    hsn_code: string;
    taxable_value: number;
    cgst_pct: number;
    cgst_amount: number;
    sgst_pct: number;
    sgst_amount: number;
    igst_pct: number;
    igst_amount: number;
    total_tax: number;
  }>;
  totals: {
    total_packs: number;
    total_pcs: number;
    subtotal_taxable: number;
    total_cgst: number;
    total_sgst: number;
    total_igst: number;
    total_tax: number;
    amount_with_gst?: number;
    discount_pct?: number;
    discount_amount?: number;
    gross_subtotal?: number;
    item_discount_total?: number;
    bill_discount_total?: number;
    total_discount?: number;
    charges_total?: number;
    taxable_amount?: number;
    round_off: number;
    grand_total: number;
    tax_in_words: string;
    grand_total_in_words: string;
  };
}

/** Amount printed per line: qty x rate for v2 bills (discounts are listed in the summary), taxable value for legacy bills. */
export function lineDisplayAmount(line: InvoiceLineSnapshot): number {
  return line.gross_amount !== undefined ? line.gross_amount : line.taxable_amount;
}

/**
 * Discount rows for the invoice summary. Returns an empty list when no discount was applied,
 * so the whole discount section is hidden (no empty rows, no ₹0 values).
 */
export function buildInvoiceDiscountRows(snapshot: InvoiceSnapshot): Array<{ label: string; amount: number }> {
  if ((snapshot.calc_version ?? 1) < 2) {
    const amt = snapshot.totals.discount_amount ?? 0;
    return amt > 0 ? [{ label: `Discount (${snapshot.totals.discount_pct ?? 0}%)`, amount: amt }] : [];
  }
  const rows: Array<{ label: string; amount: number }> = [];
  if ((snapshot.totals.item_discount_total ?? 0) > 0) {
    rows.push({ label: 'Item Discounts', amount: snapshot.totals.item_discount_total! });
  }
  for (const d of snapshot.discounts ?? []) {
    if (d.amount <= 0) continue;
    const name = d.name?.trim() || 'Discount';
    rows.push({ label: d.type === 'PERCENT' ? `${name} (${d.value}%)` : name, amount: d.amount });
  }
  return rows;
}

/** Bank details and terms printed on every tax invoice (same as the shop's printed bill format). */
export const INVOICE_PRINT_DETAILS = {
  blessing: '|| EK TU HI NIRANKAR ||',
  payment_terms: 'Payment Within 30Days',
  bank_name: process.env.INVOICE_BANK_NAME ?? 'HDFC KOLHAPUR',
  bank_account: process.env.INVOICE_BANK_ACCOUNT ?? '01642320005050',
  bank_ifsc: process.env.INVOICE_BANK_IFSC ?? 'HDFC0000164',
  jurisdiction: process.env.INVOICE_JURISDICTION ?? 'KOLHAPUR',
};

/** One printed product row: a product (and rate) with its sizes and pieces per size. */
export interface PrintedInvoiceRow {
  product_label: string;
  hsn_code: string;
  mrp: number | null;
  rate: number;
  sizes: Array<{ size: string; qty_pcs: number }>;
  total_pcs: number;
  amount: number;
}

export function groupInvoiceRows(lines: InvoiceLineSnapshot[]): PrintedInvoiceRow[] {
  const map = new Map<string, PrintedInvoiceRow>();
  for (const line of lines) {
    if (line.packs <= 0 && line.qty_pcs <= 0) continue;
    const label = line.color && line.color.trim() && line.color.toLowerCase() !== 'default'
      ? `${line.item_style} ${line.color}`
      : line.item_style;
    const key = `${line.item_style}::${line.color}::${line.rate}::${line.mrp ?? ''}`;
    const row = map.get(key) ?? {
      product_label: label,
      hsn_code: line.hsn_code,
      mrp: line.mrp ?? null,
      rate: line.rate,
      sizes: [],
      total_pcs: 0,
      amount: 0,
    };
    const existingSize = row.sizes.find((x) => x.size === line.size_label);
    if (existingSize) existingSize.qty_pcs += line.qty_pcs;
    else row.sizes.push({ size: line.size_label, qty_pcs: line.qty_pcs });
    row.total_pcs += line.qty_pcs;
    row.amount = Math.round((row.amount + lineDisplayAmount(line) + Number.EPSILON) * 100) / 100;
    map.set(key, row);
  }
  return Array.from(map.values());
}

/** Rate-wise GST summary (Slab | Taxable value | Central | State/UT or Integrated). */
export function ratewiseSummary(snapshot: InvoiceSnapshot) {
  const slabs = (snapshot.tax_slabs ?? []).filter((x) => x.taxable_amount > 0 || x.total_tax > 0);
  if (slabs.length > 0) return slabs;
  const byRate = new Map<number, InvoiceTaxSlabSnapshot>();
  for (const l of snapshot.lines) {
    if (l.packs <= 0 && l.qty_pcs <= 0) continue;
    const r = byRate.get(l.gst_pct) ?? {
      gst_pct: l.gst_pct,
      taxable_amount: 0,
      cgst_pct: l.cgst_pct,
      sgst_pct: l.sgst_pct,
      igst_pct: l.igst_pct,
      cgst_amount: 0,
      sgst_amount: 0,
      igst_amount: 0,
      total_tax: 0,
    };
    r.taxable_amount += l.taxable_amount;
    r.cgst_amount += l.cgst_amount;
    r.sgst_amount += l.sgst_amount;
    r.igst_amount += l.igst_amount;
    r.total_tax += l.total_tax;
    byRate.set(l.gst_pct, r);
  }
  return Array.from(byRate.values());
}

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];

/** Rows under "Total" on the right of the footer: only what was applied on this bill. */
export function adjustmentRows(snapshot: InvoiceSnapshot): Array<{ label: string; pct: string; amount: string }> {
  const rows: Array<{ label: string; pct: string; amount: string }> = [];
  const t = snapshot.totals;
  if ((snapshot.calc_version ?? 1) >= 2) {
    if ((t.item_discount_total ?? 0) > 0) {
      rows.push({ label: 'ITEM DISCOUNT', pct: '', amount: formatMoney(t.item_discount_total ?? 0) });
    }
    let n = 0;
    for (const d of snapshot.discounts ?? []) {
      if (d.amount <= 0) continue;
      rows.push({
        label: `DISCOUNT ${ROMAN[n] ?? n + 1}`,
        pct: d.type === 'PERCENT' ? `${d.value.toFixed(2)}%` : '',
        amount: formatMoney(d.amount),
      });
      n += 1;
    }
    for (const c of snapshot.charges ?? []) {
      if (c.amount > 0) rows.push({ label: c.name.toUpperCase(), pct: '', amount: formatMoney(c.amount) });
    }
  } else if ((t.discount_amount ?? 0) > 0) {
    rows.push({
      label: 'DISCOUNT I',
      pct: `${Number(t.discount_pct ?? 0).toFixed(2)}%`,
      amount: formatMoney(t.discount_amount ?? 0),
    });
  }
  return rows;
}

function formatDateIn(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

function formatMoney(n: number): string {
  return Number(n).toFixed(2);
}

function formatIndian(n: number): string {
  return Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/**
 * Tax invoice PDF in the shop's printed bill format (header box, M/s + invoice details,
 * SrNo / Product / sizes / MRP / Rate / Qty / Amount, GSTIN + bank, rate-wise GST summary,
 * totals, bill amount in words, terms, Prepared By and signatory).
 */
export async function generateTaxInvoicePdf(
  snapshot: InvoiceSnapshot,
  dispatchOverride?: {
    no_of_parcels?: number | null;
    transport_name?: string | null;
    prepared_by?: string | null;
  }
): Promise<Buffer> {
  const qrBuf = await readStoredUploadBuffer(snapshot.seller.payment_qr_url);

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 20,
      info: { Title: `Tax Invoice ${snapshot.invoice_no}`, Author: snapshot.seller.firm_name },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const P = INVOICE_PRINT_DETAILS;
    const L = 24;
    const W = 547;
    const R = L + W;
    const TOP = 24;
    const BOTTOM = 818;
    const INK = '#111111';
    const GREY = '#EDEDED';
    const LINE = 0.7;

    const parcels = dispatchOverride?.no_of_parcels ?? snapshot.no_of_parcels ?? null;
    const transport = dispatchOverride?.transport_name ?? snapshot.transport_name ?? null;
    const preparedBy = dispatchOverride?.prepared_by ?? null;
    const firm = snapshot.seller.firm_name.replace(/^M\/S\.?\s*/i, '').replace(/-/g, ' ').toUpperCase();
    const isV2 = (snapshot.calc_version ?? 1) >= 2;
    const t = snapshot.totals;

    // Columns
    const cSr = { x: L, w: 26 };
    const cName = { x: cSr.x + cSr.w, w: 92 };
    const cMrp = { x: L + 337, w: 56 };
    const cRate = { x: cMrp.x + cMrp.w, w: 56 };
    const cQty = { x: cRate.x + cRate.w, w: 38 };
    const cAmt = { x: cQty.x + cQty.w, w: R - (cQty.x + cQty.w) };
    const cSizes = { x: cName.x + cName.w, w: cMrp.x - (cName.x + cName.w) };
    const SIZE_W = 31;
    const sizesPerLine = Math.max(1, Math.floor((cSizes.w - 6) / SIZE_W));
    const SPLIT = cMrp.x; // party block divider lines up with the MRP column
    const RIGHT_FOOT = cQty.x - 52; // totals block on the right of the footer

    const text = (
      str: string,
      x: number,
      y: number,
      opts: { w?: number; align?: 'left' | 'center' | 'right'; size?: number; bold?: boolean; font?: string } = {}
    ) => {
      doc
        .fillColor(INK)
        .font(opts.font ?? (opts.bold ? 'Helvetica-Bold' : 'Helvetica'))
        .fontSize(opts.size ?? 8)
        .text(str, x, y, { width: opts.w, align: opts.align ?? 'left', lineBreak: false, ellipsis: opts.w ? true : undefined });
    };
    const hline = (x1: number, x2: number, y: number, dash = false) => {
      doc.save().lineWidth(dash ? 0.5 : LINE).strokeColor(INK);
      if (dash) doc.dash(2.5, { space: 2 });
      doc.moveTo(x1, y).lineTo(x2, y).stroke();
      doc.restore();
    };
    const vline = (x: number, y1: number, y2: number) => {
      doc.save().lineWidth(LINE).strokeColor(INK).moveTo(x, y1).lineTo(x, y2).stroke().restore();
    };

    // ---- printed rows & footer sizes
    const rows = groupInvoiceRows(snapshot.lines);
    const adjust = adjustmentRows(snapshot);
    const slabs = ratewiseSummary(snapshot);
    const intra = snapshot.tax_type === 'CGST_SGST';
    const roundOff = Number(t.round_off ?? 0);
    const taxRows: Array<[string, string]> = [];
    if (t.total_tax > 0 || slabs.some((x) => x.total_tax > 0)) {
      if (intra) {
        taxRows.push(['Central Tax', formatMoney(t.total_cgst ?? 0)]);
        taxRows.push(['State/UT Tax', formatMoney(t.total_sgst ?? 0)]);
      } else {
        taxRows.push(['Integrated Tax', formatMoney(t.total_igst ?? 0)]);
      }
    }
    if (Math.abs(roundOff) >= 0.005) taxRows.push(['Round Off', formatMoney(roundOff)]);

    const F1 = 15; // GSTIN | Total
    const F2 = Math.max(40, adjust.length * 11 + 8); // bank | discounts
    const F3 = Math.max(46, 16 + Math.max(slabs.length * 10, (taxRows.length + 1) * 11)); // ratewise | taxes
    const F4 = 17; // bill amount | grand total
    const F5 = 78; // terms, prepared by, QR, signatory
    const footerTop = BOTTOM - (F1 + F2 + F3 + F4 + F5);

    const rowHeight = (r: PrintedInvoiceRow) => 8 + Math.ceil(r.sizes.length / sizesPerLine) * 20;

    // Split rows into pages
    const HEADER_BOTTOM = 166;
    const pages: PrintedInvoiceRow[][] = [[]];
    let used = 4;
    for (const r of rows) {
      const h = rowHeight(r);
      if (used + h > footerTop - HEADER_BOTTOM && pages[pages.length - 1].length > 0) {
        pages.push([]);
        used = 4;
      }
      pages[pages.length - 1].push(r);
      used += h;
    }

    const drawHeader = () => {
      text(P.blessing, L, 13, { w: W, align: 'center', size: 7 });
      doc.lineWidth(LINE).strokeColor(INK).rect(L, TOP, W, BOTTOM - TOP).stroke();
      // Firm name
      doc.rect(L, TOP, W, 26).fillAndStroke(GREY, INK);
      text(firm, L, TOP + 5, { w: W, align: 'center', size: 18, font: 'Times-Bold' });
      hline(L, R, TOP + 26);
      // Address
      const addr = `${snapshot.seller.address}${snapshot.seller.mobile ? `. PHONE NO. : ${snapshot.seller.mobile}` : ''}`;
      doc.fillColor(INK).font('Helvetica').fontSize(8.5).text(addr, L + 40, TOP + 30, { width: W - 80, align: 'center', height: 22 });
      hline(L, R, TOP + 54);
      // Memo line
      text('Debit Memo', L + 4, TOP + 57, { size: 7.5 });
      text('TAX INVOICE', L, TOP + 56.5, { w: W, align: 'center', size: 8.5 });
      text('Original', R - 60, TOP + 57, { w: 56, align: 'right', size: 7.5 });
      hline(L, R, TOP + 67);
      // Party & invoice details
      const py = TOP + 67;
      const ph = 63;
      vline(SPLIT, py, py + ph);
      doc.rect(SPLIT, py, R - SPLIT, 28).fillAndStroke(GREY, INK);
      text('M/s. :', L + 4, py + 5, { size: 8 });
      text(snapshot.buyer.shop_name, L + 34, py + 4, { w: SPLIT - L - 40, size: 9.5 });
      const buyerAddr = snapshot.buyer.bill_address || snapshot.buyer.ship_address || '';
      doc.fillColor(INK).font('Helvetica').fontSize(8).text(buyerAddr, L + 34, py + 19, { width: SPLIT - L - 40, height: 20, ellipsis: true });
      doc.font('Helvetica-Bold').fontSize(7.5).text('Place of Supply : ', L + 4, py + 49, { continued: true, lineBreak: false })
        .font('Helvetica').text(formatPlaceOfSupply(snapshot.place_of_supply ?? snapshot.buyer.state), { lineBreak: false });
      const kv = (label: string, value: string, y: number, size = 8) => {
        text(label, SPLIT + 4, y, { size });
        text(`:  ${value}`, SPLIT + 56, y, { size, w: R - SPLIT - 62 });
      };
      kv('Invoice No.', snapshot.invoice_no, py + 4, 8.5);
      kv('Date', formatDateIn(snapshot.invoice_date), py + 16, 8.5);
      kv('Transport', transport ?? '', py + 31, 7.5);
      kv('L.R. No', '', py + 40, 7.5);
      kv('L.R. Date', ' /  /', py + 49, 7.5);
      text(`CARTON BOX :  ${parcels ?? ''}`, R - 90, py + 49, { w: 86, align: 'right', size: 7.5 });
      hline(L, R, py + ph);
      // Table header
      const hy = py + ph;
      text('SrNo', cSr.x + 2, hy + 3, { w: cSr.w - 2, size: 7 });
      text('Product Name', cName.x + 3, hy + 3, { w: cName.w - 4, size: 7 });
      text('MRP.', cMrp.x, hy + 3, { w: cMrp.w - 6, align: 'right', size: 7 });
      text('Rate', cRate.x, hy + 3, { w: cRate.w, align: 'center', size: 7 });
      text('Qty', cQty.x, hy + 3, { w: cQty.w, align: 'center', size: 7 });
      text('Amount', cAmt.x, hy + 3, { w: cAmt.w - 4, align: 'right', size: 7 });
      hline(L, R, hy + 12);
      return hy + 12;
    };

    const drawColumns = (y1: number, y2: number) => {
      for (const x of [cName.x, cSizes.x, cMrp.x, cRate.x, cQty.x, cAmt.x]) vline(x, y1, y2);
    };

    const drawFooter = (last: boolean) => {
      let y = footerTop;
      hline(L, R, y);
      // F1
      doc.rect(L, y, RIGHT_FOOT - L, F1).fillAndStroke(GREY, INK);
      text('GSTIN No.: ', L + 4, y + 3.5, { size: 8.5, bold: true });
      text(snapshot.seller.gstin, L + 58, y + 3, { size: 9.5 });
      text(P.payment_terms, RIGHT_FOOT - 160, y + 3.5, { w: 154, align: 'right', size: 8.5 });
      vline(RIGHT_FOOT, y, BOTTOM - F5);
      text('Total :', RIGHT_FOOT + 4, y + 3.5, { size: 8.5, bold: true });
      text(String(t.total_packs), cQty.x - 6, y + 3.5, { w: cQty.w, align: 'right', size: 8.5, bold: true });
      if (last) {
        const totalAmount = isV2 ? t.gross_subtotal ?? t.subtotal_taxable : t.subtotal_taxable;
        text(formatMoney(totalAmount), cAmt.x, y + 3.5, { w: cAmt.w - 4, align: 'right', size: 8.5, bold: true });
      }
      y += F1;
      hline(L, R, y);
      // F2: bank | adjustments
      text('Bank Name', L + 4, y + 4, { size: 8 });
      text(`:  ${P.bank_name}`, L + 80, y + 4, { size: 8 });
      text('Bank A/c. No.', L + 4, y + 15, { size: 8 });
      text(`:  ${P.bank_account}`, L + 80, y + 15, { size: 8 });
      text('RTGS/IFSC Code', L + 4, y + 26, { size: 8 });
      text(`:  ${P.bank_ifsc}`, L + 80, y + 26, { size: 8 });
      if (last) {
        adjust.forEach((a, i) => {
          const ry = y + 4 + i * 11;
          text(a.label, RIGHT_FOOT + 4, ry, { size: 8, w: 54 });
          text(a.pct, RIGHT_FOOT + 56, ry, { size: 8, w: 40, align: 'right' });
          text(a.amount, cAmt.x - 10, ry, { w: cAmt.w + 6, align: 'right', size: 8 });
        });
      }
      y += F2;
      hline(L, R, y);
      // F3: ratewise summary | taxable & taxes
      if (last) {
        const colX = { slab: L + 60, taxable: L + 110, r1: L + 185, a1: L + 225, r2: L + 285, a2: L + 330 };
        text('Ratewise', L + 4, y + 16, { size: 7.5 });
        text('Summary :', L + 4, y + 25, { size: 7.5 });
        if (intra) {
          text('Central', colX.r1 + 10, y + 2, { size: 6.5, font: 'Times-Roman' });
          text('State/UT', colX.r2 + 10, y + 2, { size: 6.5, font: 'Times-Roman' });
        } else {
          text('Integrated', colX.r1 + 10, y + 2, { size: 6.5, font: 'Times-Roman' });
        }
        text('Slab', colX.slab, y + 9, { size: 7 });
        text('Taxable Value', colX.taxable, y + 9, { size: 7 });
        text('Rate', colX.r1, y + 9, { size: 7 });
        text('Amount', colX.a1, y + 9, { size: 7 });
        if (intra) {
          text('Rate', colX.r2, y + 9, { size: 7 });
          text('Amount', colX.a2, y + 9, { size: 7 });
        }
        slabs.forEach((sl, i) => {
          const ry = y + 18 + i * 10;
          const f = { size: 7.5, font: 'Times-Roman' };
          text(`${sl.gst_pct.toFixed(2)}%`, colX.slab - 4, ry, f);
          text(formatMoney(sl.taxable_amount), colX.taxable - 6, ry, { ...f, w: 60, align: 'right' });
          if (intra) {
            text(`${sl.cgst_pct.toFixed(2)}%`, colX.r1, ry, f);
            text(formatMoney(sl.cgst_amount), colX.a1, ry, { ...f, w: 48, align: 'right' });
            text(`${sl.sgst_pct.toFixed(2)}%`, colX.r2, ry, f);
            text(formatMoney(sl.sgst_amount), colX.a2, ry, { ...f, w: 48, align: 'right' });
          } else {
            text(`${sl.igst_pct.toFixed(2)}%`, colX.r1, ry, f);
            text(formatMoney(sl.igst_amount), colX.a1, ry, { ...f, w: 48, align: 'right' });
          }
        });
        hline(RIGHT_FOOT, R, y + 2);
        text('Taxable Amount', RIGHT_FOOT + 4, y + 5, { size: 8.5, bold: true });
        text(formatMoney(t.taxable_amount ?? t.subtotal_taxable), cAmt.x - 10, y + 5, { w: cAmt.w + 6, align: 'right', size: 8.5, bold: true });
        taxRows.forEach(([label, val], i) => {
          const ry = y + 17 + i * 11;
          text(label, RIGHT_FOOT + 4, ry, { size: 8 });
          text(val, cAmt.x - 10, ry, { w: cAmt.w + 6, align: 'right', size: 8 });
        });
      }
      y += F3;
      hline(L, R, y);
      // F4: bill amount | grand total
      doc.rect(RIGHT_FOOT, y, R - RIGHT_FOOT, F4).fillAndStroke(GREY, INK);
      text('Bill Amount :', L + 4, y + 4.5, { size: 7.5 });
      if (last) {
        text(t.grand_total_in_words.replace(/^Rupees\s+/i, ''), L + 60, y + 4, { size: 8.5, font: 'Helvetica-Oblique', w: RIGHT_FOOT - L - 64 });
        text('Grand Total', RIGHT_FOOT + 4, y + 4, { size: 9.5, bold: true });
        text(formatIndian(t.grand_total), cAmt.x - 20, y + 4, { w: cAmt.w + 16, align: 'right', size: 9.5, bold: true });
      } else {
        text('C/F to Next page', RIGHT_FOOT + 4, y + 4.5, { size: 8 });
      }
      y += F4;
      hline(L, R, y);
      // F5: terms | QR | signatory (no "Checked By")
      text('Terms & Condition :', L + 4, y + 4, { size: 7.5 });
      text('1.  Goods once sold will not be taken back.', L + 4, y + 13, { size: 7 });
      text('2.  Interest @24% p.a. will be charged from the date of bill beyond prescribed period.', L + 4, y + 21, { size: 7 });
      text(`3.  "Subject to '${P.jurisdiction}' Jurisdiction only.   E.&.O.E"`, L + 4, y + 31, { size: 7 });
      if (preparedBy) {
        text('Prepared By :', L + 4, y + 62, { size: 8 });
        text(preparedBy.toUpperCase(), L + 66, y + 62, { size: 8, w: 200 });
      }
      if (qrBuf) {
        try {
          doc.image(qrBuf, L + 352, y + 6, { fit: [66, 66] });
        } catch {
          /* QR image unreadable: leave the space empty */
        }
      }
      text(`For, ${firm}`, R - 170, y + 5, { w: 166, align: 'right', size: 8.5 });
      text('(Authorised Signatory)', R - 170, y + 64, { w: 160, align: 'right', size: 7.5, font: 'Helvetica-Oblique' });
    };

    let sr = 0;
    pages.forEach((pageRows, pageIdx) => {
      if (pageIdx > 0) doc.addPage();
      const last = pageIdx === pages.length - 1;
      const bodyTop = drawHeader();
      drawColumns(bodyTop - 12, footerTop);
      let y = bodyTop + 4;
      if (pageIdx > 0) text('B/F->', cQty.x, bodyTop + 1, { w: cQty.w, align: 'center', size: 6.5 });
      for (const r of pageRows) {
        sr += 1;
        const h = rowHeight(r);
        const midY = y + h / 2 - 7;
        text(String(sr), cSr.x, y + 3, { w: cSr.w - 4, align: 'right', size: 8.5 });
        text(r.product_label, cName.x + 3, y + 3, { w: cName.w - 4, size: 8.5 });
        text('HSN', cSr.x + 2, y + 14, { size: 8 });
        text(r.hsn_code, cName.x + 3, y + 14, { w: cName.w - 10, align: 'center', size: 8 });
        for (let i = 0; i < r.sizes.length; i += 1) {
          const line = Math.floor(i / sizesPerLine);
          const col = i % sizesPerLine;
          const sx = cSizes.x + 6 + col * SIZE_W;
          const sy = y + 3 + line * 20;
          text(r.sizes[i].size, sx, sy, { w: SIZE_W - 2, size: 8.5 });
          text(String(r.sizes[i].qty_pcs), sx + 2, sy + 11, { w: SIZE_W - 2, size: 8.5 });
        }
        text(r.mrp !== null && r.mrp > 0 ? formatMoney(r.mrp) : '', cMrp.x, midY + 4, { w: cMrp.w - 6, align: 'right', size: 8.5 });
        text(formatMoney(r.rate), cRate.x, midY + 4, { w: cRate.w - 8, align: 'right', size: 8.5 });
        text(String(r.total_pcs), cQty.x, midY + 4, { w: cQty.w, align: 'center', size: 8.5 });
        text(formatMoney(r.amount), cAmt.x, midY + 4, { w: cAmt.w - 4, align: 'right', size: 8.5 });
        y += h;
        hline(L, R, y - 2, true);
      }
      drawFooter(last);
    });

    doc.end();
  });
}
