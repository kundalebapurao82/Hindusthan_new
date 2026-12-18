import { create } from 'zustand';
import { apiFetch } from '../lib/api';
import type { AuthUser } from '../types/auth';

interface AuthState {
  user: AuthUser | null;
  initialized: boolean;
  isLoading: boolean;
  setUser: (user: AuthUser | null) => void;
  fetchMe: () => Promise<AuthUser | null>;
  logout: () => Promise<void>;
}

export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  initialized: false,
  isLoading: false,

  setUser: (user) => set({ user, initialized: true }),

  fetchMe: async () => {
    set({ isLoading: true });
    try {
      const res = await apiFetch<{ user: AuthUser }>('/api/auth/me');
      set({ user: res.user, initialized: true, isLoading: false });
      return res.user;
    } catch {
      set({ user: null, initialized: true, isLoading: false });
      return null;
    }
  },

  logout: async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } finally {
      set({ user: null, initialized: true });
    }
  },
}));
