import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { CreditNoteStatus, Role, TaxType } from '@prisma/client';
import ExcelJS from 'exceljs';
import { createApp } from '../src/app';
import { prisma } from '../src/lib/prisma';
import { calculateBill } from '../src/services/billingCalc';
import {
  exportAccountingReportBuffer,
  exportCompleteAccountingZip,
  getAccountingOverview,
  previewAccountingReport,
} from '../src/services/accountingExportService';
import { invalidatePermissionCache } from '../src/services/permissions';
import { AUTH_COOKIE_NAME, signAuthToken } from '../src/utils/jwt';
import { accountingFiltersSchema } from '../src/validators/accountingSchemas';

describe('Accounting & GST Exports (Universal / Miracle / Tally / GSTR-1 & 3B)', () => {
  let server: http.Server;
  let baseUrl = '';

  const ADMIN_ID = 'aaaaaaaa-1111-4111-8111-111111111111';
  const WORKER_ID = 'bbbbbbbb-2222-4222-8222-222222222222';
  const PARTY_B2B_ID = 'cccccccc-3333-4333-8333-333333333301';
  const PARTY_B2C_BAD_ID = 'cccccccc-3333-4333-8333-333333333302';

  // Compute exact multi-slab v2 bill using the real billing engine
  const multiSlabCalc = calculateBill({
    lines: [
      {
        key: 'line-5pct',
        qty_pcs: 12,
        rate: 100,
        mrp: 150,
        discount_type: 'PERCENT',
        discount_value: 10,
        gst_pct: 5,
      },
      {
        key: 'line-18pct',
        qty_pcs: 4,
        rate: 3000,
        mrp: 3500,
        discount_type: 'AMOUNT',
        discount_value: 200,
        gst_pct: 18,
      },
    ],
    discounts: [{ name: 'Trade Discount', type: 'PERCENT', value: 10 }],
    charges: [{ name: 'Freight', amount: 150, gst_pct: 18 }],
    seller_state: 'Maharashtra',
    place_of_supply_state: 'Maharashtra',
  });

  const billSummary = multiSlabCalc.summary;
  const invLine5 = multiSlabCalc.lines[0];
  const invLine18 = multiSlabCalc.lines[1];

  const b2bInvoice = {
    id: 'dddddddd-4444-4444-8444-444444444401',
    invoice_no: '401/26-27',
    order_id: 'eeeeeeee-5555-4555-8555-555555555501',
    calc_version: 2,
    tax_type: TaxType.CGST_SGST,
    place_of_supply: 'Maharashtra',
    subtotal: billSummary.taxable_amount,
    cgst_amount: billSummary.cgst_amount,
    sgst_amount: billSummary.sgst_amount,
    igst_amount: billSummary.igst_amount,
    amount_with_gst: billSummary.amount_before_round_off,
    discount_pct: 0,
    discount_amount: billSummary.total_discount,
    gross_amount: billSummary.gross_subtotal,
    item_discount_total: billSummary.item_discount_total,
    bill_discount_total: billSummary.bill_discount_total,
    total_discount: billSummary.total_discount,
    charges_total: billSummary.charges_total,
    taxable_amount: billSummary.taxable_amount,
    round_off: billSummary.round_off,
    grand_total: billSummary.grand_total,
    discounts_json: multiSlabCalc.discounts,
    charges_json: multiSlabCalc.charges,
    snapshot_json: {
      calc_version: 2,
      place_of_supply: 'Maharashtra',
      discounts: multiSlabCalc.discounts,
      charges: multiSlabCalc.charges,
      tax_slabs: multiSlabCalc.tax_slabs,
      buyer: {
        shop_name: 'Mahalaxmi Traders',
        gstin: '27ABCDE1234F1Z5',
        state: 'Maharashtra',
      },
    },
    created_at: new Date('2026-12-10T06:00:00.000Z'),
    order: {
      order_number: 'ORD-20261210-001',
      shipping_date: new Date('2026-12-11T06:00:00.000Z'),
      dispatched_at: new Date('2026-12-11T06:00:00.000Z'),
      transport_name: 'VRL Logistics',
      no_of_parcels: 2,
      party: {
        id: PARTY_B2B_ID,
        firm_name: 'Mahalaxmi Traders',
        gstin: '27ABCDE1234F1Z5',
        state: 'Maharashtra',
      },
    },
    items: [
      {
        id: 'ffffffff-6666-4666-8666-666666666601',
        product_name: 'Style A (5%)',
        item_style: 'Bra',
        hsn_code: '6212',
        color: 'White',
        size_label: '34B',
        pieces_per_pack: 6,
        packs: 2,
        qty_pcs: 12,
        mrp: 150,
        rate: 100,
        gross_amount: invLine5.gross_amount,
        item_discount_amount: invLine5.item_discount_amount,
        bill_discount_amount: invLine5.bill_discount_amount,
        taxable_amount: invLine5.taxable_amount,
        gst_pct: 5,
        cgst_amount: invLine5.cgst_amount,
        sgst_amount: invLine5.sgst_amount,
        igst_amount: invLine5.igst_amount,
        line_total: invLine5.line_total,
        product: { company: { name: 'Hindusthan' } },
      },
      {
        id: 'ffffffff-6666-4666-8666-666666666602',
        product_name: 'Style B (18%)',
        item_style: 'Corset',
        hsn_code: '', // Intentionally missing HSN to verify pre-export validator flags it
        color: 'Black',
        size_label: '36C',
        pieces_per_pack: 4,
        packs: 1,
        qty_pcs: 4,
        mrp: 3500,
        rate: 3000,
        gross_amount: invLine18.gross_amount,
        item_discount_amount: invLine18.item_discount_amount,
        bill_discount_amount: invLine18.bill_discount_amount,
        taxable_amount: invLine18.taxable_amount,
        gst_pct: 18,
        cgst_amount: invLine18.cgst_amount,
        sgst_amount: invLine18.sgst_amount,
        igst_amount: invLine18.igst_amount,
        line_total: invLine18.line_total,
        product: { company: { name: 'Hindusthan' } },
      },
    ],
  };

  // Active Credit Note against B2B invoice (5% slab: taxable 400, CGST 10, SGST 10, total 420)
  const activeCreditNote = {
    id: 'cn111111-1111-4111-8111-111111111101',
    credit_note_no: 'CN/1/26-27',
    invoice_id: b2bInvoice.id,
    party_id: PARTY_B2B_ID,
    note_date: new Date('2026-12-12T06:00:00.000Z'),
    reason: 'PRODUCT_RETURN',
    remarks: 'Defective pack',
    status: CreditNoteStatus.ACTIVE,
    tax_type: TaxType.CGST_SGST,
    place_of_supply: 'Maharashtra',
    taxable_amount: 400,
    cgst_amount: 10,
    sgst_amount: 10,
    igst_amount: 0,
    total_tax: 20,
    round_off: 0,
    total_amount: 420,
    snapshot_json: {
      place_of_supply: 'Maharashtra',
      tax_slabs: [
        {
          gst_pct: 5,
          taxable_amount: 400,
          cgst_pct: 2.5,
          sgst_pct: 2.5,
          igst_pct: 0,
          cgst_amount: 10,
          sgst_amount: 10,
          igst_amount: 0,
          total_tax: 20,
        },
      ],
      buyer: { shop_name: 'Mahalaxmi Traders', gstin: '27ABCDE1234F1Z5', state: 'Maharashtra' },
    },
    party: {
      id: PARTY_B2B_ID,
      firm_name: 'Mahalaxmi Traders',
      gstin: '27ABCDE1234F1Z5',
      state: 'Maharashtra',
    },
    invoice: { invoice_no: b2bInvoice.invoice_no, created_at: b2bInvoice.created_at },
    items: [
      {
        id: 'cni-1',
        qty_pcs: 4,
        taxable_amount: 400,
        gst_pct: 5,
        cgst_amount: 10,
        sgst_amount: 10,
        igst_amount: 0,
        line_total: 420,
        invoice_item: { hsn_code: '6212' },
        variant: null,
      },
    ],
  };

  // Cancelled Credit Note (should NOT reduce Net Sales or GST, but SHOULD appear in GSTR-1 docs Cancelled = 1)
  const cancelledCreditNote = {
    id: 'cn222222-2222-4222-8222-222222222202',
    credit_note_no: 'CN/2/26-27',
    invoice_id: null,
    party_id: PARTY_B2C_BAD_ID,
    note_date: new Date('2026-12-13T06:00:00.000Z'),
    reason: 'INCORRECT_BILLING',
    remarks: 'Issued by mistake',
    status: CreditNoteStatus.CANCELLED,
    tax_type: TaxType.CGST_SGST,
    place_of_supply: 'Maharashtra',
    taxable_amount: 1000,
    cgst_amount: 25,
    sgst_amount: 25,
    igst_amount: 0,
    total_tax: 50,
    round_off: 0,
    total_amount: 1050,
    snapshot_json: {
      place_of_supply: 'Maharashtra',
      tax_slabs: [],
      buyer: { shop_name: 'Bad Gstin Shop', gstin: 'INVALID123', state: 'Maharashtra' },
    },
    party: {
      id: PARTY_B2C_BAD_ID,
      firm_name: 'Bad Gstin Shop',
      gstin: 'INVALID123', // Intentionally invalid GSTIN to verify validator flags it
      state: 'Maharashtra',
    },
    invoice: null,
    items: [
      {
        id: 'cni-2',
        qty_pcs: 10,
        taxable_amount: 1000,
        gst_pct: 5,
        cgst_amount: 25,
        sgst_amount: 25,
        igst_amount: 0,
        line_total: 1050,
        invoice_item: null,
        variant: { product: { hsn_code: '6212' } },
      },
    ],
  };

  const paymentRow = {
    id: 'pay11111-1111-4111-8111-111111111101',
    invoice_id: b2bInvoice.id,
    party_id: PARTY_B2B_ID,
    amount: 5000,
    mode: 'UPI',
    reference: 'UTR998877',
    notes: 'Part payment',
    paid_at: new Date('2026-12-14T06:00:00.000Z'),
    created_at: new Date('2026-12-14T06:00:00.000Z'),
    party: {
      id: PARTY_B2B_ID,
      firm_name: 'Mahalaxmi Traders',
      gstin: '27ABCDE1234F1Z5',
      state: 'Maharashtra',
    },
    invoice: { invoice_no: b2bInvoice.invoice_no },
  };

  const mockParties = [
    {
      id: PARTY_B2B_ID,
      firm_name: 'Mahalaxmi Traders',
      owner_name: 'Ramesh Patil',
      mobile: '9822001122',
      email: 'mahalaxmi@example.com',
      gstin: '27ABCDE1234F1Z5',
      bill_address: 'Shop 4, Main Road, Pune',
      ship_address: 'Shop 4, Main Road, Pune',
      state: 'Maharashtra',
      is_active: true,
    },
    {
      id: PARTY_B2C_BAD_ID,
      firm_name: 'Bad Gstin Shop',
      owner_name: 'Suresh',
      mobile: '9822001133',
      email: null,
      gstin: 'INVALID123',
      bill_address: 'Pune',
      ship_address: 'Pune',
      state: 'Maharashtra',
      is_active: true,
    },
  ];

  const mockVariants = [
    {
      id: 'var-1',
      color: 'White',
      size: '34B',
      stock_packs: 10,
      is_active: true,
      product: {
        name: 'Style A',
        hsn_code: '6212',
        pieces_per_pack: 6,
        mrp: 150,
        markdown_pct: 20,
        rate: null,
        gst_pct: null,
        company: { name: 'Hindusthan' },
        category: { name: 'Bra', sizes: ['32B', '34B', '36B'] },
      },
    },
  ];

  let savedAccountingConfig: unknown = null;
  const orig = {
    userFindUnique: prisma.user.findUnique,
    rolePermFindMany: prisma.rolePermission.findMany,
    shopSettingsFindUnique: prisma.shopSettings.findUnique,
    shopSettingsUpsert: prisma.shopSettings.upsert,
    salesInvoiceFindMany: prisma.salesInvoice.findMany,
    creditNoteFindMany: prisma.creditNote.findMany,
    paymentFindMany: prisma.payment.findMany,
    partyFindMany: prisma.party.findMany,
    productVariantFindMany: prisma.productVariant.findMany,
    activityLogCreate: prisma.activityLog.create,
  };

  before(async () => {
    const TENANT_ID = 'tenant-1';
    invalidatePermissionCache();

    (prisma.user as unknown as Record<string, unknown>).findUnique = async ({ where }: { where: { id?: string } }) => {
      const tenant = { id: TENANT_ID, slug: 'shree-laxmi', shop_name: 'Shree Laxmi Garments', status: 'ACTIVE', plan: 'FREE_TRIAL', trial_ends_at: null, shop_settings: null };
      if (where.id === ADMIN_ID) {
        return { id: ADMIN_ID, tenant_id: TENANT_ID, tenant, username: 'admin', role: Role.ADMIN, profile_completed: true, is_active: true, token_version: 0 };
      }
      if (where.id === WORKER_ID) {
        return { id: WORKER_ID, tenant_id: TENANT_ID, tenant, username: 'worker', role: Role.WORKER, profile_completed: true, is_active: true, token_version: 0 };
      }
      return null;
    };

    (prisma.rolePermission as unknown as Record<string, unknown>).findMany = async () => [];

    (prisma.shopSettings as unknown as Record<string, unknown>).findUnique = async () => ({
      id: 'settings-1',
      tenant_id: TENANT_ID,
      firm_name: 'Shree Laxmi Garments',
      address: 'Textile Market, Pune',
      state: 'Maharashtra',
      gstin: '27ABCDE1234F1Z5',
      gst_slab_threshold: 2500,
      gst_rate_low: 5,
      gst_rate_high: 18,
      accounting_config_json: savedAccountingConfig,
    });

    (prisma.shopSettings as unknown as Record<string, unknown>).upsert = async ({ update }: { update: { accounting_config_json?: unknown } }) => {
      savedAccountingConfig = update.accounting_config_json ?? null;
      return { id: 'settings-1', tenant_id: TENANT_ID, accounting_config_json: savedAccountingConfig };
    };

    (prisma.salesInvoice as unknown as Record<string, unknown>).findMany = async () => [b2bInvoice];
    (prisma.creditNote as unknown as Record<string, unknown>).findMany = async (args?: { where?: { status?: CreditNoteStatus } }) => {
      const notes = [activeCreditNote, cancelledCreditNote];
      if (args?.where?.status) {
        return notes.filter((n) => n.status === args.where!.status);
      }
      return notes;
    };
    (prisma.payment as unknown as Record<string, unknown>).findMany = async () => [paymentRow];
    (prisma.party as unknown as Record<string, unknown>).findMany = async () => mockParties;
    (prisma.productVariant as unknown as Record<string, unknown>).findMany = async () => mockVariants;
    (prisma.activityLog as unknown as Record<string, unknown>).create = async ({ data }: { data: Record<string, unknown> }) => ({
      id: 'log-1',
      timestamp: new Date(),
      ...data,
    });

    server = createApp().listen(0);
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind test server');
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(() => {
    server.close();
    (prisma.user as unknown as Record<string, unknown>).findUnique = orig.userFindUnique;
    (prisma.rolePermission as unknown as Record<string, unknown>).findMany = orig.rolePermFindMany;
    (prisma.shopSettings as unknown as Record<string, unknown>).findUnique = orig.shopSettingsFindUnique;
    (prisma.shopSettings as unknown as Record<string, unknown>).upsert = orig.shopSettingsUpsert;
    (prisma.salesInvoice as unknown as Record<string, unknown>).findMany = orig.salesInvoiceFindMany;
    (prisma.creditNote as unknown as Record<string, unknown>).findMany = orig.creditNoteFindMany;
    (prisma.payment as unknown as Record<string, unknown>).findMany = orig.paymentFindMany;
    (prisma.party as unknown as Record<string, unknown>).findMany = orig.partyFindMany;
    (prisma.productVariant as unknown as Record<string, unknown>).findMany = orig.productVariantFindMany;
    (prisma.activityLog as unknown as Record<string, unknown>).create = orig.activityLogCreate;
    invalidatePermissionCache();
  });

  it('guarantees zero penny drift on multi-slab v2 invoice, reconciles ledgers, handles active vs cancelled CNs, and flags validation warnings', async () => {
    const filters = accountingFiltersSchema.parse({
      from: '2026-12-01',
      to: '2026-12-31',
    });

    const overview = await getAccountingOverview('tenant-1', filters);

    // 1. Pre-export validator catches invalid GSTIN and missing HSN
    assert.ok(overview.warnings.some((w) => w.code === 'INVALID_GSTIN'));
    assert.ok(overview.warnings.some((w) => w.code === 'MISSING_HSN'));

    // 2. Sales Vouchers (bill_wise) sums Row_Net_Amount to exact grand_total (zero penny drift)
    const salesPreview = await previewAccountingReport('tenant-1', 'sales-vouchers', filters);
    assert.equal(salesPreview.rows.length, 2); // 5% slab row + 18% slab row
    const sumRowNetPaise = salesPreview.rows.reduce(
      (s, r) => s + Math.round(Number(r.Row_Net_Amount) * 100),
      0
    );
    assert.equal(sumRowNetPaise, Math.round(billSummary.grand_total * 100));
    assert.equal(salesPreview.rows[0].Round_Off, billSummary.round_off);
    assert.equal(salesPreview.rows[1].Round_Off, 0);

    // 3. Reconciliation: Closing_Outstanding_Dr === Net_Sales - Active_CreditNotes - Payments
    const reconPreview = await previewAccountingReport('tenant-1', 'reconciliation', filters);
    const partySummary = reconPreview.rows.find((r) => r.Party_Name === 'Mahalaxmi Traders');
    assert.ok(partySummary);
    const expectedNetBilled = Number((billSummary.grand_total - 420).toFixed(2));
    const expectedClosing = Number((expectedNetBilled - 5000).toFixed(2));
    assert.equal(partySummary.Net_Billed_Total, expectedNetBilled);
    assert.equal(partySummary.Payments_Received, 5000);
    assert.equal(partySummary.Closing_Outstanding_Dr, expectedClosing);

    // Cancelled CN is excluded from overview Active Credit Notes & Net Sales
    assert.equal(overview.kpis.active_credit_notes, 420);
    assert.equal(overview.kpis.cancelled_credit_note_count, 1);
    assert.equal(overview.kpis.net_sales, expectedNetBilled);
  });

  it('generates valid Excel workbooks (8-sheet GSTR-1/3B + text formats), PDFs, and Complete CA ZIP pack', async () => {
    const baseFilters = accountingFiltersSchema.parse({
      from: '2026-12-01',
      to: '2026-12-31',
      preset: 'TALLY',
    });

    // GSTR-1 8-sheet workbook check
    const gstrExp = await exportAccountingReportBuffer('tenant-1', 'gstr1-summary', baseFilters);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(gstrExp.buffer as unknown as Parameters<typeof wb.xlsx.load>[0]);
    const sheetNames = wb.worksheets.map((w) => w.name);
    assert.deepEqual(sheetNames, [
      'b2b',
      'b2cs',
      'cdnr',
      'cdnur',
      'hsn_b2b',
      'hsn_b2c',
      'docs',
      'gstr3b_summary',
    ]);

    // Table 13 (docs) counts Cancelled Credit Note = 1, Total = 2, Net = 1
    const docsWs = wb.getWorksheet('docs')!;
    const cnDocRow = docsWs.getRow(3);
    assert.equal(cnDocRow.getCell(1).value, 'Credit Note');
    assert.equal(cnDocRow.getCell(4).value, 2); // Total Number
    assert.equal(cnDocRow.getCell(5).value, 1); // Cancelled
    assert.equal(cnDocRow.getCell(6).value, 1); // Net Issued

    // Text '@' format applied on GSTIN & Invoice Number in b2b
    const b2bWs = wb.getWorksheet('b2b')!;
    assert.equal(b2bWs.getRow(2).getCell(1).numFmt, '@');
    assert.equal(b2bWs.getRow(2).getCell(3).numFmt, '@');
    assert.equal(b2bWs.getRow(2).getCell(3).value, '401/26-27');

    // PDF export check
    const pdfExp = await exportAccountingReportBuffer('tenant-1', 'sales-vouchers', {
      ...baseFilters,
      format: 'pdf',
    });
    assert.equal(pdfExp.buffer.subarray(0, 4).toString(), '%PDF');

    // Complete ZIP pack check
    const zipExp = await exportCompleteAccountingZip('tenant-1', baseFilters);
    assert.equal(zipExp.buffer[0], 0x50); // 'P'
    assert.equal(zipExp.buffer[1], 0x4b); // 'K'
    assert.ok(zipExp.filename.endsWith('.zip'));
  });

  it('enforces RBAC permissions and streams downloads via /api/accounting HTTP routes', async () => {
    const adminCookie = `${AUTH_COOKIE_NAME}=${signAuthToken({ sub: ADMIN_ID, role: Role.ADMIN, tv: 0, tid: 'tenant-1' })}`;
    const workerCookie = `${AUTH_COOKIE_NAME}=${signAuthToken({ sub: WORKER_ID, role: Role.WORKER, tv: 0, tid: 'tenant-1' })}`;

    const unauth = await fetch(`${baseUrl}/api/accounting/overview`);
    assert.equal(unauth.status, 401);

    const workerRes = await fetch(`${baseUrl}/api/accounting/overview`, {
      headers: { Cookie: workerCookie },
    });
    assert.equal(workerRes.status, 403);

    const adminOverview = await fetch(`${baseUrl}/api/accounting/overview?from=2026-12-01&to=2026-12-31`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(adminOverview.status, 200);

    const configUpdate = await fetch(`${baseUrl}/api/accounting/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        defaultSoftwarePreset: 'MIRACLE',
        partyAccountGroup: 'Sundry Debtors',
        salesLedgerLocalTemplate: 'GST Sales {rate}% Local',
        salesLedgerIgstTemplate: 'GST Sales {rate}% IGST',
        salesReturnLedger: 'Sales Return (GST)',
        chargesLedger: 'Freight & Packing Charges',
        roundOffLedger: 'Round Off',
        cashLedger: 'Cash',
        bankLedger: 'Bank / UPI',
      }),
    });
    assert.equal(configUpdate.status, 200);

    const zipHttp = await fetch(`${baseUrl}/api/accounting/export/complete-pack?from=2026-12-01&to=2026-12-31`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(zipHttp.status, 200);
    assert.equal(zipHttp.headers.get('content-type'), 'application/zip');
    const zipBytes = Buffer.from(await zipHttp.arrayBuffer());
    assert.equal(zipBytes[0], 0x50);
    assert.equal(zipBytes[1], 0x4b);
  });
});
