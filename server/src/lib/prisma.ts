import { PrismaClient } from '@prisma/client';

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

function buildPooledDatabaseUrl(rawUrl: string | undefined): string | undefined {
  if (!rawUrl) return rawUrl;
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'postgresql:' && u.protocol !== 'postgres:') return rawUrl;
    // Supabase Session Pooler (port 5432) caps pool_size at 15 across all clients.
    // Keep each Node process compact so rolling Render deploys never exhaust pool slots.
    if (!u.searchParams.has('connection_limit')) {
      u.searchParams.set('connection_limit', '4');
    }
    if (!u.searchParams.has('pool_timeout')) {
      u.searchParams.set('pool_timeout', '20');
    }
    return u.toString();
  } catch {
    return rawUrl;
  }
}

const databaseUrl = buildPooledDatabaseUrl(process.env.DATABASE_URL);

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    ...(databaseUrl ? { datasources: { db: { url: databaseUrl } } } : {}),
    log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
    // The database is remote (Supabase): each query inside a transaction takes ~80 ms, so a bill
    // with many products can run past Prisma's 5 s default and fail with "Internal server error".
    transactionOptions: { maxWait: 15_000, timeout: 60_000 },
  });

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}
