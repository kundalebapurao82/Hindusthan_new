import type { ReactNode } from 'react';
import { Navigate } from 'react-router-dom';
import { homePathFor, type UserRole } from '../lib/constants';
import { useAuthStore } from '../stores/authStore';
import { UnauthorizedPage } from '../pages/UnauthorizedPage';
import { userHasAnyPermission, type Permission } from '../lib/permissions';

function SessionSkeleton() {
  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-[#F8F9FB] px-4">
      <div className="w-full max-w-sm rounded-2xl border border-slate-200/80 bg-white p-6 shadow-xs space-y-4">
        <div className="flex items-center gap-3">
          <div className="h-9 w-9 rounded-xl bg-slate-200 animate-pulse" />
          <div className="flex-1 space-y-2">
            <div className="h-3.5 w-32 rounded bg-slate-200 animate-pulse" />
            <div className="h-2.5 w-24 rounded bg-slate-100 animate-pulse" />
          </div>
        </div>
        <div className="space-y-2 pt-2">
          <div className="h-3 w-full rounded bg-slate-100 animate-pulse" />
          <div className="h-3 w-4/5 rounded bg-slate-100 animate-pulse" />
        </div>
      </div>
    </div>
  );
}

export function RequireAuth({ children }: { children: ReactNode }) {
  const { user, initialized } = useAuthStore();

  if (!initialized) {
    return <SessionSkeleton />;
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
    return <SessionSkeleton />;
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
