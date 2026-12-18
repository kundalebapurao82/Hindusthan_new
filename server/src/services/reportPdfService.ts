import PDFDocument from 'pdfkit';
import type { buildSalesReport } from './reportService';

type SalesReport = Awaited<ReturnType<typeof buildSalesReport>>;

const money = (n: number | null) => (n === null ? '—' : (Number(n) || 0).toFixed(2));

/** Printable A4 sales report (summary + breakdown tables). */
export function generateSalesReportPdf(report: SalesReport, firmName: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 28, info: { Title: `Sales Report ${report.range.from} to ${report.range.to}` } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const LEFT = 28;
    const WIDTH = 539;
    const NAVY = '#1B2A4A';
    let y = 28;

    doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(15).text(firmName, LEFT, y);
    y += 20;
    doc.font('Helvetica').fontSize(10).fillColor('#334155').text(
      `Sales Report: ${report.range.label} (${report.range.from} to ${report.range.to})`,
      LEFT,
      y
    );
    y += 22;

    const k = report.kpis;
    const kpis: Array<[string, string]> = [
      ['Total Bills', String(k.total_bills)],
      ['Total Amount', money(k.total_sales)],
    ];
    const colW = WIDTH / 2;
    kpis.forEach(([label, value], i) => {
      const cx = LEFT + (i % 2) * colW;
      const cy = y + Math.floor(i / 2) * 18;
      doc.font('Helvetica').fontSize(9).fillColor('#475569').text(label, cx, cy, { width: colW - 110 });
      doc.font('Helvetica-Bold').fillColor(NAVY).text(value, cx + colW - 110, cy, { width: 100, align: 'right' });
    });
    y += Math.ceil(kpis.length / 2) * 18 + 14;

    const table = (title: string, rows: SalesReport['by_product']) => {
      if (rows.length === 0) return;
      if (y > 700) {
        doc.addPage();
        y = 28;
      }
      doc.font('Helvetica-Bold').fontSize(11).fillColor(NAVY).text(title, LEFT, y);
      y += 16;
      const cols = [
        { label: 'Name', w: 309, align: 'left' as const },
        { label: 'Total Bills', w: 120, align: 'right' as const },
        { label: 'Total Amount', w: 120, align: 'right' as const },
      ];
      const header = () => {
        doc.rect(LEFT, y, WIDTH, 18).fill(NAVY);
        let cx = LEFT;
        doc.font('Helvetica-Bold').fontSize(8).fillColor('#FFFFFF');
        for (const c of cols) {
          doc.text(c.label, cx + 3, y + 5, { width: c.w - 6, align: c.align, lineBreak: false });
          cx += c.w;
        }
        y += 18;
      };
      header();
      for (const r of rows) {
        if (y > 790) {
          doc.addPage();
          y = 28;
          header();
        }
        const cells = [r.label, String(r.bills), money(r.sales)];
        let cx = LEFT;
        doc.font('Helvetica').fontSize(8).fillColor('#0F172A');
        cells.forEach((cell, i) => {
          doc.text(cell, cx + 3, y + 4, { width: cols[i].w - 6, align: cols[i].align, lineBreak: false, ellipsis: true });
          cx += cols[i].w;
        });
        doc.moveTo(LEFT, y + 16).lineTo(LEFT + WIDTH, y + 16).strokeColor('#E2E8F0').lineWidth(0.5).stroke();
        y += 16;
      }
      y += 14;
    };
    table('Sales by Product', report.by_product);
    table('Sales by Party', report.by_party);
    table('Sales by Category', report.by_category);
    table('Sales by Date', report.by_date);

    if (report.by_date.length === 0) {
      doc.font('Helvetica').fontSize(10).fillColor('#64748B').text('No finalized bills in this period.', LEFT, y);
    }
    doc.end();
  });
}
