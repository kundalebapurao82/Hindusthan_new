import { Role } from '@prisma/client';
import type { Server as SocketIOServer, Socket } from 'socket.io';
import { getAuthUserById } from '../middleware/auth';
import { AUTH_COOKIE_NAME, verifyAuthToken } from '../utils/jwt';

export interface OrderUpdatedEvent {
  order_id: string;
  order_number: string;
  party_id: string;
  status: string;
  order_type?: string;
}

export interface AuditCreatedEvent {
  id?: string;
  actor_id: string;
  action_type: string;
  entity_type?: string | null;
  entity_id?: string | null;
  details_json?: unknown;
  timestamp: string;
}

let ioInstance: SocketIOServer | null = null;

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = decodeURIComponent(part.slice(idx + 1).trim());
    result[key] = val;
  }
  return result;
}

const tenantRoleRoom = (tenantId: string, role: 'ADMIN' | 'WORKER') =>
  `tenant:${tenantId}:role:${role}`;

export function initSocketHub(io: SocketIOServer): void {
  ioInstance = io;

  io.use(async (socket: Socket, next) => {
    try {
      const cookies = parseCookies(socket.handshake.headers.cookie);
      const token = cookies[AUTH_COOKIE_NAME];
      if (!token) {
        return next(new Error('Authentication required'));
      }

      const payload = verifyAuthToken(token);
      const user = await getAuthUserById(payload.sub);

      if (
        !user ||
        !user.is_active ||
        !user.profile_completed ||
        user.token_version !== payload.tv ||
        (payload.tid !== undefined && payload.tid !== user.tenant_id)
      ) {
        return next(new Error('Session invalid or profile incomplete'));
      }

      socket.data.authUser = user;
      return next();
    } catch {
      return next(new Error('Invalid authentication token'));
    }
  });

  io.on('connection', (socket) => {
    const user = socket.data.authUser as
      | { id: string; tenant_id: string | null; role: Role; username: string }
      | undefined;
    if (!user) {
      socket.disconnect(true);
      return;
    }

    void socket.join(`user:${user.id}`);

    if (user.tenant_id) {
      if (user.role === Role.ADMIN) {
        void socket.join(tenantRoleRoom(user.tenant_id, 'ADMIN'));
      } else if (user.role === Role.WORKER) {
        void socket.join(tenantRoleRoom(user.tenant_id, 'WORKER'));
      }
    }
  });
}

export function emitOrderUpdated(tenantId: string, event: OrderUpdatedEvent): void {
  if (!ioInstance || !tenantId) return;
  ioInstance.to(tenantRoleRoom(tenantId, 'ADMIN')).emit('order:updated', event);
  ioInstance.to(tenantRoleRoom(tenantId, 'WORKER')).emit('order:updated', event);
}

export function emitCatalogUpdated(tenantId: string): void {
  if (!ioInstance || !tenantId) return;
  ioInstance.to(tenantRoleRoom(tenantId, 'ADMIN')).emit('catalog:updated');
  ioInstance.to(tenantRoleRoom(tenantId, 'WORKER')).emit('catalog:updated');
}

export function emitInventoryUpdated(tenantId: string): void {
  if (!ioInstance || !tenantId) return;
  ioInstance.to(tenantRoleRoom(tenantId, 'ADMIN')).emit('inventory:updated');
  ioInstance.to(tenantRoleRoom(tenantId, 'WORKER')).emit('inventory:updated');
}

export function emitPendingUpdated(tenantId: string): void {
  if (!ioInstance || !tenantId) return;
  ioInstance.to(tenantRoleRoom(tenantId, 'ADMIN')).emit('pending:updated');
  ioInstance.to(tenantRoleRoom(tenantId, 'WORKER')).emit('pending:updated');
}

export function emitAuditCreated(tenantId: string, event: AuditCreatedEvent): void {
  if (!ioInstance || !tenantId) return;
  ioInstance.to(tenantRoleRoom(tenantId, 'ADMIN')).emit('audit:created', event);
}

export function emitNotificationCreated(userIds: string[]): void {
  if (!ioInstance) return;
  const uniqueIds = Array.from(new Set(userIds.filter(Boolean)));
  for (const uid of uniqueIds) {
    ioInstance.to(`user:${uid}`).emit('notification:created');
  }
}
