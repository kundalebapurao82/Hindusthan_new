export type OrderStatus = 'TO_BILL' | 'BILLED' | 'DISPATCHED' | 'PENDING';

export type OrderViewerRole = 'SUPER_ADMIN' | 'ADMIN' | 'WORKER';

export const ORDER_STATUS_BADGE: Record<OrderStatus, string> = {
  TO_BILL: 'bg-amber-100 text-amberB2B border-amber-200',
  BILLED: 'bg-violet-100 text-violet-800 border-violet-200',
  DISPATCHED: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  PENDING: 'bg-amber-50 text-amber-800 border-amber-200',
};

export function getOrderStatusBadge(
  status: OrderStatus,
  _role?: OrderViewerRole
): string {
  return ORDER_STATUS_BADGE[status] ?? ORDER_STATUS_BADGE.TO_BILL;
}

export function getOrderStatusLabel(
  status: OrderStatus,
  _role?: OrderViewerRole
): string {
  switch (status) {
    case 'TO_BILL':
      return 'To Bill';
    case 'BILLED':
      return 'Billed';
    case 'DISPATCHED':
      return 'Dispatched';
    case 'PENDING':
      return 'Pending (No Stock)';
    default:
      return status;
  }
}

export function formatIstDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}
