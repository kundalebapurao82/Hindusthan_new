import { useEffect } from 'react';

export function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest('[contenteditable="true"]'));
}

export interface TallyGlobalShortcutHandlers {
  onOpenGoTo: () => void;
  onOpenCheatSheet: () => void;
  onCreateOrder?: () => void;
  onReceivePayment?: () => void;
  onExpenses?: () => void;
  onPurchases?: () => void;
  onAccounting?: () => void;
  onEscape?: () => void;
}

/**
 * Browser-safe TallyPrime-style global shortcuts.
 * Never conflicts with Ctrl+N / Ctrl+T / Ctrl+W / F5 / F11,
 * and never hijacks typing inside inputs/textareas/selects.
 */
export function useTallyShortcuts(handlers: TallyGlobalShortcutHandlers) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const key = e.key;
      const lower = key.toLowerCase();

      // Alt+G or Ctrl+K / Cmd+K -> Go To palette (works even inside inputs!)
      if (
        (e.altKey && !e.ctrlKey && !e.metaKey && lower === 'g') ||
        ((e.ctrlKey || e.metaKey) && !e.altKey && lower === 'k')
      ) {
        e.preventDefault();
        handlers.onOpenGoTo();
        return;
      }

      if (key === 'Escape') {
        handlers.onEscape?.();
        return;
      }

      // Skip all remaining shortcuts while typing inside form fields
      if (isEditableElement(e.target)) return;

      // Never intercept browser combos with Ctrl/Meta/Alt
      if (e.ctrlKey || e.metaKey || e.altKey) {
        return;
      }

      if (e.shiftKey && key === '?') {
        e.preventDefault();
        handlers.onOpenCheatSheet();
        return;
      }

      switch (key) {
        case 'F4':
          if (handlers.onAccounting) {
            e.preventDefault();
            handlers.onAccounting();
          }
          break;
        case 'F6':
          if (handlers.onReceivePayment) {
            e.preventDefault();
            handlers.onReceivePayment();
          }
          break;
        case 'F7':
          if (handlers.onExpenses) {
            e.preventDefault();
            handlers.onExpenses();
          }
          break;
        case 'F8':
          if (handlers.onCreateOrder) {
            e.preventDefault();
            handlers.onCreateOrder();
          }
          break;
        case 'F9':
          if (handlers.onPurchases) {
            e.preventDefault();
            handlers.onPurchases();
          }
          break;
        default:
          break;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handlers]);
}
