import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { OrderStatus, OrderType, Role, TaxType } from '@prisma/client';
import { createApp } from '../src/app';
import { prisma } from '../src/lib/prisma';
import { amountToIndianWords } from '../src/utils/indianWords';
import { AUTH_COOKIE_NAME, signAuthToken } from '../src/utils/jwt';

describe('Module 5: 3-Step Order Lifecycle, Editable Billing, Atomic Stock & Master Pending', () => {
  let server: http.Server;
  let baseUrl = '';

  const mockUsers = new Map<string, Record<string, unknown>>();
  const PARTY_UUID = '11111111-1111-4111-8111-111111111111';
  const VAR_AARINA_UUID = '22222222-2222-4222-8222-222222222201';
  const VAR_GYPSY_UUID = '22222222-2222-4222-8222-222222222202';
  const VAR_EXTRA_UUID = '22222222-2222-4222-8222-222222222203';

  const stockState = new Map<string, number>([
    [VAR_AARINA_UUID, 50],
    [VAR_GYPSY_UUID, 10],
    [VAR_EXTRA_UUID, 20],
  ]);

  const variantMetaById = new Map([
    [
      VAR_AARINA_UUID,
      {
        id: VAR_AARINA_UUID,
        color: 'WHITE',
        size: '36/XL',
        is_active: true,
        product: {
          id: '33333333-3333-4333-8333-333333333301',
          name: 'AARINA(C-CUP)',
          hsn_code: '6212',
          pieces_per_pack: 6,
          mrp: 210,
          markdown_pct: 25,
          image_urls: ['/uploads/products/aarina-1.jpg'],
          company: { id: '44444444-4444-4444-8444-444444444401', name: 'AARINA' },
        },
      },
    ],
    [
      VAR_GYPSY_UUID,
      {
        id: VAR_GYPSY_UUID,
        color: 'Ast',
        size: '38/XXL',
        is_active: true,
        product: {
          id: '33333333-3333-4333-8333-333333333302',
          name: 'Gypsy (F.O.)',
          hsn_code: '6212',
          pieces_per_pack: 12,
          mrp: 165,
          markdown_pct: 20,
          image_urls: [],
          company: { id: '44444444-4444-4444-8444-444444444402', name: 'GYPSY' },
        },
      },
    ],
    [
      VAR_EXTRA_UUID,
      {
        id: VAR_EXTRA_UUID,
        color: 'SKIN',
        size: '34/L',
        is_active: true,
        product: {
          id: '33333333-3333-4333-8333-333333333303',
          name: 'HEMALI-CLASSIC',
          hsn_code: '6212',
          pieces_per_pack: 6,
          mrp: 500,
          markdown_pct: 40,
          image_urls: [],
          company: { id: '44444444-4444-4444-8444-444444444403', name: 'HEMALI' },
        },
      },
    ],
  ]);

  const mockParty = {
    id: PARTY_UUID,
    firm_name: 'Patil Garments',
    owner_name: 'Rajesh Patil',
    gstin: '27ABCDE1234F1Z5',
    mobile: '9822012345',
    email: 'patil@example.com',
    bill_address: 'Main Road, Pune',
    ship_address: 'Main Road, Pune',
    state: 'Maharashtra',
    shop_id_opt: 'SHOP-11',
    is_active: true,
  };

  interface MockOrder {
    id: string;
    order_number: string;
    party_id: string;
    order_type: OrderType;
    status: OrderStatus;
    billed_at: Date | null;
    dispatched_at: Date | null;
    shipping_date: Date | null;
    no_of_parcels: number | null;
    transport_name: string | null;
    processed_by: string | null;
    created_at: Date;
    updated_at: Date;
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
      computed_rate: number | null;
      discount_pct: number | null;
      line_amount: number | null;
      created_at: Date;
    }>;
  }

  const mockOrders: MockOrder[] = [];
  const pendingItems: Array<Record<string, unknown>> = [];
  const salesInvoices: Array<Record<string, unknown>> = [];
  const invoiceItems: unknown[] = [];
  const auditLogs: Array<Record<string, unknown>> = [];

  const shopSettings = {
    id: 'settings-1',
    tenant_id: 'tenant-1',
    firm_name: 'Shree Laxmi Garments',
    logo_url: null,
    address: 'Market Yard, Pune',
    state: 'Maharashtra',
    gstin: '27ABCDE1234F1Z5',
    email: 'sales@shreelaxmi.example',
    mobile: '9822000001',
    payment_qr_url: null,
    invoice_seq: 401,
    invoice_fy: '26-27',
    terms_of_payment: 'Immediate / UPI',
  };

  const orig = {
    userFindUnique: prisma.user.findUnique,
    userFindMany: prisma.user.findMany,
    partyFindUnique: prisma.party.findUnique,
    partyFindFirst: prisma.party.findFirst,
    partyFindMany: prisma.party.findMany,
    partyCount: prisma.party.count,
    productCount: prisma.product.count,
    variantFindMany: prisma.productVariant.findMany,
    variantUpdate: prisma.productVariant.update,
    orderFindMany: prisma.order.findMany,
    orderFindUnique: prisma.order.findUnique,
    orderFindFirst: prisma.order.findFirst,
    orderCreate: prisma.order.create,
    orderUpdate: prisma.order.update,
    orderCount: prisma.order.count,
    orderItemFindMany: prisma.orderItem.findMany,
    orderItemCreate: prisma.orderItem.create,
    orderItemCreateMany: prisma.orderItem.createMany,
    orderItemDeleteMany: prisma.orderItem.deleteMany,
    pendingFindMany: prisma.pendingOrderItem.findMany,
    pendingFindUnique: prisma.pendingOrderItem.findUnique,
    pendingFindFirst: prisma.pendingOrderItem.findFirst,
    pendingCreate: prisma.pendingOrderItem.create,
    pendingCreateMany: prisma.pendingOrderItem.createMany,
    pendingDelete: prisma.pendingOrderItem.delete,
    pendingDeleteMany: prisma.pendingOrderItem.deleteMany,
    shopUpdate: prisma.shopSettings.update,
    shopFindUnique: prisma.shopSettings.findUnique,
    invoiceItemCreateMany: prisma.salesInvoiceItem.createMany,
    paymentCreate: prisma.payment.create,
    salesFindUnique: prisma.salesInvoice.findUnique,
    salesFindFirst: prisma.salesInvoice.findFirst,
    salesCreate: prisma.salesInvoice.create,
    notifCount: prisma.notification.count,
    notifCreateMany: prisma.notification.createMany,
    notifUpdateMany: prisma.notification.updateMany,
    activityCreate: prisma.activityLog.create,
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
      worker_profile: null,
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
      worker_profile: { full_name: 'Suresh Kale' },
    });

    (prisma.user as unknown as Record<string, unknown>).findUnique = async (args: {
      where: { id?: string };
    }) => (args.where.id ? mockUsers.get(args.where.id) ?? null : null);

    (prisma.user as unknown as Record<string, unknown>).findMany = async () =>
      Array.from(mockUsers.values());

    (prisma.party as unknown as Record<string, unknown>).findUnique = async (args: {
      where: { id?: string };
    }) => (args.where.id === mockParty.id ? mockParty : null);
    (prisma.party as unknown as Record<string, unknown>).findFirst = async (args: {
      where: { id?: string };
    }) => (args.where?.id === mockParty.id ? mockParty : null);

    (prisma.party as unknown as Record<string, unknown>).findMany = async () => [mockParty];
    (prisma.party as unknown as Record<string, unknown>).count = async () => 1;
    (prisma.product as unknown as Record<string, unknown>).count = async () => 1;

    (prisma.productVariant as unknown as Record<string, unknown>).findMany = async (args: {
      where?: { id?: { in?: string[] } };
    }) => {
      const ids = args.where?.id?.in;
      const list = Array.from(variantMetaById.values()).map((v) => ({
        ...v,
        stock_packs: stockState.get(v.id) ?? 0,
      }));
      return ids ? list.filter((v) => ids.includes(v.id)) : list;
    };

    (prisma.productVariant as unknown as Record<string, unknown>).update = async (args: {
      where: { id: string };
      data: { stock_packs?: { decrement?: number } };
    }) => {
      const cur = stockState.get(args.where.id) ?? 0;
      const next = cur - (args.data.stock_packs?.decrement ?? 0);
      stockState.set(args.where.id, next);
      return { id: args.where.id, stock_packs: next };
    };

    (prisma.order as unknown as Record<string, unknown>).create = async (args: {
      data: {
        order_number: string;
        party_id: string;
        order_type: OrderType;
        status: OrderStatus;
        processed_by?: string;
        items: { create: Array<Record<string, unknown>> };
      };
    }) => {
      const id = `ord-${mockOrders.length + 1}`;
      const now = new Date();
      const created: MockOrder = {
        id,
        order_number: args.data.order_number,
        party_id: args.data.party_id,
        order_type: args.data.order_type,
        status: args.data.status,
        billed_at: null,
        dispatched_at: null,
        shipping_date: null,
        no_of_parcels: null,
        transport_name: null,
        processed_by: args.data.processed_by ?? null,
        created_at: now,
        updated_at: now,
        items: args.data.items.create.map((it, idx) => ({
          id: `oi-${id}-${idx + 1}`,
          order_id: id,
          variant_id: String(it.variant_id),
          ordered_packs: Number(it.ordered_packs),
          billed_packs: Number(it.billed_packs),
          pieces_per_pack: Number(it.pieces_per_pack),
          total_pcs: Number(it.total_pcs),
          mrp_snapshot: Number(it.mrp_snapshot),
          markdown_pct: Number(it.markdown_pct ?? 0),
          computed_rate: it.computed_rate !== undefined ? Number(it.computed_rate) : null,
          discount_pct: null,
          line_amount: it.line_amount !== undefined ? Number(it.line_amount) : null,
          created_at: now,
        })),
      };
      mockOrders.push(created);
      return created;
    };

    const findOrderFn = async (args: {
      where: { id?: string };
    }) => {
      const ord = mockOrders.find((o) => o.id === args.where?.id);
      if (!ord) return null;
      const inv = salesInvoices.find((i) => i.order_id === ord.id) ?? null;
      const proc = ord.processed_by ? mockUsers.get(ord.processed_by) ?? null : null;
      return {
        ...ord,
        party: mockParty,
        processor: proc,
        items: ord.items.map((it) => {
          const meta = variantMetaById.get(it.variant_id)!;
          return {
            ...it,
            variant: {
              ...meta,
              stock_packs: stockState.get(it.variant_id) ?? 0,
            },
          };
        }),
        pending_items: pendingItems.filter((p) => p.order_id === ord.id),
        sales_invoice: inv,
      };
    };
    (prisma.order as unknown as Record<string, unknown>).findUnique = findOrderFn;
    (prisma.order as unknown as Record<string, unknown>).findFirst = findOrderFn;

    (prisma.order as unknown as Record<string, unknown>).findMany = async (args: {
      where?: { status?: OrderStatus };
    }) => {
      return mockOrders
        .filter((o) => !args?.where?.status || o.status === args.where.status)
        .map((o) => ({
          ...o,
          party: mockParty,
          items: o.items,
          sales_invoice: salesInvoices.find((i) => i.order_id === o.id) ?? null,
        }));
    };

    (prisma.order as unknown as Record<string, unknown>).update = async (args: {
      where: { id: string };
      data: Record<string, unknown>;
    }) => {
      const ord = mockOrders.find((o) => o.id === args.where.id)!;
      Object.assign(ord, args.data, { updated_at: new Date() });
      return ord;
    };

    (prisma.order as unknown as Record<string, unknown>).count = async (args: {
      where?: { status?: OrderStatus };
    }) => mockOrders.filter((o) => !args?.where?.status || o.status === args.where.status).length;

    (prisma.orderItem as unknown as Record<string, unknown>).findMany = async (args: {
      where: { order_id: string };
    }) => {
      const ord = mockOrders.find((o) => o.id === args.where.order_id);
      if (!ord) return [];
      return ord.items.map((it) => {
        const meta = variantMetaById.get(it.variant_id)!;
        return {
          ...it,
          variant: {
            ...meta,
            stock_packs: stockState.get(it.variant_id) ?? 0,
          },
        };
      });
    };

    (prisma.orderItem as unknown as Record<string, unknown>).deleteMany = async (args: {
      where: { order_id: string };
    }) => {
      const ord = mockOrders.find((o) => o.id === args.where.order_id);
      if (!ord) return { count: 0 };
      const count = ord.items.length;
      ord.items = [];
      return { count };
    };

    (prisma.orderItem as unknown as Record<string, unknown>).create = async (args: {
      data: Record<string, unknown>;
    }) => {
      const ord = mockOrders.find((o) => o.id === args.data.order_id)!;
      const item = {
        id: String(args.data.id ?? `oi-${ord.id}-${ord.items.length + 1}`),
        order_id: ord.id,
        variant_id: String(args.data.variant_id),
        ordered_packs: Number(args.data.ordered_packs),
        billed_packs: Number(args.data.billed_packs),
        pieces_per_pack: Number(args.data.pieces_per_pack),
        total_pcs: Number(args.data.total_pcs),
        mrp_snapshot: Number(args.data.mrp_snapshot),
        markdown_pct: Number(args.data.markdown_pct ?? 0),
        computed_rate: Number(args.data.computed_rate),
        discount_pct: Number(args.data.discount_pct ?? 0),
        line_amount: Number(args.data.line_amount),
        created_at: new Date(),
      };
      ord.items.push(item);
      return item;
    };

    (prisma.orderItem as unknown as Record<string, unknown>).createMany = async (args: {
      data: Array<Record<string, unknown>>;
    }) => {
      for (const row of args.data) {
        const ord = mockOrders.find((o) => o.id === row.order_id)!;
        ord.items.push({
          id: String(row.id ?? `oi-${ord.id}-${ord.items.length + 1}`),
          order_id: ord.id,
          variant_id: String(row.variant_id),
          ordered_packs: Number(row.ordered_packs),
          billed_packs: Number(row.billed_packs),
          pieces_per_pack: Number(row.pieces_per_pack),
          total_pcs: Number(row.total_pcs),
          mrp_snapshot: Number(row.mrp_snapshot),
          markdown_pct: Number(row.markdown_pct ?? 0),
          computed_rate: Number(row.computed_rate),
          discount_pct: Number(row.discount_pct ?? 0),
          line_amount: Number(row.line_amount),
          created_at: new Date(),
        });
      }
      return { count: args.data.length };
    };

    (prisma.pendingOrderItem as unknown as Record<string, unknown>).deleteMany = async (args?: {
      where?: { id?: { in?: string[] }; order_id?: string; party_id?: string; variant_id?: { in: string[] } };
    }) => {
      let count = 0;
      for (let i = pendingItems.length - 1; i >= 0; i -= 1) {
        const p = pendingItems[i];
        if (args?.where?.id?.in && !args.where.id.in.includes(String(p.id))) continue;
        if (args?.where?.order_id && p.order_id !== args.where.order_id) continue;
        if (args?.where?.party_id && p.party_id !== args.where.party_id) continue;
        if (args?.where?.variant_id?.in && !args.where.variant_id.in.includes(String(p.variant_id))) {
          continue;
        }
        pendingItems.splice(i, 1);
        count += 1;
      }
      return { count };
    };

    (prisma.pendingOrderItem as unknown as Record<string, unknown>).create = async (args: {
      data: { order_id: string; party_id: string; variant_id: string; unfulfilled_packs: number };
    }) => {
      const rec = {
        id: `pend-${pendingItems.length + 1}`,
        ...args.data,
        created_at: new Date(),
      };
      pendingItems.push(rec);
      return rec;
    };

    (prisma.pendingOrderItem as unknown as Record<string, unknown>).createMany = async (args: {
      data: Array<{ order_id: string; party_id: string; variant_id: string; unfulfilled_packs: number }>;
    }) => {
      for (const row of args.data) {
        pendingItems.push({
          id: `pend-${pendingItems.length + 1}`,
          ...row,
          created_at: new Date(),
        });
      }
      return { count: args.data.length };
    };

    (prisma.pendingOrderItem as unknown as Record<string, unknown>).findMany = async () =>
      pendingItems.map((p) => {
        const meta = variantMetaById.get(String(p.variant_id))!;
        const ord = mockOrders.find((o) => o.id === p.order_id)!;
        return {
          ...p,
          order: { id: ord.id, order_number: ord.order_number, status: ord.status, created_at: ord.created_at },
          party: {
            id: mockParty.id,
            firm_name: mockParty.firm_name,
            owner_name: mockParty.owner_name,
            mobile: mockParty.mobile,
          },
          variant: { ...meta, stock_packs: stockState.get(String(p.variant_id)) ?? 0 },
        };
      });

    const findPendingFn = async (args: {
      where: { id?: string };
    }) => {
      const p = pendingItems.find((row) => row.id === args.where?.id);
      if (!p) return null;
      const meta = variantMetaById.get(String(p.variant_id))!;
      const ord = mockOrders.find((o) => o.id === p.order_id)!;
      return {
        ...p,
        order: { order_number: ord.order_number },
        party: { firm_name: mockParty.firm_name },
        variant: { color: meta.color, size: meta.size, product: { name: meta.product.name } },
      };
    };
    (prisma.pendingOrderItem as unknown as Record<string, unknown>).findUnique = findPendingFn;
    (prisma.pendingOrderItem as unknown as Record<string, unknown>).findFirst = findPendingFn;

    (prisma.pendingOrderItem as unknown as Record<string, unknown>).delete = async (args: {
      where: { id: string };
    }) => {
      const idx = pendingItems.findIndex((p) => p.id === args.where.id);
      return pendingItems.splice(idx, 1)[0];
    };

    (prisma.shopSettings as unknown as Record<string, unknown>).update = async (args: {
      data: { invoice_seq?: { increment?: number } };
    }) => {
      if (args.data.invoice_seq?.increment) {
        shopSettings.invoice_seq += args.data.invoice_seq.increment;
      }
      return shopSettings;
    };

    (prisma.shopSettings as unknown as Record<string, unknown>).findUnique = async () => ({
      ...shopSettings,
      gst_slab_threshold: 2500,
      gst_rate_low: 5,
      gst_rate_high: 18,
    });
    (prisma.salesInvoiceItem as unknown as Record<string, unknown>).createMany = async (args: {
      data: unknown[];
    }) => {
      invoiceItems.push(...args.data);
      return { count: args.data.length };
    };
    (prisma.payment as unknown as Record<string, unknown>).create = async (args: { data: unknown }) => args.data;

    (prisma.salesInvoice as unknown as Record<string, unknown>).findUnique = async (args: {
      where: { order_id?: string };
    }) => salesInvoices.find((i) => i.order_id === args.where.order_id) ?? null;
    (prisma.salesInvoice as unknown as Record<string, unknown>).findFirst = async (args: {
      where: { order_id?: string; id?: string };
    }) =>
      salesInvoices.find(
        (i) =>
          (args.where?.order_id && i.order_id === args.where.order_id) ||
          (args.where?.id && i.id === args.where.id)
      ) ?? null;

    (prisma.salesInvoice as unknown as Record<string, unknown>).create = async (args: {
      data: Record<string, unknown>;
    }) => {
      const inv = { id: `inv-${salesInvoices.length + 1}`, created_at: new Date(), ...args.data };
      salesInvoices.push(inv);
      return inv;
    };

    (prisma.notification as unknown as Record<string, unknown>).count = async () => 0;
    (prisma.notification as unknown as Record<string, unknown>).createMany = async () => ({ count: 0 });
    (prisma.notification as unknown as Record<string, unknown>).updateMany = async () => ({ count: 0 });
    (prisma.activityLog as unknown as Record<string, unknown>).create = async (args: {
      data: Record<string, unknown>;
    }) => {
      const row = { id: `log-${auditLogs.length + 1}`, timestamp: new Date(), ...args.data };
      auditLogs.push(row);
      return row;
    };

    (prisma as unknown as Record<string, unknown>).$queryRaw = async (
      query: PrismaLikeSql
    ): Promise<unknown[]> => {
      const text = query.strings.join(' ');
      if (text.includes('FROM "orders"')) {
        const ordId = String(query.values[0]);
        const o = mockOrders.find((x) => x.id === ordId);
        return o
          ? [{ id: o.id, status: o.status, party_id: o.party_id, order_number: o.order_number }]
          : [];
      }
      if (text.includes('FROM "product_variants"')) {
        return query.values.map((vid) => ({
          id: String(vid),
          stock_packs: stockState.get(String(vid)) ?? 0,
        }));
      }
      if (text.includes('FROM "shop_settings"')) {
        return [shopSettings];
      }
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

    (prisma as unknown as Record<string, unknown>).$transaction = async (
      fn: (tx: typeof prisma) => Promise<unknown>
    ) => fn(prisma);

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
    prisma.user.findUnique = orig.userFindUnique;
    prisma.user.findMany = orig.userFindMany;
    prisma.party.findUnique = orig.partyFindUnique;
    prisma.party.findFirst = orig.partyFindFirst;
    prisma.party.findMany = orig.partyFindMany;
    prisma.party.count = orig.partyCount;
    prisma.product.count = orig.productCount;
    prisma.productVariant.findMany = orig.variantFindMany;
    prisma.productVariant.update = orig.variantUpdate;
    prisma.order.findMany = orig.orderFindMany;
    prisma.order.findUnique = orig.orderFindUnique;
    prisma.order.findFirst = orig.orderFindFirst;
    prisma.order.create = orig.orderCreate;
    prisma.order.update = orig.orderUpdate;
    prisma.order.count = orig.orderCount;
    prisma.orderItem.findMany = orig.orderItemFindMany;
    prisma.orderItem.create = orig.orderItemCreate;
    prisma.orderItem.createMany = orig.orderItemCreateMany;
    prisma.orderItem.deleteMany = orig.orderItemDeleteMany;
    prisma.pendingOrderItem.findMany = orig.pendingFindMany;
    prisma.pendingOrderItem.findUnique = orig.pendingFindUnique;
    prisma.pendingOrderItem.findFirst = orig.pendingFindFirst;
    prisma.pendingOrderItem.create = orig.pendingCreate;
    prisma.pendingOrderItem.createMany = orig.pendingCreateMany;
    prisma.pendingOrderItem.delete = orig.pendingDelete;
    prisma.pendingOrderItem.deleteMany = orig.pendingDeleteMany;
    prisma.shopSettings.update = orig.shopUpdate;
    prisma.shopSettings.findUnique = orig.shopFindUnique;
    prisma.salesInvoiceItem.createMany = orig.invoiceItemCreateMany;
    prisma.payment.create = orig.paymentCreate;
    prisma.salesInvoice.findUnique = orig.salesFindUnique;
    prisma.salesInvoice.findFirst = orig.salesFindFirst;
    prisma.salesInvoice.create = orig.salesCreate;
    prisma.notification.count = orig.notifCount;
    prisma.notification.createMany = orig.notifCreateMany;
    prisma.notification.updateMany = orig.notifUpdateMany;
    prisma.activityLog.create = orig.activityCreate;
    prisma.$queryRaw = orig.queryRaw;
    prisma.$executeRaw = orig.executeRaw;
    prisma.$transaction = orig.transaction;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('converts amounts to accurate Indian words', () => {
    assert.equal(amountToIndianWords(12345), 'Rupees Twelve Thousand Three Hundred Forty Five Only');
  });

  it('runs complete 3-step Create (TO_BILL) -> Editable Bill (BILLED) -> Dispatch (DISPATCHED) flow with Pending queue', async () => {
    const workerToken = signAuthToken({ sub: 'worker-1', role: Role.WORKER, tv: 0, tid: 'tenant-1' });
    const adminToken = signAuthToken({ sub: 'admin-1', role: Role.ADMIN, tv: 0, tid: 'tenant-1' });

    // 1. Create Order (saves as TO_BILL without locking stock)
    const createRes = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${AUTH_COOKIE_NAME}=${workerToken}`,
      },
      body: JSON.stringify({
        party_id: PARTY_UUID,
        order_type: 'FRESH',
        items: [
          { variant_id: VAR_AARINA_UUID, ordered_packs: 10 },
          { variant_id: VAR_GYPSY_UUID, ordered_packs: 10 },
        ],
      }),
    });
    assert.equal(createRes.status, 201);
    const createdJson = (await createRes.json()) as {
      order: { id: string; status: OrderStatus };
    };
    assert.equal(createdJson.order.status, OrderStatus.TO_BILL);
    assert.equal(stockState.get(VAR_AARINA_UUID), 50); // No stock locked yet

    // Dashboard shows 1 order TO_BILL
    const dash1 = await fetch(`${baseUrl}/api/dashboard/summary`, {
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${adminToken}` },
    });
    assert.equal(dash1.status, 200);
    const dashJson = (await dash1.json()) as { toBill: number; billed: number };
    assert.equal(dashJson.toBill, 1);

    // 2. Editable Billing on TO_BILL:
    const billRes = await fetch(`${baseUrl}/api/orders/${createdJson.order.id}/bill`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${AUTH_COOKIE_NAME}=${adminToken}`,
      },
      body: JSON.stringify({
        discountPct: 5,
        items: [
          {
            variant_id: VAR_AARINA_UUID,
            pieces_per_pack: 6,
            ordered_packs: 10,
            billed_packs: 8,
            total_pcs: 50,
            mrp: 210,
            markdown_pct: 25,
            rate_per_pc: 150,
          },
          {
            variant_id: VAR_EXTRA_UUID,
            pieces_per_pack: 6,
            ordered_packs: 2,
            billed_packs: 2,
            total_pcs: 12,
            mrp: 500,
            markdown_pct: 36,
            rate_per_pc: 320,
          },
        ],
      }),
    });
    assert.equal(billRes.status, 200);
    const billJson = (await billRes.json()) as {
      order: { status: OrderStatus };
      sales_invoice: {
        invoice_no: string;
        subtotal: number;
        gross_amount: number;
        total_discount: number;
        cgst_amount: number;
        grand_total: number;
      };
      pending_items: Array<{ variant_id: string; unfulfilled_packs: number }>;
    };
    assert.equal(billJson.order.status, OrderStatus.BILLED);
    assert.equal(billJson.sales_invoice.invoice_no, '401/26-27');
    assert.equal(billJson.sales_invoice.gross_amount, 50 * 150 + 12 * 320); // 7500 + 3840 = 11340
    // The legacy discountPct is now applied before GST: 5% of 11340 = 567 -> taxable 10773
    assert.equal(billJson.sales_invoice.total_discount, 567);
    assert.equal(billJson.sales_invoice.subtotal, 10773);
    // 5% GST slab (rate after discount <= 2500/pc), intra-state: CGST 2.5% = 269.33 (paise-exact)
    assert.equal(billJson.sales_invoice.cgst_amount, 269.33);
    assert.equal(billJson.sales_invoice.grand_total, Math.round(10773 + 269.33 * 2));
    assert.equal(invoiceItems.length, 2);
    assert.equal(stockState.get(VAR_AARINA_UUID), 42); // 50 - 8
    assert.equal(stockState.get(VAR_EXTRA_UUID), 18); // 20 - 2
    assert.equal(billJson.pending_items.length, 1);
    assert.equal(billJson.pending_items[0].unfulfilled_packs, 2);

    // Master Pending returns Party grouping + allow deleting Pending item by party
    const pendRes = await fetch(`${baseUrl}/api/pending-items`, {
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${workerToken}` },
    });
    assert.equal(pendRes.status, 200);
    const pendJson = (await pendRes.json()) as {
      items: Array<{ id: string; party: { firmName: string }; unfulfilledPacks: number }>;
    };
    assert.equal(pendJson.items.length, 1);
    assert.equal(pendJson.items[0].party.firmName, 'Patil Garments');
    assert.equal(pendJson.items[0].unfulfilledPacks, 2);

    // 3. Dispatch BILLED order -> DISPATCHED
    const dispatchRes = await fetch(
      `${baseUrl}/api/fulfillment/orders/${createdJson.order.id}/dispatch`,
      {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${AUTH_COOKIE_NAME}=${workerToken}`,
      },
      body: JSON.stringify({
        shipping_date: '2026-12-16',
        no_of_parcels: 2,
        transport_name: 'VRL Logistics',
      }),
    });
    assert.equal(dispatchRes.status, 200);
    const dispJson = (await dispatchRes.json()) as { order: { status: OrderStatus } };
    assert.equal(dispJson.order.status, OrderStatus.DISPATCHED);

    // Delete all pending items for party cleanly
    const delPendRes = await fetch(`${baseUrl}/api/pending-items/party/${PARTY_UUID}`, {
      method: 'DELETE',
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${workerToken}` },
    });
    assert.equal(delPendRes.status, 200);
    assert.equal(pendingItems.length, 0);
  });
});

interface PrismaLikeSql {
  strings: readonly string[];
  values: readonly unknown[];
}
