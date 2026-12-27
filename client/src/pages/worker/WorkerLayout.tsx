import {
  Building2,
  ClipboardCheck,
  FileMinus,
  FileOutput,
  FileSpreadsheet,
  FileText,
  Home,
  IndianRupee,
  Landmark,
  LineChart as LineChartIcon,
  PackagePlus,
  PlusSquare,
  Receipt,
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
    to: '/worker/payments',
    label: 'Party Payments',
    icon: IndianRupee,
    group: 'DAILY COUNTER',
    anyOf: ['payments.view'],
  },
  {
    to: '/worker/credit-notes',
    label: 'Credit Notes',
    icon: FileMinus,
    group: 'DAILY COUNTER',
    anyOf: ['credit_notes.view'],
  },
  {
    to: '/worker/purchases',
    label: 'Purchase Bills & Scanner',
    icon: PackagePlus,
    group: 'PURCHASES & EXPENSES',
    anyOf: ['purchases.view', 'purchases.manage'],
  },
  {
    to: '/worker/purchase-payments',
    label: 'Purchase Payments',
    icon: Landmark,
    group: 'PURCHASES & EXPENSES',
    anyOf: ['purchases.view', 'purchases.manage'],
  },
  {
    to: '/worker/suppliers',
    label: 'Suppliers (Factories)',
    icon: Building2,
    group: 'PURCHASES & EXPENSES',
    anyOf: ['suppliers.manage', 'purchases.manage'],
  },
  {
    to: '/worker/debit-notes',
    label: 'Debit Notes',
    icon: FileOutput,
    group: 'PURCHASES & EXPENSES',
    anyOf: ['debit_notes.manage', 'purchases.manage'],
  },
  {
    to: '/worker/expenses',
    label: 'Expenses',
    icon: Receipt,
    group: 'PURCHASES & EXPENSES',
    anyOf: ['expenses.manage', 'purchases.manage'],
  },
  {
    to: '/worker/accounting',
    label: 'Accounting & GST (All Reports)',
    icon: FileSpreadsheet,
    group: 'ACCOUNTS & REPORTS',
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
