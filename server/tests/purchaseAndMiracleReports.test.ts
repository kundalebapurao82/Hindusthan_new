import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { CreditNoteStatus, Role, TaxType } from '@prisma/client';
import ExcelJS from 'exceljs';
import { createApp } from '../src/app';
import { prisma } from '../src/lib/prisma';
import { invalidatePermissionCache } from '../src/services/permissions';
import { extractStructuredPurchaseFromText, parseFactoryPurchaseFile } from '../src/services/purchaseParserService';
import { AUTH_COOKIE_NAME, signAuthToken } from '../src/utils/jwt';

describe('Purchase Module, .pt Scanner & Miracle Accounting Reports', () => {
  let server: http.Server;
  let baseUrl = '';

  const TENANT_A = 'tenant-a-purchase-test';
  const TENANT_B = 'tenant-b-purchase-test';
  const ADMIN_A = '11111111-1111-4111-8111-111111111111';
  const ADMIN_B = '22222222-2222-4222-8222-222222222222';
  const SUPPLIER_A_ID = '33333333-3333-4333-8333-333333333333';
  const SUPPLIER_A2_ID = '33333333-3333-4333-8333-333333333334';
  const PARTY_A_ID = '44444444-4444-4444-8444-444444444444';
  const VARIANT_A_ID = '55555555-5555-4555-8555-555555555555';

  // Stateful in-memory store simulating multi-tenant Prisma models
  const suppliersStore: Array<Record<string, unknown>> = [
    {
      id: SUPPLIER_A_ID,
      tenant_id: TENANT_A,
      firm_name: 'Surat Textile Mills Pvt Ltd',
      contact_person: 'Ramesh Bhai',
      mobile: '9825012345',
      email: null,
      gstin: '24AABCS1429B1Z5',
      address: 'Ring Road',
      city: 'Surat',
      state: 'Gujarat',
      opening_balance: 5000,
      opening_balance_type: 'CR',
      credit_days: 30,
      is_active: true,
      created_at: new Date('2026-04-01T00:00:00Z'),
      updated_at: new Date('2026-04-01T00:00:00Z'),
    },
    {
      id: SUPPLIER_A2_ID,
      tenant_id: TENANT_A,
      firm_name: 'Tirupur Knitwear Co',
      contact_person: 'Suresh',
      mobile: '9842012345',
      email: null,
      gstin: '33AABCT1429B1Z2',
      address: 'Avinashi Road',
      city: 'Tirupur',
      state: 'Tamil Nadu',
      opening_balance: 0,
      opening_balance_type: 'CR',
      credit_days: 30,
      is_active: true,
      created_at: new Date('2026-04-01T00:00:00Z'),
      updated_at: new Date('2026-04-01T00:00:00Z'),
    },
  ];

  const partiesStore: Array<Record<string, unknown>> = [
    {
      id: PARTY_A_ID,
      tenant_id: TENANT_A,
      firm_name: 'Solapur Garments',
      owner_name: 'Vijay',
      mobile: '9822011111',
      email: null,
      gstin: '27ABCDE1234F1Z5',
      bill_address: 'Main Road',
      ship_address: 'Main Road',
      city: 'Solapur',
      state: 'Maharashtra',
      opening_balance: 1000,
      opening_balance_type: 'DR',
      credit_days: 30,
      is_active: true,
    },
  ];

  const variantsStore: Array<Record<string, unknown>> = [
    {
      id: VARIANT_A_ID,
      tenant_id: TENANT_A,
      product_id: 'prod-a-1',
      color: 'White',
      size: '34B',
      stock_packs: 10,
      is_active: true,
      product: {
        id: 'prod-a-1',
        name: 'Classic Cotton',
        hsn_code: '6212',
        mrp: 150,
        markdown_pct: 20,
        rate: 120,
        gst_pct: 5,
        pieces_per_pack: 6,
        company: { name: 'ApparelCo' },
        category: { name: 'Innerwear' },
      },
    },
  ];

  const purchasesStore: Array<Record<string, unknown>> = [];
  const purchaseItemsStore: Array<Record<string, unknown>> = [];
  const supplierPaymentsStore: Array<Record<string, unknown>> = [];
  const debitNotesStore: Array<Record<string, unknown>> = [];
  const expensesStore: Array<Record<string, unknown>> = [
    {
      id: 'exp-1',
      tenant_id: TENANT_A,
      voucher_no: 'EXP-26-0001',
      expense_date: new Date('2026-12-12T06:30:00Z'),
      category: 'RENT',
      vendor_name: 'Shop Landlord',
      vendor_gstin: null,
      payment_mode: 'BANK',
      taxable_amount: 500,
      gst_pct: 0,
      cgst_amount: 0,
      sgst_amount: 0,
      igst_amount: 0,
      total_amount: 500,
      itc_eligible: false,
      notes: 'Monthly shop rent',
      created_by: ADMIN_A,
      created_at: new Date('2026-12-12T06:30:00Z'),
    },
  ];

  // Existing Sale: Taxable 2000, CGST 50, SGST 50, Grand Total 2100 + Receipt 600
  const salesStore = [
    {
      id: 'sale-inv-1',
      tenant_id: TENANT_A,
      invoice_no: '1/26-27',
      order_id: 'ord-a-1',
      calc_version: 2,
      tax_type: TaxType.CGST_SGST,
      place_of_supply: 'Maharashtra',
      subtotal: 2000,
      cgst_amount: 50,
      sgst_amount: 50,
      igst_amount: 0,
      amount_with_gst: 2100,
      discount_pct: 0,
      discount_amount: 0,
      gross_amount: 2000,
      item_discount_total: 0,
      bill_discount_total: 0,
      total_discount: 0,
      charges_total: 0,
      taxable_amount: 2000,
      round_off: 0,
      grand_total: 2100,
      discounts_json: [],
      charges_json: [],
      snapshot_json: {
        calc_version: 2,
        place_of_supply: 'Maharashtra',
        tax_slabs: [{ gst_pct: 5, taxable_amount: 2000, cgst_pct: 2.5, cgst_amount: 50, sgst_pct: 2.5, sgst_amount: 50, igst_pct: 0, igst_amount: 0 }],
        buyer: { shop_name: 'Solapur Garments', gstin: '27ABCDE1234F1Z5', state: 'Maharashtra' },
      },
      created_at: new Date('2026-12-10T06:30:00Z'),
      order: {
        order_number: 'ORD-1',
        party_id: PARTY_A_ID,
        shipping_date: null,
        dispatched_at: null,
        transport_name: null,
        no_of_parcels: null,
        party: { id: PARTY_A_ID, firm_name: 'Solapur Garments', gstin: '27ABCDE1234F1Z5', state: 'Maharashtra', city: 'Solapur' },
      },
      items: [
        {
          id: 'si-1',
          variant_id: VARIANT_A_ID,
          product_name: 'Classic Cotton',
          item_style: 'Bra',
          hsn_code: '6212',
          color: 'White',
          size_label: '34B',
          pieces_per_pack: 6,
          packs: 1,
          qty_pcs: 6,
          mrp: 150,
          rate: 333.33,
          gross_amount: 2000,
          item_discount_amount: 0,
          bill_discount_amount: 0,
          taxable_amount: 2000,
          gst_pct: 5,
          cgst_amount: 50,
          sgst_amount: 50,
          igst_amount: 0,
          line_total: 2100,
          product: { company: { name: 'ApparelCo' } },
        },
      ],
    },
  ];

  const paymentsStore = [
    {
      id: 'pay-1',
      tenant_id: TENANT_A,
      invoice_id: 'sale-inv-1',
      party_id: PARTY_A_ID,
      amount: 600,
      mode: 'CASH',
      reference: 'Cash counter',
      notes: null,
      paid_at: new Date('2026-12-11T06:30:00Z'),
      created_at: new Date('2026-12-11T06:30:00Z'),
      party: { id: PARTY_A_ID, firm_name: 'Solapur Garments', gstin: '27ABCDE1234F1Z5', state: 'Maharashtra' },
      invoice: { invoice_no: '1/26-27' },
    },
  ];

  const savedOrigs: Array<{ obj: Record<string, unknown>; key: string; orig: unknown }> = [];
  const stub = (obj: object, key: string, impl: unknown) => {
    const rec = obj as Record<string, unknown>;
    savedOrigs.push({ obj: rec, key, orig: rec[key] });
    rec[key] = impl;
  };

  before(async () => {
    invalidatePermissionCache();

    stub(prisma.user, 'findUnique', async (args: { where: { id?: string } }) => {
      if (args.where.id === ADMIN_A) {
        return {
          id: ADMIN_A,
          tenant_id: TENANT_A,
          username: 'admin_a',
          role: Role.ADMIN,
          mobile: '9822000001',
          profile_completed: true,
          is_active: true,
          token_version: 0,
          tenant: { id: TENANT_A, slug: 'shop-a', shop_name: 'Alpha Garments', status: 'ACTIVE', plan: 'PRO', trial_ends_at: null },
        };
      }
      if (args.where.id === ADMIN_B) {
        return {
          id: ADMIN_B,
          tenant_id: TENANT_B,
          username: 'admin_b',
          role: Role.ADMIN,
          mobile: '9822000002',
          profile_completed: true,
          is_active: true,
          token_version: 0,
          tenant: { id: TENANT_B, slug: 'shop-b', shop_name: 'Beta Garments', status: 'ACTIVE', plan: 'PRO', trial_ends_at: null },
        };
      }
      return null;
    });

    stub(prisma.shopSettings, 'findUnique', async (args: { where: { tenant_id: string } }) => ({
      id: `set-${args.where.tenant_id}`,
      tenant_id: args.where.tenant_id,
      firm_name: args.where.tenant_id === TENANT_A ? 'Alpha Garments' : 'Beta Garments',
      gstin: '27ALPHA1234F1Z5',
      state: 'Maharashtra',
      address: 'Pune',
      gst_slab_threshold: 2500,
      gst_rate_low: 5,
      gst_rate_high: 18,
      opening_cash_balance: 10000,
      opening_bank_balance: 25000,
      debit_note_prefix: 'DN',
      debit_note_seq: 1,
      accounting_config_json: null,
    }));

    stub(prisma.rolePermission, 'findMany', async () => []);
    stub(prisma.activityLog, 'create', async (args: { data: Record<string, unknown> }) => ({
      id: `log-${Date.now()}`,
      ...args.data,
      timestamp: new Date(),
    }));
    stub(prisma.$transaction, 'bind', prisma.$transaction);
    stub(prisma, '$transaction', async (fn: (tx: typeof prisma) => Promise<unknown>) => fn(prisma));

    stub(prisma.supplier, 'findMany', async (args?: { where?: { tenant_id?: string } }) =>
      suppliersStore.filter((s) => !args?.where?.tenant_id || s.tenant_id === args.where.tenant_id)
    );
    stub(prisma.supplier, 'findFirst', async (args?: { where?: { id?: string; tenant_id?: string } }) =>
      suppliersStore.find(
        (s) =>
          (!args?.where?.id || s.id === args.where.id) &&
          (!args?.where?.tenant_id || s.tenant_id === args.where.tenant_id)
      ) ?? null
    );

    stub(prisma.party, 'findMany', async (args?: { where?: { tenant_id?: string } }) =>
      partiesStore.filter((p) => !args?.where?.tenant_id || p.tenant_id === args.where.tenant_id)
    );

    stub(prisma.productVariant, 'findFirst', async (args?: { where?: { id?: string; tenant_id?: string } }) =>
      variantsStore.find(
        (v) =>
          (!args?.where?.id || v.id === args.where.id) &&
          (!args?.where?.tenant_id || v.tenant_id === args.where.tenant_id)
      ) ?? null
    );
    stub(prisma.productVariant, 'findMany', async (args?: { where?: { tenant_id?: string; id?: { in?: string[] } } }) =>
      variantsStore.filter(
        (v) =>
          (!args?.where?.tenant_id || v.tenant_id === args.where.tenant_id) &&
          (!args?.where?.id?.in || args.where.id.in.includes(v.id as string))
      )
    );
    stub(
      prisma.productVariant,
      'updateMany',
      async (args: {
        where: { id?: string; tenant_id?: string };
        data: { stock_packs?: { increment?: number } | number };
      }) => {
        let count = 0;
        for (const v of variantsStore) {
          if ((!args.where.id || v.id === args.where.id) && (!args.where.tenant_id || v.tenant_id === args.where.tenant_id)) {
            if (typeof args.data.stock_packs === 'object' && args.data.stock_packs?.increment !== undefined) {
              v.stock_packs = Number(v.stock_packs) + args.data.stock_packs.increment;
            } else if (typeof args.data.stock_packs === 'number') {
              v.stock_packs = args.data.stock_packs;
            }
            count += 1;
          }
        }
        return { count };
      }
    );

    stub(prisma.purchaseInvoice, 'create', async (args: { data: Record<string, unknown> }) => {
      const id = `pur-${purchasesStore.length + 1}`;
      const itemsCreate = (args.data.items as { create?: Array<Record<string, unknown>> })?.create ?? [];
      const row = {
        ...args.data,
        id,
        created_at: new Date(),
        updated_at: new Date(),
        items: itemsCreate.map((it, idx) => {
          const itemRec = { ...it, id: `pi-${purchaseItemsStore.length + idx + 1}`, purchase_invoice_id: id, created_at: new Date() };
          purchaseItemsStore.push(itemRec);
          return itemRec;
        }),
      };
      purchasesStore.push(row);
      return row;
    });

    stub(
      prisma.purchaseInvoice,
      'findFirst',
      async (args: {
        where: {
          id?: string;
          tenant_id?: string;
          status?: string | { not?: string };
          invoice_no?: string | { equals?: string; mode?: string };
          supplier_id?: string | null;
          supplier_name?: string | { equals?: string; mode?: string };
        };
      }) => {
        const w = args.where;
        const found = purchasesStore.find((p) => {
          if (w.id && p.id !== w.id) return false;
          if (w.tenant_id && p.tenant_id !== w.tenant_id) return false;
          if (typeof w.status === 'string' && p.status !== w.status) return false;
          if (typeof w.status === 'object' && w.status?.not && p.status === w.status.not) return false;
          if (typeof w.invoice_no === 'string' && p.invoice_no !== w.invoice_no) return false;
          if (typeof w.invoice_no === 'object' && w.invoice_no?.equals !== undefined) {
            const pNo = String(p.invoice_no ?? '').trim();
            const qNo = w.invoice_no.equals.trim();
            if (w.invoice_no.mode === 'insensitive') {
              if (pNo.toLowerCase() !== qNo.toLowerCase()) return false;
            } else if (pNo !== qNo) {
              return false;
            }
          }
          if ('supplier_id' in w && w.supplier_id !== undefined) {
            if ((p.supplier_id ?? null) !== w.supplier_id) return false;
          }
          if (typeof w.supplier_name === 'string' && p.supplier_name !== w.supplier_name) return false;
          if (typeof w.supplier_name === 'object' && w.supplier_name?.equals !== undefined) {
            const pName = String(p.supplier_name ?? '').trim();
            const qName = w.supplier_name.equals.trim();
            if (w.supplier_name.mode === 'insensitive') {
              if (pName.toLowerCase() !== qName.toLowerCase()) return false;
            } else if (pName !== qName) {
              return false;
            }
          }
          return true;
        });
        if (!found) return null;
        return {
          ...found,
          supplier: suppliersStore.find((s) => s.id === found.supplier_id) ?? null,
          items: purchaseItemsStore.filter((i) => i.purchase_invoice_id === found.id),
          payments: [],
          debit_notes: [],
        };
      }
    );

    stub(
      prisma.purchaseInvoice,
      'updateMany',
      async (args: { where: { id?: string; tenant_id?: string }; data: Record<string, unknown> }) => {
        let count = 0;
        for (const p of purchasesStore) {
          if (
            (!args.where.id || p.id === args.where.id) &&
            (!args.where.tenant_id || p.tenant_id === args.where.tenant_id)
          ) {
            Object.assign(p, args.data, { updated_at: new Date() });
            count += 1;
          }
        }
        return { count };
      }
    );

    stub(prisma.purchaseInvoice, 'findMany', async (args?: { where?: { tenant_id?: string; invoice_date?: { gte?: Date; lt?: Date } } }) =>
      purchasesStore.filter((p) => {
        if (args?.where?.tenant_id && p.tenant_id !== args.where.tenant_id) return false;
        const dt = p.invoice_date as Date;
        if (args?.where?.invoice_date?.gte && dt < args.where.invoice_date.gte) return false;
        if (args?.where?.invoice_date?.lt && dt >= args.where.invoice_date.lt) return false;
        return true;
      })
    );

    stub(prisma.purchaseInvoice, 'groupBy', async (args?: { where?: { tenant_id?: string; status?: { not?: string } } }) => {
      const map = new Map<string, { total: number; count: number }>();
      for (const p of purchasesStore) {
        if (args?.where?.tenant_id && p.tenant_id !== args.where.tenant_id) continue;
        if (args?.where?.status?.not && p.status === args.where.status.not) continue;
        if (p.supplier_id) {
          const cur = map.get(p.supplier_id as string) ?? { total: 0, count: 0 };
          cur.total += Number(p.grand_total);
          cur.count += 1;
          map.set(p.supplier_id as string, cur);
        }
      }
      return [...map.entries()].map(([supplier_id, v]) => ({
        supplier_id,
        _sum: { grand_total: v.total },
        _count: { _all: v.count },
      }));
    });

    stub(prisma.purchaseInvoiceItem, 'findMany', async () => []);
    stub(prisma.salesInvoiceItem, 'findMany', async () => []);
    stub(prisma.creditNoteItem, 'findMany', async () => []);
    stub(prisma.company, 'findMany', async () => [{ id: 'comp-1', name: 'ApparelCo' }]);
    stub(prisma.category, 'findMany', async () => [{ id: 'cat-1', name: 'Innerwear' }]);

    stub(prisma.debitNote, 'findMany', async (args?: { where?: { tenant_id?: string } }) =>
      debitNotesStore.filter((d) => !args?.where?.tenant_id || d.tenant_id === args.where.tenant_id)
    );
    stub(prisma.debitNote, 'groupBy', async () => []);
    stub(prisma.supplierPayment, 'findMany', async (args?: { where?: { tenant_id?: string } }) =>
      supplierPaymentsStore.filter((sp) => !args?.where?.tenant_id || sp.tenant_id === args.where.tenant_id)
    );
    stub(prisma.supplierPayment, 'groupBy', async () => []);
    stub(prisma.expenseVoucher, 'findMany', async (args?: { where?: { tenant_id?: string; expense_date?: { gte?: Date; lt?: Date } } }) =>
      expensesStore.filter((e) => {
        if (args?.where?.tenant_id && e.tenant_id !== args.where.tenant_id) return false;
        const dt = e.expense_date as Date;
        if (args?.where?.expense_date?.gte && dt < args.where.expense_date.gte) return false;
        if (args?.where?.expense_date?.lt && dt >= args.where.expense_date.lt) return false;
        return true;
      })
    );

    stub(prisma.salesInvoice, 'findMany', async (args?: { where?: { tenant_id?: string; created_at?: { gte?: Date; lt?: Date } } }) =>
      salesStore.filter((s) => {
        if (args?.where?.tenant_id && s.tenant_id !== args.where.tenant_id) return false;
        if (args?.where?.created_at?.gte && s.created_at < args.where.created_at.gte) return false;
        if (args?.where?.created_at?.lt && s.created_at >= args.where.created_at.lt) return false;
        return true;
      })
    );
    stub(prisma.creditNote, 'findMany', async () => []);
    stub(prisma.payment, 'findMany', async (args?: { where?: { tenant_id?: string; paid_at?: { gte?: Date; lt?: Date } } }) =>
      paymentsStore.filter((p) => {
        if (args?.where?.tenant_id && p.tenant_id !== args.where.tenant_id) return false;
        if (args?.where?.paid_at?.gte && p.paid_at < args.where.paid_at.gte) return false;
        if (args?.where?.paid_at?.lt && p.paid_at >= args.where.paid_at.lt) return false;
        return true;
      })
    );

    const app = createApp();
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (addr && typeof addr === 'object') {
      baseUrl = `http://127.0.0.1:${addr.port}`;
    }
  });

  after(async () => {
    for (const entry of savedOrigs) {
      entry.obj[entry.key] = entry.orig;
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const cookieFor = (userId: string, tenantId: string) => {
    const token = signAuthToken({ sub: userId, role: Role.ADMIN, tv: 0, tid: tenantId });
    return `${AUTH_COOKIE_NAME}=${token}`;
  };

  it('parses a sample .pt factory spool file into Supplier, GSTIN, Invoice No, HSN, items & totals', () => {
    const samplePt = [
      '\x1b@M/s: Surat Textile Mills Pvt Ltd',
      'GSTIN: 24AABCS1429B1Z5',
      'Invoice No: STM/26-27/108   Invoice Date: 15/12/2026',
      '------------------------------------------------------------------',
      'Item Description | HSN  | Qty | Rate  | GST% | Total',
      'Classic Cotton 34B White | 6212 | 12 | 100.00 | 5% | 1260.00',
      '------------------------------------------------------------------',
      'IGST: 60.00',
      'Grand Total: 1260.00',
      '\x0c',
    ].join('\n');

    const parsed = extractStructuredPurchaseFromText(samplePt, 'Maharashtra', '27ALPHA1234F1Z5');
    assert.equal(parsed.supplier_gstin, '24AABCS1429B1Z5');
    assert.equal(parsed.supplier_state, 'Gujarat');
    assert.equal(parsed.tax_type, 'IGST');
    assert.equal(parsed.invoice_no, 'STM/26-27/108');
    assert.equal(parsed.invoice_date, '2026-12-15');
    assert.equal(parsed.items.length, 1);
    assert.equal(parsed.items[0].hsn_code, '6212');
    assert.equal(parsed.items[0].qty_pcs, 12);
    assert.equal(parsed.items[0].rate, 100);
    assert.equal(parsed.items[0].gst_pct, 5);
    assert.equal(parsed.grand_total, 1260);
  });

  it('posts a purchase bill, increments SKU stock_packs, updates Sundry Creditors & enforces tenant isolation', async () => {
    const adminACookie = cookieFor(ADMIN_A, TENANT_A);
    const adminBCookie = cookieFor(ADMIN_B, TENANT_B);

    const postRes = await fetch(`${baseUrl}/api/purchases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminACookie },
      body: JSON.stringify({
        supplier_id: SUPPLIER_A_ID,
        supplier_name: 'Surat Textile Mills Pvt Ltd',
        supplier_gstin: '24AABCS1429B1Z5',
        supplier_state: 'Gujarat',
        invoice_no: 'STM/26-27/108',
        invoice_date: '2026-12-15',
        tax_type: 'IGST',
        subtotal: 1200,
        discount_total: 0,
        charges_total: 0,
        cgst_amount: 0,
        sgst_amount: 0,
        igst_amount: 60,
        round_off: 0,
        grand_total: 1260,
        itc_eligible: true,
        sync_stock: true,
        source_file_type: 'PT',
        items: [
          {
            variant_id: VARIANT_A_ID,
            product_name: 'Classic Cotton 34B White',
            hsn_code: '6212',
            color: 'White',
            size_label: '34B',
            packs: 2,
            pieces_per_pack: 6,
            qty_pcs: 12,
            rate: 100,
            discount_amount: 0,
            taxable_amount: 1200,
            gst_pct: 5,
            cgst_amount: 0,
            sgst_amount: 0,
            igst_amount: 60,
            line_total: 1260,
          },
        ],
      }),
    });
    assert.equal(postRes.status, 201);
    const createdBody = (await postRes.json()) as { purchase: { id: string; stock_synced: boolean } };
    assert.equal(createdBody.purchase.stock_synced, true);
    assert.equal(variantsStore[0].stock_packs, 12); // 10 + 2 packs

    // Verify Sundry Creditors closing payable: 5000 Cr OB + 1260 Bill = 6260 Cr
    const supRes = await fetch(`${baseUrl}/api/suppliers`, {
      headers: { Cookie: adminACookie },
    });
    const supBody = (await supRes.json()) as { suppliers: Array<{ closing_payable: number }> };
    assert.equal(supBody.suppliers[0].closing_payable, 6260);

    // Verify Tenant B gets 404 when trying to read Tenant A's purchase bill
    const leakRes = await fetch(`${baseUrl}/api/purchases/${createdBody.purchase.id}`, {
      headers: { Cookie: adminBCookie },
    });
    assert.equal(leakRes.status, 404);
  });

  it('computes Miracle Party-Wise Ledger, GSTR-3B Net Liability, Day Book, Cash/Bank Book & Reconciled Final Accounts', async () => {
    const adminACookie = cookieFor(ADMIN_A, TENANT_A);
    const qs = 'from=2026-12-01&to=2026-12-31';

    // 1. Party-Wise Ledger (Retailer: OB 1000 Dr + Sale 2100 Dr - Receipt 600 Cr = 2500 Dr; Supplier: OB 5000 Cr + Purchase 1260 Cr = 6260 Cr)
    const ledgerRes = await fetch(`${baseUrl}/api/accounting/preview/party-ledger?${qs}`, {
      headers: { Cookie: adminACookie },
    });
    assert.equal(ledgerRes.status, 200);
    const ledgerJson = (await ledgerRes.json()) as {
      rows: Array<{ Account_Name: string; Voucher_Type: string; Running_Balance: string }>;
    };
    const debtorClose = ledgerJson.rows.find(
      (r) => r.Account_Name === 'Solapur Garments' && r.Voucher_Type === 'Closing Balance'
    );
    const creditorClose = ledgerJson.rows.find(
      (r) => r.Account_Name === 'Surat Textile Mills Pvt Ltd' && r.Voucher_Type === 'Closing Balance'
    );
    assert.equal(debtorClose?.Running_Balance, '2500.00 Dr');
    assert.equal(creditorClose?.Running_Balance, '6260.00 Cr');

    // 2. Net GSTR-3B: Output Tax (50 CGST + 50 SGST = 100) - Input ITC (60 IGST) = 40 Net Payable
    const gstr3bRes = await fetch(`${baseUrl}/api/accounting/preview/gstr3b-net?${qs}`, {
      headers: { Cookie: adminACookie },
    });
    assert.equal(gstr3bRes.status, 200);
    const gstr3bJson = (await gstr3bRes.json()) as {
      rows: Array<{ Section: string; Total_Tax: number }>;
    };
    assert.equal(gstr3bJson.rows[0].Total_Tax, 100);
    assert.equal(gstr3bJson.rows[1].Total_Tax, 60);
    assert.equal(gstr3bJson.rows[2].Total_Tax, 40);

    // 3. Day Book contains Sale (2100), Purchase (1260), Receipt (600), Expense (500)
    const dayBookRes = await fetch(`${baseUrl}/api/accounting/preview/day-book?${qs}`, {
      headers: { Cookie: adminACookie },
    });
    const dayBookJson = (await dayBookRes.json()) as { rows: unknown[] };
    assert.equal(dayBookJson.rows.length, 4);

    // 4. Cash Book (10000 OB + 600 Receipt = 10600) & Bank Book (25000 OB - 500 Rent = 24500)
    const cashRes = await fetch(`${baseUrl}/api/accounting/preview/cash-book?${qs}`, {
      headers: { Cookie: adminACookie },
    });
    const cashJson = (await cashRes.json()) as { totalsRow: { Running_Balance: number } };
    assert.equal(cashJson.totalsRow.Running_Balance, 10600);

    const bankRes = await fetch(`${baseUrl}/api/accounting/preview/bank-book?${qs}`, {
      headers: { Cookie: adminACookie },
    });
    const bankJson = (await bankRes.json()) as { totalsRow: { Running_Balance: number } };
    assert.equal(bankJson.totalsRow.Running_Balance, 24500);

    // 5. Trial Balance Debit === Credit reconciliation
    const tbRes = await fetch(`${baseUrl}/api/accounting/preview/trial-balance?${qs}`, {
      headers: { Cookie: adminACookie },
    });
    const tbJson = (await tbRes.json()) as {
      totalsRow: { Closing_Dr: number; Closing_Cr: number };
    };
    assert.equal(tbJson.totalsRow.Closing_Dr, tbJson.totalsRow.Closing_Cr);
    assert.ok(tbJson.totalsRow.Closing_Dr > 0);
  });

  it('auto-computes packs from Excel Qty (Pcs), increments stock on POST, reverses on cancel, and prevents duplicate active bills', async () => {
    const adminACookie = cookieFor(ADMIN_A, TENANT_A);
    const stockBefore = Number(variantsStore[0].stock_packs); // 12

    // 1. Build a real .xlsx buffer with Qty (Pcs) = 18 (3 packs x 6 pcs/pack) and no Packs column
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Bill');
    ws.addRow(['M/s: Surat Textile Mills Pvt Ltd']);
    ws.addRow(['GSTIN: 24AABCS1429B1Z5']);
    ws.addRow(['Invoice No: JE/26-27/001', 'Invoice Date: 20/12/2026']);
    ws.addRow(['Item Description', 'HSN', 'Qty', 'Rate', 'GST%', 'Total']);
    ws.addRow(['Classic Cotton 34B White', '6212', 18, 100, 5, 1890]);
    ws.addRow(['IGST: 90.00']);
    ws.addRow(['Grand Total: 1890.00']);
    const xlsxBuffer = Buffer.from(await wb.xlsx.writeBuffer());

    const parsed = await parseFactoryPurchaseFile(TENANT_A, {
      buffer: xlsxBuffer,
      originalname: 'je-001.xlsx',
      mimetype: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });

    assert.equal(parsed.matched_supplier_id, SUPPLIER_A_ID);
    assert.equal(parsed.invoice_no, 'JE/26-27/001');
    assert.equal(parsed.duplicate_bill, null);
    assert.equal(parsed.items.length, 1);
    assert.equal(parsed.items[0].suggested_variant_id, VARIANT_A_ID);
    assert.equal(parsed.items[0].pieces_per_pack, 6);
    assert.equal(parsed.items[0].packs, 3); // auto-computed 18 / 6

    // 2. Post the parsed bill with packs=0 (relying on backend auto-computation from qty_pcs / pieces_per_pack)
    const billPayload = (invoiceNo: string, supplierId: string, supplierName: string, packs = 0) => ({
      supplier_id: supplierId,
      supplier_name: supplierName,
      supplier_gstin: supplierId === SUPPLIER_A_ID ? '24AABCS1429B1Z5' : '33AABCT1429B1Z2',
      supplier_state: supplierId === SUPPLIER_A_ID ? 'Gujarat' : 'Tamil Nadu',
      invoice_no: invoiceNo,
      invoice_date: '2026-12-20',
      tax_type: 'IGST',
      subtotal: 1800,
      discount_total: 0,
      charges_total: 0,
      cgst_amount: 0,
      sgst_amount: 0,
      igst_amount: 90,
      round_off: 0,
      grand_total: 1890,
      itc_eligible: true,
      sync_stock: true,
      source_file_type: 'EXCEL',
      items: [
        {
          variant_id: VARIANT_A_ID,
          product_name: 'Classic Cotton 34B White',
          hsn_code: '6212',
          color: 'White',
          size_label: '34B',
          packs,
          pieces_per_pack: 6,
          qty_pcs: 18,
          rate: 100,
          discount_amount: 0,
          taxable_amount: 1800,
          gst_pct: 5,
          cgst_amount: 0,
          sgst_amount: 0,
          igst_amount: 90,
          line_total: 1890,
        },
      ],
    });

    const post1 = await fetch(`${baseUrl}/api/purchases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminACookie },
      body: JSON.stringify(billPayload('JE/26-27/001', SUPPLIER_A_ID, 'Surat Textile Mills Pvt Ltd', 0)),
    });
    assert.equal(post1.status, 201);
    const body1 = (await post1.json()) as {
      purchase: { id: string; stock_synced: boolean; packs_added: number; items: Array<{ packs: number; pieces_per_pack: number }> };
    };
    assert.equal(body1.purchase.stock_synced, true);
    assert.equal(body1.purchase.packs_added, 3);
    assert.equal(body1.purchase.items[0].packs, 3);
    assert.equal(body1.purchase.items[0].pieces_per_pack, 6);
    assert.equal(variantsStore[0].stock_packs, stockBefore + 3);

    // 3. Re-parsing the same Excel file now flags duplicate_bill early
    const reparsed = await parseFactoryPurchaseFile(TENANT_A, {
      buffer: xlsxBuffer,
      originalname: 'je-001.xlsx',
      mimetype: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    assert.ok(reparsed.duplicate_bill);
    assert.equal(reparsed.duplicate_bill?.id, body1.purchase.id);
    assert.ok(reparsed.warnings.some((w) => w.toLowerCase().includes('duplicate')));

    // 4. Attempting to post duplicate (with different casing & surrounding whitespace) returns 409 and does NOT change stock or payable
    const supBeforeDup = (await (await fetch(`${baseUrl}/api/suppliers`, { headers: { Cookie: adminACookie } })).json()) as {
      suppliers: Array<{ id: string; closing_payable: number }>;
    };
    const payableBeforeDup = supBeforeDup.suppliers.find((s) => s.id === SUPPLIER_A_ID)!.closing_payable;

    const dupRes = await fetch(`${baseUrl}/api/purchases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminACookie },
      body: JSON.stringify(billPayload(' je/26-27/001 ', SUPPLIER_A_ID, 'Surat Textile Mills Pvt Ltd', 3)),
    });
    assert.equal(dupRes.status, 409);
    assert.equal(variantsStore[0].stock_packs, stockBefore + 3);
    const supAfterDup = (await (await fetch(`${baseUrl}/api/suppliers`, { headers: { Cookie: adminACookie } })).json()) as {
      suppliers: Array<{ id: string; closing_payable: number }>;
    };
    assert.equal(supAfterDup.suppliers.find((s) => s.id === SUPPLIER_A_ID)!.closing_payable, payableBeforeDup);

    // 5. Same invoice_no for a DIFFERENT supplier succeeds
    const otherSupRes = await fetch(`${baseUrl}/api/purchases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminACookie },
      body: JSON.stringify(billPayload('JE/26-27/001', SUPPLIER_A2_ID, 'Tirupur Knitwear Co', 2)),
    });
    assert.equal(otherSupRes.status, 201);
    assert.equal(variantsStore[0].stock_packs, stockBefore + 3 + 2);

    // 6. Cancelling the first bill decrements stock_packs by the exact same 3 packs
    const cancelRes = await fetch(`${baseUrl}/api/purchases/${body1.purchase.id}/cancel`, {
      method: 'POST',
      headers: { Cookie: adminACookie },
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(variantsStore[0].stock_packs, stockBefore + 2);

    // 7. Re-posting the same (supplier, invoice_no) after cancellation succeeds
    const repostRes = await fetch(`${baseUrl}/api/purchases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminACookie },
      body: JSON.stringify(billPayload('JE/26-27/001', SUPPLIER_A_ID, 'Surat Textile Mills Pvt Ltd', 3)),
    });
    assert.equal(repostRes.status, 201);
    assert.equal(variantsStore[0].stock_packs, stockBefore + 2 + 3);
  });
});
