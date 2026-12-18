import type { NextFunction, Request, Response } from 'express';
import { env, parseAllowedOrigins } from '../config/env';
import { HttpError } from '../utils/httpError';

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function getCorsOriginValidator() {
  const allowedOrigins = new Set(parseAllowedOrigins(env.CLIENT_ORIGIN));

  return (
    origin: string | undefined,
    callback: (err: Error | null, allow?: boolean) => void
  ) => {
    // Allow non-browser / same-origin requests without an Origin header
    if (!origin) {
      callback(null, true);
      return;
    }

    if (allowedOrigins.has(origin)) {
      callback(null, true);
      return;
    }

    if (env.NODE_ENV !== 'production') {
      try {
        const parsed = new URL(origin);
        if (
          parsed.hostname === 'localhost' ||
          parsed.hostname === '127.0.0.1' ||
          parsed.hostname.endsWith('.trycloudflare.com')
        ) {
          callback(null, true);
          return;
        }
      } catch {
        // Fall through to rejection
      }
    }

    callback(new HttpError(403, 'CORS origin not allowed'));
  };
}

function isOriginTrustedForRequest(originValue: string, req: Request): boolean {
  const allowedOrigins = new Set(parseAllowedOrigins(env.CLIENT_ORIGIN));
  if (allowedOrigins.has(originValue)) {
    return true;
  }

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(originValue);
  } catch {
    return false;
  }

  // Allow exact same-host origin when behind a trusted proxy or single-origin deploy
  const forwardedHost = (req.get('x-forwarded-host') || req.get('host') || '')
    .split(',')[0]
    .trim();
  if (forwardedHost && parsedOrigin.host === forwardedHost) {
    return true;
  }

  // In local development / Vite proxy (incl. localhost & quick tunnels), allow same-origin fetches
  if (env.NODE_ENV !== 'production') {
    const secFetchSite = req.get('sec-fetch-site')?.toLowerCase();
    if (secFetchSite === 'same-origin') {
      return true;
    }
    if (parsedOrigin.hostname === 'localhost' || parsedOrigin.hostname === '127.0.0.1') {
      return true;
    }
  }

  return false;
}

export function csrfOriginGuard(req: Request, _res: Response, next: NextFunction): void {
  if (!STATE_CHANGING_METHODS.has(req.method.toUpperCase())) {
    next();
    return;
  }

  const allowedOrigins = new Set(parseAllowedOrigins(env.CLIENT_ORIGIN));
  const secFetchSite = req.get('sec-fetch-site')?.toLowerCase();
  const originHeader = req.get('origin');

  if (secFetchSite === 'cross-site') {
    if (!originHeader || !allowedOrigins.has(originHeader)) {
      next(new HttpError(403, 'Forbidden: cross-site request rejected'));
      return;
    }
  }

  if (originHeader) {
    if (!isOriginTrustedForRequest(originHeader, req)) {
      next(new HttpError(403, 'Forbidden: untrusted request Origin'));
      return;
    }
    next();
    return;
  }

  const refererHeader = req.get('referer');
  if (refererHeader) {
    try {
      const refererOrigin = new URL(refererHeader).origin;
      if (!isOriginTrustedForRequest(refererOrigin, req)) {
        next(new HttpError(403, 'Forbidden: untrusted request Referer'));
        return;
      }
    } catch {
      next(new HttpError(403, 'Forbidden: invalid request Referer'));
      return;
    }
  }

  next();
}
