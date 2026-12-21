import { useAuthStore } from '../stores/authStore';
import type { AuthUser } from '../types/auth';

/**
 * Permission keys mirror server/src/services/permissions.ts. The server is the
 * source of truth and re-checks every request; the client only uses these to
 * decide what to show.
 */
export type Permission =
  | 'products.manage'
  | 'inventory.view'
  | 'inventory.manage'
  | 'orders.process'
  | 'pending.manage'
  | 'billing.create'
  | 'billing.finalize'
  | 'billing.edit_customer'
  | 'invoices.view'
  | 'invoices.delete_after_save_as'
  | 'payments.record'
  | 'payments.view'
  | 'parties.manage'
  | 'workers.manage'
  | 'admins.manage'
  | 'reports.sales'
  | 'reports.graphs'
  | 'accounting.export'
  | 'purchases.view'
  | 'purchases.manage'
  | 'suppliers.manage'
  | 'debit_notes.manage'
  | 'expenses.manage'
  | 'credit_notes.view'
  | 'credit_notes.create'
  | 'credit_notes.cancel'
  | 'settings.business'
  | 'settings.gst'
  | 'backups.manage'
  | 'audit.view';

export function userHasPermission(user: AuthUser | null | undefined, permission: Permission): boolean {
  if (!user) return false;
  return (user.permissions ?? []).includes(permission);
}

export function userHasAnyPermission(user: AuthUser | null | undefined, permissions: readonly Permission[]): boolean {
  return permissions.some((p) => userHasPermission(user, p));
}

/** React hook: true when the signed-in user holds the permission. */
export function usePermission(permission: Permission): boolean {
  const user = useAuthStore((s) => s.user);
  return userHasPermission(user, permission);
}
