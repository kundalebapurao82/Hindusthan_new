import { homePathFor } from '../lib/constants';
import { ShieldAlert } from 'lucide-react';
import { Link } from 'react-router-dom';
import { LayoutHeader } from '../components/LayoutHeader';
import { useAuthStore } from '../stores/authStore';

export function UnauthorizedPage() {
  const user = useAuthStore((s) => s.user);
  const homePath = user ? homePathFor(user.role) : '/login';

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <LayoutHeader />
      <main className="flex-1 flex items-center justify-center px-4 py-12">
        <div className="max-w-md w-full bg-white border border-red-200 rounded-xl p-8 text-center shadow-sm">
          <ShieldAlert className="w-12 h-12 text-red-600 mx-auto" />
          <h2 className="mt-3 text-xl font-bold text-navy">403 — Access Forbidden</h2>
          <p className="mt-2 text-sm text-slate-600">
            Your role ({user?.role ?? 'Guest'}) does not have permission to access this portal
            section.
          </p>
          <Link
            to={homePath}
            className="mt-5 inline-flex items-center justify-center px-4 py-2 rounded-lg bg-navy hover:bg-navy-light text-white text-sm font-semibold"
          >
            Return to My Portal
          </Link>
        </div>
      </main>
    </div>
  );
}
