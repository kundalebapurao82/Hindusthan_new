import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { Role } from '@prisma/client';
import { Server as SocketIOServer } from 'socket.io';
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client';
import { createApp } from '../src/app';
import { prisma } from '../src/lib/prisma';
import {
  emitAuditCreated,
  emitInventoryUpdated,
  emitOrderUpdated,
  initSocketHub,
} from '../src/lib/socketHub';
import { AUTH_COOKIE_NAME, signAuthToken } from '../src/utils/jwt';
import {
  notifyOrderBilled,
  notifyOrderCreated,
  notifyOrderDispatched,
} from '../src/services/notificationService';

describe('Module 7: Real-Time Socket.IO Sync, Staff Notifications & Admin Audit Trail', () => {
  let server: http.Server;
  let ioServer: SocketIOServer;
  let baseUrl = '';

  const mockUsers = new Map<string, Record<string, unknown>>();
  const mockAuditLogs = [
    {
      id: 'log-1',
      actor_id: 'worker-1',
      action_type: 'BILL_ORDER',
      entity_type: 'ORDER',
      entity_id: 'ord-1',
      details_json: { order_number: 'ORD-20261216-0001' },
      timestamp: new Date(),
      actor: {
        id: 'worker-1',
        username: 'worker01',
        role: Role.WORKER,
        worker_profile: { full_name: 'Suresh Kale' },
      },
    },
  ];

  const mockNotifications: Array<{
    id: string;
    user_id: string;
    type: string;
    title: string;
    message: string;
    target_path: string;
    order_id: string | null;
    is_read: boolean;
    created_at: Date;
  }> = [];

  const orig = {
    userFindUnique: prisma.user.findUnique,
    userFindMany: prisma.user.findMany,
    partyFindUnique: prisma.party.findUnique,
    partyFindFirst: prisma.party.findFirst,
    notifFindMany: prisma.notification.findMany,
    notifFindFirst: prisma.notification.findFirst,
    notifCount: prisma.notification.count,
    notifCreate: prisma.notification.create,
    notifCreateMany: prisma.notification.createMany,
    notifUpdateMany: prisma.notification.updateMany,
    notifDeleteMany: prisma.notification.deleteMany,
    activityFindMany: prisma.activityLog.findMany,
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

    (prisma.user as unknown as Record<string, unknown>).findMany = async (args?: {
      where?: { role?: Role | { in?: Role[] }; is_active?: boolean; profile_completed?: boolean };
    }) => {
      const roleFilter = args?.where?.role;
      const roles =
        typeof roleFilter === 'string'
          ? [roleFilter]
          : roleFilter && typeof roleFilter === 'object'
            ? roleFilter.in
            : undefined;
      return Array.from(mockUsers.values()).filter(
        (u) => !roles || roles.includes(u.role as Role)
      );
    };

    (prisma.party as unknown as Record<string, unknown>).findUnique = async () => ({
      firm_name: 'Sports wear',
    });
    (prisma.party as unknown as Record<string, unknown>).findFirst = async () => ({
      firm_name: 'Sports wear',
    });

    (prisma.notification as unknown as Record<string, unknown>).findMany = async (args: {
      where: { user_id: string; type?: { in?: string[] } };
      take?: number;
    }) =>
      mockNotifications
        .filter(
          (n) =>
            n.user_id === args.where.user_id &&
            (!args.where.type?.in || args.where.type.in.includes(n.type))
        )
        .sort((a, b) => b.created_at.getTime() - a.created_at.getTime())
        .slice(0, args.take ?? 50);

    (prisma.notification as unknown as Record<string, unknown>).findFirst = async (args: {
      where: { id: string; user_id: string };
    }) =>
      mockNotifications.find(
        (n) => n.id === args.where.id && n.user_id === args.where.user_id
      ) ?? null;

    (prisma.notification as unknown as Record<string, unknown>).count = async (args: {
      where: { user_id: string; is_read?: boolean; type?: { in?: string[] } };
    }) =>
      mockNotifications.filter(
        (n) =>
          n.user_id === args.where.user_id &&
          (args.where.is_read === undefined || n.is_read === args.where.is_read) &&
          (!args.where.type?.in || args.where.type.in.includes(n.type))
      ).length;

    (prisma.notification as unknown as Record<string, unknown>).createMany = async (args: {
      data: Array<{
        user_id: string;
        type: string;
        title: string;
        message: string;
        target_path: string;
        order_id?: string | null;
      }>;
    }) => {
      for (const item of args.data) {
        mockNotifications.push({
          id: `notif-${mockNotifications.length + 1}`,
          user_id: item.user_id,
          type: item.type,
          title: item.title,
          message: item.message,
          target_path: item.target_path,
          order_id: item.order_id ?? null,
          is_read: false,
          created_at: new Date(),
        });
      }
      return { count: args.data.length };
    };

    (prisma.notification as unknown as Record<string, unknown>).updateMany = async (args: {
      where: { id?: string; user_id: string };
      data: { is_read: boolean };
    }) => {
      let count = 0;
      for (const n of mockNotifications) {
        if (n.user_id === args.where.user_id && (!args.where.id || n.id === args.where.id)) {
          n.is_read = args.data.is_read;
          count += 1;
        }
      }
      return { count };
    };

    (prisma.notification as unknown as Record<string, unknown>).deleteMany = async () => ({
      count: 0,
    });

    (prisma.activityLog as unknown as Record<string, unknown>).findMany = async () => mockAuditLogs;

    const app = createApp();
    server = http.createServer(app);
    ioServer = new SocketIOServer(server);
    initSocketHub(ioServer);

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
    prisma.notification.findMany = orig.notifFindMany;
    prisma.notification.findFirst = orig.notifFindFirst;
    prisma.notification.count = orig.notifCount;
    prisma.notification.create = orig.notifCreate;
    prisma.notification.createMany = orig.notifCreateMany;
    prisma.notification.updateMany = orig.notifUpdateMany;
    prisma.notification.deleteMany = orig.notifDeleteMany;
    prisma.activityLog.findMany = orig.activityFindMany;

    await new Promise<void>((resolve) => {
      ioServer.close(() => resolve());
    });
  });

  it('routes real-time Socket.IO events to Admin & Worker rooms and creates staff notifications', async () => {
    const adminToken = signAuthToken({ sub: 'admin-1', role: Role.ADMIN, tv: 0, tid: 'tenant-1' });
    const workerToken = signAuthToken({ sub: 'worker-1', role: Role.WORKER, tv: 0, tid: 'tenant-1' });

    const adminSocket: ClientSocket = ioClient(baseUrl, {
      extraHeaders: { Cookie: `${AUTH_COOKIE_NAME}=${adminToken}` },
      transports: ['websocket'],
    });
    const workerSocket: ClientSocket = ioClient(baseUrl, {
      extraHeaders: { Cookie: `${AUTH_COOKIE_NAME}=${workerToken}` },
      transports: ['websocket'],
    });

    await Promise.all([
      new Promise<void>((resolve) => adminSocket.once('connect', () => resolve())),
      new Promise<void>((resolve) => workerSocket.once('connect', () => resolve())),
    ]);

    const adminReceivedOrder = new Promise<Record<string, unknown>>((resolve) =>
      adminSocket.once('order:updated', (p) => resolve(p as Record<string, unknown>))
    );
    const workerReceivedInv = new Promise<void>((resolve) =>
      workerSocket.once('inventory:updated', () => resolve())
    );
    const adminReceivedAudit = new Promise<void>((resolve) =>
      adminSocket.once('audit:created', () => resolve())
    );

    emitOrderUpdated('tenant-1', {
      order_id: 'ord-1',
      order_number: 'ORD-20261216-0001',
      party_id: 'party-1',
      status: 'BILLED',
    });
    emitInventoryUpdated('tenant-1');
    emitAuditCreated('tenant-1', {
      id: 'log-2',
      actor_id: 'worker-1',
      action_type: 'BILL_ORDER',
      entity_type: 'ORDER',
      entity_id: 'ord-1',
      details_json: {},
      timestamp: new Date().toISOString(),
    });

    const payload = await adminReceivedOrder;
    assert.equal(payload.status, 'BILLED');
    await Promise.all([workerReceivedInv, adminReceivedAudit]);

    adminSocket.disconnect();
    workerSocket.disconnect();

    await notifyOrderCreated({
      tenantId: 'tenant-1',
      orderId: 'ord-1',
      orderNumber: 'ORD-20261216-0001',
      partyId: 'party-1',
      totalPacks: 5,
      actorId: 'worker-1',
    });
    await notifyOrderBilled({
      tenantId: 'tenant-1',
      orderId: 'ord-1',
      orderNumber: 'ORD-20261216-0001',
      partyId: 'party-1',
      firmName: 'Sports wear',
      invoiceNo: '401/26-27',
      grandTotal: 1500,
      actorId: 'worker-1',
    });
    await notifyOrderDispatched({
      tenantId: 'tenant-1',
      orderId: 'ord-1',
      orderNumber: 'ORD-20261216-0001',
      partyId: 'party-1',
      noOfParcels: 2,
      transportName: 'VRL',
      actorId: 'admin-1',
    });

    const listRes = await fetch(`${baseUrl}/api/notifications`, {
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${adminToken}` },
    });
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as {
      notifications: Array<{ id: string; type: string; target_path: string }>;
      unread_count: number;
    };
    assert.ok(listJson.notifications.length >= 2);
    assert.ok(listJson.unread_count >= 2);
  });

  it('serves audit logs strictly to ADMIN and returns 403 for WORKER', async () => {
    const workerToken = signAuthToken({ sub: 'worker-1', role: Role.WORKER, tv: 0 });
    const adminToken = signAuthToken({ sub: 'admin-1', role: Role.ADMIN, tv: 0 });

    const workerAudit = await fetch(`${baseUrl}/api/admin/audit-logs`, {
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${workerToken}` },
    });
    assert.equal(workerAudit.status, 403);

    const adminAudit = await fetch(`${baseUrl}/api/admin/audit-logs`, {
      headers: { Cookie: `${AUTH_COOKIE_NAME}=${adminToken}` },
    });
    assert.equal(adminAudit.status, 200);
    const json = (await adminAudit.json()) as { logs: Array<{ action_type: string }> };
    assert.equal(json.logs[0].action_type, 'BILL_ORDER');
  });
});
