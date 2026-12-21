import { Prisma, Role } from '@prisma/client';
import { prisma } from '../lib/prisma';

/**
 * Permission catalogue. Defaults per role live here; overrides live per-tenant in `role_permissions`.
 * In multi-tenant SaaS mode, `ADMIN` is the wholesaler shop owner (full shop permissions),
 * `WORKER` is shop staff, and `SUPER_ADMIN` (tenant_id = null) is reserved for the platform owner.
 */
export const PERMISSIONS = {
  'products.manage': 'Create, edit and delete companies, categories and products',
  'inventory.view': 'View products, prices and stock',
  'inventory.manage': 'Update stock quantities',
  'orders.process': 'Create orders and dispatch billed orders',
  'pending.manage': 'Clear items from the Master Pending queue',
  'billing.create': 'Prepare and save bill drafts',
  'billing.finalize': 'Finalize bills and generate tax invoices',
  'billing.edit_customer': 'Edit buyer details and place of supply on a bill',
  'invoices.view': 'View invoices and download bills',
  'invoices.delete_after_save_as': 'Delete a bill and its order from the database after “Save as…” saves the Excel file',
  'payments.record': 'Record payments received against invoices',
  'payments.view': 'View payments and outstanding balances',
  'parties.manage': 'Create, edit and deactivate parties (customer master)',
  'workers.manage': 'Create, deactivate and reset worker accounts',
  'admins.manage': 'Create and manage shop Admin accounts',
  'reports.sales': 'View and export sales reports',
  'reports.graphs': 'View graph reports',
  'accounting.export': 'Access Accounting & GST Reports and download accounting exports',
  'purchases.view': 'View factory purchase bills, suppliers, debit notes and expenses',
  'purchases.manage': 'Scan, create, edit and post factory purchase bills & supplier payments',
  'suppliers.manage': 'Create and manage factory suppliers (Sundry Creditors)',
  'debit_notes.manage': 'Create and cancel purchase return debit notes',
  'expenses.manage': 'Record and manage business and GST expense vouchers',
  'credit_notes.view': 'View credit notes',
  'credit_notes.create': 'Create credit notes',
  'credit_notes.cancel': 'Cancel credit notes',
  'settings.business': 'Edit shop details, logo, payment QR and terms',
  'settings.gst': 'Edit GST slab and credit note numbering',
  'backups.manage': 'Run and download database backups',
  'audit.view': 'View the audit log',
} as const;

export type Permission = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];

const ADMIN_DEFAULTS: Permission[] = [...ALL_PERMISSIONS];

const WORKER_DEFAULTS: Permission[] = [
  'inventory.view',
  'orders.process',
  'pending.manage',
  'billing.create',
  'billing.finalize',
  'invoices.view',
  'invoices.delete_after_save_as',
  'purchases.view',
  'reports.sales',
];

export const DEFAULT_ROLE_PERMISSIONS: Record<Role, ReadonlySet<Permission>> = {
  [Role.SUPER_ADMIN]: new Set(ALL_PERMISSIONS),
  [Role.ADMIN]: new Set(ADMIN_DEFAULTS),
  [Role.WORKER]: new Set(WORKER_DEFAULTS),
};

export function isStaffRole(role: Role | string): boolean {
  return role === Role.SUPER_ADMIN || role === Role.ADMIN || role === Role.WORKER;
}

export function isAdminLike(role: Role | string): boolean {
  return role === Role.ADMIN || role === Role.SUPER_ADMIN;
}

const CACHE_TTL_MS = 60_000;
const cacheByTenant = new Map<string, { loadedAt: number; overrides: Map<string, boolean> }>();
const inflightByTenant = new Map<string, Promise<Map<string, boolean>>>();

const keyOf = (role: Role, permission: string) => `${role}::${permission}`;

async function loadOverrides(tenantId?: string | null): Promise<Map<string, boolean>> {
  if (!tenantId) return new Map();
  const cached = cacheByTenant.get(tenantId);
  if (cached && Date.now() - cached.loadedAt < CACHE_TTL_MS) return cached.overrides;

  const existing = inflightByTenant.get(tenantId);
  if (existing) return existing;

  const promise = (async () => {
    try {
      const rows = await prisma.rolePermission.findMany({
        where: { tenant_id: tenantId },
      });
      const overrides = new Map<string, boolean>();
      for (const row of rows) {
        overrides.set(keyOf(row.role, row.permission), row.allowed);
      }
      cacheByTenant.set(tenantId, { loadedAt: Date.now(), overrides });
      return overrides;
    } catch {
      const overrides = new Map<string, boolean>();
      cacheByTenant.set(tenantId, { loadedAt: Date.now() - CACHE_TTL_MS + 5_000, overrides });
      return overrides;
    } finally {
      inflightByTenant.delete(tenantId);
    }
  })();

  inflightByTenant.set(tenantId, promise);
  return promise;
}

export function invalidatePermissionCache(tenantId?: string): void {
  if (tenantId) cacheByTenant.delete(tenantId);
  else cacheByTenant.clear();
}

function resolve(role: Role, permission: Permission, overrides: Map<string, boolean>): boolean {
  if (role === Role.SUPER_ADMIN) return true;
  const override = overrides.get(keyOf(role, permission));
  if (override !== undefined) return override;
  return DEFAULT_ROLE_PERMISSIONS[role].has(permission);
}

export async function roleHasPermission(
  role: Role,
  permission: Permission,
  tenantId?: string | null
): Promise<boolean> {
  if (role === Role.SUPER_ADMIN) return true;
  return resolve(role, permission, await loadOverrides(tenantId));
}

export async function getRolePermissions(
  role: Role,
  tenantId?: string | null
): Promise<Permission[]> {
  if (role === Role.SUPER_ADMIN) return ALL_PERMISSIONS;
  const overrides = await loadOverrides(tenantId);
  return ALL_PERMISSIONS.filter((p) => resolve(role, p, overrides));
}

export async function seedTenantDefaultPermissions(
  tx: Prisma.TransactionClient,
  tenantId: string
): Promise<void> {
  const rows: Prisma.RolePermissionCreateManyInput[] = [];
  for (const role of [Role.ADMIN, Role.WORKER] as const) {
    for (const permission of DEFAULT_ROLE_PERMISSIONS[role]) {
      rows.push({
        tenant_id: tenantId,
        role,
        permission,
        allowed: true,
      });
    }
  }
  await tx.rolePermission.createMany({
    data: rows,
    skipDuplicates: true,
  });
}
