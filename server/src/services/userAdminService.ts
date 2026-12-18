import { Prisma, Role } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { invalidateAuthUserCache } from '../middleware/auth';
import { emitAuditCreated } from '../lib/socketHub';
import { HttpError } from '../utils/httpError';
import { roleHasPermission, type Permission } from './permissions';

/** Which permission is needed to manage accounts of a given role. */
export function permissionForManagingRole(role: Role): Permission {
  if (role === Role.WORKER) return 'workers.manage';
  return 'admins.manage';
}

export async function manageableRoles(actorRole: Role): Promise<Role[]> {
  const roles: Role[] = [];
  for (const role of [Role.WORKER, Role.ADMIN, Role.SUPER_ADMIN]) {
    if (await roleHasPermission(actorRole, permissionForManagingRole(role))) roles.push(role);
  }
  return roles;
}

/**
 * Prevents privilege escalation: an actor may only create or change accounts whose role
 * they are allowed to manage, never their own account, and never the last active Super Admin.
 */
export async function assertCanManageRole(
  actor: { id: string; role: Role },
  targetRole: Role,
  targetId?: string
) {
  if (targetId && targetId === actor.id) {
    throw new HttpError(403, 'You cannot change your own account from User Management');
  }
  if (!(await roleHasPermission(actor.role, permissionForManagingRole(targetRole)))) {
    throw new HttpError(403, `Forbidden: you cannot manage ${targetRole.replace('_', ' ')} accounts`);
  }
}

async function assertNotLastSuperAdmin(tx: Prisma.TransactionClient, targetId: string) {
  const activeSuperAdmins = await tx.user.count({
    where: { role: Role.SUPER_ADMIN, is_active: true, NOT: { id: targetId } },
  });
  if (activeSuperAdmins === 0) {
    throw new HttpError(409, 'At least one active Super Admin account must remain');
  }
}

export async function guardSuperAdminRemoval(targetId: string, targetRole: Role) {
  if (targetRole !== Role.SUPER_ADMIN) return;
  await prisma.$transaction((tx) => assertNotLastSuperAdmin(tx, targetId));
}

export async function changeUserRole(
  actor: { id: string; role: Role },
  targetId: string,
  nextRole: Role
) {
  const result = await prisma.$transaction(async (tx) => {
    const target = await tx.user.findUnique({
      where: { id: targetId },
      select: { id: true, username: true, role: true },
    });
    if (!target) throw new HttpError(404, 'User account not found');
    await assertCanManageRole(actor, target.role, target.id);
    await assertCanManageRole(actor, nextRole, target.id);
    if (target.role === nextRole) return { target, updated: target, logEntry: null };
    if (target.role === Role.SUPER_ADMIN) await assertNotLastSuperAdmin(tx, target.id);

    const updated = await tx.user.update({
      where: { id: targetId },
      // Revoke sessions so the new role takes effect immediately
      data: { role: nextRole, token_version: { increment: 1 } },
      select: { id: true, username: true, role: true },
    });
    const logEntry = await tx.activityLog.create({
      data: {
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
    emitAuditCreated({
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
  actorId: string,
  actionType: string,
  target: { id: string; username: string; role: Role },
  extra: Record<string, unknown> = {}
) {
  const logEntry = await prisma.activityLog.create({
    data: {
      actor_id: actorId,
      action_type: actionType,
      entity_type: 'USER',
      entity_id: target.id,
      details_json: { username: target.username, role: target.role, ...extra } as Prisma.InputJsonValue,
    },
  });
  emitAuditCreated({
    id: logEntry.id,
    actor_id: actorId,
    action_type: actionType,
    entity_type: 'USER',
    entity_id: target.id,
    details_json: logEntry.details_json,
    timestamp: logEntry.timestamp.toISOString(),
  });
}
