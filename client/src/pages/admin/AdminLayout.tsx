import {
  Activity,
  Boxes,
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
  PackageCheck,
  PackagePlus,
  PlusSquare,
  Receipt,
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
    to: '/admin/payments',
    label: 'Party Payments',
    icon: IndianRupee,
    group: 'DAILY COUNTER',
    anyOf: ['payments.view'],
  },
  {
    to: '/admin/credit-notes',
    label: 'Credit Notes',
    icon: FileMinus,
    group: 'DAILY COUNTER',
    anyOf: ['credit_notes.view'],
  },
  {
    to: '/admin/purchases',
    label: 'Purchase Bills & Scanner',
    icon: PackagePlus,
    group: 'PURCHASES & EXPENSES',
    anyOf: ['purchases.view', 'purchases.manage'],
  },
  {
    to: '/admin/purchase-payments',
    label: 'Purchase Payments',
    icon: Landmark,
    group: 'PURCHASES & EXPENSES',
    anyOf: ['purchases.view', 'purchases.manage'],
  },
  {
    to: '/admin/suppliers',
    label: 'Suppliers (Factories)',
    icon: Building2,
    group: 'PURCHASES & EXPENSES',
    anyOf: ['suppliers.manage', 'purchases.view', 'purchases.manage'],
  },
  {
    to: '/admin/debit-notes',
    label: 'Debit Notes',
    icon: FileOutput,
    group: 'PURCHASES & EXPENSES',
    anyOf: ['debit_notes.manage', 'purchases.view', 'purchases.manage'],
  },
  {
    to: '/admin/expenses',
    label: 'Expenses',
    icon: Receipt,
    group: 'PURCHASES & EXPENSES',
    anyOf: ['expenses.manage', 'purchases.view'],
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
    label: 'Accounting & GST (All Reports)',
    icon: FileSpreadsheet,
    group: 'ACCOUNTS & REPORTS',
    anyOf: ['accounting.export'],
  },
  {
    to: '/admin/accounts',
    label: 'Accounts & Parties',
    icon: Users,
    group: 'ACCOUNTS & REPORTS',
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
