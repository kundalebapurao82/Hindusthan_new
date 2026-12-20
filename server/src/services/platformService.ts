import { TenantStatus } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { invalidateTenantAuthCache } from '../middleware/auth';
import { HttpError } from '../utils/httpError';

const updateStatusSchema = z.object({
  status: z.enum([TenantStatus.TRIAL, TenantStatus.ACTIVE, TenantStatus.SUSPENDED]),
});

export async function listPlatformTenants() {
  const tenants = await prisma.tenant.findMany({
    orderBy: { created_at: 'desc' },
    include: {
      shop_settings: { select: { firm_name: true, gstin: true, state: true } },
      _count: { select: { users: true, sales_invoices: true, parties: true, orders: true } },
    },
  });

  return tenants.map((t) => ({
    id: t.id,
    slug: t.slug,
    shop_name: t.shop_settings?.firm_name ?? t.shop_name,
    owner_name: t.owner_name,
    owner_mobile: t.owner_mobile,
    owner_email: t.owner_email,
    state: t.shop_settings?.state ?? '',
    gstin: t.shop_settings?.gstin ?? '',
    plan: t.plan,
    status: t.status,
    trial_ends_at: t.trial_ends_at,
    created_at: t.created_at,
    staff_count: t._count.users,
    invoice_count: t._count.sales_invoices,
    party_count: t._count.parties,
    order_count: t._count.orders,
  }));
}

export async function updatePlatformTenantStatus(tenantId: string, rawBody: unknown) {
  const parsed = updateStatusSchema.parse(rawBody);
  const existing = await prisma.tenant.findUnique({ where: { id: tenantId } });
  if (!existing) throw new HttpError(404, 'Tenant not found');

  const updated = await prisma.tenant.update({
    where: { id: tenantId },
    data: { status: parsed.status },
  });
  invalidateTenantAuthCache(tenantId);
  return updated;
}
