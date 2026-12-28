import { useEffect, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { CheckCircle2, Save, User, X } from 'lucide-react';
import { ApiError, apiFetch } from '../lib/api';
import { useAuthStore } from '../stores/authStore';
import { useBackClose } from '../hooks/useBackClose';
import type { AuthUser } from '../types/auth';

interface ProfileModalProps {
  isOpen: boolean;
  onClose: () => void;
}

interface EditableProfileDto {
  id: string;
  username: string;
  role: 'SUPER_ADMIN' | 'ADMIN' | 'WORKER';
  name: string;
  mobile: string;
  email: string;
  address: string;
}

export function ProfileModal({ isOpen, onClose }: ProfileModalProps) {
  const setUser = useAuthStore((s) => s.setUser);
  const [form, setForm] = useState<EditableProfileDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useBackClose(isOpen, onClose);

  const profileQuery = useQuery({
    queryKey: ['my-profile'],
    enabled: isOpen,
    queryFn: () =>
      apiFetch<{ user: AuthUser; profile: EditableProfileDto }>('/api/profile/me'),
  });

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    setSuccess(null);
    if (profileQuery.data?.profile) {
      setForm(profileQuery.data.profile);
    }
  }, [isOpen, profileQuery.data]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  const saveMutation = useMutation({
    mutationFn: () => {
      if (!form) throw new Error('Profile not loaded');
      return apiFetch<{ user: AuthUser; profile: EditableProfileDto }>('/api/profile/me', {
        method: 'PATCH',
        body: JSON.stringify({
          full_name: form.name,
          mobile: form.mobile,
          email: form.email,
          address: form.address,
        }),
      });
    },
    onSuccess: (res) => {
      setError(null);
      setForm(res.profile);
      setUser(res.user);
      setSuccess('Profile details updated.');
    },
    onError: (err) => {
      setSuccess(null);
      setError(err instanceof ApiError ? err.message : 'Unable to save profile');
    },
  });

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#F1F5F9] p-2 sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="my-profile-title"
    >
      <div
        className="flex flex-col w-full max-w-lg max-h-[90dvh] bg-white rounded-xl shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="shrink-0 flex items-center justify-between px-4 py-3 sm:px-5 bg-[#1B2A4A] text-white">
          <h3 id="my-profile-title" className="text-sm font-bold flex items-center gap-2">
            <User className="w-4 h-4 text-amberB2B" />
            User Info (My Profile)
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg hover:bg-white/15 text-slate-200 hover:text-white"
            aria-label="Close profile modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5 space-y-4">
          {profileQuery.isLoading || !form ? (
            <div className="py-10 text-center text-sm text-slate-500">
              Loading your profile...
            </div>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setError(null);
                setSuccess(null);
                saveMutation.mutate();
              }}
              className="space-y-4 text-sm"
            >
              {error && (
                <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700 font-medium">
                  {error}
                </div>
              )}
              {success && (
                <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2 text-xs text-emerald-800 font-semibold flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  {success}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    Username (Read-Only)
                  </label>
                  <input
                    type="text"
                    value={form.username}
                    disabled
                    readOnly
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-slate-100 text-slate-500 cursor-not-allowed font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Role</label>
                  <input
                    type="text"
                    value={form.role}
                    disabled
                    readOnly
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-slate-100 text-slate-500 cursor-not-allowed font-semibold"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Full Name *
                </label>
                <input
                  type="text"
                  required
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Mobile {form.role === 'WORKER' ? '*' : ''}
                  </label>
                  <input
                    type="text"
                    required={form.role === 'WORKER'}
                    placeholder="10-digit mobile"
                    value={form.mobile}
                    onChange={(e) => setForm({ ...form, mobile: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Email {form.role === 'WORKER' ? '*' : ''}
                  </label>
                  <input
                    type="email"
                    required={form.role === 'WORKER'}
                    placeholder="email@example.com"
                    value={form.email}
                    onChange={(e) => setForm({ ...form, email: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Address {form.role === 'WORKER' ? '*' : ''}
                </label>
                <input
                  type="text"
                  required={form.role === 'WORKER'}
                  placeholder="Full address"
                  value={form.address}
                  onChange={(e) => setForm({ ...form, address: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3.5 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={saveMutation.isPending}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-navy hover:bg-navy-light disabled:opacity-50 text-white text-xs font-bold"
                >
                  <Save className="w-3.5 h-3.5" />
                  {saveMutation.isPending ? 'Saving...' : 'Save Profile'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
