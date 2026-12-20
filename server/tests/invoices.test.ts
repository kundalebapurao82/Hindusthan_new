import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { OrderStatus, OrderType, Role, TaxType } from '@prisma/client';
import { createApp } from '../src/app';
import { prisma } from '../src/lib/prisma';
import {
  generateTaxInvoicePdf,
  type InvoiceSnapshot,
} from '../src/services/invoicePdfService';
import { AUTH_COOKIE_NAME, signAuthToken } from '../src/utils/jwt';

describe('Module 6: Tax Invoice PDF Engine & Sales Transactions Archive', () => {
  let server: http.Server;
  let baseUrl = '';

  const sampleSnapshot: InvoiceSnapshot = {
    invoice_no: '401/26-27',
    invoice_date: '2026-12-05T07:50:00.000Z',
    order_id: 'ord-1',
    order_number: 'ORD-20261205-ABC1',
    no_of_parcels: 2,
    transport_name: 'VRL Logistics',
    terms_of_payment: 'Immediate / UPI',
    seller: {
      firm_name: 'Shree Laxmi Garments',
      address: 'Shop No. 1, Textile Market, Pune, Maharashtra',
      state: 'Maharashtra',
      gstin: '27ABCDE1234F1Z5',
      email: 'sales@shreelaxmi.example',
      mobile: '9822000001',
      logo_url: null,
      payment_qr_url: null,
    },
    buyer: {
      shop_name: 'Patil Garments',
      owner_name: 'Rajesh Patil',
      gstin: '27ABCDE1234F1Z5',
      mobile: '9822012345',
      email: 'patil@example.com',
      bill_address: 'Main Road, Pune',
      ship_address: 'Main Road, Pune',
      state: 'Maharashtra',
      shop_id_opt: 'SHOP-11',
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
        packs: 10,
        qty_pcs: 60,
        mrp: 210,
        rate: 157.5,
        discount_pct: 25,
        taxable_amount: 9450,
        gst_pct: 5,
        cgst_pct: 2.5,
        sgst_pct: 2.5,
        igst_pct: 0,
        cgst_amount: 236.25,
        sgst_amount: 236.25,
        igst_amount: 0,
        total_tax: 472.5,
      },
    ],
    hsn_summary: [
      {
        hsn_code: '6212',
        taxable_value: 9450,
        cgst_pct: 2.5,
        cgst_amount: 236.25,
        sgst_pct: 2.5,
        sgst_amount: 236.25,
        igst_pct: 0,
        igst_amount: 0,
        total_tax: 472.5,
      },
    ],
    totals: {
      total_packs: 10,
      total_pcs: 60,
      subtotal_taxable: 9450,
      total_cgst: 236.25,
      total_sgst: 236.25,
      total_igst: 0,
      total_tax: 472.5,
      round_off: 0.5,
      grand_total: 9923,
      tax_in_words: 'Rupees Four Hundred Seventy Two and Fifty Paise Only',
      grand_total_in_words: 'Rupees Nine Thousand Nine Hundred Twenty Three Only',
    },
  };

  const mockInvoices = [
    {
      id: 'inv-1',
      invoice_no: '401/26-27',
      order_id: 'ord-1',
      tax_type: TaxType.CGST_SGST,
      grand_total: 9923,
      created_at: new Date(),
      snapshot_json: sampleSnapshot,
      order: {
        id: 'ord-1',
        order_number: 'ORD-20261205-ABC1',
        order_type: OrderType.FRESH,
        status: OrderStatus.BILLED,
        party_id: 'party-1',
        no_of_parcels: 2,
        transport_name: 'VRL Logistics',
        party: {
          firm_name: 'Patil Garments',
          owner_name: 'Rajesh Patil',
          gstin: '27ABCDE1234F1Z5',
          state: 'Maharashtra',
        },
      },
    },
    {
      id: 'inv-2',
      invoice_no: '402/26-27',
      order_id: 'ord-2',
      tax_type: TaxType.IGST,
      grand_total: 5250,
      created_at: new Date(),
      snapshot_json: {
        ...sampleSnapshot,
        invoice_no: '402/26-27',
        order_id: 'ord-2',
        order_number: 'ORD-20261205-XYZ2',
        tax_type: 'IGST' as const,
      },
      order: {
        id: 'ord-2',
        order_number: 'ORD-20261205-XYZ2',
        order_type: OrderType.FRESH,
        status: OrderStatus.DISPATCHED,
        party_id: 'party-2',
        no_of_parcels: 1,
        transport_name: null,
        party: {
          firm_name: 'Belgaum Trends',
          owner_name: 'Anita Joshi',
          gstin: '29ABCDE1234F1Z9',
          state: 'Karnataka',
        },
      },
    },
  ];

  const mockUsers = new Map<string, Record<string, unknown>>();
  const origUserFindUnique = prisma.user.findUnique;
  const origSalesFindMany = prisma.salesInvoice.findMany;
  const origSalesFindUnique = prisma.salesInvoice.findUnique;
  const origSalesFindFirst = prisma.salesInvoice.findFirst;

  before(async () => {
    const tenant = {
      id: 'tenant-1',
      slug: 'shree-laxmi',
      shop_name: 'Shree Laxmi Garments',
      status: 'ACTIVE',
      plan: 'FREE_TRIAL',
      trial_ends_at: null,
      shop_settings: null,
    };
    mockUsers.set('admin-1', {
      id: 'admin-1',
      tenant_id: 'tenant-1',
      tenant,
      username: 'admin',
      role: Role.ADMIN,
      mobile: '9822000001',
      profile_completed: true,
      is_active: true,
      token_version: 0,
    });
    mockUsers.set('worker-1', {
      id: 'worker-1',
      tenant_id: 'tenant-1',
      tenant,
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

    (prisma.salesInvoice as unknown as Record<string, unknown>).findMany = async (args: {
      where?: {
        AND?: Array<Record<string, unknown>>;
      };
    }) => {
      const conds = args.where?.AND ?? [];
      return mockInvoices.filter((inv) =>
        conds.every((cond) => {
          const orderCond = cond.order as
            | {
                party_id?: string;
                status?: OrderStatus | { in?: OrderStatus[] };
                party?: {
                  OR?: Array<{
                    firm_name?: { contains: string };
                    owner_name?: { contains: string };
                  }>;
                };
              }
            | undefined;
          if (orderCond?.party_id && inv.order.party_id !== orderCond.party_id) {
            return false;
          }
          if (orderCond?.status) {
            if (typeof orderCond.status === 'object' && orderCond.status.in) {
              if (!orderCond.status.in.includes(inv.order.status)) return false;
            } else if (inv.order.status !== orderCond.status) {
              return false;
            }
          }
          if (orderCond?.party?.OR) {
            const term = orderCond.party.OR[0]?.firm_name?.contains?.toLowerCase() ?? '';
            const firm = inv.order.party.firm_name.toLowerCase();
            const owner = inv.order.party.owner_name.toLowerCase();
            if (!firm.includes(term) && !owner.includes(term)) return false;
          }
          const invCond = cond.invoice_no as { contains?: string } | undefined;
          if (
            invCond?.contains &&
            !inv.invoice_no.toLowerCase().includes(invCond.contains.toLowerCase())
          ) {
            return false;
          }
          const dateCond = cond.created_at as { gte?: Date; lte?: Date } | undefined;
          if (dateCond?.gte && inv.created_at < dateCond.gte) return false;
          if (dateCond?.lte && inv.created_at > dateCond.lte) return false;
          const totalCond = cond.grand_total as { gte?: unknown; lte?: unknown } | undefined;
          if (totalCond?.gte !== undefined && inv.grand_total < Number(totalCond.gte)) {
            return false;
          }
          if (totalCond?.lte !== undefined && inv.grand_total > Number(totalCond.lte)) {
            return false;
          }
          return true;
        })
      );
    };

    (prisma.salesInvoice as unknown as Record<string, unknown>).findUnique = async (args: {
      where: { id: string };
    }) => mockInvoices.find((inv) => inv.id === args.where.id) ?? null;

    (prisma.salesInvoice as unknown as Record<string, unknown>).findFirst = async (args: {
      where: { id?: string };
    }) => mockInvoices.find((inv) => inv.id === args.where?.id) ?? null;

    server = http.createServer(createApp());
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  after(async () => {
    prisma.user.findUnique = origUserFindUnique;
    prisma.salesInvoice.findMany = origSalesFindMany;
    prisma.salesInvoice.findUnique = origSalesFindUnique;
    prisma.salesInvoice.findFirst = origSalesFindFirst;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('generates valid A4 PDFs for standard, post-GST discount, multi-size, and custom loose-piece snapshots', async () => {
    const legacyBuf = await generateTaxInvoicePdf(sampleSnapshot);
    assert.ok(legacyBuf.length > 1000);
    assert.equal(legacyBuf.subarray(0, 5).toString('ascii'), '%PDF-');

    const withDiscountSnapshot: InvoiceSnapshot = {
      ...sampleSnapshot,
      totals: {
        ...sampleSnapshot.totals,
        amount_with_gst: 9922.5,
        discount_pct: 10,
        discount_amount: 992.25,
        round_off: -0.25,
        grand_total: 8930,
        grand_total_in_words: 'Rupees Eight Thousand Nine Hundred Thirty Only',
      },
    };
    const discBuf = await generateTaxInvoicePdf(withDiscountSnapshot);
    assert.ok(discBuf.length > 1000);
    assert.equal(discBuf.subarray(0, 5).toString('ascii'), '%PDF-');

    const multiSizeSnapshot: InvoiceSnapshot = {
      ...withDiscountSnapshot,
      lines: [
        ...['28/XS', '30/S', '32/M', '34/L', '36/XL', '38/XXL', '40/3XL', '42/4XL'].map(
          (sz, i) => ({
            ...sampleSnapshot.lines[0],
            order_item_id: `oi-ms-${i}`,
            size_label: sz,
            color: i < 4 ? 'SKIN' : 'WHITE',
            packs: 1,
            qty_pcs: 6,
            rate: i === 7 ? 200 : 150,
            taxable_amount: i === 7 ? 1200 : 900,
          })
        ),
        {
          ...sampleSnapshot.lines[0],
          order_item_id: 'oi-loose',
          size_label: 'Oth',
          color: 'BLACK',
          packs: 0,
          qty_pcs: 15,
          rate: 180,
          taxable_amount: 2700,
        },
      ],
    };
    const multiSizeBuf = await generateTaxInvoicePdf(multiSizeSnapshot);
    assert.ok(multiSizeBuf.length > 1000);
    assert.equal(multiSizeBuf.subarray(0, 5).toString('ascii'), '%PDF-');
  });

  it('provides Admin & Worker immediate access to Sales Archive, JSON Preview & PDF immediately on BILLED/DISPATCHED', async () => {
    const workerToken = signAuthToken({ sub: 'worker-1', role: Role.WORKER, tv: 0, tid: 'tenant-1' });
    const adminToken = signAuthToken({ sub: 'admin-1', role: Role.ADMIN, tv: 0, tid: 'tenant-1' });

    const workerList = await fetch(`${baseUrl}/api/invoices`, {
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${workerToken}` },
    });
    assert.equal(workerList.status, 200);
    const workerJson = (await workerList.json()) as {
      invoices: Array<{ id: string; party_firm_name: string }>;
    };
    assert.equal(workerJson.invoices.length, 2);
    assert.equal(workerJson.invoices[0].party_firm_name, 'Patil Garments');

    const billedPdf = await fetch(`${baseUrl}/api/invoices/inv-1/pdf`, {
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${workerToken}` },
    });
    assert.equal(billedPdf.status, 200);
    assert.equal(billedPdf.headers.get('content-type'), 'application/pdf');

    const jsonRes = await fetch(`${baseUrl}/api/invoices/inv-2`, {
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${adminToken}` },
    });
    assert.equal(jsonRes.status, 200);
    const invJson = (await jsonRes.json()) as {
      invoice: { id: string; snapshot: InvoiceSnapshot };
    };
    assert.equal(invJson.invoice.id, 'inv-2');
    assert.equal(invJson.invoice.snapshot.totals.grand_total, 9923);
  });

  it('filters Sales Archive by Date, Party, Invoice No., and Grand Total range', async () => {
    const workerToken = signAuthToken({ sub: 'worker-1', role: Role.WORKER, tv: 0, tid: 'tenant-1' });
    const today = new Date().toISOString().slice(0, 10);

    const byInv = await fetch(`${baseUrl}/api/invoices?invoiceNo=402`, {
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${workerToken}` },
    });
    assert.equal(byInv.status, 200);
    const byInvJson = (await byInv.json()) as { invoices: Array<{ id: string }> };
    assert.deepEqual(
      byInvJson.invoices.map((i) => i.id),
      ['inv-2']
    );

    const byMulti = await fetch(
      `${baseUrl}/api/invoices?party=patil&minTotal=9000&maxTotal=10000&dateFrom=${today}&dateTo=${today}`,
      { headers: { Cookie: `${AUTH_COOKIE_NAME}=${workerToken}` } }
    );
    assert.equal(byMulti.status, 200);
    const byMultiJson = (await byMulti.json()) as { invoices: Array<{ id: string }> };
    assert.deepEqual(
      byMultiJson.invoices.map((i) => i.id),
      ['inv-1']
    );
  });
});
