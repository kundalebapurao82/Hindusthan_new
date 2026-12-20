import { Role } from '@prisma/client';
import { prisma } from '../lib/prisma';

/**
 * Permission catalogue. Defaults per role live here; Super Admin can override
 * them for ADMIN and WORKER through the `role_permissions` table without code changes.
 * Retailers are Parties (customer records), not logins, so they have no role here.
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
  'admins.manage': 'Create and manage Admin and Super Admin accounts',
  'reports.sales': 'View and export sales reports',
  'reports.graphs': 'View graph reports',
  'accounting.export': 'Access Accounting & GST Reports and download accounting exports',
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

/** Only Super Admin can ever hold these; they can never be granted to another role. */
export const SUPER_ADMIN_ONLY: ReadonlySet<Permission> = new Set<Permission>([
  'admins.manage',
]);

const ADMIN_DEFAULTS: Permission[] = ALL_PERMISSIONS.filter(
  (p) => !SUPER_ADMIN_ONLY.has(p) && p !== 'settings.gst' && p !== 'credit_notes.cancel'
);

const WORKER_DEFAULTS: Permission[] = [
  'inventory.view',
  'orders.process',
  'pending.manage',
  'billing.create',
  'billing.finalize',
  'invoices.view',
  'invoices.delete_after_save_as',
  // Workers keep Sales Overview access by default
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
  return role === Role.SUPER_ADMIN || role === Role.ADMIN;
}

// ---- Override cache (role_permissions), refreshed every 60s or on change ----
const CACHE_TTL_MS = 60_000;
let cache: { loadedAt: number; overrides: Map<string, boolean> } | null = null;
let inflight: Promise<Map<string, boolean>> | null = null;

const keyOf = (role: Role, permission: string) => `${role}::${permission}`;

async function loadOverrides(): Promise<Map<string, boolean>> {
  if (cache && Date.now() - cache.loadedAt < CACHE_TTL_MS) return cache.overrides;
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const rows = await prisma.rolePermission.findMany();
      const overrides = new Map<string, boolean>();
      for (const row of rows) overrides.set(keyOf(row.role, row.permission), row.allowed);
      cache = { loadedAt: Date.now(), overrides };
      return overrides;
    } catch (err) {
      // If overrides cannot be read, fall back to the shipped defaults (never wider than defaults).
      // Cache the fallback briefly so a database outage does not add a failing query per request.
      console.error(
        'Unable to load role permission overrides, using shipped defaults:',
        err instanceof Error ? err.message.split('\n')[0] : err
      );
      const overrides = new Map<string, boolean>();
      cache = { loadedAt: Date.now() - CACHE_TTL_MS + 5_000, overrides };
      return overrides;
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

export function invalidatePermissionCache(): void {
  cache = null;
}

function resolve(role: Role, permission: Permission, overrides: Map<string, boolean>): boolean {
  if (role === Role.SUPER_ADMIN) return true;
  if (SUPER_ADMIN_ONLY.has(permission)) return false;
  const override = overrides.get(keyOf(role, permission));
  if (override !== undefined) return override;
  return DEFAULT_ROLE_PERMISSIONS[role].has(permission);
}

export async function roleHasPermission(role: Role, permission: Permission): Promise<boolean> {
  if (role === Role.SUPER_ADMIN) return true;
  return resolve(role, permission, await loadOverrides());
}

export async function getRolePermissions(role: Role): Promise<Permission[]> {
  const overrides = role === Role.SUPER_ADMIN ? new Map() : await loadOverrides();
  return ALL_PERMISSIONS.filter((p) => resolve(role, p, overrides));
}
