import { prisma } from '../lib/prisma';
import { emitAuditCreated } from '../lib/socketHub';
import { HttpError } from '../utils/httpError';
import { partyUpsertSchema } from '../validators/authSchemas';

export async function listParties(
  tenantId: string,
  options: { includeInactive?: boolean; search?: string; includeCounts?: boolean } = {}
) {
  const q = options.search?.trim();
  const includeCounts = options.includeCounts !== false;
  const parties = await prisma.party.findMany({
    where: {
      tenant_id: tenantId,
      ...(options.includeInactive ? {} : { is_active: true }),
      ...(q
        ? {
            OR: [
              { firm_name: { contains: q, mode: 'insensitive' } },
              { owner_name: { contains: q, mode: 'insensitive' } },
              { mobile: { contains: q, mode: 'insensitive' } },
              { state: { contains: q, mode: 'insensitive' } },
              { gstin: { contains: q, mode: 'insensitive' } },
            ],
          }
        : {}),
    },
    ...(includeCounts
      ? {
          include: {
            _count: {
              select: { orders: true, pending_items: true },
            },
          },
        }
      : {}),
    orderBy: [{ is_active: 'desc' }, { firm_name: 'asc' }],
  });

  return parties.map((p) => {
    const counts = (p as { _count?: { orders: number; pending_items: number } })._count;
    return {
      id: p.id,
      firm_name: p.firm_name,
      owner_name: p.owner_name,
      mobile: p.mobile,
      email: p.email,
      gstin: p.gstin,
      bill_address: p.bill_address,
      ship_address: p.ship_address,
      city: p.city,
      state: p.state,
      opening_balance: Number(p.opening_balance),
      opening_balance_type: p.opening_balance_type,
      credit_days: p.credit_days,
      shop_id_opt: p.shop_id_opt,
      is_active: p.is_active,
      orders_count: counts?.orders ?? 0,
      pending_count: counts?.pending_items ?? 0,
      created_at: p.created_at,
      updated_at: p.updated_at,
    };
  });
}

export async function createPartyRecord(tenantId: string, rawBody: unknown, actorId: string) {
  const parsed = partyUpsertSchema.parse(rawBody);

  const created = await prisma.$transaction(async (tx) => {
    const party = await tx.party.create({
      data: {
        tenant_id: tenantId,
        firm_name: parsed.firm_name,
        owner_name: parsed.owner_name,
        mobile: parsed.mobile,
        email: parsed.email ?? null,
        gstin: parsed.gstin ?? '',
        bill_address: parsed.bill_address,
        ship_address: parsed.ship_address,
        city: parsed.city,
        state: parsed.state,
        opening_balance: parsed.opening_balance,
        opening_balance_type: parsed.opening_balance_type,
        credit_days: parsed.credit_days,
        shop_id_opt: parsed.shop_id_opt ?? null,
        is_active: parsed.is_active ?? true,
      },
    });

    const logEntry = await tx.activityLog.create({
      data: {
        tenant_id: tenantId,
        actor_id: actorId,
        action_type: 'CREATE_PARTY',
        entity_type: 'PARTY',
        entity_id: party.id,
        details_json: {
          firm_name: party.firm_name,
          state: party.state,
          gstin: party.gstin,
        },
      },
    });

    return { party, logEntry };
  });

  emitAuditCreated(tenantId, {
    id: created.logEntry.id,
    actor_id: actorId,
    action_type: 'CREATE_PARTY',
    entity_type: 'PARTY',
    entity_id: created.party.id,
    details_json: created.logEntry.details_json,
    timestamp: created.logEntry.timestamp.toISOString(),
  });

  return {
    ...created.party,
    orders_count: 0,
    pending_count: 0,
  };
}

export async function updatePartyRecord(
  tenantId: string,
  partyId: string,
  rawBody: unknown,
  actorId: string
) {
  const existing = await prisma.party.findFirst({
    where: { id: partyId, tenant_id: tenantId },
  });
  if (!existing) {
    throw new HttpError(404, 'Party not found');
  }

  const parsed = partyUpsertSchema.parse(rawBody);

  const updated = await prisma.$transaction(async (tx) => {
    const party = await tx.party.update({
      where: { id: partyId },
      data: {
        firm_name: parsed.firm_name,
        owner_name: parsed.owner_name,
        mobile: parsed.mobile,
        email: parsed.email ?? null,
        gstin: parsed.gstin ?? '',
        bill_address: parsed.bill_address,
        ship_address: parsed.ship_address,
        city: parsed.city,
        state: parsed.state,
        opening_balance: parsed.opening_balance,
        opening_balance_type: parsed.opening_balance_type,
        credit_days: parsed.credit_days,
        shop_id_opt: parsed.shop_id_opt ?? null,
        ...(parsed.is_active !== undefined ? { is_active: parsed.is_active } : {}),
      },
      include: {
        _count: { select: { orders: true, pending_items: true } },
      },
    });

    const logEntry = await tx.activityLog.create({
      data: {
        tenant_id: tenantId,
        actor_id: actorId,
        action_type: 'UPDATE_PARTY',
        entity_type: 'PARTY',
        entity_id: party.id,
        details_json: {
          firm_name: party.firm_name,
          is_active: party.is_active,
        },
      },
    });

    return { party, logEntry };
  });

  emitAuditCreated(tenantId, {
    id: updated.logEntry.id,
    actor_id: actorId,
    action_type: 'UPDATE_PARTY',
    entity_type: 'PARTY',
    entity_id: partyId,
    details_json: updated.logEntry.details_json,
    timestamp: updated.logEntry.timestamp.toISOString(),
  });

  return {
    ...updated.party,
    orders_count: updated.party._count.orders,
    pending_count: updated.party._count.pending_items,
  };
}

export async function deletePartyRecord(tenantId: string, partyId: string, actorId: string) {
  const res = await prisma.$transaction(async (tx) => {
    const existing = await tx.party.findFirst({
      where: { id: partyId, tenant_id: tenantId },
      select: { id: true, firm_name: true },
    });
    if (!existing) {
      throw new HttpError(404, 'Party not found');
    }

    const [ordersCount, pendingCount] = await Promise.all([
      tx.order.count({ where: { party_id: partyId, tenant_id: tenantId } }),
      tx.pendingOrderItem.count({ where: { party_id: partyId, tenant_id: tenantId } }),
    ]);

    if (ordersCount > 0 || pendingCount > 0) {
      throw new HttpError(
        409,
        'Cannot permanently delete this party because it has existing orders or tax invoices. Deactivate it instead to preserve billing records.'
      );
    }

    await tx.party.delete({ where: { id: partyId } });

    const logEntry = await tx.activityLog.create({
      data: {
        tenant_id: tenantId,
        actor_id: actorId,
        action_type: 'DELETE_PARTY',
        entity_type: 'PARTY',
        entity_id: partyId,
        details_json: { firm_name: existing.firm_name },
      },
    });

    return { existing, logEntry };
  });

  emitAuditCreated(tenantId, {
    id: res.logEntry.id,
    actor_id: actorId,
    action_type: 'DELETE_PARTY',
    entity_type: 'PARTY',
    entity_id: partyId,
    details_json: res.logEntry.details_json,
    timestamp: res.logEntry.timestamp.toISOString(),
  });

  return { deleted_id: partyId, firm_name: res.existing.firm_name };
}
