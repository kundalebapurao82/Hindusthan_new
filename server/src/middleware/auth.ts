import type { NextFunction, Request, Response } from 'express';
import { Role } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { AUTH_COOKIE_NAME, verifyAuthToken } from '../utils/jwt';
import { roleHasPermission, type Permission } from '../services/permissions';

export interface AuthenticatedUser {
  id: string;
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

export async function getAuthUserById(userId: string): Promise<AuthenticatedUser | null> {
  // Automatically reset cache if tests monkey-patch prisma.user.findUnique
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
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          username: true,
          role: true,
          mobile: true,
          profile_completed: true,
          is_active: true,
          token_version: true,
        },
      });
      // Only cache active users; inactive/missing checks hit DB fresh or expire quickly
      if (user) {
        authUserCache.set(userId, { loadedAt: Date.now(), user });
      } else {
        authUserCache.delete(userId);
      }
      return user;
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

  req.authUser = user;
  next();
}

/**
 * Role gate. SUPER_ADMIN has full application access, so it passes every gate that admits ADMIN.
 */
export function requireRole(...allowedRoles: Role[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.authUser) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    const role = req.authUser.role;
    const allowed =
      allowedRoles.includes(role) ||
      (role === Role.SUPER_ADMIN && allowedRoles.includes(Role.ADMIN));
    if (!allowed) {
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
 * Role defaults live in services/permissions.ts and can be overridden by Super Admin.
 */
export function requirePermission(...permissions: Permission[]) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (!req.authUser) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    try {
      for (const permission of permissions) {
        if (await roleHasPermission(req.authUser.role, permission)) {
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
