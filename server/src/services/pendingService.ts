import { prisma } from '../lib/prisma';
import { emitAuditCreated, emitPendingUpdated } from '../lib/socketHub';
import { HttpError } from '../utils/httpError';
import { deletePendingQueueItem } from './fulfillmentService';

export interface MasterPendingFilters {
  partyId?: string;
  productId?: string;
  size?: string;
  search?: string;
}

export async function countMasterPendingItems(tenantId: string): Promise<number> {
  return prisma.pendingOrderItem.count({
    where: { tenant_id: tenantId, unfulfilled_packs: { gt: 0 } },
  });
}

export async function listMasterPendingItems(tenantId: string, filters: MasterPendingFilters = {}) {
  const rows = await prisma.pendingOrderItem.findMany({
    where: { tenant_id: tenantId, unfulfilled_packs: { gt: 0 } },
    include: {
      order: {
        select: {
          id: true,
          order_number: true,
          status: true,
          created_at: true,
        },
      },
      party: {
        select: {
          id: true,
          firm_name: true,
          owner_name: true,
          mobile: true,
        },
      },
      variant: {
        select: {
          id: true,
          color: true,
          size: true,
          stock_packs: true,
          product: {
            select: {
              id: true,
              name: true,
              pieces_per_pack: true,
              image_urls: true,
              company: {
                select: {
                  id: true,
                  name: true,
                },
              },
            },
          },
        },
      },
    },
    orderBy: { created_at: 'desc' },
  });

  const partyMap = new Map<string, { id: string; firmName: string; ownerName: string }>();
  const productMap = new Map<
    string,
    { id: string; name: string; companyName: string }
  >();
  const sizeSet = new Set<string>();

  for (const r of rows) {
    if (!partyMap.has(r.party.id)) {
      partyMap.set(r.party.id, {
        id: r.party.id,
        firmName: r.party.firm_name,
        ownerName: r.party.owner_name,
      });
    }
    const p = r.variant.product;
    if (!productMap.has(p.id)) {
      productMap.set(p.id, {
        id: p.id,
        name: p.name,
        companyName: p.company.name,
      });
    }
    sizeSet.add(r.variant.size);
  }

  const partyOptions = Array.from(partyMap.values()).sort((a, b) =>
    a.firmName.localeCompare(b.firmName)
  );
  const productOptions = Array.from(productMap.values()).sort((a, b) => {
    const compCmp = a.companyName.localeCompare(b.companyName);
    return compCmp !== 0 ? compCmp : a.name.localeCompare(b.name);
  });
  const sizeOptions = Array.from(sizeSet).sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true })
  );

  const q = filters.search?.trim().toLowerCase() ?? '';
  const filtered = rows.filter((r) => {
    if (filters.partyId && r.party_id !== filters.partyId) return false;
    if (filters.productId && r.variant.product.id !== filters.productId) return false;
    if (filters.size && r.variant.size !== filters.size) return false;
    if (q) {
      const firmName = r.party.firm_name.toLowerCase();
      const ownerName = r.party.owner_name.toLowerCase();
      const orderNo = r.order.order_number.toLowerCase();
      const prodName = r.variant.product.name.toLowerCase();
      const compName = r.variant.product.company.name.toLowerCase();
      const color = r.variant.color.toLowerCase();
      const size = r.variant.size.toLowerCase();
      if (
        !firmName.includes(q) &&
        !ownerName.includes(q) &&
        !orderNo.includes(q) &&
        !prodName.includes(q) &&
        !compName.includes(q) &&
        !color.includes(q) &&
        !size.includes(q)
      ) {
        return false;
      }
    }
    return true;
  });

  const items = filtered.map((r) => ({
    id: r.id,
    unfulfilledPacks: r.unfulfilled_packs,
    createdAt: r.created_at,
    order: {
      id: r.order.id,
      orderCode: r.order.order_number,
      status: r.order.status,
    },
    party: {
      id: r.party.id,
      firmName: r.party.firm_name,
      ownerName: r.party.owner_name,
      mobile: r.party.mobile,
    },
    variant: {
      id: r.variant.id,
      color: r.variant.color,
      size: r.variant.size,
      stockPacks: r.variant.stock_packs,
      product: {
        id: r.variant.product.id,
        name: r.variant.product.name,
        piecesPerPack: r.variant.product.pieces_per_pack,
        imageUrls: r.variant.product.image_urls ?? [],
        company: {
          id: r.variant.product.company.id,
          name: r.variant.product.company.name,
        },
      },
    },
  }));

  return {
    items,
    filters: {
      parties: partyOptions,
      products: productOptions,
      sizes: sizeOptions,
    },
    summary: {
      totalPendingPacks: items.reduce((s, i) => s + i.unfulfilledPacks, 0),
      totalParties: new Set(items.map((i) => i.party.id)).size,
      totalProducts: new Set(items.map((i) => i.variant.product.id)).size,
      totalActiveParties: partyOptions.length,
      totalActiveProducts: productOptions.length,
      totalActivePacks: rows.reduce((s, r) => s + r.unfulfilled_packs, 0),
    },
  };
}

export async function deleteMasterPendingItem(tenantId: string, pendingItemId: string, actorId: string) {
  return deletePendingQueueItem(tenantId, pendingItemId, actorId);
}

export async function deletePendingItemsByParty(
  tenantId: string,
  partyId: string,
  actorId: string,
  scope: { productId?: string; size?: string } = {}
) {
  const res = await prisma.$transaction(async (tx) => {
    const matches = await tx.pendingOrderItem.findMany({
      where: {
        tenant_id: tenantId,
        party_id: partyId,
        ...(scope.productId || scope.size
          ? {
              variant: {
                ...(scope.productId ? { product_id: scope.productId } : {}),
                ...(scope.size ? { size: scope.size } : {}),
              },
            }
          : {}),
      },
      include: {
        party: {
          select: { firm_name: true },
        },
      },
    });

    if (matches.length === 0) {
      throw new HttpError(404, 'No pending items found for this party');
    }

    const matchIds = matches.map((m) => m.id);
    const clearedPacks = matches.reduce((s, m) => s + m.unfulfilled_packs, 0);
    const firmName = matches[0].party.firm_name;

    await tx.pendingOrderItem.deleteMany({
      where: { id: { in: matchIds }, tenant_id: tenantId },
    });

    const logEntry = await tx.activityLog.create({
      data: {
        tenant_id: tenantId,
        actor_id: actorId,
        action_type: 'DELETE_PENDING_ITEM',
        entity_type: 'PARTY',
        entity_id: partyId,
        details_json: {
          scope: 'PARTY',
          party_firm_name: firmName,
          cleared_items_count: matchIds.length,
          cleared_packs: clearedPacks,
          ...(scope.productId ? { product_id: scope.productId } : {}),
          ...(scope.size ? { size: scope.size } : {}),
        },
      },
    });

    return {
      deletedCount: matchIds.length,
      clearedPacks,
      logEntry,
    };
  });

  emitPendingUpdated(tenantId);
  emitAuditCreated(tenantId, {
    id: res.logEntry.id,
    actor_id: actorId,
    action_type: 'DELETE_PENDING_ITEM',
    entity_type: 'PARTY',
    entity_id: partyId,
    details_json: res.logEntry.details_json,
    timestamp: new Date().toISOString(),
  });

  return {
    deletedCount: res.deletedCount,
    clearedPacks: res.clearedPacks,
  };
}

export async function deletePendingItemsByProduct(
  tenantId: string,
  productId: string,
  actorId: string,
  scope: { partyId?: string; size?: string } = {}
) {
  const res = await prisma.$transaction(async (tx) => {
    const matches = await tx.pendingOrderItem.findMany({
      where: {
        tenant_id: tenantId,
        ...(scope.partyId ? { party_id: scope.partyId } : {}),
        variant: {
          product_id: productId,
          ...(scope.size ? { size: scope.size } : {}),
        },
      },
      include: {
        variant: {
          select: {
            product: {
              select: {
                name: true,
                company: { select: { name: true } },
              },
            },
          },
        },
      },
    });

    if (matches.length === 0) {
      throw new HttpError(404, 'No pending items found for this product');
    }

    const matchIds = matches.map((m) => m.id);
    const clearedPacks = matches.reduce((s, m) => s + m.unfulfilled_packs, 0);
    const prodName = matches[0].variant.product.name;
    const compName = matches[0].variant.product.company.name;

    await tx.pendingOrderItem.deleteMany({
      where: { id: { in: matchIds }, tenant_id: tenantId },
    });

    const logEntry = await tx.activityLog.create({
      data: {
        tenant_id: tenantId,
        actor_id: actorId,
        action_type: 'DELETE_PENDING_ITEM',
        entity_type: 'PRODUCT',
        entity_id: productId,
        details_json: {
          scope: 'PRODUCT',
          company_name: compName,
          product_name: prodName,
          cleared_items_count: matchIds.length,
          cleared_packs: clearedPacks,
          ...(scope.partyId ? { party_id: scope.partyId } : {}),
          ...(scope.size ? { size: scope.size } : {}),
        },
      },
    });

    return {
      deletedCount: matchIds.length,
      clearedPacks,
      logEntry,
    };
  });

  emitPendingUpdated(tenantId);
  emitAuditCreated(tenantId, {
    id: res.logEntry.id,
    actor_id: actorId,
    action_type: 'DELETE_PENDING_ITEM',
    entity_type: 'PRODUCT',
    entity_id: productId,
    details_json: res.logEntry.details_json,
    timestamp: new Date().toISOString(),
  });

  return {
    deletedCount: res.deletedCount,
    clearedPacks: res.clearedPacks,
  };
}
