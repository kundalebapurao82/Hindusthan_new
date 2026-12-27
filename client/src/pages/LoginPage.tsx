import { useEffect, useState } from 'react';
import { GoogleLogin, type CredentialResponse } from '@react-oauth/google';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  BadgeIndianRupee,
  Building2,
  CheckCircle2,
  Eye,
  EyeOff,
  FileSpreadsheet,
  KeyRound,
  Layers,
  Lock,
  LogIn,
  MapPin,
  PackageCheck,
  Phone,
  QrCode,
  ShieldCheck,
  Sparkles,
  Store,
  Truck,
  User,
  X,
} from 'lucide-react';
import { BrandMark } from '../components/BrandMark';
import { useBackClose } from '../hooks/useBackClose';
import { ApiError, apiFetch } from '../lib/api';
import { APP_FALLBACK_TITLE, APP_NAME } from '../lib/brand';
import { homePathFor } from '../lib/constants';
import { INDIAN_STATES } from '../lib/indianStates';
import { useAuthStore } from '../stores/authStore';
import type { AuthUser } from '../types/auth';

const loginFormSchema = z.object({
  username: z.string().trim().min(1, 'Username is required'),
  password: z.string().min(1, 'Password is required'),
});

const registerShopFormSchema = z.object({
  shopName: z.string().trim().min(2, 'Shop name is required (min 2 characters)'),
  ownerName: z.string().trim().min(2, 'Owner name is required'),
  username: z
    .string()
    .trim()
    .min(3, 'Username must be at least 3 characters')
    .regex(/^[a-zA-Z0-9_.-]+$/, 'Use letters, numbers, dots, underscores, or hyphens only'),
  password: z.string().min(6, 'Password must be at least 6 characters'),
  mobile: z
    .string()
    .trim()
    .regex(/^[6-9]\d{9}$/, 'Enter a valid 10-digit Indian mobile number'),
  state: z.string().trim().min(2, 'Select your shop state'),
  gstin: z
    .string()
    .trim()
    .optional()
    .refine(
      (v) => !v || /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/i.test(v),
      'Enter a valid 15-character GSTIN or leave blank'
    ),
  address: z.string().trim().optional(),
});

type LoginFormValues = z.infer<typeof loginFormSchema>;
type RegisterShopValues = z.infer<typeof registerShopFormSchema>;

const googleRegisterFormSchema = z.object({
  shopName: z.string().trim().min(2, 'Shop name is required (min 2 characters)'),
  ownerName: z.string().trim().min(2, 'Full name is required'),
  mobile: z
    .string()
    .trim()
    .regex(/^[6-9]\d{9}$/, 'Enter a valid 10-digit Indian mobile number'),
  address: z.string().trim().min(5, 'Shop address is required (min 5 characters)'),
  state: z.string().trim().min(2, 'Select your shop state'),
  gstin: z
    .string()
    .trim()
    .optional()
    .refine(
      (v) => !v || /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/i.test(v),
      'Enter a valid 15-character GSTIN or leave blank'
    ),
});
type GoogleRegisterValues = z.infer<typeof googleRegisterFormSchema>;

interface GoogleProfilePreview {
  email: string;
  name: string;
  picture: string | null;
}

const GOOGLE_CLIENT_ID = (import.meta.env.VITE_GOOGLE_CLIENT_ID || '').trim();

const FEATURE_TILES = [
  {
    title: 'Size & Color Pack Billing',
    description: 'Bill in 6/12/24-piece packs with live variant stock checks.',
    icon: Layers,
    badgeClass: 'bg-orange-50 text-[#C2410C] ring-orange-200/60',
  },
  {
    title: 'GST Invoices & UPI QR',
    description: 'Generate CGST/SGST or IGST A4 PDFs with scannable payment QR.',
    icon: QrCode,
    badgeClass: 'bg-indigo-50 text-[#1E3A5F] ring-indigo-200/60',
  },
  {
    title: 'Orders, Pending & Dispatch',
    description: 'Move bills cleanly from To Bill to Billed and Dispatched.',
    icon: Truck,
    badgeClass: 'bg-emerald-50 text-emerald-700 ring-emerald-200/60',
  },
  {
    title: 'Party Ledgers & Credit Notes',
    description: 'Track retailer balances, receipts, and GST sales returns effortlessly.',
    icon: BadgeIndianRupee,
    badgeClass: 'bg-violet-50 text-violet-700 ring-violet-200/60',
  },
  {
    title: '1-Click Accounting & GST Pack',
    description: 'Export ready-to-import files for Miracle, Tally, BUSY, and Zoho.',
    icon: FileSpreadsheet,
    badgeClass: 'bg-sky-50 text-sky-700 ring-sky-200/60',
  },
  {
    title: 'Staff Access & Audit Logs',
    description: 'Separate Admin and Worker permissions with complete activity tracking.',
    icon: ShieldCheck,
    badgeClass: 'bg-amber-50 text-amber-700 ring-amber-200/60',
  },
] as const;

const HOW_IT_WORKS = [
  {
    step: '1',
    title: 'Create Your Shop',
    text: 'Register your wholesale shop, state, and GSTIN in under a minute.',
  },
  {
    step: '2',
    title: 'Add Brands & Stock',
    text: 'Set up garment brands, categories, colors, and pack sizes.',
  },
  {
    step: '3',
    title: 'Bill & Export to CA',
    text: 'Print GST invoices on counter and download monthly CA packs.',
  },
] as const;

export function LoginPage() {
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const initialized = useAuthStore((s) => s.initialized);
  const setUser = useAuthStore((s) => s.setUser);

  const [loginModalOpen, setLoginModalOpen] = useState(false);
  const [registerModalOpen, setRegisterModalOpen] = useState(false);
  const [googleSetupOpen, setGoogleSetupOpen] = useState(false);
  const [googleSignupToken, setGoogleSignupToken] = useState('');
  const [googleProfile, setGoogleProfile] = useState<GoogleProfilePreview | null>(null);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [showLoginPassword, setShowLoginPassword] = useState(false);
  const [showRegPassword, setShowRegPassword] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [registerError, setRegisterError] = useState<string | null>(null);
  const [googleSetupError, setGoogleSetupError] = useState<string | null>(null);

  useBackClose(loginModalOpen, () => setLoginModalOpen(false));
  useBackClose(registerModalOpen, () => setRegisterModalOpen(false));
  useBackClose(googleSetupOpen, () => setGoogleSetupOpen(false));

  useEffect(() => {
    const anyOpen = loginModalOpen || registerModalOpen || googleSetupOpen;
    if (!anyOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLoginModalOpen(false);
        setRegisterModalOpen(false);
        setGoogleSetupOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [loginModalOpen, registerModalOpen, googleSetupOpen]);

  const loginForm = useForm<LoginFormValues>({
    resolver: zodResolver(loginFormSchema),
  });

  const registerForm = useForm<RegisterShopValues>({
    resolver: zodResolver(registerShopFormSchema),
    defaultValues: {
      state: 'Maharashtra',
    },
  });

  const googleSetupForm = useForm<GoogleRegisterValues>({
    resolver: zodResolver(googleRegisterFormSchema),
    defaultValues: {
      state: 'Maharashtra',
      ownerName: '',
    },
  });

  if (initialized && user) {
    if (!user.profile_completed) {
      return <Navigate to="/onboarding" replace />;
    }
    return <Navigate to={homePathFor(user.role)} replace />;
  }

  const openLoginModal = () => {
    setLoginError(null);
    setRegisterModalOpen(false);
    setGoogleSetupOpen(false);
    setLoginModalOpen(true);
  };

  const openRegisterModal = () => {
    setRegisterError(null);
    setLoginModalOpen(false);
    setGoogleSetupOpen(false);
    setRegisterModalOpen(true);
  };

  const handleGoogleCredential = async (
    credentialResponse: CredentialResponse,
    target: 'login' | 'register'
  ) => {
    const idToken = credentialResponse.credential;
    const setErr = target === 'login' ? setLoginError : setRegisterError;
    if (!idToken) {
      setErr('Google did not return a credential. Please try again.');
      return;
    }
    setErr(null);
    setGoogleBusy(true);
    try {
      const res = await apiFetch<
        | { status: 'LOGGED_IN'; user: AuthUser }
        | {
            status: 'NEEDS_SHOP_SETUP';
            googleSignupToken: string;
            googleProfile: GoogleProfilePreview;
          }
      >('/api/auth/google', {
        method: 'POST',
        body: JSON.stringify({ idToken }),
      });

      if (res.status === 'LOGGED_IN') {
        setUser(res.user);
        setLoginModalOpen(false);
        setRegisterModalOpen(false);
        setGoogleSetupOpen(false);
        navigate(homePathFor(res.user.role), { replace: true });
        return;
      }

      setGoogleSignupToken(res.googleSignupToken);
      setGoogleProfile(res.googleProfile);
      setGoogleSetupError(null);
      googleSetupForm.reset({
        shopName: '',
        ownerName: res.googleProfile.name || '',
        mobile: '',
        address: '',
        state: 'Maharashtra',
        gstin: '',
      });
      setLoginModalOpen(false);
      setRegisterModalOpen(false);
      setGoogleSetupOpen(true);
    } catch (err) {
      setErr(err instanceof ApiError ? err.message : 'Unable to sign in with Google');
    } finally {
      setGoogleBusy(false);
    }
  };

  const onGoogleSetupSubmit = async (values: GoogleRegisterValues) => {
    setGoogleSetupError(null);
    try {
      const res = await apiFetch<{ user: AuthUser }>('/api/auth/google/register-shop', {
        method: 'POST',
        body: JSON.stringify({
          googleSignupToken,
          shopName: values.shopName,
          ownerName: values.ownerName,
          mobile: values.mobile,
          state: values.state,
          address: values.address,
          gstin: values.gstin?.trim().toUpperCase() || undefined,
        }),
      });
      setUser(res.user);
      setGoogleSetupOpen(false);
      setGoogleSignupToken('');
      setGoogleProfile(null);
      navigate(homePathFor(res.user.role), { replace: true });
    } catch (err) {
      setGoogleSetupError(
        err instanceof ApiError ? err.message : 'Unable to create shop workspace'
      );
    }
  };

  const onLoginSubmit = async (values: LoginFormValues) => {
    setLoginError(null);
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
      setLoginError(err instanceof ApiError ? err.message : 'Unable to sign in');
    }
  };

  const onRegisterSubmit = async (values: RegisterShopValues) => {
    setRegisterError(null);
    try {
      const res = await apiFetch<{ user: AuthUser }>('/api/auth/register-shop', {
        method: 'POST',
        body: JSON.stringify({
          ...values,
          gstin: values.gstin?.trim().toUpperCase() || undefined,
          address: values.address?.trim() || undefined,
        }),
      });
      setUser(res.user);
      setRegisterModalOpen(false);
      navigate(homePathFor(res.user.role), { replace: true });
    } catch (err) {
      setRegisterError(err instanceof ApiError ? err.message : 'Unable to create shop workspace');
    }
  };

  return (
    <div className="min-h-screen bg-[#F8F9FB] text-slate-900 flex flex-col">
      {/* Sticky Navbar */}
      <header className="sticky top-0 z-40 h-16 bg-white/95 backdrop-blur border-b border-slate-200/80">
        <div className="max-w-6xl mx-auto h-full px-4 sm:px-6 flex items-center justify-between gap-4">
          <Link to="/" className="inline-flex items-center gap-2.5 focus:outline-none">
            <BrandMark showFallbackTitle />
          </Link>

          <nav className="flex items-center gap-2 sm:gap-3">
            <a
              href="#features"
              className="hidden sm:inline-flex items-center px-3 py-1.5 text-sm font-medium text-slate-600 hover:text-slate-900 transition-colors"
            >
              Features
            </a>
            <button
              type="button"
              onClick={openLoginModal}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 px-3.5 py-2 text-sm font-semibold text-slate-700 transition-colors"
            >
              <LogIn className="h-4 w-4" />
              Sign In
            </button>
            <button
              type="button"
              onClick={openRegisterModal}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#C2410C] hover:bg-[#9A3412] px-4 py-2 text-sm font-semibold text-white shadow-xs transition-colors"
            >
              Start Free
            </button>
          </nav>
        </div>
      </header>

      <main className="flex-1">
        {/* Hero Section */}
        <section className="max-w-6xl mx-auto px-4 sm:px-6 pt-10 pb-14 lg:pt-16 lg:pb-20">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-8 items-center">
            {/* Left Copy */}
            <div className="lg:col-span-6 space-y-6">
              <div className="inline-flex items-center gap-2 rounded-full border border-orange-200 bg-orange-50/90 px-3.5 py-1.5 text-xs font-semibold text-[#C2410C]">
                <Sparkles className="h-3.5 w-3.5" />
                Built for Cloth &amp; Garment Wholesalers
              </div>

              <h1 className="font-display text-3xl sm:text-4xl lg:text-[42px] font-extrabold tracking-tight text-slate-900 leading-[1.15]">
                Simple Wholesale Billing, Stock &amp; GST.
              </h1>

              <p className="text-base sm:text-lg text-slate-600 leading-relaxed max-w-xl">
                Manage size-color packs, party ledgers, GST bills, and 1-click CA exports.
              </p>

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={openRegisterModal}
                  className="inline-flex items-center gap-2 rounded-xl bg-[#C2410C] hover:bg-[#9A3412] px-5 py-3 text-sm font-semibold text-white shadow-sm transition-colors"
                >
                  Create Your Shop
                  <ArrowRight className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={openLoginModal}
                  className="inline-flex items-center gap-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 px-5 py-3 text-sm font-semibold text-slate-700 transition-colors"
                >
                  <LogIn className="h-4 w-4" />
                  Sign In
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 pt-2 text-xs font-medium text-slate-600">
                <span className="inline-flex items-center gap-1.5 rounded-lg bg-white border border-slate-200/80 px-2.5 py-1.5 shadow-xs">
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                  Private Shop Workspace
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-lg bg-white border border-slate-200/80 px-2.5 py-1.5 shadow-xs">
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                  Miracle &amp; Tally Ready
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-lg bg-white border border-slate-200/80 px-2.5 py-1.5 shadow-xs">
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                  Counter &amp; Mobile Ready
                </span>
              </div>
            </div>

            {/* Right Interactive Product Preview Card */}
            <div className="lg:col-span-6">
              <div className="rounded-2xl border border-slate-200/90 bg-white p-5 sm:p-6 shadow-md shadow-slate-200/60 space-y-4">
                <div className="flex items-center justify-between gap-3 border-b border-slate-100 pb-3.5">
                  <div className="flex items-center gap-2.5">
                    <div className="h-9 w-9 rounded-xl bg-indigo-50 text-[#1E3A5F] flex items-center justify-center">
                      <PackageCheck className="h-5 w-5" />
                    </div>
                    <div>
                      <p className="text-xs font-medium text-slate-500">Tax Invoice Preview</p>
                      <p className="font-display text-sm font-bold text-slate-900">
                        Bill #1042/26-27 • Shree Ganesh Garments
                      </p>
                    </div>
                  </div>
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-2.5 py-1 text-[11px] font-semibold text-emerald-700">
                    <FileSpreadsheet className="h-3 w-3" />
                    CA Pack Ready
                  </span>
                </div>

                {/* Line Items */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between rounded-xl bg-slate-50/90 border border-slate-200/70 px-3.5 py-2.5">
                    <div>
                      <p className="text-sm font-semibold text-slate-900">Cotton Kurta Set — Maroon</p>
                      <p className="text-xs text-slate-500">
                        Size L/XL • 10 Pkts × 12 Pcs • HSN 6204
                      </p>
                    </div>
                    <div className="text-right tabular-nums">
                      <p className="text-sm font-bold text-slate-900">₹50,400.00</p>
                      <p className="text-[11px] text-emerald-700 font-medium">5% GST Auto</p>
                    </div>
                  </div>

                  <div className="flex items-center justify-between rounded-xl bg-slate-50/90 border border-slate-200/70 px-3.5 py-2.5">
                    <div>
                      <p className="text-sm font-semibold text-slate-900">Denim Stretch Pant — Indigo</p>
                      <p className="text-xs text-slate-500">
                        Size 28-34 • 6 Pkts × 6 Pcs • HSN 6203
                      </p>
                    </div>
                    <div className="text-right tabular-nums">
                      <p className="text-sm font-bold text-slate-900">₹43,200.00</p>
                      <p className="text-[11px] text-[#1E3A5F] font-medium">12% GST Auto</p>
                    </div>
                  </div>
                </div>

                {/* Live GST Split Footer */}
                <div className="rounded-xl bg-[#1E3A5F]/[0.04] border border-[#1E3A5F]/15 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 tabular-nums">
                    <span>
                      CGST: <strong className="text-slate-900">₹3,852.00</strong>
                    </span>
                    <span>
                      SGST: <strong className="text-slate-900">₹3,852.00</strong>
                    </span>
                  </div>
                  <div className="text-right tabular-nums">
                    <span className="text-[11px] uppercase tracking-wider text-slate-500 font-semibold mr-2">
                      Grand Total
                    </span>
                    <span className="font-display text-lg font-extrabold text-slate-900">
                      ₹1,01,304.00
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* 6 Visual Feature Tiles */}
        <section id="features" className="scroll-mt-20 border-t border-slate-200/80 bg-white py-14">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 space-y-8">
            <div className="max-w-2xl space-y-1.5">
              <h2 className="font-display text-2xl font-bold text-slate-900">
                Everything your wholesale counter needs
              </h2>
              <p className="text-sm text-slate-600">
                Designed around pack billing, stock control, and clean Indian GST compliance.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
              {FEATURE_TILES.map((item) => {
                const Icon = item.icon;
                return (
                  <div
                    key={item.title}
                    className="rounded-2xl border border-slate-200/80 bg-[#F8F9FB]/60 p-5 hover:bg-white hover:shadow-sm transition-all"
                  >
                    <div
                      className={`inline-flex h-10 w-10 items-center justify-center rounded-xl ring-1 mb-3.5 ${item.badgeClass}`}
                    >
                      <Icon className="h-5 w-5" />
                    </div>
                    <h3 className="font-display text-base font-bold text-slate-900 mb-1">
                      {item.title}
                    </h3>
                    <p className="text-sm text-slate-600 leading-relaxed">{item.description}</p>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* 3-Step How It Works Strip */}
        <section className="border-t border-slate-200/80 bg-[#F8F9FB] py-12">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 space-y-6">
            <h2 className="font-display text-xl font-bold text-slate-900 text-center">
              Start billing in 3 quick steps
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {HOW_IT_WORKS.map((item) => (
                <div
                  key={item.step}
                  className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs flex items-start gap-3.5"
                >
                  <span className="h-8 w-8 shrink-0 rounded-full bg-[#1E3A5F] text-white font-display text-sm font-bold flex items-center justify-center">
                    {item.step}
                  </span>
                  <div>
                    <h3 className="font-display text-sm font-bold text-slate-900">
                      {item.step}. {item.title}
                    </h3>
                    <p className="text-xs text-slate-600 mt-1 leading-relaxed">{item.text}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Compact Bottom CTA */}
        <section className="border-t border-slate-200/80 bg-white py-10">
          <div className="max-w-4xl mx-auto px-4 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-4 rounded-2xl border border-slate-200/80 bg-[#F8F9FB] p-6">
            <div>
              <h2 className="font-display text-lg font-bold text-slate-900">
                Ready to simplify your wholesale counter?
              </h2>
              <p className="text-sm text-slate-600">
                Launch your private shop workspace with instant 14-day free trial.
              </p>
            </div>
            <button
              type="button"
              onClick={openRegisterModal}
              className="shrink-0 inline-flex items-center gap-2 rounded-xl bg-[#C2410C] hover:bg-[#9A3412] px-5 py-2.5 text-sm font-semibold text-white shadow-xs transition-colors"
            >
              Create Your Shop
              <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        </section>
      </main>

      {/* Minimal Footer */}
      <footer className="border-t border-slate-200/80 bg-white py-5">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-500">
          <BrandMark size="sm" showFallbackTitle />
          <span>{APP_NAME || APP_FALLBACK_TITLE} • GST Billing, Inventory &amp; Accounting</span>
        </div>
      </footer>

      {/* Sign-In Modal */}
      {loginModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 backdrop-blur-xs p-4"
          onClick={() => setLoginModalOpen(false)}
        >
          <div
            className="relative w-full max-w-md rounded-2xl bg-white border border-slate-200 shadow-2xl p-6 sm:p-7"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setLoginModalOpen(false)}
              className="absolute top-4 right-4 p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
              aria-label="Close sign in modal"
            >
              <X className="h-5 w-5" />
            </button>

            <div className="mb-5">
              <BrandMark size="sm" showFallbackTitle className="mb-3" />
              <h2 className="font-display text-xl font-bold text-slate-900">Sign In</h2>
              <p className="text-sm text-slate-600 mt-1">
                Sign in to your wholesale workspace.
              </p>
            </div>

            {loginError && (
              <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
                {loginError}
              </div>
            )}

            {GOOGLE_CLIENT_ID && (
              <div className="mb-4 space-y-3">
                <div className={`flex justify-center ${googleBusy ? 'opacity-60 pointer-events-none' : ''}`}>
                  <GoogleLogin
                    onSuccess={(res) => void handleGoogleCredential(res, 'login')}
                    onError={() => setLoginError('Google Sign-In failed. Please try again.')}
                    theme="outline"
                    size="large"
                    text="continue_with"
                    width="340"
                  />
                </div>
                <div className="flex items-center gap-3 text-xs text-slate-400">
                  <div className="h-px flex-1 bg-slate-200" />
                  <span>or</span>
                  <div className="h-px flex-1 bg-slate-200" />
                </div>
              </div>
            )}

            <form onSubmit={loginForm.handleSubmit(onLoginSubmit)} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Username</label>
                <div className="relative">
                  <User className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    autoFocus
                    autoComplete="username"
                    placeholder="Enter username"
                    {...loginForm.register('username')}
                    className="w-full h-10 pl-10 pr-3 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]/20 focus:border-[#1E3A5F]"
                  />
                </div>
                {loginForm.formState.errors.username && (
                  <p className="text-xs text-red-600 mt-1">
                    {loginForm.formState.errors.username.message}
                  </p>
                )}
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Password</label>
                <div className="relative">
                  <Lock className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type={showLoginPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    placeholder="Enter password"
                    {...loginForm.register('password')}
                    className="w-full h-10 pl-10 pr-10 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]/20 focus:border-[#1E3A5F]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowLoginPassword((prev) => !prev)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700"
                    aria-label={showLoginPassword ? 'Hide password' : 'Show password'}
                  >
                    {showLoginPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                {loginForm.formState.errors.password && (
                  <p className="text-xs text-red-600 mt-1">
                    {loginForm.formState.errors.password.message}
                  </p>
                )}
              </div>

              <button
                type="submit"
                disabled={loginForm.formState.isSubmitting}
                className="w-full h-10 rounded-xl bg-[#1E3A5F] hover:bg-[#162D4A] text-white text-sm font-semibold transition-colors disabled:bg-slate-200 disabled:text-slate-400"
              >
                {loginForm.formState.isSubmitting ? 'Signing In...' : 'Sign In'}
              </button>
            </form>

            <div className="mt-5 pt-4 border-t border-slate-200 space-y-2.5 text-center">
              <Link
                to="/forgot-password"
                className="inline-flex items-center justify-center gap-1.5 text-xs font-medium text-[#C2410C] hover:text-[#9A3412]"
              >
                <KeyRound className="h-3.5 w-3.5" />
                Forgot Password? Reset via Mobile OTP
              </Link>
              <p className="text-xs text-slate-600">
                New wholesaler?{' '}
                <button
                  type="button"
                  onClick={openRegisterModal}
                  className="font-semibold text-[#1E3A5F] hover:underline"
                >
                  Create your shop
                </button>
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Shop Registration Modal */}
      {registerModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 backdrop-blur-xs p-4 overflow-y-auto"
          onClick={() => setRegisterModalOpen(false)}
        >
          <div
            className="relative w-full max-w-lg rounded-2xl bg-white border border-slate-200 shadow-2xl p-6 sm:p-7 my-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setRegisterModalOpen(false)}
              className="absolute top-4 right-4 p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
              aria-label="Close registration modal"
            >
              <X className="h-5 w-5" />
            </button>

            <div className="mb-5">
              <div className="inline-flex items-center gap-1.5 rounded-full bg-orange-50 px-2.5 py-1 text-[11px] font-semibold text-[#C2410C] mb-2">
                <Store className="h-3.5 w-3.5" />
                14-Day Free Trial Workspace
              </div>
              <h2 className="font-display text-xl font-bold text-slate-900">
                Create Your Wholesale Shop
              </h2>
              <p className="text-sm text-slate-600 mt-1">
                Launch your isolated billing, stock, and GST accounting portal.
              </p>
            </div>

            {registerError && (
              <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
                {registerError}
              </div>
            )}

            {GOOGLE_CLIENT_ID && (
              <div className="mb-4 space-y-3">
                <div className={`flex justify-center ${googleBusy ? 'opacity-60 pointer-events-none' : ''}`}>
                  <GoogleLogin
                    onSuccess={(res) => void handleGoogleCredential(res, 'register')}
                    onError={() => setRegisterError('Google Sign-In failed. Please try again.')}
                    theme="outline"
                    size="large"
                    text="continue_with"
                    width="360"
                  />
                </div>
                <div className="flex items-center gap-3 text-xs text-slate-400">
                  <div className="h-px flex-1 bg-slate-200" />
                  <span>or</span>
                  <div className="h-px flex-1 bg-slate-200" />
                </div>
              </div>
            )}

            <form onSubmit={registerForm.handleSubmit(onRegisterSubmit)} className="space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Shop / Firm Name *
                  </label>
                  <div className="relative">
                    <Building2 className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      autoFocus
                      placeholder="e.g. Shree Laxmi Garments"
                      {...registerForm.register('shopName')}
                      className="w-full h-10 pl-9 pr-3 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]/20 focus:border-[#1E3A5F]"
                    />
                  </div>
                  {registerForm.formState.errors.shopName && (
                    <p className="text-xs text-red-600 mt-1">
                      {registerForm.formState.errors.shopName.message}
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Owner Full Name *
                  </label>
                  <div className="relative">
                    <User className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      placeholder="e.g. Rajesh Shah"
                      {...registerForm.register('ownerName')}
                      className="w-full h-10 pl-9 pr-3 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]/20 focus:border-[#1E3A5F]"
                    />
                  </div>
                  {registerForm.formState.errors.ownerName && (
                    <p className="text-xs text-red-600 mt-1">
                      {registerForm.formState.errors.ownerName.message}
                    </p>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Login Username *
                  </label>
                  <input
                    type="text"
                    autoComplete="username"
                    placeholder="e.g. laxmi.admin"
                    {...registerForm.register('username')}
                    className="w-full h-10 px-3 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]/20 focus:border-[#1E3A5F]"
                  />
                  {registerForm.formState.errors.username && (
                    <p className="text-xs text-red-600 mt-1">
                      {registerForm.formState.errors.username.message}
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Password *
                  </label>
                  <div className="relative">
                    <input
                      type={showRegPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      placeholder="Min 6 characters"
                      {...registerForm.register('password')}
                      className="w-full h-10 pl-3 pr-10 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]/20 focus:border-[#1E3A5F]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowRegPassword((prev) => !prev)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700"
                      aria-label={showRegPassword ? 'Hide password' : 'Show password'}
                    >
                      {showRegPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                  {registerForm.formState.errors.password && (
                    <p className="text-xs text-red-600 mt-1">
                      {registerForm.formState.errors.password.message}
                    </p>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Mobile Number *
                  </label>
                  <div className="relative">
                    <Phone className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="tel"
                      placeholder="10-digit mobile"
                      {...registerForm.register('mobile')}
                      className="w-full h-10 pl-9 pr-3 rounded-xl border border-slate-300 text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]/20 focus:border-[#1E3A5F]"
                    />
                  </div>
                  {registerForm.formState.errors.mobile && (
                    <p className="text-xs text-red-600 mt-1">
                      {registerForm.formState.errors.mobile.message}
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Shop State (GST) *
                  </label>
                  <div className="relative">
                    <MapPin className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <select
                      {...registerForm.register('state')}
                      className="w-full h-10 pl-9 pr-3 rounded-xl border border-slate-300 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]/20 focus:border-[#1E3A5F]"
                    >
                      {INDIAN_STATES.map((st) => (
                        <option key={st} value={st}>
                          {st}
                        </option>
                      ))}
                    </select>
                  </div>
                  {registerForm.formState.errors.state && (
                    <p className="text-xs text-red-600 mt-1">
                      {registerForm.formState.errors.state.message}
                    </p>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    GSTIN <span className="text-slate-400 font-normal">(optional)</span>
                  </label>
                  <input
                    type="text"
                    placeholder="27ABCDE1234F1Z5"
                    {...registerForm.register('gstin')}
                    className="w-full h-10 px-3 rounded-xl border border-slate-300 text-sm font-mono uppercase focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]/20 focus:border-[#1E3A5F]"
                  />
                  {registerForm.formState.errors.gstin && (
                    <p className="text-xs text-red-600 mt-1">
                      {registerForm.formState.errors.gstin.message}
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Shop City / Address <span className="text-slate-400 font-normal">(optional)</span>
                  </label>
                  <input
                    type="text"
                    placeholder="Market / City"
                    {...registerForm.register('address')}
                    className="w-full h-10 px-3 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]/20 focus:border-[#1E3A5F]"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={registerForm.formState.isSubmitting}
                className="w-full h-10 mt-1 rounded-xl bg-[#C2410C] hover:bg-[#9A3412] text-white text-sm font-semibold transition-colors disabled:bg-slate-200 disabled:text-slate-400"
              >
                {registerForm.formState.isSubmitting ? 'Creating Your Shop...' : 'Create Shop Workspace'}
              </button>
            </form>

            <p className="mt-4 pt-3 border-t border-slate-200 text-center text-xs text-slate-600">
              Already have an account?{' '}
              <button
                type="button"
                onClick={openLoginModal}
                className="font-semibold text-[#1E3A5F] hover:underline"
              >
                Sign in
              </button>
            </p>
          </div>
        </div>
      )}

      {/* Complete Your Shop Details Modal (First-Time Google Sign-In) */}
      {googleSetupOpen && googleProfile && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 backdrop-blur-xs p-4 overflow-y-auto"
          onClick={() => setGoogleSetupOpen(false)}
        >
          <div
            className="relative w-full max-w-lg rounded-2xl bg-white border border-slate-200 shadow-2xl p-6 sm:p-7 my-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setGoogleSetupOpen(false)}
              className="absolute top-4 right-4 p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
              aria-label="Close Google shop setup"
            >
              <X className="h-5 w-5" />
            </button>

            <div className="mb-4">
              <div className="inline-flex items-center gap-1.5 rounded-full bg-orange-50 px-2.5 py-1 text-[11px] font-semibold text-[#C2410C] mb-2">
                <Store className="h-3.5 w-3.5" />
                14-Day Free Trial Workspace
              </div>
              <h2 className="font-display text-xl font-bold text-slate-900">
                Complete Your Shop Details
              </h2>
              <p className="text-sm text-slate-600 mt-1">
                Finish setting up your wholesale shop — no username or password required.
              </p>
            </div>

            {/* Verified Google Identity Banner */}
            <div className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3.5 py-3 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                {googleProfile.picture ? (
                  <img
                    src={googleProfile.picture}
                    alt={googleProfile.name || googleProfile.email}
                    referrerPolicy="no-referrer"
                    className="w-10 h-10 rounded-full object-cover border border-emerald-200 shrink-0"
                  />
                ) : (
                  <div className="w-10 h-10 rounded-full bg-emerald-200 text-emerald-900 font-bold flex items-center justify-center shrink-0">
                    {(googleProfile.name || googleProfile.email).charAt(0).toUpperCase()}
                  </div>
                )}
                <div className="min-w-0">
                  <div className="text-sm font-bold text-slate-900 truncate">
                    {googleProfile.name || 'Google Account'}
                  </div>
                  <div className="flex items-center gap-1.5 text-xs text-emerald-800 truncate">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-600" />
                    <span className="truncate">{googleProfile.email}</span>
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setGoogleSetupOpen(false);
                  setGoogleSignupToken('');
                  setGoogleProfile(null);
                  setLoginModalOpen(true);
                }}
                className="text-[11px] font-semibold text-[#1E3A5F] hover:underline whitespace-nowrap shrink-0"
              >
                Use another Google account
              </button>
            </div>

            {googleSetupError && (
              <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
                {googleSetupError}
              </div>
            )}

            <form
              onSubmit={googleSetupForm.handleSubmit(onGoogleSetupSubmit)}
              className="space-y-3.5"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Shop / Firm Name *
                  </label>
                  <div className="relative">
                    <Building2 className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      autoFocus
                      placeholder="e.g. Shree Laxmi Garments"
                      {...googleSetupForm.register('shopName')}
                      className="w-full h-10 pl-9 pr-3 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]/20 focus:border-[#1E3A5F]"
                    />
                  </div>
                  {googleSetupForm.formState.errors.shopName && (
                    <p className="text-xs text-red-600 mt-1">
                      {googleSetupForm.formState.errors.shopName.message}
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Full Name *
                  </label>
                  <div className="relative">
                    <User className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      placeholder="e.g. Rajesh Shah"
                      {...googleSetupForm.register('ownerName')}
                      className="w-full h-10 pl-9 pr-3 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]/20 focus:border-[#1E3A5F]"
                    />
                  </div>
                  {googleSetupForm.formState.errors.ownerName && (
                    <p className="text-xs text-red-600 mt-1">
                      {googleSetupForm.formState.errors.ownerName.message}
                    </p>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Mobile Number *
                  </label>
                  <div className="relative">
                    <Phone className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="tel"
                      placeholder="10-digit mobile"
                      {...googleSetupForm.register('mobile')}
                      className="w-full h-10 pl-9 pr-3 rounded-xl border border-slate-300 text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]/20 focus:border-[#1E3A5F]"
                    />
                  </div>
                  {googleSetupForm.formState.errors.mobile && (
                    <p className="text-xs text-red-600 mt-1">
                      {googleSetupForm.formState.errors.mobile.message}
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    State (GST) *
                  </label>
                  <div className="relative">
                    <MapPin className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <select
                      {...googleSetupForm.register('state')}
                      className="w-full h-10 pl-9 pr-3 rounded-xl border border-slate-300 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]/20 focus:border-[#1E3A5F]"
                    >
                      {INDIAN_STATES.map((st) => (
                        <option key={st} value={st}>
                          {st}
                        </option>
                      ))}
                    </select>
                  </div>
                  {googleSetupForm.formState.errors.state && (
                    <p className="text-xs text-red-600 mt-1">
                      {googleSetupForm.formState.errors.state.message}
                    </p>
                  )}
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Shop Address *
                </label>
                <input
                  type="text"
                  placeholder="Full shop address, market, city"
                  {...googleSetupForm.register('address')}
                  className="w-full h-10 px-3 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]/20 focus:border-[#1E3A5F]"
                />
                {googleSetupForm.formState.errors.address && (
                  <p className="text-xs text-red-600 mt-1">
                    {googleSetupForm.formState.errors.address.message}
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  GSTIN <span className="text-slate-400 font-normal">(optional)</span>
                </label>
                <input
                  type="text"
                  placeholder="27ABCDE1234F1Z5"
                  {...googleSetupForm.register('gstin')}
                  className="w-full h-10 px-3 rounded-xl border border-slate-300 text-sm font-mono uppercase focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]/20 focus:border-[#1E3A5F]"
                />
                {googleSetupForm.formState.errors.gstin && (
                  <p className="text-xs text-red-600 mt-1">
                    {googleSetupForm.formState.errors.gstin.message}
                  </p>
                )}
              </div>

              <button
                type="submit"
                disabled={googleSetupForm.formState.isSubmitting}
                className="w-full h-10 mt-1 rounded-xl bg-[#C2410C] hover:bg-[#9A3412] text-white text-sm font-semibold transition-colors disabled:bg-slate-200 disabled:text-slate-400"
              >
                {googleSetupForm.formState.isSubmitting
                  ? 'Creating Your Shop...'
                  : 'Create My Shop Workspace'}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
