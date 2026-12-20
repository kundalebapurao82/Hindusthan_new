export type UserRole = 'SUPER_ADMIN' | 'ADMIN' | 'WORKER';

export const ROLE_LABELS: Record<UserRole, string> = {
  SUPER_ADMIN: 'Platform Admin',
  ADMIN: 'Shop Owner',
  WORKER: 'Staff',
};

export function homePathFor(role: UserRole): string {
  if (role === 'SUPER_ADMIN') return '/platform';
  if (role === 'ADMIN') return '/admin';
  return '/worker';
}

export function isAdminLike(role: UserRole | null | undefined): boolean {
  return role === 'ADMIN';
}

export function isPlatformAdmin(role: UserRole | null | undefined): boolean {
  return role === 'SUPER_ADMIN';
}
