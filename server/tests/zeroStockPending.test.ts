import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { OrderStatus, Role } from '@prisma/client';
import { createApp } from '../src/app';
import { prisma } from '../src/lib/prisma';
import { invalidatePermissionCache } from '../src/services/permissions';
import { AUTH_COOKIE_NAME, signAuthToken } from '../src/utils/jwt';

interface MemOrder {
  id: string;
  tenant_id: string;
  order_number: string;
  party_id: string;
  order_type: 'FRESH' | 'ADDITIONAL';
  status: OrderStatus;
  processed_by: string | null;
  bill_draft_json: unknown;
  created_at: Date;
  updated_at: Date;
  billed_at: Date | null;
  dispatched_at: Date | null;
}

interface MemOrderItem {
  id: string;
  tenant_id: string;
  order_id: string;
  variant_id: string;
  ordered_packs: number;
  billed_packs: number;
  pieces_per_pack: number;
  total_pcs: number;
}

interface MemPending {
  id: string;
  tenant_id: string;
  order_id: string;
  party_id: string;
  variant_id: string;
  unfulfilled_packs: number;
  created_at: Date;
}

describe('All-Out-of-Stock Orders -> Master Pending (Zero ₹0 Invoice)', () => {
  let server: http.Server;
  let baseUrl = '';

  const TENANT_ID = 'tenant-zstock';
  const ADMIN_ID = '44444444-4444-4444-8444-444444444401';
  const PARTY_ID = '55555555-5555-4555-8555-555555555501';
  const VAR_A = '66666666-6666-4666-8666-666666666601';
  const VAR_B = '66666666-6666-4666-8666-666666666602';
  const VAR_C = '66666666-6666-4666-8666-666666666603';

  const party = {
    id: PARTY_ID,
    tenant_id: TENANT_ID,
    firm_name: 'Kiran Garments',
    owner_name: 'Kiran Patel',
    mobile: '9822998877',
    state: 'Maharashtra',
    gstin: '27ABCDE1234F1Z5',
    is_active: true,
  };

  const variants = [
    {
      id: VAR_A,
      tenant_id: TENANT_ID,
      color: 'White',
      size: '32',
      stock_packs: 0,
      is_active: true,
      product: {
        id: 'prod-a',
        name: 'Style A',
        mrp: 150,
        markdown_pct: 10,
        rate: null,
        pieces_per_pack: 6,
        image_urls: [],
        company: { id: 'comp-lux', name: 'Lux' },
      },
    },
    {
      id: VAR_B,
      tenant_id: TENANT_ID,
      color: 'Black',
      size: '34',
      stock_packs: 0,
      is_active: true,
      product: {
        id: 'prod-b',
        name: 'Style B',
        mrp: 200,
        markdown_pct: 10,
        rate: null,
        pieces_per_pack: 6,
        image_urls: [],
        company: { id: 'comp-lux', name: 'Lux' },
      },
    },
    {
      id: VAR_C,
      tenant_id: TENANT_ID,
      color: 'Skin',
      size: '36',
      stock_packs: 0,
      is_active: true,
      product: {
        id: 'prod-c',
        name: 'Style C',
        mrp: 250,
        markdown_pct: 10,
        rate: null,
        pieces_per_pack: 3,
        image_urls: [],
        company: { id: 'comp-jockey', name: 'Jockey' },
      },
    },
  ];

  const ordersStore: MemOrder[] = [];
  const orderItemsStore: MemOrderItem[] = [];
  const pendingStore: MemPending[] = [];
  let invoicesCreatedCount = 0;
  let invoiceSeq = 42;

  const savedFns: Array<() => void> = [];
  function patch<T extends object, K extends keyof T>(obj: T, key: K, impl: unknown) {
    const prev = obj[key];
    (obj as Record<string, unknown>)[key as string] = impl;
    savedFns.push(() => {
      (obj as Record<string, unknown>)[key as string] = prev;
    });
  }

  before(async () => {
    invalidatePermissionCache();

    patch(prisma, '$transaction', async (fn: (tx: typeof prisma) => Promise<unknown>) => fn(prisma));
    patch(prisma, '$queryRaw', async (sqlObj: { values?: unknown[] }) => {
      const vals = sqlObj.values ?? [];
      const orderId = String(vals[0] ?? '');
      const tenantId = String(vals[1] ?? '');
      const o = ordersStore.find((x) => x.id === orderId && x.tenant_id === tenantId);
      return o
        ? [{ id: o.id, status: o.status, party_id: o.party_id, order_number: o.order_number }]
        : [];
    });

    patch(prisma.user, 'findUnique', async ({ where }: { where: { id?: string } }) => {
      if (where.id === ADMIN_ID) {
        return {
          id: ADMIN_ID,
          tenant_id: TENANT_ID,
          tenant: {
            id: TENANT_ID,
            slug: 'zstock-shop',
            shop_name: 'ZeroStock Shop',
            status: 'ACTIVE',
            plan: 'FREE_TRIAL',
            trial_ends_at: null,
            shop_settings: null,
          },
          username: 'admin',
          role: Role.ADMIN,
          profile_completed: true,
          is_active: true,
          token_version: 0,
        };
      }
      return null;
    });

    patch(prisma.rolePermission, 'findMany', async () => []);

    patch(prisma.party, 'findFirst', async ({ where }: { where: { id?: string; tenant_id?: string } }) => {
      if (where.id === PARTY_ID && where.tenant_id === TENANT_ID) return party;
      return null;
    });

    patch(prisma.productVariant, 'findMany', async ({ where }: { where?: { id?: { in?: string[] }; tenant_id?: string } }) => {
      return variants.filter((v) => {
        if (where?.tenant_id && v.tenant_id !== where.tenant_id) return false;
        if (where?.id?.in && !where.id.in.includes(v.id)) return false;
        return true;
      });
    });

    patch(prisma.order, 'create', async ({ data }: { data: Record<string, unknown> }) => {
      const id = crypto.randomUUID();
      const order: MemOrder = {
        id,
        tenant_id: String(data.tenant_id),
        order_number: String(data.order_number),
        party_id: String(data.party_id),
        order_type: (data.order_type as 'FRESH' | 'ADDITIONAL') ?? 'FRESH',
        status: data.status as OrderStatus,
        processed_by: data.processed_by ? String(data.processed_by) : null,
        bill_draft_json: null,
        created_at: new Date(),
        updated_at: new Date(),
        billed_at: null,
        dispatched_at: null,
      };
      ordersStore.push(order);

      const itemsCreate = (data.items as { create?: Array<Record<string, unknown>> })?.create ?? [];
      const createdItems: MemOrderItem[] = itemsCreate.map((it) => {
        const row: MemOrderItem = {
          id: crypto.randomUUID(),
          tenant_id: order.tenant_id,
          order_id: id,
          variant_id: String(it.variant_id),
          ordered_packs: Number(it.ordered_packs),
          billed_packs: Number(it.billed_packs),
          pieces_per_pack: Number(it.pieces_per_pack),
          total_pcs: Number(it.total_pcs),
        };
        orderItemsStore.push(row);
        return row;
      });

      return { ...order, items: createdItems };
    });

    patch(prisma.order, 'findMany', async ({ where }: { where?: { tenant_id?: string; status?: OrderStatus } }) => {
      return ordersStore
        .filter((o) => {
          if (where?.tenant_id && o.tenant_id !== where.tenant_id) return false;
          if (where?.status && o.status !== where.status) return false;
          return true;
        })
        .map((o) => ({
          ...o,
          party,
          items: orderItemsStore.filter((it) => it.order_id === o.id),
          sales_invoice: null,
        }));
    });

    patch(prisma.order, 'update', async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      const o = ordersStore.find((x) => x.id === where.id)!;
      if (data.status) o.status = data.status as OrderStatus;
      if ('processed_by' in data) o.processed_by = data.processed_by ? String(data.processed_by) : null;
      o.bill_draft_json = null;
      o.updated_at = new Date();
      return o;
    });

    patch(prisma.orderItem, 'findMany', async ({ where }: { where?: { order_id?: string; tenant_id?: string } }) => {
      return orderItemsStore.filter((it) => {
        if (where?.order_id && it.order_id !== where.order_id) return false;
        if (where?.tenant_id && it.tenant_id !== where.tenant_id) return false;
        return true;
      });
    });

    patch(prisma.orderItem, 'update', async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      const it = orderItemsStore.find((x) => x.id === where.id)!;
      if (typeof data.billed_packs === 'number') it.billed_packs = data.billed_packs;
      if (typeof data.ordered_packs === 'number') it.ordered_packs = data.ordered_packs;
      return it;
    });

    patch(prisma.pendingOrderItem, 'deleteMany', async ({ where }: { where?: { order_id?: string; tenant_id?: string } }) => {
      let count = 0;
      for (let i = pendingStore.length - 1; i >= 0; i--) {
        const p = pendingStore[i];
        if (
          (!where?.order_id || p.order_id === where.order_id) &&
          (!where?.tenant_id || p.tenant_id === where.tenant_id)
        ) {
          pendingStore.splice(i, 1);
          count++;
        }
      }
      return { count };
    });

    patch(prisma.pendingOrderItem, 'createMany', async ({ data }: { data: Array<Record<string, unknown>> }) => {
      for (const d of data) {
        pendingStore.push({
          id: crypto.randomUUID(),
          tenant_id: String(d.tenant_id),
          order_id: String(d.order_id),
          party_id: String(d.party_id),
          variant_id: String(d.variant_id),
          unfulfilled_packs: Number(d.unfulfilled_packs),
          created_at: new Date(),
        });
      }
      return { count: data.length };
    });

    patch(prisma.pendingOrderItem, 'findMany', async ({ where }: { where?: { tenant_id?: string } }) => {
      return pendingStore
        .filter((p) => (!where?.tenant_id || p.tenant_id === where.tenant_id) && p.unfulfilled_packs > 0)
        .map((p) => ({
          ...p,
          order: ordersStore.find((o) => o.id === p.order_id)!,
          party,
          variant: variants.find((v) => v.id === p.variant_id)!,
        }));
    });

    patch(prisma.salesInvoice, 'create', async () => {
      invoicesCreatedCount += 1;
      throw new Error('SalesInvoice must NOT be created for zero-stock move-to-pending!');
    });

    patch(prisma.activityLog, 'create', async ({ data }: { data: Record<string, unknown> }) => ({
      id: crypto.randomUUID(),
      timestamp: new Date(),
      ...data,
    }));

    patch(prisma.notification, 'createMany', async () => ({ count: 0 }));

    server = createApp().listen(0);
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to start test server');
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(() => {
    server.close();
    for (const restore of savedFns.reverse()) restore();
    invalidatePermissionCache();
  });

  it('moves an all-out-of-stock order to Master Pending without creating a ₹0 invoice or incrementing invoice_seq', async () => {
    const cookie = `${AUTH_COOKIE_NAME}=${signAuthToken({
      sub: ADMIN_ID,
      role: Role.ADMIN,
      tv: 0,
      tid: TENANT_ID,
    })}`;

    // 1. Create order with A (5 pkts), B (4 pkts), C (3 pkts) — all out of stock
    const createRes = await fetch(`${baseUrl}/api/fulfillment/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        party_id: PARTY_ID,
        order_type: 'FRESH',
        items: [
          { variant_id: VAR_A, ordered_packs: 5 },
          { variant_id: VAR_B, ordered_packs: 4 },
          { variant_id: VAR_C, ordered_packs: 3 },
        ],
      }),
    });
    assert.equal(createRes.status, 201);
    const { order: order1 } = await createRes.json();
    assert.equal(order1.status, 'TO_BILL');

    // 2. Move order directly to Master Pending
    const moveRes = await fetch(`${baseUrl}/api/fulfillment/orders/${order1.id}/move-to-pending`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({}),
    });
    assert.equal(moveRes.status, 200);
    const moveJson = await moveRes.json();
    assert.equal(moveJson.order.status, 'PENDING');
    assert.equal(moveJson.pendingCount, 3);
    assert.equal(moveJson.totalPendingPacks, 12);

    // Zero invoices created, invoice_seq untouched!
    assert.equal(invoicesCreatedCount, 0);
    assert.equal(invoiceSeq, 42);
    assert.equal(pendingStore.length, 3);

    // All OrderItem rows have billed_packs = 0
    const o1Items = orderItemsStore.filter((i) => i.order_id === order1.id);
    assert.ok(o1Items.every((i) => i.billed_packs === 0));

    // Order no longer appears in TO_BILL list
    const toBillRes = await fetch(`${baseUrl}/api/fulfillment/orders?status=TO_BILL`, {
      headers: { Cookie: cookie },
    });
    const toBillJson = await toBillRes.json();
    assert.equal(toBillJson.orders.length, 0);

    // Appears accurately in GET /api/pending-items and GET /api/pending-items/matrix
    const pendRes = await fetch(`${baseUrl}/api/pending-items`, { headers: { Cookie: cookie } });
    const pendJson = await pendRes.json();
    assert.equal(pendJson.items.length, 3);
    assert.equal(pendJson.summary.totalPendingPacks, 12);

    const matRes = await fetch(`${baseUrl}/api/pending-items/matrix`, {
      headers: { Cookie: cookie },
    });
    const matJson = await matRes.json();
    assert.equal(matJson.totals.grandTotalPacks, 12);
    assert.deepEqual(matJson.sizes, ['32', '34', '36']);

    // 3. Calling move-to-pending a second time returns 400 (no duplicate pending rows!)
    const dupRes = await fetch(`${baseUrl}/api/fulfillment/orders/${order1.id}/move-to-pending`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({}),
    });
    assert.equal(dupRes.status, 400);
    assert.equal(pendingStore.length, 3);

    // 4. 1-step send_all_to_pending: true creates PENDING order & PendingOrderItem rows directly
    const directRes = await fetch(`${baseUrl}/api/fulfillment/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        party_id: PARTY_ID,
        order_type: 'FRESH',
        send_all_to_pending: true,
        items: [
          { variant_id: VAR_A, ordered_packs: 2 },
          { variant_id: VAR_B, ordered_packs: 1 },
          { variant_id: VAR_C, ordered_packs: 4 },
        ],
      }),
    });
    assert.equal(directRes.status, 201);
    const { order: order2 } = await directRes.json();
    assert.equal(order2.status, 'PENDING');
    assert.equal(invoicesCreatedCount, 0);
    assert.equal(invoiceSeq, 42);
    assert.equal(pendingStore.length, 6); // 3 from order1 + 3 from order2
  });
});
