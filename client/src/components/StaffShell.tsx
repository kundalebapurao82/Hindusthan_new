import { useMemo, useState } from 'react';
import type { LucideIcon } from 'lucide-react';
import { X } from 'lucide-react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useBackClose } from '../hooks/useBackClose';
import { useTallyShortcuts } from '../hooks/useTallyShortcuts';
import { GoToCommandPalette, KeyboardShortcutsModal } from './GoToCommandPalette';
import { LayoutHeader } from './LayoutHeader';
import { useAuthStore } from '../stores/authStore';
import { userHasAnyPermission, type Permission } from '../lib/permissions';

export type SidebarGroup =
  | 'DAILY COUNTER'
  | 'PURCHASES & EXPENSES'
  | 'STOCK & CATALOG'
  | 'ACCOUNTS & REPORTS'
  | 'ANALYTICS & ADMIN';

const SIDEBAR_GROUPS: readonly SidebarGroup[] = [
  'DAILY COUNTER',
  'PURCHASES & EXPENSES',
  'STOCK & CATALOG',
  'ACCOUNTS & REPORTS',
  'ANALYTICS & ADMIN',
];

export interface SidebarNavItem {
  to: string;
  end?: boolean;
  label: string;
  icon: LucideIcon;
  badge?: string;
  group: SidebarGroup;
  /** Shown only when the user holds at least one of these permissions. */
  anyOf?: readonly Permission[];
}

interface StaffShellProps {
  homeTo: string;
  navItems: readonly SidebarNavItem[];
}

export function StaffShell({ homeTo, navItems: allNavItems }: StaffShellProps) {
  const user = useAuthStore((s) => s.user);
  const navigate = useNavigate();
  const navItems = allNavItems.filter(
    (item) => !item.anyOf || userHasAnyPermission(user, item.anyOf)
  );
  const [mobileOpen, setMobileOpen] = useState(false);
  const [desktopOpen, setDesktopOpen] = useState(true);
  const [goToOpen, setGoToOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  const prefix = user?.role === 'WORKER' ? '/worker' : '/admin';

  const shortcutHandlers = useMemo(
    () => ({
      onOpenGoTo: () => {
        setShortcutsOpen(false);
        setGoToOpen((v) => !v);
      },
      onOpenCheatSheet: () => {
        setGoToOpen(false);
        setShortcutsOpen((v) => !v);
      },
      onEscape: () => {
        if (goToOpen) setGoToOpen(false);
        else if (shortcutsOpen) setShortcutsOpen(false);
        else if (mobileOpen) setMobileOpen(false);
      },
      onCreateOrder: userHasAnyPermission(user, ['orders.process'])
        ? () => navigate(`${prefix}/create-order`)
        : undefined,
      onReceivePayment: userHasAnyPermission(user, ['payments.record', 'payments.view'])
        ? () => navigate(`${prefix}/payments?action=receive`)
        : undefined,
      onExpenses: userHasAnyPermission(user, ['expenses.manage'])
        ? () => navigate(`${prefix}/expenses`)
        : undefined,
      onPurchases: userHasAnyPermission(user, ['purchases.manage', 'purchases.view'])
        ? () => navigate(`${prefix}/purchases`)
        : undefined,
      onAccounting: userHasAnyPermission(user, ['accounting.export'])
        ? () => navigate(`${prefix}/accounting`)
        : undefined,
    }),
    [goToOpen, shortcutsOpen, mobileOpen, navigate, prefix, user]
  );

  useTallyShortcuts(shortcutHandlers);
  useBackClose(mobileOpen, () => setMobileOpen(false));

  const handleToggle = () => {
    if (window.innerWidth < 1024) {
      setMobileOpen((prev) => !prev);
    } else {
      setDesktopOpen((prev) => !prev);
    }
  };

  const renderLinks = (onItemClick?: () => void) => (
    <nav className="p-3 space-y-4">
      {SIDEBAR_GROUPS.map((group) => {
        const items = navItems.filter((item) => item.group === group);
        if (items.length === 0) return null;
        return (
          <div key={group} className="space-y-1">
            <p className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              {group}
            </p>
            {items.map(({ to, end, label, icon: Icon, badge }) => (
              <NavLink
                key={to}
                to={to}
                end={end}
                onClick={onItemClick}
                className={({ isActive }) =>
                  `flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-[13.5px] border-l-[3px] transition-colors focus:outline-none ${
                    isActive
                      ? 'bg-indigo-50 text-[#1E3A5F] font-semibold border-[#1E3A5F]'
                      : 'border-transparent text-slate-600 font-medium hover:bg-slate-100/80 hover:text-slate-900'
                  }`
                }
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{label}</span>
                </span>
                {badge && (
                  <span className="px-2 py-0.5 rounded-full bg-[#C2410C] text-white text-[11px] font-bold shrink-0">
                    {badge}
                  </span>
                )}
              </NavLink>
            ))}
          </div>
        );
      })}
    </nav>
  );

  return (
    <div className="min-h-screen bg-[#F8F9FB] flex flex-col">
      <LayoutHeader
        homeTo={homeTo}
        showSidebarToggle
        onToggleSidebar={handleToggle}
        onOpenShortcuts={() => setShortcutsOpen(true)}
      />

      <div className="flex-1 flex relative">
        {/* Desktop Collapsible Left Sidebar */}
        <aside
          className={`hidden lg:block bg-white border-r border-slate-200/90 transition-all duration-200 shrink-0 ${
            desktopOpen ? 'w-60' : 'w-0 overflow-hidden border-r-0'
          }`}
        >
          <div className="w-60 sticky top-[3.75rem] max-h-[calc(100vh-3.75rem)] overflow-y-auto">
            {renderLinks()}
          </div>
        </aside>

        {/* Mobile Slide-Over Drawer + Dark Backdrop */}
        {mobileOpen && (
          <div className="fixed inset-0 z-40 lg:hidden flex">
            <div
              className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs"
              onClick={() => setMobileOpen(false)}
            />
            <aside className="relative z-50 w-72 max-w-[82vw] bg-white h-full shadow-2xl border-r border-slate-200 flex flex-col">
              <div className="h-15 min-h-[3.75rem] px-4 flex items-center justify-between border-b border-slate-200 bg-white text-slate-900 shrink-0">
                <span className="font-display text-sm font-bold tracking-tight">Navigation</span>
                <button
                  type="button"
                  onClick={() => setMobileOpen(false)}
                  className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                  aria-label="Close sidebar"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <div className="flex-1 overflow-y-auto">
                {renderLinks(() => setMobileOpen(false))}
              </div>
            </aside>
          </div>
        )}

        {/* Main Workspace Content */}
        <main className="flex-1 min-w-0 max-w-7xl w-full mx-auto px-3 sm:px-6 py-5">
          <Outlet />
        </main>
      </div>

      <GoToCommandPalette
        open={goToOpen}
        onClose={() => setGoToOpen(false)}
        navItems={navItems}
      />
      <KeyboardShortcutsModal
        open={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
      />
    </div>
  );
}
