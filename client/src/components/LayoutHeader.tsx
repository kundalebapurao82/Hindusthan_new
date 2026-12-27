import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { Keyboard, LogOut, Menu, Plus, Settings, Sliders, User } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { BrandMark } from './BrandMark';
import { ROLE_LABELS } from '../lib/constants';
import { userHasAnyPermission } from '../lib/permissions';
import { useAuthStore } from '../stores/authStore';
import { NotificationBell } from './NotificationBell';
import { ProfileModal } from './ProfileModal';

interface LayoutHeaderProps {
  homeTo?: string;
  showSidebarToggle?: boolean;
  onToggleSidebar?: () => void;
  onOpenShortcuts?: () => void;
  rightSlot?: ReactNode;
}

export function LayoutHeader({
  homeTo = '/',
  showSidebarToggle = false,
  onToggleSidebar,
  onOpenShortcuts,
  rightSlot,
}: LayoutHeaderProps) {
  const { user, logout } = useAuthStore();
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const handleLogout = async () => {
    setMenuOpen(false);
    await logout();
    navigate('/login', { replace: true });
  };

  const firmName = user?.shop_settings?.firm_name || user?.tenant?.shop_name || '';
  const logoUrl = user?.shop_settings?.logo_url || null;
  const initials = firmName
    ? firmName
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((w) => w[0]?.toUpperCase() ?? '')
        .join('')
    : 'WS';

  const canCreateOrder = userHasAnyPermission(user, ['orders.process']);
  const createOrderPath = user?.role === 'WORKER' ? '/worker/create-order' : '/admin/create-order';

  return (
    <>
      <header className="sticky top-0 z-30 h-15 min-h-[3.75rem] bg-white border-b border-slate-200/90 text-slate-900 shadow-xs">
        <div className="h-full px-3 sm:px-6 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
            {showSidebarToggle && onToggleSidebar && (
              <button
                type="button"
                onClick={onToggleSidebar}
                className="p-2 -ml-1 rounded-xl text-slate-600 hover:bg-slate-100 hover:text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]/20 transition-colors"
                aria-label="Toggle sidebar navigation"
              >
                <Menu className="w-5 h-5" />
              </button>
            )}

            <Link
              to={homeTo}
              className="flex items-center gap-2.5 min-w-0 focus:outline-none"
            >
              {user && firmName ? (
                <>
                  {logoUrl ? (
                    <img
                      src={logoUrl}
                      alt={firmName}
                      className="h-9 w-9 rounded-xl object-cover border border-slate-200 bg-white shrink-0"
                    />
                  ) : (
                    <span className="h-9 w-9 rounded-xl bg-[#1E3A5F] text-white font-display text-xs font-bold flex items-center justify-center shrink-0">
                      {initials}
                    </span>
                  )}
                  <div className="min-w-0">
                    <span className="block font-display text-sm sm:text-base font-bold tracking-tight text-slate-900 truncate">
                      {firmName}
                    </span>
                  </div>
                </>
              ) : (
                <BrandMark showFallbackTitle />
              )}
            </Link>
          </div>

          <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
            {rightSlot}

            {user && canCreateOrder && (
              <Link
                to={createOrderPath}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#C2410C] hover:bg-[#9A3412] text-white px-3 py-1.5 sm:px-3.5 sm:py-2 text-xs sm:text-sm font-semibold shadow-xs transition-colors"
              >
                <Plus className="w-4 h-4 shrink-0" />
                <span className="hidden xs:inline sm:inline">New Order</span>
              </Link>
            )}

            {onOpenShortcuts && (
              <button
                type="button"
                onClick={onOpenShortcuts}
                title="Keyboard Shortcuts (Shift+?) • Go To (Alt+G)"
                aria-label="Keyboard shortcuts"
                className="hidden sm:inline-flex p-2 rounded-xl text-slate-500 hover:bg-slate-100 hover:text-[#1E3A5F] transition-colors"
              >
                <Keyboard className="w-4.5 h-4.5" />
              </button>
            )}

            {user && user.role !== 'SUPER_ADMIN' && <NotificationBell />}

            {user && (
              <div className="relative" ref={menuRef}>
                <button
                  type="button"
                  onClick={() => setMenuOpen((prev) => !prev)}
                  className="inline-flex items-center gap-2 p-2 rounded-xl text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition-colors focus:outline-none focus:ring-2 focus:ring-[#1E3A5F]/20"
                  aria-label="Settings and account menu"
                  aria-expanded={menuOpen}
                >
                  <Settings className="w-5 h-5" />
                  <span className="hidden md:inline text-xs font-semibold text-slate-700 max-w-[120px] truncate">
                    {user.full_name || user.username}
                  </span>
                </button>

                {menuOpen && (
                  <div className="absolute right-0 mt-2 w-60 rounded-2xl bg-white text-slate-800 shadow-xl border border-slate-200 py-1.5 z-50">
                    <div className="px-4 py-2.5 border-b border-slate-100">
                      <p className="text-sm font-semibold text-slate-900 truncate">
                        {user.full_name || user.username}
                      </p>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {ROLE_LABELS[user.role] ?? user.role}
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        setProfileOpen(true);
                      }}
                      className="w-full px-4 py-2.5 text-left text-sm font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-2.5 transition-colors"
                    >
                      <User className="w-4 h-4 text-slate-500 shrink-0" />
                      Profile Settings
                    </button>

                    {userHasAnyPermission(user, ['settings.business', 'settings.gst', 'backups.manage']) && (
                      <button
                        type="button"
                        onClick={() => {
                          setMenuOpen(false);
                          navigate('/admin/settings');
                        }}
                        className="w-full px-4 py-2.5 text-left text-sm font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-2.5 transition-colors"
                      >
                        <Sliders className="w-4 h-4 text-slate-500 shrink-0" />
                        Shop &amp; Invoice Settings
                      </button>
                    )}

                    <div className="my-1 border-t border-slate-100" />

                    <button
                      type="button"
                      onClick={() => void handleLogout()}
                      className="w-full px-4 py-2.5 text-left text-sm font-semibold text-red-600 hover:bg-red-50 flex items-center gap-2.5 transition-colors"
                    >
                      <LogOut className="w-4 h-4 shrink-0" />
                      Logout
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      <ProfileModal isOpen={profileOpen} onClose={() => setProfileOpen(false)} />
    </>
  );
}
