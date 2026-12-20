import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { OrderStatus, OrderType, Role } from '@prisma/client';
import { createApp } from '../src/app';
import { prisma } from '../src/lib/prisma';
import { UPLOADS_ROOT } from '../src/services/storageService';
import { AUTH_COOKIE_NAME, signAuthToken } from '../src/utils/jwt';

describe('Module 8: E2E Security, Atomic Concurrency & Hardening QA', () => {
  let server: http.Server;
  let baseUrl = '';

  const mockUsers = new Map<string, Record<string, unknown>>();
  const stockState = new Map<string, number>([['var-shared', 10]]);

  const sharedVariantMeta = {
    id: 'var-shared',
    color: 'WHITE',
    size: '36/XL',
    product: {
      id: 'prod-1',
      name: 'AARINA(C-CUP)',
      hsn_code: '6212',
      pieces_per_pack: 6,
      mrp: 210,
      markdown_pct: 25,
      image_urls: ['/uploads/products/aarina-1.jpg'],
      company: { id: 'comp-1', name: 'AARINA' },
    },
  };

  const shopSettings = {
    id: 'settings-1',
    tenant_id: 'tenant-1',
    firm_name: 'Shree Laxmi Garments',
    logo_url: null,
    address: 'Market Yard, Pune',
    state: 'Maharashtra',
    gstin: '27ABCDE1234F1Z5',
    email: null,
    mobile: null,
    payment_qr_url: null,
    invoice_seq: 501,
    invoice_fy: '26-27',
    terms_of_payment: 'Immediate / UPI',
  };

  const mockParty = {
    id: 'party-1',
    tenant_id: 'tenant-1',
    firm_name: 'Patil Garments',
    owner_name: 'Rajesh Patil',
    gstin: '27ABCDE1234F1Z5',
    mobile: '9822012345',
    email: 'patil@example.com',
    bill_address: 'Pune',
    ship_address: 'Pune',
    state: 'Maharashtra',
    shop_id_opt: null,
    is_active: true,
  };

  interface MockOrder {
    id: string;
    order_number: string;
    party_id: string;
    order_type: OrderType;
    status: OrderStatus;
    items: Array<{
      id: string;
      order_id: string;
      variant_id: string;
      ordered_packs: number;
      billed_packs: number;
      pieces_per_pack: number;
      total_pcs: number;
      mrp_snapshot: number;
      markdown_pct: number;
    }>;
  }

  const mockOrders: MockOrder[] = [
    {
      id: 'ord-race-bill',
      order_number: 'ORD-RACE-BILL',
      party_id: 'party-1',
      order_type: OrderType.FRESH,
      status: OrderStatus.TO_BILL,
      items: [
        {
          id: 'oi-r1',
          order_id: 'ord-race-bill',
          variant_id: 'var-shared',
          ordered_packs: 2,
          billed_packs: 2,
          pieces_per_pack: 6,
          total_pcs: 12,
          mrp_snapshot: 210,
          markdown_pct: 25,
        },
      ],
    },
    {
      id: 'ord-share-1',
      order_number: 'ORD-SHARE-1',
      party_id: 'party-1',
      order_type: OrderType.FRESH,
      status: OrderStatus.TO_BILL,
      items: [
        {
          id: 'oi-s1',
          order_id: 'ord-share-1',
          variant_id: 'var-shared',
          ordered_packs: 6,
          billed_packs: 6,
          pieces_per_pack: 6,
          total_pcs: 36,
          mrp_snapshot: 210,
          markdown_pct: 25,
        },
      ],
    },
    {
      id: 'ord-share-2',
      order_number: 'ORD-SHARE-2',
      party_id: 'party-1',
      order_type: OrderType.FRESH,
      status: OrderStatus.TO_BILL,
      items: [
        {
          id: 'oi-s2',
          order_id: 'ord-share-2',
          variant_id: 'var-shared',
          ordered_packs: 6,
          billed_packs: 6,
          pieces_per_pack: 6,
          total_pcs: 36,
          mrp_snapshot: 210,
          markdown_pct: 25,
        },
      ],
    },
  ];

  const uploadedAssets = new Map<
    string,
    { id: string; folder: string; filename: string; mime_type: string; bytes: Buffer }
  >();
  let txChain: Promise<unknown> = Promise.resolve();

  const orig = {
    userFindUnique: prisma.user.findUnique,
    userFindMany: prisma.user.findMany,
    partyFindUnique: prisma.party.findUnique,
    variantFindMany: prisma.productVariant.findMany,
    variantUpdate: prisma.productVariant.update,
    orderUpdate: prisma.order.update,
    orderFindUnique: prisma.order.findUnique,
    shopFindUnique: prisma.shopSettings.findUnique,
    invoiceItemCreateMany: prisma.salesInvoiceItem.createMany,
    orderItemFindMany: prisma.orderItem.findMany,
    orderItemDeleteMany: prisma.orderItem.deleteMany,
    orderItemCreate: prisma.orderItem.create,
    orderItemCreateMany: prisma.orderItem.createMany,
    pendingDeleteMany: prisma.pendingOrderItem.deleteMany,
    pendingCreateMany: prisma.pendingOrderItem.createMany,
    shopUpdate: prisma.shopSettings.update,
    salesFindUnique: prisma.salesInvoice.findUnique,
    salesCreate: prisma.salesInvoice.create,
    notifCount: prisma.notification.count,
    notifCreateMany: prisma.notification.createMany,
    notifUpdateMany: prisma.notification.updateMany,
    activityCreate: prisma.activityLog.create,
    assetUpsert: prisma.uploadedAsset.upsert,
    assetFindUnique: prisma.uploadedAsset.findUnique,
    assetDeleteMany: prisma.uploadedAsset.deleteMany,
    queryRaw: prisma.$queryRaw,
    executeRaw: prisma.$executeRaw,
    transaction: prisma.$transaction,
  };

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
      mobile: null,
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
    (prisma.user as unknown as Record<string, unknown>).findMany = async () =>
      Array.from(mockUsers.values());
    (prisma.party as unknown as Record<string, unknown>).findUnique = async () => mockParty;
    (prisma.party as unknown as Record<string, unknown>).findFirst = async () => mockParty;
    (prisma.productVariant as unknown as Record<string, unknown>).findMany = async () => [
      { ...sharedVariantMeta, stock_packs: stockState.get('var-shared') ?? 0 },
    ];
    (prisma.productVariant as unknown as Record<string, unknown>).update = async (args: {
      where: { id: string };
      data: { stock_packs: { decrement: number } };
    }) => {
      const next = (stockState.get(args.where.id) ?? 0) - args.data.stock_packs.decrement;
      stockState.set(args.where.id, next);
      return { id: args.where.id, stock_packs: next };
    };
    (prisma.order as unknown as Record<string, unknown>).update = async (args: {
      where: { id: string };
      data: Record<string, unknown>;
    }) => {
      const o = mockOrders.find((x) => x.id === args.where.id)!;
      Object.assign(o, args.data);
      return o;
    };
    (prisma.orderItem as unknown as Record<string, unknown>).findMany = async (args: {
      where: { order_id: string };
    }) => {
      const o = mockOrders.find((x) => x.id === args.where.order_id)!;
      return o.items.map((it) => ({
        ...it,
        variant: { ...sharedVariantMeta, is_active: true, stock_packs: stockState.get('var-shared') ?? 0 },
      }));
    };
    (prisma.orderItem as unknown as Record<string, unknown>).deleteMany = async () => ({ count: 1 });
    const findOrderFn = async (args: {
      where: { id?: string };
    }) => {
      const o = mockOrders.find((x) => x.id === args.where?.id);
      return o ? { ...o, no_of_parcels: null, transport_name: null, bill_draft_json: null } : null;
    };
    (prisma.order as unknown as Record<string, unknown>).findUnique = findOrderFn;
    (prisma.order as unknown as Record<string, unknown>).findFirst = findOrderFn;
    (prisma.shopSettings as unknown as Record<string, unknown>).findUnique = async () => shopSettings;
    (prisma.salesInvoiceItem as unknown as Record<string, unknown>).createMany = async (args: {
      data: unknown[];
    }) => ({ count: args.data.length });
    (prisma.orderItem as unknown as Record<string, unknown>).create = async (args: {
      data: Record<string, unknown>;
    }) => ({ id: String(args.data.id ?? `oi-${Date.now()}`), ...args.data });
    (prisma.orderItem as unknown as Record<string, unknown>).createMany = async (args: {
      data: unknown[];
    }) => ({ count: args.data.length });
    (prisma.pendingOrderItem as unknown as Record<string, unknown>).deleteMany = async () => ({
      count: 0,
    });
    (prisma.pendingOrderItem as unknown as Record<string, unknown>).createMany = async (args: {
      data: unknown[];
    }) => ({ count: args.data.length });
    (prisma.shopSettings as unknown as Record<string, unknown>).update = async () => {
      shopSettings.invoice_seq += 1;
      return shopSettings;
    };
    (prisma.salesInvoice as unknown as Record<string, unknown>).findUnique = async () => null;
    (prisma.salesInvoice as unknown as Record<string, unknown>).findFirst = async () => null;
    (prisma.salesInvoice as unknown as Record<string, unknown>).create = async (args: {
      data: Record<string, unknown>;
    }) => ({ id: `inv-${Date.now()}`, ...args.data });
    (prisma.notification as unknown as Record<string, unknown>).count = async () => 0;
    (prisma.notification as unknown as Record<string, unknown>).createMany = async () => ({
      count: 0,
    });
    (prisma.notification as unknown as Record<string, unknown>).updateMany = async () => ({
      count: 0,
    });
    (prisma.activityLog as unknown as Record<string, unknown>).create = async () => ({
      id: 'log-qa',
      timestamp: new Date(),
    });
    (prisma.uploadedAsset as unknown as Record<string, unknown>).upsert = async (args: {
      where: {
        tenant_id_folder_filename?: { tenant_id: string; folder: string; filename: string };
        folder_filename?: { folder: string; filename: string };
      };
      create: { folder: string; filename: string; mime_type: string; bytes: Buffer };
      update: { mime_type: string; bytes: Buffer };
    }) => {
      const wk = args.where.tenant_id_folder_filename ?? args.where.folder_filename!;
      const key = `${wk.folder}/${wk.filename}`;
      const row = { id: key, ...args.create };
      uploadedAssets.set(key, row);
      return row;
    };
    const findAssetFn = async (args: {
      where: {
        folder?: string;
        filename?: string;
        tenant_id_folder_filename?: { folder: string; filename: string };
        folder_filename?: { folder: string; filename: string };
      };
    }) => {
      const folder = args.where?.folder ?? args.where?.tenant_id_folder_filename?.folder ?? args.where?.folder_filename?.folder;
      const filename = args.where?.filename ?? args.where?.tenant_id_folder_filename?.filename ?? args.where?.folder_filename?.filename;
      return uploadedAssets.get(`${folder}/${filename}`) ?? null;
    };
    (prisma.uploadedAsset as unknown as Record<string, unknown>).findUnique = findAssetFn;
    (prisma.uploadedAsset as unknown as Record<string, unknown>).findFirst = findAssetFn;
    (prisma.uploadedAsset as unknown as Record<string, unknown>).deleteMany = async (args: {
      where: { folder: string; filename: string };
    }) => {
      uploadedAssets.delete(`${args.where.folder}/${args.where.filename}`);
      return { count: 1 };
    };

    (prisma as unknown as Record<string, unknown>).$queryRaw = async (
      query: PrismaLikeSql
    ): Promise<unknown[]> => {
      const text = query.strings.join(' ');
      if (text.includes('FROM "orders"')) {
        const ord = mockOrders.find((o) => o.id === String(query.values[0]));
        return ord
          ? [{ id: ord.id, status: ord.status, party_id: ord.party_id, order_number: ord.order_number }]
          : [];
      }
      if (text.includes('FROM "product_variants"')) {
        return [{ id: 'var-shared', stock_packs: stockState.get('var-shared') ?? 0 }];
      }
      if (text.includes('FROM "shop_settings"')) return [shopSettings];
      return [];
    };
    (prisma as unknown as Record<string, unknown>).$executeRaw = async (
      query: PrismaLikeSql
    ): Promise<number> => {
      const text = query.strings.join(' ');
      if (text.includes('UPDATE "product_variants"')) {
        const ids = query.values[0] as string[];
        const qtys = query.values[1] as number[];
        for (let i = 0; i < ids.length; i += 1) {
          const cur = stockState.get(ids[i]) ?? 0;
          stockState.set(ids[i], cur - qtys[i]);
        }
        return ids.length;
      }
      return 0;
    };

    // Serialize transaction execution to simulate PostgreSQL row locks (`FOR UPDATE`)
    (prisma as unknown as Record<string, unknown>).$transaction = async (
      fn: (tx: typeof prisma) => Promise<unknown>
    ) => {
      const run = txChain.then(() => fn(prisma));
      txChain = run.catch(() => undefined);
      return run;
    };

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
    prisma.user.findUnique = orig.userFindUnique;
    prisma.user.findMany = orig.userFindMany;
    prisma.party.findUnique = orig.partyFindUnique;
    prisma.productVariant.findMany = orig.variantFindMany;
    prisma.productVariant.update = orig.variantUpdate;
    prisma.order.update = orig.orderUpdate;
    prisma.order.findUnique = orig.orderFindUnique;
    prisma.shopSettings.findUnique = orig.shopFindUnique;
    prisma.salesInvoiceItem.createMany = orig.invoiceItemCreateMany;
    prisma.orderItem.findMany = orig.orderItemFindMany;
    prisma.orderItem.deleteMany = orig.orderItemDeleteMany;
    prisma.orderItem.create = orig.orderItemCreate;
    prisma.orderItem.createMany = orig.orderItemCreateMany;
    prisma.pendingOrderItem.deleteMany = orig.pendingDeleteMany;
    prisma.pendingOrderItem.createMany = orig.pendingCreateMany;
    prisma.shopSettings.update = orig.shopUpdate;
    prisma.salesInvoice.findUnique = orig.salesFindUnique;
    prisma.salesInvoice.create = orig.salesCreate;
    prisma.notification.count = orig.notifCount;
    prisma.notification.createMany = orig.notifCreateMany;
    prisma.notification.updateMany = orig.notifUpdateMany;
    prisma.activityLog.create = orig.activityCreate;
    prisma.uploadedAsset.upsert = orig.assetUpsert;
    prisma.uploadedAsset.findUnique = orig.assetFindUnique;
    prisma.uploadedAsset.deleteMany = orig.assetDeleteMany;
    prisma.$queryRaw = orig.queryRaw;
    prisma.$executeRaw = orig.executeRaw;
    prisma.$transaction = orig.transaction;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('serializes double-Bill race cleanly with 200/409 and prevents negative stock', async () => {
    const workerToken = signAuthToken({ sub: 'worker-1', role: Role.WORKER, tv: 0, tid: 'tenant-1' });
    const adminToken = signAuthToken({ sub: 'admin-1', role: Role.ADMIN, tv: 0, tid: 'tenant-1' });

    const [b1, b2] = await Promise.all([
      fetch(`${baseUrl}/api/orders/ord-race-bill/bill`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `${AUTH_COOKIE_NAME}=${workerToken}`,
        },
        body: JSON.stringify({ discountPct: 0 }),
      }),
      fetch(`${baseUrl}/api/orders/ord-race-bill/bill`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `${AUTH_COOKIE_NAME}=${adminToken}`,
        },
        body: JSON.stringify({ discountPct: 0 }),
      }),
    ]);

    assert.deepEqual([b1.status, b2.status].sort(), [200, 409]);
    assert.equal(stockState.get('var-shared'), 8);

    // Simultaneous billing on shared SKU with 8 left, two 6-pack bills -> one succeeds (200), second fails 409 preventing negative stock!
    const [s1, s2] = await Promise.all([
      fetch(`${baseUrl}/api/orders/ord-share-1/bill`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `${AUTH_COOKIE_NAME}=${workerToken}`,
        },
        body: JSON.stringify({ discountPct: 0 }),
      }),
      fetch(`${baseUrl}/api/orders/ord-share-2/bill`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `${AUTH_COOKIE_NAME}=${adminToken}`,
        },
        body: JSON.stringify({ discountPct: 0 }),
      }),
    ]);
    assert.deepEqual([s1.status, s2.status].sort(), [200, 409]);
    assert.equal(stockState.get('var-shared'), 2);
  });

  it('verifies DB stock CHECK constraint, removed /api/retailer/* endpoints, and helmet/CSRF/magic-byte security', async () => {
    const adminToken = signAuthToken({ sub: 'admin-1', role: Role.ADMIN, tv: 0 });

    const migrationSql = fs.readFileSync(
      path.resolve(process.cwd(), 'prisma/migrations/0001_init/migration.sql'),
      'utf8'
    );
    assert.ok(migrationSql.includes('CHECK ("stock_packs" >= 0)'));

    const retailerRemoved = await fetch(`${baseUrl}/api/retailer/catalog`, {
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${adminToken}` },
    });
    assert.equal(retailerRemoved.status, 404);

    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(healthRes.headers.get('x-frame-options'));

    const evilOriginPost = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil-csrf.example.com',
        Cookie: `${AUTH_COOKIE_NAME}=${adminToken}`,
      },
      body: JSON.stringify({}),
    });
    assert.equal(evilOriginPost.status, 403);

    const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
    const validForm = new FormData();
    validForm.append('image', new Blob([pngHeader], { type: 'image/png' }), 'evil.html');
    const okUpload = await fetch(`${baseUrl}/api/admin/uploads/company-image`, {
      method: 'POST',
      headers: {
        Origin: 'http://localhost:5173',
        Cookie: `${AUTH_COOKIE_NAME}=${adminToken}`,
      },
      body: validForm,
    });
    assert.equal(okUpload.status, 201);
    const uploadJson = (await okUpload.json()) as { image_url: string };
    const relSaved = uploadJson.image_url.replace(/^\/uploads\//, '');
    const savedDiskPath = path.join(UPLOADS_ROOT, relSaved);
    try {
      if (fs.existsSync(savedDiskPath)) fs.unlinkSync(savedDiskPath);
      const dbFallback = await fetch(`${baseUrl}${uploadJson.image_url}`);
      assert.equal(dbFallback.status, 200);
    } finally {
      if (fs.existsSync(savedDiskPath)) fs.unlinkSync(savedDiskPath);
    }
  });
});

interface PrismaLikeSql {
  strings: readonly string[];
  values: readonly unknown[];
}
