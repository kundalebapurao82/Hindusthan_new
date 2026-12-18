export const FIRM_INFO = {
  name: 'M/S Hindustan-Brassiers',
  address:
    'Shop No. 1, Station Road, Opp. Gurunanak Market, Gandhinagar (Kolhapur), Maharashtra',
  gstin: '27ABNPV4430D1ZJ',
} as const;

export type UserRole = 'SUPER_ADMIN' | 'ADMIN' | 'WORKER';

export const ROLE_LABELS: Record<UserRole, string> = {
  SUPER_ADMIN: 'Super Admin',
  ADMIN: 'Admin',
  WORKER: 'Worker',
};

/** Super Admins use the Admin portal; Workers use the Worker portal. */
export function homePathFor(role: UserRole): string {
  return role === 'SUPER_ADMIN' ? '/admin' : `/${role.toLowerCase()}`;
}

export function isAdminLike(role: UserRole | null | undefined): boolean {
  return role === 'ADMIN' || role === 'SUPER_ADMIN';
}
