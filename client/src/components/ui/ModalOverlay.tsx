import type { ReactNode } from 'react';

/**
 * 100% opaque backdrop tokens so no underlying page text, tables, or numbers
 * can ever bleed through behind a modal or drawer.
 */
export const MODAL_OVERLAY_BG = 'bg-[#F1F5F9]';
export const MEDIA_OVERLAY_BG = 'bg-slate-950';

interface ModalOverlayProps {
  onClick?: () => void;
  zIndexClass?: string;
  align?: 'center' | 'end' | 'top';
  paddingClass?: string;
  dark?: boolean;
  children: ReactNode;
  ariaLabel?: string;
}

export function ModalOverlay({
  onClick,
  zIndexClass = 'z-50',
  align = 'center',
  paddingClass = 'p-3 sm:p-4',
  dark = false,
  children,
  ariaLabel,
}: ModalOverlayProps) {
  const alignClass =
    align === 'end'
      ? 'justify-end'
      : align === 'top'
        ? 'items-start justify-center pt-[10vh]'
        : 'items-center justify-center';

  return (
    <div
      className={`fixed inset-0 ${zIndexClass} ${dark ? MEDIA_OVERLAY_BG : MODAL_OVERLAY_BG} flex ${alignClass} ${paddingClass} overflow-y-auto`}
      onClick={onClick}
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
    >
      {children}
    </div>
  );
}
