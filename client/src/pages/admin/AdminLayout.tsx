import {
  Activity,
  Boxes,
  ClipboardCheck,
  FileMinus,
  FileSpreadsheet,
  FileText,
  Home,
  LineChart as LineChartIcon,
  PackageCheck,
  PlusSquare,
  TrendingUp,
  Users,
} from 'lucide-react';
import { StaffShell, type SidebarNavItem } from '../../components/StaffShell';
import { useRealtimeSync } from '../../hooks/useRealtimeSync';

// Each item shows only when the user's role has one of the listed permissions
const ADMIN_NAV_ITEMS: readonly SidebarNavItem[] = [
  { to: '/admin', end: true, label: 'Home', icon: Home, group: 'DAILY COUNTER' },
  {
    to: '/admin/create-order',
    label: 'Create Order',
    icon: PlusSquare,
    group: 'DAILY COUNTER',
    anyOf: ['orders.process'],
  },
  {
    to: '/admin/orders',
    label: 'Orders & Pending',
    icon: ClipboardCheck,
    group: 'DAILY COUNTER',
    anyOf: ['orders.process', 'billing.create'],
  },
  {
    to: '/admin/sales',
    label: 'Sales Transactions',
    icon: FileText,
    group: 'DAILY COUNTER',
    anyOf: ['invoices.view'],
  },
  {
    to: '/admin/credit-notes',
    label: 'Credit Notes',
    icon: FileMinus,
    group: 'DAILY COUNTER',
    anyOf: ['credit_notes.view'],
  },
  {
    to: '/admin/inventory',
    label: 'Inventory Management',
    icon: Boxes,
    group: 'STOCK & CATALOG',
    anyOf: ['products.manage'],
  },
  {
    to: '/admin/stock',
    label: 'Update Stock',
    icon: PackageCheck,
    group: 'STOCK & CATALOG',
    anyOf: ['inventory.manage'],
  },
  {
    to: '/admin/accounting',
    label: 'Accounting & GST',
    icon: FileSpreadsheet,
    group: 'ACCOUNTS & CA',
    anyOf: ['accounting.export'],
  },
  {
    to: '/admin/accounts',
    label: 'Accounts & Parties',
    icon: Users,
    group: 'ACCOUNTS & CA',
    anyOf: ['parties.manage', 'workers.manage', 'admins.manage'],
  },
  {
    to: '/admin/reports/sales',
    label: 'Sales Overview',
    icon: TrendingUp,
    group: 'ANALYTICS & ADMIN',
    anyOf: ['reports.sales'],
  },
  {
    to: '/admin/reports/graphs',
    label: 'Graph Reports',
    icon: LineChartIcon,
    group: 'ANALYTICS & ADMIN',
    anyOf: ['reports.graphs'],
  },
  {
    to: '/admin/audit-logs',
    label: 'Audit Logs',
    icon: Activity,
    group: 'ANALYTICS & ADMIN',
    anyOf: ['audit.view'],
  },
];

export function AdminLayout() {
  useRealtimeSync();

  return <StaffShell homeTo="/admin" navItems={ADMIN_NAV_ITEMS} />;
}
