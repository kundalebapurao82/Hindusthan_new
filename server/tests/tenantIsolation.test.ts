import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { CreditNoteStatus, OrderStatus, OrderType, Role, TaxType, TenantStatus } from '@prisma/client';
import { createApp } from '../src/app';
import { prisma } from '../src/lib/prisma';
import { invalidateAuthUserCache } from '../src/middleware/auth';
import { invalidatePermissionCache } from '../src/services/permissions';
import { AUTH_COOKIE_NAME, signAuthToken } from '../src/utils/jwt';

describe('Multi-Tenant SaaS Isolation & Self-Serve Onboarding', () => {
  let server: http.Server;
  let baseUrl = '';

  const tenants: Array<Record<string, unknown>> = [];
  const shopSettingsList: Array<Record<string, unknown>> = [];
  const users: Array<Record<string, unknown>> = [];
  const rolePermissions: Array<Record<string, unknown>> = [];
  const companies: Array<Record<string, unknown>> = [];
  const parties: Array<Record<string, unknown>> = [];
  const orders: Array<Record<string, unknown>> = [];
  const invoices: Array<Record<string, unknown>> = [];
  const creditNotes: Array<Record<string, unknown>> = [];
  const payments: Array<Record<string, unknown>> = [];
  const variants: Array<Record<string, unknown>> = [];

  const orig = {
    transaction: prisma.$transaction,
    tenantFindUnique: prisma.tenant.findUnique,
    tenantCreate: prisma.tenant.create,
    tenantFindMany: prisma.tenant.findMany,
    tenantUpdate: prisma.tenant.update,
    userFindUnique: prisma.user.findUnique,
    userCreate: prisma.user.create,
    shopSettingsFindUnique: prisma.shopSettings.findUnique,
    shopSettingsCreate: prisma.shopSettings.create,
    workerProfileCreate: prisma.workerProfile.create,
    rolePermFindMany: prisma.rolePermission.findMany,
    rolePermCreateMany: prisma.rolePermission.createMany,
    companyFindFirst: prisma.company.findFirst,
    companyFindMany: prisma.company.findMany,
    companyCreate: prisma.company.create,
    partyFindFirst: prisma.party.findFirst,
    partyFindMany: prisma.party.findMany,
    partyCreate: prisma.party.create,
    orderFindFirst: prisma.order.findFirst,
    orderFindMany: prisma.order.findMany,
    invoiceFindFirst: prisma.salesInvoice.findFirst,
    invoiceFindMany: prisma.salesInvoice.findMany,
    creditNoteFindMany: prisma.creditNote.findMany,
    paymentFindMany: prisma.payment.findMany,
    variantFindMany: prisma.productVariant.findMany,
    activityCreate: prisma.activityLog.create,
  };

  function cookieFromSetCookie(res: Response): string {
    const raw = res.headers.get('set-cookie') ?? '';
    const match = raw.match(new RegExp(`${AUTH_COOKIE_NAME}=[^;]+`));
    if (!match) throw new Error('Expected auth cookie in response');
    return match[0];
  }

  before(async () => {
    invalidatePermissionCache();

    // Seed Platform Super Admin (tenant_id = null)
    users.push({
      id: 'super-admin-1',
      tenant_id: null,
      username: 'platform_super',
      password_hash: 'ignored',
      role: Role.SUPER_ADMIN,
      mobile: '9000000000',
      profile_completed: true,
      is_active: true,
      token_version: 0,
      worker_profile: { full_name: 'Platform Owner' },
    });

    (prisma as unknown as Record<string, unknown>).$transaction = async (
      fn: (tx: typeof prisma) => Promise<unknown>
    ) => fn(prisma);

    (prisma.tenant as unknown as Record<string, unknown>).findUnique = async ({
      where,
    }: {
      where: { id?: string; slug?: string };
    }) => tenants.find((t) => (where.id ? t.id === where.id : t.slug === where.slug)) ?? null;

    (prisma.tenant as unknown as Record<string, unknown>).create = async ({
      data,
    }: {
      data: Record<string, unknown>;
    }) => {
      const row = {
        id: `tenant-${tenants.length + 1}`,
        created_at: new Date(),
        updated_at: new Date(),
        ...data,
      };
      tenants.push(row);
      return row;
    };

    (prisma.tenant as unknown as Record<string, unknown>).findMany = async () =>
      tenants.map((t) => ({
        ...t,
        _count: {
          users: users.filter((u) => u.tenant_id === t.id).length,
          sales_invoices: invoices.filter((i) => i.tenant_id === t.id).length,
          parties: parties.filter((p) => p.tenant_id === t.id).length,
        },
        shop_settings: shopSettingsList.find((s) => s.tenant_id === t.id) ?? null,
      }));

    (prisma.tenant as unknown as Record<string, unknown>).update = async ({
      where,
      data,
    }: {
      where: { id: string };
      data: Record<string, unknown>;
    }) => {
      const t = tenants.find((x) => x.id === where.id)!;
      Object.assign(t, data, { updated_at: new Date() });
      return t;
    };

    (prisma.user as unknown as Record<string, unknown>).findUnique = async ({
      where,
    }: {
      where: { id?: string; username?: string };
    }) => {
      const u = users.find((x) =>
        where.id ? x.id === where.id : where.username ? x.username === where.username : false
      );
      if (!u) return null;
      const tenant = u.tenant_id ? tenants.find((t) => t.id === u.tenant_id) ?? null : null;
      const shop_settings = u.tenant_id
        ? shopSettingsList.find((s) => s.tenant_id === u.tenant_id) ?? null
        : null;
      return {
        ...u,
        tenant: tenant ? { ...tenant, shop_settings } : null,
      };
    };

    (prisma.user as unknown as Record<string, unknown>).create = async ({
      data,
    }: {
      data: Record<string, unknown>;
    }) => {
      const row = {
        id: `user-${users.length + 1}`,
        token_version: 0,
        created_at: new Date(),
        updated_at: new Date(),
        worker_profile: null,
        ...data,
      };
      users.push(row);
      return row;
    };

    (prisma.workerProfile as unknown as Record<string, unknown>).create = async ({
      data,
    }: {
      data: Record<string, unknown>;
    }) => {
      const u = users.find((x) => x.id === data.user_id);
      const profile = { id: crypto.randomUUID(), ...data };
      if (u) u.worker_profile = profile;
      return profile;
    };

    (prisma.shopSettings as unknown as Record<string, unknown>).findUnique = async ({
      where,
    }: {
      where: { tenant_id?: string };
    }) => shopSettingsList.find((s) => s.tenant_id === where.tenant_id) ?? null;

    (prisma.shopSettings as unknown as Record<string, unknown>).create = async ({
      data,
    }: {
      data: Record<string, unknown>;
    }) => {
      const row = {
        id: `settings-${shopSettingsList.length + 1}`,
        gst_slab_threshold: 2500,
        gst_rate_low: 5,
        gst_rate_high: 18,
        invoice_seq: 1,
        invoice_fy: '26-27',
        credit_note_prefix: 'CN',
        credit_note_seq: 1,
        terms_of_payment: 'Immediate / UPI',
        accounting_config_json: null,
        logo_url: null,
        payment_qr_url: null,
        ...data,
      };
      shopSettingsList.push(row);
      return row;
    };

    (prisma.rolePermission as unknown as Record<string, unknown>).findMany = async ({
      where,
    }: {
      where?: { tenant_id?: string; role?: Role };
    }) =>
      rolePermissions.filter(
        (rp) =>
          (!where?.tenant_id || rp.tenant_id === where.tenant_id) &&
          (!where?.role || rp.role === where.role)
      );

    (prisma.rolePermission as unknown as Record<string, unknown>).createMany = async ({
      data,
    }: {
      data: Array<Record<string, unknown>>;
    }) => {
      rolePermissions.push(...data);
      return { count: data.length };
    };

    (prisma.company as unknown as Record<string, unknown>).findFirst = async ({
      where,
    }: {
      where: { id?: string; tenant_id?: string; name?: string };
    }) =>
      companies.find(
        (c) =>
          (!where.tenant_id || c.tenant_id === where.tenant_id) &&
          (!where.id || c.id === where.id) &&
          (!where.name || String(c.name).toLowerCase() === String(where.name).toLowerCase())
      ) ?? null;

    (prisma.company as unknown as Record<string, unknown>).findMany = async ({
      where,
    }: {
      where?: { tenant_id?: string };
    }) =>
      companies
        .filter((c) => !where?.tenant_id || c.tenant_id === where.tenant_id)
        .map((c) => ({ ...c, _count: { products: 0 } }));

    (prisma.company as unknown as Record<string, unknown>).create = async ({
      data,
    }: {
      data: Record<string, unknown>;
    }) => {
      const clash = companies.find(
        (c) => c.tenant_id === data.tenant_id && c.name === data.name
      );
      if (clash) throw new Error('Duplicate company name within tenant');
      const row = {
        id: `comp-${companies.length + 1}`,
        created_at: new Date(),
        updated_at: new Date(),
        ...data,
        _count: { products: 0 },
      };
      companies.push(row);
      return row;
    };

    (prisma.party as unknown as Record<string, unknown>).findFirst = async ({
      where,
    }: {
      where: { id?: string; tenant_id?: string };
    }) =>
      parties.find(
        (p) =>
          (!where.tenant_id || p.tenant_id === where.tenant_id) &&
          (!where.id || p.id === where.id)
      ) ?? null;

    (prisma.party as unknown as Record<string, unknown>).findMany = async ({
      where,
    }: {
      where?: { tenant_id?: string };
    }) =>
      parties
        .filter((p) => !where?.tenant_id || p.tenant_id === where.tenant_id)
        .map((p) => ({ ...p, _count: { orders: 0, pending_items: 0 } }));

    (prisma.party as unknown as Record<string, unknown>).create = async ({
      data,
    }: {
      data: Record<string, unknown>;
    }) => {
      const row = {
        id: `party-${parties.length + 1}`,
        created_at: new Date(),
        updated_at: new Date(),
        ...data,
        _count: { orders: 0, pending_items: 0 },
      };
      parties.push(row);
      return row;
    };

    (prisma.order as unknown as Record<string, unknown>).findFirst = async ({
      where,
    }: {
      where: { id?: string; tenant_id?: string };
    }) =>
      orders.find(
        (o) =>
          (!where.tenant_id || o.tenant_id === where.tenant_id) &&
          (!where.id || o.id === where.id)
      ) ?? null;

    (prisma.order as unknown as Record<string, unknown>).findMany = async ({
      where,
    }: {
      where?: { tenant_id?: string };
    }) => orders.filter((o) => !where?.tenant_id || o.tenant_id === where.tenant_id);

    (prisma.salesInvoice as unknown as Record<string, unknown>).findFirst = async ({
      where,
    }: {
      where: { id?: string; tenant_id?: string };
    }) =>
      invoices.find(
        (i) =>
          (!where.tenant_id || i.tenant_id === where.tenant_id) &&
          (!where.id || i.id === where.id)
      ) ?? null;

    (prisma.salesInvoice as unknown as Record<string, unknown>).findMany = async ({
      where,
    }: {
      where?: { tenant_id?: string; AND?: Array<{ tenant_id?: string }> };
    }) => {
      const tid = where?.tenant_id ?? where?.AND?.find((c) => c.tenant_id)?.tenant_id;
      return invoices.filter((i) => !tid || i.tenant_id === tid);
    };

    (prisma.creditNote as unknown as Record<string, unknown>).findMany = async ({
      where,
    }: {
      where?: { tenant_id?: string };
    }) => creditNotes.filter((c) => !where?.tenant_id || c.tenant_id === where.tenant_id);

    (prisma.payment as unknown as Record<string, unknown>).findMany = async ({
      where,
    }: {
      where?: { tenant_id?: string };
    }) => payments.filter((p) => !where?.tenant_id || p.tenant_id === where.tenant_id);

    (prisma.productVariant as unknown as Record<string, unknown>).findMany = async ({
      where,
    }: {
      where?: { tenant_id?: string };
    }) => variants.filter((v) => !where?.tenant_id || v.tenant_id === where.tenant_id);

    (prisma.activityLog as unknown as Record<string, unknown>).create = async ({
      data,
    }: {
      data: Record<string, unknown>;
    }) => ({ id: crypto.randomUUID(), timestamp: new Date(), ...data });

    server = createApp().listen(0);
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Bind failed');
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(() => {
    server.close();
    Object.assign(prisma, { $transaction: orig.transaction });
    prisma.tenant.findUnique = orig.tenantFindUnique;
    prisma.tenant.create = orig.tenantCreate;
    prisma.tenant.findMany = orig.tenantFindMany;
    prisma.tenant.update = orig.tenantUpdate;
    prisma.user.findUnique = orig.userFindUnique;
    prisma.user.create = orig.userCreate;
    prisma.shopSettings.findUnique = orig.shopSettingsFindUnique;
    prisma.shopSettings.create = orig.shopSettingsCreate;
    prisma.workerProfile.create = orig.workerProfileCreate;
    prisma.rolePermission.findMany = orig.rolePermFindMany;
    prisma.rolePermission.createMany = orig.rolePermCreateMany;
    prisma.company.findFirst = orig.companyFindFirst;
    prisma.company.findMany = orig.companyFindMany;
    prisma.company.create = orig.companyCreate;
    prisma.party.findFirst = orig.partyFindFirst;
    prisma.party.findMany = orig.partyFindMany;
    prisma.party.create = orig.partyCreate;
    prisma.order.findFirst = orig.orderFindFirst;
    prisma.order.findMany = orig.orderFindMany;
    prisma.salesInvoice.findFirst = orig.invoiceFindFirst;
    prisma.salesInvoice.findMany = orig.invoiceFindMany;
    prisma.creditNote.findMany = orig.creditNoteFindMany;
    prisma.payment.findMany = orig.paymentFindMany;
    prisma.productVariant.findMany = orig.variantFindMany;
    prisma.activityLog.create = orig.activityCreate;
    invalidatePermissionCache();
  });

  it('onboards two independent wholesalers, prevents cross-tenant data access, and enforces platform super-admin gates', async () => {
    // 1. Tenant A & Tenant B register via self-serve onboarding
    const regARes = await fetch(`${baseUrl}/api/auth/register-shop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shopName: 'Alpha Garments',
        ownerName: 'Amit Alpha',
        username: 'alpha_owner',
        password: 'Password@1',
        mobile: '9822000011',
        state: 'Maharashtra',
        gstin: '27AAAAA1111A1Z1',
      }),
    });
    assert.equal(regARes.status, 201);
    const cookieA = cookieFromSetCookie(regARes);
    const jsonA = (await regARes.json()) as { user: { tenant_id: string; shop_settings: { firm_name: string } } };
    const tenantA = jsonA.user.tenant_id;
    assert.equal(jsonA.user.shop_settings.firm_name, 'Alpha Garments');

    const regBRes = await fetch(`${baseUrl}/api/auth/register-shop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shopName: 'Beta Textiles',
        ownerName: 'Bhavin Beta',
        username: 'beta_owner',
        password: 'Password@2',
        mobile: '9822000022',
        state: 'Gujarat',
      }),
    });
    assert.equal(regBRes.status, 201);
    const cookieB = cookieFromSetCookie(regBRes);
    const jsonB = (await regBRes.json()) as { user: { tenant_id: string } };
    const tenantB = jsonB.user.tenant_id;
    assert.notEqual(tenantA, tenantB);

    // 2. Both tenants can create identical brand names ("AARINA") independently
    const compARes = await fetch(`${baseUrl}/api/admin/companies`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({ name: 'AARINA' }),
    });
    assert.equal(compARes.status, 201);

    const compBRes = await fetch(`${baseUrl}/api/admin/companies`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieB },
      body: JSON.stringify({ name: 'AARINA' }),
    });
    assert.equal(compBRes.status, 201);

    // 3. Tenant A creates a Party; Tenant B cannot read or modify it
    const partyARes = await fetch(`${baseUrl}/api/admin/parties`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({
        firm_name: 'Alpha Retailer',
        owner_name: 'Ramesh',
        mobile: '9811111111',
        gstin: '',
        bill_address: 'Market Yard, Pune',
        ship_address: 'Market Yard, Pune',
        state: 'Maharashtra',
      }),
    });
    assert.equal(partyARes.status, 201);
    const partyA = ((await partyARes.json()) as { party: { id: string } }).party;

    const listPartiesB = await fetch(`${baseUrl}/api/parties`, {
      headers: { Cookie: cookieB },
    });
    assert.equal(listPartiesB.status, 200);
    const listPartiesBJson = (await listPartiesB.json()) as { parties: Array<{ id: string }> };
    assert.equal(listPartiesBJson.parties.length, 0);

    // 4. Seed identical invoice numbers ('INV-0001') and orders for Tenant A & Tenant B
    const now = new Date('2026-12-15T10:00:00.000Z');
    const makePartyMeta = (id: string, firm: string, st: string) => ({
      id,
      firm_name: firm,
      owner_name: 'Owner',
      gstin: '',
      mobile: '9800000000',
      email: null,
      bill_address: st,
      ship_address: st,
      state: st,
      shop_id_opt: null,
    });
    orders.push(
      {
        id: 'ord-A1',
        tenant_id: tenantA,
        order_number: 'ORD-A-01',
        party_id: partyA.id,
        order_type: OrderType.FRESH,
        status: OrderStatus.BILLED,
        shipping_date: null,
        no_of_parcels: 1,
        transport_name: 'VRL',
        bill_draft_json: null,
        created_at: now,
        billed_at: now,
        dispatched_at: null,
        party: makePartyMeta(partyA.id, 'Alpha Retailer', 'Maharashtra'),
        processor: null,
        items: [],
        pending_items: [],
        sales_invoice: null,
      },
      {
        id: 'ord-B1',
        tenant_id: tenantB,
        order_number: 'ORD-B-01',
        party_id: 'party-B1',
        order_type: OrderType.FRESH,
        status: OrderStatus.BILLED,
        shipping_date: null,
        no_of_parcels: 1,
        transport_name: 'TCI',
        bill_draft_json: null,
        created_at: now,
        billed_at: now,
        dispatched_at: null,
        party: makePartyMeta('party-B1', 'Beta Retailer', 'Gujarat'),
        processor: null,
        items: [],
        pending_items: [],
        sales_invoice: null,
      }
    );

    const makeSnapshot = (firm: string, buyer: string) => ({
      calc_version: 2,
      invoice_no: 'INV-0001',
      invoice_date: now.toISOString(),
      order_id: firm === 'Alpha Garments' ? 'ord-A1' : 'ord-B1',
      order_number: firm === 'Alpha Garments' ? 'ORD-A-01' : 'ORD-B-01',
      no_of_parcels: 1,
      transport_name: 'VRL',
      terms_of_payment: 'Immediate',
      place_of_supply: '27-Maharashtra',
      seller: { firm_name: firm, address: 'Market', state: 'Maharashtra', gstin: '', logo_url: null, payment_qr_url: null },
      buyer: makePartyMeta('p', buyer, 'Maharashtra'),
      tax_type: TaxType.CGST_SGST,
      lines: [],
      hsn_summary: [],
      tax_slabs: [{ gst_pct: 5, taxable_amount: 1000, cgst_pct: 2.5, sgst_pct: 2.5, igst_pct: 0, cgst_amount: 25, sgst_amount: 25, igst_amount: 0 }],
      discounts: [],
      charges: [],
      totals: {
        total_products: 1,
        total_packs: 1,
        total_pcs: 10,
        gross_subtotal: 1000,
        item_discount_total: 0,
        bill_discount_total: 0,
        total_discount: 0,
        charges_total: 0,
        subtotal_taxable: 1000,
        taxable_amount: 1000,
        total_cgst: 25,
        total_sgst: 25,
        total_igst: 0,
        total_tax: 50,
        amount_with_gst: 1050,
        round_off: 0,
        grand_total: 1050,
        tax_in_words: 'Fifty',
        grand_total_in_words: 'One Thousand Fifty',
      },
    });

    invoices.push(
      {
        id: 'inv-A1',
        tenant_id: tenantA,
        invoice_no: 'INV-0001',
        order_id: 'ord-A1',
        tax_type: TaxType.CGST_SGST,
        calc_version: 2,
        place_of_supply: 'Maharashtra',
        subtotal: 1000,
        gross_amount: 1000,
        item_discount_total: 0,
        bill_discount_total: 0,
        total_discount: 0,
        charges_total: 0,
        taxable_amount: 1000,
        cgst_amount: 25,
        sgst_amount: 25,
        igst_amount: 0,
        amount_with_gst: 1050,
        discount_pct: 0,
        discount_amount: 0,
        round_off: 0,
        grand_total: 1050,
        discounts_json: [],
        charges_json: [],
        snapshot_json: makeSnapshot('Alpha Garments', 'Alpha Retailer'),
        created_by: null,
        created_at: now,
        order: orders[0],
        items: [],
      },
      {
        id: 'inv-B1',
        tenant_id: tenantB,
        invoice_no: 'INV-0001',
        order_id: 'ord-B1',
        tax_type: TaxType.CGST_SGST,
        calc_version: 2,
        place_of_supply: 'Gujarat',
        subtotal: 2000,
        gross_amount: 2000,
        item_discount_total: 0,
        bill_discount_total: 0,
        total_discount: 0,
        charges_total: 0,
        taxable_amount: 2000,
        cgst_amount: 50,
        sgst_amount: 50,
        igst_amount: 0,
        amount_with_gst: 2100,
        discount_pct: 0,
        discount_amount: 0,
        round_off: 0,
        grand_total: 2100,
        discounts_json: [],
        charges_json: [],
        snapshot_json: makeSnapshot('Beta Textiles', 'Beta Retailer'),
        created_by: null,
        created_at: now,
        order: orders[1],
        items: [],
      }
    );

    // Cross-tenant order, invoice JSON, and invoice PDF requests MUST fail with 404
    assert.equal((await fetch(`${baseUrl}/api/orders/ord-A1`, { headers: { Cookie: cookieB } })).status, 404);
    assert.equal((await fetch(`${baseUrl}/api/invoices/inv-A1`, { headers: { Cookie: cookieB } })).status, 404);
    assert.equal((await fetch(`${baseUrl}/api/invoices/inv-A1/pdf`, { headers: { Cookie: cookieB } })).status, 404);

    // Accounting overview reflects ONLY that tenant's sales
    const ovA = await fetch(`${baseUrl}/api/accounting/overview?from=2026-12-01&to=2026-12-31`, {
      headers: { Cookie: cookieA },
    });
    assert.equal(ovA.status, 200);
    const ovAJson = (await ovA.json()) as { kpis: { net_sales: number } };
    assert.equal(ovAJson.kpis.net_sales, 1050);

    const ovB = await fetch(`${baseUrl}/api/accounting/overview?from=2026-12-01&to=2026-12-31`, {
      headers: { Cookie: cookieB },
    });
    assert.equal(ovB.status, 200);
    const ovBJson = (await ovB.json()) as { kpis: { net_sales: number } };
    assert.equal(ovBJson.kpis.net_sales, 2100);

    // 5. Platform Super Admin access control & suspend tenant toggle
    const superCookie = `${AUTH_COOKIE_NAME}=${signAuthToken({
      sub: 'super-admin-1',
      role: Role.SUPER_ADMIN,
      tv: 0,
      tid: null,
    })}`;
    assert.equal((await fetch(`${baseUrl}/api/platform/tenants`, { headers: { Cookie: cookieA } })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/platform/tenants`, { headers: { Cookie: superCookie } })).status, 200);

    const suspendRes = await fetch(`${baseUrl}/api/platform/tenants/${tenantB}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: superCookie },
      body: JSON.stringify({ status: TenantStatus.SUSPENDED }),
    });
    assert.equal(suspendRes.status, 200);
    const betaUser = users.find((u) => u.tenant_id === tenantB);
    if (betaUser) invalidateAuthUserCache(String(betaUser.id));

    const suspendedB = await fetch(`${baseUrl}/api/parties`, { headers: { Cookie: cookieB } });
    assert.equal(suspendedB.status, 403);
  });
});
