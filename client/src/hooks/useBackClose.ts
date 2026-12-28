import { useEffect, useRef } from 'react';

interface ModalStackEntry {
  id: string;
  onClose: () => void;
}

const modalStack: ModalStackEntry[] = [];
const closedViaPop = new Set<string>();
let idCounter = 0;
let suppressedPopCount = 0;
let listenerAttached = false;

function syncBodyScrollLock() {
  if (typeof document === 'undefined') return;
  document.body.style.overflow = modalStack.length > 0 ? 'hidden' : '';
}

function handleGlobalPopState() {
  if (suppressedPopCount > 0) {
    suppressedPopCount -= 1;
    return;
  }
  const top = modalStack.pop();
  if (top) {
    closedViaPop.add(top.id);
    top.onClose();
  }
}

function ensureGlobalListener() {
  if (listenerAttached || typeof window === 'undefined') return;
  window.addEventListener('popstate', handleGlobalPopState);
  listenerAttached = true;
}

/**
 * Binds an open modal, drawer, or step overlay to browser/mobile Back history.
 * Pressing Back closes only the top-most active overlay instead of leaving the page.
 */
export function useBackClose(isOpen: boolean, onClose: () => void) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!isOpen || typeof window === 'undefined') return;

    ensureGlobalListener();
    const id = `hb-step-${++idCounter}`;
    const entry: ModalStackEntry = {
      id,
      onClose: () => onCloseRef.current(),
    };

    modalStack.push(entry);
    syncBodyScrollLock();
    window.history.pushState(
      { ...(window.history.state ?? {}), __hbModal: id },
      ''
    );

    return () => {
      if (closedViaPop.has(id)) {
        closedViaPop.delete(id);
        syncBodyScrollLock();
        return;
      }

      const idx = modalStack.findIndex((item) => item.id === id);
      if (idx !== -1) {
        modalStack.splice(idx, 1);
      }
      syncBodyScrollLock();

      // Only rewind synthetic state if it is still the top history entry
      // (so route navigation closing a drawer/modal is never undone).
      const currentState = window.history.state as { __hbModal?: string } | null;
      if (currentState?.__hbModal === id) {
        suppressedPopCount += 1;
        window.history.back();
      }
    };
  }, [isOpen]);
}
