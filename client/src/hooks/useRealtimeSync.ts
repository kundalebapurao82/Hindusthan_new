import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { io, type Socket } from 'socket.io-client';
import { API_BASE } from '../lib/api';
import { useAuthStore } from '../stores/authStore';

const SOCKET_URL = API_BASE || undefined;

let activeSocket: Socket | null = null;

export function disconnectActiveSocket(): void {
  if (activeSocket) {
    activeSocket.removeAllListeners();
    activeSocket.disconnect();
    activeSocket = null;
  }
}

export function useRealtimeSync() {
  const userId = useAuthStore((s) => s.user?.id);
  const tenantId = useAuthStore((s) => s.user?.tenant_id);
  const profileCompleted = useAuthStore((s) => s.user?.profile_completed);
  const queryClient = useQueryClient();
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    if (!userId || !profileCompleted) {
      disconnectActiveSocket();
      setConnected(false);
      return;
    }

    disconnectActiveSocket();
    const socket: Socket = io(SOCKET_URL, {
      withCredentials: true,
      transports: ['polling', 'websocket'],
    });
    activeSocket = socket;

    socket.on('connect', () => {
      setConnected(true);
      void queryClient.invalidateQueries({ queryKey: ['notifications'] });
    });
    socket.on('disconnect', () => setConnected(false));

    socket.on('notification:created', () => {
      void queryClient.invalidateQueries({ queryKey: ['notifications'] });
    });

    socket.on('order:updated', () => {
      void queryClient.invalidateQueries({ queryKey: ['fulfillment-orders'] });
      void queryClient.invalidateQueries({ queryKey: ['sales-invoices'] });
      void queryClient.invalidateQueries({ queryKey: ['pending-items-count'] });
      void queryClient.invalidateQueries({ queryKey: ['master-pending'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] });
      void queryClient.invalidateQueries({ queryKey: ['reports'] });
    });

    socket.on('inventory:updated', () => {
      void queryClient.invalidateQueries({ queryKey: ['admin-inventory'] });
      void queryClient.invalidateQueries({ queryKey: ['worker-inventory'] });
      void queryClient.invalidateQueries({ queryKey: ['companies'] });
      void queryClient.invalidateQueries({ queryKey: ['company-products'] });
      void queryClient.invalidateQueries({ queryKey: ['stock-products'] });
      void queryClient.invalidateQueries({ queryKey: ['stock-product-detail'] });
      void queryClient.invalidateQueries({ queryKey: ['categories'] });
      void queryClient.invalidateQueries({ queryKey: ['admin-categories-with-products'] });
      void queryClient.invalidateQueries({ queryKey: ['catalog-products'] });
      void queryClient.invalidateQueries({ queryKey: ['master-pending'] });
    });

    socket.on('catalog:updated', () => {
      void queryClient.invalidateQueries({ queryKey: ['categories'] });
      void queryClient.invalidateQueries({ queryKey: ['admin-categories-with-products'] });
      void queryClient.invalidateQueries({ queryKey: ['companies'] });
      void queryClient.invalidateQueries({ queryKey: ['company-products'] });
      void queryClient.invalidateQueries({ queryKey: ['stock-products'] });
      void queryClient.invalidateQueries({ queryKey: ['stock-product-detail'] });
      void queryClient.invalidateQueries({ queryKey: ['worker-inventory'] });
      void queryClient.invalidateQueries({ queryKey: ['catalog-products'] });
    });

    socket.on('pending:updated', () => {
      void queryClient.invalidateQueries({ queryKey: ['fulfillment-pending'] });
      void queryClient.invalidateQueries({ queryKey: ['pending-items-count'] });
      void queryClient.invalidateQueries({ queryKey: ['master-pending'] });
      void queryClient.invalidateQueries({ queryKey: ['fulfillment-orders'] });
    });

    socket.on('audit:created', () => {
      void queryClient.invalidateQueries({ queryKey: ['admin-audit-logs'] });
    });

    return () => {
      if (activeSocket === socket) {
        activeSocket = null;
      }
      socket.removeAllListeners();
      socket.disconnect();
      setConnected(false);
    };
  }, [userId, tenantId, profileCompleted, queryClient]);

  return { connected };
}
