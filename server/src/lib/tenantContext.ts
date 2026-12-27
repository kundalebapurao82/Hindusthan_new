import { AsyncLocalStorage } from 'node:async_hooks';

export interface TenantContextStore {
  tenantId: string | null;
  isSystem: boolean;
}

export const tenantContext = new AsyncLocalStorage<TenantContextStore>();

export function getCurrentTenantContext(): TenantContextStore | undefined {
  return tenantContext.getStore();
}

export function runWithTenant<T>(tenantId: string, fn: () => T): T {
  if (!tenantId || !tenantId.trim()) {
    throw new Error('runWithTenant requires a non-empty tenantId');
  }
  return tenantContext.run({ tenantId, isSystem: false }, fn);
}

export function runAsSystem<T>(fn: () => T): T {
  return tenantContext.run({ tenantId: null, isSystem: true }, fn);
}
