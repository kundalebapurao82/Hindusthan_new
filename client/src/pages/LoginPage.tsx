import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import {
  Building2,
  ClipboardCheck,
  FileText,
  KeyRound,
  Layers,
  Lock,
  LogIn,
  MapPin,
  Package,
  ShieldCheck,
  ShoppingBag,
  User,
  X,
} from 'lucide-react';
import { LayoutHeader } from '../components/LayoutHeader';
import hindustanLogo from '../assets/hindustan-logo.jpg';
import { useBackClose } from '../hooks/useBackClose';
import { ApiError, apiFetch } from '../lib/api';
import { FIRM_INFO, homePathFor } from '../lib/constants';
import { useAuthStore } from '../stores/authStore';
import type { AuthUser } from '../types/auth';

const loginFormSchema = z.object({
  username: z.string().trim().min(1, 'Username is required'),
  password: z.string().min(1, 'Password is required'),
});

type LoginFormValues = z.infer<typeof loginFormSchema>;

export function LoginPage() {
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const initialized = useAuthStore((s) => s.initialized);
  const setUser = useAuthStore((s) => s.setUser);
  const [serverError, setServerError] = useState<string | null>(null);
  const [loginModalOpen, setLoginModalOpen] = useState(false);

  useBackClose(loginModalOpen, () => setLoginModalOpen(false));

  useEffect(() => {
    if (!loginModalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLoginModalOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [loginModalOpen]);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<LoginFormValues>({
    resolver: zodResolver(loginFormSchema),
  });

  if (initialized && user) {
    if (!user.profile_completed) {
      return <Navigate to="/onboarding" replace />;
    }
    return <Navigate to={homePathFor(user.role)} replace />;
  }

  const openLoginModal = () => {
    setServerError(null);
    setLoginModalOpen(true);
  };

  const onSubmit = async (values: LoginFormValues) => {
    setServerError(null);
    try {
      const res = await apiFetch<{ user: AuthUser }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify(values),
      });
      setUser(res.user);
      setLoginModalOpen(false);
      if (!res.user.profile_completed) {
        navigate('/onboarding', { replace: true });
        return;
      }
      navigate(homePathFor(res.user.role), { replace: true });
    } catch (err) {
      setServerError(err instanceof ApiError ? err.message : 'Unable to sign in');
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <LayoutHeader
        homeTo="/login"
        rightSlot={
          <button
            type="button"
            onClick={openLoginModal}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[40px] rounded-lg bg-amberB2B hover:bg-amberB2B-dark text-white text-xs sm:text-sm font-bold shadow-xs transition-colors cursor-pointer"
          >
            <LogIn className="w-4 h-4 shrink-0" />
            <span>Login</span>
          </button>
        }
      />

      <main className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 py-6 sm:py-10 space-y-6 sm:space-y-8">
        {/* Hero Overview Card */}
        <section className="bg-gradient-to-br from-[#1B2A4A] via-[#1B2A4A] to-[#263C68] text-white rounded-2xl p-6 sm:p-10 shadow-md border border-navy/20">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-6">
            <div className="max-w-2xl space-y-4 order-2 sm:order-1">
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/10 border border-white/15 text-[11px] sm:text-xs font-semibold text-amber-300">
                <Building2 className="w-3.5 h-3.5 shrink-0" />
                <span>Wholesale, Distributor &amp; Trader • Kolhapur, Maharashtra</span>
              </div>

              <h1 className="text-2xl sm:text-4xl font-extrabold tracking-tight leading-tight">
                {FIRM_INFO.name}
              </h1>

              <p className="text-sm sm:text-base text-slate-200 leading-relaxed">
                Trusted wholesale supplier and distributor of ladies undergarments, brassieres,
                lingerie, leggings, and hosiery apparel located in Gandhinagar&apos;s wholesale
                textile market in Kolhapur-serving retail counters across Maharashtra & Karnataka.
              </p>

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={openLoginModal}
                  className="inline-flex items-center justify-center gap-2 px-5 py-3 min-h-[44px] rounded-xl bg-amberB2B hover:bg-amberB2B-dark text-white text-sm font-bold shadow-sm transition-colors cursor-pointer"
                >
                  <LogIn className="w-4 h-4" />
                  Portal Login
                </button>

                <div className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-xl bg-white/10 border border-white/15 text-xs text-slate-100">
                  <ShieldCheck className="w-4 h-4 text-amber-300 shrink-0" />
                  <span>
                    GSTIN: <strong className="font-mono">{FIRM_INFO.gstin}</strong>
                  </span>
                </div>
              </div>
            </div>

            <div className="order-1 sm:order-2 flex justify-center sm:justify-end shrink-0">
              <div className="w-32 h-32 sm:w-44 sm:h-44 rounded-2xl bg-white p-2 shadow-xl border border-white/20 flex items-center justify-center overflow-hidden">
                <img
                  src={hindustanLogo}
                  alt="M/S Hindustan-Brassiers Logo"
                  className="w-full h-full object-contain"
                />
              </div>
            </div>
          </div>
        </section>

        {/* Product Categories & Distribution Range */}
        <section className="space-y-3">
          <div>
            <h2 className="text-lg sm:text-xl font-bold text-navy">
              Wholesale Product Range
            </h2>
            <p className="text-xs sm:text-sm text-slate-600">
              Core product lines distributed from our Gandhinagar, Kolhapur wholesale hub.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-xs space-y-2">
              <div className="w-10 h-10 rounded-lg bg-amber-50 border border-amber-200 text-amberB2B flex items-center justify-center">
                <ShoppingBag className="w-5 h-5" />
              </div>
              <h3 className="text-sm sm:text-base font-bold text-navy">
                Brassieres &amp; Ladies Innerwear
              </h3>
              <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                Complete wholesale assortment of cotton, padded, daily-wear, and cup-size
                brassieres across multiple colors and size grids.
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-xs space-y-2">
              <div className="w-10 h-10 rounded-lg bg-sky-50 border border-sky-200 text-sky-700 flex items-center justify-center">
                <Layers className="w-5 h-5" />
              </div>
              <h3 className="text-sm sm:text-base font-bold text-navy">
                Lingerie, Leggings &amp; Hosiery
              </h3>
              <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                Authorized wholesale distribution of hosiery garments, leggings, and
                innerwear from reputed national brands including Lux, Bodycare &amp; carried
                lines.
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-xs space-y-2">
              <div className="w-10 h-10 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center">
                <Package className="w-5 h-5" />
              </div>
              <h3 className="text-sm sm:text-base font-bold text-navy">
                Standardized B2B Pack Supply
              </h3>
              <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                Supplied cleanly in wholesale pack quantities (6, 12, or 24 pieces per pack)
                with consistent color-and-size fulfillment for retail stores.
              </p>
            </div>
          </div>
        </section>

        {/* Wholesaler Portal Capabilities */}
        <section className="space-y-3">
          <div>
            <h2 className="text-lg sm:text-xl font-bold text-navy">
              Wholesale Billing &amp; Dispatch System
            </h2>
            <p className="text-xs sm:text-sm text-slate-600">
              Built for shop administrators and staff to manage parties, billing, and GST reports.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-xs space-y-1.5">
              <div className="flex items-center gap-2 text-sm font-bold text-navy">
                <ShoppingBag className="w-4 h-4 text-amberB2B shrink-0" />
                Fast Order &amp; Party Billing
              </div>
              <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                Select registered buyer parties, assemble packet quantities with live stock
                visibility, and adjust packs, rates, and discounts inline at billing time.
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-xs space-y-1.5">
              <div className="flex items-center gap-2 text-sm font-bold text-navy">
                <ClipboardCheck className="w-4 h-4 text-amberB2B shrink-0" />
                3-Step Dispatch &amp; Pending Tracking
              </div>
              <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                Clean progression from To Bill to Billed and Dispatched, with automatic shortfall
                tracking in the Master Pending queue.
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-xs space-y-1.5">
              <div className="flex items-center gap-2 text-sm font-bold text-navy">
                <FileText className="w-4 h-4 text-amberB2B shrink-0" />
                GST Tax Invoices &amp; UPI QR
              </div>
              <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                Download A4 GST Tax Invoices (CGST/SGST or IGST) with size-matrix breakdown and
                scannable UPI settlement QR.
              </p>
            </div>
          </div>
        </section>

        {/* Registered Firm Details & Bottom Login CTA */}
        <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-7 shadow-xs flex flex-col md:flex-row md:items-center md:justify-between gap-5">
          <div className="space-y-2 min-w-0">
            <h2 className="text-base sm:text-lg font-bold text-navy">
              Registered Wholesale Address &amp; Portal Access
            </h2>
            <p className="text-xs sm:text-sm text-slate-700 flex items-start gap-2">
              <MapPin className="w-4 h-4 text-amberB2B shrink-0 mt-0.5" />
              <span>{FIRM_INFO.address} - 416119</span>
            </p>
            <p className="text-xs text-slate-600">
              GSTIN: <strong className="font-mono text-navy">{FIRM_INFO.gstin}</strong> • State:{' '}
              <strong className="text-navy">Maharashtra</strong>
            </p>
            <p className="text-[11px] text-slate-500">
              New B2B accounts are provisioned exclusively by the Shop Admin. Public registration
              is disabled.
            </p>
          </div>

          <button
            type="button"
            onClick={openLoginModal}
            className="w-full md:w-auto min-h-[44px] inline-flex items-center justify-center gap-2 px-6 py-3 rounded-xl bg-navy hover:bg-navy-light text-white text-sm font-bold shadow-xs transition-colors shrink-0 cursor-pointer"
          >
            <LogIn className="w-4 h-4" />
            Sign In to Portal
          </button>
        </section>
      </main>

      {/* Existing Login Block inside Modal Window */}
      {loginModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4"
          onClick={() => setLoginModalOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-labelledby="portal-login-title"
        >
          <div
            className="w-full max-w-md bg-white border border-slate-200 rounded-2xl shadow-2xl p-6 sm:p-8 relative max-h-[92dvh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setLoginModalOpen(false)}
              className="w-9 h-9 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 flex items-center justify-center text-slate-500 hover:text-navy absolute top-4 right-4"
              aria-label="Close login window"
            >
              <X className="w-4 h-4" />
            </button>

            <div className="mb-6 pr-8">
              <h2 id="portal-login-title" className="text-xl font-bold text-navy">
                Wholesale Portal Sign In
              </h2>
              <p className="mt-1 text-xs text-slate-600">
                Sign in with the Username &amp; Password issued by M/S Hindustan-Brassiers.
              </p>
            </div>

            {serverError && (
              <div className="mb-4 rounded-lg bg-red-50 border border-red-200 px-3.5 py-2.5 text-sm text-red-700">
                {serverError}
              </div>
            )}

            <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  Username
                </label>
                <div className="relative">
                  <User className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                  <input
                    type="text"
                    autoComplete="username"
                    autoFocus
                    placeholder="Enter your issued username"
                    {...register('username')}
                    className="w-full min-h-[42px] pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-navy focus:border-navy"
                  />
                </div>
                {errors.username && (
                  <p className="mt-1 text-xs text-red-600">{errors.username.message}</p>
                )}
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  Password
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                  <input
                    type="password"
                    autoComplete="current-password"
                    placeholder="Enter your password"
                    {...register('password')}
                    className="w-full min-h-[42px] pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-navy focus:border-navy"
                  />
                </div>
                {errors.password && (
                  <p className="mt-1 text-xs text-red-600">{errors.password.message}</p>
                )}
              </div>

              <button
                type="submit"
                disabled={isSubmitting}
                className="w-full min-h-[44px] py-2.5 px-4 rounded-lg bg-navy hover:bg-navy-light text-white text-sm font-semibold transition-colors disabled:opacity-60 cursor-pointer"
              >
                {isSubmitting ? 'Signing in...' : 'Sign In'}
              </button>
            </form>

            <div className="mt-5 pt-4 border-t border-slate-200 flex items-center justify-between text-xs">
              <Link
                to="/forgot-password"
                className="inline-flex items-center gap-1.5 text-amberB2B hover:text-amberB2B-dark font-medium"
              >
                <KeyRound className="w-3.5 h-3.5" />
                Forgot Password? Reset via Mobile OTP
              </Link>
            </div>

            <p className="mt-4 text-[11px] text-slate-500 leading-relaxed">
              New B2B accounts are provisioned exclusively by the Shop Admin. Public registration
              is disabled.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
