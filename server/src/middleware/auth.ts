import type { NextFunction, Request, Response } from 'express';
import { Role, TenantStatus } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { runAsSystem, runWithTenant } from '../lib/tenantContext';
import { AUTH_COOKIE_NAME, verifyAuthToken } from '../utils/jwt';
import { roleHasPermission, type Permission } from '../services/permissions';

export interface AuthenticatedUser {
  id: string;
  tenant_id: string | null;
  tenant_status: TenantStatus | null;
  username: string;
  role: Role;
  mobile: string | null;
  profile_completed: boolean;
  is_active: boolean;
  token_version: number;
}

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthenticatedUser;
      tenantId?: string;
    }
  }
}

const AUTH_USER_CACHE_TTL_MS = 15_000;
const authUserCache = new Map<string, { loadedAt: number; user: AuthenticatedUser | null }>();
const inflightAuthLookups = new Map<string, Promise<AuthenticatedUser | null>>();
let lastFindUniqueRef: unknown = prisma.user.findUnique;

export function invalidateAuthUserCache(userId?: string): void {
  if (userId) {
    authUserCache.delete(userId);
  } else {
    authUserCache.clear();
  }
}

export function invalidateTenantAuthCache(tenantId: string): void {
  for (const [uid, entry] of authUserCache.entries()) {
    if (entry.user?.tenant_id === tenantId) {
      authUserCache.delete(uid);
    }
  }
}

export async function getAuthUserById(userId: string): Promise<AuthenticatedUser | null> {
  if (lastFindUniqueRef !== prisma.user.findUnique) {
    authUserCache.clear();
    inflightAuthLookups.clear();
    lastFindUniqueRef = prisma.user.findUnique;
  }

  const cached = authUserCache.get(userId);
  if (cached && Date.now() - cached.loadedAt < AUTH_USER_CACHE_TTL_MS) {
    return cached.user;
  }

  const existingInflight = inflightAuthLookups.get(userId);
  if (existingInflight) {
    return existingInflight;
  }

  const lookupPromise = (async () => {
    try {
      const user = await runAsSystem(
        async () =>
          await prisma.user.findUnique({
            where: { id: userId },
            select: {
              id: true,
              tenant_id: true,
              username: true,
              role: true,
              mobile: true,
              profile_completed: true,
              is_active: true,
              token_version: true,
              tenant: { select: { status: true } },
            },
          })
      );
      if (user) {
        const normalized: AuthenticatedUser = {
          id: user.id,
          tenant_id: user.tenant_id ?? null,
          tenant_status: user.tenant?.status ?? null,
          username: user.username,
          role: user.role,
          mobile: user.mobile,
          profile_completed: user.profile_completed,
          is_active: user.is_active,
          token_version: user.token_version,
        };
        authUserCache.set(userId, { loadedAt: Date.now(), user: normalized });
        return normalized;
      }
      authUserCache.delete(userId);
      return null;
    } finally {
      inflightAuthLookups.delete(userId);
    }
  })();

  inflightAuthLookups.set(userId, lookupPromise);
  return lookupPromise;
}

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const token = req.cookies?.[AUTH_COOKIE_NAME] as string | undefined;
  if (!token) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  let payload: ReturnType<typeof verifyAuthToken>;
  try {
    payload = verifyAuthToken(token);
  } catch {
    res.status(401).json({ error: 'Invalid or expired session' });
    return;
  }

  const user = await getAuthUserById(payload.sub);

  if (!user || !user.is_active || user.token_version !== payload.tv) {
    res.status(401).json({ error: 'Session revoked or account inactive' });
    return;
  }

  if (payload.tid !== undefined && payload.tid !== user.tenant_id) {
    res.status(401).json({ error: 'Session tenant mismatch' });
    return;
  }

  req.authUser = user;
  if (user.tenant_id) {
    req.tenantId = user.tenant_id;
  }
  next();
}

export function requireTenant(req: Request, res: Response, next: NextFunction): void {
  if (!req.authUser) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  if (!req.tenantId) {
    res.status(403).json({ error: 'Forbidden: shop tenant context required' });
    return;
  }
  if (req.authUser.tenant_status === TenantStatus.SUSPENDED) {
    res.status(403).json({
      error: 'This shop workspace is currently suspended. Contact platform support.',
      code: 'TENANT_SUSPENDED',
    });
    return;
  }
  runWithTenant(req.tenantId, () => next());
}

export function requirePlatformSuperAdmin(req: Request, res: Response, next: NextFunction): void {
  if (!req.authUser) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  if (req.authUser.role !== Role.SUPER_ADMIN || req.authUser.tenant_id !== null) {
    res.status(403).json({ error: 'Forbidden: platform administrator access required' });
    return;
  }
  runAsSystem(() => next());
}

export function requireRole(...allowedRoles: Role[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.authUser) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    const role = req.authUser.role;
    if (!allowedRoles.includes(role)) {
      res.status(403).json({ error: 'Forbidden: insufficient permissions' });
      return;
    }
    next();
  };
}

export function requireProfileCompleted(req: Request, res: Response, next: NextFunction): void {
  if (!req.authUser) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  if (!req.authUser.profile_completed) {
    res.status(403).json({
      error: 'Registration profile must be completed before accessing the portal',
      code: 'PROFILE_INCOMPLETE',
    });
    return;
  }
  next();
}

/**
 * Permission gate (server-side RBAC). Passes when the user's role holds ANY of the listed permissions.
 */
export function requirePermission(...permissions: Permission[]) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (!req.authUser) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    try {
      for (const permission of permissions) {
        if (await roleHasPermission(req.authUser.role, permission, req.tenantId ?? req.authUser.tenant_id)) {
          next();
          return;
        }
      }
      res.status(403).json({ error: 'Forbidden: insufficient permissions' });
    } catch (err) {
      next(err);
    }
  };
}
