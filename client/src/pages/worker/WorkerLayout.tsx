import {
  ClipboardCheck,
  FileMinus,
  FileSpreadsheet,
  FileText,
  Home,
  LineChart as LineChartIcon,
  PlusSquare,
  TrendingUp,
} from 'lucide-react';
import { StaffShell, type SidebarNavItem } from '../../components/StaffShell';
import { useRealtimeSync } from '../../hooks/useRealtimeSync';

// Extra items appear when Shop Admin grants Workers those permissions
const WORKER_NAV_ITEMS: readonly SidebarNavItem[] = [
  { to: '/worker', end: true, label: 'Home', icon: Home, group: 'DAILY COUNTER' },
  {
    to: '/worker/create-order',
    label: 'Create Order',
    icon: PlusSquare,
    group: 'DAILY COUNTER',
    anyOf: ['orders.process'],
  },
  {
    to: '/worker/orders',
    label: 'Orders & Pending',
    icon: ClipboardCheck,
    group: 'DAILY COUNTER',
    anyOf: ['orders.process', 'billing.create'],
  },
  {
    to: '/worker/sales',
    label: 'Sales Transactions',
    icon: FileText,
    group: 'DAILY COUNTER',
    anyOf: ['invoices.view'],
  },
  {
    to: '/worker/credit-notes',
    label: 'Credit Notes',
    icon: FileMinus,
    group: 'DAILY COUNTER',
    anyOf: ['credit_notes.view'],
  },
  {
    to: '/worker/accounting',
    label: 'Accounting & GST',
    icon: FileSpreadsheet,
    group: 'ACCOUNTS & CA',
    anyOf: ['accounting.export'],
  },
  {
    to: '/worker/reports/sales',
    label: 'Sales Overview',
    icon: TrendingUp,
    group: 'ANALYTICS & ADMIN',
    anyOf: ['reports.sales'],
  },
  {
    to: '/worker/reports/graphs',
    label: 'Graph Reports',
    icon: LineChartIcon,
    group: 'ANALYTICS & ADMIN',
    anyOf: ['reports.graphs'],
  },
];

export function WorkerLayout() {
  useRealtimeSync();

  return <StaffShell homeTo="/worker" navItems={WORKER_NAV_ITEMS} />;
}
