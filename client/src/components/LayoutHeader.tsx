import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { LogOut, Menu, Settings, Sliders, User } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { FIRM_INFO, ROLE_LABELS } from '../lib/constants';
import { userHasAnyPermission } from '../lib/permissions';
import { useAuthStore } from '../stores/authStore';
import { NotificationBell } from './NotificationBell';
import { ProfileModal } from './ProfileModal';

interface LayoutHeaderProps {
  homeTo?: string;
  showSidebarToggle?: boolean;
  onToggleSidebar?: () => void;
  rightSlot?: ReactNode;
}

export function LayoutHeader({
  homeTo = '/',
  showSidebarToggle = false,
  onToggleSidebar,
  rightSlot,
}: LayoutHeaderProps) {
  const { user, logout } = useAuthStore();
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const handlePointer = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('mousedown', handlePointer);
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('mousedown', handlePointer);
      window.removeEventListener('keydown', handleKey);
    };
  }, [menuOpen]);

  const handleLogout = async () => {
    setMenuOpen(false);
    await logout();
    navigate('/login', { replace: true });
  };

  return (
    <>
      <header className="bg-[#1B2A4A] text-white h-14 px-3 sm:px-5 flex items-center justify-between sticky top-0 z-30 shadow-sm border-b-2 border-amberB2B">
        <div className="flex items-center gap-1.5 sm:gap-2.5 min-w-0">
          {showSidebarToggle && onToggleSidebar && (
            <button
              type="button"
              onClick={onToggleSidebar}
              className="w-11 h-11 min-w-[44px] min-h-[44px] -ml-1.5 flex items-center justify-center rounded-lg hover:bg-white/10 active:bg-white/15 transition-colors shrink-0"
              aria-label="Toggle navigation sidebar"
            >
              <Menu className="w-5 h-5" />
            </button>
          )}
          <Link
            to={homeTo}
            className="text-sm sm:text-base font-bold tracking-tight truncate hover:text-amber-200 transition-colors"
          >
            {FIRM_INFO.name}
          </Link>
        </div>

        {!user && rightSlot && <div className="shrink-0">{rightSlot}</div>}

        {user && (
          <div className="flex items-center gap-0.5 shrink-0">
            <NotificationBell />

            <div className="relative" ref={menuRef}>
              <button
                type="button"
                onClick={() => setMenuOpen((prev) => !prev)}
                className="w-11 h-11 min-w-[44px] min-h-[44px] -mr-1 flex items-center justify-center rounded-lg hover:bg-white/10 active:bg-white/15 transition-colors"
                aria-label="Settings menu"
                aria-expanded={menuOpen}
              >
                <Settings className="w-5 h-5" />
              </button>

              {menuOpen && (
                <div className="absolute right-0 top-12 w-60 rounded-xl bg-white text-slate-800 shadow-xl border border-slate-200 py-1.5 z-50">
                  <div className="px-3.5 py-2 border-b border-slate-100">
                    <div className="text-xs font-bold text-navy truncate">{user.username}</div>
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      {ROLE_LABELS[user.role] ?? user.role}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      setProfileOpen(true);
                    }}
                    className="w-full px-3.5 py-2.5 text-left text-xs sm:text-sm font-semibold text-slate-700 hover:bg-slate-50 hover:text-navy flex items-center gap-2.5"
                  >
                    <User className="w-4 h-4 text-navy shrink-0" />
                    User Info (My Profile)
                  </button>

                  {userHasAnyPermission(user, ['settings.business', 'settings.gst', 'backups.manage']) && (
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        navigate('/admin/settings');
                      }}
                      className="w-full px-3.5 py-2.5 text-left text-xs sm:text-sm font-semibold text-slate-700 hover:bg-slate-50 hover:text-navy flex items-center gap-2.5"
                    >
                      <Sliders className="w-4 h-4 text-amberB2B shrink-0" />
                      Shop &amp; Invoice Settings
                    </button>
                  )}

                  <div className="my-1 border-t border-slate-100" />

                  <button
                    type="button"
                    onClick={() => void handleLogout()}
                    className="w-full px-3.5 py-2.5 text-left text-xs sm:text-sm font-semibold text-red-600 hover:bg-red-50 flex items-center gap-2.5"
                  >
                    <LogOut className="w-4 h-4 shrink-0" />
                    Logout
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </header>

      <ProfileModal isOpen={profileOpen} onClose={() => setProfileOpen(false)} />
    </>
  );
}
