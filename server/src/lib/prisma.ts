import { PrismaClient } from '@prisma/client';
import { getCurrentTenantContext } from './tenantContext';

export const TENANT_SCOPED_MODELS = new Set<string>([
  'Party',
  'WorkerProfile',
  'ShopSettings',
  'Company',
  'Category',
  'Product',
  'ProductVariant',
  'Order',
  'OrderItem',
  'PendingOrderItem',
  'SalesInvoice',
  'SalesInvoiceItem',
  'Payment',
  'PaymentAllocation',
  'CreditNote',
  'CreditNoteItem',
  'RolePermission',
  'PurchaseInvoice',
  'PurchaseInvoiceItem',
  'Supplier',
  'SupplierPayment',
  'DebitNote',
  'DebitNoteItem',
  'ExpenseVoucher',
  'BankAccount',
  'ActivityLog',
  'Notification',
  'UploadedAsset',
  'BackupLog',
  'OtpToken',
]);

const globalForPrisma = globalThis as unknown as {
  basePrisma: PrismaClient | undefined;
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

function withTenantWhere(where: unknown, tenantId: string): Record<string, unknown> {
  if (where && typeof where === 'object' && !Array.isArray(where)) {
    return { ...(where as Record<string, unknown>), tenant_id: tenantId };
  }
  return { tenant_id: tenantId };
}

export function createTenantIsolatedPrisma(client: PrismaClient): PrismaClient {
  return client.$extends({
    name: 'tenant-isolation-guard',
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          if (!TENANT_SCOPED_MODELS.has(model)) {
            return query(args);
          }

          const ctx = getCurrentTenantContext();
          if (ctx?.isSystem) {
            return query(args);
          }
          if (!ctx?.tenantId) {
            throw new Error(`Tenant context required for model ${model} (${operation})`);
          }

          const tenantId = ctx.tenantId;
          const mutableArgs = (args && typeof args === 'object' ? { ...args } : {}) as Record<string, unknown>;

          switch (operation) {
            case 'findMany':
            case 'findFirst':
            case 'findFirstOrThrow':
            case 'count':
            case 'aggregate':
            case 'groupBy':
            case 'updateMany':
            case 'deleteMany': {
              mutableArgs.where = withTenantWhere(mutableArgs.where, tenantId);
              return query(mutableArgs as never);
            }

            case 'findUnique':
            case 'findUniqueOrThrow': {
              const result = (await query(mutableArgs as never)) as { tenant_id?: string } | null;
              if (result && typeof result.tenant_id === 'string' && result.tenant_id !== tenantId) {
                if (operation === 'findUniqueOrThrow') {
                  throw new Error(`${model} not found in current tenant`);
                }
                return null;
              }
              return result;
            }

            case 'create': {
              const data = (mutableArgs.data && typeof mutableArgs.data === 'object'
                ? { ...(mutableArgs.data as Record<string, unknown>) }
                : {}) as Record<string, unknown>;
              data.tenant_id = tenantId;
              mutableArgs.data = data;
              return query(mutableArgs as never);
            }

            case 'createMany':
            case 'createManyAndReturn': {
              if (Array.isArray(mutableArgs.data)) {
                mutableArgs.data = mutableArgs.data.map((row) => ({
                  ...(row as Record<string, unknown>),
                  tenant_id: tenantId,
                }));
              } else if (mutableArgs.data && typeof mutableArgs.data === 'object') {
                mutableArgs.data = {
                  ...(mutableArgs.data as Record<string, unknown>),
                  tenant_id: tenantId,
                };
              }
              return query(mutableArgs as never);
            }

            case 'upsert': {
              mutableArgs.where = withTenantWhere(mutableArgs.where, tenantId);
              const createData = (mutableArgs.create && typeof mutableArgs.create === 'object'
                ? { ...(mutableArgs.create as Record<string, unknown>) }
                : {}) as Record<string, unknown>;
              createData.tenant_id = tenantId;
              mutableArgs.create = createData;
              return query(mutableArgs as never);
            }

            case 'update':
            case 'delete': {
              mutableArgs.where = withTenantWhere(mutableArgs.where, tenantId);
              return query(mutableArgs as never);
            }

            default:
              return query(args);
          }
        },
      },
    },
  }) as unknown as PrismaClient;
}

const databaseUrl = buildPooledDatabaseUrl(process.env.DATABASE_URL);

export const basePrisma =
  globalForPrisma.basePrisma ??
  new PrismaClient({
    ...(databaseUrl ? { datasources: { db: { url: databaseUrl } } } : {}),
    log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
    // The database is remote (Supabase): each query inside a transaction takes ~80 ms, so a bill
    // with many products can run past Prisma's 5 s default and fail with "Internal server error".
    transactionOptions: { maxWait: 15_000, timeout: 60_000 },
  });

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.basePrisma = basePrisma;
}

export const prisma = createTenantIsolatedPrisma(basePrisma);
