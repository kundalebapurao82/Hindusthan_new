import { Prisma, Role } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { invalidateAuthUserCache } from '../middleware/auth';
import { emitAuditCreated } from '../lib/socketHub';
import { HttpError } from '../utils/httpError';
import { roleHasPermission, type Permission } from './permissions';

/** Which permission is needed to manage accounts of a given role inside a tenant. */
export function permissionForManagingRole(role: Role): Permission {
  if (role === Role.WORKER) return 'workers.manage';
  return 'admins.manage';
}

export async function manageableRoles(actorRole: Role, tenantId: string): Promise<Role[]> {
  const roles: Role[] = [];
  for (const role of [Role.WORKER, Role.ADMIN] as const) {
    if (await roleHasPermission(actorRole, permissionForManagingRole(role), tenantId)) {
      roles.push(role);
    }
  }
  return roles;
}

/**
 * Prevents privilege escalation: shop staff can never create or alter SUPER_ADMIN accounts,
 * cannot modify their own account from User Management, and cannot remove the last active Admin.
 */
export async function assertCanManageRole(
  actor: { id: string; role: Role; tenantId: string },
  targetRole: Role,
  targetId?: string
) {
  if (targetId && targetId === actor.id) {
    throw new HttpError(403, 'You cannot change your own account from User Management');
  }
  if (targetRole === Role.SUPER_ADMIN) {
    throw new HttpError(403, 'Platform Super Admin accounts cannot be managed from a shop workspace');
  }
  if (!(await roleHasPermission(actor.role, permissionForManagingRole(targetRole), actor.tenantId))) {
    throw new HttpError(403, `Forbidden: you cannot manage ${targetRole.replace('_', ' ')} accounts`);
  }
}

async function assertNotLastTenantAdmin(
  tx: Prisma.TransactionClient,
  tenantId: string,
  targetId: string
) {
  const activeAdmins = await tx.user.count({
    where: {
      tenant_id: tenantId,
      role: Role.ADMIN,
      is_active: true,
      NOT: { id: targetId },
    },
  });
  if (activeAdmins === 0) {
    throw new HttpError(409, 'At least one active Shop Admin account must remain');
  }
}

export async function guardTenantAdminRemoval(
  tenantId: string,
  targetId: string,
  targetRole: Role
) {
  if (targetRole !== Role.ADMIN) return;
  await prisma.$transaction((tx) => assertNotLastTenantAdmin(tx, tenantId, targetId));
}

export async function changeUserRole(
  actor: { id: string; role: Role; tenantId: string },
  targetId: string,
  nextRole: Role
) {
  const result = await prisma.$transaction(async (tx) => {
    const target = await tx.user.findFirst({
      where: { id: targetId, tenant_id: actor.tenantId },
      select: { id: true, username: true, role: true },
    });
    if (!target) throw new HttpError(404, 'User account not found');
    await assertCanManageRole(actor, target.role, target.id);
    await assertCanManageRole(actor, nextRole, target.id);
    if (target.role === nextRole) return { target, updated: target, logEntry: null };
    if (target.role === Role.ADMIN) await assertNotLastTenantAdmin(tx, actor.tenantId, target.id);

    const updated = await tx.user.update({
      where: { id: targetId },
      data: { role: nextRole, token_version: { increment: 1 } },
      select: { id: true, username: true, role: true },
    });
    const logEntry = await tx.activityLog.create({
      data: {
        tenant_id: actor.tenantId,
        actor_id: actor.id,
        action_type: 'CHANGE_USER_ROLE',
        entity_type: 'USER',
        entity_id: targetId,
        details_json: { username: target.username, from: target.role, to: nextRole },
      },
    });
    return { target, updated, logEntry };
  });
  if (result.logEntry) {
    invalidateAuthUserCache(targetId);
    emitAuditCreated(actor.tenantId, {
      id: result.logEntry.id,
      actor_id: actor.id,
      action_type: 'CHANGE_USER_ROLE',
      entity_type: 'USER',
      entity_id: targetId,
      details_json: result.logEntry.details_json,
      timestamp: result.logEntry.timestamp.toISOString(),
    });
  }
  return result.updated;
}

export async function logUserAdminAction(
  tenantId: string,
  actorId: string,
  actionType: string,
  target: { id: string; username: string; role: Role },
  extra: Record<string, unknown> = {}
) {
  const logEntry = await prisma.activityLog.create({
    data: {
      tenant_id: tenantId,
      actor_id: actorId,
      action_type: actionType,
      entity_type: 'USER',
      entity_id: target.id,
      details_json: { username: target.username, role: target.role, ...extra } as Prisma.InputJsonValue,
    },
  });
  emitAuditCreated(tenantId, {
    id: logEntry.id,
    actor_id: actorId,
    action_type: actionType,
    entity_type: 'USER',
    entity_id: target.id,
    details_json: logEntry.details_json,
    timestamp: logEntry.timestamp.toISOString(),
  });
}
