import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bell,
  FilePlus2,
  Receipt,
  Truck,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { apiFetch } from '../lib/api';
import { useAuthStore } from '../stores/authStore';
import { formatIstDateTime } from '../utils/orderStatus';

export interface NotificationItemDto {
  id: string;
  user_id: string;
  type: string;
  title: string;
  message: string;
  target_path: string;
  order_id: string | null;
  is_read: boolean;
  created_at: string;
}

interface NotificationsResponse {
  notifications: NotificationItemDto[];
  unread_count: number;
}

function getNotificationVisual(type: string) {
  switch (type) {
    case 'ORDER_CREATED':
      return {
        icon: FilePlus2,
        iconBg: 'bg-amber-100 text-amberB2B',
      };
    case 'ORDER_BILLED':
      return {
        icon: Receipt,
        iconBg: 'bg-indigo-100 text-indigo-700',
      };
    case 'ORDER_DISPATCHED':
      return {
        icon: Truck,
        iconBg: 'bg-emerald-100 text-emerald-700',
      };
    default:
      return {
        icon: Bell,
        iconBg: 'bg-slate-100 text-slate-700',
      };
  }
}

export function NotificationBell() {
  const user = useAuthStore((s) => s.user);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const queryKey = ['notifications', user?.id ?? 'anon'] as const;

  const notificationsQuery = useQuery({
    queryKey,
    enabled: Boolean(user?.id && user?.profile_completed),
    queryFn: () => apiFetch<NotificationsResponse>('/api/notifications'),
    refetchInterval: 60_000,
  });

  const markReadMutation = useMutation({
    mutationFn: (id: string) =>
      apiFetch<{ ok: boolean; unread_count: number }>(`/api/notifications/${id}/read`, {
        method: 'PATCH',
      }),
    onMutate: async (id) => {
      await queryClient.cancelQueries({ queryKey });
      const prev = queryClient.getQueryData<NotificationsResponse>(queryKey);
      if (prev) {
        const target = prev.notifications.find((n) => n.id === id);
        const decrement = target && !target.is_read ? 1 : 0;
        queryClient.setQueryData<NotificationsResponse>(queryKey, {
          notifications: prev.notifications.map((n) =>
            n.id === id ? { ...n, is_read: true } : n
          ),
          unread_count: Math.max(0, prev.unread_count - decrement),
        });
      }
      return { prev };
    },
    onError: (_err, _id, ctx) => {
      if (ctx?.prev) {
        queryClient.setQueryData(queryKey, ctx.prev);
      }
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey });
    },
  });

  const markAllReadMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ ok: boolean; unread_count: number }>('/api/notifications/read-all', {
        method: 'POST',
      }),
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey });
      const prev = queryClient.getQueryData<NotificationsResponse>(queryKey);
      if (prev) {
        queryClient.setQueryData<NotificationsResponse>(queryKey, {
          notifications: prev.notifications.map((n) => ({ ...n, is_read: true })),
          unread_count: 0,
        });
      }
      return { prev };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prev) {
        queryClient.setQueryData(queryKey, ctx.prev);
      }
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey });
    },
  });

  useEffect(() => {
    if (!open) return;
    const handlePointer = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', handlePointer);
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('mousedown', handlePointer);
      window.removeEventListener('keydown', handleKey);
    };
  }, [open]);

  if (!user?.profile_completed) return null;

  const notifications = notificationsQuery.data?.notifications ?? [];
  const unreadCount = notificationsQuery.data?.unread_count ?? 0;

  const handleNotificationClick = (notif: NotificationItemDto) => {
    if (!notif.is_read) {
      markReadMutation.mutate(notif.id);
    }
    setOpen(false);
    void queryClient.invalidateQueries({ queryKey: ['fulfillment-orders'] });
    void queryClient.invalidateQueries({ queryKey: ['master-pending'] });
    void queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] });
    navigate(notif.target_path);
  };

  return (
    <div className="relative" ref={containerRef}>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="relative w-11 h-11 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg hover:bg-white/10 active:bg-white/15 transition-colors"
        aria-label={`Notifications${unreadCount > 0 ? ` (${unreadCount} unread)` : ''}`}
        aria-expanded={open}
      >
        <Bell className="w-5 h-5" />
        {unreadCount > 0 && (
          <span className="absolute top-1.5 right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-red-500 text-white text-[10px] font-extrabold leading-none flex items-center justify-center ring-2 ring-[#1B2A4A]">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div
          className="fixed inset-x-2 top-[58px] sm:inset-x-auto sm:absolute sm:right-0 sm:top-12 sm:w-96 rounded-xl bg-white text-slate-800 shadow-2xl border border-slate-200 overflow-hidden z-50"
          role="dialog"
          aria-label="Notifications"
        >
          <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between gap-2 bg-slate-50/70">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-sm font-bold text-navy">Notifications</span>
              {unreadCount > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amberB2B text-[11px] font-bold">
                  {unreadCount} unread
                </span>
              )}
            </div>
            {unreadCount > 0 && (
              <button
                type="button"
                disabled={markAllReadMutation.isPending}
                onClick={() => markAllReadMutation.mutate()}
                className="text-xs font-semibold text-navy hover:text-amberB2B transition-colors shrink-0"
              >
                Mark all read
              </button>
            )}
          </div>

          <div className="max-h-[min(70dvh,26rem)] overflow-y-auto divide-y divide-slate-100">
            {notificationsQuery.isLoading ? (
              <div className="px-4 py-8 text-center text-xs text-slate-500">
                Loading notifications...
              </div>
            ) : notifications.length === 0 ? (
              <div className="px-4 py-9 text-center space-y-1.5">
                <Bell className="w-7 h-7 text-slate-300 mx-auto" />
                <div className="text-xs font-semibold text-slate-600">
                  No notifications yet
                </div>
                <p className="text-[11px] text-slate-400">
                  Order updates and status alerts will appear here.
                </p>
              </div>
            ) : (
              notifications.map((notif) => {
                const { icon: Icon, iconBg } = getNotificationVisual(notif.type);
                return (
                  <button
                    key={notif.id}
                    type="button"
                    onClick={() => handleNotificationClick(notif)}
                    className={`w-full text-left px-3.5 py-3 flex items-start gap-3 transition-colors cursor-pointer ${
                      notif.is_read
                        ? 'bg-white hover:bg-slate-50'
                        : 'bg-amber-50/45 hover:bg-amber-50/80'
                    }`}
                  >
                    <span
                      className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${iconBg}`}
                    >
                      <Icon className="w-4 h-4" />
                    </span>
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-navy truncate">
                          {notif.title}
                        </span>
                        {!notif.is_read && (
                          <span
                            className="w-2 h-2 rounded-full bg-amberB2B shrink-0"
                            aria-label="Unread"
                          />
                        )}
                      </div>
                      <p className="text-xs text-slate-600 leading-snug break-words">
                        {notif.message}
                      </p>
                      <div className="text-[10px] font-medium text-slate-400 pt-0.5">
                        {formatIstDateTime(notif.created_at)}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
