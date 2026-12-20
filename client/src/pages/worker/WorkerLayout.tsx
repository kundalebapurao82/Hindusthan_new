import { ClipboardCheck, FileMinus, FileSpreadsheet, FileText, Home, LineChart as LineChartIcon, PlusSquare, TrendingUp } from 'lucide-react';
import { StaffShell, type SidebarNavItem } from '../../components/StaffShell';
import { useRealtimeSync } from '../../hooks/useRealtimeSync';

// Extra items appear when a Super Admin grants Workers those permissions
const WORKER_NAV_ITEMS: readonly SidebarNavItem[] = [
  { to: '/worker', end: true, label: 'Home', icon: Home },
  { to: '/worker/create-order', label: 'Create Order', icon: PlusSquare, anyOf: ['orders.process'] },
  { to: '/worker/orders', label: 'Orders & Pending', icon: ClipboardCheck, anyOf: ['orders.process', 'billing.create'] },
  { to: '/worker/sales', label: 'Sales Transactions', icon: FileText, anyOf: ['invoices.view'] },
  { to: '/worker/credit-notes', label: 'Credit Notes', icon: FileMinus, anyOf: ['credit_notes.view'] },
  { to: '/worker/reports/sales', label: 'Sales Overview', icon: TrendingUp, anyOf: ['reports.sales'] },
  { to: '/worker/reports/graphs', label: 'Graph Reports', icon: LineChartIcon, anyOf: ['reports.graphs'] },
  { to: '/worker/accounting', label: 'Accounting & GST', icon: FileSpreadsheet, anyOf: ['accounting.export'] },
];

export function WorkerLayout() {
  useRealtimeSync();

  return <StaffShell homeTo="/worker" navItems={WORKER_NAV_ITEMS} />;
}
