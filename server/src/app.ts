import './lib/asyncErrors';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import multer from 'multer';
import { ZodError } from 'zod';
import { createRateLimiter } from './middleware/rateLimit';
import { csrfOriginGuard, getCorsOriginValidator } from './middleware/security';
import { adminRouter } from './routes/adminRoutes';
import { authRouter } from './routes/authRoutes';
import { fulfillmentRouter } from './routes/fulfillmentRoutes';
import { invoiceRouter } from './routes/invoiceRoutes';
import { paymentRouter } from './routes/paymentRoutes';
import { bankAccountRouter } from './routes/bankAccountRoutes';
import { notificationRouter } from './routes/notificationRoutes';
import { pendingRouter } from './routes/pendingRoutes';
import { portalRouter } from './routes/portalRoutes';
import { creditNoteRouter } from './routes/creditNoteRoutes';
import { reportRouter } from './routes/reportRoutes';
import { accountingRouter } from './routes/accountingRoutes';
import { platformRouter } from './routes/platformRoutes';
import {
  debitNoteRouter,
  expenseRouter,
  purchaseRouter,
  supplierRouter,
} from './routes/purchaseRoutes';
import { guardServedUploadFile, UPLOADS_ROOT } from './services/storageService';
import { runAsSystem } from './lib/tenantContext';
import { HttpError } from './utils/httpError';

export function createApp() {
  const app = express();

  // Trust first reverse-proxy hop (Nginx, Cloudflare, Render, Railway) so req.ip & rate limits are accurate
  app.set('trust proxy', 1);

  // Security headers (X-Content-Type-Options: nosniff, X-Frame-Options, HSTS, etc.)
  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    })
  );

  app.use(
    cors({
      origin: getCorsOriginValidator(),
      credentials: true,
      // lets the browser read export file names (reports, credit notes)
      exposedHeaders: ['Content-Disposition'],
    })
  );

  app.use(express.json({ limit: '5mb' }));
  app.use(cookieParser());

  // Harden /uploads serving: strict allowlist + magic-byte verification + nosniff + CSP
  app.use(
    '/uploads',
    guardServedUploadFile,
    express.static(UPLOADS_ROOT, {
      dotfiles: 'deny',
      index: false,
    })
  );

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      timestamp: new Date().toISOString(),
    });
  });

  // General API rate limiter across all /api routes (in addition to stricter /login and /otp/* limiters)
  const generalApiRateLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    max: 300,
    message: 'Too many API requests from this IP. Please slow down and try again.',
  });

  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    next();
  });

  app.use('/api', generalApiRateLimiter);
  app.use('/api', csrfOriginGuard);

  app.use('/api/auth', (_req, _res, next) => runAsSystem(() => next()), authRouter);
  app.use('/api/admin', adminRouter);
  app.use('/api/fulfillment', fulfillmentRouter);
  app.use('/api/pending-items', pendingRouter);
  app.use('/api/invoices', invoiceRouter);
  app.use('/api/payments', paymentRouter);
  app.use('/api/bank-accounts', bankAccountRouter);
  app.use('/api/notifications', notificationRouter);
  app.use('/api/credit-notes', creditNoteRouter);
  app.use('/api/purchases', purchaseRouter);
  app.use('/api/suppliers', supplierRouter);
  app.use('/api/debit-notes', debitNoteRouter);
  app.use('/api/expenses', expenseRouter);
  app.use('/api/reports', reportRouter);
  app.use('/api/accounting', accountingRouter);
  app.use('/api/platform', platformRouter);
  app.use('/api', portalRouter);

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) {
      res.status(400).json({
        error: err.issues[0]?.message ?? 'Validation error',
        issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
      return;
    }

    if (err instanceof multer.MulterError) {
      res.status(400).json({ error: err.message });
      return;
    }

    if (err instanceof HttpError) {
      res.status(err.status).json({
        error: err.message,
        ...(err.code ? { code: err.code } : {}),
        ...(err.details ?? {}),
      });
      return;
    }

    if (isDatabaseUnavailable(err)) {
      console.error('Database unavailable:', (err as Error).message.split('\n').filter(Boolean).pop());
      res.status(503).json({ error: 'Database is not reachable right now. Please try again in a moment.', code: 'DB_UNAVAILABLE' });
      return;
    }

    const prismaCode = (err as { code?: string } | null)?.code;
    if (prismaCode === 'P2028') {
      console.error('Transaction timed out:', (err as Error).message);
      res.status(503).json({
        error: 'The database took too long to respond, so nothing was saved. Please try again.',
        code: 'DB_TIMEOUT',
      });
      return;
    }

    console.error('Unhandled server error:', err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}

function isDatabaseUnavailable(err: unknown): boolean {
  const e = err as { name?: string; code?: string; errorCode?: string } | null;
  if (!e) return false;
  if (e.name === 'PrismaClientInitializationError') return true;
  const code = e.code ?? e.errorCode;
  return code === 'P1001' || code === 'P1002' || code === 'P1017' || code === 'P2024';
}
