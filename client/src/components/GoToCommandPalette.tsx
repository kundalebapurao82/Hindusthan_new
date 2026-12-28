import { useEffect, useMemo, useRef, useState } from 'react';
import { useBackClose } from '../hooks/useBackClose';
import {
  ArrowRight,
  BarChart3,
  FileSpreadsheet,
  Keyboard,
  Search,
  X,
  Zap,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { userHasAnyPermission, type Permission } from '../lib/permissions';
import { useAuthStore } from '../stores/authStore';
import type { SidebarNavItem } from './StaffShell';

interface GoToItem {
  id: string;
  section: 'Quick Actions' | 'Pages' | 'Direct Reports';
  label: string;
  subtitle?: string;
  shortcut?: string;
  to: string;
  anyOf?: readonly Permission[];
}

const DIRECT_REPORTS: Array<{ key: string; label: string; subtitle: string }> = [
  { key: 'party-ledger', label: 'Party-Wise Ledger', subtitle: 'Account Books' },
  { key: 'day-book', label: 'Day Book', subtitle: 'Account Books' },
  { key: 'cash-book', label: 'Cash Book', subtitle: 'Account Books' },
  { key: 'bank-book', label: 'Bank Book', subtitle: 'Account Books' },
  { key: 'sales-vouchers', label: 'Sales Register', subtitle: 'Registers' },
  { key: 'purchase-register', label: 'Purchase Register', subtitle: 'Registers' },
  { key: 'outstanding-receivable', label: 'Bill-to-Bill Receivable', subtitle: 'Outstanding' },
  { key: 'outstanding-payable', label: 'Bill-to-Bill Payable', subtitle: 'Outstanding' },
  { key: 'gstr1-summary', label: 'GSTR-1', subtitle: 'GST Returns' },
  { key: 'gstr3b-net', label: 'GSTR-3B Net Tax', subtitle: 'GST Returns' },
  { key: 'trial-balance', label: 'Trial Balance', subtitle: 'Final Accounts (Tally)' },
  { key: 'trading-pl', label: 'Trading & Profit & Loss A/c', subtitle: 'Final Accounts (Tally)' },
  { key: 'balance-sheet', label: 'Balance Sheet', subtitle: 'Final Accounts (Tally)' },
];

export function GoToCommandPalette({
  open,
  onClose,
  navItems,
}: {
  open: boolean;
  onClose: () => void;
  navItems: readonly SidebarNavItem[];
}) {
  const user = useAuthStore((s) => s.user);
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const prefix = user?.role === 'WORKER' ? '/worker' : '/admin';

  const allItems = useMemo<GoToItem[]>(() => {
    const actions: GoToItem[] = [
      {
        id: 'act-create-order',
        section: 'Quick Actions',
        label: 'Create Order',
        shortcut: 'F8',
        to: `${prefix}/create-order`,
        anyOf: ['orders.process'],
      },
      {
        id: 'act-receive-pay',
        section: 'Quick Actions',
        label: 'Receive Party Payment',
        shortcut: 'F6',
        to: `${prefix}/payments?action=receive`,
        anyOf: ['payments.record', 'payments.view'],
      },
      {
        id: 'act-pay-factory',
        section: 'Quick Actions',
        label: 'Pay Factory / Purchase Payment',
        to: `${prefix}/purchase-payments`,
        anyOf: ['purchases.manage', 'purchases.view'],
      },
      {
        id: 'act-add-expense',
        section: 'Quick Actions',
        label: 'Add Expense',
        shortcut: 'F7',
        to: `${prefix}/expenses`,
        anyOf: ['expenses.manage'],
      },
      {
        id: 'act-scan-bill',
        section: 'Quick Actions',
        label: 'Scan Factory Bill',
        shortcut: 'F9',
        to: `${prefix}/purchases`,
        anyOf: ['purchases.manage', 'purchases.view'],
      },
    ];

    const pages: GoToItem[] = navItems.map((item) => ({
      id: `page-${item.to}`,
      section: 'Pages',
      label: item.label,
      subtitle: item.group,
      to: item.to,
      anyOf: item.anyOf,
    }));

    const reports: GoToItem[] = DIRECT_REPORTS.map((r) => ({
      id: `rpt-${r.key}`,
      section: 'Direct Reports',
      label: r.label,
      subtitle: r.subtitle,
      to: `${prefix}/accounting/report/${encodeURIComponent(r.key)}`,
      anyOf: ['accounting.export'],
    }));

    return [...actions, ...pages, ...reports].filter(
      (item) => !item.anyOf || userHasAnyPermission(user, item.anyOf)
    );
  }, [navItems, prefix, user]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allItems;
    return allItems.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.section.toLowerCase().includes(q) ||
        (item.subtitle ? item.subtitle.toLowerCase().includes(q) : false)
    );
  }, [allItems, query]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIdx(0);
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open]);

  useEffect(() => {
    if (!open || !listRef.current) return;
    const el = listRef.current.querySelector(`[data-goto-idx="${activeIdx}"]`) as HTMLElement | null;
    el?.scrollIntoView({ block: 'nearest' });
  }, [activeIdx, open]);

  useBackClose(open, onClose);

  if (!open) return null;

  const commit = (item: GoToItem) => {
    onClose();
    navigate(item.to);
  };

  return (
    <div
      className="fixed inset-0 z-[90] bg-[#F1F5F9] flex items-start justify-center pt-[10vh] p-3"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Go To Command Palette"
    >
      <div
        className="w-full max-w-lg bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[75vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3 border-b border-slate-200 flex items-center gap-2.5 bg-slate-50/70">
          <Search className="w-4 h-4 text-[#1E3A5F] shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                if (filtered.length > 0) setActiveIdx((prev) => (prev + 1) % filtered.length);
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                if (filtered.length > 0) {
                  setActiveIdx((prev) => (prev - 1 + filtered.length) % filtered.length);
                }
              } else if (e.key === 'Enter' && filtered.length > 0) {
                e.preventDefault();
                commit(filtered[activeIdx] ?? filtered[0]);
              }
            }}
            placeholder="Go To action, page, or Tally report..."
            className="flex-1 bg-transparent text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none"
          />
          <kbd className="hidden sm:inline-block px-1.5 py-0.5 text-[10px] font-bold rounded bg-slate-200 text-slate-600">
            ESC
          </kbd>
          <button type="button" onClick={onClose} className="p-1 text-slate-400 hover:text-slate-700">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div ref={listRef} className="flex-1 overflow-y-auto p-2 space-y-1">
          {filtered.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500">
              No matching pages, actions, or reports.
            </div>
          ) : (
            (['Quick Actions', 'Pages', 'Direct Reports'] as const).map((sec) => {
              const items = filtered
                .map((item, globalIdx) => ({ item, globalIdx }))
                .filter(({ item }) => item.section === sec);
              if (items.length === 0) return null;
              const SecIcon =
                sec === 'Quick Actions' ? Zap : sec === 'Pages' ? ArrowRight : FileSpreadsheet;

              return (
                <div key={sec} className="pt-1.5">
                  <div className="px-2.5 pb-1 text-[10px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                    <SecIcon className="w-3 h-3" />
                    {sec}
                  </div>
                  {items.map(({ item, globalIdx }) => {
                    const active = globalIdx === activeIdx;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        data-goto-idx={globalIdx}
                        onMouseEnter={() => setActiveIdx(globalIdx)}
                        onClick={() => commit(item)}
                        className={`w-full px-3 py-2 rounded-xl flex items-center justify-between gap-2 text-left text-xs sm:text-[13px] transition-colors ${
                          active
                            ? 'bg-indigo-50 text-[#1E3A5F] font-semibold'
                            : 'text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          {item.section === 'Direct Reports' && (
                            <BarChart3 className="w-3.5 h-3.5 text-[#1E3A5F]/70 shrink-0" />
                          )}
                          <span className="truncate">{item.label}</span>
                          {item.subtitle && (
                            <span className="text-[11px] text-slate-400 font-normal truncate hidden sm:inline">
                              • {item.subtitle}
                            </span>
                          )}
                        </div>
                        {item.shortcut ? (
                          <kbd className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-[10px] font-bold text-slate-600 shrink-0">
                            {item.shortcut}
                          </kbd>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              );
            })
          )}
        </div>

        <div className="px-4 py-2 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-[10.5px] text-slate-500">
          <span>↑↓ Navigate • Enter Open • Esc Close</span>
          <span className="font-semibold text-[#1E3A5F]">Alt+G / Ctrl+K</span>
        </div>
      </div>
    </div>
  );
}

const SHORTCUT_ROWS: Array<{ keys: string; desc: string; scope: string }> = [
  { keys: 'Alt + G  /  Ctrl + K', desc: 'Open Tally "Go To" Command Palette', scope: 'Global' },
  { keys: 'F8', desc: 'Create Order', scope: 'Global' },
  { keys: 'F9', desc: 'Purchase Bills & Scanner', scope: 'Global' },
  { keys: 'F6', desc: 'Receive Party Payment', scope: 'Global' },
  { keys: 'F7', desc: 'Business & GST Expenses', scope: 'Global' },
  { keys: 'F4', desc: 'Accounting & GST Reports', scope: 'Global' },
  { keys: 'Shift + ?', desc: 'Show Keyboard Shortcuts Cheat Sheet', scope: 'Global' },
  { keys: 'F2', desc: 'Open Date / Period Filter Popover', scope: 'In Report' },
  { keys: 'Alt + F5', desc: 'Toggle Detailed ↔ Condensed (Final Accounts)', scope: 'In Report' },
  { keys: 'Alt + E', desc: 'Export Open Report as Excel (.xlsx)', scope: 'In Report' },
  { keys: 'Alt + P', desc: 'Export Open Report as PDF', scope: 'In Report' },
  { keys: 'Esc', desc: 'Close Top-Most Modal / Popover', scope: 'Global' },
];

export function KeyboardShortcutsModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  useBackClose(open, onClose);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[95] bg-[#F1F5F9] flex items-center justify-center p-3"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Keyboard Shortcuts"
    >
      <div
        className="w-full max-w-md bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3.5 bg-[#1E3A5F] text-white flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Keyboard className="w-4 h-4" />
            <h3 className="text-sm font-bold">TallyPrime Keyboard Shortcuts</h3>
          </div>
          <button type="button" onClick={onClose} className="p-1 rounded hover:bg-white/15">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 divide-y divide-slate-100 max-h-[70vh] overflow-y-auto">
          {SHORTCUT_ROWS.map((row) => (
            <div key={row.keys} className="py-2 flex items-center justify-between gap-3 text-xs">
              <div className="min-w-0">
                <div className="font-semibold text-slate-800">{row.desc}</div>
                <div className="text-[10.5px] text-slate-400">{row.scope}</div>
              </div>
              <kbd className="px-2 py-1 rounded-lg bg-slate-100 border border-slate-200 text-[11px] font-bold text-[#1E3A5F] whitespace-nowrap shrink-0">
                {row.keys}
              </kbd>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
