import type { Response } from 'express';
import jwt, { type SignOptions } from 'jsonwebtoken';
import { Role } from '@prisma/client';
import { env } from '../config/env';

export const AUTH_COOKIE_NAME = 'hb_token';

export interface AuthJwtPayload {
  sub: string;
  role: Role;
  tv: number;
  tid?: string | null;
}

export function signAuthToken(payload: AuthJwtPayload): string {
  const options: SignOptions = {
    expiresIn: env.JWT_EXPIRES_IN as SignOptions['expiresIn'],
  };
  return jwt.sign(payload, env.JWT_SECRET, options);
}

export function verifyAuthToken(token: string): AuthJwtPayload {
  const decoded = jwt.verify(token, env.JWT_SECRET);
  if (typeof decoded !== 'object' || decoded === null || !decoded.sub) {
    throw new Error('Invalid token payload');
  }
  const tid =
    decoded.tid === undefined
      ? undefined
      : decoded.tid === null
        ? null
        : String(decoded.tid);
  return {
    sub: String(decoded.sub),
    role: decoded.role as Role,
    tv: Number(decoded.tv),
    ...(tid !== undefined ? { tid } : {}),
  };
}

export function setAuthCookie(res: Response, token: string): void {
  res.cookie(AUTH_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: env.COOKIE_SAME_SITE,
    secure: env.COOKIE_SECURE,
    path: '/',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });
}

export function clearAuthCookie(res: Response): void {
  res.clearCookie(AUTH_COOKIE_NAME, {
    httpOnly: true,
    sameSite: env.COOKIE_SAME_SITE,
    secure: env.COOKIE_SECURE,
    path: '/',
  });
}
