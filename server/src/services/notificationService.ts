import { Role } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { emitNotificationCreated } from '../lib/socketHub';
import { HttpError } from '../utils/httpError';

export interface NotificationDto {
  id: string;
  user_id: string;
  type: string;
  title: string;
  message: string;
  target_path: string;
  order_id: string | null;
  is_read: boolean;
  created_at: Date;
}

const STAFF_NOTIFICATION_TYPES = [
  'ORDER_CREATED',
  'ORDER_BILLED',
  'ORDER_DISPATCHED',
] as const;

export async function listUserNotifications(tenantId: string, userId: string) {
  const allowedTypes = [...STAFF_NOTIFICATION_TYPES];
  const [notifications, unreadCount] = await Promise.all([
    prisma.notification.findMany({
      where: { tenant_id: tenantId, user_id: userId, type: { in: allowedTypes } },
      orderBy: { created_at: 'desc' },
      take: 50,
    }),
    prisma.notification.count({
      where: { tenant_id: tenantId, user_id: userId, is_read: false, type: { in: allowedTypes } },
    }),
  ]);

  return {
    notifications,
    unread_count: unreadCount,
  };
}

export async function markNotificationRead(tenantId: string, userId: string, notificationId: string) {
  const allowedTypes = [...STAFF_NOTIFICATION_TYPES];
  const existing = await prisma.notification.findFirst({
    where: { id: notificationId, tenant_id: tenantId, user_id: userId, type: { in: allowedTypes } },
    select: { id: true, is_read: true },
  });

  if (!existing) {
    throw new HttpError(404, 'Notification not found');
  }

  if (!existing.is_read) {
    await prisma.notification.updateMany({
      where: { id: notificationId, tenant_id: tenantId, user_id: userId },
      data: { is_read: true },
    });
  }

  const unreadCount = await prisma.notification.count({
    where: { tenant_id: tenantId, user_id: userId, is_read: false, type: { in: allowedTypes } },
  });

  return { ok: true, unread_count: unreadCount };
}

export async function markAllNotificationsRead(tenantId: string, userId: string) {
  const allowedTypes = [...STAFF_NOTIFICATION_TYPES];
  await prisma.notification.updateMany({
    where: { tenant_id: tenantId, user_id: userId, is_read: false, type: { in: allowedTypes } },
    data: { is_read: true },
  });

  return { ok: true, unread_count: 0 };
}

export async function markNotificationsSeenByContext(
  tenantId: string,
  userId: string,
  context: {
    orderId?: string;
    orderIds?: string[];
    types?: string[];
  }
) {
  try {
    const allowedSet = new Set<string>(STAFF_NOTIFICATION_TYPES);
    const requestedTypes =
      context.types && context.types.length > 0
        ? context.types.filter((t) => allowedSet.has(t))
        : [...allowedSet];

    if (requestedTypes.length === 0) {
      return { ok: true, updated_count: 0, unread_count: 0 };
    }

    let where:
      | {
          tenant_id: string;
          user_id: string;
          is_read: boolean;
          type: { in: string[] };
          order_id: string | { in: string[] };
        }
      | null = null;

    if (context.orderId) {
      where = {
        tenant_id: tenantId,
        user_id: userId,
        is_read: false,
        order_id: context.orderId,
        type: { in: requestedTypes },
      };
    } else if (context.orderIds && context.orderIds.length > 0) {
      where = {
        tenant_id: tenantId,
        user_id: userId,
        is_read: false,
        order_id: { in: context.orderIds },
        type: { in: requestedTypes },
      };
    }

    let updatedCount = 0;
    if (where && typeof prisma.notification?.updateMany === 'function') {
      const res = await prisma.notification.updateMany({
        where,
        data: { is_read: true },
      });
      updatedCount = res.count;
      if (updatedCount > 0) {
        emitNotificationCreated([userId]);
      }
    }

    const unreadCount =
      typeof prisma.notification?.count === 'function'
        ? await prisma.notification.count({
            where: { tenant_id: tenantId, user_id: userId, is_read: false, type: { in: [...allowedSet] } },
          })
        : 0;

    return { ok: true, updated_count: updatedCount, unread_count: unreadCount };
  } catch (err) {
    console.error('Failed to mark contextual notifications seen:', err);
    return { ok: true, updated_count: 0, unread_count: 0 };
  }
}

async function resolvePartyFirmName(tenantId: string, partyId: string): Promise<string> {
  try {
    const party = await prisma.party.findFirst({
      where: { id: partyId, tenant_id: tenantId },
      select: { firm_name: true },
    });
    return party?.firm_name?.trim() || 'Party';
  } catch {
    return 'Party';
  }
}

export async function notifyStaffUsers(params: {
  tenantId: string;
  type: string;
  title: string;
  message: string;
  staffOrdersQuery: string;
  orderId?: string;
  markReadForActorId?: string;
}): Promise<void> {
  try {
    const staff = await prisma.user.findMany({
      where: {
        tenant_id: params.tenantId,
        role: { in: [Role.ADMIN, Role.WORKER] },
        is_active: true,
        profile_completed: true,
      },
      select: { id: true, role: true },
    });

    if (staff.length === 0) return;

    await prisma.notification.createMany({
      data: staff.map((u) => ({
        tenant_id: params.tenantId,
        user_id: u.id,
        type: params.type,
        title: params.title,
        message: params.message,
        target_path:
          (u.role === Role.WORKER ? '/worker/orders' : '/admin/orders') +
          params.staffOrdersQuery,
        order_id: params.orderId ?? null,
        is_read: Boolean(params.markReadForActorId && u.id === params.markReadForActorId),
      })),
    });

    emitNotificationCreated(staff.map((u) => u.id));
  } catch (err) {
    console.error('Failed to persist staff notifications:', err);
  }
}

export async function notifyOrderCreated(params: {
  tenantId: string;
  orderId: string;
  orderNumber: string;
  partyId: string;
  firmName?: string;
  totalPacks: number;
  actorId?: string;
}): Promise<void> {
  const firmName = params.firmName?.trim() || (await resolvePartyFirmName(params.tenantId, params.partyId));
  await notifyStaffUsers({
    tenantId: params.tenantId,
    type: 'ORDER_CREATED',
    title: 'New Order Ready to Bill',
    message: `Order ${params.orderNumber} created for ${firmName} (${params.totalPacks} packs) — ready for billing.`,
    staffOrdersQuery: '?status=TO_BILL',
    orderId: params.orderId,
    markReadForActorId: params.actorId,
  });
}

export async function notifyOrderBilled(params: {
  tenantId: string;
  orderId: string;
  orderNumber: string;
  partyId: string;
  firmName?: string;
  invoiceNo: string;
  grandTotal: number;
  actorId?: string;
}): Promise<void> {
  const firmName = params.firmName?.trim() || (await resolvePartyFirmName(params.tenantId, params.partyId));
  const formattedTotal = params.grandTotal.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

  await notifyStaffUsers({
    tenantId: params.tenantId,
    type: 'ORDER_BILLED',
    title: 'Order Billed',
    message: `Order ${params.orderNumber} for ${firmName} billed — Invoice #${params.invoiceNo} (₹${formattedTotal}).`,
    staffOrdersQuery: '?status=BILLED',
    orderId: params.orderId,
    markReadForActorId: params.actorId,
  });
}

export async function notifyOrderDispatched(params: {
  tenantId: string;
  orderId: string;
  orderNumber: string;
  partyId: string;
  firmName?: string;
  noOfParcels?: number | null;
  transportName?: string | null;
  actorId?: string;
}): Promise<void> {
  const firmName = params.firmName?.trim() || (await resolvePartyFirmName(params.tenantId, params.partyId));
  const transportText = params.transportName?.trim()
    ? ` via ${params.transportName.trim()}`
    : '';
  const parcelText =
    params.noOfParcels && params.noOfParcels > 0
      ? ` (${params.noOfParcels} parcel${params.noOfParcels === 1 ? '' : 's'})`
      : '';

  await notifyStaffUsers({
    tenantId: params.tenantId,
    type: 'ORDER_DISPATCHED',
    title: 'Order Dispatched',
    message: `Order ${params.orderNumber} for ${firmName} dispatched${transportText}${parcelText}.`,
    staffOrdersQuery: '?status=DISPATCHED',
    orderId: params.orderId,
    markReadForActorId: params.actorId,
  });
}
