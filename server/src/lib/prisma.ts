import { PrismaClient } from '@prisma/client';

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
    // The database is remote (Supabase): each query inside a transaction takes ~80 ms, so a bill
    // with many products can run past Prisma's 5 s default and fail with "Internal server error".
    transactionOptions: { maxWait: 15_000, timeout: 60_000 },
  });

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}
