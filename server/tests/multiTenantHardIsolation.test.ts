import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { Prisma, Role, TaxType } from '@prisma/client';
import { createApp } from '../src/app';
import { createTenantIsolatedPrisma, prisma } from '../src/lib/prisma';
import { runAsSystem, runWithTenant } from '../src/lib/tenantContext';
import { invalidateAuthUserCache } from '../src/middleware/auth';
import { invalidatePermissionCache } from '../src/services/permissions';
import { AUTH_COOKIE_NAME, signAuthToken } from '../src/utils/jwt';

describe('Defense-in-Depth Multi-Tenant Isolation (AsyncLocalStorage + Prisma $extends + API)', () => {
  let server: http.Server;
  let baseUrl = '';

  const TENANT_A = 'tenant-iso-alpha';
  const TENANT_B = 'tenant-iso-beta';
  const ADMIN_A = '11111111-1111-4111-8111-1111111111a1';
  const ADMIN_B = '22222222-2222-4222-8222-2222222222b2';

  const PARTY_A = 'aaaa1111-1111-4111-8111-111111111111';
  const SUPPLIER_A = 'aaaa2222-2222-4222-8222-222222222222';
  const BANK_A = 'aaaa3333-3333-4333-8333-333333333333';
  const PURCHASE_A = 'aaaa4444-4444-4444-8444-444444444444';
  const ORDER_A = 'aaaa5555-5555-4555-8555-555555555555';
  const INVOICE_A = 'aaaa6666-6666-4666-8666-666666666666';
  const PAYMENT_A = 'aaaa7777-7777-4777-8777-777777777777';
  const EXPENSE_A = 'aaaa8888-8888-4888-8888-888888888888';
  const PENDING_A = 'aaaa9999-9999-4999-8999-999999999999';

  const tokenA = signAuthToken({ sub: ADMIN_A, role: Role.ADMIN, tv: 1, tid: TENANT_A });
  const tokenB = signAuthToken({ sub: ADMIN_B, role: Role.ADMIN, tv: 1, tid: TENANT_B });

  const toDec = (n: number) => new Prisma.Decimal(Number(n).toFixed(2));

  // In-memory multi-tenant rows owned STRICTLY by TENANT_A
  const store: Record<string, Array<Record<string, unknown>>> = {
    Party: [
      {
        id: PARTY_A,
        tenant_id: TENANT_A,
        firm_name: 'Alpha Secret Retailer',
        owner_name: 'A Owner',
        city: 'Pune',
        state: 'Maharashtra',
        mobile: '9822000001',
        gstin: '27ALPHA1234F1Z5',
        bill_address: 'Alpha St',
        ship_address: 'Alpha St',
        opening_balance: toDec(5000),
        opening_balance_type: 'DR',
        credit_days: 30,
        is_active: true,
        created_at: new Date('2026-12-01T00:00:00Z'),
        updated_at: new Date('2026-12-01T00:00:00Z'),
      },
    ],
    Supplier: [
      {
        id: SUPPLIER_A,
        tenant_id: TENANT_A,
        firm_name: 'Alpha Secret Mill',
        contact_person: 'Mill Boss',
        city: 'Surat',
        state: 'Gujarat',
        mobile: '9825000001',
        gstin: '24ALPHA1234F1Z5',
        address: 'Ring Rd',
        opening_balance: toDec(2000),
        opening_balance_type: 'CR',
        credit_days: 30,
        is_active: true,
        created_at: new Date('2026-12-01T00:00:00Z'),
        updated_at: new Date('2026-12-01T00:00:00Z'),
      },
    ],
    BankAccount: [
      {
        id: BANK_A,
        tenant_id: TENANT_A,
        bank_name: 'Alpha HDFC',
        account_holder_name: 'Alpha',
        account_number: '50200000004512',
        ifsc_code: 'HDFC0004512',
        branch_name: 'Alpha Br',
        account_type: 'CURRENT',
        opening_balance: toDec(100000),
        is_default: true,
        is_active: true,
        created_at: new Date('2026-12-01T00:00:00Z'),
        updated_at: new Date('2026-12-01T00:00:00Z'),
      },
    ],
    PurchaseInvoice: [
      {
        id: PURCHASE_A,
        tenant_id: TENANT_A,
        supplier_id: SUPPLIER_A,
        supplier_name: 'Alpha Secret Mill',
        supplier_gstin: '24ALPHA1234F1Z5',
        supplier_state: 'Gujarat',
        invoice_no: 'ALPHA-PUR-1',
        invoice_date: new Date('2026-12-02T06:00:00Z'),
        due_date: new Date('2027-01-01T06:00:00Z'),
        tax_type: TaxType.IGST,
        subtotal: toDec(30000),
        discount_total: toDec(0),
        charges_total: toDec(0),
        cgst_amount: toDec(0),
        sgst_amount: toDec(0),
        igst_amount: toDec(1500),
        round_off: toDec(0),
        grand_total: toDec(31500),
        itc_eligible: true,
        status: 'POSTED',
        items: [],
        payments: [],
        supplier: { id: SUPPLIER_A, firm_name: 'Alpha Secret Mill', mobile: '9825000001' },
      },
    ],
    Order: [
      {
        id: ORDER_A,
        tenant_id: TENANT_A,
        order_number: 'ORD-ALPHA-1',
        party_id: PARTY_A,
        status: 'BILLED',
        order_type: 'FRESH',
        created_at: new Date('2026-12-03T06:00:00Z'),
        party: { id: PARTY_A, firm_name: 'Alpha Secret Retailer', city: 'Pune', state: 'Maharashtra', gstin: '27ALPHA1234F1Z5' },
        items: [],
        dispatches: [],
      },
    ],
    SalesInvoice: [
      {
        id: INVOICE_A,
        tenant_id: TENANT_A,
        order_id: ORDER_A,
        invoice_no: 'INV-ALPHA-1',
        tax_type: TaxType.CGST_SGST,
        subtotal: toDec(50000),
        discount_total: toDec(0),
        charges_total: toDec(0),
        cgst_amount: toDec(1250),
        sgst_amount: toDec(1250),
        igst_amount: toDec(0),
        round_off: toDec(0),
        grand_total: toDec(52500),
        created_at: new Date('2026-12-03T06:00:00Z'),
        order: {
          id: ORDER_A,
          order_number: 'ORD-ALPHA-1',
          party_id: PARTY_A,
          order_type: 'FRESH',
          status: 'BILLED',
          party: {
            id: PARTY_A,
            firm_name: 'Alpha Secret Retailer',
            city: 'Pune',
            state: 'Maharashtra',
            gstin: '27ALPHA1234F1Z5',
            bill_address: 'Alpha St',
            ship_address: 'Alpha St',
          },
          dispatches: [],
        },
        items: [],
        payments: [],
      },
    ],
    Payment: [
      {
        id: PAYMENT_A,
        tenant_id: TENANT_A,
        receipt_no: 'RCPT-0001',
        party_id: PARTY_A,
        invoice_id: INVOICE_A,
        bank_account_id: BANK_A,
        amount: toDec(25000),
        unallocated_amount: toDec(0),
        mode: 'UPI',
        reference: 'ALPHA-UTR',
        notes: 'Secret payment',
        paid_at: new Date('2026-12-04T06:00:00Z'),
        created_by: ADMIN_A,
        created_at: new Date('2026-12-04T06:00:00Z'),
        party: { id: PARTY_A, firm_name: 'Alpha Secret Retailer', mobile: '9822000001' },
        invoice: { id: INVOICE_A, invoice_no: 'INV-ALPHA-1' },
        bank_account: { id: BANK_A, bank_name: 'Alpha HDFC', account_number: '50200000004512', branch_name: 'Alpha Br', ifsc_code: 'HDFC0004512' },
        allocations: [],
        creator: { username: 'admin_a', worker_profile: { full_name: 'Admin A' } },
      },
    ],
    ExpenseVoucher: [
      {
        id: EXPENSE_A,
        tenant_id: TENANT_A,
        voucher_no: 'EXP-ALPHA-1',
        expense_date: new Date('2026-12-05T06:00:00Z'),
        category: 'ELECTRICITY',
        vendor_name: 'MSEDCL',
        payment_mode: 'BANK',
        bank_account_id: BANK_A,
        bank_account: { id: BANK_A, bank_name: 'Alpha HDFC', account_number: '50200000004512', branch_name: 'Alpha Br', ifsc_code: 'HDFC0004512' },
        taxable_amount: toDec(3000),
        gst_pct: toDec(0),
        cgst_amount: toDec(0),
        sgst_amount: toDec(0),
        igst_amount: toDec(0),
        total_amount: toDec(3000),
        itc_eligible: false,
        notes: 'Alpha light bill',
        created_at: new Date('2026-12-05T06:00:00Z'),
      },
    ],
    PendingOrderItem: [
      {
        id: PENDING_A,
        tenant_id: TENANT_A,
        order_id: ORDER_A,
        party_id: PARTY_A,
        variant_id: 'var-alpha-1',
        unfulfilled_packs: 5,
        created_at: new Date('2026-12-03T06:00:00Z'),
        party: { id: PARTY_A, firm_name: 'Alpha Secret Retailer', owner_name: 'A Owner' },
        order: { id: ORDER_A, order_number: 'ORD-ALPHA-1', order_type: 'FRESH', created_at: new Date('2026-12-03T06:00:00Z') },
        variant: {
          id: 'var-alpha-1',
          color: 'White',
          size: 'L',
          stock_packs: 0,
          product: { id: 'prod-a', name: 'Alpha Shirt', pieces_per_pack: 6, company: { id: 'co-a', name: 'Alpha Brand' } },
        },
      },
    ],
    ShopSettings: [
      {
        id: 'settings-a',
        tenant_id: TENANT_A,
        firm_name: 'Alpha Wholesale',
        address: 'Alpha Market',
        state: 'Maharashtra',
        gstin: '27ALPHA9999F1Z5',
        opening_cash_balance: toDec(10000),
        opening_bank_balance: toDec(0),
        accounting_config_json: null,
      },
      {
        id: 'settings-b',
        tenant_id: TENANT_B,
        firm_name: 'Beta Wholesale',
        address: 'Beta Market',
        state: 'Gujarat',
        gstin: '24BETA9999F1Z5',
        opening_cash_balance: toDec(0),
        opening_bank_balance: toDec(0),
        accounting_config_json: null,
      },
    ],
  };

  const matchWhere = (row: Record<string, unknown>, where: Record<string, unknown> | undefined): boolean => {
    if (!where) return true;
    for (const [k, v] of Object.entries(where)) {
      if (v === undefined) continue;
      if (k === 'AND' && Array.isArray(v)) {
        if (!v.every((sub) => matchWhere(row, sub as Record<string, unknown>))) return false;
        continue;
      }
      if (k === 'OR' && Array.isArray(v)) {
        if (!v.some((sub) => matchWhere(row, sub as Record<string, unknown>))) return false;
        continue;
      }
      if (k === 'tenant_id' && row.tenant_id !== v) return false;
      if (k === 'id') {
        if (typeof v === 'string' && row.id !== v) return false;
        if (v && typeof v === 'object' && Array.isArray((v as { in?: unknown[] }).in)) {
          if (!(v as { in: unknown[] }).in.includes(row.id)) return false;
        }
      }
    }
    return true;
  };

  const originals: Array<{ obj: Record<string, unknown>; key: string; orig: unknown }> = [];
  const patchPrisma = (modelKey: string, delegate: Record<string, unknown>) => {
    const model = (prisma as unknown as Record<string, Record<string, unknown>>)[modelKey];
    for (const [k, fn] of Object.entries(delegate)) {
      originals.push({ obj: model, key: k, orig: model[k] });
      model[k] = fn;
    }
  };

  // Dedicated fake base client wrapped with the REAL createTenantIsolatedPrisma($extends) logic
  // so we verify AsyncLocalStorage injection, findUnique tenant checks, and fail-closed errors 100% offline!
  let isolatedFakePrisma: ReturnType<typeof createTenantIsolatedPrisma>;

  before(async () => {
    invalidateAuthUserCache();
    invalidatePermissionCache();

    const makeFakeClient = () => ({
      $extends(ext: {
        query: {
          $allModels: {
            $allOperations: (ctx: {
              model: string;
              operation: string;
              args: Record<string, unknown>;
              query: (a: Record<string, unknown>) => Promise<unknown>;
            }) => Promise<unknown>;
          };
        };
      }) {
        const hook = ext.query.$allModels.$allOperations;
        const makeModelProxy = (modelName: string, storeName: string) => {
          const rows = () => store[storeName] ?? [];
          const runOp = (operation: string, args: Record<string, unknown> = {}) =>
            hook({
              model: modelName,
              operation,
              args,
              query: async (nextArgs) => {
                const where = nextArgs?.where as Record<string, unknown> | undefined;
                if (operation === 'findMany') return rows().filter((r) => matchWhere(r, where));
                if (operation === 'findFirst' || operation === 'findUnique') {
                  return rows().find((r) => matchWhere(r, where)) ?? null;
                }
                return null;
              },
            });
          return {
            findMany: (args?: Record<string, unknown>) => runOp('findMany', args),
            findFirst: (args?: Record<string, unknown>) => runOp('findFirst', args),
            findUnique: (args?: Record<string, unknown>) => runOp('findUnique', args),
          };
        };
        return {
          party: makeModelProxy('Party', 'Party'),
        };
      },
    });
    isolatedFakePrisma = createTenantIsolatedPrisma(makeFakeClient() as unknown as typeof prisma);

    // Patch prisma delegates for full Express HTTP endpoint isolation tests offline
    patchPrisma('user', {
      findUnique: async ({ where }: { where: { id?: string } }) => {
        if (where.id === ADMIN_A) {
          return {
            id: ADMIN_A,
            tenant_id: TENANT_A,
            username: 'admin_a',
            role: Role.ADMIN,
            mobile: '9822000001',
            profile_completed: true,
            is_active: true,
            token_version: 1,
            tenant: { status: 'ACTIVE' },
          };
        }
        if (where.id === ADMIN_B) {
          return {
            id: ADMIN_B,
            tenant_id: TENANT_B,
            username: 'admin_b',
            role: Role.ADMIN,
            mobile: '9822000002',
            profile_completed: true,
            is_active: true,
            token_version: 1,
            tenant: { status: 'ACTIVE' },
          };
        }
        return null;
      },
    });

    const wireStore = (modelKey: string, storeName: string) => {
      const rows = () => store[storeName] ?? [];
      patchPrisma(modelKey, {
        findMany: async ({ where }: { where?: Record<string, unknown> } = {}) =>
          rows().filter((r) => matchWhere(r, where)),
        findFirst: async ({ where }: { where?: Record<string, unknown> } = {}) =>
          rows().find((r) => matchWhere(r, where)) ?? null,
        findUnique: async ({ where }: { where?: Record<string, unknown> } = {}) =>
          rows().find((r) => matchWhere(r, where)) ?? null,
        count: async ({ where }: { where?: Record<string, unknown> } = {}) =>
          rows().filter((r) => matchWhere(r, where)).length,
        aggregate: async () => ({
          _sum: { amount: toDec(0), total_amount: toDec(0), grand_total: toDec(0) },
        }),
        groupBy: async () => [],
        update: async ({ where }: { where?: Record<string, unknown> }) => {
          const hit = rows().find((r) => matchWhere(r, where));
          if (!hit) throw new Error('Record not found');
          return hit;
        },
        updateMany: async ({ where }: { where?: Record<string, unknown> }) => ({
          count: rows().filter((r) => matchWhere(r, where)).length,
        }),
        delete: async ({ where }: { where?: Record<string, unknown> }) => {
          const hit = rows().find((r) => matchWhere(r, where));
          if (!hit) throw new Error('Record not found');
          return hit;
        },
        deleteMany: async ({ where }: { where?: Record<string, unknown> }) => ({
          count: rows().filter((r) => matchWhere(r, where)).length,
        }),
      });
    };

    wireStore('party', 'Party');
    wireStore('supplier', 'Supplier');
    wireStore('bankAccount', 'BankAccount');
    wireStore('purchaseInvoice', 'PurchaseInvoice');
    wireStore('purchaseInvoiceItem', 'PurchaseInvoiceItem');
    wireStore('order', 'Order');
    wireStore('salesInvoice', 'SalesInvoice');
    wireStore('salesInvoiceItem', 'SalesInvoiceItem');
    wireStore('payment', 'Payment');
    wireStore('paymentAllocation', 'PaymentAllocation');
    wireStore('creditNote', 'CreditNote');
    wireStore('creditNoteItem', 'CreditNoteItem');
    wireStore('debitNote', 'DebitNote');
    wireStore('debitNoteItem', 'DebitNoteItem');
    wireStore('expenseVoucher', 'ExpenseVoucher');
    wireStore('supplierPayment', 'SupplierPayment');
    wireStore('pendingOrderItem', 'PendingOrderItem');
    wireStore('productVariant', 'ProductVariant');
    wireStore('rolePermission', 'RolePermission');
    wireStore('shopSettings', 'ShopSettings');

    const txOrig = (prisma as unknown as Record<string, unknown>).$transaction;
    originals.push({ obj: prisma as unknown as Record<string, unknown>, key: '$transaction', orig: txOrig });
    (prisma as unknown as Record<string, unknown>).$transaction = async (
      arg: ((tx: unknown) => Promise<unknown>) | Promise<unknown>[]
    ) => (typeof arg === 'function' ? arg(prisma) : Promise.all(arg));

    const app = createApp();
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const addr = server.address();
    assert(addr && typeof addr === 'object');
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const o of originals) o.obj[o.key] = o.orig;
  });

  const api = (path: string, token: string, init: RequestInit = {}) =>
    fetch(`${baseUrl}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${AUTH_COOKIE_NAME}=${token}`,
        ...(init.headers || {}),
      },
    });

  it('FAILS CLOSED when a tenant-scoped Prisma query runs outside tenantContext and runAsSystem', async () => {
    await assert.rejects(
      async () => isolatedFakePrisma.party.findMany(),
      /Tenant context required for model Party/i
    );
  });

  it('auto-injects tenant_id via AsyncLocalStorage even when a service omits where.tenant_id', async () => {
    // Inside Tenant B context, even an unscoped findMany() sees 0 of Tenant A's rows!
    const betaParties = await runWithTenant(TENANT_B, async () => await isolatedFakePrisma.party.findMany());
    assert.equal(betaParties.length, 0);

    // Inside Tenant A context, Tenant A sees its own row!
    const alphaParties = await runWithTenant(TENANT_A, async () => await isolatedFakePrisma.party.findMany());
    assert.equal(alphaParties.length, 1);

    // findUnique by Tenant A's ID inside Tenant B context returns null!
    const crossRead = await runWithTenant(TENANT_B, async () =>
      await isolatedFakePrisma.party.findUnique({ where: { id: PARTY_A } })
    );
    assert.equal(crossRead, null);

    // Explicit runAsSystem bypasses guard for platform/auth operations
    const sysParties = await runAsSystem(async () => await isolatedFakePrisma.party.findMany());
    assert.equal(sysParties.length, 1);

    // Outside any context, even fake wrapped client fails closed!
    await assert.rejects(
      async () => isolatedFakePrisma.party.findMany(),
      /Tenant context required for model Party/i
    );
  });

  it('sets strict no-store Cache-Control headers on authenticated /api responses', async () => {
    const res = await api('/api/bank-accounts', tokenB);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('cache-control') ?? '', /no-store/i);
    assert.match(res.headers.get('pragma') ?? '', /no-cache/i);
  });

  it('returns 0 records and ₹0.00 totals for Wholesaler B across ALL operational & accounting endpoints', async () => {
    const listChecks: Array<{ path: string; check: (json: Record<string, unknown>) => void }> = [
      { path: '/api/parties', check: (j) => assert.equal((j.parties as unknown[]).length, 0) },
      { path: '/api/suppliers', check: (j) => assert.equal((j.suppliers as unknown[]).length, 0) },
      { path: '/api/purchases', check: (j) => assert.equal((j.purchases as unknown[]).length, 0) },
      { path: '/api/payments', check: (j) => assert.equal((j.payments as unknown[]).length, 0) },
      {
        path: '/api/payments/party-summaries',
        check: (j) => {
          assert.equal((j.parties as unknown[]).length, 0);
          assert.equal((j.kpis as { total_receivable: number }).total_receivable, 0);
        },
      },
      { path: '/api/expenses', check: (j) => assert.equal((j.expenses as unknown[]).length, 0) },
      { path: '/api/bank-accounts', check: (j) => assert.equal((j.bank_accounts as unknown[]).length, 0) },
      { path: '/api/pending-items', check: (j) => assert.equal((j.groups as unknown[] | undefined)?.length ?? 0, 0) },
      { path: '/api/fulfillment/orders', check: (j) => assert.equal((j.orders as unknown[]).length, 0) },
      { path: '/api/invoices', check: (j) => assert.equal((j.invoices as unknown[]).length, 0) },
    ];

    for (const { path, check } of listChecks) {
      const res = await api(path, tokenB);
      assert.equal(res.status, 200, `Expected 200 for ${path}, got ${res.status}`);
      const json = (await res.json()) as Record<string, unknown>;
      check(json);
    }

    // Accounting previews MUST return 0 rows and ₹0.00 totals for Wholesaler B
    for (const key of ['party-ledger', 'sales-vouchers', 'trial-balance', 'trading-pl', 'balance-sheet']) {
      const res = await api(`/api/accounting/preview/${key}?from=2026-12-01&to=2026-12-31`, tokenB);
      assert.equal(res.status, 200, `Expected 200 for preview/${key}`);
      const json = (await res.json()) as {
        rows: unknown[];
        tallyStatement?: {
          totals?: { closingDr: number; closingCr: number };
          trading?: { leftTotal: number; rightTotal: number };
          totalAssets?: number;
        } | null;
      };
      if (key === 'party-ledger' || key === 'sales-vouchers') {
        assert.equal(json.rows.length, 0, `${key} must be empty for Wholesaler B`);
      } else if (key === 'trial-balance') {
        assert.equal(json.tallyStatement?.totals?.closingDr, 0);
        assert.equal(json.tallyStatement?.totals?.closingCr, 0);
      } else if (key === 'trading-pl') {
        assert.equal(json.tallyStatement?.trading?.leftTotal, 0);
        assert.equal(json.tallyStatement?.trading?.rightTotal, 0);
      } else if (key === 'balance-sheet') {
        assert.equal(json.tallyStatement?.totalAssets, 0);
      }
    }
  });

  it('blocks Wholesaler B (404/403) from reading, updating, or deleting Wholesaler A record IDs directly', async () => {
    const forbiddenAttempts: Array<{ method: string; path: string; body?: object }> = [
      { method: 'PATCH', path: `/api/parties/${PARTY_A}`, body: { firm_name: 'Hacked' } },
      { method: 'PATCH', path: `/api/suppliers/${SUPPLIER_A}`, body: { firm_name: 'Hacked' } },
      { method: 'PATCH', path: `/api/bank-accounts/${BANK_A}`, body: { bank_name: 'Hacked' } },
      { method: 'DELETE', path: `/api/bank-accounts/${BANK_A}` },
      { method: 'GET', path: `/api/purchases/${PURCHASE_A}` },
      { method: 'GET', path: `/api/invoices/${INVOICE_A}/payments` },
      { method: 'DELETE', path: `/api/payments/${PAYMENT_A}` },
      { method: 'DELETE', path: `/api/expenses/${EXPENSE_A}` },
      { method: 'GET', path: `/api/fulfillment/orders/${ORDER_A}` },
    ];

    for (const attempt of forbiddenAttempts) {
      const res = await api(attempt.path, tokenB, {
        method: attempt.method,
        ...(attempt.body ? { body: JSON.stringify(attempt.body) } : {}),
      });
      assert.ok(
        res.status === 404 || res.status === 403,
        `Expected 404/403 for B ${attempt.method} ${attempt.path}, got ${res.status}`
      );
    }
  });
});
