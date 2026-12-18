import type { ReactNode } from 'react';
import { Navigate } from 'react-router-dom';
import { homePathFor, type UserRole } from '../lib/constants';
import { useAuthStore } from '../stores/authStore';
import { UnauthorizedPage } from '../pages/UnauthorizedPage';
import { userHasAnyPermission, type Permission } from '../lib/permissions';

export function RequireAuth({ children }: { children: ReactNode }) {
  const { user, initialized } = useAuthStore();

  if (!initialized) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-sm text-slate-600">
        Verifying session...
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  if (!user.profile_completed) {
    return <Navigate to="/onboarding" replace />;
  }

  return <>{children}</>;
}

export function RequireRole({
  allowedRoles,
  children,
}: {
  allowedRoles: UserRole[];
  children: ReactNode;
}) {
  const user = useAuthStore((s) => s.user);
  if (!user) {
    return <Navigate to="/login" replace />;
  }
  if (!allowedRoles.includes(user.role)) {
    return <UnauthorizedPage />;
  }
  return <>{children}</>;
}

export function HomeRedirect() {
  const { user, initialized } = useAuthStore();

  if (!initialized) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-sm text-slate-600">
        Loading...
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  if (!user.profile_completed) {
    return <Navigate to="/onboarding" replace />;
  }

  return <Navigate to={homePathFor(user.role)} replace />;
}

/** Shows the page only when the user holds at least one of the permissions. */
export function RequirePermission({
  anyOf,
  children,
}: {
  anyOf: readonly Permission[];
  children: ReactNode;
}) {
  const user = useAuthStore((s) => s.user);
  if (!user) {
    return <Navigate to="/login" replace />;
  }
  if (!userHasAnyPermission(user, anyOf)) {
    return <UnauthorizedPage />;
  }
  return <>{children}</>;
}
