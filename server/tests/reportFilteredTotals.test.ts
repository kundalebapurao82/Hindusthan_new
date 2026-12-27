import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { Prisma, TaxType } from '@prisma/client';
import ExcelJS from 'exceljs';
import { prisma } from '../src/lib/prisma';
import {
  exportAccountingReportBuffer,
  previewAccountingReport,
} from '../src/services/accountingExportService';
import { resolveAccountingPeriod } from '../src/services/accountingNormalizer';
import { accountingFiltersSchema } from '../src/validators/accountingSchemas';

describe('In-Report Filtered Totals, Current FY Default & Export Accuracy', () => {
  const TENANT_ID = 'tenant-filter-totals';
  const PARTY_JATIN = 'party-jatin';
  const PARTY_OTHER = 'party-other';
  const SUP_A = 'sup-mill-a';

  const toDec = (n: number) => new Prisma.Decimal(Number(n).toFixed(2));
  const originals: Array<{ obj: Record<string, unknown>; key: string; orig: unknown }> = [];
  const patch = (obj: unknown, key: string, fn: unknown) => {
    const rec = obj as Record<string, unknown>;
    originals.push({ obj: rec, key, orig: rec[key] });
    rec[key] = fn;
  };

  const parties = [
    {
      id: PARTY_JATIN,
      tenant_id: TENANT_ID,
      firm_name: "Jatin's Shop",
      city: 'Pune',
      state: 'Maharashtra',
      gstin: '27ABCDE1234F1Z5',
      bill_address: 'Market',
      ship_address: 'Market',
      opening_balance: 0,
      opening_balance_type: 'DR',
      credit_days: 30,
      is_active: true,
    },
    {
      id: PARTY_OTHER,
      tenant_id: TENANT_ID,
      firm_name: 'Royal Textiles',
      city: 'Surat',
      state: 'Gujarat',
      gstin: '24ABCDE1234F1Z5',
      bill_address: 'Ring Road',
      ship_address: 'Ring Road',
      opening_balance: 0,
      opening_balance_type: 'DR',
      credit_days: 30,
      is_active: true,
    },
  ];

  const suppliers = [
    {
      id: SUP_A,
      tenant_id: TENANT_ID,
      firm_name: 'Prime Fabrics Mill',
      city: 'Surat',
      state: 'Gujarat',
      gstin: '24PRIME1234F1Z5',
      opening_balance: 0,
      opening_balance_type: 'CR',
      credit_days: 30,
      is_active: true,
      created_at: new Date('2026-04-01T00:00:00Z'),
    },
  ];

  const salesInvoices = [
    {
      id: 'inv-j-1',
      tenant_id: TENANT_ID,
      invoice_no: 'INV-101',
      order_id: 'ord-j-1',
      tax_type: TaxType.CGST_SGST,
      subtotal: toDec(7524.76),
      discount_total: toDec(0),
      charges_total: toDec(0),
      cgst_amount: toDec(188.12),
      sgst_amount: toDec(188.12),
      igst_amount: toDec(0),
      round_off: toDec(0),
      grand_total: toDec(7901),
      created_at: new Date('2026-12-10T06:00:00Z'),
      order: {
        id: 'ord-j-1',
        order_number: 'ORD-101',
        party_id: PARTY_JATIN,
        party: parties[0],
        dispatches: [],
      },
      items: [],
      payments: [],
    },
    {
      id: 'inv-o-1',
      tenant_id: TENANT_ID,
      invoice_no: 'INV-102',
      order_id: 'ord-o-1',
      tax_type: TaxType.IGST,
      subtotal: toDec(26676.19),
      discount_total: toDec(0),
      charges_total: toDec(0),
      cgst_amount: toDec(0),
      sgst_amount: toDec(0),
      igst_amount: toDec(1333.81),
      round_off: toDec(0),
      grand_total: toDec(28010),
      created_at: new Date('2026-12-18T06:00:00Z'),
      order: {
        id: 'ord-o-1',
        order_number: 'ORD-102',
        party_id: PARTY_OTHER,
        party: parties[1],
        dispatches: [],
      },
      items: [],
      payments: [],
    },
  ];

  const payments = [
    {
      id: 'pay-j-1',
      tenant_id: TENANT_ID,
      receipt_no: 'RCPT-0001',
      party_id: PARTY_JATIN,
      invoice_id: 'inv-j-1',
      bank_account_id: null,
      bank_account: null,
      amount: toDec(1600),
      unallocated_amount: toDec(0),
      mode: 'UPI',
      reference: 'UTR-JATIN',
      notes: null,
      paid_at: new Date('2026-12-15T06:00:00Z'),
      party: parties[0],
      invoice: salesInvoices[0],
      allocations: [],
    },
    {
      id: 'pay-o-1',
      tenant_id: TENANT_ID,
      receipt_no: 'RCPT-0002',
      party_id: PARTY_OTHER,
      invoice_id: 'inv-o-1',
      bank_account_id: null,
      bank_account: null,
      amount: toDec(10000),
      unallocated_amount: toDec(0),
      mode: 'CASH',
      reference: null,
      notes: null,
      paid_at: new Date('2026-12-20T06:00:00Z'),
      party: parties[1],
      invoice: salesInvoices[1],
      allocations: [],
    },
  ];

  const purchases = [
    {
      id: 'pur-a-1',
      tenant_id: TENANT_ID,
      supplier_id: SUP_A,
      supplier_name: 'Prime Fabrics Mill',
      supplier_gstin: '24PRIME1234F1Z5',
      supplier_state: 'Gujarat',
      invoice_no: 'MILL-50',
      invoice_date: new Date('2026-12-12T06:00:00Z'),
      due_date: new Date('2027-01-11T06:00:00Z'),
      tax_type: TaxType.IGST,
      subtotal: toDec(20000),
      discount_total: toDec(0),
      charges_total: toDec(0),
      cgst_amount: toDec(0),
      sgst_amount: toDec(0),
      igst_amount: toDec(1000),
      round_off: toDec(0),
      grand_total: toDec(21000),
      itc_eligible: true,
      status: 'POSTED',
      supplier: suppliers[0],
      items: [],
      payments: [],
    },
  ];

  const inRange = (dt: Date, f: { gte?: Date; lt?: Date; lte?: Date } | undefined) => {
    if (!f) return true;
    const t = dt.getTime();
    if (f.gte && t < f.gte.getTime()) return false;
    if (f.lt && t >= f.lt.getTime()) return false;
    if (f.lte && t > f.lte.getTime()) return false;
    return true;
  };

  before(() => {
    patch(prisma.shopSettings, 'findUnique', async () => ({
      id: 's-1',
      tenant_id: TENANT_ID,
      firm_name: 'Hindusthan Wholesale',
      address: 'Solapur',
      state: 'Maharashtra',
      gstin: '27AABCH1234F1Z5',
      opening_cash_balance: toDec(0),
      opening_bank_balance: toDec(0),
      accounting_config_json: null,
    }));
    patch(prisma.party, 'findMany', async () => parties);
    patch(prisma.supplier, 'findMany', async () => suppliers);
    patch(prisma.bankAccount, 'findMany', async () => []);
    patch(prisma.productVariant, 'findMany', async () => []);
    patch(prisma.salesInvoice, 'findMany', async ({ where }: { where: { created_at?: { gte?: Date; lt?: Date; lte?: Date } } }) =>
      salesInvoices.filter((x) => inRange(x.created_at, where.created_at))
    );
    patch(prisma.creditNote, 'findMany', async () => []);
    patch(prisma.payment, 'findMany', async ({ where }: { where: { paid_at?: { gte?: Date; lt?: Date; lte?: Date } } }) =>
      payments.filter((x) => inRange(x.paid_at, where.paid_at))
    );
    patch(prisma.purchaseInvoice, 'findMany', async ({ where }: { where: { invoice_date?: { gte?: Date; lt?: Date; lte?: Date } } }) =>
      purchases.filter((x) => inRange(x.invoice_date, where.invoice_date))
    );
    patch(prisma.debitNote, 'findMany', async () => []);
    patch(prisma.supplierPayment, 'findMany', async () => []);
    patch(prisma.expenseVoucher, 'findMany', async () => []);
    patch(prisma.salesInvoiceItem, 'findMany', async () => []);
    patch(prisma.purchaseInvoiceItem, 'findMany', async () => []);
    patch(prisma.creditNoteItem, 'findMany', async () => []);
    patch(prisma.debitNoteItem, 'findMany', async () => []);
  });

  after(() => {
    for (const o of originals) o.obj[o.key] = o.orig;
  });

  it('defaults to the Current Indian Financial Year when no dates are provided', () => {
    const p = resolveAccountingPeriod(undefined, undefined, new Date('2026-12-28T06:00:00Z'));
    assert.equal(p.fromDate, '2026-04-01');
    assert.equal(p.toDate, '2027-03-31');

    const pJan = resolveAccountingPeriod(undefined, undefined, new Date('2027-01-15T06:00:00Z'));
    assert.equal(pJan.fromDate, '2026-04-01');
    assert.equal(pJan.toDate, '2027-03-31');
  });

  it("recomputes party-ledger totals strictly for Jatin's Shop without double-counting Opening/Closing Balance", async () => {
    const filters = accountingFiltersSchema.parse({
      from: '2026-12-01',
      to: '2026-12-31',
      accountName: "Jatin's Shop",
    });

    const preview = await previewAccountingReport(TENANT_ID, 'party-ledger', filters);
    assert.ok(preview.wasFiltered);
    // 1 Opening Balance + 2 transactions (7901 Dr, 1600 Cr) + 1 Closing Balance = 4 rows
    assert.equal(preview.pagination.totalRows, 4);
    assert.ok(preview.rows.every((r) => r.Account_Name === "Jatin's Shop"));

    // Must NOT be unfiltered sum (35,911 Dr / 11,600 Cr) and must NOT double-count Closing Balance row (15,802 Dr / 3,200 Cr)!
    assert.equal(preview.totalsRow?.Debit_Dr, 7901);
    assert.equal(preview.totalsRow?.Credit_Cr, 1600);
    assert.equal(preview.totalsRow?.Running_Balance, '6301.00 Dr');

    // Filter options still list all accounts in the period so dropdown stays complete
    assert.ok(preview.filterOptions?.Account_Name?.includes('Royal Textiles'));
    assert.ok(preview.filterOptions?.Account_Name?.includes("Jatin's Shop"));
  });

  it('syncs date & search filters into Preview, Excel (.xlsx), and PDF (.pdf) across registers', async () => {
    // 1. Receipt vouchers filtered to UPI mode -> only RCPT-0001 (1,600)
    const rcptFilters = accountingFiltersSchema.parse({
      from: '2026-12-01',
      to: '2026-12-31',
      columnFilters: JSON.stringify({ Payment_Mode: 'UPI' }),
    });
    const rcptPreview = await previewAccountingReport(TENANT_ID, 'receipt-vouchers', rcptFilters);
    assert.equal(rcptPreview.pagination.totalRows, 1);
    assert.equal(rcptPreview.rows[0].Receipt_No, 'RCPT-0001');
    assert.equal(rcptPreview.totalsRow?.Amount_Received, 1600);

    // 2. Sales vouchers filtered by date range (10 Dec to 14 Dec) -> only INV-101 (7,901)
    const salesFilters = accountingFiltersSchema.parse({
      from: '2026-12-10',
      to: '2026-12-14',
    });
    const salesPreview = await previewAccountingReport(TENANT_ID, 'sales-vouchers', salesFilters);
    assert.equal(salesPreview.pagination.totalRows, 1);
    assert.equal(salesPreview.rows[0].Bill_No, 'INV-101');
    assert.equal(salesPreview.totalsRow?.Row_Net_Amount, 7901);

    // 3. Purchase register filtered by search -> MILL-50 (21,000)
    const purFilters = accountingFiltersSchema.parse({
      from: '2026-12-01',
      to: '2026-12-31',
      q: 'MILL-50',
    });
    const purPreview = await previewAccountingReport(TENANT_ID, 'purchase-register', purFilters);
    assert.equal(purPreview.pagination.totalRows, 1);
    assert.equal(purPreview.totalsRow?.Grand_Total, 21000);

    // 4. Day Book filtered to Jatin -> Sales (7,901 Dr) + Receipt (1,600 Dr) = 9,501 Dr in Preview, Excel, and PDF
    const dbFilters = accountingFiltersSchema.parse({
      from: '2026-12-01',
      to: '2026-12-31',
      q: 'Jatin',
    });
    const dbPreview = await previewAccountingReport(TENANT_ID, 'day-book', dbFilters);
    assert.equal(dbPreview.pagination.totalRows, 2);
    assert.equal(dbPreview.totalsRow?.Debit_Dr, 9501);
    assert.equal(dbPreview.totalsRow?.Credit_Cr, 0);

    const dbXlsx = await exportAccountingReportBuffer(TENANT_ID, 'day-book', {
      ...dbFilters,
      format: 'xlsx',
    });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(dbXlsx.buffer as unknown as ExcelJS.Buffer);
    const ws = wb.worksheets[0];
    assert.equal(ws.rowCount, 4); // header + 2 filtered rows + 1 totals row

    const dbPdf = await exportAccountingReportBuffer(TENANT_ID, 'day-book', {
      ...dbFilters,
      format: 'pdf',
    });
    assert.equal(dbPdf.buffer.subarray(0, 5).toString('utf8'), '%PDF-');
  });
});
