import { homePathFor } from '../lib/constants';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Navigate, useNavigate } from 'react-router-dom';
import { ClipboardCheck } from 'lucide-react';
import { ApiError, apiFetch } from '../lib/api';
import { useAuthStore } from '../stores/authStore';
import type { AuthUser } from '../types/auth';
import { LayoutHeader } from '../components/LayoutHeader';

const workerSchema = z.object({
  full_name: z.string().trim().min(2, 'Full name is required'),
  mobile: z
    .string()
    .trim()
    .regex(/^[6-9]\d{9}$/, 'Enter 10-digit Indian mobile number (required for OTP)'),
  email: z.string().trim().email('Enter a valid email address'),
  address: z.string().trim().min(5, 'Full address is required'),
});

type WorkerFormValues = z.infer<typeof workerSchema>;

export function OnboardingPage() {
  const { user, setUser } = useAuthStore();
  const navigate = useNavigate();
  const [serverError, setServerError] = useState<string | null>(null);

  const workerForm = useForm<WorkerFormValues>({
    resolver: zodResolver(workerSchema),
  });

  if (!user) {
    return <Navigate to="/login" replace />;
  }
  if (user.profile_completed) {
    return <Navigate to={homePathFor(user.role)} replace />;
  }

  const submitWorker = async (values: WorkerFormValues) => {
    setServerError(null);
    try {
      const res = await apiFetch<{ user: AuthUser }>('/api/auth/complete-profile', {
        method: 'POST',
        body: JSON.stringify(values),
      });
      setUser(res.user);
      navigate(homePathFor(res.user.role), { replace: true });
    } catch (err) {
      setServerError(err instanceof ApiError ? err.message : 'Failed to save registration');
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <LayoutHeader />
      <main className="flex-1 max-w-2xl w-full mx-auto px-4 py-8">
        <div className="bg-white border border-slate-200 rounded-xl shadow-sm p-6 sm:p-8">
          <div className="flex items-start gap-3 mb-6">
            <div className="p-2.5 rounded-lg bg-amber-100 text-amberB2B">
              <ClipboardCheck className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-xl font-bold text-navy">
                Complete Registration Details ({user.role})
              </h2>
              <p className="text-xs text-slate-600 mt-1">
                First-login verification: fill in your profile details below to unlock your portal
                and enable Mobile OTP password recovery.
              </p>
            </div>
          </div>

          {serverError && (
            <div className="mb-4 rounded-lg bg-red-50 border border-red-200 px-3.5 py-2.5 text-sm text-red-700">
              {serverError}
            </div>
          )}

          <form onSubmit={workerForm.handleSubmit(submitWorker)} className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">Full Name *</label>
              <input
                type="text"
                {...workerForm.register('full_name')}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-navy"
              />
              {workerForm.formState.errors.full_name && (
                <p className="mt-1 text-xs text-red-600">
                  {workerForm.formState.errors.full_name.message}
                </p>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  Mobile Number *
                </label>
                <input
                  type="text"
                  placeholder="9876543210"
                  {...workerForm.register('mobile')}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-navy"
                />
                {workerForm.formState.errors.mobile && (
                  <p className="mt-1 text-xs text-red-600">
                    {workerForm.formState.errors.mobile.message}
                  </p>
                )}
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  Email Address *
                </label>
                <input
                  type="email"
                  {...workerForm.register('email')}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-navy"
                />
                {workerForm.formState.errors.email && (
                  <p className="mt-1 text-xs text-red-600">
                    {workerForm.formState.errors.email.message}
                  </p>
                )}
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1">
                Full Address *
              </label>
              <textarea
                rows={3}
                {...workerForm.register('address')}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-navy"
              />
              {workerForm.formState.errors.address && (
                <p className="mt-1 text-xs text-red-600">
                  {workerForm.formState.errors.address.message}
                </p>
              )}
            </div>

            <button
              type="submit"
              disabled={workerForm.formState.isSubmitting}
              className="w-full py-2.5 px-4 rounded-lg bg-navy hover:bg-navy-light text-white text-sm font-semibold transition-colors disabled:opacity-60"
            >
              {workerForm.formState.isSubmitting ? 'Saving...' : 'Save & Continue'}
            </button>
          </form>
        </div>
      </main>
    </div>
  );
}
