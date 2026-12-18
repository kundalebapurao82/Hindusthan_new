import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, KeyRound, Smartphone } from 'lucide-react';
import { ApiError, apiFetch } from '../lib/api';
import { LayoutHeader } from '../components/LayoutHeader';

const step1Schema = z.object({
  identifier: z.string().trim().min(2, 'Enter your username or 10-digit mobile number'),
});

const step2Schema = z.object({
  otp: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'Enter the 6-digit OTP'),
});

const step3Schema = z
  .object({
    newPassword: z.string().min(8, 'Password must be at least 8 characters'),
    confirmPassword: z.string().min(1, 'Confirm your new password'),
  })
  .refine((d) => d.newPassword === d.confirmPassword, {
    path: ['confirmPassword'],
    message: 'Passwords do not match',
  });

export function ForgotPasswordPage() {
  const navigate = useNavigate();
  const [step, setStep] = useState<'REQUEST' | 'VERIFY' | 'RESET' | 'DONE'>('REQUEST');
  const [identifier, setIdentifier] = useState('');
  const [verifiedOtp, setVerifiedOtp] = useState('');
  const [maskedMobile, setMaskedMobile] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setInterval(() => {
      setCooldown((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [cooldown]);

  const requestForm = useForm<z.infer<typeof step1Schema>>({
    resolver: zodResolver(step1Schema),
  });

  const verifyForm = useForm<z.infer<typeof step2Schema>>({
    resolver: zodResolver(step2Schema),
  });

  const resetForm = useForm<z.infer<typeof step3Schema>>({
    resolver: zodResolver(step3Schema),
  });

  const handleRequestOtp = async (values: z.infer<typeof step1Schema>) => {
    setErrorMsg(null);
    setInfoMsg(null);
    try {
      const res = await apiFetch<{
        message: string;
        maskedMobile: string;
        cooldownSeconds: number;
      }>('/api/auth/otp/request', {
        method: 'POST',
        body: JSON.stringify(values),
      });
      setIdentifier(values.identifier);
      setMaskedMobile(res.maskedMobile);
      setCooldown(res.cooldownSeconds);
      setInfoMsg(`OTP sent to ${res.maskedMobile}. Valid for 5 minutes.`);
      setStep('VERIFY');
    } catch (err) {
      if (err instanceof ApiError && err.retryAfterSeconds) {
        setCooldown(err.retryAfterSeconds);
      }
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to send OTP');
    }
  };

  const handleResendOtp = async () => {
    if (cooldown > 0 || !identifier) return;
    await handleRequestOtp({ identifier });
  };

  const handleVerifyOtp = async (values: z.infer<typeof step2Schema>) => {
    setErrorMsg(null);
    try {
      await apiFetch<{ verified: boolean }>('/api/auth/otp/verify', {
        method: 'POST',
        body: JSON.stringify({ identifier, otp: values.otp }),
      });
      setVerifiedOtp(values.otp);
      setStep('RESET');
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'OTP verification failed');
    }
  };

  const handleResetPassword = async (values: z.infer<typeof step3Schema>) => {
    setErrorMsg(null);
    try {
      await apiFetch<{ message: string }>('/api/auth/otp/reset', {
        method: 'POST',
        body: JSON.stringify({
          identifier,
          otp: verifiedOtp,
          newPassword: values.newPassword,
        }),
      });
      setStep('DONE');
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to reset password');
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <LayoutHeader />
      <main className="flex-1 flex items-center justify-center px-4 py-10">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl shadow-sm p-6 sm:p-8">
          <div className="mb-5">
            <Link
              to="/login"
              className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-navy mb-3"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back to Sign In
            </Link>
            <h2 className="text-xl font-bold text-navy">Mobile OTP Password Reset</h2>
            <p className="mt-1 text-xs text-slate-600">
              Available for Staff (Worker) accounts with a registered mobile number.
            </p>
          </div>

          {errorMsg && (
            <div className="mb-4 rounded-lg bg-red-50 border border-red-200 px-3.5 py-2.5 text-sm text-red-700">
              {errorMsg}
            </div>
          )}

          {infoMsg && step !== 'DONE' && (
            <div className="mb-4 rounded-lg bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-xs text-amber-900">
              {infoMsg}
            </div>
          )}

          {step === 'REQUEST' && (
            <form onSubmit={requestForm.handleSubmit(handleRequestOtp)} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  Username or Registered Mobile
                </label>
                <div className="relative">
                  <Smartphone className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                  <input
                    type="text"
                    placeholder="e.g. worker01 or 9876543210"
                    {...requestForm.register('identifier')}
                    className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-navy"
                  />
                </div>
                {requestForm.formState.errors.identifier && (
                  <p className="mt-1 text-xs text-red-600">
                    {requestForm.formState.errors.identifier.message}
                  </p>
                )}
              </div>

              <button
                type="submit"
                disabled={requestForm.formState.isSubmitting}
                className="w-full py-2.5 px-4 rounded-lg bg-navy hover:bg-navy-light text-white text-sm font-semibold transition-colors disabled:opacity-60"
              >
                {requestForm.formState.isSubmitting ? 'Sending OTP...' : 'Send 6-Digit OTP'}
              </button>
            </form>
          )}

          {step === 'VERIFY' && (
            <form onSubmit={verifyForm.handleSubmit(handleVerifyOtp)} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  Enter 6-Digit OTP sent to {maskedMobile}
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  placeholder="6-digit OTP"
                  {...verifyForm.register('otp')}
                  className="w-full px-3 py-2 text-center tracking-[0.35em] font-mono text-lg border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-navy"
                />
                {verifyForm.formState.errors.otp && (
                  <p className="mt-1 text-xs text-red-600">
                    {verifyForm.formState.errors.otp.message}
                  </p>
                )}
              </div>

              <button
                type="submit"
                disabled={verifyForm.formState.isSubmitting}
                className="w-full py-2.5 px-4 rounded-lg bg-navy hover:bg-navy-light text-white text-sm font-semibold transition-colors disabled:opacity-60"
              >
                {verifyForm.formState.isSubmitting ? 'Verifying...' : 'Verify OTP'}
              </button>

              <div className="flex items-center justify-between text-xs pt-1">
                <button
                  type="button"
                  onClick={() => setStep('REQUEST')}
                  className="text-slate-600 hover:text-navy"
                >
                  Change Username / Mobile
                </button>
                <button
                  type="button"
                  disabled={cooldown > 0}
                  onClick={handleResendOtp}
                  className="font-medium text-amberB2B disabled:text-slate-400"
                >
                  {cooldown > 0 ? `Resend OTP in ${cooldown}s` : 'Resend OTP'}
                </button>
              </div>
            </form>
          )}

          {step === 'RESET' && (
            <form onSubmit={resetForm.handleSubmit(handleResetPassword)} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  New Password
                </label>
                <div className="relative">
                  <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                  <input
                    type="password"
                    placeholder="Minimum 8 characters"
                    {...resetForm.register('newPassword')}
                    className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-navy"
                  />
                </div>
                {resetForm.formState.errors.newPassword && (
                  <p className="mt-1 text-xs text-red-600">
                    {resetForm.formState.errors.newPassword.message}
                  </p>
                )}
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  Confirm New Password
                </label>
                <input
                  type="password"
                  placeholder="Re-enter new password"
                  {...resetForm.register('confirmPassword')}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-navy"
                />
                {resetForm.formState.errors.confirmPassword && (
                  <p className="mt-1 text-xs text-red-600">
                    {resetForm.formState.errors.confirmPassword.message}
                  </p>
                )}
              </div>

              <button
                type="submit"
                disabled={resetForm.formState.isSubmitting}
                className="w-full py-2.5 px-4 rounded-lg bg-amberB2B hover:bg-amberB2B-dark text-white text-sm font-semibold transition-colors disabled:opacity-60"
              >
                {resetForm.formState.isSubmitting ? 'Updating Password...' : 'Set New Password'}
              </button>
            </form>
          )}

          {step === 'DONE' && (
            <div className="text-center py-4 space-y-4">
              <CheckCircle2 className="w-12 h-12 text-emerald-600 mx-auto" />
              <div>
                <h3 className="text-base font-semibold text-navy">Password Updated</h3>
                <p className="text-xs text-slate-600 mt-1">
                  All previous active sessions have been revoked for security.
                </p>
              </div>
              <button
                type="button"
                onClick={() => navigate('/login', { replace: true })}
                className="w-full py-2.5 px-4 rounded-lg bg-navy hover:bg-navy-light text-white text-sm font-semibold"
              >
                Proceed to Sign In
              </button>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
