import PDFDocument from 'pdfkit';
import { formatPlaceOfSupply } from '../utils/gstStates';
import type { CreditNoteSnapshot } from './creditNoteService';

function money(n: number): string {
  return (Number(n) || 0).toFixed(2);
}

function dateIn(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

/** A4 GST credit note referencing the original tax invoice. */
export function generateCreditNotePdf(
  snapshot: CreditNoteSnapshot,
  meta: { status: 'ACTIVE' | 'CANCELLED' }
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 24,
      info: { Title: `Credit Note ${snapshot.credit_note_no}`, Author: snapshot.seller?.firm_name ?? '' },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const LEFT = 24;
    const WIDTH = 547;
    const NAVY = '#1B2A4A';
    const BORDER = '#CBD5E1';
    let y = 24;

    // Header
    doc.rect(LEFT, y, WIDTH, 64).strokeColor(NAVY).lineWidth(1).stroke();
    doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(14).text(snapshot.seller?.firm_name ?? '', LEFT + 10, y + 8, { width: 360 });
    doc.fillColor('#334155').font('Helvetica').fontSize(8.5).text(snapshot.seller?.address ?? '', LEFT + 10, y + 26, { width: 360 });
    doc.font('Helvetica-Bold').fillColor(NAVY).fontSize(8.5).text(`GSTIN: ${snapshot.seller?.gstin ?? ''}`, LEFT + 10, y + 48);
    doc.rect(LEFT + WIDTH - 140, y, 140, 64).fillAndStroke(NAVY, NAVY);
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(13).text('CREDIT NOTE', LEFT + WIDTH - 135, y + 16, { width: 130, align: 'center' });
    doc.font('Helvetica').fontSize(7.5).text('(GST - Section 34)', LEFT + WIDTH - 135, y + 36, { width: 130, align: 'center' });
    y += 70;

    if (meta.status === 'CANCELLED') {
      doc.fillColor('#B91C1C').font('Helvetica-Bold').fontSize(11).text('CANCELLED', LEFT, y, { width: WIDTH, align: 'center' });
      y += 16;
    }

    // Parties & references
    const boxH = 84;
    doc.rect(LEFT, y, WIDTH, boxH).strokeColor(BORDER).lineWidth(0.8).stroke();
    doc.moveTo(LEFT + 280, y).lineTo(LEFT + 280, y + boxH).stroke();
    doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(9).text('ISSUED TO:', LEFT + 6, y + 5);
    doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(9.5).text(snapshot.buyer?.shop_name ?? '', LEFT + 6, y + 17, { width: 268 });
    doc
      .font('Helvetica')
      .fontSize(8.5)
      .fillColor('#334155')
      .text(
        `${snapshot.buyer?.bill_address ?? ''}\nGSTIN: ${snapshot.buyer?.gstin || 'N/A'}\nPlace of Supply: ${formatPlaceOfSupply(snapshot.place_of_supply ?? snapshot.buyer?.state)}`,
        LEFT + 6,
        y + 30,
        { width: 268 }
      );
    doc
      .fillColor(NAVY)
      .font('Helvetica-Bold')
      .fontSize(9)
      .text(`Credit Note No: ${snapshot.credit_note_no}`, LEFT + 286, y + 6, { width: 255 });
    doc
      .fillColor('#334155')
      .font('Helvetica')
      .fontSize(8.5)
      .text(
        `Date: ${dateIn(snapshot.note_date)}${snapshot.original_invoice_no ? `\nAgainst Invoice: ${snapshot.original_invoice_no} dated ${dateIn(snapshot.original_invoice_date ?? snapshot.note_date)}` : ''}\nReason: ${snapshot.reason_label}${snapshot.restock ? ' (goods returned to stock)' : ''}${snapshot.remarks ? `\nRemarks: ${snapshot.remarks}` : ''}`,
        LEFT + 286,
        y + 20,
        { width: 255 }
      );
    y += boxH + 8;

    // Lines
    const cols = [
      { label: 'Sr.', w: 24, align: 'center' as const },
      { label: 'Product', w: 170, align: 'left' as const },
      { label: 'HSN', w: 56, align: 'center' as const },
      { label: 'Pkts', w: 36, align: 'center' as const },
      { label: 'Pcs', w: 40, align: 'right' as const },
      { label: 'Rate', w: 50, align: 'right' as const },
      { label: 'Taxable', w: 66, align: 'right' as const },
      { label: 'GST %', w: 40, align: 'right' as const },
      { label: 'Amount', w: 65, align: 'right' as const },
    ];
    const header = (top: number) => {
      doc.rect(LEFT, top, WIDTH, 20).fillAndStroke(NAVY, NAVY);
      let cx = LEFT;
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(8);
      for (const c of cols) {
        doc.text(c.label, cx + 2, top + 6, { width: c.w - 4, align: c.align, lineBreak: false });
        cx += c.w;
      }
      return top + 20;
    };
    y = header(y);
    snapshot.lines.forEach((l, i) => {
      const label = `${l.product_name} ${l.item_style} (${l.size_label})${l.mrp ? ` MRP ${money(l.mrp)}` : ''}`;
      doc.font('Helvetica').fontSize(8.5);
      const h = Math.max(20, Math.ceil(doc.heightOfString(label, { width: 164 })) + 8);
      if (y + h > 740) {
        doc.addPage();
        y = header(24);
      }
      doc.rect(LEFT, y, WIDTH, h).strokeColor(BORDER).lineWidth(0.5).stroke();
      const cells = [
        String(i + 1),
        label,
        l.hsn_code,
        l.packs > 0 ? String(l.packs) : '—',
        l.qty_pcs > 0 ? String(l.qty_pcs) : '—',
        money(l.rate),
        money(l.taxable_amount),
        `${l.gst_pct}%`,
        money(l.line_total),
      ];
      let cx = LEFT;
      doc.fillColor('#0F172A');
      cells.forEach((cell, ci) => {
        doc.text(cell, cx + 3, y + 5, {
          width: cols[ci].w - 6,
          align: cols[ci].align,
          ...(ci === 1 ? {} : { lineBreak: false }),
        });
        cx += cols[ci].w;
      });
      y += h;
    });
    y += 10;

    // Summary
    if (y > 620) {
      doc.addPage();
      y = 24;
    }
    const rows: Array<[string, string, boolean?]> = [['Taxable Value', money(snapshot.totals.taxable_amount)]];
    for (const s of snapshot.tax_slabs) {
      if (snapshot.tax_type === 'CGST_SGST') {
        if (s.cgst_amount > 0) rows.push([`CGST @${s.cgst_pct}%`, money(s.cgst_amount)]);
        if (s.sgst_amount > 0) rows.push([`SGST @${s.sgst_pct}%`, money(s.sgst_amount)]);
      } else if (s.igst_amount > 0) {
        rows.push([`IGST @${s.igst_pct}%`, money(s.igst_amount)]);
      }
    }
    if (snapshot.totals.round_off !== 0) rows.push(['Round Off', money(snapshot.totals.round_off)]);
    rows.push(['TOTAL CREDIT (INR)', `Rs. ${money(snapshot.totals.total_amount)}`, true]);
    const rx = LEFT + WIDTH - 250;
    const boxH2 = rows.length * 18 + 8;
    doc.rect(rx, y, 250, boxH2).strokeColor(NAVY).lineWidth(0.8).stroke();
    let ty = y + 6;
    for (const [label, val, bold] of rows) {
      doc
        .fillColor(bold ? NAVY : '#334155')
        .font(bold ? 'Helvetica-Bold' : 'Helvetica')
        .fontSize(bold ? 10 : 9)
        .text(label, rx + 8, ty, { width: 140, lineBreak: false })
        .text(val, rx + 150, ty, { width: 92, align: 'right', lineBreak: false });
      ty += 18;
    }
    y += boxH2 + 12;
    doc
      .fillColor('#334155')
      .font('Helvetica')
      .fontSize(9)
      .text('Amount (in words): ', LEFT, y, { continued: true })
      .font('Helvetica-Bold')
      .fillColor(NAVY)
      .text(snapshot.totals.total_in_words);
    y += 40;
    doc
      .fillColor(NAVY)
      .font('Helvetica-Bold')
      .fontSize(9)
      .text(`For ${snapshot.seller?.firm_name ?? ''}`, LEFT + WIDTH - 220, y, { width: 210, align: 'right' });
    doc
      .fillColor('#334155')
      .font('Helvetica')
      .fontSize(8.5)
      .text('Authorised Signatory', LEFT + WIDTH - 220, y + 40, { width: 210, align: 'right' });
    doc.end();
  });
}
