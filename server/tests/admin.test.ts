import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { Role, TaxType } from '@prisma/client';
import { createApp } from '../src/app';
import { prisma } from '../src/lib/prisma';
import {
  computeLineTax,
  computeSellingRate,
  resolveStatutoryGstPct,
} from '../src/services/pricingService';
import { AUTH_COOKIE_NAME, signAuthToken } from '../src/utils/jwt';

interface MockCompany {
  id: string;
  name: string;
  image_url: string | null;
  created_at: Date;
  updated_at: Date;
}

interface MockCategory {
  id: string;
  name: string;
  sizes: string[];
  created_at: Date;
  updated_at: Date;
}

interface MockVariant {
  id: string;
  product_id: string;
  color: string;
  size: string;
  stock_packs: number;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

interface MockProduct {
  id: string;
  company_id: string;
  category_id: string;
  name: string;
  mrp: number;
  markdown_pct: number;
  pieces_per_pack: number;
  hsn_code: string;
  image_urls: string[];
  created_at: Date;
  updated_at: Date;
}

describe('Module 3: Admin Companies, Categories, Products, Stock Updates & Accounts', () => {
  let server: http.Server;
  let baseUrl = '';

  const compIdAarina = '00000000-0000-4000-8000-000000000001';
  const catIdLadies = '11111111-1111-4111-8111-111111111111';
  const prodIdCup = '33333333-3333-4333-8333-333333333333';
  const varId1 = '44444444-4444-4444-8444-444444444444';

  const mockCompanies: MockCompany[] = [
    {
      id: compIdAarina,
      name: 'AARINA',
      image_url: null,
      created_at: new Date(),
      updated_at: new Date(),
    },
  ];

  const mockCategories: MockCategory[] = [
    {
      id: catIdLadies,
      name: 'Ladies',
      sizes: ['30/S', '32/M', '34/L', '36/XL', '38/XXL', 'Oth'],
      created_at: new Date(),
      updated_at: new Date(),
    },
  ];

  const mockProducts: MockProduct[] = [
    {
      id: prodIdCup,
      company_id: compIdAarina,
      category_id: catIdLadies,
      name: 'AARINA(C-CUP)',
      mrp: 500,
      markdown_pct: 40,
      pieces_per_pack: 6,
      hsn_code: '6212',
      image_urls: [],
      created_at: new Date(),
      updated_at: new Date(),
    },
  ];

  const mockVariants: MockVariant[] = [
    {
      id: varId1,
      product_id: prodIdCup,
      color: 'WHITE',
      size: '36/XL',
      stock_packs: 10,
      is_active: true,
      created_at: new Date(),
      updated_at: new Date(),
    },
  ];
  const mockOrderRefs = new Set<string>([varId1]);

  const mockActivityLogs: Array<Record<string, unknown>> = [];
  const mockParties: Array<Record<string, unknown>> = [
    {
      id: 'party-with-orders',
      firm_name: 'Patil Garments',
      owner_name: 'Rajesh Patil',
      mobile: '9822012345',
      email: 'patil@example.com',
      gstin: '27ABCDE1234F1Z5',
      bill_address: 'Main Road, Pune',
      ship_address: 'Main Road, Pune',
      state: 'Maharashtra',
      shop_id_opt: 'SHOP-1',
      is_active: true,
      created_at: new Date(),
      updated_at: new Date(),
    },
  ];
  const mockUsers = new Map<string, Record<string, unknown>>();

  const origUserFindUnique = prisma.user.findUnique;
  const origUserFindFirst = prisma.user.findFirst;
  const origUserCreate = prisma.user.create;
  const origUserDelete = prisma.user.delete;
  const origPartyFindMany = prisma.party.findMany;
  const origPartyFindUnique = prisma.party.findUnique;
  const origPartyFindFirst = prisma.party.findFirst;
  const origPartyCreate = prisma.party.create;
  const origPartyUpdate = prisma.party.update;
  const origPartyDelete = prisma.party.delete;
  const origOrderCount = prisma.order.count;
  const origActivityCount = prisma.activityLog.count;
  const origCompanyFindMany = prisma.company.findMany;
  const origCompanyFindUnique = prisma.company.findUnique;
  const origCompanyFindFirst = prisma.company.findFirst;
  const origCompanyCreate = prisma.company.create;
  const origCompanyUpdate = prisma.company.update;
  const origCompanyDelete = prisma.company.delete;
  const origCategoryFindMany = prisma.category.findMany;
  const origCategoryFindFirst = prisma.category.findFirst;
  const origCategoryFindUnique = prisma.category.findUnique;
  const origCategoryCreate = prisma.category.create;
  const origCategoryUpdate = prisma.category.update;
  const origProductFindMany = prisma.product.findMany;
  const origProductFindUnique = prisma.product.findUnique;
  const origProductFindFirst = prisma.product.findFirst;
  const origProductFindFirstOrThrow = prisma.product.findFirstOrThrow;
  const origProductFindUniqueOrThrow = prisma.product.findUniqueOrThrow;
  const origProductCreate = prisma.product.create;
  const origProductUpdate = prisma.product.update;
  const origProductDelete = prisma.product.delete;
  const origVariantFindMany = prisma.productVariant.findMany;
  const origVariantUpdate = prisma.productVariant.update;
  const origVariantUpdateMany = prisma.productVariant.updateMany;
  const origVariantCreateMany = prisma.productVariant.createMany;
  const origVariantDeleteMany = prisma.productVariant.deleteMany;
  const origOrderItemCount = prisma.orderItem.count;
  const origOrderItemFindMany = prisma.orderItem.findMany;
  const origPendingCount = prisma.pendingOrderItem.count;
  const origPendingFindMany = prisma.pendingOrderItem.findMany;
  const origActivityCreate = prisma.activityLog.create;
  const origTransaction = prisma.$transaction;

  function hydrateProduct(prod: MockProduct, activeVariantsOnly = false) {
    const company = mockCompanies.find((c) => c.id === prod.company_id)!;
    const category = mockCategories.find((c) => c.id === prod.category_id)!;
    const variants = mockVariants.filter(
      (v) => v.product_id === prod.id && (!activeVariantsOnly || v.is_active)
    );
    return { ...prod, company, category, variants };
  }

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
    mockUsers.set('worker-history', {
      id: 'worker-history',
      tenant_id: 'tenant-1',
      tenant,
      username: 'worker_hist',
      role: Role.WORKER,
      mobile: '9822012345',
      profile_completed: true,
      is_active: true,
      token_version: 0,
    });

    (prisma.user as unknown as Record<string, unknown>).findUnique = async (args: {
      where: { id?: string; username?: string };
    }) => {
      if (args.where.id) return mockUsers.get(args.where.id) ?? null;
      if (args.where.username) {
        return (
          Array.from(mockUsers.values()).find((u) => u.username === args.where.username) ?? null
        );
      }
      return null;
    };
    (prisma.user as unknown as Record<string, unknown>).findFirst = async (args: {
      where: { id?: string; username?: string };
    }) => {
      if (args.where?.id) return mockUsers.get(args.where.id) ?? null;
      if (args.where?.username) {
        return (
          Array.from(mockUsers.values()).find((u) => u.username === args.where.username) ?? null
        );
      }
      return null;
    };

    (prisma.user as unknown as Record<string, unknown>).create = async (args: {
      data: Record<string, unknown>;
      select?: Record<string, boolean>;
    }) => {
      const created: Record<string, unknown> = {
        id: `user-${mockUsers.size + 1}`,
        mobile: null,
        created_at: new Date(),
        worker_profile: null,
        ...args.data,
      };
      mockUsers.set(String(created.id), created);
      if (args.select) {
        const projected: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(args.select)) {
          if (v) projected[k] = created[k];
        }
        return projected;
      }
      return created;
    };

    (prisma.user as unknown as Record<string, unknown>).delete = async (args: {
      where: { id: string };
    }) => {
      const existing = mockUsers.get(args.where.id);
      if (!existing) throw new Error('User not found');
      mockUsers.delete(args.where.id);
      return existing;
    };

    (prisma.party as unknown as Record<string, unknown>).findMany = async (args?: {
      where?: { is_active?: boolean };
    }) =>
      mockParties
        .filter((p) => args?.where?.is_active === undefined || p.is_active === args.where.is_active)
        .map((p) => ({
          ...p,
          _count: {
            orders: p.id === 'party-with-orders' ? 1 : 0,
            pending_items: 0,
          },
        }));

    (prisma.party as unknown as Record<string, unknown>).findUnique = async (args: {
      where: { id: string };
    }) => mockParties.find((p) => p.id === args.where.id) ?? null;
    (prisma.party as unknown as Record<string, unknown>).findFirst = async (args: {
      where: { id?: string };
    }) => mockParties.find((p) => p.id === args.where?.id) ?? null;

    (prisma.party as unknown as Record<string, unknown>).create = async (args: {
      data: Record<string, unknown>;
    }) => {
      const created = {
        id: `party-${mockParties.length + 1}`,
        created_at: new Date(),
        updated_at: new Date(),
        ...args.data,
      };
      mockParties.push(created);
      return created;
    };

    (prisma.party as unknown as Record<string, unknown>).update = async (args: {
      where: { id: string };
      data: Record<string, unknown>;
    }) => {
      const target = mockParties.find((p) => p.id === args.where.id)!;
      Object.assign(target, args.data, { updated_at: new Date() });
      return {
        ...target,
        _count: {
          orders: target.id === 'party-with-orders' ? 1 : 0,
          pending_items: 0,
        },
      };
    };

    (prisma.party as unknown as Record<string, unknown>).delete = async (args: {
      where: { id: string };
    }) => {
      const idx = mockParties.findIndex((p) => p.id === args.where.id);
      return mockParties.splice(idx, 1)[0];
    };

    (prisma.order as unknown as Record<string, unknown>).count = async (args: {
      where?: { party_id?: string; processed_by?: string };
    }) => {
      if (args.where?.party_id === 'party-with-orders') return 1;
      if (args.where?.processed_by === 'worker-history') return 1;
      return 0;
    };
    (prisma.activityLog as unknown as Record<string, unknown>).count = async () => 0;

    (prisma.company as unknown as Record<string, unknown>).findMany = async () =>
      mockCompanies.map((c) => ({
        ...c,
        _count: { products: mockProducts.filter((p) => p.company_id === c.id).length },
      }));

    (prisma.company as unknown as Record<string, unknown>).findUnique = async (args: {
      where: { id?: string; name?: string; tenant_id_name?: { name?: string } };
    }) => {
      if (args.where.id) return mockCompanies.find((c) => c.id === args.where.id) ?? null;
      const nm = args.where.name ?? args.where.tenant_id_name?.name;
      if (nm) return mockCompanies.find((c) => c.name === nm) ?? null;
      return null;
    };
    (prisma.company as unknown as Record<string, unknown>).findFirst = async (args: {
      where: { id?: string; name?: string };
    }) => {
      if (args.where?.id) return mockCompanies.find((c) => c.id === args.where.id) ?? null;
      if (args.where?.name) return mockCompanies.find((c) => c.name === args.where.name) ?? null;
      return null;
    };

    (prisma.company as unknown as Record<string, unknown>).create = async (args: {
      data: { name: string; image_url?: string | null };
    }) => {
      const created: MockCompany = {
        id: `22222222-2222-4222-8222-22222222222${mockCompanies.length + 1}`,
        name: args.data.name,
        image_url: args.data.image_url ?? null,
        created_at: new Date(),
        updated_at: new Date(),
      };
      mockCompanies.push(created);
      return { ...created, _count: { products: 0 } };
    };

    (prisma.company as unknown as Record<string, unknown>).update = async (args: {
      where: { id: string };
      data: { name?: string; image_url?: string | null };
    }) => {
      const comp = mockCompanies.find((c) => c.id === args.where.id)!;
      if (args.data.name !== undefined) comp.name = args.data.name;
      if (args.data.image_url !== undefined) comp.image_url = args.data.image_url;
      comp.updated_at = new Date();
      return {
        ...comp,
        _count: { products: mockProducts.filter((p) => p.company_id === comp.id).length },
      };
    };

    (prisma.company as unknown as Record<string, unknown>).delete = async (args: {
      where: { id: string };
    }) => {
      const idx = mockCompanies.findIndex((c) => c.id === args.where.id);
      const removed = mockCompanies.splice(idx, 1)[0];
      return removed;
    };

    (prisma.category as unknown as Record<string, unknown>).findMany = async (args?: {
      include?: { products?: boolean | Record<string, unknown> };
    }) => {
      const sorted = [...mockCategories].sort((a, b) => a.name.localeCompare(b.name));
      return sorted.map((c) => {
        const catProducts = mockProducts.filter((p) => p.category_id === c.id);
        return {
          ...c,
          _count: { products: catProducts.length },
          ...(args?.include?.products
            ? {
                products: catProducts.map((p) => hydrateProduct(p, true)),
              }
            : {}),
        };
      });
    };

    (prisma.category as unknown as Record<string, unknown>).findFirst = async (args: {
      where?: {
        id?: string | { not?: string };
        name?: { equals?: string; mode?: string };
      };
    }) => {
      const targetName = args?.where?.name?.equals?.toLowerCase();
      const exactId = typeof args?.where?.id === 'string' ? args.where.id : undefined;
      const excludeId =
        args?.where?.id && typeof args.where.id === 'object' ? args.where.id.not : undefined;
      const found =
        mockCategories.find((c) => {
          if (exactId && c.id !== exactId) return false;
          if (excludeId && c.id === excludeId) return false;
          if (targetName !== undefined && c.name.toLowerCase() !== targetName) return false;
          return true;
        }) ?? null;
      return found ? { ...found, sizes: [...found.sizes] } : null;
    };

    (prisma.category as unknown as Record<string, unknown>).findUnique = async (args: {
      where: { id?: string; name?: string };
    }) => {
      const found = args.where.id
        ? mockCategories.find((c) => c.id === args.where.id)
        : args.where.name
          ? mockCategories.find((c) => c.name === args.where.name)
          : undefined;
      return found ? { ...found, sizes: [...found.sizes] } : null;
    };

    (prisma.category as unknown as Record<string, unknown>).create = async (args: {
      data: { name: string; sizes: string[] };
    }) => {
      const created: MockCategory = {
        id: `55555555-5555-4555-8555-55555555555${mockCategories.length + 1}`,
        name: args.data.name,
        sizes: args.data.sizes,
        created_at: new Date(),
        updated_at: new Date(),
      };
      mockCategories.push(created);
      return { ...created, _count: { products: 0 } };
    };

    (prisma.category as unknown as Record<string, unknown>).update = async (args: {
      where: { id: string };
      data: { name?: string; sizes?: string[] };
    }) => {
      const cat = mockCategories.find((c) => c.id === args.where.id)!;
      if (args.data.name !== undefined) cat.name = args.data.name;
      if (args.data.sizes !== undefined) cat.sizes = args.data.sizes;
      cat.updated_at = new Date();
      return {
        ...cat,
        _count: { products: mockProducts.filter((p) => p.category_id === cat.id).length },
      };
    };

    (prisma.product as unknown as Record<string, unknown>).findMany = async (args?: {
      where?: { company_id?: string };
      select?: { variants?: { where?: { is_active?: boolean } } };
      include?: { variants?: { where?: { is_active?: boolean } } };
    }) => {
      const activeOnly = Boolean(
        args?.select?.variants?.where?.is_active ?? args?.include?.variants?.where?.is_active
      );
      const list = mockProducts
        .filter((p) => !args?.where?.company_id || p.company_id === args.where.company_id)
        .map((p) => hydrateProduct(p, activeOnly));
      return list;
    };

    (prisma.product as unknown as Record<string, unknown>).findUnique = async (args: {
      where: { id?: string };
      include?: { variants?: { where?: { is_active?: boolean } } };
    }) => {
      const activeOnly = Boolean(args.include?.variants?.where?.is_active);
      const found = args.where.id ? mockProducts.find((p) => p.id === args.where.id) : undefined;
      return found ? hydrateProduct(found, activeOnly) : null;
    };
    (prisma.product as unknown as Record<string, unknown>).findFirst = async (args: {
      where: { id?: string };
      include?: { variants?: { where?: { is_active?: boolean } } };
    }) => {
      const activeOnly = Boolean(args.include?.variants?.where?.is_active);
      const found = args.where?.id ? mockProducts.find((p) => p.id === args.where.id) : undefined;
      return found ? hydrateProduct(found, activeOnly) : null;
    };

    (prisma.product as unknown as Record<string, unknown>).findUniqueOrThrow = async (args: {
      where: { id: string };
      include?: { variants?: { where?: { is_active?: boolean } } };
    }) => {
      const activeOnly = Boolean(args.include?.variants?.where?.is_active);
      return hydrateProduct(mockProducts.find((p) => p.id === args.where.id)!, activeOnly);
    };

    (prisma.product as unknown as Record<string, unknown>).findFirstOrThrow = async (args: {
      where: { id: string };
      include?: { variants?: { where?: { is_active?: boolean } } };
    }) => {
      const activeOnly = Boolean(args.include?.variants?.where?.is_active);
      return hydrateProduct(mockProducts.find((p) => p.id === args.where.id)!, activeOnly);
    };

    (prisma.product as unknown as Record<string, unknown>).create = async (args: {
      data: {
        company_id: string;
        category_id: string;
        name: string;
        mrp: unknown;
        markdown_pct?: number;
        pieces_per_pack: number;
        hsn_code: string;
        image_urls?: string[];
        variants?: { createMany?: { data: Array<{ color: string; size: string; stock_packs: number }> } };
      };
    }) => {
      const created: MockProduct = {
        id: `66666666-6666-4666-8666-66666666666${mockProducts.length + 1}`,
        company_id: args.data.company_id,
        category_id: args.data.category_id,
        name: args.data.name,
        mrp: Number(args.data.mrp),
        markdown_pct: Number(args.data.markdown_pct ?? 0),
        pieces_per_pack: Number(args.data.pieces_per_pack),
        hsn_code: args.data.hsn_code,
        image_urls: args.data.image_urls ?? [],
        created_at: new Date(),
        updated_at: new Date(),
      };
      mockProducts.push(created);

      const batch = args.data.variants?.createMany?.data ?? [];
      for (const item of batch) {
        mockVariants.push({
          id: `88888888-8888-4888-8888-8888888888${String(mockVariants.length + 1).padStart(2, '0')}`,
          product_id: created.id,
          color: item.color,
          size: item.size,
          stock_packs: item.stock_packs,
          is_active: true,
          created_at: new Date(),
          updated_at: new Date(),
        });
      }

      return hydrateProduct(created);
    };

    (prisma.product as unknown as Record<string, unknown>).update = async (args: {
      where: { id: string };
      data: Record<string, unknown>;
    }) => {
      const prod = mockProducts.find((p) => p.id === args.where.id)!;
      if (args.data.company_id !== undefined) prod.company_id = String(args.data.company_id);
      if (args.data.category_id !== undefined) prod.category_id = String(args.data.category_id);
      if (args.data.name !== undefined) prod.name = String(args.data.name);
      if (args.data.mrp !== undefined) prod.mrp = Number(args.data.mrp);
      if (args.data.markdown_pct !== undefined) prod.markdown_pct = Number(args.data.markdown_pct);
      if (args.data.pieces_per_pack !== undefined) {
        prod.pieces_per_pack = Number(args.data.pieces_per_pack);
      }
      if (args.data.hsn_code !== undefined) prod.hsn_code = String(args.data.hsn_code);
      if (Array.isArray(args.data.image_urls)) {
        prod.image_urls = args.data.image_urls.map(String);
      }
      prod.updated_at = new Date();
      return hydrateProduct(prod);
    };

    (prisma.product as unknown as Record<string, unknown>).delete = async (args: {
      where: { id: string };
    }) => {
      const idx = mockProducts.findIndex((p) => p.id === args.where.id);
      return mockProducts.splice(idx, 1)[0];
    };

    (prisma.productVariant as unknown as Record<string, unknown>).findMany = async (args?: {
      where?: {
        product?: { category_id?: string };
        size?: { in?: string[] };
      };
    }) => {
      const catId = args?.where?.product?.category_id;
      const sizeIn = args?.where?.size?.in;
      const prodIds = catId
        ? new Set(mockProducts.filter((p) => p.category_id === catId).map((p) => p.id))
        : null;
      return mockVariants.filter((v) => {
        if (prodIds && !prodIds.has(v.product_id)) return false;
        if (sizeIn && !sizeIn.includes(v.size)) return false;
        return true;
      });
    };

    (prisma.productVariant as unknown as Record<string, unknown>).update = async (args: {
      where: { id: string };
      data: { stock_packs?: number; color?: string; is_active?: boolean };
    }) => {
      const v = mockVariants.find((item) => item.id === args.where.id)!;
      if (args.data.stock_packs !== undefined) v.stock_packs = args.data.stock_packs;
      if (args.data.color !== undefined) v.color = args.data.color;
      if (args.data.is_active !== undefined) v.is_active = args.data.is_active;
      return v;
    };

    (prisma.productVariant as unknown as Record<string, unknown>).updateMany = async (args: {
      where: { id: { in: string[] } };
      data: { is_active?: boolean };
    }) => {
      const ids = new Set(args.where.id.in);
      let count = 0;
      for (const v of mockVariants) {
        if (ids.has(v.id)) {
          if (args.data.is_active !== undefined) v.is_active = args.data.is_active;
          count += 1;
        }
      }
      return { count };
    };

    (prisma.productVariant as unknown as Record<string, unknown>).createMany = async (args: {
      data: Array<{ product_id: string; color: string; size: string; stock_packs: number }>;
    }) => {
      for (const item of args.data) {
        mockVariants.push({
          id: `88888888-8888-4888-8888-8888888888${String(mockVariants.length + 1).padStart(2, '0')}`,
          product_id: item.product_id,
          color: item.color,
          size: item.size,
          stock_packs: item.stock_packs,
          is_active: true,
          created_at: new Date(),
          updated_at: new Date(),
        });
      }
      return { count: args.data.length };
    };

    (prisma.productVariant as unknown as Record<string, unknown>).deleteMany = async (args: {
      where: { id: { in: string[] } };
    }) => {
      const toDel = new Set(args.where.id.in);
      let count = 0;
      for (let i = mockVariants.length - 1; i >= 0; i -= 1) {
        if (toDel.has(mockVariants[i].id)) {
          mockVariants.splice(i, 1);
          count += 1;
        }
      }
      return { count };
    };

    (prisma.orderItem as unknown as Record<string, unknown>).count = async () => 0;
    (prisma.orderItem as unknown as Record<string, unknown>).findMany = async (args: {
      where?: { variant_id?: { in?: string[] } };
    }) => {
      const ids = args?.where?.variant_id?.in ?? [];
      return ids
        .filter((id) => mockOrderRefs.has(id))
        .map((variant_id) => ({ variant_id }));
    };
    (prisma.pendingOrderItem as unknown as Record<string, unknown>).count = async () => 0;
    (prisma.pendingOrderItem as unknown as Record<string, unknown>).findMany = async () => [];

    (prisma.activityLog as unknown as Record<string, unknown>).create = async (args: {
      data: Record<string, unknown>;
    }) => {
      const entry = {
        id: `log-${mockActivityLogs.length + 1}`,
        timestamp: new Date(),
        ...args.data,
      };
      mockActivityLogs.push(entry);
      return entry;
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
    prisma.user.findUnique = origUserFindUnique;
    prisma.user.findFirst = origUserFindFirst;
    prisma.user.create = origUserCreate;
    prisma.user.delete = origUserDelete;
    prisma.party.findMany = origPartyFindMany;
    prisma.party.findUnique = origPartyFindUnique;
    prisma.party.findFirst = origPartyFindFirst;
    prisma.party.create = origPartyCreate;
    prisma.party.update = origPartyUpdate;
    prisma.party.delete = origPartyDelete;
    prisma.order.count = origOrderCount;
    prisma.activityLog.count = origActivityCount;
    prisma.company.findMany = origCompanyFindMany;
    prisma.company.findUnique = origCompanyFindUnique;
    prisma.company.findFirst = origCompanyFindFirst;
    prisma.company.create = origCompanyCreate;
    prisma.company.update = origCompanyUpdate;
    prisma.company.delete = origCompanyDelete;
    prisma.category.findMany = origCategoryFindMany;
    prisma.category.findFirst = origCategoryFindFirst;
    prisma.category.findUnique = origCategoryFindUnique;
    prisma.category.create = origCategoryCreate;
    prisma.category.update = origCategoryUpdate;
    prisma.product.findMany = origProductFindMany;
    prisma.product.findUnique = origProductFindUnique;
    prisma.product.findFirst = origProductFindFirst;
    prisma.product.findFirstOrThrow = origProductFindFirstOrThrow;
    prisma.product.findUniqueOrThrow = origProductFindUniqueOrThrow;
    prisma.product.create = origProductCreate;
    prisma.product.update = origProductUpdate;
    prisma.product.delete = origProductDelete;
    prisma.productVariant.findMany = origVariantFindMany;
    prisma.productVariant.update = origVariantUpdate;
    prisma.productVariant.updateMany = origVariantUpdateMany;
    prisma.productVariant.createMany = origVariantCreateMany;
    prisma.productVariant.deleteMany = origVariantDeleteMany;
    prisma.orderItem.count = origOrderItemCount;
    prisma.orderItem.findMany = origOrderItemFindMany;
    prisma.pendingOrderItem.count = origPendingCount;
    prisma.pendingOrderItem.findMany = origPendingFindMany;
    prisma.activityLog.create = origActivityCreate;
    prisma.$transaction = origTransaction;

    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('resolves selling rate from MRP & markdownPct, statutory GST slabs, and intra vs inter-state taxes accurately', () => {
    assert.equal(computeSellingRate(500, 40), 300);
    assert.equal(computeSellingRate(210, 0), 210);
    assert.equal(resolveStatutoryGstPct(100), 5);
    assert.equal(resolveStatutoryGstPct(1000), 5);
    // GST rate rationalisation (22 Sep 2025): <= ₹2,500/pc -> 5%, above -> 18% (configurable slab)
    assert.equal(resolveStatutoryGstPct(2500), 5);
    assert.equal(resolveStatutoryGstPct(2501), 18);
    assert.equal(resolveStatutoryGstPct(1001, { threshold: 1000, low: 5, high: 12 }), 12);

    const intraLow = computeLineTax(100, 600, 'Maharashtra', 'Maharashtra');
    assert.equal(intraLow.taxType, TaxType.CGST_SGST);
    assert.equal(intraLow.gstPct, 5);
    assert.equal(intraLow.cgstPct, 2.5);
    assert.equal(intraLow.sgstPct, 2.5);
    assert.equal(intraLow.cgstAmount, 15);
    assert.equal(intraLow.sgstAmount, 15);
    assert.equal(intraLow.totalTax, 30);

    const interHigh = computeLineTax(2600, 12000, 'Karnataka', 'Maharashtra');
    assert.equal(interHigh.taxType, TaxType.IGST);
    assert.equal(interHigh.gstPct, 18);
    assert.equal(interHigh.igstPct, 18);
    assert.equal(interHigh.igstAmount, 2160);
  });

  it('enforces 403 Forbidden for Worker on company, category, product & stock mutations, while allowing Worker read access', async () => {
    const workerToken = signAuthToken({ sub: 'worker-1', role: Role.WORKER, tv: 0 });

    const workerCreateComp = await fetch(`${baseUrl}/api/admin/companies`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${AUTH_COOKIE_NAME}=${workerToken}`,
      },
      body: JSON.stringify({ name: 'HEMALI' }),
    });
    assert.equal(workerCreateComp.status, 403);

    const workerCreateCat = await fetch(`${baseUrl}/api/admin/categories`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${AUTH_COOKIE_NAME}=${workerToken}`,
      },
      body: JSON.stringify({ name: 'Kids', sizes: ['S', 'M'] }),
    });
    assert.equal(workerCreateCat.status, 403);

    const workerCreateProd = await fetch(`${baseUrl}/api/admin/products`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${AUTH_COOKIE_NAME}=${workerToken}`,
      },
      body: JSON.stringify({}),
    });
    assert.equal(workerCreateProd.status, 403);

    const workerPatchStock = await fetch(`${baseUrl}/api/admin/stock/products/${prodIdCup}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${AUTH_COOKIE_NAME}=${workerToken}`,
      },
      body: JSON.stringify({ updates: [{ variant_id: varId1, stock_packs: 99 }] }),
    });
    assert.equal(workerPatchStock.status, 403);

    const workerUploadImgs = await fetch(`${baseUrl}/api/admin/uploads/product-images`, {
      method: 'POST',
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${workerToken}` },
    });
    assert.equal(workerUploadImgs.status, 403);

    // Worker CAN read live stock, companies, and categories
    const workerRead = await fetch(`${baseUrl}/api/worker/inventory`, {
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${workerToken}` },
    });
    assert.equal(workerRead.status, 200);

    const workerCompanies = await fetch(`${baseUrl}/api/companies`, {
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${workerToken}` },
    });
    assert.equal(workerCompanies.status, 200);

    // Worker can read catalog products & active parties
    const workerProds = await fetch(`${baseUrl}/api/companies/${compIdAarina}/products`, {
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${workerToken}` },
    });
    assert.equal(workerProds.status, 200);

    const workerParties = await fetch(`${baseUrl}/api/parties`, {
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${workerToken}` },
    });
    assert.equal(workerParties.status, 200);
  });

  it('supports Company CRUD, Category creation, Product creation (color x size), stock-preserving Product Edit, and Update Stock', async () => {
    const adminToken = signAuthToken({ sub: 'admin-1', role: Role.ADMIN, tv: 0 });

    // 1. Create Company
    const createCompRes = await fetch(`${baseUrl}/api/admin/companies`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${AUTH_COOKIE_NAME}=${adminToken}`,
      },
      body: JSON.stringify({ name: 'HEMALI' }),
    });
    assert.equal(createCompRes.status, 201);
    const compJson = (await createCompRes.json()) as {
      company: { id: string; name: string };
    };
    assert.equal(compJson.company.name, 'HEMALI');

    // 2. Create a Category with custom sizes
    const createCatRes = await fetch(`${baseUrl}/api/admin/categories`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${AUTH_COOKIE_NAME}=${adminToken}`,
      },
      body: JSON.stringify({ name: 'Kids', sizes: ['2-3Y', '4-5Y', '6-7Y', '4-5Y'] }),
    });
    assert.equal(createCatRes.status, 201);
    const createdCatJson = (await createCatRes.json()) as {
      category: { id: string; name: string; sizes: string[] };
    };
    assert.deepEqual(createdCatJson.category.sizes, ['2-3Y', '4-5Y', '6-7Y']);

    // 2b. Random apparel and numeric sizes are canonicalized in sequence on create & update
    const randomApparelRes = await fetch(`${baseUrl}/api/admin/categories`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${AUTH_COOKIE_NAME}=${adminToken}`,
      },
      body: JSON.stringify({
        name: 'Men Random Apparel',
        sizes: ['3XL', 'M', 'S', '2XL', 'XL', 'L', 'XS'],
      }),
    });
    assert.equal(randomApparelRes.status, 201);
    const randomApparelJson = (await randomApparelRes.json()) as {
      category: { id: string; sizes: string[] };
    };
    assert.deepEqual(randomApparelJson.category.sizes, ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL']);

    const randomNumericRes = await fetch(
      `${baseUrl}/api/admin/categories/${randomApparelJson.category.id}`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `${AUTH_COOKIE_NAME}=${adminToken}`,
        },
        body: JSON.stringify({
          name: 'Men Numeric',
          sizes: ['30', '22', '28', '24', '26'],
        }),
      }
    );
    assert.equal(randomNumericRes.status, 200);
    const randomNumericJson = (await randomNumericRes.json()) as {
      category: { sizes: string[] };
    };
    assert.deepEqual(randomNumericJson.category.sizes, ['22', '24', '26', '28', '30']);

    const mixedCupRes = await fetch(
      `${baseUrl}/api/admin/categories/${randomApparelJson.category.id}`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `${AUTH_COOKIE_NAME}=${adminToken}`,
        },
        body: JSON.stringify({
          name: 'Combined Sizes',
          sizes: ['36/XL', '28/XS', '32/M', '30/S', '34/L'],
        }),
      }
    );
    assert.equal(mixedCupRes.status, 200);
    const mixedCupJson = (await mixedCupRes.json()) as {
      category: { sizes: string[] };
    };
    assert.deepEqual(mixedCupJson.category.sizes, ['28/XS', '30/S', '32/M', '34/L', '36/XL']);

    // 3. Soft-deactivate historically referenced removed sizes & re-activate cleanly when re-added
    const dropUsedSizeRes = await fetch(`${baseUrl}/api/admin/categories/${catIdLadies}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${AUTH_COOKIE_NAME}=${adminToken}`,
      },
      body: JSON.stringify({ name: 'Ladies Premium', sizes: ['30/S', '32/M', 'M'] }),
    });
    assert.equal(dropUsedSizeRes.status, 200);
    const updatedLadies = (await dropUsedSizeRes.json()) as {
      category: { name: string; sizes: string[] };
    };
    assert.equal(updatedLadies.category.name, 'Ladies Premium');
    const archivedVar = mockVariants.find((v) => v.id === varId1)!;
    assert.equal(archivedVar.is_active, false);

    // Worker cannot read admin category tree (403)
    const workerCatTree = await fetch(`${baseUrl}/api/admin/categories-with-products`, {
      headers: {
        Cookie: `${AUTH_COOKIE_NAME}=${signAuthToken({ sub: 'worker-1', role: Role.WORKER, tv: 0 })}`,
      },
    });
    assert.equal(workerCatTree.status, 403);

    // Admin sees categories-with-products with updated category name & cross-company products
    const adminCatTree = await fetch(`${baseUrl}/api/admin/categories-with-products`, {
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${adminToken}` },
    });
    assert.equal(adminCatTree.status, 200);
    const adminCatTreeJson = (await adminCatTree.json()) as {
      categories: Array<{
        id: string;
        name: string;
        products: Array<{ id: string; company: { name: string } }>;
      }>;
    };
    const ladiesTreeRow = adminCatTreeJson.categories.find((c) => c.id === catIdLadies)!;
    assert.equal(ladiesTreeRow.name, 'Ladies Premium');
    assert.equal(ladiesTreeRow.products[0].company.name, 'AARINA');

    // Case-insensitive duplicate category name must fail with 409
    const dupCatNameRes = await fetch(`${baseUrl}/api/admin/categories/${createdCatJson.category.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${AUTH_COOKIE_NAME}=${adminToken}`,
      },
      body: JSON.stringify({ name: 'ladies premium', sizes: ['S', 'M'] }),
    });
    assert.equal(dupCatNameRes.status, 409);

    // Re-add '36/XL' to Ladies Premium, then edit AARINA(C-CUP) to reactivate varId1 cleanly
    const readdSizeRes = await fetch(`${baseUrl}/api/admin/categories/${catIdLadies}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${AUTH_COOKIE_NAME}=${adminToken}`,
      },
      body: JSON.stringify({ name: 'Ladies Premium', sizes: ['30/S', '32/M', '36/XL'] }),
    });
    assert.equal(readdSizeRes.status, 200);
    const reactivateProdRes = await fetch(`${baseUrl}/api/admin/products/${prodIdCup}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${AUTH_COOKIE_NAME}=${adminToken}`,
      },
      body: JSON.stringify({
        colors: ['WHITE'],
        selected_sizes: ['36/XL'],
      }),
    });
    assert.equal(reactivateProdRes.status, 200);
    assert.equal(mockVariants.find((v) => v.id === varId1)!.is_active, true);

    // 4. Reject creating product with size outside selected category
    const badProdRes = await fetch(`${baseUrl}/api/admin/products`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${AUTH_COOKIE_NAME}=${adminToken}`,
      },
      body: JSON.stringify({
        company_id: compJson.company.id,
        category_id: createdCatJson.category.id,
        name: 'KAVITA',
        mrp: 500,
        markdown_pct: 40,
        pieces_per_pack: 6,
        selected_sizes: ['36/XL'],
        colors: ['WHITE'],
      }),
    });
    assert.equal(badProdRes.status, 400);

    // 5. Create Product cleanly (2 colors x 2 sizes = 4 variants with stock_packs = 0)
    const createProdRes = await fetch(`${baseUrl}/api/admin/products`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${AUTH_COOKIE_NAME}=${adminToken}`,
      },
      body: JSON.stringify({
        company_id: compJson.company.id,
        category_id: createdCatJson.category.id,
        name: 'KIDS COMFORT',
        mrp: 300,
        markdown_pct: 25,
        pieces_per_pack: 12,
        selected_sizes: ['2-3Y', '4-5Y'],
        colors: ['BLUE', 'PINK'],
        image_urls: ['/uploads/products/kids-1.jpg'],
      }),
    });
    assert.equal(createProdRes.status, 201);
    const prodJson = (await createProdRes.json()) as {
      product: {
        id: string;
        name: string;
        variants: Array<{ id: string; color: string; size: string; stock_packs: number }>;
      };
    };
    assert.equal(prodJson.product.variants.length, 4);
    assert.equal(prodJson.product.variants[0].stock_packs, 0);

    // 6. Update stock via PATCH /api/admin/stock/products/:id
    const targetVar = prodJson.product.variants[0];
    const stockRes = await fetch(
      `${baseUrl}/api/admin/stock/products/${prodJson.product.id}`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `${AUTH_COOKIE_NAME}=${adminToken}`,
        },
        body: JSON.stringify({
          updates: [{ variant_id: targetVar.id, stock_packs: 25 }],
        }),
      }
    );
    assert.equal(stockRes.status, 200);
    const stockJson = (await stockRes.json()) as {
      product: { total_stock_packs: number };
      updated_count: number;
    };
    assert.equal(stockJson.updated_count, 1);
    assert.equal(stockJson.product.total_stock_packs, 25);

    // 7. Edit product adding size '6-7Y' WITHOUT losing existing stock (25) on existing variants!
    const editProdRes = await fetch(`${baseUrl}/api/admin/products/${prodJson.product.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${AUTH_COOKIE_NAME}=${adminToken}`,
      },
      body: JSON.stringify({
        name: 'KIDS COMFORT PRO',
        selected_sizes: ['2-3Y', '4-5Y', '6-7Y'],
        colors: ['BLUE', 'PINK'],
      }),
    });
    assert.equal(editProdRes.status, 200);
    const editJson = (await editProdRes.json()) as {
      product: {
        name: string;
        total_stock_packs: number;
        variants: Array<{ id: string; stock_packs: number }>;
      };
    };
    assert.equal(editJson.product.name, 'KIDS COMFORT PRO');
    assert.equal(editJson.product.variants.length, 6);
    assert.equal(editJson.product.total_stock_packs, 25);
  });

  it('allows ADMIN to delete unused Worker accounts, manage Parties CRUD, and blocks deleting records with history (409)', async () => {
    const adminToken = signAuthToken({ sub: 'admin-1', role: Role.ADMIN, tv: 0 });
    const workerToken = signAuthToken({ sub: 'worker-1', role: Role.WORKER, tv: 0 });

    // Worker cannot delete any account or create/delete parties (403)
    const workerAttempt = await fetch(`${baseUrl}/api/admin/users/worker-history`, {
      method: 'DELETE',
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${workerToken}` },
    });
    assert.equal(workerAttempt.status, 403);

    const workerCreateParty = await fetch(`${baseUrl}/api/admin/parties`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${AUTH_COOKIE_NAME}=${workerToken}`,
      },
      body: JSON.stringify({}),
    });
    assert.equal(workerCreateParty.status, 403);

    // Admin cannot delete its own / any ADMIN account (403: only Super Admin manages admins)
    const adminSelfDelete = await fetch(`${baseUrl}/api/admin/users/admin-1`, {
      method: 'DELETE',
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${adminToken}` },
    });
    assert.equal(adminSelfDelete.status, 403);

    // Admin cannot permanently delete worker-history who has processed orders (409)
    const conflictDelete = await fetch(`${baseUrl}/api/admin/users/worker-history`, {
      method: 'DELETE',
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${adminToken}` },
    });
    assert.equal(conflictDelete.status, 409);

    // Admin cannot permanently delete party with orders (409)
    const partyConflict = await fetch(`${baseUrl}/api/admin/parties/party-with-orders`, {
      method: 'DELETE',
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${adminToken}` },
    });
    assert.equal(partyConflict.status, 409);

    // Admin creates, updates, and deletes an unused Party
    const createPartyRes = await fetch(`${baseUrl}/api/admin/parties`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${AUTH_COOKIE_NAME}=${adminToken}`,
      },
      body: JSON.stringify({
        firm_name: 'Mahalaxmi Stores',
        owner_name: 'Amit Desai',
        mobile: '9822099887',
        gstin: '',
        bill_address: 'Shivaji Peth, Pune',
        ship_address: 'Shivaji Peth, Pune',
        state: 'Maharashtra',
      }),
    });
    assert.equal(createPartyRes.status, 201);
    const createdPartyJson = (await createPartyRes.json()) as { party: { id: string } };

    const delPartyRes = await fetch(
      `${baseUrl}/api/admin/parties/${createdPartyJson.party.id}`,
      {
        method: 'DELETE',
        headers: { Cookie: `${AUTH_COOKIE_NAME}=${adminToken}` },
      }
    );
    assert.equal(delPartyRes.status, 200);

    // Create a fresh unused worker account and permanently delete it (200)
    const createdRes = await fetch(`${baseUrl}/api/admin/users`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `${AUTH_COOKIE_NAME}=${adminToken}`,
      },
      body: JSON.stringify({
        username: 'temp_worker_del',
        password: 'TempUser@123',
        role: 'WORKER',
      }),
    });
    assert.equal(createdRes.status, 201);
    const createdJson = (await createdRes.json()) as { user: { id: string } };

    const okDelete = await fetch(`${baseUrl}/api/admin/users/${createdJson.user.id}`, {
      method: 'DELETE',
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${adminToken}` },
    });
    assert.equal(okDelete.status, 200);
    const okJson = (await okDelete.json()) as { deleted_id: string };
    assert.equal(okJson.deleted_id, createdJson.user.id);

    // Second delete returns 404
    const secondDelete = await fetch(`${baseUrl}/api/admin/users/${createdJson.user.id}`, {
      method: 'DELETE',
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${adminToken}` },
    });
    assert.equal(secondDelete.status, 404);
    assert.ok(mockActivityLogs.some((l) => l.action_type === 'DELETE_USER_ACCOUNT'));
  });
});
