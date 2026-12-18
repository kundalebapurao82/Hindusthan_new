import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { OrderStatus, OrderType, Role, TaxType } from '@prisma/client';
import { createApp } from '../src/app';
import { prisma } from '../src/lib/prisma';
import { env } from '../src/config/env';
import { AUTH_COOKIE_NAME, signAuthToken } from '../src/utils/jwt';

describe('Module 9: Reports & Summaries (Sales, Party, Product, GST + Excel/PDF) & Backups', () => {
  let server: http.Server;
  let baseUrl = '';

  const mockUsers = new Map<string, Record<string, unknown>>();
  const backupLogs: Array<Record<string, unknown>> = [];

  const sampleSnapshot = {
    invoice_no: '401/26-27',
    invoice_date: '2026-12-10T10:00:00.000Z',
    order_id: 'ord-1',
    order_number: 'ORD-20261210-1001',
    no_of_parcels: 2,
    transport_name: 'VRL',
    terms_of_payment: 'Immediate / UPI',
    seller: {
      firm_name: 'M/S Hindustan-Brassiers',
      address: 'Kolhapur',
      state: 'Maharashtra',
      gstin: '27ABNPV4430D1ZJ',
      email: null,
      mobile: null,
      logo_url: null,
      payment_qr_url: null,
    },
    buyer: {
      shop_name: 'Patil Garments',
      owner_name: 'Rajesh Patil',
      gstin: '27ABCDE1234F1Z5',
      mobile: '9822012345',
      email: null,
      bill_address: 'Kolhapur',
      ship_address: 'Kolhapur',
      state: 'Maharashtra',
      shop_id_opt: null,
    },
    tax_type: 'CGST_SGST',
    lines: [
      {
        order_item_id: 'oi-1',
        product_id: 'prod-1',
        product_name: 'AARINA',
        item_style: 'AARINA(C-CUP)',
        hsn_code: '6212',
        color: 'WHITE',
        size_label: '36/XL',
        pieces_per_pack: 6,
        packs: 5,
        qty_pcs: 30,
        mrp: 210,
        rate: 150,
        discount_pct: 5,
        taxable_amount: 4500,
        gst_pct: 5,
        cgst_pct: 2.5,
        sgst_pct: 2.5,
        igst_pct: 0,
        cgst_amount: 112.5,
        sgst_amount: 112.5,
        igst_amount: 0,
        total_tax: 225,
      },
    ],
    hsn_summary: [],
    totals: {
      total_packs: 5,
      total_pcs: 30,
      subtotal_taxable: 4500,
      total_cgst: 112.5,
      total_sgst: 112.5,
      total_igst: 0,
      total_tax: 225,
      discount_pct: 5,
      discount_amount: 236.25,
      round_off: 0.25,
      grand_total: 4489,
      tax_in_words: 'Rupees Two Hundred Twenty Five Only',
      grand_total_in_words: 'Rupees Four Thousand Four Hundred Eighty Nine Only',
    },
  };

  const mockSalesInvoices = [
    {
      id: 'inv-1',
      invoice_no: '401/26-27',
      order_id: 'ord-1',
      tax_type: TaxType.CGST_SGST,
      subtotal: 4500,
      cgst_amount: 112.5,
      sgst_amount: 112.5,
      igst_amount: 0,
      discount_amount: 236.25,
      round_off: 0.25,
      grand_total: 4489,
      created_at: new Date(),
      snapshot_json: sampleSnapshot,
      order: {
        id: 'ord-1',
        order_number: 'ORD-20261210-1001',
        status: OrderStatus.BILLED,
        party_id: 'party-1',
        party: {
          id: 'party-1',
          firm_name: 'Patil Garments',
          owner_name: 'Rajesh Patil',
          gstin: '27ABCDE1234F1Z5',
          state: 'Maharashtra',
        },
        items: [
          {
            billed_packs: 5,
            total_pcs: 30,
            variant: {
              product: {
                id: 'prod-1',
                name: 'AARINA(C-CUP)',
                company_id: 'comp-1',
                category_id: 'cat-1',
              },
            },
          },
        ],
      },
    },
  ];

  const orig = {
    userFindUnique: prisma.user.findUnique,
    salesFindMany: prisma.salesInvoice.findMany,
    companyFindMany: prisma.company.findMany,
    categoryFindMany: prisma.category.findMany,
    productFindMany: prisma.product.findMany,
    backupFindMany: prisma.backupLog.findMany,
    backupFindFirst: prisma.backupLog.findFirst,
    backupCreate: prisma.backupLog.create,
    shopFindMany: prisma.shopSettings.findMany,
    userFindMany: prisma.user.findMany,
    workerFindMany: prisma.workerProfile.findMany,
    partyFindMany: prisma.party.findMany,
    variantFindMany: prisma.productVariant.findMany,
    orderFindMany: prisma.order.findMany,
    orderItemFindMany: prisma.orderItem.findMany,
    pendingFindMany: prisma.pendingOrderItem.findMany,
    activityFindMany: prisma.activityLog.findMany,
    assetFindMany: prisma.uploadedAsset.findMany,
    invoiceItemFindMany: prisma.salesInvoiceItem.findMany,
    paymentFindMany: prisma.payment.findMany,
    creditNoteFindMany: prisma.creditNote.findMany,
    creditNoteItemFindMany: prisma.creditNoteItem.findMany,
    rolePermissionFindMany: prisma.rolePermission.findMany,
  };

  const origBackupUrl = env.SUPABASE_BACKUP_DATABASE_URL;

  before(async () => {
    mockUsers.set('admin-1', {
      id: 'admin-1',
      username: 'admin',
      role: Role.ADMIN,
      mobile: null,
      profile_completed: true,
      is_active: true,
      token_version: 0,
    });
    mockUsers.set('worker-1', {
      id: 'worker-1',
      username: 'worker01',
      role: Role.WORKER,
      mobile: '9876543210',
      profile_completed: true,
      is_active: true,
      token_version: 0,
    });

    (prisma.user as unknown as Record<string, unknown>).findUnique = async (args: {
      where: { id?: string };
    }) => (args.where.id ? mockUsers.get(args.where.id) ?? null : null);
    (prisma.user as unknown as Record<string, unknown>).findMany = async () =>
      Array.from(mockUsers.values());
    (prisma.salesInvoice as unknown as Record<string, unknown>).findMany = async () =>
      mockSalesInvoices;
    (prisma.company as unknown as Record<string, unknown>).findMany = async () => [
      { id: 'comp-1', name: 'AARINA' },
    ];
    (prisma.category as unknown as Record<string, unknown>).findMany = async () => [
      { id: 'cat-1', name: 'Ladies' },
    ];
    (prisma.product as unknown as Record<string, unknown>).findMany = async () => [
      {
        id: 'prod-1',
        name: 'AARINA(C-CUP)',
        company_id: 'comp-1',
        category_id: 'cat-1',
        company: { id: 'comp-1', name: 'AARINA' },
        category: { id: 'cat-1', name: 'Ladies' },
      },
    ];
    (prisma.backupLog as unknown as Record<string, unknown>).findMany = async () => backupLogs;
    (prisma.backupLog as unknown as Record<string, unknown>).findFirst = async () =>
      backupLogs[0] ?? null;
    (prisma.backupLog as unknown as Record<string, unknown>).create = async (args: {
      data: Record<string, unknown>;
    }) => {
      const row = { id: `blog-${backupLogs.length + 1}`, created_at: new Date(), ...args.data };
      backupLogs.unshift(row);
      return row;
    };
    (prisma.shopSettings as unknown as Record<string, unknown>).findMany = async () => [
      { firm_name: 'M/S Hindustan-Brassiers' },
    ];
    (prisma.workerProfile as unknown as Record<string, unknown>).findMany = async () => [];
    (prisma.party as unknown as Record<string, unknown>).findMany = async () => [];
    (prisma.productVariant as unknown as Record<string, unknown>).findMany = async () => [];
    (prisma.order as unknown as Record<string, unknown>).findMany = async () => [];
    (prisma.orderItem as unknown as Record<string, unknown>).findMany = async () => [];
    (prisma.pendingOrderItem as unknown as Record<string, unknown>).findMany = async () => [];
    (prisma.activityLog as unknown as Record<string, unknown>).findMany = async () => [];
    (prisma.uploadedAsset as unknown as Record<string, unknown>).findMany = async () => [];
    (prisma.salesInvoiceItem as unknown as Record<string, unknown>).findMany = async () => [];
    (prisma.payment as unknown as Record<string, unknown>).findMany = async () => [];
    (prisma.creditNote as unknown as Record<string, unknown>).findMany = async () => [];
    (prisma.creditNoteItem as unknown as Record<string, unknown>).findMany = async () => [];
    (prisma.rolePermission as unknown as Record<string, unknown>).findMany = async () => [];

    server = http.createServer(createApp());
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    (env as { SUPABASE_BACKUP_DATABASE_URL: string }).SUPABASE_BACKUP_DATABASE_URL = origBackupUrl;
    prisma.user.findUnique = orig.userFindUnique;
    prisma.salesInvoice.findMany = orig.salesFindMany;
    prisma.company.findMany = orig.companyFindMany;
    prisma.category.findMany = orig.categoryFindMany;
    prisma.product.findMany = orig.productFindMany;
    prisma.backupLog.findMany = orig.backupFindMany;
    prisma.backupLog.findFirst = orig.backupFindFirst;
    prisma.backupLog.create = orig.backupCreate;
    prisma.shopSettings.findMany = orig.shopFindMany;
    prisma.user.findMany = orig.userFindMany;
    prisma.workerProfile.findMany = orig.workerFindMany;
    prisma.party.findMany = orig.partyFindMany;
    prisma.productVariant.findMany = orig.variantFindMany;
    prisma.order.findMany = orig.orderFindMany;
    prisma.orderItem.findMany = orig.orderItemFindMany;
    prisma.pendingOrderItem.findMany = orig.pendingFindMany;
    prisma.activityLog.findMany = orig.activityFindMany;
    prisma.uploadedAsset.findMany = orig.assetFindMany;
    prisma.salesInvoiceItem.findMany = orig.invoiceItemFindMany;
    prisma.payment.findMany = orig.paymentFindMany;
    prisma.creditNote.findMany = orig.creditNoteFindMany;
    prisma.creditNoteItem.findMany = orig.creditNoteItemFindMany;
    prisma.rolePermission.findMany = orig.rolePermissionFindMany;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('serves Sales Register, Party Summary, Company/Product Summary & GST Summary + XLSX/PDF exports', async () => {
    const workerToken = signAuthToken({ sub: 'worker-1', role: Role.WORKER, tv: 0 });

    const sr = await fetch(`${baseUrl}/api/reports/sales-register?period=month`, {
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${workerToken}` },
    });
    assert.equal(sr.status, 200);
    const srJson = (await sr.json()) as {
      rows: Array<{ invoiceNo: string; grandTotal: number }>;
      totals: { invoiceCount: number; grandTotal: number };
    };
    assert.equal(srJson.totals.invoiceCount, 1);
    assert.equal(srJson.rows[0].invoiceNo, '401/26-27');

    const ps = await fetch(`${baseUrl}/api/reports/party-summary?period=fy`, {
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${workerToken}` },
    });
    assert.equal(ps.status, 200);
    const psJson = (await ps.json()) as {
      rows: Array<{ partyName: string; totalBilledValue: number }>;
    };
    assert.equal(psJson.rows[0].partyName, 'Patil Garments');
    assert.equal(psJson.rows[0].totalBilledValue, 4489);

    const prs = await fetch(`${baseUrl}/api/reports/product-summary`, {
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${workerToken}` },
    });
    assert.equal(prs.status, 200);
    const prsJson = (await prs.json()) as {
      companyRows: Array<{ companyName: string; totalPcs: number }>;
      productRows: Array<{ productName: string; totalSalesValue: number }>;
    };
    assert.equal(prsJson.companyRows[0].companyName, 'AARINA');
    assert.equal(prsJson.companyRows[0].totalPcs, 30);
    assert.equal(prsJson.productRows[0].totalSalesValue, 4500);

    const gst = await fetch(`${baseUrl}/api/reports/gst-summary`, {
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${workerToken}` },
    });
    assert.equal(gst.status, 200);
    const gstJson = (await gst.json()) as {
      slabRows: Array<{ gstPct: number; supplyType: string; totalTax: number }>;
      b2bVsB2cRows: Array<{ category: string; invoiceCount: number }>;
      hsnRows: Array<{ hsnCode: string }>;
    };
    assert.equal(gstJson.slabRows[0].gstPct, 5);
    assert.match(gstJson.b2bVsB2cRows[0].category, /Registered B2B/);
    assert.equal(gstJson.hsnRows[0].hsnCode, '6212');

    // Export Excel (.xlsx) and PDF
    const xlsxRes = await fetch(`${baseUrl}/api/reports/export?tab=gst-summary&format=xlsx`, {
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${workerToken}` },
    });
    assert.equal(xlsxRes.status, 200);
    assert.ok(xlsxRes.headers.get('content-type')?.includes('spreadsheetml'));
    const xlsxBuf = Buffer.from(await xlsxRes.arrayBuffer());
    assert.equal(xlsxBuf.subarray(0, 2).toString('ascii'), 'PK');

    const pdfRes = await fetch(`${baseUrl}/api/reports/export?tab=sales-register&format=pdf`, {
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${workerToken}` },
    });
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.headers.get('content-type'), 'application/pdf');
    const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
    assert.equal(pdfBuf.subarray(0, 5).toString('ascii'), '%PDF-');
  });

  it('allows ADMIN-only database backup status, local JSON export & graceful unconfigured Supabase response', async () => {
    const workerToken = signAuthToken({ sub: 'worker-1', role: Role.WORKER, tv: 0 });
    const adminToken = signAuthToken({ sub: 'admin-1', role: Role.ADMIN, tv: 0 });

    const workerBlocked = await fetch(`${baseUrl}/api/admin/backup/status`, {
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${workerToken}` },
    });
    assert.equal(workerBlocked.status, 403);

    (env as { SUPABASE_BACKUP_DATABASE_URL: string }).SUPABASE_BACKUP_DATABASE_URL = '';

    const syncRes = await fetch(`${baseUrl}/api/admin/backup/supabase`, {
      method: 'POST',
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${adminToken}` },
    });
    assert.equal(syncRes.status, 400);
    const syncJson = (await syncRes.json()) as { ok: boolean; message: string };
    assert.equal(syncJson.ok, false);
    assert.match(syncJson.message, /SUPABASE_BACKUP_DATABASE_URL/);

    const dlRes = await fetch(`${baseUrl}/api/admin/backup/download`, {
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${adminToken}` },
    });
    assert.equal(dlRes.status, 200);
    assert.ok(dlRes.headers.get('content-type')?.includes('application/json'));
    const dlJson = (await dlRes.json()) as { firm: string; tables: Record<string, unknown> };
    assert.equal(dlJson.firm, 'M/S Hindustan-Brassiers');
    assert.ok(dlJson.tables.parties);

    const statusRes = await fetch(`${baseUrl}/api/admin/backup/status`, {
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${adminToken}` },
    });
    assert.equal(statusRes.status, 200);
    const statusJson = (await statusRes.json()) as { logs: Array<{ type: string }> };
    assert.equal(statusJson.logs[0].type, 'LOCAL_EXPORT');
  });
});
