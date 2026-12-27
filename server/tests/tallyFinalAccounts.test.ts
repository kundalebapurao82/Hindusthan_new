import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { CreditNoteStatus, Prisma, TaxType } from '@prisma/client';
import ExcelJS from 'exceljs';
import { prisma } from '../src/lib/prisma';
import { exportAccountingReportBuffer } from '../src/services/accountingExportService';
import { loadAccountingDataset } from '../src/services/accountingNormalizer';
import {
  buildFinalAccountsSheets,
  loadExtendedAccountingData,
} from '../src/services/miracleReportsService';
import { accountingFiltersSchema } from '../src/validators/accountingSchemas';

describe('Standard TallyPrime Final Accounts (Trial Balance, Trading & P&L, Balance Sheet)', () => {
  const TENANT_ID = 'tenant-tally-test';
  const PARTY_A = 'party-tally-a';
  const PARTY_ADV = 'party-tally-adv';
  const SUP_A = 'sup-tally-a';
  const BANK_HDFC = 'bank-hdfc-4512';
  const BANK_SBI = 'bank-sbi-8890';

  const toDec = (n: number) => new Prisma.Decimal(Number(n).toFixed(2));
  const originals: Array<{ obj: Record<string, unknown>; key: string; orig: unknown }> = [];
  const patch = (obj: unknown, key: string, fn: unknown) => {
    const rec = obj as Record<string, unknown>;
    originals.push({ obj: rec, key, orig: rec[key] });
    rec[key] = fn;
  };

  const parties = [
    {
      id: PARTY_A,
      tenant_id: TENANT_ID,
      firm_name: 'Sharma Garments',
      city: 'Pune',
      state: 'Maharashtra',
      gstin: '27ABCDE1234F1Z5',
      bill_address: 'MG Road',
      ship_address: 'MG Road',
      opening_balance: 5000,
      opening_balance_type: 'DR',
      credit_days: 30,
      is_active: true,
    },
    {
      id: PARTY_ADV,
      tenant_id: TENANT_ID,
      firm_name: 'Advance Retailer',
      city: 'Mumbai',
      state: 'Maharashtra',
      gstin: '',
      bill_address: 'Dadar',
      ship_address: 'Dadar',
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
      firm_name: 'Surat Cotton Mill',
      city: 'Surat',
      state: 'Gujarat',
      gstin: '24AABCS1429B1Z5',
      opening_balance: 2000,
      opening_balance_type: 'CR',
      credit_days: 30,
      is_active: true,
      created_at: new Date('2026-04-01T00:00:00Z'),
    },
  ];

  const bankAccounts = [
    {
      id: BANK_HDFC,
      tenant_id: TENANT_ID,
      bank_name: 'HDFC Bank',
      account_number: '50200012344512',
      ifsc_code: 'HDFC0004512',
      branch_name: 'Ring Road',
      account_type: 'CURRENT',
      opening_balance: toDec(100000),
      is_default: true,
      is_active: true,
    },
    {
      id: BANK_SBI,
      tenant_id: TENANT_ID,
      bank_name: 'SBI Bank',
      account_number: '309876548890',
      ifsc_code: 'SBIN0008890',
      branch_name: 'Market',
      account_type: 'CURRENT',
      opening_balance: toDec(50000),
      is_default: false,
      is_active: true,
    },
  ];

  const salesInvoices = [
    {
      id: 'inv-t-1',
      tenant_id: TENANT_ID,
      invoice_no: 'INV-101',
      order_id: 'ord-t-1',
      tax_type: TaxType.CGST_SGST,
      subtotal: toDec(80000),
      discount_total: toDec(0),
      charges_total: toDec(0),
      cgst_amount: toDec(2000),
      sgst_amount: toDec(2000),
      igst_amount: toDec(0),
      round_off: toDec(0),
      grand_total: toDec(84000),
      created_at: new Date('2026-12-05T06:00:00Z'),
      order: {
        id: 'ord-t-1',
        order_number: 'ORD-101',
        party_id: PARTY_A,
        party: parties[0],
        dispatches: [],
      },
      items: [],
      payments: [],
    },
  ];

  const creditNotes = [
    {
      id: 'cn-t-1',
      tenant_id: TENANT_ID,
      credit_note_no: 'CN-001',
      invoice_id: 'inv-t-1',
      party_id: PARTY_A,
      status: CreditNoteStatus.ACTIVE,
      tax_type: TaxType.CGST_SGST,
      taxable_amount: toDec(5000),
      cgst_amount: toDec(125),
      sgst_amount: toDec(125),
      igst_amount: toDec(0),
      total_amount: toDec(5250),
      reason: 'SIZE_EXCHANGE',
      created_at: new Date('2026-12-08T06:00:00Z'),
      invoice: salesInvoices[0],
      party: parties[0],
      items: [],
    },
  ];

  const payments = [
    {
      id: 'pay-t-1',
      tenant_id: TENANT_ID,
      receipt_no: 'RCPT-0001',
      party_id: PARTY_A,
      invoice_id: 'inv-t-1',
      bank_account_id: BANK_HDFC,
      bank_account: bankAccounts[0],
      amount: toDec(40000),
      unallocated_amount: toDec(0),
      mode: 'UPI',
      reference: 'UTR1',
      notes: null,
      paid_at: new Date('2026-12-09T06:00:00Z'),
      party: parties[0],
      invoice: salesInvoices[0],
      allocations: [],
    },
    {
      id: 'pay-t-2',
      tenant_id: TENANT_ID,
      receipt_no: 'RCPT-0002',
      party_id: PARTY_ADV,
      invoice_id: null,
      bank_account_id: BANK_SBI,
      bank_account: bankAccounts[1],
      amount: toDec(10000),
      unallocated_amount: toDec(10000),
      mode: 'NEFT',
      reference: 'ADV10K',
      notes: null,
      paid_at: new Date('2026-12-10T06:00:00Z'),
      party: parties[1],
      invoice: null,
      allocations: [],
    },
  ];

  const purchases = [
    {
      id: 'pur-t-1',
      tenant_id: TENANT_ID,
      supplier_id: SUP_A,
      supplier_name: 'Surat Cotton Mill',
      supplier_gstin: '24AABCS1429B1Z5',
      supplier_state: 'Gujarat',
      invoice_no: 'MILL-90',
      invoice_date: new Date('2026-12-02T06:00:00Z'),
      due_date: new Date('2027-01-01T06:00:00Z'),
      tax_type: TaxType.IGST,
      subtotal: toDec(50000),
      discount_total: toDec(0),
      charges_total: toDec(500),
      cgst_amount: toDec(0),
      sgst_amount: toDec(0),
      igst_amount: toDec(2500),
      round_off: toDec(0),
      grand_total: toDec(53000),
      itc_eligible: true,
      status: 'POSTED',
      supplier: suppliers[0],
      items: [],
      payments: [],
    },
  ];

  const debitNotes = [
    {
      id: 'dn-t-1',
      tenant_id: TENANT_ID,
      debit_note_no: 'DN-001',
      supplier_id: SUP_A,
      purchase_invoice_id: 'pur-t-1',
      note_date: new Date('2026-12-04T06:00:00Z'),
      tax_type: TaxType.IGST,
      taxable_amount: toDec(4000),
      cgst_amount: toDec(0),
      sgst_amount: toDec(0),
      igst_amount: toDec(200),
      total_amount: toDec(4200),
      status: 'ACTIVE',
      supplier: suppliers[0],
      items: [],
    },
  ];

  const supplierPayments = [
    {
      id: 'sp-t-1',
      tenant_id: TENANT_ID,
      voucher_no: 'PAY-0001',
      supplier_id: SUP_A,
      purchase_invoice_id: 'pur-t-1',
      bank_account_id: BANK_HDFC,
      bank_account: bankAccounts[0],
      amount: toDec(20000),
      mode: 'NEFT',
      reference: 'NEFT-SUP',
      paid_at: new Date('2026-12-11T06:00:00Z'),
      supplier: suppliers[0],
      purchase_invoice: { id: 'pur-t-1', invoice_no: 'MILL-90', grand_total: toDec(53000) },
    },
  ];

  const expenses = [
    {
      id: 'exp-t-1',
      tenant_id: TENANT_ID,
      voucher_no: 'EXP-1',
      expense_date: new Date('2026-12-12T06:00:00Z'),
      category: 'FREIGHT',
      vendor_name: 'VRL',
      payment_mode: 'CASH',
      bank_account_id: null,
      bank_account: null,
      taxable_amount: toDec(1200),
      gst_pct: toDec(0),
      cgst_amount: toDec(0),
      sgst_amount: toDec(0),
      igst_amount: toDec(0),
      total_amount: toDec(1200),
      itc_eligible: false,
      notes: 'Transport freight',
    },
    {
      id: 'exp-t-2',
      tenant_id: TENANT_ID,
      voucher_no: 'EXP-2',
      expense_date: new Date('2026-12-13T06:00:00Z'),
      category: 'ELECTRICITY',
      vendor_name: 'MSEDCL',
      payment_mode: 'BANK',
      bank_account_id: BANK_SBI,
      bank_account: bankAccounts[1],
      taxable_amount: toDec(2500),
      gst_pct: toDec(0),
      cgst_amount: toDec(0),
      sgst_amount: toDec(0),
      igst_amount: toDec(0),
      total_amount: toDec(2500),
      itc_eligible: false,
      notes: 'Light bill',
    },
    {
      id: 'exp-t-3',
      tenant_id: TENANT_ID,
      voucher_no: 'EXP-3',
      expense_date: new Date('2026-12-14T06:00:00Z'),
      category: 'VEHICLE',
      vendor_name: 'HP Petrol',
      payment_mode: 'BANK',
      bank_account_id: BANK_SBI,
      bank_account: bankAccounts[1],
      taxable_amount: toDec(1800),
      gst_pct: toDec(0),
      cgst_amount: toDec(0),
      sgst_amount: toDec(0),
      igst_amount: toDec(0),
      total_amount: toDec(1800),
      itc_eligible: false,
      notes: 'Delivery fuel',
    },
  ];

  const isInRange = (dt: Date, f: { gte?: Date; lt?: Date; lte?: Date } | undefined) => {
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
      firm_name: 'Hindusthan Textiles Pvt Ltd',
      address: 'Ring Road Market, Solapur',
      state: 'Maharashtra',
      gstin: '27AABCH1234F1Z5',
      opening_cash_balance: toDec(15000),
      opening_bank_balance: toDec(0),
      accounting_config_json: null,
    }));
    patch(prisma.party, 'findMany', async () => parties);
    patch(prisma.supplier, 'findMany', async () => suppliers);
    patch(prisma.bankAccount, 'findMany', async () => bankAccounts);
    patch(prisma.productVariant, 'findMany', async () => []);
    patch(prisma.salesInvoice, 'findMany', async ({ where }: { where: { created_at?: { gte?: Date; lt?: Date; lte?: Date } } }) =>
      salesInvoices.filter((x) => isInRange(x.created_at, where.created_at))
    );
    patch(prisma.creditNote, 'findMany', async ({ where }: { where: { created_at?: { gte?: Date; lt?: Date; lte?: Date } } }) =>
      creditNotes.filter((x) => isInRange(x.created_at, where.created_at))
    );
    patch(prisma.payment, 'findMany', async ({ where }: { where: { paid_at?: { gte?: Date; lt?: Date; lte?: Date } } }) =>
      payments.filter((x) => isInRange(x.paid_at, where.paid_at))
    );
    patch(prisma.purchaseInvoice, 'findMany', async ({ where }: { where: { invoice_date?: { gte?: Date; lt?: Date; lte?: Date } } }) =>
      purchases.filter((x) => isInRange(x.invoice_date, where.invoice_date))
    );
    patch(prisma.debitNote, 'findMany', async ({ where }: { where: { note_date?: { gte?: Date; lt?: Date; lte?: Date } } }) =>
      debitNotes.filter((x) => isInRange(x.note_date, where.note_date))
    );
    patch(prisma.supplierPayment, 'findMany', async ({ where }: { where: { paid_at?: { gte?: Date; lt?: Date; lte?: Date } } }) =>
      supplierPayments.filter((x) => isInRange(x.paid_at, where.paid_at))
    );
    patch(prisma.expenseVoucher, 'findMany', async ({ where }: { where: { expense_date?: { gte?: Date; lt?: Date; lte?: Date } } }) =>
      expenses.filter((x) => isInRange(x.expense_date, where.expense_date))
    );
    patch(prisma.salesInvoiceItem, 'findMany', async () => []);
    patch(prisma.purchaseInvoiceItem, 'findMany', async () => []);
    patch(prisma.creditNoteItem, 'findMany', async () => []);
    patch(prisma.debitNoteItem, 'findMany', async () => []);
  });

  after(() => {
    for (const o of originals) o.obj[o.key] = o.orig;
  });

  const filters = accountingFiltersSchema.parse({
    from: '2026-12-01',
    to: '2026-12-31',
    preset: 'TALLY',
  });

  it('builds balanced Trial Balance in canonical TallyPrime primary group order', async () => {
    const ds = await loadAccountingDataset(TENANT_ID, filters);
    const ext = await loadExtendedAccountingData(ds, filters);
    const { tally } = await buildFinalAccountsSheets(ds, ext);
    const tb = tally.trialBalance;

    assert.equal(tb.isBalanced, true);
    assert.equal(tb.totals.closingDr, tb.totals.closingCr);
    assert.equal(tb.hasOpeningBalances, true);

    const primaryOrder = tb.rows.filter((r) => r.level === 0).map((r) => r.label);
    assert.deepEqual(primaryOrder, [
      'Capital Account',
      'Current Liabilities',
      'Current Assets',
      'Sales Accounts',
      'Purchase Accounts',
      'Direct Expenses',
      'Indirect Expenses',
    ]);

    // Check indented sub-ledgers include both bank accounts, Sales/Return, Purchases/Return, Light Bill & Vehicle
    const labels = tb.rows.map((r) => r.label);
    assert.ok(labels.includes('HDFC Bank (4512)'));
    assert.ok(labels.includes('SBI Bank (8890)'));
    assert.ok(labels.includes('Sales Return (Credit Notes)'));
    assert.ok(labels.includes('Purchase Return (Debit Notes)'));
    assert.ok(labels.includes('Light Bill / Electricity'));
    assert.ok(labels.includes('Vehicle / Fuel'));
    assert.ok(labels.includes('Output GST'));
    assert.ok(labels.includes('Input GST (ITC)'));
  });

  it('builds balanced Trading & P&L horizontal T-format with matching Gross Profit c/o and b/f', async () => {
    const ds = await loadAccountingDataset(TENANT_ID, filters);
    const ext = await loadExtendedAccountingData(ds, filters);
    const { tally } = await buildFinalAccountsSheets(ds, ext);
    const tp = tally.tradingPl;

    assert.equal(tp.trading.isBalanced, true);
    assert.equal(tp.trading.leftTotal, tp.trading.rightTotal);
    assert.equal(tp.pl.isBalanced, true);
    assert.equal(tp.pl.leftTotal, tp.pl.rightTotal);

    // Net Sales = 80,000 - 5,000 = 75,000; Net Purchases = 50,000 - 4,000 = 46,000
    assert.equal(tp.netSalesAmount, 75000);
    // Direct Exp = Freight 1,200 + Bill Charges 500 = 1,700
    // Gross Profit = 75,000 - (46,000 + 1,700) = 27,300
    assert.equal(tp.grossProfit, 27300);
    // Indirect Exp = Electricity 2,500 + Vehicle 1,800 = 4,300
    // Nett Profit = 27,300 - 4,300 = 23,000
    assert.equal(tp.netProfit, 23000);

    const gpCo = tp.trading.left.find((l) => l.label === 'Gross Profit c/o');
    const gpBf = tp.pl.right.find((l) => l.label === 'Gross Profit b/f');
    assert.equal(gpCo?.outerAmount, 27300);
    assert.equal(gpBf?.outerAmount, 27300);

    const npLine = tp.pl.left.find((l) => l.label === 'Nett Profit');
    assert.equal(npLine?.outerAmount, 23000);
  });

  it('builds balanced Balance Sheet horizontal T-format with separate bank accounts and customer advances', async () => {
    const ds = await loadAccountingDataset(TENANT_ID, filters);
    const ext = await loadExtendedAccountingData(ds, filters);
    const { tally } = await buildFinalAccountsSheets(ds, ext);
    const bs = tally.balanceSheet;

    assert.equal(bs.isBalanced, true);
    assert.equal(bs.totalLiabilities, bs.totalAssets);

    const liabLabels = bs.liabilities.map((l) => l.label);
    const assetLabels = bs.assets.map((l) => l.label);
    assert.ok(liabLabels.includes('Capital Account'));
    assert.ok(liabLabels.includes('Current Liabilities'));
    assert.ok(liabLabels.includes('Sundry Creditors'));
    assert.ok(liabLabels.includes('Advances from Customers'));
    assert.ok(liabLabels.includes('Profit & Loss A/c (Nett Profit)'));

    assert.ok(assetLabels.includes('Current Assets'));
    assert.ok(assetLabels.includes('Closing Stock'));
    assert.ok(assetLabels.includes('Sundry Debtors'));
    assert.ok(assetLabels.includes('Cash-in-Hand'));
    assert.ok(assetLabels.includes('Bank Accounts'));
    assert.ok(assetLabels.includes('HDFC Bank (4512)'));
    assert.ok(assetLabels.includes('SBI Bank (8890)'));

    // HDFC = 100,000 + 40,000 - 20,000 = 120,000
    assert.equal(bs.assets.find((l) => l.label === 'HDFC Bank (4512)')?.innerAmount, 120000);
    // SBI = 50,000 + 10,000 - 2,500 - 1,800 = 55,700
    assert.equal(bs.assets.find((l) => l.label === 'SBI Bank (8890)')?.innerAmount, 55700);
    // Advance from customer = 10,000
    assert.equal(bs.liabilities.find((l) => l.label === 'Advances from Customers')?.innerAmount, 10000);
  });

  it('exports valid Tally-format Excel (.xlsx) and A4 PDF (.pdf) buffers for all 3 final accounts', async () => {
    for (const key of ['trial-balance', 'trading-pl', 'balance-sheet'] as const) {
      const xlsx = await exportAccountingReportBuffer(TENANT_ID, key, { ...filters, format: 'xlsx' });
      assert.ok(xlsx.buffer.length > 500, `${key} xlsx should be non-empty`);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(xlsx.buffer as unknown as ExcelJS.Buffer);
      const ws = wb.worksheets[0];
      assert.ok(ws, `${key} xlsx should have a worksheet`);
      if (key === 'trading-pl' || key === 'balance-sheet') {
        assert.equal(ws.columnCount, 6, `${key} xlsx must use 6-column horizontal T-format`);
      } else {
        assert.ok(ws.columnCount >= 5, 'trial-balance xlsx must use grouped columns');
      }

      const pdf = await exportAccountingReportBuffer(TENANT_ID, key, { ...filters, format: 'pdf' });
      assert.ok(pdf.buffer.length > 500, `${key} pdf should be non-empty`);
      assert.equal(pdf.buffer.subarray(0, 5).toString('utf8'), '%PDF-', `${key} pdf must start with %PDF-`);
    }
  });
});
