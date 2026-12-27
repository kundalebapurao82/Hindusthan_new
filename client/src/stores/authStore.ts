import { create } from 'zustand';
import { apiFetch } from '../lib/api';
import { queryClient } from '../lib/queryClient';
import { disconnectActiveSocket } from '../hooks/useRealtimeSync';
import type { AuthUser } from '../types/auth';

function clearTenantClientState(): void {
  void queryClient.cancelQueries();
  queryClient.clear();
  disconnectActiveSocket();
  try {
    sessionStorage.clear();
    // Preserve only theme/UI prefs if ever added; remove all tenant/app data keys
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && !k.startsWith('theme')) {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) {
      localStorage.removeItem(k);
    }
  } catch {
    // ignore storage errors in private/restricted browsers
  }
}

function didIdentityChange(prev: AuthUser | null, next: AuthUser | null): boolean {
  if (!prev && !next) return false;
  if (!prev || !next) return true;
  return prev.id !== next.id || (prev.tenant_id ?? null) !== (next.tenant_id ?? null);
}

interface AuthState {
  user: AuthUser | null;
  initialized: boolean;
  isLoading: boolean;
  setUser: (user: AuthUser | null) => void;
  fetchMe: () => Promise<AuthUser | null>;
  logout: () => Promise<void>;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  user: null,
  initialized: false,
  isLoading: false,

  setUser: (nextUser) => {
    const prevUser = get().user;
    if (didIdentityChange(prevUser, nextUser)) {
      clearTenantClientState();
    }
    set({ user: nextUser, initialized: true });
  },

  fetchMe: async () => {
    set({ isLoading: true });
    try {
      const prevUser = get().user;
      const res = await apiFetch<{ user: AuthUser }>('/api/auth/me');
      if (didIdentityChange(prevUser, res.user)) {
        clearTenantClientState();
      }
      set({ user: res.user, initialized: true, isLoading: false });
      return res.user;
    } catch {
      clearTenantClientState();
      set({ user: null, initialized: true, isLoading: false });
      return null;
    }
  },

  logout: async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } finally {
      clearTenantClientState();
      set({ user: null, initialized: true });
    }
  },
}));
