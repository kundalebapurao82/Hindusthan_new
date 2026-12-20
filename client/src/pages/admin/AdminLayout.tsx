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
  { to: '/admin', end: true, label: 'Home', icon: Home },
  { to: '/admin/create-order', label: 'Create Order', icon: PlusSquare, anyOf: ['orders.process'] },
  { to: '/admin/inventory', label: 'Inventory Management', icon: Boxes, anyOf: ['products.manage'] },
  { to: '/admin/stock', label: 'Update Stock', icon: PackageCheck, anyOf: ['inventory.manage'] },
  { to: '/admin/orders', label: 'Orders & Pending', icon: ClipboardCheck, anyOf: ['orders.process', 'billing.create'] },
  { to: '/admin/sales', label: 'Sales Transactions', icon: FileText, anyOf: ['invoices.view'] },
  { to: '/admin/credit-notes', label: 'Credit Notes', icon: FileMinus, anyOf: ['credit_notes.view'] },
  { to: '/admin/reports/sales', label: 'Sales Overview', icon: TrendingUp, anyOf: ['reports.sales'] },
  { to: '/admin/reports/graphs', label: 'Graph Reports', icon: LineChartIcon, anyOf: ['reports.graphs'] },
  { to: '/admin/accounting', label: 'Accounting & GST', icon: FileSpreadsheet, anyOf: ['accounting.export'] },
  {
    to: '/admin/accounts',
    label: 'Accounts & Parties',
    icon: Users,
    anyOf: ['parties.manage', 'workers.manage', 'admins.manage'],
  },
  { to: '/admin/audit-logs', label: 'Audit Logs', icon: Activity, anyOf: ['audit.view'] },
];

export function AdminLayout() {
  useRealtimeSync();

  return <StaffShell homeTo="/admin" navItems={ADMIN_NAV_ITEMS} />;
}
